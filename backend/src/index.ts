import dotenv from "dotenv";
dotenv.config();
import cors from "cors";
import express from "express";
import mongoose from "mongoose";
import { userRouter } from "./routers/userRouter";
import { postRouter } from "./routers/postRouter";
import { searchRouter } from "./routers/searchRouter";
import { commentRouter } from "./routers/commentRouter";
import s3Router from "./routers/s3Router";
import { ensureBucket } from "./services/s3Service";
import { startDubWorker } from "./services/dub/dubWorker";
import { startDubCleanup } from "./services/dub/dubCleanup";
import chatRouter from "./routers/chatRouter";
import { dubRouter } from "./routers/dubRouter";
import paymentRouter from "./routers/paymentRouter";
import { geminiRouter } from "./routers/geminiRouter";
import timeOffRouter from "./routers/timeOffRouter";
import { chartRouter } from "./routers/chartRouter";
import { dpsRouter } from "./routers/dpsRouter";
import { segmentRouter } from "./routers/segmentRouter";
import flagpilotRouter from "./routers/flagpilot";
import { clearExpiredLoginPages, pagebotRouter } from "./routers/pagebotRouter";
import { checkEncryptionKey } from "./services/pagebot/tokenCrypto";
import { reencryptStoredTokens } from "./services/pagebot/tokenMigration";
import { startFlagpilotTrackWorker } from "./queues/flagpilotTrackQueue";
import { installProcessErrorReporting } from "./observability/errors";
import { createServer } from "http";
import { Server } from "socket.io";
import { registerChatHandlers } from "./socketHandlers/chatHandler";
import passport from "./config/passport";
import { isAuth } from "./utils";
import { drainBotTurns, replayWebhookEvents, resumeUnansweredChats, SWEEP_MIN_AGE_MS, UNANSWERED_SWEEP_MS } from "./services/pagebot/botEngine";
import { startMediaJobs } from "./services/pagebot/mediaStore";
import { repairStockMoves } from "./services/pagebot/stockMoves";
import { startShopSweep } from "./services/pagebot/shopCleanup";

export const userSocketMap = new Map<string, string>();

const MONGODB_URI = process.env.MONGODB_URI || "";
mongoose.set("strictQuery", true);
if (process.env.NODE_ENV !== "test") {
  // PageBot: production must have its own key for Page tokens (throws, so the server doesn't start)
  checkEncryptionKey();
  // Mongoose never retries a failed first connect: if MongoDB wasn't up yet (after a reboot, say),
  // the server used to stay up with every bot dead and one "error mongodb" line. Now it keeps
  // trying (2 s, 4 s ... up to every minute), and the jobs below start once it is connected.
  // After that first connect, Mongoose reconnects by itself.
  const connectDb = (attempt = 1): void => {
    mongoose
      .connect(MONGODB_URI)
      .then(startDbJobs)
      .catch((error) => {
        const waitMs = Math.min(60_000, 2_000 * 2 ** (attempt - 1));
        console.error(`[db] could not connect to MongoDB (try ${attempt}): ${error?.message || error}. Trying again in ${waitMs / 1000} s`);
        setTimeout(() => connectDb(attempt + 1), waitMs);
      });
  };
  function startDbJobs() {
      console.log("connected to mongodb");
      // PageBot: save Messenger events a restart left unsaved (now, then every minute, in case
      // another server died), then answer chats a restart left unanswered
      const replay = (olderThanMs?: number) =>
        replayWebhookEvents(olderThanMs)
          .then((count) => count && console.log(`[pagebot] saved ${count} received event(s) a restart had left unsaved`))
          .catch((error) => console.error("[pagebot] could not replay received events:", error?.message || error));
      setInterval(() => replay(), 60 * 1000).unref();
      // PageBot: move Page tokens saved with an older key to the current one
      reencryptStoredTokens()
        .then(({ reencrypted, unreadable, recovered }) => {
          if (reencrypted) console.log(`[pagebot] re-encrypted ${reencrypted} Page token(s) with the current key`);
          if (recovered) console.log(`[pagebot] ${recovered} shop(s) can read their Page token again: their bot is back on`);
          if (unreadable) console.error(`[pagebot] ${unreadable} shop(s) have a Page token no key can read: they must reconnect`);
        })
        .catch((error) => console.error("[pagebot] could not re-encrypt Page tokens:", error?.message || error));
      // PageBot: delete Page tokens a Facebook login left waiting past their 15 minutes
      const clearLogins = () =>
        clearExpiredLoginPages().catch((error) => console.error("[pagebot] could not clear old login tokens:", error?.message || error));
      clearLogins();
      setInterval(clearLogins, 5 * 60 * 1000).unref();
      // PageBot: finish or undo order stock changes a crash left half-done (G21), now and every 5 minutes
      const repairStock = () =>
        repairStockMoves()
          .then(({ finished, undone, resummed }) => {
            if (finished || undone) console.log(`[pagebot] stock: finished ${finished} and undid ${undone} change(s) a crash had left half-done`);
            if (resummed) console.log(`[pagebot] stock: ${resummed} product(s) had a total that didn't match their sizes/colors; fixed`);
          })
          .catch((error) => console.error("[pagebot] stock repair failed:", error?.message || error));
      repairStock();
      setInterval(repairStock, 5 * 60 * 1000).unref();
      // PageBot: keep looking for chats a failed turn left unanswered (quiet for 2+ minutes)
      setInterval(() => {
        resumeUnansweredChats(SWEEP_MIN_AGE_MS)
          .then((count) => count && console.log(`[pagebot] answered ${count} chat(s) a failed turn had left unanswered`))
          .catch((error) => console.error("[pagebot] unanswered-chat sweep failed:", error?.message || error));
      }, UNANSWERED_SWEEP_MS).unref();
      replay()
        .then(() => resumeUnansweredChats())
        .then((count) => count && console.log(`[pagebot] answered ${count} chat(s) left unanswered by a restart`))
        .catch((error) => console.error("[pagebot] could not resume unanswered chats:", error?.message || error));
  }
  connectDb();
}

