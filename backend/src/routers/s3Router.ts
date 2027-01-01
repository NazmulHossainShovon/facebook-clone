import express from "express";
import crypto from "crypto";
import { promisify } from "util";
import { isAuth } from "../utils";
import { UserModel } from "../models/userModel";
import { getPresignedUploadUrl, objectUrl } from "../services/s3Service";
import { DUB_UPLOAD_PREFIX, MAX_DUB_UPLOAD_BYTES } from "../services/dub/dubPipeline";

const randomBytes = promisify(crypto.randomBytes);

const s3Router = express.Router();

export const IMAGE_UPLOAD_TYPES = new Set(["image/jpeg", "image/png", "image/webp", "image/gif"]);
export const MAX_IMAGE_UPLOAD_BYTES = 10 * 1024 * 1024;
const IMAGE_UPLOAD_PREFIX = "uploads";

s3Router.get("/signed-url", isAuth, async (req, res) => {
  const { contentType, userName, videoDuration, fileSize } = req.query;
  const fileSizeNum = fileSize ? parseInt(fileSize as string) : undefined;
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
    if (!fileSizeNum || fileSizeNum <= 0) {
      return res.status(400).send({ message: "File size is required for video uploads" });
    }
    if (fileSizeNum > MAX_DUB_UPLOAD_BYTES) {
      return res.status(400).send({
        message: `Video file cannot be larger than ${MAX_DUB_UPLOAD_BYTES / 1024 / 1024} MB`,
      });
    }

    // Some formats (MKV, AVI...) can't be read by the browser, so the duration may be missing.
    // That's fine: the dub measures the real duration on the server before charging.
    if (videoDurationNum !== undefined && videoDurationNum > 300) {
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
    if (!user.secondsLeft || user.secondsLeft < (videoDurationNum ?? 1)) {
      return res.status(400).send({
        message:
          videoDurationNum === undefined
            ? "No video seconds remaining. Go to Pricing to purchase more."
            : `Not enough video seconds remaining. Required: ${videoDurationNum}s, Available: ${
                user.secondsLeft || 0
              }s. Go to Pricing to purchase more.`,
      });
    }
    secondsLeft = user.secondsLeft;
  }

  const isVideo = contentType.toString().startsWith("video/");
  // Images (profile, post and product photos): only real photo types, at most MAX_IMAGE_UPLOAD_BYTES.
  // Before, any type (HTML, SVG with script) and any size could go into the public bucket (G13).
  if (!isVideo) {
    if (!IMAGE_UPLOAD_TYPES.has(String(contentType))) {
      return res.status(400).send({ message: "Only JPEG, PNG, WebP or GIF images can be uploaded" });
    }
    if (fileSizeNum !== undefined && (!Number.isFinite(fileSizeNum) || fileSizeNum <= 0 || fileSizeNum > MAX_IMAGE_UPLOAD_BYTES)) {
      return res.status(400).send({ message: `Images can be at most ${MAX_IMAGE_UPLOAD_BYTES / 1024 / 1024} MB` });
    }
  }

  const rawBytes = await randomBytes(16);
  // Dub videos go under the uploader's id, so a user can only dub their own uploads.
  // Seconds are charged later, when the dub succeeds, using the real duration.
  // Images go under the uploader's own id too: the folder used to come from the request, so anyone
  // could write into another user's folder
  const imageName = isVideo
    ? `${DUB_UPLOAD_PREFIX}/${(req as any).user._id}/${rawBytes.toString("hex")}`
    : `${IMAGE_UPLOAD_PREFIX}/${(req as any).user._id}/${rawBytes.toString("hex")}`;

  // With a size, the link accepts only a file of exactly that size. Clients that don't send one yet
  // (dub-app's signup photo) still work, without that limit.
  const uploadUrl = await getPresignedUploadUrl(imageName, contentType as string, fileSizeNum);
  const imageUrl = objectUrl(imageName);
  res.send({ uploadUrl, imageUrl, secondsLeft });
});

export default s3Router;
