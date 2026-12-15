import { Request, Response } from "express";
import asyncHandler from "express-async-handler";
import { UserModel } from "../models/userModel";
import { DubJob, DubJobModel } from "../models/dubJobModel";
import { keyFromObjectUrl } from "../services/s3Service";
import { DUB_UPLOAD_PREFIX } from "../services/dub/dubPipeline";
import { DUB_TOTAL_SLOTS, kickDubWorker } from "../services/dub/dubWorker";
import { isSupportedDubLanguage } from "../services/dub/voices";
import { DUBBED_VIDEO_DAYS } from "../utils/email";

interface DubRequestBody {
  s3Url?: string;
  targetLanguage?: string;
  voiceGender?: string;
}

// Dubs one user may have waiting or running at once, so one person can't fill the queue
export const MAX_ACTIVE_DUBS = 2;

const userIdOf = (req: Request) => (req.user as { _id?: string } | undefined)?._id;

// What the page sees of a job
const jobView = (job: DubJob) => ({
  id: job._id,
  // When the dubbed video is deleted from storage (see dubCleanup.ts)
  expiresAt:
    job.status === "done" && job.finishedAt
      ? new Date(new Date(job.finishedAt).getTime() + DUBBED_VIDEO_DAYS * 24 * 60 * 60 * 1000)
      : undefined,
  status: job.status,
  cancelRequested: job.cancelRequested || undefined,
  targetLanguage: job.targetLanguage,
  voiceGender: job.voiceGender,
  resultUrl: job.resultUrl,
  error: job.error,
  createdAt: job.createdAt,
  finishedAt: job.finishedAt,
});

// Guess for how long one dub takes, until there are finished dubs to measure
const DEFAULT_DUB_SECONDS = 120;

/** Average run time of the last 20 finished dubs, in seconds */
const averageDubSeconds = async () => {
  const recent = await DubJobModel.find({ status: "done", startedAt: { $exists: true }, finishedAt: { $exists: true } })
    .sort({ finishedAt: -1 })
    .limit(20)
    .select({ startedAt: 1, finishedAt: 1 })
    .lean<DubJob[]>();
  if (recent.length === 0) return DEFAULT_DUB_SECONDS;
  const total = recent.reduce((sum, j) => sum + (j.finishedAt!.getTime() - j.startedAt!.getTime()) / 1000, 0);
  return Math.max(10, total / recent.length);
};

/**
 * For waiting jobs: their place in line (1 = next) and a rough wait in seconds until they start.
 * The place counts older waiting jobs; fair turns may let a job start a little sooner.
 */
const addQueueInfo = async (jobs: DubJob[]) => {
  const views = jobs.map(jobView) as (ReturnType<typeof jobView> & { queuePosition?: number; waitSeconds?: number })[];
  if (!jobs.some((j) => j.status === "queued")) return views;
  const [running, average] = await Promise.all([
    DubJobModel.countDocuments({ status: "running" }),
    averageDubSeconds(),
  ]);
  await Promise.all(
    jobs.map(async (job, i) => {
      if (job.status !== "queued") return;
      const ahead = await DubJobModel.countDocuments({ status: "queued", createdAt: { $lt: job.createdAt } });
      // Jobs that must finish or start before this one can take a free slot
      const before = running + ahead;
      const rounds = before < DUB_TOTAL_SLOTS ? 0 : Math.floor((before - DUB_TOTAL_SLOTS) / DUB_TOTAL_SLOTS) + 1;
      views[i].queuePosition = ahead + 1;
      views[i].waitSeconds = Math.round(rounds * average);
    })
  );
  return views;
};

