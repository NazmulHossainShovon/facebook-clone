import mongoose, { Document, Schema } from "mongoose";
import type { AiOrder } from "../services/pagebot/aiResponder";
import { publish } from "../services/pagebot/liveEvents";

/** One Messenger thread between a customer (PSID) and a shop's Page. */
export interface IPagebotConversation extends Document {
  _id: mongoose.Types.ObjectId;
  shopId: mongoose.Types.ObjectId;
  /** Page-scoped user ID Facebook gives the customer. */
  psid: string;
  /**
   * The Facebook Page the chat came in on. A customer id (psid) only works on its own Page, so after
   * "Switch Page" older chats can't be answered. Missing on chats saved before this was added.
   */
  pageId?: string;
  customerName?: string;
  /** Human takeover: the bot stays quiet in this thread until the owner turns it back on. */
  botPaused: boolean;
  /** The bot asked for a human. Cleared when the owner resumes the bot. */
  needsHuman: boolean;
  /** Why the bot asked for a human (e.g. "photo match: P3 Black Stone Abaya, P7 ..."). Cleared on resume. */
  handoffReason?: string;
  lastMessageAt: Date;
  lastMessagePreview: string;
  /** The order the customer was last shown for review (📋). Placed as-is when they confirm. */
  pendingOrder?: AiOrder | null;
  /** A server is answering this chat until this time (one at a time, even with several servers). */
  answeringUntil?: Date | null;
  /** Another server got a message while this chat was being answered: answer again when done. */
  answerAgain?: boolean;
  /** The newest customer message the bot's last answer covered (messages saved after it still need one). */
  answeredUpTo?: Date | null;
  /** The placed order the bot last asked "cancel this?" about (only for the very next message). */
  pendingCancel?: mongoose.Types.ObjectId | null;
  /** Off-topic messages in a row (reset by any shopping message). At 3 the bot stops for this customer. */
  offTopicStrikes: number;
  /** The bot stopped itself because of off-topic messages (shown in the inbox; resuming clears it). */
  botStoppedOffTopic: boolean;
  /** The AI failed on the last customer message (the customer got the "trouble replying" message). */
  aiFailed: boolean;
  /**
   * Paused because the owner replied: once this time has passed, the customer's next message turns
   * the bot back on. Every owner reply moves it later. Not set for a manual pause or an off-topic stop.
   */
  autoResumeAt?: Date | null;
  /** When the owner last replied by hand or paused the bot: a bot turn that started earlier must not answer over them. */
  takenOverAt?: Date | null;
  /** Where the customer opened the chat from (an ad or an m.me link), waiting for their next message. */
  pendingReferral?: IPagebotAttachment | null;
  /** The latest ad or link the customer came from, for the Inbox label. */
  lastReferral?: { type: string; title?: string; at: Date } | null;
  createdAt: Date;
  updatedAt: Date;
}

const pagebotConversationSchema = new Schema<IPagebotConversation>(
  {
    shopId: { type: Schema.Types.ObjectId, required: true, index: true },
    psid: { type: String, required: true },
    pageId: { type: String },
    customerName: { type: String },
    botPaused: { type: Boolean, default: false },
    needsHuman: { type: Boolean, default: false },
    handoffReason: { type: String, default: "" },
    lastMessageAt: { type: Date, default: Date.now },
    lastMessagePreview: { type: String, default: "" },
    pendingOrder: { type: Schema.Types.Mixed, default: null },
    answeringUntil: { type: Date, default: null },
    answerAgain: { type: Boolean, default: false },
    answeredUpTo: { type: Date, default: null },
    pendingCancel: { type: Schema.Types.ObjectId, default: null },
    offTopicStrikes: { type: Number, default: 0 },
    botStoppedOffTopic: { type: Boolean, default: false },
    aiFailed: { type: Boolean, default: false },
    autoResumeAt: { type: Date, default: null },
    takenOverAt: { type: Date, default: null },
    pendingReferral: { type: Schema.Types.Mixed, default: null },
    lastReferral: { type: Schema.Types.Mixed, default: null },
  },
  { timestamps: true }
);
pagebotConversationSchema.index({ shopId: 1, psid: 1 }, { unique: true });
pagebotConversationSchema.index({ shopId: 1, lastMessageAt: -1 });
// Inbox "needs you" view and the Home count (partial: only the few flagged chats are indexed)
pagebotConversationSchema.index({ shopId: 1, lastMessageAt: -1 }, { name: "needs_human_chats", partialFilterExpression: { needsHuman: true } });
pagebotConversationSchema.index({ shopId: 1, lastMessageAt: -1 }, { name: "ai_failed_chats", partialFilterExpression: { aiFailed: true } });

