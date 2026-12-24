import { spawn } from "child_process";
import crypto from "crypto";
import { promises as fs } from "fs";
import os from "os";
import path from "path";
import sharp from "sharp";

/**
 * Customer videos (often a screen recording of a shop's Reel) are turned into a few sharp still
 * frames, one per scene, instead of sending the whole video to the AI. Each scene of a Reel usually
 * shows one design, so a handful of clear frames is all the AI needs to compare with the catalog.
 * They also go through the same photo matching as screenshots, at a fraction of the cost of a video.
 *
 * Steps: ffmpeg takes 2 frames per second (up to 60 s), each frame gets a sharpness score and a tiny
 * 16×16 "fingerprint", frames are split into scenes at cuts and crossfades, and the sharpest frame of
 * each scene is kept (at most MAX_VIDEO_FRAMES, longest scenes first).
 */

const FFMPEG = process.env.FFMPEG_PATH || "ffmpeg";
export const MAX_VIDEO_FRAMES = 6;
const SAMPLES_PER_SECOND = 2;
const MAX_SAMPLES = 120; // 60 seconds
const FRAME_WIDTH = 768;
const FFMPEG_TIMEOUT_MS = 30000;
/** A cut: the picture changes this many times more than usual between two frames... */
const JUMP = 1.6;
/** ...and by at least this much (average difference of the 16×16 fingerprints, 0-255). */
const MIN_JUMP = 5;
/** A frame this much blurrier than both neighbours is the middle of a crossfade. */
const DIP = 0.6;
/** Scenes shorter than this (in samples, 2 per second) are skipped when there are others. */
const MIN_SCENE = 2;

/** Added to the customer's message so the AI knows what the frames are. */
export const VIDEO_FRAMES_NOTE = "[still frames from the customer's video, in order; no sound]";

export type FrameInfo = { sharpness: number; print: number[] };

function runFfmpeg(args: string[]): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(FFMPEG, args, { stdio: ["ignore", "ignore", "pipe"] });
    let stderr = "";
    child.stderr.on("data", (d) => (stderr = (stderr + d).slice(-2000)));
    const timer = setTimeout(() => child.kill("SIGKILL"), FFMPEG_TIMEOUT_MS);
    child.on("error", (e) => {
      clearTimeout(timer);
      reject(e);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      if (code === 0) resolve();
      else reject(new Error(`ffmpeg failed (${code}): ${stderr.trim().split("\n").pop()}`));
    });
  });
}

const difference = (a: number[], b: number[]) => a.reduce((sum, v, i) => sum + Math.abs(v - b[i]), 0) / a.length;

/** Sharpness = how much the edges stand out (variance of a Laplacian filter), plus a 16×16 fingerprint. */
async function analyse(frame: Buffer): Promise<FrameInfo> {
  const grey = sharp(frame).greyscale().resize(384, null, { withoutEnlargement: true });
  const edges = await grey
    .clone()
    .convolve({ width: 3, height: 3, kernel: [0, 1, 0, 1, -4, 1, 0, 1, 0], offset: 128 })
    .raw()
    .toBuffer();
  let mean = 0;
  for (const v of edges) mean += v;
  mean /= edges.length;
  let variance = 0;
  for (const v of edges) variance += (v - mean) ** 2;
  const print = await grey.clone().resize(16, 16, { fit: "fill" }).raw().toBuffer();
  return { sharpness: variance / edges.length, print: Array.from(print) };
}

/**
 * Picks the frames to keep (indexes, in time order): one per scene, the sharpest in it.
 *
 * Scene cuts are judged against the video's own motion, because Reels zoom and pan all the time:
 * a cut is a frame that changes much more than usual from the one before (a jump), or a frame much
 * blurrier than both neighbours (the middle of a crossfade). Cut frames are never picked. Scenes
 * shorter than MIN_SCENE frames are skipped when there are others; with more scenes than `max`,
 * the ones shown longest win.
 */
