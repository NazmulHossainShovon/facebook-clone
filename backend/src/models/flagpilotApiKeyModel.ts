import mongoose, { Document, Schema } from "mongoose";
import { dbMetricsPlugin } from "./plugins/dbMetricsPlugin";

/**
 * Control plane: the directory that maps an SDK key to its tenant. It lives in the shared database
 * so a key can be resolved before we know which data plane the tenant's data is in.
 * Only a SHA-256 hash of the key is stored; the plaintext is shown to the user once.
 */
export interface IFlagpilotApiKey extends Document {
  keyHash: string;
  prefix: string;
  orgId: mongoose.Types.ObjectId;
  projectId: mongoose.Types.ObjectId;
  environmentId: mongoose.Types.ObjectId;
  isProduction: boolean;
  revokedAt?: Date | null;
  createdAt: Date;
}

export const flagpilotApiKeySchema = new Schema<IFlagpilotApiKey>({
  keyHash: { type: String, required: true, unique: true },
  prefix: { type: String, required: true },
  orgId: { type: Schema.Types.ObjectId, required: true },
  projectId: { type: Schema.Types.ObjectId, required: true },
  environmentId: { type: Schema.Types.ObjectId, required: true },
  isProduction: { type: Boolean, default: false },
  revokedAt: { type: Date, default: null },
  createdAt: { type: Date, default: Date.now },
});

flagpilotApiKeySchema.index({ orgId: 1, environmentId: 1, revokedAt: 1 });

flagpilotApiKeySchema.plugin(dbMetricsPlugin);

export const FlagpilotApiKey = mongoose.model<IFlagpilotApiKey>("FlagpilotApiKey", flagpilotApiKeySchema);
