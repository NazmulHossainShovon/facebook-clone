// Removes the faint hiss ("jhir jhir") that Gemini-TTS leaves in the pauses
// between sentences. Some takes come back with silent pauses, others with a
// quiet noise around -55 to -70 dB that can be heard when the speaker stops.
//
// The quiet stretches are faded to true silence; the speech itself is not
// changed. Everything is measured against the loudness of the voice in the
// same clip, so a quiet take is treated the same as a loud one.
//
// Works on samples from -1 to 1, in place, on the server and in the browser.

const FRAME_SECONDS = 0.01;
// A frame this close to the voice's normal loudness is speech.
const SPEECH_DB = -32;
// Next to speech, anything louder than this still belongs to the word (the
// soft end of a vowel, a light "s"), so word endings are not cut off.
const TAIL_DB = -42;
// A word's tail is followed for at most this long.
const MAX_TAIL_SECONDS = 0.25;
// Always kept around speech, then faded, so nothing starts or stops abruptly.
const KEEP_SECONDS = 0.03;
const FADE_SECONDS = 0.04;
// Shorter gaps are part of normal speech (the stop inside "ক্ক"): left alone.
const MIN_PAUSE_SECONDS = 0.15;

export function silencePauses(samples: Float32Array, sampleRate: number): void {
  const size = Math.max(1, Math.round(sampleRate * FRAME_SECONDS));
  const count = Math.ceil(samples.length / size);
  if (count < 3) return;

  const level = new Float32Array(count);
  for (let f = 0; f < count; f++) {
    const end = Math.min(samples.length, (f + 1) * size);
    let sum = 0;
    for (let i = f * size; i < end; i++) sum += samples[i] * samples[i];
    level[f] = Math.sqrt(sum / (end - f * size));
  }
  // The voice's normal loudness: the 90th percentile of the non-silent frames.
  const heard = level.filter((v) => v > 1e-5).sort();
  if (!heard.length) return;
  const loud = heard[Math.floor(heard.length * 0.9)];
  const speech = loud * 10 ** (SPEECH_DB / 20);
  const tail = loud * 10 ** (TAIL_DB / 20);

  // Mark speech, then follow each word outwards while it is still audible.
  const keep = new Uint8Array(count);
  const maxTail = Math.round(MAX_TAIL_SECONDS / FRAME_SECONDS);
  for (let f = 0; f < count; f++) {
    if (level[f] < speech) continue;
    keep[f] = 1;
    for (const step of [-1, 1]) {
      for (let n = 1, g = f + step; n <= maxTail && level[g] >= tail && level[g] < speech; n++, g += step) keep[g] = 1;
    }
  }

  const pad = Math.round(KEEP_SECONDS * sampleRate);
  const fade = Math.round(FADE_SECONDS * sampleRate);
  for (let f = 0; f < count; ) {
    if (keep[f]) {
      f++;
      continue;
    }
    let g = f;
    while (g < count && !keep[g]) g++;
    const atStart = f === 0;
    const atEnd = g === count;
    if (atStart || atEnd || (g - f) * FRAME_SECONDS >= MIN_PAUSE_SECONDS) {
      const from = atStart ? 0 : f * size + pad;
      const to = atEnd ? samples.length : g * size - pad;
      for (let i = Math.max(0, from); i < to; i++) {
        const out = atStart ? 0 : 1 - (i - from) / fade;
        const back = atEnd ? 0 : 1 - (to - i) / fade;
        samples[i] *= Math.max(0, out, back);
      }
    }
    f = g;
  }
}
