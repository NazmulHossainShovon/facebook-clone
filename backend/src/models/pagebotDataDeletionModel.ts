import mongoose, { Document, Schema } from "mongoose";

/**
 * A data deletion request Facebook sent us for someone who used "Connect with Facebook". The
 * confirmation code goes back to Facebook, which shows it to the person with our status link.
 */
export interface IPagebotDataDeletion extends Document {
  code: string;
  /** App-scoped Facebook user id from the signed request */
  fbUserId: string;
  status: "done";
  /** How many shops had a Page connected by this person (now disconnected) */
  shopsDisconnected: number;
  createdAt: Date;
}

const schema = new Schema<IPagebotDataDeletion>(
  {
    code: { type: String, required: true, unique: true },
    fbUserId: { type: String, required: true, index: true },
    status: { type: String, enum: ["done"], default: "done" },
    shopsDisconnected: { type: Number, default: 0 },
  },
  { timestamps: { createdAt: true, updatedAt: false } }
);

export const PagebotDataDeletion = mongoose.model<IPagebotDataDeletion>("PagebotDataDeletion", schema);