/** Saves a dub job for an uploaded video; the background worker runs it */
export const processS3Url = asyncHandler(async (req: Request, res: Response) => {
  const { s3Url, targetLanguage = "en", voiceGender = "female" } = req.body as DubRequestBody;
  const userId = userIdOf(req);
  if (!userId) {
    res.status(401).json({ success: false, message: "Unauthorized: No user information found" });
    return;
  }

  if (!s3Url) {
    res.status(400).json({ success: false, message: "S3 URL is required" });
    return;
  }
  // Only videos this user uploaded for dubbing: the server downloads whatever this points at,
  // and the upload folder is named after the uploader
  const sourceKey = keyFromObjectUrl(s3Url);
  if (!sourceKey || !sourceKey.startsWith(`${DUB_UPLOAD_PREFIX}/${userId}/`)) {
    res.status(400).json({ success: false, message: "This is not a video you uploaded for dubbing" });
    return;
  }
  if (!isSupportedDubLanguage(targetLanguage)) {
    res.status(400).json({ success: false, message: `Unsupported language: ${targetLanguage}` });
    return;
  }
  if (voiceGender !== "male" && voiceGender !== "female") {
    res.status(400).json({ success: false, message: "voiceGender must be male or female" });
    return;
  }

  const user = await UserModel.findById(userId);
  if (!user) {
    res.status(404).json({ success: false, message: "User not found" });
    return;
  }
  // The exact charge happens when the job runs; this only catches an empty balance early
  if ((user.secondsLeft ?? 0) <= 0) {
    res.status(403).json({
      success: false,
      message: "No video seconds remaining. Go to Pricing to purchase more.",
      secondsLeft: user.secondsLeft ?? 0,
    });
    return;
  }

  // The same video clicked twice: return the job already waiting, running or done
  const existing = await DubJobModel.findOne({
    user: userId,
    sourceKey,
    status: { $in: ["queued", "running", "done"] },
  }).lean<DubJob>();
  if (existing) {
    res.status(202).json({ success: true, job: jobView(existing) });
    return;
  }

  const active = await DubJobModel.countDocuments({ user: userId, status: { $in: ["queued", "running"] } });
  if (active >= MAX_ACTIVE_DUBS) {
    res.status(429).json({
      success: false,
      message: `You already have ${active} dubs waiting or running. Wait for one to finish, or cancel one.`,
    });
    return;
  }

  const job = await DubJobModel.create({ user: userId, sourceKey, targetLanguage, voiceGender });
  kickDubWorker();
  const [view] = await addQueueInfo([job.toObject()]);
  res.status(202).json({ success: true, job: view });
});

/** One of the user's dub jobs, with their current seconds balance */
export const getDubJob = asyncHandler(async (req: Request, res: Response) => {
  const userId = userIdOf(req);
  const job = await DubJobModel.findOne({ _id: req.params.id, user: userId })
    .lean<DubJob>()
    .catch(() => null); // an id that isn't a valid ObjectId
  if (!job) {
    res.status(404).json({ success: false, message: "Dub job not found" });
    return;
  }
  const user = await UserModel.findById(userId);
  const [view] = await addQueueInfo([job]);
  res.json({ success: true, job: view, secondsLeft: user?.secondsLeft ?? 0 });
});

/** The user's 10 most recent dub jobs, with their current seconds balance */
export const listDubJobs = asyncHandler(async (req: Request, res: Response) => {
  const userId = userIdOf(req);
  const jobs = await DubJobModel.find({ user: userId })
    .sort({ createdAt: -1 })
    .limit(10)
    .lean<DubJob[]>();
  const user = await UserModel.findById(userId);
  res.json({ success: true, jobs: await addQueueInfo(jobs), secondsLeft: user?.secondsLeft ?? 0 });
});

/**
 * Cancels one of the user's dubs. A waiting dub is cancelled at once; a running one is
 * stopped by its worker within a few seconds (and refunded). Finished dubs can't be cancelled.
 */
export const cancelDubJob = asyncHandler(async (req: Request, res: Response) => {
  const userId = userIdOf(req);
  const filter = { _id: req.params.id, user: userId };
  const job = await DubJobModel.findOne(filter)
    .lean<DubJob>()
    .catch(() => null); // an id that isn't a valid ObjectId
  if (!job) {
    res.status(404).json({ success: false, message: "Dub job not found" });
    return;
  }
  // Only change the job if it's still in the state we saw, so a finishing job isn't overwritten
  const updated =
    job.status === "queued"
      ? await DubJobModel.findOneAndUpdate(
          { ...filter, status: "queued" },
          { $set: { status: "cancelled", error: "You cancelled this dub.", finishedAt: new Date() } },
          { new: true }
        ).lean<DubJob>()
      : job.status === "running"
        ? await DubJobModel.findOneAndUpdate(
            { ...filter, status: "running" },
            { $set: { cancelRequested: true } },
            { new: true }
          ).lean<DubJob>()
        : null;
  if (!updated) {
    res.status(409).json({ success: false, message: "This dub has already finished" });
    return;
  }
  res.json({ success: true, job: jobView(updated) });
});
