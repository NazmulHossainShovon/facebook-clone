// Deletes old dub files from storage, once an hour:
// - uploads nobody dubbed (or whose dub failed) after a day
// - dubbed videos after DUBBED_VIDEO_DAYS
import { DubJobModel } from "../../models/dubJobModel";
import { deleteFromS3, listObjects } from "../s3Service";
import { DUBBED_VIDEO_DAYS } from "../../utils/email";
import { DUB_UPLOAD_PREFIX } from "./dubPipeline";

const HOUR_MS = 60 * 60 * 1000;
const UPLOAD_MAX_AGE_MS = 24 * HOUR_MS;
const DUBBED_MAX_AGE_MS = DUBBED_VIDEO_DAYS * 24 * HOUR_MS;

const removeOlderThan = async (prefix: string, maxAgeMs: number, keep: Set<string>) => {
  const cutoff = Date.now() - maxAgeMs;
  let removed = 0;
  for (const { key, lastModified } of await listObjects(prefix)) {
    if (lastModified.getTime() >= cutoff || keep.has(key)) continue;
    await deleteFromS3(key);
    removed++;
  }
  return removed;
};

export const cleanUpDubFiles = async (
  uploadMaxAgeMs = UPLOAD_MAX_AGE_MS,
  dubbedMaxAgeMs = DUBBED_MAX_AGE_MS
) => {
  // Never delete a video a job is still waiting on or working on
  const active = await DubJobModel.find({ status: { $in: ["queued", "running"] } }, { sourceKey: 1 }).lean();
  const keep = new Set(active.map((job) => job.sourceKey));

  const uploads = await removeOlderThan(`${DUB_UPLOAD_PREFIX}/`, uploadMaxAgeMs, keep);
  const dubbed = await removeOlderThan("dubbed/", dubbedMaxAgeMs, keep);
  if (uploads || dubbed) console.log(`[dub] cleanup removed ${uploads} old uploads and ${dubbed} old dubbed videos`);
};

/** Runs the cleanup now and then every hour: call once when the backend starts */
export const startDubCleanup = () => {
  const run = () => cleanUpDubFiles().catch((error) => console.error("[dub] cleanup failed:", error.message));
  void run();
  setInterval(run, HOUR_MS).unref();
};
