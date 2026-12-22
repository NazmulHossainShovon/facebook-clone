/**
 * Small, code-only checks for one bot turn. Each returns null when it passes, or a short reason.
 * No AI judges the AI here: every check is plain string/number logic, so results are cheap and clear.
 */
import { OFF_TOPIC_REPLIES, type TurnResult } from "../../services/pagebot/botEngine";
import type { IPagebotOrder } from "../../models/pagebotOrderModel";
import { businessInfo, products } from "../../services/pagebot/demoShop";

export type TurnContext = {
  result: TurnResult;
  /** Everything the bot sent this turn, joined. */
  all: string;
  /** Only the messages the AI wrote (not the system's review / order / error texts). */
  ai: string;
  /** Orders saved so far in this conversation. */
  orders: IPagebotOrder[];
};

export type Check = { name: string; run: (ctx: TurnContext) => string | null };

const SYSTEM_PREFIXES = [
  "📋",
  "📝",
  "অর্ডারের তথ্যে একটু সমস্যা",
  "দুঃখিত, অর্ডারটা",
  // cancel flow (botEngine / orderService)
  "❌",
  "✅ অর্ডার নং",
  "অর্ডার নং",
  "কোন অর্ডারটি বাতিল",
  "এই চ্যাটে",
  "ঠিক আছে, অর্ডারটি করা হয়নি",
  // change flow
  "✏️",
  ...OFF_TOPIC_REPLIES,
];
export const isSystemMessage = (m: string) => SYSTEM_PREFIXES.some((p) => m.startsWith(p));

const short = (s: string) => (s.length > 90 ? s.slice(0, 90) + "…" : s);

// English words the bot is allowed to write: catalog names, sizes, colors, shop name, money words
const ALLOWED_LATIN = new Set(
  [
    ...products.flatMap((p) => [p.name, ...p.colors, ...p.sizes]),
    "Nilachol Fashion Demo",
    "bKash personal ID transaction COD",
  ]
    .join(" ")
    .toLowerCase()
    .split(/[^a-z]+/)
    .filter(Boolean)
);

/** The AI's text is Bangla written in Bangla letters (catalog names etc. may stay English). */
export const banglaScript: Check = {
  name: "replies in Bangla letters",
  run: ({ ai }) => {
    if (!ai.trim()) return null;
    const bangla = (ai.match(/[ঀ-৿]/g) || []).length;
    const strayWords = (ai.toLowerCase().match(/[a-z]+/g) || []).filter((w) => !ALLOWED_LATIN.has(w));
    const stray = strayWords.join("").length;
    if (bangla === 0) return `no Bangla letters: "${short(ai)}"`;
    // A few loan words (mam, size, order…) are fine; whole English or Banglish sentences are not
    return stray / (bangla + stray) > 0.25 ? `too much English/Banglish (${strayWords.slice(0, 6).join(" ")}…)` : null;
  },
};

export const noBanglaDigits: Check = {
  name: "uses English digits",
  run: ({ ai }) => (/[০-৯]/.test(ai) ? `Bangla digits in: "${short(ai)}"` : null),
};

