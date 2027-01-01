import crypto from "crypto";
import mongoose from "mongoose";
import { IPagebotShop, PagebotShop } from "../../models/pagebotShopModel";
import { PagebotProduct } from "../../models/pagebotProductModel";
import { PagebotOrder, IPagebotOrder } from "../../models/pagebotOrderModel";
import { unchosenOption, withNamedOptions } from "./variantCheck";
import { PagebotWebhookEvent } from "../../models/pagebotWebhookEventModel";
import {
  IPagebotAttachment,
  IPagebotConversation,
  IPagebotMessage,
  PagebotConversation,
  PagebotMessage,
} from "../../models/pagebotConversationModel";
import { AiOrder, AiResult, ChatTurn, customerText, fetchMedia, generateReply, MAX_MEDIA_BYTES } from "./aiResponder";
import { queueMediaCopy, storedUrl } from "./mediaStore";
import { videoUrlToFrames, VIDEO_FRAMES_NOTE } from "./videoFrames";
import { priceCorrection, wrongAmounts } from "./priceCheck";
import {
  applyOrderEdit,
  AREA_QUESTION,
  cancelledMessage,
  cancelOrder,
  cancelQuestion,
  checkOrder,
  createOrderFromAi,
  editedMessage,
  orderSummary,
  reviewMessage,
  sameOrder,
  withReviewDetails,
} from "./orderService";
import { tryDecryptToken, UNREADABLE_TOKEN_MESSAGE } from "./tokenCrypto";
import { getCustomerName, getPostPicture, isDeadTokenError, sendText, sendTyping } from "./metaGraph";

/** The handoff reason when the bot twice wrote a price or discount the shop doesn't have (G17). */
export const WRONG_PRICE = "the bot wrote a price that isn't the shop's";
export const HANDOFF_FALLBACK = "ধন্যবাদ! আমাদের টিমের একজন শীঘ্রই আপনাকে রিপ্লাই দেবে।";
/** Sent (once) when the AI can't answer at all, e.g. the Gemini quota ran out. */
export const AI_DOWN_REPLY =
  "দুঃখিত, এই মুহূর্তে উত্তর দিতে একটু সমস্যা হচ্ছে। আমাদের টিমের একজন শীঘ্রই আপনাকে রিপ্লাই দেবে।";
/** Sent when the customer says "confirm" but no order review is waiting (the AI must not claim an order). */
/** Said before the summary when the customer confirms an order that was already placed. */
export const ALREADY_PLACED = "জি, আপনার অর্ডারটি আগেই নেওয়া হয়েছে, নতুন করে কিছু করতে হবে না।";
/** How long after placing an order a repeated "confirm" is taken to mean that order. */
const ALREADY_PLACED_MS = 24 * 60 * 60 * 1000;
export const NOTHING_TO_CONFIRM =
  "দুঃখিত, অর্ডারটা এখনো নেওয়া হয়নি। প্রোডাক্ট, সাইজ/কালার, আপনার নাম, ফোন নম্বর আর পুরো ঠিকানা আরেকবার লিখে দিন।";

const BANGLA_DIGITS = "০১২৩৪৫৬৭৮৯";
/** The shop writes numbers with English digits; the AI often slips into Bangla ones. */
export function toEnglishDigits(text: string): string {
  return text.replace(/[০-৯]/g, (d) => String(BANGLA_DIGITS.indexOf(d)));
}

/**
 * Some Bangla letters (য়, ড়, ঢ়) can be stored as one character or as two (য + ়). They look the
 * same, but a pattern written one way misses text written the other way. NFC turns both into
 * the same two-character form, so normalize text (and patterns) before matching.
 */
export function normalizeBangla(text: string): string {
  return text.normalize("NFC");
}

const CONFIRMED_CLAIM = new RegExp(
  normalizeBangla(String.raw`(কনফার্ম|নিশ্চিত)\s*(করা\s*)?(হয়েছে|হয়ে গেছে|হলো)|\bconfirmed\b`),
  "i"
);
/**
 * Removes sentences saying the order is confirmed: only the owner confirms, after checking.
 * Used on the turn an order is placed, where such a sentence is always false. Keeps the rest
 * (e.g. bKash payment instructions).
 */
export function dropConfirmedClaims(text: string): string {
  return dropSentences(text, CONFIRMED_CLAIM);
}

/** "The order is cancelled": only code cancels orders, so the AI must never say it. */
const CANCELLED_CLAIM = new RegExp(
  normalizeBangla(
    String.raw`(বাতিল|ক্যানসেল|ক্যান্সেল)\s*(করা\s*)?(হয়েছে|হয়ে গেছে|হলো|করে দিয়েছি|করে দেওয়া হয়েছে|করেছি)|\bcancell?ed\b`
  ),
  "i"
);
export function claimsCancelled(text: string): boolean {
  return CANCELLED_CLAIM.test(normalizeBangla(text));
}

/** "The order is placed / received": only code places orders. */
const PLACED_CLAIM = new RegExp(
  normalizeBangla(
    String.raw`অর্ডার\S*\s*(নেওয়া|নেয়া|গ্রহণ|প্লেস|রিসিভ)\s*(করা\s*)?(হয়েছে|হয়ে গেছে|হলো|করেছি)|\border\s+(has\s+been\s+|is\s+|was\s+)?(placed|received)\b`
  ),
  "i"
);
/** "The order is changed / updated": only code changes orders. */
const CHANGED_CLAIM = new RegExp(
  normalizeBangla(
    String.raw`(পরিবর্তন|আপডেট|চেঞ্জ)\s*(করা\s*)?(হয়েছে|হয়ে গেছে|হলো|করে দিয়েছি|করে দেওয়া হয়েছে|করেছি)|\b(changed|updated)\b`
  ),
  "i"
);

/**
 * The AI's text on an ordinary turn (no order placed or changed by code) must not claim one was.
 * While a review waits, any "placed / confirmed / changed" sentence is false: it is removed and the
 * customer is told to confirm. Otherwise "confirmed" is only true once the shop confirmed an order,
 * and "placed" only if this chat has an active order from the last day.
 */
export function withoutFalseClaims(reply: string, reviewWaiting: boolean, placed: IPagebotOrder[]): string[] {
  if (reviewWaiting) {
    let text = reply;
    for (const pattern of [CONFIRMED_CLAIM, PLACED_CLAIM, CHANGED_CLAIM]) text = dropSentences(text, pattern);
    if (text === normalizeBangla(reply).trim()) return reply ? [reply] : [];
    return text ? [text, NOT_PLACED_YET] : [NOT_PLACED_YET];
  }
  const active = placed.filter((o) => !["cancelled", "returned"].includes(o.status));
  const shopConfirmed = active.some((o) => o.status !== "pending");
  const recent = active.some((o) => Date.now() - o.createdAt.getTime() < ALREADY_PLACED_MS);
  let text = normalizeBangla(reply).trim();
  let fixed: string | null = null;
  let changed = false;
  if (!recent && PLACED_CLAIM.test(text)) {
    text = dropSentences(text, PLACED_CLAIM);
    fixed = NOTHING_TO_CONFIRM;
    changed = true;
  }
  if (!shopConfirmed && CONFIRMED_CLAIM.test(text)) {
    text = dropSentences(text, CONFIRMED_CLAIM);
    // With an order waiting, say where it stands. Without one, a leftover sentence such as
    // "once confirmed we ship" was just general talk: only an emptied reply needs a fixed one.
    if (!fixed && recent) fixed = NOT_CONFIRMED_YET;
    if (!fixed && !text) fixed = NOTHING_TO_CONFIRM;
    changed = true;
  }
  if (!changed) return reply ? [reply] : [];
  return [text, fixed].filter((m): m is string => Boolean(m));
}

function dropSentences(text: string, pattern: RegExp): string {
  return normalizeBangla(text)
    .split(/(?<=[।!?])\s*|(?<=\.)\s+/)
    .filter((sentence) => !pattern.test(sentence))
    .join(" ")
    .trim();
}

/**
 * Fixed replies to off-topic messages in a row: a nudge, a warning, then the bot stops for this
 * customer (no more AI calls) until the owner resumes it. Code, not the AI, so they can't be argued with.
 */
export const OFF_TOPIC_REPLIES = [
  "আমি শুধু এই শপের প্রোডাক্ট, দাম, অর্ডার আর ডেলিভারি নিয়ে সাহায্য করতে পারি 😊 কী জানতে চান?",
  "অনুগ্রহ করে কেনাকাটা নিয়েই প্রশ্ন করুন। আবার কেনাকাটার বাইরের প্রশ্ন করলে এই চ্যাটে বট আর উত্তর দেবে না।",
  "এই চ্যাটে বট বন্ধ করা হলো। দরকার হলে শপের টিম আপনার সাথে যোগাযোগ করবে।",
];
export const OFF_TOPIC_LIMIT = OFF_TOPIC_REPLIES.length;

/** Sent when the customer asks to cancel but has no order in this chat. */
export const NO_ORDER_TO_CANCEL =
  "এই চ্যাটে আপনার কোনো অর্ডার পাচ্ছি না। অন্য কোথাও অর্ডার করে থাকলে অর্ডার নং দিন, আমাদের টিম দেখে নেবে।";
/** Sent when the customer drops the order they were reviewing (nothing was placed yet). */
export const REVIEW_DROPPED = "ঠিক আছে, অর্ডারটি করা হয়নি। আর কিছু লাগলে জানাবেন।";
/** Sent when the customer says "cancel" while reviewing a change to a placed order. */
export const CHANGE_DROPPED = "ঠিক আছে, পরিবর্তনটি বাদ দেওয়া হলো।";
/** Added when the AI claimed an order was placed, confirmed or changed while its review still waits. */
export const NOT_PLACED_YET =
  "📋 অর্ডারটি এখনো করা হয়নি। উপরের তথ্য সব ঠিক থাকলে \"কনফার্ম\" লিখুন, কিছু বদলাতে চাইলে আবার লিখে দিন।";
/** Added when the AI claimed an order was confirmed while the shop has not confirmed it yet. */
export const NOT_CONFIRMED_YET = "আপনার অর্ডারটি নেওয়া হয়েছে, শপ থেকে চেক করে কনফার্ম করা হবে।";
const STATUS_BN: Record<string, string> = { confirmed: "কনফার্ম", shipped: "শিপ", delivered: "ডেলিভারি", returned: "ফেরত" };

export type TurnResult = {
  /** Messages to send to the customer, in order. */
  messages: string[];
  handoff: boolean;
  handoffReason?: string;
  order?: IPagebotOrder;
  /** The reviewed order to remember for the next turn (null = nothing pending). */
  pendingOrder: AiOrder | null;
  /** The order cancelled by the customer this turn, if any. */
  cancelledOrder?: IPagebotOrder;
  /** The placed order the customer changed this turn, if any. */
  editedOrder?: IPagebotOrder;
  /** Id of the order the bot just asked "cancel this?" about (null = none). Lasts one turn. */
  pendingCancel: string | null;
  /** Off-topic messages in a row after this turn (0 once the customer talks about shopping). */
  offTopicStrikes: number;
  /** The bot stops for this customer now: too many off-topic messages. */
  botStopped: boolean;
};

