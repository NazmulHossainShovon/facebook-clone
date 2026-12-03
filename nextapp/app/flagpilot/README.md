# Flagpilot

Flagpilot is an intelligent, self-optimizing feature testing platform that helps you deliver the best possible user experience and maximize your conversion rates effortlessly.

## Key Features

* **Smart A/B/C Testing & Auto-Optimization**: Let Flagpilot do the heavy lifting. Our system learns from user behavior in real-time, automatically directing more traffic to your highest-performing designs (variants) to maximize sign-ups, sales, or engagement without any manual intervention.
* **Identity Resolution & Identity Merging**: Seamlessly bridge the gap between anonymous visitors and authenticated users. When an anonymous user signs up or logs in, Flagpilot links their previous anonymous session (`anon_id`) to their authenticated ID (`user_id`).
* **Cross-Device Consistency**: Once a user is authenticated, Flagpilot ensures they see the exact same sticky variant across laptop, mobile, and desktop devices.
* **Accurate Long-Funnel Attribution**: Conversions that happen days or weeks after account creation are correctly attributed back to the variant that originally influenced the user.
* **Customizable Optimization Thresholds**: Decide exactly when Flagpilot's automatic optimizer starts. Set a target number of initial visits (e.g., 100 impressions) before the system starts shifting traffic, ensuring you gather enough initial baseline data.
* **Multi-Option Testing**: Go beyond simple on/off switches. Test multiple design ideas, text versions, or layouts simultaneously to discover what truly resonates with your audience.
* **Rich Configurable Variants**: Test more than just plain text. Define variations using rich formats (like JSON objects, colors, or structured data) to test complex features, layout parameters, or UI configurations seamlessly.
* **Flexible Experiment Statuses**: Maintain total control over your tests. Easily launch, pause, resume, or archive experiments at any time with a single click.
* **Instant Setup with Secure Keys**: Connect your apps securely using project-level keys, keeping your integration simple, robust, and safe.
* **Zero-Setup Goal Discovery**: Simply track what matters. Your conversion goals are automatically detected and registered the moment they happen, eliminating tedious dashboard configurations.
* **Consistent User Experiences**: Ensure your visitors enjoy a seamless journey. Once a visitor sees a specific version of your feature, Flagpilot remembers and continues to show them that exact version on every return visit.
* **Accurate Success Tracking**: Get clean, reliable metrics. Duplicate conversion events are automatically filtered out so you can trust your performance data.

## Experiment Integrity & Variant Safety Rules

To ensure statistical validity and prevent experiment contamination, Flagpilot enforces strict identity stability rules on active variants:

* **Variant Jumping Prevention**: Once a variant has been served to visitors (`impressions > 0`), deleting or renaming its variant key is strictly blocked. This prevents existing users from silently "jumping" to a different experience midway through an experiment.
* **Typo Corrections & Content Updates**: Modifying the JSON payload or text content of an *existing* variant key (e.g., fixing a typo like `"Get Premimum Plan"` → `"Get Premium Plan"`) is fully supported. Historical impressions, conversions, and Bayesian weights for that variant key are completely preserved.
* **Adding New Variants**: Adding a brand-new variant key to an ongoing experiment preserves all historical data for existing variants, while resetting the baseline traffic split evenly (`1/N`) so the new option gets an unbiased start before auto-optimization engages.
* **Early Winner Bias Protection**: Multi-armed bandits can prematurely favor a lucky variant after only a handful of random conversions. Flagpilot requires **both** a minimum impression threshold (`minImpressionsBeforeOptimization`) AND a minimum conversion threshold (`minConversionsBeforeOptimization`, default 10) before shifting traffic splits. Furthermore, an exploration floor (minimum 10% per variant) ensures trailing variants are never starved of discovery traffic.
* **Seasonality & Day-of-Week Protection (`minRuntimeDaysBeforeOptimization`)**: Visitor behavior varies between weekdays and weekends. To prevent weekend traffic spikes from premature convergence before weekday buyers arrive, Flagpilot supports setting a minimum runtime gate in days (e.g., 7 days). Traffic remains evenly balanced (50/50) until full calendar business cycles have elapsed.
* **Audience Targeting Rules (Zero Code Changes)**: Eliminate confounding bias and Simpson's Paradox directly from the dashboard. Configure attribute rules (e.g. `source == "google_ads"`, `country in "US,CA"`) so only your intended target segment enters the experiment, while non-target traffic safely receives the default control without skewing optimizer data.
* **Delayed Events & Attribution Window (Archived Experiments)**: When an experiment is concluded or archived, new visitor evaluations are closed, but historical assignments are **never deleted**. Users who were exposed to an experiment before it was archived can convert days or weeks later (e.g., 30–90 day enterprise sales cycles). Their delayed conversions continue to attribute accurately to their originally assigned variant in analytics reporting, while live traffic weights remain frozen.
* **Sub-Millisecond Redis & In-Memory Caching**: Flag configurations, project keys, and targeting rules are cached in Redis (`flagpilot:flag:{projectId}:{flagKey}`). This drops evaluation latency from 20–40ms down to <1ms with zero database load on page renders. When an experiment is updated, a winner declared, or MAB weights re-optimized, cache keys are invalidated immediately for instant consistency.