export const app = express();

// Behind a proxy / load balancer, set TRUST_PROXY (e.g. "1" for one hop) so req.ip is the real
// client address. Per-IP rate limits (e.g. Flagpilot /v1/*) depend on it.
if (process.env.TRUST_PROXY) {
  const hops = Number(process.env.TRUST_PROXY);
  app.set("trust proxy", Number.isFinite(hops) ? hops : process.env.TRUST_PROXY);
}
const httpServer = createServer(app);
export const io = new Server(httpServer, {
  cors: {
    origin: [
      "http://localhost:3000",
      "https://facebook-clone-vooq.onrender.com",
      "https://www.appq.online",
    ],
    methods: ["GET", "POST"],
  },
});
app.use(
  cors({
    credentials: true,
    origin: [
      "http://localhost:3000",
      "https://facebook-clone-vooq.onrender.com",
      "https://www.appq.online",
      "https://dub-app-eight.vercel.app",
    ],
  })
);

// Use raw body parser specifically for Paddle webhooks before the JSON parser
app.use("/paddle/webhook", express.raw({ type: "application/json" }));
// PageBot: Facebook signs the raw webhook body, so keep it raw.
app.use("/api/pagebot/webhook", express.raw({ type: "*/*", limit: "5mb" }));

// Every JSON body is limited to the default 100kb, except the PageBot playground's (photos as
// base64, up to 15 MB): that one is read inside its route, only after login, the shop owner check
// and the rate limit (pagebotRouter.ts), so no one can make the server read big bodies unasked.
const PAGEBOT_PLAYGROUND = /^\/api\/pagebot\/shops\/[^/]+\/playground\/?$/;
const json = express.json();
app.use((req, res, next) => (PAGEBOT_PLAYGROUND.test(req.path) ? next() : json(req, res, next)));
app.use(express.urlencoded({ extended: true }));

// Initialize passport
app.use(passport.initialize());

app.get("/", (req, res) => {
  res.send("Hello from the server!");
});

// For uptime checks and load balancers: 503 while MongoDB isn't connected (every bot is down then)
app.get("/health", (req, res) => {
  const db = mongoose.connection.readyState === 1;
  res.status(db ? 200 : 503).json({ ok: db, db: db ? "connected" : "not connected" });
});

