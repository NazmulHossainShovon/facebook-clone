import crypto from "crypto";
import mongoose from "mongoose";
import { IPagebotShop } from "../../models/pagebotShopModel";
import { PagebotProduct } from "../../models/pagebotProductModel";
import {
  IPagebotOrder,
  IPagebotOrderItem,
  FINAL_ORDER_STATUSES,
  PagebotOrder,
} from "../../models/pagebotOrderModel";
import { AiOrder } from "./aiResponder";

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

/** Accepts 01XXXXXXXXX, +8801XXXXXXXXX, 8801..., with spaces or dashes. Returns 01XXXXXXXXX. */
export function normalizeBdPhone(raw: string): string | null {
  const digits = (raw || "").replace(/[^\d]/g, "").replace(/^880/, "0").replace(/^88(?=01)/, "");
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

function pick(value: string | undefined, allowed: string[]): string | undefined | false {
  if (!allowed.length) return value || undefined;
  if (!value) return false;
  const match = allowed.find((a) => a.toLowerCase() === value.trim().toLowerCase());
  return match ?? false;
}

export type OrderOutcome = { ok: true; order: IPagebotOrder } | { ok: false; reason: string };

/** The most pieces of one item the bot takes in an order when the shop set no limit. */
export const DEFAULT_MAX_QUANTITY = 10;
export const maxQuantity = (shop: IPagebotShop) =>
  shop.maxQuantityPerItem && shop.maxQuantityPerItem > 0 ? shop.maxQuantityPerItem : DEFAULT_MAX_QUANTITY;
/** Said when a customer asks for more pieces than the shop's limit: the shop handles bulk orders. */
export const bulkReason = (name: string, max: number) =>
  `${name} একসাথে ${max}টার বেশি নিতে চাইলে শপ থেকে আপনার সাথে কথা বলা হবে`;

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
    const alreadyOrdered = freedItems.some((i) => String(i.productId) === String(item.productId));
    const product = await PagebotProduct.findOne({
      _id: item.productId,
      shopId: shop._id,
      ...(alreadyOrdered ? {} : { active: true }),
    });
    if (!product) return { ok: false, reason: "একটা প্রোডাক্ট খুঁজে পাচ্ছি না" };
    const quantity = Math.max(1, Math.floor(Number(item.quantity) || 1));
    if (quantity > maxQuantity(shop)) return { ok: false, reason: bulkReason(product.name, maxQuantity(shop)), bulk: true };
    const size = pick(item.size, product.sizes);
    if (size === false) return { ok: false, reason: `${product.name} এর সাইজ বলুন (${product.sizes.join(", ")})` };
    const color = pick(item.color, product.colors);
    if (color === false) return { ok: false, reason: `${product.name} এর কালার বলুন (${product.colors.join(", ")})` };
    const freed = freedItems
      .filter((i) => String(i.productId) === String(product._id))
      .reduce((sum, i) => sum + i.quantity, 0);
    if (product.stock + freed < quantity) return { ok: false, reason: `${product.name} এই পরিমাণে স্টকে নেই` };
    // A line the order already had keeps its price: changing the address must not re-price the order
    const kept = freedItems.find(
      (i) => String(i.productId) === String(product._id) && (i.size || undefined) === size && (i.color || undefined) === color
    );
    items.push({ productId: product._id, name: product.name, size, color, quantity, unitPrice: kept ? kept.unitPrice : product.price });
  }
  if (!items.length) return { ok: false, reason: "অর্ডারে কোনো প্রোডাক্ট নেই" };

  const subtotal = items.reduce((sum, i) => sum + i.unitPrice * i.quantity, 0);
  const deliveryArea = input.deliveryArea === "outside_dhaka" ? "outside_dhaka" : "inside_dhaka";
  const deliveryCharge =
    editing && editing.deliveryArea === deliveryArea
      ? editing.deliveryCharge
      : deliveryArea === "outside_dhaka"
        ? shop.deliveryChargeOutsideDhaka
        : shop.deliveryChargeInsideDhaka;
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
  if (opts.conversationId) {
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

  // Reserve stock; undo on the first item that is short
  const reserved: IPagebotOrderItem[] = [];
  for (const item of items) {
    const updated = await PagebotProduct.findOneAndUpdate(
      { _id: item.productId, shopId: shop._id, stock: { $gte: item.quantity } },
      { $inc: { stock: -item.quantity } }
    );
    if (!updated) {
      await releaseStock(shop._id, reserved);
      return { ok: false, reason: `${item.name} এই পরিমাণে স্টকে নেই` };
    }
    reserved.push(item);
  }

  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      const order = await PagebotOrder.create({
        shopId: shop._id,
        conversationId: opts.conversationId,
        code: newCode(),
        source: opts.source,
        ...checked.order,
      });
      return { ok: true, order };
    } catch (error: any) {
      if (error?.code !== 11000) {
        await releaseStock(shop._id, reserved);
        throw error;
      }
      // Order code collision: try another one
    }
  }
  await releaseStock(shop._id, reserved);
  throw new Error("Could not allocate an order code");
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

  // Net stock change per product: positive = we need more, negative = we give some back
  const need = new Map<string, number>();
  for (const i of checked.order.items) need.set(String(i.productId), (need.get(String(i.productId)) ?? 0) + i.quantity);
  for (const i of current.items) need.set(String(i.productId), (need.get(String(i.productId)) ?? 0) - i.quantity);

  const taken: [string, number][] = [];
  const undo = async () => {
    for (const [id, qty] of taken) await PagebotProduct.updateOne({ _id: id, shopId: shop._id }, { $inc: { stock: qty } });
  };
  for (const [id, qty] of need) {
    if (qty <= 0) continue;
    const updated = await PagebotProduct.findOneAndUpdate(
      { _id: id, shopId: shop._id, stock: { $gte: qty } },
      { $inc: { stock: -qty } }
    );
    if (!updated) {
      await undo();
      const name = checked.order.items.find((i) => String(i.productId) === id)?.name ?? "একটা প্রোডাক্ট";
      return { ok: false, reason: `${name} এই পরিমাণে স্টকে নেই` };
    }
    taken.push([id, qty]);
  }

  const order = await PagebotOrder.findOneAndUpdate(
    { _id: current._id, shopId: shop._id, status: "pending" },
    { ...checked.order, customerEditedAt: new Date() },
    { new: true }
  );
  if (!order) {
    await undo();
    return { ok: false, reason: "অর্ডারটি এর মধ্যে শপ থেকে প্রসেস করা শুরু হয়েছে", notPending: true };
  }
  for (const [id, qty] of need) {
    if (qty < 0) await PagebotProduct.updateOne({ _id: id, shopId: shop._id }, { $inc: { stock: -qty } });
  }
  return { ok: true, order };
}

export async function releaseStock(shopId: mongoose.Types.ObjectId, items: IPagebotOrderItem[]) {
  for (const item of items) {
    await PagebotProduct.updateOne({ _id: item.productId, shopId }, { $inc: { stock: item.quantity } });
  }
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
  const order = await PagebotOrder.findOneAndUpdate(
    { _id: orderId, shopId, status: { $in: allowed } },
    { status: "cancelled", cancelledBy: by },
    { new: true }
  );
  if (order) await releaseStock(shopId, order.items);
  return order;
}

/**
 * The owner marks a shipped (or delivered) order as returned: the customer refused it or sent it
 * back. One database step, like cancelling, and the stock goes back. Returns null if not allowed.
 */
export async function returnOrder(
  shopId: mongoose.Types.ObjectId,
  orderId: mongoose.Types.ObjectId | string
): Promise<IPagebotOrder | null> {
  const order = await PagebotOrder.findOneAndUpdate(
    { _id: orderId, shopId, status: { $in: ["shipped", "delivered"] } },
    { status: "returned" },
    { new: true }
  );
  if (order) await releaseStock(shopId, order.items);
  return order;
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
