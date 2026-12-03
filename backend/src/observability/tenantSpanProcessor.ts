import type { Context } from "@opentelemetry/api";
import type { ReadableSpan, Span, SpanProcessor } from "@opentelemetry/sdk-trace-base";
import { currentTenant } from "../services/flagpilotTenantContext";
import { tenantAttributes } from "./attributes";

/**
 * Stamps the current tenant on every span started inside `runWithTenant`, including the
 * auto-instrumented MongoDB, Redis and outgoing HTTP spans, so any span can be filtered by tenant.
 * (The request's own server span starts before the tenant is known; `runWithTenant` tags that one.)
 */
export class TenantSpanProcessor implements SpanProcessor {
  onStart(span: Span, _parentContext: Context): void {
    const ctx = currentTenant();
    if (ctx) span.setAttributes(tenantAttributes(ctx));
  }

  onEnd(_span: ReadableSpan): void {}

  forceFlush(): Promise<void> {
    return Promise.resolve();
  }

  shutdown(): Promise<void> {
    return Promise.resolve();
  }
}
