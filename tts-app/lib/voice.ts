// Voice defaults for Gemini-TTS, written for Islamic stories, biographies and
// history told in Bengali.
//
// Keep these prompts short and plain. A long "audio profile / scene /
// director's notes" prompt (the first version, kept below in
// OLD_DEFAULT_VOICE_PROMPTS) made Vertex AI refuse about 1 paragraph in 4 with
// "the input text or prompt violates Vertex AI's usage guidelines", and its
// "intimate, softer, quiet room at night" wording made the voice airy and
// whispery at the end of sentences. These short prompts passed 54 of 54 test
// paragraphs.

const COMMON =
  'Use a full, clear, resonant chest voice with steady volume, at a calm, unhurried pace. Say every sentence fully voiced to its last word: no whispering, no breathy or airy sounds, no trailing off at the end of sentences.';

const STORY_PROMPT: string = `Read the following Bengali text aloud like an experienced storyteller narrating a story documentary, warm and sincere. ${COMMON} Show emotion through pace and pauses, not by dropping the voice. Pronounce Arabic and Islamic words clearly and correctly.`;

const HISTORY_PROMPT: string = `Read the following Bengali text aloud like an experienced narrator of a history documentary, calm and confident. ${COMMON} Slow down slightly at important moments instead of dropping the voice. Pronounce names, places and Arabic words clearly and correctly.`;

// Used only when Vertex AI refuses a paragraph twice with the saved prompt.
export const FALLBACK_VOICE_PROMPT = 'Read aloud in a warm, clear, confident storyteller voice.';

// The first storyteller prompts (Dec 2026), kept so saved settings using them
// switch to the new ones.
const OLD_PROFILE_AND_SCENE = [
  'AUDIO PROFILE: A seasoned, middle-aged Bangladeshi storyteller telling an Islamic story to a family audience, like a respected elder telling a story to the family after Isha prayer. Native speaker of standard Bangladeshi Bengali (প্রমিত বাংলা). Not a news anchor, not an announcer, not an advertisement voice.',
  'SCENE: A quiet room at night. Adults and families are listening on a phone or TV. They want to feel the story, not be lectured.',
].join('\n');

const OLD_COMMON_NOTES = [
  'Pace: unhurried, a little slower than normal conversation. Natural short pauses at commas, a longer breath before a turning point and after an emotional line. Vary the rhythm; do not read every sentence with the same melody.',
  'Continuity: this text is one paragraph from the middle of a longer story. Continue as if the previous paragraph has just ended: no fresh "introduction" tone at the start, and no final closing fall at the end unless the story ends here.',
  'Pronunciation: say Arabic and Islamic words with correct, gentle Arabic pronunciation, the way Bangladeshi Muslims say them: আল্লাহ, সুবহানাল্লাহ, আলহামদুলিল্লাহ, ইনশাআল্লাহ, সাল্লাল্লাহু আলাইহি ওয়া সাল্লাম, আলাইহিস সালাম, রাদিয়াল্লাহু আনহু. Say holy names with respect and a slight softening.',
  'Never read the words in square brackets aloud.',
].join('\n');

const OLD_STORY_STYLE =
  'Style: warm, sincere, intimate storytelling, as if speaking to one person sitting close. Let the emotion follow the meaning of each sentence: calm when describing a place, slower and lower when tension builds, softer and gentler at sad or moving moments, quietly firm when giving the lesson. Never theatrical, never shouting, never sing-song.';

const OLD_HISTORY_STYLE =
  'Style: a thoughtful documentary storyteller: calm authority and quiet wonder, like a good history teacher who loves the subject. Clear and grounded when giving facts, names and places; slower and more dramatic at battles, trials and turning points; respectful and moved when speaking of the Prophets and Companions. Never theatrical, never shouting.';

const oldBuild = (style: string) => `${OLD_PROFILE_AND_SCENE}\nDIRECTOR'S NOTES:\n${style}\n${OLD_COMMON_NOTES}`;

// Ready-made voice prompts she can pick in Settings.
export const VOICE_PROMPTS = {
  story: { label: 'Moral stories', prompt: STORY_PROMPT },
  history: { label: 'Biography & history', prompt: HISTORY_PROMPT },
} as const;

export const DEFAULT_VOICE_PROMPT = VOICE_PROMPTS.story.prompt;
export const DEFAULT_VOICE_NAME = 'Charon';

// Earlier defaults: saved settings still on these switch to the new ones.
export const OLD_DEFAULT_VOICE_PROMPTS = [
  'Read aloud in a warm, welcoming tone.',
  oldBuild(OLD_STORY_STYLE),
  oldBuild(OLD_HISTORY_STYLE),
];
export const OLD_DEFAULT_VOICE_NAMES = ['Zubenelgenubi'];

// Gemini-TTS voices that suit storytelling (Google's own one-word descriptions).
export const STORYTELLER_VOICES = [
  { name: 'Charon', note: 'male, informative' },
  { name: 'Algieba', note: 'male, smooth' },
  { name: 'Gacrux', note: 'male, mature' },
  { name: 'Sadaltager', note: 'male, knowledgeable' },
  { name: 'Sulafat', note: 'female, warm' },
  { name: 'Vindemiatrix', note: 'female, gentle' },
  { name: 'Achernar', note: 'female, soft' },
];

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
