import {
  S3Client,
  PutObjectCommand,
  GetObjectCommand,
  DeleteObjectCommand,
  ListObjectsV2Command,
  HeadBucketCommand,
  CreateBucketCommand,
  PutBucketCorsCommand,
} from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { Upload } from "@aws-sdk/lib-storage";
import crypto from "crypto";
import { Readable } from "stream";
import { promisify } from "util";
import fs from "fs";

const randomBytes = promisify(crypto.randomBytes);

// Object storage settings. Any S3-compatible store works: SeaweedFS in local dev
// (docker compose up -d storage), real S3 or LocalStack elsewhere.
//
// STORAGE_* variables win. Without them:
// - in production, fall back to the old AWS_* variables (the VM deploy still uses them);
// - everywhere else (dev, tests), use the local SeaweedFS defaults from docker-compose.yaml,
//   so dev mode needs no storage settings at all.
const isProduction = process.env.NODE_ENV === "production";
const devDefaults = {
  endpoint: "http://localhost:8333",
  region: "us-east-1",
  bucket: "fb-clone-dev",
  accessKeyId: "devaccesskey", // dev-only logins from deploy/storage/s3.json
  secretAccessKey: "devsecretkey123",
};
const pick = (storageVar: string, awsVar: string, devValue: string) =>
  process.env[storageVar] ||
  (isProduction ? process.env[awsVar] : undefined) ||
  (isProduction ? undefined : devValue);

const endpoint = pick("STORAGE_ENDPOINT", "AWS_ENDPOINT_URL", devDefaults.endpoint);
const region = pick("STORAGE_REGION", "AWS_REGION", devDefaults.region);
const bucketName = pick("STORAGE_BUCKET", "AWS_S3_BUCKET", devDefaults.bucket);
const accessKeyId = pick("STORAGE_ACCESS_KEY_ID", "AWS_ACCESS_KEY_ID", devDefaults.accessKeyId);
const secretAccessKey = pick(
  "STORAGE_SECRET_ACCESS_KEY",
  "AWS_SECRET_ACCESS_KEY",
  devDefaults.secretAccessKey
);
// Where browsers fetch objects from. Defaults to the endpoint itself.
const publicBaseUrl = (process.env.STORAGE_PUBLIC_URL || endpoint || "").replace(/\/+$/, "");

if (!region || !bucketName || !accessKeyId || !secretAccessKey) {
  throw new Error("Missing object storage environment variables (STORAGE_*)");
}

export const storageBucket: string = bucketName;

/** Where our own storage lives (the S3 endpoint and the public URL), for code that must tell our files from others'. */
export const storageBaseUrls: string[] = [endpoint, publicBaseUrl].filter((u): u is string => Boolean(u));

/**
 * A second bucket nobody can read without a signed link, for private files such as PageBot
 * customers' photos (the main bucket is public: product photos and avatars load straight from it).
 * Dev uses a local "fb-clone-private"; on a server set STORAGE_PRIVATE_BUCKET, or private files
 * fall back to the main bucket (readable by anyone who has a file's random address).
 */
export const privateBucket: string =
  process.env.STORAGE_PRIVATE_BUCKET || (isProduction ? bucketName : "fb-clone-private");
if (privateBucket === bucketName) {
  console.warn("STORAGE_PRIVATE_BUCKET is not set: private files (PageBot customer media) go to the public bucket");
}

const s3 = new S3Client({
  region,
  endpoint,
  credentials: {
    accessKeyId,
    secretAccessKey,
  },
  // With a custom endpoint (SeaweedFS, LocalStack), put the bucket in the URL path
  // (http://host/bucket/key) instead of the hostname (http://bucket.host/key).
  forcePathStyle: Boolean(endpoint),
});

/**
 * Public URL of an object, as browsers and email links use it
 */
export const objectUrl = (key: string): string =>
  endpoint
    ? `${publicBaseUrl}/${bucketName}/${key}`
    : `https://${bucketName}.s3.${region}.amazonaws.com/${key}`;

/**
 * Turns one of our own object URLs (from objectUrl) back into its key.
 * Returns undefined for any URL that is not in our bucket.
 */
export const keyFromObjectUrl = (url: string): string | undefined => {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return undefined;
  }
  const prefix = objectUrl("");
  const key = endpoint
    ? url.startsWith(prefix)
      ? url.slice(prefix.length)
      : undefined
    : parsed.hostname.startsWith(`${bucketName}.s3.`)
      ? parsed.pathname.slice(1)
      : undefined;
  if (!key || key.includes("..")) return undefined;
  return decodeURIComponent(key.split("?")[0]);
};

/**
 * Creates the bucket if it does not exist yet (local storage starts empty).
 * Only runs against a custom endpoint; real S3 buckets come from Terraform.
 */