/**
 * One AI turn: ask the model, show a complete order for review, turn a confirmed one into a
 * real order, and decide what to send.
 * Used by both the Messenger webhook and the dashboard playground, so they behave the same.
 */
type TurnOptions = {
  conversationId?: mongoose.Types.ObjectId;
  source: "messenger" | "playground";
  pendingOrder?: AiOrder | null;
  pendingCancel?: string | null;
  orderIds?: string[];
  offTopicStrikes?: number;
};

/** A 📋 review older than this no longer counts: a later "ok" must not place an order from days ago. */
export const REVIEW_TTL_MS = 24 * 60 * 60 * 1000;
/** False for a review that expired. Reviews saved before reviewedAt existed still count. */
export function reviewStillValid(review: AiOrder | null | undefined): review is AiOrder {
  if (!review) return false;
  if (!review.reviewedAt) return true;
  const at = Date.parse(review.reviewedAt);
  return !Number.isFinite(at) || Date.now() - at < REVIEW_TTL_MS;
}
/** What is remembered after showing a review: the draft, the total shown, an id to claim it by, and when. */
const remembered = (draft: AiOrder, total: number): AiOrder => ({
  ...draft,
  reviewedTotal: total,
  reviewId: crypto.randomUUID(),
  reviewedAt: new Date().toISOString(),
});
/** Sent when the AI twice gave no answer at all: the shop takes over instead of leaving the customer in silence. */
export const NO_ANSWER_REASON = "the AI gave no answer";

/**
 * One bot turn. Around the actual work: an expired review is forgotten first; if the AI gave no
 * answer at all it is asked once more, then the chat goes to the shop; and a handoff drops the
 * review, because the owner may agree on something different with the customer.
 */
export async function runAiTurn(shop: IPagebotShop, history: ChatTurn[], opts: TurnOptions): Promise<TurnResult> {
  const fresh = { ...opts, pendingOrder: reviewStillValid(opts.pendingOrder) ? opts.pendingOrder : null };
  let result = await runAiTurnOnce(shop, history, fresh);
  if (!result.messages.length && !result.botStopped) result = await runAiTurnOnce(shop, history, fresh);
  if (!result.messages.length && !result.botStopped) {
    result.handoff = true;
    result.handoffReason = NO_ANSWER_REASON;
    result.messages.push(HANDOFF_FALLBACK);
  }
  if (result.handoff) result.pendingOrder = null;
  return result;
}

async function runAiTurnOnce(
  shop: IPagebotShop,
  history: ChatTurn[],
  opts: {
    conversationId?: mongoose.Types.ObjectId;
    source: "messenger" | "playground";
    /** The order shown for review in an earlier turn, if any. */
    pendingOrder?: AiOrder | null;
    /** The order the bot asked "cancel this?" about last turn, if any. */
    pendingCancel?: string | null;
    /** Playground only: the orders placed in this test chat (it has no conversation in the database). */
    orderIds?: string[];
    /** Off-topic messages in a row before this one. */
    offTopicStrikes?: number;
  }
): Promise<TurnResult> {
  const strikesBefore = opts.offTopicStrikes ?? 0;
  if (strikesBefore >= OFF_TOPIC_LIMIT) {
    // Already stopped (the playground keeps sending): no AI call at all
    return { messages: [], handoff: false, pendingOrder: opts.pendingOrder ?? null, pendingCancel: null, offTopicStrikes: strikesBefore, botStopped: true };
  }

  const products = await PagebotProduct.find({ shopId: shop._id, active: true }).sort({ name: 1 }).limit(300);
  // This customer's own orders: the only ones the bot may talk about or cancel
  const placed = await PagebotOrder.find(customerOrders(shop, opts)).sort({ createdAt: -1 }).limit(10);
  // Products the customer's pending orders hold but the catalog no longer lists (turned off since):
  // the AI needs their ids to change such an order (e.g. only the address)
  const listed = new Set(products.map((p) => String(p._id)));
  const heldIds = placed
    .slice(0, 5)
    .filter((o) => o.status === "pending")
    .flatMap((o) => o.items.map((i) => String(i.productId)))
    .filter((id) => !listed.has(id));
  const retired = heldIds.length
    ? await PagebotProduct.find({ _id: { $in: [...new Set(heldIds)] }, shopId: shop._id }).sort({ name: 1 })
    : [];

  const placedForAi = placed.slice(0, 5).map((o) => ({
    code: o.code,
    status: o.status,
    // Full details only for orders the customer may still change
    details:
      o.status === "pending"
        ? {
            customerName: o.customerName,
            phone: o.phone,
            address: o.address,
            deliveryArea: o.deliveryArea,
            note: o.note,
            items: o.items.map((i) => ({ productId: String(i.productId), size: i.size, color: i.color, quantity: i.quantity })),
          }
        : undefined,
  }));
  let ai = await generateReply(shop, products, history, placedForAi, retired);
  // A price or discount that isn't the shop's (G17): ask once more, telling the AI what was wrong.
  // Still wrong: nothing of that answer's text is sent, and the owner takes the chat.
  const priceContext = { shop, products: [...products, ...retired], placed, historyTexts: history.map((t) => t.text) };
  let wrong = wrongAmounts(ai.reply, priceContext);
  if (wrong.length) {
    ai = await generateReply(shop, products, history, placedForAi, retired, priceCorrection(wrong));
    wrong = wrongAmounts(ai.reply, priceContext);
    if (wrong.length) {
      ai.reply = "";
      // An order review, confirmation or cancel still goes ahead: its prices come from the database.
      // When the words were the whole answer, the owner answers instead.
      if (!ai.orderDraft && !ai.confirmsOrder && !ai.wantsCancel && !ai.confirmsCancel) {
        ai.handoff = true;
        ai.handoffReason = `${WRONG_PRICE}: ${wrong.join(", ")}`.slice(0, 200);
      }
    }
  }
  if (ai.orderDraft) {
    const code = cleanCode(ai.orderDraft.replacesOrder);
    ai.orderDraft = { ...ai.orderDraft, replacesOrder: code || undefined };
  }
  ai.reply = normalizeBangla(toEnglishDigits(ai.reply));
  const result: TurnResult = {
    messages: [],
    handoff: ai.handoff,
    handoffReason: ai.handoffReason,
    pendingOrder: opts.pendingOrder ?? null,
    pendingCancel: null,
    offTopicStrikes: 0,
    botStopped: false,
  };

  // Off-topic only counts when the AI found nothing shop-related to do with the message
  const offTopic =
    ai.offTopic &&
    !ai.handoff &&
    !ai.orderDraft &&
    !ai.confirmsOrder &&
    !ai.wantsCancel &&
    !ai.confirmsCancel &&
    !claimsCancelled(ai.reply);
  if (offTopic) {
    result.offTopicStrikes = strikesBefore + 1;
    result.pendingCancel = opts.pendingCancel ?? null; // a stray message doesn't cancel a cancel question
    result.messages.push(OFF_TOPIC_REPLIES[result.offTopicStrikes - 1]);
    result.botStopped = result.offTopicStrikes >= OFF_TOPIC_LIMIT;
    return result;
  }

  // A detail the AI left blank while a review waits is the review's, not a change
  if (ai.orderDraft && opts.pendingOrder) ai.orderDraft = withReviewDetails(ai.orderDraft, opts.pendingOrder);
  // A color or size the customer typed earlier but the AI left out is theirs, when only one option matches
  if (ai.orderDraft) ai.orderDraft = await withNamedOptions(shop._id, ai.orderDraft, history);
  // The AI often repeats the reviewed details along with the confirmation: that still counts as a confirm
  const changedDraft = ai.orderDraft && !(opts.pendingOrder && sameOrder(ai.orderDraft, opts.pendingOrder));
  const askedToCancel = opts.pendingCancel ? placed.find((o) => String(o._id) === String(opts.pendingCancel)) : undefined;

  if (ai.confirmsCancel && askedToCancel) {
    // Code cancels, and only if the shop has not started on the order in the meantime
    const cancelled = await cancelOrder(shop._id, askedToCancel._id, "customer");
    if (cancelled) {
      result.cancelledOrder = cancelled;
      result.messages.push(cancelledMessage(cancelled));
    } else {
      const now = await PagebotOrder.findById(askedToCancel._id);
      cannotCancel(now ?? askedToCancel, result);
    }
  } else if (ai.wantsCancel || ai.confirmsCancel || claimsCancelled(ai.reply)) {
    // A cancel request, a "yes" to a question we no longer remember, or the AI claiming a cancel
    // it can't do: start from the top, so the customer sees exactly which order and confirms it
    startCancel(ai, placed, opts, result);
  } else if (ai.confirmsOrder && opts.pendingOrder && !changedDraft && (await priceChanged(shop, opts.pendingOrder, placed, result))) {
    // The price or delivery charge changed since the review: a fresh review was sent instead
  } else if (ai.confirmsOrder && opts.pendingOrder?.replacesOrder && !changedDraft) {
    // The customer confirmed a change to a placed order: code applies exactly what was reviewed
    if (await claimReview(opts, opts.pendingOrder)) await confirmEdit(shop, opts.pendingOrder, placed, result);
    else await alreadyPlaced(shop, opts, result);
  } else if (ai.confirmsOrder && opts.pendingOrder && !changedDraft) {
    // Place exactly what the customer reviewed, not whatever the AI would retype now
    if (tooManyPending(placed, result)) {
      result.pendingOrder = null;
      return result;
    }
    if (!(await claimReview(opts, opts.pendingOrder))) {
      // Another server placed this reviewed order a moment ago: show that order instead of a second one
      await alreadyPlaced(shop, opts, result);
      return result;
    }
    const outcome = await createOrderFromAi(shop, opts.pendingOrder, opts);
    if (outcome.ok) {
      result.order = outcome.order;
      result.pendingOrder = null;
      // Summary first, then the AI's reply, so anything the customer still has to do
      // (e.g. pay the delivery charge by bKash) is the last thing they read
      result.messages.push(orderSummary(outcome.order));
      const reply = dropConfirmedClaims(ai.reply);
      if (reply) result.messages.push(reply);
    } else {
      // The AI's own text probably says "order placed": don't send it
      result.messages.push(`দুঃখিত, অর্ডারটা এখনো করা যায়নি: ${outcome.reason}।`);
    }
  } else if (ai.handoff && ai.orderDraft && changedDraft) {
    // The AI had the order but also needs the shop (e.g. "will it arrive by Friday?" with no delivery
    // days in the business info). The chat goes to the owner and the review is dropped, so a 📋 asking
    // for "কনফার্ম" would get silence. Answer and hand over; the details stay in the chat for the owner.
    result.messages.push(...withoutFalseClaims(ai.reply, false, placed));
  } else if (ai.orderDraft?.replacesOrder && changedDraft) {
    await reviewEdit(shop, ai.orderDraft, placed, result, history);
  } else if (ai.orderDraft && changedDraft && tooManyPending(placed, result)) {
    // A new order while this chat already has the maximum waiting: the shop looks first
    result.pendingOrder = null;
  } else if (ai.orderDraft && changedDraft) {
    // All details collected: show them back from our own data and ask the customer to confirm.
    // The AI's text is dropped so it can't contradict the review.
    const unchosen = await unchosenOption(shop._id, ai.orderDraft, history);
    if (unchosen) {
      // The AI chose a color or size the customer never named: ask instead of reviewing
      result.pendingOrder = null;
      result.messages.push(unchosen);
    } else {
      const checked = await checkOrder(shop, ai.orderDraft);
      if (checked.ok) {
        result.messages.push(reviewMessage(checked.order));
        result.pendingOrder = remembered(ai.orderDraft, checked.order.total);
      } else if (checked.bulk) {
        // More pieces than the shop's limit: a bulk order, or someone holding the stock. The shop decides.
        result.pendingOrder = null;
        handOff(result, `${checked.reason}।`, `bulk order: ${checked.reason}`);
      } else {
        // The customer was changing something: the old review no longer stands
        result.pendingOrder = null;
        result.messages.push(orderProblem(checked.reason));
      }
    }
  } else if (ai.confirmsOrder && !opts.pendingOrder) {
    // Nothing waits for confirmation. If this chat placed an order lately the customer means that one
    // ("confirm hoise?", a second "confirm", or they never got the confirmation): show it again.
    const recent = placed.find(
      (o) => !["cancelled", "returned"].includes(o.status) && Date.now() - o.createdAt.getTime() < ALREADY_PLACED_MS
    );
    if (recent) result.messages.push(`${ALREADY_PLACED}\n\n${orderSummary(recent)}`);
    // Nothing was reviewed (lost, never shown, or failed its checks): never let the AI say "order placed"
    else result.messages.push(NOTHING_TO_CONFIRM);
  } else if (ai.reply) {
    // Nothing was placed or changed by code this turn: the AI must not say otherwise
    result.messages.push(...withoutFalseClaims(ai.reply, Boolean(result.pendingOrder), placed));
  }

  if (result.handoff && !result.messages.length) result.messages.push(HANDOFF_FALLBACK);
  return result;
}

