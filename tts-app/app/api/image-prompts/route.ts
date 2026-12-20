import { NextResponse } from 'next/server';
import { buildInstruction, DEFAULT_STYLE, withStyle } from '@/lib/prompts';
import { getGoogleAccessToken } from '@/lib/auth';
import { isSignedIn, notSignedIn } from '@/lib/session';
import { isOrientation } from '@/lib/logo';

export const maxDuration = 60;

// Same model on both the free Gemini API and Vertex AI.
const MODEL = process.env.GEMINI_MODEL || 'gemini-2.5-flash';

export async function POST(req: Request) {
  if (!isSignedIn(req)) return notSignedIn();
  const body = await req.json().catch(() => ({}));
  const parts: string[] = Array.isArray(body.parts) ? body.parts.filter((p: unknown) => typeof p === 'string') : [];
  const style = typeof body.style === 'string' && body.style.trim() ? body.style.trim().slice(0, 500) : DEFAULT_STYLE;

  const orientation = isOrientation(body.orientation) ? body.orientation : 'vertical';

  if (parts.length === 0 || parts.length > 100) {
    return NextResponse.json({ error: { message: 'Send between 1 and 100 parts' } }, { status: 400 });
  }

  const request = JSON.stringify({
    contents: [{ role: 'user', parts: [{ text: buildInstruction(parts, style, orientation) }] }],
    generationConfig: {
      responseMimeType: 'application/json',
      responseSchema: { type: 'ARRAY', items: { type: 'STRING' } },
      temperature: 0.7,
    },
  });

  // 1) A Google AI Studio key uses the free tier.
  // 2) Otherwise, Vertex AI with the same Google login the voices use
  //    (billed to that Google Cloud project; well under 1 cent per video).
  const key = process.env.GEMINI_API_KEY;
  let res: Response;
  try {
    if (key) {
      res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${MODEL}:generateContent`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
        body: request,
      });
    } else {
      const project = process.env.GOOGLE_CLOUD_PROJECT;
      if (!project) {
        return NextResponse.json(
          { error: { code: 'NO_KEY', message: 'Set GEMINI_API_KEY or GOOGLE_CLOUD_PROJECT on the server' } },
          { status: 501 },
        );
      }
      const token = await getGoogleAccessToken();
      res = await fetch(
        `https://aiplatform.googleapis.com/v1/projects/${project}/locations/global/publishers/google/models/${MODEL}:generateContent`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${token}`,
            'x-goog-user-project': project,
          },
          body: request,
        },
      );
    }
  } catch (e) {
    const message = e instanceof Error ? e.message : 'Could not reach Gemini';
    return NextResponse.json({ error: { message } }, { status: 502 });
  }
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
  const fixed = parts.map((_, i) => withStyle((prompts as string[])[i] ?? '', style, orientation));
  return NextResponse.json({ prompts: fixed, model: MODEL });
}
