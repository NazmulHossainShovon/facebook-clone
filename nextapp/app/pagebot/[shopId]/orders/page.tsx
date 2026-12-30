"use client";

import { EmptyState, Skeleton } from "components/pagebot/ui/primitives";
import { useParams } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import apiClient from "../../../lib/api-client";
import { ORDER_STATUSES, Order, OrderStatus, PhoneHistory, errorMessage, secondaryButton } from "components/pagebot/types";
import { PAGE_SIZES, cursorOf, mergeById } from "components/pagebot/paging";
import { askConfirm } from "components/pagebot/ui/dialogs";
import { toast } from "components/pagebot/ui/toast";

const statusStyle: Record<OrderStatus, string> = {
  pending: "bg-yellow-100 text-yellow-800",
  confirmed: "bg-blue-100 text-blue-800",
  shipped: "bg-purple-100 text-purple-800",
  delivered: "bg-green-100 text-green-800",
  returned: "bg-red-100 text-red-800",
  cancelled: "bg-gray-200 text-gray-600",
};

/** The usual path of an order; cancelled and returned are side exits. */
const ORDER_PATH: OrderStatus[] = ["pending", "confirmed", "shipped", "delivered"];
/** Statuses the bot tells the customer about on Messenger. */
const TOLD_TO_CUSTOMER: OrderStatus[] = ["confirmed", "shipped", "delivered"];

/** Statuses the owner can move an order to from where it is now: only forward on the path. */
function nextStatuses(o: Order): OrderStatus[] {
  if (o.status === "cancelled" || o.status === "returned") return [];
  const leftTheShop = o.status === "shipped" || o.status === "delivered";
  const forward = ORDER_PATH.slice(ORDER_PATH.indexOf(o.status) + 1);
  // Once shipped, an order is not cancelled (its stock would come back while the item is away): it is returned
  return [...forward, leftTheShop ? "returned" : "cancelled"];
}

/** The question asked before a status change. Every change asks: a mis-tap can't be taken back. */
function confirmOf(o: Order, status: OrderStatus) {
  if (status === "cancelled")
    return { title: `Cancel order #${o.code}?`, body: "Its stock goes back to the products. This can't be undone.", confirmLabel: "Cancel order", cancelLabel: "Keep order", danger: true };
  if (status === "returned")
    return {
      title: `Mark order #${o.code} returned?`,
      body: "Use this when the customer refused the parcel or sent it back. Its stock goes back to the products. This can't be undone.",
      confirmLabel: "Mark returned",
      danger: true,
    };
  const told = o.source === "messenger" && TOLD_TO_CUSTOMER.includes(status);
  return {
    title: `Mark order #${o.code} ${status}?`,
    body: `${told ? "The customer gets a Messenger message about it right away. " : ""}This can't be undone.`,
    confirmLabel: `Mark ${status}`,
  };
}

/** Earlier orders from this phone number: a quick hint for spotting fake orders. */
function PhoneBadge({ history }: { history?: PhoneHistory }) {
  if (!history) return null;
  if (history.orders === 0) {
    return <span className="rounded bg-gray-100 px-1.5 py-0.5 text-xs text-gray-600">new customer</span>;
  }
  const parts = [
    `${history.orders} other order${history.orders === 1 ? "" : "s"}`,
    history.delivered ? `${history.delivered} delivered` : "",
    history.cancelled ? `${history.cancelled} cancelled` : "",
    history.returned ? `${history.returned} returned` : "",
  ].filter(Boolean);
  const risky = history.returned > 0 || history.cancelled >= 2;
  return (
    <span
      className={`rounded px-1.5 py-0.5 text-xs ${risky ? "bg-red-100 text-red-800" : "bg-green-50 text-green-800"}`}
      title="This shop's other orders from the same phone number"
    >
      {risky ? "⚠️ " : ""}
      {parts.join(" · ")}
    </span>
  );
}

