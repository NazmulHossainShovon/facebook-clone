# TTS app and Reel Maker

Live at https://tts-reel-maker.vercel.app (the old `facebook-clone-nrh3.vercel.app`
address can't be reached from Bangladesh).

## Sign-in

One account, no sign-up. Set `AUTH_EMAIL`, `AUTH_PASSWORD_HASH` (run
`npm run set-password`) and `AUTH_SECRET` (32+ random characters) on Vercel and in
`.env.local`. Every page and API route is locked without it.

## Reel Maker image prompts

"Write image prompts" sends each voice card's text to Gemini
(`app/api/image-prompts/route.ts`), which writes one English image prompt per card.
The instruction lives in `lib/prompts.ts`:

- Default style (`DEFAULT_STYLE`): stylized 3D cartoon, like an animated movie or
  video game. People look human, but never photorealistic.
- The app adds the full style to the start of every prompt itself (`withStyle`),
  for Gemini answers and for lists pasted back from ChatGPT, because the AI
  tends to shorten it.
- Women's and girls' faces are never shown: seen from behind, turned away,
  out of frame, or face fully veiled.
- Women's and girls' clothing is always very loose and fully covering (loose
  abaya or jilbab with hijab, long sleeves, ankle length, black gloves, socks or
  closed shoes). No skin is visible, and it never shows the shape of the chest,
  waist, hips or other body parts.
- Prophets and the Companions of Prophet Muhammad (peace be upon him) are never
  drawn or named. In their place the prompt shows "a soft glowing vertical
  elliptical light".
- The style can be changed in the page's settings. Saved settings still on the
  old "photorealistic" default switch to the cartoon style automatically.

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
