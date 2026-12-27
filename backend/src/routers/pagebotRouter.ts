import express, { NextFunction, Request, Response } from "express";
import asyncHandler from "express-async-handler";
import mongoose from "mongoose";
import { z } from "zod";
import { isAuth } from "../utils";
import { IPagebotShop, PagebotShop } from "../models/pagebotShopModel";
import { PagebotProduct } from "../models/pagebotProductModel";
import { PagebotConversation, PagebotMessage } from "../models/pagebotConversationModel";
import { FINAL_ORDER_STATUSES, PAGEBOT_ORDER_STATUSES, PagebotOrder } from "../models/pagebotOrderModel";
import { encryptToken, decryptToken } from "../services/pagebot/tokenCrypto";
import {
  getPageInfo,
  isValidSignature,
  parseWebhookJson,
  subscribePageToApp,
  unsubscribePageFromApp,
} from "../services/pagebot/metaGraph";
import {
  enqueueMessagingEvent,
  notifyOrderStatus,
  runAiTurn,
  sendOwnerReply,
  FbMessagingEvent,
} from "../services/pagebot/botEngine";
import { ChatTurn } from "../services/pagebot/aiResponder";
import { videoToFrames, VIDEO_FRAMES_NOTE } from "../services/pagebot/videoFrames";
import { cancelOrder, returnOrder, withPhoneHistory } from "../services/pagebot/orderService";
import { createDemoShop } from "../services/pagebot/demoShop";
import { attachmentForInbox, deleteShopMedia } from "../services/pagebot/mediaStore";

/**
 * PageBot API (see nextapp/app/pagebot/README.md for the full reference).
 *   /api/pagebot/webhook          public, called by Facebook
 *   /api/pagebot/shops/...        dashboard, needs the user's JWT
 */
export const pagebotRouter = express.Router();

// ---------------------------------------------------------------------------------------------
// Facebook webhook
// ---------------------------------------------------------------------------------------------

// Facebook calls this once when you save the webhook URL in the Meta app dashboard
pagebotRouter.get("/webhook", (req, res) => {
  const mode = req.query["hub.mode"];
  const token = req.query["hub.verify_token"];
  const challenge = req.query["hub.challenge"];
  const expected = process.env.PAGEBOT_VERIFY_TOKEN;
  if (mode === "subscribe" && expected && token === expected) {
    res.status(200).send(String(challenge ?? ""));
    return;
  }
  res.sendStatus(403);
});

// index.ts gives this route the raw body (express.raw) so the signature can be checked
pagebotRouter.post("/webhook", (req, res) => {
  const appSecret = process.env.FB_APP_SECRET;
  const raw: Buffer = Buffer.isBuffer(req.body) ? req.body : Buffer.from("");
  if (!appSecret) {
    console.error("[pagebot] FB_APP_SECRET is not set: rejecting webhook");
    res.sendStatus(500);
    return;
  }
  if (!isValidSignature(raw, req.header("x-hub-signature-256"), appSecret)) {
    res.sendStatus(401);
    return;
  }

  let payload: any;
  try {
    payload = parseWebhookJson(raw.toString("utf8"));
  } catch {
    res.sendStatus(400);
    return;
  }

  // Answer Facebook right away (it retries slow webhooks), then do the work
  res.sendStatus(200);

  if (payload?.object !== "page") return;
  for (const entry of payload.entry || []) {
    const pageId = String(entry.id);
    for (const event of (entry.messaging || []) as FbMessagingEvent[]) {
      if (event.message || event.postback || event.referral) enqueueMessagingEvent(pageId, event);
    }
  }
});

// ---------------------------------------------------------------------------------------------
// Dashboard (owner) API
// ---------------------------------------------------------------------------------------------

type ShopRequest = Request & { shop?: IPagebotShop };