export default function Orders() {
  const { shopId } = useParams<{ shopId: string }>();
  const [orders, setOrders] = useState<Order[]>([]);
  const [loading, setLoading] = useState(true);
  const [filter, setFilter] = useState<OrderStatus | "all">("all");
  // An error from a status change stays until the next one; a failed refresh goes away when one works
  const [error, setError] = useState("");
  const [refreshError, setRefreshError] = useState("");
  const [stopped, setStopped] = useState(false);
  const [more, setMore] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  // Counts the owner's status changes. A refresh that started before a change is thrown away when it comes back,
  // so it can't put back the old status on screen.
  const changes = useRef(0);
  // Orders being saved now (several can save at once)
  const [busy, setBusy] = useState<Set<string>>(new Set());

  const load = () => {
    const startedAt = changes.current;
    return apiClient
      .get(`/api/pagebot/shops/${shopId}/orders`)
      .then((res) => {
        if (changes.current !== startedAt) return;
        const page: Order[] = res.data || [];
        setOrders((shownOrders) => mergeById(shownOrders, page, "createdAt", "newest-first"));
        setMore((m) => m || page.length >= PAGE_SIZES.orders);
        setRefreshError("");
      })
      .catch((e) => {
        setRefreshError(errorMessage(e));
        // The shop was deleted or the login ended: refreshing again won't help
        if ([401, 403, 404].includes(e?.response?.status)) setStopped(true);
      })
      .finally(() => setLoading(false));
  };

  useEffect(() => {
    if (stopped) return;
    load();
    // Not while the tab is hidden: it catches up when the owner comes back
    const refresh = () => {
      if (!document.hidden) load();
    };
    const timer = setInterval(refresh, 15000);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", refresh);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shopId, stopped]);

  const loadMore = async () => {
    const last = orders[orders.length - 1];
    if (!last) return;
    setLoadingMore(true);
    const startedAt = changes.current;
    try {
      const res = await apiClient.get(`/api/pagebot/shops/${shopId}/orders`, { params: { before: cursorOf(last, "createdAt") } });
      const page: Order[] = res.data || [];
      // Older orders the owner just changed keep their new status: only orders not on screen are added then
      setOrders((shownOrders) =>
        changes.current === startedAt
          ? mergeById(shownOrders, page, "createdAt", "newest-first")
          : mergeById(page, shownOrders, "createdAt", "newest-first")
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
      setOrders((list) => list.map((o) => (o._id === order._id ? { ...res.data, phoneHistory: o.phoneHistory } : o)));
      toast(`Order #${order.code} marked ${status}`);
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

  const shown = filter === "all" ? orders : orders.filter((o) => o.status === filter);

  return (
    <div className="max-w-5xl space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-2">
        <div>
          <h1 className="text-2xl font-bold">Orders</h1>
          <p className="text-sm text-gray-600">Orders the bot took on Messenger (and test orders from the playground).</p>
        </div>
        <select aria-label="Show orders with status" className="rounded border px-2 py-1 text-sm" value={filter} onChange={(e) => setFilter(e.target.value as OrderStatus | "all")}>
          <option value="all">All statuses</option>
          {ORDER_STATUSES.map((s) => (
            <option key={s} value={s}>
              {s}
            </option>
          ))}
        </select>
      </div>

      {error ? <div className="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-800">{error}</div> : null}
      {refreshError && !error ? (
        <div className="rounded bg-amber-50 p-3 text-sm text-amber-800">
          {stopped ? `Stopped refreshing: ${refreshError}. Reload the page.` : `Couldn't refresh (${refreshError}). Trying again…`}
        </div>
      ) : null}
      {loading ? <Skeleton rows={3} className="h-40" /> : null}
      {!loading && !shown.length ? (
        <EmptyState
          icon="🛍️"
          title={filter === "all" ? "No orders yet" : `No ${filter} orders`}
          body={filter === "all" ? "Orders the bot takes on Messenger show up here, ready for you to confirm and ship." : undefined}
        />
      ) : null}

      <ul className="space-y-3">
        {shown.map((o) => (
          <li key={o._id} className="rounded-xl border border-gray-200 bg-white p-4 shadow-sm md:p-5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <span className="font-mono font-semibold">#{o.code}</span>
                <span className={`rounded px-2 py-0.5 text-xs ${statusStyle[o.status]}`}>
                  {o.status === "cancelled" && o.cancelledBy === "customer" ? "cancelled by customer" : o.status}
                </span>
                {o.source === "playground" ? <span className="rounded bg-gray-100 px-2 py-0.5 text-xs text-gray-600">test</span> : null}
                {o.customerEditedAt ? (
                  <span
                    className="rounded bg-amber-100 px-2 py-0.5 text-xs text-amber-800"
                    title={`Changed by the customer in the chat on ${new Date(o.customerEditedAt).toLocaleString()}`}
                  >
                    changed by customer
                  </span>
                ) : null}
              </div>
              <div className="text-xs text-gray-500">{new Date(o.createdAt).toLocaleString()}</div>
            </div>

            <div className="mt-2 grid gap-3 text-sm md:grid-cols-2">
              <div>
                <div className="font-medium [overflow-wrap:anywhere]">{o.customerName || "—"}</div>
                <div className="flex flex-wrap items-center gap-2">
                  <a href={`tel:${o.phone}`} className="text-blue-700">
                    {o.phone}
                  </a>
                  <PhoneBadge history={o.phoneHistory} />
                </div>
                <div className="text-gray-700 [overflow-wrap:anywhere]">{o.address}</div>
                <div className="text-xs text-gray-500">{o.deliveryArea === "outside_dhaka" ? "Outside Dhaka" : "Inside Dhaka"}</div>
                {o.note ? <div className="mt-1 text-xs italic text-gray-600 [overflow-wrap:anywhere]">Note: {o.note}</div> : null}
              </div>
              <div>
                {o.items.map((i, idx) => (
                  <div key={idx} className="flex justify-between gap-2">
                    <span className="min-w-0 [overflow-wrap:anywhere]">
                      {i.name}
                      {[i.size, i.color].filter(Boolean).length ? ` (${[i.size, i.color].filter(Boolean).join(", ")})` : ""} × {i.quantity}
                    </span>
                    <span>৳{i.unitPrice * i.quantity}</span>
                  </div>
                ))}
                <div className="flex justify-between text-gray-600">
                  <span>Delivery</span>
                  <span>৳{o.deliveryCharge}</span>
                </div>
                <div className="flex justify-between border-t pt-1 font-semibold">
                  <span>Total</span>
                  <span>৳{o.total}</span>
                </div>
              </div>
            </div>

            {o.customerNotice && o.customerNotice.status === o.status ? (
              o.customerNotice.sent ? (
                <div className="mt-3 text-xs text-green-700">✓ Customer told on Messenger that the order is {o.status}.</div>
              ) : (
                <div className="mt-3 rounded bg-amber-50 p-2 text-xs text-amber-800 [overflow-wrap:anywhere]">
                  {o.status === "pending"
                    ? "⚠️ The customer didn't get the bot's message about this order. Please contact them"
                    : `Customer not told that the order is ${o.status}`}
                  : {o.customerNotice.reason}
                </div>
              )
            ) : null}

            {nextStatuses(o).length ? (
              <div className="mt-3 flex flex-wrap gap-3">
                {nextStatuses(o).map((s) => (
                  <button
                    key={s}
                    className={`min-h-10 rounded border px-4 py-2 text-sm hover:bg-gray-50 disabled:opacity-50 ${
                      s === "cancelled" || s === "returned" ? "border-red-300 text-red-700" : ""
                    }`}
                    disabled={busy.has(o._id)}
                    onClick={() => setStatus(o, s)}
                  >
                    {busy.has(o._id) ? "Saving…" : `Mark ${s}`}
                  </button>
                ))}
              </div>
            ) : null}
          </li>
        ))}
      </ul>
      {more ? (
        <button className={secondaryButton} onClick={loadMore} disabled={loadingMore}>
          {loadingMore ? "Loading…" : "Load older orders"}
        </button>
      ) : null}
    </div>
  );
}
