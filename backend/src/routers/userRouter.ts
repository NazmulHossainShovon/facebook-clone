import express, { Request, Response } from "express";
import asyncHandler from "express-async-handler";
import bcrypt from "bcryptjs";
import { User, UserModel } from "../models/userModel";
import { generateToken, isAuth, logOutEverywhere } from "../utils";
import { io, userSocketMap } from "..";
import {
  PASSWORD_RESET_MINUTES,
  sendPasswordChangedEmail,
  sendPasswordResetEmail,
  sendUsesGoogleEmail,
  sendWelcomeEmail,
} from "../utils/email";
import passport from "../config/passport";
import rateLimit, { ipKeyGenerator } from "express-rate-limit";
import crypto from "crypto";
import { RedisStore } from "rate-limit-redis";
import { redis } from "../utils/redis";

export const userRouter = express.Router();

/**
 * What anyone logged in may see of another user (their profile page). Never the password hash,
 * API key, email or Google id: this route used to send the whole record to any logged-in user.
 */
const PUBLIC_USER_FIELDS = "_id name profileImage friends receivedFriendReqs sentFriendReqs createdAt";
/** Query and body values must be plain text: `?userName[$ne]=` would otherwise become a database filter. */
const text = (value: unknown) => (typeof value === "string" ? value : "");

/** Shortest password for a new account, a password change or a reset. Older, shorter passwords still work. */
export const MIN_PASSWORD_LENGTH = 8;
const passwordProblem = (value: unknown): string | null => {
  if (typeof value !== "string" || value.length < MIN_PASSWORD_LENGTH) return `Password must be at least ${MIN_PASSWORD_LENGTH} characters`;
  if (value.length > 200) return "Password is too long";
  return null;
};

/** A limiter counted in Redis (shared by every server), with its own key space in tests. */
const limiter = (name: string, windowMs: number, limit: number | (() => number), message: string, options: Partial<Parameters<typeof rateLimit>[0]> = {}) =>
  rateLimit({
    windowMs,
    limit,
    standardHeaders: true,
    legacyHeaders: false,
    store: new RedisStore({
      prefix: process.env.NODE_ENV === "test" ? `${name}:rl:test:${process.pid}:` : `${name}:rl:`,
      sendCommand: (...args: string[]) => redis.sendCommand(args),
    }),
    handler: (_req, res) => {
      res.status(429).json({ message });
    },
    ...options,
  });
const ipOf = (req: Request) => ipKeyGenerator(req.ip || "");
const emailOf = (req: Request) => text(req.body?.email).trim().toLowerCase();

/** Wrong logins per email and network: 10 per 15 minutes, so a password can't be guessed endlessly. */
export const SIGNIN_TRIES_PER_15_MIN = 10;
const signinLimiter = limiter("signin", 15 * 60 * 1000, SIGNIN_TRIES_PER_15_MIN, "Too many wrong tries. Please wait 15 minutes, or use \"Forgot your password?\".", {
  skipSuccessfulRequests: true,
  keyGenerator: (req) => `${ipOf(req)}|${emailOf(req)}`,
});

// POST /api/users/signin
userRouter.post(
  "/signin",
  signinLimiter,
  asyncHandler(async (req: Request, res: Response) => {
    const user = await UserModel.findOne({
      email: text(req.body.email),
    }).lean<User>();
    if (user) {
      // Check if user uses Google auth
      if (user.authProvider === "google" && !user.password) {
        res.status(401).json({ message: "Please sign in with Google" });
        return;
      }

      // Check password for local auth users
      if (
        user.password &&
        bcrypt.compareSync(req.body.password, user.password)
      ) {
        const { password, ...userExceptPassword } = user;
        res.json({
          user: userExceptPassword,
          token: generateToken(user),
        });
        return;
      }
    }
    res.status(401).json({ message: "Invalid email or password" });
  })
);

