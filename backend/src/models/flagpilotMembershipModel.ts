import mongoose, { Document, Schema } from "mongoose";
import { dbMetricsPlugin } from "./plugins/dbMetricsPlugin";
import { FlagpilotRole } from "../services/flagpilotTenantContext";

/** Control plane: which users belong to which org, and with what role. */
export interface IFlagpilotMembership extends Document {
  orgId: mongoose.Types.ObjectId;
  userId: mongoose.Types.ObjectId;
  role: FlagpilotRole;
  createdAt: Date;
}

export const flagpilotMembershipSchema = new Schema<IFlagpilotMembership>({
  orgId: { type: Schema.Types.ObjectId, ref: "FlagpilotOrganization", required: true },
  userId: { type: Schema.Types.ObjectId, required: true, index: true },
  role: { type: String, enum: ["owner", "admin", "member"], default: "member" },
  createdAt: { type: Date, default: Date.now },
});

flagpilotMembershipSchema.index({ orgId: 1, userId: 1 }, { unique: true });

flagpilotMembershipSchema.plugin(dbMetricsPlugin);

export const FlagpilotMembership = mongoose.model<IFlagpilotMembership>(
  "FlagpilotMembership",
  flagpilotMembershipSchema
);
