import express from "express";
import { reportError } from "../../observability/errors";
import {
  activeKeyPrefixes,
  issueApiKey,
  revokeEnvironmentKeys,
  rotateEnvironmentKey,
} from "../../services/flagpilotApiKeyService";
import { isValidObjectId, logCleanupError, tenantOf } from "./helpers";
import { requireRole } from "./tenantMiddleware";

const router = express.Router();

/** Environments of a project, each with its live key's prefix (never the key itself). */
router.get("/projects/:id/environments", async (req, res) => {
  try {
    const { tenant, models } = tenantOf(req);
    if (!isValidObjectId(req.params.id)) {
      return res.status(404).json({ error: "project not found" });
    }
    const project = await models.Project.findOne({ _id: req.params.id, orgId: tenant.orgId }).lean();
    if (!project) {
      return res.status(404).json({ error: "project not found" });
    }

    const environments = await models.Environment.find({ orgId: tenant.orgId, project: project._id })
      .sort({ isProduction: -1, createdAt: 1 })
      .lean();
    const prefixes = await activeKeyPrefixes(
      tenant.orgId,
      environments.map((env) => env._id)
    );
    return res.json(
      environments.map((env) => ({ ...env, keyPrefix: prefixes.get(String(env._id)) ?? null }))
    );
  } catch (err) {
    reportError(err);
    return res.status(500).json({ error: "failed to fetch environments" });
  }
});

/** Creates an environment and returns its SDK key once. */
router.post("/environments", requireRole("admin"), async (req, res) => {
  const { tenant, models } = tenantOf(req);
  const { projectId, isProduction } = req.body ?? {};
  const name = typeof req.body?.name === "string" ? req.body.name.trim() : "";
  if (!name || !projectId) {
    return res.status(400).json({ error: "name and projectId are required" });
  }
  if (!isValidObjectId(projectId)) {
    return res.status(404).json({ error: "project not found" });
  }

  try {
    const project = await models.Project.findOne({ _id: projectId, orgId: tenant.orgId }).lean();
    if (!project) {
      return res.status(404).json({ error: "project not found" });
    }

    const environment = await models.Environment.create({
      name,
      orgId: tenant.orgId,
      project: project._id,
      isProduction: isProduction === true,
    });
    try {
      const { apiKey, keyPrefix } = await issueApiKey({
        orgId: tenant.orgId,
        projectId: project._id,
        environmentId: environment._id,
        isProduction: environment.isProduction,
      });
      return res.status(201).json({ ...environment.toObject(), apiKey, keyPrefix });
    } catch (err) {
      await models.Environment.deleteOne({ orgId: tenant.orgId, _id: environment._id }).catch(logCleanupError);
      throw err;
    }
  } catch (err: unknown) {
    if ((err as { code?: number })?.code === 11000) {
      return res.status(400).json({ error: "an environment with this name already exists in the project" });
    }
    reportError(err);
    return res.status(500).json({ error: "failed to create environment" });
  }
});

/** Revokes the environment's current key immediately and returns a new one, once. */
router.post("/environments/:id/rotate-key", requireRole("admin"), async (req, res) => {
  try {
    const { tenant, models } = tenantOf(req);
    if (!isValidObjectId(req.params.id)) {
      return res.status(404).json({ error: "environment not found" });
    }
    const environment = await models.Environment.findOne({ _id: req.params.id, orgId: tenant.orgId }).lean();
    if (!environment) {
      return res.status(404).json({ error: "environment not found" });
    }

    const { apiKey, keyPrefix } = await rotateEnvironmentKey({
      orgId: tenant.orgId,
      projectId: environment.project,
      environmentId: environment._id,
      isProduction: environment.isProduction,
    });
    return res.json({ ...environment, apiKey, keyPrefix });
  } catch (err) {
    reportError(err);
    return res.status(500).json({ error: "failed to rotate key" });
  }
});

/** Deletes an environment and revokes its keys. A project always keeps at least one environment. */
router.delete("/environments/:id", requireRole("admin"), async (req, res) => {
  try {
    const { tenant, models } = tenantOf(req);
    if (!isValidObjectId(req.params.id)) {
      return res.status(404).json({ error: "environment not found" });
    }
    const environment = await models.Environment.findOne({ _id: req.params.id, orgId: tenant.orgId }).lean();
    if (!environment) {
      return res.status(404).json({ error: "environment not found" });
    }

    const siblings = await models.Environment.countDocuments({ orgId: tenant.orgId, project: environment.project });
    if (siblings <= 1) {
      return res.status(409).json({ error: "A project must keep at least one environment" });
    }

    await revokeEnvironmentKeys(tenant.orgId, environment._id);
    await models.Environment.deleteOne({ orgId: tenant.orgId, _id: environment._id });
    return res.json({ status: "deleted" });
  } catch (err) {
    reportError(err);
    return res.status(500).json({ error: "failed to delete environment" });
  }
});

export default router;
