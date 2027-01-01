import crypto from "crypto";
import mongoose from "mongoose";
import { IPagebotShop } from "../../models/pagebotShopModel";
import { IPagebotProduct, PagebotProduct } from "../../models/pagebotProductModel";
import {
  IPagebotOrder,
  IPagebotOrderItem,
  FINAL_ORDER_STATUSES,
  PagebotOrder,
} from "../../models/pagebotOrderModel";
import { AiOrder } from "./aiResponder";
import { finishMove, openMove, settleMove, takeAll, undoMove } from "./stockMoves";

/**
 * Turns the order the AI extracted into a real order. Everything the AI says is re-checked here:
 * the products must exist in this shop, sizes/colors must be real, stock must be there, and the
 * price comes from the database. Stock is reserved atomically and put back if anything fails.
 */

const CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

function newCode(): string {
  const bytes = crypto.randomBytes(5);
  return Array.from(bytes, (b) => CODE_ALPHABET[b % CODE_ALPHABET.length]).join("");
}

/** Bangla digits (০-৯) as English ones. Customers often type their phone number in Bangla (G9). */
export const englishDigits = (text: string) => text.replace(/[০-৯]/g, (d) => String(d.charCodeAt(0) - 0x09e6));

/** Accepts 01XXXXXXXXX, +8801XXXXXXXXX, 008801..., 8801..., in English or Bangla digits, with spaces or dashes. Returns 01XXXXXXXXX. */
export function normalizeBdPhone(raw: string): string | null {
  const digits = englishDigits(raw || "").replace(/[^\d]/g, "").replace(/^00(?=880)/, "").replace(/^880/, "0").replace(/^88(?=01)/, "");
  return /^01[3-9]\d{8}$/.test(digits) ? digits : null;
}

/** Letters and digits only, lowercased: "House-2, Mirpur 10." and "house 2 mirpur-10" are the same. */
const plain = (v?: string) => (v || "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");

/**
 * True when two AI orders describe the same thing, ignoring case, spacing, punctuation and phone
 * format. The AI often retypes the reviewed details along with a "confirm" ("Mirpur 10" becomes
 * "Mirpur-10"): that must still count as the same order, or the customer gets a new review forever.
 */
export function sameOrder(a: AiOrder, b: AiOrder): boolean {
  const text = plain;
  const items = (o: AiOrder) =>
    o.items
      .map((i) => [i.productId, text(i.size), text(i.color), Math.max(1, Math.floor(Number(i.quantity) || 1))].join(":"))
      .sort()
      .join("|");
  return (
    text(a.customerName) === text(b.customerName) &&
    normalizeBdPhone(a.phone) === normalizeBdPhone(b.phone) &&
    text(a.address) === text(b.address) &&
    a.deliveryArea === b.deliveryArea &&
    text(a.note) === text(b.note) &&
    items(a) === items(b)
  );
}

/**
 * While a 📋 review waits, the AI fills "orderDraft" again on almost every turn, and it sometimes
 * leaves out a detail the customer gave in an earlier message (a color sent on its own, say). A
 * blank is not a change: it is filled from the review. Without this, asking "will it arrive by
 * Friday?" after the review dropped the review and asked for the color again (seen in a real chat,
 * 2027-01-01). Only blanks are filled; anything the AI did write stays, so real changes still count.
 */
export function withReviewDetails(draft: AiOrder, review: AiOrder): AiOrder {
  if ((draft.replacesOrder || "") !== (review.replacesOrder || "")) return draft;
  const blank = (v?: string) => !(v || "").trim();
  const items = draft.items.map((item) => {
    if (!blank(item.size) && !blank(item.color)) return item;
    const fits = review.items.filter(
      (r) =>
        String(r.productId) === String(item.productId) &&
        (blank(item.size) || plain(item.size) === plain(r.size)) &&
        (blank(item.color) || plain(item.color) === plain(r.color))
    );
    if (fits.length !== 1) return item; // none, or two lines of the product: can't tell which one
    return { ...item, size: blank(item.size) ? fits[0].size : item.size, color: blank(item.color) ? fits[0].color : item.color };
  });
  return {
    ...draft,
    customerName: blank(draft.customerName) ? review.customerName : draft.customerName,
    phone: blank(draft.phone) ? review.phone : draft.phone,
    address: blank(draft.address) ? review.address : draft.address,
    deliveryArea: draft.deliveryArea && draft.deliveryArea !== "unsure" ? draft.deliveryArea : review.deliveryArea,
    note: blank(draft.note) ? review.note : draft.note,
    items,
  };
}

