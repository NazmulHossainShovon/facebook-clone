import { Queue, QueueScheduler, Worker } from "bullmq";
import { getBullmqConnection } from "./bullmqConnection";
import {
  FlagpilotTrackJobData,
  processTrackEvent,
  resolveLegacyJobOrgId,
} from "../services/flagpilotTrackService";
import { runWithTenant } from "../services/flagpilotTenantContext";

/** Runs a track job as the tenant it was enqueued for. */
async function runTrackJob(data: FlagpilotTrackJobData): Promise<void> {
  const orgId = data.orgId ?? (await resolveLegacyJobOrgId(data.projectId));
  if (!orgId) {
    console.warn(`Flagpilot: dropped track job for unknown project ${data.projectId}`);
    return;
  }
  return runWithTenant(
    {
      orgId,
      source: "worker",
      projectId: data.projectId,
      environmentId: data.environmentId,
      isProduction: data.isProduction,
    },
    () => processTrackEvent({ ...data, orgId })
  );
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
    async (job) => runTrackJob(job.data),
    {
      connection,
      concurrency: Number(process.env.FLAGPILOT_TRACK_CONCURRENCY || 10),
    }
  );

  worker.on("failed", (job, err) => {
    const attempts = job?.opts.attempts ?? 1;
    const exhausted = (job?.attemptsMade ?? 0) >= attempts;
    console.error(
      `Flagpilot track job ${job?.id} failed (attempt ${job?.attemptsMade}/${attempts})${
        exhausted ? " — giving up" : ""
      }:`,
      err?.message || err
    );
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
