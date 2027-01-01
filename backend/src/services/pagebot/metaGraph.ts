import axios from "axios";
import crypto from "crypto";

/** Thin wrapper around the Facebook Graph API calls PageBot needs. */

const GRAPH_VERSION = process.env.FB_GRAPH_VERSION || "v23.0";
const GRAPH = `https://graph.facebook.com/${GRAPH_VERSION}`;

/** Facebook rejects text messages over 2000 characters. */
const MAX_TEXT = 1900;

/** A failed Graph API call, with Facebook's error code when there is one. */
export type GraphError = Error & { code?: number; subcode?: number; sentMids?: string[]; network?: string };

function graphError(error: any): GraphError {
  const fb = error?.response?.data?.error;
  const result: GraphError = new Error(fb ? `Facebook: ${fb.message} (code ${fb.code})` : error?.message || "Facebook request failed");
  if (fb) {
    result.code = fb.code;
    result.subcode = fb.error_subcode;
  } else if (typeof error?.code === "string") {
    result.network = error.code; // e.g. ECONNABORTED (our timeout), ECONNRESET, ENOTFOUND
  }
  return result;
}

/**
 * The Page token no longer works: the admin changed their Facebook password, lost their role on
 * the Page, or removed the app. Facebook answers code 190 (OAuthException). Only reconnecting helps.
 */
export function isDeadTokenError(error: any): boolean {
  return error?.code === 190;
}

/**
 * Parses a webhook body. Facebook sends some ids (e.g. a shared post's id) as bare numbers bigger than
 * JavaScript can hold exactly (122106368439587848 would become ...840), so those stay as their text.
 */
export function parseWebhookJson(text: string): any {
  type Reviver = (key: string, value: unknown, context?: { source?: string }) => unknown;
  const keepBigNumbers: Reviver = (_key, value, context) =>
    typeof value === "number" && !Number.isSafeInteger(value) && Number.isInteger(value) && context?.source
      ? context.source
      : value;
  return JSON.parse(text, keepBigNumbers as Parameters<typeof JSON.parse>[1]);
}

/** Graph API "missing permission" style errors (e.g. no pages_read_engagement before App Review). */
const PERMISSION_CODES = new Set([10, 100, 200]);

/**
 * Returns the Page's id and name for the given Page token.
 *
 * Reading the Page node needs pages_read_engagement (or a Page Public Access feature), which a new
 * Meta app's Page token often lacks even when Messenger works. Then we try /me (a Page token's /me
 * is the Page) and, failing that, use a placeholder name: the name is only for the dashboard. The
 * caller's subscribePageToApp(pageId, token) still proves the token belongs to that Page.
 */
export async function getPageInfo(pageId: string, token: string): Promise<{ id: string; name: string }> {
  try {
    const res = await axios.get(`${GRAPH}/${encodeURIComponent(pageId)}`, {
      params: { fields: "id,name", access_token: token },
      timeout: 15000,
    });
    return res.data;
  } catch (error: any) {
    if (!PERMISSION_CODES.has(error?.response?.data?.error?.code)) throw graphError(error);
  }
  try {
    const me = await axios.get(`${GRAPH}/me`, { params: { fields: "id,name", access_token: token }, timeout: 15000 });
    if (me.data?.id === pageId && me.data?.name) return { id: pageId, name: me.data.name };
  } catch {
    // fall through to the placeholder
  }
  return { id: pageId, name: `Facebook Page ${pageId}` };
}

/** Tells Facebook to send this Page's Messenger events to our app's webhook. */
export async function subscribePageToApp(pageId: string, token: string): Promise<void> {
  try {
    await axios.post(`${GRAPH}/${encodeURIComponent(pageId)}/subscribed_apps`, null, {
      params: {
        subscribed_fields: "messages,messaging_postbacks,message_echoes,messaging_referrals,message_edits",
        access_token: token,
      },
      timeout: 15000,
    });
  } catch (error) {
    throw graphError(error);
  }
}

