import mongoose, { Document, Schema } from "mongoose";

/**
 * A Messenger event as Facebook sent it, written before we answer Facebook "received". Facebook never
 * sends an event again after that answer, so this record is what lets a restart (a deploy, a crash)
 * between "received" and "saved" not lose the customer's message. It is deleted once the event is
 * saved; anything left is replayed (botEngine.replayWebhookEvents). Old records expire by themselves.
 */
export interface IPagebotWebhookEvent extends Document {
  pageId: string;
  event: Record<string, unknown>;
  /** A server is replaying this record until then (so two servers don't replay it at once). */
  claimedUntil: Date | null;
  createdAt: Date;
}

/** Records nobody managed to save within this time are given up (their chats are long over). */
export const WEBHOOK_EVENT_TTL_SECONDS = 2 * 24 * 60 * 60;

const schema = new Schema<IPagebotWebhookEvent>(
  {
    pageId: { type: String, required: true },
    event: { type: Schema.Types.Mixed, required: true },
    claimedUntil: { type: Date, default: null },
  },
  { timestamps: { createdAt: true, updatedAt: false } }
);
schema.index({ createdAt: 1 }, { expireAfterSeconds: WEBHOOK_EVENT_TTL_SECONDS });

export const PagebotWebhookEvent = mongoose.model<IPagebotWebhookEvent>("PagebotWebhookEvent", schema);
