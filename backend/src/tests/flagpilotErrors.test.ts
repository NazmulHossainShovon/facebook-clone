/**
 * Error reporting: unexpected exceptions reach the span, the logs and the `flagpilot.errors`
 * metric with a stable type + location, while expected client errors (bad input) are not reported.
 */
import { Writable } from "stream";
import express from "express";
import request from "supertest";
import mongoose from "mongoose";
import { context, metrics, trace } from "@opentelemetry/api";
import { AsyncLocalStorageContextManager } from "@opentelemetry/context-async-hooks";
import { BasicTracerProvider, InMemorySpanExporter, SimpleSpanProcessor } from "@opentelemetry/sdk-trace-base";
import { AggregationTemporality, MeterProvider, MetricReader, ResourceMetrics } from "@opentelemetry/sdk-metrics";
import { app } from "../index";
import { generateToken } from "../utils";
import { errorHandler, errorIdentity, reportError } from "../observability/errors";
import { createLogger } from "../observability/logger";
import { resetInstruments, resetTenantLabels } from "../observability/metrics";
import { runWithTenant, TenantContext } from "../services/flagpilotTenantContext";
import { closeDataPlaneConnections, poolModels } from "../services/flagpilotDataPlane";
import { closeFlagpilotTrackQueue } from "../queues/flagpilotTrackQueue";

const BASE_URI = process.env.TEST_MONGODB_URI || process.env.MONGODB_URI || "mongodb://localhost:27017/flagpilot-test";
const DB_NAME = "flagpilot-errors-test";

class TestMetricReader extends MetricReader {
  constructor() {
    super({ aggregationTemporalitySelector: () => AggregationTemporality.CUMULATIVE });
  }
  protected async onForceFlush(): Promise<void> {}
  protected async onShutdown(): Promise<void> {}
}

const spanExporter = new InMemorySpanExporter();
const tracerProvider = new BasicTracerProvider({ spanProcessors: [new SimpleSpanProcessor(spanExporter)] } as any);
const metricReader = new TestMetricReader();
const meterProvider = new MeterProvider({ readers: [metricReader] });

const tenant: TenantContext = { orgId: "org_acme", source: "user", isProduction: true };

async function errorPoints(): Promise<{ attributes: Record<string, unknown>; value: number }[]> {
  const { resourceMetrics } = (await metricReader.collect()) as { resourceMetrics: ResourceMetrics };
  const metric = resourceMetrics.scopeMetrics
    .flatMap((s) => s.metrics)
    .find((m) => m.descriptor.name === "flagpilot.errors");
  return (metric?.dataPoints as any[]) ?? [];
}

async function errorCount(match: Record<string, unknown> = {}): Promise<number> {
  return (await errorPoints())
    .filter((p) => Object.entries(match).every(([k, v]) => p.attributes[k] === v))
    .reduce((sum, p) => sum + p.value, 0);
}

