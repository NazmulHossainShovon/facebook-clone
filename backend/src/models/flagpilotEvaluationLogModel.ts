import mongoose, { Document, Schema } from "mongoose";
import { dbMetricsPlugin } from "./plugins/dbMetricsPlugin";
import { tenantScopePlugin } from "./plugins/tenantScopePlugin";

/** Data plane (tenant-owned): one sticky assignment per flag, environment, user and goal. */
export interface IFlagpilotEvaluationLog extends Document {
  orgId: mongoose.Types.ObjectId;
  project: mongoose.Types.ObjectId;
  environment: mongoose.Types.ObjectId;
  flag: mongoose.Types.ObjectId;
  userId: string;
  anonUserId?: string;
  variantKey: string;
  goalEvent: string;
  attributes?: Record<string, any>;
  converted: boolean;
  timestamp: Date;
}

export const flagpilotEvaluationLogSchema = new Schema<IFlagpilotEvaluationLog>({
  orgId: { type: Schema.Types.ObjectId, required: true },
  project: { type: Schema.Types.ObjectId, ref: "FlagpilotProject", required: true },
  environment: { type: Schema.Types.ObjectId, ref: "FlagpilotEnvironment", required: true },
  flag: { type: Schema.Types.ObjectId, ref: "FlagpilotFeatureFlag", required: true, index: true },
  userId: { type: String, required: true, index: true },
  anonUserId: { type: String, index: true },
  variantKey: { type: String, required: true },
  goalEvent: { type: String, required: true, index: true },
  attributes: { type: Schema.Types.Mixed, default: {} },
  converted: { type: Boolean, default: false },
  timestamp: { type: Date, default: Date.now, expires: "90d" },
});

// Dev/staging and production assignments for the same user never collide
flagpilotEvaluationLogSchema.index({ flag: 1, environment: 1, userId: 1, goalEvent: 1 }, { unique: true });
flagpilotEvaluationLogSchema.index({ flag: 1, environment: 1, anonUserId: 1, goalEvent: 1 });
flagpilotEvaluationLogSchema.index({ orgId: 1, flag: 1 });
flagpilotEvaluationLogSchema.plugin(tenantScopePlugin);

flagpilotEvaluationLogSchema.plugin(dbMetricsPlugin);

export const FlagpilotEvaluationLog = mongoose.model<IFlagpilotEvaluationLog>(
  "FlagpilotEvaluationLog",
  flagpilotEvaluationLogSchema
);
