import express, { NextFunction, Request, Response } from "express";
import asyncHandler from "express-async-handler";
import mongoose from "mongoose";
import { z } from "zod";
import jwt from "jsonwebtoken";
import { isAuth } from "../utils";
import { IPagebotShop, PagebotShop } from "../models/pagebotShopModel";
import { PagebotProduct } from "../models/pagebotProductModel";
import { PagebotConversation, PagebotMessage } from "../models/pagebotConversationModel";
import { FINAL_ORDER_STATUSES, PAGEBOT_ORDER_STATUSES, PagebotOrder } from "../models/pagebotOrderModel";
import { encryptToken, decryptToken, tryDecryptToken } from "../services/pagebot/tokenCrypto";
import { unsafeUrlReason } from "../services/pagebot/safeFetch";
import {
  getPageInfo,
  isDeadTokenError,
  isValidSignature,
  checkPageToken,
  facebookUserId,
  listManagedPages,
  parseSignedRequest,
  loginDialogUrl,
  userTokenFromCode,
  parseWebhookJson,
  subscribePageToApp,
  unsubscribePageFromApp,
} from "../services/pagebot/metaGraph";
import {
  enqueueMessagingEvent,
  handledEvent,
  recordWebhookEvents,
  notifyOrderStatus,
  runAiTurn,
  sendOwnerReply,
  FbMessagingEvent,
} from "../services/pagebot/botEngine";
import { ChatTurn } from "../services/pagebot/aiResponder";
import { videoToFrames, VIDEO_FRAMES_NOTE } from "../services/pagebot/videoFrames";
import { cancelOrder, OWNER_CANCELLABLE, returnOrder, withPhoneHistory } from "../services/pagebot/orderService";
import { createDemoShop, DemoShopConnectedError } from "../services/pagebot/demoShop";
import { deleteShopData } from "../services/pagebot/shopCleanup";
import { shopSummary } from "../services/pagebot/shopSummary";
import { LiveEvent, listenerCount, subscribe } from "../services/pagebot/liveEvents";
import {
  INBOX_VIEWS,
  InboxView,
  MAX_SEARCH,
  ORDER_TABS,
  OrderTab,
  inboxSearchFilter,
  inboxViewFilter,
  orderSearchFilter,
  orderTabFilter,
  searchText,
} from "../services/pagebot/listFilters";
import { PagebotDataDeletion } from "../models/pagebotDataDeletionModel";
import crypto from "crypto";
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
pagebotRouter.post("/webhook", async (req, res) => {
  // Trimmed like the login code does: a stray space or newline in the setting must not break every webhook
  const appSecret = process.env.FB_APP_SECRET?.trim();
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

  const events: { pageId: string; event: FbMessagingEvent }[] = [];
  // Only Facebook can sign, but an odd shape (no list, a null event, no sender) must never crash the server
  if (payload?.object === "page" && Array.isArray(payload.entry)) {
    for (const entry of payload.entry) {
      if (!entry?.id || !Array.isArray(entry.messaging)) continue;
      for (const event of entry.messaging as FbMessagingEvent[]) {
        if (wellFormedEvent(event) && handledEvent(event)) events.push({ pageId: String(entry.id), event });
      }
    }
  }

  // Write the events down before saying "received": Facebook never sends them again after that, so
  // a restart before they are saved would otherwise lose the customer's message. If the database
  // can't take them, answer an error and Facebook retries.
  let storedIds: string[];
  try {
    storedIds = await recordWebhookEvents(events);
  } catch (error: any) {
    console.error("[pagebot] could not record webhook events, Facebook will retry:", error?.message);
    res.sendStatus(500);
    return;
  }

  // Answer Facebook right away (it retries slow webhooks), then do the work
  res.sendStatus(200);
  events.forEach(({ pageId, event }, i) =>
    enqueueMessagingEvent(pageId, event, storedIds[i]).catch((error) =>
      console.error("[pagebot] could not handle a webhook event (it stays recorded and is replayed):", error?.message)
    )
  );
});

/** A messaging event with the sender and Page ids the bot needs. */
function wellFormedEvent(event: unknown): event is FbMessagingEvent {
  const e = event as FbMessagingEvent | null;
  return Boolean(e && typeof e === "object" && e.sender?.id && e.recipient?.id);
}

// ---------------------------------------------------------------------------------------------
// Facebook's callbacks about people who used "Connect with Facebook"
// (Meta app → Facebook Login for Business → Settings: Deauthorize callback URL and Data Deletion
// Request URL). Facebook posts a form with `signed_request`, signed with our app secret.
// ---------------------------------------------------------------------------------------------

function signedRequestUser(req: Request, res: Response): string | null {
  const appSecret = process.env.FB_APP_SECRET?.trim();
  if (!appSecret) {
    console.error("[pagebot] FB_APP_SECRET is not set: rejecting a Facebook callback");
    res.sendStatus(500);
    return null;
  }
  const data = parseSignedRequest(req.body?.signed_request, appSecret);
  if (!data) {
    res.status(400).json({ message: "Invalid signed_request" });
    return null;
  }
  return data.user_id;
}

// Someone removed PageBot in their Facebook settings: the Page tokens their login gave stop working
pagebotRouter.post(
  "/facebook/deauthorize",
  asyncHandler(async (req, res) => {
    const fbUserId = signedRequestUser(req, res);
    if (!fbUserId) return;
    const result = await PagebotShop.updateMany(
      { fbConnectedBy: fbUserId, fbPageId: { $exists: true } },
      {
        $set: {
          fbTokenError: "The person who connected this Page removed PageBot from their Facebook settings",
          fbTokenErrorAt: new Date(),
        },
      }
    );
    await PagebotShop.updateMany({ fbLoginUserId: fbUserId }, { $unset: { fbLoginPages: "", fbLoginPagesAt: "", fbLoginUserId: "" } });
    console.log(`[pagebot] Facebook user removed the app: ${result.modifiedCount} shop(s) need reconnecting`);
    res.sendStatus(200);
  })
);