const loadShop = asyncHandler(async (req: ShopRequest, res: Response, next: NextFunction) => {
  const { shopId } = req.params;
  if (!mongoose.isValidObjectId(shopId)) {
    res.status(404).json({ message: "Shop not found" });
    return;
  }
  const shop = await PagebotShop.findOne({ _id: shopId, ownerId: req.user!._id });
  if (!shop) {
    // Also what another account sees: don't reveal that the shop exists
    res.status(404).json({ message: "Shop not found in your account. It may belong to a different login." });
    return;
  }
  req.shop = shop;
  next();
});

function parse<T>(schema: z.ZodType<T>, body: unknown, res: Response): T | null {
  const result = schema.safeParse(body);
  if (!result.success) {
    res.status(400).json({ message: result.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ") });
    return null;
  }
  return result.data;
}

const shops = express.Router();
shops.use(isAuth);

const shopFields = z.object({
  name: z.string().trim().min(1).max(120),
  businessInfo: z.string().max(10000),
  tone: z.string().max(1000),
  deliveryChargeInsideDhaka: z.number().min(0).max(100000),
  deliveryChargeOutsideDhaka: z.number().min(0).max(100000),
  deliveryTimeInfo: z.string().max(500),
  botEnabled: z.boolean(),
});

shops.get(
  "/",
  asyncHandler(async (req, res) => {
    res.json(await PagebotShop.find({ ownerId: req.user!._id }).sort({ createdAt: -1 }));
  })
);

shops.post(
  "/",
  asyncHandler(async (req, res) => {
    const body = parse(shopFields.partial().required({ name: true }), req.body, res);
    if (!body) return;
    res.status(201).json(await PagebotShop.create({ ...body, ownerId: req.user!._id }));
  })
);

// Fictional demo shop for testing in the playground; replaces this user's previous demo shop
shops.post(
  "/demo",
  asyncHandler(async (req, res) => {
    res.status(201).json(await createDemoShop(req.user!._id));
  })
);

shops.get("/:shopId", loadShop, (req: ShopRequest, res) => {
  res.json(req.shop);
});

shops.patch(
  "/:shopId",
  loadShop,
  asyncHandler(async (req: ShopRequest, res) => {
    const body = parse(shopFields.partial(), req.body, res);
    if (!body) return;
    req.shop!.set(body);
    await req.shop!.save();
    res.json(req.shop);
  })
);

shops.delete(
  "/:shopId",
  loadShop,
  asyncHandler(async (req: ShopRequest, res) => {
    const shop = await PagebotShop.findById(req.shop!._id).select("+fbPageAccessTokenEnc");
    if (shop?.fbPageId && shop.fbPageAccessTokenEnc) {
      await unsubscribePageFromApp(shop.fbPageId, decryptToken(shop.fbPageAccessTokenEnc)).catch(() => undefined);
    }
    const shopId = req.shop!._id;
    await Promise.all([
      PagebotProduct.deleteMany({ shopId }),
      PagebotMessage.deleteMany({ shopId }),
      PagebotConversation.deleteMany({ shopId }),
      PagebotOrder.deleteMany({ shopId }),
      PagebotShop.deleteOne({ _id: shopId }),
      deleteShopMedia(shopId),
    ]);
    res.status(204).end();
  })
);

// --- Facebook Page connection --------------------------------------------------------------

shops.post(
  "/:shopId/facebook",
  loadShop,
  asyncHandler(async (req: ShopRequest, res) => {
    const body = parse(
      z.object({ pageId: z.string().trim().regex(/^\d+$/, "must be the numeric Page ID"), pageAccessToken: z.string().trim().min(20) }),
      req.body,
      res
    );
    if (!body) return;

    const taken = await PagebotShop.findOne({ fbPageId: body.pageId, _id: { $ne: req.shop!._id } });
    if (taken) {
      res.status(409).json({ message: "This Facebook Page is already connected to another shop" });
      return;
    }
    let page: { id: string; name: string };
    try {
      page = await getPageInfo(body.pageId, body.pageAccessToken);
      if (page.id !== body.pageId) throw new Error("The token does not belong to this Page");
      await subscribePageToApp(body.pageId, body.pageAccessToken);
    } catch (error: any) {
      res.status(400).json({ message: error.message });
      return;
    }
    req.shop!.set({
      fbPageId: page.id,
      fbPageName: page.name,
      fbPageAccessTokenEnc: encryptToken(body.pageAccessToken),
      fbConnectedAt: new Date(),
      fbTokenError: undefined,
      fbTokenErrorAt: undefined,
    });
    await req.shop!.save();
    res.json(await PagebotShop.findById(req.shop!._id));
  })
);

shops.delete(
  "/:shopId/facebook",
  loadShop,
  asyncHandler(async (req: ShopRequest, res) => {
    const shop = await PagebotShop.findById(req.shop!._id).select("+fbPageAccessTokenEnc");
    if (shop?.fbPageId && shop.fbPageAccessTokenEnc) {
      await unsubscribePageFromApp(shop.fbPageId, decryptToken(shop.fbPageAccessTokenEnc)).catch(() => undefined);
    }
    await PagebotShop.updateOne(
      { _id: req.shop!._id },
      { $unset: { fbPageId: 1, fbPageName: 1, fbPageAccessTokenEnc: 1, fbConnectedAt: 1, fbTokenError: 1, fbTokenErrorAt: 1 } }
    );
    res.json(await PagebotShop.findById(req.shop!._id));
  })
);

// --- Products ------------------------------------------------------------------------------

const productFields = z.object({
  name: z.string().trim().min(1).max(200),
  description: z.string().max(3000).default(""),
  price: z.number().min(0),
  sizes: z.array(z.string().trim().min(1).max(40)).max(30).default([]),
  colors: z.array(z.string().trim().min(1).max(40)).max(30).default([]),
  stock: z.number().int().min(0).default(0),
  imageUrls: z.array(z.string().url()).max(10).default([]),
  active: z.boolean().default(true),
});

shops.get(
  "/:shopId/products",
  loadShop,
  asyncHandler(async (req: ShopRequest, res) => {
    res.json(await PagebotProduct.find({ shopId: req.shop!._id }).sort({ createdAt: -1 }));
  })
);

shops.post(
  "/:shopId/products",
  loadShop,
  asyncHandler(async (req: ShopRequest, res) => {
    const body = parse(productFields, req.body, res);
    if (!body) return;
    res.status(201).json(await PagebotProduct.create({ ...body, shopId: req.shop!._id }));
  })
);

shops.patch(
  "/:shopId/products/:productId",
  loadShop,
  asyncHandler(async (req: ShopRequest, res) => {
    const body = parse(productFields.partial(), req.body, res);
    if (!body) return;
    if (!mongoose.isValidObjectId(req.params.productId)) {
      res.status(404).json({ message: "Product not found" });
      return;
    }
    const product = await PagebotProduct.findOneAndUpdate(
      { _id: req.params.productId, shopId: req.shop!._id },
      body,
      { new: true, runValidators: true }
    );
    if (!product) {
      res.status(404).json({ message: "Product not found" });
      return;
    }
    res.json(product);
  })
);

shops.delete(
  "/:shopId/products/:productId",
  loadShop,
  asyncHandler(async (req: ShopRequest, res) => {
    if (mongoose.isValidObjectId(req.params.productId)) {
      await PagebotProduct.deleteOne({ _id: req.params.productId, shopId: req.shop!._id });
    }
    res.status(204).end();
  })
);

// --- Inbox ---------------------------------------------------------------------------------

shops.get(
  "/:shopId/conversations",
  loadShop,
  asyncHandler(async (req: ShopRequest, res) => {
    res.json(await PagebotConversation.find({ shopId: req.shop!._id }).sort({ lastMessageAt: -1 }).limit(100));
  })
);

shops.get(
  "/:shopId/conversations/:conversationId/messages",
  loadShop,
  asyncHandler(async (req: ShopRequest, res) => {
    if (!mongoose.isValidObjectId(req.params.conversationId)) {
      res.status(404).json({ message: "Conversation not found" });
      return;
    }
    const messages = await PagebotMessage.find({
      shopId: req.shop!._id,
      conversationId: req.params.conversationId,
      $or: [{ text: { $ne: "" } }, { "attachments.0": { $exists: true } }],
    })
      .sort({ createdAt: -1 })
      .limit(200)
      .lean();
    // Our copies of customer files are private: the Inbox gets short-lived links to them
    const shown = await Promise.all(
      messages.reverse().map(async (m) => ({ ...m, attachments: await Promise.all(m.attachments.map(attachmentForInbox)) }))
    );
    res.json(shown);
  })
);

shops.patch(
  "/:shopId/conversations/:conversationId",
  loadShop,
  asyncHandler(async (req: ShopRequest, res) => {
    const body = parse(z.object({ botPaused: z.boolean() }), req.body, res);
    if (!body) return;
    if (!mongoose.isValidObjectId(req.params.conversationId)) {
      res.status(404).json({ message: "Conversation not found" });
      return;
    }
    const conversation = await PagebotConversation.findOneAndUpdate(
      { _id: req.params.conversationId, shopId: req.shop!._id },
      // Resuming the bot also clears the "needs a human" flag and the off-topic strikes
      // A pause from the Inbox button stays until the owner resumes (no automatic resume)
      body.botPaused
        ? { botPaused: true, autoResumeAt: null }
        : { botPaused: false, needsHuman: false, handoffReason: "", aiFailed: false, offTopicStrikes: 0, botStoppedOffTopic: false, autoResumeAt: null },
      { new: true }
    );
    if (!conversation) {
      res.status(404).json({ message: "Conversation not found" });
      return;
    }
    res.json(conversation);
  })
);

shops.post(
  "/:shopId/conversations/:conversationId/reply",
  loadShop,
  asyncHandler(async (req: ShopRequest, res) => {
    const body = parse(z.object({ text: z.string().trim().min(1).max(5000) }), req.body, res);
    if (!body) return;
    if (!mongoose.isValidObjectId(req.params.conversationId)) {
      res.status(404).json({ message: "Conversation not found" });
      return;
    }
    try {
      res.json(await sendOwnerReply(String(req.shop!._id), req.params.conversationId, body.text));
    } catch (error: any) {
      res.status(400).json({ message: error.message });
    }
  })
);

// --- Orders --------------------------------------------------------------------------------

shops.get(
  "/:shopId/orders",
  loadShop,
  asyncHandler(async (req: ShopRequest, res) => {
    const orders = await PagebotOrder.find({ shopId: req.shop!._id }).sort({ createdAt: -1 }).limit(200);
    res.json(await withPhoneHistory(req.shop!._id, orders));
  })
);

shops.patch(
  "/:shopId/orders/:orderId",
  loadShop,
  asyncHandler(async (req: ShopRequest, res) => {
    const body = parse(z.object({ status: z.enum(PAGEBOT_ORDER_STATUSES) }), req.body, res);
    if (!body) return;
    if (!mongoose.isValidObjectId(req.params.orderId)) {
      res.status(404).json({ message: "Order not found" });
      return;
    }
    const order = await PagebotOrder.findOne({ _id: req.params.orderId, shopId: req.shop!._id });
    if (!order) {
      res.status(404).json({ message: "Order not found" });
      return;
    }
    if (order.status === body.status) {
      res.json(order);
      return;
    }
    if (FINAL_ORDER_STATUSES.includes(order.status)) {
      res.status(400).json({ message: `A ${order.status} order cannot be reopened` });
      return;
    }
    if (body.status === "returned" && !["shipped", "delivered"].includes(order.status)) {
      res.status(400).json({ message: "Only a shipped or delivered order can be marked returned. Cancel it instead." });
      return;
    }
    // One database step each, so a change can't race with a cancel (e.g. by the customer via the bot)
    const updated =
      body.status === "cancelled"
        ? await cancelOrder(req.shop!._id, order._id, "owner")
        : body.status === "returned"
          ? await returnOrder(req.shop!._id, order._id)
          : await PagebotOrder.findOneAndUpdate(
              { _id: order._id, shopId: req.shop!._id, status: { $nin: FINAL_ORDER_STATUSES } },
              { status: body.status },
              { new: true }
            );
    if (!updated) {
      res.status(409).json({ message: "The order was just cancelled or changed. Refresh the page." });
      return;
    }
    // Tell the customer on Messenger (confirmed / shipped / delivered). A failure never blocks the status change.
    try {
      const notice = await notifyOrderStatus(req.shop!._id, updated);
      if (notice) updated.customerNotice = notice;
    } catch (error: any) {
      console.error("[pagebot] order notice failed:", error?.message);
    }
    res.json((await withPhoneHistory(req.shop!._id, [updated]))[0]);
  })
);

// --- Playground: talk to the bot without Facebook ---------------------------------------------

const playgroundBody = z.object({
  history: z
    .array(
      z.object({
        role: z.enum(["customer", "bot", "owner"]),
        text: z.string().max(5000).default(""),
        /** data:image/...;base64,... or data:audio/...;base64,... for a photo or voice message the tester sends */
        mediaDataUrl: z.string().max(12 * 1024 * 1024).optional(),
      })
    )
    .min(1)
    .max(40),
  /** The order the playground was shown for review last turn (the browser keeps it, like the history). */
  pendingOrder: z
    .object({
      customerName: z.string().max(200),
      phone: z.string().max(40),
      address: z.string().max(1000),
      deliveryArea: z.enum(["inside_dhaka", "outside_dhaka"]),
      note: z.string().max(1000).optional(),
      items: z
        .array(
          z.object({
            productId: z.string().max(40),
            size: z.string().max(40).optional(),
            color: z.string().max(60).optional(),
            quantity: z.number().int().min(1).max(100),
          })
        )
        .min(1)
        .max(20),
      replacesOrder: z.string().max(20).optional(),
      reviewedTotal: z.number().min(0).max(10_000_000).optional(),
    })
    .nullable()
    .optional(),
  /** The order the playground asked "cancel this?" about last turn. */
  pendingCancel: z.string().max(40).nullable().optional(),
  /** Orders placed in this test chat: the only ones the playground customer may cancel. */
  orderIds: z.array(z.string().max(40)).max(50).optional(),
  /** Off-topic messages in a row so far in this test chat. */
  offTopicStrikes: z.number().int().min(0).max(10).optional(),
});

shops.post(
  "/:shopId/playground",
  loadShop,
  asyncHandler(async (req: ShopRequest, res) => {
    const body = parse(playgroundBody, req.body, res);
    if (!body) return;
    const history: ChatTurn[] = await Promise.all(
      body.history.map(async (turn) => {
        // Recorders may add parameters, e.g. data:audio/webm;codecs=opus;base64,...
        const match = turn.mediaDataUrl?.match(/^data:((?:image|video|audio)\/[\w.+-]+)(?:;[\w.+-]+=[\w.+-]+)*;base64,(.+)$/);
        const media = match ? { mimeType: match[1], base64: match[2] } : null;
        const text = turn.text ?? "";
        if (media?.mimeType.startsWith("video/")) {
          // A few sharp frames instead of the whole video, like on Messenger
          const frames = await videoToFrames(media);
          if (frames) return { role: turn.role, text: `${text} ${VIDEO_FRAMES_NOTE}`.trim(), media: frames };
        }
        return { role: turn.role, text, media: media ? [media] : undefined };
      })
    );
    try {
      res.json(await runAiTurn(req.shop!, history, {
          source: "playground",
          pendingOrder: body.pendingOrder ?? null,
          pendingCancel: body.pendingCancel ?? null,
          orderIds: body.orderIds ?? [],
          offTopicStrikes: body.offTopicStrikes ?? 0,
        }));
    } catch (error: any) {
      res.status(502).json({ message: error?.response?.data?.error?.message || error.message });
    }
  })
);

pagebotRouter.use("/shops", shops);
