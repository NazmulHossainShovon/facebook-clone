import { randomUUID } from "crypto";
import { NextFunction, Request, Response } from "express";
import pinoHttp from "pino-http";
import { logger } from "./logger";
import { tenantAttributes } from "./attributes";
import { recordHttpRequest } from "./metrics";
import { currentTenant } from "../services/flagpilotTenantContext";

/** The route template (e.g. /api/flagpilot/v1/evaluate, /api/flagpilot/flags/:id), never the raw URL. */
export function routeTemplate(req: Request): string {
  const routePath = req.route?.path;
  if (typeof routePath !== "string") return "unmatched";
  return `${req.baseUrl}${routePath === "/" ? "" : routePath}` || "/";
}

/** Per-tenant request duration metric for the FlagPilot API. */
export function httpMetrics(req: Request, res: Response, next: NextFunction): void {
  const start = process.hrtime.bigint();
  res.once("finish", () => {
    const seconds = Number(process.hrtime.bigint() - start) / 1e9;
    recordHttpRequest(req.tenant, { method: req.method, route: routeTemplate(req), status: res.statusCode }, seconds);
  });
  next();
}

/**
 * One access-log line per request, with the tenant resolved during the request. Successful
 * requests log at debug to keep the hot /v1 path quiet; 4xx at warn, 5xx at error.
 */
export const httpLogger = pinoHttp({
  logger,
  genReqId: (req) => (req.headers["x-request-id"] as string) || randomUUID(),
  customLogLevel: (_req, res, err) => {
    if (err || res.statusCode >= 500) return "error";
    if (res.statusCode >= 400) return "warn";
    return "debug";
  },
  // Called when the request arrives (before routing) and again when it completes; only the
  // completion line needs the route. Tenant fields normally come from the logger's mixin; add
  // them here only if the tenant context didn't reach the response's "finish" event.
  customProps: (req, res) => {
    if (!res.writableFinished && !res.headersSent) return {};
    const tenant = (req as Request).tenant;
    return {
      ...(tenant && !currentTenant() ? tenantAttributes(tenant) : {}),
      "http.route": routeTemplate(req as Request),
    };
  },
  serializers: {
    req: (req) => ({ id: req.id, method: req.method, url: req.url?.split("?")[0] }),
    res: (res) => ({ statusCode: res.statusCode }),
  },
});