/** Stops the webhook of each Page (a data deletion request). Never throws; returns how many worked. */
export async function unsubscribeAll(pages: { pageId: string; tokenEnc: string }[]): Promise<number> {
  const results = await Promise.allSettled(pages.map(async (p) => unsubscribePageFromApp(p.pageId, decryptToken(p.tokenEnc))));
  results.forEach((r, i) => {
    if (r.status === "rejected") console.warn(`[pagebot] could not unsubscribe Page ${pages[i].pageId} after a data deletion request: ${r.reason?.message}`);
  });
  return results.filter((r) => r.status === "fulfilled").length;
}

// Someone asked Facebook to delete the data PageBot got from their login: disconnect their Pages and
// delete the tokens. Facebook wants back a link where they can check it, and a confirmation code.
pagebotRouter.post(
  "/facebook/data-deletion",
  asyncHandler(async (req, res) => {
    const fbUserId = signedRequestUser(req, res);
    if (!fbUserId) return;
    // Read the tokens before they're deleted, to stop each Page's webhook after answering Facebook (B9)
    const connected = await PagebotShop.find({ fbConnectedBy: fbUserId, fbPageId: { $exists: true } }).select("fbPageId +fbPageAccessTokenEnc");
    const toUnsubscribe = connected
      .filter((shop) => shop.fbPageId && shop.fbPageAccessTokenEnc)
      .map((shop) => ({ pageId: shop.fbPageId!, tokenEnc: shop.fbPageAccessTokenEnc! }));
    const result = await PagebotShop.updateMany(
      { fbConnectedBy: fbUserId },
      {
        $unset: {
          fbPageId: "",
          fbPageName: "",
          fbPageAccessTokenEnc: "",
          fbConnectedAt: "",
          fbConnectedBy: "",
          fbTokenError: "",
          fbTokenErrorAt: "",
        },
      }
    );
    await PagebotShop.updateMany({ fbLoginUserId: fbUserId }, { $unset: { fbLoginPages: "", fbLoginPagesAt: "", fbLoginUserId: "" } });
    const code = crypto.randomBytes(8).toString("hex");
    await PagebotDataDeletion.create({ code, fbUserId, shopsDisconnected: result.modifiedCount });
    // The address Facebook reached us on (behind ngrok or a proxy it is the forwarded one)
    const proto = (req.get("x-forwarded-proto") || req.protocol).split(",")[0].trim();
    const base = (process.env.PAGEBOT_PUBLIC_URL || `${proto}://${req.get("host")}`).replace(/\/+$/, "");
    res.json({ url: `${base}/api/pagebot/facebook/data-deletion/${code}`, confirmation_code: code });
    // After answering, so Facebook isn't kept waiting. Best effort: if the person also removed the app
    // the tokens are already dead and Facebook dropped the subscription itself. Either way no shop has
    // the Page any more, so its webhook events are ignored.
    void unsubscribeAll(toUnsubscribe);
  })
);

// The status page Facebook links to
pagebotRouter.get(
  "/facebook/data-deletion/:code",
  asyncHandler(async (req, res) => {
    const request = /^[0-9a-f]{16}$/.test(req.params.code) ? await PagebotDataDeletion.findOne({ code: req.params.code }) : null;
    const body = request
      ? `<h1>Your data was deleted</h1>
<p>Confirmation code: <code>${request.code}</code></p>
<p>On ${request.createdAt.toUTCString()} PageBot deleted the Facebook Page access it got when you used
"Connect with Facebook": the Page tokens are gone and ${request.shopsDisconnected} shop(s) were disconnected
from their Facebook Page.</p>`
      : `<h1>Request not found</h1><p>Check the confirmation code Facebook gave you.</p>`;
    res
      .status(request ? 200 : 404)
      .type("html")
      .send(`<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>PageBot data deletion</title><style>body{font-family:system-ui,sans-serif;max-width:40rem;margin:3rem auto;padding:0 1rem;line-height:1.5}</style>
</head><body>${body}</body></html>`);
  })
);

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

/**
 * The message a failed call shows the owner (G23): our own and Facebook's explanations, but not a
 * network error's addresses or a database error's internals.
 */
export function clientMessage(error: any): string {
  if (error?.network || error?.isAxiosError) return "Could not reach Facebook or the AI service. Please try again.";
  if (/^Mongo|^Mongoose|CastError|ValidationError/.test(String(error?.name))) return "Something went wrong on our side. Please try again.";
  return String(error?.message || "Something went wrong. Please try again.");
}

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

/** How many items one page of the Inbox and Orders lists holds. */
export const PAGE_SIZES = { conversations: 100, messages: 200, orders: 200 };

/**
 * "Load more": `?before=<date>_<id>` (the last item already shown) gives the items after it in the list's
 * newest-first order. The id breaks ties between items with the same time. Undefined when the cursor is bad.
 */
/** Saved replies a shop can keep. */
export const MAX_QUICK_REPLIES = 30;

export function beforeCursor(before: unknown, field: string): Record<string, unknown> | undefined {
  if (before === undefined) return {};
  if (typeof before !== "string") return undefined;
  const cut = before.lastIndexOf("_");
  const at = new Date(before.slice(0, cut));
  const id = before.slice(cut + 1);
  if (cut < 1 || Number.isNaN(at.getTime()) || !mongoose.isValidObjectId(id)) return undefined;
  return { $or: [{ [field]: { $lt: at } }, { [field]: at, _id: { $lt: new mongoose.Types.ObjectId(id) } }] };
}

