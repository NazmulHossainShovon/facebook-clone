import { NextResponse } from 'next/server';
import { promises as fs, createReadStream } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { put, del } from '@vercel/blob';
import { buildVideo, type FrameLogo } from '@/lib/video';
import { isOrientation, parsePlacement } from '@/lib/logo';
import { deleteOldBlobs } from '@/lib/cleanup';
import { isSignedIn, notSignedIn } from '@/lib/session';

// Vercel's free plan allows up to 300 seconds.
export const maxDuration = 300;

interface RenderItem {
  imageUrl: string;
  audioUrl: string;
}

const BLOB_HOST = '.blob.vercel-storage.com';

// A 116-scene, 22-minute video builds in about a minute (see README).
const MAX_SCENES = 200;
// Downloads at once: each is held in memory until written, and the free plan
// has 2 GB.
const DOWNLOADS_AT_ONCE = 16;

// Runs `fn` on every item, at most `limit` at a time, keeping the order.
async function mapLimited<T, R>(list: T[], limit: number, fn: (item: T, i: number) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(list.length);
  let next = 0;
  const worker = async () => {
    while (next < list.length) {
      const i = next++;
      out[i] = await fn(list[i], i);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, list.length) }, worker));
  return out;
}

function isBlobUrl(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && url.hostname.endsWith(BLOB_HOST);
  } catch {
    return false;
  }
}

async function download(url: string, dest: string) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Download failed (${res.status}) for ${url}`);
  await fs.writeFile(dest, Buffer.from(await res.arrayBuffer()));
}

function extOf(url: string, fallback: string) {
  const ext = path.extname(new URL(url).pathname).toLowerCase();
  return /^\.[a-z0-9]{2,5}$/.test(ext) ? ext : fallback;
}

export async function POST(req: Request) {
  if (!isSignedIn(req)) return notSignedIn();
  const started = Date.now();
  const body = await req.json().catch(() => ({}));
  const items: RenderItem[] = Array.isArray(body.items) ? body.items : [];

  if (items.length === 0 || items.length > MAX_SCENES) {
    return NextResponse.json({ error: { message: `Send between 1 and ${MAX_SCENES} items` } }, { status: 400 });
  }
  // Only fetch files from our own Blob store, never arbitrary URLs.
  if (!items.every((it) => isBlobUrl(it?.imageUrl) && isBlobUrl(it?.audioUrl))) {
    return NextResponse.json({ error: { message: 'Every item needs a Vercel Blob imageUrl and audioUrl' } }, { status: 400 });
  }
  const orientation = body.orientation === undefined ? 'vertical' : body.orientation;
  if (!isOrientation(orientation)) {
    return NextResponse.json({ error: { message: 'orientation must be vertical or landscape' } }, { status: 400 });
  }
  // Optional logo: a Blob URL plus where it goes (see lib/logo.ts).
  const logoUrl: string | undefined = body.logo?.url ?? undefined;
  const logoPlace = body.logo ? parsePlacement(body.logo, orientation) : null;
  if (body.logo && (!isBlobUrl(logoUrl) || !logoPlace)) {
    return NextResponse.json({ error: { message: 'logo needs a Vercel Blob url, x, y and width' } }, { status: 400 });
  }

  // Runs alongside the build; awaited before responding.
  const cleanup = deleteOldBlobs();
  const workDir = await fs.mkdtemp(path.join(os.tmpdir(), 'render-'));
  try {
    const scenes = await mapLimited(items, DOWNLOADS_AT_ONCE, async (it, i) => {
      const imagePath = path.join(workDir, `img-${i}${extOf(it.imageUrl, '.png')}`);
      const audioPath = path.join(workDir, `aud-${i}${extOf(it.audioUrl, '.mp3')}`);
      await Promise.all([download(it.imageUrl, imagePath), download(it.audioUrl, audioPath)]);
      return { imagePath, audioPath };
    });
    let logo: FrameLogo | undefined;
    if (logoUrl && logoPlace) {
      logo = { ...logoPlace, path: path.join(workDir, `logo${extOf(logoUrl, '.png')}`) };
      await download(logoUrl, logo.path);
    }
    const downloadedAt = Date.now();

    const result = await buildVideo(scenes, workDir, logo, orientation);
    // Stream the file in parts (multipart retries failed parts), instead of
    // holding the whole video in memory and sending it in one request.
    const { size: sizeBytes } = await fs.stat(result.outputPath);
    const blob = await put(`videos/reel-${Date.now()}.mp4`, createReadStream(result.outputPath), {
      access: 'public',
      contentType: 'video/mp4',
      addRandomSuffix: true,
      multipart: true,
    });

    // The inputs are no longer needed; free the storage.
    await del([...items.flatMap((it) => [it.imageUrl, it.audioUrl]), ...(logoUrl ? [logoUrl] : [])]).catch((e) =>
      console.error('Cleanup of inputs failed:', e),
    );

    return NextResponse.json({
      success: true,
      videoUrl: blob.url,
      downloadUrl: blob.downloadUrl,
      sizeBytes,
      durations: result.durations,
      totalSeconds: result.durations.reduce((a, b) => a + b, 0),
      timings: {
        downloadMs: downloadedAt - started,
        ...result.timings,
        totalMs: Date.now() - started,
      },
    });
  } catch (error) {
    console.error('Error in /api/render:', error);
    const message = error instanceof Error ? error.message : 'Render failed';
    return NextResponse.json({ error: { message } }, { status: 500 });
  } finally {
    await Promise.all([cleanup, fs.rm(workDir, { recursive: true, force: true })]);
  }
}
