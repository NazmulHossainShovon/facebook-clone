import mongoose from "mongoose";
import { IPagebotShop, PagebotShop } from "../../models/pagebotShopModel";
import { PagebotProduct } from "../../models/pagebotProductModel";
import { PagebotOrder, IPagebotOrder } from "../../models/pagebotOrderModel";
import {
  IPagebotConversation,
  PagebotConversation,
  PagebotMessage,
} from "../../models/pagebotConversationModel";
import { AiOrder, ChatTurn, fetchMedia, generateReply } from "./aiResponder";
import { checkOrder, createOrderFromAi, orderSummary, reviewMessage, sameOrder } from "./orderService";
import { decryptToken } from "./tokenCrypto";
import { getCustomerName, sendText, sendTyping } from "./metaGraph";

const HANDOFF_FALLBACK = "ধন্যবাদ! আমাদের টিমের একজন শীঘ্রই আপনাকে রিপ্লাই দেবে।";
/** Sent when the customer says "confirm" but no order review is waiting (the AI must not claim an order). */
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
  return normalizeBangla(text)
    .split(/(?<=[।!?])\s*|(?<=\.)\s+/)
    .filter((sentence) => !CONFIRMED_CLAIM.test(sentence))
    .join(" ")
    .trim();
}

export type TurnResult = {
  /** Messages to send to the customer, in order. */
  messages: string[];
  handoff: boolean;
  handoffReason?: string;
  order?: IPagebotOrder;
  /** The reviewed order to remember for the next turn (null = nothing pending). */
  pendingOrder: AiOrder | null;
};

/**
 * One AI turn: ask the model, show a complete order for review, turn a confirmed one into a
 * real order, and decide what to send.
 * Used by both the Messenger webhook and the dashboard playground, so they behave the same.
 */
export async function runAiTurn(
  shop: IPagebotShop,
  history: ChatTurn[],
  opts: {
    conversationId?: mongoose.Types.ObjectId;
    source: "messenger" | "playground";
    /** The order shown for review in an earlier turn, if any. */
    pendingOrder?: AiOrder | null;
  }
): Promise<TurnResult> {
  const products = await PagebotProduct.find({ shopId: shop._id, active: true }).sort({ name: 1 }).limit(300);
  const placed = opts.conversationId
    ? await PagebotOrder.find({ shopId: shop._id, conversationId: opts.conversationId })
        .sort({ createdAt: -1 })
        .limit(5)
        .select("code")
    : [];

  const ai = await generateReply(shop, products, history, placed.map((o) => o.code));
  ai.reply = normalizeBangla(toEnglishDigits(ai.reply));
  const result: TurnResult = {
    messages: [],
    handoff: ai.handoff,
    handoffReason: ai.handoffReason,
    pendingOrder: opts.pendingOrder ?? null,
  };

  // The AI often repeats the reviewed details along with the confirmation: that still counts as a confirm
  const changedDraft = ai.orderDraft && !(opts.pendingOrder && sameOrder(ai.orderDraft, opts.pendingOrder));

  if (ai.confirmsOrder && opts.pendingOrder && !changedDraft) {
    // Place exactly what the customer reviewed, not whatever the AI would retype now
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
  } else if (ai.orderDraft && changedDraft) {
    // All details collected: show them back from our own data and ask the customer to confirm.
    // The AI's text is dropped so it can't contradict the review.
    const checked = await checkOrder(shop, ai.orderDraft);
    if (checked.ok) {
      result.messages.push(reviewMessage(checked.order));
      result.pendingOrder = ai.orderDraft;
    } else {
      // The customer was changing something: the old review no longer stands
      result.pendingOrder = null;
      result.messages.push(`অর্ডারের তথ্যে একটু সমস্যা: ${checked.reason}।`);
    }
  } else if (ai.confirmsOrder && !opts.pendingOrder) {
    // Nothing was reviewed (lost, never shown, or failed its checks): never let the AI say "order placed"
    result.messages.push(NOTHING_TO_CONFIRM);
  } else if (ai.reply) {
    result.messages.push(ai.reply);
  }

  if (result.handoff && !result.messages.length) result.messages.push(HANDOFF_FALLBACK);
  return result;
}

