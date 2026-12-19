/**
 * Multi-tenancy tests for FlagPilot: tenant-scope guard, orgs and roles, environment-scoped
 * hashed keys, data-plane routing (pool/bridge/silo), per-org quotas, auth errors and the
 * tenancy migration.
 */
import request from "supertest";
import mongoose from "mongoose";
import { app } from "../index";
import { generateToken } from "../utils";
import { UserModel } from "../models/userModel";
import { FlagpilotFeatureFlag as FlagModel } from "../models/flagpilotFeatureFlagModel";
import { FlagpilotEvaluationLog as EvaluationLogModel } from "../models/flagpilotEvaluationLogModel";
import { FlagpilotProject as ProjectModel } from "../models/flagpilotProjectModel";
import { FlagpilotOrganization } from "../models/flagpilotOrganizationModel";
import { FlagpilotApiKey } from "../models/flagpilotApiKeyModel";
import { TenantScopeError } from "../models/plugins/tenantScopePlugin";
import { runWithTenant } from "../services/flagpilotTenantContext";
import { closeDataPlaneConnections } from "../services/flagpilotDataPlane";
import * as cacheService from "../services/flagpilotCacheService";
import { migrateFlagpilotTenancy } from "../scripts/migrateFlagpilotTenancy";
import {
  closeFlagpilotTrackQueue,
  flagpilotTrackQueue,
  startFlagpilotTrackWorker,
  waitForFlagpilotTrackQueueIdle,
} from "../queues/flagpilotTrackQueue";
import { unscoped } from "./helpers/unscoped";

const Flags = unscoped(FlagModel);
const Logs = unscoped(EvaluationLogModel);
const Projects = unscoped(ProjectModel);

const BASE_URI = process.env.TEST_MONGODB_URI || process.env.MONGODB_URI || "mongodb://localhost:27017/flagpilot-test";
const DB_NAME = "flagpilot-tenancy-test";
const BRIDGE_DB_NAME = "flagpilot-tenancy-bridge-test";

function uriWithDb(uri: string, dbName: string): string {
  const url = new URL(uri);
  url.pathname = `/${dbName}`;
  return url.toString();
}

type TestUser = { _id: string; name: string; email: string; token: string };

