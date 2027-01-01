"use client";

// The customer beside the chat: their orders from this chat (newest first), with phone and address from the
// latest one. Saves the owner going to Orders and searching while answering "where is my parcel?".

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { Phone } from "lucide-react";
import apiClient from "../../../app/lib/api-client";
import { Order, OrderStatus, errorMessage, timeAgo } from "../types";
import { useT } from "../i18n";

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

export default function CustomerPanel({
  shopId,
  conversationId,
  customerName,
  refreshKey,
}: {
  shopId: string;
  conversationId: string;
  customerName: string;
  /** Changes when a new message arrives: the bot may have just taken an order. */
  refreshKey?: string;
}) {
  const t = useT();
  const [orders, setOrders] = useState<Order[] | null>(null);
  const [error, setError] = useState("");
  const shown = useRef(conversationId);
  shown.current = conversationId;

  useEffect(() => {
    setOrders(null);
    setError("");
  }, [conversationId]);

  useEffect(() => {
    const id = conversationId;
    apiClient
      .get(`/api/pagebot/shops/${shopId}/orders`, { params: { conversationId: id } })
      .then((res) => {
        if (shown.current === id) setOrders(res.data || []);
      })
      .catch((e) => {
        if (shown.current === id) setError(errorMessage(e));
      });
  }, [shopId, conversationId, refreshKey]);

  const latest = orders?.[0];
  const base = `/pagebot/${shopId}`;

  return (
    <div className="space-y-4 p-4">
      <div>
        <div className="text-lg font-semibold [overflow-wrap:anywhere]">{customerName}</div>
        {latest ? (
          <div className="mt-1 space-y-1 text-sm text-gray-700">
            <a href={`tel:${latest.phone}`} className="flex items-center gap-1.5 text-blue-700 hover:underline">
              <Phone className="h-4 w-4" aria-hidden />
              {latest.phone}
            </a>
            <div className="[overflow-wrap:anywhere]">
              {latest.address} · {latest.deliveryArea === "outside_dhaka" ? t("Outside Dhaka") : t("Inside Dhaka")}
            </div>
          </div>
        ) : null}
      </div>

      <div>
        <h3 className="mb-2 text-sm font-semibold text-gray-900">{t("Orders from this chat")}</h3>
        {error ? <div className="text-sm text-red-700">{error}</div> : null}
        {!orders && !error ? <div className="h-16 animate-pulse rounded-lg bg-gray-100" aria-label={t("Loading")} /> : null}
        {orders && !orders.length ? <p className="text-sm text-gray-600">{t("No orders yet.")}</p> : null}
        <ul className="space-y-2">
          {orders?.map((o) => (
            <li key={o._id}>
              <Link
                href={`${base}/orders?q=${encodeURIComponent(o.code)}`}
                className="block rounded-lg border border-gray-200 p-3 text-sm hover:bg-gray-50"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="font-mono font-semibold">#{o.code}</span>
                  <span className={`rounded-full px-2 py-0.5 text-xs font-medium ${statusStyle[o.status]}`}>{t(statusName[o.status])}</span>
                </div>
                <div className="mt-1 truncate text-gray-700">
                  {o.items.map((i) => `${i.name} × ${i.quantity}`).join(", ")}
                </div>
                <div className="mt-0.5 flex justify-between text-gray-500">
                  <span>{timeAgo(o.createdAt)}</span>
                  <span className="font-medium text-gray-900">৳{o.total.toLocaleString("en-IN")}</span>
                </div>
              </Link>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}
