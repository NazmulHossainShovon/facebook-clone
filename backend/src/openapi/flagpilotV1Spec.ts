/**
 * Builds the OpenAPI document for the public FlagPilot SDK endpoints from the zod schemas in
 * src/schemas/flagpilotV1Schemas.ts. The generated file is committed at
 * backend/openapi/flagpilot-v1.json (`npm run openapi:generate`) and served at
 * GET /api/flagpilot/v1/openapi.json.
 *
 * Keep this module free of side effects (no DB/Redis imports): the generator script loads it on its own.
 */
import { OpenAPIRegistry, OpenApiGeneratorV31, ResponseConfig } from "@asteasolutions/zod-to-openapi";
import { z } from "zod";
import {
  ErrorResponseSchema,
  EvaluateRequestSchema,
  EvaluateResponseSchema,
  IdentifyRequestSchema,
  IdentifyResponseSchema,
  TrackRequestSchema,
  TrackResponseSchema,
} from "../schemas/flagpilotV1Schemas";

export const FLAGPILOT_V1_API_VERSION = "1.0.0";

function buildRegistry(): OpenAPIRegistry {
  const registry = new OpenAPIRegistry();

  const apiKeyAuth = registry.registerComponent("securitySchemes", "ApiKeyAuth", {
    type: "apiKey",
    in: "header",
    name: "x-api-key",
    description:
      "Project API key (`fp_proj_...`) from the FlagPilot dashboard. It is shipped to browsers, so treat it as public.",
  });

  registry.register("FlagpilotError", ErrorResponseSchema);

  const identityHeaders = z.object({
    "x-user-id": z.string().max(256).optional().openapi({
      description: "Signed-in user id. Used when the body has no `userId`. Must not start with `anon_`.",
    }),
    "x-anon-user-id": z.string().optional().openapi({
      description:
        "Anonymous id previously returned as `anonUserId`. Ignored unless it looks like `anon_<4-128 chars of A-Z a-z 0-9 _ ->`.",
    }),
  });

  const anonCookie = z.object({
    af_anon_id: z.string().optional().openapi({
      description: "Anonymous id cookie set by /v1/evaluate. Used when `x-anon-user-id` is absent.",
    }),
  });

  const error = (description: string): ResponseConfig => ({
    description,
    content: { "application/json": { schema: ErrorResponseSchema } },
  });

  const rateLimitHeaders = {
    RateLimit: {
      description: "Remaining quota for the current window (IETF draft-7 format).",
      schema: { type: "string" as const },
    },
    "RateLimit-Policy": {
      description: "The limit and window that applies.",
      schema: { type: "string" as const },
    },
  };

  const commonErrors: Record<string, ResponseConfig> = {
    "400": error(
      "Invalid request: a field has the wrong type or length, a required field (or the `x-api-key` header) is missing, or `userId` uses the reserved `anon_` prefix."
    ),
    "401": error("Unknown API key."),
    "429": {
      ...error("Rate limit exceeded, per client IP or per API key. Retry after the window resets."),
      headers: rateLimitHeaders,
    },
    "500": error("Unexpected server error."),
  };

  const jsonBody = (schema: z.ZodTypeAny) => ({
    required: true,
    content: { "application/json": { schema } },
  });

  registry.registerPath({
    method: "post",
    path: "/v1/evaluate",
    operationId: "evaluateFlag",
    summary: "Evaluate a flag for a user",
    description:
      "Returns the variant to show. Assignments are sticky per (user, flag, goalEvent): the first call " +
      "picks a variant by the flag's current weights and later calls return the same one. If the caller " +
      "has no anonymous id yet, one is created, returned as `anonUserId` and set in the `af_anon_id` cookie.",
    tags: ["SDK"],
    security: [{ [apiKeyAuth.name]: [] }],
    request: {
      headers: identityHeaders,
      cookies: anonCookie,
      body: jsonBody(EvaluateRequestSchema),
    },
    responses: {
      "200": {
        description: "The variant to serve.",
        headers: {
          "Set-Cookie": {
            description: "`af_anon_id=<id>; Max-Age=31536000; Path=/; HttpOnly; SameSite=Lax`, sent only when a new anonymous id was created.",
            schema: { type: "string" },
          },
        },
        content: { "application/json": { schema: EvaluateResponseSchema } },
      },
      ...commonErrors,
      "404": error("No active or completed flag with this key in the project."),
      "409": error("The user's stored variant was removed from the flag."),
    },
  });

  registry.registerPath({
    method: "post",
    path: "/v1/track",
    operationId: "trackEvent",
    summary: "Record a conversion",
    description:
      "Queues a conversion for every assignment of this user whose goal is `eventName`. Needs a user id " +
      "(body or `x-user-id`) or an anonymous id (`x-anon-user-id` or cookie). Processing is asynchronous.",
    tags: ["SDK"],
    security: [{ [apiKeyAuth.name]: [] }],
    request: {
      headers: identityHeaders,
      cookies: anonCookie,
      body: jsonBody(TrackRequestSchema),
    },
    responses: {
      "200": {
        description: "Accepted for processing (also returned for a repeated `eventId`).",
        content: { "application/json": { schema: TrackResponseSchema } },
      },
      ...commonErrors,
      "503": error("The event could not be queued. Retry with the same `eventId`."),
    },
  });

  registry.registerPath({
    method: "post",
    path: "/v1/identify",
    operationId: "identifyUser",
    summary: "Link an anonymous visitor to a signed-in user",
    description:
      "Moves the anonymous visitor's assignments in this project to `userId`, so they keep their variants " +
      "after signing in. Attributes update the moved assignments; on assignments the user already had, " +
      "only missing keys are filled in.",
    tags: ["SDK"],
    security: [{ [apiKeyAuth.name]: [] }],
    request: {
      headers: identityHeaders,
      cookies: anonCookie,
      body: jsonBody(IdentifyRequestSchema),
    },
    responses: {
      "200": {
        description: "Identity linked.",
        content: { "application/json": { schema: IdentifyResponseSchema } },
      },
      ...commonErrors,
    },
  });

  return registry;
}

export function buildFlagpilotV1OpenApiDocument() {
  const generator = new OpenApiGeneratorV31(buildRegistry().definitions);
  return generator.generateDocument({
    openapi: "3.1.0",
    info: {
      title: "FlagPilot SDK API",
      version: FLAGPILOT_V1_API_VERSION,
      description:
        "Public endpoints used by FlagPilot SDKs to evaluate feature flags / A-B experiments and record conversions. " +
        "All endpoints take a project API key in `x-api-key`. Errors are returned as `{ \"error\": string }`.",
    },
    servers: [{ url: "/api/flagpilot", description: "Relative to the FlagPilot backend host" }],
    tags: [{ name: "SDK", description: "Called from client SDKs (browsers and servers)." }],
  });
}

/** Built once at startup and served as-is. */
export const flagpilotV1OpenApiDocument = buildFlagpilotV1OpenApiDocument();
