/**
 * Request and response shapes for the public FlagPilot SDK endpoints (/api/flagpilot/v1/*).
 *
 * These schemas are the single source of truth for that contract:
 * - the router validates incoming requests with them (see validateBody in routers/flagpilot/sdk.ts),
 * - the OpenAPI document is generated from them (src/openapi/flagpilotV1Spec.ts),
 * - the React SDK's types are generated from that document,
 * - the contract tests check real responses against them.
 *
 * Changing a schema here changes the public API. Run `npm run openapi:generate` afterwards and
 * commit the regenerated backend/openapi/flagpilot-v1.json.
 */
import { extendZodWithOpenApi } from "@asteasolutions/zod-to-openapi";
import { z } from "zod";

extendZodWithOpenApi(z);

export const MAX_ATTRIBUTE_KEYS = 50;
export const MAX_ATTRIBUTE_VALUE_LENGTH = 256;
export const MAX_USER_ID_LENGTH = 256;
const ATTRIBUTE_KEY_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;

export type AttributeValue = string | number | boolean | null;

/**
 * Keeps only flat, bounded attributes before they are stored on evaluation logs: at most
 * MAX_ATTRIBUTE_KEYS keys, keys made of letters/digits/_/- (so no `$` or `.` operators or paths),
 * and scalar values with strings up to MAX_ATTRIBUTE_VALUE_LENGTH characters. Anything else is dropped.
 */
export function sanitizeAttributes(raw: unknown): Record<string, AttributeValue> {
  const clean: Record<string, AttributeValue> = {};
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return clean;

  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (Object.keys(clean).length >= MAX_ATTRIBUTE_KEYS) break;
    if (!ATTRIBUTE_KEY_PATTERN.test(key)) continue;

    if (value === null || typeof value === "boolean") {
      clean[key] = value;
    } else if (typeof value === "number" && Number.isFinite(value)) {
      clean[key] = value;
    } else if (typeof value === "string" && value.length <= MAX_ATTRIBUTE_VALUE_LENGTH) {
      clean[key] = value;
    }
  }
  return clean;
}

// ---------------------------------------------------------------------------
// Shared pieces
// ---------------------------------------------------------------------------

const AttributeValueSchema = z
  .union([z.string().max(MAX_ATTRIBUTE_VALUE_LENGTH), z.number(), z.boolean()])
  .nullable()
  .openapi("FlagpilotAttributeValue");

/**
 * Attributes are cleaned rather than rejected, so an SDK sending an unsupported value
 * (an array, a nested object, a long string) still gets a flag back.
 */
export const AttributesSchema = z
  .preprocess(
    (raw) => (raw === undefined || raw === null ? undefined : sanitizeAttributes(raw)),
    z.record(AttributeValueSchema).optional()
  )
  .openapi("FlagpilotAttributes", {
    description:
      `Flat map of user attributes used for audience targeting and stored on the user's assignment. ` +
      `Keys must match ${ATTRIBUTE_KEY_PATTERN.source}; values must be strings (max ` +
      `${MAX_ATTRIBUTE_VALUE_LENGTH} chars), finite numbers, booleans or null. At most ` +
      `${MAX_ATTRIBUTE_KEYS} keys are kept. Entries that don't fit are silently dropped, not rejected.`,
    example: { plan: "pro", country: "US", seats: 5 },
  });

const UserIdSchema = z
  .string()
  .max(MAX_USER_ID_LENGTH)
  .nullable()
  .optional()
  .openapi({
    description:
      "Your application's id for the signed-in user. Can also be sent in the `x-user-id` header " +
      "(the body wins). Must not start with the reserved `anon_` prefix. Empty or null means anonymous.",
    example: "user_42",
  });

const KeyString = (max: number) => z.string().trim().min(1).max(max);

export const ErrorResponseSchema = z
  .object({
    error: z.string().openapi({ example: "Invalid API Key" }),
  })
  .openapi("FlagpilotError");

// ---------------------------------------------------------------------------
// POST /v1/evaluate
// ---------------------------------------------------------------------------

