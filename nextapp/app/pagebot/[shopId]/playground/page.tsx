"use client";

import Link from "next/link";
import { useParams } from "next/navigation";
import { FormEvent, useEffect, useRef, useState } from "react";
import apiClient from "../../../lib/api-client";
import { errorMessage, inputClass, primaryButton, secondaryButton } from "components/pagebot/types";

type Turn = {
  role: "customer" | "bot";
  text: string;
  imageDataUrl?: string;
  orderCode?: string;
  cancelledCode?: string;
  editedCode?: string;
  handoff?: boolean;
};

const MAX_IMAGE_BYTES = 8 * 1024 * 1024;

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
/** Like Messenger: the bot waits until the customer has been quiet this long, then answers everything at once. */
const COMBINE_MS = 3000;

export default function Playground() {
  const { shopId } = useParams<{ shopId: string }>();
  const [turns, setTurns] = useState<Turn[]>([]);
  const [text, setText] = useState("");
  const [image, setImage] = useState<string | undefined>();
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

  const updateTurns = (change: (cur: Turn[]) => Turn[]) => {
    turnsRef.current = change(turnsRef.current);
    setTurns(turnsRef.current);
  };

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ block: "end" });
  }, [turns.length, thinking, waiting]);

  useEffect(() => () => {
    if (timer.current) clearTimeout(timer.current);
  }, []);

  const pickImage = async (file: File | undefined) => {
    if (!file) return;
    if (file.size > MAX_IMAGE_BYTES) {
      setError("Please pick an image under 8 MB.");
      return;
    }
    setImage(await readAsDataUrl(file));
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
      // Only the latest customer photo is sent again; older ones become a placeholder to keep requests small
      const lastImageIndex = snapshot.map((t) => Boolean(t.imageDataUrl)).lastIndexOf(true);
      const history = snapshot.slice(-30).map((t, i, list) => {
        const absolute = snapshot.length - list.length + i;
        const keepImage = t.imageDataUrl && absolute === lastImageIndex;
        return {
          role: t.role,
          text: t.imageDataUrl && !keepImage ? `${t.text} [earlier photo]`.trim() : t.text,
          imageDataUrl: keepImage ? t.imageDataUrl : undefined,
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

  const send = (e: FormEvent) => {
    e.preventDefault();
    if (!text.trim() && !image) return;
    updateTurns((cur) => [...cur, { role: "customer", text: text.trim(), imageDataUrl: image }]);
    setText("");
    setImage(undefined);
    setError("");
    answerWhenQuiet();
  };

  const newChat = () => {
    chatId.current += 1;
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
    <div className="flex h-[calc(100vh-3rem)] max-w-3xl flex-col">
      <div className="mb-3 flex items-start justify-between gap-2">
        <div>
          <h1 className="text-2xl font-bold">Test Playground</h1>
          <p className="text-sm text-gray-600">
            Pretend to be a customer. Try Banglish, send a product screenshot, haggle, place an order. Like on
            Messenger, the bot waits about 3 s after your last message, so several quick messages get one answer.
          </p>
        </div>
        <button className={secondaryButton} onClick={newChat} disabled={!turns.length}>
          New chat
        </button>
      </div>

      <div className="flex flex-1 flex-col gap-2 overflow-y-auto rounded border p-3">
        {!turns.length ? (
          <div className="m-auto text-center text-sm text-gray-500">
            Try: “red kurti ache? price koto?”, or attach a photo of one of your products.
          </div>
        ) : null}
        {turns.map((t, i) => (
          <div
            key={i}
            className={`max-w-[75%] whitespace-pre-wrap rounded-lg px-3 py-2 text-sm ${
              t.role === "customer" ? "self-end bg-blue-600 text-white" : "self-start bg-gray-100 text-gray-900"
            }`}
          >
            {t.imageDataUrl ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={t.imageDataUrl} alt="" className="mb-1 max-h-48 rounded" />
            ) : null}
            {t.text}
            {t.orderCode ? (
              <div className="mt-1 text-xs">
                <Link href={`/pagebot/${shopId}/orders`} className="underline">
                  Order #{t.orderCode} created → Orders
                </Link>
              </div>
            ) : null}
            {t.cancelledCode ? (
              <div className="mt-1 text-xs">
                <Link href={`/pagebot/${shopId}/orders`} className="underline">
                  Order #{t.cancelledCode} cancelled by customer → Orders
                </Link>
              </div>
            ) : null}
            {t.editedCode ? (
              <div className="mt-1 text-xs">
                <Link href={`/pagebot/${shopId}/orders`} className="underline">
                  Order #{t.editedCode} changed by customer → Orders
                </Link>
              </div>
            ) : null}
            {t.handoff ? <div className="mt-1 text-xs text-red-700">⚑ Bot handed this conversation to a human</div> : null}
          </div>
        ))}
        {thinking ? (
          <div className="self-start rounded-lg bg-gray-100 px-3 py-2 text-sm text-gray-500">typing…</div>
        ) : waiting ? (
          <div className="self-start px-1 text-xs text-gray-400">waiting for more messages…</div>
        ) : null}
        {botStopped ? (
          <div className="self-center rounded bg-gray-100 px-3 py-2 text-center text-xs text-gray-600">
            ⛔ The bot stopped for this customer after 3 off-topic messages in a row and won&apos;t call the AI again.
            On Messenger the chat shows &quot;bot stopped: off-topic&quot; in the Inbox, where you can resume it. Press
            New chat to reset.
          </div>
        ) : null}
        <div ref={bottomRef} />
      </div>

      {error ? <div className="mt-2 rounded bg-red-50 p-2 text-sm text-red-700">{error}</div> : null}

      <form onSubmit={send} className="mt-3 flex items-center gap-2">
        <label className={`${secondaryButton} cursor-pointer whitespace-nowrap`}>
          {image ? "Photo ✓" : "Photo"}
          <input
            type="file"
            accept="image/*"
            className="hidden"
            onChange={(e) => {
              pickImage(e.target.files?.[0]);
              e.target.value = "";
            }}
          />
        </label>
        <input className={inputClass} value={text} onChange={(e) => setText(e.target.value)} placeholder="Write as a customer…" />
        <button className={primaryButton} disabled={!text.trim() && !image}>
          Send
        </button>
      </form>
    </div>
  );
}
