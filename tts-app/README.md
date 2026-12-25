# TTS app and Reel Maker

Live at https://tts-reel-maker.vercel.app (the old `facebook-clone-nrh3.vercel.app`
address can't be reached from Bangladesh).

## Sign-in

One account, no sign-up. Set `AUTH_EMAIL`, `AUTH_PASSWORD_HASH` (run
`npm run set-password`) and `AUTH_SECRET` (32+ random characters) on Vercel and in
`.env.local`. Every page and API route is locked without it.

## Splitting the script into voices

Each paragraph (each line of the pasted script) becomes one voice, exactly as
written (`splitParagraphs` in `lib/split.ts`). Blank lines are skipped, and
there's no character limit. A card's "Split in two" button can still cut one
voice in half, at a sentence end or comma.

## Video shape

Under the script she picks **Vertical** (9:16, 1080x1920 for Reels, Shorts and
TikTok) or **Landscape** (16:9, 1920x1080 for YouTube and Facebook video). The
choice is saved on her phone. It's used everywhere:

- The video frames (`lib/video.ts`). An image of the other shape is fitted in the
  middle, with a blurred copy filling the empty space.
- The logo preview and placement (`lib/logo.ts`: `frameSize`, `bands`). The logo
  spot is saved separately for each shape.
- The image prompts: the instruction asks for that shape, and the app adds it to
  the start of every prompt.

Prompts written for one shape don't change when she switches; she taps
"Write image prompts" again.

## Reel Maker image prompts

"Write image prompts" sends each voice card's text to Gemini
(`app/api/image-prompts/route.ts`), which writes one English image prompt per card.
The instruction lives in `lib/prompts.ts`:

- Default style (`DEFAULT_STYLE`): cinematic semi-realistic digital painting, like
  concept art for a historical epic film: dramatic directional light, haze and
  dust, deep shadows, an earthy palette. People have natural proportions, but
  the image is clearly a painting: never a photo, never a 3D cartoon.
- Each prompt starts with a shot type (wide, medium, close-up, detail, low angle,
  over the shoulder), never the same one twice in a row, and describes the
  people's expressions and body language.
- Lighting follows the mood of the narration (dawn for hope, firelight or moon
  for tension, blue dusk or an oil lamp for sadness, light rays for a miracle).
- Every prompt names the era and place, with matching buildings, clothes and
  objects, and no modern things unless the story is set today.
- No blood, wounds, corpses or weapons striking anyone: battles are wide shots
  from a distance and death is shown symbolically. Reflective or lesson parts
  show a meaningful object or place instead of people talking.
- The corners stay free for the logo and the bottom fifth stays calm for
  subtitles.
- The app adds the full style and the video shape to the start of every prompt itself (`withStyle`),
  for Gemini answers and for lists pasted back from ChatGPT, because the AI
  tends to shorten it.
- Every woman and girl wears a black niqab in every scene and from every angle,
  so her face is never visible.
- Women's and girls' clothing is always very loose and fully covering (loose
  abaya or jilbab with hijab, long sleeves, ankle length, black gloves, socks or
  closed shoes). No skin is visible, and it never shows the shape of the chest,
  waist, hips or other body parts.
- Prophets and the Companions of Prophet Muhammad (peace be upon him) are never
  drawn or named. In their place the prompt shows "a soft glowing vertical
  elliptical light".
- The style can be changed in the page's settings. Saved settings still on the
  older defaults ("photorealistic", "stylized 3D cartoon", then the plain
  "semi-realistic digital painting", listed in `OLD_DEFAULT_STYLES`) switch to
  the current default automatically.
- Both Gemini routes share one helper, `lib/gemini.ts` (`generateJson`): a
  `GEMINI_API_KEY` uses the free Gemini API, otherwise Vertex AI with
  `GOOGLE_CLOUD_PROJECT`.

## Reel Maker thumbnail

The "Thumbnail" section (after step 2) makes **one** thumbnail prompt for the
whole story, so there is nothing to compare or choose.
"Make thumbnail prompt" sends all the voice cards to Gemini
(`app/api/thumbnail-prompt/route.ts`, instruction `buildThumbnailInstruction` in
`lib/prompts.ts`). Gemini answers with:

- **kind**: the picture type, chosen by a fixed rule. "symbol" (an object or place,
  or the glowing light) when the main figure is a Prophet or Companion, or the
  story is mainly a lesson; this rule always wins. "face" (an emotional close-up)
  when the story turns on one ordinary person's emotion. "scene" when it turns on
  a big event.
- **text**: 2–5 Bengali hook words to draw on the image (editable on the page).
- **title**: a Bengali YouTube title in the channel's pattern
  (`[hook] | [person or theme] | শিক্ষণীয় ইসলামিক গল্প | দ্বীনের দাওয়াত`).
- **scene**: the picture in English, keeping the text area dark and empty, with
  the same safety, niqab, clothing and Prophets rules as the story images.
