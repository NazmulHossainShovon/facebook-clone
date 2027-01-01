import crypto from "crypto";

/**
 * Page access tokens let anyone post as the business, so they are stored encrypted (AES-256-GCM).
 *
 * Keys (B3, B10): new tokens are encrypted with PAGEBOT_ENCRYPTION_KEY, a secret of their own, so
 * changing the login secret (JWT_SECRET) no longer touches them. Reading tries, in order:
 *   1. PAGEBOT_ENCRYPTION_KEY, the current key;
 *   2. PAGEBOT_ENCRYPTION_KEY_OLD, earlier keys (comma-separated) while changing the key;
 *   3. JWT_SECRET, which encrypted tokens saved before 2026-12-29.
 * A token read with an older key is re-encrypted with the current one at startup (tokenMigration.ts),
 * so after a key change nobody has to reconnect. In dev, without PAGEBOT_ENCRYPTION_KEY, JWT_SECRET
 * is still used to encrypt so a fresh checkout just works; production refuses to start without it.
 */

/** The owner sees this when no key can read the shop's saved token: only reconnecting helps. */
export const UNREADABLE_TOKEN_MESSAGE =
  "PageBot can't read this shop's saved Page token (its encryption key changed). Reconnect the Page.";

export class UnreadableTokenError extends Error {
  constructor() {
    super(UNREADABLE_TOKEN_MESSAGE);
  }
}

const isProduction = () => process.env.NODE_ENV === "production";
const keyFrom = (secret: string) => crypto.createHash("sha256").update(secret).digest();

/** The secret new tokens are encrypted with. */
function currentSecret(): string {
  const own = process.env.PAGEBOT_ENCRYPTION_KEY?.trim();
  if (own) return own;
  if (isProduction()) throw new Error("PAGEBOT_ENCRYPTION_KEY must be set in production");
  const fallback = process.env.JWT_SECRET;
  if (!fallback) throw new Error("PAGEBOT_ENCRYPTION_KEY (or, in dev, JWT_SECRET) must be set");
  return fallback;
}

/** Every secret a stored token may have been encrypted with, the current one first. */
function readingSecrets(): string[] {
  const secrets = [
    currentSecret(),
    ...(process.env.PAGEBOT_ENCRYPTION_KEY_OLD || "").split(","),
    process.env.JWT_SECRET || "",
  ].map((s) => s.trim());
  return [...new Set(secrets.filter(Boolean))];
}

/** Call at startup: in production a missing PAGEBOT_ENCRYPTION_KEY stops the server. */
export function checkEncryptionKey(): void {
  currentSecret();
}

export function encryptToken(plain: string): string {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", keyFrom(currentSecret()), iv);
  const data = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return [iv, tag, data].map((b) => b.toString("base64")).join(".");
}

/** The token, or null when this secret didn't encrypt it (GCM's tag check fails) or it is malformed. */
function decryptWith(enc: string, secret: string): string | null {
  try {
    const [iv, tag, data] = enc.split(".").map((p) => Buffer.from(p, "base64"));
    const decipher = crypto.createDecipheriv("aes-256-gcm", keyFrom(secret), iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(data), decipher.final()]).toString("utf8");
  } catch {
    return null;
  }
}

/** Reads a stored token with whichever key encrypted it. Throws UnreadableTokenError if none did. */
export function decryptToken(enc: string): string {
  for (const secret of readingSecrets()) {
    const plain = decryptWith(enc, secret);
    if (plain !== null) return plain;
  }
  throw new UnreadableTokenError();
}

/** Like decryptToken, but undefined instead of throwing. */
export function tryDecryptToken(enc: string): string | undefined {
  try {
    return decryptToken(enc);
  } catch {
    return undefined;
  }
}

/**
 * The token encrypted with the current key when it was stored with an older one; "current" when it
 * already uses the current key; "unreadable" when no key reads it.
 */
export function reencryptToken(enc: string): string | "current" | "unreadable" {
  const [current, ...older] = readingSecrets();
  if (decryptWith(enc, current) !== null) return "current";
  for (const secret of older) {
    const plain = decryptWith(enc, secret);
    if (plain !== null) return encryptToken(plain);
  }
  return "unreadable";
}
