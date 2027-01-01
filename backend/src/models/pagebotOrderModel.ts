import { publish } from "../services/pagebot/liveEvents";
import mongoose, { Document, Schema } from "mongoose";

export const PAGEBOT_ORDER_STATUSES = [
  "pending",
  "confirmed",
  "shipped",
  "delivered",
  /** The customer refused the parcel at the door (or sent it back): the usual sign of a fake order. */
  "returned",
  "cancelled",
] as const;
export type PagebotOrderStatus = (typeof PAGEBOT_ORDER_STATUSES)[number];
/** Statuses an order never leaves (its stock is already back on the shelf). */
export const FINAL_ORDER_STATUSES: PagebotOrderStatus[] = ["cancelled", "returned"];

export interface IPagebotOrderItem {
  productId: mongoose.Types.ObjectId;
  name: string;
  size?: string;
  color?: string;
  quantity: number;
  unitPrice: number;
}

export interface IPagebotOrder extends Document {
  _id: mongoose.Types.ObjectId;
  shopId: mongoose.Types.ObjectId;
  conversationId?: mongoose.Types.ObjectId;
  /** Short number shown to the customer, e.g. "A7K2Q". */
  code: string;
  source: "messenger" | "playground";
  customerName: string;
  phone: string;
  address: string;
  deliveryArea: "inside_dhaka" | "outside_dhaka";
  items: IPagebotOrderItem[];
  subtotal: number;
  deliveryCharge: number;
  total: number;
  note: string;
  status: PagebotOrderStatus;
  /** Who cancelled it: the owner on the Orders page, or the customer through the bot. */
  cancelledBy?: "owner" | "customer";
  /** Last time the customer changed this order through the bot (while it was pending). */
  customerEditedAt?: Date;
  /** The last status update sent (or not) to the customer on Messenger. */
  customerNotice?: { status: PagebotOrderStatus; at: Date; sent: boolean; reason?: string };
  /** The stock moves this order committed to (G21): a move listed here must be finished, never undone. */
  stockMoves?: mongoose.Types.ObjectId[];
  createdAt: Date;
  updatedAt: Date;
}

const pagebotOrderSchema = new Schema<IPagebotOrder>(
  {
    shopId: { type: Schema.Types.ObjectId, required: true, index: true },
    conversationId: { type: Schema.Types.ObjectId },
    code: { type: String, required: true },
    source: { type: String, enum: ["messenger", "playground"], default: "messenger" },
    customerName: { type: String, default: "" },
    phone: { type: String, default: "" },
    address: { type: String, default: "" },
    deliveryArea: {
      type: String,
      enum: ["inside_dhaka", "outside_dhaka"],
      default: "inside_dhaka",
    },
    items: {
      type: [
        {
          productId: { type: Schema.Types.ObjectId, required: true },
          name: { type: String, required: true },
          size: { type: String },
          color: { type: String },
          quantity: { type: Number, required: true, min: 1 },
          unitPrice: { type: Number, required: true, min: 0 },
          _id: false,
        },
      ],
      default: [],
    },
    subtotal: { type: Number, required: true },
    deliveryCharge: { type: Number, required: true },
    total: { type: Number, required: true },
    note: { type: String, default: "" },
    status: { type: String, enum: PAGEBOT_ORDER_STATUSES, default: "pending" },
    cancelledBy: { type: String, enum: ["owner", "customer"] },
    customerEditedAt: { type: Date },
    customerNotice: {
      type: { status: String, at: Date, sent: Boolean, reason: String, _id: false },
      default: undefined,
    },
    stockMoves: { type: [Schema.Types.ObjectId], default: undefined, select: false },
  },
  { timestamps: true }
);
pagebotOrderSchema.index({ shopId: 1, createdAt: -1 });
pagebotOrderSchema.index({ shopId: 1, code: 1 }, { unique: true });
pagebotOrderSchema.index({ shopId: 1, phone: 1 }); // phone history on the Orders page
// Every bot turn reads the chat's own orders; without this it walked the shop's whole order history (G11)
pagebotOrderSchema.index({ shopId: 1, conversationId: 1, createdAt: -1 });
// Orders page status tabs (newest first) and the Home pending count
pagebotOrderSchema.index({ shopId: 1, status: 1, createdAt: -1 });

// Live updates for open dashboards: an order taken by the bot, or its status changed
pagebotOrderSchema.pre("save", function () {
  // After saving, isNew is already false: remember it for the hook below
  this.$locals.wasNew = this.isNew;
});
pagebotOrderSchema.post("save", function (doc) {
  publish(doc.shopId, { type: "order", orderId: String(doc._id), status: doc.status, created: Boolean(doc.$locals.wasNew) });
});
pagebotOrderSchema.post("findOneAndUpdate", function (doc: IPagebotOrder | null) {
  if (doc) publish(doc.shopId, { type: "order", orderId: String(doc._id), status: doc.status, created: false });
});

export const PagebotOrder = mongoose.model<IPagebotOrder>("PagebotOrder", pagebotOrderSchema);