userRouter.get(
  "/",
  isAuth,
  asyncHandler(async (req: Request, res: Response) => {
    const name = text(req.query.userName);
    if (!name) {
      res.status(400).json({ message: "userName is required" });
      return;
    }
    // Your own record (the thanks page refreshes it after a payment) has everything but the password
    const own = name === (req.user as any)?.name;
    const user = await UserModel.findOne({ name }).select(own ? "-password -googleId" : PUBLIC_USER_FIELDS);
    res.json(user);
  })
);

userRouter.get(
  "/friends",
  isAuth,
  asyncHandler(async (req: Request, res: Response) => {
    const user = await UserModel.findOne({ name: text(req.query.userName) }).select(
      "friends"
    );
    if (!user) {
      res.status(404).json({ message: "User not found" });
      return;
    }

    // Get full user objects for all friends
    const friends = await UserModel.find({
      name: { $in: user.friends },
    }).select("_id name profileImage");
    res.json(friends);
  })
);

/**
 * New accounts per IP address per hour (G18): accounts are free, and every per-account limit
 * (AI calls, shops, uploads) can otherwise be multiplied by making more of them. Only signups that
 * worked count, so typos don't lock anyone out. Shared in Redis, so every server counts together.
 */
export const SIGNUPS_PER_IP_PER_HOUR = Number(process.env.SIGNUPS_PER_IP_PER_HOUR) || 5;
const signupLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  limit: SIGNUPS_PER_IP_PER_HOUR,
  skipFailedRequests: true,
  standardHeaders: true,
  legacyHeaders: false,
  store: new RedisStore({
    prefix: process.env.NODE_ENV === "test" ? `signup:rl:test:${process.pid}:` : "signup:rl:",
    sendCommand: (...args: string[]) => redis.sendCommand(args),
  }),
  handler: (_req, res) => {
    res.status(429).json({ message: "Too many new accounts from this network. Please try again in an hour." });
  },
});

userRouter.post(
  "/signup",
  signupLimiter,
  asyncHandler(async (req: Request, res: Response) => {
    const weak = passwordProblem(req.body.password);
    if (weak) {
      res.status(400).json({ message: weak });
      return;
    }
    // Check if user already exists
    const existingUser = await UserModel.findOne({ email: text(req.body.email) });
    if (existingUser) {
      res.status(400).json({ message: "User already exists with this email" });
      return;
    }

    const user = await UserModel.create({
      name: req.body.name,
      email: req.body.email,
      password: bcrypt.hashSync(req.body.password),
      profileImage: req.body.image,
      authProvider: "local",
      receivedFriendReqs: [],
      sentFriendReqs: [],
      friends: [],
    });
    const { password, ...userExceptPassword } = user.toObject();

    const emailSent = await sendWelcomeEmail(user.email, user.name);

    res.json({
      user: userExceptPassword,
      token: generateToken(user),
      emailSent,
    });
  })
);

userRouter.put(
  "/friendRequest",
  isAuth,
  asyncHandler(async (req: Request, res: Response) => {
    await UserModel.findOneAndUpdate(
      { name: req.body.receiver },
      { $push: { receivedFriendReqs: req.body.sender } }
    );
    const updatedUser = await UserModel.findOneAndUpdate(
      { name: req.body.sender },
      { $push: { sentFriendReqs: req.body.receiver } },
      { new: true }
    ).select("-password");

    const receiverSocketId = userSocketMap.get(req.body.receiver);
    if (receiverSocketId) {
      io.to(receiverSocketId).emit("friendRequest", { from: req.body.sender });
    }

    res.json(updatedUser);
  })
);

userRouter.put(
  "/cancelRequest",
  isAuth,
  asyncHandler(async (req: Request, res: Response) => {
    const updatedReceiver = await UserModel.findOneAndUpdate(
      { name: req.body.receiver },
      { $pull: { receivedFriendReqs: req.body.sender } },
      { new: true }
    ).select(PUBLIC_USER_FIELDS);
    const updatedSender = await UserModel.findOneAndUpdate(
      { name: req.body.sender },
      { $pull: { sentFriendReqs: req.body.receiver } },
      { new: true }
    ).select("-password");

    res.json({ receiver: updatedReceiver, sender: updatedSender });
  })
);

