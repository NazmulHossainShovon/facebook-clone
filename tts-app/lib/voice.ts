// The one fixed narrator voice for every video: Charon on Gemini 3.1 Flash TTS
// (chosen by ear, Dec 2026) with a neutral documentary prompt and, since
// 2027-01-01, a Dhaka accent. There is no setting for it on purpose: change it
// here in code.
//
// Lessons from testing (keep in mind before changing the prompt):
// - Keep the prompt plain. The first long "audio profile / scene / director's
//   notes" prompt made Vertex AI refuse about 1 paragraph in 4 with "the input
//   text or prompt violates Vertex AI's usage guidelines".
// - Words like "intimate", "softer", "quiet room at night", or "low, slow,
//   grave" make the voice airy and whispery at sentence endings. Asking for a
//   projected voice with steady energy keeps it solid.
// - "Neutral, factual, report the events" keeps the emotion down.
// - Each paragraph is a separate take, so tone can still differ a little
//   between cards; regenerate a card that sounds off.

export const VOICE_NAME = 'Charon';
export const VOICE_MODEL = 'gemini-3.1-flash-tts-preview';
export const VOICE_LANGUAGE = 'bn-bd';

// The accent is asked for in the prompt: 'bn-bd' alone still gave a Kolkata
// accent. So it names the city, the kind of speaker, what to avoid and the
// sounds that differ between Dhaka and Kolkata.
export const VOICE_PROMPT =
  'Read the following text aloud in Bangladeshi Bangla, as a male news presenter and documentary narrator born and raised in Dhaka, Bangladesh. Accent: standard Bangladeshi Bangla (Dhaka promito), exactly as heard on Bangladeshi television news. Not an Indian, Kolkata or West Bengal accent: flat, plain Dhaka intonation without the Kolkata sing-song lilt; vowels open and relaxed, not rounded; nasal vowels very light; স in Arabic and foreign words as a clear "s", and জ / য in Arabic names close to "z". Voice: a deep, rich baritone, solid, strong and clearly projected. Tone: calm, neutral and matter-of-fact; report the events, do not perform them. Steady energy from the first word to the last word of every sentence. Measured pace, crisp clear pronunciation. No whispering, no breathiness, no fading at sentence endings.';

// Used only when Vertex AI refuses a paragraph twice with VOICE_PROMPT.
export const FALLBACK_VOICE_PROMPT =
  'Read aloud in standard Bangladeshi Bangla with a Dhaka accent, in a deep, calm, clear documentary narrator voice.';

// Women Companions and other women often written with (রা.), so the honorific
// is read as "আনহা" for them.
const WOMEN = /(ফাতেমা|ফাতিমা|খাদিজা|খাদিজাহ|আয়েশা|আয়িশা|আইশা|হাফসা|জয়নব|যয়নব|উম্মে|উম্মুল|আসমা|সুমাইয়া|সুমাইয়্যা|রুকাইয়া|উম্মু|হালিমা|আমেনা|আমিনা|হাজেরা|হাজরা|মারিয়াম|মরিয়ম|সাফিয়া|জুওয়াইরিয়া|মাইমুনা|সাওদা|নুসাইবা|খানসা)\S*\s*$/;

const HONORIFICS: Record<string, string> = {
  সা: 'সাল্লাল্লাহু আলাইহি ওয়া সাল্লাম',
  স: 'সাল্লাল্লাহু আলাইহি ওয়া সাল্লাম',
  আ: 'আলাইহিস সালাম',
  রহ: 'রাহিমাহুল্লাহ',
};

function honorific(key: string, before: string) {
  if (key === 'রা') return WOMEN.test(before) ? 'রাদিয়াল্লাহু আনহা' : 'রাদিয়াল্লাহু আনহু';
  return HONORIFICS[key];
}

// Writes out the short honorifics a voice reads badly: (সা.), ﷺ, (রা.), (আ.),
// (রহ.) and their ঃ / : / bare forms. Only the spoken text changes; the script
// on screen stays as she wrote it.
export function speakable(text: string) {
  let out = text.replace(/\s*ﷺ/g, ' সাল্লাল্লাহু আলাইহি ওয়া সাল্লাম');
  // "(সা.)", "(সাঃ)", "( রা: )", "(রহ.)" …
  out = out.replace(/\s*\(\s*(সা|স|রা|আ|রহ)\s*[.ঃ:]?\s*\)/g, (_m, key: string, offset: number, all: string) =>
    ` ${honorific(key, all.slice(0, offset))}`,
  );
  // Bare "সাঃ", "রাঃ", "আঃ", "রহঃ" (with ঃ or a dot) after a space.
  out = out.replace(/(^|\s)(সা|রা|আ|রহ)[ঃ.](?=[\s,।!?;:'"’”)\-–—]|$)/g, (_m, lead: string, key: string, offset: number, all: string) =>
    `${lead}${honorific(key, all.slice(0, offset + lead.length))}`,
  );
  return out.replace(/ {2,}/g, ' ').trim();
}
