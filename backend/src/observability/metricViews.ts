import { ExplicitBucketHistogramAggregation, View } from "@opentelemetry/sdk-metrics";

/** Latency buckets (seconds) tuned for a flag-evaluation API: most requests well under 100ms. */
const LATENCY_BUCKETS = [0.002, 0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10];
/** Queue lag can reach minutes while jobs retry with backoff. */
const LAG_BUCKETS = [0.01, 0.05, 0.1, 0.5, 1, 2.5, 5, 10, 30, 60, 300];

// Hard ceiling per instrument, on top of the tenant guard in metrics.ts
const CARDINALITY_LIMIT = 5000;

export function metricViews(): View[] {
  const histogram = (name: string, boundaries: number[]) =>
    new View({
      instrumentName: name,
      aggregation: new ExplicitBucketHistogramAggregation(boundaries),
      aggregationCardinalityLimit: CARDINALITY_LIMIT,
    });
  return [
    histogram("flagpilot.http.server.duration", LATENCY_BUCKETS),
    histogram("flagpilot.db.operation.duration", LATENCY_BUCKETS),
    histogram("flagpilot.track.queue.lag", LAG_BUCKETS),
    ...[
      "flagpilot.evaluations",
      "flagpilot.conversions",
      "flagpilot.conversions.dropped",
      "flagpilot.rate_limit.rejections",
      "flagpilot.track.jobs",
      "flagpilot.cache.lookups",
      "flagpilot.errors",
    ].map((name) => new View({ instrumentName: name, aggregationCardinalityLimit: CARDINALITY_LIMIT })),
  ];
}
