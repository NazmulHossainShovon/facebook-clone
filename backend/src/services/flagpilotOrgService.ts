import mongoose from "mongoose";
import { FlagpilotOrganization } from "../models/flagpilotOrganizationModel";
import { FlagpilotMembership } from "../models/flagpilotMembershipModel";
import { getCachedOrg } from "./flagpilotCacheService";
import { getModelsForTarget, TenantModels } from "./flagpilotDataPlane";
import { FlagpilotRole } from "./flagpilotTenantContext";

type Id = string | mongoose.Types.ObjectId;

// Users whose personal org this process has already ensured, to skip two upserts per request
const ensuredPersonalOrgs = new Set<string>();

/**
 * Every user gets a personal org whose _id equals their user _id, with them as owner.
 * Projects created before orgs existed stored the user _id as `orgId`, so they land here as-is.
 */
export async function ensurePersonalOrg(userId: string, userName?: string): Promise<void> {
  if (ensuredPersonalOrgs.has(userId)) return;
  const orgId = new mongoose.Types.ObjectId(userId);

  await FlagpilotOrganization.updateOne(
    { _id: orgId },
    {
      $setOnInsert: {
        name: userName ? `${userName}'s workspace` : "Personal workspace",
        isPersonal: true,
        isolationTier: "pool",
      },
    },
    { upsert: true }
  );
  try {
    await FlagpilotMembership.updateOne(
      { orgId, userId: orgId },
      { $setOnInsert: { role: "owner" } },
      { upsert: true }
    );
  } catch (err: unknown) {
    // A concurrent first request for the same user already created it
    if ((err as { code?: number })?.code !== 11000) throw err;
  }
  ensuredPersonalOrgs.add(userId);
}

/** Test helper: forget which personal orgs were ensured (e.g. after dropping the database). */
export function resetEnsuredPersonalOrgs(): void {
  ensuredPersonalOrgs.clear();
}

export async function findMembershipRole(orgId: Id, userId: Id): Promise<FlagpilotRole | null> {
  if (!mongoose.Types.ObjectId.isValid(String(orgId)) || !mongoose.Types.ObjectId.isValid(String(userId))) {
    return null;
  }
  const membership = await FlagpilotMembership.findOne({ orgId, userId }).lean();
  return membership?.role ?? null;
}

export async function countOwners(orgId: Id): Promise<number> {
  return FlagpilotMembership.countDocuments({ orgId, role: "owner" });
}

/**
 * The data-plane models for a tenant, picked by the org's isolation tier.
 * An org without a control-plane record (not migrated yet) is served from the shared pool.
 */
export async function getTenantModels(orgId: Id): Promise<TenantModels> {
  const org = await getCachedOrg(orgId);
  return getModelsForTarget(org);
}
