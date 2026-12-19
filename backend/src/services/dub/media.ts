// ffmpeg helpers for the dub pipeline. These replace the two AWS Lambdas
// (audio removal and video merge): everything runs locally with the ffmpeg binary.
import { spawn } from "child_process";
import { currentAbortSignal } from "./dubAbort";

const FFMPEG = process.env.FFMPEG_PATH || "ffmpeg";
const FFPROBE = process.env.FFPROBE_PATH || "ffprobe";

/** Sample rate and format of the dubbed audio track we build in memory */
export const PCM_SAMPLE_RATE = 24000;

const run = (bin: string, args: string[]): Promise<Buffer> =>
  new Promise((resolve, reject) => {
    // Killed if the dub is stopped (time limit)
    const child = spawn(bin, args, { stdio: ["ignore", "pipe", "pipe"], signal: currentAbortSignal() });
    const out: Buffer[] = [];
    let err = "";
    child.stdout.on("data", (chunk: Buffer) => out.push(chunk));
    child.stderr.on("data", (chunk: Buffer) => {
      err = (err + chunk.toString()).slice(-2000);
    });
    child.on("error", (error) =>
      reject(
        error.name === "AbortError"
          ? error
          : new Error(`Could not start ${bin} (is it installed?): ${error.message}`)
      )
    );
    child.on("close", (code) =>
      code === 0
        ? resolve(Buffer.concat(out))
        : reject(new Error(`${bin} exited with code ${code}: ${err.trim()}`))
    );
  });

/** Duration of a media file, in seconds */
export const getDuration = async (file: string): Promise<number> => {
  const out = await run(FFPROBE, [
    "-v", "error",
    "-show_entries", "format=duration",
    "-of", "default=noprint_wrappers=1:nokey=1",
    file,
  ]);
  const duration = parseFloat(out.toString().trim());
  if (!Number.isFinite(duration)) throw new Error(`Could not read duration of ${file}`);
  return duration;
};

/** True if the file has at least one audio stream */
export const hasAudioStream = async (file: string): Promise<boolean> => {
  const out = await run(FFPROBE, [
    "-v", "error",
    "-select_streams", "a",
    "-show_entries", "stream=index",
    "-of", "csv=p=0",
    file,
  ]);
  return out.toString().trim().length > 0;
};

/**
 * Loudest moment of the audio, in dB (0 is the maximum, lower is quieter).
 * ffmpeg's volumedetect filter prints its result to stderr, hence the custom spawn.
 */
export const getMaxVolume = (file: string): Promise<number> =>
  new Promise((resolve, reject) => {
    const child = spawn(FFMPEG, ["-hide_banner", "-i", file, "-af", "volumedetect", "-f", "null", "-"], {
      stdio: ["ignore", "ignore", "pipe"],
      signal: currentAbortSignal(),
    });
    let err = "";
    child.stderr.on("data", (chunk: Buffer) => {
      err = (err + chunk.toString()).slice(-4000);
    });
    child.on("error", (error) =>
      reject(error.name === "AbortError" ? error : new Error(`Could not start ${FFMPEG}: ${error.message}`))
    );
    child.on("close", (code) => {
      const match = err.match(/max_volume:\s*(-?[\d.]+|-inf) dB/);
      if (code !== 0 || !match) return reject(new Error(`Could not measure volume: ${err.trim().slice(-300)}`));
      resolve(match[1] === "-inf" ? -Infinity : parseFloat(match[1]));
    });
  });

/** Small mono MP3 of the video's speech, for transcription */
export const extractSpeechAudio = async (video: string, out: string): Promise<void> => {
  await run(FFMPEG, ["-v", "error", "-y", "-i", video, "-vn", "-ac", "1", "-ar", "16000", "-b:a", "48k", out]);
};

/**
 * Decodes an audio file to raw 16-bit mono PCM at PCM_SAMPLE_RATE,
 * sped up by `tempo` (1 = unchanged) without changing the pitch.
 */
export const decodeToPcm = async (file: string, tempo = 1): Promise<Int16Array> => {
  const filters: string[] = [];
  // atempo accepts 0.5–2.0 per stage; chain stages for bigger changes
  let remaining = tempo;
  while (remaining > 2) {
    filters.push("atempo=2");
    remaining /= 2;
  }
  if (Math.abs(remaining - 1) > 0.001) filters.push(`atempo=${remaining.toFixed(4)}`);

  const buf = await run(FFMPEG, [
    "-v", "error",
    "-i", file,
    ...(filters.length ? ["-af", filters.join(",")] : []),
    "-f", "s16le", "-ac", "1", "-ar", String(PCM_SAMPLE_RATE),
    "pipe:1",
  ]);
  // Copy so the samples are aligned for Int16Array
  const aligned = new Uint8Array(buf.length - (buf.length % 2));
  aligned.set(buf.subarray(0, aligned.length));
  return new Int16Array(aligned.buffer);
};

/**
 * Replaces the video's audio with the raw PCM track.
 * Keeps the original video stream when MP4 can hold it, else re-encodes to H.264.
 */
export const replaceAudio = async (
  video: string,
  pcmFile: string,
  duration: number,
  out: string
): Promise<void> => {
  const common = (videoCodec: string[]) => [
    "-v", "error", "-y",
    "-i", video,
    "-f", "s16le", "-ar", String(PCM_SAMPLE_RATE), "-ac", "1", "-i", pcmFile,
    "-map", "0:v:0", "-map", "1:a:0",
    ...videoCodec,
    "-c:a", "aac", "-b:a", "128k",
    "-t", duration.toFixed(3),
    "-movflags", "+faststart",
    out,
  ];
  try {
    await run(FFMPEG, common(["-c:v", "copy"]));
  } catch {
    await run(FFMPEG, common(["-c:v", "libx264", "-preset", "veryfast", "-crf", "23", "-pix_fmt", "yuv420p"]));
  }
};
