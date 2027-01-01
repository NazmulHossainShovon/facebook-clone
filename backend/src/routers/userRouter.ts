import express, { Request, Response } from "express";
import asyncHandler from "express-async-handler";
import bcrypt from "bcryptjs";
import { User, UserModel } from "../models/userModel";
import { generateToken, isAuth, logOutEverywhere } from "../utils";
import { io, userSocketMap } from "..";
import { sendWelcomeEmail } from "../utils/email";
import passport from "../config/passport";
import rateLimit from "express-rate-limit";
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

// POST /api/users/signin
userRouter.post(
  "/signin",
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
