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

## Finding your way with many voices

A long script makes 100+ voices, so the page is built for jumping, not scrolling
(since 2027-01-01, `app/reel/VoiceList.tsx`):

- The top bar has shortcuts: Script, Prompts, Thumbnail, Voices, Video.
- Voices are short rows (number, image, first words, play / make button), 20 per
  page (`PAGE_SIZE`). Tap a row to open its editor; one is open at a time, and
  Previous / Next inside it moves on, across pages too.
- Number buttons (1–20, 21–40, …) jump straight to that part.
- Filters show only voices with no voice, no image, or a failed voice. The open
  card stays in the list until the filter or search changes.
- The search box finds a voice by its number (12 or ১২) or by words in its text.

## Which image prompts were copied

Copying a voice's image prompt marks that voice green ("✓ Prompt copied"), since
2027-01-01. A bar above the voices, which stays on screen while the list
scrolls, shows how many are copied and the last copied voice (tap it to go
there), and "Copy prompt N" copies the next one and shows its row.

The mark (`copiedAt` on the card) is saved on the phone with the script, so it
stays after a refresh or after closing Chrome. It goes away when the prompt
changes (edited or written again), on a fresh split or "Start over", or with
"Mark prompt as not copied" inside the card. "Copy all prompts" marks nothing.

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

## Building the video

`app/api/render/route.ts` downloads the images and voices from Vercel Blob,
and `lib/video.ts` builds the MP4 with ffmpeg, all inside Vercel's 300-second
limit (free plan, about 1 CPU and 2 GB).

Each image is a still, so the video does not use 30 frames a second. Each
picture is repeated about once a second (`MAX_HOLD_SECONDS`) for exactly as
long as its voice, and the picture track and all voices are joined in one
ffmpeg run. It looks the same as a 30 fps video, and scene changes land in
the same place.

Measured locally with 1 CPU and 2 GB (like Vercel), for 116 scenes and 21.6
minutes of voice (2026-12-26):

| Build | Time | File |
|---|---|---|
| Before: 30 fps, one clip per scene, then joined | 194 s | 65 MB |
| Now: one frame per second, one ffmpeg run | 52 s | 68 MB |

Quality setting is CRF 26: at this low frame rate the encoder gives each
frame more detail, so pictures stay closer to the original than the old CRF
23 at 30 fps.

The route accepts up to 200 scenes (`MAX_SCENES`, was 100) and downloads 16
files at a time, so memory stays well under the 2 GB limit.

## Building the video on the phone

On 2026-12-26 a 160-scene build used up Vercel Blob's free uploads: about 340
uploads per build (each image and voice is a file), against 2,000 per rolling 30
days on Hobby. Blob is then blocked for up to 30 days. So the plan is to build the
video in the browser instead, with the phone's own encoders (WebCodecs, through
the `mediabunny` library): nothing is uploaded and there is no 300-second limit.

`lib/phone-video.ts` does this with the same look as the server build (fitted
image over a blurred copy, optional logo, each picture repeated about once a
second). It works one scene at a time and frees each image and voice after use,
for low-memory phones. Video time follows the exact sound samples written, so
pictures never drift from the voices. If the browser cannot make AAC sound
itself, `@mediabunny/aac-encoder` (a small built-in encoder) is loaded instead.

`/video-test` has a "Phone test" that builds a video from made-up scenes
(`lib/phone-test.ts`: busy pictures and voice-like MP3s, 160 scenes = about 20
minutes) and shows what the phone supports, the build time and the file size. It
can also build from picked files with no uploads. On a desktop (Linux Chrome, 8
cores) 160 scenes took 29 s and made a 41.6 MB, 20-minute file; video and sound
lengths matched and scene changes landed within about 20 ms. On the target phone
(Oppo A16e, Chrome, 4 GB) on 2026-12-27: 160 scenes in 128 s, 41.6 MB, with the
phone's own AAC encoder.

