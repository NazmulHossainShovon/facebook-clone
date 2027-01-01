import mongoose, { Document, Schema } from "mongoose";

/**
 * A deleted shop whose leftovers are swept again later: messages a bot turn or a late webhook event
 * saved while the shop was being deleted, and stored files if storage was down at delete time.
 * Removed once a sweep found storage working and the delete is an hour old.
 */
export interface IPagebotShopDeletion extends Document {
  shopId: mongoose.Types.ObjectId;
  /** Sweeps that could not delete the stored files (storage down). */
  failedSweeps: number;
  createdAt: Date;
}

const schema = new Schema<IPagebotShopDeletion>(
  {
    shopId: { type: Schema.Types.ObjectId, required: true, unique: true },
    failedSweeps: { type: Number, default: 0 },
  },
  { timestamps: { createdAt: true, updatedAt: false } }
);

export const PagebotShopDeletion = mongoose.model<IPagebotShopDeletion>("PagebotShopDeletion", schema);
