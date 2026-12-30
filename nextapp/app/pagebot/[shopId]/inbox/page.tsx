"use client";

import { useParams } from "next/navigation";
import { FormEvent, useCallback, useEffect, useRef, useState } from "react";
import apiClient from "../../../lib/api-client";
import { Conversation, Message, errorMessage, inputClass, primaryButton, secondaryButton } from "components/pagebot/types";
import { PAGE_SIZES, cursorOf, mergeById } from "components/pagebot/paging";

const POLL_MS = 5000;

// The server gives private media fresh links (valid 1 hour) on every refresh. A new link makes a playing voice
// message or video start again, so a link is kept for 30 minutes and only then swapped for a newer one.
const KEEP_LINK_MS = 30 * 60 * 1000;
type KeptLink = { path: string; url: string; at: number };

/** The link without its signature, so two links to the same file compare equal. */
function linkPath(url: string): string {
  return url.split("?")[0];
}

/** Gives each message's media the link it had before, while that link is still fresh enough. */
function keepLinks(messages: Message[], kept: Map<string, KeptLink>, now = Date.now()): Message[] {
  const keep = (key: string, url: string | undefined) => {
    if (!url) return url;
    const old = kept.get(key);
    if (old && old.path === linkPath(url) && now - old.at < KEEP_LINK_MS) return old.url;
    kept.set(key, { path: linkPath(url), url, at: now });
    return url;
  };
  return messages.map((m) =>
    m.attachments.length
      ? {
          ...m,
          attachments: m.attachments.map((a, i) => ({
            ...a,
            url: keep(`${m._id}:${i}:url`, a.url) as string,
            imageUrl: keep(`${m._id}:${i}:image`, a.imageUrl),
          })),
        }
      : m
  );
}

const roleStyle: Record<Message["role"], string> = {
  customer: "bg-gray-100 text-gray-900 self-start",
  bot: "bg-blue-600 text-white self-end",
  owner: "bg-green-600 text-white self-end",
};
const roleLabel: Record<Message["role"], string> = { customer: "Customer", bot: "PageBot", owner: "You" };

const MEDIA_TYPES = ["image", "video", "audio", "file"];
const typeName: Record<string, string> = { image: "Photo", video: "Video", audio: "Voice message", file: "File" };

function Attachment({ a }: { a: Message["attachments"][number] }) {
  if (a.removed && MEDIA_TYPES.includes(a.type)) {
    // Our copy was deleted after the keep period, and Facebook's own link has expired by then
    return (
      <span className="mt-1 block rounded border border-dashed border-gray-400 px-2 py-1 text-xs italic opacity-80">
        {typeName[a.type]} no longer stored (older than {a.type === "video" ? "30" : "90"} days)
      </span>
    );
  }
  if (a.type === "image") {
    // eslint-disable-next-line @next/next/no-img-element
    return <img src={a.url} alt="" className="mt-1 max-h-48 max-w-full rounded" />;
  }
  if (a.type === "video") return <video src={a.url} controls className="mt-1 max-h-48 max-w-full rounded" />;
  if (a.type === "audio") return <audio src={a.url} controls className="mt-1 max-w-full" />;
  if (a.type === "link" && !a.title) {
    return <span className="mt-1 block text-xs text-gray-500">Opened from a link marked “{a.ref}”</span>;
  }
  if (a.title || a.imageUrl) {
    // A post the customer shared into the chat
    return (
      <a href={a.url} target="_blank" rel="noreferrer" className="mt-1 block rounded border border-gray-300 p-2 text-sm">
        {a.imageUrl && !a.removed && (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={a.imageUrl} alt="" className="mb-1 max-h-40 rounded" />
        )}
        <span className="block text-xs text-gray-500">
          {a.type === "ad" ? "Came from the shop's ad" : a.type === "link" ? "Opened from the shop's link" : `Shared ${a.type}`}
        </span>
        {a.title && <span className="block">{a.title}</span>}
      </a>
    );
  }
  return (
    <a href={a.url} target="_blank" rel="noreferrer" className="mt-1 block underline">
      [{a.type}]
    </a>
  );
}