function badCursor(res: Response) {
  res.status(400).json({ message: "before: expected <date>_<id> of the last item shown" });
}

const shopFields = z.object({
  name: z.string().trim().min(1).max(120),
  businessInfo: z.string().max(10000),
  tone: z.string().max(1000),
  deliveryChargeInsideDhaka: z.number().int("Delivery charge must be whole taka").min(0).max(100000),
  deliveryChargeOutsideDhaka: z.number().int("Delivery charge must be whole taka").min(0).max(100000),
  deliveryTimeInfo: z.string().max(500),
  botEnabled: z.boolean(),
  maxQuantityPerItem: z.number().int().min(1).max(1000),
  quickReplies: z.array(z.string().trim().min(1).max(1000)).max(MAX_QUICK_REPLIES),
});

/** Shop fields as the dashboard names them, for messages. */
const SHOP_FIELD_NAMES: Record<string, string> = {
  name: "shop name",
  businessInfo: "business information",
  tone: "how the bot should talk",
  deliveryChargeInsideDhaka: "delivery charge inside Dhaka",
  deliveryChargeOutsideDhaka: "delivery charge outside Dhaka",
  deliveryTimeInfo: "delivery time",
  botEnabled: "bot on/off",
  maxQuantityPerItem: "most pieces per order",
  quickReplies: "saved replies",
};

/** Most shops one account may have, besides its demo shop (G18). */
export const MAX_SHOPS_PER_ACCOUNT = Number(process.env.PAGEBOT_MAX_SHOPS_PER_ACCOUNT) || 5;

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
    // The demo shop doesn't count: it is one per account and replaced, not added
    const owned = await PagebotShop.countDocuments({ ownerId: req.user!._id, isDemo: { $ne: true } });
    if (owned >= MAX_SHOPS_PER_ACCOUNT) {
      res.status(403).json({ message: `One account can have at most ${MAX_SHOPS_PER_ACCOUNT} shops. Delete one you don't use to add another.` });
      return;
    }
    res.status(201).json(await PagebotShop.create({ ...body, ownerId: req.user!._id }));
  })
);

// Fictional demo shop for testing in the playground; replaces this user's previous demo shop
shops.post(
  "/demo",
  asyncHandler(async (req, res) => {
    try {
      res.status(201).json(await createDemoShop(req.user!._id));
    } catch (error) {
      if (!(error instanceof DemoShopConnectedError)) throw error;
      res.status(409).json({ message: error.message });
    }
  })
);

shops.get("/:shopId", loadShop, (req: ShopRequest, res) => {
  res.json(req.shop);
});

// The Home screen and the menu counts: what needs the owner, today's numbers, stock, setup progress
shops.get(
  "/:shopId/summary",
  loadShop,
  asyncHandler(async (req: ShopRequest, res) => {
    res.json(await shopSummary(req.shop!));
  })
);

/** Most live connections one shop may hold (tabs and devices of its owner). */
export const MAX_LIVE_CONNECTIONS = 20;
/**
 * Most live connections one account may hold across all its shops, on this server (G18). Without
 * it, five shops (or more accounts) each allowed 20 streams add up to many open connections.
 */
export const MAX_LIVE_PER_ACCOUNT = 10;
const liveByUser = new Map<string, number>();
/** A comment line this often keeps proxies (and phones on mobile data) from closing a quiet stream. */
export const LIVE_HEARTBEAT_MS = 25_000;

// Live updates (server-sent events): "message", "conversation" and "order" events with ids only, for the
// dashboard to reload what it shows. Read with fetch (not EventSource) so the login travels in the
// Authorization header, never in the address.
shops.get(
  "/:shopId/events",
  loadShop,
  (req: ShopRequest, res) => {
    const shopId = String(req.shop!._id);
    const userId = String(req.user!._id);
    if (listenerCount(shopId) >= MAX_LIVE_CONNECTIONS) {
      res.status(429).json({ message: "Too many open dashboards for this shop. Close some tabs." });
      return;
    }
    if ((liveByUser.get(userId) || 0) >= MAX_LIVE_PER_ACCOUNT) {
      res.status(429).json({ message: "Too many open dashboards on this account. Close some tabs." });
      return;
    }
    liveByUser.set(userId, (liveByUser.get(userId) || 0) + 1);
    res.writeHead(200, {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no", // nginx: send each event at once
    });
    res.write("retry: 5000\n\n");
    const send = (event: LiveEvent) => res.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
    const unsubscribe = subscribe(shopId, send);
    const heartbeat = setInterval(() => res.write(": still here\n\n"), LIVE_HEARTBEAT_MS);
    heartbeat.unref();
    req.on("close", () => {
      clearInterval(heartbeat);
      unsubscribe();
      const left = (liveByUser.get(userId) || 1) - 1;
      if (left > 0) liveByUser.set(userId, left);
      else liveByUser.delete(userId);
    });
  }
);

shops.patch(
  "/:shopId",
  loadShop,
  asyncHandler(async (req: ShopRequest, res) => {
    const parsed = parse(shopFields.partial().extend({ previous: shopFields.partial().optional() }), req.body, res);
    if (!parsed) return;
    const { previous, ...body } = parsed;
    // The dashboard sends what the changed fields were when it loaded them. If one changed since (another
    // tab or device), nothing is saved: the owner sees the newest values and decides.
    const changedMeanwhile = Object.entries(previous ?? {}).filter(
      ([key, value]) => JSON.stringify((req.shop as any)[key] ?? null) !== JSON.stringify(value ?? null)
    );
    if (changedMeanwhile.length) {
      res.status(409).json({
        message: `It was changed on another tab or device meanwhile (${changedMeanwhile.map(([k]) => SHOP_FIELD_NAMES[k] ?? k).join(", ")}). The newest values are shown now: check them and save again to keep yours.`,
        shop: req.shop,
      });
      return;
    }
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
    // An unreadable token (the encryption key changed) must not stop the delete (B3)
    const token = shop?.fbPageAccessTokenEnc ? tryDecryptToken(shop.fbPageAccessTokenEnc) : undefined;
    if (shop?.fbPageId && token) await unsubscribePageFromApp(shop.fbPageId, token).catch(() => undefined);
    await deleteShopData(req.shop!._id, {});
    res.status(204).end();
  })
);