/** New orders a chat may have waiting at once. Stops someone using the bot to pile up fake orders. */
export const MAX_PENDING_ORDERS = 2;

/** True (and hands the chat to the shop) when the customer already has the maximum orders waiting. */
function tooManyPending(placed: IPagebotOrder[], result: TurnResult): boolean {
  const pending = placed.filter((o) => o.status === "pending");
  if (pending.length < MAX_PENDING_ORDERS) return false;
  handOff(
    result,
    `আপনার ${pending.length}টি অর্ডার এখনো অপেক্ষায় আছে (${pending.map((o) => o.code).join(", ")})। শপ থেকে আগে ওগুলো দেখে নেওয়া হবে, তারপর নতুন অর্ডার নেওয়া যাবে।`,
    `new order refused: ${pending.length} orders already pending`
  );
  return true;
}

const cleanCode = (raw?: string) => (raw || "").replace(/[^A-Za-z0-9]/g, "").toUpperCase();

/** Finds the placed order a change is about. Hands off when it can't be changed here. */
function editTarget(code: string, placed: IPagebotOrder[], result: TurnResult): IPagebotOrder | undefined {
  const target = placed.find((o) => o.code === code);
  if (!target) {
    handOff(result, `অর্ডার নং ${code} এই চ্যাটে খুঁজে পাচ্ছি না।`, "change: unknown order code");
    return undefined;
  }
  if (target.status === "cancelled") {
    result.messages.push(`অর্ডার নং ${code} আগেই বাতিল করা হয়েছে। নতুন করে অর্ডার করতে চাইলে জানান।`);
    return undefined;
  }
  if (target.status !== "pending") {
    handOff(
      result,
      `অর্ডার নং ${code} এর মধ্যে ${STATUS_BN[target.status] ?? target.status} হয়ে গেছে, তাই এখান থেকে বদলানো যাচ্ছে না।`,
      `customer wants to change ${target.status} order ${code}`
    );
    return undefined;
  }
  return target;
}

/** What the customer is told when the order details don't pass. The area is a plain question. */
const orderProblem = (reason: string) => (reason === AREA_QUESTION ? AREA_QUESTION : `অর্ডারের তথ্যে একটু সমস্যা: ${reason}।`);

/** The customer asked to change a placed order: show the new version for review. */
async function reviewEdit(shop: IPagebotShop, draft: AiOrder, placed: IPagebotOrder[], result: TurnResult, history: ChatTurn[]) {
  result.pendingOrder = null;
  const target = editTarget(draft.replacesOrder!, placed, result);
  if (!target) return;
  // A new color or size the customer never named: ask instead of reviewing
  const unchosen = await unchosenOption(shop._id, draft, history, target.items);
  if (unchosen) {
    result.messages.push(unchosen);
    return;
  }
  const checked = await checkOrder(shop, draft, target);
  if (!checked.ok) {
    if (checked.bulk) handOff(result, `${checked.reason}।`, `bulk order: ${checked.reason}`);
    else result.messages.push(orderProblem(checked.reason));
    return;
  }
  result.messages.push(reviewMessage(checked.order, target.code));
  result.pendingOrder = remembered(draft, checked.order.total);
}

/**
 * The customer said yes to a review, but the shop changed a price or the delivery charge since.
 * Then nothing is placed: a fresh review shows the new total and asks again. Returns true if so.
 * (Failed checks, e.g. stock, are left to the normal confirm path, which explains them.)
 */
async function priceChanged(shop: IPagebotShop, reviewed: AiOrder, placed: IPagebotOrder[], result: TurnResult) {
  if (reviewed.reviewedTotal === undefined) return false; // remembered before this check existed
  const editing = reviewed.replacesOrder ? placed.find((o) => o.code === reviewed.replacesOrder) : undefined;
  const checked = await checkOrder(shop, reviewed, editing);
  if (!checked.ok || checked.order.total === reviewed.reviewedTotal) return false;
  result.messages.push(reviewMessage(checked.order, editing?.code, reviewed.reviewedTotal));
  result.pendingOrder = remembered(reviewed, checked.order.total);
  return true;
}

/**
 * Takes the review off the conversation in one database step, so that only one turn places it
 * (with two servers, "confirm" and "ok thanks" can be answered at the same moment). True when this
 * turn got it. Playground reviews (no conversation) and reviews from before ids existed always pass.
 */
async function claimReview(opts: { conversationId?: mongoose.Types.ObjectId }, review: AiOrder): Promise<boolean> {
  if (!opts.conversationId || !review.reviewId) return true;
  const claimed = await PagebotConversation.updateOne(
    { _id: opts.conversationId, "pendingOrder.reviewId": review.reviewId },
    { $set: { pendingOrder: null } }
  );
  return claimed.modifiedCount === 1;
}

/** The reviewed order was already placed by another turn: show the chat's latest order again. */
async function alreadyPlaced(shop: IPagebotShop, opts: TurnOptions, result: TurnResult) {
  result.pendingOrder = null;
  const latest = await PagebotOrder.findOne(customerOrders(shop, opts)).sort({ updatedAt: -1 });
  result.messages.push(latest ? `${ALREADY_PLACED}\n\n${orderSummary(latest)}` : NOTHING_TO_CONFIRM);
}

/** The customer confirmed the reviewed change: apply it if the order is still pending. */
async function confirmEdit(shop: IPagebotShop, reviewed: AiOrder, placed: IPagebotOrder[], result: TurnResult) {
  result.pendingOrder = null;
  const target = editTarget(reviewed.replacesOrder!, placed, result);
  if (!target) return;
  const outcome = await applyOrderEdit(shop, target, reviewed);
  if (outcome.ok) {
    result.editedOrder = outcome.order;
    result.messages.push(editedMessage(outcome.order));
  } else if (outcome.notPending) {
    handOff(result, `দুঃখিত, অর্ডার নং ${target.code} এর মধ্যে শপ থেকে প্রসেস করা শুরু হয়েছে, তাই বদলানো যায়নি।`, `change came too late for ${target.code}`);
  } else {
    result.messages.push(`দুঃখিত, অর্ডারটা বদলানো যায়নি: ${outcome.reason}।`);
  }
}

/** Messenger: the orders of this conversation. Playground: the orders created in this test chat. */
function customerOrders(
  shop: IPagebotShop,
  opts: { conversationId?: mongoose.Types.ObjectId; orderIds?: string[] }
) {
  if (opts.conversationId) return { shopId: shop._id, conversationId: opts.conversationId };
  const ids = (opts.orderIds || []).filter((id) => mongoose.isValidObjectId(id));
  return { shopId: shop._id, source: "playground", _id: { $in: ids } };
}

/** Finds which of the customer's orders they mean and asks them to confirm, or explains why not. */
function startCancel(
  ai: AiResult,
  placed: IPagebotOrder[],
  opts: { pendingOrder?: AiOrder | null },
  result: TurnResult
) {
  let code = (ai.cancelOrderCode || "").replace(/[^A-Za-z0-9]/g, "").toUpperCase();
  const changing = cleanCode(opts.pendingOrder?.replacesOrder);
  if (opts.pendingOrder && !code && !changing) {
    // They were still reviewing a new order: nothing was placed, so there is nothing to cancel
    result.pendingOrder = null;
    result.messages.push(REVIEW_DROPPED);
    return;
  }
  if (changing && (!code || code === changing)) {
    // They were reviewing a change to a placed order: drop the change, then ask about cancelling
    // that order itself (a "no" keeps it as it was). Never say "nothing was placed" here.
    result.pendingOrder = null;
    result.messages.push(CHANGE_DROPPED);
    code = changing;
  }

  let target: IPagebotOrder | undefined;
  if (code) {
    target = placed.find((o) => o.code === code);
    if (!target) return handOff(result, `অর্ডার নং ${code} এই চ্যাটে খুঁজে পাচ্ছি না।`, "cancel: unknown order code");
  } else {
    const pending = placed.filter((o) => o.status === "pending");
    if (pending.length > 1) {
      result.messages.push(`কোন অর্ডারটি বাতিল করতে চান? অর্ডার নং লিখুন: ${pending.map((o) => o.code).join(", ")}`);
      return;
    }
    target = pending[0] ?? placed.find((o) => o.status !== "cancelled") ?? placed[0];
  }
  if (!target) {
    // Often "never mind" while still giving details; if they ordered some other way, a code gets them to the team
    result.messages.push(NO_ORDER_TO_CANCEL);
    return;
  }

  if (target.status === "pending") {
    result.messages.push(cancelQuestion(target));
    result.pendingCancel = String(target._id);
  } else {
    cannotCancel(target, result);
  }
}

/** The order is past "pending": the shop decides, so pass it to a human. */
function cannotCancel(order: IPagebotOrder, result: TurnResult) {
  if (order.status === "cancelled") {
    result.messages.push(`অর্ডার নং ${order.code} আগেই বাতিল করা হয়েছে।`);
    return;
  }
  handOff(
    result,
    `অর্ডার নং ${order.code} এর মধ্যে ${STATUS_BN[order.status] ?? order.status} হয়ে গেছে, তাই এখান থেকে বাতিল করা যাচ্ছে না।`,
    `customer wants to cancel ${order.status} order ${order.code}`
  );
}

function handOff(result: TurnResult, text: string, reason: string) {
  result.handoff = true;
  result.handoffReason = reason;
  result.messages.push(`${text} ${HANDOFF_FALLBACK}`);
}

// ---------------------------------------------------------------------------------------------
// Messenger webhook processing
// ---------------------------------------------------------------------------------------------

