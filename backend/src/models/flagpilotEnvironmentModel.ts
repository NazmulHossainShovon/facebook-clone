import mongoose, { Document, Schema } from "mongoose";
import { dbMetricsPlugin } from "./plugins/dbMetricsPlugin";
import { tenantScopePlugin } from "./plugins/tenantScopePlugin";

/**
 * Data plane (tenant-owned). Each environment has its own SDK key (see FlagpilotApiKey).
 * Only production traffic moves experiment stats and bandit weights.
 */
export interface IFlagpilotEnvironment extends Document {
  _id: mongoose.Types.ObjectId;
  name: string;
  orgId: mongoose.Types.ObjectId;
  project: mongoose.Types.ObjectId;
  isProduction: boolean;
  createdAt: Date;
}

export const flagpilotEnvironmentSchema = new Schema<IFlagpilotEnvironment>({
  name: { type: String, required: true, trim: true, maxlength: 50 },
  orgId: { type: Schema.Types.ObjectId, required: true, index: true },
  project: { type: Schema.Types.ObjectId, ref: "FlagpilotProject", required: true },
  isProduction: { type: Boolean, default: false },
  createdAt: { type: Date, default: Date.now },
});

flagpilotEnvironmentSchema.index({ orgId: 1, project: 1, name: 1 }, { unique: true });
flagpilotEnvironmentSchema.plugin(tenantScopePlugin);

flagpilotEnvironmentSchema.plugin(dbMetricsPlugin);

export const FlagpilotEnvironment = mongoose.model<IFlagpilotEnvironment>(
  "FlagpilotEnvironment",
  flagpilotEnvironmentSchema
);
