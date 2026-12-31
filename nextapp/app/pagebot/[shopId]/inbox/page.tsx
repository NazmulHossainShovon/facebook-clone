"use client";

// Inbox: the chats with the customer, filtered by who is handling them (needs you / bot / paused) and
// searchable by name or phone. On a laptop: list | chat | customer panel. On a phone: the list, or one chat.

import { useParams } from "next/navigation";
import { FormEvent, KeyboardEvent, useCallback, useEffect, useRef, useState } from "react";
import { ArrowLeft, Search, Send, UserRound, X } from "lucide-react";
import apiClient from "../../../lib/api-client";
import { useLive, useShopLive } from "components/pagebot/live/ShopLive";
import { Conversation, InboxCounts, InboxView, Message, errorMessage, inputClass, secondaryButton, timeAgo } from "components/pagebot/types";
import { PAGE_SIZES, cursorOf, mergeById, refreshPage } from "components/pagebot/paging";
import { Button } from "components/pagebot/ui/primitives";
import CustomerPanel from "components/pagebot/inbox/CustomerPanel";
import QuickReplies from "components/pagebot/inbox/QuickReplies";
import { tNow, useT } from "components/pagebot/i18n";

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
  customer: "bg-white border border-gray-200 text-gray-900 self-start rounded-bl-sm",
  bot: "bg-blue-600 text-white self-end rounded-br-sm",
  owner: "bg-green-600 text-white self-end rounded-br-sm",
};
const roleLabel: Record<Message["role"], string> = { customer: "Customer", bot: "PageBot", owner: "You" };

const MEDIA_TYPES = ["image", "video", "audio", "file"];
const typeName: Record<string, string> = { image: "Photo", video: "Video", audio: "Voice message", file: "File" };

