import mongoose from "mongoose";
import { PagebotProduct } from "../../models/pagebotProductModel";
import { IPagebotOrderItem } from "../../models/pagebotOrderModel";
import { AiOrder, ChatTurn } from "./aiResponder";

// The AI is told never to choose a color or size for the customer, but it sometimes does (in a test
// it put "Navy Blue" on an order where the customer never named a color). Before an order review is
// shown, code checks that the customer's own messages name the chosen color and size.

/** Ways customers write each color word: English, Banglish and Bangla. */
const COLOR_WORDS: Record<string, string[]> = {
  red: ["red", "lal", "laal", "লাল", "রেড"],
  blue: ["blue", "nil", "neel", "nila", "নীল", "নীলা", "ব্লু"],
  navy: ["navy", "নেভি"],
  sky: ["sky", "akashi", "আকাশি", "স্কাই"],
  black: ["black", "kalo", "kala", "কালো", "ব্ল্যাক", "ব্লাক"],
  white: ["white", "sada", "shada", "সাদা", "হোয়াইট"],
  green: ["green", "sobuj", "sabuj", "সবুজ", "গ্রিন"],
  yellow: ["yellow", "holud", "হলুদ", "ইয়েলো"],
  pink: ["pink", "golapi", "গোলাপি", "পিংক", "পিঙ্ক"],
  maroon: ["maroon", "merun", "mehron", "মেরুন"],
  purple: ["purple", "beguni", "বেগুনি", "পার্পল"],
  orange: ["orange", "komola", "কমলা"],
  grey: ["grey", "gray", "ash", "chai", "ছাই", "অ্যাশ", "এশ", "গ্রে"],
  gray: ["grey", "gray", "ash", "chai", "ছাই", "অ্যাশ", "এশ", "গ্রে"],
  ash: ["grey", "gray", "ash", "chai", "ছাই", "অ্যাশ", "এশ", "গ্রে"],
  brown: ["brown", "khoyeri", "খয়েরি", "ব্রাউন"],
  cream: ["cream", "krim", "ক্রিম"],
  golden: ["golden", "gold", "sonali", "সোনালি", "গোল্ডেন"],
  gold: ["golden", "gold", "sonali", "সোনালি", "গোল্ডেন"],
  silver: ["silver", "rupali", "রুপালি", "সিলভার"],
  olive: ["olive", "জলপাই", "অলিভ"],
  peach: ["peach", "পিচ"],
  beige: ["beige", "বেইজ"],
  magenta: ["magenta", "ম্যাজেন্টা"],
  mint: ["mint", "মিন্ট"],
  violet: ["violet", "ভায়োলেট"],
};

/** Ways customers write sizes. */
const SIZE_WORDS: Record<string, string[]> = {
  xs: ["xs", "এক্সএস"],
  s: ["s", "small", "স্মল", "এস"],
  m: ["m", "medium", "মিডিয়াম", "এম"],
  l: ["l", "large", "লার্জ", "এল"],
  xl: ["xl", "এক্সএল", "এক্স এল"],
  xxl: ["xxl", "2xl", "এক্সএক্সএল", "ডাবল এক্সএল"],
  xxxl: ["xxxl", "3xl"],
};

const BN_DIGITS = "০১২৩৪৫৬৭৮৯";
const normalize = (text: string) =>
  text.toLowerCase().replace(/[০-৯]/g, (d) => String(BN_DIGITS.indexOf(d)));

/** True if `term` appears in `text` as a whole word (Latin/digits) or as a substring (Bangla script). */
function mentions(text: string, term: string): boolean {
  const t = term.toLowerCase();
  if (/[ঀ-৿]/.test(t)) return text.includes(t);
  const escaped = t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(^|[^a-z0-9])${escaped}([^a-z0-9]|$)`).test(text);
}

/** Did the customer write this color (any of its words, in any of the ways above)? */
export function customerNamedColor(color: string, texts: string[]): boolean {
  const words = color.toLowerCase().split(/[^a-zঀ-৿]+/).filter(Boolean);
  const checkable = words.filter((w) => COLOR_WORDS[w] || w.length >= 3);
  if (!checkable.length) return true; // nothing we could look for: trust the AI
  const all = texts.map(normalize);
  return checkable.some((w) => (COLOR_WORDS[w] || [w]).some((term) => all.some((t) => mentions(t, term))));
}

/** Did the customer write this size? */
export function customerNamedSize(size: string, texts: string[]): boolean {
  const key = normalize(size).trim();
  const terms = SIZE_WORDS[key] || [key, ...key.split(/\s+/).filter((w) => w.length >= 2)];
  const all = texts.map(normalize);
  return terms.some((term) => all.some((t) => mentions(t, term)));
}

/**
 * The customer may have chosen without typing it: by a photo or video, a voice message, a shared
 * post, an ad or product link, or by replying to an earlier message. Then the AI is trusted.
 */
function choseWithoutTyping(history: ChatTurn[]): boolean {
  return history.some(
    (t) =>
      t.role === "customer" &&
      (Boolean(t.media?.length) ||
        Boolean(t.skippedMedia?.length) ||
        /\[(shared |came from the shop's ad|opened the chat from|replying to|earlier )/.test(t.text))
  );
}

/**
 * Returns the question to ask when an order draft has a color or size the customer never named
 * (e.g. "Embroidered Kurti এর কোন কালারটা নেবেন? (Red, Navy Blue)"), or null when it is fine.
 * Only products with more than one option are checked. When changing a placed order, `before` is
 * that order's items: only a color or size that changes is checked.
 */
export async function unchosenOption(
  shopId: mongoose.Types.ObjectId,
  draft: AiOrder,
  history: ChatTurn[],
  before: IPagebotOrderItem[] = []
): Promise<string | null> {
  if (choseWithoutTyping(history)) return null;
  const texts = history.filter((t) => t.role === "customer").map((t) => t.text);
  for (const item of draft.items || []) {
    if (!mongoose.isValidObjectId(item.productId)) continue; // checkOrder explains it
    const product = await PagebotProduct.findOne({ _id: item.productId, shopId }).select("name colors sizes");
    if (!product) continue;
    const old = before.find((i) => String(i.productId) === String(product._id));
    const same = (a?: string, b?: string) => (a || "").trim().toLowerCase() === (b || "").trim().toLowerCase();
    if (item.color && product.colors.length > 1 && !(old && same(old.color, item.color)) && !customerNamedColor(item.color, texts)) {
      return `${product.name} এর কোন কালারটা নেবেন? (${product.colors.join(", ")})`;
    }
    if (item.size && product.sizes.length > 1 && !(old && same(old.size, item.size)) && !customerNamedSize(item.size, texts)) {
      return `${product.name} এর কোন সাইজটা নেবেন? (${product.sizes.join(", ")})`;
    }
  }
  return null;
}
