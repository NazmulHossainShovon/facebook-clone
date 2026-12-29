/**
 * PageBot keeps its own copy of customer files (Facebook's links expire): copying in the
 * background, retries, private links for the Inbox, and deleting copies after 90 days (videos 30).
 * Storage and downloads are mocked; MongoDB is real.
 */
import mongoose from "mongoose";
import axios from "axios";
import { Readable } from "stream";

jest.mock("../services/s3Service", () => ({
  generateS3Key: jest.fn(),
  uploadStreamToS3: jest.fn(),
  deleteFromS3: jest.fn(),
  deleteObjectsWithPrefix: jest.fn(),
  getPresignedDownloadUrl: jest.fn(),
  privateBucket: "private-test-bucket",
}));

import * as s3 from "../services/s3Service";
import { PagebotMessage, IPagebotAttachment } from "../models/pagebotConversationModel";
import {
  attachmentForInbox,
  catchUpMissedCopies,
  deleteShopMedia,
  MAX_STORE_TRIES,
  MAX_STORED_FILE_BYTES,
  mediaCopiesSettled,
  queueMediaCopy,
  removeExpiredMedia,
  storeMessageMedia,
} from "../services/pagebot/mediaStore";
import { deleteShopData } from "../services/pagebot/shopCleanup";
import { PagebotShop } from "../models/pagebotShopModel";

const mocked = s3 as jest.Mocked<typeof s3>;
const BASE_URI = process.env.TEST_MONGODB_URI || "mongodb://localhost:27017/pagebot-media-test";
const DAY = 24 * 60 * 60 * 1000;
const shopId = new mongoose.Types.ObjectId();
const conversationId = new mongoose.Types.ObjectId();

/** What we uploaded, by key. */
let uploads: Map<string, { bytes: number; type: string }>;
let keyCounter = 0;

/** axios' answer for responseType "stream": a file of `size` bytes. */
function streamed(size: number, type = "image/jpeg", claimed: number | undefined = size) {
  return {
    data: Readable.from([Buffer.alloc(size, 1)]),
    headers: { "content-type": type, ...(claimed !== undefined && { "content-length": String(claimed) }) },
  } as any;
}

async function message(attachments: IPagebotAttachment[], ageDays = 0) {
  const m = await PagebotMessage.create({ shopId, conversationId, role: "customer", text: "", attachments });
  if (ageDays) await PagebotMessage.collection.updateOne({ _id: m._id }, { $set: { createdAt: new Date(Date.now() - ageDays * DAY) } });
  return m;
}

beforeAll(async () => {
  const uri = new URL(BASE_URI);
  uri.pathname = "/pagebot-media-test";
  await mongoose.connect(uri.toString());
  await mongoose.connection.db!.dropDatabase();
  await PagebotMessage.syncIndexes();
});

afterAll(async () => {
  await mongoose.connection.db!.dropDatabase();
  await mongoose.disconnect();
});

beforeEach(async () => {
  await PagebotMessage.deleteMany({});
  uploads = new Map();
  delete process.env.PAGEBOT_STORE_MEDIA;
  mocked.generateS3Key.mockImplementation(async (prefix) => `${prefix}/k${++keyCounter}`);
  mocked.uploadStreamToS3.mockImplementation(async (stream, key, type, bucket) => {
    expect(bucket).toBe("private-test-bucket");
    let bytes = 0;
    for await (const chunk of stream) bytes += chunk.length;
    uploads.set(key, { bytes, type });
    return `http://storage/${key}`;
  });
  mocked.deleteFromS3.mockResolvedValue(undefined);
  mocked.deleteObjectsWithPrefix.mockResolvedValue(0);
  mocked.getPresignedDownloadUrl.mockImplementation(async (key) => `https://signed.example/${key}?sig=1`);
});

