"use client";

import { useParams } from "next/navigation";
import { FormEvent, useCallback, useEffect, useRef, useState } from "react";
import apiClient from "../../../lib/api-client";
import { Conversation, Message, errorMessage, inputClass, primaryButton, secondaryButton } from "components/pagebot/types";
import { PAGE_SIZES, cursorOf, mergeById } from "components/pagebot/paging";

const POLL_MS = 5000;

// A half-typed reply is kept per chat (in this tab), so opening another chat or another page doesn't lose it
const draftKey = (shopId: string, conversationId: string) => `pagebot:draft:${shopId}:${conversationId}`;
function readDraft(shopId: string, conversationId: string | null): string {
  if (!conversationId) return "";
  try {
    return sessionStorage.getItem(draftKey(shopId, conversationId)) || "";
  } catch {
    return "";
  }
}
function writeDraft(shopId: string, conversationId: string, text: string): void {
  try {
    if (text) sessionStorage.setItem(draftKey(shopId, conversationId), text);
    else sessionStorage.removeItem(draftKey(shopId, conversationId));
  } catch {
    // storage full or blocked: the draft just isn't kept
  }
}

/** The server said this shop is gone or the login ended: refreshing again won't help. */
const stopsRefreshing = (error: any) => [401, 403, 404].includes(error?.response?.status);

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
  // An error from something the owner did stays until the next action; a failed refresh goes away when one works
  const [error, setError] = useState("");
  const [refreshError, setRefreshError] = useState("");
  const [stopped, setStopped] = useState(false);
  const bottomRef = useRef<HTMLDivElement>(null);
  // A refresh still on its way isn't started again (slow mobile data)
  const loadingChats = useRef(false);
  const loadingChat = useRef(false);
  // Counts the owner's pause/resume clicks: a list refresh that started before one is thrown away, so it
  // can't flip the button back for a few seconds
  const chatChanges = useRef(0);
  // The chat on screen right now: an answer for a chat the owner already left is thrown away
  const selectedRef = useRef<string | null>(null);
  const keptLinks = useRef(new Map<string, KeptLink>());

  const selected = conversations.find((c) => c._id === selectedId) || null;

  const refreshFailed = useCallback((e: any) => {
    setRefreshError(errorMessage(e));
    if (stopsRefreshing(e)) setStopped(true);
  }, []);

  const loadConversations = useCallback(async () => {
    if (loadingChats.current) return;
    loadingChats.current = true;
    const startedAt = chatChanges.current;
    try {
      const res = await apiClient.get(`/api/pagebot/shops/${shopId}/conversations`);
      if (chatChanges.current !== startedAt) return;
      const page: Conversation[] = res.data || [];
      setConversations((shown) => mergeById(shown, page, "lastMessageAt", "newest-first"));
      setMoreConversations((more) => more || page.length >= PAGE_SIZES.conversations);
      setRefreshError("");
    } catch (e) {
      refreshFailed(e);
    } finally {
      loadingChats.current = false;
    }
  }, [shopId, refreshFailed]);

  const loadMessages = useCallback(
    async (id: string, force = false) => {
      if (loadingChat.current && !force) return;
      loadingChat.current = true;
      try {
        const res = await apiClient.get(`/api/pagebot/shops/${shopId}/conversations/${id}/messages`);
        if (selectedRef.current !== id) return;
        const page = keepLinks(res.data || [], keptLinks.current);
        setMessages((shown) => mergeById(shown, page, "createdAt", "oldest-first"));
        setOlderMessages((older) => older || page.length >= PAGE_SIZES.messages);
        setRefreshError("");
        return page;
      } catch (e) {
        if (selectedRef.current === id) refreshFailed(e);
      } finally {
        loadingChat.current = false;
      }
    },
    [shopId, refreshFailed]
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
    setReply(readDraft(shopId, id));
    setError("");
  };

  // Home links straight to a chat: /inbox?c=<conversation id>
  useEffect(() => {
    const wanted = new URLSearchParams(window.location.search).get("c");
    if (wanted) openChat(wanted);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const typeReply = (text: string) => {
    setReply(text);
    if (selectedRef.current) writeDraft(shopId, selectedRef.current, text);
  };

  // Simple polling: good enough for the MVP (a socket can replace it later). Not while the tab is hidden
  // (it catches up as soon as the owner comes back), and not after the shop was deleted or the login ended.
  useEffect(() => {
    if (stopped) return;
    const refresh = () => {
      if (document.hidden) return;
      loadConversations();
      if (selectedId) loadMessages(selectedId);
    };
    loadConversations();
    const timer = setInterval(refresh, POLL_MS);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [loadConversations, loadMessages, selectedId, stopped]);

  useEffect(() => {
    if (selectedId) loadMessages(selectedId, true);
  }, [selectedId, loadMessages]);

  // Scroll down for a new message, but not when older messages are added at the top
  const newestId = messages[messages.length - 1]?._id;
  useEffect(() => {
    bottomRef.current?.scrollIntoView({ block: "end" });
  }, [newestId]);

  const [pausing, setPausing] = useState(false);
  const setPaused = async (botPaused: boolean) => {
    if (!selected) return;
    chatChanges.current += 1;
    setPausing(true);
    try {
      const res = await apiClient.patch(`/api/pagebot/shops/${shopId}/conversations/${selected._id}`, { botPaused });
      chatChanges.current += 1;
      setConversations((list) => list.map((c) => (c._id === selected._id ? res.data : c)));
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setPausing(false);
    }
  };

  const send = async (e: FormEvent) => {
    e.preventDefault();
    if (!selected || !reply.trim()) return;
    const id = selected._id;
    const text = reply.trim();
    const sent = () => {
      writeDraft(shopId, id, "");
      if (selectedRef.current === id) setReply("");
    };
    setSending(true);
    setError("");
    try {
      await apiClient.post(`/api/pagebot/shops/${shopId}/conversations/${id}/reply`, { text });
      sent();
      await Promise.all([loadMessages(id, true), loadConversations()]);
    } catch (err: any) {
      if (err?.response) {
        setError(errorMessage(err));
      } else {
        // No answer (the connection dropped): the reply may still have reached the customer. Look before
        // letting the owner press Send again, so they don't send it twice.
        const latest = await loadMessages(id, true);
        const last = latest?.filter((m) => m.role === "owner").pop();
        if (last && last.text.trim() === text) sent();
        else setError("The connection dropped, so it's not clear the reply was sent. Check the chat above before sending it again.");
      }
    } finally {
      setSending(false);
    }
  };

  return (
    // The full screen minus the frame, so the reply box is always on screen. Phones: top bar (3.5rem), padding
    // (1rem) and room for the bottom tab bar (6rem); laptops: just the page padding (2 × 2rem)
    <div className="flex h-[calc(100dvh-10.5rem)] min-h-[24rem] flex-col md:h-[calc(100dvh-4rem)]">
      <h1 className="mb-1 text-2xl font-bold">Inbox</h1>
      <p className={`mb-3 text-sm text-gray-600 ${selectedId ? "hidden md:block" : ""}`}>
        Messenger conversations the bot has handled. Replying here, or from the Page inbox on Facebook, pauses the bot
        for that customer until you resume it.
      </p>
      {error ? <div className="mb-3 rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-800">{error}</div> : null}
      {refreshError && !error ? (
        <div className="mb-3 rounded bg-amber-50 p-3 text-sm text-amber-800">
          {stopped ? `Stopped refreshing: ${refreshError}. Reload the page.` : `Couldn't refresh (${refreshError}). Trying again…`}
        </div>
      ) : null}

      <div className="flex min-h-0 flex-1 overflow-hidden rounded-xl border border-gray-200 bg-white shadow-sm">
        {/* On a phone only one side shows: the list, or the open chat with a Back button */}
        <ul className={`w-full flex-none overflow-y-auto md:block md:w-72 md:border-r ${selectedId ? "hidden" : ""}`}>
          {!conversations.length ? (
            <li className="p-6 text-center text-sm text-gray-600">
              <div className="mb-1 text-3xl" aria-hidden>💬</div>
              No chats yet. When customers message your Facebook Page, they show up here.
            </li>
          ) : null}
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
                  <div className="truncate text-xs text-blue-700">
                    {c.lastReferral.type === "ad" ? "From ad" : "From link"}: {c.lastReferral.title || "—"}
                  </div>
                ) : null}
                <div className="truncate text-xs text-gray-500">{c.lastMessagePreview}</div>
                <div className="text-xs text-gray-400">{new Date(c.lastMessageAt).toLocaleString()}</div>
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
                      <button className={secondaryButton} onClick={() => setPaused(true)} disabled={pausing}>
                        Pause bot
                      </button>
                    ) : null}
                    <button className={primaryButton} onClick={() => setPaused(false)} disabled={pausing}>
                      Resume bot
                    </button>
                  </div>
                ) : (
                  <button className={secondaryButton} onClick={() => setPaused(true)} disabled={pausing}>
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
                    <div className="mb-0.5 text-xs opacity-70">
                      {roleLabel[m.role]} · {new Date(m.createdAt).toLocaleTimeString()}
                    </div>
                    {m.notDelivered ? (
                      <div className="mb-1 rounded bg-red-100 px-1.5 py-0.5 text-xs font-medium text-red-700">
                        ⚠️ Not delivered: the customer never got this. {m.notDelivered}
                      </div>
                    ) : null}
                    {m.text}
                    {m.editedAt ? (
                      <div className="mt-1 text-xs italic opacity-70">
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
                <input
                  className={inputClass}
                  value={reply}
                  onChange={(e) => typeReply(e.target.value)}
                  placeholder="Reply as the shop…"
                  aria-label="Reply to the customer"
                />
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
