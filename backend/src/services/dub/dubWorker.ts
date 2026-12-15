// Runs saved dub jobs in the background, a few at a time per backend process.
// Jobs live in MongoDB, so a restart doesn't lose them: a job whose worker stopped
// sending heartbeats is refunded and put back in the queue.
import { DubJob, DubJobModel } from "../../models/dubJobModel";
import { UserModel } from "../../models/userModel";
import { deleteFromS3, keyFromObjectUrl } from "../s3Service";
import { sendMergedVideoEmail } from "../../utils/email";
import { dubVideo } from "./dubPipeline";
import { DubError } from "./dubErrors";
import { VoiceGender } from "./voices";
import { runWithAbortSignal } from "./dubAbort";

// A job is tried at most this many times (a restart mid-dub counts as a try)
const MAX_ATTEMPTS = 2;
const HEARTBEAT_MS = 20_000;
// How often a running job checks whether the user asked to cancel it
const CANCEL_CHECK_MS = 5_000;
// No heartbeat for this long means the worker running the job is gone
const STALE_MS = 90_000;
// Longest a single dub may run before it's stopped and refunded, so one stuck dub
// (a hung ffmpeg or Piper, endless retries) can't block the queue forever
const DUB_TIMEOUT_MS = Number(process.env.DUB_TIMEOUT_MINUTES || 15) * 60_000;
const timeLimitText =
  DUB_TIMEOUT_MS >= 60_000 ? `${Math.round(DUB_TIMEOUT_MS / 60_000)} minutes` : `${Math.round(DUB_TIMEOUT_MS / 1000)} seconds`;
// How often to look for new jobs and for stale ones. A job saved on a web-only server
// (DUB_WORKER=off) is only found this way, so this is also its longest wait for a free worker.
const TICK_MS = 5_000;

const CANCELLED_MESSAGE = "You cancelled this dub. You were not charged.";

// Dubs one backend runs at the same time. Most of a dub is waiting on Gemini and the voice
// service, so a few at once is cheap; more would hit Gemini's per-minute limit and use more RAM.
export const DUB_CONCURRENCY = Math.max(1, Math.floor(Number(process.env.DUB_CONCURRENCY) || 2));
// DUB_WORKER=off makes this a web-only server: it saves jobs but never runs them,
// so slow dubs can't slow its web requests. Servers with the worker on pick the jobs up.
export const DUB_WORKER_ON = process.env.DUB_WORKER !== "off";
// Dub slots across all workers, for the wait estimate (default: this server's own)
export const DUB_TOTAL_SLOTS = Math.max(1, Math.floor(Number(process.env.DUB_TOTAL_SLOTS) || DUB_CONCURRENCY));

let runningCount = 0;
let claiming = false;
let kickedWhileClaiming = false;

const refund = async (userId: string, seconds: number) => {
  if (seconds <= 0) return;
  await UserModel.updateOne({ _id: userId }, { $inc: { secondsLeft: seconds } }).catch((error) =>
    console.error(`[dub] could not refund ${seconds}s to user ${userId}:`, error)
  );
};

const runJob = async (job: DubJob) => {
  const jobId = job._id!;
  // Raised at the time limit or when the user cancels: kills ffmpeg/Piper and cancels requests of this dub
  const stop = new AbortController();
  const heartbeat = setInterval(() => {
    DubJobModel.updateOne({ _id: jobId }, { $set: { heartbeatAt: new Date() } }).catch(() => undefined);
  }, HEARTBEAT_MS);
  const cancelCheck = setInterval(() => {
    DubJobModel.exists({ _id: jobId, cancelRequested: true })
      .then((cancelled) => {
        if (cancelled && !stop.signal.aborted) stop.abort(new DubError(CANCELLED_MESSAGE, 499));
      })
      .catch(() => undefined);
  }, CANCEL_CHECK_MS);

  // Charge once the real duration is known; one atomic update so the balance can't go negative
  const charge = async (duration: number) => {
    const seconds = Math.max(1, Math.round(duration));
    const updated = await UserModel.findOneAndUpdate(
      { _id: job.user, secondsLeft: { $gte: seconds } },
      { $inc: { secondsLeft: -seconds } },
      { new: true }
    );
    if (!updated) {
      const user = await UserModel.findById(job.user);
      throw new DubError(
        `Not enough video seconds remaining. Required: ${seconds}s, Available: ${user?.secondsLeft ?? 0}s. Go to Pricing to purchase more.`,
        403
      );
    }
    await DubJobModel.updateOne({ _id: jobId }, { $set: { chargedSeconds: seconds } });
  };

  const timeLimit = setTimeout(
    () =>
      stop.abort(
        new DubError(
          `Dubbing took longer than ${timeLimitText} and was stopped. You were not charged; please try again.`,
          504
        )
      ),
    DUB_TIMEOUT_MS
  );
  // Stop waiting at the time limit even if some step ignores the signal
  const timedOut = new Promise<never>((_, reject) =>
    stop.signal.addEventListener("abort", () => reject(stop.signal.reason), { once: true })
  );

  try {
    // Don't download a big video for someone who can't pay for any of it
    const owner = await UserModel.findById(job.user);
    if ((owner?.secondsLeft ?? 0) <= 0) {
      throw new DubError("No video seconds remaining. Go to Pricing to purchase more.", 403);
    }
    const resultUrl = await Promise.race([
      runWithAbortSignal(stop.signal, () =>
        dubVideo(job.sourceKey, job.targetLanguage, job.voiceGender as VoiceGender, charge)
      ),
      timedOut,
    ]);
    // A cancel that came in during the last few seconds still wins: drop the result and refund
    const finished = await DubJobModel.findOneAndUpdate(
      { _id: jobId, cancelRequested: { $ne: true } },
      { $set: { status: "done", resultUrl, finishedAt: new Date() } }
    );
    if (!finished) {
      const resultKey = keyFromObjectUrl(resultUrl);
      if (resultKey) await deleteFromS3(resultKey).catch(() => undefined);
      throw new DubError(CANCELLED_MESSAGE, 499);
    }
    // The original upload is no longer needed
    await deleteFromS3(job.sourceKey).catch((error) =>
      console.error("[dub] could not delete the original video:", error)
    );
    const user = await UserModel.findById(job.user);
    if (user?.email) {
      await sendMergedVideoEmail(user.email, user.name, resultUrl).catch((error) =>
        console.error("[dub] could not send the dubbed video email:", error)
      );
    }
  } catch (caught: any) {
    // After a timeout, steps fail with "aborted" errors: report the time limit instead
    const error = stop.signal.aborted ? stop.signal.reason : caught;
    console.error(`[dub] job ${jobId} failed:`, error);
    const message =
      error instanceof DubError ? error.message : "Something went wrong while dubbing. You were not charged.";
    // Read the charge back from the job and clear it in the same step, so it's refunded only once
    const cancelled = error instanceof DubError && error.message === CANCELLED_MESSAGE;
    const before = await DubJobModel.findOneAndUpdate(
      { _id: jobId },
      {
        $set: {
          status: cancelled ? "cancelled" : "failed",
          error: message,
          chargedSeconds: 0,
          finishedAt: new Date(),
        },
      }
    );
    await refund(job.user, before?.chargedSeconds ?? 0);
  } finally {
    clearInterval(heartbeat);
    clearInterval(cancelCheck);
    clearTimeout(timeLimit);
  }
};