// ---------------------------------------------------------------------------------------------
// Messenger webhook processing
// ---------------------------------------------------------------------------------------------

type FbAttachment = { type: string; payload?: { url?: string } };
export type FbMessagingEvent = {
  sender: { id: string };
  recipient: { id: string };
  timestamp?: number;
  message?: {
    mid: string;
    text?: string;
    is_echo?: boolean;
    attachments?: FbAttachment[];
    quick_reply?: { payload: string };
  };
  postback?: { title?: string; payload?: string; mid?: string };
};

// Messages from one customer are handled one at a time, in order, so two quick messages don't
// get two overlapping answers (and the echo of our own reply is seen after we saved it).
const chains = new Map<string, Promise<void>>();

export function enqueueMessagingEvent(pageId: string, event: FbMessagingEvent): Promise<void> {
  const echo = Boolean(event.message?.is_echo);
  const psid = echo ? event.recipient.id : event.sender.id;
  const key = `${pageId}:${psid}`;
  const previous = chains.get(key) || Promise.resolve();
  const next = previous
    .then(() => handleMessagingEvent(pageId, psid, event))
    .catch((error) => console.error("[pagebot] event failed:", error?.message || error));
  chains.set(key, next);
  next.finally(() => {
    if (chains.get(key) === next) chains.delete(key);
  });
  return next;
}

async function getOrCreateConversation(shop: IPagebotShop, psid: string, token: string) {
  let conversation = await PagebotConversation.findOne({ shopId: shop._id, psid });
  if (!conversation) {
    const customerName = await getCustomerName(psid, token);
    try {
      conversation = await PagebotConversation.create({ shopId: shop._id, psid, customerName });
    } catch (error: any) {
      if (error?.code !== 11000) throw error;
      conversation = await PagebotConversation.findOne({ shopId: shop._id, psid });
    }
  }
  return conversation as IPagebotConversation;
}

async function handleMessagingEvent(pageId: string, psid: string, event: FbMessagingEvent) {
  const shop = await PagebotShop.findOne({ fbPageId: pageId }).select("+fbPageAccessTokenEnc");
  if (!shop || !shop.fbPageAccessTokenEnc) return;
  const token = decryptToken(shop.fbPageAccessTokenEnc);

  const msg = event.message;
  const mid = msg?.mid || event.postback?.mid;
  if (mid && (await PagebotMessage.exists({ mid }))) return; // retry, or the echo of our own reply

  const conversation = await getOrCreateConversation(shop, psid, token);
  const text = msg?.text || event.postback?.title || "";
  const attachments = (msg?.attachments || [])
    .filter((a) => a.payload?.url)
    .map((a) => ({ type: a.type, url: a.payload!.url! }));

  if (msg?.is_echo) {
    // Sent from the Page but not by us: the owner answered by hand. Let them take over.
    await PagebotMessage.create({ shopId: shop._id, conversationId: conversation._id, role: "owner", text, attachments, mid });
    await PagebotConversation.updateOne(
      { _id: conversation._id },
      { botPaused: true, lastMessageAt: new Date(), lastMessagePreview: text || "[attachment]" }
    );
    return;
  }

  await PagebotMessage.create({ shopId: shop._id, conversationId: conversation._id, role: "customer", text, attachments, mid });
  await PagebotConversation.updateOne(
    { _id: conversation._id },
    { lastMessageAt: new Date(), lastMessagePreview: text || `[${attachments.map((a) => a.type).join(", ")}]` }
  );

  if (!shop.botEnabled || conversation.botPaused) return;

  await sendTyping(psid, token);
  const history = await loadHistory(conversation._id);

  let turn: TurnResult;
  try {
    turn = await runAiTurn(shop, history, {
      conversationId: conversation._id,
      source: "messenger",
      pendingOrder: conversation.pendingOrder ?? null,
    });
  } catch (error: any) {
    // Say nothing rather than something wrong; flag the thread for the owner
    console.error("[pagebot] AI failed:", error?.response?.data?.error?.message || error?.message);
    await PagebotConversation.updateOne({ _id: conversation._id }, { needsHuman: true });
    return;
  }

  for (const message of turn.messages) {
    const mids = await sendText(psid, message, token);
    await PagebotMessage.create({
      shopId: shop._id,
      conversationId: conversation._id,
      role: "bot",
      text: message,
      mid: mids[0],
    });
    // Extra parts of a long message would come back as echoes too
    for (const extra of mids.slice(1)) {
      await PagebotMessage.create({ shopId: shop._id, conversationId: conversation._id, role: "bot", text: "", mid: extra });
    }
  }
  const last = turn.messages[turn.messages.length - 1];
  await PagebotConversation.updateOne(
    { _id: conversation._id },
    {
      lastMessageAt: new Date(),
      ...(last ? { lastMessagePreview: last.slice(0, 120) } : {}),
      pendingOrder: turn.pendingOrder,
      ...(turn.handoff ? { botPaused: true, needsHuman: true } : {}),
    }
  );
}