## Interactive Dashboards

* **Project Center**: Easily organize and overview all your ongoing projects in a single, clean workspace.
* **Experiment Dashboard**: Monitor active tests, create new variations, configure optimization thresholds, and check real-time traffic splits for your projects.
* **Live Performance Insights**: Analyze interactive visual charts. See real-time conversion rates, traffic distribution, and detailed performance metrics to know exactly which options are winning.

## React SDK Integration Guide

Integrating Flagpilot into your React or Next.js application is simple and takes just three steps:

### 1. Set Up the Provider
Wrap your root application component with the `FlagpilotProvider` and supply the SDK key of the environment you're deploying to (see [Organizations, Environments & SDK Keys](#organizations-environments--sdk-keys)):

```tsx
import { FlagpilotProvider } from "flagpilot-react";

export default function RootLayout({ children }) {
  return (
    <FlagpilotProvider 
      apiKey="YOUR_ENVIRONMENT_SDK_KEY" 
      baseUrl="http://localhost:4000/api/flagpilot/v1"
    >
      {children}
    </FlagpilotProvider>
  );
}
```

### 2. Evaluate Flags & Track Conversion Goals
Use custom React hooks to instantly evaluate dynamic variations (booleans, strings, or complex JSON configurations) and track successful actions/goals:

```tsx
import { useFlag, useTrackGoal } from "flagpilot-react";

export function PromoBanner() {
  // Retrieve variant configuration with automatic visitor session assignment
  const { value: config, isLoading } = useFlag(
    "promo_banner_test",   // Flag Key
    "banner_clicked",      // Goal Event Key
    { title: "Standard Offer", theme: "gray" } // Fallback Default
  );

  const trackGoal = useTrackGoal();

  if (isLoading) return null;

  return (
    <div className={`p-4 rounded border ${config.theme === "gray" ? "bg-gray-100" : "bg-blue-100"}`}>
      <h2>{config.title}</h2>
      <button 
        onClick={() => trackGoal("banner_clicked")}
        className="mt-2 bg-blue-600 text-white px-3 py-1 rounded"
      >
        Claim Offer
      </button>
    </div>
  );
}
```

#### Goal Counting Strategies
Flagpilot supports two different counting strategies for tracked goals depending on your experiment:
* **Unique Goals (Default)**: Count at most once per user per experiment. Ideal for binary lifecycle conversions like `signup_completed`, `workspace_created`, or `trial_started`. Subsequent track calls for the same user are ignored to prevent metric skew.
* **Repeatable Goals**: Count every occurrence. Perfect for continuous conversion funnels like `purchase`, `invoice_paid`, or `subscription_renewed` where every transaction adds business value. To limit abuse, each user can add at most **10 repeatable conversions per goal per hour** by default; change it per flag with *Max repeatable conversions / user / hour* (`maxRepeatableConversionsPerUserPerHour`, `0` = no cap).

