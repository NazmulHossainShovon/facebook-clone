import mongoose from "mongoose";
import { FlagpilotProject, IFlagpilotProject } from "../models/flagpilotProjectModel";
import { FlagpilotFeatureFlag, IFlagpilotFeatureFlag } from "../models/flagpilotFeatureFlagModel";
import { getJson, setJson, delKey, publishChannel, subscribeChannel } from "../utils/redis";

export const FLAGPILOT_CACHE_CHANNEL = "flagpilot:cache:invalidation";
const DEFAULT_CACHE_TTL_SECONDS = 3600; // 1 hour for Redis
const DEFAULT_L1_TTL_MS = 60 * 1000; // 1 minute local in-memory fallback

interface L1CacheEntry<T> {
  value: T;
  expiresAt: number;
}

// Local in-process memory L1 cache
export const localFlagCache = new Map<string, L1CacheEntry<IFlagpilotFeatureFlag>>();
export const localProjectCache = new Map<string, L1CacheEntry<IFlagpilotProject>>();

export interface FlagpilotCacheInvalidationMessage {
  type: "flag" | "project";
  projectId?: string;
  flagKey?: string;
  apiKey?: string;
  sourcePid?: number;
}

/**
 * Handle incoming Redis Pub/Sub invalidation messages and evict matching L1 cache entries.
 */
export function handleInvalidationMessage(rawMsg: string): void {
  try {
    const msg: FlagpilotCacheInvalidationMessage =
      typeof rawMsg === "string" ? JSON.parse(rawMsg) : rawMsg;
    if (msg.type === "flag" && msg.projectId && msg.flagKey) {
      const cacheKey = buildFlagCacheKey(msg.projectId, msg.flagKey);
      localFlagCache.delete(cacheKey);
      console.log(`[PID ${process.pid}] Evicted local L1 flag cache for key: ${cacheKey}`);
    } else if (msg.type === "project" && msg.apiKey) {
      const cacheKey = buildProjectCacheKey(msg.apiKey);
      localProjectCache.delete(cacheKey);
      console.log(`[PID ${process.pid}] Evicted local L1 project cache for key: ${cacheKey}`);
    }
  } catch (err) {
    console.error("Flagpilot handle invalidation error:", err);
  }
}

// Subscribe to invalidation channel across all running backend instances
subscribeChannel(FLAGPILOT_CACHE_CHANNEL, handleInvalidationMessage);

export function buildProjectCacheKey(apiKey: string): string {
  return `flagpilot:proj:${apiKey}`;
}

export function buildFlagCacheKey(projectId: string | mongoose.Types.ObjectId, flagKey: string): string {
  return `flagpilot:flag:${String(projectId)}:${flagKey}`;
}

export function clearLocalMemoryCache(): void {
  localFlagCache.clear();
  localProjectCache.clear();
}

/**
 * Retrieves project by apiKey, leveraging L1 (Memory) + L2 (Redis) caching (<1ms).
 * Fails open to MongoDB if Redis is unavailable.
 */
export async function getCachedProjectByApiKey(apiKey: string): Promise<IFlagpilotProject | null> {
  const cacheKey = buildProjectCacheKey(apiKey);
  const now = Date.now();

  // 1. Check L1 Memory Cache
  const l1 = localProjectCache.get(cacheKey);
  if (l1 && l1.expiresAt > now) {
    return l1.value;
  }

  // 2. Check L2 Redis Cache
  try {
    const cached = await getJson(cacheKey);
    if (cached) {
      localProjectCache.set(cacheKey, {
        value: cached as IFlagpilotProject,
        expiresAt: now + DEFAULT_L1_TTL_MS,
      });
      return cached as IFlagpilotProject;
    }
  } catch (err) {
    console.error("Flagpilot cache get project error; falling back to DB", err);
  }

  // 3. Fallback to L3 MongoDB
  const project = await FlagpilotProject.findOne({ apiKey }).lean();
  if (project) {
    try {
      await setJson(cacheKey, project, DEFAULT_CACHE_TTL_SECONDS);
    } catch (err) {
      console.error("Flagpilot cache set project error", err);
    }
    localProjectCache.set(cacheKey, {
      value: project as IFlagpilotProject,
      expiresAt: now + DEFAULT_L1_TTL_MS,
    });
  }

  return project as IFlagpilotProject | null;
}

/**
 * Retrieves active or completed flag definition, leveraging L1 (Memory) + L2 (Redis) caching (<1ms).
 * Fails open to MongoDB if Redis is unavailable.
 */
export async function getCachedFlag(
  projectId: string | mongoose.Types.ObjectId,
  flagKey: string
): Promise<IFlagpilotFeatureFlag | null> {
  const cacheKey = buildFlagCacheKey(projectId, flagKey);
  const now = Date.now();

  // 1. Check L1 Memory Cache
  const l1 = localFlagCache.get(cacheKey);
  if (l1 && l1.expiresAt > now) {
    return l1.value;
  }

  // 2. Check L2 Redis Cache
  try {
    const cached = await getJson(cacheKey);
    if (cached) {
      localFlagCache.set(cacheKey, {
        value: cached as IFlagpilotFeatureFlag,
        expiresAt: now + DEFAULT_L1_TTL_MS,
      });
      return cached as IFlagpilotFeatureFlag;
    }
  } catch (err) {
    console.error("Flagpilot cache get flag error; falling back to DB", err);
  }

  // 3. Fallback to L3 MongoDB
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
    localFlagCache.set(cacheKey, {
      value: flag as IFlagpilotFeatureFlag,
      expiresAt: now + DEFAULT_L1_TTL_MS,
    });
  }

  return flag as IFlagpilotFeatureFlag | null;
}

/**
 * Invalidates cached flag definition on writes, edits, winner declaration, or MAB recalculation.
 * Clears local L1, clears Redis L2, and broadcasts invalidation via Redis Pub/Sub to all instances.
 */
export async function invalidateFlagCache(
  projectId: string | mongoose.Types.ObjectId,
  flagKey: string
): Promise<void> {
  const cacheKey = buildFlagCacheKey(projectId, flagKey);

  // 1. Evict from local L1 cache immediately
  localFlagCache.delete(cacheKey);

  // 2. Evict from L2 Redis cache
  try {
    await delKey(cacheKey);
  } catch (err) {
    console.error("Flagpilot cache invalidate flag error", err);
  }

  // 3. Broadcast invalidation to all other backend instances via Redis Pub/Sub
  try {
    await publishChannel(FLAGPILOT_CACHE_CHANNEL, {
      type: "flag",
      projectId: String(projectId),
      flagKey,
      sourcePid: process.pid,
    });
  } catch (err) {
    console.error("Flagpilot publish invalidation error", err);
  }
}

/**
 * Invalidates cached project by apiKey.
 * Clears local L1, clears Redis L2, and broadcasts invalidation via Redis Pub/Sub to all instances.
 */
export async function invalidateProjectCache(apiKey: string): Promise<void> {
  const cacheKey = buildProjectCacheKey(apiKey);

  // 1. Evict from local L1 cache immediately
  localProjectCache.delete(cacheKey);

  // 2. Evict from L2 Redis cache
  try {
    await delKey(cacheKey);
  } catch (err) {
    console.error("Flagpilot cache invalidate project error", err);
  }

  // 3. Broadcast invalidation to all other backend instances via Redis Pub/Sub
  try {
    await publishChannel(FLAGPILOT_CACHE_CHANNEL, {
      type: "project",
      apiKey,
      sourcePid: process.pid,
    });
  } catch (err) {
    console.error("Flagpilot publish project invalidation error", err);
  }
}
