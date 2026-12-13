import { Request, Response } from "express";
import asyncHandler from "express-async-handler";
import { UserModel } from "../models/userModel";
import { DubJob, DubJobModel } from "../models/dubJobModel";
import { keyFromObjectUrl } from "../services/s3Service";
import { DUB_UPLOAD_PREFIX } from "../services/dub/dubPipeline";
import { kickDubWorker } from "../services/dub/dubWorker";
import { isSupportedDubLanguage } from "../services/dub/voices";
import { DUBBED_VIDEO_DAYS } from "../utils/email";

interface DubRequestBody {
  s3Url?: string;
  targetLanguage?: string;
  voiceGender?: string;
}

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
  targetLanguage: job.targetLanguage,
  voiceGender: job.voiceGender,
  resultUrl: job.resultUrl,
  error: job.error,
  createdAt: job.createdAt,
  finishedAt: job.finishedAt,
});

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

  const job = await DubJobModel.create({ user: userId, sourceKey, targetLanguage, voiceGender });
  kickDubWorker();
  res.status(202).json({ success: true, job: jobView(job.toObject()) });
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
  res.json({ success: true, job: jobView(job), secondsLeft: user?.secondsLeft ?? 0 });
});

/** The user's 10 most recent dub jobs */
export const listDubJobs = asyncHandler(async (req: Request, res: Response) => {
  const jobs = await DubJobModel.find({ user: userIdOf(req) })
    .sort({ createdAt: -1 })
    .limit(10)
    .lean<DubJob[]>();
  res.json({ success: true, jobs: jobs.map(jobView) });
});
