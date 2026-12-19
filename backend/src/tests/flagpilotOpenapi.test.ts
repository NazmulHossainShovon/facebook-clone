/**
 * Contract tests for the public FlagPilot SDK API (/api/flagpilot/v1/*):
 * - the committed OpenAPI file matches what the zod schemas generate,
 * - the spec is served,
 * - requests that don't match the schemas are rejected (no operator injection),
 * - real responses match the documented response schemas exactly (no undocumented fields).
 */
import fs from "fs";
import request from "supertest";
import mongoose from "mongoose";
import { z } from "zod";
import { app } from "../index";
import { generateToken } from "../utils";
import {
  ErrorResponseSchema,
  EvaluateResponseSchema,
  IdentifyResponseSchema,
  TrackResponseSchema,
} from "../schemas/flagpilotV1Schemas";
import { FLAGPILOT_V1_SPEC_PATH, renderFlagpilotV1Spec } from "../scripts/generateFlagpilotOpenapi";
import { buildFlagpilotV1OpenApiDocument } from "../openapi/flagpilotV1Spec";
import { startFlagpilotTrackWorker, closeFlagpilotTrackQueue } from "../queues/flagpilotTrackQueue";

/** Fails on missing required fields, wrong types, and fields the spec doesn't document. */
function expectMatches(schema: z.AnyZodObject, body: unknown) {
  const result = schema.strict().safeParse(body);
  if (!result.success) {
    throw new Error(`Response does not match the OpenAPI contract:\n${JSON.stringify(result.error.issues, null, 2)}\nBody: ${JSON.stringify(body)}`);
  }
}

describe("OpenAPI document", () => {
  it("committed backend/openapi/flagpilot-v1.json is up to date with the zod schemas", () => {
    const committed = fs.readFileSync(FLAGPILOT_V1_SPEC_PATH, "utf8");
    // If this fails: run `npm run openapi:generate` in backend/ and commit the result
    expect(committed).toBe(renderFlagpilotV1Spec());
  });

  it("documents every public SDK endpoint, and every $ref resolves", () => {
    const doc = buildFlagpilotV1OpenApiDocument() as any;
    expect(Object.keys(doc.paths).sort()).toEqual(["/v1/evaluate", "/v1/identify", "/v1/track"]);

    const refs = JSON.stringify(doc).match(/"\$ref":"[^"]+"/g) || [];
    for (const ref of refs) {
      const name = ref.replace(/^"\$ref":"#\/components\/schemas\//, "").replace(/"$/, "");
      expect(doc.components.schemas).toHaveProperty(name);
    }
  });
});