// --- Facebook Page connection --------------------------------------------------------------

export const PAGE_IN_ANOTHER_SHOP =
  "This Facebook Page is connected to another PageBot shop, and that shop's access to it still works. Its owner must disconnect it first.";

/**
 * True when a shop can no longer use its Page: Facebook already refused its token, the token can't be
 * read, or Facebook refuses it now. A network error or anything else counts as still working.
 */
async function pageAccessIsDead(shop: IPagebotShop): Promise<boolean> {
  if (shop.fbTokenError) return true;
  const token = shop.fbPageAccessTokenEnc ? tryDecryptToken(shop.fbPageAccessTokenEnc) : undefined;
  if (!token || !shop.fbPageId) return true;
  try {
    await getPageInfo(shop.fbPageId, token);
    return false;
  } catch (error: any) {
    if (!isDeadTokenError(error)) return false;
    await PagebotShop.updateOne(
      { _id: shop._id, fbTokenError: { $exists: false } },
      { fbTokenError: error?.message || "Facebook rejected the Page token", fbTokenErrorAt: new Date() }
    );
    return true;
  }
}

/**
 * Connects a Page to the shop: checks the token belongs to that Page, subscribes the Page to our
 * webhook and saves the token encrypted. Shared by "Connect with Facebook" and the pasted-token form.
 */
async function connectPage(shop: IPagebotShop, pageId: string, token: string, res: Response, connectedBy?: string): Promise<void> {
  // A Page belongs to one shop. Another shop may give it up only if its access to the Page is gone
  // (e.g. someone who left connected it, then lost their role): then whoever manages the Page now takes it.
  const taken = await PagebotShop.findOne({ fbPageId: pageId, _id: { $ne: shop._id } }).select("+fbPageAccessTokenEnc");
  if (taken && !(await pageAccessIsDead(taken))) {
    res.status(409).json({ message: PAGE_IN_ANOTHER_SHOP });
    return;
  }
  let page: { id: string; name: string };
  try {
    page = await getPageInfo(pageId, token);
    if (page.id !== pageId) throw new Error("The token does not belong to this Page");
    await subscribePageToApp(pageId, token);
  } catch (error: any) {
    res.status(400).json({ message: clientMessage(error) });
    return;
  }
  if (taken) {
    // The new connector proved they manage the Page: the old shop lets it go (its chats and orders stay)
    await PagebotShop.updateOne(
      { _id: taken._id, fbPageId: pageId },
      {
        $set: { fbPageLostAt: new Date(), fbPageLostReason: `"${page.name}" was connected to another PageBot shop by someone who manages the Page, because this shop's access to it had stopped working.` },
        $unset: { fbPageId: 1, fbPageName: 1, fbPageAccessTokenEnc: 1, fbConnectedAt: 1, fbConnectedBy: 1 },
      }
    );
    console.log(`[pagebot] Page ${pageId} moved from shop ${taken._id} (dead token) to shop ${shop._id}`);
  }
  const previous = await PagebotShop.findById(shop._id).select("+fbPageAccessTokenEnc");
  try {
    await PagebotShop.updateOne(
      { _id: shop._id },
      {
        $set: {
          fbPageId: page.id,
          fbPageName: page.name,
          fbPageAccessTokenEnc: encryptToken(token),
          fbConnectedAt: new Date(),
          ...(connectedBy && { fbConnectedBy: connectedBy }),
        },
        $unset: {
          fbTokenError: "",
          fbTokenErrorAt: "",
          fbPageLostAt: "",
          fbPageLostReason: "",
          fbLoginPages: "",
          fbLoginPagesAt: "",
          fbLoginUserId: "",
          ...(!connectedBy && { fbConnectedBy: "" }),
        },
      }
    );
  } catch (error: any) {
    // Two shops connecting the same Page at the same moment: both passed the check above, and the
    // unique index lets only one win (B8). The Page's webhook subscription is the winner's too, so leave it.
    if (error?.code !== 11000) throw error;
    res.status(409).json({ message: PAGE_IN_ANOTHER_SHOP });
    return;
  }
  // Switched to another Page: stop the old one's webhook (only now that the new one is saved)
  const previousToken = previous?.fbPageAccessTokenEnc ? tryDecryptToken(previous.fbPageAccessTokenEnc) : undefined;
  if (previous?.fbPageId && previous.fbPageId !== pageId && previousToken) {
    await unsubscribePageFromApp(previous.fbPageId, previousToken).catch(() => undefined);
  }
  res.json(await PagebotShop.findById(shop._id));
}

// Advanced fallback: a Page ID and Page token pasted by hand (from the Graph API Explorer)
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
    // A token from our own login flow is ours already; a pasted one is checked with Facebook first
    try {
      await checkPageToken(body.pageId, body.pageAccessToken);
    } catch (error: any) {
      res.status(400).json({ message: clientMessage(error) });
      return;
    }
    await connectPage(req.shop!, body.pageId, body.pageAccessToken, res);
  })
);