userRouter.put(
  "/acceptRequest",
  isAuth,
  asyncHandler(async (req: Request, res: Response) => {
    await UserModel.findOneAndUpdate(
      { name: req.body.receiver },
      { $push: { friends: req.body.sender } }
    );
    await UserModel.findOneAndUpdate(
      { name: req.body.sender },
      { $push: { friends: req.body.receiver } }
    );
    const updatedUser = await UserModel.findOneAndUpdate(
      { name: req.body.receiver },
      { $pull: { receivedFriendReqs: req.body.sender } },
      { new: true }
    ).select("-password");
    await UserModel.findOneAndUpdate(
      { name: req.body.sender },
      { $pull: { sentFriendReqs: req.body.receiver } }
    );

    res.json(updatedUser);
  })
);

userRouter.put(
  "/unfriend",
  isAuth,
  asyncHandler(async (req: Request, res: Response) => {
    const updatedUser = await UserModel.findOneAndUpdate(
      { name: req.body.user1 },
      { $pull: { friends: req.body.user2 } },
      { new: true }
    ).select("-password");
    await UserModel.findOneAndUpdate(
      { name: req.body.user2 },
      { $pull: { friends: req.body.user1 } }
    );

    res.json({ message: "successfully unfriend", currentUser: updatedUser });
  })
);

// POST /api/users/logout-everywhere: ends every login of this user, this one included (G23)
userRouter.post(
  "/logout-everywhere",
  isAuth,
  asyncHandler(async (req: Request, res: Response) => {
    await logOutEverywhere(String(req.user!._id));
    res.json({ ok: true });
  })
);

// --- change password (logged in) and forgot password (logged out) --------------------------------

/** Wrong current passwords per account: 5 per 15 minutes, so a stolen login can't guess the password. */
const changePasswordLimiter = limiter("pwchange", 15 * 60 * 1000, 5, "Too many wrong tries. Please wait 15 minutes.", {
  skipSuccessfulRequests: true,
  keyGenerator: (req) => String(req.user?._id || ipOf(req)),
});

/** Saves a new password, ends every login (G23) and tells the owner by email. */
async function setPassword(userId: string, newPassword: string) {
  const user = await UserModel.findByIdAndUpdate(
    userId,
    {
      password: bcrypt.hashSync(newPassword),
      $unset: { passwordResetTokenHash: 1, passwordResetExpires: 1 },
    },
    { new: true }
  );
  await logOutEverywhere(userId);
  if (user) void sendPasswordChangedEmail(user.email, user.name);
  return UserModel.findById(userId); // with the new login version
}

// POST /api/users/change-password { currentPassword, newPassword }: other devices are logged out,
// this one gets a new login (token)
userRouter.post(
  "/change-password",
  isAuth,
  changePasswordLimiter,
  asyncHandler(async (req: Request, res: Response) => {
    const user = await UserModel.findById(req.user!._id);
    if (!user) {
      res.status(404).json({ message: "Account not found" });
      return;
    }
    if (!user.password) {
      res.status(400).json({ message: "You sign in with Google, so your account has no password to change." });
      return;
    }
    if (!bcrypt.compareSync(text(req.body.currentPassword), user.password)) {
      res.status(400).json({ message: "Your current password is not right." });
      return;
    }
    const weak = passwordProblem(req.body.newPassword);
    if (weak) {
      res.status(400).json({ message: weak });
      return;
    }
    const updated = await setPassword(String(user._id), req.body.newPassword);
    res.json({ ok: true, token: generateToken(updated!) });
  })
);

