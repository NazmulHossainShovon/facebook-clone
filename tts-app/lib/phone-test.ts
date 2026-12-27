// Made-up scenes for the "Phone test" on /video-test: detailed pictures and
// voice-like MP3s shaped like the real ones (Flow images, mono 24 kHz MP3s at
// 128 kbps from Google TTS), so a phone can be tested without any real files.
// Browser-only.

import { Mp3Encoder } from '@breezystack/lamejs';
import type { PhoneScene } from '@/lib/phone-video';

const VOICE_RATE = 24000;
// Cycled through: averages 7.5 s, so 160 scenes = about 20 minutes. Not whole
// seconds, like real voices, so scene timing is tested properly.
const VOICE_SECONDS = [6.37, 7.12, 7.88, 8.63];

// A busy picture (gradients, many shapes, a big number) so the encoder works
// about as hard as it would on a real painting.
async function makeImage(n: number, w = 768, h = 1376): Promise<Blob> {
  const canvas = new OffscreenCanvas(w, h);
  const ctx = canvas.getContext('2d')!;
  let seed = n * 9301 + 49297;
  const rnd = () => ((seed = (seed * 9301 + 49297) % 233280) / 233280);
  const g = ctx.createLinearGradient(0, 0, w, h);
  g.addColorStop(0, `hsl(${(n * 37) % 360} 60% 35%)`);
  g.addColorStop(1, `hsl(${(n * 37 + 120) % 360} 60% 15%)`);
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, w, h);
  for (let i = 0; i < 400; i++) {
    ctx.fillStyle = `hsla(${rnd() * 360} 70% ${30 + rnd() * 50}% / ${0.2 + rnd() * 0.5})`;
    ctx.beginPath();
    ctx.arc(rnd() * w, rnd() * h, 4 + rnd() * 60, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.fillStyle = '#fff';
  ctx.font = `bold ${Math.round(w / 3)}px sans-serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(String(n), w / 2, h / 2);
  return canvas.convertToBlob({ type: 'image/jpeg', quality: 0.9 });
}

// Speech-like sound: a wavering tone with syllable-shaped loudness.
function makeVoice(seconds: number): Blob {
  const total = Math.round(seconds * VOICE_RATE);
  const pcm = new Int16Array(total);
  let phase = 0;
  for (let i = 0; i < total; i++) {
    const t = i / VOICE_RATE;
    const pitch = 140 + 40 * Math.sin(t * 2.1) + 20 * Math.sin(t * 7.3);
    phase += (2 * Math.PI * pitch) / VOICE_RATE;
    const syllable = Math.max(0, Math.sin(t * Math.PI * 4)) ** 0.5;
    const s = (Math.sin(phase) + 0.5 * Math.sin(2 * phase) + 0.25 * Math.sin(3 * phase)) * syllable;
    pcm[i] = Math.round(s * 6000);
  }
  const enc = new Mp3Encoder(1, VOICE_RATE, 128);
  const chunks: BlobPart[] = [];
  for (let i = 0; i < total; i += 1152) {
    const out = enc.encodeBuffer(pcm.subarray(i, i + 1152));
    if (out.length) chunks.push(new Uint8Array(out));
  }
  const end = enc.flush();
  if (end.length) chunks.push(new Uint8Array(end));
  return new Blob(chunks, { type: 'audio/mpeg' });
}

/** Makes `count` scenes. Voices are made once per length and reused. */
export async function makeTestScenes(count: number, onProgress?: (done: number) => void): Promise<PhoneScene[]> {
  const voices = VOICE_SECONDS.map(makeVoice);
  const scenes: PhoneScene[] = [];
  for (let i = 0; i < count; i++) {
    scenes.push({ image: await makeImage(i + 1), audio: voices[i % voices.length] });
    onProgress?.(i + 1);
  }
  return scenes;
}
