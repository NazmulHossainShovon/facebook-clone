import type { components } from "./generated/flagpilotApi";

// Wire types come from the backend's OpenAPI spec (src/generated, `npm run generate:types`).
// Don't hand-edit request/response shapes here; change the backend schemas and regenerate.
type ApiSchemas = components["schemas"];

/**
 * Flat attributes for targeting. `undefined` entries are allowed locally and dropped by JSON.
 * Arrays and nested objects aren't supported by the API (it ignores them), so they're not allowed here.
 */
export type UserAttributes = Record<string, ApiSchemas["FlagpilotAttributeValue"] | undefined>;

export type AutoFlagClientConfig = {
  apiKey: string;
  baseUrl?: string;
  defaultAttributes?: UserAttributes;
};

export type EvaluateResponse = ApiSchemas["FlagpilotEvaluateResponse"];
export type EvaluateRequest = ApiSchemas["FlagpilotEvaluateRequest"];
export type TrackRequest = ApiSchemas["FlagpilotTrackRequest"];
export type IdentifyRequest = ApiSchemas["FlagpilotIdentifyRequest"];
export type FlagpilotErrorResponse = ApiSchemas["FlagpilotError"];

export type UseFlagResult<T> = {
  value: T;
  isLoading: boolean;
  refetch: () => Promise<void>;
};

export type UserIdentifyInput = string | { id: string };

export type EvaluateOptions = {
  attributes?: UserAttributes;
};

export type TrackGoalOptions = {
  eventId?: string;
  attributes?: UserAttributes;
};