describe("copying customer files", () => {
  it("copies photos, videos and voice into the chat's folder, and an ad's photo, but not our own product photo", async () => {
    jest.spyOn(axios, "get").mockImplementation(async (url: string) =>
      streamed(url.includes("video") ? 5000 : 300, url.includes("video") ? "video/mp4" : "image/jpeg")
    );
    const m = await message([
      { type: "image", url: "https://fbcdn.example/photo.jpg" },
      { type: "video", url: "https://fbcdn.example/video.mp4" },
      { type: "ad", url: "", title: "Eid sale", imageUrl: "https://fbcdn.example/ad.jpg", adId: "1" },
      { type: "link", url: "", title: "Black Dress", imageUrl: "http://localhost:3000/dress.jpg", ref: "p_1" },
    ]);
    await storeMessageMedia(m._id);

    const saved = (await PagebotMessage.findById(m._id))!;
    const [photo, video, ad, link] = saved.attachments;
    const folder = `pagebot/${shopId}/${conversationId}`;
    expect(photo.storedKey).toMatch(new RegExp(`^${folder}/`));
    expect(video.storedKey).toMatch(new RegExp(`^${folder}/`));
    expect(ad.storedImageKey).toMatch(new RegExp(`^${folder}/`));
    expect(link.storedImageKey).toBeUndefined();
    expect(uploads.get(video.storedKey!)).toEqual({ bytes: 5000, type: "video/mp4" });
    expect(uploads.get(photo.storedKey!)).toEqual({ bytes: 300, type: "image/jpeg" });
    // Facebook's link is kept too
    expect(photo.url).toBe("https://fbcdn.example/photo.jpg");
  });

  it("doesn't keep a file that is too big, and counts the try", async () => {
    jest.spyOn(axios, "get").mockResolvedValue(streamed(10, "image/jpeg", MAX_STORED_FILE_BYTES + 1));
    const m = await message([{ type: "file", url: "https://fbcdn.example/huge.pdf" }]);
    await storeMessageMedia(m._id);
    const [file] = (await PagebotMessage.findById(m._id))!.attachments;
    expect(file.storedKey).toBeUndefined();
    expect(file.storeTries).toBe(1);
    expect(uploads.size).toBe(0);
  });

  it("keeps the files that worked when another one in the same message fails", async () => {
    jest
      .spyOn(axios, "get")
      .mockRejectedValueOnce(new Error("link expired"))
      .mockResolvedValueOnce(streamed(100));
    const m = await message([
      { type: "image", url: "https://fbcdn.example/dead.jpg" },
      { type: "image", url: "https://fbcdn.example/ok.jpg" },
    ]);
    await storeMessageMedia(m._id);
    const [dead, ok] = (await PagebotMessage.findById(m._id))!.attachments;
    expect(dead.storedKey).toBeUndefined();
    expect(dead.storeTries).toBe(1);
    expect(ok.storedKey).toBeDefined();
  });

  it("copies in the background when a message is queued", async () => {
    jest.spyOn(axios, "get").mockImplementation(async () => streamed(50));
    const m = await message([{ type: "audio", url: "https://fbcdn.example/voice.mp4" }]);
    queueMediaCopy(m);
    queueMediaCopy(m); // queued once only
    await mediaCopiesSettled();
    expect((await PagebotMessage.findById(m._id))!.attachments[0].storedKey).toBeDefined();
    expect(axios.get).toHaveBeenCalledTimes(1);
  });

  it("does nothing with PAGEBOT_STORE_MEDIA=false", async () => {
    process.env.PAGEBOT_STORE_MEDIA = "false";
    const get = jest.spyOn(axios, "get");
    const m = await message([{ type: "image", url: "https://fbcdn.example/photo.jpg" }]);
    queueMediaCopy(m);
    await mediaCopiesSettled();
    expect(await catchUpMissedCopies()).toBe(0);
    expect(get).not.toHaveBeenCalled();
  });

  it("the hourly job retries missed copies from the last two weeks, a few times at most", async () => {
    jest.spyOn(axios, "get").mockImplementation(async () => streamed(10));
    const missed = await message([{ type: "image", url: "https://fbcdn.example/a.jpg" }], 2);
    const tooOld = await message([{ type: "image", url: "https://fbcdn.example/b.jpg" }], 20);
    const givenUp = await message([{ type: "image", url: "https://fbcdn.example/c.jpg", storeTries: MAX_STORE_TRIES }], 1);
    const done = await message([{ type: "image", url: "https://fbcdn.example/d.jpg", storedKey: "pagebot/x/y/z" }], 1);

    expect(await catchUpMissedCopies()).toBe(1);
    await mediaCopiesSettled();
    expect((await PagebotMessage.findById(missed._id))!.attachments[0].storedKey).toBeDefined();
    expect((await PagebotMessage.findById(tooOld._id))!.attachments[0].storedKey).toBeUndefined();
    expect((await PagebotMessage.findById(givenUp._id))!.attachments[0].storedKey).toBeUndefined();
    expect((await PagebotMessage.findById(done._id))!.attachments[0].storedKey).toBe("pagebot/x/y/z");
    expect(axios.get).toHaveBeenCalledTimes(1);
  });
});

describe("private links for the Inbox", () => {
  it("swaps our copies for short-lived signed links and hides the storage details", async () => {
    const shown = await attachmentForInbox({
      type: "ad",
      url: "",
      imageUrl: "https://fbcdn.example/ad.jpg",
      storedImageKey: "pagebot/s/c/ad",
      storeTries: 1,
    });
    expect(shown.imageUrl).toBe("https://signed.example/pagebot/s/c/ad?sig=1");
    expect(shown).not.toHaveProperty("storedImageKey");
    expect(shown).not.toHaveProperty("storeTries");
  });

  it("leaves Facebook's link when there is no copy", async () => {
    const shown = await attachmentForInbox({ type: "image", url: "https://fbcdn.example/p.jpg" });
    expect(shown.url).toBe("https://fbcdn.example/p.jpg");
    expect(mocked.getPresignedDownloadUrl).not.toHaveBeenCalled();
  });
});

