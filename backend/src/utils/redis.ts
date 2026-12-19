import { createClient } from "redis";

export const redis = createClient({
  url: process.env.REDIS_URL || "redis://localhost:6379",
});

redis.on("error", (err) => console.error("Redis client error:", err));

// Check connection on startup and log result
(async () => {
  try {
    await redis.connect();
    console.log("Connected to local Redis");
  } catch (error) {
    console.error("Failed to connect to local Redis:", error);
  }
})();

// Dedicated subscriber client for Redis Pub/Sub
export const redisSub = redis.duplicate();
redisSub.on("error", (err) => console.error("Redis subscriber client error:", err));

let isSubConnected = false;
let subConnectPromise: Promise<void> | null = null;

export async function ensureSubConnected(): Promise<void> {
  if (isSubConnected && redisSub.isOpen) return;
  if (!subConnectPromise) {
    subConnectPromise = (async () => {
      try {
        if (!redisSub.isOpen) {
          await redisSub.connect();
        }
        isSubConnected = true;
      } catch (err) {
        console.error("Failed to connect Redis subscriber client:", err);
      } finally {
        subConnectPromise = null;
      }
    })();
  }
  return subConnectPromise;
}

export async function publishChannel(channel: string, message: any): Promise<number> {
  try {
    const payload = typeof message === "string" ? message : JSON.stringify(message);
    return await redis.publish(channel, payload);
  } catch (err) {
    console.error(`Redis publish error on channel ${channel}:`, err);
    return 0;
  }
}

export async function subscribeChannel(
  channel: string,
  callback: (message: string) => void
): Promise<void> {
  try {
    await ensureSubConnected();
    if (redisSub.isOpen) {
      await redisSub.subscribe(channel, callback);
    }
  } catch (err) {
    console.error(`Redis subscribe error on channel ${channel}:`, err);
  }
}

export async function unsubscribeChannel(channel: string): Promise<void> {
  try {
    if (redisSub.isOpen) {
      await redisSub.unsubscribe(channel);
    }
  } catch (err) {
    console.error(`Redis unsubscribe error on channel ${channel}:`, err);
  }
}

export async function getJson(key: string) {
  const raw = await redis.get(key);
  if (!raw) return null;
  try {
    return JSON.parse(raw);
  } catch (err) {
    console.error("JSON parse error in getJson:", err);
    return null;
  }
}

export async function setJson(key: string, value: any, ttlSeconds?: number) {
  const serialized = JSON.stringify(value);
  await redis.set(key, serialized);
  if (ttlSeconds) {
    try {
      await redis.expire(key, ttlSeconds);
    } catch (err) {
      console.error("Redis expire error in setJson:", err);
    }
  }
}

export async function delKey(key: string) {
  await redis.del(key);
}