Since 2026-12-27 the Reel Maker's "Build video" builds on the phone: no uploads,
the screen is kept on while it runs (Wake Lock), and the MP4 is offered with Save
video. The logo uses the same placement as the preview (checked against a
server-built frame: same spot and size; the server's blurred background is very
slightly softer). The server build (Blob uploads + `/api/render`) is now only a
fallback for browsers that cannot make H.264 video themselves.

### Animation

Since 2026-12-27 the phone test has an "Animation" switch and a 1080p / 720p
choice (`animate` and `resolution` options of `buildVideoOnPhone`). With
animation on, each picture slowly zooms or pans (zoom in, pan right, zoom out,
pan left, pan down, pan up, in turn, scene by scene) and fades in over the
previous picture for 0.35 s. That needs 24 frames a second instead of about 1,
so it is much slower; the blurred background is drawn once per scene and only
moved per frame to keep it fast. The logo does not move. Frames sit on one
24-a-second clock, so each scene starts within 1/24 s of its voice. Animated
videos use 3 Mbps at 720p (6.75 Mbps at 1080p, by area), variable bitrate, and
no forced key frame at scene starts (only one every 2 s). They are written to the
browser's private storage (OPFS) instead of memory, because they are large;
where OPFS is missing they fall back to memory.

Desktop (Linux Chrome, 8 cores): 160 animated scenes at 1080p took 296 s and
made a 374 MB, 20-minute file (about 98 frames built per second); video and
sound lengths matched and the frame at 10 minutes showed scene 80. 10 scenes at
720p took about half the time and size of 1080p.

On the Oppo A16e (2026-12-27): 10 animated scenes at 1080p built in 105 s
(17 frames per second, 24.5 MB); she found the motion smooth. So 160 scenes
would take about 28 minutes at 1080p, roughly half that at 720p.