function pick(value: string | undefined, allowed: string[]): string | undefined | false {
  if (!allowed.length) return value || undefined;
  if (!value) return false;
  const match = allowed.find((a) => a.toLowerCase() === value.trim().toLowerCase());
  return match ?? false;
}

// ---- Stock -------------------------------------------------------------------------------------
// A product has one stock number, or (optionally) stock per size/color in variantStock. With
// variants, `stock` is kept equal to their sum, so lists and the catalog keep reading `stock`.

type StockLine = { productId: mongoose.Types.ObjectId | string; size?: string; color?: string; quantity: number };
const variantOf = (size?: string, color?: string) => ({ size: size || "", color: color || "" });
const lineKey = (l: StockLine) => `${l.productId}|${l.size || ""}|${l.color || ""}`;

/** Pieces of this size/color that can be sold now (the whole stock when the product has no variants). */
export function stockFor(product: Pick<IPagebotProduct, "stock" | "variantStock">, size?: string, color?: string): number {
  if (!product.variantStock?.length) return product.stock;
  const v = variantOf(size, color);
  return product.variantStock.find((e) => e.size === v.size && e.color === v.color)?.stock ?? 0;
}

export type OrderOutcome = { ok: true; order: IPagebotOrder } | { ok: false; reason: string };

/** The most pieces of one item the bot takes in an order when the shop set no limit. */
export const DEFAULT_MAX_QUANTITY = 10;
export const maxQuantity = (shop: IPagebotShop) =>
  shop.maxQuantityPerItem && shop.maxQuantityPerItem > 0 ? shop.maxQuantityPerItem : DEFAULT_MAX_QUANTITY;
/** Said when a customer asks for more pieces than the shop's limit: the shop handles bulk orders. */
export const bulkReason = (name: string, max: number) =>
  `${name} একসাথে ${max}টার বেশি নিতে চাইলে শপ থেকে আপনার সাথে কথা বলা হবে`;

/** Asked when the AI can't tell whether the address is inside or outside Dhaka. */
export const AREA_QUESTION = "ঠিকানাটা ঢাকার ভিতরে না ঢাকার বাইরে? জানালে ডেলিভারি চার্জ ঠিক করে দিচ্ছি";

/** An order that passed every check but is not saved and has no stock reserved. */
export type CheckedOrder = {
  customerName: string;
  phone: string;
  address: string;
  deliveryArea: "inside_dhaka" | "outside_dhaka";
  note: string;
  items: IPagebotOrderItem[];
  subtotal: number;
  deliveryCharge: number;
  total: number;
};

/**
 * Checks what the AI collected against the database without saving anything: used both for the
 * review the customer sees before confirming and for the final order.
 */