type FbAttachment = {
  type: string;
  /** A shared post comes as type "post" with its link, caption (title) and post id, but no picture. */
  payload?: { url?: string; sticker_id?: number; title?: string; id?: number | string };
};
/** Messenger's thumbs-up "like" button, in its three sizes. It arrives as an image attachment. */
const LIKE_STICKERS = new Set([369239263222822, 369239343222814, 369239383222810]);
export type FbMessagingEvent = {
  sender: { id: string };
  recipient: { id: string };
  timestamp?: number;
  message?: {
    mid: string;
    text?: string;
    is_echo?: boolean;
    /** On echoes: the app that sent the message (ours, Meta's Page inbox, Meta's automations, ...). */
    app_id?: number | string;
    attachments?: FbAttachment[];
    sticker_id?: number;
    quick_reply?: { payload: string };
    /** Set when the customer replied to one earlier message (long-press → Reply). */
    reply_to?: { mid?: string };
    referral?: FbReferral;
  };
  postback?: { title?: string; payload?: string; mid?: string; referral?: FbReferral };
  /** messaging_referrals: the customer opened an existing chat from an ad or an m.me link, without typing. */
  referral?: FbReferral;
  /** message_edits: the customer changed the text of a message they sent (Messenger allows 5 edits). */
  message_edit?: { mid: string; text?: string; num_edit?: number };
};
/** Where the customer opened the chat from: a click-to-Messenger ad (source ADS) or an m.me link (SHORTLINK, with ref). */
export type FbReferral = {
  source?: string;
  type?: string;
  ref?: string;
  ad_id?: string | number;
  ads_context_data?: { ad_title?: string; photo_url?: string; video_url?: string; post_id?: string | number };
};

// Messages from one customer are handled one at a time, in order, so two quick messages don't
// get two overlapping answers (and the echo of our own reply is seen after we saved it).
const chains = new Map<string, Promise<unknown>>();

function inChain<T>(key: string, job: () => Promise<T>): Promise<T | undefined> {
  const previous = chains.get(key) || Promise.resolve();
  const next = previous
    .then(job)
    .catch((error) => {
      console.error("[pagebot] event failed:", error?.stack || error?.message || error);
      return undefined;
    });
  chains.set(key, next);
  next.finally(() => {
    if (chains.get(key) === next) chains.delete(key);
  });
  return next;
}

// Customers often send "hi", "price?", "red ta" as separate messages a second apart. Each message
// is saved at once, but the bot waits until the customer has been quiet for a moment and then
// answers all of them in one AI call (the AI already sees back-to-back customer messages as one turn).
const COMBINE_MAX_MS = 10_000;
const combineDelayMs = () => {
  const ms = Number(process.env.PAGEBOT_COMBINE_MS ?? 3000);
  return Number.isFinite(ms) && ms >= 0 ? ms : 3000;
};
const waits = new Map<string, { firstAt: number; timer?: NodeJS.Timeout; done: (() => void)[] }>();

/** Answers the chat once the customer has been quiet for a moment (or 10 s after their first message). */
function answerWhenQuiet(pageId: string, psid: string, key: string): Promise<void> {
  return new Promise((resolve) => {
    let wait = waits.get(key);
    if (!wait) {
      wait = { firstAt: Date.now(), done: [] };
      waits.set(key, wait);
    }
    const current = wait;
    current.done.push(resolve);
    clearTimeout(current.timer);
    const delay = Math.min(combineDelayMs(), Math.max(0, COMBINE_MAX_MS - (Date.now() - current.firstAt)));
    current.timer = setTimeout(() => {
      waits.delete(key);
      inChain(key, () => answerConversation(pageId, psid)).finally(() => current.done.forEach((done) => done()));
    }, delay);
  });
}

/**
 * Resolves once the message is saved and, if the bot answers it, once that answer is sent.
 *
 * A customer's message is saved at once, in a queue of its own: Facebook was already told "received"
 * and never sends it again, so it must not wait in memory behind an AI answer that can take minutes
 * (a restart then would lose it). Echoes of Page messages stay in the answering queue, so the echo
 * of the bot's own reply is seen after the bot saved that reply.
 */
export async function enqueueMessagingEvent(pageId: string, event: FbMessagingEvent, storedId?: string): Promise<void> {
  const echo = Boolean(event.message?.is_echo);
  const psid = echo ? event.recipient.id : event.sender.id;
  const key = `${pageId}:${psid}`;
  // An echo another app sent (the owner typing in Business Suite or the Page's phone app) is saved at
  // once too: waiting behind a bot turn meant the bot didn't see the owner step in and answered anyway.
  // Only echoes that may be our own reply wait in the answering queue (FB_APP_ID tells them apart).
  const ownReplyEcho = echo && (!process.env.FB_APP_ID?.trim() || sentByUs(event.message?.app_id));
  const shouldAnswer = await inChain(ownReplyEcho ? key : `save:${key}`, () =>
    event.message_edit ? saveMessageEdit(pageId, psid, event.message_edit) : saveMessagingEvent(pageId, psid, event)
  );
  // Saved (undefined means saving failed: the record stays and is replayed later)
  if (storedId && shouldAnswer !== undefined) {
    await PagebotWebhookEvent.deleteOne({ _id: storedId }).catch((error) => console.error("[pagebot] could not clear a received event:", error?.message));
  }
  if (shouldAnswer) await answerWhenQuiet(pageId, psid, key);
}

/** Events the webhook handles: messages (and echoes), button taps, ad/link referrals, edits. */
export const handledEvent = (event: FbMessagingEvent) => Boolean(event.message || event.postback || event.referral || event.message_edit);

/**
 * Writes the events of one webhook call to the database before Facebook is told "received" (one
 * insert, so the answer stays quick). Returns their record ids, in order. Throws if the database is
 * down: then the webhook answers an error and Facebook sends the events again.
 */
export async function recordWebhookEvents(events: { pageId: string; event: FbMessagingEvent }[]): Promise<string[]> {
  if (!events.length) return [];
  const docs = await PagebotWebhookEvent.insertMany(events.map((e) => ({ pageId: e.pageId, event: e.event })));
  return docs.map((d) => String(d._id));
}

/** A received event not saved after this long was probably lost by a restart (normal saving takes well under a second). */
export const REPLAY_AFTER_MS = 2 * 60 * 1000;

/**
 * Saves (and answers) events that were received but never saved, e.g. the server restarted in
 * between. Run at startup and every few minutes, on every server: each record is claimed first, and
 * saving an event twice is harmless (a message already saved is recognised by its Facebook id).
 * Returns how many events were replayed.
 */
export async function replayWebhookEvents(olderThanMs = REPLAY_AFTER_MS): Promise<number> {
  const before = new Date(Date.now() - olderThanMs);
  const waiting = await PagebotWebhookEvent.find({ createdAt: { $lte: before } }).sort({ createdAt: 1, _id: 1 }).select("_id").limit(500);
  let replayed = 0;
  for (const { _id } of waiting) {
    const record = await PagebotWebhookEvent.findOneAndUpdate(
      { _id, $or: [{ claimedUntil: null }, { claimedUntil: { $lte: new Date() } }] },
      { claimedUntil: new Date(Date.now() + REPLAY_AFTER_MS) },
      { new: true }
    );
    if (!record) continue;
    // Not awaited one by one: each customer's events still run in order through their queue
    enqueueMessagingEvent(record.pageId, record.event as unknown as FbMessagingEvent, String(record._id)).catch((error) =>
      console.error("[pagebot] replaying a received event failed:", error?.message)
    );
    replayed++;
  }
  return replayed;
}

/** An edit to a message the bot already answered is answered only this soon after the message. */
export const EDIT_ANSWER_WINDOW_MS = 2 * 60 * 60 * 1000;
const EDIT_QUOTE = 300;
const quote = (text: string) => (text.length > EDIT_QUOTE ? `${text.slice(0, EDIT_QUOTE)}…` : text);
const EDITED_NOTE = "[edited an earlier message:";
/** Message texts the bot itself saved for a customer message (an edit, something it can't open). */
const isSavedNote = (text: string) =>
  text === "[sticker]" || text.startsWith(EDITED_NOTE) || /^\[customer sent an? [^\]]* that the bot cannot open\]$/.test(text);

/**
 * The customer edited a message (Facebook sends only the new text; there is no event for unsending).
 * The saved message gets the new text and keeps the first one. If the bot hasn't answered it yet,
 * its answer simply uses the new text. If it already answered (within EDIT_ANSWER_WINDOW_MS), a
 * note "[edited an earlier message: was "L", now "XL"]" is added for the bot to answer, so a
 * changed size or address reaches the order. Returns whether the bot should answer.
 */
async function saveMessageEdit(pageId: string, psid: string, edit: NonNullable<FbMessagingEvent["message_edit"]>): Promise<boolean> {
  const shop = await PagebotShop.findOne({ fbPageId: pageId });
  if (!shop || !edit?.mid || tokenDeadTooLong(shop)) return false;
  const original = await PagebotMessage.findOne({ shopId: shop._id, mid: edit.mid });
  if (!original || original.role !== "customer") return false; // unknown, or an edit of a Page message
  const newText = (edit.text || "").trim();
  // A retry of the same edit
  if (newText === original.text || (edit.num_edit !== undefined && (original.editCount ?? 0) >= edit.num_edit)) return false;

  const previous = original.text;
  await PagebotMessage.updateOne(
    { _id: original._id },
    {
      text: newText,
      editedAt: new Date(),
      ...(edit.num_edit !== undefined ? { editCount: edit.num_edit } : {}),
      ...(original.originalText === undefined ? { originalText: previous } : {}),
    }
  );
  const conversation = await PagebotConversation.findById(original.conversationId);
  if (!conversation) return false;
  const canAnswer = Boolean(shop.botEnabled && !conversation.botPaused && !shop.fbTokenError);

  // Not answered yet (e.g. the bot is still waiting for more messages): the answer reads the new text
  const answered = await PagebotMessage.exists({
    conversationId: conversation._id,
    role: { $in: ["bot", "owner"] },
    text: { $ne: "" },
    createdAt: { $gt: original.createdAt },
  });
  // ...unless the bot is answering right now: it may have read the old text already, and the edited
  // message is older than that answer, so nothing would answer the edit. A note (below) gets it answered.
  const answering = Boolean(conversation.answeringUntil && conversation.answeringUntil.getTime() > Date.now());
  if (!answered && !answering) return canAnswer;
  if (Date.now() - original.createdAt.getTime() > EDIT_ANSWER_WINDOW_MS) return false;

  await PagebotMessage.create({
    shopId: shop._id,
    conversationId: conversation._id,
    role: "customer",
    text: `${EDITED_NOTE} was "${customerText(quote(previous))}", now "${customerText(quote(newText))}"]`,
    editOf: original._id,
  });
  await PagebotConversation.updateOne(
    { _id: conversation._id },
    { lastMessageAt: new Date(), lastMessagePreview: `✏️ edited: ${newText}`.slice(0, 120) }
  );
  return canAnswer;
}

