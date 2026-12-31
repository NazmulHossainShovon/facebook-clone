"use client";

import Link from "next/link";
import { useParams } from "next/navigation";
import { FormEvent, useEffect, useRef, useState } from "react";
import apiClient from "../../../lib/api-client";
import { errorMessage, inputClass, primaryButton, secondaryButton } from "components/pagebot/types";
import { recordingToWav } from "components/pagebot/voice";
import { useT } from "components/pagebot/i18n";

type Turn = {
  role: "customer" | "bot";
  text: string;
  /** A photo or voice message, as a data: URL */
  mediaDataUrl?: string;
  mediaKind?: "image" | "audio" | "video";
  orderCode?: string;
  cancelledCode?: string;
  editedCode?: string;
  handoff?: boolean;
  handoffReason?: string;
};

const MAX_FILE_BYTES = 8 * 1024 * 1024;
/** Voice messages stop by themselves after this long (Messenger allows about a minute). */
const MAX_RECORDING_SECONDS = 120;

function readAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
}

/**
 * Chat with the bot exactly as a customer would, without Facebook. Same prompt, same order logic
 * (orders made here are real but marked "test" on the Orders page).
 */
/** Same as the backend's PHOTO_MEMORY_MESSAGES: how long the customer's latest photo stays visible to the AI. */
const PHOTO_MEMORY_MESSAGES = 6;

/** Recordings stopped with Cancel (or by New chat) are thrown away instead of sent. */
const cancelledRecs = new WeakSet<MediaRecorder>();

/** Like Messenger: the bot waits until the customer has been quiet this long, then answers everything at once. */
const COMBINE_MS = 3000;

