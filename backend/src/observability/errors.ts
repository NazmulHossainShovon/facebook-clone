import path from "path";
import { SpanStatusCode, trace } from "@opentelemetry/api";
import type { NextFunction, Request, Response } from "express";
import type { Logger } from "pino";
import { logger as defaultLogger } from "./logger";
import { recordError } from "./metrics";

/**
 * Error reporting for exceptions we don't expect. A catch block that turns an exception into a
 * 5xx response (or swallows it) calls `reportError(err)` so the exception isn't lost:
 *
 * - the active span records the exception (message + stack) and is marked as an error, so the
 *   trace in Grafana shows what broke next to the call that broke;
 * - one error-level log line carries the stack, `error.type` and `error.location`, plus the
 *   tenant and trace ids the logger adds to every line;
 * - the `flagpilot.errors` counter goes up, labelled by error type and location, which drives
 *   the "errors by type" panel and the new-error-type alert.
 *
 * Expected failures (bad input, not found, duplicate key) are not errors and must not be
 * reported. If an error tracker such as Sentry is added later, this is the one place to hook it.
 */

export type ErrorSource = "route" | "middleware" | "process" | "queue";

export type ReportErrorOptions = {
  /** Log message; defaults to the error's own message. */
  msg?: string;
  /** Where the error was caught. */
  source?: ErrorSource;
  /** Extra log fields (high-cardinality ids are fine here, they don't reach the metric). */
  fields?: Record<string, unknown>;
  /** Test hook. */
  log?: Logger;
};

export type ErrorIdentity = { type: string; location: string };

export function toError(err: unknown): Error {
  if (err instanceof Error) return err;
  if (typeof err === "string") return new Error(err);
  try {
    return new Error(JSON.stringify(err));
  } catch {
    return new Error(String(err));
  }
}

// "    at fn (/abs/file.js:10:5)", "    at /abs/file.js:10:5", "    at async fn (/abs/file.js:10:5)"
const FRAME = /^\s*at (?:async )?(?:(.+?) \()?(.+?):\d+:\d+\)?$/;

/**
 * A stable identity for grouping: the error's class, plus the first stack frame in our own code
 * as `file:function` without line numbers, so the same bug keeps one identity across deploys
 * and a variable message ("Cast to ObjectId failed for value X") doesn't split it.
 */
export function errorIdentity(err: Error): ErrorIdentity {
  const type = err.name && err.name !== "Error" ? err.name : err.constructor?.name || "Error";
  const frames = (err.stack || "")
    .split("\n")
    .slice(1)
    .map((line) => FRAME.exec(line))
    .filter((m): m is RegExpExecArray => m !== null)
    .map(([, fn, file]) => ({ fn: fn || "<anonymous>", file }));
  const ownFrame = frames.find((f) => !f.file.includes("node_modules") && !f.file.startsWith("node:")) || frames[0];
  if (!ownFrame) return { type, location: "unknown" };
  const file = path.isAbsolute(ownFrame.file) ? path.relative(process.cwd(), ownFrame.file) : ownFrame.file;
  return { type, location: `${file.split(path.sep).join("/")}:${ownFrame.fn}` };
}

export function reportError(err: unknown, options: ReportErrorOptions = {}): void {
  const error = toError(err);
  const { type, location } = errorIdentity(error);
  const source = options.source ?? "route";

  const span = trace.getActiveSpan();
  if (span) {
    span.recordException(error);
    span.setStatus({ code: SpanStatusCode.ERROR, message: error.message });
    span.setAttribute("error.type", type);
  }

  (options.log ?? defaultLogger).error(
    { ...options.fields, err: error, "error.type": type, "error.location": location, "error.source": source },
    options.msg ?? error.message
  );

  recordError({ type, location, source });
}

/**
 * Last error middleware on the FlagPilot router: anything passed to `next(err)` or thrown
 * synchronously in a route ends up here. Errors carrying a 4xx `status` keep it and aren't
 * reported; everything else is reported and answered with a generic JSON 500.
 *
 * Express 4 doesn't forward rejected promises from async handlers; those reach the process
 * hook below instead, so routes should still catch their own errors.
 */
export function errorHandler(err: unknown, _req: Request, res: Response, next: NextFunction): void {
  const { status, statusCode } = (err ?? {}) as { status?: unknown; statusCode?: unknown };
  const clientStatus = status ?? statusCode;
  if (typeof clientStatus === "number" && clientStatus >= 400 && clientStatus < 500) {
    if (res.headersSent) return next(err);
    const exposed = (err as { expose?: unknown }).expose === true && err instanceof Error;
    res.status(clientStatus).json({ error: exposed ? err.message : "bad request" });
    return;
  }
  reportError(err, { msg: "Unhandled error in request", source: "middleware" });
  if (res.headersSent) return next(err);
  res.status(500).json({ error: "internal server error" });
}

let processHookInstalled = false;

/**
 * Reports uncaught exceptions and unhandled promise rejections before Node handles them. It
 * uses `uncaughtExceptionMonitor`, which observes without changing Node's behaviour: the
 * process still exits as it would have, but the stack and error metric are recorded first.
 */
export function installProcessErrorReporting(): void {
  if (processHookInstalled) return;
  processHookInstalled = true;
  process.on("uncaughtExceptionMonitor", (err, origin) => {
    reportError(err, {
      msg: origin === "unhandledRejection" ? "Unhandled promise rejection" : "Uncaught exception",
      source: "process",
      fields: { "error.origin": origin },
    });
  });
}
