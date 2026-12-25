import { getGoogleAccessToken } from '@/lib/auth';

// Same model on both the free Gemini API and Vertex AI.
export const GEMINI_MODEL = process.env.GEMINI_MODEL || 'gemini-2.5-flash';

export type GeminiResult =
  | { ok: true; value: unknown }
  | { ok: false; status: number; code?: 'NO_KEY'; message: string };

// Sends one instruction to Gemini and returns its JSON answer, shaped by
// `schema` (a Gemini responseSchema).
// 1) A Google AI Studio key uses the free tier.
// 2) Otherwise, Vertex AI with the same Google login the voices use
//    (billed to that Google Cloud project; well under 1 cent per call).
export async function generateJson(text: string, schema: object, temperature: number): Promise<GeminiResult> {
  const request = JSON.stringify({
    contents: [{ role: 'user', parts: [{ text }] }],
    generationConfig: { responseMimeType: 'application/json', responseSchema: schema, temperature },
  });

  const key = process.env.GEMINI_API_KEY;
  let res: Response;
  try {
    if (key) {
      res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_MODEL}:generateContent`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
        body: request,
      });
    } else {
      const project = process.env.GOOGLE_CLOUD_PROJECT;
      if (!project) {
        return { ok: false, status: 501, code: 'NO_KEY', message: 'Set GEMINI_API_KEY or GOOGLE_CLOUD_PROJECT on the server' };
      }
      const token = await getGoogleAccessToken();
      res = await fetch(
        `https://aiplatform.googleapis.com/v1/projects/${project}/locations/global/publishers/google/models/${GEMINI_MODEL}:generateContent`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${token}`,
            'x-goog-user-project': project,
          },
          body: request,
        },
      );
    }
  } catch (e) {
    return { ok: false, status: 502, message: e instanceof Error ? e.message : 'Could not reach Gemini' };
  }

  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    return { ok: false, status: res.status, message: data.error?.message || `Gemini request failed (${res.status})` };
  }
  try {
    return { ok: true, value: JSON.parse(data.candidates?.[0]?.content?.parts?.[0]?.text ?? '') };
  } catch {
    return { ok: false, status: 502, message: 'Gemini returned an unexpected answer; try again' };
  }
}