async function getOrCreateConversation(shop: IPagebotShop, psid: string, token: string) {
  let conversation = await PagebotConversation.findOne({ shopId: shop._id, psid });
  if (conversation && !conversation.pageId && shop.fbPageId) {
    // A chat saved before pageId existed: its new message came in on the shop's Page, so it is that Page's
    await PagebotConversation.updateOne({ _id: conversation._id }, { pageId: shop.fbPageId });
    conversation.pageId = shop.fbPageId;
  }
  if (!conversation) {
    const customerName = await getCustomerName(psid, token);
    try {
      conversation = await PagebotConversation.create({ shopId: shop._id, psid, customerName, pageId: shop.fbPageId });
    } catch (error: any) {
      if (error?.code !== 11000) throw error;
      conversation = await PagebotConversation.findOne({ shopId: shop._id, psid });
    }
  }
  return conversation as IPagebotConversation;
}

/** m.me links the dashboard makes for a product: m.me/<page>?ref=p_<productId>. */
export const PRODUCT_REF_PREFIX = "p_";

/**
 * Turns a referral into an attachment the rest of the code already understands (like a shared post):
 * type "ad" with the ad's title and photo, or type "link" with the linked product's name and photo.
 */
async function referralAttachment(shop: IPagebotShop, pageId: string, referral: FbReferral, token: string): Promise<IPagebotAttachment | null> {
  const ref = referral.ref?.trim().slice(0, 250) || undefined;
  if (referral.source === "ADS" || referral.ad_id || referral.ads_context_data) {
    const ad = referral.ads_context_data || {};
    const attachment: IPagebotAttachment = { type: "ad", url: "" };
    if (referral.ad_id !== undefined) attachment.adId = String(referral.ad_id);
    if (ad.ad_title) attachment.title = ad.ad_title.slice(0, 500);
    if (ref) attachment.ref = ref;
    const photo = ad.photo_url || (ad.post_id !== undefined ? await getPostPicture(pageId, String(ad.post_id), token) : undefined);
    if (photo) attachment.imageUrl = photo;
    return attachment;
  }
  if (!ref) return null;
  const attachment: IPagebotAttachment = { type: "link", url: "", ref };
  const productId = ref.startsWith(PRODUCT_REF_PREFIX) ? ref.slice(PRODUCT_REF_PREFIX.length) : "";
  if (mongoose.isValidObjectId(productId)) {
    const product = await PagebotProduct.findOne({ _id: productId, shopId: shop._id }).select("name imageUrls");
    if (product) {
      attachment.title = product.name;
      if (product.imageUrls[0]) attachment.imageUrl = product.imageUrls[0];
    }
  }
  return attachment;
}

/** Meta's Page inbox (Business Suite on the web): a person typed the message. Seen 2026-12-25. */
export const META_PAGE_INBOX_APP_ID = "263902037430900";

/** Apps whose Page messages are automatic, so they don't mean the owner took over (comma-separated env). */
function automationAppIds(): Set<string> {
  return new Set((process.env.PAGEBOT_AUTOMATION_APP_IDS || "").split(",").map((id) => id.trim()).filter(Boolean));
}

/**
 * After an owner reply the bot stays paused for this customer, but not forever: once the owner has
 * been quiet this long, the customer's next message turns it back on. PAGEBOT_OWNER_RESUME_HOURS,
 * default 6; 0 means only the Inbox "Resume bot" button turns it back on.
 */
export function ownerResumeMs(): number {
  const hours = Number(process.env.PAGEBOT_OWNER_RESUME_HOURS ?? 6);
  return Number.isFinite(hours) && hours > 0 ? hours * 60 * 60 * 1000 : 0;
}

/** The update for "the owner replied": pause the bot, and plan the automatic resume. */
function ownerTookOver(conversation: IPagebotConversation) {
  const ms = ownerResumeMs();
  // An off-topic stop or a manual pause from the Inbox button is the owner's call: never resume those by itself
  const manualPause = conversation.botPaused && !conversation.autoResumeAt && !conversation.needsHuman && !conversation.aiFailed;
  const autoResumeAt = ms && !conversation.botStoppedOffTopic && !manualPause ? new Date(Date.now() + ms) : null;
  // The owner may agree on something else (a discount, free delivery): the bot's review no longer stands
  return { botPaused: true, autoResumeAt, pendingOrder: null, takenOverAt: new Date() };
}

/**
 * While a shop's Page token doesn't work, customer messages are still saved, so the owner sees them
 * after reconnecting. After this long they are not: the Page may be someone else's by now.
 */
export const DEAD_TOKEN_KEEP_MS = 7 * 24 * 60 * 60 * 1000;
function tokenDeadTooLong(shop: IPagebotShop): boolean {
  return Boolean(shop.fbTokenError && shop.fbTokenErrorAt && Date.now() - shop.fbTokenErrorAt.getTime() > DEAD_TOKEN_KEEP_MS);
}

/** Our Meta app's id (FB_APP_ID): Facebook puts it on the echoes of messages this app sent. */
function sentByUs(appId: number | string | undefined): boolean {
  const ours = process.env.FB_APP_ID?.trim();
  return Boolean(ours && appId !== undefined && String(appId) === ours);
}

/** Saves one incoming event. Returns true when the bot should answer the chat. */
async function saveMessagingEvent(pageId: string, psid: string, event: FbMessagingEvent): Promise<boolean> {
  const shop = await PagebotShop.findOne({ fbPageId: pageId }).select("+fbPageAccessTokenEnc");
  if (!shop || !shop.fbPageAccessTokenEnc) return false;
  if (tokenDeadTooLong(shop)) return false;
  // Unreadable: the message is still saved (the Graph lookups below just come back empty), the bot won't answer
  const token = (await pageToken(shop)) ?? "";

  const msg = event.message;
  const mid = msg?.mid || event.postback?.mid;
  if (mid && (await PagebotMessage.exists({ mid }))) return false; // retry, or the echo of our own reply

  const conversation = await getOrCreateConversation(shop, psid, token);
  const referral = event.referral || msg?.referral || event.postback?.referral;
  const fromReferral = referral && !msg?.is_echo ? await referralAttachment(shop, pageId, referral, token) : null;
  if (fromReferral) {
    await PagebotConversation.updateOne(
      { _id: conversation._id },
      { lastReferral: { type: fromReferral.type, title: fromReferral.title || fromReferral.ref || "", at: new Date() } }
    );
  }
  if (!msg && !event.postback) {
    // Opened the chat from an ad or a link without typing: keep it for the customer's next message
    if (fromReferral) await PagebotConversation.updateOne({ _id: conversation._id }, { pendingReferral: fromReferral });
    return false;
  }
  // Stickers (and the 👍 button) come as image attachments: they are not product photos
  const sticker = msg?.sticker_id ?? msg?.attachments?.find((a) => a.payload?.sticker_id)?.payload?.sticker_id;
  let text = msg?.text || event.postback?.title || "";
  if (!text && sticker) text = LIKE_STICKERS.has(Number(sticker)) ? "👍" : "[sticker]";
  const attachments: IPagebotAttachment[] = [];
  for (const a of msg?.attachments || []) {
    const p = a.payload;
    if (!p || p.sticker_id || !(p.url || p.title)) continue;
    const attachment: IPagebotAttachment = { type: a.type, url: p.url || "" };
    if (isShared(attachment)) {
      if (p.title) attachment.title = p.title;
      const picture = p.id && !msg?.is_echo ? await getPostPicture(pageId, String(p.id), token) : undefined;
      if (picture) attachment.imageUrl = picture;
    }
    attachments.push(attachment);
  }

  // A location, contact card or other item we can't open: without a note the message would be empty
  // and the customer would get no answer at all. The bot sees the note and asks for it in writing.
  if (!text && !attachments.length && msg?.attachments?.length && !msg.is_echo) {
    const kinds = [...new Set(msg.attachments.map((a) => (a.type || "item").replace(/[^a-z_]/gi, "") || "item"))];
    text = `[customer sent a ${kinds.join(", ")} that the bot cannot open]`;
  }

  if (msg?.is_echo && sentByUs(msg.app_id)) {
    // Our own message whose id we never got back (Facebook answered too slowly, or a long reply
    // failed halfway). It is the bot's, not an owner reply, so the bot keeps going.
    queueMediaCopy(await PagebotMessage.create({ shopId: shop._id, conversationId: conversation._id, role: "bot", text, attachments, mid }));
    return false;
  }
  if (msg?.is_echo) {
    // Sent from the Page but not by us. Usually the owner answered by hand: let them take over.
    // Messages from apps listed in PAGEBOT_AUTOMATION_APP_IDS (e.g. Meta's own automatic replies)
    // are kept in the chat but don't pause the bot.
    const appId = msg.app_id === undefined ? undefined : String(msg.app_id);
    const automated = Boolean(appId && automationAppIds().has(appId));
    if (appId && !automated && appId !== META_PAGE_INBOX_APP_ID) {
      // Learn which apps send on a shop's behalf (a phone app, another tool, an automation)
      console.log(`[pagebot] Page message from app ${appId} (not ours): treated as an owner reply`);
    }
    queueMediaCopy(
      await PagebotMessage.create({ shopId: shop._id, conversationId: conversation._id, role: "owner", text, attachments, mid, appId })
    );
    await PagebotConversation.updateOne(
      { _id: conversation._id },
      { ...(automated ? {} : ownerTookOver(conversation)), lastMessageAt: new Date(), lastMessagePreview: text || "[attachment]" }
    );
    return false;
  }

  // The owner replied a while ago and has been quiet since: the bot takes the chat back
  if (conversation.botPaused && conversation.autoResumeAt && conversation.autoResumeAt.getTime() <= Date.now() && !conversation.botStoppedOffTopic) {
    await PagebotConversation.updateOne(
      { _id: conversation._id },
      { botPaused: false, autoResumeAt: null, needsHuman: false, handoffReason: "", aiFailed: false }
    );
    conversation.botPaused = false;
  }

  // The ad or link this message came with (or one opened just before, without typing) goes first
  const referred = fromReferral || conversation.pendingReferral;
  if (referred) attachments.unshift(referred);
  if (conversation.pendingReferral) await PagebotConversation.updateOne({ _id: conversation._id }, { pendingReferral: null });

  const replyToMid = msg?.reply_to?.mid;
  const saved = await PagebotMessage.create({ shopId: shop._id, conversationId: conversation._id, role: "customer", text, attachments, mid, replyToMid });
  // Keep our own copy of the files (Facebook's links expire); in the background, so the reply isn't slowed
  queueMediaCopy(saved);
  await PagebotConversation.updateOne(
    { _id: conversation._id },
    { lastMessageAt: new Date(), lastMessagePreview: text || `[${attachments.map((a) => a.type).join(", ")}]` }
  );

  // With a dead token no reply could be delivered, so don't spend an AI call on it
  return Boolean(shop.botEnabled && !conversation.botPaused && !shop.fbTokenError);
}

