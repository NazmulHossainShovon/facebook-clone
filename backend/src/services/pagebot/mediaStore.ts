/**
 * Keeps our own copy of customer files (photos, videos, voice, files, and the photos of ads and
 * shared posts), because Facebook's links stop working after a while.
 *
 * - A message's files are copied in the background right after it is saved, so replies are not slowed.
 * - The copies go to the private bucket (STORAGE_PRIVATE_BUCKET): the Inbox and the AI read them
 *   through short-lived signed links.
 * - Copies are deleted after PAGEBOT_MEDIA_KEEP_DAYS (90) days, videos after PAGEBOT_VIDEO_KEEP_DAYS (30).
 *   The message stays; its attachment is marked `removed`.
 * - An hourly job also copies files that were missed (a restart, a failed download) while
 *   Facebook's link may still work, and runs the cleanup.
 *
 * Storage is whatever S3-compatible store s3Service points at (local SeaweedFS in dev; Backblaze B2,
 * R2 or S3 on a server), so nothing here changes between them.
 */
import { safeGet } from "./safeFetch";
import { Transform } from "stream";
import mongoose from "mongoose";
import { IPagebotAttachment, IPagebotMessage, PagebotMessage } from "../../models/pagebotConversationModel";
import {
  deleteFromS3,
  deleteObjectsWithPrefix,
  generateS3Key,
  getPresignedDownloadUrl,
  privateBucket,
  uploadStreamToS3,
} from "../s3Service";
import { MAX_VIDEO_BYTES } from "./videoFrames";

const DAY_MS = 24 * 60 * 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;
/** Biggest photo, voice clip or file we copy (videos may be up to MAX_VIDEO_BYTES). */
export const MAX_STORED_FILE_BYTES = 25 * 1024 * 1024;
/** How many times the hourly job retries a file it could not copy. */
export const MAX_STORE_TRIES = 3;
/** The hourly job only looks for missed files this far back (Facebook's links are dead by then). */
const CATCH_UP_DAYS = 14;
/** At most this many messages are queued by one hourly run. */
export const MAX_CATCH_UP_PER_RUN = 500;
/** How many copies run at the same time (each is a stream, so memory stays small). */
const PARALLEL_COPIES = 2;
const DOWNLOAD_TIMEOUT_MS = 120_000;
const MEDIA_TYPES = ["image", "video", "audio", "file"];

const days = (name: string, fallback: number) => {
  const n = Number(process.env[name]);
  return Number.isFinite(n) && n > 0 ? n : fallback;
};
export const mediaKeepDays = () => days("PAGEBOT_MEDIA_KEEP_DAYS", 90);
export const videoKeepDays = () => days("PAGEBOT_VIDEO_KEEP_DAYS", 30);
const keepDaysFor = (a: { type: string }) => (a.type === "video" ? videoKeepDays() : mediaKeepDays());

/** Turned off with PAGEBOT_STORE_MEDIA=false (then only Facebook's links are kept). */
const enabled = () => process.env.PAGEBOT_STORE_MEDIA !== "false";

/** The file at `url` should be copied (a customer file, not one of our own product photos). */
const copiesUrl = (a: IPagebotAttachment) =>
  MEDIA_TYPES.includes(a.type) && Boolean(a.url) && !a.storedKey && !a.removed;
/** An ad's or a shared post's photo. A "link" attachment's photo is our own product photo already. */
const copiesImage = (a: IPagebotAttachment) =>
  !MEDIA_TYPES.includes(a.type) && a.type !== "link" && Boolean(a.imageUrl) && !a.storedImageKey && !a.removed;
const needsCopy = (a: IPagebotAttachment) =>
  (copiesUrl(a) || copiesImage(a)) && (a.storeTries || 0) < MAX_STORE_TRIES;

const folder = (m: Pick<IPagebotMessage, "shopId" | "conversationId">) => `pagebot/${m.shopId}/${m.conversationId}`;
export const shopMediaPrefix = (shopId: mongoose.Types.ObjectId | string) => `pagebot/${shopId}/`;

/** Streams a file from Facebook into storage, stopping once it passes maxBytes. Returns its key. */
async function copyToStorage(url: string, prefix: string, maxBytes: number): Promise<string> {
  const res = await safeGet(url, {
    responseType: "stream",
    timeout: DOWNLOAD_TIMEOUT_MS,
    headers: { "User-Agent": "PageBot/1.0 (shop assistant; keeps a copy of customer media)" },
  });
  if (Number(res.headers["content-length"]) > maxBytes) {
    res.data.destroy?.();
    throw new Error("file is too big");
  }
  let bytes = 0;
  const limit = new Transform({
    transform(chunk, _encoding, done) {
      bytes += chunk.length;
      done(bytes > maxBytes ? new Error("file is too big") : null, chunk);
    },
  });
  res.data.on?.("error", (error: Error) => limit.destroy(error));
  const type = String(res.headers["content-type"] || "application/octet-stream").split(";")[0].trim();
  const key = await generateS3Key(prefix);
  await uploadStreamToS3(res.data.pipe(limit), key, type, privateBucket);
  return key;
}

