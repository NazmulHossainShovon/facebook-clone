import express from "express";
import crypto from "crypto";
import { promisify } from "util";
import { isAuth } from "../utils";
import { UserModel } from "../models/userModel";
import { getPresignedUploadUrl, objectUrl } from "../services/s3Service";
import { DUB_UPLOAD_PREFIX } from "../services/dub/dubPipeline";

const randomBytes = promisify(crypto.randomBytes);

const s3Router = express.Router();

s3Router.get("/signed-url", isAuth, async (req, res) => {
  const { contentType, userName, videoDuration } = req.query;
  const userNameStr = userName as string;
  const videoDurationNum = videoDuration
    ? parseInt(videoDuration as string)
    : undefined;

  if (!userNameStr || !contentType) {
    return res
      .status(400)
      .send({ message: "Missing userName or contentType query parameter" });
  }

  let secondsLeft: number | undefined;
  // If it's a video, check early that the user has enough seconds left.
  // This uses the duration the browser reports; the dub re-measures it on the server.
  if (contentType.toString().startsWith("video/")) {
    if (videoDurationNum === undefined) {
      return res
        .status(400)
        .send({ message: "Video duration is required for video uploads" });
    }

    // Check if video duration is more than 5 minutes (300 seconds)
    if (videoDurationNum > 300) {
      return res.status(400).send({
        message: "Video duration cannot be more than 5 minutes",
      });
    }

    // Get the current user
    // Cast request to any to access user property from auth middleware
    const reqWithUser = req as any;
    const user = await UserModel.findById(reqWithUser.user._id);
    if (!user) {
      return res.status(404).send({ message: "User not found" });
    }

    // Check if user has enough seconds left
    if (!user.secondsLeft || user.secondsLeft < videoDurationNum) {
      return res.status(400).send({
        message: `Not enough video seconds remaining. Required: ${videoDurationNum}s, Available: ${
          user.secondsLeft || 0
        }s. Go to Pricing to purchase more.`,
      });
    }
    secondsLeft = user.secondsLeft;
  }

  const rawBytes = await randomBytes(16);
  const isVideo = contentType.toString().startsWith("video/");
  // Dub videos go under the uploader's id, so a user can only dub their own uploads.
  // Seconds are charged later, when the dub succeeds, using the real duration.
  const imageName = isVideo
    ? `${DUB_UPLOAD_PREFIX}/${(req as any).user._id}/${rawBytes.toString("hex")}`
    : userNameStr + "/" + rawBytes.toString("hex");

  const uploadUrl = await getPresignedUploadUrl(imageName, contentType as string);
  const imageUrl = objectUrl(imageName);
  res.send({ uploadUrl, imageUrl, secondsLeft });
});

export default s3Router;
