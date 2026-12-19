import crypto from "crypto";
import mongoose from "mongoose";
import { FlagpilotApiKey } from "../models/flagpilotApiKeyModel";
import { hashApiKey, invalidateApiKeyCache } from "./flagpilotCacheService";

export { hashApiKey };

type Id = string | mongoose.Types.ObjectId;

export const API_KEY_PREFIX_LENGTH = 14; // e.g. "fp_live_ab12cd"

export function apiKeyPrefix(rawKey: string): string {
  return rawKey.slice(0, API_KEY_PREFIX_LENGTH);
}

export function generateApiKey(isProduction: boolean): string {
  return `fp_${isProduction ? "live" : "test"}_${crypto.randomBytes(16).toString("hex")}`;
}

export interface IssuedApiKey {
  apiKey: string;
  keyPrefix: string;
}

/** Stores a hashed key for an environment. `rawKey` lets the migration keep a legacy key working. */
export async function issueApiKey(
  target: { orgId: Id; projectId: Id; environmentId: Id; isProduction: boolean },
  rawKey?: string
): Promise<IssuedApiKey> {
  const apiKey = rawKey ?? generateApiKey(target.isProduction);
  const keyPrefix = apiKeyPrefix(apiKey);
  await FlagpilotApiKey.create({
    keyHash: hashApiKey(apiKey),
    prefix: keyPrefix,
    orgId: target.orgId,
    projectId: target.projectId,
    environmentId: target.environmentId,
    isProduction: target.isProduction,
  });
  return { apiKey, keyPrefix };
}

/** Revokes every live key of an environment and evicts them from every instance's cache. */
export async function revokeEnvironmentKeys(orgId: Id, environmentId: Id): Promise<void> {
  const keys = await FlagpilotApiKey.find({ orgId, environmentId, revokedAt: null }).lean();
  if (keys.length === 0) return;
  await FlagpilotApiKey.updateMany(
    { _id: { $in: keys.map((k) => k._id) } },
    { $set: { revokedAt: new Date() } }
  );
  await Promise.all(keys.map((k) => invalidateApiKeyCache(k.keyHash)));
}

/** Rotates an environment's key: the old key stops working immediately. */
export async function rotateEnvironmentKey(target: {
  orgId: Id;
  projectId: Id;
  environmentId: Id;
  isProduction: boolean;
}): Promise<IssuedApiKey> {
  await revokeEnvironmentKeys(target.orgId, target.environmentId);
  return issueApiKey(target);
}

/** Live key prefixes per environment, for display in the dashboard. */
export async function activeKeyPrefixes(orgId: Id, environmentIds: Id[]): Promise<Map<string, string>> {
  const keys = await FlagpilotApiKey.find({
    orgId,
    environmentId: { $in: environmentIds },
    revokedAt: null,
  })
    .sort({ createdAt: -1 })
    .lean();
  const byEnv = new Map<string, string>();
  for (const key of keys) {
    const envId = String(key.environmentId);
    if (!byEnv.has(envId)) byEnv.set(envId, key.prefix);
  }
  return byEnv;
}
