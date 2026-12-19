import { NextResponse } from 'next/server';
import { handleUpload, type HandleUploadBody } from '@vercel/blob/client';
import { isSignedIn, notSignedIn } from '@/lib/session';

// Gives the browser a short-lived token so it can upload images/audio
// straight to Vercel Blob (this skips Vercel's 4.5 MB request limit).
export async function POST(request: Request) {
  if (!isSignedIn(request)) return notSignedIn();
  const body = (await request.json()) as HandleUploadBody;
  try {
    const result = await handleUpload({
      body,
      request,
      onBeforeGenerateToken: async () => ({
        allowedContentTypes: ['image/*', 'audio/*'],
        maximumSizeInBytes: 25 * 1024 * 1024,
        addRandomSuffix: true,
      }),
    });
    return NextResponse.json(result);
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Upload failed';
    return NextResponse.json({ error: { message } }, { status: 400 });
  }
}
