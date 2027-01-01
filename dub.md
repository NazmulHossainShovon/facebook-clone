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

1. MongoDB and Redis running, as for the rest of the app (dev data lives in `/data/db`: start it with `mongod --dbpath /data/db --bind_ip 127.0.0.1`, no sudo. The `mongod` system service uses an empty `/var/lib/mongodb`, so don't use `systemctl start mongod`).
2. Local storage: `docker compose up -d storage` (repo root; with this machine's old Compose, `export DOCKER_API_VERSION=1.44` first).
3. Backend: `cd backend && npm run dev`. It creates the storage bucket on start.
4. Frontend: the dub UI is the separate `dub-app` project (`npm run dev`, port 3000, `NEXT_PUBLIC_API_URL=http://localhost:4000`).

`backend/.env` needs `GEMINI_API_KEY`. `GROQ_API_KEY` and `AHASEND_*` are optional (see below).

## Endpoints

| Method | Path | Auth | Rate limit | Handler |
|---|---|---|---|---|
| `GET` | `/api/dub` | none | none | inline health check → `{ "message": "Dub API is running" }` |
| `POST` | `/api/dub/s3` | `isAuth` (JWT Bearer) | 3 req / 60 s per user (Redis) | `processS3Url` in [dubController.ts](backend/src/controllers/dubController.ts): saves a dub job |
| `GET` | `/api/dub/jobs/:id` | `isAuth` | none | `getDubJob`: one of the caller's jobs + their `secondsLeft` (the page polls this) |
| `GET` | `/api/dub/jobs` | `isAuth` | none | `listDubJobs`: the caller's 10 most recent jobs ("Recent dubs") + their `secondsLeft`; the page polls it every 5 s while any job is unfinished |
| `POST` | `/api/dub/jobs/:id/cancel` | `isAuth` | none | `cancelDubJob`: a queued job is `cancelled` at once; a running one gets `cancelRequested` and its worker stops and refunds it within ~5 s (or drops the result if it was just finishing); 409 if already finished, 404 if not the caller's |

Related endpoints outside the dub router:

| Method | Path | Role in dub |
|---|---|---|
| `GET` | `/api/s3/signed-url` | Gives the browser a presigned PUT URL for the video, stored under `dub-uploads/<user id>/`. Videos must send `fileSize` (max 500 MB); it is signed into the URL, so storage rejects a file of any other size. `videoDuration` is optional (browsers can't read MKV/AVI lengths); when given it must be ≤ 5 min and ≤ `secondsLeft`. **Charges nothing.** [s3Router.ts](backend/src/routers/s3Router.ts) |
| `POST` | `/paddle/webhook` | On `transaction.completed` / `payment.succeeded` with `appName === "dub"`, adds 15 min (900 s) to `user.secondsLeft` with one atomic `$inc`. Each Paddle transaction is credited once (`PaddlePayment` receipts with a unique `transactionId`), so resent or duplicate events add nothing. The event is processed before answering; a failure answers 500 so Paddle retries. **Refunds:** on `adjustment.created` / `adjustment.updated` with action `refund`, `credit` or `chargeback` and status `approved`, the purchase's seconds are taken back (a partial refund takes back the same share of the 900 s; a purchase never loses more than it added). The balance may go below 0 if the seconds were already used; the account page shows 0 with a note. `chargeback_reverse` / `credit_reverse` give them back. Each adjustment is applied once (`PaddleAdjustment` receipts); pending, rejected and warning adjustments change nothing. Refunds of chart / DPS purchases are only logged. [paymentRouter.ts](backend/src/routers/paymentRouter.ts) |

### `POST /api/dub/s3`

Request body:

```json
{ "s3Url": "http://localhost:8333/fb-clone-dev/dub-uploads/<user id>/<key>", "targetLanguage": "fr", "voiceGender": "female" }
```

`targetLanguage` defaults to `en`, `voiceGender` to `female`. Languages: en, es, fr, de, it, pt, ja, ko, zh, ar, hi, tr, ru, pl, nl.

| Status | When |
|---|---|
| 202 | job saved (or the same video's queued/running/done job returned): `{ success: true, job }` |
| 400 | `s3Url` missing or not the caller's own upload under `dub-uploads/<user id>/`, unsupported language, bad `voiceGender` |
| 401 | no / bad token |
| 403 | `secondsLeft` is 0 |
| 404 | user not found |
| 429 | rate limit hit, or the caller already has 2 dubs queued/running (`MAX_ACTIVE_DUBS`) |

The request returns at once; the dub runs in the background. A `job` is `{ id, status: queued | running | done | failed | cancelled, cancelRequested?, targetLanguage, voiceGender, resultUrl?, error?, createdAt, finishedAt?, expiresAt?, queuePosition?, waitSeconds? }`. While `queued`, `queuePosition` is its place in line (1 = next; counts older queued jobs) and `waitSeconds` a rough wait before it starts, from the average run time of the last 20 finished dubs (120 s until there are any). Problems found while dubbing (balance 0 when the job starts — checked before downloading, video over 5 min, not enough seconds, no sound track, no speech, a song, Gemini's daily limit used up or Gemini/Groq busy, anything else) end the job as `failed` with a readable `error`.

**Credit:** charged when the job runs, after the server measures the real duration (ffprobe, rounded to whole seconds), with one atomic `$inc`, so two dubs at once can't overspend. A failed job is refunded.

**Jobs** (`DubJob` in [dubJobModel.ts](backend/src/models/dubJobModel.ts)) live in MongoDB. [dubWorker.ts](backend/src/services/dub/dubWorker.ts) runs up to `DUB_CONCURRENCY` (default 2) at once per backend process, claiming each with one atomic update so two backends never take the same job. **Fair turns:** it takes the oldest queued job of a user with nothing running, and only falls back to the oldest job overall when everyone waiting already has one running, so one user's second dub doesn't hold up another user's first. While a job runs it writes a heartbeat every 20 s; every 5 s each worker looks for new jobs and for running jobs with no heartbeat for 90 s (their backend died or restarted), refunds them and queues them again (at most 2 tries, then `failed`).

**Time limit:** a dub running longer than 15 min (`DUB_TIMEOUT_MINUTES`) is stopped, failed and refunded, so a hung ffmpeg/Piper or endless Gemini retries can't block the queue. [dubAbort.ts](backend/src/services/dub/dubAbort.ts) gives every step of a dub its stop signal (AsyncLocalStorage): ffmpeg and Piper are killed, Gemini/Groq/storage requests cancelled.

Measured locally: a 9 s video dubs in about 5 s, a 2-minute one in about 20 s, plus any Gemini retries.

## Pipeline

Code: [backend/src/services/dub/](backend/src/services/dub/), orchestrated by `dubPipeline.ts`.

```
Browser ──GET /api/s3/signed-url──► backend (checks, charges nothing)
Browser ──PUT video──────────────► storage  (dub-uploads/<user id>/<random hex>)
Browser ──POST /api/dub/s3───────► backend saves a DubJob ◄── 202 { job }
Browser ──GET /api/dub/jobs/:id──► every 4 s until done / failed
Worker (background), in a temp folder of its own:
  1. download video from storage, measure it (max 5 min), check it has a sound
     track, charge secondsLeft, ffmpeg → small mono MP3 of the speech;
     loudest moment under -50 dB counts as silent → "No speech"
  2. transcribe   Groq Whisper (if GROQ_API_KEY) else Gemini → timed sentences;
                  music / noise is dropped (Whisper no_speech_prob > 0.6, Gemini told to skip it);
                  Gemini also labels the voice speech / singing / none, and songs are refused
                  (with Groq, one extra Gemini call does the labelling)
  3. translate    Gemini, all sentences in one JSON request (batches of 80)
  4. voice        Piper, one WAV per sentence, voice from language + gender
  5. mix          each line placed at its original start time; sped up (max 1.5×)
                  if it would run into the next line
  6. merge        ffmpeg: original video stream + new voice track → MP4
  7. upload to storage (dubbed/<key>.mp4), delete the original upload
  8. mark the job done, email the link (AhaSend)
```

Dubs run **2 at a time** per backend process by default (`DUB_CONCURRENCY`), so RAM stays bounded: Piper needs about 200 MB per run. Most of a dub is waiting on Gemini, so more slots are cheap on CPU, but raise it carefully: Gemini's free tier limits requests per minute.

**Web-only servers:** `DUB_WORKER=off` stops a backend from running dubs. It still saves jobs and answers the page, and any backend with the worker on (the default) picks the job up within one 5 s check, so slow dubs can't slow its web requests. The wait estimate uses `DUB_TOTAL_SLOTS`, the dub slots across all workers (default: this server's `DUB_CONCURRENCY`). Set it on the web servers when the workers run elsewhere.

**Storage cleanup** ([dubCleanup.ts](backend/src/services/dub/dubCleanup.ts)), at startup and hourly: deletes `dub-uploads/` files older than 24 h (unless a queued/running job needs them) and `dubbed/` videos older than 7 days. The email and the page say the link works for 7 days.

| File | Does |
|---|---|
| `dubPipeline.ts` | The steps above, in a temp folder |
| `dubWorker.ts` | Runs saved jobs a few at a time with fair turns, charges/refunds, heartbeats, recovers interrupted jobs |
| `dubCleanup.ts` | Hourly deletion of old uploads and dubbed videos |
| `dubAbort.ts` | The current dub's stop signal, used by the time limit and by cancel |
| `dubErrors.ts` | `DubError`: an error whose message is shown to the user |
| `media.ts` | ffmpeg / ffprobe helpers (replaces the two AWS Lambdas) |
| `transcribe.ts` | Groq Whisper, or Gemini fallback (replaces AssemblyAI) |
| `translate.ts` | Gemini translation (replaces AWS Translate) |
| `gemini.ts` | Gemini client: lite model first, retries on 429/5xx (waiting as long as Google asks, up to 60 s), then falls back to the bigger model. Sends a response schema so replies always have the expected fields. A used-up daily limit on every model, or still busy after all retries, becomes a clear user message |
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

- Song detection depends on Gemini's judgement and was only tested with a computer-made singing voice (which Gemini called "no voice"). Talking over background music counts as speech and is dubbed.
- The Gemini free tier is often overloaded (503). The client retries and falls back to the bigger model, which can add 30 s or more.
- Without `GROQ_API_KEY`, Gemini's timestamps can be off by up to ~1 s, so voice lines may start a little early or late.
- The production Docker image and the VMs don't have ffmpeg, Python or Piper yet, so dubbing only works in local dev for now.
- The dub pages were removed from `nextapp` (commit 81d05e6); `nextapp/components/dub/` is unused there. The live UI is `dub-app`.
