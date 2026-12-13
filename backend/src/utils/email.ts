import axios from "axios";

// Emails go through AhaSend's API (free plan, no card). Replaces AWS SES.
// Without AHASEND_API_KEY / AHASEND_ACCOUNT_ID, emails are skipped with a log line,
// so local dev works without them.
const FROM = { email: "no-reply@appq.online", name: "Facebook Clone" };

const escapeHtml = (value: string) =>
  value.replace(/[&<>"']/g, (c) =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c] as string
  );

const sendEmail = async (
  to: { email: string; name: string },
  subject: string,
  text: string,
  html: string
): Promise<boolean> => {
  const apiKey = process.env.AHASEND_API_KEY;
  const accountId = process.env.AHASEND_ACCOUNT_ID;
  if (!apiKey || !accountId) {
    console.warn(`Email "${subject}" to ${to.email} skipped: AHASEND_* not set`);
    return false;
  }

  try {
    await axios.post(
      `https://api.ahasend.com/v2/accounts/${accountId}/messages`,
      {
        from: FROM,
        recipients: [to],
        subject,
        text_content: text,
        html_content: html,
      },
      {
        headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
        timeout: 10000,
      }
    );
    console.log(`Email "${subject}" sent to ${to.email}`);
    return true;
  } catch (error) {
    console.error(`Error sending email "${subject}" via AhaSend: ${error}`);
    return false;
  }
};

export const sendWelcomeEmail = (email: string, name: string): Promise<boolean> =>
  sendEmail(
    { email, name },
    "Welcome to Facebook Clone!",
    `Hi ${name}, welcome to Facebook Clone! We're excited to have you.`,
    `<html><body><h3>Hi ${escapeHtml(name)},</h3><p>Welcome to Facebook Clone! We're excited to have you.</p></body></html>`
  );

// How long dubbed videos are kept (see services/dub/dubCleanup.ts)
export const DUBBED_VIDEO_DAYS = 7;

export const sendMergedVideoEmail = (
  email: string,
  name: string,
  videoUrl: string
): Promise<boolean> =>
  sendEmail(
    { email, name },
    "Your Dubbed Video is Ready!",
    `Hi ${name},\n\nYour dubbed video is ready! You can download or stream it using the following link:\n\n${videoUrl}\n\nThe link works for ${DUBBED_VIDEO_DAYS} days.\n\nThank you for using our service.`,
    `<html><body><h3>Hi ${escapeHtml(name)},</h3><p>Your dubbed video is ready! You can download or stream it using the following link:</p><p><a href="${escapeHtml(videoUrl)}">Download Your Dubbed Video</a></p><p>The link works for ${DUBBED_VIDEO_DAYS} days.</p><p>Thank you for using our service.</p></body></html>`
  );