export async function checkOrder(
  shop: IPagebotShop,
  input: AiOrder,
  /**
   * When changing a placed order: that order. Its reserved stock counts as available again, items
   * it already has keep the price they were ordered at (even if the product was turned off since),
   * and the delivery charge stays the same while the area does.
   */
  editing?: Pick<IPagebotOrder, "items" | "deliveryArea" | "deliveryCharge">
): Promise<{ ok: true; order: CheckedOrder } | { ok: false; reason: string; bulk?: true }> {
  const freedItems = editing?.items ?? [];
  const customerName = (input.customerName || "").trim();
  if (!customerName) return { ok: false, reason: "আপনার নামটা বলুন" };
  const phone = normalizeBdPhone(input.phone);
  if (!phone) return { ok: false, reason: "ফোন নম্বরটা সঠিক মনে হচ্ছে না। 01 দিয়ে শুরু 11 ডিজিটের মোবাইল নম্বর দিন" };
  if (!input.address || input.address.trim().length < 8) {
    return { ok: false, reason: "পুরো ডেলিভারি ঠিকানাটা দিন" };
  }

  const items: IPagebotOrderItem[] = [];
  for (const item of input.items) {
    if (!mongoose.isValidObjectId(item.productId)) {
      return { ok: false, reason: "একটা প্রোডাক্ট খুঁজে পাচ্ছি না" };
    }
    const oldLines = freedItems.filter((i) => String(i.productId) === String(item.productId));
    const alreadyOrdered = oldLines.length > 0;
    const product = await PagebotProduct.findOne({
      _id: item.productId,
      shopId: shop._id,
      ...(alreadyOrdered ? {} : { active: true }),
    });
    const quantity = Math.max(1, Math.floor(Number(item.quantity) || 1));
    const sameText = (a?: string, b?: string) => (a || "").trim().toLowerCase() === (b || "").trim().toLowerCase();
    if (!product) {
      // Deleted since the order was placed: a line the order already had stays as it was (no more pieces)
      const old = oldLines.find((i) => sameText(i.size, item.size) && sameText(i.color, item.color));
      if (old && quantity <= old.quantity) {
        items.push({ productId: old.productId, name: old.name, size: old.size, color: old.color, quantity, unitPrice: old.unitPrice });
        continue;
      }
      return { ok: false, reason: "একটা প্রোডাক্ট খুঁজে পাচ্ছি না" };
    }
    if (quantity > maxQuantity(shop)) return { ok: false, reason: bulkReason(product.name, maxQuantity(shop)), bulk: true };
    // A size or color the shop removed since still stands for a line the order already had
    let size = pick(item.size, product.sizes);
    const oldSize = oldLines.find((i) => sameText(i.size, item.size));
    if (size === false && oldSize) size = oldSize.size || undefined;
    if (size === false) return { ok: false, reason: `${product.name} এর সাইজ বলুন (${product.sizes.join(", ")})` };
    let color = pick(item.color, product.colors);
    const oldColor = oldLines.find((i) => sameText(i.color, item.color));
    if (color === false && oldColor) color = oldColor.color || undefined;
    if (color === false) return { ok: false, reason: `${product.name} এর কালার বলুন (${product.colors.join(", ")})` };
    // The order being changed holds some stock already: it counts as available for it
    const variants = Boolean(product.variantStock?.length);
    const freed = freedItems
      .filter((i) => String(i.productId) === String(product._id))
      .filter((i) => !variants || ((i.size || "") === (size || "") && (i.color || "") === (color || "")))
      .reduce((sum, i) => sum + i.quantity, 0);
    if (stockFor(product, size, color) + freed < quantity) {
      const which = variants ? ` (${[size, color].filter(Boolean).join(", ")})` : "";
      return { ok: false, reason: `${product.name}${which} এই পরিমাণে স্টকে নেই` };
    }
    // A line the order already had keeps its price: changing the address must not re-price the order
    const kept = freedItems.find(
      (i) => String(i.productId) === String(product._id) && (i.size || undefined) === size && (i.color || undefined) === color
    );
    items.push({ productId: product._id, name: product.name, size, color, quantity, unitPrice: kept ? kept.unitPrice : Math.round(product.price) });
  }
  if (!items.length) return { ok: false, reason: "অর্ডারে কোনো প্রোডাক্ট নেই" };
  // The per-item limit counts all lines of one product together ("5 M + 5 M + 5 L" is 15 pieces)
  const perProduct = new Map<string, { name: string; quantity: number }>();
  for (const i of items) {
    const key = String(i.productId);
    const sum = perProduct.get(key) ?? { name: i.name, quantity: 0 };
    sum.quantity += i.quantity;
    perProduct.set(key, sum);
  }
  for (const { name, quantity } of perProduct.values()) {
    if (quantity > maxQuantity(shop)) return { ok: false, reason: bulkReason(name, maxQuantity(shop)), bulk: true };
  }

  const subtotal = items.reduce((sum, i) => sum + i.unitPrice * i.quantity, 0);
  // Never guess the area: a wrong guess charges the wrong delivery fee. A change to a placed
  // order keeps its area when the AI isn't sure.
  const deliveryArea =
    input.deliveryArea === "outside_dhaka" || input.deliveryArea === "inside_dhaka" ? input.deliveryArea : editing?.deliveryArea;
  if (!deliveryArea) return { ok: false, reason: AREA_QUESTION };
  const deliveryCharge =
    editing && editing.deliveryArea === deliveryArea
      ? editing.deliveryCharge
      : deliveryArea === "outside_dhaka"
        ? Math.round(shop.deliveryChargeOutsideDhaka)
        : Math.round(shop.deliveryChargeInsideDhaka);
  return {
    ok: true,
    order: {
      customerName,
      phone,
      address: input.address.trim(),
      deliveryArea,
      note: (input.note || "").trim(),
      items,
      subtotal,
      deliveryCharge,
      total: subtotal + deliveryCharge,
    },
  };
}

