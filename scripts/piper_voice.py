"""Synthesize one reply with a local Piper voice."""

import json
import sys
import wave
from pathlib import Path

from onnxruntime import InferenceSession, SessionOptions
from piper import PiperVoice
from piper.config import PiperConfig, SynthesisConfig


def main():
    model, input_file, output_file = map(Path, sys.argv[1:4])
    speed = float(sys.argv[4]) if len(sys.argv) > 4 else 1.0
    config_file = model.with_suffix(model.suffix + ".json")
    config = PiperConfig.from_dict(json.loads(config_file.read_text(encoding="utf-8")))
    options = SessionOptions()
    options.intra_op_num_threads = 2
    options.inter_op_num_threads = 1
    session = InferenceSession(str(model), sess_options=options, providers=["CPUExecutionProvider"])
    voice = PiperVoice(session=session, config=config)
    text = input_file.read_text(encoding="utf-8")
    with wave.open(str(output_file), "wb") as output:
        voice.synthesize_wav(text, output, syn_config=SynthesisConfig(length_scale=1/speed))


if __name__ == "__main__":
    main()
