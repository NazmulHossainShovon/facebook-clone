import { NextResponse } from 'next/server';
import { buildInstruction, DEFAULT_STYLE, withStyle } from '@/lib/prompts';
import { GEMINI_MODEL, generateJson } from '@/lib/gemini';
import { isSignedIn, notSignedIn } from '@/lib/session';
import { isOrientation } from '@/lib/logo';

export const maxDuration = 60;

export async function POST(req: Request) {
  if (!isSignedIn(req)) return notSignedIn();
  const body = await req.json().catch(() => ({}));
  const parts: string[] = Array.isArray(body.parts) ? body.parts.filter((p: unknown) => typeof p === 'string') : [];
  const style = typeof body.style === 'string' && body.style.trim() ? body.style.trim().slice(0, 500) : DEFAULT_STYLE;

  const orientation = isOrientation(body.orientation) ? body.orientation : 'vertical';

  if (parts.length === 0 || parts.length > 100) {
    return NextResponse.json({ error: { message: 'Send between 1 and 100 parts' } }, { status: 400 });
  }

  const result = await generateJson(
    buildInstruction(parts, style, orientation),
    { type: 'ARRAY', items: { type: 'STRING' } },
    0.7,
  );
  if (!result.ok) {
    return NextResponse.json({ error: { code: result.code, message: result.message } }, { status: result.status });
  }
  const prompts = result.value;
  if (!Array.isArray(prompts) || !prompts.every((p) => typeof p === 'string')) {
    return NextResponse.json({ error: { message: 'Gemini returned an unexpected answer; try again' } }, { status: 502 });
  }
  // Pad or trim so there is always exactly one prompt per part.
  const fixed = parts.map((_, i) => withStyle((prompts as string[])[i] ?? '', style, orientation));
  return NextResponse.json({ prompts: fixed, model: GEMINI_MODEL });
}