export async function createOrderFromAi(
  shop: IPagebotShop,
  input: AiOrder,
  opts: { conversationId?: mongoose.Types.ObjectId; source: "messenger" | "playground" }
): Promise<OrderOutcome> {
  const checked = await checkOrder(shop, input);
  if (!checked.ok) return checked;
  const { items } = checked.order;

  // The same order (same items, for the same person and address) from the same conversation in the
  // last 10 minutes: the AI repeated itself. The same dress for a sister at another address is a new order.
  // A confirmed 📋 review (it has a reviewId, claimed once) is always a new order: the customer saw it
  // and said yes, so "one more, same address" is a real second order.
  if (opts.conversationId && !input.reviewId) {
    const recent = await PagebotOrder.findOne({
      shopId: shop._id,
      conversationId: opts.conversationId,
      status: { $nin: FINAL_ORDER_STATUSES }, // a customer who cancelled and orders again gets a new order
      createdAt: { $gte: new Date(Date.now() - 10 * 60 * 1000) },
    }).sort({ createdAt: -1 });
    const key = (o: Pick<CheckedOrder, "items" | "customerName" | "phone" | "address" | "deliveryArea">) =>
      [
        o.items.map((i) => `${i.productId}:${i.size}:${i.color}:${i.quantity}`).sort().join("|"),
        plain(o.customerName),
        o.phone,
        plain(o.address),
        o.deliveryArea,
      ].join("#");
    if (recent && key(recent) === key(checked.order)) return { ok: true, order: recent };
  }

  // Reserve stock through a move (G21): a crash at any point is settled later, never loses stock
  const orderId = new mongoose.Types.ObjectId();
  const move = await openMove(
    shop._id,
    orderId,
    items.map((i) => ({ productId: i.productId, size: i.size, color: i.color, change: -i.quantity }))
  );
  const taken = await takeAll(move);
  if (!taken.ok) return { ok: false, reason: `${items[taken.line].name} এই পরিমাণে স্টকে নেই` };

  try {
    for (let attempt = 0; attempt < 5; attempt++) {
      try {
        const order = await PagebotOrder.create({
          _id: orderId,
          shopId: shop._id,
          conversationId: opts.conversationId,
          code: newCode(),
          source: opts.source,
          ...checked.order,
          stockMoves: [move._id],
        });
        await finishMove(move);
        return { ok: true, order };
      } catch (error: any) {
        // Order code collision: try another one. Anything else ends it.
        if (error?.code !== 11000 || /_id_/.test(String(error?.message))) throw error;
      }
    }
    throw new Error("Could not allocate an order code");
  } catch (error) {
    // The save may have worked even though it reported an error: settle by what is in the database
    await settleMove(move);
    throw error;
  }
}

export type EditOutcome =
  | { ok: true; order: IPagebotOrder }
  | { ok: false; reason: string; notPending?: boolean };

/**
 * Changes a pending order to what the customer reviewed. Stock moves only by the difference
 * (e.g. M → L gives one M back and takes one L). The status check and the change are one database
 * step, so if the shop confirmed the order in the meantime nothing changes and the stock is put back.
 */
export async function applyOrderEdit(
  shop: IPagebotShop,
  current: IPagebotOrder,
  input: AiOrder
): Promise<EditOutcome> {
  const checked = await checkOrder(shop, input, current);
  if (!checked.ok) return checked;

  // Net stock change per stock counter: positive = we need more, negative = we give some back. A
  // product with stock per size/color has one counter per size/color; any other product has one for
  // all its sizes. So swapping M for L there nets to nothing: before, it tried to take an L first and
  // failed on the last piece, though the customer's own M was about to come back (G6).
  const ids = [...new Set([...checked.order.items, ...current.items].map((i) => String(i.productId)))];
  const perVariant = new Set(
    (await PagebotProduct.find({ _id: { $in: ids }, shopId: shop._id, "variantStock.0": { $exists: true } }).select("_id")).map((p) =>
      String(p._id)
    )
  );
  const need = new Map<string, StockLine & { name: string }>();
  const add = (i: IPagebotOrderItem, sign: number) => {
    const key = perVariant.has(String(i.productId)) ? lineKey(i) : String(i.productId);
    const line = need.get(key) ?? { productId: i.productId, size: i.size, color: i.color, quantity: 0, name: i.name };
    line.quantity += sign * i.quantity;
    need.set(key, line);
  };
  for (const i of checked.order.items) add(i, 1);
  for (const i of current.items) add(i, -1);

  const move = await openMove(
    shop._id,
    current._id,
    [...need.values()].map((l) => ({ productId: l.productId, size: l.size, color: l.color, change: -l.quantity }))
  );
  const taken = await takeAll(move);
  if (!taken.ok) {
    const short = [...need.values()].find((l) => String(l.productId) === String(move.lines[taken.line].productId));
    return { ok: false, reason: `${short?.name ?? "একটা প্রোডাক্ট"} এই পরিমাণে স্টকে নেই` };
  }

  let order: IPagebotOrder | null;
  try {
    order = await PagebotOrder.findOneAndUpdate(
      { _id: current._id, shopId: shop._id, status: "pending" },
      { ...checked.order, customerEditedAt: new Date(), $push: { stockMoves: move._id } },
      { new: true }
    );
  } catch (error) {
    await settleMove(move);
    throw error;
  }
  if (!order) {
    await undoMove(move);
    return { ok: false, reason: "অর্ডারটি এর মধ্যে শপ থেকে প্রসেস করা শুরু হয়েছে", notPending: true };
  }
  await finishMove(move);
  return { ok: true, order };
}

