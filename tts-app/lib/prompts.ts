import type { Orientation } from '@/lib/logo';

// The instruction given to the AI that writes one image prompt per voice.
// Also copied to the clipboard when no Gemini key is set, so it can be pasted
// into ChatGPT instead.
// Default look: cinematic semi-realistic painting, like concept art for a
// historical epic film.
export const DEFAULT_STYLE =
  'cinematic semi-realistic digital painting, like concept art for a historical epic film, painterly brushwork, natural human proportions, dramatic directional lighting with soft rim light, atmospheric haze and floating dust, deep shadows and glowing warm highlights, rich earthy palette of sand, ochre, deep teal and burnt orange, shallow depth of field, detailed fabric and textures, emotional storytelling composition';

// Earlier defaults (photorealistic, 3D cartoon, then plain semi-realistic
// painting); saved settings with one of these are upgraded to DEFAULT_STYLE.
export const OLD_DEFAULT_STYLES = [
  'photorealistic, cinematic lighting',
  'stylized 3D cartoon, like a modern animated movie or video game, soft lighting, vibrant colors',
  'semi-realistic digital painting, painterly illustration with natural human proportions, soft visible brush texture, warm natural lighting, rich but natural colors',
];

// Rules shared by the story images and the thumbnail.
const SAFETY_RULE =
  '- Respect and safety: no blood, wounds, corpses, gore or weapons striking anyone. Show battles only as wide shots of dust, banners, horses and armies in the distance. Show death symbolically (an empty bed, an extinguished oil lamp, a sunset, footprints in the sand). Never mock or insult any religion, people or group.';

const WOMEN_FACE_RULE =
  '- Women: every woman and girl, in every scene and from every angle (front, side or back), wears a black niqab that fully covers her face, so her face is never visible. Say this explicitly in every prompt that has a woman or girl, e.g. "her face fully covered by a black niqab".';

const WOMEN_CLOTHING_RULE =
  '- Women\'s and girls\' clothing: always very loose, modest and fully covering, like a loose abaya or jilbab with a hijab. Long sleeves, hem to the ankles, hair and neck covered, hands always in black gloves, feet in socks or closed shoes: no skin visible anywhere. The fabric hangs loosely and never shows the shape of the chest, waist, hips or any other body part; nothing tight, fitted, clinging or see-through. Write this out in every prompt that has a woman or girl, e.g. "wearing a very loose, flowing abaya, hijab and niqab that hides her body shape, black gloves on her hands, no skin visible".';

// Prophets, angels and Companions are never drawn, not even as a light: the
// setting alone shows that they are there.
const HIDDEN_FIGURES_RULE =
  '- Never shown: (1) every prophet, including Prophet Muhammad (peace be upon him) and all earlier prophets (e.g. Adam, Nuh, Ibrahim, Musa, Isa, Yusuf); (2) every angel (e.g. Jibril); (3) every Companion of Prophet Muhammad, meaning anyone, man or woman, who met him and believed in him, including his wives and family (e.g. Abu Bakr, Umar, Uthman, Ali, Bilal, Khadijah, Aisha, Fatimah). Never show them in any way: no person, figure, face, body, hands, feet, back, shadow, silhouette, outline or reflection, no body shape under a cloak, blanket or cloth (cloth lies flat or folded on an empty bed or cushion), and also no light, glow, halo, beam, aura, shimmer or shape standing for them or marking where they are. Never write their names in the prompt, and do not describe their looks. ' +
  'Instead, show only the setting, arranged so the viewer feels they are there and so it matches what the narration says at that moment: the place, the time of day, the weather and the mood, plus objects that hint at someone present (a walking staff leaning against a wall, sandals by a doorway, a cushion with a slight dent, a cup of water set out, a kneeling camel waiting with its saddle on, a tent door held open, a prayer mat laid out, footprints in the sand, a half-open door with a lamp burning inside). ' +
  'Other people who are not in these groups (for example Pharaoh, Abu Jahl, the Quraysh leaders, kings, disbelievers or ordinary people) are shown as usual, so do show them when the narration is about them, and they may look, speak or react toward that spot. If a part is only about the people who are never shown, the prompt has no people at all. Ordinary mood lighting of the whole scene is fine, but never a light, glow, beam or rays on the spot where one of them would be, or on an object that stands for them: objects that hint at them are lit like everything else in the scene, with no spotlight, shaft of light or shine picking them out. These rules win over the camera and emotion rules: never a close-up of their eyes or hands.';