Since 2026-12-27 the Reel Maker's "Build video" always animates, at a fixed
720p (`REEL_RESOLUTION` in `app/reel/page.tsx`) so a long reel finishes in
roughly 15 minutes on her phone; there are no choices to make. The first real
reel showed each scene start blurry for a moment, then sharp: the bitrate was
only about 1.3 Mbps and every scene started with a forced key frame (a frame
drawn from scratch). Raised to 3 Mbps and the forced key frames removed
(2026-12-27); a 20-minute reel is now about 450 MB. The button shows
"Building scene N / total · about M min left", estimated from the speed so far.
Moving frames skip drawing the blurred background when the moved picture already
covers the whole frame (usual for pictures made in the video's shape). The phone
test keeps the Animation switch and 1080p / 720p choice for measuring.

## Picking images

"Pick all images" matches images to voice cards by download time, oldest first.
Phone photo pickers (Android) stop at 100 images, so a long reel is picked in
rounds: when some cards already have an image, the next pick fills only the empty
cards. The button then reads "Pick remaining images (N left)". When every card has
an image, a new pick replaces them all from card 1. "Clear images" empties every
card to start over. The picker asks for .png, .jpg, .jpeg and .webp files instead
of "any image", which on many Android phones opens the Files app (no 100 limit)
instead of the photo picker; this depends on the phone.

## Reel Maker image prompts

"Write image prompts" sends each voice card's text to Gemini
(`app/api/image-prompts/route.ts`), which writes one English image prompt per card.
The instruction lives in `lib/prompts.ts`.

Long scripts (more than 25 cards, up to 400) are split into batches of 25
(`PROMPT_BATCH_SIZE`) that go to Gemini at the same time. Each batch still sees
the whole narration. First, one quick call writes a "look sheet": one fixed
description per recurring person and place, which every batch copies word for
word, so the characters look the same across batches. A 116-card script takes
about 20–30 seconds. (Before, the route refused more than 100 cards and the
error only showed at the bottom of the page; it now also shows under the
button.)

The rules:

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
- Never shown (`HIDDEN_FIGURES_RULE`): every prophet (Prophet Muhammad, peace be
  upon him, and all earlier prophets), every angel, and every Companion: anyone,
  man or woman, who met Prophet Muhammad and believed in him, including his
  wives and family. No person, shadow, silhouette or body shape under cloth,
  and no light, glow, beam, aura or shimmer standing for them; their names are
  never written in the prompt. Instead the setting shows that they are there,
  matched to the narration: the place, time of day and mood, plus objects that
  hint at someone present (a staff against a wall, sandals by a door, an empty
  cushion, footprints in the sand). Objects like these are lit like the rest of
  the scene, with no spotlight. An angel or revelation shows only through the
  setting (wind stirring dust, a trembling lamp flame, a night sky). Other
  people (Pharaoh, Abu Jahl, the Quraysh, ordinary people) are shown as usual
  and may look toward that spot. The look sheet lists these figures only as
  "never shown", without any description. (Until 2026-12-26 a "soft glowing
  vertical elliptical light" stood in for prophets and Companions.)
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
  or the setting with objects that hint at them, never a figure or light) when
  the main figure is a prophet, an angel or a Companion, or the
  story is mainly a lesson; this rule always wins. "face" (an emotional close-up)
  when the story turns on one ordinary person's emotion. "scene" when it turns on
  a big event.
- **text**: 2–5 Bengali hook words to draw on the image (editable on the page).
- **title**: a Bengali YouTube title in the channel's pattern
  (`[hook] | [person or theme] | শিক্ষণীয় ইসলামিক গল্প | দ্বীনের দাওয়াত`).
- **scene**: the picture in English, keeping the text area dark and empty, with
  the same safety, niqab, clothing and never-shown rules as the story images.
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

The voice comes from Google Gemini-TTS. It is **fixed in code** (`lib/voice.ts`)
and has no setting on either page: to change it, edit that file.

- **Accent (2027-01-01):** the language code `bn-bd` alone still sounded like
  Kolkata, so `VOICE_PROMPT` now asks for standard Bangladeshi Bangla as on Dhaka
  TV news, says "not Kolkata", and names the sounds that differ (s / sh, z in
  Arabic names, light nasal vowels, flatter intonation). The fallback prompt asks
  for it too. Confirmed by ear on 2027-01-01 (out of six
  samples). Gemini 3.8 TTS is not available through the Cloud Text-to-Speech API
  this app uses.
- Voice `Charon`, model `gemini-3.1-flash-tts-preview`, language `bn-bd`,
  normal speed and pitch. `/api/synthesize` always uses these and ignores any
  voice, prompt, model, language, pitch or speed a page sends.
- `VOICE_PROMPT`, besides the accent: a neutral documentary narrator with a
  deep, solid, projected baritone, calm and matter-of-fact, steady energy to the last word of every sentence, no
  whispering or breathy endings. Chosen by ear in Dec 2026 after comparing
  about a dozen male voices and several prompts.
- What testing showed: a long "audio profile / scene / director's notes"
  prompt made Vertex AI refuse about 1 paragraph in 4 ("violates Vertex AI's
  usage guidelines"); "intimate, softer" or "low, slow, grave" wording made the
  voice airy at sentence ends; "projected, steady energy" keeps it solid; and
  "neutral, report the events" keeps the emotion down.
- If Google still refuses a paragraph, `/api/synthesize` tries once more with
  the same prompt, then once with `FALLBACK_VOICE_PROMPT`.
- **Background hiss:** some Gemini takes come back with a faint noise (about -55
  to -70 dB) in the pauses, others with silent pauses. The video build does not
  add any. `/api/synthesize` now fades the pauses to true silence before making
  the MP3 (`silencePauses` in `lib/clean-voice.ts`), so previews and videos are
  both clean; speech is not changed. Voices made before this need "Redo voice".
  The "MP3 (Native Direct Encoding)" choice on the single-voice page skips it.
- Each card is a separate take, so tone can differ a little between cards;
  "Redo voice" on that card gives a new take.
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
