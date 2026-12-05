import express from "express";
import { getCachedFlag, invalidateFlagCache } from "../../services/flagpilotCacheService";
import { enqueueTrackEvent } from "../../queues/flagpilotTrackQueue";
import { trace } from "@opentelemetry/api";
import { logger } from "../../observability/logger";
import { reportError } from "../../observability/errors";
import { EvaluationOutcome, recordConversionDropped, recordEvaluation } from "../../observability/metrics";
import { flagpilotOrgLimiter } from "../flagpilotRateLimit";
import {
  EvaluateRequest,
  EvaluateRequestSchema,
  IdentifyRequest,
  IdentifyRequestSchema,
  TrackRequest,
  TrackRequestSchema,
} from "../../schemas/flagpilotV1Schemas";
import { validateBody } from "../../schemas/validateBody";
import { flagpilotV1OpenApiDocument } from "../../openapi/flagpilotV1Spec";
import { flagpilotV1DocsHtml } from "../../openapi/flagpilotV1Docs";
import {
  buildCookieHeader,
  fillMissingAttributes,
  getAnonymousUserId,
  getExistingAnonymousUserId,
  isValidAnonymousId,
  logCleanupError,
  matchesTargetingRules,
  readUserId,
  selectWeightedVariant,
  tenantOf,
} from "./helpers";
import { requireSdkTenant } from "./tenantMiddleware";

/**
 * Public SDK endpoints, mounted at /v1. Every data route resolves its tenant, project and
 * environment from the x-api-key header; nothing in the request body can pick a tenant.
 */
const router = express.Router();

// Body validation runs first, so malformed requests are rejected before any key lookup
const sdkRoute = (schema: Parameters<typeof validateBody>[0]) => [
  validateBody(schema),
  requireSdkTenant,
  flagpilotOrgLimiter,
];

// Machine-readable contract for the public SDK endpoints, and a human-readable rendering of it
router.get("/openapi.json", (_req, res) => {
  res.setHeader("Cache-Control", "public, max-age=300");
  return res.json(flagpilotV1OpenApiDocument);
});

router.get("/docs", (_req, res) => {
  res.setHeader("Cache-Control", "public, max-age=300");
  return res.type("html").send(flagpilotV1DocsHtml);
});

// Identify endpoint to link anonymous ID -> authenticated User ID
router.post("/identify", ...sdkRoute(IdentifyRequestSchema), async (req, res) => {
  try {
    const { tenant, models } = tenantOf(req);
    const body = req.body as IdentifyRequest;
    const { anonymousId } = body;
    const attributes = body.attributes || {};
    const hasAttributes = Object.keys(attributes).length > 0;
    const { userId, error: userIdError } = readUserId(req, body.userId);
    if (userIdError) {
      return res.status(400).json({ error: userIdError });
    }
    const anonId = isValidAnonymousId(anonymousId) ? anonymousId : getExistingAnonymousUserId(req);

    if (!userId) {
      return res.status(400).json({ error: "Missing required parameters: userId is required." });
    }

    if (!anonId || anonId === userId) {
      return res.json({ status: "success", mergedCount: 0 });
    }

    // Only this key's tenant, project and environment: one key can never merge or modify
    // another project's (or environment's) logs
    const scope = {
      orgId: tenant.orgId,
      project: tenant.projectId,
      environment: tenant.environmentId,
    };
    const anonLogs = await models.EvaluationLog.find({
      ...scope,
      $or: [{ userId: anonId }, { anonUserId: anonId }],
    });

    let mergedCount = 0;

    for (const log of anonLogs) {
      // Check if user already has an assignment for this flag and goalEvent
      const existingUserLog = await models.EvaluationLog.findOne({
        ...scope,
        flag: log.flag,
        userId: userId,
        goalEvent: log.goalEvent,
      });

      const updateFields: Record<string, any> = {
        userId: userId,
        anonUserId: log.anonUserId || anonId,
      };

      // This anonymous log belongs to the caller's own session, so their new values may update it
      if (hasAttributes) {
        updateFields.attributes = { ...(log.attributes || {}), ...attributes };
      }

      if (!existingUserLog) {
        // Migrate log from anonId -> userId
        await models.EvaluationLog.updateOne({ ...scope, _id: log._id }, { $set: updateFields });
        mergedCount += 1;
      } else if (hasAttributes) {
        // The userId is not verified, so only fill in keys this user's log doesn't have yet
        await models.EvaluationLog.updateOne(
          { ...scope, _id: existingUserLog._id },
          { $set: { attributes: fillMissingAttributes(existingUserLog.attributes, attributes) } }
        );
      }
    }

    return res.json({ status: "success", mergedCount });
  } catch (error) {
    reportError(error, { msg: "Flagpilot identify failed" });
    return res.status(500).json({ error: "failed to identify user" });
  }
});

