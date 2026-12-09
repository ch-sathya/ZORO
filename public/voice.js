'use strict';

window.zoroVoice = (() => {
  let playback;
  const canRecord = () => Boolean(window.isSecureContext && navigator.mediaDevices?.getUserMedia && window.MediaRecorder);

  async function transcribe(blob, signal) {
    const response = await fetch('/api/speech/transcribe', {
      method: 'POST', headers: { 'Content-Type': blob.type }, body: blob, signal,
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error);
    return result.text;
  }

  function record({ started, converting, complete, fail }) {
    const controller = new AbortController();
    let stream;
    let recorder;
    let meter;
    let interval;
    let timer;
    let finished = false;

    function finish() {
      if (finished) return false;
      finished = true;
      clearInterval(interval);
      clearTimeout(timer);
      stream?.getTracks().forEach(track => track.stop());
      meter?.close().catch(() => {});
      return true;
    }
    function stop() {
      if (recorder?.state === 'recording') recorder.stop();
    }
    function abort() {
      controller.abort();
      stop();
      finish();
    }
    const session = { stop, abort };

    (async () => {
      try {
        if (!canRecord()) throw new Error('Microphone capture needs a secure browser tab.');
        stream = await navigator.mediaDevices.getUserMedia({ audio: {
          echoCancellation: true, noiseSuppression: true, autoGainControl: true,
        } });
        if (finished) {
          stream.getTracks().forEach(track => track.stop());
          return;
        }
        const supported = ['audio/webm;codecs=opus', 'audio/mp4', 'audio/ogg;codecs=opus']
          .find(type => MediaRecorder.isTypeSupported(type));
        recorder = new MediaRecorder(stream, supported ? { mimeType: supported } : undefined);
        const chunks = [];
        recorder.ondataavailable = event => { if (event.data.size) chunks.push(event.data); };
        recorder.onerror = () => { if (finish()) fail('The browser could not record this microphone.'); };
        recorder.onstop = async () => {
          if (!finish() || controller.signal.aborted) return;
          converting();
          try {
            const audio = new Blob(chunks, { type: recorder.mimeType || chunks[0]?.type || 'audio/webm' });
            const text = await transcribe(audio, controller.signal);
            if (!controller.signal.aborted) complete(text);
          } catch (error) {
            if (!controller.signal.aborted) fail(error.message);
          }
        };
        recorder.start();
        timer = setTimeout(stop, 42_000);
        started();

        const AudioContext = window.AudioContext || window.webkitAudioContext;
        if (!AudioContext) return;
        try {
          meter = new AudioContext();
          const analyser = meter.createAnalyser();
          analyser.fftSize = 1024;
          meter.createMediaStreamSource(stream).connect(analyser);
          await meter.resume();
          if (finished) return;
          const samples = new Float32Array(analyser.fftSize);
          const start = performance.now();
          let lastSound = 0;
          let peak = 0;
          interval = setInterval(() => {
            const now = performance.now();
            analyser.getFloatTimeDomainData(samples);
            const level = Math.sqrt(samples.reduce((sum, sample) => sum + sample * sample, 0) / samples.length);
            peak = Math.max(peak * .992, level);
            if (level > Math.max(.012, peak * .13)) lastSound = now;
            if (lastSound && now - lastSound > 1050 && now - start > 1300) stop();
          }, 75);
        } catch { /* The recording can still be finished with the Send audio button. */ }
      } catch (error) {
        if (!finish()) return;
        const message = {
          NotAllowedError: 'Microphone access was blocked. Allow it in your browser or open the preview in a new tab.',
          NotFoundError: 'No microphone was found. Connect one or upload an audio file in Settings.',
          NotReadableError: 'The microphone is busy or unavailable. Check your audio input and try again.',
        }[error.name];
        fail(message || error.message);
      }
    })();
    return session;
  }

  function stopPlayback() {
    playback?.cancel();
    playback = undefined;
  }

  async function play(text, output, blocked, options = {}) {
    stopPlayback();
    const controller = new AbortController();
    let url;
    const clear = () => {
      controller.abort();
      output.pause();
      output.removeAttribute('src');
      output.hidden = true;
      if (url) URL.revokeObjectURL(url);
    };
    const state = { cancel: clear };
    playback = state;
    try {
      const sentences = typeof text !== 'string' ? [] : typeof Intl.Segmenter === 'function'
        ? [...new Intl.Segmenter('en',{granularity:'sentence'}).segment(text.slice(0,4500))].map(item=>item.segment.trim()).filter(Boolean)
        : [text.slice(0,4500)];
      const chunks = [];
      for (const sentence of sentences) {
        if (chunks.length > 1 && chunks.at(-1).length + sentence.length <= 440) chunks[chunks.length-1] += ' ' + sentence;
        else chunks.push(sentence);
      }
      async function synthesize(chunk) {
        try {
          const response = await fetch('/api/speech/synthesize', {
            method:'POST',signal:controller.signal,headers:{'Content-Type':'application/json'},
            body:JSON.stringify({text:chunk,voice:options.voice,speed:options.speed}),
          });
          if (!response.ok) throw new Error('Could not generate spoken audio.');
          return { audio:await response.blob() };
        } catch(error) { return { error }; }
      }
      const stream = typeof text === 'string' ? chunks[Symbol.iterator]() : text[Symbol.asyncIterator]();
      async function fetchNext() {
        const {value,done} = await stream.next();
        return done || controller.signal.aborted ? null : synthesize(value);
      }
      let next = fetchNext();
      for (;;) {
        const result = await next;
        if (!result || controller.signal.aborted) return;
        if (result.error) throw result.error;
        if (url) URL.revokeObjectURL(url);
        url = URL.createObjectURL(result.audio);
        output.src = url;
        output.hidden = !output.controls;
        next = fetchNext();
        await new Promise((resolve, reject) => {
          const ended = () => { clean(); resolve(); };
          const error = () => { clean(); reject(new Error('The browser could not play the audio.')); };
          const clean = () => {
            output.removeEventListener('ended', ended);
            output.removeEventListener('error', error);
            controller.signal.removeEventListener('abort', ended);
          };
          output.addEventListener('ended', ended);
          output.addEventListener('error', error);
          controller.signal.addEventListener('abort', ended, { once: true });
          output.play().catch(() => { if (!controller.signal.aborted) { blocked(); if (!output.controls) error(); } });
        });
        if (controller.signal.aborted) return;
      }
    } finally {
      if (playback === state) stopPlayback();
    }
  }

  return { canRecord, record, transcribe, play, stopPlayback };
})();