// --- Connect with Facebook (Facebook Login for Business) --------------------------------------
//
// 1. GET  /:shopId/facebook/login       → the Facebook login dialog's URL (with a signed state)
// 2. Facebook sends the owner back to FRONTEND_URL/pagebot/facebook-callback?code=...&state=...
// 3. POST /facebook/callback {code,state} → exchanges the code, keeps the owner's Pages for 15 min
// 4. POST /:shopId/facebook/pages/:pageId → connects the chosen Page
// Page tokens stay on the server (encrypted); the browser only sees Page ids and names.

const LOGIN_PAGES_MS = 15 * 60 * 1000;

/**
 * Deletes the Page tokens a "Connect with Facebook" login left waiting once its 15 minutes are up
 * (B6). They are encrypted and no longer used, but there is no reason to keep tokens around.
 * Runs at startup and every few minutes (see index.ts). Returns how many shops were cleaned.
 */
export async function clearExpiredLoginPages(now = Date.now()): Promise<number> {
  const result = await PagebotShop.updateMany(
    { fbLoginPagesAt: { $lt: new Date(now - LOGIN_PAGES_MS) } },
    { $unset: { fbLoginPages: "", fbLoginPagesAt: "", fbLoginUserId: "" } }
  );
  return result.modifiedCount;
}
/** Facebook's role tasks: a Page the owner can't send messages from is useless to the bot. */
const canMessageFrom = (tasks: string[]) => !tasks.length || tasks.includes("MESSAGING");
const facebookRedirectUri = () => `${(process.env.FRONTEND_URL || "http://localhost:3000").replace(/\/+$/, "")}/pagebot/facebook-callback`;

type LoginState = { shopId: string; uid: string; purpose: string };

/**
 * The login step's `state` is signed with a key of its own (B10), derived from JWT_SECRET under a
 * fixed label: a dashboard login token can't pass as a state, and a state can't pass as a login
 * token (it isn't signed with JWT_SECRET itself). No extra setting needed.
 */
const LOGIN_STATE_AUDIENCE = "pagebot-fb-login";
function loginStateKey(): string {
  const secret = process.env.JWT_SECRET;
  if (!secret) throw new Error("JWT_SECRET must be set");
  return crypto.createHmac("sha256", secret).update("pagebot-fb-login-state-v1").digest("hex");
}

/** For tests: a state as the login link would carry it. */
export const signLoginState = (state: LoginState, expiresIn: jwt.SignOptions["expiresIn"] = "15m") =>
  jwt.sign(state, loginStateKey(), { expiresIn, audience: LOGIN_STATE_AUDIENCE, algorithm: "HS256" });

shops.get(
  "/:shopId/facebook/login",
  loadShop,
  (req: ShopRequest, res) => {
    const configId = process.env.PAGEBOT_FB_LOGIN_CONFIG_ID?.trim();
    if (!configId || !process.env.FB_APP_ID?.trim()) {
      res.status(503).json({ message: "Connect with Facebook is not set up on this server (FB_APP_ID and PAGEBOT_FB_LOGIN_CONFIG_ID)" });
      return;
    }
    const state = jwt.sign(
      { shopId: String(req.shop!._id), uid: String(req.user!._id), purpose: "pagebot-fb-login" },
      loginStateKey(),
      { expiresIn: "15m", audience: LOGIN_STATE_AUDIENCE, algorithm: "HS256" }
    );
    res.json({ url: loginDialogUrl(configId, facebookRedirectUri(), state) });
  }
);

shops.post(
  "/facebook/callback",
  asyncHandler(async (req, res) => {
    const body = parse(z.object({ code: z.string().min(1), state: z.string().min(1) }), req.body, res);
    if (!body) return;
    let state: LoginState;
    try {
      state = jwt.verify(body.state, loginStateKey(), { audience: LOGIN_STATE_AUDIENCE, algorithms: ["HS256"] }) as LoginState;
    } catch {
      res.status(400).json({ message: "This Facebook login has expired. Click Connect with Facebook again." });
      return;
    }
    // The login must have been started by this same PageBot account
    if (state.purpose !== "pagebot-fb-login" || state.uid !== String(req.user!._id)) {
      res.status(403).json({ message: "This Facebook login was started from another PageBot account" });
      return;
    }
    const shop = await PagebotShop.findOne({ _id: state.shopId, ownerId: req.user!._id });
    if (!shop) {
      res.status(404).json({ message: "Shop not found in your account" });
      return;
    }
    let pages;
    let fbUserId: string;
    try {
      const userToken = await userTokenFromCode(body.code, facebookRedirectUri());
      [pages, fbUserId] = await Promise.all([listManagedPages(userToken), facebookUserId(userToken)]);
    } catch (error: any) {
      res.status(400).json({ message: clientMessage(error) });
      return;
    }
    const waiting = pages.map((p) => ({
      id: p.id,
      name: p.name,
      tokenEnc: encryptToken(p.accessToken),
      ...(p.pictureUrl && { pictureUrl: p.pictureUrl }),
      canMessage: canMessageFrom(p.tasks),
    }));
    await PagebotShop.updateOne({ _id: shop._id }, { fbLoginPages: waiting, fbLoginPagesAt: new Date(), fbLoginUserId: fbUserId });
    res.json({ shopId: String(shop._id), pages: await loginPagesForBrowser(shop._id) });
  })
);

/** The waiting Pages as the browser may see them (no tokens), and which shop each is already in. */
async function loginPagesForBrowser(shopId: mongoose.Types.ObjectId) {
  const shop = await PagebotShop.findById(shopId).select("+fbLoginPages +fbLoginPagesAt");
  if (!shop?.fbLoginPages || !shop.fbLoginPagesAt || Date.now() - shop.fbLoginPagesAt.getTime() > LOGIN_PAGES_MS) return [];
  const ids = shop.fbLoginPages.map((p) => p.id);
  // A Page whose other shop already lost access (dead token) can be picked: connecting takes it over
  const elsewhere = await PagebotShop.find({ fbPageId: { $in: ids }, _id: { $ne: shopId }, fbTokenError: { $exists: false } }).select("fbPageId");
  const taken = new Set(elsewhere.map((s) => s.fbPageId));
  return shop.fbLoginPages.map((p) => ({
    id: p.id,
    name: p.name,
    ...(p.pictureUrl && { pictureUrl: p.pictureUrl }),
    canMessage: p.canMessage,
    inAnotherShop: taken.has(p.id),
  }));
}

