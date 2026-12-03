import type { Attributes, Context, Link, SpanKind } from "@opentelemetry/api";
import {
  ParentBasedSampler,
  Sampler,
  SamplingDecision,
  SamplingResult,
  TraceIdRatioBasedSampler,
} from "@opentelemetry/sdk-trace-base";
import { ATTR_SAMPLE_RATE } from "./attributes";

/**
 * Head sampling for FlagPilot.
 *
 * - The public SDK endpoints (/api/flagpilot/v1/*) take most of the traffic, so only
 *   FLAGPILOT_TRACE_SAMPLE_RATIO_SDK (default 10%) of their traces are kept.
 * - Everything else (dashboard, control plane, other apps) keeps FLAGPILOT_TRACE_SAMPLE_RATIO (default 100%).
 * - An org's `traceSampleRate` overrides both, e.g. 1 to trace every request of a customer
 *   being debugged. It's looked up without I/O from the in-memory cache when the request
 *   arrives (see `registerSampleRateResolver`), so a cold cache falls back to the defaults.
 *
 * Ratios are applied by trace id, so all spans of a trace get the same decision, and child
 * spans follow their parent.
 */

/** Resolves an org's own sample rate from request headers, synchronously. */
export type SampleRateResolver = (headers: {
  apiKey?: string;
  orgId?: string;
}) => number | undefined;

let resolver: SampleRateResolver | null = null;

/** Registered by the cache service, so this module never imports the data layer. */
export function registerSampleRateResolver(fn: SampleRateResolver): void {
  resolver = fn;
}

const SDK_PATH_PREFIX = "/api/flagpilot/v1/";

function readRatio(envName: string, fallback: number): number {
  const raw = process.env[envName];
  if (raw === undefined || raw === "") return fallback;
  const value = Number(raw);
  return Number.isFinite(value) && value >= 0 && value <= 1 ? value : fallback;
}

function headerValue(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

/** The sample rate for an incoming request, from its path and (if cached) its tenant. */
export function sampleRateForRequest(
  path: string | undefined,
  headers: Record<string, string | string[] | undefined>
): number {
  try {
    const override = resolver?.({
      apiKey: headerValue(headers["x-api-key"]),
      orgId: headerValue(headers["x-flagpilot-org-id"]),
    });
    if (override !== undefined && Number.isFinite(override)) {
      return Math.min(1, Math.max(0, override));
    }
  } catch {
    // Sampling must never fail a request
  }
  return path?.startsWith(SDK_PATH_PREFIX)
    ? readRatio("FLAGPILOT_TRACE_SAMPLE_RATIO_SDK", 0.1)
    : readRatio("FLAGPILOT_TRACE_SAMPLE_RATIO", 1);
}

/** Root sampler: uses the rate the HTTP hook put on the server span, else the default ratio. */
class FlagpilotRootSampler implements Sampler {
  private readonly samplers = new Map<number, Sampler>();

  shouldSample(
    context: Context,
    traceId: string,
    spanName: string,
    spanKind: SpanKind,
    attributes: Attributes,
    links: Link[]
  ): SamplingResult {
    const hinted = attributes[ATTR_SAMPLE_RATE];
    const rate = typeof hinted === "number" ? hinted : readRatio("FLAGPILOT_TRACE_SAMPLE_RATIO", 1);
    if (rate >= 1) return { decision: SamplingDecision.RECORD_AND_SAMPLED };
    if (rate <= 0) return { decision: SamplingDecision.NOT_RECORD };
    let sampler = this.samplers.get(rate);
    if (!sampler) {
      sampler = new TraceIdRatioBasedSampler(rate);
      this.samplers.set(rate, sampler);
    }
    return sampler.shouldSample(context, traceId, spanName, spanKind, attributes, links);
  }

  toString(): string {
    return "FlagpilotRootSampler";
  }
}

export function createFlagpilotSampler(): Sampler {
  const root = new FlagpilotRootSampler();
  // A `traceparent` from outside (e.g. a browser calling /v1) must not be able to force
  // sampling on the hot path, so remote parents get the same decision as a new trace.
  return new ParentBasedSampler({ root, remoteParentSampled: root, remoteParentNotSampled: root });
}
