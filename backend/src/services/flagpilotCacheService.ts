import mongoose from "mongoose";
import { FlagpilotProject, IFlagpilotProject } from "../models/flagpilotProjectModel";
import { FlagpilotFeatureFlag, IFlagpilotFeatureFlag } from "../models/flagpilotFeatureFlagModel";
import { getJson, setJson, delKey } from "../utils/redis";

const DEFAULT_CACHE_TTL_SECONDS = 3600; // 1 hour

export function buildProjectCacheKey(apiKey: string): string {
  return `flagpilot:proj:${apiKey}`;
}

export function buildFlagCacheKey(projectId: string | mongoose.Types.ObjectId, flagKey: string): string {
  return `flagpilot:flag:${String(projectId)}:${flagKey}`;
}

/**
 * Retrieves project by apiKey, leveraging Redis caching (<1ms).
 * Fails open to MongoDB if Redis is unavailable.
 */
export async function getCachedProjectByApiKey(apiKey: string): Promise<IFlagpilotProject | null> {
  const cacheKey = buildProjectCacheKey(apiKey);

  try {
    const cached = await getJson(cacheKey);
    if (cached) {
      return cached as IFlagpilotProject;
    }
  } catch (err) {
    console.error("Flagpilot cache get project error; falling back to DB", err);
  }

  const project = await FlagpilotProject.findOne({ apiKey }).lean();
  if (project) {
    try {
      await setJson(cacheKey, project, DEFAULT_CACHE_TTL_SECONDS);
    } catch (err) {
      console.error("Flagpilot cache set project error", err);
    }
  }

  return project as IFlagpilotProject | null;
}

/**
 * Retrieves active or completed flag definition, leveraging Redis caching (<1ms).
 * Fails open to MongoDB if Redis is unavailable.
 */
export async function getCachedFlag(
  projectId: string | mongoose.Types.ObjectId,
  flagKey: string
): Promise<IFlagpilotFeatureFlag | null> {
  const cacheKey = buildFlagCacheKey(projectId, flagKey);

  try {
    const cached = await getJson(cacheKey);
    if (cached) {
      return cached as IFlagpilotFeatureFlag;
    }
  } catch (err) {
    console.error("Flagpilot cache get flag error; falling back to DB", err);
  }

  const flag = await FlagpilotFeatureFlag.findOne({
    project: projectId,
    key: flagKey,
    status: { $in: ["active", "completed"] },
  }).lean();

  if (flag) {
    try {
      await setJson(cacheKey, flag, DEFAULT_CACHE_TTL_SECONDS);
    } catch (err) {
      console.error("Flagpilot cache set flag error", err);
    }
  }

  return flag as IFlagpilotFeatureFlag | null;
}

/**
 * Invalidates cached flag definition on writes, edits, winner declaration, or MAB recalculation.
 */
export async function invalidateFlagCache(
  projectId: string | mongoose.Types.ObjectId,
  flagKey: string
): Promise<void> {
  const cacheKey = buildFlagCacheKey(projectId, flagKey);
  try {
    await delKey(cacheKey);
  } catch (err) {
    console.error("Flagpilot cache invalidate flag error", err);
  }
}

/**
 * Invalidates cached project by apiKey.
 */
export async function invalidateProjectCache(apiKey: string): Promise<void> {
  const cacheKey = buildProjectCacheKey(apiKey);
  try {
    await delKey(cacheKey);
  } catch (err) {
    console.error("Flagpilot cache invalidate project error", err);
  }
}