describe("FlagPilot multi-tenancy", () => {
  let alice: TestUser;
  let bob: TestUser;
  let carol: TestUser;
  let consoleLogSpy: jest.SpyInstance;
  let consoleErrorSpy: jest.SpyInstance;

  const dashboard = (user: TestUser, orgId?: string) => {
    const withHeaders = (req: request.Test) => {
      req.set("Authorization", `Bearer ${user.token}`);
      if (orgId) req.set("x-flagpilot-org-id", orgId);
      return req;
    };
    return {
      get: (path: string) => withHeaders(request(app).get(`/api/flagpilot${path}`)),
      post: (path: string, body: object = {}) => withHeaders(request(app).post(`/api/flagpilot${path}`)).send(body),
      patch: (path: string, body: object = {}) => withHeaders(request(app).patch(`/api/flagpilot${path}`)).send(body),
      delete: (path: string) => withHeaders(request(app).delete(`/api/flagpilot${path}`)),
    };
  };

  const evaluate = (apiKey: string, body: Record<string, unknown>, headers: Record<string, string> = {}) => {
    let req = request(app).post("/api/flagpilot/v1/evaluate").set("x-api-key", apiKey);
    for (const [h, v] of Object.entries(headers)) req = req.set(h, v);
    return req.send(body);
  };

  const makeUser = async (name: string): Promise<TestUser> => {
    const doc = await UserModel.create({ name, email: `${name.toLowerCase()}@tenancy.test` });
    const user = { _id: String(doc._id), name: doc.name, email: doc.email };
    return { ...user, token: generateToken(user as any) };
  };

  const createFlag = async (user: TestUser, projectId: string, key: string, orgId?: string, extra: object = {}) => {
    const res = await dashboard(user, orgId).post("/flags", {
      projectId,
      key,
      variants: [
        { key: "control", value: "A" },
        { key: "variant_b", value: "B" },
      ],
      ...extra,
    });
    expect(res.status).toBe(201);
    return res.body._id as string;
  };

  const totalImpressions = async (flagId: string) =>
    (await Flags.findById(flagId).lean())!.variants.reduce((sum, v) => sum + v.impressions, 0);

  beforeAll(async () => {
    consoleLogSpy = jest.spyOn(console, "log").mockImplementation(() => undefined);
    consoleErrorSpy = jest.spyOn(console, "error").mockImplementation(() => undefined);

    if (mongoose.connection.readyState === 0) {
      await mongoose.connect(BASE_URI, { dbName: DB_NAME });
    }
    await mongoose.connection.db.dropDatabase();
    for (const model of Object.values(mongoose.models)) {
      await model.createIndexes();
    }

    alice = await makeUser("Alice");
    bob = await makeUser("Bob");
    carol = await makeUser("Carol");
    startFlagpilotTrackWorker();
  }, 30000);

  afterAll(async () => {
    await closeFlagpilotTrackQueue();
    await closeDataPlaneConnections();
    const bridge = mongoose.createConnection(uriWithDb(BASE_URI, BRIDGE_DB_NAME));
    await bridge.asPromise();
    await bridge.dropDatabase();
    await bridge.close();
    await mongoose.connection.db.dropDatabase();
    await mongoose.connection.close();
    consoleLogSpy.mockRestore();
    consoleErrorSpy.mockRestore();
  }, 30000);

  describe("Tenant-scope guard", () => {
    const orgA = new mongoose.Types.ObjectId().toString();
    const orgB = new mongoose.Types.ObjectId().toString();

    it("rejects queries on tenant-owned models that are not scoped by orgId", async () => {
      await expect(FlagModel.find({}).lean()).rejects.toBeInstanceOf(TenantScopeError);
      await expect(FlagModel.findById(new mongoose.Types.ObjectId())).rejects.toBeInstanceOf(TenantScopeError);
      await expect(EvaluationLogModel.countDocuments({ userId: "x" })).rejects.toBeInstanceOf(TenantScopeError);
      await expect(ProjectModel.updateOne({}, { $set: { name: "x" } })).rejects.toBeInstanceOf(TenantScopeError);
      await expect(ProjectModel.aggregate([{ $match: {} }])).rejects.toBeInstanceOf(TenantScopeError);
      await expect(FlagModel.find({ orgId: orgA }).lean()).resolves.toEqual([]);
    });

    it("rejects queries and writes for a different org than the current tenant", async () => {
      await runWithTenant({ orgId: orgA, source: "user" }, async () => {
        await expect(FlagModel.find({ orgId: orgB })).rejects.toBeInstanceOf(TenantScopeError);
        await expect(ProjectModel.create({ name: "wrong org", orgId: orgB })).rejects.toBeInstanceOf(TenantScopeError);
      });
    });

    it("fills orgId from the current tenant on save, and refuses to save without one", async () => {
      await expect(ProjectModel.create({ name: "no tenant" })).rejects.toBeInstanceOf(TenantScopeError);
      const project = await runWithTenant({ orgId: orgA, source: "user" }, () =>
        ProjectModel.create({ name: "tenant from context" })
      );
      expect(String(project.orgId)).toBe(orgA);
      await Projects.deleteOne({ _id: project._id });
    });
  });

  describe("Organizations and roles", () => {
    let acmeId: string;
    let acmeProjectId: string;
    let alicePersonalProjectId: string;

    it("gives every user a personal org they own", async () => {
      const res = await dashboard(alice).get("/orgs");
      expect(res.status).toBe(200);
      expect(res.body).toHaveLength(1);
      expect(res.body[0]).toMatchObject({ _id: alice._id, isPersonal: true, role: "owner" });
    });

    it("lets a user create a shared org and become its owner", async () => {
      const res = await dashboard(alice).post("/orgs", { name: "Acme" });
      expect(res.status).toBe(201);
      expect(res.body).toMatchObject({ name: "Acme", role: "owner", isPersonal: false });
      acmeId = res.body._id;

      const project = await dashboard(alice, acmeId).post("/projects", { name: "Acme Web" });
      expect(project.status).toBe(201);
      expect(project.body.orgId).toBe(acmeId);
      acmeProjectId = project.body._id;

      const personal = await dashboard(alice).post("/projects", { name: "Alice Side Project" });
      alicePersonalProjectId = personal.body._id;
    });

    it("keeps each org's projects separate", async () => {
      const acmeProjects = await dashboard(alice, acmeId).get("/projects");
      expect(acmeProjects.body.map((p: any) => p._id)).toEqual([acmeProjectId]);

      const personalProjects = await dashboard(alice).get("/projects");
      expect(personalProjects.body.map((p: any) => p._id)).toEqual([alicePersonalProjectId]);

      // Fetching a project through the wrong org looks like it doesn't exist
      expect((await dashboard(alice).get(`/projects/${acmeProjectId}`)).status).toBe(404);
      expect((await dashboard(alice, acmeId).get(`/projects/${alicePersonalProjectId}`)).status).toBe(404);
    });

    it("rejects the org header for non-members", async () => {
      const res = await dashboard(bob, acmeId).get("/projects");
      expect(res.status).toBe(403);
      expect((await dashboard(bob, "not-an-id").get("/projects")).status).toBe(400);
      expect((await dashboard(bob).get(`/orgs/${acmeId}/members`)).status).toBe(404);
    });

    it("lets admins invite existing users by email", async () => {
      const res = await dashboard(alice).post(`/orgs/${acmeId}/members`, { email: bob.email });
      expect(res.status).toBe(201);
      expect(res.body).toMatchObject({ userId: bob._id, role: "member", email: bob.email });

      expect((await dashboard(alice).post(`/orgs/${acmeId}/members`, { email: bob.email })).status).toBe(409);
      expect((await dashboard(alice).post(`/orgs/${acmeId}/members`, { email: "nobody@tenancy.test" })).status).toBe(404);

      const bobOrgs = await dashboard(bob).get("/orgs");
      expect(bobOrgs.body.find((o: any) => o._id === acmeId)).toMatchObject({ role: "member" });

      const members = await dashboard(bob).get(`/orgs/${acmeId}/members`);
      expect(members.status).toBe(200);
      expect(members.body.map((m: any) => m.email).sort()).toEqual([alice.email, bob.email].sort());
    });

    it("lets members work with flags but not manage keys or members", async () => {
      const bobInAcme = dashboard(bob, acmeId);
      expect((await bobInAcme.get("/projects")).body).toHaveLength(1);
      await createFlag(bob, acmeProjectId, "member_created_flag", acmeId);

      expect((await bobInAcme.post("/environments", { projectId: acmeProjectId, name: "Staging" })).status).toBe(403);
      expect((await dashboard(bob).post(`/orgs/${acmeId}/members`, { email: carol.email })).status).toBe(403);
    });

    it("enforces owner-only role changes and keeps at least one owner", async () => {
      // Make Carol an admin
      await dashboard(alice).post(`/orgs/${acmeId}/members`, { email: carol.email, role: "admin" }).expect(201);

      // Admins can't grant ownership, and nobody changes their own role
      expect((await dashboard(carol).patch(`/orgs/${acmeId}/members/${bob._id}`, { role: "owner" })).status).toBe(403);
      expect((await dashboard(alice).patch(`/orgs/${acmeId}/members/${alice._id}`, { role: "member" })).status).toBe(400);

      // Admins can promote members to admin
      const promoted = await dashboard(carol).patch(`/orgs/${acmeId}/members/${bob._id}`, { role: "admin" });
      expect(promoted.status).toBe(200);
      expect(promoted.body.role).toBe("admin");

      // The last owner can't leave or be removed
      expect((await dashboard(alice).delete(`/orgs/${acmeId}/members/${alice._id}`)).status).toBe(409);
      expect((await dashboard(carol).delete(`/orgs/${acmeId}/members/${alice._id}`)).status).toBe(403);

      // With a second owner, the first can leave
      await dashboard(alice).patch(`/orgs/${acmeId}/members/${carol._id}`, { role: "owner" }).expect(200);
      expect((await dashboard(alice).delete(`/orgs/${acmeId}/members/${alice._id}`)).status).toBe(200);
      expect((await dashboard(alice, acmeId).get("/projects")).status).toBe(403);
    });
  });

  describe("Environments and API keys", () => {
    let projectId: string;
    let prodKey: string;
    let prodEnvId: string;
    let stagingKey: string;
    let stagingEnvId: string;
    let flagId: string;

    beforeAll(async () => {
      const res = await dashboard(bob).post("/projects", { name: "Bob Shop" });
      projectId = res.body._id;
      prodKey = res.body.apiKey;
      prodEnvId = res.body.environment._id;
      flagId = await createFlag(bob, projectId, "checkout_button", undefined, {
        goalSettings: [{ eventName: "purchase", type: "repeatable" }],
      });
    });

    it("issues a production key once and stores only its hash", async () => {
      expect(prodKey).toMatch(/^fp_live_[0-9a-f]{32}$/);

      const stored = await FlagpilotApiKey.findOne({ environmentId: prodEnvId }).lean();
      expect(stored!.keyHash).toBe(cacheService.hashApiKey(prodKey));
      expect(stored!.prefix).toBe(prodKey.slice(0, 14));
      expect(JSON.stringify(stored)).not.toContain(prodKey);

      const project = await Projects.findById(projectId).lean();
      expect(project).not.toHaveProperty("apiKey");
      expect((await dashboard(bob).get("/projects")).text).not.toContain(prodKey);
    });

    it("lists environments with key prefixes only", async () => {
      const res = await dashboard(bob).get(`/projects/${projectId}/environments`);
      expect(res.status).toBe(200);
      expect(res.body).toHaveLength(1);
      expect(res.body[0]).toMatchObject({ name: "Production", isProduction: true, keyPrefix: prodKey.slice(0, 14) });
      expect(res.text).not.toContain(prodKey);
      expect((await dashboard(alice).get(`/projects/${projectId}/environments`)).status).toBe(404);
    });

    it("creates environments with their own non-production key", async () => {
      const res = await dashboard(bob).post("/environments", { projectId, name: "Staging" });
      expect(res.status).toBe(201);
      expect(res.body.isProduction).toBe(false);
      expect(res.body.apiKey).toMatch(/^fp_test_[0-9a-f]{32}$/);
      stagingKey = res.body.apiKey;
      stagingEnvId = res.body._id;

      expect((await dashboard(bob).post("/environments", { projectId, name: "Staging" })).status).toBe(400);
      expect((await dashboard(alice).post("/environments", { projectId, name: "Evil" })).status).toBe(404);
    });

    it("keeps sticky assignments per environment and only counts production impressions", async () => {
      const before = await totalImpressions(flagId);

      await evaluate(stagingKey, { flagKey: "checkout_button", goalEvent: "purchase", userId: "shopper_1" }).expect(200);
      expect(await totalImpressions(flagId)).toBe(before);

      await evaluate(prodKey, { flagKey: "checkout_button", goalEvent: "purchase", userId: "shopper_1" }).expect(200);
      expect(await totalImpressions(flagId)).toBe(before + 1);

      const logs = await Logs.find({ flag: flagId, userId: "shopper_1" }).lean();
      expect(logs.map((l) => String(l.environment)).sort()).toEqual([prodEnvId, stagingEnvId].sort());
      expect(logs.every((l) => String(l.orgId) === bob._id && String(l.project) === projectId)).toBe(true);
    });

    it("marks non-production conversions without moving experiment stats", async () => {
      const conversions = async () =>
        (await Flags.findById(flagId).lean())!.variants.reduce((sum, v) => sum + v.conversions, 0);
      const before = await conversions();

      await request(app)
        .post("/api/flagpilot/v1/track")
        .set("x-api-key", stagingKey)
        .send({ eventName: "purchase", userId: "shopper_1" })
        .expect(200);
      await waitForFlagpilotTrackQueueIdle();
      expect(await conversions()).toBe(before);
      expect((await Logs.findOne({ flag: flagId, userId: "shopper_1", environment: stagingEnvId }).lean())!.converted).toBe(true);

      await request(app)
        .post("/api/flagpilot/v1/track")
        .set("x-api-key", prodKey)
        .send({ eventName: "purchase", userId: "shopper_1" })
        .expect(200);
      await waitForFlagpilotTrackQueueIdle();
      expect(await conversions()).toBe(before + 1);
    });

    it("rejects a rotated key immediately, even when it was cached", async () => {
      // Warm the L1 and Redis caches with the old key
      await evaluate(stagingKey, { flagKey: "checkout_button", goalEvent: "purchase" }).expect(200);

      const res = await dashboard(bob).post(`/environments/${stagingEnvId}/rotate-key`);
      expect(res.status).toBe(200);
      expect(res.body.apiKey).toMatch(/^fp_test_/);
      expect(res.body.apiKey).not.toBe(stagingKey);

      expect((await evaluate(stagingKey, { flagKey: "checkout_button", goalEvent: "purchase" })).status).toBe(401);
      expect((await evaluate(res.body.apiKey, { flagKey: "checkout_button", goalEvent: "purchase" })).status).toBe(200);
      stagingKey = res.body.apiKey;
    });

    it("evicts a key from other instances' memory when the invalidation is broadcast", () => {
      const keyHash = "a".repeat(64);
      const cacheKey = cacheService.buildApiKeyCacheKey(keyHash);
      cacheService.localApiKeyCache.set(cacheKey, {
        value: { orgId: bob._id, projectId, environmentId: stagingEnvId, isProduction: false },
        expiresAt: Date.now() + 60000,
      });
      cacheService.handleInvalidationMessage(JSON.stringify({ type: "apiKey", keyHash, sourcePid: 99999 }));
      expect(cacheService.localApiKeyCache.has(cacheKey)).toBe(false);
    });

    it("deletes environments and their keys, but never the last one", async () => {
      expect((await dashboard(bob).delete(`/environments/${stagingEnvId}`)).status).toBe(200);
      expect((await evaluate(stagingKey, { flagKey: "checkout_button", goalEvent: "purchase" })).status).toBe(401);
      expect((await dashboard(bob).delete(`/environments/${prodEnvId}`)).status).toBe(409);
    });
  });

  describe("Data-plane routing", () => {
    it("stores a bridge-tier org's data in its dedicated database", async () => {
      process.env.FLAGPILOT_DB_TENANCYBRIDGE = uriWithDb(BASE_URI, BRIDGE_DB_NAME);
      const org = await dashboard(carol).post("/orgs", { name: "Enterprise Co" });
      const orgId = org.body._id;
      await FlagpilotOrganization.updateOne({ _id: orgId }, { isolationTier: "bridge", dataPlane: "tenancybridge" });
      await cacheService.invalidateOrgCache(orgId);

      const project = await dashboard(carol, orgId).post("/projects", { name: "Enterprise App" });
      expect(project.status).toBe(201);
      await createFlag(carol, project.body._id, "bridge_flag", orgId);

      // Nothing in the shared pool...
      expect(await Projects.findById(project.body._id).lean()).toBeNull();
      expect(await Flags.findOne({ orgId }).lean()).toBeNull();

      // ...everything in the bridge database
      const bridge = mongoose.createConnection(uriWithDb(BASE_URI, BRIDGE_DB_NAME));
      await bridge.asPromise();
      try {
        expect(await bridge.collection("flagpilotprojects").countDocuments({ _id: new mongoose.Types.ObjectId(project.body._id) })).toBe(1);
        expect(await bridge.collection("flagpilotfeatureflags").countDocuments({ key: "bridge_flag" })).toBe(1);
      } finally {
        await bridge.close();
      }

      // The SDK key still resolves through the shared key directory and reaches the bridge data
      const res = await evaluate(project.body.apiKey, { flagKey: "bridge_flag", goalEvent: "signup", userId: "bridge_user" });
      expect(res.status).toBe(200);
      expect(["control", "variant_b"]).toContain(res.body.variant);
    });

    it("refuses to serve a silo-tier org from the shared deployment", async () => {
      const org = await dashboard(carol).post("/orgs", { name: "Silo Corp" });
      await FlagpilotOrganization.updateOne({ _id: org.body._id }, { isolationTier: "silo" });
      await cacheService.invalidateOrgCache(org.body._id);

      const res = await dashboard(carol, org.body._id).get("/projects");
      expect(res.status).toBe(421);
    });
  });

  describe("Per-org quotas", () => {
    it("rate-limits /v1 traffic per org using the org's own quota", async () => {
      const org = await dashboard(carol).post("/orgs", { name: "Quota Co" });
      const orgId = org.body._id;
      const project = await dashboard(carol, orgId).post("/projects", { name: "Quota App" });
      await FlagpilotOrganization.updateOne({ _id: orgId }, { rateLimitPerMinute: 2 });
      await cacheService.invalidateOrgCache(orgId);

      const statuses: number[] = [];
      for (let i = 0; i < 3; i++) {
        statuses.push((await evaluate(project.body.apiKey, { flagKey: "missing", goalEvent: "signup" })).status);
      }
      expect(statuses).toEqual([404, 404, 429]);
    });
  });

  describe("Authentication errors", () => {
    it("returns 401 for invalid, expired or non-Bearer tokens", async () => {
      expect((await request(app).get("/api/flagpilot/projects")).status).toBe(401);
      expect((await request(app).get("/api/flagpilot/projects").set("Authorization", "Bearer not.a.jwt")).status).toBe(401);
      expect((await request(app).get("/api/flagpilot/projects").set("Authorization", alice.token)).status).toBe(401);
    });
  });

  describe("Legacy track jobs", () => {
    it("processes jobs enqueued before multi-tenancy (no orgId) as the project's tenant", async () => {
      const res = await dashboard(alice).post("/projects", { name: "Legacy Queue App" });
      const flagId = await createFlag(alice, res.body._id, "legacy_job_flag");
      await evaluate(res.body.apiKey, { flagKey: "legacy_job_flag", goalEvent: "signup", userId: "legacy_user" }).expect(200);

      await flagpilotTrackQueue.add("track", {
        projectId: res.body._id,
        eventName: "signup",
        userIdsToMatch: ["legacy_user"],
      });
      await waitForFlagpilotTrackQueueIdle();

      const flag = await Flags.findById(flagId).lean();
      expect(flag!.variants.reduce((sum, v) => sum + v.conversions, 0)).toBe(1);
    });
  });

  describe("Tenancy migration", () => {
    const legacyOwnerId = new mongoose.Types.ObjectId();
    const legacyProjectId = new mongoose.Types.ObjectId();
    const legacyFlagId = new mongoose.Types.ObjectId();
    // Random per run: Redis outlives the test database, so a fixed key would hit last run's cache entry
    const legacyKey = `fp_proj_${new mongoose.Types.ObjectId().toHexString()}`;

    beforeAll(async () => {
      // Pre-tenancy documents, written raw: plaintext key, no orgId on flags, no environment on logs
      await UserModel.create({ _id: legacyOwnerId, name: "Legacy Larry", email: "larry@tenancy.test" });
      await ProjectModel.collection.insertOne({
        _id: legacyProjectId,
        name: "Legacy Project",
        orgId: legacyOwnerId,
        apiKey: legacyKey,
        createdAt: new Date(),
      });
      await FlagModel.collection.insertOne({
        _id: legacyFlagId,
        project: legacyProjectId,
        key: "legacy_flag",
        status: "active",
        trackedGoals: ["signup"],
        goalSettings: [],
        targetingRules: [],
        minImpressionsBeforeOptimization: 100,
        minConversionsBeforeOptimization: 10,
        minRuntimeDaysBeforeOptimization: 0,
        maxRepeatableConversionsPerUserPerHour: 10,
        variants: [
          { key: "control", value: "A", impressions: 1, conversions: 0, currentWeight: 0.5 },
          { key: "variant_b", value: "B", impressions: 0, conversions: 0, currentWeight: 0.5 },
        ],
        createdAt: new Date(),
      });
      await EvaluationLogModel.collection.insertOne({
        flag: legacyFlagId,
        userId: "legacy_sticky_user",
        variantKey: "variant_b",
        goalEvent: "signup",
        attributes: {},
        converted: false,
        timestamp: new Date(),
      });
      // The legacy log index the migration must drop. In production it is unique; here it can't be,
      // because earlier tests already stored one assignment per environment for the same user.
      await EvaluationLogModel.collection.createIndex(
        { flag: 1, userId: 1, goalEvent: 1 },
        { name: "flag_1_userId_1_goalEvent_1" }
      );
    });

    it("reports changes without writing on a dry run", async () => {
      const report = await migrateFlagpilotTenancy({ dryRun: true, log: () => undefined });
      expect(report).toMatchObject({ orgsCreated: 1, apiKeysMoved: 1, flagsStamped: 1, logsStamped: 1 });
      expect((await ProjectModel.collection.findOne({ _id: legacyProjectId }))!.apiKey).toBe(legacyKey);
    });

    it("migrates legacy data so the old key keeps working with its sticky assignments", async () => {
      const report = await migrateFlagpilotTenancy({ log: () => undefined });
      expect(report).toMatchObject({
        orgsCreated: 1,
        membershipsCreated: 1,
        environmentsCreated: 1,
        apiKeysMoved: 1,
        flagsStamped: 1,
        logsStamped: 1,
      });
      expect(report.indexesDropped).toContain("flagpilotevaluationlogs.flag_1_userId_1_goalEvent_1");

      const project = await ProjectModel.collection.findOne({ _id: legacyProjectId });
      expect(project).not.toHaveProperty("apiKey");
      expect(String((await Flags.findById(legacyFlagId).lean())!.orgId)).toBe(String(legacyOwnerId));

      const res = await evaluate(legacyKey, { flagKey: "legacy_flag", goalEvent: "signup", userId: "legacy_sticky_user" });
      expect(res.status).toBe(200);
      expect(res.body.variant).toBe("variant_b");

      // The legacy owner now sees the project in their personal org
      const owner = { _id: String(legacyOwnerId), name: "Legacy Larry", email: "larry@tenancy.test" };
      const ownerToken = generateToken(owner as any);
      const projects = await request(app).get("/api/flagpilot/projects").set("Authorization", `Bearer ${ownerToken}`);
      expect(projects.body.map((p: any) => p._id)).toContain(String(legacyProjectId));
    });

    it("is idempotent", async () => {
      const report = await migrateFlagpilotTenancy({ log: () => undefined });
      expect(report).toMatchObject({
        orgsCreated: 0,
        membershipsCreated: 0,
        environmentsCreated: 0,
        environmentsStamped: 0,
        apiKeysMoved: 0,
        flagsStamped: 0,
        logsStamped: 0,
        indexesDropped: [],
      });
    });
  });
});
