import { context, propagation, Span, SpanKind, SpanStatusCode, trace } from "@opentelemetry/api";

/**
 * Trace propagation across the BullMQ track queue (BullMQ 1.x has no auto-instrumentation).
 * The producer injects W3C trace context into the job payload; the worker continues the same
 * trace, so /v1/track -> enqueue -> worker -> MongoDB shows up as one trace.
 */

export type TraceCarrier = Record<string, string>;

const tracer = () => trace.getTracer("flagpilot-queue");

/** Runs `fn` in a PRODUCER span and hands it the carrier to store in the job. */
export async function withProducerSpan<T>(
  queueName: string,
  fn: (carrier: TraceCarrier) => Promise<T>
): Promise<T> {
  return tracer().startActiveSpan(
    `${queueName} publish`,
    {
      kind: SpanKind.PRODUCER,
      attributes: { "messaging.system": "bullmq", "messaging.destination.name": queueName, "messaging.operation.type": "publish" },
    },
    async (span) => {
      const carrier: TraceCarrier = {};
      propagation.inject(context.active(), carrier);
      try {
        return await fn(carrier);
      } catch (err) {
        recordError(span, err);
        throw err;
      } finally {
        span.end();
      }
    }
  );
}

/** Runs `fn` in a CONSUMER span that continues the trace stored in the job, if any. */
export async function withConsumerSpan<T>(
  queueName: string,
  job: { id?: string; attemptsMade?: number },
  carrier: TraceCarrier | undefined,
  fn: (span: Span) => Promise<T>
): Promise<T> {
  const parent = carrier ? propagation.extract(context.active(), carrier) : context.active();
  return tracer().startActiveSpan(
    `${queueName} process`,
    {
      kind: SpanKind.CONSUMER,
      attributes: {
        "messaging.system": "bullmq",
        "messaging.destination.name": queueName,
        "messaging.operation.type": "process",
        ...(job.id ? { "messaging.message.id": job.id } : {}),
        // Raw BullMQ counter: whether it includes the running attempt depends on the BullMQ version
        "messaging.bullmq.attempts_made": job.attemptsMade ?? 0,
      },
    },
    parent,
    async (span) => {
      try {
        return await fn(span);
      } catch (err) {
        recordError(span, err);
        throw err;
      } finally {
        span.end();
      }
    }
  );
}

function recordError(span: Span, err: unknown): void {
  span.recordException(err instanceof Error ? err : new Error(String(err)));
  span.setStatus({ code: SpanStatusCode.ERROR, message: err instanceof Error ? err.message : String(err) });
}
