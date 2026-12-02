/**
 * One-off, idempotent migration of FlagPilot data to the multi-tenant model.
 *
 *   npm run flagpilot:migrate-tenancy -- --dry-run   # report what would change
 *   npm run flagpilot:migrate-tenancy                # apply
 *
 * Run it BEFORE deploying the multi-tenant code: the evaluation-log unique index changes.
 * For every project it:
 *   1. ensures the owner's personal org (_id = the user id already stored as project.orgId) and owner membership
 *   2. ensures a "Production" environment (isProduction: true), and stamps orgId on legacy environments
 *   3. moves the project's plaintext apiKey (and any legacy environment apiKey) into the hashed key
 *      directory, so existing SDK installs keep working with the same key
 *   4. stamps orgId on flags, and orgId/project/environment on evaluation logs
 *   5. removes the plaintext keys
 * then swaps the legacy indexes for the new ones.
 *
 * Only the shared pool is migrated: every pre-existing tenant lives there.
 */
import dotenv from "dotenv";
import mongoose from "mongoose";
import { FlagpilotProject } from "../models/flagpilotProjectModel";
import { FlagpilotEnvironment } from "../models/flagpilotEnvironmentModel";
import { FlagpilotFeatureFlag } from "../models/flagpilotFeatureFlagModel";
import { FlagpilotEvaluationLog } from "../models/flagpilotEvaluationLogModel";
import { FlagpilotOrganization } from "../models/flagpilotOrganizationModel";
import { FlagpilotMembership } from "../models/flagpilotMembershipModel";
import { FlagpilotApiKey } from "../models/flagpilotApiKeyModel";
import { UserModel } from "../models/userModel";
import { apiKeyPrefix, hashApiKey } from "../services/flagpilotApiKeyService";

type ObjectId = mongoose.Types.ObjectId;

export interface TenancyMigrationReport {
  projects: number;
  orgsCreated: number;
  membershipsCreated: number;
  environmentsCreated: number;
  environmentsStamped: number;
  apiKeysMoved: number;
  flagsStamped: number;
  logsStamped: number;
  indexesDropped: string[];
}

const LEGACY_INDEXES: [mongoose.Model<any>, string][] = [
  [FlagpilotProject, "apiKey_1"],
  [FlagpilotEnvironment, "apiKey_1"],
  [FlagpilotEvaluationLog, "flag_1_userId_1_goalEvent_1"],
  [FlagpilotEvaluationLog, "flag_1_anonUserId_1_goalEvent_1"],
];

async function indexExists(model: mongoose.Model<any>, name: string): Promise<boolean> {
  try {
    const indexes = await model.collection.indexes();
    return indexes.some((index) => index.name === name);
  } catch {
    return false; // collection doesn't exist yet
  }
}

