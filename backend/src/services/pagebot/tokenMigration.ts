import { PagebotShop } from "../../models/pagebotShopModel";
import { reencryptToken, UNREADABLE_TOKEN_MESSAGE } from "./tokenCrypto";

export type MigrationResult = { reencrypted: number; unreadable: number; recovered: number };

/**
 * Moves every stored Page token to the current encryption key (see tokenCrypto.ts). Runs at startup:
 * after PAGEBOT_ENCRYPTION_KEY is added or changed (old key in PAGEBOT_ENCRYPTION_KEY_OLD), tokens
 * are re-encrypted and nobody has to reconnect. Each save only goes through if the token is still the
 * one read, so a Page reconnected meanwhile is never overwritten. A connected shop whose token no key
 * can read is flagged (fbTokenError), so the dashboard asks the owner to reconnect. Waiting login
 * tokens that can't be read are simply dropped (they expire in 15 minutes anyway).
 */
export async function reencryptStoredTokens(): Promise<MigrationResult> {
  const result: MigrationResult = { reencrypted: 0, unreadable: 0, recovered: 0 };

  const connected = await PagebotShop.find({ fbPageAccessTokenEnc: { $exists: true } }).select("+fbPageAccessTokenEnc fbPageId fbTokenError");
  for (const shop of connected) {
    const old = shop.fbPageAccessTokenEnc!;
    const next = reencryptToken(old);
    // Flagged "no key can read it" by an earlier start, but a key can now (the wrong key was put right):
    // clear the flag, or every shop stayed off until each owner reconnected (G12). Only this flag: a
    // token Facebook refused stays flagged.
    if (next !== "unreadable" && shop.fbTokenError === UNREADABLE_TOKEN_MESSAGE) {
      const cleared = await PagebotShop.updateOne(
        { _id: shop._id, fbPageAccessTokenEnc: old, fbTokenError: UNREADABLE_TOKEN_MESSAGE },
        { $unset: { fbTokenError: 1, fbTokenErrorAt: 1 } }
      );
      result.recovered += cleared.modifiedCount;
    }
    if (next === "current") continue;
    if (next === "unreadable") {
      result.unreadable++;
      if (!shop.fbTokenError) {
        await PagebotShop.updateOne(
          { _id: shop._id, fbPageAccessTokenEnc: old, fbTokenError: { $exists: false } },
          { fbTokenError: UNREADABLE_TOKEN_MESSAGE, fbTokenErrorAt: new Date() }
        );
      }
      continue;
    }
    const saved = await PagebotShop.updateOne({ _id: shop._id, fbPageAccessTokenEnc: old }, { fbPageAccessTokenEnc: next });
    result.reencrypted += saved.modifiedCount;
  }

  const waiting = await PagebotShop.find({ "fbLoginPages.0": { $exists: true } }).select("+fbLoginPages +fbLoginPagesAt");
  for (const shop of waiting) {
    let changed = false;
    const pages = [];
    for (const page of shop.fbLoginPages || []) {
      const next = reencryptToken(page.tokenEnc);
      if (next === "current") pages.push(page);
      else if (next === "unreadable") changed = true;
      else {
        pages.push({ ...page, tokenEnc: next });
        changed = true;
        result.reencrypted++;
      }
    }
    if (changed) await PagebotShop.updateOne({ _id: shop._id, fbLoginPagesAt: shop.fbLoginPagesAt }, { fbLoginPages: pages });
  }
  return result;
}
