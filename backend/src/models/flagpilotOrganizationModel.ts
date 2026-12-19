import mongoose, { Document, Schema } from "mongoose";
import { dbMetricsPlugin } from "./plugins/dbMetricsPlugin";
import { FlagpilotRole } from "../services/flagpilotTenantContext";

/**
 * Control plane: always stored in the shared (default) database, whatever the tenant's tier.
 *
 * - pool:   tenant data lives in the shared database (default).
 * - bridge: tenant data lives in a dedicated database named by `dataPlane`
 *           (connection string in env FLAGPILOT_DB_<DATAPLANE>).
 * - silo:   tenant runs on a dedicated deployment; requests are routed there at the gateway.
 */
export type FlagpilotIsolationTier = "pool" | "bridge" | "silo";

export interface IFlagpilotIdpGroupMapping {
  provider: string;
  group: string;
  role: FlagpilotRole;
}

export interface IFlagpilotOrganization extends Document {
  _id: mongoose.Types.ObjectId;
  name: string;
  isPersonal: boolean;
  isolationTier: FlagpilotIsolationTier;
  dataPlane?: string;
  rateLimitPerMinute?: number;
  // Operator setting: trace sample rate (0..1) for this org's requests, overriding the defaults
  traceSampleRate?: number;
  // Reserved: map identity-provider groups to org roles once a SAML/OIDC provider exists
  idpGroupMappings: IFlagpilotIdpGroupMapping[];
  createdAt: Date;
}

const idpGroupMappingSchema = new Schema<IFlagpilotIdpGroupMapping>(
  {
    provider: { type: String, required: true },
    group: { type: String, required: true },
    role: { type: String, enum: ["owner", "admin", "member"], default: "member" },
  },
  { _id: false }
);

export const flagpilotOrganizationSchema = new Schema<IFlagpilotOrganization>({
  name: { type: String, required: true, trim: true, maxlength: 100 },
  isPersonal: { type: Boolean, default: false },
  isolationTier: { type: String, enum: ["pool", "bridge", "silo"], default: "pool" },
  dataPlane: { type: String, match: /^[A-Za-z0-9_]+$/ },
  rateLimitPerMinute: { type: Number, min: 1 },
  traceSampleRate: { type: Number, min: 0, max: 1 },
  idpGroupMappings: { type: [idpGroupMappingSchema], default: [] },
  createdAt: { type: Date, default: Date.now },
});

flagpilotOrganizationSchema.plugin(dbMetricsPlugin);

export const FlagpilotOrganization = mongoose.model<IFlagpilotOrganization>(
  "FlagpilotOrganization",
  flagpilotOrganizationSchema
);
