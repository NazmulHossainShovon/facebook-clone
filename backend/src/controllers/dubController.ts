import { Request, Response } from "express";
import asyncHandler from "express-async-handler";
import { UserModel } from "../models/userModel";
import { sendMergedVideoEmail } from "../utils/email";
import { deleteFromS3, keyFromObjectUrl } from "../services/s3Service";
import { dubVideo, DubError } from "../services/dub/dubPipeline";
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
    res.status(401).json({ success: false, error: "Unauthorized: No user information found" });
    return;
  }

  if (!s3Url) {
    res.status(400).json({ success: false, message: "S3 URL is required" });
    return;
  }
  // Only videos in our own bucket: the server downloads whatever this points at
  const sourceKey = keyFromObjectUrl(s3Url);
  if (!sourceKey) {
    res.status(400).json({ success: false, message: "S3 URL is not an uploaded video" });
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
    res.status(404).json({ success: false, error: "User not found" });
    return;
  }
  if ((user.secondsLeft ?? 0) <= 0) {
    res.status(403).json({
      success: false,
      error: "Insufficient seconds: You need to purchase more seconds to continue using this service",
    });
    return;
  }

  try {
    const mergedVideoS3Url = await dubVideo(sourceKey, targetLanguage, voiceGender as VoiceGender);

    // The original upload is no longer needed
    await deleteFromS3(sourceKey).catch((error) =>
      console.error("Could not delete the original video:", error)
    );

    if (user.email) {
      await sendMergedVideoEmail(user.email, user.name, mergedVideoS3Url);
    }

    res.status(200).json({ success: true, mergedVideoS3Url });
  } catch (error: any) {
    console.error("Dub failed:", error);
    if (error instanceof DubError) {
      res.status(error.status).json({ success: false, message: error.message });
      return;
    }
    res.status(500).json({ success: false, message: "Internal server error" });
  }
});
