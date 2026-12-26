import mongoose, { Document, Schema } from "mongoose";
import type { AiOrder } from "../services/pagebot/aiResponder";

/** One Messenger thread between a customer (PSID) and a shop's Page. */
export interface IPagebotConversation extends Document {
  _id: mongoose.Types.ObjectId;
  shopId: mongoose.Types.ObjectId;
  /** Page-scoped user ID Facebook gives the customer. */
  psid: string;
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
  createdAt: Date;
  updatedAt: Date;
}

const pagebotConversationSchema = new Schema<IPagebotConversation>(
  {
    shopId: { type: Schema.Types.ObjectId, required: true, index: true },
    psid: { type: String, required: true },
    customerName: { type: String },
    botPaused: { type: Boolean, default: false },
    needsHuman: { type: Boolean, default: false },
    handoffReason: { type: String, default: "" },
    lastMessageAt: { type: Date, default: Date.now },
    lastMessagePreview: { type: String, default: "" },
    pendingOrder: { type: Schema.Types.Mixed, default: null },
    pendingCancel: { type: Schema.Types.ObjectId, default: null },
    offTopicStrikes: { type: Number, default: 0 },
    botStoppedOffTopic: { type: Boolean, default: false },
    aiFailed: { type: Boolean, default: false },
    autoResumeAt: { type: Date, default: null },
  },
  { timestamps: true }
);
pagebotConversationSchema.index({ shopId: 1, psid: 1 }, { unique: true });
pagebotConversationSchema.index({ shopId: 1, lastMessageAt: -1 });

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
  /** A shared post's photo, when our Page token may read the post (needs pages_read_engagement). */
  imageUrl?: string;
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
  createdAt: Date;
}

const pagebotMessageSchema = new Schema<IPagebotMessage>(
  {
    shopId: { type: Schema.Types.ObjectId, required: true, index: true },
    conversationId: { type: Schema.Types.ObjectId, required: true },
    role: { type: String, enum: ["customer", "bot", "owner"], required: true },
    text: { type: String, default: "" },
    attachments: {
      type: [{ type: { type: String }, url: { type: String }, title: { type: String }, imageUrl: { type: String }, _id: false }],
      default: [],
    },
    mid: { type: String, index: { unique: true, sparse: true } },
    replyToMid: { type: String },
    appId: { type: String },
  },
  { timestamps: { createdAt: true, updatedAt: false } }
);
pagebotMessageSchema.index({ conversationId: 1, createdAt: 1 });

export const PagebotMessage = mongoose.model<IPagebotMessage>(
  "PagebotMessage",
  pagebotMessageSchema
);
