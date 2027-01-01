import mongoose, { Document, Schema } from "mongoose";

/**
 * One order's stock change (placing, changing, cancelling or returning it), written before any
 * stock moves (G21). Without transactions (MongoDB isn't a replica set here) a crash between
 * "take the stock" and "save the order" used to lose that stock for good. Now a background check
 * finds moves left open and finishes them if the order committed to them (its stockMoves lists the
 * move), or undoes them if it didn't. See services/pagebot/stockMoves.ts.
 */
export interface IPagebotStockMove extends Document {
  _id: mongoose.Types.ObjectId;
  shopId: mongoose.Types.ObjectId;
  orderId: mongoose.Types.ObjectId;
  /** change < 0 takes pieces (a new or bigger order), > 0 gives them back (cancel, return, smaller order). */
  lines: { productId: mongoose.Types.ObjectId; size?: string; color?: string; change: number }[];
  state: "open" | "done" | "undone";
  /** When it was finished or undone; closed moves are deleted a week later. */
  closedAt?: Date;
  createdAt: Date;
  updatedAt: Date;
}

const pagebotStockMoveSchema = new Schema<IPagebotStockMove>(
  {
    shopId: { type: Schema.Types.ObjectId, required: true },
    orderId: { type: Schema.Types.ObjectId, required: true },
    lines: {
      type: [{ _id: false, productId: { type: Schema.Types.ObjectId, required: true }, size: String, color: String, change: Number }],
      default: [],
    },
    state: { type: String, enum: ["open", "done", "undone"], default: "open" },
    closedAt: { type: Date },
  },
  { timestamps: true }
);
// The repair check looks for old open moves
pagebotStockMoveSchema.index({ state: 1, createdAt: 1 });
// Closed moves are only kept a week, for looking into a problem
pagebotStockMoveSchema.index({ closedAt: 1 }, { expireAfterSeconds: 7 * 24 * 60 * 60 });

export const PagebotStockMove = mongoose.model<IPagebotStockMove>("PagebotStockMove", pagebotStockMoveSchema);
