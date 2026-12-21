import crypto from "crypto";
import mongoose from "mongoose";
import { IPagebotShop } from "../../models/pagebotShopModel";
import { PagebotProduct } from "../../models/pagebotProductModel";
import {
  IPagebotOrder,
  IPagebotOrderItem,
  PAGEBOT_ORDER_STATUSES,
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

/** True when two AI orders describe the same thing (ignoring case, spacing and phone format). */
export function sameOrder(a: AiOrder, b: AiOrder): boolean {
  const text = (v?: string) => (v || "").trim().replace(/\s+/g, " ").toLowerCase();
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
  input: AiOrder
): Promise<{ ok: true; order: CheckedOrder } | { ok: false; reason: string }> {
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
    const product = await PagebotProduct.findOne({ _id: item.productId, shopId: shop._id, active: true });
    if (!product) return { ok: false, reason: "একটা প্রোডাক্ট খুঁজে পাচ্ছি না" };
    const quantity = Math.max(1, Math.floor(Number(item.quantity) || 1));
    const size = pick(item.size, product.sizes);
    if (size === false) return { ok: false, reason: `${product.name} এর সাইজ বলুন (${product.sizes.join(", ")})` };
    const color = pick(item.color, product.colors);
    if (color === false) return { ok: false, reason: `${product.name} এর কালার বলুন (${product.colors.join(", ")})` };
    if (product.stock < quantity) return { ok: false, reason: `${product.name} এই পরিমাণে স্টকে নেই` };
    items.push({ productId: product._id, name: product.name, size, color, quantity, unitPrice: product.price });
  }
  if (!items.length) return { ok: false, reason: "অর্ডারে কোনো প্রোডাক্ট নেই" };

  const subtotal = items.reduce((sum, i) => sum + i.unitPrice * i.quantity, 0);
  const deliveryArea = input.deliveryArea === "outside_dhaka" ? "outside_dhaka" : "inside_dhaka";
  const deliveryCharge =
    deliveryArea === "outside_dhaka" ? shop.deliveryChargeOutsideDhaka : shop.deliveryChargeInsideDhaka;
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

  // Same items from the same conversation in the last 10 minutes: the AI repeated itself
  if (opts.conversationId) {
    const recent = await PagebotOrder.findOne({
      shopId: shop._id,
      conversationId: opts.conversationId,
      status: { $ne: "cancelled" }, // a customer who cancelled and orders again gets a new order
      createdAt: { $gte: new Date(Date.now() - 10 * 60 * 1000) },
    }).sort({ createdAt: -1 });
    const key = (list: IPagebotOrderItem[]) =>
      list.map((i) => `${i.productId}:${i.size}:${i.color}:${i.quantity}`).sort().join("|");
    if (recent && key(recent.items) === key(items)) return { ok: true, order: recent };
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

export async function releaseStock(shopId: mongoose.Types.ObjectId, items: IPagebotOrderItem[]) {
  for (const item of items) {
    await PagebotProduct.updateOne({ _id: item.productId, shopId }, { $inc: { stock: item.quantity } });
  }
}

/**
 * Cancels an order and puts its stock back. The status check and the change are one database
 * step, so two cancels at the same moment can't return the stock twice.
 * A customer may only cancel a pending order (the shop has not started on it); the owner may
 * cancel any order that is not cancelled yet. Returns null when the order was not cancellable.
 */
export async function cancelOrder(
  shopId: mongoose.Types.ObjectId,
  orderId: mongoose.Types.ObjectId | string,
  by: "owner" | "customer"
): Promise<IPagebotOrder | null> {
  const allowed = by === "customer" ? ["pending"] : PAGEBOT_ORDER_STATUSES.filter((s) => s !== "cancelled");
  const order = await PagebotOrder.findOneAndUpdate(
    { _id: orderId, shopId, status: { $in: allowed } },
    { status: "cancelled", cancelledBy: by },
    { new: true }
  );
  if (order) await releaseStock(shopId, order.items);
  return order;
}

function itemLines(items: IPagebotOrderItem[]): string[] {
  return items.map((i) => {
    const variant = [i.size, i.color].filter(Boolean).join(", ");
    return `• ${i.name}${variant ? ` (${variant})` : ""} × ${i.quantity} = ৳${i.unitPrice * i.quantity}`;
  });
}

/** Shown before the order is placed. The AI is told this message starts with 📋. */
export function reviewMessage(order: CheckedOrder): string {
  return [
    "📋 অর্ডারের তথ্যগুলো একবার মিলিয়ে নিন:",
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