/**
 * Cancels an order and puts its stock back. The status check and the change are one database
 * step, so two cancels at the same moment can't return the stock twice.
 * A customer may only cancel a pending order (the shop has not started on it); the owner may cancel
 * one that is pending or confirmed. A shipped or delivered order has left the shop, so putting its
 * stock back would be wrong: it is marked returned when it comes back. Returns null when not cancellable.
 */
/** Statuses the owner may cancel from. */
export const OWNER_CANCELLABLE: string[] = ["pending", "confirmed"];

export async function cancelOrder(
  shopId: mongoose.Types.ObjectId,
  orderId: mongoose.Types.ObjectId | string,
  by: "owner" | "customer"
): Promise<IPagebotOrder | null> {
  const allowed = by === "customer" ? ["pending"] : OWNER_CANCELLABLE;
  return closeOrder(shopId, orderId, allowed, { status: "cancelled", cancelledBy: by });
}

/**
 * Moves an order to cancelled or returned and gives its stock back, crash-safe (G21). The status
 * change commits to the stock move in the same step. The order's items are read first; if the
 * order changed in between (the customer edited it), it reads them again.
 */
async function closeOrder(
  shopId: mongoose.Types.ObjectId,
  orderId: mongoose.Types.ObjectId | string,
  from: string[],
  set: { status: "cancelled" | "returned"; cancelledBy?: "owner" | "customer" }
): Promise<IPagebotOrder | null> {
  for (let attempt = 0; attempt < 3; attempt++) {
    const before = await PagebotOrder.findOne({ _id: orderId, shopId, status: { $in: from } });
    if (!before) return null;
    const move = await openMove(
      shopId,
      before._id,
      before.items.map((i) => ({ productId: i.productId, size: i.size, color: i.color, change: i.quantity }))
    );
    let order: IPagebotOrder | null;
    try {
      order = await PagebotOrder.findOneAndUpdate(
        { _id: before._id, shopId, status: { $in: from }, updatedAt: before.updatedAt },
        { ...set, $push: { stockMoves: move._id } },
        { new: true }
      );
    } catch (error) {
      await settleMove(move);
      throw error;
    }
    if (order) {
      await finishMove(move);
      return order;
    }
    await undoMove(move); // nothing was given back yet: this only closes the move
  }
  return null;
}

/**
 * The owner marks a shipped (or delivered) order as returned: the customer refused it or sent it
 * back. One database step, like cancelling, and the stock goes back. Returns null if not allowed.
 */
export async function returnOrder(
  shopId: mongoose.Types.ObjectId,
  orderId: mongoose.Types.ObjectId | string
): Promise<IPagebotOrder | null> {
  return closeOrder(shopId, orderId, ["shipped", "delivered"], { status: "returned" });
}

/** This shop's other orders from the same phone number (test orders only count against test orders). */
export type PhoneHistory = { orders: number; delivered: number; cancelled: number; returned: number };

/**
 * Adds `phoneHistory` to each order: what the shop's OTHER orders with the same phone number did.
 * Many returned or cancelled orders from one number is the usual sign of fake orders; a new
 * number has { orders: 0 }. The owner decides what to do; the bot never acts on it.
 */