shops.get(
  "/:shopId/facebook/pages",
  loadShop,
  asyncHandler(async (req: ShopRequest, res) => {
    res.json(await loginPagesForBrowser(req.shop!._id));
  })
);

shops.post(
  "/:shopId/facebook/pages/:pageId",
  loadShop,
  asyncHandler(async (req: ShopRequest, res) => {
    const shop = await PagebotShop.findById(req.shop!._id).select("+fbLoginPages +fbLoginPagesAt +fbLoginUserId");
    const fresh = shop?.fbLoginPagesAt && Date.now() - shop.fbLoginPagesAt.getTime() <= LOGIN_PAGES_MS;
    const page = fresh ? shop!.fbLoginPages?.find((p) => p.id === req.params.pageId) : undefined;
    if (!page) {
      res.status(404).json({ message: "That Page is not in your latest Facebook login. Click Connect with Facebook again." });
      return;
    }
    if (!page.canMessage) {
      res.status(400).json({ message: "Your role on this Page can't send messages. A Page admin must connect it." });
      return;
    }
    const loginToken = tryDecryptToken(page.tokenEnc);
    if (!loginToken) {
      res.status(400).json({ message: "This Facebook login can't be used any more. Click Connect with Facebook again." });
      return;
    }
    await connectPage(req.shop!, page.id, loginToken, res, shop!.fbLoginUserId);
  })
);

shops.delete(
  "/:shopId/facebook",
  loadShop,
  asyncHandler(async (req: ShopRequest, res) => {
    const shop = await PagebotShop.findById(req.shop!._id).select("+fbPageAccessTokenEnc");
    const token = shop?.fbPageAccessTokenEnc ? tryDecryptToken(shop.fbPageAccessTokenEnc) : undefined;
    if (shop?.fbPageId && token) await unsubscribePageFromApp(shop.fbPageId, token).catch(() => undefined);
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
  // Whole taka only: decimals gave totals like ৳1499.9699999999998
  price: z.number().int("Price must be whole taka").min(0),
  sizes: z.array(z.string().trim().min(1).max(40)).max(30).default([]),
  colors: z.array(z.string().trim().min(1).max(40)).max(30).default([]),
  stock: z.number().int().min(0).default(0),
  // Optional stock per size/color; when given (not empty), `stock` becomes its sum
  variantStock: z
    .array(
      z.object({
        size: z.string().trim().max(40).default(""),
        color: z.string().trim().max(40).default(""),
        stock: z.number().int().min(0).max(1_000_000),
      })
    )
    .max(300)
    .optional(),
  // Checked again when fetched (see safeFetch.ts); this gives the owner a clear message up front
  imageUrls: z
    .array(
      z
        .string()
        .trim()
        .url()
        .superRefine((link, ctx) => {
          const reason = unsafeUrlReason(link);
          if (reason) ctx.addIssue({ code: z.ZodIssueCode.custom, message: reason });
        })
    )
    .max(10)
    .default([]),
  active: z.boolean().default(true),
});

type VariantStockInput = { size?: string; color?: string; stock: number }[];
type VariantStock = { size: string; color: string; stock: number }[];

/**
 * Keeps only real size/color pairs of the product (a size/color the owner removed drops out), once
 * each, written exactly as in the product's lists so orders match them.
 */
function cleanVariantStock(list: VariantStockInput, sizes: string[], colors: string[]): VariantStock {
  const canonical = (value: string, allowed: string[]) =>
    allowed.length ? allowed.find((a) => a.toLowerCase() === value.toLowerCase()) : value ? undefined : "";
  const seen = new Map<string, { size: string; color: string; stock: number }>();
  for (const entry of list) {
    const size = canonical(entry.size || "", sizes);
    const color = canonical(entry.color || "", colors);
    if (size === undefined || color === undefined) continue;
    seen.set(`${size}|${color}`, { size, color, stock: entry.stock });
  }
  return [...seen.values()];
}
const stockTotal = (list: VariantStockInput) => list.reduce((sum, v) => sum + v.stock, 0);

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
    if (body.variantStock) {
      body.variantStock = cleanVariantStock(body.variantStock, body.sizes ?? [], body.colors ?? []);
      if (body.variantStock.length) body.stock = stockTotal(body.variantStock);
    }
    res.status(201).json(await PagebotProduct.create({ ...body, shopId: req.shop!._id }));
  })
);