function captureLogs() {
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

describe("FlagPilot error reporting", () => {
  beforeAll(async () => {
    context.setGlobalContextManager(new AsyncLocalStorageContextManager().enable());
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

  beforeEach(() => {
    spanExporter.reset();
    resetTenantLabels();
  });

  afterEach(() => jest.restoreAllMocks());

  describe("reportError", () => {
    it("records the exception on the active span, logs its stack and counts it", async () => {
      const { log, lines } = captureLogs();
      const before = await errorCount({ "error.type": "TypeError" });

      trace.getTracer("test").startActiveSpan("request", (span) => {
        runWithTenant(tenant, () => {
          try {
            (undefined as any).variants;
          } catch (err) {
            reportError(err, { log, msg: "Flagpilot create failed" });
          }
        });
        span.end();
      });

      const [span] = spanExporter.getFinishedSpans();
      expect(span.status.code).toBe(2); // ERROR
      const exception = span.events.find((e) => e.name === "exception")!;
      expect(exception.attributes?.["exception.type"]).toBe("TypeError");
      expect(String(exception.attributes?.["exception.stacktrace"])).toContain("flagpilotErrors.test");

      expect(lines).toHaveLength(1);
      expect(lines[0]).toMatchObject({
        level: "error",
        msg: "Flagpilot create failed",
        "error.type": "TypeError",
        "error.source": "route",
        "tenant.id": "org_acme",
        trace_id: span.spanContext().traceId,
      });
      expect(lines[0].err.stack).toContain("TypeError");
      expect(lines[0]["error.location"]).toMatch(/^src\/tests\/flagpilotErrors\.test\.ts:/);

      expect(await errorCount({ "error.type": "TypeError", "tenant.id": "org_acme" })).toBe(before + 1);
    });

    it("wraps non-Error values", () => {
      const { log, lines } = captureLogs();
      reportError("plain string", { log });
      reportError({ code: 42 }, { log });
      expect(lines.map((l) => l.msg)).toEqual(["plain string", '{"code":42}']);
    });

    it("never puts the message or line numbers in the metric labels", async () => {
      reportError(new Error("Cast to ObjectId failed for value 'abc123'"));
      for (const point of await errorPoints()) {
        expect(JSON.stringify(point.attributes)).not.toContain("abc123");
        expect(String(point.attributes["error.location"])).not.toMatch(/:\d+$/);
      }
    });
  });

  describe("errorIdentity", () => {
    it("points at the first frame in our code, skipping node_modules and node internals", () => {
      const err = new TypeError("boom");
      err.stack = [
        "TypeError: boom",
        "    at Model.save (/app/node_modules/mongoose/lib/model.js:10:5)",
        "    at node:internal/process/task_queues:95:5",
        `    at async createFlag (${process.cwd()}/build/routers/flagpilot/flags.js:66:9)`,
      ].join("\n");
      expect(errorIdentity(err)).toEqual({ type: "TypeError", location: "build/routers/flagpilot/flags.js:createFlag" });
    });

    it("keeps the same identity when only line numbers change", () => {
      const at = (line: number) => {
        const err = new Error("x");
        err.stack = `Error: x\n    at ${process.cwd()}/src/routers/flagpilot/projects.ts:${line}:3`;
        return errorIdentity(err);
      };
      expect(at(20)).toEqual(at(57));
      expect(at(20).location).toBe("src/routers/flagpilot/projects.ts:<anonymous>");
    });

    it("uses the class name for custom errors", () => {
      class MongoServerError extends Error {}
      expect(errorIdentity(new MongoServerError("x")).type).toBe("MongoServerError");
    });
  });

  describe("routes", () => {
    const user = { _id: new mongoose.Types.ObjectId().toString(), name: "Erin", email: "erin@example.com", isAdmin: false };
    const token = generateToken(user as any);

    it("reports an unexpected failure behind a 500", async () => {
      jest.spyOn(poolModels.Project, "find").mockImplementation(() => {
        throw new Error("connection pool closed");
      });
      const match = { "error.source": "route", "tenant.id": user._id };
      const before = await errorCount(match);

      const res = await request(app).get("/api/flagpilot/projects").set("Authorization", `Bearer ${token}`);

      expect(res.status).toBe(500);
      expect(res.body).toEqual({ error: "failed to fetch projects" }); // nothing internal leaks
      expect(await errorCount(match)).toBe(before + 1);
    });

    it("answers bad input with 400 and doesn't report it", async () => {
      const project = await request(app)
        .post("/api/flagpilot/projects")
        .set("Authorization", `Bearer ${token}`)
        .send({ name: "Errors" });
      expect(project.status).toBe(201);
      const before = await errorCount();

      const res = await request(app)
        .post("/api/flagpilot/flags")
        .set("Authorization", `Bearer ${token}`)
        .send({ projectId: project.body._id, key: "checkout", variants: [{ key: "a", value: 1 }] });

      expect(res.status).toBe(400);
      expect(res.body.error).toBe("At least two variants are required");
      expect(await errorCount()).toBe(before);
    });

    it("reports an unexpected error while creating a flag instead of answering 400 with its message", async () => {
      const project = await request(app)
        .post("/api/flagpilot/projects")
        .set("Authorization", `Bearer ${token}`)
        .send({ name: "Errors 2" });
      jest.spyOn(poolModels.Flag.prototype, "save").mockRejectedValue(new Error("not primary"));
      const before = await errorCount();

      const res = await request(app)
        .post("/api/flagpilot/flags")
        .set("Authorization", `Bearer ${token}`)
        .send({ projectId: project.body._id, key: "checkout", variants: [{ key: "a" }, { key: "b" }] });

      expect(res.status).toBe(500);
      expect(res.body).toEqual({ error: "failed to create flag" });
      expect(await errorCount()).toBe(before + 1);
    });
  });

  describe("errorHandler", () => {
    const mini = express();
    mini.get("/boom", () => {
      throw new Error("sync failure");
    });
    mini.get("/missing", (_req, _res, next) => next(Object.assign(new Error("no such thing"), { status: 404, expose: true })));
    mini.use(errorHandler);

    it("reports errors that reach it and answers with a generic 500", async () => {
      const before = await errorCount({ "error.source": "middleware" });
      const res = await request(mini).get("/boom");
      expect(res.status).toBe(500);
      expect(res.body).toEqual({ error: "internal server error" });
      expect(await errorCount({ "error.source": "middleware" })).toBe(before + 1);
    });

    it("passes client errors through without reporting them", async () => {
      const before = await errorCount();
      const res = await request(mini).get("/missing");
      expect(res.status).toBe(404);
      expect(res.body).toEqual({ error: "no such thing" });
      expect(await errorCount()).toBe(before);
    });
  });
});
