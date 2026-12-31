"use client";

// Live updates and alerts for the open shop, one connection per browser tab:
//   * The backend's event stream (GET /shops/:id/events) says "a message / order / chat changed". Screens
//     listen with useLive() and reload what they show; the timed refresh stays as a fallback.
//   * The shop summary (menu counts) is kept here, refreshed on every event.
//   * Alerts: when a chat newly needs the owner or a new order arrives, a sound, a desktop notification
//     (if allowed, and only while this tab isn't being looked at) and the count in the tab title.

import { usePathname } from "next/navigation";
import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";
import { ShopSummary } from "../types";
import apiClient from "../../../app/lib/api-client";
import { readAlertSettings } from "./alertSettings";
import { useT } from "../i18n";

export type LiveEvent =
  | { type: "message"; conversationId: string; role: string }
  | { type: "conversation"; conversationId: string }
  | { type: "order"; orderId: string; status: string; created: boolean };

type Listener = (event: LiveEvent) => void;

type LiveContext = {
  shopId?: string;
  /** The stream is open: screens can refresh less often. */
  connected: boolean;
  summary: ShopSummary | null;
  /** Reload the summary now (after the owner changed something). */
  refreshSummary: () => void;
  listen: (listener: Listener) => () => void;
};

const Ctx = createContext<LiveContext>({ connected: false, summary: null, refreshSummary: () => undefined, listen: () => () => undefined });

export const useShopLive = () => useContext(Ctx);

/**
 * Calls `onEvent` (at most once per `wait` ms, for a burst of events) when one of `types` arrives.
 * The newest callback is always used, so it can read current state.
 */
export function useLive(types: LiveEvent["type"][], onEvent: (event: LiveEvent) => void, wait = 400) {
  const { listen } = useShopLive();
  const latest = useRef(onEvent);
  latest.current = onEvent;
  const key = types.join(",");
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | null = null;
    let last: LiveEvent | null = null;
    const stop = listen((event) => {
      if (!key.split(",").includes(event.type)) return;
      last = event;
      if (timer) return;
      timer = setTimeout(() => {
        timer = null;
        if (last) latest.current(last);
      }, wait);
    });
    return () => {
      stop();
      if (timer) clearTimeout(timer);
    };
  }, [listen, key, wait]);
}

/** A short two-note chime made in the browser (no sound file to load). */
export function chime() {
  try {
    const AudioCtx = window.AudioContext || (window as any).webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    [880, 1320].forEach((freq, i) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.frequency.value = freq;
      const start = ctx.currentTime + i * 0.15;
      gain.gain.setValueAtTime(0.0001, start);
      gain.gain.exponentialRampToValueAtTime(0.2, start + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, start + 0.3);
      osc.connect(gain).connect(ctx.destination);
      osc.start(start);
      osc.stop(start + 0.32);
    });
    setTimeout(() => void ctx.close(), 1000);
  } catch {
    // Browsers block sound until the page was tapped once: then there is just no chime
  }
}

/** Reads the event stream with fetch, so the login goes in a header (EventSource can't send one). */
async function readStream(url: string, token: string, signal: AbortSignal, onOpen: () => void, onEvent: (e: LiveEvent) => void) {
  const res = await fetch(url, { headers: { Authorization: `Bearer ${token}`, Accept: "text/event-stream" }, signal, cache: "no-store" });
  if (!res.ok || !res.body) throw Object.assign(new Error(`live updates: ${res.status}`), { status: res.status });
  onOpen();
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  for (;;) {
    const { value, done } = await reader.read();
    if (done) return;
    buffer += decoder.decode(value, { stream: true });
    let end;
    while ((end = buffer.indexOf("\n\n")) >= 0) {
      const block = buffer.slice(0, end);
      buffer = buffer.slice(end + 2);
      const data = block.split("\n").find((line) => line.startsWith("data: "));
      if (!data) continue; // a heartbeat or the retry line
      try {
        onEvent(JSON.parse(data.slice(6)));
      } catch {
        // a broken line: skip it
      }
    }
  }
}

