import { NextFunction, Request, Response } from "express";
import mongoose from "mongoose";
import { isAuth } from "../../utils";
import { reportError } from "../../observability/errors";
import { getCachedApiKey, getCachedOrg } from "../../services/flagpilotCacheService";
import { getModelsForTarget, SiloTenantError } from "../../services/flagpilotDataPlane";
import { ensurePersonalOrg, findMembershipRole } from "../../services/flagpilotOrgService";
import {
  FlagpilotRole,
  roleAtLeast,
  runWithTenant,
  TenantContext,
} from "../../services/flagpilotTenantContext";

export const ORG_HEADER = "x-flagpilot-org-id";

function respondTenantError(res: Response, err: unknown) {
  if (err instanceof SiloTenantError) {
    return res.status(421).json({ error: err.message });
  }
  reportError(err, { msg: "Flagpilot tenant resolution failed", source: "middleware" });
  return res.status(500).json({ error: "failed to resolve tenant" });
}

/**
 * Dashboard requests: run as the org picked by the `x-flagpilot-org-id` header, or the user's
 * personal org without one. The caller must be a member of that org.
 */
async function resolveUserTenant(req: Request, res: Response, next: NextFunction) {
  try {
    const user = req.user;
    if (!user || !mongoose.Types.ObjectId.isValid(String(user._id))) {
      return res.status(401).json({ error: "Invalid token" });
    }
    const userId = String(user._id);
    await ensurePersonalOrg(userId, user.name);

    const requested = req.header(ORG_HEADER);
    if (requested && !mongoose.Types.ObjectId.isValid(requested)) {
      return res.status(400).json({ error: `invalid ${ORG_HEADER} header` });
    }
    const orgId = requested || userId;

    const role = await findMembershipRole(orgId, userId);
    if (!role) {
      return res.status(403).json({ error: "You are not a member of this organization" });
    }

    const org = await getCachedOrg(orgId);
    const models = getModelsForTarget(org);
    const ctx: TenantContext = {
      orgId,
      source: "user",
      userId,
      role,
      rateLimitPerMinute: org?.rateLimitPerMinute,
    };
    req.tenant = ctx;
    req.models = models;
    return runWithTenant(ctx, () => next());
  } catch (err) {
    return respondTenantError(res, err);
  }
}

/** JWT auth followed by tenant resolution, for every dashboard route. */
export const requireUserTenant = [isAuth, resolveUserTenant];

/** Only lets members with at least `minimum` role through. */
export function requireRole(minimum: FlagpilotRole) {
  return (req: Request, res: Response, next: NextFunction) => {
    if (!roleAtLeast(req.tenant?.role, minimum)) {
      return res.status(403).json({ error: `This action requires the ${minimum} role` });
    }
    return next();
  };
}

/**
 * Public SDK requests: the API key alone decides the tenant, project and environment.
 * Callers can never pick a tenant any other way.
 */
export async function requireSdkTenant(req: Request, res: Response, next: NextFunction) {
  try {
    const apiKey = req.header("x-api-key");
    if (!apiKey) {
      return res.status(400).json({ error: "Missing required parameters: x-api-key header is required." });
    }

    const resolved = await getCachedApiKey(apiKey);
    if (!resolved) {
      return res.status(401).json({ error: "Invalid API Key" });
    }

    const org = await getCachedOrg(resolved.orgId);
    const models = getModelsForTarget(org);
    const ctx: TenantContext = {
      orgId: resolved.orgId,
      source: "apiKey",
      projectId: resolved.projectId,
      environmentId: resolved.environmentId,
      isProduction: resolved.isProduction,
      rateLimitPerMinute: org?.rateLimitPerMinute,
    };
    req.tenant = ctx;
    req.models = models;
    return runWithTenant(ctx, () => next());
  } catch (err) {
    return respondTenantError(res, err);
  }
}