export async function unsubscribePageFromApp(pageId: string, token: string): Promise<void> {
  try {
    await axios.delete(`${GRAPH}/${encodeURIComponent(pageId)}/subscribed_apps`, {
      params: { access_token: token },
      timeout: 15000,
    });
  } catch (error) {
    throw graphError(error);
  }
}

/**
 * The photo of a post the customer shared into the chat. Best effort: Facebook only lets us read
 * the Page's own posts, and only with pages_read_engagement (not in a fresh app's token).
 */
export async function getPostPicture(pageId: string, postId: string, token: string): Promise<string | undefined> {
  try {
    const res = await axios.get(`${GRAPH}/${encodeURIComponent(`${pageId}_${postId}`)}`, {
      params: { fields: "full_picture", access_token: token },
      timeout: 10000,
    });
    return res.data?.full_picture || undefined;
  } catch {
    return undefined;
  }
}

/** Best effort: needs the right permissions, so failures are swallowed. */
export async function getCustomerName(psid: string, token: string): Promise<string | undefined> {
  try {
    const res = await axios.get(`${GRAPH}/${encodeURIComponent(psid)}`, {
      params: { fields: "first_name,last_name", access_token: token },
      timeout: 10000,
    });
    const name = [res.data?.first_name, res.data?.last_name].filter(Boolean).join(" ");
    return name || undefined;
  } catch {
    return undefined;
  }
}

export async function sendTyping(psid: string, token: string): Promise<void> {
  try {
    await axios.post(
      `${GRAPH}/me/messages`,
      { recipient: { id: psid }, sender_action: "typing_on" },
      { params: { access_token: token }, timeout: 10000 }
    );
  } catch {
    // Cosmetic only
  }
}

function splitText(text: string): string[] {
  const parts: string[] = [];
  let rest = text.trim();
  while (rest.length > MAX_TEXT) {
    let cut = rest.lastIndexOf("\n", MAX_TEXT);
    if (cut < MAX_TEXT / 2) cut = rest.lastIndexOf(" ", MAX_TEXT);
    if (cut < MAX_TEXT / 2) cut = MAX_TEXT;
    parts.push(rest.slice(0, cut).trim());
    rest = rest.slice(cut).trim();
  }
  if (rest) parts.push(rest);
  return parts;
}

/**
 * Sends a text reply. messaging_type RESPONSE is only allowed inside the 24-hour window after the
 * customer's last message, which is always the case for a bot replying to that message.
 * Returns the Facebook message ids so the echo webhooks for them can be recognised and ignored.
 */
/**
 * Facebook errors that usually go away by themselves: no answer at all (network, timeout), a
 * temporary server problem (codes 1, 2), or rate limits (4, 17, 32, 613). A dead token (190), a
 * customer who blocked the Page (551) or the 24-hour rule (10) won't, so those are not retried.
 */
const TRANSIENT_CODES = new Set([1, 2, 4, 17, 32, 613]);
export function isTransientSendError(error: any): boolean {
  // Our 15 s timeout ran out: Facebook may well have delivered it and only answered slowly, so a
  // retry could send the customer the same message twice (worst for order summaries) (G16). Not
  // retried: the turn notes it as not delivered, and if the echo arrives it is saved as the bot's.
  if (error?.network === "ECONNABORTED") return false;
  if (error?.code === undefined) return true;
  return TRANSIENT_CODES.has(Number(error.code));
}

/** Waits before each retry of a failed send. PAGEBOT_SEND_RETRY_MS="1000,3000" (the default) = two retries. */
function sendRetryDelays(): number[] {
  const raw = process.env.PAGEBOT_SEND_RETRY_MS ?? "1000,3000";
  return raw
    .split(",")
    .map((v) => Number(v.trim()))
    .filter((v) => Number.isFinite(v) && v >= 0);
}

