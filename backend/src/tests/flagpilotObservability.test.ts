/**
 * Tenant-aware observability: spans, logs and metrics produced inside a tenant carry its id,
 * traces continue across the track queue, sampling honours per-route and per-org rates, and
 * the metric tenant label is bounded.
 */
import { Writable } from "stream";
import request from "supertest";
import mongoose from "mongoose";
import { context, metrics, propagation, ROOT_CONTEXT, SpanKind, trace } from "@opentelemetry/api";
import { W3CTraceContextPropagator } from "@opentelemetry/core";
import { AsyncLocalStorageContextManager } from "@opentelemetry/context-async-hooks";
import {
  BasicTracerProvider,
  InMemorySpanExporter,
  SimpleSpanProcessor,
} from "@opentelemetry/sdk-trace-base";
import {
  AggregationTemporality,
  DataPointType,
  MeterProvider,
  MetricReader,
  ResourceMetrics,
} from "@opentelemetry/sdk-metrics";
import { app } from "../index";
import { runWithTenant, TenantContext } from "../services/flagpilotTenantContext";
import { TenantSpanProcessor } from "../observability/tenantSpanProcessor";
import { withConsumerSpan, withProducerSpan } from "../observability/queueTracing";
import { createLogger } from "../observability/logger";
import {
  recordEvaluation,
  resetInstruments,
  resetTenantLabels,
  tenantLabel,
  TENANT_OTHER,
} from "../observability/metrics";
import { registerSampleRateResolver, sampleRateForRequest } from "../observability/sampling";
import {
  buildApiKeyCacheKey,
  buildOrgCacheKey,
  hashApiKey,
  localApiKeyCache,
  localOrgCache,
  peekTraceSampleRate,
} from "../services/flagpilotCacheService";
import { closeFlagpilotTrackQueue } from "../queues/flagpilotTrackQueue";
import { closeDataPlaneConnections } from "../services/flagpilotDataPlane";

const BASE_URI = process.env.TEST_MONGODB_URI || process.env.MONGODB_URI || "mongodb://localhost:27017/flagpilot-test";
const DB_NAME = "flagpilot-observability-test";

class TestMetricReader extends MetricReader {
  constructor() {
    super({ aggregationTemporalitySelector: () => AggregationTemporality.CUMULATIVE });
  }
  protected async onForceFlush(): Promise<void> {}
  protected async onShutdown(): Promise<void> {}
}

const spanExporter = new InMemorySpanExporter();
const tracerProvider = new BasicTracerProvider({
  spanProcessors: [new TenantSpanProcessor(), new SimpleSpanProcessor(spanExporter)],
} as any);
const metricReader = new TestMetricReader();
const meterProvider = new MeterProvider({ readers: [metricReader] });

const tenant: TenantContext = {
  orgId: "org_acme",
  source: "apiKey",
  projectId: "proj_1",
  environmentId: "env_prod",
  isProduction: true,
};

const tracer = () => trace.getTracer("test");

async function collectPoints(name: string) {
  const { resourceMetrics } = (await metricReader.collect()) as { resourceMetrics: ResourceMetrics };
  const metric = resourceMetrics.scopeMetrics.flatMap((s) => s.metrics).find((m) => m.descriptor.name === name);
  return metric ? { type: metric.dataPointType, points: metric.dataPoints as any[] } : { type: undefined, points: [] };
}

