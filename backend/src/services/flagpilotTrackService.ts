import mongoose from "mongoose";
import { FlagpilotFeatureFlag, IFlagpilotFeatureFlag } from "../models/flagpilotFeatureFlagModel";
import { FlagpilotEvaluationLog } from "../models/flagpilotEvaluationLogModel";
import { calculateThompsonWeights } from "../lib/mab";

export type FlagpilotTrackJobData = {
  projectId: string;
  eventName: string;
  userIdsToMatch: string[];
};

export async function recalculateFlagWeights(flag: IFlagpilotFeatureFlag): Promise<void> {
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

  await FlagpilotFeatureFlag.updateOne({ _id: flag._id }, { $set }, { arrayFilters });
}

/**
 * Attribute a conversion event to every flag in the project that tracks it, then
 * re-optimize traffic weights for active experiments that have enough data.
 *
 * Runs inside the flagpilot-track BullMQ worker. Throwing makes BullMQ retry the job.
 */
export async function processTrackEvent({
  projectId,
  eventName,
  userIdsToMatch,
}: FlagpilotTrackJobData): Promise<void> {
  const matchingFlags = await FlagpilotFeatureFlag.find({
    project: new mongoose.Types.ObjectId(projectId),
    trackedGoals: eventName,
    status: { $in: ["active", "archived", "paused", "completed"] },
  });

  for (const flag of matchingFlags) {
    const setting = flag.goalSettings?.find((gs) => gs.eventName === eventName);
    const isRepeatable = setting?.type === "repeatable";

    const query: Record<string, any> = {
      flag: flag._id,
      $or: [{ userId: { $in: userIdsToMatch } }, { anonUserId: { $in: userIdsToMatch } }],
      goalEvent: eventName,
    };

    // Unique goals only convert once (from false to true)
    if (!isRepeatable) {
      query.converted = false;
    }

    const evalLog = await FlagpilotEvaluationLog.findOneAndUpdate(
      query,
      { $set: { converted: true } },
      { new: true }
    );

    if (!evalLog) {
      continue;
    }

    await FlagpilotFeatureFlag.updateOne(
      { _id: flag._id, "variants.key": evalLog.variantKey },
      { $inc: { "variants.$.conversions": 1 } }
    );

    const updatedFlag = await FlagpilotFeatureFlag.findById(flag._id);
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
      await recalculateFlagWeights(updatedFlag);
    }
  }
}
