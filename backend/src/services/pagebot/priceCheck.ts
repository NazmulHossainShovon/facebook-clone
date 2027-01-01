import { IPagebotShop } from "../../models/pagebotShopModel";
import { IPagebotProduct } from "../../models/pagebotProductModel";
import { IPagebotOrder } from "../../models/pagebotOrderModel";
import { englishDigits, maxQuantity } from "./orderService";

/*
 * Catches a made-up price or discount in the bot's reply (G17). Orders always take prices from the
 * database, but the reply text is the AI's own: "৳900" for a ৳1200 dress, or "আজ ২০% ছাড়" when the
 * shop never offered one, reaches the customer as a promise. An amount is fine when it is a real
 * price, a price times a quantity the shop allows, a delivery charge, those added up (two products,
 * plus delivery), an order's total, or a number that appears in the shop's own info or product
 * descriptions or was said in the chat already (the customer's own offer, an earlier 📋 review).
 */

export type PriceContext = {
  shop: IPagebotShop;
  products: IPagebotProduct[];
  placed: IPagebotOrder[];
  /** The chat so far (customer, bot and owner messages): numbers said there may be repeated. */
  historyTexts: string[];
};

// "৳1,200", "1200 টাকা", "1200tk", "Tk 1200", "BDT 1200"
const MONEY = /(?:৳|\b(?:tk|taka|bdt)\.?)\s*(\d[\d,]*(?:\.\d+)?)|(\d[\d,]*(?:\.\d+)?)\s*(?:৳|টাকা|\/-|(?:tk|taka|bdt)\b)/gi;
// "20%", "20 %", "20 পার্সেন্ট", "20 percent"
const PERCENT = /(\d+(?:\.\d+)?)\s*(?:%|পার্সেন্ট|শতাংশ|percent\b)/gi;
const DISCOUNT_WORD = /ছাড়|ছাড|ডিসকাউন্ট|discount|\boff\b|অফার|offer/i;

const toNumber = (text: string) => Number(text.replace(/,/g, ""));

/** Every number written in these texts (Bangla digits read as English). */
function numbersIn(texts: string[]): Set<number> {
  const found = new Set<number>();
  for (const text of texts) {
    for (const m of englishDigits(text || "").matchAll(/\d[\d,]*(?:\.\d+)?/g)) found.add(toNumber(m[0]));
  }
  return found;
}

/** The amounts in the reply that are not prices of this shop, and percentages the shop never offered. */
export function wrongAmounts(reply: string, ctx: PriceContext): string[] {
  const text = englishDigits(reply || "");
  const money = [...text.matchAll(MONEY)].map((m) => ({ said: m[0].trim(), value: toNumber(m[1] ?? m[2]) }));
  const percents = [...text.matchAll(PERCENT)].map((m) => ({ said: m[0].trim(), value: Number(m[1]) }));
  if (!money.length && !percents.length) return [];

  const { shop, products, placed } = ctx;
  const sources = [shop.businessInfo, shop.deliveryTimeInfo, ...products.flatMap((p) => [p.name, p.description])];
  const stated = numbersIn([...sources, ...ctx.historyTexts]);

  const wrong: string[] = [];
  if (money.length) {
    const allowed = new Set<number>(stated);
    const charges = [0, shop.deliveryChargeInsideDhaka, shop.deliveryChargeOutsideDhaka];
    const most = maxQuantity(shop);
    const prices = [...new Set(products.map((p) => p.price))];
    const single: number[] = [];
    for (const price of prices) for (let k = 1; k <= most; k++) single.push(price * k);
    // One product (any quantity), or two different ones (one each), each with or without delivery
    const bases = new Set(single);
    for (let i = 0; i < prices.length; i++) for (let j = i + 1; j < prices.length; j++) bases.add(prices[i] + prices[j]);
    for (const base of bases) for (const charge of charges) allowed.add(base + charge);
    for (const charge of charges) allowed.add(charge);
    for (const o of placed) {
      [o.total, o.subtotal, o.deliveryCharge, ...o.items.flatMap((i) => [i.unitPrice, i.unitPrice * i.quantity])].forEach((n) => allowed.add(n));
    }
    for (const m of money) if (!allowed.has(m.value)) wrong.push(m.said);
  }
  // A percentage off must come from the shop (its info or a product description) or the chat
  for (const p of percents) if (!stated.has(p.value) && DISCOUNT_WORD.test(text)) wrong.push(p.said);
  return [...new Set(wrong)];
}

/** Told to the AI when it asks again: which amounts were wrong and where the right ones are. */
export const priceCorrection = (wrong: string[]) =>
  `CORRECTION: your last answer mentioned ${wrong.join(", ")}, which is not a price, total, delivery charge or discount of this shop. ` +
  "Write the answer again using only the prices and delivery charges listed above (a total is price × quantity, plus delivery). " +
  "Never offer a discount the shop info doesn't list. If you are not sure of an amount, don't write one.";