/** True when the chat's latest message (ignoring the empty extra parts of long replies) is the customer's. */
async function waitsForReply(conversationId: mongoose.Types.ObjectId): Promise<boolean> {
  const notEmpty = { $or: [{ text: { $ne: "" } }, { "attachments.0": { $exists: true } }] };
  const latest = await PagebotMessage.findOne({ conversationId, ...notEmpty })
    .sort({ createdAt: -1, _id: -1 })
    .select("role");
  if (latest?.role === "customer") return true;
  // A message saved while the bot was still answering earlier ones: the bot's reply came after it
  // but didn't cover it. It still needs an answer, unless the owner wrote after it.
  const chat = await PagebotConversation.findById(conversationId).select("answeredUpTo");
  if (!chat?.answeredUpTo) return false;
  const missed = await PagebotMessage.findOne({ conversationId, role: "customer", createdAt: { $gt: chat.answeredUpTo }, ...notEmpty })
    .sort({ createdAt: -1 })
    .select("createdAt");
  if (!missed) return false;
  return !(await PagebotMessage.exists({ conversationId, role: "owner", createdAt: { $gt: missed.createdAt } }));
}

/**
 * The webhook says "got it" to Facebook before the bot answers (and the bot waits a few seconds to
 * combine quick messages), so a restart in between leaves a saved message unanswered. On startup,
 * chats whose customer wrote within this window and got no reply yet are answered.
 */
export const RESUME_WINDOW_MS = 2 * 60 * 60 * 1000;

/**
 * How often chats left unanswered are looked for while running, not only at startup: a turn that
 * failed outside the AI call (a database blip, a bug) left the customer waiting until they wrote
 * again (G7). Only chats quiet for SWEEP_MIN_AGE_MS, so a chat still combining quick messages or
 * being answered is left alone (the answer lock and "already answered" check guard it anyway).
 */
export const UNANSWERED_SWEEP_MS = 5 * 60 * 1000;
/** The Inbox note for a failed turn; a later turn that works clears it. */
export const TURN_FAILED = "the bot could not answer";
export const SWEEP_MIN_AGE_MS = 2 * 60 * 1000;

/** Answers the chats a restart (or a failed turn) left unanswered, one at a time. Returns how many were answered. */
export async function resumeUnansweredChats(minAgeMs = 0): Promise<number> {
  const since = new Date(Date.now() - RESUME_WINDOW_MS);
  const quietSince = new Date(Date.now() - minAgeMs);
  const shops = await PagebotShop.find({
    botEnabled: true,
    fbPageId: { $exists: true },
    fbPageAccessTokenEnc: { $exists: true },
    fbTokenError: { $exists: false },
  }).select("_id fbPageId");
  let answered = 0;
  for (const shop of shops) {
    const chats = await PagebotConversation.find({
      shopId: shop._id,
      botPaused: { $ne: true },
      lastMessageAt: { $gte: since, $lte: quietSince },
      // Chats from a Page the shop switched away from can't be answered any more
      $or: [{ pageId: shop.fbPageId }, { pageId: { $exists: false } }],
    }).select("_id psid");
    for (const chat of chats) {
      if (!(await waitsForReply(chat._id))) continue;
      await inChain(`${shop.fbPageId}:${chat.psid}`, () => answerConversation(shop.fbPageId!, chat.psid));
      answered++;
    }
  }
  return answered;
}

/** Remembers on the shop that Facebook rejected its Page token, so the dashboard asks the owner to reconnect. */
async function noteDeadToken(shopId: mongoose.Types.ObjectId, error: any) {
  if (!isDeadTokenError(error)) return;
  const result = await PagebotShop.updateOne(
    { _id: shopId, fbTokenError: { $exists: false } },
    { fbTokenError: error?.message || "Facebook rejected the Page token", fbTokenErrorAt: new Date() }
  );
  if (result.modifiedCount) console.error(`[pagebot] shop ${shopId}: the Page token no longer works, the owner must reconnect`);
}

/**
 * The shop's Page token, or undefined when no encryption key can read it (B3: the key changed and
 * the old one is gone). Then the shop is flagged like a dead token, so the owner is asked to
 * reconnect, the bot stops answering, and nothing crashes.
 */
async function pageToken(shop: IPagebotShop): Promise<string | undefined> {
  const token = shop.fbPageAccessTokenEnc ? tryDecryptToken(shop.fbPageAccessTokenEnc) : undefined;
  if (token !== undefined) return token;
  if (!shop.fbTokenError) {
    shop.fbTokenError = UNREADABLE_TOKEN_MESSAGE;
    const result = await PagebotShop.updateOne(
      { _id: shop._id, fbTokenError: { $exists: false } },
      { fbTokenError: UNREADABLE_TOKEN_MESSAGE, fbTokenErrorAt: new Date() }
    );
    if (result.modifiedCount) console.error(`[pagebot] shop ${shop._id}: its saved Page token can't be read, the owner must reconnect`);
  }
  return undefined;
}

/** How long a server may hold a chat while answering it (the AI's retries can take minutes). */
const ANSWER_LOCK_MS = 8 * 60 * 1000;

/**
 * Answers the chat, but only on one server at a time. The lock lives in the database, because the
 * in-memory queue above only works inside one process: with two servers, "confirm" and "ok thanks"
 * could otherwise be answered at the same moment and place the order twice.
 * A server that finds the chat busy leaves a note (answerAgain) for the one answering it, which looks
 * again when it is done, and checks back itself once the lock would have run out (if that server died).
 */
export async function answerConversation(pageId: string, psid: string): Promise<void> {
  // Shutting down: the message is saved, and the next server start answers it (resumeUnansweredChats)
  if (stopping) return;
  const shop = await PagebotShop.findOne({ fbPageId: pageId }).select("_id");
  if (!shop) return;
  const chat = { shopId: shop._id, psid };
  for (let attempt = 0; attempt < 3; attempt++) {
    const until = new Date(Date.now() + ANSWER_LOCK_MS);
    const locked = await PagebotConversation.findOneAndUpdate(
      { ...chat, $or: [{ answeringUntil: null }, { answeringUntil: { $lte: new Date() } }] },
      { answeringUntil: until, answerAgain: false }
    );
    if (!locked) {
      const busy = await PagebotConversation.findOneAndUpdate(
        { ...chat, answeringUntil: { $gt: new Date() } },
        { answerAgain: true },
        { new: true }
      );
      if (!busy) continue; // it was just released (or the chat doesn't exist): try again
      const retry = setTimeout(() => {
        inChain(`${pageId}:${psid}`, () => answerConversation(pageId, psid));
      }, busy.answeringUntil!.getTime() - Date.now() + 1000);
      retry.unref?.();
      return;
    }

    heldLocks.set(String(locked._id), until);
    try {
      for (let round = 0; ; round++) {
        let failed: unknown;
        try {
          await answerConversationNow(pageId, psid);
        } catch (error) {
          failed = error;
        }
        // Release, unless another server left a note meanwhile: then answer its message too
        const released = await PagebotConversation.updateOne(
          { _id: locked._id, answeringUntil: until, answerAgain: { $ne: true } },
          { answeringUntil: null }
        );
        if (!released.modifiedCount && !failed && round < 2) {
          const now = await PagebotConversation.findById(locked._id).select("answeringUntil answerAgain");
          if (now?.answeringUntil?.getTime() === until.getTime() && now.answerAgain) {
            await PagebotConversation.updateOne({ _id: locked._id }, { answerAgain: false });
            continue;
          }
        }
        if (!released.modifiedCount) {
          await PagebotConversation.updateOne({ _id: locked._id, answeringUntil: until }, { answeringUntil: null, answerAgain: false });
        }
        if (failed) {
          // Show it in the Inbox ("needs you"); the sweep tries the chat again in a few minutes
          await PagebotConversation.updateOne(
            { _id: locked._id },
            { needsHuman: true, handoffReason: `${TURN_FAILED}: ${String((failed as any)?.message || failed).slice(0, 120)}` }
          ).catch(() => undefined);
          throw failed;
        }
        return;
      }
    } finally {
      heldLocks.delete(String(locked._id));
    }
  }
}

// --- shutting down (G20) ---------------------------------------------------------------------------

/** Chats this process is answering now: conversation id → its lock's end. */
const heldLocks = new Map<string, Date>();
let stopping = false;
/** A chat this process let go of while shutting down stays locked this long, so it exits first. */
export const SHUTDOWN_RELEASE_MS = 5_000;

/**
 * For a clean shutdown: starts no new bot turns, waits up to waitMs for the running ones, then
 * hands the chats still being answered to the next server in a few seconds instead of the lock's
 * 8 minutes (their customer would have waited that long). Returns how many chats it handed over.
 */
export async function drainBotTurns(waitMs: number): Promise<number> {
  stopping = true;
  let timer: NodeJS.Timeout | undefined;
  await Promise.race([
    Promise.allSettled([...chains.values()]),
    new Promise((resolve) => (timer = setTimeout(resolve, waitMs))),
  ]);
  clearTimeout(timer);
  let handedOver = 0;
  for (const [id, until] of heldLocks) {
    const result = await PagebotConversation.updateOne(
      { _id: id, answeringUntil: until },
      { answeringUntil: new Date(Date.now() + SHUTDOWN_RELEASE_MS) }
    ).catch(() => ({ modifiedCount: 0 }));
    handedOver += result.modifiedCount;
  }
  return handedOver;
}

/** For tests: back to normal after drainBotTurns. */
export const resumeBotTurns = () => {
  stopping = false;
};

