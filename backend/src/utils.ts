import { NextFunction, Request, Response } from "express";
import jwt, { JwtPayload } from "jsonwebtoken";
import mongoose from "mongoose";
import { User, UserModel } from "./models/userModel";
import { TeamModel } from "./models/teamModel";
import {
  FREE_TIER_TEAM_LIMIT,
  FREE_TIER_MEMBER_LIMIT,
} from "./constants/userConstants";

export const generateToken = (user: User) => {
  const token = jwt.sign(
    {
      _id: user._id,
      name: user.name,
      email: user.email,
      // Login version: "log out on all devices" raises the user's, which ends this login (G23)
      tv: user.tokenVersion || 0,
    },
    process.env.JWT_SECRET as string,
    {
      expiresIn: "30d",
    }
  );
  return token;
};

/** How long a user's login version is remembered before it is read again (so a logout reaches every server within this). */
export const TOKEN_VERSION_CACHE_MS = 30_000;
const tokenVersions = new Map<string, { version: number; at: number }>();

/** The user's current login version (0 for a user who never logged out everywhere, or who is gone). */
async function currentTokenVersion(userId: string): Promise<number> {
  const cached = tokenVersions.get(userId);
  if (cached && Date.now() - cached.at < TOKEN_VERSION_CACHE_MS) return cached.version;
  const user = await UserModel.findById(userId).select("tokenVersion").lean();
  const version = user?.tokenVersion || 0;
  if (tokenVersions.size > 10_000) tokenVersions.clear();
  tokenVersions.set(userId, { version, at: Date.now() });
  return version;
}

/** Ends every login of this user, on every device. Returns the new version. */
export async function logOutEverywhere(userId: string): Promise<number> {
  const user = await UserModel.findByIdAndUpdate(userId, { $inc: { tokenVersion: 1 } }, { new: true }).select("tokenVersion").lean();
  const version = user?.tokenVersion || 0;
  tokenVersions.set(userId, { version, at: Date.now() });
  return version;
}

export const isAuth = async (req: Request, res: Response, next: NextFunction) => {
  const { authorization } = req.headers;
  if (!authorization) {
    res.status(401).json({ message: "No Token" });
    return;
  }
  if (!authorization.startsWith("Bearer ")) {
    res.status(401).json({ message: "Invalid token" });
    return;
  }

  const token = authorization.slice(7); // Bearer xxxxx
  try {
    req.user = jwt.verify(token, process.env.JWT_SECRET as string) as JwtPayload & {
      _id: string;
      name: string;
      email: string;
      isAdmin: boolean;
      token: string;
    };
  } catch (_err) {
    // Expired, malformed or wrongly signed tokens are an auth failure, not a server error
    res.status(401).json({ message: "Invalid token" });
    return;
  }
  // A login from before "log out on all devices" no longer works. Logins from before login versions
  // existed count as version 0, so nobody is logged out by this change itself.
  try {
    const tv = Number((req.user as JwtPayload).tv) || 0;
    if (mongoose.isValidObjectId(req.user._id) && tv < (await currentTokenVersion(String(req.user._id)))) {
      res.status(401).json({ message: "This login has ended. Please log in again." });
      return;
    }
  } catch (_err) {
    res.status(503).json({ message: "Could not check your login. Please try again." });
    return;
  }
  next();
};

export const checkTimeOffTeamLimit = async (
  req: Request,
  res: Response,
  next: NextFunction
) => {
  try {
    const userId = (req as any).user?._id;

    if (!userId) {
      return res
        .status(401)
        .json({ msg: "Unauthorized: User not authenticated" });
    }

    // Get user to check their timeOffAppTier
    const user = await UserModel.findById(userId).exec();
    if (!user) {
      return res.status(404).json({ msg: "User not found" });
    }

    // If user has free tier (timeOffAppTier = 0), enforce team limit
    if (user.timeOffAppTier === 0) {
      // Count number of teams for this user
      const teamCount = await TeamModel.countDocuments({ userId });

      // Check if team count exceeds or equals FREE_TIER_TEAM_LIMIT
      if (teamCount >= FREE_TIER_TEAM_LIMIT) {
        return res.status(403).json({
          msg: `Free tier limit exceeded: Maximum ${FREE_TIER_TEAM_LIMIT} teams allowed. Upgrade to paid tier to create more teams.`,
        });
      }
    }

    next();
  } catch (error) {
    console.error("Error checking time-off team limit:", error);
    res.status(500).json({ msg: "Server error" });
  }
};

export const checkTimeOffMemberLimit = async (
  req: Request,
  res: Response,
  next: NextFunction
) => {
  try {
    const userId = (req as any).user?._id;
    const { teamId } = req.params;

    if (!userId) {
      return res
        .status(401)
        .json({ msg: "Unauthorized: User not authenticated" });
    }

    if (!teamId) {
      return res.status(400).json({ msg: "Team ID is required" });
    }

    // Get user to check their timeOffAppTier
    const user = await UserModel.findById(userId).exec();
    if (!user) {
      return res.status(404).json({ msg: "User not found" });
    }

    // If user has free tier (timeOffAppTier = 0), enforce member limit
    if (user.timeOffAppTier === 0) {
      // Get the specific team to check member count
      const team = await TeamModel.findOne({ teamId, userId }).exec();

      if (!team) {
        return res
          .status(404)
          .json({ msg: "Team not found or not authorized" });
      }

      // Check if team has more than FREE_TIER_MEMBER_LIMIT members
      if (team.members && team.members.length >= FREE_TIER_MEMBER_LIMIT) {
        return res.status(403).json({
          msg: `Free tier limit exceeded: Maximum ${FREE_TIER_MEMBER_LIMIT} members per team allowed. Upgrade to paid tier to add more members.`,
        });
      }
    }

    next();
  } catch (error) {
    console.error("Error checking time-off member limit:", error);
    res.status(500).json({ msg: "Server error" });
  }
};
