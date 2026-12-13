# Dub — backend infrastructure

Reference for the video dubbing feature: its endpoints and every service behind them.
Since 2026-12-13 it runs on **free services only** (no AWS, nothing that needs a card).

Router: [backend/src/routers/dubRouter.ts](backend/src/routers/dubRouter.ts), mounted at `/api/dub` in [backend/src/index.ts](backend/src/index.ts).

## Run it locally (dev mode)

One-time setup:

```bash
cd backend && npm install --legacy-peer-deps && npm run setup:dub
```

`setup:dub` puts Piper (text to speech) in a Python venv at `backend/.piper/venv`. It needs `python3` and `ffmpeg` (`sudo apt install ffmpeg`).

Every time:

1. MongoDB and Redis running, as for the rest of the app (`sudo systemctl start mongod`).
2. Local storage: `docker compose up -d storage` (repo root; with this machine's old Compose, `export DOCKER_API_VERSION=1.44` first).
3. Backend: `cd backend && npm run dev`. It creates the storage bucket on start.
4. Frontend: the dub UI is the separate `dub-app` project (`npm run dev`, port 3000, `NEXT_PUBLIC_API_URL=http://localhost:4000`).

`backend/.env` needs `GEMINI_API_KEY`. `GROQ_API_KEY` and `AHASEND_*` are optional (see below).

## Endpoints

| Method | Path | Auth | Rate limit | Handler |
|---|---|---|---|---|
| `GET` | `/api/dub` | none | none | inline health check → `{ "message": "Dub API is running" }` |
| `POST` | `/api/dub/s3` | `isAuth` (JWT Bearer) | 1 req / 60 s per user (Redis) | `processS3Url` in [dubController.ts](backend/src/controllers/dubController.ts) |

Related endpoints outside the dub router:

| Method | Path | Role in dub |
|---|---|---|
| `GET` | `/api/s3/signed-url` | Gives the browser a presigned PUT URL for the video, stored under `dub-uploads/<user id>/`. Checks the browser-reported duration (max 5 min, enough `secondsLeft`) but **charges nothing**. [s3Router.ts](backend/src/routers/s3Router.ts) |
| `POST` | `/paddle/webhook` | When `appName === "dub"`, adds 15 min (900 s) to `user.secondsLeft`. [paymentRouter.ts](backend/src/routers/paymentRouter.ts) |

### `POST /api/dub/s3`

Request body:

```json
{ "s3Url": "http://localhost:8333/fb-clone-dev/dub-uploads/<user id>/<key>", "targetLanguage": "fr", "voiceGender": "female" }
```

`targetLanguage` defaults to `en`, `voiceGender` to `female`. Languages: en, es, fr, de, it, pt, ja, ko, zh, ar, hi, tr, ru, pl, nl.

| Status | When |
|---|---|
| 200 | `{ success: true, mergedVideoS3Url, secondsLeft }` |
| 400 | `s3Url` missing or not the caller's own upload under `dub-uploads/<user id>/`, video over 5 min, unsupported language, bad `voiceGender` |
| 401 | no / bad token |
| 403 | not enough `secondsLeft` for the video's real (server-measured) duration |
| 404 | user not found |
| 422 | no speech found in the video |
| 429 | rate limit hit |
| 500 | anything else (details in the backend log) |

Errors return `{ success: false, message, secondsLeft }`.

**Credit:** charged after the server measures the real duration (ffprobe, rounded to whole seconds) with one atomic `$inc`, so two dubs at once can't overspend. Any failure after that refunds it.

The request is **synchronous**: it stays open for the whole pipeline. Measured locally: a 17 s video takes about 40 s, an 80 s video about 35 s; most of it is waiting on Gemini.

## Pipeline

Code: [backend/src/services/dub/](backend/src/services/dub/), orchestrated by `dubPipeline.ts`.

```
Browser ──GET /api/s3/signed-url──► backend (checks, charges nothing)
Browser ──PUT video──────────────► storage  (dub-uploads/<user id>/<random hex>)
Browser ──POST /api/dub/s3───────► backend, in a temp folder of its own:
  1. download video from storage, measure it (max 5 min), charge secondsLeft,
     ffmpeg → small mono MP3 of the speech
  2. transcribe   Groq Whisper (if GROQ_API_KEY) else Gemini → timed sentences
  3. translate    Gemini, all sentences in one JSON request (batches of 80)
  4. voice        Piper, one WAV per sentence, voice from language + gender
  5. mix          each line placed at its original start time; sped up (max 1.5×)
                  if it would run into the next line
  6. merge        ffmpeg: original video stream + new voice track → MP4
  7. upload to storage (dubbed/<key>.mp4), delete the original upload
  8. email the link (AhaSend)
  ◄── { mergedVideoS3Url }
```

Dubs run **one at a time** per backend process (queued), so RAM stays bounded: Piper needs about 200 MB per run.

| File | Does |
|---|---|
| `dubPipeline.ts` | The steps above, temp folder, one-at-a-time queue |
| `media.ts` | ffmpeg / ffprobe helpers (replaces the two AWS Lambdas) |
| `transcribe.ts` | Groq Whisper, or Gemini fallback (replaces AssemblyAI) |
| `translate.ts` | Gemini translation (replaces AWS Translate) |
| `gemini.ts` | Gemini client: lite model first, retries on 429/5xx, then falls back to the bigger model |
| `tts.ts` | Runs Piper through [backend/scripts/dub_tts.py](backend/scripts/dub_tts.py) (replaces AWS Polly) |
| `voices.ts` | Language + gender → Piper voice. Mirrored in `dub-app` and `nextapp` `app/lib/voice-mapping.ts` |

Shared: [s3Service.ts](backend/src/services/s3Service.ts) (storage), [email.ts](backend/src/utils/email.ts), [redis.ts](backend/src/utils/redis.ts).

## External services

| Service | Used for | Free limit / cost | Config |
|---|---|---|---|
| **SeaweedFS** (local, Docker) | Uploads and dubbed videos; S3-compatible, anonymous read like a public bucket | Free, self-hosted | `storage` service in [docker-compose.yaml](docker-compose.yaml), logins in [deploy/storage/s3.json](deploy/storage/s3.json). `STORAGE_*` to point elsewhere |
| **ffmpeg** (local binary) | Audio extraction, speed-up, merge | Free | `FFMPEG_PATH`, `FFPROBE_PATH` (default: from PATH) |
| **Piper** (local, Python) | Text to speech, 15 languages | Free, open source | `PIPER_PYTHON`, `PIPER_VOICES_DIR` (default `backend/.piper/`). Voices download from Hugging Face on first use (~60–110 MB each) |
| **Gemini API** (Google AI Studio) | Translation; transcription when no Groq key | Free tier, no card; daily request limits; Google may use free-tier data for training | `GEMINI_API_KEY`; `GEMINI_DUB_MODEL` (default `gemini-flash-lite-latest`) |
| **Groq** (optional) | Whisper transcription with accurate timings | Free tier, no card | `GROQ_API_KEY`; `GROQ_WHISPER_MODEL` (default `whisper-large-v3-turbo`) |
| **AhaSend** | Dub-ready and welcome emails | Free plan | `AHASEND_API_KEY`, `AHASEND_ACCOUNT_ID`; unset = skipped with a log line |
| **Redis** | Rate-limit store for `/s3` | — | `REDIS_URL` (default `redis://localhost:6379`) |
| **MongoDB** | `User.secondsLeft` (dub credit, in seconds) | — | `MONGODB_URI` |

### Storage settings

`STORAGE_ENDPOINT`, `STORAGE_REGION`, `STORAGE_BUCKET`, `STORAGE_ACCESS_KEY_ID`, `STORAGE_SECRET_ACCESS_KEY`, `STORAGE_PUBLIC_URL` (where browsers fetch objects; defaults to the endpoint).

- Not set, outside production: the local SeaweedFS defaults (`http://localhost:8333`, bucket `fb-clone-dev`).
- Not set, in production: the old `AWS_*` / `AWS_ENDPOINT_URL` variables, so the LocalStack VM deploy keeps working.

## Voices

| Lang | Female | Male |
|---|---|---|
| en | en_US-lessac-medium | en_US-ryan-medium |
| es | es_AR-daniela-high | es_ES-davefx-medium |
| fr | fr_FR-siwis-medium | fr_FR-tom-medium |
| de | de_DE-kerstin-medium | de_DE-thorsten-medium |
| it | it_IT-paola-medium | it_IT-riccardo-x_low |
| pt | — | pt_BR-faber-medium |
| ja | ja_JP-hi_fi_captain-medium (speaker 0) | same model, speaker 1 |
| ko | ko_KR-kss-medium | — |
| zh | zh_CN-huayan-medium | — |
| ar | — | ar_JO-kareem-medium |
| hi | hi_IN-priyamvada-medium | hi_IN-pratham-medium |
| tr | — | tr_TR-dfki-medium |
| ru | ru_RU-irina-medium | ru_RU-dmitri-medium |
| pl | pl_PL-gosia-medium | pl_PL-darkman-medium |
| nl | nl_BE-nathalie-medium | nl_NL-pim-medium |

A missing gender falls back to the other one (the UI greys it out).

## Known quirks

- Silent or music-only videos can still "succeed": Gemini may invent speech for them.
- The Gemini free tier is often overloaded (503). The client retries and falls back to the bigger model, which can add 30 s or more.
- Without `GROQ_API_KEY`, Gemini's timestamps can be off by up to ~1 s, so voice lines may start a little early or late.
- The production Docker image and the VMs don't have ffmpeg, Python or Piper yet, so dubbing only works in local dev for now.
- `dubHooks.ts` still has a hook posting to `POST /api/dub`, which has no route (only `GET /` and `POST /s3` exist).
- The dub pages were removed from `nextapp` (commit 81d05e6); `nextapp/components/dub/` is unused there. The live UI is `dub-app`.
- `geminiController.ts` (the separate `/api/gemini` route) uses `gemini-2.5-flash-lite`, which Google now refuses for this key; it needs a `-latest` model like the dub code uses.