const PAINTED_PEOPLE_RULE =
  '- People are drawn in a semi-realistic painted style: natural human proportions and believable features, but clearly a painting or illustration, not a photograph and not a 3D cartoon. Unless the style above clearly asks otherwise, avoid words like "photorealistic", "photo", "ultra-detailed skin", "cinematic photograph", "3D", "cartoon", "Pixar" or "video game".';

// How many parts go into one AI call. Long scripts are split into batches
// that run at the same time, so the answer stays fast and complete.
export const PROMPT_BATCH_SIZE = 25;

// Optional: only write prompts for parts [from, to) (0-based), with the whole
// narration still shown for context, and a shared look sheet so every batch
// describes recurring people and places the same way.
export type InstructionRange = { from: number; to: number; looks?: string };

export function buildInstruction(
  parts: string[],
  style: string,
  orientation: Orientation = 'vertical',
  range?: InstructionRange,
) {
  const shape = orientation === 'landscape' ? 'horizontal landscape (16:9)' : 'vertical (9:16)';
  const numbered = parts.map((p, i) => `${i + 1}. ${p}`).join('\n');
  const count = range ? range.to - range.from : parts.length;
  return [
    orientation === 'landscape'
      ? 'You write image prompts for a horizontal landscape (16:9) video.'
      : 'You write image prompts for a vertical (9:16) short video / reel.',
    'The narration is split into numbered parts. One image is shown while each part is spoken.',
    range
      ? `The whole narration is below for context, but write image prompts ONLY for parts ${range.from + 1} to ${range.to}: exactly ${count} prompts, one per part, in the same order. The first prompt is for part ${range.from + 1}.`
      : `Write exactly ${count} image prompts, one per part, in the same order.`,
    ...(range?.looks
      ? [
          'Look sheet: use these exact descriptions, word for word, for these people and places whenever they appear:',
          range.looks,
        ]
      : []),
    'Rules:',
    '- Write each prompt in English, 1–3 sentences, describing one clear scene that matches what that part says.',
    '- Keep people, places and look consistent across all prompts so the images feel like one video. Decide one fixed look for each recurring character (age, build, beard, clothing colours) and repeat it word for word in every prompt where they appear.',
    '- Camera: start every prompt with the shot type, chosen to fit the moment: "Wide establishing shot", "Medium shot", "Close-up", "Extreme close-up of [hands / eyes / an object]", "Low-angle shot" or "Over-the-shoulder shot". Open each new place with a wide shot, use close-ups at emotional moments, and never use the same shot type twice in a row.',
    '- Emotion: describe each person\'s expression and body language (eyes, brow, posture, hands). For women, whose faces are covered, show emotion through the eyes above the niqab, the posture and the gloved hands.',
    '- Mood lighting, matched to what the part says: hope or blessing = soft golden dawn light; peace = warm afternoon sun; tension or danger = night with flickering firelight or a cold moon; sadness or loss = blue dusk, rain or a dim oil lamp; a miracle = rays of light breaking through clouds far away in the sky. When an angel comes or revelation descends, show it only through the setting (a sudden wind stirring dust or cloth, a trembling oil-lamp flame, a hushed cave, a vast night sky full of stars), never a beam, glow or unusual light inside the scene.',
    '- Period and place: name the era and place in every prompt (for example "7th-century Arabian village", "Ottoman Istanbul in the 1500s", "Muslim Cordoba in the 10th century") and describe matching buildings, clothes and objects. Never show modern things (electric lights, plastic, glass windows, paved roads, watches, modern guns) unless the story is set today.',
    SAFETY_RULE,
    '- Reflective or lesson parts: instead of people talking, show a meaningful object or place, such as an oil lamp, an open Qur\'an on a wooden stand, a prayer mat, a clay water jar, a lone path through the desert, or a starry sky over the desert.',
    '- Framing: keep the main subject near the centre. Keep the corners free of important detail (a logo goes there) and the bottom fifth calm (subtitles go there).',
    '- Each prompt is used on its own in an image generator, so never refer to other prompts (no "the same woman", "as before", "previous scene"). Instead repeat the full description of any recurring person (age, look, clothes) in every prompt where they appear.',
    WOMEN_FACE_RULE,
    WOMEN_CLOTHING_RULE,
    HIDDEN_FIGURES_RULE,
    `- ${shape[0].toUpperCase()}${shape.slice(1)} composition. No text, letters, captions or watermarks in the image.`,
    `- Visual style for every image: ${style}`,
    '- Do not write the style words in the prompts: the app adds the style to the start of every prompt itself. Just describe the scene so it fits that style.',
    PAINTED_PEOPLE_RULE,
    '',
    'Narration parts:',
    numbered,
  ].join('\n');
}

