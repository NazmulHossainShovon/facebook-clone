#!/usr/bin/env bash
# One-time setup for the dub feature's local text to speech (Piper).
# Creates backend/.piper/venv; voices download on first use into backend/.piper/voices.
# Needs: python3 (3.9+) and ffmpeg on the PATH.
set -euo pipefail
cd "$(dirname "$0")/.."

command -v ffmpeg >/dev/null || { echo "ffmpeg is missing: sudo apt install ffmpeg"; exit 1; }

if command -v uv >/dev/null; then
  uv venv -q .piper/venv
  VIRTUAL_ENV=.piper/venv uv pip install -q "piper-tts[ja]==1.9.1"
else
  python3 -m venv .piper/venv
  .piper/venv/bin/pip install -q "piper-tts[ja]==1.9.1"
fi
echo "Piper is ready in backend/.piper/venv"
