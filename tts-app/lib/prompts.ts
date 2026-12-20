// The instruction given to the AI that writes one image prompt per voice.
// Also copied to the clipboard when no Gemini key is set, so it can be pasted
// into ChatGPT instead.
// Default look: human-like characters, but clearly 3D cartoon / game style,
// never photorealistic people.
export const DEFAULT_STYLE =
  'stylized 3D cartoon, like a modern animated movie or video game, soft lighting, vibrant colors';

// The default used before the cartoon look; saved settings with it are upgraded.
export const OLD_DEFAULT_STYLE = 'photorealistic, cinematic lighting';

export function buildInstruction(parts: string[], style: string) {
  const numbered = parts.map((p, i) => `${i + 1}. ${p}`).join('\n');
  return [
    'You write image prompts for a vertical (9:16) short video / reel.',
    'The narration is split into numbered parts. One image is shown while each part is spoken.',
    `Write exactly ${parts.length} image prompts, one per part, in the same order.`,
    'Rules:',
    '- Write each prompt in English, 1–3 sentences, describing one clear scene that matches what that part says.',
    '- Keep people, places and look consistent across all prompts so the images feel like one video.',
    '- Each prompt is used on its own in an image generator, so never refer to other prompts (no "the same woman", "as before", "previous scene"). Instead repeat the full description of any recurring person (age, look, clothes) in every prompt where they appear.',
    '- Vertical 9:16 composition. No text, letters, captions or watermarks in the image.',
    `- Visual style for every image: ${style}`,
    '- Start every prompt with that style, so each image gets it even when used on its own.',
    '- People are stylized 3D cartoon characters (human-like, with expressive features, like characters in an animated movie or a video game), never photorealistic or real-looking humans. Unless the style above clearly asks for realism, avoid words like "photorealistic", "realistic", "photo", "ultra-detailed skin" or "cinematic photograph".',
    '',
    'Narration parts:',
    numbered,
  ].join('\n');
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