#### Network Retry Idempotency Protection
To protect repeatable goals against duplicate metric increments caused by automatic network retries (e.g. during spotty client connections), you can pass a unique `eventId` option to `trackGoal`:

```tsx
const trackGoal = useTrackGoal();

const handlePurchase = async (orderId) => {
  // Pass orderId as eventId to prevent accidental duplicate tracks on network retries
  await trackGoal("purchase", { eventId: `evt_${orderId}` });
};
```

`eventId`s are de-duplicated per project for 24 hours. If the backend answers `503` (the event could not be queued), the `eventId` is released, so sending the event again with the same `eventId` is safe and the conversion is counted once. Note that `trackGoal` itself sends a single request and does not retry automatically. See [Conversion Processing (BullMQ)](#conversion-processing-bullmq) for how events are processed after they are accepted.

### 3. Identify Authenticated Users (Identity Resolution)
When a user signs up or logs into your application, call `identify` to merge their anonymous visitor session into their authenticated `user_id`:

```tsx
import { useFlagpilot } from "flagpilot-react";

export function LoginForm() {
  const { identify, resetIdentity } = useFlagpilot();

  const handleLoginSuccess = async (user) => {
    // Merges anonymous visitor session -> user.id with optional account attributes
    await identify(user.id, {
      plan: user.plan,
      company_size: user.companySize,
      country: user.country,
    });
  };

  const handleLogout = () => {
    // Clears user_id and identified attributes state on logout
    resetIdentity();
  };

  return (
    <button onClick={() => handleLoginSuccess({ id: "user_123", plan: "pro", country: "US" })}>
      Sign In
    </button>
  );
}
```

### 4. Dynamic User Attributes & Audience Segments
To prevent uneven traffic sources (like Google Ads vs. TikTok visitors) from skewing experiment results (Simpson's Paradox), you can pass arbitrary contextual attributes at both the global and per-evaluation levels without needing separate experiments:

#### Global Attributes (Provider level)
```tsx
<FlagpilotProvider 
  apiKey="YOUR_ENVIRONMENT_SDK_KEY"
  baseUrl="http://localhost:4000/api/flagpilot/v1"
  defaultAttributes={{
    app_version: "1.2.0",
    platform: "web",
  }}
>
  {children}
</FlagpilotProvider>
```

#### Per-Evaluation Context Attributes
Pass contextual attributes (such as marketing source, device, or geographic location) directly into `useFlag`:

```tsx
const { value } = useFlag(
  "pricing_table_experiment",
  "subscription_started",
  "standard_pricing",
  {
    attributes: {
      source: "google_ads", // Differentiates paid from organic traffic
      device: "desktop",
      country: "US",
    },
  }
);
```

The SDK automatically merges `defaultAttributes` + `identifiedAttributes` + `evaluationAttributes` into a single dynamic context payload for seamless backend segmentation and analysis.

## Ending Experiments & Declaring Winners

When an experiment has run its course, you can finalize it directly from the Flagpilot Dashboard by clicking **"Declare Winner"**:

1. **Select the Winning Variant**: Choose which variant wins the experiment based on conversion data, business strategy, or user feedback.
2. **Choose the Rollout Strategy**:
   * **Option 1: Show winner to everyone (Recommended Default)**: Both returning visitors and brand-new visitors immediately receive the winning variant (100% rollout). Recommended for button texts, banners, colors, and layout changes.
   * **Option 2: Keep existing assignments**: Existing users preserve their original assigned variant to prevent sudden jarring changes. Only new visitors receive the declared winning variant.
3. **Statistical Freeze & Attribution**:
   * Auto-optimization stops and live traffic weights are frozen.
   * Status transitions to `completed`.
   * **Historical data is never deleted:** Impressions, conversions, and traffic distributions remain visible in the dashboard summary.
   * **Delayed conversion attribution continues:** Users exposed prior to completion still have their conversions counted toward the historical record.

## Backend API Endpoints Reference

Public client SDK endpoints (authenticated via `x-api-key` header):

* **`POST /api/flagpilot/v1/evaluate`**: Evaluates active flags with sticky user assignment (supports both anonymous IDs and authenticated user IDs).
* **`POST /api/flagpilot/v1/identify`**: Merges an anonymous visitor session (`anonymousId`) into an authenticated `userId`.
* **`POST /api/flagpilot/v1/track`**: Asynchronously queues goal conversion events and updates MAB multi-armed bandit traffic splits when optimization thresholds are met.

### Conversion Processing (BullMQ)

`/v1/track` responds as soon as the event is durably queued in Redis (`flagpilot-track` BullMQ queue). A worker then attributes the conversion and re-optimizes traffic weights:

* **Retries**: failed jobs are retried up to 5 times with exponential backoff (1s, 2s, 4s, 8s). The last 1000 exhausted jobs are kept in Redis for inspection.
* **Backpressure**: if Redis is unavailable the endpoint returns `503` and releases the `eventId`, so a client retry with the same `eventId` is accepted. (The React SDK does not currently retry on `503`.)
* **Idempotency**: `eventId`s are de-duplicated per project for 24 hours.

| Env var | Default | Purpose |
|---|---|---|
| `REDIS_URL` | `redis://127.0.0.1:6379` | Redis used by the queue (falls back to `REDIS_HOST` / `REDIS_PORT`). |
| `FLAGPILOT_TRACK_WORKER` | enabled | Set to `false` to stop the API server processing jobs, e.g. when running workers separately. |
| `FLAGPILOT_TRACK_CONCURRENCY` | `10` | Jobs processed in parallel per worker. |
| `FLAGPILOT_TRACK_QUEUE` | `flagpilot-track` | Queue name override (tests use a per-process queue automatically). |

## Organizations, Environments & SDK Keys

FlagPilot is multi-tenant. Every request runs as exactly one **organization** (the tenant), and every database query is scoped to it:

* **Organizations**: each user gets a personal org. Shared orgs have **owners**, **admins** and **members**: members manage flags; admins also manage environments, SDK keys and members; only owners can grant or remove ownership, and an org always keeps at least one owner. Pick the org in the sidebar; the dashboard sends it as the `x-flagpilot-org-id` header, and the API checks membership on every call.
* **Environments**: each project starts with a **Production** environment, and admins can add more (Staging, Dev, …). Each environment has its own SDK key and its own sticky assignments. Only production traffic counts toward impressions, conversions and bandit weights, so testing in staging never skews results.
* **SDK keys**: `fp_live_…` for production environments, `fp_test_…` for the rest. Only a SHA-256 hash is stored, so a key is shown **once**, when a project or environment is created or its key is rotated. **Rotate key** revokes the old key immediately on every server. Keys created before environments existed (`fp_proj_…`) keep working after the migration.
* **Per-org quota**: `/v1/*` traffic is also rate-limited per org (`FLAGPILOT_RATE_LIMIT_PER_ORG`, default `30000`/minute, overridable per org with `rateLimitPerMinute`).

### Isolation tiers

An org's `isolationTier` decides where its data lives:

| Tier | Data lives in | How to enable |
|---|---|---|
| `pool` (default) | The shared database | — |
| `bridge` | A dedicated MongoDB database | Set `isolationTier: "bridge"` and `dataPlane: "<name>"` on the org, and `FLAGPILOT_DB_<NAME>` to its connection string. Copy the org's data across, then flush its cache entries. |
| `silo` | A dedicated deployment of the whole stack | Route the org's traffic to its own deployment at the gateway or DNS. The shared deployment answers `421` for silo orgs. |

Organizations, memberships and the SDK key directory always stay in the shared database (the control plane), so a key can be resolved before the tenant's data plane is chosen.

### Upgrading existing data

Run the migration **before** deploying this version (the evaluation-log unique index changes):

```bash
npm run flagpilot:migrate-tenancy -- --dry-run   # report what would change
npm run flagpilot:migrate-tenancy                # apply (safe to re-run)
```

It creates each owner's personal org, a Production environment per project, moves plaintext project keys into the hashed key directory (so existing SDK installs keep working), stamps the tenant on flags and logs, and swaps the legacy indexes.

## Observability (tenant-aware)

Every trace span, log line and metric the API produces inside a tenant carries **`tenant.id`** (the org id), so you can isolate one customer's requests, debug a single failed call, and see who a noisy neighbour is. It's built on OpenTelemetry and exports OTLP, so the backend is your choice.

**How the tenant gets on every signal**: the tenant middleware and the queue worker already run each request or job inside `runWithTenant`. That call tags the request's server span, a span processor tags every child span (MongoDB, Redis, outgoing HTTP), the pino logger's mixin adds it to each log line, and the metric helpers read it from the same context. Handlers never pass it around.

| Signal | What carries the tenant |
|---|---|
| Traces | `tenant.id`, `flagpilot.project.id`, `flagpilot.environment.id`, `flagpilot.environment.production`, `flagpilot.tenant.source`, plus `enduser.id` on dashboard calls. `/v1/track` -> queue -> worker -> MongoDB is one trace (W3C trace context travels in the job). |
| Logs | Same fields plus `trace_id` / `span_id`, as JSON on stdout and over OTLP. API keys, tokens, cookies and passwords are redacted. |
| Metrics | `tenant.id` only (plus low-cardinality labels). Project, environment, user and flag ids never become metric labels. |

**Metrics** (Prometheus names in brackets):

| Metric | Labels | Use |
|---|---|---|
| `flagpilot.http.server.duration` [`flagpilot_http_server_duration_seconds`] | tenant, route template, method, status | Per-tenant SLA latency and error rate |
| `flagpilot.evaluations` | tenant, outcome (`assigned`, `sticky`, `targeted_out`, `completed`, `not_found`, `error`), production | Usage and cost attribution |
| `flagpilot.conversions`, `flagpilot.conversions.dropped` | tenant, reason (`over_cap`, `unmatched`, `duplicate_event`) | Data quality |
| `flagpilot.rate_limit.rejections` | tenant, scope (`ip`, `key`, `org`) | Noisy neighbours (ip/key rejections happen before the tenant is known: `tenant.id="unknown"`) |
| `flagpilot.track.queue.lag`, `flagpilot.track.jobs` | tenant, outcome | Worker health |
| `flagpilot.cache.lookups` | tenant, cache, result (`l1_hit`, `l2_hit`, `miss`, `error`) | `error` = Redis down, serving from MongoDB |
| `flagpilot.db.operation.duration` | tenant, collection, operation, database | Tenants that need a dedicated database |

To bound cardinality, each process labels at most `FLAGPILOT_METRICS_MAX_TENANTS` tenants (default 500); later ones are reported as `tenant.id="other"` (an alert fires when that happens).

**Sampling**: `/v1/*` keeps `FLAGPILOT_TRACE_SAMPLE_RATIO_SDK` of traces (default `0.1`), everything else `FLAGPILOT_TRACE_SAMPLE_RATIO` (default `1`). To trace one customer at 100% while debugging, set `traceSampleRate: 1` on their `flagpilotorganizations` document (an operator setting, like `rateLimitPerMinute`; it takes effect once their key and org are in the in-memory cache). A `traceparent` sent by a client can't force sampling.

**Running it locally**: start the bundled stack (OpenTelemetry Collector, Prometheus, Tempo, Loki and Grafana) and run the API as usual. `npm run dev` / `npm start` preload `src/instrumentation.ts`, which must load before express and mongoose:

```bash
docker compose up -d lgtm
```

Grafana is on http://localhost:3001 with two provisioned dashboards in the **FlagPilot** folder: **fleet overview** (top tenants by traffic, errors, latency, quota hits, queue and cache health, 24h usage) and **tenant drill-down** (pick an org id: latency percentiles, outcomes, conversions, quota, MongoDB, queue, plus that tenant's logs and traces). Alert rules (per-tenant error-budget burn, slow evaluations, quota hits, traffic share, queue lag, failing jobs, cache fail-open) live in `deploy/observability/alerts/` and are loaded by the local Prometheus.

| Setting | Default | |
|---|---|---|
| `OTEL_EXPORTER_OTLP_ENDPOINT` | `http://localhost:4318` | Where the collector listens |
| `OTEL_SDK_DISABLED` | `false` | `true` turns off traces, metrics and OTLP logs (always off under `NODE_ENV=test`) |
| `OTEL_SERVICE_NAME` | `flagpilot-api` | |
| `DEPLOYMENT_ENVIRONMENT` | `NODE_ENV` | `deployment.environment.name` |
| `FLAGPILOT_ISOLATION_TIER` | `pool` | Set on a dedicated (silo) deployment so dashboards can tell it apart |
| `LOG_LEVEL` | `info` | Successful requests log at `debug`, 4xx at `warn`, 5xx at `error` |

In production, run an OpenTelemetry Collector next to the API with `deploy/observability/otel-collector.yaml`: it strips credential headers, tail-samples (always keeps errors, slow and rate-limited traces, plus any org ids you list) and forwards to your backend. See `deploy/README.md`.

## Trust Model & Abuse Protection

The SDK's API key is shipped to browsers, so anyone can call the public `/v1/*` endpoints with it. Flagpilot does **not** verify that a caller really is the `userId` it sends. The endpoints are designed so that an unverified caller can do as little damage as possible:

* **Tenant isolation**: an SDK key alone decides the org, project and environment. It can only read or change data for that environment's flags, including `/v1/identify` merges.
* **Anonymous ids must look like `anon_<random>`** (4–128 letters, digits, `_` or `-`), which is what both the SDK and the server cookie generate. Anything else in `x-anon-user-id` or the `af_anon_id` cookie is ignored and the visitor is treated as new. So a real user id can't be passed through the anonymous channel.
* **User ids** must be strings of at most 256 characters and must not start with the reserved `anon_` prefix; otherwise the request is rejected with `400`.
* **Attributes are fill-only** when they would change a log the caller may not own: `/v1/evaluate` on an existing assignment, and `/v1/identify` onto a user that already has an assignment. New keys are added, existing values are never replaced. Attributes on the caller's own anonymous logs can still be updated during `/v1/identify`.
* **Attribute limits**: at most 50 keys; keys may only use letters, digits, `_` and `-` (no `$` or `.`); values must be strings (up to 256 characters), numbers, booleans or `null`. Anything else is dropped before it's stored. Targeting rules still see the attributes as sent.
* **Repeatable conversion cap**: see [Goal Counting Strategies](#goal-counting-strategies).
* **Rate limits** on `/v1/*`, per minute, stored in Redis. Requests over the limit get `429`. If Redis is unavailable, requests are allowed rather than blocked.

| Env var | Default | Purpose |
|---|---|---|
| `FLAGPILOT_RATE_LIMIT_PER_IP` | `600` | Requests per minute per client IP. |
| `FLAGPILOT_RATE_LIMIT_PER_KEY` | `6000` | Requests per minute per SDK key. |
| `FLAGPILOT_RATE_LIMIT_PER_ORG` | `30000` | Requests per minute per org (an org's `rateLimitPerMinute` overrides it). |
| `TRUST_PROXY` | unset | Set behind a proxy or load balancer (e.g. `1` for one hop) so the real client IP is used. Without it, every visitor shares the proxy's IP and its per-IP limit. |

**What is still possible**: someone who knows or guesses a real `userId` can still read that user's assigned variant, add conversions for them (within the caps above), and add attribute keys the user doesn't have yet. Anonymous ids are random, so they can't realistically be guessed, but a leaked one can be reused.

**Future option**: to close this completely, the customer's backend would sign each `userId` (for example an HMAC with a per-project secret, or a token from the customer's auth provider) and Flagpilot would only accept user ids with a valid signature.