export const ensureBucket = async (): Promise<void> => {
  if (!endpoint) return;
  if (privateBucket !== bucketName) {
    try {
      await s3.send(new HeadBucketCommand({ Bucket: privateBucket }));
    } catch {
      await s3.send(new CreateBucketCommand({ Bucket: privateBucket }));
      console.log(`Created private storage bucket ${privateBucket}`);
    }
  }
  try {
    await s3.send(new HeadBucketCommand({ Bucket: bucketName }));
  } catch {
    await s3.send(new CreateBucketCommand({ Bucket: bucketName }));
    console.log(`Created storage bucket ${bucketName}`);
  }
  // Browsers upload straight to storage with presigned URLs, so allow cross-origin PUTs
  await s3.send(
    new PutBucketCorsCommand({
      Bucket: bucketName,
      CORSConfiguration: {
        CORSRules: [
          {
            AllowedOrigins: ["*"],
            AllowedMethods: ["GET", "PUT", "HEAD"],
            AllowedHeaders: ["*"],
            ExposeHeaders: ["ETag"],
            MaxAgeSeconds: 3600,
          },
        ],
      },
    })
  );
};

/**
 * Generates a unique S3 key for a file
 * @param prefix Optional prefix for the key (e.g., username)
 * @returns A unique S3 key
 */
export const generateS3Key = async (prefix?: string): Promise<string> => {
  const rawBytes = await randomBytes(16);
  const key = rawBytes.toString("hex");
  
  if (prefix) {
    return `${prefix}/${key}`;
  }
  
  return key;
};

/**
 * Uploads a stream directly to S3 using the Upload class which handles
 * stream management and multipart uploads automatically
 * @param stream The readable stream to upload
 * @param key The S3 key for the object
 * @param contentType The content type of the object
 * @returns The URL of the uploaded object
 */
export const uploadStreamToS3 = async (
  stream: Readable,
  key: string,
  contentType: string,
  bucket: string = bucketName
): Promise<string> => {
  const params = {
    Bucket: bucket,
    Key: key,
    Body: stream,
    ContentType: contentType,
  };

  const upload = new Upload({
    client: s3,
    params,
  });

  await upload.done();

  return objectUrl(key);
};

/**
 * Uploads a local file and returns its public URL
 */
export const uploadFileToS3 = async (
  localPath: string,
  key: string,
  contentType: string
): Promise<string> => uploadStreamToS3(fs.createReadStream(localPath), key, contentType);

/**
 * Gets a presigned URL for uploading directly to S3
 * @param key The S3 key for the object
 * @param contentType The content type of the object
 * @returns The presigned URL
 */
export const getPresignedUploadUrl = async (
  key: string,
  contentType: string,
  // When given, the size is part of the signature: the link only accepts a file of exactly this size
  contentLength?: number
): Promise<string> => {
  const params = {
    Bucket: bucketName,
    Key: key,
    ContentType: contentType,
    ...(contentLength !== undefined && { ContentLength: contentLength }),
  };

  const command = new PutObjectCommand(params);
  return await getSignedUrl(s3, command, { expiresIn: 60 });
};

/**
 * Downloads a file from S3 to a local file path
 * @param key The S3 key for the object
 * @param localPath The local file path to save the downloaded file
 * @returns Promise that resolves when the download is complete
 */
export const downloadFromS3 = async (
  key: string,
  localPath: string,
  abortSignal?: AbortSignal
): Promise<void> => {
  const params = {
    Bucket: bucketName,
    Key: key,
  };

  const command = new GetObjectCommand(params);
  const response = await s3.send(command, { abortSignal });
  
  // Create a write stream to save the file locally
  const writeStream = fs.createWriteStream(localPath);
  
  // Pipe the response body to the write stream
  if (response.Body instanceof Readable) {
    response.Body.pipe(writeStream);
  } else {
    throw new Error("Response body is not a readable stream");
  }

  // Wait for the write stream to finish
  return new Promise((resolve, reject) => {
    writeStream.on("finish", resolve);
    writeStream.on("error", reject);
  });
};

/**
 * Deletes an object from S3
 * @param key The S3 key for the object to delete
 * @returns Promise that resolves when the deletion is complete
 */
export const deleteFromS3 = async (key: string, bucket: string = bucketName): Promise<void> => {
  const params = {
    Bucket: bucket,
    Key: key,
  };

  const command = new DeleteObjectCommand(params);
  await s3.send(command);
};

export default s3;
/** Every object under a prefix (e.g. "dubbed/"), with its last-modified time */
export const listObjects = async (
  prefix: string,
  bucket: string = bucketName
): Promise<{ key: string; lastModified: Date }[]> => {
  const objects: { key: string; lastModified: Date }[] = [];
  let ContinuationToken: string | undefined;
  do {
    const page = await s3.send(
      new ListObjectsV2Command({ Bucket: bucket, Prefix: prefix, ContinuationToken })
    );
    for (const item of page.Contents ?? []) {
      if (item.Key && item.LastModified) objects.push({ key: item.Key, lastModified: item.LastModified });
    }
    ContinuationToken = page.IsTruncated ? page.NextContinuationToken : undefined;
  } while (ContinuationToken);
  return objects;
};

/** A private, short-lived link to read one object (for files that must not be public) */
export const getPresignedDownloadUrl = async (
  key: string,
  expiresIn = 3600,
  bucket: string = privateBucket
): Promise<string> => getSignedUrl(s3, new GetObjectCommand({ Bucket: bucket, Key: key }), { expiresIn });

/** Deletes every object under a prefix (e.g. "pagebot/<shopId>/"). Returns how many were deleted. */
export const deleteObjectsWithPrefix = async (prefix: string, bucket: string = bucketName): Promise<number> => {
  const objects = await listObjects(prefix, bucket);
  for (const { key } of objects) await deleteFromS3(key, bucket);
  return objects.length;
};
