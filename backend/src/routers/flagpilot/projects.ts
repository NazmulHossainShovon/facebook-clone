import express from "express";
import { reportError } from "../../observability/errors";
import { issueApiKey } from "../../services/flagpilotApiKeyService";
import { isValidObjectId, logCleanupError, tenantOf } from "./helpers";

const router = express.Router();

/**
 * Creates a project with a Production environment. The response carries that environment's
 * SDK key in `apiKey`; it is shown only this once (only its hash is stored).
 */
router.post("/projects", async (req, res) => {
  const { tenant, models } = tenantOf(req);
  const name = typeof req.body?.name === "string" ? req.body.name.trim() : "";
  if (!name) {
    return res.status(400).json({ error: "name is required" });
  }

  const project = await models.Project.create({ name, orgId: tenant.orgId }).catch((err) => {
    reportError(err);
    return null;
  });
  if (!project) {
    return res.status(500).json({ error: "failed to create project" });
  }

  try {
    const environment = await models.Environment.create({
      name: "Production",
      orgId: tenant.orgId,
      project: project._id,
      isProduction: true,
    });
    const { apiKey, keyPrefix } = await issueApiKey({
      orgId: tenant.orgId,
      projectId: project._id,
      environmentId: environment._id,
      isProduction: true,
    });

    return res.status(201).json({
      ...project.toObject(),
      apiKey,
      environment: { ...environment.toObject(), keyPrefix },
    });
  } catch (err) {
    reportError(err);
    // Don't leave a project without a working environment behind
    await models.Environment.deleteMany({ orgId: tenant.orgId, project: project._id }).catch(logCleanupError);
    await models.Project.deleteOne({ orgId: tenant.orgId, _id: project._id }).catch(logCleanupError);
    return res.status(500).json({ error: "failed to create project" });
  }
});

router.get("/projects", async (req, res) => {
  try {
    const { tenant, models } = tenantOf(req);
    const projects = await models.Project.find({ orgId: tenant.orgId }).sort({ createdAt: -1 }).lean();
    return res.json(projects);
  } catch (err) {
    reportError(err);
    return res.status(500).json({ error: "failed to fetch projects" });
  }
});

router.get("/projects/:id", async (req, res) => {
  try {
    const { tenant, models } = tenantOf(req);
    if (!isValidObjectId(req.params.id)) {
      return res.status(404).json({ error: "project not found" });
    }
    const project = await models.Project.findOne({ _id: req.params.id, orgId: tenant.orgId }).lean();
    if (!project) {
      return res.status(404).json({ error: "project not found" });
    }
    return res.json(project);
  } catch (err) {
    reportError(err);
    return res.status(500).json({ error: "failed to fetch project" });
  }
});

export default router;
