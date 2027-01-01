/**
 * OpenTelemetry bootstrap. Must run before express, mongoose, ioredis or pino are loaded, so it
 * is preloaded with `node -r ./build/instrumentation.js` (`ts-node-dev -r` in dev); importing
 * it from index.ts would be too late for the auto-instrumentation to patch those modules.
 *
 * Exports traces, metrics and logs over OTLP/HTTP to OTEL_EXPORTER_OTLP_ENDPOINT
 * (default http://localhost:4318), normally an OpenTelemetry Collector. Disabled with
 * OTEL_SDK_DISABLED=true and always under NODE_ENV=test. Only modules that don't load the
 * instrumented libraries may be imported here.
 */
import dotenv from "dotenv";
dotenv.config();

import { diag, DiagConsoleLogger, DiagLogLevel } from "@opentelemetry/api";
import { NodeSDK } from "@opentelemetry/sdk-node";
import { getNodeAutoInstrumentations } from "@opentelemetry/auto-instrumentations-node";
import { OTLPTraceExporter } from "@opentelemetry/exporter-trace-otlp-http";
import { OTLPMetricExporter } from "@opentelemetry/exporter-metrics-otlp-http";
import { OTLPLogExporter } from "@opentelemetry/exporter-logs-otlp-http";
import { BatchSpanProcessor } from "@opentelemetry/sdk-trace-base";
import { PeriodicExportingMetricReader } from "@opentelemetry/sdk-metrics";
import { BatchLogRecordProcessor } from "@opentelemetry/sdk-logs";
import { Resource } from "@opentelemetry/resources";
import { ATTR_SERVICE_NAME, ATTR_SERVICE_VERSION } from "@opentelemetry/semantic-conventions";
import type { IncomingMessage } from "http";
import { TenantSpanProcessor } from "./observability/tenantSpanProcessor";
import { ATTR_SAMPLE_RATE } from "./observability/attributes";
import { createFlagpilotSampler, sampleRateForRequest } from "./observability/sampling";
import { metricViews } from "./observability/metricViews";

const disabled = process.env.OTEL_SDK_DISABLED === "true" || process.env.NODE_ENV === "test";

if (!disabled) {
  if (process.env.OTEL_LOG_LEVEL === "debug") {
    diag.setLogger(new DiagConsoleLogger(), DiagLogLevel.DEBUG);
  }

  const resource = new Resource({
    [ATTR_SERVICE_NAME]: process.env.OTEL_SERVICE_NAME || "flagpilot-api",
    [ATTR_SERVICE_VERSION]: process.env.npm_package_version || "1.0.0",
    "deployment.environment.name": process.env.DEPLOYMENT_ENVIRONMENT || process.env.NODE_ENV || "development",
    // pool / bridge / silo: lets dashboards compare a dedicated deployment with the shared pool
    "flagpilot.isolation_tier": process.env.FLAGPILOT_ISOLATION_TIER || "pool",
  });

  const sdk = new NodeSDK({
    resource,
    sampler: createFlagpilotSampler(),
    spanProcessors: [new TenantSpanProcessor(), new BatchSpanProcessor(new OTLPTraceExporter())],
    metricReader: new PeriodicExportingMetricReader({
      exporter: new OTLPMetricExporter(),
      exportIntervalMillis: Number(process.env.OTEL_METRIC_EXPORT_INTERVAL || 15000),
    }),
    views: metricViews(),
    logRecordProcessors: [new BatchLogRecordProcessor(new OTLPLogExporter())],
    instrumentations: [
      getNodeAutoInstrumentations({
        // Noisy and of little use here
        "@opentelemetry/instrumentation-fs": { enabled: false },
        "@opentelemetry/instrumentation-dns": { enabled: false },
        "@opentelemetry/instrumentation-net": { enabled: false },
        "@opentelemetry/instrumentation-http": {
          // Lets the sampler pick a per-route / per-tenant rate before the server span starts
          startIncomingSpanHook: (request: IncomingMessage) => ({
            [ATTR_SAMPLE_RATE]: sampleRateForRequest(request.url?.split("?")[0], request.headers),
          }),
          ignoreIncomingRequestHook: (request: IncomingMessage) => request.url === "/health",
        },
        "@opentelemetry/instrumentation-mongoose": { suppressInternalInstrumentation: true },
        "@opentelemetry/instrumentation-mongodb": { enhancedDatabaseReporting: false },
        // The logger adds trace ids itself (also when OTel is off); keep sending logs over OTLP
        "@opentelemetry/instrumentation-pino": { disableLogCorrelation: true },
      }),
    ],
  });

  sdk.start();

  // The server's own shutdown (index.ts) calls this last, after it let the running work finish.
  // It used to exit here on SIGTERM at once, cutting bot turns off mid-answer.
  (globalThis as { shutdownTelemetry?: () => Promise<void> }).shutdownTelemetry = () =>
    sdk.shutdown().catch((err) => console.error("OpenTelemetry shutdown failed", err));
}
