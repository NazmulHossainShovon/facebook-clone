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

export function buildInstruction(parts: string[], style: string, orientation: Orientation = 'vertical') {
  const shape = orientation === 'landscape' ? 'horizontal landscape (16:9)' : 'vertical (9:16)';
  const numbered = parts.map((p, i) => `${i + 1}. ${p}`).join('\n');
  return [
    orientation === 'landscape'
      ? 'You write image prompts for a horizontal landscape (16:9) video.'
      : 'You write image prompts for a vertical (9:16) short video / reel.',
    'The narration is split into numbered parts. One image is shown while each part is spoken.',
    `Write exactly ${parts.length} image prompts, one per part, in the same order.`,
    'Rules:',
    '- Write each prompt in English, 1–3 sentences, describing one clear scene that matches what that part says.',
    '- Keep people, places and look consistent across all prompts so the images feel like one video. Decide one fixed look for each recurring character (age, build, beard, clothing colours) and repeat it word for word in every prompt where they appear.',
    '- Camera: start every prompt with the shot type, chosen to fit the moment: "Wide establishing shot", "Medium shot", "Close-up", "Extreme close-up of [hands / eyes / an object]", "Low-angle shot" or "Over-the-shoulder shot". Open each new place with a wide shot, use close-ups at emotional moments, and never use the same shot type twice in a row.',
    '- Emotion: describe each person\'s expression and body language (eyes, brow, posture, hands). For women, whose faces are covered, show emotion through the eyes above the niqab, the posture and the gloved hands.',
    '- Mood lighting, matched to what the part says: hope or blessing = soft golden dawn light; peace = warm afternoon sun; tension or danger = night with flickering firelight or a cold moon; sadness or loss = blue dusk, rain or a dim oil lamp; a miracle or revelation = rays of light breaking through clouds.',
    '- Period and place: name the era and place in every prompt (for example "7th-century Arabian village", "Ottoman Istanbul in the 1500s", "Muslim Cordoba in the 10th century") and describe matching buildings, clothes and objects. Never show modern things (electric lights, plastic, glass windows, paved roads, watches, modern guns) unless the story is set today.',
    '- Respect and safety: no blood, wounds, corpses, gore or weapons striking anyone. Show battles only as wide shots of dust, banners, horses and armies in the distance. Show death symbolically (an empty bed, an extinguished oil lamp, a sunset, footprints in the sand). Never mock or insult any religion, people or group.',
    '- Reflective or lesson parts: instead of people talking, show a meaningful object or place, such as an oil lamp, an open Qur\'an on a wooden stand, a prayer mat, a clay water jar, a lone path through the desert, or a starry sky over the desert.',
    '- Framing: keep the main subject near the centre. Keep the corners free of important detail (a logo goes there) and the bottom fifth calm (subtitles go there).',
    '- Each prompt is used on its own in an image generator, so never refer to other prompts (no "the same woman", "as before", "previous scene"). Instead repeat the full description of any recurring person (age, look, clothes) in every prompt where they appear.',
    '- Women: every woman and girl, in every scene and from every angle (front, side or back), wears a black niqab that fully covers her face, so her face is never visible. Say this explicitly in every prompt that has a woman or girl, e.g. "her face fully covered by a black niqab".',
    '- Women\'s and girls\' clothing: always very loose, modest and fully covering, like a loose abaya or jilbab with a hijab. Long sleeves, hem to the ankles, hair and neck covered, hands always in black gloves, feet in socks or closed shoes: no skin visible anywhere. The fabric hangs loosely and never shows the shape of the chest, waist, hips or any other body part; nothing tight, fitted, clinging or see-through. Write this out in every prompt that has a woman or girl, e.g. "wearing a very loose, flowing abaya, hijab and niqab that hides her body shape, black gloves on her hands, no skin visible".',
    '- Prophets (any prophet, including Prophet Muhammad, peace be upon him) and the Companions of Prophet Muhammad (Sahaba, e.g. Abu Bakr, Umar, Uthman, Ali, Bilal, Khadijah, Aisha): never show them as a person, figure, silhouette, face, body, hands or shadow, and never write their names in the prompt. Where one of them would appear, describe instead "a soft glowing vertical elliptical light" (a tall oval of gentle white-gold light) standing in that spot, with the rest of the scene around it. If the part is only about them, show the setting with that light in it.',
    `- ${shape[0].toUpperCase()}${shape.slice(1)} composition. No text, letters, captions or watermarks in the image.`,
    `- Visual style for every image: ${style}`,
    '- Do not write the style words in the prompts: the app adds the style to the start of every prompt itself. Just describe the scene so it fits that style.',
    '- People are drawn in a semi-realistic painted style: natural human proportions and believable features, but clearly a painting or illustration, not a photograph and not a 3D cartoon. Unless the style above clearly asks otherwise, avoid words like "photorealistic", "photo", "ultra-detailed skin", "cinematic photograph", "3D", "cartoon", "Pixar" or "video game".',
    '',
    'Narration parts:',
    numbered,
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