// Asked once before the batches: one fixed description for each recurring
// person and place, so separate batches still describe them the same way.
export function buildLooksInstruction(parts: string[]) {
  return [
    'Read this story narration. It will be illustrated with many images, written in separate batches.',
    'List the people and places that appear more than once, and give each ONE fixed visual description in English (one line each: name or role, then age, build, face or beard, clothing colours; for places, era, buildings and landscape).',
    'Prophets, angels and Companions of Prophet Muhammad are never shown (see the rule below): do not describe or name them at all. Add one line listing their roles only, e.g. "Never shown: the prophet, the angel, his companions", so no image draws them.',
    'Name the era and place of the story on the first line.',
    'Follow these rules in the descriptions:',
    WOMEN_FACE_RULE,
    WOMEN_CLOTHING_RULE,
    HIDDEN_FIGURES_RULE,
    'Keep it short: at most 15 lines. Answer as JSON: one string with one description per line.',
    '',
    'Narration:',
    parts.map((p, i) => `${i + 1}. ${p}`).join('\n'),
  ].join('\n');
}

// Puts the full style and the video shape at the start of a prompt (the AI
// tends to shorten or drop them).
export function withStyle(prompt: string, style: string, orientation: Orientation = 'vertical') {
  const p = prompt.trim();
  if (!p) return p;
  const shape = orientation === 'landscape' ? 'wide horizontal 16:9 landscape image' : 'tall vertical 9:16 image';
  const s = style.trim().replace(/[.\s]+$/, '');
  const head = s ? `${s}, ${shape}` : shape;
  if (p.toLowerCase().startsWith(head.toLowerCase())) return p;
  return `${head}. ${p}`;
}

// Reads a numbered list ("1. ...", "2) ...") pasted back from a chatbot.
export function parseNumberedList(text: string, count: number): string[] {
  const out: string[] = Array(count).fill('');
  let current = -1;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    const m = line.match(/^(?:\*\*)?(\d+)[.):\-]\s*(?:\*\*)?\s*(.*)$/);
    if (m) {
      current = Number(m[1]) - 1;
      if (current >= 0 && current < count) out[current] = m[2].trim();
    } else if (line && current >= 0 && current < count) {
      out[current] = (out[current] + ' ' + line).trim();
    }
  }
  return out;
}

// ---------- Thumbnail ----------
// One thumbnail per video, chosen by the AI from the story. The Bengali hook
// text is written into the image prompt, so the image generator draws it.

export type ThumbnailKind = 'face' | 'scene' | 'symbol';
export type Thumbnail = {
  kind: ThumbnailKind;
  text: string; // 2–5 Bengali words drawn on the image
  title: string; // suggested YouTube title
  scene: string; // the picture, in English, without style or text rules
  description?: string; // YouTube description body (hook, lesson, question)
  hashtags?: string; // 3–5 hashtags, space-separated
};

// The same closing line on every video, so the channel feels consistent.
export const DESCRIPTION_FOOTER =
  'প্রতি সপ্তাহে নতুন শিক্ষণীয় ইসলামিক গল্প পেতে দ্বীনের দাওয়াত চ্যানেলটি সাবস্ক্রাইব করুন এবং ভিডিওটি পরিচিতদের সাথে শেয়ার করুন।';
const CHANNEL_TAG = '#দ্বীনের_দাওয়াত';

export const THUMBNAIL_KINDS: Record<ThumbnailKind, string> = {
  face: 'Face close-up',
  scene: 'Dramatic scene',
  symbol: 'Symbol or place',
};

export const isThumbnail = (t: unknown): t is Thumbnail =>
  !!t &&
  typeof t === 'object' &&
  ['face', 'scene', 'symbol'].includes((t as Thumbnail).kind) &&
  ['text', 'title', 'scene'].every((k) => typeof (t as Record<string, unknown>)[k] === 'string') &&
  ['description', 'hashtags'].every((k) => ['string', 'undefined'].includes(typeof (t as Record<string, unknown>)[k]));

