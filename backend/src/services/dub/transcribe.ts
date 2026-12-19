// Speech to text with timings. Replaces AssemblyAI.
// - Groq's hosted Whisper (free tier, no card) when GROQ_API_KEY is set: accurate timings.
// - Otherwise Gemini: works with the key we already have, but timings can be off by ~1 s.
import fs from "fs";
import { geminiJson, SERVICE_BUSY_MESSAGE } from "./gemini";
import { DubError } from "./dubErrors";
import { requestSignal } from "./dubAbort";

// What the voice in the audio is: talking we can dub, singing (a song), or no voice at all
export type VoiceContent = "speech" | "singing" | "none";

export interface Transcript {
  content: VoiceContent;
  segments: Segment[];
}

export interface Segment {
  start: number; // seconds
  end: number; // seconds
  text: string;
}

// Groq segments more likely than this to be non-speech are dropped
const NO_SPEECH_LIMIT = 0.6;

const GROQ_MODEL = process.env.GROQ_WHISPER_MODEL || "whisper-large-v3-turbo";

const transcribeWithGroq = async (audioFile: string, apiKey: string): Promise<Segment[]> => {
  const form = new FormData();
  form.append("file", new Blob([fs.readFileSync(audioFile)], { type: "audio/mpeg" }), "audio.mp3");
  form.append("model", GROQ_MODEL);
  form.append("response_format", "verbose_json");
  form.append("timestamp_granularities[]", "segment");

  const response = await fetch("https://api.groq.com/openai/v1/audio/transcriptions", {
    method: "POST",
    headers: { Authorization: `Bearer ${apiKey}` },
    body: form,
    signal: requestSignal(180_000),
  });
  const data: any = await response.json().catch(() => ({}));
  if (response.status === 429) throw new DubError(SERVICE_BUSY_MESSAGE, 503);
  if (!response.ok) {
    throw new Error(`Groq transcription failed (${response.status}): ${data?.error?.message ?? "unknown error"}`);
  }
  return (data.segments ?? [])
    // Whisper scores each segment for "probably not speech" (music, noise); drop the likely ones
    .filter((s: any) => !(Number(s.no_speech_prob) > NO_SPEECH_LIMIT))
    .map((s: any) => ({
      start: Number(s.start),
      end: Number(s.end),
      text: String(s.text ?? "").trim(),
    }));
};

const CONTENT_RULES =
  '"content" is "speech" when people talk, even over background music; ' +
  '"singing" when the voice is mostly singing, like a song or music video; ' +
  '"none" when there is no human voice (only music, noise or silence).';

const audioPart = (audioFile: string) => ({
  inlineData: { mimeType: "audio/mp3", data: fs.readFileSync(audioFile).toString("base64") },
});

const CONTENT_SCHEMA = { type: "STRING", enum: ["speech", "singing", "none"] };
const TRANSCRIPT_SCHEMA = {
  type: "OBJECT",
  properties: {
    content: CONTENT_SCHEMA,
    segments: {
      type: "ARRAY",
      items: {
        type: "OBJECT",
        properties: { start: { type: "NUMBER" }, end: { type: "NUMBER" }, text: { type: "STRING" } },
        required: ["start", "end", "text"],
        propertyOrdering: ["start", "end", "text"],
      },
    },
  },
  required: ["content", "segments"],
  propertyOrdering: ["content", "segments"],
};
const CLASSIFY_SCHEMA = { type: "OBJECT", properties: { content: CONTENT_SCHEMA }, required: ["content"] };

const toContent = (value: unknown): VoiceContent =>
  value === "singing" || value === "none" ? value : "speech";

const transcribeWithGemini = async (audioFile: string): Promise<Transcript> => {
  const reply = await geminiJson<{ content?: string; segments?: Segment[] }>([
    audioPart(audioFile),
    {
      text:
        "Transcribe the speech in this audio, in its original language. Split it into sentences. " +
        "For each sentence give its start and end time in seconds (with decimals) from the beginning of the audio. " +
        'Reply with JSON only: {"content": "speech" | "singing" | "none", "segments": [{"start": number, "end": number, "text": string}]}. ' +
        CONTENT_RULES +
        " Only transcribe words that are spoken. Do not guess or invent words. " +
        'If content is "singing" or "none", segments is [].',
    },
  ], TRANSCRIPT_SCHEMA);
  if (!reply || !Array.isArray(reply.segments)) throw new Error("Gemini transcription was not in the expected form");
  return {
    content: toContent(reply.content),
    segments: reply.segments.map((s) => ({ start: Number(s.start), end: Number(s.end), text: String(s.text ?? "").trim() })),
  };
};

// Whisper writes down sung lyrics like speech, so ask Gemini whether the voice is singing
const classifyWithGemini = async (audioFile: string): Promise<VoiceContent> => {
  const reply = await geminiJson<{ content?: string }>([
    audioPart(audioFile),
    { text: 'What kind of human voice is in this audio? Reply with JSON only: {"content": "speech" | "singing" | "none"}. ' + CONTENT_RULES },
  ], CLASSIFY_SCHEMA);
  return toContent(reply?.content);
};

/**
 * Transcribes an audio file into timed segments (sorted, empty ones dropped),
 * and says whether the voice is talking, singing or absent
 */
export const transcribe = async (audioFile: string): Promise<Transcript> => {
  const groqKey = process.env.GROQ_API_KEY;
  let transcript: Transcript;
  if (groqKey) {
    const segments = await transcribeWithGroq(audioFile, groqKey);
    transcript = { content: segments.length ? await classifyWithGemini(audioFile) : "none", segments };
  } else {
    transcript = await transcribeWithGemini(audioFile);
  }

  return {
    content: transcript.content,
    segments: transcript.segments
      .filter((s) => s.text && Number.isFinite(s.start) && Number.isFinite(s.end) && s.end > s.start)
      .sort((a, b) => a.start - b.start),
  };
};