export async function withPhoneHistory(shopId: mongoose.Types.ObjectId, orders: IPagebotOrder[]) {
  const phones = [...new Set(orders.map((o) => o.phone).filter(Boolean))];
  const groups: { _id: { phone: string; source: string; status: string }; n: number }[] = phones.length
    ? await PagebotOrder.aggregate([
        { $match: { shopId, phone: { $in: phones } } },
        { $group: { _id: { phone: "$phone", source: "$source", status: "$status" }, n: { $sum: 1 } } },
      ])
    : [];
  const count = (phone: string, source: string, status?: string) =>
    groups
      .filter((g) => g._id.phone === phone && g._id.source === source && (!status || g._id.status === status))
      .reduce((sum, g) => sum + g.n, 0);
  return orders.map((o) => {
    const self = (status: string) => (o.status === status ? 1 : 0);
    const phoneHistory: PhoneHistory = {
      orders: count(o.phone, o.source) - 1,
      delivered: count(o.phone, o.source, "delivered") - self("delivered"),
      cancelled: count(o.phone, o.source, "cancelled") - self("cancelled"),
      returned: count(o.phone, o.source, "returned") - self("returned"),
    };
    return { ...o.toObject(), phoneHistory };
  });
}

function itemLines(items: IPagebotOrderItem[]): string[] {
  return items.map((i) => {
    const variant = [i.size, i.color].filter(Boolean).join(", ");
    return `• ${i.name}${variant ? ` (${variant})` : ""} × ${i.quantity} = ৳${i.unitPrice * i.quantity}`;
  });
}

/**
 * Shown before the order is placed (or, with editingCode, before a placed order is changed).
 * The AI is told this message starts with 📋.
 */
export function reviewMessage(order: CheckedOrder, editingCode?: string, previousTotal?: number): string {
  return [
    editingCode ? `📋 অর্ডার নং ${editingCode} বদলে এরকম হবে, একবার মিলিয়ে নিন:` : "📋 অর্ডারের তথ্যগুলো একবার মিলিয়ে নিন:",
    ...(previousTotal !== undefined
      ? [`⚠️ আগের রিভিউয়ের পর দাম বা ডেলিভারি চার্জ বদলেছে: মোট ছিল ৳${previousTotal}, এখন ৳${order.total}।`]
      : []),
    `নাম: ${order.customerName}`,
    `ফোন: ${order.phone}`,
    `ঠিকানা: ${order.address}`,
    `এলাকা: ${order.deliveryArea === "outside_dhaka" ? "ঢাকার বাইরে" : "ঢাকার ভিতরে"}`,
    ...(order.note ? [`নোট: ${order.note}`] : []),
    "",
    ...itemLines(order.items),
    `ডেলিভারি চার্জ: ৳${order.deliveryCharge}`,
    `মোট: ৳${order.total}`,
    "",
    "সব ঠিক থাকলে \"কনফার্ম\" লিখুন। কিছু বদলাতে চাইলে জানান।",
  ].join("\n");
}

export function orderSummary(order: IPagebotOrder): string {
  return [
    `📝 আপনার অর্ডারটি নেওয়া হয়েছে। অর্ডার নং: ${order.code}`,
    ...itemLines(order.items),
    `ডেলিভারি চার্জ: ৳${order.deliveryCharge}`,
    `মোট: ৳${order.total}`,
    `শপ থেকে অর্ডারটি চেক করে কনফার্ম করা হবে। ফোন: ${order.phone}`,
  ].join("\n");
}

export function editedMessage(order: IPagebotOrder): string {
  return [
    `✏️ অর্ডার নং ${order.code} আপডেট করা হয়েছে।`,
    `নাম: ${order.customerName}, ফোন: ${order.phone}`,
    `ঠিকানা: ${order.address}`,
    ...itemLines(order.items),
    `ডেলিভারি চার্জ: ৳${order.deliveryCharge}`,
    `মোট: ৳${order.total}`,
  ].join("\n");
}

/** Asks the customer to confirm cancelling a placed order. The AI is told this message starts with ❌. */
export function cancelQuestion(order: IPagebotOrder): string {
  return [
    "❌ এই অর্ডারটি বাতিল করতে চান?",
    `অর্ডার নং: ${order.code}`,
    ...itemLines(order.items),
    `মোট: ৳${order.total}`,
    "",
    "বাতিল করতে \"হ্যাঁ\" লিখুন।",
  ].join("\n");
}

export function cancelledMessage(order: IPagebotOrder): string {
  return `✅ অর্ডার নং ${order.code} বাতিল করা হয়েছে।`;
}
