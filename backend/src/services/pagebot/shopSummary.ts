import { IPagebotShop } from "../../models/pagebotShopModel";
import { PagebotProduct } from "../../models/pagebotProductModel";
import { PagebotConversation } from "../../models/pagebotConversationModel";
import { PagebotOrder } from "../../models/pagebotOrderModel";

/**
 * What the dashboard's Home screen and menu counts show: what needs the owner now, today's numbers,
 * stock to refill, and how far the shop's setup is. One request, small answers (at most 5 items a list).
 */

/** A product with this many pieces or fewer (but some) is "running low". */
export const LOW_STOCK = 3;
/** Business information shorter than this is not filled in yet (the bot needs facts to answer). */
export const MIN_BUSINESS_INFO = 40;
const LIST = 5;

/** Midnight in Bangladesh (UTC+6, no daylight saving), as a date: "today" for the shop. */
export function dhakaDayStart(now = Date.now()): Date {
  const OFFSET = 6 * 60 * 60 * 1000;
  const DAY = 24 * 60 * 60 * 1000;
  return new Date(Math.floor((now + OFFSET) / DAY) * DAY - OFFSET);
}

export async function shopSummary(shop: IPagebotShop, now = Date.now()) {
  const shopId = shop._id;
  const today = dhakaDayStart(now);
  // Test orders from the playground are not real business: left out of Home
  const realOrders = { shopId, source: "messenger" };
  const needsYouFilter = { shopId, $or: [{ needsHuman: true }, { aiFailed: true }] };
  const lowFilter = { shopId, active: true, stock: { $gt: 0, $lte: LOW_STOCK } };
  const outFilter = { shopId, active: true, stock: { $lte: 0 } };

  const [needsYouCount, needsYou, pendingCount, pending, todayOrders, chatsToday, outCount, out, lowCount, low, activeProducts, testOrder] =
    await Promise.all([
      PagebotConversation.countDocuments(needsYouFilter),
      PagebotConversation.find(needsYouFilter)
        .sort({ lastMessageAt: -1 })
        .limit(LIST)
        .select("customerName psid lastMessagePreview lastMessageAt handoffReason aiFailed"),
      PagebotOrder.countDocuments({ ...realOrders, status: "pending" }),
      PagebotOrder.find({ ...realOrders, status: "pending" })
        .sort({ createdAt: -1 })
        .limit(LIST)
        .select("code customerName total createdAt items"),
      PagebotOrder.find({ ...realOrders, createdAt: { $gte: today }, status: { $ne: "cancelled" } }).select("total"),
      PagebotConversation.countDocuments({ shopId, lastMessageAt: { $gte: today } }),
      PagebotProduct.countDocuments(outFilter),
      PagebotProduct.find(outFilter).sort({ updatedAt: -1 }).limit(LIST).select("name stock imageUrls"),
      PagebotProduct.countDocuments(lowFilter),
      PagebotProduct.find(lowFilter).sort({ stock: 1 }).limit(LIST).select("name stock imageUrls"),
      PagebotProduct.countDocuments({ shopId, active: true }),
      // Shops from before playgroundUsedAt existed: a playground test order shows the bot was tried
      shop.playgroundUsedAt ? null : PagebotOrder.exists({ shopId, source: "playground" }),
    ]);

  const pageConnected = Boolean(shop.fbPageId && !shop.fbTokenError);
  return {
    counts: { needsYou: needsYouCount, pendingOrders: pendingCount },
    needsYou,
    pendingOrders: pending,
    today: {
      orders: todayOrders.length,
      sales: todayOrders.reduce((sum, o) => sum + (o.total || 0), 0),
      chats: chatsToday,
    },
    stock: { outCount, out, lowCount, low },
    setup: {
      businessInfo: (shop.businessInfo || "").trim().length >= MIN_BUSINESS_INFO,
      products: activeProducts,
      pageConnected,
      tested: Boolean(shop.playgroundUsedAt || testOrder),
      botOn: Boolean(shop.botEnabled && pageConnected),
    },
  };
}
