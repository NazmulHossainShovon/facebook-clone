import crypto from "crypto";

/**
 * Page access tokens let anyone post as the business, so they are stored encrypted (AES-256-GCM).
 * The key comes from PAGEBOT_ENCRYPTION_KEY (falls back to JWT_SECRET so local dev just works).
 * Changing the key makes stored tokens unreadable: owners would have to reconnect their Page.
 */
function key(): Buffer {
  const secret = process.env.PAGEBOT_ENCRYPTION_KEY || process.env.JWT_SECRET;
  if (!secret) throw new Error("PAGEBOT_ENCRYPTION_KEY (or JWT_SECRET) must be set");
  return crypto.createHash("sha256").update(secret).digest();
}

export function encryptToken(plain: string): string {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", key(), iv);
  const data = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return [iv, tag, data].map((b) => b.toString("base64")).join(".");
}

export function decryptToken(enc: string): string {
  const [iv, tag, data] = enc.split(".").map((p) => Buffer.from(p, "base64"));
  const decipher = crypto.createDecipheriv("aes-256-gcm", key(), iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(data), decipher.final()]).toString("utf8");
}