/**
 * Copies a saved message's files to storage. Each attachment is saved on its own, so a file that
 * fails doesn't undo the others; it counts a try and the hourly job retries it.
 */
/**
 * The message was deleted while its file was copying (its shop was deleted): delete the copies just
 * made, or they'd stay in storage with nothing pointing at them (B5). True when that happened.
 */
async function droppedIfGone(matched: number, set: Record<string, unknown>): Promise<boolean> {
  if (matched) return false;
  for (const key of Object.values(set)) {
    await deleteFromS3(String(key), privateBucket).catch((error) =>
      console.warn(`[pagebot] could not delete a copy of a deleted message's file: ${error?.message}`)
    );
  }
  return true;
}

export async function storeMessageMedia(messageId: mongoose.Types.ObjectId): Promise<void> {
  const message = await PagebotMessage.findById(messageId);
  if (!message) return;
  for (let i = 0; i < message.attachments.length; i++) {
    const a = message.attachments[i];
    if (!needsCopy(a)) continue;
    const set: Record<string, unknown> = {};
    try {
      if (copiesUrl(a)) {
        set[`attachments.${i}.storedKey`] = await copyToStorage(
          a.url,
          folder(message),
          a.type === "video" ? MAX_VIDEO_BYTES : MAX_STORED_FILE_BYTES
        );
      }
      if (copiesImage(a)) {
        set[`attachments.${i}.storedImageKey`] = await copyToStorage(a.imageUrl!, folder(message), MAX_STORED_FILE_BYTES);
      }
      const saved = await PagebotMessage.updateOne({ _id: message._id }, { $set: set });
      if (await droppedIfGone(saved.matchedCount, set)) return;
    } catch (error: any) {
      console.warn(`[pagebot] could not keep a copy of a customer ${a.type}: ${error?.message}`);
      // A copy made before the failure (the file, but not the post photo) is still kept
      const saved = await PagebotMessage.updateOne({ _id: message._id }, { $set: set, $inc: { [`attachments.${i}.storeTries`]: 1 } });
      if (await droppedIfGone(saved.matchedCount, set)) return;
    }
  }
}

// --- background queue ---------------------------------------------------------------------------

const queue: mongoose.Types.ObjectId[] = [];
const queued = new Set<string>();
let running = 0;
let idle: Promise<void> = Promise.resolve();
let markIdle: () => void = () => undefined;

function pump() {
  while (running < PARALLEL_COPIES && queue.length) {
    const id = queue.shift()!;
    running++;
    storeMessageMedia(id)
      .catch((error) => console.warn(`[pagebot] keeping customer media failed: ${error?.message}`))
      .finally(() => {
        queued.delete(String(id));
        running--;
        if (!running && !queue.length) markIdle();
        pump();
      });
  }
}

/** Queues a just-saved message for copying, if it has files to copy. Never throws, never waits. */
export function queueMediaCopy(message: Pick<IPagebotMessage, "_id" | "attachments">): void {
  if (!enabled() || !message.attachments.some(needsCopy) || queued.has(String(message._id))) return;
  if (!running && !queue.length) idle = new Promise((resolve) => (markIdle = resolve));
  queued.add(String(message._id));
  queue.push(message._id);
  pump();
}

/** Resolves once every queued copy has finished (for tests and the hourly job). */
export const mediaCopiesSettled = () => idle;

// --- links for the Inbox and the AI ----------------------------------------------------------------

/**
 * The attachment as the Inbox should show it: our copies become short-lived private links. Storage
 * keys and retry counts are internal and left out.
 */
export async function attachmentForInbox(a: IPagebotAttachment): Promise<IPagebotAttachment> {
  const { storedKey, storedImageKey, storeTries: _tries, ...shown } = a;
  if (storedKey) shown.url = await getPresignedDownloadUrl(storedKey).catch(() => shown.url);
  if (storedImageKey) shown.imageUrl = await getPresignedDownloadUrl(storedImageKey).catch(() => shown.imageUrl);
  return shown;
}

