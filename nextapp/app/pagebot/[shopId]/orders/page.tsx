"use client";

// Orders: status tabs with counts, search by code / phone / name, and on each order one big button for the
// next step (Confirm → Ship → Delivered). Rarer moves (skip ahead, cancel, returned) are in a "More" menu.

import Link from "next/link";
import { useParams } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import { MessageCircle, MoreHorizontal, Phone, Search, X } from "lucide-react";
import apiClient from "../../../lib/api-client";
import { useLive, useShopLive } from "components/pagebot/live/ShopLive";
import { usePresence } from "components/pagebot/ui/motion";
import { Order, OrderCounts, OrderStatus, OrderTab, PhoneHistory, errorMessage, inputClass, secondaryButton, timeAgo } from "components/pagebot/types";
import { PAGE_SIZES, cursorOf, mergeById, refreshPage } from "components/pagebot/paging";
import { askConfirm } from "components/pagebot/ui/dialogs";
import { tNow, useT } from "components/pagebot/i18n";
import { toast } from "components/pagebot/ui/toast";
import { Button, EmptyState, Notice, PageHeader, Skeleton } from "components/pagebot/ui/primitives";

const REFRESH_MS = 15000;

const statusStyle: Record<OrderStatus, string> = {
  pending: "bg-yellow-100 text-yellow-800",
  confirmed: "bg-blue-100 text-blue-800",
  shipped: "bg-purple-100 text-purple-800",
  delivered: "bg-green-100 text-green-800",
  returned: "bg-red-100 text-red-800",
  cancelled: "bg-gray-200 text-gray-600",
};
const statusName: Record<OrderStatus, string> = {
  pending: "New",
  confirmed: "Confirmed",
  shipped: "Shipped",
  delivered: "Delivered",
  returned: "Returned",
  cancelled: "Cancelled",
};

const TABS: { tab: OrderTab; label: string }[] = [
  { tab: "pending", label: "New" },
  { tab: "confirmed", label: "Confirmed" },
  { tab: "shipped", label: "Shipped" },
  { tab: "delivered", label: "Delivered" },
  { tab: "closed", label: "Cancelled / returned" },
  { tab: "all", label: "All" },
];

/** The usual path of an order; cancelled and returned are side exits. */
const ORDER_PATH: OrderStatus[] = ["pending", "confirmed", "shipped", "delivered"];
/** Statuses the bot tells the customer about on Messenger. */
const TOLD_TO_CUSTOMER: OrderStatus[] = ["confirmed", "shipped", "delivered"];
/** The big button's words for moving to a status. */
const stepLabel: Partial<Record<OrderStatus, string>> = {
  confirmed: "Confirm order",
  shipped: "Mark shipped",
  delivered: "Mark delivered",
};

/** Statuses the owner can move an order to from where it is now: only forward on the path. */
function nextStatuses(o: Order): OrderStatus[] {
  if (o.status === "cancelled" || o.status === "returned") return [];
  const leftTheShop = o.status === "shipped" || o.status === "delivered";
  const forward = ORDER_PATH.slice(ORDER_PATH.indexOf(o.status) + 1);
  // Once shipped, an order is not cancelled (its stock would come back while the item is away): it is returned
  return [...forward, leftTheShop ? "returned" : "cancelled"];
}

