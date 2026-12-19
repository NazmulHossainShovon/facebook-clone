import request from "supertest";
import mongoose from "mongoose";
import { app } from "../index";
import { generateToken } from "../utils";
import { FlagpilotFeatureFlag as FlagModel } from "../models/flagpilotFeatureFlagModel";
import { FlagpilotEvaluationLog as EvaluationLogModel } from "../models/flagpilotEvaluationLogModel";
import { poolModels } from "../services/flagpilotDataPlane";
import { unscoped } from "./helpers/unscoped";
import * as trackService from "../services/flagpilotTrackService";
import { recalculateFlagWeights } from "../services/flagpilotTrackService";
import {
  startFlagpilotTrackWorker,
  waitForFlagpilotTrackQueueIdle,
  closeFlagpilotTrackQueue,
  flagpilotTrackQueue,
} from "../queues/flagpilotTrackQueue";

// Direct database access from tests (to seed or inspect state) bypasses the tenant-scope guard
const FlagpilotFeatureFlag = unscoped(FlagModel);
const FlagpilotEvaluationLog = unscoped(EvaluationLogModel);

describe("Flagpilot API Endpoints Integration Tests", () => {
  // Suppress console.log output during test execution to keep output clean
  let consoleLogSpy: jest.SpyInstance;
  let consoleErrorSpy: jest.SpyInstance;

  // Mock users
  const userA = {
    _id: new mongoose.Types.ObjectId().toString(),
    name: "User Alice",
    email: "alice@example.com",
    isAdmin: false,
  };

  const userB = {
    _id: new mongoose.Types.ObjectId().toString(),
    name: "User Bob",
    email: "bob@example.com",
    isAdmin: false,
  };

  const tokenA = generateToken(userA as any);
  const tokenB = generateToken(userB as any);

  let projectIdAlice: string;
  let flagIdAlice: string;
  let apiKeyAlice: string;
  let envIdAlice: string;

  beforeAll(async () => {
    consoleLogSpy = jest.spyOn(console, "log").mockImplementation(() => {});
    consoleErrorSpy = jest.spyOn(console, "error").mockImplementation(() => {});

    // Construct isolated Test DB URI
    const baseUri = process.env.TEST_MONGODB_URI || process.env.MONGODB_URI || "mongodb://localhost:27017/flagpilot-test";
    const testUri = baseUri.includes("-test") ? baseUri : `${baseUri}-test`;

    // Ensure isolated test connection is ready
    if (mongoose.connection.readyState === 0) {
      await mongoose.connect(testUri);
    }

    // Clean/drop the entire test database completely before running any test
    if (mongoose.connection.db) {
      await mongoose.connection.db.dropDatabase();
    }
    // Recreate the unique indexes the tenancy rules rely on (dropDatabase removed them)
    for (const model of Object.values(mongoose.models)) {
      await model.createIndexes();
    }

    startFlagpilotTrackWorker();
  }, 30000);

  afterAll(async () => {
    await closeFlagpilotTrackQueue();

    // Clean/drop the entire test database completely after testing
    if (mongoose.connection.readyState !== 0 && mongoose.connection.db) {
      await mongoose.connection.db.dropDatabase();
    }

    consoleLogSpy.mockRestore();
    consoleErrorSpy.mockRestore();

    // Close mongoose connection safely so Jest exits cleanly
    await mongoose.connection.close();
  }, 30000);

  describe("Project Management & Isolation", () => {
    it("should allow Alice to create a project, setting her orgId and generating an apiKey", async () => {
      const res = await request(app)
        .post("/api/flagpilot/projects")
        .set("Authorization", `Bearer ${tokenA}`)
        .send({ name: "Alice Marketing UI" });

      expect(res.status).toBe(201);
      expect(res.body).toHaveProperty("_id");
      expect(res.body.name).toBe("Alice Marketing UI");
      expect(res.body.orgId).toBe(userA._id);
      expect(res.body).toHaveProperty("apiKey");

      projectIdAlice = res.body._id;
      apiKeyAlice = res.body.apiKey;
      envIdAlice = res.body.environment._id;
    });

    it("should return only Alice's projects when Alice queries projects", async () => {
      // First let Bob create a project
      await request(app)
        .post("/api/flagpilot/projects")
        .set("Authorization", `Bearer ${tokenB}`)
        .send({ name: "Bob Analytics Server" });

      const res = await request(app)
        .get("/api/flagpilot/projects")
        .set("Authorization", `Bearer ${tokenA}`);

      expect(res.status).toBe(200);
      expect(Array.isArray(res.body)).toBe(true);
      expect(res.body.length).toBe(1);
      expect(res.body[0]._id).toBe(projectIdAlice);
      expect(res.body[0].name).toBe("Alice Marketing UI");
    });

    it("should prevent Bob from accessing Alice's project", async () => {
      const res = await request(app)
        .get(`/api/flagpilot/projects/${projectIdAlice}`)
        .set("Authorization", `Bearer ${tokenB}`);

      expect(res.status).toBe(404); // Returns 404/not found for isolation
    });

    it("should allow Alice to fetch her own project by ID", async () => {
      const res = await request(app)
        .get(`/api/flagpilot/projects/${projectIdAlice}`)
        .set("Authorization", `Bearer ${tokenA}`);

      expect(res.status).toBe(200);
      expect(res.body._id).toBe(projectIdAlice);
      expect(res.body.name).toBe("Alice Marketing UI");
    });
  });

  describe("Flag Management & Security Checks", () => {
    it("should prevent Bob from creating a flag under Alice's project", async () => {
      const res = await request(app)
        .post("/api/flagpilot/flags")
        .set("Authorization", `Bearer ${tokenB}`)
        .send({
          projectId: projectIdAlice,
          key: "promo_banner_test",
          minImpressionsBeforeOptimization: 10,
          variants: [
            { key: "control", value: { title: "Standard Banner", color: "gray" } },
            { key: "variant_b", value: { title: "Special Discount", color: "blue" } },
          ],
        });

      // Another tenant's project is indistinguishable from a missing one
      expect(res.status).toBe(404);
      expect(res.body.error).toContain("not found");
    });

    it("should allow Alice to create a flag with valid variants under her project", async () => {
      const res = await request(app)
        .post("/api/flagpilot/flags")
        .set("Authorization", `Bearer ${tokenA}`)
        .send({
          projectId: projectIdAlice,
          key: "promo_banner_test",
          minImpressionsBeforeOptimization: 2, // Low threshold for easy testing
          minConversionsBeforeOptimization: 2, // Low threshold for easy testing
          variants: [
            { key: "control", value: { title: "Standard Banner", color: "gray" } },
            { key: "variant_b", value: { title: "Special Discount", color: "blue" } },
          ],
        });

      expect(res.status).toBe(201);
      expect(res.body).toHaveProperty("_id");
      expect(res.body.key).toBe("promo_banner_test");
      expect(res.body.minImpressionsBeforeOptimization).toBe(2);
      expect(res.body.variants.length).toBe(2);

      flagIdAlice = res.body._id;
    });

    it("should allow Alice to list her project's flags, but reject Bob", async () => {
      // Alice request
      const resAlice = await request(app)
        .get(`/api/flagpilot/flags?projectId=${projectIdAlice}`)
        .set("Authorization", `Bearer ${tokenA}`);

      expect(resAlice.status).toBe(200);
      expect(resAlice.body.length).toBe(1);
      expect(resAlice.body[0]._id).toBe(flagIdAlice);

      // Bob request
      const resBob = await request(app)
        .get(`/api/flagpilot/flags?projectId=${projectIdAlice}`)
        .set("Authorization", `Bearer ${tokenB}`);

      expect(resBob.status).toBe(404);
    });
  });

  describe("Public Evaluation & Conversion Tracking Loop (MAB)", () => {
    const anonUserA = "anon_user_alpha_test";
    const anonUserB = "anon_user_beta_test";

    it("should evaluate flag correctly for anonymous visitor sessions without needing auth headers", async () => {
      const res = await request(app)
        .post("/api/flagpilot/v1/evaluate")
        .set("x-api-key", apiKeyAlice)
        .set("x-anon-user-id", anonUserA)
        .send({
          flagKey: "promo_banner_test",
          goalEvent: "banner_clicked",
        });

      expect(res.status).toBe(200);
      expect(res.body).toHaveProperty("variant");
      expect(res.body).toHaveProperty("value");
      expect(res.body.anonUserId).toBe(anonUserA);

      // Verify a sticky log was successfully created in the db
      const log = await FlagpilotEvaluationLog.findOne({
        flag: flagIdAlice,
        userId: anonUserA,
        goalEvent: "banner_clicked",
      });
      expect(log).not.toBeNull();
      expect(log?.variantKey).toBe(res.body.variant);
    });

    it("should serve the exact same sticky variant on subsequent evaluations for the same user", async () => {
      // Fetch 1st time (already completed in test above)
      const initialLog = await FlagpilotEvaluationLog.findOne({ flag: flagIdAlice, userId: anonUserA });
      const expectedVariant = initialLog?.variantKey;

      // Fetch 2nd time
      const res = await request(app)
        .post("/api/flagpilot/v1/evaluate")
        .set("x-api-key", apiKeyAlice)
        .set("x-anon-user-id", anonUserA)
        .send({
          flagKey: "promo_banner_test",
          goalEvent: "banner_clicked",
        });

      expect(res.status).toBe(200);
      expect(res.body.variant).toBe(expectedVariant);
    });

    it("should dynamically optimize traffic splits (Thompson Sampling) once threshold is met on conversions", async () => {
      // 1. Evaluate anonUserB to create an unconverted log in the database
      const resEvalB = await request(app)
        .post("/api/flagpilot/v1/evaluate")
        .set("x-api-key", apiKeyAlice)
        .set("x-anon-user-id", anonUserB)
        .send({
          flagKey: "promo_banner_test",
          goalEvent: "banner_clicked",
        });

      const assignedVariantB = resEvalB.body.variant;

      // 2. Manually set impressions and conversions to guarantee statistical significance
      await FlagpilotFeatureFlag.updateOne(
        { _id: flagIdAlice },
        {
          $set: {
            "variants.0.impressions": 5,
            "variants.0.conversions": 0,
            "variants.1.impressions": 5,
            "variants.1.conversions": 5,
          },
        }
      );

      // 3. Track conversion for anonUserB (which meets/exceeds the threshold and triggers recalculation!)
      const resTrack = await request(app)
        .post("/api/flagpilot/v1/track")
        .set("x-api-key", apiKeyAlice)
        .set("x-anon-user-id", anonUserB)
        .send({
          eventName: "banner_clicked",
        });

      expect(resTrack.status).toBe(200);
      expect(resTrack.body.status).toBe("queued");

      // Small tick delay to let background async promises finish updating DB weights
      await waitForFlagpilotTrackQueueIdle();

      // 4. Verify flag has non-equal weights now (it self-optimized!)
      const updatedFlag = await FlagpilotFeatureFlag.findById(flagIdAlice);
      expect(updatedFlag).not.toBeNull();

      const variantWinner = updatedFlag?.variants.find((v) => v.key === "variant_b");
      const variantLoser = updatedFlag?.variants.find((v) => v.key === "control");

      // The winner must have conversions and its weight should be much higher than the loser's weight
      expect(variantWinner?.currentWeight).toBeGreaterThan(variantLoser?.currentWeight || 0);
    });

    it("should prevent early winner bias by keeping traffic split even when conversions threshold is not yet met", async () => {
      // Create a test flag with minImpressions = 5, but minConversions = 10
      const resFlag = await request(app)
        .post("/api/flagpilot/flags")
        .set("Authorization", `Bearer ${tokenA}`)
        .send({
          projectId: projectIdAlice,
          key: "anti_early_bias_test",
          minImpressionsBeforeOptimization: 5,
          minConversionsBeforeOptimization: 10,
          variants: [
            { key: "control", value: "A" },
            { key: "variant_b", value: "B" },
          ],
        });

      expect(resFlag.status).toBe(201);
      const testFlagId = resFlag.body._id;

      // Evaluate for 6 users so impressions threshold (5) is met
      for (let i = 0; i < 6; i++) {
        await request(app)
          .post("/api/flagpilot/v1/evaluate")
          .set("x-api-key", apiKeyAlice)
          .set("x-anon-user-id", `anon_user_bias_${i}`)
          .send({
            flagKey: "anti_early_bias_test",
            goalEvent: "bias_event",
          });
      }

      // Convert only 1 user (1 conversion < 10 threshold)
      await request(app)
        .post("/api/flagpilot/v1/track")
        .set("x-api-key", apiKeyAlice)
        .set("x-anon-user-id", "anon_user_bias_0")
        .send({
          eventName: "bias_event",
        });

      await waitForFlagpilotTrackQueueIdle();

      // Verify weights remained evenly balanced (50/50) because conversions threshold was NOT reached!
      const flagCheck = await FlagpilotFeatureFlag.findById(testFlagId);
      expect(flagCheck?.variants[0].currentWeight).toBe(0.5);
      expect(flagCheck?.variants[1].currentWeight).toBe(0.5);
    });

    it("should prevent day-of-week seasonality bias by keeping traffic split even when minRuntimeDays has not elapsed", async () => {
      // Create flag with minRuntimeDays = 7 (requires 7 full days to cover weekly business cycle)
      const resFlag = await request(app)
        .post("/api/flagpilot/flags")
        .set("Authorization", `Bearer ${tokenA}`)
        .send({
          projectId: projectIdAlice,
          key: "seasonality_guard_test",
          minImpressionsBeforeOptimization: 2,
          minConversionsBeforeOptimization: 2,
          minRuntimeDaysBeforeOptimization: 7,
          variants: [
            { key: "control", value: "A" },
            { key: "variant_b", value: "B" },
          ],
        });

      expect(resFlag.status).toBe(201);
      const testFlagId = resFlag.body._id;

      // Evaluate and convert users so impressions and conversions threshold are both met
      for (let i = 0; i < 4; i++) {
        await request(app)
          .post("/api/flagpilot/v1/evaluate")
          .set("x-api-key", apiKeyAlice)
          .set("x-anon-user-id", `anon_season_${i}`)
          .send({
            flagKey: "seasonality_guard_test",
            goalEvent: "season_event",
          });
      }

      // Convert 2 users
      for (let i = 0; i < 2; i++) {
        await request(app)
          .post("/api/flagpilot/v1/track")
          .set("x-api-key", apiKeyAlice)
          .set("x-anon-user-id", `anon_season_${i}`)
          .send({ eventName: "season_event" });
      }

      await waitForFlagpilotTrackQueueIdle();

      // Despite meeting impressions and conversions, weights should NOT have shifted because 7 days have NOT passed!
      const flagCheck = await FlagpilotFeatureFlag.findById(testFlagId);
      expect(flagCheck?.variants[0].currentWeight).toBe(0.5);
      expect(flagCheck?.variants[1].currentWeight).toBe(0.5);
    });
  });

  describe("Variant Immutability & Safety Rules (No Variant Jumping)", () => {
    it("should preserve variant historical stats and weights on normal update", async () => {
      // Fetch initial details of our flag
      const flagBefore = await FlagpilotFeatureFlag.findById(flagIdAlice);
      expect(flagBefore).not.toBeNull();

      // Alice updates the flag's description, keeping the variants same.
      // We set minImpressionsBeforeOptimization to 1000 so it doesn't trigger recalculation of weights.
      const res = await request(app)
        .put(`/api/flagpilot/flags/${flagIdAlice}`)
        .set("Authorization", `Bearer ${tokenA}`)
        .send({
          description: "New updated banner experiment description",
          minImpressionsBeforeOptimization: 1000,
          variants: [
            { key: "control", value: { title: "Standard Banner", color: "gray" } },
            { key: "variant_b", value: { title: "Special Discount", color: "blue" } },
          ],
        });

      expect(res.status).toBe(200);
      expect(res.body.description).toBe("New updated banner experiment description");

      // Verify stats and weights are fully preserved and NOT reset to 0 or 0.5
      const flagAfter = await FlagpilotFeatureFlag.findById(flagIdAlice);
      expect(flagAfter?.variants[0].impressions).toBe(flagBefore?.variants[0].impressions);
      expect(flagAfter?.variants[0].currentWeight).toBe(flagBefore?.variants[0].currentWeight);
      expect(flagAfter?.variants[1].conversions).toBe(flagBefore?.variants[1].conversions);
    });

    it("should prevent Alice from deleting an existing variant that has impressions", async () => {
      // Guarantee both variants have impressions in the DB
      await FlagpilotFeatureFlag.updateOne(
        { _id: flagIdAlice },
        {
          $set: {
            "variants.0.impressions": 1,
            "variants.1.impressions": 1,
          },
        }
      );

      // Try to save by deleting variant_b and adding variant_c
      const res = await request(app)
        .put(`/api/flagpilot/flags/${flagIdAlice}`)
        .set("Authorization", `Bearer ${tokenA}`)
        .send({
          variants: [
            { key: "control", value: { title: "Standard Banner", color: "gray" } },
            { key: "variant_c", value: { title: "New Dynamic Option", color: "green" } },
          ],
        });

      expect(res.status).toBe(400);
      expect(res.body.error).toContain("Cannot delete variant 'variant_b'");
    });

    it("should allow Alice to modify the value of an existing variant (e.g. for typo fixes) while preserving statistics", async () => {
      // Guarantee variant_b has impressions and conversions in the DB
      await FlagpilotFeatureFlag.updateOne(
        { _id: flagIdAlice },
        {
          $set: {
            "variants.0.impressions": 1,
            "variants.1.impressions": 5,
            "variants.1.conversions": 3,
          },
        }
      );

      // Try to correct the value of variant_b (e.g. fixing typo/wording)
      const res = await request(app)
        .put(`/api/flagpilot/flags/${flagIdAlice}`)
        .set("Authorization", `Bearer ${tokenA}`)
        .send({
          variants: [
            { key: "control", value: { title: "Standard Banner", color: "gray" } },
            { key: "variant_b", value: { title: "Special Premium Discount!", color: "blue" } },
          ],
        });

      expect(res.status).toBe(200);
      expect(res.body.variants[1].value.title).toBe("Special Premium Discount!");

      // Verify that its impressions, conversions and weights are completely preserved and NOT reset
      expect(res.body.variants[1].impressions).toBe(5);
      expect(res.body.variants[1].conversions).toBe(3);
    });

    it("should allow adding a new variant, resetting weights to fair 1/N split while preserving impressions/conversions", async () => {
      const flagBefore = await FlagpilotFeatureFlag.findById(flagIdAlice);

      // Add a third variant "variant_c"
      const res = await request(app)
        .put(`/api/flagpilot/flags/${flagIdAlice}`)
        .set("Authorization", `Bearer ${tokenA}`)
        .send({
          variants: [
            { key: "control", value: { title: "Standard Banner", color: "gray" } },
            { key: "variant_b", value: { title: "Special Discount", color: "blue" } },
            { key: "variant_c", value: { title: "New Dynamic Option", color: "green" } },
          ],
        });

      expect(res.status).toBe(200);
      expect(res.body.variants.length).toBe(3);

      // Check weights split uniformly to 1/3 (0.3333)
      expect(res.body.variants[0].currentWeight).toBeCloseTo(0.3333, 3);
      expect(res.body.variants[2].currentWeight).toBeCloseTo(0.3333, 3);

      // Ensure historical stats for existing variants were preserved
      expect(res.body.variants[0].impressions).toBe(flagBefore?.variants[0].impressions);
      expect(res.body.variants[1].conversions).toBe(flagBefore?.variants[1].conversions);
    });
  });

  describe("Identity Resolution & Merging Flow (Anonymous -> User)", () => {
    const anonVisitorId = "anon_A7F9K2";
    const authenticatedUserId = "user_123456";
    let assignedVariant: string;

    it("should assign variant to anonymous visitor on first visit", async () => {
      const res = await request(app)
        .post("/api/flagpilot/v1/evaluate")
        .set("x-api-key", apiKeyAlice)
        .set("x-anon-user-id", anonVisitorId)
        .send({
          flagKey: "promo_banner_test",
          goalEvent: "banner_clicked",
        });

      expect(res.status).toBe(200);
      expect(res.body).toHaveProperty("variant");
      assignedVariant = res.body.variant;
    });

    it("should merge anonymous identity to authenticated userId via /v1/identify", async () => {
      const res = await request(app)
        .post("/api/flagpilot/v1/identify")
        .set("x-api-key", apiKeyAlice)
        .send({
          anonymousId: anonVisitorId,
          userId: authenticatedUserId,
        });

      expect(res.status).toBe(200);
      expect(res.body.status).toBe("success");
      expect(res.body.mergedCount).toBeGreaterThanOrEqual(1);

      // Verify the log in database was upgraded to userId
      const log = await FlagpilotEvaluationLog.findOne({
        flag: flagIdAlice,
        userId: authenticatedUserId,
      });
      expect(log).not.toBeNull();
      expect(log?.variantKey).toBe(assignedVariant);
    });

    it("should return the exact same variant when user logs in on a new device (without anon cookie)", async () => {
      const res = await request(app)
        .post("/api/flagpilot/v1/evaluate")
        .set("x-api-key", apiKeyAlice)
        .set("x-user-id", authenticatedUserId)
        .send({
          flagKey: "promo_banner_test",
          goalEvent: "banner_clicked",
        });

      expect(res.status).toBe(200);
      expect(res.body.variant).toBe(assignedVariant);
      expect(res.body.userId).toBe(authenticatedUserId);
    });

    it("should attribute conversion to the assigned variant when authenticated user converts", async () => {
      const resTrack = await request(app)
        .post("/api/flagpilot/v1/track")
        .set("x-api-key", apiKeyAlice)
        .set("x-user-id", authenticatedUserId)
        .send({
          eventName: "banner_clicked",
        });

      expect(resTrack.status).toBe(200);
      expect(resTrack.body.status).toBe("queued");

      await waitForFlagpilotTrackQueueIdle();

      const updatedLog = await FlagpilotEvaluationLog.findOne({
        flag: flagIdAlice,
        userId: authenticatedUserId,
      });
      expect(updatedLog?.converted).toBe(true);
    });
  });

  describe("Goal Strategies & Idempotency Rules", () => {
    let flagId: string;
    const anonId = "anon_goal_strategy_user";

    beforeAll(async () => {
      // 1. Create a new flag with both unique and repeatable goals configured
      const res = await request(app)
        .post("/api/flagpilot/flags")
        .set("Authorization", `Bearer ${tokenA}`)
        .send({
          projectId: projectIdAlice,
          key: "checkout_flow_experiment",
          minImpressionsBeforeOptimization: 100,
          goalSettings: [
            { eventName: "signup_completed", type: "unique" },
            { eventName: "purchase_completed", type: "repeatable" },
          ],
          variants: [
            { key: "control", value: "Standard Checkout" },
            { key: "variant_b", value: "Simplified Checkout" },
          ],
        });

      expect(res.status).toBe(201);
      flagId = res.body._id;
    });

    it("should evaluate flag and initialize session log for both goals", async () => {
      // Evaluate unique goal
      await request(app)
        .post("/api/flagpilot/v1/evaluate")
        .set("x-api-key", apiKeyAlice)
        .set("x-anon-user-id", anonId)
        .send({
          flagKey: "checkout_flow_experiment",
          goalEvent: "signup_completed",
        });

      // Evaluate repeatable goal
      await request(app)
        .post("/api/flagpilot/v1/evaluate")
        .set("x-api-key", apiKeyAlice)
        .set("x-anon-user-id", anonId)
        .send({
          flagKey: "checkout_flow_experiment",
          goalEvent: "purchase_completed",
        });

      const logs = await FlagpilotEvaluationLog.find({ flag: flagId, userId: anonId });
      expect(logs.length).toBe(2);
    });

    it("should deduct/ignore duplicate conversions for UNIQUE goals (only count once)", async () => {
      const flagBefore = await FlagpilotFeatureFlag.findById(flagId).lean();
      const variantKey = (await FlagpilotEvaluationLog.findOne({ flag: flagId, userId: anonId, goalEvent: "signup_completed" }))?.variantKey;

      // Track unique goal once
      await request(app)
        .post("/api/flagpilot/v1/track")
        .set("x-api-key", apiKeyAlice)
        .set("x-anon-user-id", anonId)
        .send({ eventName: "signup_completed" });

      await waitForFlagpilotTrackQueueIdle();

      let flagAfter = await FlagpilotFeatureFlag.findById(flagId).lean();
      const matchedIdx = flagAfter?.variants.findIndex((v) => v.key === variantKey) ?? -1;
      expect(flagAfter?.variants[matchedIdx].conversions).toBe((flagBefore?.variants[matchedIdx].conversions || 0) + 1);

      // Track same unique goal a second time (should be ignored!)
      await request(app)
        .post("/api/flagpilot/v1/track")
        .set("x-api-key", apiKeyAlice)
        .set("x-anon-user-id", anonId)
        .send({ eventName: "signup_completed" });

      await waitForFlagpilotTrackQueueIdle();

      flagAfter = await FlagpilotFeatureFlag.findById(flagId).lean();
      expect(flagAfter?.variants[matchedIdx].conversions).toBe((flagBefore?.variants[matchedIdx].conversions || 0) + 1);
    });

    it("should allow and count multiple occurrences of REPEATABLE goals", async () => {
      const flagBefore = await FlagpilotFeatureFlag.findById(flagId).lean();
      const variantKey = (await FlagpilotEvaluationLog.findOne({ flag: flagId, userId: anonId, goalEvent: "purchase_completed" }))?.variantKey;
      const matchedIdx = flagBefore?.variants.findIndex((v) => v.key === variantKey) ?? -1;

      // Track repeatable goal once
      await request(app)
        .post("/api/flagpilot/v1/track")
        .set("x-api-key", apiKeyAlice)
        .set("x-anon-user-id", anonId)
        .send({ eventName: "purchase_completed" });

      // Track repeatable goal twice
      await request(app)
        .post("/api/flagpilot/v1/track")
        .set("x-api-key", apiKeyAlice)
        .set("x-anon-user-id", anonId)
        .send({ eventName: "purchase_completed" });

      await waitForFlagpilotTrackQueueIdle();

      const flagAfter = await FlagpilotFeatureFlag.findById(flagId).lean();
      expect(flagAfter?.variants[matchedIdx].conversions).toBe((flagBefore?.variants[matchedIdx].conversions || 0) + 2);
    });

    it("should protect against automatic duplicate retries using eventId idempotency", async () => {
      const flagBefore = await FlagpilotFeatureFlag.findById(flagId).lean();
      const variantKey = (await FlagpilotEvaluationLog.findOne({ flag: flagId, userId: anonId, goalEvent: "purchase_completed" }))?.variantKey;
      const matchedIdx = flagBefore?.variants.findIndex((v) => v.key === variantKey) ?? -1;

      const dupEventId = "retry_protection_event_9a8b";

      // Track repeatable goal with unique eventId (first try)
      await request(app)
        .post("/api/flagpilot/v1/track")
        .set("x-api-key", apiKeyAlice)
        .set("x-anon-user-id", anonId)
        .send({ eventName: "purchase_completed", eventId: dupEventId });

      // Track repeatable goal with same eventId (second try / retry)
      await request(app)
        .post("/api/flagpilot/v1/track")
        .set("x-api-key", apiKeyAlice)
        .set("x-anon-user-id", anonId)
        .send({ eventName: "purchase_completed", eventId: dupEventId });

      await waitForFlagpilotTrackQueueIdle();

      const flagAfter = await FlagpilotFeatureFlag.findById(flagId).lean();
      // Should only increment conversions by 1 instead of 2!
      expect(flagAfter?.variants[matchedIdx].conversions).toBe((flagBefore?.variants[matchedIdx].conversions || 0) + 1);
    });

    it("should attribute delayed conversions to original variant even after flag is archived (attribution window open)", async () => {
      const delayedUser = "anon_delayed_buyer_99";

      // 1. User evaluates flag while it is active
      const evalRes = await request(app)
        .post("/api/flagpilot/v1/evaluate")
        .set("x-api-key", apiKeyAlice)
        .set("x-anon-user-id", delayedUser)
        .send({
          flagKey: "checkout_flow_experiment",
          goalEvent: "purchase_completed",
        });

      expect(evalRes.status).toBe(200);
      const assignedVariant = evalRes.body.variant;

      // 2. Experiment ends: Alice archives the flag
      const archiveRes = await request(app)
        .put(`/api/flagpilot/flags/${flagId}`)
        .set("Authorization", `Bearer ${tokenA}`)
        .send({
          status: "archived",
        });

      expect(archiveRes.status).toBe(200);
      expect(archiveRes.body.status).toBe("archived");

      // Verify flag is inactive for new evaluations (404 for new users)
      const newEvalRes = await request(app)
        .post("/api/flagpilot/v1/evaluate")
        .set("x-api-key", apiKeyAlice)
        .set("x-anon-user-id", "anon_new_user_after_archive")
        .send({
          flagKey: "checkout_flow_experiment",
          goalEvent: "purchase_completed",
        });
      expect(newEvalRes.status).toBe(404);

      // 3. Delayed conversion: delayedUser converts later!
      const flagBeforeConversion = await FlagpilotFeatureFlag.findById(flagId).lean();
      const matchedIdx = flagBeforeConversion?.variants.findIndex((v) => v.key === assignedVariant) ?? -1;

      const trackRes = await request(app)
        .post("/api/flagpilot/v1/track")
        .set("x-api-key", apiKeyAlice)
        .set("x-anon-user-id", delayedUser)
        .send({ eventName: "purchase_completed" });

      expect(trackRes.status).toBe(200);
      expect(trackRes.body.status).toBe("queued");

      await waitForFlagpilotTrackQueueIdle();

      // 4. Verify conversion was accurately attributed to the archived flag and assigned variant
      const flagAfterConversion = await FlagpilotFeatureFlag.findById(flagId).lean();
      expect(flagAfterConversion?.variants[matchedIdx].conversions).toBe(
        (flagBeforeConversion?.variants[matchedIdx].conversions || 0) + 1
      );

      // 5. Verify the user's evaluation log is marked as converted
      const log = await FlagpilotEvaluationLog.findOne({
        flag: flagId,
        userId: delayedUser,
        goalEvent: "purchase_completed",
      });
      expect(log?.converted).toBe(true);
    });
  });

  describe("Dynamic User Attributes & Audience Context", () => {
    it("should store arbitrary dynamic attributes on evaluation", async () => {
      const anonUserAttrs = "anon_attr_user_1";
      const customAttributes = {
        source: "google_ads",
        country: "US",
        device: "desktop",
        plan: "enterprise",
      };

      const res = await request(app)
        .post("/api/flagpilot/v1/evaluate")
        .set("x-api-key", apiKeyAlice)
        .set("x-anon-user-id", anonUserAttrs)
        .send({
          flagKey: "promo_banner_test",
          goalEvent: "banner_clicked",
          attributes: customAttributes,
        });

      expect(res.status).toBe(200);

      const log = await FlagpilotEvaluationLog.findOne({
        flag: flagIdAlice,
        userId: anonUserAttrs,
      });

      expect(log).not.toBeNull();
      expect(log?.attributes).toEqual(customAttributes);
    });

    it("should merge and update attributes when user calls /v1/identify", async () => {
      const anonUserAttrs = "anon_attr_merge_source";
      const authenticatedUserId = "user_attrs_merged_123";

      // 1. Initial anonymous evaluation with initial traffic source attribute
      await request(app)
        .post("/api/flagpilot/v1/evaluate")
        .set("x-api-key", apiKeyAlice)
        .set("x-anon-user-id", anonUserAttrs)
        .send({
          flagKey: "promo_banner_test",
          goalEvent: "banner_clicked",
          attributes: { source: "tiktok", device: "mobile" },
        });

      // 2. User signs up and identifies with additional user attributes (e.g. plan, company size)
      const resIdentify = await request(app)
        .post("/api/flagpilot/v1/identify")
        .set("x-api-key", apiKeyAlice)
        .send({
          anonymousId: anonUserAttrs,
          userId: authenticatedUserId,
          attributes: { plan: "pro", company_size: 25 },
        });

      expect(resIdentify.status).toBe(200);
      expect(resIdentify.body.status).toBe("success");

      // Verify the log now contains merged attributes (traffic source + account attributes)
      const mergedLog = await FlagpilotEvaluationLog.findOne({
        flag: flagIdAlice,
        userId: authenticatedUserId,
      });

      expect(mergedLog).not.toBeNull();
      expect(mergedLog?.attributes).toEqual({
        source: "tiktok",
        device: "mobile",
        plan: "pro",
        company_size: 25,
      });
    });
  });

  describe("Audience Targeting Rules (Confounding Bias & Simpson's Paradox Protection)", () => {
    let targetedFlagId: string;

    beforeAll(async () => {
      // Create a flag configured with an audience targeting rule: source == "google_ads"
      const res = await request(app)
        .post("/api/flagpilot/flags")
        .set("Authorization", `Bearer ${tokenA}`)
        .send({
          projectId: projectIdAlice,
          key: "paid_landing_hero_test",
          minImpressionsBeforeOptimization: 10,
          targetingRules: [
            { attributeKey: "source", operator: "equals", attributeValue: "google_ads" },
          ],
          variants: [
            { key: "control", value: "Default Landing" },
            { key: "variant_b", value: "Targeted Landing B" },
          ],
        });

      expect(res.status).toBe(201);
      targetedFlagId = res.body._id;
    });

    it("should allow matching visitors (google_ads) to enter the experiment and record impressions", async () => {
      const qualifyingUser = "anon_qualifying_google_visitor";

      const res = await request(app)
        .post("/api/flagpilot/v1/evaluate")
        .set("x-api-key", apiKeyAlice)
        .set("x-anon-user-id", qualifyingUser)
        .send({
          flagKey: "paid_landing_hero_test",
          goalEvent: "hero_cta_clicked",
          attributes: { source: "google_ads" },
        });

      expect(res.status).toBe(200);
      expect(res.body).toHaveProperty("variant");
      expect(res.body.targeted).not.toBe(false);

      // Verify impression was logged
      const log = await FlagpilotEvaluationLog.findOne({
        flag: targetedFlagId,
        userId: qualifyingUser,
      });
      expect(log).not.toBeNull();
      expect(log?.attributes).toEqual({ source: "google_ads" });

      const flag = await FlagpilotFeatureFlag.findById(targetedFlagId);
      const totalImpressions = flag?.variants.reduce((sum, v) => sum + v.impressions, 0);
      expect(totalImpressions).toBe(1);
    });

    it("should exclude non-matching visitors (tiktok) from the experiment, serving control with 0 impressions", async () => {
      const nonQualifyingUser = "anon_social_tiktok_visitor";

      const res = await request(app)
        .post("/api/flagpilot/v1/evaluate")
        .set("x-api-key", apiKeyAlice)
        .set("x-anon-user-id", nonQualifyingUser)
        .send({
          flagKey: "paid_landing_hero_test",
          goalEvent: "hero_cta_clicked",
          attributes: { source: "tiktok" },
        });

      expect(res.status).toBe(200);
      // Receives control variant
      expect(res.body.variant).toBe("control");
      expect(res.body.value).toBe("Default Landing");
      expect(res.body.targeted).toBe(false);

      // Verify NO evaluation log was created for the non-qualifying user
      const log = await FlagpilotEvaluationLog.findOne({
        flag: targetedFlagId,
        userId: nonQualifyingUser,
      });
      expect(log).toBeNull();

      // Verify total impressions did NOT increase (remains 1 from previous test)
      const flag = await FlagpilotFeatureFlag.findById(targetedFlagId);
      const totalImpressions = flag?.variants.reduce((sum, v) => sum + v.impressions, 0);
      expect(totalImpressions).toBe(1);
    });

    it("should support comma-separated multi-value 'in' operator rules (e.g. countries)", async () => {
      // Update flag targeting rules to: country in "US, CA, GB"
      const resUpdate = await request(app)
        .put(`/api/flagpilot/flags/${targetedFlagId}`)
        .set("Authorization", `Bearer ${tokenA}`)
        .send({
          targetingRules: [
            { attributeKey: "country", operator: "in", attributeValue: "US, CA, GB" },
          ],
        });

      expect(resUpdate.status).toBe(200);
      expect(resUpdate.body.targetingRules[0].operator).toBe("in");

      // Evaluation from qualifying country ("CA")
      const resCA = await request(app)
        .post("/api/flagpilot/v1/evaluate")
        .set("x-api-key", apiKeyAlice)
        .set("x-anon-user-id", "anon_canada_user")
        .send({
          flagKey: "paid_landing_hero_test",
          goalEvent: "hero_cta_clicked",
          attributes: { country: "CA" },
        });
      expect(resCA.status).toBe(200);
      expect(resCA.body.targeted).not.toBe(false);

      // Evaluation from non-qualifying country ("FR")
      const resFR = await request(app)
        .post("/api/flagpilot/v1/evaluate")
        .set("x-api-key", apiKeyAlice)
        .set("x-anon-user-id", "anon_france_user")
        .send({
          flagKey: "paid_landing_hero_test",
          goalEvent: "hero_cta_clicked",
          attributes: { country: "FR" },
        });
      expect(resFR.status).toBe(200);
      expect(resFR.body.targeted).toBe(false);
      expect(resFR.body.variant).toBe("control");
    });
  });

  describe("Ending Experiments & Declaring Winners (Rollout Strategies)", () => {
    let flagOption1Id: string;
    let flagOption2Id: string;

    it("should allow declaring a winner with Option 1 (show winner to everyone)", async () => {
      // 1. Create active flag
      const resCreate = await request(app)
        .post("/api/flagpilot/flags")
        .set("Authorization", `Bearer ${tokenA}`)
        .send({
          projectId: projectIdAlice,
          key: "winner_option1_test",
          minImpressionsBeforeOptimization: 10,
          variants: [
            { key: "control", value: "Old Button" },
            { key: "variant_b", value: "Winning Green Button" },
          ],
        });

      expect(resCreate.status).toBe(201);
      flagOption1Id = resCreate.body._id;

      // 2. User initially receives control assignment
      await FlagpilotEvaluationLog.create({
        orgId: userA._id,
        project: projectIdAlice,
        environment: envIdAlice,
        flag: flagOption1Id,
        userId: "user_saw_control_earlier",
        variantKey: "control",
        goalEvent: "btn_click",
      });

      // 3. Bob cannot declare winner (another tenant's flag is not found)
      const resBob = await request(app)
        .post(`/api/flagpilot/flags/${flagOption1Id}/declare-winner`)
        .set("Authorization", `Bearer ${tokenB}`)
        .send({ winningVariantKey: "variant_b", rolloutStrategy: "all" });
      expect(resBob.status).toBe(404);

      // 4. Alice declares variant_b as winner with Option 1 ("all")
      const resDeclare = await request(app)
        .post(`/api/flagpilot/flags/${flagOption1Id}/declare-winner`)
        .set("Authorization", `Bearer ${tokenA}`)
        .send({
          winningVariantKey: "variant_b",
          rolloutStrategy: "all",
        });

      expect(resDeclare.status).toBe(200);
      expect(resDeclare.body.status).toBe("completed");
      expect(resDeclare.body.winningVariantKey).toBe("variant_b");
      expect(resDeclare.body.rolloutStrategy).toBe("all");
      expect(resDeclare.body).toHaveProperty("completedAt");
      expect(resDeclare.body.variants[1].currentWeight).toBe(1);
      expect(resDeclare.body.variants[0].currentWeight).toBe(0);

      // 5. Existing user who was assigned control is now switched to winning variant
      const resReturningUser = await request(app)
        .post("/api/flagpilot/v1/evaluate")
        .set("x-api-key", apiKeyAlice)
        .set("x-user-id", "user_saw_control_earlier")
        .send({ flagKey: "winner_option1_test", goalEvent: "btn_click" });

      expect(resReturningUser.status).toBe(200);
      expect(resReturningUser.body.variant).toBe("variant_b");
      expect(resReturningUser.body.value).toBe("Winning Green Button");
      expect(resReturningUser.body.completed).toBe(true);

      // 6. Brand new user also receives winning variant
      const resNewUser = await request(app)
        .post("/api/flagpilot/v1/evaluate")
        .set("x-api-key", apiKeyAlice)
        .set("x-anon-user-id", "anon_brand_new_xyz")
        .send({ flagKey: "winner_option1_test", goalEvent: "btn_click" });

      expect(resNewUser.status).toBe(200);
      expect(resNewUser.body.variant).toBe("variant_b");
      expect(resNewUser.body.value).toBe("Winning Green Button");
    });

    it("should allow declaring a winner with Option 2 (keep existing assignments)", async () => {
      // 1. Create flag
      const resCreate = await request(app)
        .post("/api/flagpilot/flags")
        .set("Authorization", `Bearer ${tokenA}`)
        .send({
          projectId: projectIdAlice,
          key: "winner_option2_test",
          minImpressionsBeforeOptimization: 10,
          variants: [
            { key: "control", value: "Old Experience" },
            { key: "variant_b", value: "New Winner Experience" },
          ],
        });

      expect(resCreate.status).toBe(201);
      flagOption2Id = resCreate.body._id;

      // 2. Pre-assign user_keep_old to control
      await FlagpilotEvaluationLog.create({
        orgId: userA._id,
        project: projectIdAlice,
        environment: envIdAlice,
        flag: flagOption2Id,
        userId: "user_keep_old",
        variantKey: "control",
        goalEvent: "btn_click",
      });

      // 3. Declare variant_b as winner with Option 2 ("preserve_existing")
      const resDeclare = await request(app)
        .post(`/api/flagpilot/flags/${flagOption2Id}/declare-winner`)
        .set("Authorization", `Bearer ${tokenA}`)
        .send({
          winningVariantKey: "variant_b",
          rolloutStrategy: "preserve_existing",
        });

      expect(resDeclare.status).toBe(200);
      expect(resDeclare.body.status).toBe("completed");
      expect(resDeclare.body.rolloutStrategy).toBe("preserve_existing");

      // 4. Returning user keeps their original assignment ("control")
      const resReturning = await request(app)
        .post("/api/flagpilot/v1/evaluate")
        .set("x-api-key", apiKeyAlice)
        .set("x-user-id", "user_keep_old")
        .send({ flagKey: "winner_option2_test", goalEvent: "btn_click" });

      expect(resReturning.status).toBe(200);
      expect(resReturning.body.variant).toBe("control");
      expect(resReturning.body.value).toBe("Old Experience");
      expect(resReturning.body.rolloutStrategy).toBe("preserve_existing");

      // 5. Brand new user receives the declared winning variant ("variant_b")
      const resNew = await request(app)
        .post("/api/flagpilot/v1/evaluate")
        .set("x-api-key", apiKeyAlice)
        .set("x-anon-user-id", "anon_brand_new_123")
        .send({ flagKey: "winner_option2_test", goalEvent: "btn_click" });

      expect(resNew.status).toBe(200);
      expect(resNew.body.variant).toBe("variant_b");
      expect(resNew.body.value).toBe("New Winner Experience");
    });

    it("should attribute delayed conversions on completed experiments while keeping live weights frozen", async () => {
      const flagBefore = await FlagpilotFeatureFlag.findById(flagOption2Id).lean();
      const controlConversionsBefore = flagBefore?.variants[0].conversions || 0;

      // Returning user converts
      const resTrack = await request(app)
        .post("/api/flagpilot/v1/track")
        .set("x-api-key", apiKeyAlice)
        .set("x-user-id", "user_keep_old")
        .send({ eventName: "btn_click" });

      expect(resTrack.status).toBe(200);
      expect(resTrack.body.status).toBe("queued");

      await waitForFlagpilotTrackQueueIdle();

      const flagAfter = await FlagpilotFeatureFlag.findById(flagOption2Id).lean();
      // Conversions incremented on the historical variant
      expect(flagAfter?.variants[0].conversions).toBe(controlConversionsBefore + 1);

      // Live weights are frozen at 100% rollout for winner
      expect(flagAfter?.variants[1].currentWeight).toBe(1);
      expect(flagAfter?.variants[0].currentWeight).toBe(0);
    });

    it("should reject declaring a winner on a flag that is already completed or archived", async () => {
      const resAgain = await request(app)
        .post(`/api/flagpilot/flags/${flagOption2Id}/declare-winner`)
        .set("Authorization", `Bearer ${tokenA}`)
        .send({ winningVariantKey: "control", rolloutStrategy: "all" });
      expect(resAgain.status).toBe(409);

      const resCreate = await request(app)
        .post("/api/flagpilot/flags")
        .set("Authorization", `Bearer ${tokenA}`)
        .send({
          projectId: projectIdAlice,
          key: "winner_archived_test",
          status: "archived",
          variants: [
            { key: "control", value: "A" },
            { key: "variant_b", value: "B" },
          ],
        });
      expect(resCreate.status).toBe(201);

      const resArchived = await request(app)
        .post(`/api/flagpilot/flags/${resCreate.body._id}/declare-winner`)
        .set("Authorization", `Bearer ${tokenA}`)
        .send({ winningVariantKey: "variant_b" });
      expect(resArchived.status).toBe(409);

      // Evaluate still treats the archived flag as inactive
      const resEval = await request(app)
        .post("/api/flagpilot/v1/evaluate")
        .set("x-api-key", apiKeyAlice)
        .set("x-anon-user-id", "anon_someone_new")
        .send({ flagKey: "winner_archived_test", goalEvent: "btn_click" });
      expect(resEval.status).toBe(404);
    });

    it("should not let PUT complete a flag, reopen it, change its variants, or unfreeze its weights", async () => {
      const resCreate = await request(app)
        .post("/api/flagpilot/flags")
        .set("Authorization", `Bearer ${tokenA}`)
        .send({
          projectId: projectIdAlice,
          key: "winner_put_guard_test",
          variants: [
            { key: "control", value: "A" },
            { key: "variant_b", value: "B" },
          ],
        });
      const flagId = resCreate.body._id;

      // Completing via PUT is rejected
      const resPutComplete = await request(app)
        .put(`/api/flagpilot/flags/${flagId}`)
        .set("Authorization", `Bearer ${tokenA}`)
        .send({ status: "completed" });
      expect(resPutComplete.status).toBe(400);

      // Give the flag enough data that the PUT handler's optimizer gate would otherwise fire
      await FlagpilotFeatureFlag.updateOne(
        { _id: flagId },
        {
          $set: {
            minImpressionsBeforeOptimization: 1,
            minConversionsBeforeOptimization: 0,
            "variants.0.impressions": 100,
            "variants.0.conversions": 50,
            "variants.1.impressions": 100,
            "variants.1.conversions": 1,
          },
        }
      );

      await request(app)
        .post(`/api/flagpilot/flags/${flagId}/declare-winner`)
        .set("Authorization", `Bearer ${tokenA}`)
        .send({ winningVariantKey: "variant_b" })
        .expect(200);

      // Reopening is rejected
      const resReopen = await request(app)
        .put(`/api/flagpilot/flags/${flagId}`)
        .set("Authorization", `Bearer ${tokenA}`)
        .send({ status: "active" });
      expect(resReopen.status).toBe(400);

      // Changing variants is rejected
      const resVariants = await request(app)
        .put(`/api/flagpilot/flags/${flagId}`)
        .set("Authorization", `Bearer ${tokenA}`)
        .send({ variants: [{ key: "control", value: "A" }] });
      expect(resVariants.status).toBe(400);

      // A harmless edit (the dashboard form resubmits unchanged variants + status) keeps weights frozen
      const resDesc = await request(app)
        .put(`/api/flagpilot/flags/${flagId}`)
        .set("Authorization", `Bearer ${tokenA}`)
        .send({
          description: "Wrapped up",
          status: "completed",
          variants: [
            { key: "control", value: "A" },
            { key: "variant_b", value: "B" },
          ],
        });
      expect(resDesc.status).toBe(200);
      expect(resDesc.body.description).toBe("Wrapped up");
      expect(resDesc.body.variants[0].currentWeight).toBe(0);
      expect(resDesc.body.variants[1].currentWeight).toBe(1);

      // Archiving a completed flag is allowed
      const resArchive = await request(app)
        .put(`/api/flagpilot/flags/${flagId}`)
        .set("Authorization", `Bearer ${tokenA}`)
        .send({ status: "archived" });
      expect(resArchive.status).toBe(200);
      expect(resArchive.body.status).toBe("archived");
    });

    it("should not lose conversion counts recorded before declare-winner saves", async () => {
      const resCreate = await request(app)
        .post("/api/flagpilot/flags")
        .set("Authorization", `Bearer ${tokenA}`)
        .send({
          projectId: projectIdAlice,
          key: "winner_race_test",
          variants: [
            { key: "control", value: "A" },
            { key: "variant_b", value: "B" },
          ],
        });
      const flagId = resCreate.body._id;

      // Simulate declare-winner's read happening, then a concurrent /v1/track increment, then its save
      const staleDoc = await FlagpilotFeatureFlag.findById(flagId);
      await FlagpilotFeatureFlag.updateOne(
        { _id: flagId, "variants.key": "control" },
        { $inc: { "variants.$.conversions": 1 } }
      );
      for (const v of staleDoc!.variants) {
        v.currentWeight = v.key === "variant_b" ? 1 : 0;
      }
      staleDoc!.status = "completed";
      await staleDoc!.save();

      const after = await FlagpilotFeatureFlag.findById(flagId).lean();
      expect(after?.variants[0].conversions).toBe(1);
      expect(after?.variants[1].currentWeight).toBe(1);
    });
  });

  describe("Concurrency Safety", () => {
    it("should give simultaneous first evaluations for one user a single assignment and impression", async () => {
      const resCreate = await request(app)
        .post("/api/flagpilot/flags")
        .set("Authorization", `Bearer ${tokenA}`)
        .send({
          projectId: projectIdAlice,
          key: "concurrent_eval_test",
          variants: [
            { key: "control", value: "A" },
            { key: "variant_b", value: "B" },
            { key: "variant_c", value: "C" },
          ],
        });
      expect(resCreate.status).toBe(201);
      const flagId = resCreate.body._id;

      const responses = await Promise.all(
        Array.from({ length: 10 }, () =>
          request(app)
            .post("/api/flagpilot/v1/evaluate")
            .set("x-api-key", apiKeyAlice)
            .set("x-anon-user-id", "anon_racing_user")
            .send({ flagKey: "concurrent_eval_test", goalEvent: "btn_click" })
        )
      );

      for (const r of responses) expect(r.status).toBe(200);
      const served = new Set(responses.map((r) => r.body.variant));
      expect(served.size).toBe(1);

      const logs = await FlagpilotEvaluationLog.find({ flag: flagId, goalEvent: "btn_click" }).lean();
      expect(logs).toHaveLength(1);
      expect(logs[0].variantKey).toBe([...served][0]);

      const flag = await FlagpilotFeatureFlag.findById(flagId).lean();
      const totalImpressions = flag!.variants.reduce((sum, v) => sum + v.impressions, 0);
      expect(totalImpressions).toBe(1);
    });

    it("should keep counts incremented after the flag was read when recalculating weights", async () => {
      const resCreate = await request(app)
        .post("/api/flagpilot/flags")
        .set("Authorization", `Bearer ${tokenA}`)
        .send({
          projectId: projectIdAlice,
          key: "recalc_race_test",
          variants: [
            { key: "control", value: "A" },
            { key: "variant_b", value: "B" },
          ],
        });
      const flagId = resCreate.body._id;

      await FlagpilotFeatureFlag.updateOne(
        { _id: flagId },
        {
          $set: {
            "variants.0.impressions": 100,
            "variants.0.conversions": 40,
            "variants.1.impressions": 100,
            "variants.1.conversions": 2,
          },
        }
      );

      // Optimizer reads the flag, then evaluate/track increment counts before it writes
      const staleDoc = await FlagpilotFeatureFlag.findById(flagId);
      await FlagpilotFeatureFlag.updateOne(
        { _id: flagId },
        { $inc: { "variants.0.impressions": 5, "variants.0.conversions": 3, "variants.1.impressions": 7 } }
      );
      await recalculateFlagWeights(poolModels, staleDoc!);

      const after = await FlagpilotFeatureFlag.findById(flagId).lean();
      expect(after!.variants[0].impressions).toBe(105);
      expect(after!.variants[0].conversions).toBe(43);
      expect(after!.variants[1].impressions).toBe(107);
      // Weights were still recalculated, favouring the clearly better control
      expect(after!.variants[0].currentWeight).toBeGreaterThan(after!.variants[1].currentWeight);
      expect(after!.variants[0].currentWeight + after!.variants[1].currentWeight).toBeCloseTo(1, 5);
    });
  });

  describe("Durable Conversion Tracking (BullMQ)", () => {
    let flagId: string;
    const user = "anon_queue_user_1";

    beforeAll(async () => {
      const resCreate = await request(app)
        .post("/api/flagpilot/flags")
        .set("Authorization", `Bearer ${tokenA}`)
        .send({
          projectId: projectIdAlice,
          key: "queue_tracking_test",
          goalSettings: [{ eventName: "purchase", type: "repeatable" }],
          variants: [
            { key: "control", value: "A" },
            { key: "variant_b", value: "B" },
          ],
        });
      flagId = resCreate.body._id;

      await request(app)
        .post("/api/flagpilot/v1/evaluate")
        .set("x-api-key", apiKeyAlice)
        .set("x-anon-user-id", user)
        .send({ flagKey: "queue_tracking_test", goalEvent: "purchase" })
        .expect(200);
    });

    const totalConversions = async () => {
      const flag = await FlagpilotFeatureFlag.findById(flagId).lean();
      return flag!.variants.reduce((sum, v) => sum + v.conversions, 0);
    };

    it("should retry a failed track job and still record the conversion", async () => {
      const before = await totalConversions();
      const spy = jest
        .spyOn(trackService, "processTrackEvent")
        .mockRejectedValueOnce(new Error("transient database error"));

      try {
        const res = await request(app)
          .post("/api/flagpilot/v1/track")
          .set("x-api-key", apiKeyAlice)
          .set("x-anon-user-id", user)
          .send({ eventName: "purchase" });
        expect(res.status).toBe(200);
        expect(res.body.status).toBe("queued");

        await waitForFlagpilotTrackQueueIdle();

        expect(spy).toHaveBeenCalledTimes(2);
        expect(await totalConversions()).toBe(before + 1);
      } finally {
        spy.mockRestore();
      }
    });

    it("should return 503 and release the eventId when the event cannot be queued", async () => {
      const before = await totalConversions();
      const addSpy = jest
        .spyOn(flagpilotTrackQueue, "add")
        .mockRejectedValueOnce(new Error("redis unavailable"));

      try {
        const resFail = await request(app)
          .post("/api/flagpilot/v1/track")
          .set("x-api-key", apiKeyAlice)
          .set("x-anon-user-id", user)
          .send({ eventName: "purchase", eventId: "evt_enqueue_fail_1" });
        expect(resFail.status).toBe(503);
      } finally {
        addSpy.mockRestore();
      }

      // The client's retry with the same eventId must be accepted, not dropped as a duplicate
      const resRetry = await request(app)
        .post("/api/flagpilot/v1/track")
        .set("x-api-key", apiKeyAlice)
        .set("x-anon-user-id", user)
        .send({ eventName: "purchase", eventId: "evt_enqueue_fail_1" });
      expect(resRetry.status).toBe(200);

      await waitForFlagpilotTrackQueueIdle();
      expect(await totalConversions()).toBe(before + 1);
    });
  });

  describe("Trust Model & Abuse Protection", () => {
    let apiKeyBob: string;
    let trustFlagId: string;

    const evaluate = (headers: Record<string, string>, body: Record<string, unknown>, key = apiKeyAlice) => {
      let req = request(app).post("/api/flagpilot/v1/evaluate").set("x-api-key", key);
      for (const [h, v] of Object.entries(headers)) req = req.set(h, v);
      return req.send({ flagKey: "trust_model_test", goalEvent: "signup", ...body });
    };

    beforeAll(async () => {
      // Keys are only shown once, at creation
      const resBobProject = await request(app)
        .post("/api/flagpilot/projects")
        .set("Authorization", `Bearer ${tokenB}`)
        .send({ name: "Bob Trust Project" });
      apiKeyBob = resBobProject.body.apiKey;

      const resCreate = await request(app)
        .post("/api/flagpilot/flags")
        .set("Authorization", `Bearer ${tokenA}`)
        .send({
          projectId: projectIdAlice,
          key: "trust_model_test",
          variants: [
            { key: "control", value: "A" },
            { key: "variant_b", value: "B" },
          ],
        });
      trustFlagId = resCreate.body._id;
    });

    it("should not let another project's API key merge or modify logs via /v1/identify", async () => {
      await evaluate({ "x-anon-user-id": "anon_alice_visitor_1" }, { attributes: { plan: "free" } }).expect(200);

      const res = await request(app)
        .post("/api/flagpilot/v1/identify")
        .set("x-api-key", apiKeyBob)
        .send({ anonymousId: "anon_alice_visitor_1", userId: "bob_controlled_user", attributes: { plan: "hacked" } });
      expect(res.status).toBe(200);
      expect(res.body.mergedCount).toBe(0);

      const log = await FlagpilotEvaluationLog.findOne({ flag: trustFlagId, userId: "anon_alice_visitor_1" }).lean();
      expect(log).not.toBeNull();
      expect(log!.attributes).toEqual({ plan: "free" });
      expect(await FlagpilotEvaluationLog.countDocuments({ userId: "bob_controlled_user" })).toBe(0);
    });

    it("should ignore anonymous ids that are not in the anon_ format, so they can't be used to act as a real user", async () => {
      await evaluate({ "x-user-id": "user_target_1" }, {}).expect(200);

      // Passing the real userId through the anonymous channel is treated as a brand-new visitor
      const resEval = await evaluate({ "x-anon-user-id": "user_target_1" }, {});
      expect(resEval.status).toBe(200);
      expect(resEval.body.anonUserId).not.toBe("user_target_1");
      expect(resEval.body.anonUserId).toMatch(/^anon_/);

      // ...and cannot record conversions for them
      const resTrack = await request(app)
        .post("/api/flagpilot/v1/track")
        .set("x-api-key", apiKeyAlice)
        .set("x-anon-user-id", "user_target_1")
        .send({ eventName: "signup" });
      expect(resTrack.status).toBe(400);
    });

    it("should reject userIds that use the reserved anon_ prefix or are too long", async () => {
      const resPrefix = await evaluate({}, { userId: "anon_pretend_visitor" });
      expect(resPrefix.status).toBe(400);

      const resLong = await evaluate({}, { userId: "u".repeat(300) });
      expect(resLong.status).toBe(400);
    });

    it("should only fill in missing attributes on existing logs, never overwrite them", async () => {
      await evaluate({ "x-user-id": "user_attr_owner" }, { attributes: { plan: "free" } }).expect(200);

      // An unverified caller claiming the same userId
      await evaluate(
        { "x-user-id": "user_attr_owner" },
        { attributes: { plan: "enterprise", country: "US" } }
      ).expect(200);

      // /v1/identify onto an existing user's log is fill-only too
      await evaluate({ "x-anon-user-id": "anon_attr_attacker" }, {}).expect(200);
      await request(app)
        .post("/api/flagpilot/v1/identify")
        .set("x-api-key", apiKeyAlice)
        .send({ anonymousId: "anon_attr_attacker", userId: "user_attr_owner", attributes: { plan: "hacked", seats: 5 } })
        .expect(200);

      const log = await FlagpilotEvaluationLog.findOne({ flag: trustFlagId, userId: "user_attr_owner" }).lean();
      expect(log!.attributes).toEqual({ plan: "free", country: "US", seats: 5 });
    });

    it("should drop unsafe or oversized attributes before storing them", async () => {
      const many: Record<string, number> = {};
      for (let i = 0; i < 60; i++) many[`k${i}`] = i;

      await evaluate(
        { "x-anon-user-id": "anon_attr_sanitize" },
        {
          attributes: {
            ok: "yes",
            $where: "1",
            "a.b": "dotted",
            nested: { deep: true },
            list: [1, 2],
            long: "x".repeat(500),
            ...many,
          },
        }
      ).expect(200);

      const log = await FlagpilotEvaluationLog.findOne({ flag: trustFlagId, userId: "anon_attr_sanitize" }).lean();
      const stored = log!.attributes as Record<string, unknown>;
      expect(stored.ok).toBe("yes");
      for (const bad of ["$where", "a.b", "nested", "list", "long"]) {
        expect(stored).not.toHaveProperty(bad);
      }
      expect(Object.keys(stored).length).toBeLessThanOrEqual(50);
    });

    it("should cap repeatable conversions per user per hour", async () => {
      const resCreate = await request(app)
        .post("/api/flagpilot/flags")
        .set("Authorization", `Bearer ${tokenA}`)
        .send({
          projectId: projectIdAlice,
          key: "conversion_cap_test",
          maxRepeatableConversionsPerUserPerHour: 3,
          goalSettings: [{ eventName: "purchase", type: "repeatable" }],
          variants: [
            { key: "control", value: "A" },
            { key: "variant_b", value: "B" },
          ],
        });
      expect(resCreate.status).toBe(201);
      expect(resCreate.body.maxRepeatableConversionsPerUserPerHour).toBe(3);

      await request(app)
        .post("/api/flagpilot/v1/evaluate")
        .set("x-api-key", apiKeyAlice)
        .set("x-anon-user-id", "anon_cap_buyer")
        .send({ flagKey: "conversion_cap_test", goalEvent: "purchase" })
        .expect(200);

      for (let i = 0; i < 5; i++) {
        await request(app)
          .post("/api/flagpilot/v1/track")
          .set("x-api-key", apiKeyAlice)
          .set("x-anon-user-id", "anon_cap_buyer")
          .send({ eventName: "purchase" })
          .expect(200);
      }
      await waitForFlagpilotTrackQueueIdle();

      const flag = await FlagpilotFeatureFlag.findById(resCreate.body._id).lean();
      expect(flag!.variants.reduce((sum, v) => sum + v.conversions, 0)).toBe(3);
    });

    it("should rate-limit /v1 requests per API key", async () => {
      const previous = process.env.FLAGPILOT_RATE_LIMIT_PER_KEY;
      // A fresh project so no earlier request has used this key's budget
      const resProject = await request(app)
        .post("/api/flagpilot/projects")
        .set("Authorization", `Bearer ${tokenB}`)
        .send({ name: "Rate Limit Project" });
      const freshKey = resProject.body.apiKey;

      process.env.FLAGPILOT_RATE_LIMIT_PER_KEY = "3";
      try {
        const statuses: number[] = [];
        for (let i = 0; i < 5; i++) {
          const res = await request(app)
            .post("/api/flagpilot/v1/evaluate")
            .set("x-api-key", freshKey)
            .set("x-anon-user-id", "anon_rate_limited")
            .send({ flagKey: "missing_flag", goalEvent: "signup" });
          statuses.push(res.status);
        }
        expect(statuses.slice(0, 3)).not.toContain(429);
        expect(statuses.slice(3)).toEqual([429, 429]);
      } finally {
        if (previous === undefined) delete process.env.FLAGPILOT_RATE_LIMIT_PER_KEY;
        else process.env.FLAGPILOT_RATE_LIMIT_PER_KEY = previous;
      }
    });

    it("should rate-limit /v1 requests per IP", async () => {
      const previous = process.env.FLAGPILOT_RATE_LIMIT_PER_IP;
      process.env.FLAGPILOT_RATE_LIMIT_PER_IP = "1";
      try {
        // Earlier tests already used this IP's budget for the current window, so this is limited
        const res = await evaluate({ "x-anon-user-id": "anon_ip_limited" }, {});
        expect(res.status).toBe(429);
        expect(res.body.error).toMatch(/Too many requests/);
      } finally {
        if (previous === undefined) delete process.env.FLAGPILOT_RATE_LIMIT_PER_IP;
        else process.env.FLAGPILOT_RATE_LIMIT_PER_IP = previous;
      }
    });
  });

  describe("In-Memory & Redis Caching for Flag Definitions", () => {
    let cachedFlagKey = "cached_button_experiment";
    let cachedFlagId: string;

    beforeAll(async () => {
      const res = await request(app)
        .post("/api/flagpilot/flags")
        .set("Authorization", `Bearer ${tokenA}`)
        .send({
          projectId: projectIdAlice,
          key: cachedFlagKey,
          minImpressionsBeforeOptimization: 10,
          variants: [
            { key: "control", value: "Red Button" },
            { key: "variant_b", value: "Blue Button" },
          ],
        });
      expect(res.status).toBe(201);
      cachedFlagId = res.body._id;
    });

    it("should populate Redis cache on first evaluation and serve from cache on second evaluation", async () => {
      // 1. First evaluation: cache miss -> queries DB -> caches in Redis
      const res1 = await request(app)
        .post("/api/flagpilot/v1/evaluate")
        .set("x-api-key", apiKeyAlice)
        .set("x-anon-user-id", "anon_cache_user_1")
        .send({ flagKey: cachedFlagKey, goalEvent: "click" });

      expect(res1.status).toBe(200);

      // 2. Second evaluation: should serve from Redis cache without querying flag collection
      const res2 = await request(app)
        .post("/api/flagpilot/v1/evaluate")
        .set("x-api-key", apiKeyAlice)
        .set("x-anon-user-id", "anon_cache_user_2")
        .send({ flagKey: cachedFlagKey, goalEvent: "click" });

      expect(res2.status).toBe(200);
      expect(res2.body).toHaveProperty("variant");
    });

    it("should invalidate flag cache when flag is updated", async () => {
      // Update flag description or variants
      const resUpdate = await request(app)
        .put(`/api/flagpilot/flags/${cachedFlagId}`)
        .set("Authorization", `Bearer ${tokenA}`)
        .send({
          description: "Updated description for cached flag",
        });

      expect(resUpdate.status).toBe(200);

      // Evaluate again: gets fresh data
      const resEval = await request(app)
        .post("/api/flagpilot/v1/evaluate")
        .set("x-api-key", apiKeyAlice)
        .set("x-anon-user-id", "anon_cache_user_3")
        .send({ flagKey: cachedFlagKey, goalEvent: "click" });

      expect(resEval.status).toBe(200);
    });

    it("should invalidate flag cache when winner is declared", async () => {
      const resDeclare = await request(app)
        .post(`/api/flagpilot/flags/${cachedFlagId}/declare-winner`)
        .set("Authorization", `Bearer ${tokenA}`)
        .send({
          winningVariantKey: "variant_b",
          rolloutStrategy: "all",
        });

      expect(resDeclare.status).toBe(200);

      // Evaluation now immediately reflects completed status and serves winning variant
      const resEval = await request(app)
        .post("/api/flagpilot/v1/evaluate")
        .set("x-api-key", apiKeyAlice)
        .set("x-anon-user-id", "anon_cache_winner_check")
        .send({ flagKey: cachedFlagKey, goalEvent: "click" });

      expect(resEval.status).toBe(200);
      expect(resEval.body.variant).toBe("variant_b");
      expect(resEval.body.completed).toBe(true);
    });

    it("should fall back gracefully to MongoDB if Redis getJson fails", async () => {
      const redisUtils = await import("../utils/redis");
      const cacheService = await import("../services/flagpilotCacheService");
      cacheService.clearLocalMemoryCache();

      const spy = jest.spyOn(redisUtils, "getJson").mockRejectedValueOnce(new Error("Redis connection dropped"));

      const res = await request(app)
        .post("/api/flagpilot/v1/evaluate")
        .set("x-api-key", apiKeyAlice)
        .set("x-anon-user-id", "anon_fallback_user")
        .send({ flagKey: cachedFlagKey, goalEvent: "click" });

      expect(res.status).toBe(200);
      expect(res.body.variant).toBe("variant_b");
      spy.mockRestore();
    });

    it("should store evaluated flag in local L1 memory cache and serve from L1", async () => {
      const cacheService = await import("../services/flagpilotCacheService");
      const cacheKey = cacheService.buildFlagCacheKey(userA._id, projectIdAlice, cachedFlagKey);

      // Verify that the entry exists in local L1 memory
      expect(cacheService.localFlagCache.has(cacheKey)).toBe(true);

      const entry = cacheService.localFlagCache.get(cacheKey);
      expect(entry?.value).toHaveProperty("key", cachedFlagKey);
    });

    it("should broadcast invalidation message over Redis Pub/Sub when flag is updated via PUT /flags/:id", async () => {
      const redisUtils = await import("../utils/redis");
      const cacheService = await import("../services/flagpilotCacheService");

      const publishSpy = jest.spyOn(redisUtils, "publishChannel");

      const res = await request(app)
        .put(`/api/flagpilot/flags/${cachedFlagId}`)
        .set("Authorization", `Bearer ${tokenA}`)
        .send({
          description: "Updated description via PUT to verify pubsub invalidation",
        });

      expect(res.status).toBe(200);
      expect(publishSpy).toHaveBeenCalledWith(
        cacheService.FLAGPILOT_CACHE_CHANNEL,
        expect.objectContaining({
          type: "flag",
          projectId: String(projectIdAlice),
          flagKey: cachedFlagKey,
        })
      );

      publishSpy.mockRestore();
    });

    it("should evict local L1 memory cache when Redis Pub/Sub invalidation message is handled", async () => {
      const cacheService = await import("../services/flagpilotCacheService");
      const cacheKey = cacheService.buildFlagCacheKey(userA._id, projectIdAlice, cachedFlagKey);

      // Manually set a dummy entry in local L1 cache
      cacheService.localFlagCache.set(cacheKey, {
        value: { key: cachedFlagKey } as any,
        expiresAt: Date.now() + 60000,
      });
      expect(cacheService.localFlagCache.has(cacheKey)).toBe(true);

      // Simulate receiving Pub/Sub invalidation message from another instance
      cacheService.handleInvalidationMessage(
        JSON.stringify({
          type: "flag",
          orgId: userA._id,
          projectId: String(projectIdAlice),
          flagKey: cachedFlagKey,
          sourcePid: 99999,
        })
      );

      // Local L1 cache must be evicted
      expect(cacheService.localFlagCache.has(cacheKey)).toBe(false);
    });

    it("should fail open and complete PUT /flags/:id even if Redis publishChannel errors", async () => {
      const redisUtils = await import("../utils/redis");
      const publishSpy = jest.spyOn(redisUtils, "publishChannel").mockRejectedValueOnce(new Error("Redis Pub/Sub broker disconnected"));

      const res = await request(app)
        .put(`/api/flagpilot/flags/${cachedFlagId}`)
        .set("Authorization", `Bearer ${tokenA}`)
        .send({
          description: "Updated description with simulated Redis broker failure",
        });

      // Must succeed and not crash (fail open)
      expect(res.status).toBe(200);
      expect(res.body.description).toBe("Updated description with simulated Redis broker failure");

      publishSpy.mockRestore();
    });

    it("should broadcast Pub/Sub invalidation when declare-winner is called", async () => {
      const redisUtils = await import("../utils/redis");
      const cacheService = await import("../services/flagpilotCacheService");

      // Create a fresh active flag to declare winner on
      const newFlagRes = await request(app)
        .post("/api/flagpilot/flags")
        .set("Authorization", `Bearer ${tokenA}`)
        .send({
          projectId: projectIdAlice,
          key: "winner_pubsub_test_flag",
          name: "Winner Pubsub Flag",
          variants: [
            { key: "control", value: "A" },
            { key: "variant_b", value: "B" },
          ],
        });
      expect(newFlagRes.status).toBe(201);
      const newFlagId = newFlagRes.body._id;

      const publishSpy = jest.spyOn(redisUtils, "publishChannel");

      const resDeclare = await request(app)
        .post(`/api/flagpilot/flags/${newFlagId}/declare-winner`)
        .set("Authorization", `Bearer ${tokenA}`)
        .send({
          winningVariantKey: "variant_b",
          rolloutStrategy: "all",
        });

      expect(resDeclare.status).toBe(200);
      expect(publishSpy).toHaveBeenCalledWith(
        cacheService.FLAGPILOT_CACHE_CHANNEL,
        expect.objectContaining({
          type: "flag",
          projectId: String(projectIdAlice),
          flagKey: "winner_pubsub_test_flag",
        })
      );

      publishSpy.mockRestore();
    });
  });
});