/** Rebuilds the chat for the AI. Media is only downloaded for the latest customer messages. */
async function loadHistory(conversationId: mongoose.Types.ObjectId): Promise<ChatTurn[]> {
  const messages = (await PagebotMessage.find({ conversationId }).sort({ createdAt: -1 }).limit(24)).reverse();
  const visible = messages.filter((m) => m.text || m.attachments.length);
  // Media from the customer's latest run of messages (after the last reply)
  let firstRecent = visible.length;
  while (firstRecent > 0 && visible[firstRecent - 1].role === "customer") firstRecent--;

  const turns: ChatTurn[] = [];
  for (let i = 0; i < visible.length; i++) {
    const m = visible[i];
    const turn: ChatTurn = { role: m.role, text: m.text };
    if (m.attachments.length) {
      if (i >= firstRecent) {
        turn.media = [];
        turn.skippedMedia = [];
        for (const a of m.attachments) {
          const media = ["image", "video", "audio"].includes(a.type) ? await fetchMedia(a.url) : null;
          if (media) turn.media.push(media);
          else turn.skippedMedia.push(a.type);
        }
      } else {
        turn.text = `${turn.text} [earlier ${m.attachments.map((a) => a.type).join(", ")}]`.trim();
      }
    }
    turns.push(turn);
  }
  return turns;
}

/** Owner replies from the dashboard inbox. */
export async function sendOwnerReply(shopId: string, conversationId: string, text: string) {
  const shop = await PagebotShop.findById(shopId).select("+fbPageAccessTokenEnc");
  if (!shop?.fbPageAccessTokenEnc) throw new Error("This shop has no connected Facebook Page");
  const conversation = await PagebotConversation.findOne({ _id: conversationId, shopId: shop._id });
  if (!conversation) throw new Error("Conversation not found");
  const token = decryptToken(shop.fbPageAccessTokenEnc);
  const mids = await sendText(conversation.psid, text, token);
  const message = await PagebotMessage.create({
    shopId: shop._id,
    conversationId: conversation._id,
    role: "owner",
    text,
    mid: mids[0],
  });
  for (const extra of mids.slice(1)) {
    await PagebotMessage.create({ shopId: shop._id, conversationId: conversation._id, role: "owner", text: "", mid: extra });
  }
  await PagebotConversation.updateOne(
    { _id: conversation._id },
    // Replying by hand means the owner is handling this customer now
    { lastMessageAt: new Date(), lastMessagePreview: text.slice(0, 120), botPaused: true }
  );
  return message;
}
