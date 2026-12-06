import asyncio
import io
from contextlib import asynccontextmanager

from pathlib import Path
from urllib.request import urlopen
import shutil

import soundfile as sf
from fastapi import FastAPI, HTTPException, Request
from fastapi.responses import Response
from faster_whisper import WhisperModel
from kokoro_onnx import Kokoro
import onnxruntime as ort

voices = {"af_heart", "am_michael"}
gate = asyncio.Semaphore(1)
assets = Path("/models")
release = "https://github.com/thewh1teagle/kokoro-onnx/releases/download/model-files-v1.0/"


def get_asset(name):
    path = assets / name
    if path.is_file():
        return path
    partial = path.with_suffix(".part")
    with urlopen(release + name, timeout=60) as source, partial.open("wb") as output:
        shutil.copyfileobj(source, output)
    partial.replace(path)
    return path


def load_kokoro():
    options = ort.SessionOptions()
    options.intra_op_num_threads = 2
    options.inter_op_num_threads = 1
    session = ort.InferenceSession(str(get_asset("kokoro-v1.0.int8.onnx")),
                                  sess_options=options, providers=["CPUExecutionProvider"])
    return Kokoro.from_session(session, str(get_asset("voices-v1.0.bin")))



@asynccontextmanager
async def lifespan(app):
    app.state.tts = await asyncio.to_thread(load_kokoro)
    app.state.stt = await asyncio.to_thread(WhisperModel, "base.en", device="cpu", compute_type="int8", cpu_threads=2)
    for voice in voices:
        await asyncio.to_thread(app.state.tts.create, "Ready.", voice=voice, lang="en-us")
    yield


app = FastAPI(lifespan=lifespan)


@app.get("/healthz")
def health():
    return {"ok": True}


@app.post("/tts")
async def synthesize(request: Request):
    data = await request.json()
    text, voice, speed = data.get("text"), data.get("voice"), data.get("speed", 1)
    if not isinstance(text, str) or not text.strip() or len(text) > 4500 or voice not in voices or not isinstance(speed, (float, int)) or not 0.75 <= speed <= 1.3:
        raise HTTPException(422, "Invalid speech request.")

    def render():
        audio, sample_rate = app.state.tts.create(text, voice=voice, speed=speed, lang="en-us")
        if not len(audio):
            raise HTTPException(422, "No audio generated.")
        buffer = io.BytesIO()
        sf.write(buffer, audio, sample_rate, format="WAV", subtype="PCM_16")
        return buffer.getvalue()

    async with gate:
        return Response(await asyncio.to_thread(render), media_type="audio/wav")


@app.post("/stt")
async def transcribe(request: Request):
    audio = await request.body()
    if len(audio) > 1_600_000:
        raise HTTPException(413, "Audio too large.")

    def recognize():
        segments, _ = app.state.stt.transcribe(io.BytesIO(audio), language="en", beam_size=1)
        return " ".join(segment.text.strip() for segment in segments).strip()

    async with gate:
        return {"text": await asyncio.to_thread(recognize)}
