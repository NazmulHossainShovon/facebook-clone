import crypto from "crypto";
import { Request, Response } from "express";
import rateLimit from "express-rate-limit";
import { RedisStore } from "rate-limit-redis";
import { redis } from "../utils/redis";
import { trace } from "@opentelemetry/api";
import { recordRateLimitRejection } from "../observability/metrics";

// Limits for the public /v1/* SDK endpoints, per minute. Read on every request so they can be
// tuned with environment variables without code changes.
const DEFAULT_LIMIT_PER_IP = 600;
const DEFAULT_LIMIT_PER_API_KEY = 6000;
const DEFAULT_LIMIT_PER_ORG = 30000;

const readLimit = (envName: string, fallback: number) => {
  const value = Number(process.env[envName]);
  return Number.isFinite(value) && value > 0 ? value : fallback;
};

// Tests get their own key space so counters never leak between runs or into a dev server
const prefixBase =
  process.env.NODE_ENV === "test" ? `flagpilot:rl:test:${process.pid}` : "flagpilot:rl";

const makeStore = (name: string) =>
  new RedisStore({
    prefix: `${prefixBase}:${name}:`,
    sendCommand: (...args: string[]) => redis.sendCommand(args),
  });

/** 429 handler that also counts the rejection per tenant and marks the request span. */
const tooManyRequests = (scope: "ip" | "key" | "org") => (req: Request, res: Response) => {
  // The ip/key limiters run before the API key is resolved, so their tenant is "unknown"
  recordRateLimitRejection(scope, req.tenant?.orgId);
  trace.getActiveSpan()?.addEvent("flagpilot.rate_limited", { scope });
  res.status(429).json({ error: "Too many requests, please slow down and retry later." });
};

/** Per client IP. Behind a proxy/load balancer set TRUST_PROXY so req.ip is the real client. */
export const flagpilotIpLimiter = rateLimit({
  windowMs: 60 * 1000,
  limit: () => readLimit("FLAGPILOT_RATE_LIMIT_PER_IP", DEFAULT_LIMIT_PER_IP),
  store: makeStore("ip"),
  standardHeaders: "draft-7",
  legacyHeaders: false,
  passOnStoreError: true, // never block SDK traffic because Redis is unavailable
  handler: tooManyRequests("ip"),
});

/** Per project API key, so one leaked key can't flood the system from many IPs. */
export const flagpilotApiKeyLimiter = rateLimit({
  windowMs: 60 * 1000,
  limit: () => readLimit("FLAGPILOT_RATE_LIMIT_PER_KEY", DEFAULT_LIMIT_PER_API_KEY),
  keyGenerator: (req: Request) =>
    crypto.createHash("sha256").update(String(req.header("x-api-key"))).digest("hex").slice(0, 32),
  skip: (req: Request) => !req.header("x-api-key"),
  store: makeStore("key"),
  standardHeaders: "draft-7",
  legacyHeaders: false,
  passOnStoreError: true,
  handler: tooManyRequests("key"),
});

/**
 * Per tenant (org), so one busy tenant can't crowd out the rest of the shared pool. Runs after the
 * SDK key is resolved; an org's own `rateLimitPerMinute` overrides the FLAGPILOT_RATE_LIMIT_PER_ORG default.
 */
export const flagpilotOrgLimiter = rateLimit({
  windowMs: 60 * 1000,
  limit: (req: Request) =>
    req.tenant?.rateLimitPerMinute ?? readLimit("FLAGPILOT_RATE_LIMIT_PER_ORG", DEFAULT_LIMIT_PER_ORG),
  keyGenerator: (req: Request) => String(req.tenant?.orgId),
  skip: (req: Request) => !req.tenant?.orgId,
  store: makeStore("org"),
  standardHeaders: "draft-7",
  legacyHeaders: false,
  passOnStoreError: true,
  handler: tooManyRequests("org"),
});