// Live updates: a chat that now needs the owner, or whose bot was paused or resumed. Only these flags:
// the bot's own bookkeeping (locks, answered-up-to) changes a chat often and isn't news for the dashboard.
const NEWS_FIELDS = ["needsHuman", "aiFailed", "botPaused"];
function changesNews(update: unknown): boolean {
  if (!update || typeof update !== "object") return false;
  const u = update as Record<string, any>;
  return NEWS_FIELDS.some((f) => f in u || (u.$set && f in u.$set));
}
pagebotConversationSchema.post("updateOne", async function () {
  if (!changesNews(this.getUpdate())) return;
  const filter = this.getFilter();
  const chat = filter.shopId && filter._id ? filter : await PagebotConversation.findOne(filter).select("shopId").lean().catch(() => null);
  if (chat?._id) publish(chat.shopId, { type: "conversation", conversationId: String(chat._id) });
});
pagebotConversationSchema.post("findOneAndUpdate", function (doc: IPagebotConversation | null) {
  if (doc && changesNews(this.getUpdate())) publish(doc.shopId, { type: "conversation", conversationId: String(doc._id) });
});

export const PagebotConversation = mongoose.model<IPagebotConversation>(
  "PagebotConversation",
  pagebotConversationSchema
);

export type PagebotRole = "customer" | "bot" | "owner";

export interface IPagebotAttachment {
  type: string; // image | video | audio | file | post (a shared Facebook post) | ...
  url: string;
  /** A shared post's caption, as Facebook sends it. */
  title?: string;
  /** A shared post's photo (needs pages_read_engagement), an ad's photo, or a linked product's photo. */
  imageUrl?: string;
  /** type "ad" / "link" (where the customer opened the chat from): the ad's id, or the link's ref=... */
  adId?: string;
  ref?: string;
  /** Our own copy of `url` in object storage (Facebook's links expire after a while). */
  storedKey?: string;
  /** Our own copy of `imageUrl` (an ad's or a shared post's photo). */
  storedImageKey?: string;
  /** Failed copy attempts; the hourly job stops trying after a few. */
  storeTries?: number;
  /** Our copy was deleted after the keep period (90 days, 30 for videos). */
  removed?: boolean;
}

export interface IPagebotMessage extends Document {
  _id: mongoose.Types.ObjectId;
  shopId: mongoose.Types.ObjectId;
  conversationId: mongoose.Types.ObjectId;
  role: PagebotRole;
  text: string;
  attachments: IPagebotAttachment[];
  /** Facebook message id, used to ignore webhook retries. */
  mid?: string;
  /** The customer long-pressed an earlier message and replied to it: that message's Facebook id. */
  replyToMid?: string;
  /** On Page messages not sent by PageBot: the app Facebook says sent it (Page inbox, a phone app, an automation). */
  appId?: string;
  /** A bot message Facebook did not accept (after retries): why. It never reached the customer. */
  notDelivered?: string;
  /** The customer edited this message in Messenger: what it first said, when, and how many edits. */
  originalText?: string;
  editedAt?: Date;
  editCount?: number;
  /** A note we added because the customer edited an earlier message the bot had already answered. */
  editOf?: mongoose.Types.ObjectId;
  createdAt: Date;
}

const attachmentSchema = new Schema<IPagebotAttachment>(
  {
    type: { type: String },
    url: { type: String },
    title: { type: String },
    imageUrl: { type: String },
    adId: { type: String },
    ref: { type: String },
    storedKey: { type: String },
    storedImageKey: { type: String },
    storeTries: { type: Number },
    removed: { type: Boolean },
  },
  { _id: false }
);

const pagebotMessageSchema = new Schema<IPagebotMessage>(
  {
    shopId: { type: Schema.Types.ObjectId, required: true, index: true },
    conversationId: { type: Schema.Types.ObjectId, required: true },
    role: { type: String, enum: ["customer", "bot", "owner"], required: true },
    text: { type: String, default: "" },
    attachments: { type: [attachmentSchema], default: [] },
    mid: { type: String, index: { unique: true, sparse: true } },
    replyToMid: { type: String },
    appId: { type: String },
    notDelivered: { type: String },
    originalText: { type: String },
    editedAt: { type: Date },
    editCount: { type: Number },
    editOf: { type: Schema.Types.ObjectId },
  },
  { timestamps: { createdAt: true, updatedAt: false } }
);
pagebotMessageSchema.index({ conversationId: 1, createdAt: 1 });
// For the jobs that copy customer files to storage and delete them after the keep period
pagebotMessageSchema.index({ createdAt: 1 });

// Live updates for open dashboards (services/pagebot/liveEvents.ts): a new or edited message
pagebotMessageSchema.post("save", function (doc) {
  publish(doc.shopId, { type: "message", conversationId: String(doc.conversationId), role: doc.role });
});
pagebotMessageSchema.post("findOneAndUpdate", function (doc: IPagebotMessage | null) {
  if (doc) publish(doc.shopId, { type: "message", conversationId: String(doc.conversationId), role: doc.role });
});

export const PagebotMessage = mongoose.model<IPagebotMessage>(
  "PagebotMessage",
  pagebotMessageSchema
);
