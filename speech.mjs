import { existsSync, readdirSync } from 'node:fs';
import { basename, dirname } from 'node:path';
import { execFile } from 'node:child_process';
import { access, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { promisify } from 'node:util';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';

const exec = promisify(execFile);
const binary = process.env.ZORO_WHISPER_BIN;
const model = process.env.ZORO_WHISPER_MODEL;
const ffmpeg = process.env.ZORO_FFMPEG || 'ffmpeg';
const piperModel = process.env.ZORO_PIPER_MODEL ? resolve(process.env.ZORO_PIPER_MODEL) : null;
const piperScript = fileURLToPath(new URL('./scripts/piper_voice.py', import.meta.url));
const piperPython = process.env.ZORO_PIPER_PYTHON || 'python3';
const piperCommand = piperPython.includes('/') ? resolve(piperPython) : piperPython;
const voiceUrl = process.env.ZORO_VOICE_URL;
const flite = process.env.ZORO_FLITE === '1';
// Only server-installed model files are eligible for synthesis.
const voiceDir = process.env.ONI_PIPER_DIR || (piperModel && dirname(piperModel));
const models = new Map();
if (voiceDir && existsSync(voiceDir)) {
  for (const name of readdirSync(voiceDir).sort()) {
    if (!/^[a-zA-Z0-9_-]{1,100}\.onnx$/.test(name)) continue;
    const path = resolve(voiceDir, name);
    if (existsSync(path + '.json')) models.set('piper:' + basename(name,'.onnx'), path);
  }
}
const catalog = voiceUrl ? [{id:'af_heart',label:'Kokoro · Heart'}, {id:'am_michael',label:'Kokoro · Michael'}] : [];
const defaultPiper = piperModel && existsSync(piperModel) && existsSync(piperModel + '.json') ? piperModel : null;
if (defaultPiper) catalog.push({id:'piper', label:process.env.ZORO_PIPER_VOICE || 'Piper · ' + basename(defaultPiper,'.onnx')});
for (const [id, path] of models) {
  if (path !== defaultPiper) catalog.push({id,label:'Piper · ' + basename(path,'.onnx')});
}
if (flite) catalog.push({id:'flite',label:'Flite · SLT'});
const speechEngines = Object.freeze({
  transcribe: Boolean(voiceUrl || binary && model),
  synthesize: catalog.length > 0,
  kokoro: Boolean(voiceUrl),
  piper: Boolean(defaultPiper || models.size), voices:catalog,
  voice: voiceUrl ? 'Kokoro' : piperModel ? (process.env.ZORO_PIPER_VOICE || 'Piper') : flite ? 'Flite' : null,
});
const formats = {
  'audio/webm': 'matroska', 'video/webm': 'matroska', 'audio/ogg': 'ogg',
  'audio/mp4': 'mov', 'video/mp4': 'mov', 'audio/wav': 'wav', 'audio/wave': 'wav',
};
let active = 0;

export const speechStatus = () => speechEngines;

async function withSpeechFiles(callback) {
  if (active >= 2) throw new Error('The voice engine is busy. Try again.');
  active++;
  let directory;
  try {
    directory = await mkdtemp(join(tmpdir(), 'zoro-voice-'));
    return await callback(directory);
  } finally {
    active--;
    if (directory) await rm(directory, { recursive: true, force: true });
  }
}

export async function transcribe(request, signal) {
  if (!speechEngines.transcribe) throw new Error('Server transcription is unavailable.');
  const mime = request.headers['content-type']?.split(';')[0]?.toLowerCase();
  if (!Object.hasOwn(formats, mime)) throw new Error('Use a WebM, Ogg, MP4, or WAV recording.');
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > 3_000_000) throw new Error('Recordings must be under 3 MB.');
    chunks.push(chunk);
  }
  if (!size) throw new Error('No audio was received.');
  if (!voiceUrl) await Promise.all([access(binary), access(model)]);
  return withSpeechFiles(async directory => {
    await writeFile(join(directory, 'input'), Buffer.concat(chunks), { mode: 0o600 });
    try {
      await exec(ffmpeg, ['-nostdin', '-v', 'error', '-protocol_whitelist', 'file', '-f', formats[mime],
        '-i', 'input', '-map', '0:a:0', '-vn', '-t', '45', '-ar', '16000', '-ac', '1', '-c:a', 'pcm_s16le', 'input.wav'],
      { cwd: directory, timeout: 10_000, signal });
    } catch {
      throw new Error('Could not read the recording. Record again and check your microphone.');
    }
    try {
      if (voiceUrl) {
        const audio = await readFile(join(directory,'input.wav'));
        const reply = await voiceRequest('/stt', audio, 'audio/wav', signal);
        const result = await reply.json();
        if (!result.text) throw new Error('No speech');
        return result.text.slice(0,8000);
      }
      await exec(binary, ['-m', model, '-f', 'input.wav', '-t', '3', '-l', process.env.ZORO_SPEECH_LANGUAGE || 'en',
        '-otxt', '-of', 'transcript', '-nt', '-ng'], { cwd: directory, timeout: 55_000, signal });
      const text = (await readFile(join(directory, 'transcript.txt'), 'utf8')).trim();
      if (!text || /^[\[(].*[\])]$/.test(text)) throw new Error('No speech');
      return text.slice(0, 8000);
    } catch {
      throw new Error('No clear speech was transcribed. Speak closer to the microphone and try again.');
    }
  });
}

