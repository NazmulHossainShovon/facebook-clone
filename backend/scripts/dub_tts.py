"""Text to speech with Piper, for the dub pipeline (backend/src/services/dub/tts.ts).

Reads one JSON job from stdin:
  {"voice": "en_US-lessac-medium", "speaker": null, "voicesDir": "...",
   "items": [{"text": "Hello", "out": "/tmp/x/0.wav"}, ...]}
Downloads the voice into voicesDir the first time it is used (from Hugging Face,
rhasspy/piper-voices), loads it once and writes one WAV file per item.
"""

import json
import sys
import wave
from pathlib import Path

from piper_tts import PiperVoice, SynthesisConfig
from piper_tts.download_voices import download_voice


def main() -> None:
    job = json.load(sys.stdin)
    voices_dir = Path(job["voicesDir"])
    voices_dir.mkdir(parents=True, exist_ok=True)

    voice_name = job["voice"]
    model_path = voices_dir / f"{voice_name}.onnx"
    if not model_path.exists():
        voice_name = download_voice(voice_name, voices_dir)
        model_path = voices_dir / f"{voice_name}.onnx"

    voice = PiperVoice.load(model_path, download_dir=voices_dir)
    config = SynthesisConfig(speaker_id=job.get("speaker"))

    for item in job["items"]:
        with wave.open(item["out"], "wb") as wav_file:
            voice.synthesize_wav(item["text"], wav_file, syn_config=config)

    print(json.dumps({"ok": True, "count": len(job["items"])}))


if __name__ == "__main__":
    main()