// Whole sentences per status (English here, translated where shown), so the status word is translated too
const markTitle: Record<OrderStatus, string> = {
  pending: "Mark order #{code} pending?",
  confirmed: "Mark order #{code} confirmed?",
  shipped: "Mark order #{code} shipped?",
  delivered: "Mark order #{code} delivered?",
  returned: "Mark order #{code} returned?",
  cancelled: "Mark order #{code} cancelled?",
};
const markedToast: Record<OrderStatus, string> = {
  pending: "Order #{code} marked pending",
  confirmed: "Order #{code} marked confirmed",
  shipped: "Order #{code} marked shipped",
  delivered: "Order #{code} marked delivered",
  returned: "Order #{code} marked returned",
  cancelled: "Order #{code} marked cancelled",
};
const toldText: Record<OrderStatus, string> = {
  pending: "✓ Customer told on Messenger that the order is pending.",
  confirmed: "✓ Customer told on Messenger that the order is confirmed.",
  shipped: "✓ Customer told on Messenger that the order is shipped.",
  delivered: "✓ Customer told on Messenger that the order is delivered.",
  returned: "✓ Customer told on Messenger that the order is returned.",
  cancelled: "✓ Customer told on Messenger that the order is cancelled.",
};
const notToldText: Record<OrderStatus, string> = {
  pending: "Customer not told that the order is pending",
  confirmed: "Customer not told that the order is confirmed",
  shipped: "Customer not told that the order is shipped",
  delivered: "Customer not told that the order is delivered",
  returned: "Customer not told that the order is returned",
  cancelled: "Customer not told that the order is cancelled",
};
const skipsText: Partial<Record<OrderStatus, string>> = {
  confirmed: 'This skips "confirmed".',
  shipped: 'This skips "shipped".',
};
const skipToText: Partial<Record<OrderStatus, string>> = {
  confirmed: "Skip to confirmed",
  shipped: "Skip to shipped",
  delivered: "Skip to delivered",
};
const noTabOrders: Partial<Record<OrderTab, string>> = {
  confirmed: "No confirmed orders",
  shipped: "No shipped orders",
  delivered: "No delivered orders",
  closed: "No cancelled / returned orders",
};

/** The question asked before a status change. Every change asks: a mis-tap can't be taken back. */
function confirmOf(o: Order, status: OrderStatus) {
  if (status === "cancelled")
    return {
      title: tNow("Cancel order #{code}?", { code: o.code }),
      body: tNow("Its stock goes back to the products. This can't be undone."),
      confirmLabel: tNow("Cancel order"),
      cancelLabel: tNow("Keep order"),
      danger: true,
    };
  if (status === "returned")
    return {
      title: tNow(markTitle.returned, { code: o.code }),
      body: tNow("Use this when the customer refused the parcel or sent it back. Its stock goes back to the products. This can't be undone."),
      confirmLabel: tNow("Mark returned"),
      danger: true,
    };
  const told = o.source === "messenger" && TOLD_TO_CUSTOMER.includes(status);
  const skipped = ORDER_PATH.indexOf(status) - ORDER_PATH.indexOf(o.status) > 1;
  const skippedStep = ORDER_PATH[ORDER_PATH.indexOf(o.status) + 1];
  const skipLine = skipsText[skippedStep] ? tNow(skipsText[skippedStep]!) : `This skips "${skippedStep}".`;
  return {
    title: tNow(markTitle[status], { code: o.code }),
    body: `${skipped ? `${skipLine} ` : ""}${told ? `${tNow("The customer gets a Messenger message about it right away.")} ` : ""}${tNow("This can't be undone.")}`,
    confirmLabel: stepLabel[status] ? tNow(stepLabel[status]!) : `Mark ${status}`,
  };
}

/** Earlier orders from this phone number: a quick hint for spotting fake orders. */
function PhoneBadge({ history }: { history?: PhoneHistory }) {
  const t = useT();
  if (!history) return null;
  if (history.orders === 0) {
    return <span className="rounded-full bg-gray-100 px-2 py-0.5 text-xs text-gray-700">{t("new customer")}</span>;
  }
  const parts = [
    t(history.orders === 1 ? "{n} other order" : "{n} other orders", { n: history.orders }),
    history.delivered ? t("{n} delivered", { n: history.delivered }) : "",
    history.cancelled ? t("{n} cancelled", { n: history.cancelled }) : "",
    history.returned ? t("{n} returned", { n: history.returned }) : "",
  ].filter(Boolean);
  const risky = history.returned > 0 || history.cancelled >= 2;
  return (
    <span
      className={`rounded-full px-2 py-0.5 text-xs ${risky ? "bg-red-100 text-red-800" : "bg-green-50 text-green-800"}`}
      title={t("This shop's other orders from the same phone number")}
    >
      {risky ? "⚠️ " : ""}
      {parts.join(" · ")}
    </span>
  );
}

