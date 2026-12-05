import { Attributes, Counter, Histogram, metrics } from "@opentelemetry/api";
import { currentTenant, TenantContext } from "../services/flagpilotTenantContext";
import { ATTR_ENVIRONMENT_PRODUCTION, ATTR_TENANT_ID } from "./attributes";

/**
 * FlagPilot metrics, all labelled with `tenant.id` so usage, errors and latency can be broken
 * down per customer. Labels stay low-cardinality on purpose: never user ids, anonymous ids,
 * flag keys, project or environment ids (those go on spans and logs).
 */

export const TENANT_OTHER = "other";
export const TENANT_UNKNOWN = "unknown";

const seenTenants = new Set<string>();

function maxTenants(): number {
  const value = Number(process.env.FLAGPILOT_METRICS_MAX_TENANTS);
  return Number.isFinite(value) && value > 0 ? value : 500;
}

/**
 * The metric label for a tenant. Past FLAGPILOT_METRICS_MAX_TENANTS distinct tenants (default 500)
 * in this process, new ones are reported as "other" so the series count stays bounded.
 */
export function tenantLabel(orgId: string | undefined | null): string {
  if (!orgId) return TENANT_UNKNOWN;
  const id = String(orgId);
  if (seenTenants.has(id)) return id;
  if (seenTenants.size >= maxTenants()) return TENANT_OTHER;
  seenTenants.add(id);
  return id;
}

/** Test helper. */
export function resetTenantLabels(): void {
  seenTenants.clear();
}

function tenantAttrs(ctx: TenantContext | undefined = currentTenant()): Attributes {
  const attrs: Attributes = { [ATTR_TENANT_ID]: tenantLabel(ctx?.orgId) };
  if (ctx?.isProduction !== undefined) attrs[ATTR_ENVIRONMENT_PRODUCTION] = ctx.isProduction;
  return attrs;
}

// Instruments are created on first use, after the SDK (if any) has registered its meter provider
type Instruments = {
  httpDuration: Histogram;
  evaluations: Counter;
  conversions: Counter;
  conversionsDropped: Counter;
  rateLimitRejections: Counter;
  trackJobs: Counter;
  trackQueueLag: Histogram;
  cacheLookups: Counter;
  dbDuration: Histogram;
  errors: Counter;
};
let instruments: Instruments | null = null;

function get(): Instruments {
  if (instruments) return instruments;
  const meter = metrics.getMeter("flagpilot");
  instruments = {
    httpDuration: meter.createHistogram("flagpilot.http.server.duration", {
      description: "FlagPilot API request duration, per tenant and route",
      unit: "s",
    }),
    evaluations: meter.createCounter("flagpilot.evaluations", {
      description: "Flag evaluations served by /v1/evaluate, by outcome",
    }),
    conversions: meter.createCounter("flagpilot.conversions", {
      description: "Conversions attributed to an assignment",
    }),
    conversionsDropped: meter.createCounter("flagpilot.conversions.dropped", {
      description: "Conversion events that were not counted, by reason",
    }),
    rateLimitRejections: meter.createCounter("flagpilot.rate_limit.rejections", {
      description: "Requests rejected with 429, by limiter scope",
    }),
    trackJobs: meter.createCounter("flagpilot.track.jobs", {
      description: "Track queue jobs processed, by outcome",
    }),
    trackQueueLag: meter.createHistogram("flagpilot.track.queue.lag", {
      description: "Time from enqueueing a track event to the worker starting it",
      unit: "s",
    }),
    cacheLookups: meter.createCounter("flagpilot.cache.lookups", {
      description: "Flag / API key / org cache lookups, by result (l1_hit, l2_hit, miss, error)",
    }),
    dbDuration: meter.createHistogram("flagpilot.db.operation.duration", {
      description: "MongoDB operation duration on FlagPilot collections",
      unit: "s",
    }),
    errors: meter.createCounter("flagpilot.errors", {
      description: "Unexpected exceptions reported by reportError(), by error type and code location",
    }),
  };
  return instruments;
}

/** Test helper: forget instruments so a test's meter provider is picked up. */
export function resetInstruments(): void {
  instruments = null;
}

export function recordHttpRequest(
  ctx: TenantContext | undefined,
  attrs: { method: string; route: string; status: number },
  seconds: number
): void {
  get().httpDuration.record(seconds, {
    ...tenantAttrs(ctx),
    "http.request.method": attrs.method,
    "http.route": attrs.route,
    "http.response.status_code": attrs.status,
  });
}

export type EvaluationOutcome = "assigned" | "sticky" | "targeted_out" | "completed" | "not_found" | "error";

export function recordEvaluation(outcome: EvaluationOutcome, ctx?: TenantContext): void {
  get().evaluations.add(1, { ...tenantAttrs(ctx), outcome });
}

export function recordConversion(ctx?: TenantContext): void {
  get().conversions.add(1, tenantAttrs(ctx));
}

export type ConversionDropReason = "over_cap" | "unmatched" | "duplicate_event";

export function recordConversionDropped(reason: ConversionDropReason, ctx?: TenantContext): void {
  get().conversionsDropped.add(1, { ...tenantAttrs(ctx), reason });
}

export function recordRateLimitRejection(scope: "ip" | "key" | "org", orgId?: string): void {
  get().rateLimitRejections.add(1, { [ATTR_TENANT_ID]: tenantLabel(orgId), scope });
}

export function recordTrackJob(
  outcome: "completed" | "retrying" | "failed" | "dropped",
  orgId?: string
): void {
  get().trackJobs.add(1, { [ATTR_TENANT_ID]: tenantLabel(orgId), outcome });
}

export function recordTrackQueueLag(seconds: number, orgId?: string): void {
  get().trackQueueLag.record(Math.max(0, seconds), { [ATTR_TENANT_ID]: tenantLabel(orgId) });
}

export type CacheLookupResult = "l1_hit" | "l2_hit" | "miss" | "error";

export function recordCacheLookup(cache: string, result: CacheLookupResult): void {
  get().cacheLookups.add(1, { ...tenantAttrs(), cache, result });
}

export function recordDbOperation(
  attrs: { collection: string; operation: string; database: string; error: boolean },
  seconds: number
): void {
  get().dbDuration.record(seconds, {
    ...tenantAttrs(),
    "db.collection.name": attrs.collection,
    "db.operation.name": attrs.operation,
    "db.namespace": attrs.database,
    "error.type": attrs.error ? "error" : "none",
  });
}

/**
 * One unexpected exception. `error.location` is a file:function in our code (no line numbers),
 * so it stays bounded by the size of the codebase, not by traffic.
 */
export function recordError(attrs: { type: string; location: string; source: string }): void {
  get().errors.add(1, {
    ...tenantAttrs(),
    "error.type": attrs.type,
    "error.location": attrs.location,
    "error.source": attrs.source,
  });
}
