import mongoose from "mongoose";
import { PagebotProduct } from "../../models/pagebotProductModel";
import { PagebotConversation, PagebotMessage } from "../../models/pagebotConversationModel";
import { PagebotOrder } from "../../models/pagebotOrderModel";
import { PagebotShop } from "../../models/pagebotShopModel";
import { PagebotShopDeletion } from "../../models/pagebotShopDeletionModel";
import { deleteShopMedia } from "./mediaStore";

/**
 * Deletes a shop's products, chats, orders and stored files (B5). Used when a shop is deleted and
 * when the demo shop is replaced. Pass `shopFilter` to delete the shop record too, only if it still
 * matches (the demo reset keeps a shop whose Page was connected meanwhile).
 *
 * Order matters:
 * - The shop lets go of its Page first, so webhook events that arrive during the delete find no
 *   shop and save nothing (a bot turn already running also stops at its next look-up).
 * - The messages go before the files. A copy that finished before its message was deleted is caught
 *   by the file delete; a copy that finishes later finds its message gone and deletes its own file.
 * - A record is kept so the hourly sweep deletes anything saved during the delete anyway, and the
 *   files again if storage was down now (sweepDeletedShops).
 */
export async function deleteShopData(
  shopId: mongoose.Types.ObjectId,
  shopFilter?: Record<string, unknown>
): Promise<void> {
  if (shopFilter) {
    await PagebotShop.updateOne(
      { _id: shopId, ...shopFilter },
      { $unset: { fbPageId: 1, fbPageName: 1, fbPageAccessTokenEnc: 1, fbConnectedAt: 1 } }
    );
  }
  await deleteRecords(shopId);
  const filesGone = await deleteShopMedia(shopId);
  if (shopFilter) {
    const removed = await PagebotShop.deleteOne({ _id: shopId, ...shopFilter });
    if (removed.deletedCount) {
      await PagebotShopDeletion.updateOne(
        { shopId },
        { $setOnInsert: { shopId }, ...(filesGone ? {} : { $inc: { failedSweeps: 1 } }) },
        { upsert: true }
      );
    }
  }
}

function deleteRecords(shopId: mongoose.Types.ObjectId) {
  return Promise.all([
    PagebotProduct.deleteMany({ shopId }),
    PagebotMessage.deleteMany({ shopId }),
    PagebotConversation.deleteMany({ shopId }),
    PagebotOrder.deleteMany({ shopId }),
  ]);
}

/** A deleted shop is swept until its delete is this old and its files are surely gone. */
export const SWEEP_AFTER_MS = 60 * 60 * 1000;

/**
 * Deletes what deleted shops left behind: records saved while the delete ran, and stored files a
 * failed delete left. Returns how many deleted shops were swept. A shop that exists again (never
 * happens with real ids, but be safe) is left alone.
 */
export async function sweepDeletedShops(now = Date.now()): Promise<number> {
  const pending = await PagebotShopDeletion.find().limit(200);
  for (const deletion of pending) {
    if (await PagebotShop.exists({ _id: deletion.shopId })) {
      await PagebotShopDeletion.deleteOne({ _id: deletion._id });
      continue;
    }
    await deleteRecords(deletion.shopId);
    const filesGone = await deleteShopMedia(deletion.shopId);
    if (filesGone && now - deletion.createdAt.getTime() >= SWEEP_AFTER_MS) await PagebotShopDeletion.deleteOne({ _id: deletion._id });
    else if (!filesGone) await PagebotShopDeletion.updateOne({ _id: deletion._id }, { $inc: { failedSweeps: 1 } });
  }
  return pending.length;
}

/** Sweeps deleted shops now and then every hour: call once at startup. */
export function startShopSweep(): void {
  const run = () =>
    sweepDeletedShops().catch((error) => console.error("[pagebot] deleted-shop sweep failed:", error?.message));
  void run();
  setInterval(run, SWEEP_AFTER_MS).unref();
}
