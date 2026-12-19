import crypto from "crypto";
import mongoose from "mongoose";
import { IPagebotShop } from "../../models/pagebotShopModel";
import { PagebotProduct } from "../../models/pagebotProductModel";
import { IPagebotOrder, IPagebotOrderItem, PagebotOrder } from "../../models/pagebotOrderModel";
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

function pick(value: string | undefined, allowed: string[]): string | undefined | false {
  if (!allowed.length) return value || undefined;
  if (!value) return false;
  const match = allowed.find((a) => a.toLowerCase() === value.trim().toLowerCase());
  return match ?? false;
}

export type OrderOutcome = { ok: true; order: IPagebotOrder } | { ok: false; reason: string };

export async function createOrderFromAi(
  shop: IPagebotShop,
  input: AiOrder,
  opts: { conversationId?: mongoose.Types.ObjectId; source: "messenger" | "playground" }
): Promise<OrderOutcome> {
  const phone = normalizeBdPhone(input.phone);
  if (!phone) return { ok: false, reason: "the phone number doesn't look like a valid Bangladeshi mobile number" };
  if (!input.address || input.address.trim().length < 8) {
    return { ok: false, reason: "I need the full delivery address" };
  }

  const items: IPagebotOrderItem[] = [];
  for (const item of input.items) {
    if (!mongoose.isValidObjectId(item.productId)) {
      return { ok: false, reason: "I couldn't find one of the products" };
    }
    const product = await PagebotProduct.findOne({ _id: item.productId, shopId: shop._id, active: true });
    if (!product) return { ok: false, reason: "I couldn't find one of the products" };
    const quantity = Math.max(1, Math.floor(Number(item.quantity) || 1));
    const size = pick(item.size, product.sizes);
    if (size === false) return { ok: false, reason: `please choose a size for ${product.name} (${product.sizes.join(", ")})` };
    const color = pick(item.color, product.colors);
    if (color === false) return { ok: false, reason: `please choose a color for ${product.name} (${product.colors.join(", ")})` };
    items.push({ productId: product._id, name: product.name, size, color, quantity, unitPrice: product.price });
  }
  if (!items.length) return { ok: false, reason: "the order has no products" };

  // Same items from the same conversation in the last 10 minutes: the AI repeated itself
  if (opts.conversationId) {
    const recent = await PagebotOrder.findOne({
      shopId: shop._id,
      conversationId: opts.conversationId,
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
      return { ok: false, reason: `sorry, ${item.name} is out of stock for that quantity` };
    }
    reserved.push(item);
  }

  const subtotal = items.reduce((sum, i) => sum + i.unitPrice * i.quantity, 0);
  const deliveryCharge =
    input.deliveryArea === "outside_dhaka" ? shop.deliveryChargeOutsideDhaka : shop.deliveryChargeInsideDhaka;

  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      const order = await PagebotOrder.create({
        shopId: shop._id,
        conversationId: opts.conversationId,
        code: newCode(),
        source: opts.source,
        customerName: (input.customerName || "").trim(),
        phone,
        address: input.address.trim(),
        deliveryArea: input.deliveryArea === "outside_dhaka" ? "outside_dhaka" : "inside_dhaka",
        items,
        subtotal,
        deliveryCharge,
        total: subtotal + deliveryCharge,
        note: (input.note || "").trim(),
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

export function orderSummary(order: IPagebotOrder): string {
  const lines = order.items.map((i) => {
    const variant = [i.size, i.color].filter(Boolean).join(", ");
    return `• ${i.name}${variant ? ` (${variant})` : ""} × ${i.quantity} = ৳${i.unitPrice * i.quantity}`;
  });
  return [
    `✅ Order confirmed! Order no: ${order.code}`,
    ...lines,
    `Delivery: ৳${order.deliveryCharge}`,
    `Total: ৳${order.total}`,
    `We'll call ${order.phone} before delivery.`,
  ].join("\n");
}