/**
 * Sends a text message (long texts as several parts) and returns the Facebook message ids. Each
 * part is retried on a short failure, so a part that already went out is never sent twice. If a
 * part still fails, the error carries `sentMids`: the parts that did reach the customer.
 */
export async function sendText(psid: string, text: string, token: string): Promise<string[]> {
  const mids: string[] = [];
  const delays = sendRetryDelays();
  for (const part of splitText(text)) {
    for (let attempt = 0; ; attempt++) {
      try {
        const res = await axios.post(
          `${GRAPH}/me/messages`,
          { recipient: { id: psid }, messaging_type: "RESPONSE", message: { text: part } },
          { params: { access_token: token }, timeout: 15000 }
        );
        if (res.data?.message_id) mids.push(res.data.message_id);
        break;
      } catch (raw) {
        const error = graphError(raw);
        if (attempt < delays.length && isTransientSendError(error)) {
          await new Promise((resolve) => setTimeout(resolve, delays[attempt]));
          continue;
        }
        error.sentMids = mids;
        throw error;
      }
    }
  }
  return mids;
}

/** Verifies the X-Hub-Signature-256 header Facebook puts on every webhook POST. */
export function isValidSignature(rawBody: Buffer, header: string | undefined, appSecret: string): boolean {
  if (!header || !header.startsWith("sha256=")) return false;
  const expected = crypto.createHmac("sha256", appSecret).update(rawBody).digest("hex");
  const given = header.slice("sha256=".length);
  if (!/^[0-9a-f]{64}$/i.test(given)) return false;
  return crypto.timingSafeEqual(Buffer.from(given, "hex"), Buffer.from(expected, "hex"));
}

// --- Facebook Login for Business (the dashboard's "Connect with Facebook" button) -------------------

/** A Page the person who logged in manages, with its Page token (never sent to the browser). */
export type ManagedPage = { id: string; name: string; accessToken: string; tasks: string[]; pictureUrl?: string };

function appCredentials() {
  const clientId = process.env.FB_APP_ID?.trim();
  const clientSecret = process.env.FB_APP_SECRET?.trim();
  if (!clientId || !clientSecret) throw new Error("FB_APP_ID and FB_APP_SECRET must be set to connect with Facebook");
  return { client_id: clientId, client_secret: clientSecret };
}

/** Permissions the bot can't work without: send messages, and subscribe the Page to our webhook. */
export const REQUIRED_PAGE_SCOPES = ["pages_messaging", "pages_manage_metadata"];

/**
 * Asks Facebook about a Page token pasted by hand (B7), with our app's own credentials
 * (GET /debug_token). Throws a message the owner can act on unless the token is valid, made for
 * our Meta app (not the Graph API Explorer's), a Page token, for this Page, with the permissions the
 * bot needs. Without this, a token for another app could be saved: the Page would then be
 * subscribed to that app and our bot would never hear from it.
 */
export async function checkPageToken(pageId: string, token: string): Promise<void> {
  const { client_id: appId, client_secret: appSecret } = appCredentials();
  let info: any;
  try {
    const res = await axios.get(`${GRAPH}/debug_token`, {
      params: { input_token: token, access_token: `${appId}|${appSecret}` },
      timeout: 15000,
    });
    info = res.data?.data;
  } catch (error) {
    throw graphError(error);
  }
  if (!info?.is_valid) throw new Error("Facebook says this token is not valid (expired or revoked). Make a new Page token.");
  if (String(info.app_id) !== appId) {
    throw new Error("This token was made for another Meta app. In the Graph API Explorer choose the PageBot app, then make the Page token again.");
  }
  if (info.type !== "PAGE") throw new Error("This is not a Page token. In the Graph API Explorer pick your Page under \"User or Page\".");
  if (String(info.profile_id) !== pageId) throw new Error("This token belongs to a different Page than the Page ID you entered.");
  const scopes: string[] = Array.isArray(info.scopes) ? info.scopes : [];
  const missing = REQUIRED_PAGE_SCOPES.filter((scope) => !scopes.includes(scope));
  if (missing.length) throw new Error(`This token is missing the permission(s): ${missing.join(", ")}. Add them and make the token again.`);
}

