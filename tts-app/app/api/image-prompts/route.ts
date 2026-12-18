import { NextResponse } from 'next/server';
import { buildInstruction } from '@/lib/prompts';

export const maxDuration = 60;

// Uses the Gemini API free tier (a Google AI Studio key), not Vertex AI.
const MODEL = process.env.GEMINI_MODEL || 'gemini-2.5-flash';

export async function POST(req: Request) {
  const body = await req.json().catch(() => ({}));
  const parts: string[] = Array.isArray(body.parts) ? body.parts.filter((p: unknown) => typeof p === 'string') : [];
  const style = typeof body.style === 'string' && body.style.trim() ? body.style.trim().slice(0, 500) : 'photorealistic, cinematic lighting';

  if (parts.length === 0 || parts.length > 100) {
    return NextResponse.json({ error: { message: 'Send between 1 and 100 parts' } }, { status: 400 });
  }

  const key = process.env.GEMINI_API_KEY;
  if (!key) {
    return NextResponse.json(
      { error: { code: 'NO_KEY', message: 'GEMINI_API_KEY is not set on the server' } },
      { status: 501 },
    );
  }

  const res = await fetch(
    `https://generativelanguage.googleapis.com/v1beta/models/${MODEL}:generateContent`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
      body: JSON.stringify({
        contents: [{ role: 'user', parts: [{ text: buildInstruction(parts, style) }] }],
        generationConfig: {
          responseMimeType: 'application/json',
          responseSchema: { type: 'ARRAY', items: { type: 'STRING' } },
          temperature: 0.7,
        },
      }),
    },
  );
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    return NextResponse.json(
      { error: { message: data.error?.message || `Gemini request failed (${res.status})` } },
      { status: res.status },
    );
  }

  let prompts: unknown;
  try {
    prompts = JSON.parse(data.candidates?.[0]?.content?.parts?.[0]?.text ?? '');
  } catch {
    prompts = null;
  }
  if (!Array.isArray(prompts) || !prompts.every((p) => typeof p === 'string')) {
    return NextResponse.json({ error: { message: 'Gemini returned an unexpected answer; try again' } }, { status: 502 });
  }
  // Pad or trim so there is always exactly one prompt per part.
  const fixed = parts.map((_, i) => (prompts as string[])[i] ?? '');
  return NextResponse.json({ prompts: fixed, model: MODEL });
}
