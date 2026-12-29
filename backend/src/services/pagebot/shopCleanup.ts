import mongoose from "mongoose";
import { PagebotProduct } from "../../models/pagebotProductModel";
import { PagebotConversation, PagebotMessage } from "../../models/pagebotConversationModel";
import { PagebotOrder } from "../../models/pagebotOrderModel";
import { PagebotShop } from "../../models/pagebotShopModel";
import { deleteShopMedia } from "./mediaStore";

/**
 * Deletes a shop's products, chats, orders and stored files (B5). Used when a shop is deleted and
 * when the demo shop is replaced. Pass `shopFilter` to delete the shop record too, only if it still
 * matches (the demo reset keeps a shop whose Page was connected meanwhile).
 *
 * Order matters: a customer file may be copying to storage while this runs. The messages go first,
 * then the files. A copy that finished before its message was deleted is caught by the file delete;
 * a copy that finishes later finds its message gone and deletes its own file (storeMessageMedia).
 * Deleting both at once, as before, could leave a file nobody would ever delete.
 */
export async function deleteShopData(
  shopId: mongoose.Types.ObjectId,
  shopFilter?: Record<string, unknown>
): Promise<void> {
  await Promise.all([
    PagebotProduct.deleteMany({ shopId }),
    PagebotMessage.deleteMany({ shopId }),
    PagebotConversation.deleteMany({ shopId }),
    PagebotOrder.deleteMany({ shopId }),
  ]);
  await deleteShopMedia(shopId);
  if (shopFilter) await PagebotShop.deleteOne({ _id: shopId, ...shopFilter });
}