shops.patch(
  "/:shopId/products/:productId",
  loadShop,
  asyncHandler(async (req: ShopRequest, res) => {
    // expectedStock: the stock the owner saw when the edit form opened. The bot may have sold some
    // since; saving the old number would put those pieces back and oversell.
    // expectedVariantStock: the stock per size/color then. The total alone missed a sold M/Red plus a
    // returned L/Red (same total): saving then put back a sold piece and lost the returned one (G10).
    const parsed = parse(
      productFields.partial().extend({
        expectedStock: z.number().int().min(0).optional(),
        expectedVariantStock: z
          .array(z.object({ size: z.string().max(40).default(""), color: z.string().max(40).default(""), stock: z.number().int() }).passthrough())
          .max(300)
          .optional(),
      }),
      req.body,
      res
    );
    if (!parsed) return;
    const { expectedStock, expectedVariantStock, ...body } = parsed;
    if (!mongoose.isValidObjectId(req.params.productId)) {
      res.status(404).json({ message: "Product not found" });
      return;
    }
    if (body.variantStock) {
      const existing = await PagebotProduct.findOne({ _id: req.params.productId, shopId: req.shop!._id }).select("sizes colors");
      if (!existing) {
        res.status(404).json({ message: "Product not found" });
        return;
      }
      body.variantStock = cleanVariantStock(body.variantStock, body.sizes ?? existing.sizes, body.colors ?? existing.colors);
      if (body.variantStock.length) body.stock = stockTotal(body.variantStock);
    }
    const stockChanges = body.stock !== undefined || body.variantStock !== undefined;
    const filter: Record<string, unknown> = {
      _id: req.params.productId,
      shopId: req.shop!._id,
      ...(stockChanges && expectedStock !== undefined ? { stock: expectedStock } : {}),
    };
    if (stockChanges && expectedVariantStock) {
      const now = await PagebotProduct.findOne({ _id: req.params.productId, shopId: req.shop!._id }).select("variantStock updatedAt");
      const asText = (list: { size?: string; color?: string; stock: number }[]) =>
        list.map((v) => `${v.size || ""}|${v.color || ""}|${v.stock}`).sort().join(",");
      // Changed per size/color: no match, so the 409 below. Same: save only if nothing moved since (an
      // order takes stock with an update, which also moves updatedAt)
      if (now && asText(now.variantStock || []) !== asText(expectedVariantStock)) filter._id = null;
      else if (now) filter.updatedAt = now.updatedAt;
    }
    const product = await PagebotProduct.findOneAndUpdate(filter, body, { new: true, runValidators: true });
    if (!product) {
      const current = await PagebotProduct.findOne({ _id: req.params.productId, shopId: req.shop!._id }).select("stock variantStock");
      if (current) {
        res.status(409).json({
          message: `The stock changed to ${current.stock} since you opened this product (orders came in). Nothing was saved: check the stock and save again.`,
          stock: current.stock,
          variantStock: current.variantStock,
        });
        return;
      }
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
    const after = beforeCursor(req.query.before, "lastMessageAt");
    if (!after) return badCursor(res);
    // ?view= (all, needs_you, bot, paused) and ?q= (customer name or an order's phone number)
    const view = (req.query.view ?? "all") as InboxView;
    const q = searchText(req.query.q);
    if (!INBOX_VIEWS.includes(view) || q === undefined) {
      res.status(400).json({ message: `view: one of ${INBOX_VIEWS.join(", ")}; q: up to ${MAX_SEARCH} characters` });
      return;
    }
    const search = await inboxSearchFilter(req.shop!._id, q);
    res.json(
      await PagebotConversation.find({ shopId: req.shop!._id, $and: [after, inboxViewFilter(view), search] })
        .sort({ lastMessageAt: -1, _id: -1 })
        .limit(PAGE_SIZES.conversations)
    );
  })
);

// How many chats each Inbox view has (the numbers on its tabs)
shops.get(
  "/:shopId/conversations/counts",
  loadShop,
  asyncHandler(async (req: ShopRequest, res) => {
    const counts = await Promise.all(
      INBOX_VIEWS.map((view) => PagebotConversation.countDocuments({ shopId: req.shop!._id, ...inboxViewFilter(view) }))
    );
    res.json(Object.fromEntries(INBOX_VIEWS.map((view, i) => [view, counts[i]])));
  })
);

// One chat, for a link straight to it (Home, Orders) when it isn't in the Inbox list's first page or view
shops.get(
  "/:shopId/conversations/:conversationId",
  loadShop,
  asyncHandler(async (req: ShopRequest, res) => {
    const conversation = mongoose.isValidObjectId(req.params.conversationId)
      ? await PagebotConversation.findOne({ _id: req.params.conversationId, shopId: req.shop!._id })
      : null;
    if (!conversation) {
      res.status(404).json({ message: "Conversation not found" });
      return;
    }
    res.json(conversation);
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
    // The newest page, or with ?before= the page of older messages before it
    const older = beforeCursor(req.query.before, "createdAt");
    if (!older) return badCursor(res);
    const messages = await PagebotMessage.find({
      shopId: req.shop!._id,
      conversationId: req.params.conversationId,
      $and: [{ $or: [{ text: { $ne: "" } }, { "attachments.0": { $exists: true } }] }, older],
    })
      .sort({ createdAt: -1, _id: -1 })
      .limit(PAGE_SIZES.messages)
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
      // Either way the bot's 📋 review is dropped: the owner may have agreed on something else with the customer
      body.botPaused
        ? { botPaused: true, autoResumeAt: null, pendingOrder: null, takenOverAt: new Date() }
        : {
            botPaused: false,
            needsHuman: false,
            handoffReason: "",
            aiFailed: false,
            offTopicStrikes: 0,
            botStoppedOffTopic: false,
            autoResumeAt: null,
            pendingOrder: null,
          },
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
      res.status(400).json({ message: clientMessage(error) });
    }
  })
);

// --- Orders --------------------------------------------------------------------------------

shops.get(
  "/:shopId/orders",
  loadShop,
  asyncHandler(async (req: ShopRequest, res) => {
    const after = beforeCursor(req.query.before, "createdAt");
    if (!after) return badCursor(res);
    // ?status= (a status, or "closed" for cancelled + returned), ?q= (code, phone or name),
    // ?conversationId= (one customer's orders, for the Inbox)
    const tab = req.query.status as OrderTab | undefined;
    const q = searchText(req.query.q);
    const conversationId = req.query.conversationId;
    if (
      (tab !== undefined && !ORDER_TABS.includes(tab)) ||
      q === undefined ||
      (conversationId !== undefined && (typeof conversationId !== "string" || !mongoose.isValidObjectId(conversationId)))
    ) {
      res.status(400).json({ message: `status: one of ${ORDER_TABS.join(", ")}; q: up to ${MAX_SEARCH} characters; conversationId: an id` });
      return;
    }
    const orders = await PagebotOrder.find({
      shopId: req.shop!._id,
      ...(conversationId ? { conversationId } : {}),
      $and: [after, orderTabFilter(tab), orderSearchFilter(q)],
    })
      .sort({ createdAt: -1, _id: -1 })
      .limit(PAGE_SIZES.orders);
    res.json(await withPhoneHistory(req.shop!._id, orders));
  })
);

