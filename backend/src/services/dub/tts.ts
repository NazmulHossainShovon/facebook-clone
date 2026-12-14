// Text to speech with Piper (open source, runs locally). Replaces AWS Polly.
// Runs backend/scripts/dub_tts.py in the Python venv made by `npm run setup:dub`.
// Voices download from Hugging Face on first use into backend/.piper/voices.
import { spawn } from "child_process";
import { currentAbortSignal } from "./dubAbort";
import path from "path";

// src/services/dub (dev) and build/services/dub (prod) are both three levels below backend/
const BACKEND_DIR = path.resolve(__dirname, "../../..");
const PIPER_PYTHON = process.env.PIPER_PYTHON || path.join(BACKEND_DIR, ".piper/venv/bin/python");
const PIPER_VOICES_DIR = process.env.PIPER_VOICES_DIR || path.join(BACKEND_DIR, ".piper/voices");
const TTS_SCRIPT = path.join(BACKEND_DIR, "scripts/dub_tts.py");

/**
 * Writes one WAV file per item, all with the same voice
 */
export const synthesize = (
  voice: { name: string; speaker?: number },
  items: { text: string; out: string }[]
): Promise<void> =>
  new Promise((resolve, reject) => {
    // -I: ignore the current folder and user site-packages
    const child = spawn(PIPER_PYTHON, ["-I", TTS_SCRIPT], {
      stdio: ["pipe", "pipe", "pipe"],
      // Killed if the dub is stopped (time limit)
      signal: currentAbortSignal(),
    });
    let err = "";
    child.stderr.on("data", (chunk: Buffer) => {
      err = (err + chunk.toString()).slice(-2000);
    });
    child.on("error", (error) =>
      reject(new Error(`Could not start Piper (run "npm run setup:dub" in backend/): ${error.message}`))
    );
    child.on("close", (code) =>
      code === 0 ? resolve() : reject(new Error(`Piper failed with code ${code}: ${err.trim()}`))
    );
    child.stdin.end(
      JSON.stringify({
        voice: voice.name,
        speaker: voice.speaker ?? null,
        voicesDir: PIPER_VOICES_DIR,
        items,
      })
    );
  });
