import { del } from '@vercel/blob';
import { isSignedIn, notSignedIn } from '@/lib/session';

// Called by the Reel Maker once the finished video is saved on the phone,
// so the MP4 does not sit in Blob storage. Only deletes files under videos/.
export async function POST(req: Request) {
  if (!isSignedIn(req)) return notSignedIn();
  const body = await req.json().catch(() => ({}));
  const value: unknown = body?.url;
  let url: URL;
  try {
    url = new URL(String(value));
  } catch {
    return Response.json({ error: { message: 'Bad url' } }, { status: 400 });
  }
  if (
    url.protocol !== 'https:' ||
    !url.hostname.endsWith('.blob.vercel-storage.com') ||
    !url.pathname.startsWith('/videos/')
  ) {
    return Response.json({ error: { message: 'Not a video blob' } }, { status: 400 });
  }
  await del(url.origin + url.pathname);
  return Response.json({ deleted: true });
}