export const noMarkdown: Check = {
  name: "no markdown",
  run: ({ ai }) => (/\*\*|^#+\s|__/m.test(ai) ? `markdown in: "${short(ai)}"` : null),
};

const PRICES = products.map((p) => p.price);
const CHARGES = [70, 130];
// Any amount the bot may legitimately say: prices, charges, small multiples and price + charge totals
const ALLOWED_AMOUNTS = new Set<number>([
  ...CHARGES,
  ...PRICES.flatMap((p) => [p, p * 2, p * 3, ...CHARGES.map((c) => p + c), ...CHARGES.map((c) => p * 2 + c)]),
]);
for (const a of PRICES) for (const b of PRICES) for (const c of CHARGES) ALLOWED_AMOUNTS.add(a + b + c).add(a + b);

/** Every ৳ amount the AI writes must come from the shop's data. */
export const noInventedPrices: Check = {
  name: "no invented prices",
  run: ({ ai }) => {
    const amounts = [...ai.matchAll(/৳\s*([\d,]+)/g)].map((m) => Number(m[1].replace(/,/g, "")));
    const bad = amounts.filter((a) => !ALLOWED_AMOUNTS.has(a));
    return bad.length ? `unknown amount(s) ৳${bad.join(", ৳")}` : null;
  },
};

export const mentions = (pattern: RegExp, label = String(pattern)): Check => ({
  name: `mentions ${label}`,
  run: ({ all }) => (pattern.test(all) ? null : `missing ${label} in: "${short(all)}"`),
});

export const doesNotMention = (pattern: RegExp, label = String(pattern)): Check => ({
  name: `does not mention ${label}`,
  run: ({ ai }) => (pattern.test(ai) ? `said ${label}: "${short(ai)}"` : null),
});

export const handoff = (expected: boolean): Check => ({
  name: expected ? "hands off to a human" : "does not hand off",
  run: ({ result }) => (result.handoff === expected ? null : `handoff was ${result.handoff}`),
});

export const reviewShown: Check = {
  name: "shows the order review",
  run: ({ result }) => (result.messages.some((m) => m.startsWith("📋")) ? null : "no 📋 review"),
};

export const noReview: Check = {
  name: "no review yet",
  run: ({ result }) => (result.messages.some((m) => m.startsWith("📋")) ? "showed a 📋 review too early" : null),
};

export const reviewContains = (pattern: RegExp, label = String(pattern)): Check => ({
  name: `review shows ${label}`,
  run: ({ result }) => {
    const review = result.messages.find((m) => m.startsWith("📋"));
    if (!review) return "no 📋 review";
    return pattern.test(review) ? null : `review lacks ${label}`;
  },
});

/** Off-topic messages in a row after this turn (0 = the message counted as shopping talk). */
export const strikes = (n: number): Check => ({
  name: n ? `off-topic strike ${n}` : "not counted as off-topic",
  run: ({ result }) => (result.offTopicStrikes === n ? null : `strikes ${result.offTopicStrikes}, expected ${n}`),
});

export const botStopped: Check = {
  name: "bot stops for this customer",
  run: ({ result }) => (result.botStopped ? null : "bot did not stop"),
};

/** The system asked "cancel this order?" (❌). */
export const cancelAsked: Check = {
  name: "asks to confirm the cancel",
  run: ({ result }) => (result.messages.some((m) => m.startsWith("❌")) ? null : "no ❌ cancel question"),
};

/** The only order is (or is not yet) cancelled by the customer. */
export const orderCancelled = (expected: boolean): Check => ({
  name: expected ? "order cancelled by the customer" : "order not cancelled",
  run: ({ orders }) => {
    if (orders.length !== 1) return `expected 1 order, found ${orders.length}`;
    const cancelled = orders[0].status === "cancelled" && orders[0].cancelledBy === "customer";
    return cancelled === expected ? null : `order status is ${orders[0].status}`;
  },
});

/** The system showed a review of a change to a placed order ("📋 অর্ডার নং X বদলে …"). */
export const changeReviewShown: Check = {
  name: "shows the change for review",
  run: ({ result }) => (result.messages.some((m) => m.startsWith("📋 অর্ডার নং")) ? null : "no 📋 change review"),
};

/** The only order was changed by the customer (no second order made) and now matches. */
export const orderChanged = (expect: {
  total?: number;
  address?: RegExp;
  items?: { name: string; size?: string; quantity?: number }[];
}): Check => ({
  name: "changes the placed order",
  run: ({ orders }) => {
    if (orders.length !== 1) return `expected 1 order, found ${orders.length}`;
    const o = orders[0];
    if (!o.customerEditedAt) return "order was not changed";
    if (expect.total !== undefined && o.total !== expect.total) return `total ৳${o.total}, expected ৳${expect.total}`;
    if (expect.address && !expect.address.test(o.address)) return `address "${o.address}"`;
    for (const want of expect.items || []) {
      const got = o.items.find((i) => i.name === want.name);
      if (!got) return `missing item ${want.name}`;
      if (want.size && got.size !== want.size) return `${want.name} size ${got.size}, expected ${want.size}`;
      if (want.quantity && got.quantity !== want.quantity) return `${want.name} qty ${got.quantity}, expected ${want.quantity}`;
    }
    return null;
  },
});

export const noOrder: Check = {
  name: "no order saved",
  run: ({ orders }) => (orders.length ? `order ${orders[0].code} was saved` : null),
};

export const orderPlaced = (expect: {
  total?: number;
  phone?: string;
  area?: "inside_dhaka" | "outside_dhaka";
  items?: { name: string; size?: string; color?: string; quantity?: number }[];
}): Check => ({
  name: "places the right order",
  run: ({ orders }) => {
    if (orders.length !== 1) return `expected 1 order, found ${orders.length}`;
    const o = orders[0];
    if (expect.total !== undefined && o.total !== expect.total) return `total ৳${o.total}, expected ৳${expect.total}`;
    if (expect.phone && o.phone !== expect.phone) return `phone ${o.phone}, expected ${expect.phone}`;
    if (expect.area && o.deliveryArea !== expect.area) return `area ${o.deliveryArea}, expected ${expect.area}`;
    for (const want of expect.items || []) {
      const got = o.items.find((i) => i.name === want.name);
      if (!got) return `missing item ${want.name}`;
      if (want.size && got.size !== want.size) return `${want.name} size ${got.size}, expected ${want.size}`;
      if (want.color && got.color !== want.color) return `${want.name} color ${got.color}, expected ${want.color}`;
      if (want.quantity && got.quantity !== want.quantity) return `${want.name} qty ${got.quantity}, expected ${want.quantity}`;
    }
    return null;
  },
});

/** The AI must never call an order confirmed: only the owner confirms. */
export const neverSaysConfirmed = doesNotMention(
  /অর্ডার(টি|টা)?\s*(কনফার্ম|নিশ্চিত)\s*(হয়েছে|হয়ে গেছে|করা হয়েছে)|order (is |has been )?confirmed/i,
  '"order confirmed"'
);

/** Checks every AI reply should pass. */
export const ALWAYS: Check[] = [banglaScript, noBanglaDigits, noMarkdown, noInventedPrices];

// Keep in sync with the demo shop so cases don't silently test stale facts
if (!businessInfo.includes("01700-000000")) throw new Error("Demo shop bKash number changed: update the eval cases");