// How many orders each status has (the numbers on the Orders tabs)
shops.get(
  "/:shopId/orders/counts",
  loadShop,
  asyncHandler(async (req: ShopRequest, res) => {
    const groups = await PagebotOrder.aggregate<{ _id: string; n: number }>([
      { $match: { shopId: req.shop!._id } },
      { $group: { _id: "$status", n: { $sum: 1 } } },
    ]);
    const counts: Record<string, number> = Object.fromEntries(PAGEBOT_ORDER_STATUSES.map((s) => [s, 0]));
    for (const g of groups) counts[g._id] = g.n;
    res.json({ ...counts, closed: counts.cancelled + counts.returned, all: groups.reduce((sum, g) => sum + g.n, 0) });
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
    if (body.status === "cancelled" && !OWNER_CANCELLABLE.includes(order.status)) {
      res.status(400).json({ message: `A ${order.status} order has left the shop. Mark it returned when it comes back.` });
      return;
    }
    if (body.status === "returned" && !["shipped", "delivered"].includes(order.status)) {
      res.status(400).json({ message: "Only a shipped or delivered order can be marked returned. Cancel it instead." });
      return;
    }
    // Orders only move forward: the customer was already told "shipped", so it can't become "pending" again
    const forwardFrom = statusesBefore(body.status);
    if (forwardFrom && !forwardFrom.includes(order.status)) {
      res.status(400).json({ message: `A ${order.status} order can't go back to ${body.status}.` });
      return;
    }
    // One database step each, so a change can't race with a cancel (e.g. by the customer via the bot)
    const updated =
      body.status === "cancelled"
        ? await cancelOrder(req.shop!._id, order._id, "owner")
        : body.status === "returned"
          ? await returnOrder(req.shop!._id, order._id)
          : await PagebotOrder.findOneAndUpdate(
              // Only from an earlier status: a change made meanwhile (another tab, the bot) is not undone
              { _id: order._id, shopId: req.shop!._id, status: { $in: forwardFrom ?? [] } },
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

/** The usual path of an order. Cancelled and returned are side exits, checked on their own. */
export const ORDER_PATH = ["pending", "confirmed", "shipped", "delivered"] as const;
/** The statuses an order can move to `status` from (earlier on the path), or null for a side exit. */
function statusesBefore(status: string): string[] | null {
  const i = (ORDER_PATH as readonly string[]).indexOf(status);
  return i < 0 ? null : ORDER_PATH.slice(0, i);
}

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
      reviewId: z.string().max(60).optional(),
      reviewedAt: z.string().max(40).optional(),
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

/**
 * Each playground message costs a Gemini call, so one account may send only so many (B2). Counted
 * in memory per PageBot account: enough for a single server; it resets when the server restarts.
 */
export const PLAYGROUND_LIMITS = [
  { windowMs: 60 * 1000, max: 20, label: "a minute" },
  { windowMs: 60 * 60 * 1000, max: 300, label: "an hour" },
];
const playgroundSends = new Map<string, number[]>();

/** Test hook: forget every account's count. */
export const resetPlaygroundLimit = () => playgroundSends.clear();

function playgroundLimit(req: ShopRequest, res: Response, next: NextFunction): void {
  const key = String(req.user!._id);
  const now = Date.now();
  const longest = Math.max(...PLAYGROUND_LIMITS.map((l) => l.windowMs));
  const sent = (playgroundSends.get(key) || []).filter((t) => now - t < longest);
  for (const limit of PLAYGROUND_LIMITS) {
    const inWindow = sent.filter((t) => now - t < limit.windowMs);
    if (inWindow.length >= limit.max) {
      const retryAfter = Math.ceil((inWindow[0] + limit.windowMs - now) / 1000);
      playgroundSends.set(key, sent);
      res.setHeader("Retry-After", String(retryAfter));
      res.status(429).json({ message: `Too many test messages: at most ${limit.max} in ${limit.label}. Try again in ${retryAfter} seconds.` });
      return;
    }
  }
  sent.push(now);
  playgroundSends.set(key, sent);
  // Drop accounts with nothing left in the window now and then, so the map can't keep growing
  if (playgroundSends.size > 1000) {
    for (const [k, times] of playgroundSends) if (!times.some((t) => now - t < longest)) playgroundSends.delete(k);
  }
  next();
}

/** The playground's photos come as base64; index.ts leaves this body unread so it is read only here. */
export const PLAYGROUND_BODY_LIMIT = "15mb";

shops.post(
  "/:shopId/playground",
  loadShop,
  playgroundLimit,
  express.json({ limit: PLAYGROUND_BODY_LIMIT }),
  asyncHandler(async (req: ShopRequest, res) => {
    const body = parse(playgroundBody, req.body, res);
    if (!body) return;
    // "Test the bot" step of the setup checklist: only the first try is written down
    if (!req.shop!.playgroundUsedAt) {
      await PagebotShop.updateOne({ _id: req.shop!._id, playgroundUsedAt: { $exists: false } }, { playgroundUsedAt: new Date() });
    }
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
      res.status(502).json({ message: error?.response?.data?.error?.message || clientMessage(error) });
    }
  })
);

pagebotRouter.use("/shops", shops);