export async function migrateFlagpilotTenancy(
  { dryRun = false, log = console.log }: { dryRun?: boolean; log?: (msg: string) => void } = {}
): Promise<TenancyMigrationReport> {
  const report: TenancyMigrationReport = {
    projects: 0,
    orgsCreated: 0,
    membershipsCreated: 0,
    environmentsCreated: 0,
    environmentsStamped: 0,
    apiKeysMoved: 0,
    flagsStamped: 0,
    logsStamped: 0,
    indexesDropped: [],
  };
  const write = async (fn: () => Promise<unknown>) => {
    if (!dryRun) await fn();
  };

  // Raw collection reads: legacy documents carry fields the current schemas no longer declare
  const projects = await FlagpilotProject.collection.find({}).toArray();
  report.projects = projects.length;

  for (const project of projects) {
    const projectId = project._id as ObjectId;
    const orgId = project.orgId as ObjectId;
    if (!orgId) {
      log(`! project ${projectId} has no orgId; skipped`);
      continue;
    }

    // 1. Personal org + owner membership. Pre-tenancy orgIds are always user ids; an org that already
    // exists and isn't personal was created after tenancy and has real memberships, so it's left alone.
    const existingOrg = await FlagpilotOrganization.findById(orgId).select("isPersonal").lean();
    if (!existingOrg) {
      const owner = await UserModel.findById(orgId).select("name").lean();
      report.orgsCreated += 1;
      await write(() =>
        FlagpilotOrganization.create({
          _id: orgId,
          name: owner?.name ? `${owner.name}'s workspace` : "Personal workspace",
          isPersonal: true,
          isolationTier: "pool",
        })
      );
    }
    const isPersonalOrg = !existingOrg || existingOrg.isPersonal;
    if (isPersonalOrg && !(await FlagpilotMembership.exists({ orgId, userId: orgId }))) {
      report.membershipsCreated += 1;
      await write(() => FlagpilotMembership.create({ orgId, userId: orgId, role: "owner" }));
    }

    // 2. Environments: stamp legacy ones, make sure one is Production
    const environments = await FlagpilotEnvironment.collection.find({ project: projectId }).toArray();
    for (const env of environments) {
      if (!env.orgId) {
        report.environmentsStamped += 1;
        await write(() =>
          FlagpilotEnvironment.collection.updateOne(
            { _id: env._id },
            { $set: { orgId, isProduction: env.isProduction ?? /^prod/i.test(String(env.name)) } }
          )
        );
      }
    }
    let production =
      environments.find((env) => env.isProduction === true) ||
      environments.find((env) => /^prod/i.test(String(env.name)));
    if (production && production.isProduction !== true) {
      const productionId = production._id;
      await write(() =>
        FlagpilotEnvironment.collection.updateOne({ _id: productionId }, { $set: { isProduction: true } })
      );
    }
    if (!production) {
      const created = { _id: new mongoose.Types.ObjectId(), name: "Production", orgId, project: projectId, isProduction: true };
      report.environmentsCreated += 1;
      await write(() => FlagpilotEnvironment.create(created));
      production = created;
    }
    const productionId = production._id as ObjectId;

    // 3. Plaintext keys -> hashed key directory (the same key keeps working)
    const legacyKeys: { rawKey: string; environmentId: ObjectId; isProduction: boolean }[] = [];
    if (typeof project.apiKey === "string" && project.apiKey) {
      legacyKeys.push({ rawKey: project.apiKey, environmentId: productionId, isProduction: true });
    }
    for (const env of environments) {
      if (typeof env.apiKey === "string" && env.apiKey) {
        const isProduction = String(env._id) === String(productionId);
        legacyKeys.push({ rawKey: env.apiKey, environmentId: env._id as ObjectId, isProduction });
      }
    }
    for (const { rawKey, environmentId, isProduction } of legacyKeys) {
      const keyHash = hashApiKey(rawKey);
      if (await FlagpilotApiKey.exists({ keyHash })) continue;
      report.apiKeysMoved += 1;
      await write(() =>
        FlagpilotApiKey.create({
          keyHash,
          prefix: apiKeyPrefix(rawKey),
          orgId,
          projectId,
          environmentId,
          isProduction,
        })
      );
    }

    // 4. Stamp the tenant on flags and logs
    const unstampedFlags = await FlagpilotFeatureFlag.collection.countDocuments({
      project: projectId,
      orgId: { $exists: false },
    });
    report.flagsStamped += unstampedFlags;
    await write(() =>
      FlagpilotFeatureFlag.collection.updateMany({ project: projectId, orgId: { $exists: false } }, { $set: { orgId } })
    );

    const flagIds = (await FlagpilotFeatureFlag.collection.find({ project: projectId }, { projection: { _id: 1 } }).toArray()).map(
      (flag) => flag._id
    );
    const logFilter = { flag: { $in: flagIds }, environment: { $exists: false } };
    report.logsStamped += flagIds.length ? await FlagpilotEvaluationLog.collection.countDocuments(logFilter) : 0;
    if (flagIds.length) {
      await write(() =>
        FlagpilotEvaluationLog.collection.updateMany(logFilter, {
          $set: { orgId, project: projectId, environment: productionId },
        })
      );
    }

    // 5. Drop plaintext keys once they're in the directory
    await write(() => FlagpilotProject.collection.updateOne({ _id: projectId }, { $unset: { apiKey: "" } }));
    await write(() => FlagpilotEnvironment.collection.updateMany({ project: projectId }, { $unset: { apiKey: "" } }));
  }

  // Indexes: drop the legacy ones (the old unique log index would block per-environment assignments)
  for (const [model, name] of LEGACY_INDEXES) {
    if (await indexExists(model, name)) {
      report.indexesDropped.push(`${model.collection.collectionName}.${name}`);
      await write(() => model.collection.dropIndex(name));
    }
  }
  await write(async () => {
    for (const model of [
      FlagpilotProject,
      FlagpilotEnvironment,
      FlagpilotFeatureFlag,
      FlagpilotEvaluationLog,
      FlagpilotOrganization,
      FlagpilotMembership,
      FlagpilotApiKey,
    ]) {
      await (model as mongoose.Model<any>).createIndexes();
    }
  });

  log(`${dryRun ? "[dry run] would apply" : "applied"}: ${JSON.stringify(report, null, 2)}`);
  return report;
}

if (require.main === module) {
  dotenv.config();
  const dryRun = process.argv.includes("--dry-run");
  const uri = process.env.MONGODB_URI;
  if (!uri) {
    console.error("MONGODB_URI is not set");
    process.exit(1);
  }
  mongoose
    .connect(uri)
    .then(() => migrateFlagpilotTenancy({ dryRun }))
    .then(() => mongoose.disconnect())
    .then(() => process.exit(0))
    .catch(async (err) => {
      console.error("Flagpilot tenancy migration failed", err);
      await mongoose.disconnect().catch(() => undefined);
      process.exit(1);
    });
}