/**
 * The Facebook login dialog. `configId` is the Facebook Login for Business configuration (it lists
 * the permissions PageBot asks for); `state` comes back unchanged and proves the login started here.
 */
export function loginDialogUrl(configId: string, redirectUri: string, state: string): string {
  const params = new URLSearchParams({
    client_id: process.env.FB_APP_ID?.trim() || "",
    redirect_uri: redirectUri,
    state,
    config_id: configId,
    response_type: "code",
  });
  return `https://www.facebook.com/${GRAPH_VERSION}/dialog/oauth?${params}`;
}

/**
 * Turns the login dialog's code into a long-lived user token (about 60 days). Page tokens read with
 * a long-lived user token don't expire, which is what the bot needs.
 */
export async function userTokenFromCode(code: string, redirectUri: string): Promise<string> {
  const credentials = appCredentials();
  try {
    const short = await axios.get(`${GRAPH}/oauth/access_token`, {
      params: { ...credentials, redirect_uri: redirectUri, code },
      timeout: 15000,
    });
    const long = await axios.get(`${GRAPH}/oauth/access_token`, {
      params: { ...credentials, grant_type: "fb_exchange_token", fb_exchange_token: short.data.access_token },
      timeout: 15000,
    });
    return long.data.access_token;
  } catch (error) {
    throw graphError(error);
  }
}

/** The Pages this person manages, with their Page tokens (all pages of the list). */
export async function listManagedPages(userToken: string): Promise<ManagedPage[]> {
  const pages: ManagedPage[] = [];
  let url: string | undefined = `${GRAPH}/me/accounts`;
  let params: Record<string, string> | undefined = {
    fields: "id,name,access_token,tasks,picture{url}",
    limit: "100",
    access_token: userToken,
  };
  try {
    while (url && pages.length < 500) {
      const res: { data: any } = await axios.get(url, { params, timeout: 15000 });
      for (const p of res.data?.data || []) {
        if (!p?.id || !p?.access_token) continue;
        pages.push({
          id: String(p.id),
          name: p.name || `Facebook Page ${p.id}`,
          accessToken: p.access_token,
          tasks: Array.isArray(p.tasks) ? p.tasks : [],
          pictureUrl: p.picture?.data?.url,
        });
      }
      url = res.data?.paging?.next; // the next link already carries every parameter
      params = undefined;
    }
  } catch (error) {
    throw graphError(error);
  }
  return pages;
}

/** The logged-in person's app-scoped Facebook user id (the id Facebook's deletion callbacks use). */
export async function facebookUserId(userToken: string): Promise<string> {
  try {
    const res = await axios.get(`${GRAPH}/me`, { params: { fields: "id", access_token: userToken }, timeout: 15000 });
    return String(res.data.id);
  } catch (error) {
    throw graphError(error);
  }
}

/**
 * Reads a `signed_request` Facebook posts to our deauthorize and data deletion callbacks:
 * "<signature>.<payload>", both base64url, signature = HMAC-SHA256(payload part, app secret).
 * Returns the payload (with `user_id`), or null if the signature is wrong.
 */
export function parseSignedRequest(signedRequest: unknown, appSecret: string): { user_id: string; [key: string]: unknown } | null {
  if (typeof signedRequest !== "string") return null;
  const [sig, payload] = signedRequest.split(".");
  if (!sig || !payload) return null;
  const expected = crypto.createHmac("sha256", appSecret).update(payload).digest();
  const given = Buffer.from(sig, "base64url");
  if (given.length !== expected.length || !crypto.timingSafeEqual(given, expected)) return null;
  try {
    const data = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
    if (data?.algorithm && String(data.algorithm).toUpperCase() !== "HMAC-SHA256") return null;
    if (!data?.user_id) return null;
    return { ...data, user_id: String(data.user_id) };
  } catch {
    return null;
  }
}
