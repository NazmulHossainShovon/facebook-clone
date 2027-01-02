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
  // Made-up test addresses (example.com, .test …) are never sent to: local testing uses them
  if (/@(example\.(com|org|net)|[^@]+\.(test|invalid|localhost|example))$/i.test(to.email)) {
    console.warn(`Email "${subject}" to ${to.email} skipped: test address`);
    return false;
  }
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

// --- passwords ----------------------------------------------------------------------------------

/** How long a forgot-password link works. */
export const PASSWORD_RESET_MINUTES = 30;

export const sendPasswordResetEmail = (email: string, name: string, link: string): Promise<boolean> =>
  sendEmail(
    { email, name },
    "Reset your password",
    `Hi ${name},\n\nSomeone asked to reset the password of your account. If it was you, open this link to choose a new password:\n\n${link}\n\nThe link works once, for ${PASSWORD_RESET_MINUTES} minutes. If you didn't ask for this, ignore this email: your password stays the same.`,
    `<html><body><h3>Hi ${escapeHtml(name)},</h3><p>Someone asked to reset the password of your account. If it was you, open this link to choose a new password:</p><p><a href="${escapeHtml(link)}">Choose a new password</a></p><p>The link works once, for ${PASSWORD_RESET_MINUTES} minutes. If you didn't ask for this, ignore this email: your password stays the same.</p></body></html>`
  );

export const sendUsesGoogleEmail = (email: string, name: string): Promise<boolean> =>
  sendEmail(
    { email, name },
    "You sign in with Google",
    `Hi ${name},\n\nSomeone asked to reset the password of your account, but your account has no password: you sign in with Google. Use "Sign in with Google" on the login page. If you didn't ask for this, ignore this email.`,
    `<html><body><h3>Hi ${escapeHtml(name)},</h3><p>Someone asked to reset the password of your account, but your account has no password: you sign in with Google. Use "Sign in with Google" on the login page.</p><p>If you didn't ask for this, ignore this email.</p></body></html>`
  );

export const sendPasswordChangedEmail = (email: string, name: string): Promise<boolean> =>
  sendEmail(
    { email, name },
    "Your password was changed",
    `Hi ${name},\n\nThe password of your account was just changed, and every device was logged out. If this wasn't you, use "Forgot your password?" on the login page right away to choose a new one.`,
    `<html><body><h3>Hi ${escapeHtml(name)},</h3><p>The password of your account was just changed, and every device was logged out.</p><p>If this wasn't you, use "Forgot your password?" on the login page right away to choose a new one.</p></body></html>`
  );
