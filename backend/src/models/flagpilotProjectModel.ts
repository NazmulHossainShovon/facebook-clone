import mongoose, { Document, Schema } from "mongoose";
import { dbMetricsPlugin } from "./plugins/dbMetricsPlugin";
import { tenantScopePlugin } from "./plugins/tenantScopePlugin";

/** Data plane (tenant-owned). SDK keys live per environment in the control-plane FlagpilotApiKey. */
export interface IFlagpilotProject extends Document {
  _id: mongoose.Types.ObjectId;
  name: string;
  orgId: mongoose.Types.ObjectId;
  createdAt: Date;
}

export const flagpilotProjectSchema = new Schema<IFlagpilotProject>({
  name: { type: String, required: true },
  orgId: { type: Schema.Types.ObjectId, required: true, index: true },
  createdAt: { type: Date, default: Date.now },
});

flagpilotProjectSchema.plugin(tenantScopePlugin);

flagpilotProjectSchema.plugin(dbMetricsPlugin);

export const FlagpilotProject = mongoose.model<IFlagpilotProject>(
  "FlagpilotProject",
  flagpilotProjectSchema
);
