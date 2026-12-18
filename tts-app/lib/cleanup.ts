import { list, del } from '@vercel/blob';

const ONE_DAY_MS = 24 * 60 * 60 * 1000;

// Deletes uploads and finished videos older than a day, so the free 1 GB of
// Blob storage never fills up. Best effort: errors are only logged.
export async function deleteOldBlobs(maxAgeMs = ONE_DAY_MS) {
  const cutoff = Date.now() - maxAgeMs;
  try {
    for (const prefix of ['inputs/', 'videos/']) {
      let cursor: string | undefined;
      do {
        const page = await list({ prefix, cursor, limit: 1000 });
        const old = page.blobs.filter((b) => new Date(b.uploadedAt).getTime() < cutoff).map((b) => b.url);
        if (old.length) await del(old);
        cursor = page.hasMore ? page.cursor : undefined;
      } while (cursor);
    }
  } catch (e) {
    console.error('Old blob cleanup failed:', e);
  }
}