/** One bot turn for the chat: answers every customer message since the bot's last reply. */
async function answerConversationNow(pageId: string, psid: string) {
  // Read everything fresh: the owner may have paused the bot or replied during the wait
  const shop = await PagebotShop.findOne({ fbPageId: pageId }).select("+fbPageAccessTokenEnc");
  if (!shop || !shop.fbPageAccessTokenEnc || !shop.botEnabled || shop.fbTokenError) return;
  const conversation = await PagebotConversation.findOne({ shopId: shop._id, psid });
  if (!conversation || conversation.botPaused) return;
  // Nothing new to answer (an earlier turn already covered these messages)
  if (!(await waitsForReply(conversation._id))) return;
  const token = await pageToken(shop);
  if (token === undefined) return;

  // The owner may reply or pause while the AI is thinking: checked again before anything is sent
  const startedAt = new Date();
  await sendTyping(psid, token);
  // Customer messages up to this one are covered by this answer; any saved later get the next one
  const coveredUpTo = (await PagebotMessage.findOne({ conversationId: conversation._id, role: "customer" }).sort({ createdAt: -1 }).select("createdAt"))?.createdAt;
  const history = await loadHistory(conversation._id, conversation.answeredUpTo);

  let turn: TurnResult;
  try {
    turn = await runAiTurn(shop, history, {
      conversationId: conversation._id,
      source: "messenger",
      pendingOrder: conversation.pendingOrder ?? null,
      pendingCancel: conversation.pendingCancel ? String(conversation.pendingCancel) : null,
      offTopicStrikes: conversation.offTopicStrikes ?? 0,
    });
  } catch (error: any) {
    // The AI is down even after retries (often the free quota). Don't leave the customer in
    // silence: send one fixed message and flag the chat for the owner. The bot is not paused,
    // so the next message tries the AI again. While the AI stays down, the message is not repeated.
    console.error("[pagebot] AI failed:", error?.response?.data?.error?.message || error?.message);
    if (await ownerSteppedIn(conversation._id, startedAt)) return; // the owner is answering: no "AI is down" message
    // A safety block says why (G15), so the owner knows it isn't an outage
    const blocked = /^AI blocked the answer/.test(error?.message || "");
    await PagebotConversation.updateOne(
      { _id: conversation._id },
      { needsHuman: true, aiFailed: true, ...(blocked ? { handoffReason: String(error.message).slice(0, 160) } : {}) }
    );
    const lastBot = await PagebotMessage.findOne({ conversationId: conversation._id, role: "bot", text: { $ne: "" } })
      .sort({ createdAt: -1 })
      .select("text");
    if (lastBot?.text !== AI_DOWN_REPLY) {
      try {
        await sendBotMessage(shop._id, conversation._id, psid, AI_DOWN_REPLY, token);
        await PagebotConversation.updateOne(
          { _id: conversation._id },
          { lastMessageAt: new Date(), lastMessagePreview: AI_DOWN_REPLY.slice(0, 120) }
        );
      } catch (sendError: any) {
        console.error("[pagebot] could not send the AI-down message:", sendError?.message);
      }
    }
    return;
  }

  // The owner replied or paused while the AI was thinking: the owner's answer stands. The bot's text
  // is dropped (and its review not kept), unless this turn already placed, changed or cancelled an
  // order: the customer must hear about that.
  const takenOver = await ownerSteppedIn(conversation._id, startedAt);
  const touchedOrder = Boolean(turn.order || turn.editedOrder || turn.cancelledOrder);
  if (takenOver && !touchedOrder) {
    console.log(`[pagebot] owner took over chat ${conversation._id} while the bot was answering: bot reply dropped`);
    await PagebotConversation.updateOne({ _id: conversation._id }, { aiFailed: false, ...(coveredUpTo ? { answeredUpTo: coveredUpTo } : {}) });
    return;
  }

  // Send the replies. If Facebook refuses one (after retries), the rest are not sent either (they
  // would arrive out of order) and all of them are saved as "not delivered" for the Inbox.
  let failure: string | undefined;
  for (const message of turn.messages) {
    if (failure) {
      await PagebotMessage.create({ shopId: shop._id, conversationId: conversation._id, role: "bot", text: message, notDelivered: failure });
      continue;
    }
    try {
      await sendBotMessage(shop._id, conversation._id, psid, message, token);
    } catch (error: any) {
      failure = error?.message || "Facebook did not accept the message";
      console.error(`[pagebot] reply not delivered to ${psid}: ${failure}`);
      const sent: string[] = error?.sentMids || [];
      await PagebotMessage.create({
        shopId: shop._id,
        conversationId: conversation._id,
        role: "bot",
        text: message,
        notDelivered: sent.length ? `Only the first part reached the customer. ${failure}` : failure,
        ...(sent[0] ? { mid: sent[0] } : {}),
      });
      for (const extra of sent.slice(1)) {
        await PagebotMessage.create({ shopId: shop._id, conversationId: conversation._id, role: "bot", text: "", mid: extra });
      }
    }
  }
  // An order changed this turn but the customer was not told: the owner must contact them
  const orderNote = failure ? await noteUndeliveredOrder(turn, failure) : undefined;

  // Always saved, even when a reply failed: the order step is done, so a later "yes" (or a restart)
  // must not place the same order again
  const last = turn.messages[turn.messages.length - 1];
  await PagebotConversation.updateOne(
    { _id: conversation._id },
    {
      lastMessageAt: new Date(),
      ...(last ? { lastMessagePreview: `${failure ? "⚠️ not delivered: " : ""}${last}`.slice(0, 120) } : {}),
      aiFailed: false,
      // A failed turn's "needs you" note goes once the bot answered after all
      ...(conversation.handoffReason?.startsWith(TURN_FAILED) ? { needsHuman: false, handoffReason: "" } : {}),
      ...(coveredUpTo ? { answeredUpTo: coveredUpTo } : {}),
      // After an owner takeover only the order news was sent: the owner's pause and dropped review stay
      ...(takenOver
        ? {}
        : {
            pendingOrder: turn.pendingOrder,
            pendingCancel: turn.pendingCancel,
            offTopicStrikes: turn.offTopicStrikes,
            // Off-topic limit reached: the bot goes quiet for this customer until the owner resumes it
            ...(turn.botStopped ? { botPaused: true, botStoppedOffTopic: true } : {}),
            ...(turn.handoff ? { botPaused: true, needsHuman: true, handoffReason: turn.handoffReason || "" } : {}),
          }),
      ...(orderNote ? { needsHuman: true, handoffReason: orderNote } : {}),
    }
  );
}

/** True when the owner paused the bot or replied by hand after `since` (a bot turn's start). */
async function ownerSteppedIn(conversationId: mongoose.Types.ObjectId, since: Date): Promise<boolean> {
  const now = await PagebotConversation.findById(conversationId).select("botPaused takenOverAt");
  if (!now) return true; // deleted meanwhile: send nothing
  return Boolean(now.botPaused || (now.takenOverAt && now.takenOverAt.getTime() >= since.getTime()));
}

/**
 * A reply about an order didn't reach the customer: records it on the order (the Orders page shows
 * it) and returns the note for the Inbox ("needs you"). Undefined when the turn didn't touch an order.
 */
async function noteUndeliveredOrder(turn: TurnResult, reason: string): Promise<string | undefined> {
  const order = turn.order || turn.editedOrder || turn.cancelledOrder;
  if (!order) return undefined;
  const fresh = await PagebotOrder.findById(order._id).select("status code");
  const status = fresh?.status || order.status;
  await PagebotOrder.updateOne({ _id: order._id }, { customerNotice: { status, at: new Date(), sent: false, reason } });
  const what = turn.order ? "was placed" : turn.cancelledOrder ? "was cancelled" : "was changed";
  return `Order ${order.code} ${what}, but the customer didn't get the bot's message about it (${reason}). Please contact them.`;
}

// ---------------------------------------------------------------------------------------------
// Order status updates to the customer
// ---------------------------------------------------------------------------------------------

/** Fixed messages sent when the owner moves an order on. Owner cancels are left to the owner to explain. */
const STATUS_NOTICES: Partial<Record<string, (code: string) => string>> = {
  confirmed: (code) => `✅ আপনার অর্ডার নং ${code} কনফার্ম করা হয়েছে। প্রোডাক্ট পাঠানো হলে জানিয়ে দেবো। ধন্যবাদ!`,
  shipped: (code) => `🚚 আপনার অর্ডার নং ${code} পাঠিয়ে দেওয়া হয়েছে। ডেলিভারির সময় ফোনটা খোলা রাখবেন।`,
  delivered: (code) => `📦 অর্ডার নং ${code} ডেলিভারি হয়েছে। আমাদের থেকে কেনার জন্য ধন্যবাদ! 😊`,
};
/** Facebook lets a Page message a customer freely only within 24 h of the customer's last message. */
const MESSAGING_WINDOW_MS = 24 * 60 * 60 * 1000;

/**
 * Tells the customer on Messenger that the owner confirmed / shipped / delivered their order, and
 * records on the order whether that worked. Returns null when there is nothing to send
 * (playground order, a status without a notice, or an order not from Messenger).
 */
export async function notifyOrderStatus(
  shopId: mongoose.Types.ObjectId,
  order: IPagebotOrder
): Promise<IPagebotOrder["customerNotice"] | null> {
  const notice = STATUS_NOTICES[order.status];
  if (!notice || order.source !== "messenger" || !order.conversationId) return null;

  const record = async (sent: boolean, reason?: string) => {
    const customerNotice = { status: order.status, at: new Date(), sent, ...(reason ? { reason } : {}) };
    await PagebotOrder.updateOne({ _id: order._id }, { customerNotice });
    return customerNotice;
  };

  const shop = await PagebotShop.findById(shopId).select("+fbPageAccessTokenEnc");
  if (!shop?.fbPageAccessTokenEnc || !shop.fbPageId) return record(false, "No Facebook Page is connected");
  if (shop.fbTokenError) return record(false, "Facebook no longer accepts this shop's Page token. Reconnect the Page on the shop page.");
  const conversation = await PagebotConversation.findOne({ _id: order.conversationId, shopId });
  if (!conversation) return record(false, "The chat for this order was not found");
  if (fromAnotherPage(conversation, shop)) return record(false, OTHER_PAGE_CHAT);
  const lastFromCustomer = await PagebotMessage.findOne({ conversationId: conversation._id, role: "customer" })
    .sort({ createdAt: -1 })
    .select("createdAt");
  if (!lastFromCustomer || Date.now() - lastFromCustomer.createdAt.getTime() > MESSAGING_WINDOW_MS) {
    return record(false, "More than 24 hours since the customer's last message, so Facebook doesn't allow it. Please call them.");
  }

  const token = await pageToken(shop);
  if (token === undefined) return record(false, UNREADABLE_TOKEN_MESSAGE);
  const text = notice(order.code);
  // In the customer's chain, so the echo of this message is recognised as ours, not as an owner reply
  const ok = await inChain(`${shop.fbPageId}:${conversation.psid}`, async () => {
    await sendBotMessage(shop._id, conversation._id, conversation.psid, text, token);
    await PagebotConversation.updateOne({ _id: conversation._id }, { lastMessageAt: new Date(), lastMessagePreview: text.slice(0, 120) });
    return true;
  });
  return ok ? record(true) : record(false, "Facebook did not accept the message");
}

/** Sends one bot message on Messenger and saves it (and the ids of any extra parts). */
async function sendBotMessage(
  shopId: mongoose.Types.ObjectId,
  conversationId: mongoose.Types.ObjectId,
  psid: string,
  text: string,
  token: string
) {
  let mids: string[];
  try {
    mids = await sendText(psid, text, token);
  } catch (error) {
    await noteDeadToken(shopId, error);
    throw error;
  }
  await PagebotMessage.create({ shopId, conversationId, role: "bot", text, mid: mids[0] });
  // Extra parts of a long message would come back as echoes too
  for (const extra of mids.slice(1)) {
    await PagebotMessage.create({ shopId, conversationId, role: "bot", text: "", mid: extra });
  }
}

/**
 * The customer's latest photo stays visible to the AI for this many messages, so follow-ups like
 * "what color is the one I sent?" are answered from the photo, not guessed.
 */
export const PHOTO_MEMORY_MESSAGES = 6;
/** Attachments the photo memory keeps (a video is kept as its key frames). */
const VISUAL = ["image", "video"];
const MEDIA = [...VISUAL, "audio", "file"];
/** A shared Facebook post (or other shared link): it has a caption, and maybe the post's photo. */
const isShared = (a: { type: string }) => !MEDIA.includes(a.type);
/** Something the AI can look at: a photo, a video, or a shared post whose photo we could read. */
const isVisual = (a: IPagebotAttachment) => VISUAL.includes(a.type) || Boolean(a.imageUrl);
const SHARE_QUOTE = 300;

/** "[shared a Facebook post: "New arrival: ..."]", "[came from the shop's ad: "..."]", "[opened the chat from the shop's link for: "..."]" */
function shareNote(a: IPagebotAttachment): string {
  const caption = (a.title || "").trim();
  const quote = caption.length > SHARE_QUOTE ? `${caption.slice(0, SHARE_QUOTE)}…` : caption;
  const photo = a.imageUrl ? ", its photo is attached" : "";
  if (a.type === "ad") return `[came from the shop's ad${quote ? `: "${quote}"` : " (no title)"}${photo}]`;
  if (a.type === "link") {
    if (quote) return `[opened the chat from the shop's link for: "${quote}"${photo}]`;
    return `[opened the chat from a link marked "${a.ref || ""}"]`;
  }
  const kind = a.type === "post" ? "a Facebook post" : `a ${a.type}`;
  return `[shared ${kind}${quote ? `: "${quote}"` : " (no caption)"}${a.imageUrl ? ", its photo is attached" : ""}]`;
}

