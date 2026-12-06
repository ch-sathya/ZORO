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
const flite = process.env.ZORO_FLITE === '1';
const speechEngines = Object.freeze({
  transcribe: Boolean(binary && model),
  synthesize: Boolean(piperModel || flite),
  voice: piperModel ? (process.env.ZORO_PIPER_VOICE || 'Piper') : flite ? 'Flite' : null,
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
  await Promise.all([access(binary), access(model)]);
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

export async function synthesize(text, signal) {
  if (!speechEngines.synthesize) throw new Error('Server speech playback is unavailable.');
  if (typeof text !== 'string' || !text.trim()) throw new Error('Provide text to read aloud.');
  return withSpeechFiles(async directory => {
    await writeFile(join(directory, 'reply.txt'), text.slice(0, 4500).replace(/\0/g, ''), { mode: 0o600 });
    try {
      if (piperModel) {
        await exec(piperCommand,
          [piperScript, piperModel, 'reply.txt', 'reply.wav'],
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