/** Counts an evaluation and labels the request span with its outcome. */
function evaluated(outcome: EvaluationOutcome, flagKey?: string): void {
  recordEvaluation(outcome);
  const span = trace.getActiveSpan();
  span?.setAttribute("flagpilot.evaluation.outcome", outcome);
  if (flagKey) span?.setAttribute("flagpilot.flag.key", flagKey);
}

// Evaluate & track remain public/unauthenticated endpoints since they are called from external client SDKs
router.post("/evaluate", ...sdkRoute(EvaluateRequestSchema), async (req, res) => {
  try {
    const { tenant, models } = tenantOf(req);
    const { flagKey, goalEvent, attributes, userId: bodyUserId } = req.body as EvaluateRequest;
    const storedAttributes = attributes || {};
    const { userId, error: userIdError } = readUserId(req, bodyUserId);
    if (userIdError) {
      return res.status(400).json({ error: userIdError });
    }

    if (!flagKey || !goalEvent) {
      return res.status(400).json({
        error: "Missing required parameters: flagKey and goalEvent are required.",
      });
    }

    const { anonUserId, created } = getAnonymousUserId(req);
    const orgId = tenant.orgId;
    const environment = tenant.environmentId;

    const flag = await getCachedFlag(models, orgId, tenant.projectId!, flagKey);

    if (!flag) {
      evaluated("not_found", flagKey);
      return res.status(404).json({ error: "Flag not found or inactive" });
    }

    if (!flag.trackedGoals.includes(goalEvent)) {
      await models.Flag.updateOne({ _id: flag._id, orgId }, { $addToSet: { trackedGoals: goalEvent } });
      flag.trackedGoals.push(goalEvent);
      await invalidateFlagCache(orgId, flag.project, flag.key);
    }

    if (created) {
      res.setHeader("Set-Cookie", buildCookieHeader(anonUserId));
    }

    const logScope = { orgId, flag: flag._id, environment };

    // Handle Completed Experiment Rollout
    if (flag.status === "completed") {
      const winningVariant =
        flag.variants.find((v) => v.key === flag.winningVariantKey) || flag.variants[0];

      if (flag.rolloutStrategy === "preserve_existing") {
        // Option 2: Returning users keep their existing assigned variant
        let existingLog = userId
          ? await models.EvaluationLog.findOne({ ...logScope, userId, goalEvent }).lean()
          : null;

        if (!existingLog && anonUserId) {
          existingLog = await models.EvaluationLog.findOne({
            ...logScope,
            $or: [{ userId: anonUserId }, { anonUserId: anonUserId }],
            goalEvent,
          }).lean();
        }

        if (existingLog) {
          const matchedKey = existingLog.variantKey;
          const historicalVariant = flag.variants.find((v) => v.key === matchedKey);
          if (historicalVariant) {
            evaluated("completed", flagKey);
            return res.json({
              variant: historicalVariant.key,
              value: historicalVariant.value,
              anonUserId,
              userId: userId || existingLog.userId,
              completed: true,
              winningVariant: winningVariant.key,
              rolloutStrategy: "preserve_existing",
            });
          }
        }
      }

      // Option 1 ("all") OR new users under Option 2: Return winning variant
      evaluated("completed", flagKey);
      return res.json({
        variant: winningVariant.key,
        value: winningVariant.value,
        anonUserId,
        userId,
        completed: true,
        winningVariant: winningVariant.key,
        rolloutStrategy: flag.rolloutStrategy || "all",
      });
    }

    // Check Audience Targeting Rules: if visitor does not match rules, serve default control without enrolling in experiment
    const isTargetMatch = matchesTargetingRules(flag.targetingRules, attributes);
    if (!isTargetMatch) {
      const defaultVariant = flag.variants[0] || { key: "control", value: null };
      evaluated("targeted_out", flagKey);
      trace.getActiveSpan()?.addEvent("flagpilot.targeting.miss");
      return res.json({
        variant: defaultVariant.key,
        value: defaultVariant.value,
        anonUserId,
        userId,
        targeted: false,
      });
    }

    // 1. First check if a sticky assignment exists by authenticated userId
    let existingLog = userId
      ? await models.EvaluationLog.findOne({ ...logScope, userId, goalEvent }).lean()
      : null;

    // 2. If not found by userId, check by anonUserId
    if (!existingLog && anonUserId) {
      const anonLog = await models.EvaluationLog.findOne({
        ...logScope,
        $or: [{ userId: anonUserId }, { anonUserId: anonUserId }],
        goalEvent,
      }).lean();

      if (anonLog) {
        existingLog = anonLog;
        // Upgrade/associate log to userId
        if (userId) {
          await models.EvaluationLog.updateOne(
            { orgId, _id: anonLog._id },
            { $set: { userId, anonUserId } }
          );
          existingLog.userId = userId;
        }
      }
    }

    if (existingLog) {
      // The caller's identity is not verified, so only fill in keys the log doesn't have yet
      if (Object.keys(storedAttributes).length > 0) {
        await models.EvaluationLog.updateOne(
          { orgId, _id: existingLog._id },
          { $set: { attributes: fillMissingAttributes(existingLog.attributes, storedAttributes) } }
        );
      }

      const variantKey = existingLog.variantKey;
      const existingVariant = flag.variants.find((variant) => variant.key === variantKey);
      if (!existingVariant) {
        return res.status(409).json({ error: "Assigned variant no longer exists for this flag" });
      }

      evaluated("sticky", flagKey);
      return res.json({
        variant: existingVariant.key,
        value: existingVariant.value,
        anonUserId,
        userId: userId || existingLog.userId,
      });
    }

    // 3. New evaluation
    const selectedVariant = selectWeightedVariant(flag.variants);
    const activeUserId = userId || anonUserId;

    // Atomically claim the assignment: if a concurrent request for the same user already
    // inserted one, we get theirs back instead of creating a conflicting second assignment.
    const assignmentFilter = { ...logScope, userId: activeUserId, goalEvent };
    let assignment: { variantKey: string } | null = null;
    let inserted = false;
    try {
      const result = await models.EvaluationLog.findOneAndUpdate(
        assignmentFilter,
        {
          $setOnInsert: {
            project: flag.project,
            anonUserId,
            variantKey: selectedVariant.key,
            attributes: storedAttributes,
          },
        },
        { upsert: true, new: true, includeResultMetadata: true, lean: true }
      );
      assignment = result.value;
      inserted = !result.lastErrorObject?.updatedExisting;
    } catch (error: any) {
      // Two simultaneous upserts can still race on the unique index; the loser reads the winner's row
      if (error?.code !== 11000) throw error;
      assignment = await models.EvaluationLog.findOne(assignmentFilter).lean();
    }

    const assignedVariant =
      flag.variants.find((variant) => variant.key === assignment?.variantKey) || selectedVariant;

    // Count the impression only for the request that actually created the assignment, and only
    // for production traffic so dev/staging never skews experiment stats
    if (inserted && tenant.isProduction) {
      await models.Flag.updateOne(
        { _id: flag._id, orgId, "variants.key": assignedVariant.key },
        { $inc: { "variants.$.impressions": 1 } }
      ).catch((error) => {
        logger.error({ err: error, "flagpilot.flag.key": flagKey }, "Flagpilot impression increment failed");
      });
    }

    evaluated(inserted ? "assigned" : "sticky", flagKey);
    return res.json({
      variant: assignedVariant.key,
      value: assignedVariant.value,
      anonUserId,
      userId: activeUserId,
    });
  } catch (err) {
    evaluated("error");
    reportError(err, { msg: "Flagpilot evaluate failed" });
    return res.status(500).json({ error: "failed to evaluate flag" });
  }
});