/** "More" menu with the rarer moves. Closes on a tap outside or Escape. */
function MoreMenu({ items, disabled }: { items: { label: string; danger?: boolean; onClick: () => void }[]; disabled: boolean }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const menu = usePresence(open);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: Event) => {
      if (e instanceof KeyboardEvent ? e.key === "Escape" : !box.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", close);
    document.addEventListener("keydown", close);
    return () => {
      document.removeEventListener("mousedown", close);
      document.removeEventListener("keydown", close);
    };
  }, [open]);
  if (!items.length) return null;
  return (
    <div className="relative" ref={box}>
      <Button variant="secondary" aria-label={t("More actions")} aria-expanded={open} onClick={() => setOpen((o) => !o)} disabled={disabled} className="!px-3">
        <MoreHorizontal className="h-5 w-5" aria-hidden />
      </Button>
      {menu.mounted ? (
        <div role="menu" data-state={menu.state} className="pb-menu-up absolute bottom-full right-0 z-30 mb-2 w-56 rounded-xl border border-gray-200 bg-white p-1 shadow-lg">
          {items.map((item) => (
            <button
              key={item.label}
              role="menuitem"
              className={`flex min-h-11 w-full items-center rounded-lg px-3 text-left text-base hover:bg-gray-50 md:text-sm ${item.danger ? "text-red-700" : "text-gray-800"}`}
              onClick={() => {
                setOpen(false);
                item.onClick();
              }}
            >
              {item.label}
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}

export default function Orders() {
  const t = useT();
  const { shopId } = useParams<{ shopId: string }>();
  const base = `/pagebot/${shopId}`;
  const [tab, setTab] = useState<OrderTab>("pending");
  const [query, setQuery] = useState("");
  const [search, setSearch] = useState(""); // the query, a moment after typing stops
  const [orders, setOrders] = useState<Order[]>([]);
  const [counts, setCounts] = useState<OrderCounts | null>(null);
  const [loading, setLoading] = useState(true);
  const [more, setMore] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  // An error from a status change stays until the next one; a failed refresh goes away when one works
  const [error, setError] = useState("");
  const [refreshError, setRefreshError] = useState("");
  const [stopped, setStopped] = useState(false);
  // Counts the owner's status changes. A refresh that started before a change is thrown away when it comes back,
  // so it can't put back the old status on screen.
  const changes = useRef(0);
  // Orders being saved now (several can save at once)
  const [busy, setBusy] = useState<Set<string>>(new Set());

  // Links from elsewhere: /orders?q=<code> (the Inbox's customer panel), /orders?status=<tab>
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const q = params.get("q");
    const status = params.get("status") as OrderTab | null;
    if (q) {
      setQuery(q);
      setSearch(q);
      setTab("all");
    } else if (status && TABS.some((t) => t.tab === status)) setTab(status);
  }, []);

  useEffect(() => {
    const timer = setTimeout(() => setSearch(query.trim()), 300);
    return () => clearTimeout(timer);
  }, [query]);

  const params = useCallback(
    (extra: Record<string, string> = {}) => ({ ...(tab === "all" ? {} : { status: tab }), ...(search ? { q: search } : {}), ...extra }),
    [tab, search]
  );

  // The tab and search on screen: an answer for an earlier tab or search is thrown away
  const listKey = useRef("");
  listKey.current = `${tab}|${search}`;

  const load = useCallback(async () => {
    const startedAt = changes.current;
    const key = `${tab}|${search}`;
    try {
      const [list, count] = await Promise.all([
        apiClient.get(`/api/pagebot/shops/${shopId}/orders`, { params: params() }),
        apiClient.get(`/api/pagebot/shops/${shopId}/orders/counts`),
      ]);
      setCounts(count.data);
      setRefreshError("");
      if (changes.current !== startedAt || listKey.current !== key) return;
      const page: Order[] = list.data || [];
      setOrders((shown) => refreshPage(shown, page, "createdAt", PAGE_SIZES.orders));
      setMore((m) => m || page.length >= PAGE_SIZES.orders);
    } catch (e: any) {
      setRefreshError(errorMessage(e));
      // The shop was deleted or the login ended: refreshing again won't help
      if ([401, 403, 404].includes(e?.response?.status)) setStopped(true);
    } finally {
      setLoading(false);
    }
  }, [shopId, params, tab, search]);

  // A new tab or search starts from an empty list
  useEffect(() => {
    setOrders([]);
    setMore(false);
    setLoading(true);
  }, [tab, search]);

  // Live: an order taken by the bot or changed elsewhere shows at once. The timer is the fallback.
  const { connected } = useShopLive();
  useLive(["order"], () => {
    if (!stopped) void load();
  });
  useEffect(() => {
    if (stopped) return;
    void load();
    // Not while the tab is hidden: it catches up when the owner comes back
    const refresh = () => {
      if (!document.hidden) void load();
    };
    const timer = setInterval(refresh, connected ? REFRESH_MS * 4 : REFRESH_MS);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [load, stopped, connected]);

  const loadMore = async () => {
    const last = orders[orders.length - 1];
    if (!last) return;
    setLoadingMore(true);
    const startedAt = changes.current;
    const key = listKey.current;
    try {
      const res = await apiClient.get(`/api/pagebot/shops/${shopId}/orders`, { params: params({ before: cursorOf(last, "createdAt") }) });
      if (listKey.current !== key) return;
      const page: Order[] = res.data || [];
      // Older orders the owner just changed keep their new status: only orders not on screen are added then
      setOrders((shown) =>
        changes.current === startedAt ? mergeById(shown, page, "createdAt", "newest-first") : mergeById(page, shown, "createdAt", "newest-first")
      );
      setMore(page.length >= PAGE_SIZES.orders);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setLoadingMore(false);
    }
  };

  const setStatus = async (order: Order, status: OrderStatus) => {
    if (!(await askConfirm(confirmOf(order, status)))) return;
    changes.current += 1;
    setBusy((b) => new Set(b).add(order._id));
    setError("");
    try {
      const res = await apiClient.patch(`/api/pagebot/shops/${shopId}/orders/${order._id}`, { status });
      changes.current += 1;
      // It stays on screen with its new status until the next refresh, so the owner sees what happened
      setOrders((list) => list.map((o) => (o._id === order._id ? { ...res.data, phoneHistory: o.phoneHistory } : o)));
      toast(tNow(markedToast[status], { code: order.code }));
      void load();
    } catch (err: any) {
      setError(errorMessage(err));
      // The order changed meanwhile (the customer cancelled, another tab): show it as it is now
      if (err?.response?.status === 409 || err?.response?.status === 400) {
        changes.current += 1;
        void load();
      }
    } finally {
      setBusy((b) => {
        const left = new Set(b);
        left.delete(order._id);
        return left;
      });
    }
  };

  const emptyText =
    search ? { title: t(tab === "all" ? "No orders match “{q}”" : "No orders match “{q}” in this tab", { q: search }), body: tab === "all" ? t("Search by order number, phone number or customer name.") : t("Try the All tab to search every order.") }
    : tab === "pending" ? { title: t("No new orders"), body: t("Orders the bot takes on Messenger show up here, ready for you to confirm.") }
    : tab === "all" ? { title: t("No orders yet"), body: t("Orders the bot takes on Messenger show up here.") }
    : { title: noTabOrders[tab] ? t(noTabOrders[tab]!) : `No ${TABS.find((x) => x.tab === tab)?.label.toLowerCase()} orders` };

  return (
    <div className="mx-auto max-w-4xl">
      <PageHeader title={t("Orders")} description={t("Confirm new orders, then mark them shipped and delivered. The customer is told on Messenger at each step.")} />

      {/* Tabs: scroll sideways on phones */}
      <div className="-mx-4 mb-3 overflow-x-auto px-4 md:mx-0 md:px-0" role="tablist" aria-label={t("Order status")}>
        <div className="flex w-max gap-2">
          {TABS.map(({ tab: tabKey, label }) => {
            const n = counts?.[tabKey];
            const active = tab === tabKey;
            return (
              <button
                key={tabKey}
                role="tab"
                aria-selected={active}
                onClick={() => setTab(tabKey)}
                className={`flex min-h-10 items-center gap-1.5 rounded-full border px-4 text-sm font-medium ${
                  active ? "border-blue-600 bg-blue-600 text-white" : "border-gray-300 bg-white text-gray-700 hover:bg-gray-50"
                }`}
              >
                {t(label)}
                {n ? (
                  <span className={`rounded-full px-1.5 text-xs ${active ? "bg-white/25" : tabKey === "pending" ? "bg-red-600 text-white" : "bg-gray-100"}`}>{n}</span>
                ) : null}
              </button>
            );
          })}
        </div>
      </div>

      <div className="relative mb-4">
        <Search className="pointer-events-none absolute left-3 top-1/2 h-5 w-5 -translate-y-1/2 text-gray-400" aria-hidden />
        <input
          type="search"
          className={`${inputClass} !pl-10`}
          placeholder={t("Search order number, phone or name")}
          aria-label={t("Search orders")}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        {query ? (
          <button type="button" aria-label={t("Clear search")} onClick={() => setQuery("")} className="absolute right-1 top-1/2 flex h-9 w-9 -translate-y-1/2 items-center justify-center rounded-full text-gray-500 hover:bg-gray-100">
            <X className="h-4 w-4" aria-hidden />
          </button>
        ) : null}
      </div>

      <div className="space-y-3">
        {error ? <Notice tone="error">{error}</Notice> : null}
        {refreshError && !error ? (
          <Notice tone="warning">{stopped ? t("Stopped refreshing: {error}. Reload the page.", { error: refreshError }) : t("Couldn't refresh ({error}). Trying again…", { error: refreshError })}</Notice>
        ) : null}
        {loading ? <Skeleton rows={3} className="h-44" /> : null}
        {!loading && !orders.length ? <EmptyState icon="🛍️" {...emptyText} /> : null}
      </div>

      <ul className="space-y-3">
        {orders.map((o) => {
          const moves = nextStatuses(o);
          const next = moves.find((s) => ORDER_PATH.includes(s));
          const rest = moves.filter((s) => s !== next);
          const saving = busy.has(o._id);
          return (
            <li key={o._id} className="pb-appear rounded-xl border border-gray-200 bg-white p-4 shadow-sm">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-mono text-base font-semibold">#{o.code}</span>
                  <span className={`rounded-full px-2.5 py-0.5 text-sm font-medium ${statusStyle[o.status]}`}>
                    {o.status === "cancelled" && o.cancelledBy === "customer" ? t("Cancelled by customer") : t(statusName[o.status])}
                  </span>
                  {o.source === "playground" ? <span className="rounded-full bg-gray-100 px-2 py-0.5 text-xs text-gray-600">{t("test")}</span> : null}
                  {o.customerEditedAt ? (
                    <span className="rounded-full bg-amber-100 px-2 py-0.5 text-xs text-amber-800" title={t("Changed by the customer in the chat on {date}", { date: new Date(o.customerEditedAt).toLocaleString() })}>
                      {t("changed by customer")}
                    </span>
                  ) : null}
                </div>
                <time className="text-sm text-gray-500" dateTime={o.createdAt} title={new Date(o.createdAt).toLocaleString()}>
                  {timeAgo(o.createdAt)}
                </time>
              </div>

              <div className="mt-3 grid gap-4 md:grid-cols-2">
                <div className="min-w-0 space-y-1">
                  <div className="text-base font-medium [overflow-wrap:anywhere]">{o.customerName || "—"}</div>
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-base">{o.phone}</span>
                    <PhoneBadge history={o.phoneHistory} />
                  </div>
                  <div className="text-sm text-gray-700 [overflow-wrap:anywhere]">
                    {o.address} · {o.deliveryArea === "outside_dhaka" ? t("Outside Dhaka") : t("Inside Dhaka")}
                  </div>
                  {o.note ? <div className="text-sm italic text-gray-600 [overflow-wrap:anywhere]">{t("Note: {note}", { note: o.note })}</div> : null}
                </div>
                <div className="rounded-lg bg-gray-50 p-3 text-sm">
                  {o.items.map((i, idx) => (
                    <div key={idx} className="flex justify-between gap-2">
                      <span className="min-w-0 [overflow-wrap:anywhere]">
                        {i.name}
                        {[i.size, i.color].filter(Boolean).length ? ` (${[i.size, i.color].filter(Boolean).join(", ")})` : ""} × {i.quantity}
                      </span>
                      <span>৳{(i.unitPrice * i.quantity).toLocaleString("en-IN")}</span>
                    </div>
                  ))}
                  <div className="flex justify-between text-gray-600">
                    <span>{t("Delivery")}</span>
                    <span>৳{o.deliveryCharge}</span>
                  </div>
                  <div className="mt-1 flex justify-between border-t border-gray-200 pt-1 text-base font-semibold">
                    <span>{t("Total")}</span>
                    <span>৳{o.total.toLocaleString("en-IN")}</span>
                  </div>
                </div>
              </div>

              {o.customerNotice && o.customerNotice.status === o.status ? (
                o.customerNotice.sent ? (
                  <div className="mt-3 text-sm text-green-700">{t(toldText[o.status])}</div>
                ) : (
                  <Notice tone="warning" className="mt-3">
                    {o.status === "pending" ? t("⚠️ The customer didn't get the bot's message about this order. Please contact them") : t(notToldText[o.status])}
                    : {o.customerNotice.reason}
                  </Notice>
                )
              ) : null}

              {/* One big button for the usual next step; calling and the chat next to it; the rest under "More" */}
              <div className="mt-4 flex flex-wrap items-center gap-2">
                {next ? (
                  <Button onClick={() => setStatus(o, next)} disabled={saving} className="flex-1 sm:flex-none">
                    {saving ? t("Saving…") : t(stepLabel[next] ?? "")}
                  </Button>
                ) : null}
                <a href={`tel:${o.phone}`} className={`${secondaryButton} !px-3`} aria-label={o.customerName ? t("Call {name}", { name: o.customerName }) : t("Call the customer")}>
                  <Phone className="h-5 w-5" aria-hidden />
                  <span className="hidden sm:inline">{t("Call")}</span>
                </a>
                {o.conversationId ? (
                  <Link href={`${base}/inbox?c=${o.conversationId}`} className={`${secondaryButton} !px-3`} aria-label={t("Open the chat")}>
                    <MessageCircle className="h-5 w-5" aria-hidden />
                    <span className="hidden sm:inline">{t("Chat")}</span>
                  </Link>
                ) : null}
                <MoreMenu
                  disabled={saving}
                  items={rest.map((s) => ({
                    label: s === "cancelled" ? t("Cancel order") : s === "returned" ? t("Mark returned") : skipToText[s] ? t(skipToText[s]!) : `Skip to ${statusName[s].toLowerCase()}`,
                    danger: s === "cancelled" || s === "returned",
                    onClick: () => void setStatus(o, s),
                  }))}
                />
              </div>
            </li>
          );
        })}
      </ul>
      {more ? (
        <button className={`${secondaryButton} mt-4 w-full`} onClick={loadMore} disabled={loadingMore}>
          {loadingMore ? t("Loading…") : t("Load older orders")}
        </button>
      ) : null}
    </div>
  );
}
