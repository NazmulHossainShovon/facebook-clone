import axios from "axios";
import crypto from "crypto";

/** Thin wrapper around the Facebook Graph API calls PageBot needs. */

const GRAPH_VERSION = process.env.FB_GRAPH_VERSION || "v23.0";
const GRAPH = `https://graph.facebook.com/${GRAPH_VERSION}`;

/** Facebook rejects text messages over 2000 characters. */
const MAX_TEXT = 1900;

function graphError(error: any): Error {
  const fb = error?.response?.data?.error;
  return new Error(fb ? `Facebook: ${fb.message} (code ${fb.code})` : error?.message || "Facebook request failed");
}

/** Checks the token really belongs to the Page and returns the Page's name. */
export async function getPageInfo(pageId: string, token: string): Promise<{ id: string; name: string }> {
  try {
    const res = await axios.get(`${GRAPH}/${encodeURIComponent(pageId)}`, {
      params: { fields: "id,name", access_token: token },
      timeout: 15000,
    });
    return res.data;
  } catch (error) {
    throw graphError(error);
  }
}

/** Tells Facebook to send this Page's Messenger events to our app's webhook. */
export async function subscribePageToApp(pageId: string, token: string): Promise<void> {
  try {
    await axios.post(`${GRAPH}/${encodeURIComponent(pageId)}/subscribed_apps`, null, {
      params: {
        subscribed_fields: "messages,messaging_postbacks,message_echoes",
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
export async function sendText(psid: string, text: string, token: string): Promise<string[]> {
  const mids: string[] = [];
  for (const part of splitText(text)) {
    try {
      const res = await axios.post(
        `${GRAPH}/me/messages`,
        { recipient: { id: psid }, messaging_type: "RESPONSE", message: { text: part } },
        { params: { access_token: token }, timeout: 15000 }
      );
      if (res.data?.message_id) mids.push(res.data.message_id);
    } catch (error) {
      throw graphError(error);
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
