import { requestSignal, throwIfDubAborted } from "./dubAbort";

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

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

interface GeminiPart {
  text?: string;
  inlineData?: { mimeType: string; data: string };
}

const callModel = async (model: string, apiKey: string, parts: GeminiPart[]) => {
  const response = await fetch(
    `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-goog-api-key": apiKey },
      body: JSON.stringify({
        contents: [{ parts }],
        generationConfig: {
          responseMimeType: "application/json",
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
export const geminiJson = async <T>(parts: GeminiPart[]): Promise<T> => {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) throw new Error("GEMINI_API_KEY is not set");

  let lastError = "no attempt made";
  for (const model of GEMINI_MODELS) {
    for (let attempt = 1; attempt <= ATTEMPTS_PER_MODEL; attempt++) {
      const { status, ok, data } = await callModel(model, apiKey, parts);
      if (ok) {
        const text: string | undefined = data?.candidates?.[0]?.content?.parts
          ?.map((p: GeminiPart) => p.text ?? "")
          .join("");
        if (!text) throw new Error("Gemini returned an empty reply");
        return JSON.parse(text) as T;
      }
      lastError = `${model} (${status}): ${data?.error?.message ?? "unknown error"}`;
      if (!RETRYABLE.has(status)) throw new Error(`Gemini request failed: ${lastError}`);
      console.warn(`Gemini busy, retrying: ${lastError}`);
      await sleep(1000 * 2 ** (attempt - 1));
      throwIfDubAborted();
    }
  }
  throw new Error(`Gemini request failed: ${lastError}`);
};