describe("FlagPilot observability", () => {
  beforeAll(async () => {
    context.setGlobalContextManager(new AsyncLocalStorageContextManager().enable());
    propagation.setGlobalPropagator(new W3CTraceContextPropagator());
    trace.setGlobalTracerProvider(tracerProvider);
    metrics.setGlobalMeterProvider(meterProvider);
    resetInstruments();

    if (mongoose.connection.readyState === 0) {
      await mongoose.connect(BASE_URI, { dbName: DB_NAME });
    }
  }, 30000);

  afterAll(async () => {
    await closeFlagpilotTrackQueue();
    await closeDataPlaneConnections();
    await mongoose.connection.db.dropDatabase();
    await mongoose.connection.close();
    await tracerProvider.shutdown();
    await meterProvider.shutdown();
  }, 30000);

  beforeEach(() => spanExporter.reset());

  describe("traces", () => {
    it("tags the active span and every child span with the tenant", () => {
      tracer().startActiveSpan("request", (root) => {
        runWithTenant(tenant, () => {
          tracer().startSpan("mongodb.find").end();
        });
        root.end();
      });

      const spans = spanExporter.getFinishedSpans();
      const root = spans.find((s) => s.name === "request")!;
      const child = spans.find((s) => s.name === "mongodb.find")!;
      expect(root.attributes["tenant.id"]).toBe("org_acme");
      expect(child.attributes).toMatchObject({
        "tenant.id": "org_acme",
        "flagpilot.project.id": "proj_1",
        "flagpilot.environment.id": "env_prod",
        "flagpilot.environment.production": true,
        "flagpilot.tenant.source": "apiKey",
      });
    });

    it("leaves spans outside a tenant untagged", () => {
      tracer().startSpan("startup").end();
      expect(spanExporter.getFinishedSpans()[0].attributes["tenant.id"]).toBeUndefined();
    });

    it("continues the request's trace in the track-queue worker", async () => {
      let carrier: Record<string, string> = {};
      await tracer().startActiveSpan("POST /v1/track", async (requestSpan) => {
        await withProducerSpan("flagpilot-track", async (c) => {
          carrier = c;
        });
        requestSpan.end();
      });
      expect(carrier.traceparent).toMatch(/^00-[0-9a-f]{32}-[0-9a-f]{16}-0[01]$/);

      // The worker runs later, outside the request's context
      await context.with(ROOT_CONTEXT, () =>
        withConsumerSpan("flagpilot-track", { id: "42", attemptsMade: 0 }, carrier, async () => {
          await runWithTenant({ ...tenant, source: "worker" }, async () => {
            tracer().startSpan("mongodb.findOneAndUpdate").end();
          });
        })
      );

      const spans = spanExporter.getFinishedSpans();
      const requestSpan = spans.find((s) => s.name === "POST /v1/track")!;
      const producer = spans.find((s) => s.kind === SpanKind.PRODUCER)!;
      const consumer = spans.find((s) => s.kind === SpanKind.CONSUMER)!;
      const dbSpan = spans.find((s) => s.name === "mongodb.findOneAndUpdate")!;

      const traceId = requestSpan.spanContext().traceId;
      expect(producer.spanContext().traceId).toBe(traceId);
      expect(consumer.spanContext().traceId).toBe(traceId);
      expect(consumer.parentSpanId).toBe(producer.spanContext().spanId);
      expect(consumer.attributes).toMatchObject({ "messaging.message.id": "42", "tenant.id": "org_acme" });
      expect(dbSpan.parentSpanId).toBe(consumer.spanContext().spanId);
      expect(dbSpan.attributes["tenant.id"]).toBe("org_acme");
    });

    it("marks a failing job's consumer span as an error", async () => {
      await expect(
        withConsumerSpan("flagpilot-track", { id: "7" }, undefined, async () => {
          throw new Error("boom");
        })
      ).rejects.toThrow("boom");
      const consumer = spanExporter.getFinishedSpans().find((s) => s.kind === SpanKind.CONSUMER)!;
      expect(consumer.status.code).toBe(2); // ERROR
      expect(consumer.events.map((e) => e.name)).toContain("exception");
    });
  });

  describe("logs", () => {
    function capture() {
      const lines: any[] = [];
      const stream = new Writable({
        write(chunk, _enc, cb) {
          lines.push(JSON.parse(chunk.toString()));
          cb();
        },
      });
      const prev = process.env.LOG_LEVEL;
      process.env.LOG_LEVEL = "info";
      const log = createLogger(stream);
      process.env.LOG_LEVEL = prev;
      return { log, lines };
    }

    it("adds tenant and trace ids to every line written inside a tenant", () => {
      const { log, lines } = capture();
      let traceId = "";
      tracer().startActiveSpan("request", (span) => {
        traceId = span.spanContext().traceId;
        runWithTenant(tenant, () => log.info("evaluated"));
        span.end();
      });
      expect(lines[0]).toMatchObject({
        msg: "evaluated",
        level: "info",
        "tenant.id": "org_acme",
        "flagpilot.project.id": "proj_1",
        "flagpilot.environment.id": "env_prod",
        trace_id: traceId,
      });
      expect(lines[0].span_id).toMatch(/^[0-9a-f]{16}$/);
    });

    it("omits tenant fields outside a tenant", () => {
      const { log, lines } = capture();
      log.info("startup");
      expect(lines[0]["tenant.id"]).toBeUndefined();
      expect(lines[0].trace_id).toBeUndefined();
    });

    it("redacts credentials", () => {
      const { log, lines } = capture();
      log.info({ apiKey: "fp_live_secret", req: { headers: { "x-api-key": "fp_live_secret", authorization: "Bearer x" } } }, "req");
      const text = JSON.stringify(lines[0]);
      expect(text).not.toContain("fp_live_secret");
      expect(text).not.toContain("Bearer x");
      expect(lines[0].apiKey).toBe("[REDACTED]");
    });
  });

  describe("metrics", () => {
    afterEach(() => {
      delete process.env.FLAGPILOT_METRICS_MAX_TENANTS;
      resetTenantLabels();
    });

    it("labels counters with the current tenant", async () => {
      runWithTenant(tenant, () => recordEvaluation("assigned"));
      const { type, points } = await collectPoints("flagpilot.evaluations");
      expect(type).toBe(DataPointType.SUM);
      expect(points).toContainEqual(
        expect.objectContaining({
          attributes: { "tenant.id": "org_acme", "flagpilot.environment.production": true, outcome: "assigned" },
          value: 1,
        })
      );
    });

    it("never puts project, environment or user ids on metrics", async () => {
      runWithTenant({ ...tenant, userId: "user_1" }, () => recordEvaluation("sticky"));
      const { points } = await collectPoints("flagpilot.evaluations");
      for (const point of points) {
        expect(Object.keys(point.attributes)).not.toEqual(
          expect.arrayContaining(["flagpilot.project.id", "flagpilot.environment.id", "enduser.id"])
        );
      }
    });

    it("folds tenants past the limit into 'other'", () => {
      process.env.FLAGPILOT_METRICS_MAX_TENANTS = "2";
      resetTenantLabels();
      expect(tenantLabel("a")).toBe("a");
      expect(tenantLabel("b")).toBe("b");
      expect(tenantLabel("c")).toBe(TENANT_OTHER);
      expect(tenantLabel("a")).toBe("a"); // already-seen tenants keep their label
      expect(tenantLabel(undefined)).toBe("unknown");
    });

    it("records per-route request duration for SDK calls", async () => {
      const res = await request(app)
        .post("/api/flagpilot/v1/evaluate")
        .set("x-api-key", "fp_live_does_not_exist")
        .send({ flagKey: "checkout", goalEvent: "purchase" });
      expect(res.status).toBe(401);

      const { type, points } = await collectPoints("flagpilot.http.server.duration");
      expect(type).toBe(DataPointType.HISTOGRAM);
      expect(points).toContainEqual(
        expect.objectContaining({
          attributes: {
            "tenant.id": "unknown",
            "http.request.method": "POST",
            "http.route": "/api/flagpilot/v1/evaluate",
            "http.response.status_code": 401,
          },
        })
      );
    });
  });

  describe("sampling", () => {
    const env = { ...process.env };
    afterEach(() => {
      process.env = { ...env };
      localApiKeyCache.clear();
      localOrgCache.clear();
      registerSampleRateResolver(peekTraceSampleRate);
    });

    it("samples the SDK hot path at 10% and everything else at 100% by default", () => {
      expect(sampleRateForRequest("/api/flagpilot/v1/evaluate", {})).toBe(0.1);
      expect(sampleRateForRequest("/api/flagpilot/projects", {})).toBe(1);
    });

    it("reads the default rates from the environment", () => {
      process.env.FLAGPILOT_TRACE_SAMPLE_RATIO_SDK = "0.5";
      process.env.FLAGPILOT_TRACE_SAMPLE_RATIO = "0.2";
      expect(sampleRateForRequest("/api/flagpilot/v1/track", {})).toBe(0.5);
      expect(sampleRateForRequest("/api/flagpilot/flags", {})).toBe(0.2);
      process.env.FLAGPILOT_TRACE_SAMPLE_RATIO_SDK = "not-a-number";
      expect(sampleRateForRequest("/api/flagpilot/v1/track", {})).toBe(0.1);
    });

    it("uses an org's traceSampleRate once its key and org are cached", () => {
      const rawKey = "fp_live_debug_customer";
      const expiresAt = Date.now() + 60000;
      localApiKeyCache.set(buildApiKeyCacheKey(hashApiKey(rawKey)), {
        value: { orgId: "org_debug", projectId: "p", environmentId: "e", isProduction: true },
        expiresAt,
      });
      localOrgCache.set(buildOrgCacheKey("org_debug"), {
        value: { _id: "org_debug", name: "Debug Co", isolationTier: "pool", traceSampleRate: 1 },
        expiresAt,
      });

      expect(sampleRateForRequest("/api/flagpilot/v1/evaluate", { "x-api-key": rawKey })).toBe(1);
      // Dashboard requests pick the org from the org header
      expect(sampleRateForRequest("/api/flagpilot/flags", { "x-flagpilot-org-id": "org_debug" })).toBe(1);
      // Unknown or uncached keys fall back to the default
      expect(sampleRateForRequest("/api/flagpilot/v1/evaluate", { "x-api-key": "fp_live_other" })).toBe(0.1);
    });

    it("never fails a request when the resolver throws", () => {
      registerSampleRateResolver(() => {
        throw new Error("cache exploded");
      });
      expect(sampleRateForRequest("/api/flagpilot/v1/evaluate", {})).toBe(0.1);
    });
  });
});
