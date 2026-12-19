import express from "express";
import { flagpilotApiKeyLimiter, flagpilotIpLimiter } from "../flagpilotRateLimit";
import { requireUserTenant } from "./tenantMiddleware";
import { httpLogger, httpMetrics } from "../../observability/httpTelemetry";
import { errorHandler } from "../../observability/errors";
import sdkRouter from "./sdk";
import orgsRouter from "./orgs";
import projectsRouter from "./projects";
import environmentsRouter from "./environments";
import flagsRouter from "./flags";

export { MAX_ATTRIBUTE_KEYS, MAX_ATTRIBUTE_VALUE_LENGTH } from "../../schemas/flagpilotV1Schemas";

/**
 * FlagPilot API, mounted at /api/flagpilot.
 *
 * Every data route runs inside a resolved tenant:
 * - /v1/*  (public SDK): tenant, project and environment come from the x-api-key header
 * - /orgs  (control plane): authorized per org from the caller's membership
 * - everything else (dashboard): the signed-in user's selected org (x-flagpilot-org-id)
 */
const router = express.Router();

// Per-tenant access logs and latency metrics (the tenant is read when the response finishes)
router.use(httpLogger, httpMetrics);

// Public SDK endpoints are reachable with a key shipped to browsers, so rate-limit them
router.use("/v1", flagpilotIpLimiter, flagpilotApiKeyLimiter, sdkRouter);

router.use("/orgs", orgsRouter);

router.use(requireUserTenant);
router.use(projectsRouter);
router.use(environmentsRouter);
router.use(flagsRouter);

// Reports anything a route passed to next(err) or threw synchronously; must stay last
router.use(errorHandler);

export default router;