function Attachment({ a }: { a: Message["attachments"][number] }) {
  const t = useT();
  if (a.removed && MEDIA_TYPES.includes(a.type)) {
    // Our copy was deleted after the keep period, and Facebook's own link has expired by then
    return (
      <span className="mt-1 block rounded border border-dashed border-gray-400 px-2 py-1 text-xs italic opacity-80">
        {t("{type} no longer stored (older than {days} days)", { type: t(typeName[a.type]), days: a.type === "video" ? "30" : "90" })}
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
    return <span className="mt-1 block text-xs text-gray-500">{t("Opened from a link marked “{ref}”", { ref: a.ref ?? "" })}</span>;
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
          {a.type === "ad" ? t("Came from the shop's ad") : a.type === "link" ? t("Opened from the shop's link") : t("Shared {type}", { type: a.type })}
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

const VIEWS: { view: InboxView; label: string }[] = [
  { view: "all", label: "All" },
  { view: "needs_you", label: "Needs you" },
  { view: "bot", label: "Bot handling" },
  { view: "paused", label: "Paused" },
];

const nameOf = (c: Conversation) => c.customerName || tNow("Customer {id}", { id: c.psid.slice(-4) });

/** One status line for a chat: who is answering it now. */
function chatStatus(c: Conversation): { text: string; style: string } | null {
  if (c.aiFailed) return { text: tNow("AI error: needs you"), style: "bg-red-100 text-red-700" };
  if (c.needsHuman) return { text: tNow("Needs you"), style: "bg-red-100 text-red-700" };
  if (c.botStoppedOffTopic) return { text: tNow("Bot stopped: off-topic"), style: "bg-gray-200 text-gray-700" };
  if (c.botPaused) return { text: tNow("Bot paused"), style: "bg-yellow-100 text-yellow-800" };
  return null;
}

/** "Today", "Yesterday" or the date, for the line between days in a chat. */
function dayLabel(date: Date, now = new Date()): string {
  const day = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const diff = Math.round((day(now) - day(date)) / 86400000);
  if (diff === 0) return tNow("Today");
  if (diff === 1) return tNow("Yesterday");
  return date.toLocaleDateString(undefined, { weekday: "short", day: "numeric", month: "short", year: date.getFullYear() === now.getFullYear() ? undefined : "numeric" });
}

/** The bot on or off for this chat, as a switch. */
function BotSwitch({ on, disabled, onChange }: { on: boolean; disabled: boolean; onChange: (on: boolean) => void }) {
  const t = useT();
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      disabled={disabled}
      onClick={() => onChange(!on)}
      className="flex min-h-11 flex-none items-center gap-2 rounded-full px-2 text-sm font-medium text-gray-800 hover:bg-gray-50 disabled:opacity-50"
    >
      <span className="hidden sm:inline">{t("Bot replies")}</span>
      <span className="sm:hidden">{t("Bot")}</span>
      <span className={`relative inline-flex h-6 w-11 items-center rounded-full transition-colors ${on ? "bg-green-600" : "bg-gray-300"}`}>
        <span className={`inline-block h-5 w-5 rounded-full bg-white shadow transition-transform ${on ? "translate-x-5" : "translate-x-0.5"}`} />
      </span>
    </button>
  );
}

export default function Inbox() {
  const t = useT();
  const { shopId } = useParams<{ shopId: string }>();
  const [view, setView] = useState<InboxView>("all");
  const [query, setQuery] = useState("");
  const [search, setSearch] = useState(""); // the query, a moment after typing stops
  const [counts, setCounts] = useState<InboxCounts | null>(null);
  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [listLoaded, setListLoaded] = useState(false);
  const [moreConversations, setMoreConversations] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  // The open chat's own copy, so it stays on screen when it leaves the filtered list (paused on "Bot handling")
  const [openConversation, setOpenConversation] = useState<Conversation | null>(null);
  const [messages, setMessages] = useState<Message[]>([]);
  const [olderMessages, setOlderMessages] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [reply, setReply] = useState("");
  const [sending, setSending] = useState(false);
  // Phones: the customer panel shows in place of the chat
  const [showCustomer, setShowCustomer] = useState(false);
  // An error from something the owner did stays until the next action; a failed refresh goes away when one works
  const [error, setError] = useState("");
  const [refreshError, setRefreshError] = useState("");
  const [stopped, setStopped] = useState(false);
  const bottomRef = useRef<HTMLDivElement>(null);
  const replyBox = useRef<HTMLTextAreaElement>(null);
  // A refresh still on its way isn't started again (slow mobile data)
  const loadingChats = useRef(false);
  const loadingChat = useRef(false);
  const chatsAgain = useRef(false);
  // Counts the owner's pause/resume clicks: a list refresh that started before one is thrown away, so it
  // can't flip the switch back for a few seconds
  const chatChanges = useRef(0);
  // The chat on screen right now: an answer for a chat the owner already left is thrown away
  const selectedRef = useRef<string | null>(null);
  const keptLinks = useRef(new Map<string, KeptLink>());
  // The view and search on screen: an answer for an earlier one is thrown away
  const listKey = useRef("");
  listKey.current = `${view}|${search}`;

  const selected = conversations.find((c) => c._id === selectedId) || (openConversation?._id === selectedId ? openConversation : null);

  const refreshFailed = useCallback((e: any) => {
    setRefreshError(errorMessage(e));
    if (stopsRefreshing(e)) setStopped(true);
  }, []);

  useEffect(() => {
    const timer = setTimeout(() => setSearch(query.trim()), 300);
    return () => clearTimeout(timer);
  }, [query]);

  const listParams = useCallback(
    (extra: Record<string, string> = {}) => ({ ...(view === "all" ? {} : { view }), ...(search ? { q: search } : {}), ...extra }),
    [view, search]
  );

  const loadConversations = useCallback(async (): Promise<void> => {
    if (loadingChats.current) {
      // A live event while a refresh is on its way: refresh once more after it, so nothing new is missed
      chatsAgain.current = true;
      return;
    }
    loadingChats.current = true;
    const startedAt = chatChanges.current;
    const key = `${view}|${search}`;
    try {
      const [res, count] = await Promise.all([
        apiClient.get(`/api/pagebot/shops/${shopId}/conversations`, { params: listParams() }),
        apiClient.get(`/api/pagebot/shops/${shopId}/conversations/counts`),
      ]);
      setCounts(count.data);
      setRefreshError("");
      if (chatChanges.current !== startedAt || listKey.current !== key) return;
      const page: Conversation[] = res.data || [];
      setConversations((shown) => refreshPage(shown, page, "lastMessageAt", PAGE_SIZES.conversations));
      setMoreConversations((more) => more || page.length >= PAGE_SIZES.conversations);
      setListLoaded(true);
      // Keep the open chat's copy fresh while it is in the list
      setOpenConversation((open) => (open ? page.find((c) => c._id === open._id) || open : open));
    } catch (e) {
      refreshFailed(e);
    } finally {
      loadingChats.current = false;
      if (chatsAgain.current) {
        chatsAgain.current = false;
        void loadConversationsRef.current();
      }
    }
  }, [shopId, refreshFailed, listParams, view, search]);
  const loadConversationsRef = useRef(loadConversations);
  loadConversationsRef.current = loadConversations;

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

  // A chat opened from a link (Home, Orders) may not be in the list's first page or view: fetch it on its own
  const loadOpenConversation = useCallback(
    async (id: string) => {
      try {
        const res = await apiClient.get(`/api/pagebot/shops/${shopId}/conversations/${id}`);
        if (selectedRef.current === id) setOpenConversation(res.data);
      } catch (e: any) {
        if (selectedRef.current === id) setError(e?.response?.status === 404 ? tNow("That chat wasn't found.") : errorMessage(e));
      }
    },
    [shopId]
  );

  const loadMoreConversations = async () => {
    const last = conversations[conversations.length - 1];
    if (!last) return;
    setLoadingMore(true);
    const key = listKey.current;
    try {
      const res = await apiClient.get(`/api/pagebot/shops/${shopId}/conversations`, {
        params: listParams({ before: cursorOf(last, "lastMessageAt") }),
      });
      if (listKey.current !== key) return;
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
    setOpenConversation(id ? conversations.find((c) => c._id === id) || null : null);
    setMessages([]);
    setOlderMessages(false);
    setReply(readDraft(shopId, id));
    setShowCustomer(false);
    setError("");
    if (id && !conversations.some((c) => c._id === id)) void loadOpenConversation(id);
  };

  // Links straight to a chat (/inbox?c=<conversation id>) or a view (/inbox?view=needs_you)
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const wantedView = params.get("view") as InboxView | null;
    if (wantedView && VIEWS.some((v) => v.view === wantedView)) setView(wantedView);
    const wanted = params.get("c");
    if (wanted) openChat(wanted);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // A new view or search starts from an empty list
  useEffect(() => {
    setConversations([]);
    setMoreConversations(false);
    setListLoaded(false);
  }, [view, search]);

  const typeReply = (text: string) => {
    setReply(text);
    if (selectedRef.current) writeDraft(shopId, selectedRef.current, text);
  };

  // Simple polling: good enough for the MVP (a socket can replace it later). Not while the tab is hidden
  // (it catches up as soon as the owner comes back), and not after the shop was deleted or the login ended.
  // Live: a new message or a chat that now needs the owner shows at once. The timer is the fallback,
  // every 5 s without the live connection and every 30 s with it.
  const { connected } = useShopLive();
  // (A burst may mix chats, so the open chat reloads on any of them: one small request.)
  useLive(["message", "conversation"], () => {
    if (stopped) return;
    loadConversations();
    if (selectedRef.current) void loadMessages(selectedRef.current, true);
  }, 250);
  useEffect(() => {
    if (stopped) return;
    const refresh = () => {
      if (document.hidden) return;
      loadConversations();
      if (selectedId) loadMessages(selectedId);
    };
    loadConversations();
    const timer = setInterval(refresh, connected ? POLL_MS * 6 : POLL_MS);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [loadConversations, loadMessages, selectedId, stopped, connected]);

  useEffect(() => {
    if (selectedId) loadMessages(selectedId, true);
  }, [selectedId, loadMessages]);

  // Scroll down for a new message, but not when older messages are added at the top
  const newestId = messages[messages.length - 1]?._id;
  useEffect(() => {
    bottomRef.current?.scrollIntoView({ block: "end" });
  }, [newestId]);

  // The reply box grows with its text, up to about 6 lines
  useEffect(() => {
    const box = replyBox.current;
    if (!box) return;
    box.style.height = "auto";
    box.style.height = `${Math.min(box.scrollHeight, 160)}px`;
  }, [reply, selectedId]);

  const [pausing, setPausing] = useState(false);
  const setPaused = async (botPaused: boolean) => {
    if (!selected) return;
    const id = selected._id;
    chatChanges.current += 1;
    setPausing(true);
    try {
      const res = await apiClient.patch(`/api/pagebot/shops/${shopId}/conversations/${id}`, { botPaused });
      chatChanges.current += 1;
      setConversations((list) => list.map((c) => (c._id === id ? res.data : c)));
      setOpenConversation((open) => (open?._id === id ? res.data : open));
      void loadConversations();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setPausing(false);
    }
  };

  const send = async (e?: FormEvent) => {
    e?.preventDefault();
    if (!selected || !reply.trim() || sending) return;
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
      void loadOpenConversation(id);
    } catch (err: any) {
      if (err?.response) {
        setError(errorMessage(err));
      } else {
        // No answer (the connection dropped): the reply may still have reached the customer. Look before
        // letting the owner press Send again, so they don't send it twice.
        const latest = await loadMessages(id, true);
        const last = latest?.filter((m) => m.role === "owner").pop();
        if (last && last.text.trim() === text) sent();
        else setError(t("The connection dropped, so it's not clear the reply was sent. Check the chat above before sending it again."));
      }
    } finally {
      setSending(false);
    }
  };

  // Laptops: Enter sends, Shift+Enter is a new line. Phones keep Enter for new lines (the Send button sends).
  // Never while a Bangla keyboard is still putting a word together.
  const replyKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key !== "Enter" || e.shiftKey || e.nativeEvent.isComposing) return;
    if (window.matchMedia("(pointer: coarse)").matches) return;
    e.preventDefault();
    void send();
  };

  const pickReply = (text: string) => {
    typeReply(reply.trim() ? `${reply.trimEnd()}\n${text}` : text);
    replyBox.current?.focus();
  };

  // Group messages by day for the lines between days
  let lastDay = "";

  return (
    // The full screen minus the frame, so the reply box is always on screen. Phones: top bar (3.5rem), padding
    // (1rem) and room for the bottom tab bar (6rem); laptops: just the page padding (2 × 2rem)
    <div className="flex h-[calc(100dvh-10.5rem)] min-h-[24rem] flex-col md:h-[calc(100dvh-4rem)]">
      <div className={`mb-3 flex items-baseline justify-between gap-2 ${selectedId ? "hidden md:flex" : ""}`}>
        <h1 className="text-2xl font-bold">{t("Inbox")}</h1>
        <p className="hidden text-sm text-gray-600 lg:block">{t("Replying here or on Facebook pauses the bot for that customer.")}</p>
      </div>
      {error ? <div role="alert" className="mb-3 rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-800">{error}</div> : null}
      {refreshError && !error ? (
        <div className="mb-3 rounded-lg bg-amber-50 p-3 text-sm text-amber-800">
          {stopped ? t("Stopped refreshing: {error}. Reload the page.", { error: refreshError }) : t("Couldn't refresh ({error}). Trying again…", { error: refreshError })}
        </div>
      ) : null}

      <div className="flex min-h-0 flex-1 overflow-hidden rounded-xl border border-gray-200 bg-white shadow-sm">
        {/* The list. On a phone only one side shows: the list, or the open chat */}
        <div className={`w-full flex-none flex-col md:flex md:w-80 md:border-r border-gray-200 ${selectedId ? "hidden" : "flex"}`}>
          <div className="space-y-2 border-b border-gray-200 p-2">
            <div className="relative">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-gray-400" aria-hidden />
              <input
                type="search"
                className={`${inputClass} !pl-9`}
                placeholder={t("Search name or phone")}
                aria-label={t("Search chats")}
                value={query}
                onChange={(e) => setQuery(e.target.value)}
              />
              {query ? (
                <button type="button" aria-label={t("Clear search")} onClick={() => setQuery("")} className="absolute right-1 top-1/2 flex h-9 w-9 -translate-y-1/2 items-center justify-center rounded-full text-gray-500 hover:bg-gray-100">
                  <X className="h-4 w-4" aria-hidden />
                </button>
              ) : null}
            </div>
            <div className="flex gap-1.5 overflow-x-auto" role="tablist" aria-label={t("Show chats")}>
              {VIEWS.map(({ view: v, label }) => {
                const n = counts?.[v];
                const active = view === v;
                return (
                  <button
                    key={v}
                    role="tab"
                    aria-selected={active}
                    onClick={() => setView(v)}
                    className={`flex min-h-9 flex-none items-center gap-1 rounded-full px-3 text-sm font-medium ${
                      active ? "bg-gray-900 text-white" : "bg-gray-100 text-gray-700 hover:bg-gray-200"
                    }`}
                  >
                    {t(label)}
                    {v === "needs_you" && n ? <span className="rounded-full bg-red-600 px-1.5 text-xs text-white">{n}</span> : null}
                  </button>
                );
              })}
            </div>
          </div>

          <ul className="min-h-0 flex-1 overflow-y-auto">
            {!listLoaded ? (
              <li className="space-y-2 p-3" aria-busy="true" aria-label={t("Loading")}>
                {[0, 1, 2].map((i) => <div key={i} className="h-14 animate-pulse rounded-lg bg-gray-100" />)}
              </li>
            ) : null}
            {listLoaded && !conversations.length ? (
              <li className="p-6 text-center text-sm text-gray-600">
                <div className="mb-1 text-3xl" aria-hidden>{search ? "🔍" : view === "needs_you" ? "🎉" : "💬"}</div>
                {search
                  ? t("No chats match “{q}”.", { q: search })
                  : view === "needs_you"
                    ? t("All caught up. Nothing needs you right now.")
                    : view === "all"
                      ? t("No chats yet. When customers message your Facebook Page, they show up here.")
                      : t("No chats here.")}
              </li>
            ) : null}
            {conversations.map((c) => {
              const status = chatStatus(c);
              return (
                <li key={c._id} className="pb-appear">
                  <button
                    className={`flex w-full gap-3 border-b border-gray-200 px-3 py-3 text-left transition-colors hover:bg-gray-50 ${c._id === selectedId ? "bg-blue-50" : ""}`}
                    onClick={() => openChat(c._id)}
                  >
                    <span aria-hidden className="flex h-10 w-10 flex-none items-center justify-center rounded-full bg-gray-200 text-base font-semibold text-gray-700">
                      {nameOf(c).trim().charAt(0).toUpperCase()}
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="flex items-baseline justify-between gap-2">
                        <span className={`truncate text-base ${c.needsHuman || c.aiFailed ? "font-semibold" : "font-medium"}`}>{nameOf(c)}</span>
                        <time className="flex-none text-xs text-gray-500" dateTime={c.lastMessageAt} title={new Date(c.lastMessageAt).toLocaleString()}>
                          {timeAgo(c.lastMessageAt)}
                        </time>
                      </span>
                      <span className="block truncate text-sm text-gray-600">{c.lastMessagePreview}</span>
                      {status || c.lastReferral ? (
                        <span className="mt-1 flex flex-wrap gap-1">
                          {status ? <span className={`rounded px-1.5 text-xs ${status.style}`}>{status.text}</span> : null}
                          {c.lastReferral ? (
                            <span className="max-w-full truncate rounded bg-blue-50 px-1.5 text-xs text-blue-700">
                              {c.lastReferral.type === "ad" ? t("From ad") : t("From link")}
                              {c.lastReferral.title ? `: ${c.lastReferral.title}` : ""}
                            </span>
                          ) : null}
                        </span>
                      ) : null}
                    </span>
                  </button>
                </li>
              );
            })}
            {moreConversations ? (
              <li className="p-3">
                <button className={`${secondaryButton} w-full`} onClick={loadMoreConversations} disabled={loadingMore}>
                  {loadingMore ? t("Loading…") : t("Load older chats")}
                </button>
              </li>
            ) : null}
          </ul>
        </div>

        {/* The open chat */}
        <div className={`min-w-0 flex-1 flex-col md:flex ${selectedId ? "pb-fade flex" : "hidden"}`}>
          {!selected ? (
            <div className="m-auto p-6 text-center text-sm text-gray-500">
              {selectedId ? t("Loading…") : (
                <>
                  <div className="mb-1 text-3xl" aria-hidden>💬</div>
                  {t("Pick a chat to read it and reply.")}
                </>
              )}
            </div>
          ) : (
            // Switching chats fades the new one in
            <div key={selected._id} className="pb-fade flex min-h-0 flex-1 flex-col">
              <div className="flex items-center gap-1 border-b border-gray-200 px-1 py-1 md:px-3">
                <button type="button" aria-label={t("Back to chats")} className="flex h-11 w-11 flex-none items-center justify-center rounded-full hover:bg-gray-100 md:hidden" onClick={() => openChat(null)}>
                  <ArrowLeft className="h-5 w-5" aria-hidden />
                </button>
                <button
                  type="button"
                  onClick={() => setShowCustomer((s) => !s)}
                  className="flex min-h-11 min-w-0 flex-1 items-center gap-2 rounded-lg px-1 text-left lg:pointer-events-none"
                  aria-expanded={showCustomer}
                  aria-label={t("{name}: show customer and orders", { name: nameOf(selected) })}
                >
                  <span className="truncate text-base font-semibold">{nameOf(selected)}</span>
                  <UserRound className="h-4 w-4 flex-none text-gray-400 lg:hidden" aria-hidden />
                </button>
                <BotSwitch on={!selected.botPaused} disabled={pausing} onChange={(on) => void setPaused(!on)} />
              </div>

              {/* Why the bot is off, or why the chat needs the owner */}
              {selected.aiFailed ? (
                <div className="pb-appear border-b border-gray-200 bg-red-50 px-3 py-2 text-sm text-red-800">
                  {t("The AI couldn't answer the last message (often the Gemini quota ran out). The customer was told the team will reply. Please answer them; the bot tries again on their next message.")}
                </div>
              ) : selected.needsHuman ? (
                <div className="pb-appear border-b border-gray-200 bg-red-50 px-3 py-2 text-sm text-red-800 [overflow-wrap:anywhere]">
                  {selected.handoffReason ? t("The bot passed this chat to you: {reason}", { reason: selected.handoffReason }) : t("The bot passed this chat to you.")}
                </div>
              ) : null}
              {selected.botStoppedOffTopic ? (
                <div className="pb-appear border-b border-gray-200 bg-gray-50 px-3 py-2 text-sm text-gray-700">
                  {t("The bot stopped after 3 off-topic messages in a row. Turn it back on if this is a real customer.")}
                </div>
              ) : selected.botPaused && selected.autoResumeAt ? (
                <div className="pb-appear flex flex-wrap items-center justify-between gap-2 border-b border-gray-200 bg-yellow-50 px-3 py-2 text-sm text-yellow-900">
                  <span>
                    {t("Paused because you replied. The bot takes over again if the customer writes after {time}.", { time: new Date(selected.autoResumeAt).toLocaleString() })}
                  </span>
                  <Button variant="secondary" size="sm" onClick={() => void setPaused(true)} disabled={pausing}>
                    {t("Keep it off")}
                  </Button>
                </div>
              ) : null}

              <div className="flex min-h-0 flex-1">
                <div className={`pb-fade min-w-0 flex-1 flex-col ${showCustomer ? "hidden lg:flex" : "flex"}`}>
                  <div className="flex flex-1 flex-col gap-2 overflow-y-auto bg-gray-50 p-3">
                    {olderMessages ? (
                      <button className={`${secondaryButton} self-center`} onClick={loadOlderMessages} disabled={loadingMore}>
                        {loadingMore ? t("Loading…") : t("Load earlier messages")}
                      </button>
                    ) : null}
                    {messages.map((m) => {
                      const at = new Date(m.createdAt);
                      const day = at.toDateString();
                      const newDay = day !== lastDay;
                      lastDay = day;
                      return (
                        <div key={m._id} className="contents">
                          {newDay ? (
                            <div className="pb-fade my-1 self-center rounded-full bg-gray-200 px-3 py-0.5 text-xs text-gray-600">{dayLabel(at)}</div>
                          ) : null}
                          {m.editOf ? (
                            // The customer edited a message the bot had already answered: shown as a note, not a bubble
                            <div className="pb-appear max-w-full self-center rounded bg-amber-50 px-3 py-1 text-center text-xs text-amber-800 [overflow-wrap:anywhere]">
                              ✏️ {m.text.replace(/^\[edited an earlier message: /, t("Customer edited an earlier message: ")).replace(/\]$/, "")}
                            </div>
                          ) : (
                            <div
                              className={`pb-appear max-w-[85%] whitespace-pre-wrap rounded-2xl px-3 py-2 text-base [overflow-wrap:anywhere] md:max-w-[70%] md:text-sm ${roleStyle[m.role]} ${
                                m.notDelivered ? "border-2 border-dashed border-red-400 opacity-80" : ""
                              }`}
                            >
                              {m.notDelivered ? (
                                <div className="mb-1 rounded bg-red-100 px-1.5 py-0.5 text-xs font-medium text-red-700">
                                  {t("⚠️ Not delivered: the customer never got this.")} {m.notDelivered}
                                </div>
                              ) : null}
                              {m.text}
                              {m.editedAt ? (
                                <div className="mt-1 text-xs italic opacity-70">
                                  ✏️ {m.originalText !== undefined ? t("edited · first said: “{text}”", { text: m.originalText }) : t("edited")}
                                </div>
                              ) : null}
                              {m.attachments.map((a, i) => (
                                <Attachment key={i} a={a} />
                              ))}
                              <div className="mt-0.5 text-right text-xs opacity-70">
                                {m.role === "customer" ? "" : `${t(roleLabel[m.role])} · `}
                                {at.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}
                              </div>
                            </div>
                          )}
                        </div>
                      );
                    })}
                    <div ref={bottomRef} />
                  </div>

                  <QuickReplies shopId={shopId} current={reply} onPick={pickReply} />
                  <form onSubmit={send} className="flex items-end gap-2 p-2 md:p-3">
                    <textarea
                      ref={replyBox}
                      rows={1}
                      className={`${inputClass} resize-none`}
                      value={reply}
                      onChange={(e) => typeReply(e.target.value)}
                      onKeyDown={replyKeyDown}
                      placeholder={t("Reply as the shop…")}
                      aria-label={t("Reply to the customer")}
                    />
                    <Button type="submit" disabled={sending || !reply.trim()} aria-label={t("Send")} className="flex-none !px-3 sm:!px-4">
                      <Send className="h-5 w-5 sm:hidden" aria-hidden />
                      <span className="hidden sm:inline">{sending ? t("Sending…") : t("Send")}</span>
                    </Button>
                  </form>
                </div>

                {/* Customer and their orders: beside the chat on wide screens, in its place on phones */}
                <aside className={`w-full flex-none overflow-y-auto border-l border-gray-200 lg:block lg:w-72 ${showCustomer ? "pb-fade block" : "hidden"}`} aria-label={t("Customer")}>
                  <CustomerPanel shopId={shopId} conversationId={selected._id} customerName={nameOf(selected)} refreshKey={newestId} />
                </aside>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