/**
 * Claims the next job in one step, so two backends never take the same job.
 * Fair turns: the oldest job of a user with nothing running goes first, so someone's second
 * dub doesn't hold up another user's first. If only such users are waiting, the oldest job goes.
 */
const claimNextJob = async () => {
  const claim = (filter: Record<string, unknown>) =>
    DubJobModel.findOneAndUpdate(
      { status: "queued", ...filter },
      { $set: { status: "running", startedAt: new Date(), heartbeatAt: new Date() }, $inc: { attempts: 1 } },
      { sort: { createdAt: 1 }, new: true }
    ).lean<DubJob>();
  const busyUsers = await DubJobModel.distinct("user", { status: "running" });
  return (await claim({ user: { $nin: busyUsers } })) ?? (await claim({}));
};

/** Starts queued jobs until all slots are busy or none are left; called again when a job ends */
const drainQueue = async () => {
  if (claiming) {
    // Another call is claiming right now: make it look once more when it's done
    kickedWhileClaiming = true;
    return;
  }
  claiming = true;
  try {
    do {
      kickedWhileClaiming = false;
      while (runningCount < DUB_CONCURRENCY) {
        const job = await claimNextJob();
        if (!job) break;
        runningCount++;
        void runJob(job)
          .catch((error) => console.error("[dub] worker error:", error))
          .finally(() => {
            runningCount--;
            void drainQueue();
          });
      }
    } while (kickedWhileClaiming && runningCount < DUB_CONCURRENCY);
  } catch (error) {
    console.error("[dub] worker error:", error);
  } finally {
    claiming = false;
  }
};

/** Finds running jobs whose worker stopped (e.g. a restart), refunds them and retries or fails them */
const recoverStaleJobs = async () => {
  const staleBefore = new Date(Date.now() - STALE_MS);
  for (;;) {
    const job = await DubJobModel.findOne({ status: "running", heartbeatAt: { $lt: staleBefore } }).lean<DubJob>();
    if (!job) break;
    const retry = job.attempts < MAX_ATTEMPTS && !job.cancelRequested;
    const end = job.cancelRequested
      ? { status: "cancelled", error: CANCELLED_MESSAGE }
      : { status: "failed", error: "The server restarted while dubbing. You were not charged; please try again." };
    // Only one backend wins this update, so the refund happens once
    const claimed = await DubJobModel.findOneAndUpdate(
      { _id: job._id, status: "running", heartbeatAt: job.heartbeatAt },
      { $set: retry ? { status: "queued", chargedSeconds: 0 } : { ...end, chargedSeconds: 0, finishedAt: new Date() } }
    );
    if (!claimed) continue;
    console.warn(`[dub] job ${job._id} was interrupted; ${retry ? "queued again" : `marked ${end.status}`}`);
    await refund(job.user, claimed.chargedSeconds);
  }
};

const tick = () =>
  recoverStaleJobs()
    .catch((error) => console.error("[dub] stale job check failed:", error))
    .then(drainQueue);

/** Wakes the worker after a new job is saved */
export const kickDubWorker = () => {
  if (DUB_WORKER_ON) void drainQueue();
};

/** Starts the background worker: call once when the backend starts */
export const startDubWorker = () => {
  if (!DUB_WORKER_ON) {
    console.log("[dub] worker is off on this server (DUB_WORKER=off): dubs run on another server");
    return;
  }
  console.log(`[dub] worker on: up to ${DUB_CONCURRENCY} dubs at once`);
  void tick();
  setInterval(tick, TICK_MS).unref();
};
