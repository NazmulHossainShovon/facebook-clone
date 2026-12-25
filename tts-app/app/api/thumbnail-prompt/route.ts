import { NextResponse } from 'next/server';
import { buildThumbnailInstruction, isThumbnail, THUMBNAIL_SCHEMA } from '@/lib/prompts';
import { GEMINI_MODEL, generateJson } from '@/lib/gemini';
import { isSignedIn, notSignedIn } from '@/lib/session';
import { isOrientation } from '@/lib/logo';

export const maxDuration = 60;

// Reads the whole story and returns one thumbnail: the kind of picture, the
// Bengali text to draw on it, the picture description, and a YouTube title,
// description and hashtags.
// The browser turns that into the final image prompt (see thumbnailPrompt).
export async function POST(req: Request) {
  if (!isSignedIn(req)) return notSignedIn();
  const body = await req.json().catch(() => ({}));
  const parts: string[] = Array.isArray(body.parts)
    ? body.parts.filter((p: unknown) => typeof p === 'string' && p.trim())
    : [];
  const orientation = isOrientation(body.orientation) ? body.orientation : 'vertical';
  const previous = isThumbnail(body.previous) ? body.previous : null;

  if (parts.length === 0) {
    return NextResponse.json({ error: { message: 'Add the story first' } }, { status: 400 });
  }

  // A little more variety than the story images, so "Try again" gives something new.
  const result = await generateJson(buildThumbnailInstruction(parts, orientation, previous), THUMBNAIL_SCHEMA, 0.9);
  if (!result.ok) {
    return NextResponse.json({ error: { code: result.code, message: result.message } }, { status: result.status });
  }
  if (!isThumbnail(result.value) || !result.value.text.trim() || !result.value.scene.trim()) {
    return NextResponse.json({ error: { message: 'Gemini returned an unexpected answer; try again' } }, { status: 502 });
  }
  const { kind, text, title, scene, description = '', hashtags = '' } = result.value;
  return NextResponse.json({
    thumbnail: {
      kind,
      text: text.trim(),
      title: title.trim(),
      scene: scene.trim(),
      description: description.trim(),
      hashtags: hashtags.trim(),
    },
    model: GEMINI_MODEL,
  });
}
