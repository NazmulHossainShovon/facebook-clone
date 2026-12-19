import express from "express";
import { reportError } from "../../observability/errors";
import { recalculateFlagWeights } from "../../services/flagpilotTrackService";
import { invalidateFlagCache } from "../../services/flagpilotCacheService";
import {
  CreateVariantInput,
  isClientError,
  isDuplicateKeyError,
  isValidObjectId,
  mergeAndValidateVariants,
  normalizeVariants,
  tenantOf,
} from "./helpers";

const router = express.Router();

router.post("/flags", async (req, res) => {
  try {
    const { tenant, models } = tenantOf(req);
    const {
      projectId,
      key,
      description,
      status,
      variants,
      goalSettings,
      targetingRules,
      minImpressionsBeforeOptimization,
      minConversionsBeforeOptimization,
      minRuntimeDaysBeforeOptimization,
      maxRepeatableConversionsPerUserPerHour,
    } = req.body;

    if (!projectId || !key || !variants) {
      return res.status(400).json({
        error: "projectId, key, and variants are required",
      });
    }

    if (!isValidObjectId(projectId)) {
      return res.status(400).json({ error: "invalid projectId" });
    }

    // Another tenant's project is indistinguishable from a missing one
    const project = await models.Project.findOne({ _id: projectId, orgId: tenant.orgId }).lean();
    if (!project) {
      return res.status(404).json({ error: "project not found" });
    }

    const normalizedVariants = normalizeVariants(variants);

    const flag = new models.Flag({
      orgId: tenant.orgId,
      project: projectId,
      key,
      description,
      status: status || "active",
      minImpressionsBeforeOptimization: minImpressionsBeforeOptimization || 100,
      minConversionsBeforeOptimization: minConversionsBeforeOptimization !== undefined ? minConversionsBeforeOptimization : 10,
      minRuntimeDaysBeforeOptimization: minRuntimeDaysBeforeOptimization !== undefined ? minRuntimeDaysBeforeOptimization : 0,
      ...(maxRepeatableConversionsPerUserPerHour !== undefined ? { maxRepeatableConversionsPerUserPerHour } : {}),
      trackedGoals: [],
      goalSettings: goalSettings || [],
      targetingRules: targetingRules || [],
      variants: normalizedVariants,
    });

    await flag.save();
    await invalidateFlagCache(flag.orgId, flag.project, flag.key);
    return res.status(201).json(flag);
  } catch (err: unknown) {
    if (isDuplicateKeyError(err)) {
      return res.status(400).json({ error: "duplicate flag key for project" });
    }
    if (isClientError(err)) {
      return res.status(400).json({ error: err.message });
    }
    reportError(err);
    return res.status(500).json({ error: "failed to create flag" });
  }
});

router.get("/flags", async (req, res) => {
  try {
    const { tenant, models } = tenantOf(req);
    const { projectId } = req.query;
    if (!projectId) {
      return res.status(400).json({ error: "projectId is required" });
    }

    if (!isValidObjectId(projectId)) {
      return res.status(400).json({ error: "invalid projectId" });
    }

    const project = await models.Project.findOne({ _id: projectId, orgId: tenant.orgId }).lean();
    if (!project) {
      return res.status(404).json({ error: "project not found" });
    }

    const flags = await models.Flag.find({ orgId: tenant.orgId, project: projectId })
      .sort({ createdAt: -1 })
      .lean();

    return res.json(flags);
  } catch (err) {
    reportError(err);
    return res.status(500).json({ error: "failed to fetch flags" });
  }
});

router.get("/flags/:id", async (req, res) => {
  try {
    const { tenant, models } = tenantOf(req);
    if (!isValidObjectId(req.params.id)) {
      return res.status(404).json({ error: "flag not found" });
    }
    const flag = await models.Flag.findOne({ _id: req.params.id, orgId: tenant.orgId });
    if (!flag) {
      return res.status(404).json({ error: "flag not found" });
    }

    return res.json(flag);
  } catch (err) {
    reportError(err);
    return res.status(500).json({ error: "failed to fetch flag" });
  }
});

