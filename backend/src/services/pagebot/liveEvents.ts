import { EventEmitter } from "events";

/**
 * Live updates for open dashboards: "something changed in this shop" (a message, an order, a chat that now
 * needs the owner). The dashboard then reloads what it shows, so events carry ids only, never message text.
 *
 * In-process: the bot answers in the same process as the API. With several API instances behind a load
 * balancer, a dashboard connected to another instance hears nothing from here and falls back to its timed
 * refresh (still correct, just slower). Fanning out through Redis pub/sub would fix that.
 */

export type LiveEvent =
  | { type: "message"; conversationId: string; role: string }
  | { type: "conversation"; conversationId: string }
  | { type: "order"; orderId: string; status: string; created: boolean };

const bus = new EventEmitter();
// One listener per open dashboard tab; many tabs is normal, not a leak
bus.setMaxListeners(0);

export function publish(shopId: unknown, event: LiveEvent): void {
  if (!shopId) return;
  try {
    bus.emit(String(shopId), event);
  } catch (error: any) {
    // A broken listener must never break the save that published
    console.error("[pagebot] live event listener failed:", error?.message);
  }
}

/** Calls `listener` for each event of this shop until the returned function is called. */
export function subscribe(shopId: string, listener: (event: LiveEvent) => void): () => void {
  bus.on(shopId, listener);
  return () => {
    bus.off(shopId, listener);
  };
}

export const listenerCount = (shopId: string) => bus.listenerCount(shopId);