describe("deleting old copies", () => {
  it("deletes photos after 90 days and videos after 30, and marks them removed", async () => {
    const oldPhoto = await message([{ type: "image", url: "u1", storedKey: "k/old-photo" }], 91);
    const recentPhoto = await message([{ type: "image", url: "u2", storedKey: "k/recent-photo" }], 60);
    const oldVideo = await message([{ type: "video", url: "u3", storedKey: "k/old-video" }], 31);
    const recentVideo = await message([{ type: "video", url: "u4", storedKey: "k/recent-video" }], 20);
    const oldAd = await message([{ type: "ad", url: "", imageUrl: "u5", storedImageKey: "k/old-ad" }], 100);

    expect(await removeExpiredMedia()).toBe(3);
    expect(mocked.deleteFromS3.mock.calls.map((c) => c[0]).sort()).toEqual(["k/old-ad", "k/old-photo", "k/old-video"]);
    expect(mocked.deleteFromS3.mock.calls.every((c) => c[1] === "private-test-bucket")).toBe(true);

    const photo = (await PagebotMessage.findById(oldPhoto._id))!.attachments[0];
    expect(photo.removed).toBe(true);
    expect(photo.storedKey).toBeUndefined();
    expect((await PagebotMessage.findById(oldAd._id))!.attachments[0].removed).toBe(true);
    expect((await PagebotMessage.findById(oldVideo._id))!.attachments[0].removed).toBe(true);
    expect((await PagebotMessage.findById(recentPhoto._id))!.attachments[0].storedKey).toBe("k/recent-photo");
    expect((await PagebotMessage.findById(recentVideo._id))!.attachments[0].storedKey).toBe("k/recent-video");
  });

  it("follows PAGEBOT_MEDIA_KEEP_DAYS and PAGEBOT_VIDEO_KEEP_DAYS", async () => {
    process.env.PAGEBOT_MEDIA_KEEP_DAYS = "10";
    process.env.PAGEBOT_VIDEO_KEEP_DAYS = "5";
    try {
      await message([{ type: "image", url: "u", storedKey: "k/photo" }], 11);
      await message([{ type: "video", url: "u", storedKey: "k/video" }], 6);
      await message([{ type: "image", url: "u", storedKey: "k/new" }], 4);
      expect(await removeExpiredMedia()).toBe(2);
    } finally {
      delete process.env.PAGEBOT_MEDIA_KEEP_DAYS;
      delete process.env.PAGEBOT_VIDEO_KEEP_DAYS;
    }
  });

  it("deletes a whole shop's folder", async () => {
    await deleteShopMedia(shopId);
    expect(mocked.deleteObjectsWithPrefix).toHaveBeenCalledWith(`pagebot/${shopId}/`, "private-test-bucket");
  });
});

describe("B5: deleting a shop while its files are copying leaves nothing behind", () => {
  it("deletes a copy that finished after its message was deleted", async () => {
    const m = await message([{ type: "image", url: "https://fbcdn.example/late.jpg" }]);
    // The shop is deleted while the file downloads
    jest.spyOn(axios, "get").mockImplementation(async () => {
      await PagebotMessage.deleteOne({ _id: m._id });
      return streamed(100);
    });
    await storeMessageMedia(m._id);
    expect(uploads.size).toBe(1);
    const [key] = [...uploads.keys()];
    expect(mocked.deleteFromS3).toHaveBeenCalledWith(key, "private-test-bucket");
  });

  it("keeps a copy whose message is still there", async () => {
    jest.spyOn(axios, "get").mockResolvedValue(streamed(100));
    const m = await message([{ type: "image", url: "https://fbcdn.example/fine.jpg" }]);
    await storeMessageMedia(m._id);
    expect(mocked.deleteFromS3).not.toHaveBeenCalled();
    expect((await PagebotMessage.findById(m._id))!.attachments[0].storedKey).toBeDefined();
  });

  it("deletes a shop's messages before its files", async () => {
    const shop = await PagebotShop.create({ ownerId: "owner-b5", name: "B5 Shop" });
    await PagebotMessage.create({ shopId: shop._id, conversationId, role: "customer", text: "hi", attachments: [] });
    let messagesLeftWhenFilesWent = -1;
    mocked.deleteObjectsWithPrefix.mockImplementation(async () => {
      messagesLeftWhenFilesWent = await PagebotMessage.countDocuments({ shopId: shop._id });
      return 0;
    });
    await deleteShopData(shop._id, {});
    expect(messagesLeftWhenFilesWent).toBe(0);
    expect(mocked.deleteObjectsWithPrefix).toHaveBeenCalledWith(`pagebot/${shop._id}/`, "private-test-bucket");
    expect(await PagebotShop.findById(shop._id)).toBeNull();
  });
});