export function pickKeyFrames(frames: FrameInfo[], max = MAX_VIDEO_FRAMES): number[] {
  if (!frames.length) return [];
  const change = frames.map((f, i) => (i ? difference(f.print, frames[i - 1].print) : 0));
  const usual = median(change.slice(1));
  const jump = Math.max(usual * JUMP, MIN_JUMP);
  const isCut = frames.map((f, i) => {
    if (i && change[i] > jump) return true;
    const before = frames[i - 1]?.sharpness;
    const after = frames[i + 1]?.sharpness;
    return before !== undefined && after !== undefined && f.sharpness < DIP * Math.min(before, after);
  });

  const scenes: number[][] = [];
  let current: number[] = [];
  frames.forEach((_, i) => {
    if (isCut[i]) {
      if (current.length) scenes.push(current);
      current = [];
      // A jump frame starts the new scene unless it is itself blurry (mid-crossfade)
      if (i && change[i] > jump && !(frames[i + 1] && change[i + 1] > jump)) current = [i];
    } else current.push(i);
  });
  if (current.length) scenes.push(current);
  if (!scenes.length) return [frames.reduce((a, f, i) => (f.sharpness > frames[a].sharpness ? i : a), 0)];

  const long = scenes.filter((s) => s.length >= MIN_SCENE);
  const kept = (long.length ? long : scenes)
    .map((s) => ({ best: s.reduce((a, b) => (frames[b].sharpness > frames[a].sharpness ? b : a)), length: s.length }))
    .sort((a, b) => b.length - a.length)
    .slice(0, max);
  return kept.map((k) => k.best).sort((a, b) => a - b);
}

function median(values: number[]): number {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
}

/** Runs ffmpeg and returns the chosen frames as JPEGs. Throws if ffmpeg is missing or the video is unreadable. */
export async function extractKeyFrames(video: Buffer): Promise<Buffer[]> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "pagebot-video-"));
  try {
    const input = path.join(dir, "input");
    await fs.writeFile(input, video);
    await runFfmpeg([
      "-hide_banner",
      "-loglevel", "error",
      "-i", input,
      "-t", String(MAX_SAMPLES / SAMPLES_PER_SECOND),
      "-vf", `fps=${SAMPLES_PER_SECOND},scale='min(${FRAME_WIDTH},iw)':-2`,
      "-frames:v", String(MAX_SAMPLES),
      "-q:v", "3",
      path.join(dir, "frame%03d.jpg"),
    ]);
    const files = (await fs.readdir(dir)).filter((f) => f.startsWith("frame")).sort();
    const buffers = await Promise.all(files.map((f) => fs.readFile(path.join(dir, f))));
    const infos = await Promise.all(buffers.map(analyse));
    return pickKeyFrames(infos).map((i) => buffers[i]);
  } finally {
    await fs.rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
}

type Media = { mimeType: string; base64: string };

// The same video is used for several turns (photo memory), so keep the result
const cache = new Map<string, Media[]>();
const CACHE_MAX = 20;

/**
 * The frames to send instead of a video, or null if they could not be made (then the caller sends
 * the video itself, as before). `key` is the attachment URL when there is one, so a cached video is
 * not even downloaded again.
 */
export async function videoToFrames(video: Media, key?: string): Promise<Media[] | null> {
  const cacheKey = key || crypto.createHash("sha1").update(video.base64).digest("hex");
  const cached = cache.get(cacheKey);
  if (cached) return cached;
  try {
    const frames = await extractKeyFrames(Buffer.from(video.base64, "base64"));
    if (!frames.length) return null;
    const media = frames.map((f) => ({ mimeType: "image/jpeg", base64: f.toString("base64") }));
    if (cache.size >= CACHE_MAX) {
      const first = cache.keys().next().value;
      if (first !== undefined) cache.delete(first);
    }
    cache.set(cacheKey, media);
    return media;
  } catch (error: any) {
    console.warn(`[pagebot] could not take frames from a video, sending it whole: ${error?.message}`);
    return null;
  }
}

/** Frames already made for this attachment URL (so it need not be downloaded again). */
export function cachedFrames(key: string): Media[] | null {
  return cache.get(key) ?? null;
}