router.put("/flags/:id", async (req, res) => {
  try {
    const { tenant, models } = tenantOf(req);
    if (!isValidObjectId(req.params.id)) {
      return res.status(404).json({ error: "flag not found" });
    }
    const flagToUpdate = await models.Flag.findOne({ _id: req.params.id, orgId: tenant.orgId });
    if (!flagToUpdate) {
      return res.status(404).json({ error: "flag not found" });
    }

    // Completion is owned by the declare-winner endpoint, which also sets the winner and freezes weights
    const requestedStatus = req.body?.status;
    if (requestedStatus === "completed" && flagToUpdate.status !== "completed") {
      return res.status(400).json({
        error: "Use POST /flags/:id/declare-winner to complete an experiment",
      });
    }

    if (flagToUpdate.status === "completed") {
      if (requestedStatus !== undefined && requestedStatus !== "completed" && requestedStatus !== "archived") {
        return res.status(400).json({ error: "A completed experiment can only be archived" });
      }
      if (Array.isArray(req.body?.variants)) {
        // The dashboard edit form always resubmits variants; accept that as long as nothing actually changed
        const incoming = req.body.variants as CreateVariantInput[];
        const unchanged =
          incoming.length === flagToUpdate.variants.length &&
          incoming.every((iv) => {
            const existing = flagToUpdate.variants.find((v) => v.key === (iv.key || "").trim());
            return existing && JSON.stringify(existing.value) === JSON.stringify(iv.value);
          });
        if (!unchanged) {
          return res.status(400).json({ error: "Variants of a completed experiment cannot be changed" });
        }
        delete req.body.variants;
      }
    }

    const update: Record<string, unknown> = {};
    const allowed = [
      "description",
      "status",
      "minImpressionsBeforeOptimization",
      "minConversionsBeforeOptimization",
      "minRuntimeDaysBeforeOptimization",
      "maxRepeatableConversionsPerUserPerHour",
      "variants",
      "goalSettings",
      "targetingRules",
    ];

    for (const key of allowed) {
      if (key in req.body) {
        update[key] = req.body[key];
      }
    }

    let isKeysSetIdentical = true;
    if (Array.isArray(update.variants)) {
      const existingKeys = new Set(flagToUpdate.variants.map((v) => v.key));
      const incomingKeys = new Set((update.variants as CreateVariantInput[]).map((v) => (v.key || "").trim()));
      isKeysSetIdentical =
        existingKeys.size === incomingKeys.size &&
        [...existingKeys].every((k) => incomingKeys.has(k));

      update.variants = mergeAndValidateVariants(flagToUpdate.variants, update.variants as CreateVariantInput[]);
    }

    const flag = await models.Flag.findOneAndUpdate({ _id: req.params.id, orgId: tenant.orgId }, update, {
      new: true,
      runValidators: true,
    });

    if (!flag) {
      return res.status(404).json({ error: "flag not found" });
    }

    // Automatically recalculate weights if we now meet or exceed the optimization threshold
    // Only automatically recalculate if the variant keys did NOT change.
    // If a new variant was added, we want to skip immediate recalculation so the new variant can collect impressions with its initial fair weight!
    const totalImpressions = flag.variants.reduce((sum, v) => sum + v.impressions, 0);
    const totalConversions = flag.variants.reduce((sum, v) => sum + v.conversions, 0);
    const minConversions = flag.minConversionsBeforeOptimization !== undefined ? flag.minConversionsBeforeOptimization : 10;
    const elapsedDays = (Date.now() - new Date(flag.createdAt).getTime()) / (1000 * 60 * 60 * 24);
    const minRuntimeDays = flag.minRuntimeDaysBeforeOptimization || 0;

    if (
      flag.status === "active" &&
      isKeysSetIdentical &&
      totalImpressions >= flag.minImpressionsBeforeOptimization &&
      totalConversions >= minConversions &&
      elapsedDays >= minRuntimeDays
    ) {
      await recalculateFlagWeights(models, flag);
      const updatedFlag = await models.Flag.findOne({ _id: flag._id, orgId: tenant.orgId }).lean();
      await invalidateFlagCache(flag.orgId, flag.project, flag.key);
      return res.json(updatedFlag);
    }

    await invalidateFlagCache(flag.orgId, flag.project, flag.key);
    return res.json(flag);
  } catch (err: unknown) {
    if (isClientError(err)) {
      return res.status(400).json({ error: err.message });
    }
    reportError(err);
    return res.status(500).json({ error: "failed to update flag" });
  }
});

// Declare winner endpoint to finalize an experiment and choose rollout strategy
router.post("/flags/:id/declare-winner", async (req, res) => {
  try {
    const { tenant, models } = tenantOf(req);
    if (!isValidObjectId(req.params.id)) {
      return res.status(404).json({ error: "flag not found" });
    }
    const flag = await models.Flag.findOne({ _id: req.params.id, orgId: tenant.orgId });
    if (!flag) {
      return res.status(404).json({ error: "flag not found" });
    }

    const { winningVariantKey, rolloutStrategy } = req.body;
    if (!winningVariantKey) {
      return res.status(400).json({ error: "winningVariantKey is required" });
    }

    if (flag.status !== "active" && flag.status !== "paused") {
      return res.status(409).json({
        error: `Cannot declare a winner on a flag with status '${flag.status}'`,
      });
    }

    const matchedVariant = flag.variants.find((v) => v.key === winningVariantKey);
    if (!matchedVariant) {
      return res.status(400).json({ error: `Variant '${winningVariantKey}' not found in flag variants` });
    }

    const validStrategy = rolloutStrategy === "preserve_existing" ? "preserve_existing" : "all";

    // Freeze live traffic weights to 100% for the winning variant and 0% for others.
    // Mutate in place so Mongoose only $sets each variant's currentWeight, leaving
    // impressions/conversions untouched (avoids clobbering concurrent /v1/track $inc's).
    for (const v of flag.variants) {
      v.currentWeight = v.key === winningVariantKey ? 1 : 0;
    }

    flag.status = "completed";
    flag.winningVariantKey = winningVariantKey;
    flag.rolloutStrategy = validStrategy;
    flag.completedAt = new Date();

    await flag.save();
    await invalidateFlagCache(flag.orgId, flag.project, flag.key);
    return res.json(flag);
  } catch (err: unknown) {
    if (isClientError(err)) {
      return res.status(400).json({ error: err.message });
    }
    reportError(err);
    return res.status(500).json({ error: "failed to declare winner" });
  }
});

export default router;
