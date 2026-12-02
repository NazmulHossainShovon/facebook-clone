import mongoose from "mongoose";
import type { IFlagpilotFeatureFlag } from "../models/flagpilotFeatureFlagModel";
import { FlagpilotApiKey } from "../models/flagpilotApiKeyModel";
import { FlagpilotOrganization, FlagpilotIsolationTier } from "../models/flagpilotOrganizationModel";
import type { TenantModels } from "./flagpilotDataPlane";
import { getJson, setJson, delKey, publishChannel, subscribeChannel } from "../utils/redis";
import crypto from "crypto";

export const FLAGPILOT_CACHE_CHANNEL = "flagpilot:cache:invalidation";
const DEFAULT_CACHE_TTL_SECONDS = 3600; // 1 hour for Redis
const DEFAULT_L1_TTL_MS = 60 * 1000; // 1 minute local in-memory fallback

type Id = string | mongoose.Types.ObjectId;

interface L1CacheEntry<T> {
  value: T;
  expiresAt: number;
}

/** What an SDK key resolves to. Never contains the key itself. */
export interface ResolvedApiKey {
  orgId: string;
  projectId: string;
  environmentId: string;
  isProduction: boolean;
}

/** The control-plane facts about an org that request routing needs. */
export interface CachedOrg {
  _id: string;
  name: string;
  isolationTier: FlagpilotIsolationTier;
  dataPlane?: string;
  rateLimitPerMinute?: number;
}

// Local in-process memory L1 caches
export const localFlagCache = new Map<string, L1CacheEntry<IFlagpilotFeatureFlag>>();
export const localApiKeyCache = new Map<string, L1CacheEntry<ResolvedApiKey>>();
export const localOrgCache = new Map<string, L1CacheEntry<CachedOrg>>();

export interface FlagpilotCacheInvalidationMessage {
  type: "flag" | "apiKey" | "org";
  orgId?: string;
  projectId?: string;
  flagKey?: string;
  keyHash?: string;
  sourcePid?: number;
}

export function buildFlagCacheKey(orgId: Id, projectId: Id, flagKey: string): string {
  return `flagpilot:flag:${String(orgId)}:${String(projectId)}:${flagKey}`;
}

export function buildApiKeyCacheKey(keyHash: string): string {
  return `flagpilot:key:${keyHash}`;
}

export function buildOrgCacheKey(orgId: Id): string {
  return `flagpilot:org:${String(orgId)}`;
}

/** SHA-256 of an SDK key: the only form a key is ever stored or cached in. */
export function hashApiKey(rawKey: string): string {
  return crypto.createHash("sha256").update(rawKey).digest("hex");
}

/**
 * Handle incoming Redis Pub/Sub invalidation messages and evict matching L1 cache entries.
 */
export function handleInvalidationMessage(rawMsg: string): void {
  try {
    const msg: FlagpilotCacheInvalidationMessage =
      typeof rawMsg === "string" ? JSON.parse(rawMsg) : rawMsg;
    if (msg.type === "flag" && msg.orgId && msg.projectId && msg.flagKey) {
      const cacheKey = buildFlagCacheKey(msg.orgId, msg.projectId, msg.flagKey);
      localFlagCache.delete(cacheKey);
      console.log(`[PID ${process.pid}] Evicted local L1 flag cache for key: ${cacheKey}`);
    } else if (msg.type === "apiKey" && msg.keyHash) {
      localApiKeyCache.delete(buildApiKeyCacheKey(msg.keyHash));
      console.log(`[PID ${process.pid}] Evicted local L1 API key cache entry`);
    } else if (msg.type === "org" && msg.orgId) {
      localOrgCache.delete(buildOrgCacheKey(msg.orgId));
      console.log(`[PID ${process.pid}] Evicted local L1 org cache for org: ${msg.orgId}`);
    }
  } catch (err) {
    console.error("Flagpilot handle invalidation error:", err);
  }
}

// Subscribe to invalidation channel across all running backend instances
subscribeChannel(FLAGPILOT_CACHE_CHANNEL, handleInvalidationMessage);

export function clearLocalMemoryCache(): void {
  localFlagCache.clear();
  localApiKeyCache.clear();
  localOrgCache.clear();
}

