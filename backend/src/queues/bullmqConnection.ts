import type { ConnectionOptions } from "bullmq";

/**
 * ioredis connection options for BullMQ, derived from REDIS_URL (same as utils/redis.ts),
 * falling back to REDIS_HOST / REDIS_PORT.
 */
export function getBullmqConnection(): ConnectionOptions {
  const redisUrl =
    process.env.REDIS_URL ||
    `redis://${process.env.REDIS_HOST || "127.0.0.1"}:${process.env.REDIS_PORT || 6379}`;

  try {
    const u = new URL(redisUrl);
    const connection: Record<string, unknown> = {
      host: u.hostname,
      port: Number(u.port || 6379),
    };
    if (u.username) connection.username = decodeURIComponent(u.username);
    if (u.password) connection.password = decodeURIComponent(u.password);
    if (u.protocol === "rediss:") connection.tls = {};
    return connection as ConnectionOptions;
  } catch {
    return {
      host: process.env.REDIS_HOST || "127.0.0.1",
      port: Number(process.env.REDIS_PORT || 6379),
    };
  }
}