/** Forgot-password requests: 5 per network per hour and 3 per email per hour, so no one floods an inbox. */
// Read on each request, so they can be tuned without a restart (and tests can raise them)
const perHour = (name: string, fallback: number) => () => Number(process.env[name]) || fallback;
const forgotPerIp = limiter("pwforgot-ip", 60 * 60 * 1000, perHour("PASSWORD_FORGOT_PER_IP_PER_HOUR", 5), "Too many requests. Please try again in an hour.", {
  keyGenerator: ipOf,
});
/** Reset attempts per network: guessing a link is hopeless (256-bit), this just keeps it quiet. */
const resetPerIp = limiter("pwreset-ip", 60 * 60 * 1000, perHour("PASSWORD_RESET_PER_IP_PER_HOUR", 10), "Too many tries. Please try again in an hour.", {
  keyGenerator: ipOf,
});
const forgotPerEmail = limiter("pwforgot-email", 60 * 60 * 1000, 3, "Too many requests. Please try again in an hour.", {
  keyGenerator: (req) => emailOf(req) || ipOf(req),
});
const hashToken = (token: string) => crypto.createHash("sha256").update(token).digest("hex");
export const FORGOT_PASSWORD_ANSWER = "If an account uses this email, we have sent it a link to choose a new password.";

// POST /api/users/forgot-password { email }: always the same answer, so it can't tell who has an account
userRouter.post(
  "/forgot-password",
  forgotPerIp,
  forgotPerEmail,
  asyncHandler(async (req: Request, res: Response) => {
    const email = text(req.body.email).trim();
    const user = email ? await UserModel.findOne({ email }) : null;
    if (user && !user.password) {
      void sendUsesGoogleEmail(user.email, user.name);
    } else if (user) {
      const token = crypto.randomBytes(32).toString("base64url");
      await UserModel.updateOne(
        { _id: user._id },
        { passwordResetTokenHash: hashToken(token), passwordResetExpires: new Date(Date.now() + PASSWORD_RESET_MINUTES * 60 * 1000) }
      );
      const link = `${process.env.FRONTEND_URL || "http://localhost:3000"}/reset-password?token=${token}`;
      void sendPasswordResetEmail(user.email, user.name, link);
      // Local testing without email: the link is in the server log (never in production)
      if (process.env.NODE_ENV !== "production" && process.env.NODE_ENV !== "test") console.log(`[dev] password reset link for ${user.email}: ${link}`);
    }
    res.json({ message: FORGOT_PASSWORD_ANSWER });
  })
);

// POST /api/users/reset-password { token, newPassword }: the link works once, for 30 minutes
userRouter.post(
  "/reset-password",
  resetPerIp,
  asyncHandler(async (req: Request, res: Response) => {
    const token = text(req.body.token);
    const weak = passwordProblem(req.body.newPassword);
    if (weak) {
      res.status(400).json({ message: weak });
      return;
    }
    // Claims the link in one step, so two tabs can't both use it
    const user = token
      ? await UserModel.findOneAndUpdate(
          { passwordResetTokenHash: hashToken(token), passwordResetExpires: { $gt: new Date() } },
          { $unset: { passwordResetTokenHash: 1, passwordResetExpires: 1 } }
        )
      : null;
    if (!user) {
      res.status(400).json({ message: "This link has expired or was already used. Please ask for a new one." });
      return;
    }
    await setPassword(String(user._id), req.body.newPassword);
    res.json({ ok: true });
  })
);

// Google OAuth routes
userRouter.get(
  "/auth/google",
  passport.authenticate("google", { scope: ["profile", "email"] })
);

userRouter.get(
  "/auth/google/callback",
  passport.authenticate("google", { session: false }),
  asyncHandler(async (req: Request, res: Response) => {
    const user = req.user as any;
    if (user) {
      const { password, ...userExceptPassword } = user.toObject
        ? user.toObject()
        : user;
      const token = generateToken(user);

      // Redirect to frontend with token
      const frontendUrl = process.env.FRONTEND_URL || "http://localhost:3000";
      res.redirect(
        `${frontendUrl}/auth/callback?token=${token}&user=${encodeURIComponent(
          JSON.stringify(userExceptPassword)
        )}`
      );
    } else {
      const frontendUrl = process.env.FRONTEND_URL || "http://localhost:3000";
      res.redirect(`${frontendUrl}/login?error=authentication_failed`);
    }
  })
);
