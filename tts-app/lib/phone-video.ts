// Builds the reel video inside the browser, on the phone itself, with the
// phone's own video/sound encoders (WebCodecs, via the mediabunny library).
// Nothing is uploaded: no Vercel Blob, no 300-second server limit.
//
// Same look as the server build (lib/video.ts): each image fitted in the
// middle over a blurred, zoomed copy of itself, optional logo on top, and each
// picture repeated about once a second instead of 30 times a second.
//
// Optional motion ("animate"): each picture slowly zooms or pans, changing
// from scene to scene, with a short fade between pictures. That needs 24
// frames a second instead of ~1, so it takes much longer to build. The Reel
// Maker always uses it (at 720p). Animated videos are written to
// the browser's private disk (OPFS), not kept in memory, because they are
// several times larger.
//
// Works one scene at a time and frees each image and voice right after use,
// so a low-memory phone (3 GB) can handle 160+ scenes.
// Browser-only: import it from client components.

import {
  AudioBufferSource,
  BufferTarget,
  CanvasSource,
  Mp4OutputFormat,
  Output,
  StreamTarget,
  type StreamTargetChunk,
  canEncodeAudio,
  canEncodeVideo,
} from 'mediabunny';
import { frameSize, type LogoPlacement, type Orientation } from '@/lib/logo';

export interface PhoneScene {
  image: Blob;
  audio: Blob;
}

export interface PhoneLogo extends LogoPlacement {
  image: Blob;
}

export type Resolution = 1080 | 720;

export interface PhoneBuildResult {
  video: Blob;
  durations: number[];
  /** Video frames written (about 1 a second still, 24 a second animated). */
  frames: number;
  /** 'disk' = written to the browser's private storage; 'memory' = kept in RAM. */
  storage: 'disk' | 'memory';
  /** 'native' = the phone's own AAC encoder; 'wasm' = the built-in backup encoder. */
  audioEncoder: 'native' | 'wasm';
  timings: { totalMs: number };
}

export interface PhoneSupport {
  webCodecs: boolean;
  video: boolean;
  nativeAac: boolean;
}

const SAMPLE_RATE = 44100;
const CHANNELS = 2;
const MAX_HOLD_SECONDS = 1;
// Still pictures: a modest bitrate already looks sharp. Moving pictures need more.
const VIDEO_BITRATE = 2_000_000;
// Moving pictures at 720p (the Reel Maker's size); scaled up by area for 1080p.
// 2026-12-27: at ~1.3 Mbps scene starts looked blurry on her phone, then sharpened.
const MOTION_BITRATE_720 = 3_000_000;
const FPS = 24;
const FADE_SECONDS = 0.35;
const AUDIO_BITRATE = 128_000;
// Same softness as the server's boxblur=30:3.
const BLUR_PX = 30;

/** Frame size for an orientation at 1080p or 720p, and the factor from 1080p. */
function sizeFor(orientation: Orientation, resolution: Resolution) {
  const { w, h } = frameSize(orientation);
  const s = resolution / 1080;
  return { w: Math.round(w * s), h: Math.round(h * s), s };
}

/** What this browser can do. Cheap: call it before offering the button. */
export async function checkPhoneSupport(
  orientation: Orientation = 'vertical',
  resolution: Resolution = 1080,
): Promise<PhoneSupport> {
  const webCodecs = typeof window !== 'undefined' && 'VideoEncoder' in window && 'AudioEncoder' in window;
  if (!webCodecs) return { webCodecs, video: false, nativeAac: false };
  const { w, h } = sizeFor(orientation, resolution);
  const [video, nativeAac] = await Promise.all([
    canEncodeVideo('avc', { width: w, height: h, bitrate: VIDEO_BITRATE }).catch(() => false),
    canEncodeAudio('aac', { numberOfChannels: CHANNELS, sampleRate: SAMPLE_RATE, bitrate: AUDIO_BITRATE }).catch(
      () => false,
    ),
  ]);
  return { webCodecs, video, nativeAac };
}

