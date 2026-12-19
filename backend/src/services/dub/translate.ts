// Translation with Gemini (free tier). Replaces AWS Translate.
import { geminiJson } from "./gemini";

const BATCH_SIZE = 80;

const LANGUAGE_NAMES: Record<string, string> = {
  en: "English", es: "Spanish", fr: "French", de: "German", it: "Italian",
  pt: "Portuguese (Brazil)", ja: "Japanese", ko: "Korean", zh: "Simplified Chinese",
  ar: "Arabic", hi: "Hindi", tr: "Turkish", ru: "Russian", pl: "Polish", nl: "Dutch",
};

const translateBatch = async (texts: string[], language: string): Promise<string[]> => {
  const prompt =
    `Translate each line of this JSON array into ${language}. ` +
    "These are consecutive lines of speech from one video, to be read aloud by a voice-over, " +
    "so keep each translation about as long as the original and natural to say. " +
    "Return a JSON array of strings with exactly the same number of items, in the same order. " +
    "Do not merge, split or skip lines.\n\n" +
    JSON.stringify(texts);

  // One retry: the model occasionally returns the wrong number of items
  for (let attempt = 1; attempt <= 2; attempt++) {
    const result = await geminiJson<unknown>([{ text: prompt }], { type: "ARRAY", items: { type: "STRING" } });
    if (Array.isArray(result) && result.length === texts.length) {
      return result.map((t) => String(t ?? "").trim());
    }
    console.warn(`Translation returned ${Array.isArray(result) ? result.length : "no"} items for ${texts.length}, attempt ${attempt}`);
  }
  throw new Error("Translation did not return one line per segment");
};

/**
 * Translates every text into the target language, keeping the order
 */
export const translateAll = async (texts: string[], targetLanguage: string): Promise<string[]> => {
  const language = LANGUAGE_NAMES[targetLanguage] ?? targetLanguage;
  const out: string[] = [];
  for (let i = 0; i < texts.length; i += BATCH_SIZE) {
    out.push(...(await translateBatch(texts.slice(i, i + BATCH_SIZE), language)));
  }
  return out;
};
