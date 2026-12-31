import mongoose, { Document, Schema } from "mongoose";

/**
 * PageBot: one shop = one business owner's Facebook Page plus everything the AI needs to know
 * about that business. See nextapp/app/pagebot/README.md.
 */
export interface IPagebotShop extends Document {
  _id: mongoose.Types.ObjectId;
  ownerId: string;
  name: string;
  /** Free text the AI answers from: payment methods, return policy, opening hours, etc. */
  businessInfo: string;
  /** How the bot should talk, e.g. "friendly, reply in the customer's language". */
  tone: string;
  deliveryChargeInsideDhaka: number;
  deliveryChargeOutsideDhaka: number;
  deliveryTimeInfo: string;
  /** The most pieces of one item the bot takes in one order; bigger orders go to the owner. Unset = 10. */
  maxQuantityPerItem?: number;
  /** The owner's saved replies, tapped into the Inbox reply box (e.g. "Your parcel ships tomorrow"). */
  quickReplies?: string[];
  /** Master switch. When off, messages are stored but the bot never replies. */
  botEnabled: boolean;
  fbPageId?: string;
  fbPageName?: string;
  /** Encrypted with services/pagebot/tokenCrypto. Never returned by the API. */
  fbPageAccessTokenEnc?: string;
  fbConnectedAt?: Date;
  /** Set when Facebook rejected the Page token (see isDeadTokenError); cleared by reconnecting. */
  fbTokenError?: string;
  fbTokenErrorAt?: Date;
  /** Set when another shop took this shop's Page over (its token here had stopped working). */
  fbPageLostAt?: Date;
  fbPageLostReason?: string;
  /** First time the owner tried the bot in the Test Playground (a step of the setup checklist). */
  playgroundUsedAt?: Date;
  /**
   * The Pages offered by the last "Connect with Facebook" login, waiting for the owner to pick one
   * (Page tokens encrypted). Kept for 15 minutes; never returned by the API.
   */
  fbLoginPages?: { id: string; name: string; tokenEnc: string; pictureUrl?: string; canMessage: boolean }[];
  fbLoginPagesAt?: Date;
  /** The Facebook user (app-scoped id) whose login gave the waiting Pages */
  fbLoginUserId?: string;
  /**
   * The Facebook user (app-scoped id) who connected the Page with "Connect with Facebook". Lets us
   * act when Facebook says that person removed the app or asked for their data to be deleted.
   * Unknown for Pages connected with a pasted token.
   */
  fbConnectedBy?: string;
  /** Made by the "Create demo shop" button: only such shops may be replaced by it. */
  isDemo?: boolean;
  createdAt: Date;
  updatedAt: Date;
}

const pagebotShopSchema = new Schema<IPagebotShop>(
  {
    ownerId: { type: String, required: true, index: true },
    name: { type: String, required: true, trim: true },
    businessInfo: { type: String, default: "" },
    tone: {
      type: String,
      default:
        "Friendly and short. Reply in the same language the customer uses (Bangla, Banglish or English).",
    },
    deliveryChargeInsideDhaka: { type: Number, default: 60 },
    deliveryChargeOutsideDhaka: { type: Number, default: 120 },
    deliveryTimeInfo: { type: String, default: "" },
    maxQuantityPerItem: { type: Number, min: 1, max: 1000 },
    quickReplies: { type: [String], default: [] },
    botEnabled: { type: Boolean, default: true },
    // One Page can only belong to one shop, otherwise a webhook would not know where to go
    fbPageId: { type: String, index: { unique: true, sparse: true } },
    fbPageName: { type: String },
    fbPageAccessTokenEnc: { type: String, select: false },
    fbConnectedAt: { type: Date },
    fbTokenError: { type: String },
    fbTokenErrorAt: { type: Date },
    fbPageLostAt: { type: Date },
    fbPageLostReason: { type: String },
    playgroundUsedAt: { type: Date },
    fbLoginPages: { type: [Schema.Types.Mixed], select: false, default: undefined },
    fbLoginPagesAt: { type: Date, select: false, index: { sparse: true } },
    fbLoginUserId: { type: String, select: false, index: { sparse: true } },
    fbConnectedBy: { type: String, index: { sparse: true } },
    isDemo: { type: Boolean },
  },
  { timestamps: true }
);

export const PagebotShop = mongoose.model<IPagebotShop>("PagebotShop", pagebotShopSchema);
