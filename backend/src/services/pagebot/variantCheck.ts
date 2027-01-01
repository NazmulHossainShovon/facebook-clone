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
  // Not "chai": in Banglish that is mostly "want" ("ekta kurti chai"), which would count as choosing grey
  grey: ["grey", "gray", "ash", "chhai", "ছাই", "অ্যাশ", "এশ", "গ্রে"],
  gray: ["grey", "gray", "ash", "chhai", "ছাই", "অ্যাশ", "এশ", "গ্রে"],
  ash: ["grey", "gray", "ash", "chhai", "ছাই", "অ্যাশ", "এশ", "গ্রে"],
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
  text.normalize("NFC").toLowerCase().replace(/[০-৯]/g, (d) => String(BN_DIGITS.indexOf(d)));

/** Letters that continue a word: an apostrophe too, so "I'm" / "it's" don't count as sizes M / S. */
const WORD_CHAR = "a-z0-9ঀ-৿'’";
/** Endings customers add to a color or size: "লালটা", "এলটাই", "নীলের", "kalota", "xlti". */
const BN_ENDINGS = "(টা|টি|টাই|টিই|টার|টির|ই|ের|এর|র|ও)?";
const LATIN_ENDINGS = "(ta|ti|tai|tar|er)?";

/**
 * True if `term` appears in `text` as a word of its own, optionally with one of the common endings
 * above. So "এল" (L) is found in "এলটা" but not in "এলাকা" (area), and "লাল" (red) not in "লালবাগ".
 */
function mentions(text: string, term: string): boolean {
  const t = term.normalize("NFC").toLowerCase();
  const escaped = t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const endings = /[ঀ-৿]/.test(t) ? BN_ENDINGS : LATIN_ENDINGS;
  return new RegExp(`(^|[^${WORD_CHAR}])${escaped}${endings}(?=[^${WORD_CHAR}]|$)`, "u").test(text);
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

/** How far back (chat turns) a photo, voice note, shared post, ad or reply still explains a choice. */
const CHOICE_WINDOW = 8;

/**
 * The customer may have chosen without typing it: by a photo or video, a voice message, a shared
 * post, an ad or product link, or by replying to an earlier message. Then the AI is trusted, but only
 * if that happened in the last few turns: an old photo must not switch the check off for the whole chat.
 */
function choseWithoutTyping(history: ChatTurn[]): boolean {
  return history.slice(-CHOICE_WINDOW).some(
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

/**
 * The AI sometimes leaves out a color or size the customer already typed (an eval: "block print
 * kurti XL red 1 ta ar jersey hijab beige 1 ta", then the address, gave an order with no colors, so
 * the bot asked for them again and the order got stuck). A blank color or size is filled in when
 * the customer's recent messages name exactly one of that product's options; none or several still
 * leave it blank, so the customer is asked. The 📋 review shows what was filled in before they confirm.
 */
export async function withNamedOptions(shopId: mongoose.Types.ObjectId, draft: AiOrder, history: ChatTurn[]): Promise<AiOrder> {
  const texts = history
    .slice(-CHOICE_WINDOW)
    .filter((t) => t.role === "customer")
    .map((t) => t.text);
  if (!texts.length || !draft.items?.length) return draft;
  const items = [];
  for (const item of draft.items) {
    const blank = (v?: string) => !v || !v.trim();
    if (!mongoose.isValidObjectId(item.productId) || (!blank(item.color) && !blank(item.size))) {
      items.push(item);
      continue;
    }
    const product = await PagebotProduct.findOne({ _id: item.productId, shopId }).select("colors sizes");
    if (!product) {
      items.push(item);
      continue;
    }
    const only = (options: string[], named: (o: string) => boolean) => {
      const hits = options.filter(named);
      return hits.length === 1 ? hits[0] : undefined;
    };
    const color = blank(item.color) && product.colors.length ? only(product.colors, (c) => customerNamedColor(c, texts)) : undefined;
    const size = blank(item.size) && product.sizes.length ? only(product.sizes, (z) => customerNamedSize(z, texts)) : undefined;
    items.push({ ...item, ...(color ? { color } : {}), ...(size ? { size } : {}) });
  }
  return { ...draft, items };
}
