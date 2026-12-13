import { Request, Response } from "express";
import asyncHandler from "express-async-handler";
import { UserModel } from "../models/userModel";
import { sendMergedVideoEmail } from "../utils/email";
import { deleteFromS3, keyFromObjectUrl } from "../services/s3Service";
import { dubVideo, DubError, DUB_UPLOAD_PREFIX } from "../services/dub/dubPipeline";
import { isSupportedDubLanguage, VoiceGender } from "../services/dub/voices";

interface DubRequestBody {
  s3Url?: string;
  targetLanguage?: string;
  voiceGender?: string;
}

export const processS3Url = asyncHandler(async (req: Request, res: Response) => {
  const { s3Url, targetLanguage = "en", voiceGender = "female" } = req.body as DubRequestBody;
  const userId = (req.user as { _id?: string } | undefined)?._id;
  if (!userId) {
    res.status(401).json({ success: false, message: "Unauthorized: No user information found" });
    return;
  }

  if (!s3Url) {
    res.status(400).json({ success: false, message: "S3 URL is required" });
    return;
  }
  // Only videos this user uploaded for dubbing: the server downloads whatever this points at,
  // and the upload folder is named after the uploader
  const sourceKey = keyFromObjectUrl(s3Url);
  if (!sourceKey || !sourceKey.startsWith(`${DUB_UPLOAD_PREFIX}/${userId}/`)) {
    res.status(400).json({ success: false, message: "This is not a video you uploaded for dubbing" });
    return;
  }
  if (!isSupportedDubLanguage(targetLanguage)) {
    res.status(400).json({ success: false, message: `Unsupported language: ${targetLanguage}` });
    return;
  }
  if (voiceGender !== "male" && voiceGender !== "female") {
    res.status(400).json({ success: false, message: "voiceGender must be male or female" });
    return;
  }

  const user = await UserModel.findById(userId);
  if (!user) {
    res.status(404).json({ success: false, message: "User not found" });
    return;
  }

  // Charged when the server has measured the real duration, refunded if the dub fails
  let charged = 0;
  let secondsLeft = user.secondsLeft ?? 0;
  const charge = async (duration: number) => {
    const seconds = Math.max(1, Math.round(duration));
    // One atomic update, so two dubs at once can't both spend the same seconds
    const updated = await UserModel.findOneAndUpdate(
      { _id: userId, secondsLeft: { $gte: seconds } },
      { $inc: { secondsLeft: -seconds } },
      { new: true }
    );
    if (!updated) {
      throw new DubError(
        `Not enough video seconds remaining. Required: ${seconds}s, Available: ${secondsLeft}s. Go to Pricing to purchase more.`,
        403
      );
    }
    charged = seconds;
    secondsLeft = updated.secondsLeft ?? 0;
  };

  try {
    const mergedVideoS3Url = await dubVideo(sourceKey, targetLanguage, voiceGender as VoiceGender, charge);

    // The original upload is no longer needed
    await deleteFromS3(sourceKey).catch((error) =>
      console.error("Could not delete the original video:", error)
    );

    if (user.email) {
      await sendMergedVideoEmail(user.email, user.name, mergedVideoS3Url).catch((error) =>
        console.error("Could not send the dubbed video email:", error)
      );
    }

    res.status(200).json({ success: true, mergedVideoS3Url, secondsLeft });
  } catch (error: any) {
    console.error("Dub failed:", error);
    if (charged > 0) {
      const refunded = await UserModel.findByIdAndUpdate(
        userId,
        { $inc: { secondsLeft: charged } },
        { new: true }
      ).catch((refundError) => {
        console.error(`Could not refund ${charged}s to user ${userId}:`, refundError);
        return null;
      });
      secondsLeft = refunded?.secondsLeft ?? secondsLeft;
    }
    const status = error instanceof DubError ? error.status : 500;
    const message =
      error instanceof DubError ? error.message : "Something went wrong while dubbing. You were not charged.";
    res.status(status).json({ success: false, message, secondsLeft });
  }
});
