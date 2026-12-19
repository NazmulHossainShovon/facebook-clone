import { Job, Queue, QueueScheduler, Worker } from "bullmq";
import { getBullmqConnection } from "./bullmqConnection";
import {
  FlagpilotTrackJobData,
  processTrackEvent,
  resolveLegacyJobOrgId,
} from "../services/flagpilotTrackService";
import { runWithTenant } from "../services/flagpilotTenantContext";
import { logger } from "../observability/logger";
import { reportError } from "../observability/errors";
import { recordTrackJob, recordTrackQueueLag } from "../observability/metrics";
import { withConsumerSpan, withProducerSpan } from "../observability/queueTracing";

/**
 * Runs a track job as the tenant it was enqueued for, in a span that continues the trace of
 * the /v1/track request that enqueued it.
 */
export async function runTrackJob(
  data: FlagpilotTrackJobData,
  job?: Pick<Job, "id" | "attemptsMade" | "timestamp" | "processedOn">
): Promise<void> {
  return withConsumerSpan(FLAGPILOT_TRACK_QUEUE, job ?? {}, data.traceContext, async (span) => {
    // Wait time before the first attempt only; retries also include their backoff delay.
    // (BullMQ 1.x already counts the running attempt in attemptsMade, newer versions don't.)
    if (job?.timestamp && (job.attemptsMade ?? 0) <= 1) {
      recordTrackQueueLag(((job.processedOn ?? Date.now()) - job.timestamp) / 1000, data.orgId);
    }
    const orgId = data.orgId ?? (await resolveLegacyJobOrgId(data.projectId));
    if (!orgId) {
      recordTrackJob("dropped");
      span.addEvent("flagpilot.track.dropped", { reason: "unknown_project" });
      logger.warn({ "flagpilot.project.id": data.projectId }, "Flagpilot: dropped track job for unknown project");
      return;
    }
    await runWithTenant(
      {
        orgId,
        source: "worker",
        projectId: data.projectId,
        environmentId: data.environmentId,
        isProduction: data.isProduction,
      },
      () => processTrackEvent({ ...data, orgId })
    );
    recordTrackJob("completed", orgId);
  });
}

/** Enqueues a track event, carrying the current trace so the worker can continue it. */
export async function enqueueTrackEvent(data: Omit<FlagpilotTrackJobData, "traceContext">): Promise<void> {
  await withProducerSpan(FLAGPILOT_TRACK_QUEUE, async (traceContext) => {
    await flagpilotTrackQueue.add("track", { ...data, traceContext });
  });
}

// Tests get a per-process queue so a locally running dev server's worker can't steal
// (and process against the dev database) jobs enqueued by the test suite, and vice versa.
export const FLAGPILOT_TRACK_QUEUE =
  process.env.FLAGPILOT_TRACK_QUEUE ||
  (process.env.NODE_ENV === "test" ? `flagpilot-track-test-${process.pid}` : "flagpilot-track");

const connection = getBullmqConnection();

export const flagpilotTrackQueue = new Queue<FlagpilotTrackJobData>(FLAGPILOT_TRACK_QUEUE, {
  connection,
  defaultJobOptions: {
    attempts: 5,
    backoff: { type: "exponential", delay: 1000 }, // 1s, 2s, 4s, 8s
    removeOnComplete: true,
    removeOnFail: 1000, // keep the most recent failures for inspection
  },
});

// Required in BullMQ v1 for delayed jobs, i.e. retries with backoff
const scheduler = new QueueScheduler(FLAGPILOT_TRACK_QUEUE, { connection });

let worker: Worker<FlagpilotTrackJobData> | null = null;

export function startFlagpilotTrackWorker(): Worker<FlagpilotTrackJobData> {
  if (worker) return worker;

  worker = new Worker<FlagpilotTrackJobData>(
    FLAGPILOT_TRACK_QUEUE,
    async (job) => runTrackJob(job.data, job),
    {
      connection,
      concurrency: Number(process.env.FLAGPILOT_TRACK_CONCURRENCY || 10),
    }
  );

  worker.on("failed", (job, err) => {
    const attempts = job?.opts.attempts ?? 1;
    const exhausted = (job?.attemptsMade ?? 0) >= attempts;
    recordTrackJob(exhausted ? "failed" : "retrying", job?.data.orgId);
    const fields = {
      "tenant.id": job?.data.orgId,
      "flagpilot.project.id": job?.data.projectId,
      jobId: job?.id,
      attempt: job?.attemptsMade,
      maxAttempts: attempts,
      exhausted,
    };
    if (exhausted) {
      // Out of retries, so the event is lost: report it. Failures that will be retried only warn.
      reportError(err, { msg: "Flagpilot track job failed, giving up", source: "queue", fields });
    } else {
      logger.warn({ err, ...fields }, "Flagpilot track job failed, will retry");
    }
  });

  return worker;
}

/** Resolves once no track jobs are waiting, running or scheduled for retry. */
export async function waitForFlagpilotTrackQueueIdle(timeoutMs = 10000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const counts = await flagpilotTrackQueue.getJobCounts("waiting", "active", "delayed");
    if (counts.waiting === 0 && counts.active === 0 && counts.delayed === 0) return;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error(`Flagpilot track queue did not drain within ${timeoutMs}ms`);
}

export async function closeFlagpilotTrackQueue(): Promise<void> {
  await worker?.close();
  worker = null;
  if (process.env.NODE_ENV === "test") {
    // Per-process test queues would otherwise leave keys behind in Redis
    await flagpilotTrackQueue.obliterate({ force: true });
  }
  await scheduler.close();
  await flagpilotTrackQueue.close();
}