export default function Playground() {
  const { shopId } = useParams<{ shopId: string }>();
  const t = useT();
  const [turns, setTurns] = useState<Turn[]>([]);
  const [text, setText] = useState("");
  const [attachment, setAttachment] = useState<{ dataUrl: string; kind: "image" | "audio" | "video" } | undefined>();
  const [recording, setRecording] = useState(false);
  const [recordSeconds, setRecordSeconds] = useState(0);
  const [waiting, setWaiting] = useState(false);
  const [thinking, setThinking] = useState(false);
  const [error, setError] = useState("");
  const [botStopped, setBotStopped] = useState(false);
  const bottomRef = useRef<HTMLDivElement>(null);

  // Kept in refs (not state) because the answer runs from a timer, after several messages.
  const turnsRef = useRef<Turn[]>([]);
  // What the backend remembers on the conversation for Messenger; the playground has no conversation
  // in the database, so the browser keeps it and sends it back each time:
  // the order last shown for review (📋), the order last asked "cancel this?" about (❌), every order
  // placed in this test chat (the only ones this "customer" may cancel) and the off-topic count.
  const chatState = useRef({
    pendingOrder: null as unknown,
    pendingCancel: null as string | null,
    orderIds: [] as string[],
    offTopicStrikes: 0,
  });
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const inFlight = useRef(false);
  const chatId = useRef(0); // bumped by "New chat" so a late answer for the old chat is dropped
  const recorder = useRef<{ rec: MediaRecorder; tick: ReturnType<typeof setInterval> } | null>(null);

  const updateTurns = (change: (cur: Turn[]) => Turn[]) => {
    turnsRef.current = change(turnsRef.current);
    setTurns(turnsRef.current);
  };

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ block: "end" });
  }, [turns.length, thinking, waiting]);

  useEffect(() => () => {
    if (timer.current) clearTimeout(timer.current);
    stopRecording(true);
  }, []);

  const pickFile = async (file: File | undefined) => {
    if (!file) return;
    const kind = file.type.startsWith("audio/")
      ? "audio"
      : file.type.startsWith("image/")
        ? "image"
        : file.type.startsWith("video/")
          ? "video"
          : null;
    if (!kind) {
      setError(t("Please pick a photo, a video or an audio file."));
      return;
    }
    if (file.size > MAX_FILE_BYTES) {
      setError(t("Please pick a file under 8 MB."));
      return;
    }
    setAttachment({ dataUrl: await readAsDataUrl(file), kind });
  };

  // Like holding the mic button in Messenger: the voice message is sent as soon as you press Stop
  const startRecording = async () => {
    setError("");
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === "undefined") {
      setError(t("This browser can't record here. Open the playground on http://localhost:3000 (recording needs localhost or https)."));
      return;
    }
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch {
      setError(t("Microphone access was blocked. Allow it in the browser's address bar and try again."));
      return;
    }
    const chat = chatId.current;
    const chunks: Blob[] = [];
    const rec = new MediaRecorder(stream);
    const started = Date.now();
    const tick = setInterval(() => {
      const secs = Math.floor((Date.now() - started) / 1000);
      setRecordSeconds(secs);
      if (secs >= MAX_RECORDING_SECONDS) stopRecording(false);
    }, 250);
    recorder.current = { rec, tick };
    rec.ondataavailable = (e) => {
      if (e.data.size) chunks.push(e.data);
    };
    rec.onstop = async () => {
      stream.getTracks().forEach((t) => t.stop());
      if (recorder.current?.rec === rec) recorder.current = null;
      clearInterval(tick);
      setRecording(false);
      if (cancelledRecs.has(rec) || chat !== chatId.current) return;
      try {
        const { dataUrl, seconds } = await recordingToWav(new Blob(chunks, { type: rec.mimeType }));
        if (seconds < 0.7) {
          setError(t("That recording was too short. Press Voice, speak, then press Stop."));
          return;
        }
        if (chat !== chatId.current) return;
        addCustomerTurn({ role: "customer", text: "", mediaDataUrl: dataUrl, mediaKind: "audio" });
      } catch {
        setError(t("Could not read the recording. Please try again."));
      }
    };
    rec.start();
    setRecordSeconds(0);
    setRecording(true);
  };

  const stopRecording = (cancel: boolean) => {
    const cur = recorder.current;
    if (!cur) return;
    if (cancel) cancelledRecs.add(cur.rec);
    if (cur.rec.state !== "inactive") cur.rec.stop();
  };

  const answerWhenQuiet = () => {
    if (timer.current) clearTimeout(timer.current);
    setWaiting(true);
    timer.current = setTimeout(() => {
      timer.current = null;
      setWaiting(false);
      answer();
    }, COMBINE_MS);
  };

  // Answers every customer message since the bot's last reply, in one request
  const answer = async () => {
    if (inFlight.current) return; // the running request re-checks for new messages when it ends
    const snapshot = turnsRef.current;
    if (snapshot[snapshot.length - 1]?.role !== "customer") return;
    const chat = chatId.current;
    inFlight.current = true;
    setThinking(true);
    setError("");
    let added = 0;
    try {
      // Like Messenger, only media from the customer's latest messages (since the bot's last reply) is sent
      // again, plus the latest photo while it is among the last PHOTO_MEMORY_MESSAGES messages (so "what
      // color is it?" is answered from the photo). Older media becomes a placeholder to keep requests small.
      let firstRecent = snapshot.length;
      while (firstRecent > 0 && snapshot[firstRecent - 1].role === "customer") firstRecent--;
      // A video counts as a photo here: the backend turns it into a few still frames
      const lastPhoto = snapshot
        .map((t) => t.role === "customer" && (t.mediaKind === "image" || t.mediaKind === "video"))
        .lastIndexOf(true);
      const keepPhoto = lastPhoto >= 0 && snapshot.length - lastPhoto <= PHOTO_MEMORY_MESSAGES ? lastPhoto : -1;
      const history = snapshot.slice(-30).map((t, i, list) => {
        const absolute = snapshot.length - list.length + i;
        const keepMedia = t.mediaDataUrl && (absolute >= firstRecent || absolute === keepPhoto);
        const placeholder =
          t.mediaKind === "audio" ? "[earlier voice message]" : t.mediaKind === "video" ? "[earlier video]" : "[earlier photo]";
        return {
          role: t.role,
          text: t.mediaDataUrl && !keepMedia ? `${t.text} ${placeholder}`.trim() : t.text,
          mediaDataUrl: keepMedia ? t.mediaDataUrl : undefined,
        };
      });
      const res = await apiClient.post(`/api/pagebot/shops/${shopId}/playground`, {
        history,
        ...chatState.current,
      });
      if (chat !== chatId.current) return;
      const messages: string[] = res.data.messages || [];
      const placedId: string | undefined = res.data.order?._id;
      const { orderIds } = chatState.current;
      chatState.current = {
        pendingOrder: res.data.pendingOrder ?? null,
        pendingCancel: res.data.pendingCancel ?? null,
        orderIds: placedId && !orderIds.includes(placedId) ? [...orderIds, placedId] : orderIds,
        offTopicStrikes: res.data.offTopicStrikes ?? 0,
      };
      setBotStopped(Boolean(res.data.botStopped));
      const replies: Turn[] = messages.map((m, i) => ({
        role: "bot" as const,
        text: m,
        orderCode: i === messages.length - 1 ? res.data.order?.code : undefined,
        cancelledCode: i === messages.length - 1 ? res.data.cancelledOrder?.code : undefined,
        editedCode: i === messages.length - 1 ? res.data.editedOrder?.code : undefined,
        handoff: i === messages.length - 1 ? res.data.handoff : undefined,
        handoffReason: i === messages.length - 1 ? res.data.handoffReason : undefined,
      }));
      added = replies.length;
      // Messages typed while the bot was thinking stay after its reply
      updateTurns((cur) => [...cur.slice(0, snapshot.length), ...replies, ...cur.slice(snapshot.length)]);
    } catch (err) {
      if (chat === chatId.current) setError(errorMessage(err));
    } finally {
      if (chat === chatId.current) {
        inFlight.current = false;
        setThinking(false);
        const typedMeanwhile = turnsRef.current.length - snapshot.length - added;
        if (typedMeanwhile > 0 && !timer.current) answerWhenQuiet();
      }
    }
  };

  const addCustomerTurn = (turn: Turn) => {
    updateTurns((cur) => [...cur, turn]);
    setError("");
    answerWhenQuiet();
  };

  const send = (e: FormEvent) => {
    e.preventDefault();
    if (!text.trim() && !attachment) return;
    addCustomerTurn({
      role: "customer",
      text: text.trim(),
      mediaDataUrl: attachment?.dataUrl,
      mediaKind: attachment?.kind,
    });
    setText("");
    setAttachment(undefined);
  };

  const newChat = () => {
    chatId.current += 1;
    stopRecording(true);
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    inFlight.current = false;
    chatState.current = { pendingOrder: null, pendingCancel: null, orderIds: [], offTopicStrikes: 0 };
    updateTurns(() => []);
    setWaiting(false);
    setThinking(false);
    setBotStopped(false);
    setError("");
  };

  return (
    // Fits the screen inside the PageBot frame (same sizes as the Inbox)
    <div className="flex h-[calc(100dvh-10.5rem)] max-w-3xl flex-col md:h-[calc(100dvh-4rem)]">
      <div className="mb-3 flex items-start justify-between gap-2">
        <div>
          <h1 className="text-2xl font-bold">{t("Test Playground")}</h1>
          <p className="text-sm text-gray-600">
            {t(
              "Pretend to be a customer. Try Banglish, send a product screenshot or a voice message, haggle, place an order. Like on Messenger, the bot waits about 3 s after your last message, so several quick messages get one answer."
            )}
          </p>
        </div>
        <button className={secondaryButton} onClick={newChat} disabled={!turns.length}>
          {t("New chat")}
        </button>
      </div>

      <div className="flex flex-1 flex-col gap-2 overflow-y-auto rounded border p-3">
        {!turns.length ? (
          <div className="m-auto text-center text-sm text-gray-500">
            {t("Try: “red kurti ache? price koto?”, attach a photo of one of your products, or press Voice and ask out loud.")}
          </div>
        ) : null}
        {turns.map((turn, i) => (
          <div
            key={i}
            className={`max-w-[85%] whitespace-pre-wrap rounded-lg px-3 py-2 text-sm [overflow-wrap:anywhere] md:max-w-[75%] ${
              turn.role === "customer" ? "self-end bg-blue-600 text-white" : "self-start bg-gray-100 text-gray-900"
            }`}
          >
            {turn.mediaDataUrl && turn.mediaKind === "audio" ? (
              <audio src={turn.mediaDataUrl} controls className="mb-1 h-10 max-w-full" />
            ) : turn.mediaDataUrl && turn.mediaKind === "video" ? (
              <video src={turn.mediaDataUrl} controls className="mb-1 max-h-64 max-w-full rounded" />
            ) : turn.mediaDataUrl ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={turn.mediaDataUrl} alt="" className="mb-1 max-h-48 max-w-full rounded" />
            ) : null}
            {turn.text}
            {turn.orderCode ? (
              <div className="mt-1 text-xs">
                <Link href={`/pagebot/${shopId}/orders`} className="underline">
                  {t("Order #{code} created → Orders", { code: turn.orderCode })}
                </Link>
              </div>
            ) : null}
            {turn.cancelledCode ? (
              <div className="mt-1 text-xs">
                <Link href={`/pagebot/${shopId}/orders`} className="underline">
                  {t("Order #{code} cancelled by customer → Orders", { code: turn.cancelledCode })}
                </Link>
              </div>
            ) : null}
            {turn.editedCode ? (
              <div className="mt-1 text-xs">
                <Link href={`/pagebot/${shopId}/orders`} className="underline">
                  {t("Order #{code} changed by customer → Orders", { code: turn.editedCode })}
                </Link>
              </div>
            ) : null}
            {turn.handoff ? (
              <div className="mt-1 text-xs text-red-700">
                {t("⚑ Bot handed this conversation to a human")}
                {turn.handoffReason ? ` (${turn.handoffReason})` : ""}
              </div>
            ) : null}
          </div>
        ))}
        {thinking ? (
          <div className="self-start rounded-lg bg-gray-100 px-3 py-2 text-sm text-gray-500">{t("typing…")}</div>
        ) : waiting ? (
          <div className="self-start px-1 text-xs text-gray-400">{t("waiting for more messages…")}</div>
        ) : null}
        {botStopped ? (
          <div className="self-center rounded bg-gray-100 px-3 py-2 text-center text-xs text-gray-600">
            {t(
              "⛔ The bot stopped for this customer after 3 off-topic messages in a row and won't call the AI again. On Messenger the chat shows \"bot stopped: off-topic\" in the Inbox, where you can resume it. Press New chat to reset."
            )}
          </div>
        ) : null}
        <div ref={bottomRef} />
      </div>

      {error ? <div className="mt-2 rounded bg-red-50 p-2 text-sm text-red-700">{error}</div> : null}

      {recording ? (
        <div className="mt-3 flex items-center gap-2">
          <div className="flex-1 rounded border border-red-300 bg-red-50 px-3 py-2 text-sm text-red-700">
            {t("● Recording {time} — speak as the customer, then press Stop to send", {
              time: `${Math.floor(recordSeconds / 60)}:${String(recordSeconds % 60).padStart(2, "0")}`,
            })}
          </div>
          <button type="button" className={secondaryButton} onClick={() => stopRecording(true)}>
            {t("Cancel")}
          </button>
          <button type="button" className={primaryButton} onClick={() => stopRecording(false)}>
            {t("Stop & send")}
          </button>
        </div>
      ) : (
        <form onSubmit={send} className="mt-3 flex items-center gap-2">
          <label className={`${secondaryButton} cursor-pointer whitespace-nowrap`} title={t("Attach a photo, a video (e.g. a screen recording of a Reel) or an audio file")}>
            {attachment ? (attachment.kind === "audio" ? t("Audio ✓") : attachment.kind === "video" ? t("Video ✓") : t("Photo ✓")) : t("Attach")}
            <input
              type="file"
              accept="image/*,video/*,audio/*"
              className="hidden"
              onChange={(e) => {
                pickFile(e.target.files?.[0]);
                e.target.value = "";
              }}
            />
          </label>
          <button type="button" className={`${secondaryButton} whitespace-nowrap`} onClick={startRecording}>
            {t("🎤 Voice")}
          </button>
          <input className={inputClass} value={text} onChange={(e) => setText(e.target.value)} placeholder={t("Write as a customer…")} />
          <button className={primaryButton} disabled={!text.trim() && !attachment}>
            {t("Send")}
          </button>
        </form>
      )}
    </div>
  );
}