/** A link to our copy of the attachment's file (or its photo), when we have one. */
export async function storedUrl(a: IPagebotAttachment, which: "url" | "imageUrl" = "url"): Promise<string | undefined> {
  const key = which === "url" ? a.storedKey : a.storedImageKey;
  return key ? getPresignedDownloadUrl(key).catch(() => undefined) : undefined;
}

// --- deleting -----------------------------------------------------------------------------------

/** Deletes copies older than the keep period. Returns how many files were deleted. */
export async function removeExpiredMedia(now = Date.now()): Promise<number> {
  // The shorter period first finds every candidate; each attachment is then checked against its own
  const cutoff = new Date(now - Math.min(mediaKeepDays(), videoKeepDays()) * DAY_MS);
  // A cursor reads the messages a batch at a time, so a big backlog doesn't fill memory (G19)
  const messages = PagebotMessage.find({
    createdAt: { $lt: cutoff },
    $or: [{ "attachments.storedKey": { $exists: true } }, { "attachments.storedImageKey": { $exists: true } }],
  })
    .select("createdAt attachments")
    .cursor();
  let removed = 0;
  for await (const m of messages) {
    const set: Record<string, unknown> = {};
    const unset: Record<string, ""> = {};
    m.attachments.forEach((a, i) => {
      if (!a.storedKey && !a.storedImageKey) return;
      if (m.createdAt.getTime() >= now - keepDaysFor(a) * DAY_MS) return;
      set[`attachments.${i}.removed`] = true;
      unset[`attachments.${i}.storedKey`] = "";
      unset[`attachments.${i}.storedImageKey`] = "";
    });
    if (!Object.keys(set).length) continue;
    for (const [field] of Object.entries(set)) {
      const a = m.attachments[Number(field.split(".")[1])];
      for (const key of [a.storedKey, a.storedImageKey]) {
        if (!key) continue;
        await deleteFromS3(key, privateBucket);
        removed++;
      }
    }
    await PagebotMessage.updateOne({ _id: m._id }, { $set: set, $unset: unset });
  }
  return removed;
}

/** Deletes every stored file of a shop (when the shop is deleted or the demo shop replaced). */
/** Deletes all of a shop's stored customer files. False when storage refused (the caller retries later). */
export async function deleteShopMedia(shopId: mongoose.Types.ObjectId | string): Promise<boolean> {
  try {
    await deleteObjectsWithPrefix(shopMediaPrefix(shopId), privateBucket);
    return true;
  } catch (error: any) {
    console.warn(`[pagebot] could not delete a shop's stored media: ${error?.message}`);
    return false;
  }
}

// --- hourly job ---------------------------------------------------------------------------------

/** Queues recent messages whose files were never copied (a restart, a failed download). */
export async function catchUpMissedCopies(now = Date.now()): Promise<number> {
  if (!enabled()) return 0;
  // Only messages with a file still to copy, read a batch at a time (G19). The exact check is needsCopy.
  const messages = PagebotMessage.find({
    createdAt: { $gte: new Date(now - CATCH_UP_DAYS * DAY_MS) },
    attachments: {
      $elemMatch: {
        removed: { $ne: true },
        storeTries: { $not: { $gte: MAX_STORE_TRIES } },
        $or: [
          { type: { $in: MEDIA_TYPES }, url: { $nin: [null, ""] }, storedKey: { $exists: false } },
          { type: { $nin: [...MEDIA_TYPES, "link"] }, imageUrl: { $nin: [null, ""] }, storedImageKey: { $exists: false } },
        ],
      },
    },
  })
    .select("attachments")
    .cursor();
  let count = 0;
  for await (const m of messages) {
    if (!m.attachments.some(needsCopy)) continue;
    queueMediaCopy(m);
    // The rest waits for the next hour, so the queue (ids in memory) stays small
    if (++count >= MAX_CATCH_UP_PER_RUN) break;
  }
  await messages.close();
  return count;
}

/** Copies missed files and deletes expired ones, now and then every hour: call once at startup. */
export function startMediaJobs(): void {
  let busy = false;
  const run = async () => {
    // A run that takes over an hour (a huge backlog) must not start a second one beside it
    if (busy) return;
    busy = true;
    try {
      // Deleting first: it used to wait for every copy to finish, so a busy queue kept postponing it (G19).
      // The two never touch the same files: copies are of the last 14 days, deletes of 30+ days.
      const removed = await removeExpiredMedia();
      const missed = await catchUpMissedCopies();
      if (missed || removed) console.log(`[pagebot] media: ${missed} message(s) copied late, ${removed} old file(s) deleted`);
    } catch (error: any) {
      console.error("[pagebot] media job failed:", error?.message);
    } finally {
      busy = false;
    }
  };
  void run();
  setInterval(run, HOUR_MS).unref();
}
