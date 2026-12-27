// Builds the reel video inside the browser, on the phone itself, with the
// phone's own video/sound encoders (WebCodecs, via the mediabunny library).
// Nothing is uploaded: no Vercel Blob, no 300-second server limit.
//
// Same look as the server build (lib/video.ts): each image fitted in the
// middle over a blurred, zoomed copy of itself, optional logo on top, and each
// picture repeated about once a second instead of 30 times a second.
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

export interface PhoneBuildResult {
  video: Blob;
  durations: number[];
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
// Mostly still pictures, so a modest bitrate already looks sharp.
const VIDEO_BITRATE = 2_000_000;
const AUDIO_BITRATE = 128_000;
// Same softness as the server's boxblur=30:3.
const BLUR_PX = 30;

/** What this browser can do. Cheap: call it before offering the button. */
export async function checkPhoneSupport(orientation: Orientation = 'vertical'): Promise<PhoneSupport> {
  const webCodecs = typeof window !== 'undefined' && 'VideoEncoder' in window && 'AudioEncoder' in window;
  if (!webCodecs) return { webCodecs, video: false, nativeAac: false };
  const { w, h } = frameSize(orientation);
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

// Draws one frame: blurred cover background, the image fitted on top, then the logo.
function drawFrame(ctx: OffscreenCanvasRenderingContext2D, img: ImageBitmap, logo?: { bmp: ImageBitmap; p: LogoPlacement }) {
  const W = ctx.canvas.width;
  const H = ctx.canvas.height;
  const cover = Math.max(W / img.width, H / img.height);
  const fit = Math.min(W / img.width, H / img.height);
  ctx.fillStyle = '#000';
  ctx.fillRect(0, 0, W, H);
  ctx.filter = `blur(${BLUR_PX}px)`;
  // Draw a bit larger so the blur does not darken the edges.
  const cw = img.width * cover * 1.1;
  const ch = img.height * cover * 1.1;
  ctx.drawImage(img, (W - cw) / 2, (H - ch) / 2, cw, ch);
  ctx.filter = 'none';
  const fw = Math.round(img.width * fit);
  const fh = Math.round(img.height * fit);
  ctx.drawImage(img, Math.round((W - fw) / 2), Math.round((H - fh) / 2), fw, fh);
  if (logo) {
    const lh = Math.round((logo.p.width * logo.bmp.height) / logo.bmp.width);
    ctx.drawImage(logo.bmp, logo.p.x, logo.p.y, logo.p.width, lh);
  }
}

export async function buildVideoOnPhone(
  scenes: PhoneScene[],
  opts: {
    orientation?: Orientation;
    logo?: PhoneLogo;
    onProgress?: (done: number, total: number) => void;
  } = {},
): Promise<PhoneBuildResult> {
  const started = performance.now();
  const orientation = opts.orientation ?? 'vertical';
  const { w, h } = frameSize(orientation);
  const support = await checkPhoneSupport(orientation);
  if (!support.webCodecs) throw new Error('This browser cannot build videos (no WebCodecs). Use an up-to-date Chrome.');
  if (!support.video) throw new Error(`This phone cannot make H.264 video at ${w}x${h}.`);
  const audioEncoder = await ensureAac();

  const canvas = new OffscreenCanvas(w, h);
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Could not draw frames (no 2D canvas).');

  const output = new Output({ format: new Mp4OutputFormat({ fastStart: 'in-memory' }), target: new BufferTarget() });
  const videoSource = new CanvasSource(canvas, {
    codec: 'avc',
    bitrate: VIDEO_BITRATE,
    // Pictures are held for up to a second, so this is a key frame every few pictures.
    keyFrameInterval: 2,
  });
  const audioSource = new AudioBufferSource({ codec: 'aac', bitrate: AUDIO_BITRATE });
  output.addVideoTrack(videoSource);
  output.addAudioTrack(audioSource);
  await output.start();

  // Decodes MP3s to 44.1 kHz; stereo is made below.
  const audioCtx = new OfflineAudioContext(CHANNELS, 1, SAMPLE_RATE);
  const logo = opts.logo ? { bmp: await createImageBitmap(opts.logo.image), p: opts.logo } : undefined;
  const durations: number[] = [];
  // Video time follows the exact number of audio samples written, so pictures
  // never drift away from the voices over a long video.
  let samplesSoFar = 0;

  try {
    for (let i = 0; i < scenes.length; i++) {
      const decoded = await audioCtx.decodeAudioData(await scenes[i].audio.arrayBuffer());
      const audio = toStereo(decoded);
      const start = samplesSoFar / SAMPLE_RATE;
      samplesSoFar += audio.length;
      const d = audio.length / SAMPLE_RATE;
      durations.push(d);

      const img = await createImageBitmap(scenes[i].image);
      drawFrame(ctx, img, logo);
      img.close();

      const pieces = Math.max(1, Math.ceil(d / MAX_HOLD_SECONDS));
      for (let k = 0; k < pieces; k++) {
        const t0 = start + (d * k) / pieces;
        const t1 = start + (d * (k + 1)) / pieces;
        // A key frame at every scene change keeps seeking sharp.
        await videoSource.add(t0, t1 - t0, k === 0 ? { keyFrame: true } : undefined);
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

  const buffer = (output.target as BufferTarget).buffer;
  if (!buffer) throw new Error('The video came out empty.');
  return {
    video: new Blob([buffer], { type: 'video/mp4' }),
    durations,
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
