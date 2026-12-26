import { NextResponse } from 'next/server';
import { buildInstruction, buildLooksInstruction, DEFAULT_STYLE, PROMPT_BATCH_SIZE, withStyle } from '@/lib/prompts';
import { GEMINI_MODEL, generateJson } from '@/lib/gemini';
import { isSignedIn, notSignedIn } from '@/lib/session';
import { isOrientation } from '@/lib/logo';

// Vercel's free plan allows up to 300 seconds. Long scripts need a look-sheet
// call plus parallel batches.
export const maxDuration = 300;

const MAX_PARTS = 400;

export async function POST(req: Request) {
  if (!isSignedIn(req)) return notSignedIn();
  const body = await req.json().catch(() => ({}));
  const parts: string[] = Array.isArray(body.parts) ? body.parts.filter((p: unknown) => typeof p === 'string') : [];
  const style = typeof body.style === 'string' && body.style.trim() ? body.style.trim().slice(0, 500) : DEFAULT_STYLE;

  const orientation = isOrientation(body.orientation) ? body.orientation : 'vertical';

  if (parts.length === 0 || parts.length > MAX_PARTS) {
    return NextResponse.json({ error: { message: `Send between 1 and ${MAX_PARTS} parts` } }, { status: 400 });
  }

  const schema = { type: 'ARRAY', items: { type: 'STRING' } };
  let prompts: string[];

  if (parts.length <= PROMPT_BATCH_SIZE) {
    // Short script: one call, as before.
    const result = await generateJson(buildInstruction(parts, style, orientation), schema, 0.7);
    if (!result.ok) {
      return NextResponse.json({ error: { code: result.code, message: result.message } }, { status: result.status });
    }
    if (!Array.isArray(result.value) || !result.value.every((p) => typeof p === 'string')) {
      return NextResponse.json({ error: { message: 'Gemini returned an unexpected answer; try again' } }, { status: 502 });
    }
    prompts = result.value;
  } else {
    // Long script: first one look sheet, so every batch describes recurring
    // people and places the same way (skipped if it fails), then all batches
    // at the same time.
    const looksResult = await generateJson(buildLooksInstruction(parts), { type: 'STRING' }, 0.4);
    if (!looksResult.ok && looksResult.code === 'NO_KEY') {
      return NextResponse.json({ error: { code: looksResult.code, message: looksResult.message } }, { status: looksResult.status });
    }
    const looks = looksResult.ok && typeof looksResult.value === 'string' ? looksResult.value.trim().slice(0, 4000) : '';

    const ranges: { from: number; to: number }[] = [];
    for (let from = 0; from < parts.length; from += PROMPT_BATCH_SIZE) {
      ranges.push({ from, to: Math.min(from + PROMPT_BATCH_SIZE, parts.length) });
    }
    const batches = await Promise.all(
      ranges.map((r) => generateJson(buildInstruction(parts, style, orientation, { ...r, looks }), schema, 0.7)),
    );
    const failed = batches.find((b) => !b.ok);
    if (failed && !failed.ok) {
      return NextResponse.json({ error: { code: failed.code, message: failed.message } }, { status: failed.status });
    }
    prompts = [];
    batches.forEach((b, i) => {
      const value = b.ok && Array.isArray(b.value) ? b.value : [];
      const size = ranges[i].to - ranges[i].from;
      for (let j = 0; j < size; j++) prompts.push(typeof value[j] === 'string' ? value[j] : '');
    });
  }

  // Pad or trim so there is always exactly one prompt per part.
  const fixed = parts.map((_, i) => withStyle(prompts[i] ?? '', style, orientation));
  return NextResponse.json({ prompts: fixed, model: GEMINI_MODEL });
}
