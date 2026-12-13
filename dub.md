# Dub — backend infrastructure

Reference for the video dubbing feature: its endpoints and every service behind them.

Router: [backend/src/routers/dubRouter.ts](backend/src/routers/dubRouter.ts), mounted at `/api/dub` in [backend/src/index.ts](backend/src/index.ts).

## Endpoints

| Method | Path | Auth | Rate limit | Handler |
|---|---|---|---|---|
| `GET` | `/api/dub` | none | none | inline health check → `{ "message": "Dub API is running" }` |
| `POST` | `/api/dub/s3` | `isAuth` (JWT Bearer) | 1 req / 60 s per user (Redis) | `processS3Url` in [dubController.ts](backend/src/controllers/dubController.ts) |

Related endpoints outside the dub router:

| Method | Path | Role in dub |
|---|---|---|
| `GET` | `/api/s3/signed-url` | Gives the browser a pre-signed S3 PUT URL for the video. Checks and **deducts** `secondsLeft` (max 5 min video). [s3Router.ts](backend/src/routers/s3Router.ts) |
| `POST` | `/paddle/webhook` | When `appName === "dub"`, adds 15 min (900 s) to `user.secondsLeft`. [paymentRouter.ts](backend/src/routers/paymentRouter.ts) |

### `POST /api/dub/s3`

Request body:

```json
{ "s3Url": "https://<bucket>.s3.<region>.amazonaws.com/<key>", "targetLanguage": "en", "voiceGender": "female" }
```

`targetLanguage` defaults to `en`, `voiceGender` to `female`.

Responses:

| Status | When |
|---|---|
| 200 | `{ success: true, mergedVideoS3Url }` |
| 400 | `s3Url` missing |
| 401 | no / bad token |
| 403 | `user.secondsLeft <= 0` |
| 404 | user not found |
| 429 | rate limit hit |
| 500 | anything else |

The request is **synchronous**: it holds the HTTP connection open for the whole pipeline (transcription polling, Lambdas, etc.).

## Pipeline (what `processS3Url` does)

```
Browser ──GET /api/s3/signed-url──► backend (deducts secondsLeft)
Browser ──PUT video──────────────► S3  (<userName>/<random hex>)
Browser ──POST /api/dub/s3───────► backend:
  1. Lambda "audio-removal"   S3 video → silent video in S3
  2. AssemblyAI               transcribe from S3 URL (word timings, speakers), poll every 3 s
  3. detect pauses            build SSML with <break> tags
  4. AWS Translate            translate text between breaks (source = auto)
  5. AWS Polly                SSML → MP3 (voice from language + gender), streamed to S3
  6. Lambda "video-merge"     silent video + MP3 → merged video in S3
  7. delete local downloads/  folder, delete the original upload from S3
  8. AhaSend email            link to merged video
  ◄── { mergedVideoS3Url }
```

Code: [backend/src/services/dub/](backend/src/services/dub/)

| File | Does |
|---|---|
| `dubProcessingHelpers.ts` | Steps the controller calls: validate, process, transcribe, merge, cleanup, error mapping |
| `dubService.ts` | Calls the audio-removal Lambda; runs transcription. Also has an unused YouTube download flow |
| `transcriptionService.ts` | AssemblyAI client: create transcript, poll for result |
| `transcriptionProcessor.ts` | Builds SSML from words + pauses, saves results, kicks off translation and audio |
| `dubHelpers.ts` | Pause detection, SSML translation to file |
| `translationHelpers.ts` | AWS Translate client |
| `audioHelpers.ts` | AWS Polly synthesis → S3 upload; calls the video-merge Lambda |
| `voiceMapping.ts` | Language + gender → Polly voice ID |
| `youtubeService.ts` | `ytdl-core` download to S3 (not wired to any endpoint) |

Shared: [s3Service.ts](backend/src/services/s3Service.ts), [lambdaService.ts](backend/src/services/lambdaService.ts), [awsSes.ts](backend/src/utils/awsSes.ts), [redis.ts](backend/src/utils/redis.ts).

## External infrastructure

| Service | Used for | Config |
|---|---|---|
| **AWS S3** | Uploads, Polly audio, Lambda outputs, merged video | `AWS_S3_BUCKET`, `AWS_REGION` |
| **AWS Lambda** — audio removal | Strip audio from uploaded video. Payload `{ bucket, key }`, sync invoke | `AUDIO_REMOVAL_LAMBDA_NAME` (default `audio-removal-function`) |
| **AWS Lambda** — video merge | Merge silent video + MP3. Video and audio must be in the same bucket | `VIDEO_MERGE_LAMBDA_NAME` (default `video-merge-function`) |
| **AWS Translate** | Translate transcript | AWS creds |
| **AWS Polly** | Text-to-speech, SSML in, MP3 out | AWS creds |
| **AssemblyAI** | Speech-to-text with word timings + speaker labels; reads the video straight from its S3 URL | `ASSEMBLYAI_API_KEY` |
| **AhaSend** | "Your dubbed video is ready" email (`api.ahasend.com/v2`) | `AHASEND_API_KEY`, `AHASEND_ACCOUNT_ID` |
| **Redis** | Rate-limit store for `/s3` | `REDIS_URL` (default `redis://localhost:6379`) |
| **MongoDB** | `User.secondsLeft` (dub credit, in seconds) | `MONGODB_URI` |
| **Local disk** | Temp files in `services/dub/downloads/` (transcript, SSML, pauses); deleted after merge | — |

All AWS clients use `AWS_ACCESS_KEY_ID` / `AWS_SECRET_ACCESS_KEY`.

CORS allows the separate dub frontend at `https://dub-app-eight.vercel.app`.

## Frontend

- Hooks: [nextapp/app/hooks/dubHooks.ts](nextapp/app/hooks/dubHooks.ts) — `useProcessS3Url` → `POST /api/dub/s3`
- UI: [nextapp/components/dub/](nextapp/components/dub/), landing page in `nextapp/components/dub-landing/`

## Known quirks

- Credit is deducted at **upload** (`/api/s3/signed-url`), not when dubbing succeeds — a failed dub still costs seconds.
- If the audio-removal Lambda fails, the error is swallowed; merge is then skipped and `mergedVideoS3Url` comes back `undefined` with a 200.
- Transcription errors are also swallowed (all fields `undefined`), same result.
- `dubHooks.ts` still has a hook posting to `POST /api/dub`, which has no route (only `GET /` and `POST /s3` exist).
- The YouTube flow (`processVideoDownload`, `youtubeService.ts`) is dead code.
- `downloads/` is a single shared folder, so two dubs running at once can delete each other's temp files.
- `VIDEO_MERGE_LAMBDA_NAME`, `AWS_S3_BUCKET`, `AHASEND_*`, `REDIS_URL` are missing from `backend/.env.example`.