/** L1 (memory) -> L2 (Redis) -> loader (MongoDB). Fails open to the loader if Redis is unavailable. */
async function readThrough<T>(
  l1: Map<string, L1CacheEntry<T>>,
  cacheKey: string,
  load: () => Promise<T | null>
): Promise<T | null> {
  const now = Date.now();

  const hit = l1.get(cacheKey);
  if (hit && hit.expiresAt > now) {
    return hit.value;
  }

  try {
    const cached = await getJson(cacheKey);
    if (cached) {
      l1.set(cacheKey, { value: cached as T, expiresAt: now + DEFAULT_L1_TTL_MS });
      return cached as T;
    }
  } catch (err) {
    console.error(`Flagpilot cache get error for ${cacheKey.split(":")[1]}; falling back to DB`, err);
  }

  const value = await load();
  if (value) {
    try {
      await setJson(cacheKey, value, DEFAULT_CACHE_TTL_SECONDS);
    } catch (err) {
      console.error(`Flagpilot cache set error for ${cacheKey.split(":")[1]}`, err);
    }
    l1.set(cacheKey, { value, expiresAt: now + DEFAULT_L1_TTL_MS });
  }
  return value;
}

async function evict(l1: Map<string, unknown>, cacheKey: string, message: FlagpilotCacheInvalidationMessage) {
  // 1. Evict from local L1 cache immediately
  l1.delete(cacheKey);

  // 2. Evict from L2 Redis cache
  try {
    await delKey(cacheKey);
  } catch (err) {
    console.error(`Flagpilot cache invalidate ${message.type} error`, err);
  }

  // 3. Broadcast invalidation to all other backend instances via Redis Pub/Sub
  try {
    await publishChannel(FLAGPILOT_CACHE_CHANNEL, { ...message, sourcePid: process.pid });
  } catch (err) {
    console.error(`Flagpilot publish ${message.type} invalidation error`, err);
  }
}

/**
 * Resolves a raw SDK key to its tenant via the control-plane key directory. Only the key's
 * SHA-256 hash is used for lookups and cache keys. Revoked keys resolve to null.
 */
export async function getCachedApiKey(rawKey: string): Promise<ResolvedApiKey | null> {
  const keyHash = hashApiKey(rawKey);
  return readThrough(localApiKeyCache, buildApiKeyCacheKey(keyHash), async () => {
    const key = await FlagpilotApiKey.findOne({ keyHash, revokedAt: null }).lean();
    if (!key) return null;
    return {
      orgId: String(key.orgId),
      projectId: String(key.projectId),
      environmentId: String(key.environmentId),
      isProduction: !!key.isProduction,
    };
  });
}

export async function invalidateApiKeyCache(keyHash: string): Promise<void> {
  await evict(localApiKeyCache, buildApiKeyCacheKey(keyHash), { type: "apiKey", keyHash });
}

/** Control-plane org record (tier, data plane, quota), cached. */
export async function getCachedOrg(orgId: Id): Promise<CachedOrg | null> {
  return readThrough(localOrgCache, buildOrgCacheKey(orgId), async () => {
    if (!mongoose.Types.ObjectId.isValid(String(orgId))) return null;
    const org = await FlagpilotOrganization.findById(orgId).lean();
    if (!org) return null;
    return {
      _id: String(org._id),
      name: org.name,
      isolationTier: org.isolationTier ?? "pool",
      dataPlane: org.dataPlane,
      rateLimitPerMinute: org.rateLimitPerMinute,
    };
  });
}

/** Call after changing an org's tier, data plane or quota. */
export async function invalidateOrgCache(orgId: Id): Promise<void> {
  await evict(localOrgCache, buildOrgCacheKey(orgId), { type: "org", orgId: String(orgId) });
}

/**
 * Retrieves an active or completed flag definition for a tenant, leveraging L1 (Memory) + L2 (Redis)
 * caching. Fails open to MongoDB if Redis is unavailable.
 */
export async function getCachedFlag(
  models: TenantModels,
  orgId: Id,
  projectId: Id,
  flagKey: string
): Promise<IFlagpilotFeatureFlag | null> {
  return readThrough(localFlagCache, buildFlagCacheKey(orgId, projectId, flagKey), async () => {
    const flag = await models.Flag.findOne({
      orgId,
      project: projectId,
      key: flagKey,
      status: { $in: ["active", "completed"] },
    }).lean();
    return (flag as IFlagpilotFeatureFlag | null) ?? null;
  });
}

/**
 * Invalidates a cached flag definition on writes, edits, winner declaration, or MAB recalculation.
 * Clears local L1, clears Redis L2, and broadcasts invalidation via Redis Pub/Sub to all instances.
 */
export async function invalidateFlagCache(orgId: Id, projectId: Id, flagKey: string): Promise<void> {
  await evict(localFlagCache, buildFlagCacheKey(orgId, projectId, flagKey), {
    type: "flag",
    orgId: String(orgId),
    projectId: String(projectId),
    flagKey,
  });
}
