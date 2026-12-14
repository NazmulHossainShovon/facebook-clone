// Speech to text with timings. Replaces AssemblyAI.
// - Groq's hosted Whisper (free tier, no card) when GROQ_API_KEY is set: accurate timings.
// - Otherwise Gemini: works with the key we already have, but timings can be off by ~1 s.
import fs from "fs";
import { geminiJson } from "./gemini";
import { requestSignal } from "./dubAbort";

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

const transcribeWithGemini = async (audioFile: string): Promise<Segment[]> => {
  const segments = await geminiJson<Segment[]>([
    { inlineData: { mimeType: "audio/mp3", data: fs.readFileSync(audioFile).toString("base64") } },
    {
      text:
        "Transcribe the speech in this audio, in its original language. Split it into sentences. " +
        "For each sentence give its start and end time in seconds (with decimals) from the beginning of the audio. " +
        'Reply with JSON only: [{"start": number, "end": number, "text": string}]. ' +
        "Only transcribe words that are spoken. Do not guess or invent words. " +
        "If the audio is only music, singing, background noise or silence, reply with [].",
    },
  ]);
  if (!Array.isArray(segments)) throw new Error("Gemini transcription was not a list");
  return segments.map((s) => ({ start: Number(s.start), end: Number(s.end), text: String(s.text ?? "").trim() }));
};

/**
 * Transcribes an audio file into timed segments, sorted, with empty ones dropped
 */
export const transcribe = async (audioFile: string): Promise<Segment[]> => {
  const groqKey = process.env.GROQ_API_KEY;
  const segments = groqKey
    ? await transcribeWithGroq(audioFile, groqKey)
    : await transcribeWithGemini(audioFile);

  return segments
    .filter((s) => s.text && Number.isFinite(s.start) && Number.isFinite(s.end) && s.end > s.start)
    .sort((a, b) => a.start - b.start);
};