app.use("/api/users", userRouter);
app.use("/api/posts", postRouter);
app.use("/api/search", searchRouter);
app.use("/api/comments", commentRouter);
app.use("/api/s3", s3Router);
app.use("/api/chat", chatRouter);
app.use("/api/dub", dubRouter);
app.use("/api", paymentRouter);
app.use("/api/gemini", geminiRouter);
app.use("/api/time-off", isAuth, timeOffRouter);
app.use("/api/charts", chartRouter);
app.use("/api/dps", dpsRouter);
app.use("/api/segment", segmentRouter);
app.use("/api/flagpilot", flagpilotRouter);
app.use("/api/pagebot", pagebotRouter);

// Separate route for Paddle webhook to avoid JSON parsing interference
import { handlePaddleWebhook } from "./routers/paymentRouter";
app.post("/paddle/webhook", handlePaddleWebhook);

// Last stop for errors no route handled (G23). Express's own handler sends the stack trace to the
// browser outside production; this logs it and sends a plain message. Errors meant for the client
// (a too-big or broken JSON body: status 4xx with expose) keep their own short message.
app.use(((error, req, res, next) => {
  if (res.headersSent) return next(error);
  const status = Number(error?.status || error?.statusCode) || 500;
  if (status >= 500) console.error(`[error] ${req.method} ${req.path}:`, error?.stack || error);
  res.status(status).json({ message: error?.expose && status < 500 ? error.message : "Something went wrong on our side. Please try again." });
}) as express.ErrorRequestHandler);

const PORT: number = parseInt((process.env.PORT || "4000") as string, 10);

io.on("connection", (socket) => {
  socket.on("storeUser", (userName: string) => {
    userSocketMap.set(userName, socket.id);
  });

  // Register chat handlers
  registerChatHandlers(io, socket);

  socket.on("disconnect", () => {
    // Connection cleanup is handled by socket.io internals.
  });
});

/**
 * How long a shutdown waits for running work (bot turns) before exiting. Keep it under the
 * platform's kill timeout (Docker: 10 s by default), or it gets killed mid-way anyway.
 */
const SHUTDOWN_WAIT_MS = Number(process.env.SHUTDOWN_WAIT_MS) || 8_000;

/**
 * A clean shutdown (G20): stop taking requests, let running bot turns finish (up to
 * SHUTDOWN_WAIT_MS), hand the chats still being answered to the next server, then close the
 * database and exit. A second Ctrl-C exits at once.
 */
async function shutDown(signal: string) {
  console.log(`[shutdown] ${signal}: finishing running work (up to ${SHUTDOWN_WAIT_MS / 1000} s)…`);
  const again = () => process.exit(1);
  process.once("SIGINT", again);
  process.once("SIGTERM", again);
  try {
    io.close(); // also stops the HTTP server taking new connections
    httpServer.closeIdleConnections();
    const handedOver = await drainBotTurns(SHUTDOWN_WAIT_MS);
    if (handedOver) console.log(`[shutdown] ${handedOver} chat(s) still being answered go to the next server start`);
    httpServer.closeAllConnections(); // live-update streams reconnect on their own
    await mongoose.disconnect();
  } catch (error: any) {
    console.error("[shutdown] not clean:", error?.message || error);
  }
  await (globalThis as { shutdownTelemetry?: () => Promise<void> }).shutdownTelemetry?.();
  process.exit(0);
}

// Process Flagpilot conversion events in-process unless a dedicated worker process handles them
if (process.env.NODE_ENV !== "test" && process.env.FLAGPILOT_TRACK_WORKER !== "false") {
  startFlagpilotTrackWorker();
}

if (process.env.NODE_ENV !== "test") {
  // Get the stack of an uncaught exception or unhandled rejection into the logs before Node exits
  installProcessErrorReporting();
  httpServer.listen(PORT, () => {
    console.log(`server started at http://localhost:${PORT}`);
  });
  process.once("SIGTERM", () => void shutDown("SIGTERM"));
  process.once("SIGINT", () => void shutDown("SIGINT"));
  // Run saved dub jobs in the background (and recover ones a restart interrupted)
  startDubWorker();
  // Delete old dub uploads and dubbed videos from storage, hourly
  startDubCleanup();
  // Local storage starts empty: create the bucket on first run
  ensureBucket()
    .catch((error) => console.error("Object storage is not reachable; uploads will fail:", error.message))
    // PageBot: keep copies of customer files (copy missed ones, delete ones past the keep period), and
    // sweep what deleted shops left behind, hourly
    .finally(() => {
      startMediaJobs();
      startShopSweep();
    });
}