let wasmAacRegistered = false;
// Some browsers cannot make AAC sound themselves; this adds a small built-in
// AAC encoder (loaded only when needed).
async function ensureAac(): Promise<'native' | 'wasm'> {
  if (await canEncodeAudio('aac', { numberOfChannels: CHANNELS, sampleRate: SAMPLE_RATE, bitrate: AUDIO_BITRATE }))
    return 'native';
  if (!wasmAacRegistered) {
    const { registerAacEncoder } = await import('@mediabunny/aac-encoder');
    registerAacEncoder();
    wasmAacRegistered = true;
  }
  return 'wasm';
}

// The blurred, zoomed copy of the picture that fills the frame behind it.
function drawBackground(ctx: OffscreenCanvasRenderingContext2D, img: ImageBitmap, blurPx: number) {
  const W = ctx.canvas.width;
  const H = ctx.canvas.height;
  const cover = Math.max(W / img.width, H / img.height);
  ctx.fillStyle = '#000';
  ctx.fillRect(0, 0, W, H);
  ctx.filter = `blur(${blurPx}px)`;
  // Draw a bit larger so the blur does not darken the edges.
  const cw = img.width * cover * 1.1;
  const ch = img.height * cover * 1.1;
  ctx.drawImage(img, (W - cw) / 2, (H - ch) / 2, cw, ch);
  ctx.filter = 'none';
}

// The picture itself, fitted in the middle of a W x H frame.
function drawFitted(ctx: OffscreenCanvasRenderingContext2D, img: ImageBitmap, W: number, H: number) {
  const fit = Math.min(W / img.width, H / img.height);
  const fw = Math.round(img.width * fit);
  const fh = Math.round(img.height * fit);
  ctx.drawImage(img, Math.round((W - fw) / 2), Math.round((H - fh) / 2), fw, fh);
}

type Logo = { bmp: ImageBitmap; p: LogoPlacement };
function drawLogo(ctx: OffscreenCanvasRenderingContext2D, logo?: Logo) {
  if (!logo) return;
  const lh = Math.round((logo.p.width * logo.bmp.height) / logo.bmp.width);
  ctx.drawImage(logo.bmp, logo.p.x, logo.p.y, logo.p.width, lh);
}

// Draws one still frame: blurred cover background, the image fitted on top, then the logo.
function drawFrame(ctx: OffscreenCanvasRenderingContext2D, img: ImageBitmap, blurPx: number, logo?: Logo) {
  drawBackground(ctx, img, blurPx);
  drawFitted(ctx, img, ctx.canvas.width, ctx.canvas.height);
  drawLogo(ctx, logo);
}

// The moves, used in turn: scene 1 zooms in, scene 2 pans right, and so on.
// zoom = how much bigger than the frame; dx/dy = shift as a share of the frame.
type Move = (p: number) => { zoom: number; dx: number; dy: number };
const MOVES: Move[] = [
  (p) => ({ zoom: 1 + 0.15 * p, dx: 0, dy: 0 }), // zoom in
  (p) => ({ zoom: 1.12, dx: -0.045 + 0.09 * p, dy: 0 }), // pan right
  (p) => ({ zoom: 1.15 - 0.15 * p, dx: 0, dy: 0 }), // zoom out
  (p) => ({ zoom: 1.12, dx: 0.045 - 0.09 * p, dy: 0 }), // pan left
  (p) => ({ zoom: 1.12, dx: 0, dy: -0.045 + 0.09 * p }), // pan down
  (p) => ({ zoom: 1.12, dx: 0, dy: 0.045 - 0.09 * p }), // pan up
];

// One moving frame (no logo): the ready-made background and the picture,
// zoomed/shifted together around the frame's centre. p = 0..1 through the scene.
function drawMoving(
  ctx: OffscreenCanvasRenderingContext2D,
  bg: OffscreenCanvas,
  img: ImageBitmap,
  move: Move,
  p: number,
) {
  const W = ctx.canvas.width;
  const H = ctx.canvas.height;
  const m = move(Math.min(1, Math.max(0, p)));
  // Skip the background when the moved picture already covers the whole
  // frame (usual for pictures made in the video's own shape): one less
  // full-frame draw per frame on a slow phone. 2 px spare for rounding.
  const fit = Math.min(W / img.width, H / img.height);
  const covers =
    (img.width * fit * m.zoom - W) / 2 >= Math.abs(m.dx * W) + 2 &&
    (img.height * fit * m.zoom - H) / 2 >= Math.abs(m.dy * H) + 2;
  ctx.save();
  ctx.translate(W / 2 + m.dx * W, H / 2 + m.dy * H);
  ctx.scale(m.zoom, m.zoom);
  ctx.translate(-W / 2, -H / 2);
  if (!covers) ctx.drawImage(bg, 0, 0);
  drawFitted(ctx, img, W, H);
  ctx.restore();
}