- **description** and **hashtags**: a Bengali YouTube description (a hook that
  doesn't give away the ending, the lesson, and a question that invites
  comments) and 3–5 hashtags. "Copy description" (`youtubeDescription`) adds the
  fixed subscribe line (`DESCRIPTION_FOOTER`) and always includes
  `#দ্বীনের_দাওয়াত`. Thumbnails saved before this field existed show no
  description; "Try again" makes one.

The page builds the final prompt itself (`thumbnailPrompt`): the current style,
the shape, the scene, then the exact Bengali text in quotes, drawn large in
bright yellow with a thick black outline. On a landscape video it is a 16:9
YouTube thumbnail with the text in the left third; on a vertical video it is a
9:16 reel cover with the text in the upper third. Editing the text updates the
prompt at once.

"Try again" sends the current thumbnail back as `previous`, and Gemini is asked
for a clearly different moment and text (temperature 0.9). The thumbnail is
saved with the rest of the text work and cleared by "Start over" or a fresh
split. Without a Gemini key, the page offers a "Copy request for ChatGPT" button
and reads back its answer (`KIND:`, `TEXT:`, `TITLE:`, `SCENE:`, `HASHTAGS:`,
then `DESCRIPTION:` running to the end; `parseThumbnailAnswer`).

## Voice

The voice comes from Google Gemini-TTS (`gemini-3.1-flash-tts-preview`, Bengali
`bn-bd`). Its defaults live in `lib/voice.ts`:

- Voice `Charon` (Google: "informative"). Settings suggest other storyteller
  voices: Algieba, Gacrux, Sadaltager, Sulafat, Vindemiatrix and Achernar.
- The voice prompt is short and plain: an experienced storyteller (or, for
  "Biography & history", a history documentary narrator) with a full, clear,
  resonant chest voice, steady volume to the last word of every sentence, a
  calm pace, emotion shown through pace and pauses, and clear Arabic words.
  Settings have two buttons: "Moral stories" (the default) and "Biography &
  history".
- Keep it short. The first storyteller prompt (Dec 2026) used a long "audio
  profile → scene → director's notes" shape: Vertex AI refused about 1
  paragraph in 4 with "the input text or prompt violates Vertex AI's usage
  guidelines", and its "intimate, softer, quiet room at night" wording made
  Charon airy and whispery at sentence ends. The short prompts passed 84 of 84
  test paragraphs.
- If Google still refuses a paragraph with that message, `/api/synthesize`
  tries once more with the same prompt, then once with
  `FALLBACK_VOICE_PROMPT` ("Read aloud in a warm, clear, confident storyteller
  voice.").
- Saved settings still on an old default (the original "Read aloud in a warm,
  welcoming tone.", the two long storyteller prompts, or the voice
  `Zubenelgenubi`; see `OLD_DEFAULT_VOICE_PROMPTS`) switch to the new ones
  automatically.
- Before the text goes to Google, `speakable` writes out the honorifics a
  voice reads badly: (সা.) and ﷺ become "সাল্লাল্লাহু আলাইহি ওয়া সাল্লাম", (রা.)
  "রাদিয়াল্লাহু আনহু" ("আনহা" after a woman's name such as ফাতেমা or খাদিজা),
  (আ.) "আলাইহিস সালাম" and (রহ.) "রাহিমাহুল্লাহ", also in their ঃ and bare
  forms. The script on screen is unchanged. Numbers are not converted: write
  them as words in the script.
- Gemini-TTS understands audio tags in square brackets, such as
  `[long pause]`, written in the script. Avoid `[softly]` or `[whispering]`:
  they bring back the airy sound.

---

This is a [Next.js](https://nextjs.org) project bootstrapped with [`create-next-app`](https://nextjs.org/docs/app/api-reference/cli/create-next-app).

## Getting Started

First, run the development server:

```bash
npm run dev
# or
yarn dev
# or
pnpm dev
# or
bun dev
```

Open [http://localhost:3000](http://localhost:3000) with your browser to see the result.

You can start editing the page by modifying `app/page.tsx`. The page auto-updates as you edit the file.

This project uses [`next/font`](https://nextjs.org/docs/app/building-your-application/optimizing/fonts) to automatically optimize and load [Geist](https://vercel.com/font), a new font family for Vercel.

## Learn More

To learn more about Next.js, take a look at the following resources:

- [Next.js Documentation](https://nextjs.org/docs) - learn about Next.js features and API.
- [Learn Next.js](https://nextjs.org/learn) - an interactive Next.js tutorial.

You can check out [the Next.js GitHub repository](https://github.com/vercel/next.js) - your feedback and contributions are welcome!

## Deploy on Vercel

The easiest way to deploy your Next.js app is to use the [Vercel Platform](https://vercel.com/new?utm_medium=default-template&filter=next.js&utm_source=create-next-app&utm_campaign=create-next-app-readme) from the creators of Next.js.

Check out our [Next.js deployment documentation](https://nextjs.org/docs/app/building-your-application/deploying) for more details.