// The description to paste into YouTube: the AI's text, the fixed subscribe
// line, then the hashtags (the channel tag is always included).
export function youtubeDescription(t: Thumbnail) {
  const tags = (t.hashtags ?? '')
    .split(/[\s,]+/)
    .map((h) => h.trim())
    .filter(Boolean)
    .map((h) => (h.startsWith('#') ? h : `#${h}`));
  if (!tags.includes(CHANNEL_TAG)) tags.push(CHANNEL_TAG);
  return [t.description?.trim(), DESCRIPTION_FOOTER, tags.join(' ')].filter(Boolean).join('\n\n');
}

// Where the text goes: the left third on a 16:9 thumbnail, the upper third on
// a 9:16 reel cover (the bottom of a reel is covered by buttons and captions).
const textArea = (orientation: Orientation) =>
  orientation === 'landscape' ? 'the left third of the image' : 'the upper third of the image';

// The longest story sent: about 25 minutes of narration fits easily.
export const THUMBNAIL_MAX_CHARS = 40000;

export function buildThumbnailInstruction(
  parts: string[],
  orientation: Orientation = 'vertical',
  previous?: Thumbnail | null,
  forChat = false,
) {
  const story = parts.join('\n\n').slice(0, THUMBNAIL_MAX_CHARS);
  const cover =
    orientation === 'landscape' ? 'a YouTube video thumbnail (16:9)' : 'a Facebook reel / YouTube Short cover (9:16)';
  return [
    `You design ${cover} for দ্বীনের দাওয়াত, a Bengali Islamic story channel. Read the story below and make ONE thumbnail that makes people want to click, while staying true to the story.`,
    '',
    'Step 1. Pick the moment: the most curious or emotional moment of the story, the one a viewer would most want to know more about. Do not give away the ending.',
    '',
    'Step 2. Pick the kind of picture, using these rules in this order:',
    '- "symbol": if the main figure of the story is a prophet, an angel or a Companion of Prophet Muhammad (anyone, man or woman, who met him and believed, including his wives), or the story is mainly a reflection or lesson. Show a meaningful object or place (an oil lamp, an open Qur\'an on a wooden stand, a lone desert path, a well, a starry sky), or the setting arranged so it feels like they are there, with objects that hint at them, as described in the rules. No figure and no light standing for them. This rule always wins over the next two.',
    '- "face": if the story turns on one ordinary person\'s emotion (repentance, sacrifice, patience, fear, grief). Show an emotional close-up of that person.',
    '- "scene": if the story turns on a big event (a flood, a miracle, a kingdom falling, an army). Show that moment as one dramatic scene.',
    '',
    'Step 3. Write the text that goes on the thumbnail: 2–5 Bengali words, in Bengali script only (no English, no emoji, no punctuation except ? or !). It should be a hook: a question, a conflict or a strong emotion, true to the story, and it must not repeat the title word for word. Examples: "শেষ রাতের রহস্য", "মায়ের শেষ দোয়া", "কেন কাঁদলেন বাদশাহ?".',
    '',
    'Step 4. Write a YouTube title in Bengali in this pattern: "[emotional hook] | [person or theme] | শিক্ষণীয় ইসলামিক গল্প | দ্বীনের দাওয়াত". Use "ইসলামিক কাহিনী" instead of "শিক্ষণীয় ইসলামিক গল্প" for history and biography. Put the most important words first. No emoji, and no "|" at the end.',
    '',
    'Step 5. Write a YouTube description in Bengali, in three short paragraphs separated by a blank line: (1) 2–3 sentences that pull the viewer into the story without giving away the ending; (2) one sentence with the lesson of the story; (3) one question to the viewers that invites a comment, such as "আপনি হলে কী করতেন? কমেন্টে জানান।". Write (সা.) after the Prophet\'s name and (রা.) after a Companion\'s name. No links, no emoji, no hashtags here, and no subscribe line (the app adds those).',
    '',
    'Step 6. Write 3–5 Bengali hashtags for the story, separated by spaces, with underscores instead of spaces inside a hashtag (for example "#ইসলামিক_গল্প #শিক্ষণীয়_গল্প"). The app adds the channel\'s own hashtag itself.',
    '',
    'Step 7. Describe the picture in English, 2–4 sentences:',
    '- One clear main subject, big in the frame, with strong side lighting, a dark smoky background with glowing warm highlights, very high contrast and rich colours.',
    `- Keep ${textArea(orientation)} dark, simple and empty: the text goes there. The main subject fills the rest.`,
    '- Name the era and place, and describe matching clothes and buildings. Nothing modern unless the story is set today.',
    '- For a person, describe the expression and body language (eyes, brow, hands) and their full look (age, build, beard, clothes).',
    '- Do not mention any text, letters, title or style words in this description: the app adds those itself.',
    `- ${SAFETY_RULE}`,
    `- ${WOMEN_FACE_RULE}`,
    `- ${WOMEN_CLOTHING_RULE}`,
    `- ${HIDDEN_FIGURES_RULE}`,
    `- ${PAINTED_PEOPLE_RULE}`,
    ...(previous
      ? [
          '',
          `The last suggestion was rejected. Make a clearly different one: a different moment or kind of picture, and different text than "${previous.text}".`,
        ]
      : []),
    '',
    forChat
      ? 'Answer in exactly this format, nothing else (the description comes last and may take several lines):\nKIND: face, scene or symbol\nTEXT: the Bengali thumbnail text\nTITLE: the Bengali YouTube title\nSCENE: the English picture description, on one line\nHASHTAGS: the hashtags\nDESCRIPTION: the Bengali YouTube description'
      : 'Answer as JSON with the fields kind, text, title, scene, description and hashtags.',
    '',
    'Story:',
    story,
  ].join('\n');
}