describe("Flagpilot public API contract", () => {
  let consoleLogSpy: jest.SpyInstance;
  let consoleErrorSpy: jest.SpyInstance;

  const owner = {
    _id: new mongoose.Types.ObjectId().toString(),
    name: "Contract Owner",
    email: "contract@example.com",
    isAdmin: false,
  };
  const token = generateToken(owner as any);
  let apiKey: string;

  const createFlag = async (body: Record<string, unknown>) => {
    const res = await request(app)
      .post("/api/flagpilot/flags")
      .set("Authorization", `Bearer ${token}`)
      .send(body);
    expect(res.status).toBe(201);
    return res.body;
  };

  const evaluate = (body: Record<string, unknown>, headers: Record<string, string> = {}) => {
    let req = request(app).post("/api/flagpilot/v1/evaluate").set("x-api-key", apiKey);
    for (const [k, v] of Object.entries(headers)) req = req.set(k, v);
    return req.send(body);
  };

  beforeAll(async () => {
    consoleLogSpy = jest.spyOn(console, "log").mockImplementation(() => {});
    consoleErrorSpy = jest.spyOn(console, "error").mockImplementation(() => {});

    const baseUri = process.env.TEST_MONGODB_URI || process.env.MONGODB_URI || "mongodb://localhost:27017/flagpilot-test";
    if (mongoose.connection.readyState === 0) {
      // Own database name so this suite never drops another suite's data
      await mongoose.connect(baseUri, { dbName: "flagpilot-openapi-contract-test" });
    }
    if (mongoose.connection.db) {
      await mongoose.connection.db.dropDatabase();
    }
    startFlagpilotTrackWorker();

    const project = await request(app)
      .post("/api/flagpilot/projects")
      .set("Authorization", `Bearer ${token}`)
      .send({ name: "Contract project" });
    apiKey = project.body.apiKey;
    const projectId = project.body._id;

    await createFlag({
      projectId,
      key: "contract_basic",
      variants: [
        { key: "control", value: { color: "blue" } },
        { key: "variant_b", value: { color: "green" } },
      ],
    });
    await createFlag({
      projectId,
      key: "contract_targeted",
      targetingRules: [{ attributeKey: "country", operator: "equals", attributeValue: "US" }],
      variants: [
        { key: "control", value: 1 },
        { key: "variant_b", value: 2 },
      ],
    });
    const completed = await createFlag({
      projectId,
      key: "contract_completed",
      variants: [
        { key: "control", value: "a" },
        { key: "variant_b", value: "b" },
      ],
    });
    await request(app)
      .post(`/api/flagpilot/flags/${completed._id}/declare-winner`)
      .set("Authorization", `Bearer ${token}`)
      .send({ winningVariantKey: "variant_b", rolloutStrategy: "all" })
      .expect(200);
  }, 30000);

  afterAll(async () => {
    await closeFlagpilotTrackQueue();
    if (mongoose.connection.readyState !== 0 && mongoose.connection.db) {
      await mongoose.connection.db.dropDatabase();
    }
    consoleLogSpy.mockRestore();
    consoleErrorSpy.mockRestore();
    await mongoose.connection.close();
  }, 30000);

  describe("serving the spec", () => {
    it("serves the generated document at GET /v1/openapi.json", async () => {
      const res = await request(app).get("/api/flagpilot/v1/openapi.json").expect(200);
      expect(res.body).toEqual(JSON.parse(renderFlagpilotV1Spec()));
    });

    it("serves the reference docs page at GET /v1/docs", async () => {
      const res = await request(app).get("/api/flagpilot/v1/docs").expect(200);
      expect(res.headers["content-type"]).toMatch(/text\/html/);
      expect(res.text).toContain('spec-url="openapi.json"');
    });
  });

  describe("request validation", () => {
    it.each([
      ["flagKey as a Mongo operator", { flagKey: { $ne: null }, goalEvent: "purchase" }, "flagKey"],
      ["goalEvent as a Mongo operator", { flagKey: "contract_basic", goalEvent: { $gt: "" } }, "goalEvent"],
      ["missing goalEvent", { flagKey: "contract_basic" }, "goalEvent"],
      ["empty flagKey", { flagKey: "   ", goalEvent: "purchase" }, "flagKey"],
      ["overlong flagKey", { flagKey: "x".repeat(129), goalEvent: "purchase" }, "flagKey"],
      ["non-string userId", { flagKey: "contract_basic", goalEvent: "purchase", userId: 42 }, "userId"],
    ])("rejects /v1/evaluate with %s", async (_label, body, field) => {
      const res = await evaluate(body).expect(400);
      expectMatches(ErrorResponseSchema, res.body);
      expect(res.body.error).toContain(field);
    });

    it.each([
      ["eventName as a Mongo operator", { eventName: { $ne: null } }, "eventName"],
      ["eventId as an object", { eventName: "purchase", eventId: { $ne: null } }, "eventId"],
    ])("rejects /v1/track with %s", async (_label, body, field) => {
      const res = await request(app)
        .post("/api/flagpilot/v1/track")
        .set("x-api-key", apiKey)
        .set("x-user-id", "contract_user")
        .send(body)
        .expect(400);
      expectMatches(ErrorResponseSchema, res.body);
      expect(res.body.error).toContain(field);
    });

    it("rejects /v1/identify with a non-string userId", async () => {
      const res = await request(app)
        .post("/api/flagpilot/v1/identify")
        .set("x-api-key", apiKey)
        .send({ userId: { $ne: null } })
        .expect(400);
      expect(res.body.error).toContain("userId");
    });

    it("still accepts unsupported attribute values by dropping them, and null ids from older SDKs", async () => {
      const res = await evaluate({
        flagKey: "contract_basic",
        goalEvent: "purchase",
        attributes: { tags: ["a", "b"], nested: { x: 1 }, "bad.key": "x", plan: "pro" },
      }).expect(200);
      expectMatches(EvaluateResponseSchema, res.body);

      await request(app)
        .post("/api/flagpilot/v1/identify")
        .set("x-api-key", apiKey)
        .send({ userId: "contract_null_anon", anonymousId: null })
        .expect(200);
    });
  });

  describe("response shapes", () => {
    it("/v1/evaluate: new assignment", async () => {
      const res = await evaluate({ flagKey: "contract_basic", goalEvent: "purchase", userId: "contract_user" }).expect(200);
      expectMatches(EvaluateResponseSchema, res.body);
      expect(["control", "variant_b"]).toContain(res.body.variant);
    });

    it("/v1/evaluate: sticky assignment for a returning user", async () => {
      const first = await evaluate({ flagKey: "contract_basic", goalEvent: "signup", userId: "contract_sticky" }).expect(200);
      const again = await evaluate({ flagKey: "contract_basic", goalEvent: "signup", userId: "contract_sticky" }).expect(200);
      expectMatches(EvaluateResponseSchema, again.body);
      expect(again.body.variant).toBe(first.body.variant);
    });

    it("/v1/evaluate: visitor outside the targeting rules", async () => {
      const res = await evaluate({
        flagKey: "contract_targeted",
        goalEvent: "purchase",
        attributes: { country: "FR" },
      }).expect(200);
      expectMatches(EvaluateResponseSchema, res.body);
      expect(res.body.targeted).toBe(false);
    });

    it("/v1/evaluate: completed experiment", async () => {
      const res = await evaluate({ flagKey: "contract_completed", goalEvent: "purchase" }).expect(200);
      expectMatches(EvaluateResponseSchema, res.body);
      expect(res.body).toMatchObject({ completed: true, winningVariant: "variant_b", rolloutStrategy: "all" });
    });

    it("/v1/track", async () => {
      const res = await request(app)
        .post("/api/flagpilot/v1/track")
        .set("x-api-key", apiKey)
        .send({ eventName: "purchase", userId: "contract_user", eventId: "contract_evt_1" })
        .expect(200);
      expectMatches(TrackResponseSchema, res.body);
    });

    it("/v1/identify", async () => {
      const evaluated = await evaluate({ flagKey: "contract_basic", goalEvent: "purchase" }).expect(200);
      const res = await request(app)
        .post("/api/flagpilot/v1/identify")
        .set("x-api-key", apiKey)
        .send({ userId: "contract_identified", anonymousId: evaluated.body.anonUserId })
        .expect(200);
      expectMatches(IdentifyResponseSchema, res.body);
      expect(res.body.mergedCount).toBe(1);
    });

    it.each([
      [401, () => request(app).post("/api/flagpilot/v1/evaluate").set("x-api-key", "fp_proj_unknown").send({ flagKey: "contract_basic", goalEvent: "purchase" })],
      [404, () => evaluate({ flagKey: "does_not_exist", goalEvent: "purchase" })],
      [400, () => request(app).post("/api/flagpilot/v1/track").set("x-api-key", apiKey).send({ eventName: "purchase" })],
    ])("error %s uses the documented error shape", async (status, send) => {
      const res = await send();
      expect(res.status).toBe(status);
      expectMatches(ErrorResponseSchema, res.body);
    });
  });
});