/**
 * Rebuilds the chat for the AI. Media is only downloaded for the latest customer messages, plus the
 * customer's latest photo while it is among the last PHOTO_MEMORY_MESSAGES messages. Older media
 * becomes a placeholder such as "[earlier image]".
 */
async function loadHistory(conversationId: mongoose.Types.ObjectId, answeredUpTo?: Date | null): Promise<ChatTurn[]> {
  const messages = (await PagebotMessage.find({ conversationId }).sort({ createdAt: -1 }).limit(24)).reverse();
  const visible = lateMessagesLast(
    messages.filter((m) => m.text || m.attachments.length),
    answeredUpTo
  );
  // Media from the customer's latest run of messages (after the last reply)
  let firstRecent = visible.length;
  while (firstRecent > 0 && visible[firstRecent - 1].role === "customer") firstRecent--;
  // ...and the customer's latest photo, if it is recent enough
  let lastPhoto = -1;
  for (let i = visible.length - 1; i >= 0 && lastPhoto < 0; i--) {
    const m = visible[i];
    if (m.role === "customer" && m.attachments.some(isVisual)) lastPhoto = i;
  }
  const keepPhoto = lastPhoto >= 0 && visible.length - lastPhoto <= PHOTO_MEMORY_MESSAGES ? lastPhoto : -1;
  const replied = await repliedMessages(conversationId, visible);

  const turns: ChatTurn[] = [];
  for (let i = 0; i < visible.length; i++) {
    const m = visible[i];
    // A shared post's caption is plain text, so the AI always gets it, however old the message
    const shares = m.attachments.filter(isShared);
    // A customer's own brackets become round ones, so they can't pose as the system's notes (G8).
    // Notes we saved as the message text ("[customer sent a location ...]", edits) stay.
    const ownText = m.role === "customer" && !isSavedNote(m.text) ? customerText(m.text) : m.text;
    const turn: ChatTurn = { role: m.role, text: [...shares.map(shareNote), ownText].filter(Boolean).join(" ") };
    // The AI must not assume the customer read a reply Facebook refused
    if (m.notDelivered) turn.text = `[this message did NOT reach the customer] ${turn.text}`;
    const files = m.attachments.filter((a) => !isShared(a) || a.imageUrl);
    if (files.length) {
      if (i >= firstRecent || i === keepPhoto) {
        turn.media = [];
        turn.skippedMedia = [];
        const older: string[] = [];
        for (const a of files) {
          // From an older message only the photo or video comes back, not voice clips sent with it
          if (i < firstRecent && !isVisual(a)) older.push(a.type);
          else await addMedia(turn, a);
        }
        if (older.length) turn.text = `${turn.text} [earlier ${older.join(", ")}]`.trim();
      } else {
        const older = files.filter((a) => !isShared(a)).map((a) => a.type);
        if (older.length) turn.text = `${turn.text} [earlier ${older.join(", ")}]`.trim();
      }
    }
    const target = m.replyToMid ? replied.get(m.replyToMid) : undefined;
    if (m.replyToMid) {
      turn.text = `${replyNote(target)} ${turn.text}`.trim();
      // "this one?" in reply to a photo: show that photo again with the newest messages,
      // unless it is already shown (the latest photo, or one of the newest messages)
      const targetIndex = target ? visible.findIndex((v) => v._id.equals(target._id)) : -1;
      const shown = targetIndex >= 0 && (targetIndex >= firstRecent || targetIndex === keepPhoto);
      const photos = target?.attachments.filter(isVisual) || [];
      if (i >= firstRecent && !shown && photos.length) {
        turn.media ??= [];
        turn.skippedMedia ??= [];
        for (const a of photos) await addMedia(turn, a);
      }
    }
    turns.push(turn);
  }
  return turns;
}

/**
 * A customer message saved while the bot was still answering (after `answeredUpTo`) is older than
 * that answer, so by time it sits before it: the chat would end on the bot's reply and the AI would
 * take the message as already answered. Such messages are moved after the last reply, in order.
 */
export function lateMessagesLast<T extends { role: string; createdAt: Date }>(messages: T[], answeredUpTo?: Date | null): T[] {
  if (!answeredUpTo) return messages;
  const late = (m: T) => m.role === "customer" && m.createdAt.getTime() > answeredUpTo.getTime();
  const lastReply = messages.reduce((at, m, i) => (m.role !== "customer" ? i : at), -1);
  if (!messages.slice(0, lastReply + 1).some(late)) return messages;
  return [...messages.filter((m) => !late(m)), ...messages.filter(late)];
}

/** Downloads an attachment's file from Facebook, or from our own copy once Facebook's link has expired. */
async function fetchMediaOrCopy(a: IPagebotAttachment, which: "url" | "imageUrl", maxBytes: number | undefined, kind: string) {
  const fromFacebook = a[which] ? await fetchMedia(a[which]!, maxBytes, kind) : null;
  if (fromFacebook) return fromFacebook;
  const copy = await storedUrl(a, which);
  return copy ? fetchMedia(copy, maxBytes, kind) : null;
}

/** Adds one attachment to the turn for the AI: images and voice as they are, a video as a few key frames. */
async function addMedia(turn: ChatTurn, a: IPagebotAttachment) {
  turn.media ??= [];
  turn.skippedMedia ??= [];
  if (isShared(a)) {
    // The post's photo, when we could read it (its caption is already in the text)
    const photo = a.imageUrl ? await fetchMediaOrCopy(a, "imageUrl", undefined, "image") : null;
    if (photo) turn.media.push(photo);
    return;
  }
  if (a.type === "video") {
    // A few sharp frames instead of the whole video (cached by URL, so not downloaded again).
    // Without ffmpeg, or if that fails, a small video (up to 15 MB) is sent whole.
    let frames = await videoUrlToFrames(a.url);
    if (!frames) {
      // Facebook's link may have expired: try our own copy (cached under the same key)
      const copy = await storedUrl(a);
      if (copy) frames = await videoUrlToFrames(copy, undefined, a.url);
    }
    const video = frames ? null : await fetchMediaOrCopy(a, "url", MAX_MEDIA_BYTES, a.type);
    if (frames) {
      turn.media.push(...frames);
      if (!turn.text.includes(VIDEO_FRAMES_NOTE)) turn.text = `${turn.text} ${VIDEO_FRAMES_NOTE}`.trim();
    } else if (video) turn.media.push(video);
    else turn.skippedMedia.push(a.type);
    return;
  }
  const media = ["image", "audio"].includes(a.type) ? await fetchMediaOrCopy(a, "url", undefined, a.type) : null;
  if (media) turn.media.push(media);
  else turn.skippedMedia.push(a.type);
}

/** The messages that customer replies point at (a long reply's later parts point at its first part). */
async function repliedMessages(conversationId: mongoose.Types.ObjectId, messages: IPagebotMessage[]) {
  const mids = [...new Set(messages.map((m) => m.replyToMid).filter((mid): mid is string => Boolean(mid)))];
  const found = new Map<string, IPagebotMessage>();
  if (!mids.length) return found;
  for (const target of await PagebotMessage.find({ conversationId, mid: { $in: mids } })) {
    let shown: IPagebotMessage | null = target;
    if (!target.text && !target.attachments.length) {
      // Our long replies are sent in parts; only the first part keeps the text
      shown = await PagebotMessage.findOne({
        conversationId,
        role: target.role,
        text: { $ne: "" },
        createdAt: { $lte: target.createdAt },
      }).sort({ createdAt: -1 });
    }
    if (shown) found.set(target.mid!, shown);
  }
  return found;
}

const REPLY_QUOTE = 160;

/** "[replying to the shop's message: "..."]" so "eta" / "this one" can be understood. */
function replyNote(target: IPagebotMessage | undefined): string {
  if (!target) return "[replying to an earlier message]";
  const who = target.role === "customer" ? "their own earlier message" : "the shop's message";
  const kinds = target.attachments.map((a) => a.type);
  const quote = target.text.length > REPLY_QUOTE ? `${target.text.slice(0, REPLY_QUOTE)}…` : target.text;
  const parts = [quote && `"${quote}"`, kinds.length && `(${kinds.join(", ")})`].filter(Boolean);
  return `[replying to ${who}${parts.length ? `: ${parts.join(" ")}` : ""}]`;
}

export const OTHER_PAGE_CHAT =
  "This chat came in on another Facebook Page this shop was connected to before, so it can't be answered from here. Reply from that Page's inbox, or call the customer.";
/** The chat came in on a Page the shop has switched away from (its customer id doesn't work on the new Page). */
const fromAnotherPage = (conversation: IPagebotConversation, shop: IPagebotShop) =>
  Boolean(conversation.pageId && shop.fbPageId && conversation.pageId !== shop.fbPageId);

/** Saves (or takes over the echo of) one part of an owner reply. */
async function saveOwnerMessage(shopId: mongoose.Types.ObjectId, conversationId: mongoose.Types.ObjectId, text: string, mid?: string) {
  if (!mid) return PagebotMessage.create({ shopId, conversationId, role: "owner", text });
  const save = () =>
    PagebotMessage.findOneAndUpdate(
      { mid },
      { $set: { shopId, conversationId, role: "owner", text }, $setOnInsert: { mid } },
      { upsert: true, new: true }
    );
  try {
    return (await save())!;
  } catch (error: any) {
    if (error?.code !== 11000) throw error;
    return (await save())!; // the echo was inserted at the same moment: now it exists, so this updates it
  }
}

/** Owner replies from the dashboard inbox. */
export async function sendOwnerReply(shopId: string, conversationId: string, text: string) {
  const shop = await PagebotShop.findById(shopId).select("+fbPageAccessTokenEnc");
  if (!shop?.fbPageAccessTokenEnc) throw new Error("This shop has no connected Facebook Page");
  const conversation = await PagebotConversation.findOne({ _id: conversationId, shopId: shop._id });
  if (!conversation) throw new Error("Conversation not found");
  if (fromAnotherPage(conversation, shop)) throw new Error(OTHER_PAGE_CHAT);
  const token = await pageToken(shop);
  if (token === undefined) throw new Error(UNREADABLE_TOKEN_MESSAGE);
  let mids: string[];
  try {
    mids = await sendText(conversation.psid, text, token);
  } catch (error) {
    await noteDeadToken(shop._id, error);
    throw error;
  }
  // Facebook's echo of this message may have been saved first (as the bot's, since it carries our app
  // id): saving by message id makes it the owner's either way, with no duplicate-key error
  const message = await saveOwnerMessage(shop._id, conversation._id, text, mids[0]);
  for (const extra of mids.slice(1)) await saveOwnerMessage(shop._id, conversation._id, "", extra);
  await PagebotConversation.updateOne(
    { _id: conversation._id },
    // Replying by hand means the owner is handling this customer now
    { lastMessageAt: new Date(), lastMessagePreview: text.slice(0, 120), ...ownerTookOver(conversation) }
  );
  return message;
}
