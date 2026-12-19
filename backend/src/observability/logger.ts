import { isSpanContextValid, trace } from "@opentelemetry/api";
import pino, { DestinationStream, Logger, LoggerOptions } from "pino";
import { currentTenant } from "../services/flagpilotTenantContext";
import { tenantAttributes } from "./attributes";

/**
 * Structured JSON logger. Every line written inside a tenant (request or queue job) carries
 * `tenant.id` and the project / environment ids, plus `trace_id` / `span_id` of the active span,
 * so a log line links to its trace and can be filtered per customer.
 *
 * With OpenTelemetry on, the pino instrumentation also ships these lines over OTLP.
 */

// Never log credentials, even when a whole request or error object is passed in
export const REDACT_PATHS = [
  "req.headers.authorization",
  "req.headers.cookie",
  'req.headers["x-api-key"]',
  'res.headers["set-cookie"]',
  "apiKey",
  "*.apiKey",
  "password",
  "*.password",
  "token",
  "*.token",
];

export function logContext(): Record<string, unknown> {
  const fields: Record<string, unknown> = {};
  const ctx = currentTenant();
  if (ctx) Object.assign(fields, tenantAttributes(ctx));
  const spanContext = trace.getActiveSpan()?.spanContext();
  if (spanContext && isSpanContextValid(spanContext)) {
    fields.trace_id = spanContext.traceId;
    fields.span_id = spanContext.spanId;
    fields.trace_flags = `0${spanContext.traceFlags.toString(16)}`;
  }
  return fields;
}

export function loggerOptions(): LoggerOptions {
  return {
    level: process.env.LOG_LEVEL || (process.env.NODE_ENV === "test" ? "silent" : "info"),
    base: { service: process.env.OTEL_SERVICE_NAME || "flagpilot-api" },
    timestamp: pino.stdTimeFunctions.isoTime,
    formatters: { level: (label) => ({ level: label }) },
    messageKey: "msg",
    redact: { paths: REDACT_PATHS, censor: "[REDACTED]" },
    mixin: logContext,
  };
}

export function createLogger(destination?: DestinationStream): Logger {
  return destination ? pino(loggerOptions(), destination) : pino(loggerOptions());
}

export const logger = createLogger();
