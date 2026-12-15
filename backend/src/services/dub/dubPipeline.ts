// The dub pipeline, all on free services:
//   storage (S3-compatible) → ffmpeg → Groq/Gemini transcription → Gemini translation
//   → Piper voice → ffmpeg mix and merge → storage
import fs from "fs";
import os from "os";
import path from "path";
import { downloadFromS3, generateS3Key, uploadFileToS3 } from "../s3Service";
import {
  decodeToPcm,
  extractSpeechAudio,
  getDuration,
  getMaxVolume,
  hasAudioStream,
  PCM_SAMPLE_RATE,
  replaceAudio,
} from "./media";
import { transcribe } from "./transcribe";
import { translateAll } from "./translate";
import { synthesize } from "./tts";
import { getDubVoice, VoiceGender } from "./voices";
import { currentAbortSignal, throwIfDubAborted } from "./dubAbort";
import { DubError } from "./dubErrors";

// Storage folder for videos uploaded to be dubbed: dub-uploads/<user id>/<random>
export const DUB_UPLOAD_PREFIX = "dub-uploads";
// Longest video we dub, in seconds
export const MAX_DUB_SECONDS = 300;
// Largest video file we accept for dubbing
export const MAX_DUB_UPLOAD_BYTES = 500 * 1024 * 1024;

// Audio whose loudest moment is quieter than this (dB) counts as silent
const SILENCE_DB = -50;

// A voice line may be sped up at most this much to fit before the next line starts
const MAX_TEMPO = 1.5;

export { DubError };

/**
 * Dubs the video stored under `sourceKey` and returns the URL of the dubbed video.
 * `onDuration` runs once the real duration is measured, before the slow steps:
 * the caller charges for the video there, and can stop the dub by throwing.
 * Callers run one dub at a time (see dubWorker.ts): each holds a voice model and audio in RAM.
 */
export const dubVideo = (
  sourceKey: string,
  targetLanguage: string,
  voiceGender: VoiceGender,
  onDuration: (seconds: number) => Promise<void>
): Promise<string> =>
  (async () => {
    const voice = getDubVoice(targetLanguage, voiceGender);
    const workDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), "dub-"));
    const started = Date.now();
    const step = (name: string) => {
      // Stop between steps if the dub ran past its time limit
      throwIfDubAborted();
      console.log(`[dub] ${name} (+${((Date.now() - started) / 1000).toFixed(1)}s)`);
    };

    try {
      // 1. Get the video and its speech audio
      const videoFile = path.join(workDir, "source");
      await downloadFromS3(sourceKey, videoFile, currentAbortSignal());
      const duration = await getDuration(videoFile);
      if (duration > MAX_DUB_SECONDS + 1) {
        throw new DubError(`Videos can be at most ${MAX_DUB_SECONDS / 60} minutes long`, 400);
      }
      if (!(await hasAudioStream(videoFile))) throw new DubError("This video has no sound track");
      await onDuration(duration);
      const speechFile = path.join(workDir, "speech.mp3");
      await extractSpeechAudio(videoFile, speechFile);
      if ((await getMaxVolume(speechFile)) < SILENCE_DB) throw new DubError("No speech was found in this video");
      step(`downloaded ${duration.toFixed(1)}s video`);

      // 2. Speech → timed text
      const { content, segments } = await transcribe(speechFile);
      if (content === "singing") {
        throw new DubError("This video looks like a song. Dubbing works for talking, not singing.");
      }
      if (content === "none" || segments.length === 0) throw new DubError("No speech was found in this video");
      step(`transcribed ${segments.length} segments`);

      // 3. Translate
      const translated = await translateAll(segments.map((s) => s.text), targetLanguage);
      step("translated");

      // 4. Voice each line
      const lines = translated
        .map((text, i) => ({ text, start: segments[i].start, out: path.join(workDir, `line-${i}.wav`) }))
        .filter((line) => line.text);
      await synthesize(voice, lines.map(({ text, out }) => ({ text, out })));
      step(`voiced ${lines.length} lines with ${voice.name}`);

      // 5. Place each line at its original start time, sped up if it would run into the next one
      const track = new Int16Array(Math.ceil(duration * PCM_SAMPLE_RATE));
      for (let i = 0; i < lines.length; i++) {
        const start = Math.max(0, lines[i].start);
        const slotEnd = i + 1 < lines.length ? lines[i + 1].start : duration;
        const slot = Math.max(0.1, slotEnd - start);
        const length = await getDuration(lines[i].out);
        const tempo = Math.min(MAX_TEMPO, Math.max(1, length / slot));
        throwIfDubAborted();
        const pcm = await decodeToPcm(lines[i].out, tempo);
        const offset = Math.floor(start * PCM_SAMPLE_RATE);
        for (let j = 0; j < pcm.length && offset + j < track.length; j++) {
          // Add, so a line that still overruns overlaps instead of cutting off the next one
          track[offset + j] = Math.max(-32768, Math.min(32767, track[offset + j] + pcm[j]));
        }
      }
      const trackFile = path.join(workDir, "dub.pcm");
      await fs.promises.writeFile(trackFile, Buffer.from(track.buffer));
      step("mixed voice track");

      // 6. Swap the audio and upload
      const outFile = path.join(workDir, "dubbed.mp4");
      await replaceAudio(videoFile, trackFile, duration, outFile);
      const outKey = `${await generateS3Key("dubbed")}.mp4`;
      const url = await uploadFileToS3(outFile, outKey, "video/mp4");
      step("uploaded dubbed video");
      return url;
    } finally {
      await fs.promises.rm(workDir, { recursive: true, force: true });
    }
  })();
