import { createHash, createHmac, scrypt, timingSafeEqual } from 'node:crypto';

// Sign-in for one person. There is no sign-up and no database: the only
// account lives in three env vars.
//   AUTH_EMAIL          the email she signs in with
//   AUTH_PASSWORD_HASH  her password, hashed by `npm run set-password`
//   AUTH_SECRET         a long random key that signs the session cookie
// Changing AUTH_SECRET (or AUTH_EMAIL) signs her out everywhere.

export const SESSION_COOKIE = 'tts_session';
export const SESSION_MAX_AGE = 30 * 24 * 60 * 60; // seconds: stay signed in for 30 days

function config() {
  const email = process.env.AUTH_EMAIL?.trim().toLowerCase();
  const passwordHash = process.env.AUTH_PASSWORD_HASH?.trim();
  const secret = process.env.AUTH_SECRET?.trim();
  if (!email || !passwordHash || !secret || secret.length < 32) return null;
  return { email, passwordHash, secret };
}

/** False when the env vars are missing; then nobody can sign in (fail closed). */
export const authConfigured = () => config() !== null;

const sameBytes = (a: Buffer, b: Buffer) => a.length === b.length && timingSafeEqual(a, b);

// ---------- session cookie ----------
// Value: "<expiry ms>.<HMAC of version, email and expiry>". It cannot be
// forged without AUTH_SECRET, and it stops working after the expiry.

function signature(secret: string, email: string, expires: number) {
  return createHmac('sha256', secret).update(`v1|${email}|${expires}`).digest('base64url');
}

export function createSessionToken(): string {
  const cfg = config();
  if (!cfg) throw new Error('Sign-in is not set up');
  const expires = Date.now() + SESSION_MAX_AGE * 1000;
  return `${expires}.${signature(cfg.secret, cfg.email, expires)}`;
}

export function verifySessionToken(token: string | undefined): boolean {
  const cfg = config();
  if (!cfg || !token) return false;
  const [expiresText, sig] = token.split('.');
  const expires = Number(expiresText);
  if (!Number.isFinite(expires) || expires < Date.now() || !sig) return false;
  return sameBytes(Buffer.from(sig), Buffer.from(signature(cfg.secret, cfg.email, expires)));
}

function readCookie(req: Request, name: string): string | undefined {
  for (const part of (req.headers.get('cookie') ?? '').split(';')) {
    const [key, ...rest] = part.trim().split('=');
    if (key === name) return decodeURIComponent(rest.join('='));
  }
  return undefined;
}

export const isSignedIn = (req: Request) => verifySessionToken(readCookie(req, SESSION_COOKIE));

export const notSignedIn = () => Response.json({ error: { message: 'Not signed in' } }, { status: 401 });

// ---------- password ----------
// Format: scrypt:N:r:p:<salt base64>:<hash base64> (no "$", which .env files
// would treat as a variable). scripts/set-password.mjs makes these.

function scryptAsync(password: string, salt: Buffer, keylen: number, N: number, r: number, p: number) {
  return new Promise<Buffer>((resolve, reject) =>
    scrypt(password, salt, keylen, { N, r, p, maxmem: 256 * N * r }, (err, key) => (err ? reject(err) : resolve(key))),
  );
}

async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const [kind, n, r, p, salt, hash] = stored.split(':');
  if (kind !== 'scrypt' || !salt || !hash) return false;
  const expected = Buffer.from(hash, 'base64');
  const actual = await scryptAsync(password, Buffer.from(salt, 'base64'), expected.length, Number(n), Number(r), Number(p));
  return sameBytes(actual, expected);
}

/** Checks email and password. Takes the same time whether the email is right or not. */
export async function checkCredentials(email: string, password: string): Promise<boolean> {
  const cfg = config();
  if (!cfg) return false;
  const digest = (s: string) => createHash('sha256').update(s).digest();
  const emailOk = sameBytes(digest(email.trim().toLowerCase()), digest(cfg.email));
  const passwordOk = await verifyPassword(password, cfg.passwordHash);
  return emailOk && passwordOk;
}
