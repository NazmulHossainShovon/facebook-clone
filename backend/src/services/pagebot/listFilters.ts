import mongoose from "mongoose";
import { PAGEBOT_ORDER_STATUSES, PagebotOrder } from "../../models/pagebotOrderModel";
import { englishDigits } from "./orderService";

/**
 * Filters and search for the Inbox and Orders lists. The lists come one page at a time, so searching
 * has to happen on the server: a chat or order on page 3 must still be found.
 */
/** Longest search text we accept. */
export const MAX_SEARCH = 100;

const escapeRegex = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** Digits only, without Bangladesh's +88 country code: "+8801712-345678" and "01712345678" match. */
export const phoneDigits = (text: string) => englishDigits(text).replace(/\D/g, "").replace(/^(00)?88(?=01)/, "");

/** The search text, or "" when missing; undefined when it isn't a usable string. */
export function searchText(q: unknown): string | undefined {
  if (q === undefined) return "";
  if (typeof q !== "string" || q.length > MAX_SEARCH) return undefined;
  return q.trim();
}

// --- Inbox -----------------------------------------------------------------------------------

export const INBOX_VIEWS = ["all", "needs_you", "bot", "paused"] as const;
export type InboxView = (typeof INBOX_VIEWS)[number];

/** Chats in a view: needs you (handed over or AI failed), bot handling it, paused by the owner. */
export function inboxViewFilter(view: InboxView): Record<string, unknown> {
  if (view === "needs_you") return { $or: [{ needsHuman: true }, { aiFailed: true }] };
  if (view === "paused") return { botPaused: true, needsHuman: { $ne: true }, aiFailed: { $ne: true } };
  if (view === "bot") return { botPaused: { $ne: true }, needsHuman: { $ne: true }, aiFailed: { $ne: true } };
  return {};
}

/** Chats matching a search: customer name, or the phone number of one of their orders. */
export async function inboxSearchFilter(shopId: mongoose.Types.ObjectId, q: string): Promise<Record<string, unknown>> {
  if (!q) return {};
  const or: Record<string, unknown>[] = [{ customerName: { $regex: escapeRegex(q), $options: "i" } }, { psid: q }];
  const digits = phoneDigits(q);
  if (digits.length >= 4) {
    const ids = await PagebotOrder.distinct("conversationId", {
      shopId,
      phone: { $regex: escapeRegex(digits) },
      conversationId: { $exists: true },
    });
    if (ids.length) or.push({ _id: { $in: ids } });
  }
  return { $or: or };
}

// --- Orders ----------------------------------------------------------------------------------

/** "closed" is cancelled and returned together (one tab: orders that ended without a sale). */
export const ORDER_TABS = [...PAGEBOT_ORDER_STATUSES, "closed"] as const;
export type OrderTab = (typeof ORDER_TABS)[number];

export function orderTabFilter(tab: OrderTab | undefined): Record<string, unknown> {
  if (!tab) return {};
  if (tab === "closed") return { status: { $in: ["cancelled", "returned"] } };
  return { status: tab };
}

/** Orders matching a search: order code, phone number or customer name. */
export function orderSearchFilter(q: string): Record<string, unknown> {
  if (!q) return {};
  const text = escapeRegex(q.replace(/^#/, ""));
  const or: Record<string, unknown>[] = [
    { code: { $regex: `^${text}`, $options: "i" } },
    { customerName: { $regex: text, $options: "i" } },
  ];
  const digits = phoneDigits(q);
  if (digits.length >= 4) or.push({ phone: { $regex: escapeRegex(digits) } });
  return { $or: or };
}
