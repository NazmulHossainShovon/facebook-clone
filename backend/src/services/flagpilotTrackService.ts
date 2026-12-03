import mongoose from "mongoose";
import type { IFlagpilotFeatureFlag } from "../models/flagpilotFeatureFlagModel";
import { calculateThompsonWeights } from "../lib/mab";
import { redis } from "../utils/redis";
import { invalidateFlagCache } from "./flagpilotCacheService";
import { poolModels, TenantModels } from "./flagpilotDataPlane";
import { getTenantModels } from "./flagpilotOrgService";
import { logger } from "../observability/logger";
import { recordConversion, recordConversionDropped } from "../observability/metrics";
import { trace } from "@opentelemetry/api";

export type FlagpilotTrackJobData = {
  // Jobs enqueued before multi-tenancy carry only projectId; the tenant is looked up for those
  orgId?: string;
  projectId: string;
  environmentId?: string;
  isProduction?: boolean;
  eventName: string;
  userIdsToMatch: string[];
  // W3C trace context of the request that enqueued the job, so the worker continues its trace
  traceContext?: Record<string, string>;
};

/** Finds the org of a legacy job that was enqueued without one (pool tenants only). */
export async function resolveLegacyJobOrgId(projectId: string): Promise<string | null> {
  const project = await poolModels.Project.findOne({ _id: projectId })
    .setOptions({ skipTenantScope: true })
    .lean();
  return project ? String(project.orgId) : null;
}

type FlagForWeights = Pick<IFlagpilotFeatureFlag, "_id" | "orgId" | "project" | "key" | "variants">;

export async function recalculateFlagWeights(models: TenantModels, flag: FlagForWeights): Promise<void> {
  const newWeights = calculateThompsonWeights(flag.variants);

  // Only $set each variant's currentWeight (matched by key) so impressions/conversions
  // incremented concurrently by /v1/evaluate and /v1/track are never overwritten.
  const $set: Record<string, number> = {};
  const arrayFilters: Record<string, string>[] = [];
  flag.variants.forEach((variant, i) => {
    const weight = newWeights[variant.key];
    if (weight === undefined) return;
    $set[`variants.$[w${i}].currentWeight`] = weight;
    arrayFilters.push({ [`w${i}.key`]: variant.key });
  });

  if (arrayFilters.length === 0) return;

  await models.Flag.updateOne({ _id: flag._id, orgId: flag.orgId }, { $set }, { arrayFilters });
  await invalidateFlagCache(flag.orgId, flag.project, flag.key);
}

const DEFAULT_MAX_REPEATABLE_CONVERSIONS_PER_HOUR = 10;

/**
 * Counts this conversion against the flag's per-user hourly cap for repeatable goals.
 * Returns false when the cap is exceeded. Fails open if Redis is unavailable so a Redis
 * outage never blocks legitimate conversions.
 */
async function isWithinRepeatableConversionCap(
  flag: IFlagpilotFeatureFlag,
  evalLogId: string
): Promise<boolean> {
  const cap = flag.maxRepeatableConversionsPerUserPerHour ?? DEFAULT_MAX_REPEATABLE_CONVERSIONS_PER_HOUR;
  if (!cap) return true; // 0 disables the cap

  const hourBucket = Math.floor(Date.now() / 3_600_000);
  const key = `flagpilot:conv-cap:${flag._id}:${evalLogId}:${hourBucket}`;
  try {
    const count = await redis.incr(key);
    if (count === 1) {
      await redis.expire(key, 3600);
    }
    return count <= cap;
  } catch (error) {
    logger.error({ err: error }, "Flagpilot conversion cap check failed; allowing conversion");
    return true;
  }
}

/**
 * Attribute a conversion event to every flag in the project that tracks it, then
 * re-optimize traffic weights for active experiments that have enough data.
 * Non-production environments mark their logs converted but never move experiment stats.
 *
 * Runs inside the flagpilot-track BullMQ worker, as the job's tenant. Throwing makes BullMQ retry the job.
 */
export async function processTrackEvent({
  orgId,
  projectId,
  environmentId,
  isProduction = true,
  eventName,
  userIdsToMatch,
}: FlagpilotTrackJobData): Promise<void> {
  if (!orgId) {
    throw new Error(`Flagpilot track job for project ${projectId} has no orgId`);
  }
  const models = await getTenantModels(orgId);

  const matchingFlags = await models.Flag.find({
    orgId,
    project: new mongoose.Types.ObjectId(projectId),
    trackedGoals: eventName,
    status: { $in: ["active", "archived", "paused", "completed"] },
  });
  if (matchingFlags.length === 0) {
    recordConversionDropped("unmatched");
  }

  for (const flag of matchingFlags) {
    const setting = flag.goalSettings?.find((gs) => gs.eventName === eventName);
    const isRepeatable = setting?.type === "repeatable";

    const query: Record<string, any> = {
      orgId,
      flag: flag._id,
      ...(environmentId ? { environment: environmentId } : {}),
      $or: [{ userId: { $in: userIdsToMatch } }, { anonUserId: { $in: userIdsToMatch } }],
      goalEvent: eventName,
    };

    // Unique goals only convert once (from false to true)
    if (!isRepeatable) {
      query.converted = false;
    }

    const evalLog = await models.EvaluationLog.findOneAndUpdate(
      query,
      { $set: { converted: true } },
      { new: true }
    );

    if (!evalLog) {
      recordConversionDropped("unmatched");
      continue;
    }
    if (!isProduction) {
      continue;
    }

    if (isRepeatable && !(await isWithinRepeatableConversionCap(flag, String(evalLog._id)))) {
      recordConversionDropped("over_cap");
      trace.getActiveSpan()?.addEvent("flagpilot.conversion.dropped", { reason: "over_cap", "flagpilot.flag.key": flag.key });
      logger.warn(
        { "flagpilot.flag.key": flag.key, goal: eventName, evaluationLogId: String(evalLog._id) },
        "Flagpilot: dropped repeatable conversion over hourly cap"
      );
      continue;
    }
    recordConversion();

    await models.Flag.updateOne(
      { _id: flag._id, orgId, "variants.key": evalLog.variantKey },
      { $inc: { "variants.$.conversions": 1 } }
    );

    const updatedFlag = await models.Flag.findOne({ _id: flag._id, orgId });
    if (!updatedFlag) {
      continue;
    }

    const totalImpressions = updatedFlag.variants.reduce((sum, variant) => sum + variant.impressions, 0);
    const totalConversions = updatedFlag.variants.reduce((sum, variant) => sum + variant.conversions, 0);
    const minConversions =
      updatedFlag.minConversionsBeforeOptimization !== undefined
        ? updatedFlag.minConversionsBeforeOptimization
        : 10;
    const elapsedDays = (Date.now() - new Date(updatedFlag.createdAt).getTime()) / (1000 * 60 * 60 * 24);
    const minRuntimeDays = updatedFlag.minRuntimeDaysBeforeOptimization || 0;

    // Only recalculate live traffic weights if:
    // 1. The experiment is still "active"
    // 2. Minimum impressions threshold is met
    // 3. Minimum conversions threshold is met (preventing early winner bias)
    // 4. Minimum runtime in days has elapsed (preventing day-of-week seasonality traps)
    if (
      updatedFlag.status === "active" &&
      totalImpressions >= updatedFlag.minImpressionsBeforeOptimization &&
      totalConversions >= minConversions &&
      elapsedDays >= minRuntimeDays
    ) {
      await recalculateFlagWeights(models, updatedFlag);
    }
  }
}