router.post("/track", ...sdkRoute(TrackRequestSchema), async (req, res) => {
  try {
    const { tenant, models } = tenantOf(req);
    const { eventName, eventId, userId: bodyUserId } = req.body as TrackRequest;
    const { userId, error: userIdError } = readUserId(req, bodyUserId);
    if (userIdError) {
      return res.status(400).json({ error: userIdError });
    }
    const anonUserId = getExistingAnonymousUserId(req);

    const userIdsToMatch = [userId, anonUserId].filter(Boolean) as string[];

    if (!eventName || userIdsToMatch.length === 0) {
      return res.status(400).json({ error: "Missing parameters or uninitialized session." });
    }

    // Idempotency: protect against automatic retry duplicates of the exact same network request.
    // Scoped per environment so two customers' (or environments') event ids can never collide.
    const idempotencyKey = eventId ? `${tenant.environmentId}:${eventId}` : null;
    if (idempotencyKey) {
      try {
        await models.TrackedEvent.create({ eventId: idempotencyKey });
      } catch (err: any) {
        if (err.code === 11000) {
          // Already accepted earlier; acknowledge without enqueueing again
          recordConversionDropped("duplicate_event");
          return res.status(200).json({ status: "queued" });
        }
        throw err;
      }
    }

    try {
      await enqueueTrackEvent({
        orgId: tenant.orgId,
        projectId: String(tenant.projectId),
        environmentId: tenant.environmentId,
        isProduction: !!tenant.isProduction,
        eventName,
        userIdsToMatch,
      });
    } catch (err) {
      // Release the idempotency marker so the client's retry of this event is not dropped
      if (idempotencyKey) {
        await models.TrackedEvent.deleteOne({ eventId: idempotencyKey }).catch(logCleanupError);
      }
      reportError(err, { msg: "Flagpilot track enqueue failed" });
      return res.status(503).json({ error: "Event could not be queued, please retry" });
    }

    return res.status(200).json({ status: "queued" });
  } catch (error) {
    reportError(error, { msg: "Flagpilot track failed" });
    return res.status(500).json({ error: "failed to track event" });
  }
});

export default router;