export const EvaluateRequestSchema = z
  .object({
    flagKey: KeyString(128).openapi({ description: "Key of the flag to evaluate.", example: "checkout_button" }),
    goalEvent: KeyString(128).openapi({
      description:
        "Conversion goal this evaluation is measured against. Each (user, flag, goalEvent) gets its own sticky assignment.",
      example: "purchase",
    }),
    userId: UserIdSchema,
    attributes: AttributesSchema,
  })
  .openapi("FlagpilotEvaluateRequest");

export const EvaluateResponseSchema = z
  .object({
    variant: z.string().openapi({ description: "Key of the variant served.", example: "variant_b" }),
    value: z.any().openapi({
      description: "The variant's configured value (any JSON value).",
      example: { color: "green" },
    }),
    anonUserId: z.string().openapi({
      description:
        "Anonymous id for this visitor. Persist it and send it back in `x-anon-user-id` on later calls.",
      example: "anon_3f1c2a9e-7b1d-4c55-9a51-0d6c2e8b9f10",
    }),
    userId: z.string().optional().openapi({
      description: "Id the assignment is stored under: the caller's userId, or the anonymous id.",
    }),
    targeted: z.literal(false).optional().openapi({
      description:
        "Present (false) when the visitor did not match the flag's targeting rules. They get the first variant and are not enrolled.",
    }),
    completed: z.literal(true).optional().openapi({
      description: "Present (true) when the experiment has ended and a winner was declared.",
    }),
    winningVariant: z.string().optional().openapi({ description: "Winning variant key, for completed experiments." }),
    rolloutStrategy: z.enum(["all", "preserve_existing"]).optional().openapi({
      description:
        "For completed experiments: `all` serves the winner to everyone; `preserve_existing` keeps returning users on their old variant.",
    }),
  })
  .openapi("FlagpilotEvaluateResponse");

// ---------------------------------------------------------------------------
// POST /v1/track
// ---------------------------------------------------------------------------

export const TrackRequestSchema = z
  .object({
    eventName: KeyString(128).openapi({ description: "Name of the conversion goal.", example: "purchase" }),
    eventId: KeyString(128).nullable().optional().openapi({
      description:
        "Client-generated id for this event. Retries with the same id within 24 hours are counted once.",
      example: "evt_01HZX3K8Q2",
    }),
    userId: UserIdSchema,
    attributes: AttributesSchema.openapi({ description: "Accepted for SDK compatibility; currently ignored." }),
  })
  .openapi("FlagpilotTrackRequest");

export const TrackResponseSchema = z
  .object({
    status: z.literal("queued"),
  })
  .openapi("FlagpilotTrackResponse");

// ---------------------------------------------------------------------------
// POST /v1/identify
// ---------------------------------------------------------------------------

export const IdentifyRequestSchema = z
  .object({
    userId: UserIdSchema.openapi({
      description:
        "Id of the signed-in user to link the anonymous visitor to. Required (here or in `x-user-id`). Must not start with `anon_`.",
      example: "user_42",
    }),
    anonymousId: z.string().max(200).nullable().optional().openapi({
      description:
        "Anonymous id returned by /v1/evaluate. Falls back to the `x-anon-user-id` header or `af_anon_id` cookie when missing or not of the form `anon_<id>`.",
      example: "anon_3f1c2a9e-7b1d-4c55-9a51-0d6c2e8b9f10",
    }),
    attributes: AttributesSchema,
  })
  .openapi("FlagpilotIdentifyRequest");

export const IdentifyResponseSchema = z
  .object({
    status: z.literal("success"),
    mergedCount: z.number().int().min(0).openapi({
      description: "Number of anonymous assignments moved to the user.",
    }),
  })
  .openapi("FlagpilotIdentifyResponse");

export type EvaluateRequest = z.infer<typeof EvaluateRequestSchema>;
export type TrackRequest = z.infer<typeof TrackRequestSchema>;
export type IdentifyRequest = z.infer<typeof IdentifyRequestSchema>;