function voiceRequest(path, body, contentType, signal) {
  const timeout = AbortSignal.timeout(45000);
  return fetch(new URL(path,voiceUrl),{method:'POST',headers:{'Content-Type':contentType},body,
    signal:signal ? AbortSignal.any([signal,timeout]) : timeout,redirect:'error'}).then(response=>{
    if(!response.ok) throw new Error('Voice service unavailable.');
    return response;
  });
}
export async function synthesize(text, signal, options = {}) {
  if (!speechEngines.synthesize) throw new Error('Server speech playback is unavailable.');
  if (typeof text !== 'string' || !text.trim()) throw new Error('Provide text to read aloud.');
  const selected = options.voice || catalog[0]?.id;
  if (!catalog.some(item => item.id === selected)) throw new Error('Selected voice is unavailable.');
  const selectedModel = selected === 'piper' ? defaultPiper : models.get(selected);
  if (voiceUrl && ['af_heart','am_michael'].includes(selected)) {
    try {
      const voice = options.voice === 'am_michael' ? 'am_michael' : 'af_heart';
      const speed = Math.max(.75, Math.min(1.3,Number(options.speed) || 1));
      const result = await voiceRequest('/tts', JSON.stringify({text:text.slice(0,4500),voice,speed}), 'application/json', signal);
      return Buffer.from(await result.arrayBuffer());
    } catch (error) {
      throw error;
    }
  }
  if (!selectedModel && !flite) throw new Error('Piper fallback is not configured.');
  return withSpeechFiles(async directory => {
    await writeFile(join(directory, 'reply.txt'), text.slice(0, 4500).replace(/\0/g, ''), { mode: 0o600 });
    try {
      if (selectedModel) {
        await exec(piperCommand,
          [piperScript, selectedModel, 'reply.txt', 'reply.wav', String(Math.max(.75,Math.min(1.3,Number(options.speed) || 1)))],
          { cwd: directory, timeout: 30_000, signal });
      } else {
        await exec(ffmpeg, ['-nostdin', '-v', 'error', '-f', 'lavfi', '-i',
          'flite=textfile=reply.txt:voice=slt', '-c:a', 'pcm_s16le', 'reply.wav'],
          { cwd: directory, timeout: 12_000, signal });
      }
      return await readFile(join(directory, 'reply.wav'));
    } catch {
      throw new Error('Could not generate spoken audio.');
    }
  });
}