export function ShopLiveProvider({ children }: { children: React.ReactNode }) {
  const pathname = usePathname() || "/pagebot";
  const segment = pathname.match(/^\/pagebot\/([^/]+)/)?.[1];
  const shopId = segment === "facebook-callback" ? undefined : segment;
  const t = useT();

  const [connected, setConnected] = useState(false);
  const [summary, setSummary] = useState<ShopSummary | null>(null);
  const listeners = useRef(new Set<Listener>());
  const listen = useCallback((listener: Listener) => {
    listeners.current.add(listener);
    return () => {
      listeners.current.delete(listener);
    };
  }, []);

  // ---- The summary, and alerts for what is new in it ----
  const seen = useRef<{ chats: Set<string>; orders: Set<string> } | null>(null);
  const loadingSummary = useRef(false);
  const tRef = useRef(t);
  tRef.current = t;

  const alert = useCallback((title: string, body: string, href: string) => {
    const settings = readAlertSettings();
    if (settings.sound) chime();
    // A notification only when the owner isn't looking at this tab: on screen, the menu count is enough
    if (settings.notify && document.hidden && "Notification" in window && Notification.permission === "granted") {
      try {
        const n = new Notification(title, { body, tag: href, icon: "/favicon.ico" });
        n.onclick = () => {
          window.focus();
          window.location.href = href;
          n.close();
        };
      } catch {
        // Some phone browsers only allow notifications from a service worker: the sound and title still work
      }
    }
  }, []);

  const loadSummary = useCallback(async () => {
    if (!shopId || loadingSummary.current) return;
    loadingSummary.current = true;
    try {
      const res = await apiClient.get(`/api/pagebot/shops/${shopId}/summary`);
      const next: ShopSummary = res.data;
      setSummary(next);
      const chats = new Set(next.needsYou.map((c) => c._id));
      const orders = new Set(next.pendingOrders.map((o) => o._id));
      const before = seen.current;
      if (before) {
        const tr = tRef.current;
        const newChats = next.needsYou.filter((c) => !before.chats.has(c._id));
        const newOrders = next.pendingOrders.filter((o) => !before.orders.has(o._id));
        if (newOrders.length) {
          const o = newOrders[0];
          alert(
            newOrders.length > 1 ? tr("{n} new orders", { n: newOrders.length }) : tr("New order #{code}", { code: o.code }),
            `${o.customerName || ""} · ৳${o.total.toLocaleString("en-IN")}`,
            `/pagebot/${shopId}/orders?q=${encodeURIComponent(o.code)}`
          );
        } else if (newChats.length) {
          const c = newChats[0];
          alert(
            tr("{name} needs your reply", { name: c.customerName || tr("A customer") }),
            c.handoffReason || c.lastMessagePreview || "",
            `/pagebot/${shopId}/inbox?c=${c._id}`
          );
        }
      }
      seen.current = { chats, orders };
    } catch {
      // the menu counts just stay as they were
    } finally {
      loadingSummary.current = false;
    }
  }, [shopId, alert]);

  // New shop: start over (no alerts for what was already waiting)
  useEffect(() => {
    seen.current = null;
    setSummary(null);
  }, [shopId]);

  // Timed refresh as the fallback: every 30 s, or every 2 minutes while the stream is open. Also on every
  // page change, so the counts are fresh after the owner acted.
  useEffect(() => {
    if (!shopId) return;
    void loadSummary();
    const timer = setInterval(() => void loadSummary(), connected ? 120_000 : 30_000);
    return () => clearInterval(timer);
  }, [shopId, loadSummary, connected, pathname]);

  // ---- The stream ----
  useEffect(() => {
    if (!shopId) return;
    const controller = new AbortController();
    let retryMs = 2000;
    let retryTimer: ReturnType<typeof setTimeout> | null = null;
    let burst: ReturnType<typeof setTimeout> | null = null;
    const url = `${process.env.NEXT_PUBLIC_API_URL || ""}/api/pagebot/shops/${shopId}/events`;

    const onEvent = (event: LiveEvent) => {
      listeners.current.forEach((listener) => listener(event));
      // A burst (the bot's reply and an order together) loads the summary once
      if (!burst) {
        burst = setTimeout(() => {
          burst = null;
          void loadSummary();
        }, 800);
      }
    };

    const connect = async () => {
      const token = localStorage.getItem("user-token");
      if (!token) return;
      try {
        await readStream(url, token, controller.signal, () => {
          setConnected(true);
          retryMs = 2000;
        }, onEvent);
      } catch (error: any) {
        if (controller.signal.aborted) return;
        // Logged out, or the shop is gone: the timed refresh shows that; don't keep trying
        if ([401, 403, 404].includes(error?.status)) {
          setConnected(false);
          return;
        }
      }
      if (controller.signal.aborted) return;
      setConnected(false);
      // Dropped (network, server restart): try again, waiting longer each time up to a minute
      retryTimer = setTimeout(() => void connect(), retryMs);
      retryMs = Math.min(retryMs * 2, 60_000);
      // Catch up on what was missed while disconnected
      void loadSummary();
    };
    void connect();
    return () => {
      controller.abort();
      setConnected(false);
      if (retryTimer) clearTimeout(retryTimer);
      if (burst) clearTimeout(burst);
    };
  }, [shopId, loadSummary]);

  // ---- The count in the tab title: what waits for the owner ----
  useEffect(() => {
    const waiting = summary ? summary.counts.needsYou + summary.counts.pendingOrders : 0;
    const base = "PageBot";
    document.title = waiting ? `(${waiting}) ${base}` : base;
  }, [summary]);

  return (
    <Ctx.Provider value={{ shopId, connected, summary, refreshSummary: () => void loadSummary(), listen }}>
      {children}
    </Ctx.Provider>
  );
}
