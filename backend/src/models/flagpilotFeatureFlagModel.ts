import mongoose, { Document, Schema } from "mongoose";
import { dbMetricsPlugin } from "./plugins/dbMetricsPlugin";
import { tenantScopePlugin } from "./plugins/tenantScopePlugin";

export type FlagStatus = "active" | "paused" | "archived" | "completed";

export interface IFlagpilotVariant {
  key: string;
  value: unknown;
  impressions: number;
  conversions: number;
  currentWeight: number;
}

export interface IFlagpilotGoalSetting {
  eventName: string;
  type: "unique" | "repeatable";
}

export interface IFlagpilotTargetingRule {
  attributeKey: string;
  operator: "equals" | "not_equals" | "contains" | "in";
  attributeValue: string;
}

export interface IFlagpilotFeatureFlag extends Document {
  _id: mongoose.Types.ObjectId;
  orgId: mongoose.Types.ObjectId;
  project: mongoose.Types.ObjectId;
  key: string;
  description?: string;
  status: FlagStatus;
  winningVariantKey?: string;
  rolloutStrategy?: "all" | "preserve_existing";
  completedAt?: Date;
  trackedGoals: string[];
  goalSettings?: IFlagpilotGoalSetting[];
  targetingRules?: IFlagpilotTargetingRule[];
  minImpressionsBeforeOptimization: number;
  minConversionsBeforeOptimization: number;
  minRuntimeDaysBeforeOptimization: number;
  maxRepeatableConversionsPerUserPerHour: number;
  variants: IFlagpilotVariant[];
  createdAt: Date;
}

const variantSchema = new Schema<IFlagpilotVariant>(
  {
    key: { type: String, required: true },
    value: { type: Schema.Types.Mixed, required: true },
    impressions: { type: Number, default: 0 },
    conversions: { type: Number, default: 0 },
    currentWeight: { type: Number, default: 0.5 },
  },
  { _id: false }
);

const goalSettingSchema = new Schema<IFlagpilotGoalSetting>(
  {
    eventName: { type: String, required: true },
    type: { type: String, enum: ["unique", "repeatable"], default: "unique" },
  },
  { _id: false }
);

const targetingRuleSchema = new Schema<IFlagpilotTargetingRule>(
  {
    attributeKey: { type: String, required: true },
    operator: {
      type: String,
      enum: ["equals", "not_equals", "contains", "in"],
      default: "equals",
    },
    attributeValue: { type: String, required: true },
  },
  { _id: false }
);

export const flagpilotFeatureFlagSchema = new Schema<IFlagpilotFeatureFlag>({
  orgId: { type: Schema.Types.ObjectId, required: true, index: true },
  project: { type: Schema.Types.ObjectId, ref: "FlagpilotProject", required: true, index: true },
  key: {
    type: String,
    required: true,
    validate: {
      validator: function (v: string) {
        return /^[a-z0-9_]+$/.test(v);
      },
      message: (props: any) => `${props.value} is not a valid slug key`,
    },
  },
  description: { type: String },
  status: {
    type: String,
    enum: ["active", "paused", "archived", "completed"],
    default: "active",
  },
  winningVariantKey: { type: String },
  rolloutStrategy: { type: String, enum: ["all", "preserve_existing"] },
  completedAt: { type: Date },
  trackedGoals: [{ type: String }],
  goalSettings: { type: [goalSettingSchema], default: [] },
  targetingRules: { type: [targetingRuleSchema], default: [] },
  minImpressionsBeforeOptimization: { type: Number, default: 100 },
  minConversionsBeforeOptimization: { type: Number, default: 10 },
  minRuntimeDaysBeforeOptimization: { type: Number, default: 0 },
  // Abuse guard for repeatable goals: conversions above this per user, per goal, per hour are dropped. 0 = no cap.
  maxRepeatableConversionsPerUserPerHour: { type: Number, default: 10, min: 0 },
  variants: { type: [variantSchema], default: [] },
  createdAt: { type: Date, default: Date.now },
});

flagpilotFeatureFlagSchema.index({ project: 1, key: 1 }, { unique: true });
flagpilotFeatureFlagSchema.index({ orgId: 1, project: 1 });
flagpilotFeatureFlagSchema.plugin(tenantScopePlugin);

flagpilotFeatureFlagSchema.plugin(dbMetricsPlugin);

export const FlagpilotFeatureFlag = mongoose.model<IFlagpilotFeatureFlag>(
  "FlagpilotFeatureFlag",
  flagpilotFeatureFlagSchema
);