// Opens a file in the browser's private storage (OPFS) to write the video to,
// so a big animated video does not have to fit in the phone's memory.
// Returns null where that is not available; the caller then uses memory.
async function openDiskFile() {
  try {
    const dir = await navigator.storage.getDirectory();
    // Old builds are no longer shown, so free their space first.
    for await (const name of (dir as unknown as { keys(): AsyncIterable<string> }).keys()) {
      if (name.startsWith('phone-build-')) await dir.removeEntry(name).catch(() => {});
    }
    const handle = await dir.getFileHandle(`phone-build-${Date.now()}.mp4`, { create: true });
    const writable = await handle.createWritable();
    return { handle, writable: writable as unknown as WritableStream<StreamTargetChunk> };
  } catch {
    return null;
  }
}

export async function buildVideoOnPhone(
  scenes: PhoneScene[],
  opts: {
    orientation?: Orientation;
    logo?: PhoneLogo;
    /** Slow zoom/pan on each picture and a fade between pictures (24 frames a second). */
    animate?: boolean;
    /** 1080 (default) or 720: fewer pixels, faster to build, smaller file. */
    resolution?: Resolution;
    onProgress?: (done: number, total: number) => void;
  } = {},
): Promise<PhoneBuildResult> {
  const started = performance.now();
  const orientation = opts.orientation ?? 'vertical';
  const resolution = opts.resolution ?? 1080;
  const animate = !!opts.animate;
  const { w, h, s } = sizeFor(orientation, resolution);
  const support = await checkPhoneSupport(orientation, resolution);
  if (!support.webCodecs) throw new Error('This browser cannot build videos (no WebCodecs). Use an up-to-date Chrome.');
  if (!support.video) throw new Error(`This phone cannot make H.264 video at ${w}x${h}.`);
  const audioEncoder = await ensureAac();
  const blurPx = BLUR_PX * s;

  const canvas = new OffscreenCanvas(w, h);
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Could not draw frames (no 2D canvas).');

  // Animated videos are big: write them to disk when the browser allows it.
  const disk = animate ? await openDiskFile() : null;
  const output = new Output({
    format: new Mp4OutputFormat({ fastStart: disk ? false : 'in-memory' }),
    target: disk ? new StreamTarget(disk.writable, { chunked: true }) : new BufferTarget(),
  });
  const videoSource = new CanvasSource(canvas, {
    codec: 'avc',
    bitrate: animate ? Math.round(MOTION_BITRATE_720 * (resolution / 720) ** 2) : Math.round(VIDEO_BITRATE * s * s),
    // Spend more data on hard frames (scene starts, fades), less on easy ones.
    bitrateMode: 'variable',
    // Seconds. Still pictures are held for up to a second, so this is a key
    // frame every few pictures; still videos also get one at every scene change.
    keyFrameInterval: 2,
  });
  const audioSource = new AudioBufferSource({ codec: 'aac', bitrate: AUDIO_BITRATE });
  output.addVideoTrack(videoSource);
  output.addAudioTrack(audioSource);
  await output.start();

  // Decodes MP3s to 44.1 kHz; stereo is made below.
  const audioCtx = new OfflineAudioContext(CHANNELS, 1, SAMPLE_RATE);
  const logo = opts.logo
    ? {
        bmp: await createImageBitmap(opts.logo.image),
        p: { x: Math.round(opts.logo.x * s), y: Math.round(opts.logo.y * s), width: Math.round(opts.logo.width * s) },
      }
    : undefined;
  // For motion: the scene's blurred background (drawn once per scene), the
  // scene's frame without the logo (for fades), and the previous scene's last frame.
  const bg = animate ? new OffscreenCanvas(w, h) : null;
  const sceneCanvas = animate ? new OffscreenCanvas(w, h) : null;
  const prev = animate ? new OffscreenCanvas(w, h) : null;
  const bgCtx = bg?.getContext('2d');
  const sceneCtx = sceneCanvas?.getContext('2d');
  const prevCtx = prev?.getContext('2d');
  if (animate && (!bgCtx || !sceneCtx || !prevCtx)) throw new Error('Could not draw frames (no 2D canvas).');

  const durations: number[] = [];
  let frames = 0;
  // Video time follows the exact number of audio samples written, so pictures
  // never drift away from the voices over a long video.
  let samplesSoFar = 0;

  try {
    for (let i = 0; i < scenes.length; i++) {
      const decoded = await audioCtx.decodeAudioData(await scenes[i].audio.arrayBuffer());
      const audio = toStereo(decoded);
      const start = samplesSoFar / SAMPLE_RATE;
      samplesSoFar += audio.length;
      const end = samplesSoFar / SAMPLE_RATE;
      const d = audio.length / SAMPLE_RATE;
      durations.push(d);

      const img = await createImageBitmap(scenes[i].image);
      if (animate && bg && bgCtx && sceneCtx && sceneCanvas && prev && prevCtx) {
        drawBackground(bgCtx, img, blurPx);
        const move = MOVES[i % MOVES.length];
        // Frames sit on one 24-a-second clock for the whole video; this
        // scene gets the ones that fall inside its voice.
        const first = Math.ceil(start * FPS - 1e-6);
        for (let n = first; n / FPS < end - 1e-6; n++) {
          const t = n / FPS;
          const p = (t - start) / d;
          const fade = i > 0 ? (t - start) / FADE_SECONDS : 1;
          if (fade < 1) {
            drawMoving(sceneCtx, bg, img, move, p);
            ctx.globalAlpha = 1;
            ctx.drawImage(prev, 0, 0);
            ctx.globalAlpha = fade;
            ctx.drawImage(sceneCanvas, 0, 0);
            ctx.globalAlpha = 1;
          } else {
            drawMoving(ctx, bg, img, move, p);
          }
          drawLogo(ctx, logo);
          // No forced key frame at scene starts: a key frame redraws the whole
          // picture from scratch, which looked blurry for a moment on her phone.
          await videoSource.add(t, 1 / FPS);
          frames++;
        }
        // Keep the scene's last look for the next scene's fade.
        drawMoving(prevCtx, bg, img, move, 1);
        img.close();
      } else {
        drawFrame(ctx, img, blurPx, logo);
        img.close();
        const pieces = Math.max(1, Math.ceil(d / MAX_HOLD_SECONDS));
        for (let k = 0; k < pieces; k++) {
          const t0 = start + (d * k) / pieces;
          const t1 = start + (d * (k + 1)) / pieces;
          // A key frame at every scene change keeps seeking sharp.
          await videoSource.add(t0, t1 - t0, k === 0 ? { keyFrame: true } : undefined);
          frames++;
        }
      }
      await audioSource.add(audio);
      opts.onProgress?.(i + 1, scenes.length);
    }
    await output.finalize();
  } catch (e) {
    await output.cancel().catch(() => {});
    throw e;
  } finally {
    logo?.bmp.close();
  }

  let video: Blob;
  if (disk) {
    // A File backed by the phone's storage: playing and saving it need no big copy in memory.
    video = new Blob([await disk.handle.getFile()], { type: 'video/mp4' });
  } else {
    const buffer = (output.target as BufferTarget).buffer;
    if (!buffer) throw new Error('The video came out empty.');
    video = new Blob([buffer], { type: 'video/mp4' });
  }
  if (!video.size) throw new Error('The video came out empty.');
  return {
    video,
    durations,
    frames,
    storage: disk ? 'disk' : 'memory',
    audioEncoder,
    timings: { totalMs: Math.round(performance.now() - started) },
  };
}

// Voices are mono; the video track is stereo like the server build.
function toStereo(buf: AudioBuffer): AudioBuffer {
  if (buf.numberOfChannels === CHANNELS && buf.sampleRate === SAMPLE_RATE) return buf;
  const out = new AudioBuffer({ length: buf.length, numberOfChannels: CHANNELS, sampleRate: SAMPLE_RATE });
  for (let c = 0; c < CHANNELS; c++) out.copyToChannel(buf.getChannelData(Math.min(c, buf.numberOfChannels - 1)), c);
  return out;
}
