import mongoose, { Connection, Model } from "mongoose";
import { FlagpilotProject, flagpilotProjectSchema, IFlagpilotProject } from "../models/flagpilotProjectModel";
import {
  FlagpilotEnvironment,
  flagpilotEnvironmentSchema,
  IFlagpilotEnvironment,
} from "../models/flagpilotEnvironmentModel";
import {
  FlagpilotFeatureFlag,
  flagpilotFeatureFlagSchema,
  IFlagpilotFeatureFlag,
} from "../models/flagpilotFeatureFlagModel";
import {
  FlagpilotEvaluationLog,
  flagpilotEvaluationLogSchema,
  IFlagpilotEvaluationLog,
} from "../models/flagpilotEvaluationLogModel";
import {
  FlagpilotTrackedEvent,
  flagpilotTrackedEventSchema,
  IFlagpilotTrackedEvent,
} from "../models/flagpilotTrackedEventModel";
import { FlagpilotIsolationTier } from "../models/flagpilotOrganizationModel";

/**
 * The tenant-owned (data-plane) models for one tenant. Handlers and services get these from
 * `req.models` / `getTenantModels()` instead of importing the model files, so a tenant can be
 * moved from the shared pool to a dedicated database without touching handler code.
 */
export interface TenantModels {
  Project: Model<IFlagpilotProject>;
  Environment: Model<IFlagpilotEnvironment>;
  Flag: Model<IFlagpilotFeatureFlag>;
  EvaluationLog: Model<IFlagpilotEvaluationLog>;
  TrackedEvent: Model<IFlagpilotTrackedEvent>;
}

export interface DataPlaneTarget {
  isolationTier?: FlagpilotIsolationTier;
  dataPlane?: string;
}

export class SiloTenantError extends Error {
  constructor() {
    super("This organization is served by a dedicated deployment, not this one");
    this.name = "SiloTenantError";
  }
}

export const poolModels: TenantModels = {
  Project: FlagpilotProject,
  Environment: FlagpilotEnvironment,
  Flag: FlagpilotFeatureFlag,
  EvaluationLog: FlagpilotEvaluationLog,
  TrackedEvent: FlagpilotTrackedEvent,
};

const bridgeModels = new Map<string, { connection: Connection; models: TenantModels }>();

function bridgeUri(dataPlane: string): string {
  const envName = `FLAGPILOT_DB_${dataPlane.toUpperCase()}`;
  const uri = process.env[envName];
  if (!uri) {
    throw new Error(`Data plane '${dataPlane}' has no connection string (set ${envName})`);
  }
  return uri;
}

function compileModels(connection: Connection): TenantModels {
  return {
    Project: connection.model<IFlagpilotProject>(FlagpilotProject.modelName, flagpilotProjectSchema),
    Environment: connection.model<IFlagpilotEnvironment>(FlagpilotEnvironment.modelName, flagpilotEnvironmentSchema),
    Flag: connection.model<IFlagpilotFeatureFlag>(FlagpilotFeatureFlag.modelName, flagpilotFeatureFlagSchema),
    EvaluationLog: connection.model<IFlagpilotEvaluationLog>(
      FlagpilotEvaluationLog.modelName,
      flagpilotEvaluationLogSchema
    ),
    TrackedEvent: connection.model<IFlagpilotTrackedEvent>(FlagpilotTrackedEvent.modelName, flagpilotTrackedEventSchema),
  };
}

/**
 * Picks the data plane for a tenant:
 * - pool (default): the shared database
 * - bridge: a dedicated database, one cached connection per `dataPlane`
 * - silo: a dedicated deployment, so this process refuses to serve it
 */
export function getModelsForTarget(target: DataPlaneTarget | null | undefined): TenantModels {
  const tier = target?.isolationTier ?? "pool";
  if (tier === "pool") return poolModels;
  if (tier === "silo") throw new SiloTenantError();

  const dataPlane = target?.dataPlane;
  if (!dataPlane) throw new Error("A bridge-tier organization needs a dataPlane");

  let entry = bridgeModels.get(dataPlane);
  if (!entry) {
    const connection = mongoose.createConnection(bridgeUri(dataPlane));
    entry = { connection, models: compileModels(connection) };
    bridgeModels.set(dataPlane, entry);
  }
  return entry.models;
}

/** Closes dedicated-database connections (tests, graceful shutdown). */
export async function closeDataPlaneConnections(): Promise<void> {
  const entries = [...bridgeModels.values()];
  bridgeModels.clear();
  await Promise.all(entries.map((e) => e.connection.close()));
}
