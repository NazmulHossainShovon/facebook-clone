import { requestSignal, throwIfDubAborted } from "./dubAbort";
import { DubError } from "./dubErrors";

// Small client for the Gemini API (Google AI Studio free tier, no card needed).
// Used for translation, and for transcription when no Groq key is set.

// "-latest" aliases keep working when Google retires a model version.
// Lite first: much faster, and good enough for translation and timed transcripts.
// The bigger model is the fallback when lite is overloaded.
const GEMINI_MODELS = [
  process.env.GEMINI_DUB_MODEL || "gemini-flash-lite-latest",
  "gemini-flash-latest",
];
const ATTEMPTS_PER_MODEL = 3;
// Overloaded or rate limited: worth trying again
const RETRYABLE = new Set([429, 500, 502, 503, 504]);

// Longest wait we accept when Google says "try again in N seconds"
const MAX_RETRY_DELAY_MS = 60_000;

export const DAILY_LIMIT_MESSAGE =
  "The dubbing service has used up its free daily limit. You were not charged; please try again tomorrow.";
export const SERVICE_BUSY_MESSAGE =
  "The dubbing service is busy right now. You were not charged; please try again in a few minutes.";

// A 429 lists which quota ran out; "PerDay" ones only reset the next day
const isDailyLimit = (data: any) =>
  (data?.error?.details ?? []).some((detail: any) =>
    (detail?.violations ?? []).some((v: any) => String(v?.quotaId ?? "").includes("PerDay"))
  );

// A 429 may say how long to wait, as "RetryInfo" with retryDelay like "37s"
const retryDelayMs = (data: any): number | undefined => {
  const info = (data?.error?.details ?? []).find((d: any) => d?.retryDelay);
  const seconds = parseFloat(String(info?.retryDelay ?? ""));
  return Number.isFinite(seconds) ? seconds * 1000 : undefined;
};

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

interface GeminiPart {
  text?: string;
  inlineData?: { mimeType: string; data: string };
}

/** The shape the reply must have (Gemini's OpenAPI-style schema: OBJECT, ARRAY, STRING, NUMBER, enum, required) */
export type GeminiSchema = Record<string, unknown>;

const callModel = async (model: string, apiKey: string, parts: GeminiPart[], schema?: GeminiSchema) => {
  const response = await fetch(
    `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-goog-api-key": apiKey },
      body: JSON.stringify({
        contents: [{ parts }],
        generationConfig: {
          responseMimeType: "application/json",
          // Makes Gemini reply in exactly this shape, so no field goes missing
          ...(schema && { responseSchema: schema }),
          temperature: 0.2,
          // Little thinking: these are simple tasks and thinking makes replies much slower
          thinkingConfig: { thinkingLevel: "low" },
        },
      }),
      signal: requestSignal(180_000),
    }
  );
  const data: any = await response.json().catch(() => ({}));
  return { status: response.status, ok: response.ok, data };
};

/**
 * Sends one prompt and parses the reply as JSON.
 * Retries when the model is overloaded, then falls back to the next model.
 */
export const geminiJson = async <T>(parts: GeminiPart[], schema?: GeminiSchema): Promise<T> => {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) throw new Error("GEMINI_API_KEY is not set");

  let lastError = "no attempt made";
  let lastStatus = 0;
  let allDaily = true; // every model refused because its daily limit is used up
  for (const model of GEMINI_MODELS) {
    for (let attempt = 1; attempt <= ATTEMPTS_PER_MODEL; attempt++) {
      const { status, ok, data } = await callModel(model, apiKey, parts, schema);
      if (ok) {
        const text: string | undefined = data?.candidates?.[0]?.content?.parts
          ?.map((p: GeminiPart) => p.text ?? "")
          .join("");
        if (!text) throw new Error("Gemini returned an empty reply");
        return JSON.parse(text) as T;
      }
      lastStatus = status;
      lastError = `${model} (${status}): ${data?.error?.message ?? "unknown error"}`;
      if (!RETRYABLE.has(status)) throw new Error(`Gemini request failed: ${lastError}`);
      // Each model has its own daily limit: move on to the next model
      if (status === 429 && isDailyLimit(data)) {
        console.warn(`Gemini daily limit reached: ${lastError}`);
        break;
      }
      allDaily = false;
      const delay = Math.min(retryDelayMs(data) ?? 1000 * 2 ** (attempt - 1), MAX_RETRY_DELAY_MS);
      console.warn(`Gemini busy, retrying in ${Math.round(delay / 1000)}s: ${lastError}`);
      await sleep(delay);
      throwIfDubAborted();
    }
  }
  console.error(`Gemini request failed: ${lastError}`);
  if (allDaily) throw new DubError(DAILY_LIMIT_MESSAGE, 503);
  if (lastStatus === 429 || lastStatus >= 500) throw new DubError(SERVICE_BUSY_MESSAGE, 503);
  throw new Error(`Gemini request failed: ${lastError}`);
};