export const THUMBNAIL_SCHEMA = {
  type: 'OBJECT',
  properties: {
    kind: { type: 'STRING', enum: ['face', 'scene', 'symbol'] },
    text: { type: 'STRING' },
    title: { type: 'STRING' },
    scene: { type: 'STRING' },
    description: { type: 'STRING' },
    hashtags: { type: 'STRING' },
  },
  required: ['kind', 'text', 'title', 'scene', 'description', 'hashtags'],
  propertyOrdering: ['kind', 'text', 'title', 'description', 'hashtags', 'scene'],
};

// The full prompt for the image generator: style, shape, picture, then the
// exact Bengali text to draw. Built in the browser so edits to the text show
// at once.
export function thumbnailPrompt(t: Thumbnail, style: string, orientation: Orientation = 'vertical') {
  const shape =
    orientation === 'landscape' ? 'wide horizontal 16:9 YouTube thumbnail' : 'tall vertical 9:16 reel cover image';
  const s = style.trim().replace(/[.\s]+$/, '');
  const text = t.text.trim();
  return [
    `${s ? `${s}, ` : ''}${shape}.`,
    t.scene.trim(),
    text
      ? `Text on the image: write exactly this Bengali text, spelled letter for letter in Bengali script: "${text}". Very large, bold, thick Bengali letters in bright yellow with a thick black outline and a soft dark shadow, placed in ${textArea(orientation)} on one or two lines, easy to read on a small phone screen. No other text, letters, logos or watermarks anywhere in the image.`
      : 'No text, letters, logos or watermarks in the image.',
  ]
    .filter(Boolean)
    .join(' ');
}

// Reads the answer pasted back from a chatbot (DESCRIPTION runs to the end).
export function parseThumbnailAnswer(answer: string): Thumbnail | null {
  const get = (label: string) =>
    answer.match(new RegExp(`^\\s*(?:\\*\\*)?${label}(?:\\*\\*)?\\s*:\\s*(.+)$`, 'im'))?.[1].replace(/\*\*/g, '').trim() ?? '';
  const kind = get('KIND').toLowerCase().replace(/[^a-z]/g, '');
  const description = answer.split(/^\s*(?:\*\*)?DESCRIPTION(?:\*\*)?\s*:\s*/im)[1]?.trim() ?? '';
  const t = {
    kind,
    text: get('TEXT').replace(/^["“]|["”]$/g, ''),
    title: get('TITLE'),
    scene: get('SCENE'),
    description,
    hashtags: get('HASHTAGS'),
  };
  if (!t.scene || !t.text) return null;
  return { ...t, kind: (['face', 'scene', 'symbol'].includes(kind) ? kind : 'scene') as ThumbnailKind };
}