export default function Inbox() {
  const { shopId } = useParams<{ shopId: string }>();
  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [moreConversations, setMoreConversations] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [messages, setMessages] = useState<Message[]>([]);
  const [olderMessages, setOlderMessages] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [reply, setReply] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState("");
  const bottomRef = useRef<HTMLDivElement>(null);
  // The chat on screen right now: an answer for a chat the owner already left is thrown away
  const selectedRef = useRef<string | null>(null);
  const keptLinks = useRef(new Map<string, KeptLink>());

  const selected = conversations.find((c) => c._id === selectedId) || null;

  const loadConversations = useCallback(
    () =>
      apiClient
        .get(`/api/pagebot/shops/${shopId}/conversations`)
        .then((res) => {
          const page: Conversation[] = res.data || [];
          setConversations((shown) => mergeById(shown, page, "lastMessageAt", "newest-first"));
          setMoreConversations((more) => more || page.length >= PAGE_SIZES.conversations);
        })
        .catch((e) => setError(errorMessage(e))),
    [shopId]
  );

  const loadMessages = useCallback(
    (id: string) =>
      apiClient
        .get(`/api/pagebot/shops/${shopId}/conversations/${id}/messages`)
        .then((res) => {
          if (selectedRef.current !== id) return;
          const page = keepLinks(res.data || [], keptLinks.current);
          setMessages((shown) => mergeById(shown, page, "createdAt", "oldest-first"));
          setOlderMessages((older) => older || page.length >= PAGE_SIZES.messages);
        })
        .catch((e) => {
          if (selectedRef.current === id) setError(errorMessage(e));
        }),
    [shopId]
  );

  const loadMoreConversations = async () => {
    const last = conversations[conversations.length - 1];
    if (!last) return;
    setLoadingMore(true);
    try {
      const res = await apiClient.get(`/api/pagebot/shops/${shopId}/conversations`, {
        params: { before: cursorOf(last, "lastMessageAt") },
      });
      const page: Conversation[] = res.data || [];
      setConversations((shown) => mergeById(shown, page, "lastMessageAt", "newest-first"));
      setMoreConversations(page.length >= PAGE_SIZES.conversations);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setLoadingMore(false);
    }
  };

  const loadOlderMessages = async () => {
    const id = selectedId;
    const first = messages[0];
    if (!id || !first) return;
    setLoadingMore(true);
    try {
      const res = await apiClient.get(`/api/pagebot/shops/${shopId}/conversations/${id}/messages`, {
        params: { before: cursorOf(first, "createdAt") },
      });
      if (selectedRef.current !== id) return;
      const page = keepLinks(res.data || [], keptLinks.current);
      setMessages((shown) => mergeById(shown, page, "createdAt", "oldest-first"));
      setOlderMessages(page.length >= PAGE_SIZES.messages);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setLoadingMore(false);
    }
  };

  const openChat = (id: string | null) => {
    if (id === selectedRef.current) return;
    // Clear the old chat at once so its messages never show under the new one
    selectedRef.current = id;
    setSelectedId(id);
    setMessages([]);
    setOlderMessages(false);
    setReply("");
    setError("");
  };

  // Simple polling: good enough for the MVP (a socket can replace it later)
  useEffect(() => {
    loadConversations();
    const timer = setInterval(() => {
      loadConversations();
      if (selectedId) loadMessages(selectedId);
    }, POLL_MS);
    return () => clearInterval(timer);
  }, [loadConversations, loadMessages, selectedId]);

  useEffect(() => {
    if (selectedId) loadMessages(selectedId);
  }, [selectedId, loadMessages]);

  // Scroll down for a new message, but not when older messages are added at the top
  const newestId = messages[messages.length - 1]?._id;
  useEffect(() => {
    bottomRef.current?.scrollIntoView({ block: "end" });
  }, [newestId]);

  const setPaused = async (botPaused: boolean) => {
    if (!selected) return;
    try {
      const res = await apiClient.patch(`/api/pagebot/shops/${shopId}/conversations/${selected._id}`, { botPaused });
      setConversations((list) => list.map((c) => (c._id === selected._id ? res.data : c)));
    } catch (err) {
      setError(errorMessage(err));
    }
  };

  const send = async (e: FormEvent) => {
    e.preventDefault();
    if (!selected || !reply.trim()) return;
    setSending(true);
    setError("");
    try {
      const id = selected._id;
      await apiClient.post(`/api/pagebot/shops/${shopId}/conversations/${id}/reply`, { text: reply.trim() });
      if (selectedRef.current === id) setReply("");
      await Promise.all([loadMessages(selected._id), loadConversations()]);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setSending(false);
    }
  };

  return (
    <div className="flex h-[calc(100dvh-2rem)] min-h-[28rem] flex-col md:h-[calc(100vh-3rem)]">
      <h1 className="mb-1 text-2xl font-bold">Inbox</h1>
      <p className={`mb-3 text-sm text-gray-600 ${selectedId ? "hidden md:block" : ""}`}>
        Messenger conversations the bot has handled. Replying here, or from the Page inbox on Facebook, pauses the bot
        for that customer until you resume it.
      </p>
      {error ? <div className="mb-3 rounded bg-red-50 p-3 text-sm text-red-700">{error}</div> : null}

      <div className="flex min-h-0 flex-1 overflow-hidden rounded border">
        {/* On a phone only one side shows: the list, or the open chat with a Back button */}
        <ul className={`w-full flex-none overflow-y-auto md:block md:w-72 md:border-r ${selectedId ? "hidden" : ""}`}>
          {!conversations.length ? <li className="p-4 text-sm text-gray-500">No conversations yet.</li> : null}
          {conversations.map((c) => (
            <li key={c._id}>
              <button
                className={`block w-full border-b p-3 text-left hover:bg-gray-50 ${c._id === selectedId ? "bg-blue-50" : ""}`}
                onClick={() => openChat(c._id)}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="truncate font-medium">{c.customerName || `Customer ${c.psid.slice(-4)}`}</span>
                  {c.aiFailed ? (
                    <span className="flex-none rounded bg-red-100 px-1.5 text-xs text-red-700">AI error: needs you</span>
                  ) : c.needsHuman ? (
                    <span className="flex-none rounded bg-red-100 px-1.5 text-xs text-red-700">needs you</span>
                  ) : c.botStoppedOffTopic ? (
                    <span className="flex-none rounded bg-gray-200 px-1.5 text-xs text-gray-700">bot stopped: off-topic</span>
                  ) : c.botPaused ? (
                    <span className="flex-none rounded bg-yellow-100 px-1.5 text-xs text-yellow-800">bot paused</span>
                  ) : null}
                </div>
                {c.lastReferral ? (
                  <div className="truncate text-[11px] text-blue-700">
                    {c.lastReferral.type === "ad" ? "From ad" : "From link"}: {c.lastReferral.title || "—"}
                  </div>
                ) : null}
                <div className="truncate text-xs text-gray-500">{c.lastMessagePreview}</div>
                <div className="text-[10px] text-gray-400">{new Date(c.lastMessageAt).toLocaleString()}</div>
              </button>
            </li>
          ))}
          {moreConversations ? (
            <li className="p-3">
              <button className={`${secondaryButton} w-full`} onClick={loadMoreConversations} disabled={loadingMore}>
                {loadingMore ? "Loading…" : "Load older conversations"}
              </button>
            </li>
          ) : null}
        </ul>

        <div className={`min-w-0 flex-1 flex-col md:flex ${selectedId ? "flex" : "hidden"}`}>
          {!selected ? (
            <div className="m-auto text-sm text-gray-500">{selectedId ? "Loading…" : "Pick a conversation."}</div>
          ) : (
            <>
              <div className="flex flex-wrap items-center justify-between gap-2 border-b p-3">
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      className="rounded border px-2 py-0.5 text-sm text-gray-700 md:hidden"
                      onClick={() => openChat(null)}
                    >
                      ← Back
                    </button>
                    <span className="truncate font-medium">{selected.customerName || `Customer ${selected.psid.slice(-4)}`}</span>
                  </div>
                  {selected.aiFailed ? (
                    <div className="text-xs text-red-700">
                      The AI could not answer the last message (often the Gemini quota ran out). The customer was told
                      the team will reply. Please answer them; the bot tries again on their next message.
                    </div>
                  ) : null}
                  {selected.needsHuman && selected.handoffReason ? (
                    <div className="text-xs text-red-700 [overflow-wrap:anywhere]">Bot&apos;s note: {selected.handoffReason}</div>
                  ) : null}
                  {selected.botPaused && selected.autoResumeAt && !selected.botStoppedOffTopic ? (
                    <div className="text-xs text-gray-500">
                      Paused because you replied. If the customer writes after{" "}
                      {new Date(selected.autoResumeAt).toLocaleString()}, the bot takes over again (each reply of
                      yours moves this later). Use &quot;Pause bot&quot; to keep it off for good.
                    </div>
                  ) : null}
                  {selected.botStoppedOffTopic ? (
                    <div className="text-xs text-gray-500">
                      The bot stopped after 3 off-topic messages in a row. Resume it if this is a real customer.
                    </div>
                  ) : null}
                </div>
                {selected.botPaused ? (
                  <div className="flex flex-none gap-2">
                    {selected.autoResumeAt && !selected.botStoppedOffTopic ? (
                      <button className={secondaryButton} onClick={() => setPaused(true)}>
                        Pause bot
                      </button>
                    ) : null}
                    <button className={primaryButton} onClick={() => setPaused(false)}>
                      Resume bot
                    </button>
                  </div>
                ) : (
                  <button className={secondaryButton} onClick={() => setPaused(true)}>
                    Pause bot (I&apos;ll handle it)
                  </button>
                )}
              </div>

              <div className="flex flex-1 flex-col gap-2 overflow-y-auto p-3">
                {olderMessages ? (
                  <button className={`${secondaryButton} self-center`} onClick={loadOlderMessages} disabled={loadingMore}>
                    {loadingMore ? "Loading…" : "Load earlier messages"}
                  </button>
                ) : null}
                {messages.map((m) =>
                  m.editOf ? (
                    // The customer edited a message the bot had already answered: shown as a note, not a bubble
                    <div key={m._id} className="max-w-full self-center rounded bg-amber-50 px-3 py-1 text-center text-xs text-amber-800 [overflow-wrap:anywhere]">
                      ✏️ {m.text.replace(/^\[edited an earlier message: /, "Customer edited an earlier message: ").replace(/\]$/, "")}
                    </div>
                  ) : (
                  <div
                    key={m._id}
                    className={`max-w-[85%] whitespace-pre-wrap rounded-lg px-3 py-2 text-sm [overflow-wrap:anywhere] md:max-w-[75%] ${roleStyle[m.role]} ${
                      m.notDelivered ? "border-2 border-dashed border-red-400 opacity-80" : ""
                    }`}
                  >
                    <div className="mb-0.5 text-[10px] opacity-70">
                      {roleLabel[m.role]} · {new Date(m.createdAt).toLocaleTimeString()}
                    </div>
                    {m.notDelivered ? (
                      <div className="mb-1 rounded bg-red-100 px-1.5 py-0.5 text-xs font-medium text-red-700">
                        ⚠️ Not delivered: the customer never got this. {m.notDelivered}
                      </div>
                    ) : null}
                    {m.text}
                    {m.editedAt ? (
                      <div className="mt-1 text-[11px] italic opacity-70">
                        ✏️ edited{m.originalText !== undefined ? ` · first said: “${m.originalText}”` : ""}
                      </div>
                    ) : null}
                    {m.attachments.map((a, i) => (
                      <Attachment key={i} a={a} />
                    ))}
                  </div>
                  )
                )}
                <div ref={bottomRef} />
              </div>

              <form onSubmit={send} className="flex gap-2 border-t p-2 md:p-3">
                <input className={inputClass} value={reply} onChange={(e) => setReply(e.target.value)} placeholder="Reply as the shop…" />
                <button className={primaryButton} disabled={sending || !reply.trim()}>
                  {sending ? "Sending…" : "Send"}
                </button>
              </form>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
