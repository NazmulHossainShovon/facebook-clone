import { tNow } from "./i18n";
export type Shop = {
  _id: string;
  name: string;
  businessInfo: string;
  tone: string;
  deliveryChargeInsideDhaka: number;
  deliveryChargeOutsideDhaka: number;
  deliveryTimeInfo: string;
  /** The most pieces of one item the bot takes in one order (unset = 10); bigger orders go to the owner. */
  maxQuantityPerItem?: number;
  /** Saved replies for the Inbox. */
  quickReplies?: string[];
  botEnabled: boolean;
  fbPageId?: string;
  fbPageName?: string;
  fbConnectedAt?: string;
  /** Facebook rejected the Page token: the owner must reconnect. */
  fbTokenError?: string;
  fbTokenErrorAt?: string;
  /** Another shop took this shop's Page over after the token here stopped working. */
  fbPageLostAt?: string;
  fbPageLostReason?: string;
};

export type Product = {
  _id: string;
  name: string;
  description: string;
  price: number;
  sizes: string[];
  colors: string[];
  /** Total pieces in stock (the sum of variantStock when that is used). */
  stock: number;
  /** Optional stock per size/color; a size/color not listed counts as sold out. */
  variantStock?: VariantStock[];
  imageUrls: string[];
  active: boolean;
};

export type VariantStock = { size: string; color: string; stock: number };

export type Conversation = {
  _id: string;
  psid: string;
  customerName?: string;
  botPaused: boolean;
  needsHuman: boolean;
  handoffReason?: string;
  /** The bot stopped itself after 3 off-topic messages in a row. */
  botStoppedOffTopic?: boolean;
  aiFailed?: boolean;
  /** Paused because the owner replied: the customer's next message after this time turns the bot back on. */
  autoResumeAt?: string | null;
  /** The latest ad or m.me link the customer opened the chat from. */
  lastReferral?: { type: string; title?: string; at: string } | null;
  lastMessageAt: string;
  lastMessagePreview: string;
};

export type Message = {
  _id: string;
  role: "customer" | "bot" | "owner";
  text: string;
  /**
   * title / imageUrl: a shared Facebook post's caption and (when readable) photo.
   * removed: our copy was deleted after the keep period (90 days, videos 30), so there is nothing to show.
   */
  attachments: { type: string; url: string; title?: string; imageUrl?: string; ref?: string; removed?: boolean }[];
  /** A bot message Facebook refused (after retries): why. The customer never got it. */
  notDelivered?: string;
  /** The customer edited this message in Messenger: what it first said. */
  originalText?: string;
  editedAt?: string;
  /** A note added because the customer edited an earlier message the bot had already answered. */
  editOf?: string;
  createdAt: string;
};

export type OrderStatus = "pending" | "confirmed" | "shipped" | "delivered" | "returned" | "cancelled";
export const ORDER_STATUSES: OrderStatus[] = ["pending", "confirmed", "shipped", "delivered", "returned", "cancelled"];
/** What the shop's other orders with the same phone number did (sent with each order by the API). */
export type PhoneHistory = { orders: number; delivered: number; cancelled: number; returned: number };

export type Order = {
  _id: string;
  code: string;
  source: "messenger" | "playground";
  customerName: string;
  phone: string;
  address: string;
  deliveryArea: "inside_dhaka" | "outside_dhaka";
  items: { productId: string; name: string; size?: string; color?: string; quantity: number; unitPrice: number }[];
  subtotal: number;
  deliveryCharge: number;
  total: number;
  note: string;
  status: OrderStatus;
  /** Who cancelled it, when cancelled. */
  cancelledBy?: "owner" | "customer";
  customerEditedAt?: string;
  phoneHistory?: PhoneHistory;
  /** The last status update sent (or not) to the customer on Messenger. */
  customerNotice?: { status: OrderStatus; at: string; sent: boolean; reason?: string };
  /** The Messenger chat the order came from (missing for playground orders). */
  conversationId?: string;
  createdAt: string;
};

/** Orders tabs: a status, "closed" (cancelled + returned) or everything. */
export type OrderTab = OrderStatus | "closed" | "all";
/** GET /orders/counts. */
export type OrderCounts = Record<OrderStatus | "closed" | "all", number>;
/** Inbox views and GET /conversations/counts. */
export type InboxView = "all" | "needs_you" | "bot" | "paused";
export type InboxCounts = Record<InboxView, number>;

/** Pulls the server's message out of an axios error. */
export function errorMessage(error: any, fallback = "Something went wrong"): string {
  return error?.response?.data?.message || error?.message || fallback;
}

// Shared field and button styles (see components/pagebot/ui/primitives.tsx): 44 px tall, 16 px text on
// phones (smaller text makes phone browsers zoom in on the field)
export const inputClass =
  "w-full min-h-11 rounded-lg border border-gray-300 bg-white px-3 py-2 text-base focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-100 disabled:bg-gray-50 md:text-sm";
export const labelClass = "mb-1 block text-sm font-medium text-gray-800";
export const primaryButton =
  "inline-flex min-h-11 items-center justify-center gap-2 rounded-lg bg-blue-600 px-4 text-base font-medium text-white hover:bg-blue-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-50 md:text-sm";
export const secondaryButton =
  "inline-flex min-h-11 items-center justify-center gap-2 rounded-lg border border-gray-300 bg-white px-4 text-base font-medium text-gray-800 hover:bg-gray-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-50 md:text-sm";

/** GET /shops/:shopId/summary: the Home screen and the menu counts. */
export type ShopSummary = {
  counts: { needsYou: number; pendingOrders: number };
  needsYou: Pick<Conversation, "_id" | "customerName" | "psid" | "lastMessagePreview" | "lastMessageAt" | "handoffReason" | "aiFailed">[];
  pendingOrders: Pick<Order, "_id" | "code" | "customerName" | "total" | "createdAt" | "items">[];
  today: { orders: number; sales: number; chats: number };
  stock: {
    outCount: number;
    lowCount: number;
    out: { _id: string; name: string; stock: number; imageUrls: string[] }[];
    low: { _id: string; name: string; stock: number; imageUrls: string[] }[];
  };
  setup: { businessInfo: boolean; products: number; pageConnected: boolean; tested: boolean; botOn: boolean };
};

/** "just now", "5 min ago", "3 h ago", "2 days ago". */
export function timeAgo(date: string | Date, now = Date.now()): string {
  const seconds = Math.max(0, (now - new Date(date).getTime()) / 1000);
  if (seconds < 60) return tNow("just now");
  if (seconds < 3600) return tNow("{n} min ago", { n: Math.floor(seconds / 60) });
  if (seconds < 86400) return tNow("{n} h ago", { n: Math.floor(seconds / 3600) });
  const days = Math.floor(seconds / 86400);
  return days === 1 ? tNow("yesterday") : tNow("{n} days ago", { n: days });
}
