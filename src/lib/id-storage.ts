import crypto from "crypto";
import fs from "fs/promises";
import path from "path";
import {
  DeleteObjectsCommand,
  GetObjectCommand,
  ListObjectsV2Command,
  PutObjectCommand,
  S3Client,
} from "@aws-sdk/client-s3";

/**
 * Where devotees' ID photos live (src/lib/stay-ids.ts): a private Cloudflare R2 bucket of their
 * own — not the database, and not the backups bucket, so a database backup never carries
 * anyone's Aadhaar card and the two can be given different keys.
 *
 * **Nothing is ever served from the bucket directly.** It stays private; the API reads a photo
 * and passes it on only after checking who is asking, and logs that it did (`StayIdView`).
 * A pre-signed URL would be quicker, but anyone the URL reached could open it, and the view
 * could not be logged.
 *
 * Without `R2_IDS_BUCKET`, development keeps photos in `.id-uploads/` beside the code
 * (git-ignored) so the link can be tried on a laptop; production refuses uploads instead
 * (ID_STORAGE_UNAVAILABLE) — a server's local disk is wiped on every deploy, and the photos
 * would quietly vanish.
 */

export interface IdStorage {
  /** "r2" or "local", for the log line at boot and for tests. */
  kind: "r2" | "local";
  put(key: string, body: Buffer, contentType: string): Promise<void>;
  get(key: string): Promise<{ body: Buffer; contentType: string } | null>;
  remove(keys: readonly string[]): Promise<void>;
  /**
   * Every ID photo in storage, records or not — for after the event. A replaced photo whose
   * delete failed has no record pointing at it, and would otherwise outlive the deadline.
   */
  removeAll(): Promise<number>;
}

/** Every photo key starts with this (`newPhotoKey`); nothing else in the bucket is touched. */
const PREFIX = "ids/";

const LOCAL_DIR = () => path.resolve(process.cwd(), ".id-uploads");

/** Read at call time, like every env read in this tree (src/env.ts). */
export function idStorage(): IdStorage | null {
  const bucket = process.env.R2_IDS_BUCKET?.trim();
  const accountId = process.env.R2_ACCOUNT_ID?.trim();
  // Its own token when given — the owner can scope one to this bucket alone — else the
  // backups token, which then needs this bucket added to it.
  const accessKeyId = (process.env.R2_IDS_ACCESS_KEY_ID || process.env.R2_ACCESS_KEY_ID)?.trim();
  const secretAccessKey = (
    process.env.R2_IDS_SECRET_ACCESS_KEY || process.env.R2_SECRET_ACCESS_KEY
  )?.trim();

  if (bucket && accountId && accessKeyId && secretAccessKey) {
    return r2Storage(
      bucket,
      new S3Client({
        region: "auto",
        endpoint:
          process.env.R2_ENDPOINT?.trim() || `https://${accountId}.r2.cloudflarestorage.com`,
        credentials: { accessKeyId, secretAccessKey },
        // As in src/lib/backup.ts: Cloudflare asks for checksums only when the operation needs one.
        requestChecksumCalculation: "WHEN_REQUIRED",
        responseChecksumValidation: "WHEN_REQUIRED",
      })
    );
  }
  if (process.env.NODE_ENV === "production") return null;
  return localStorage(LOCAL_DIR());
}

function r2Storage(bucket: string, client: S3Client): IdStorage {
  return {
    kind: "r2",
    async put(key, body, contentType) {
      await client.send(
        new PutObjectCommand({ Bucket: bucket, Key: key, Body: body, ContentType: contentType })
      );
    },
    async get(key) {
      try {
        const out = await client.send(new GetObjectCommand({ Bucket: bucket, Key: key }));
        if (!out.Body) return null;
        const bytes = await out.Body.transformToByteArray();
        return {
          body: Buffer.from(bytes),
          contentType: out.ContentType ?? "application/octet-stream",
        };
      } catch (error) {
        if ((error as { name?: string }).name === "NoSuchKey") return null;
        throw error;
      }
    },
    async remove(keys) {
      // DeleteObjects takes at most 1000 keys a call.
      for (let i = 0; i < keys.length; i += 1000) {
        const batch = keys.slice(i, i + 1000);
        if (batch.length === 0) continue;
        await client.send(
          new DeleteObjectsCommand({
            Bucket: bucket,
            Delete: { Objects: batch.map(Key => ({ Key })), Quiet: true },
          })
        );
      }
    },
    async removeAll() {
      let removed = 0;
      // Listing again from the start after each delete, rather than paging with a token,
      // because the deletes change what the next page would have been.
      for (;;) {
        const page = await client.send(
          new ListObjectsV2Command({ Bucket: bucket, Prefix: PREFIX })
        );
        const keys = (page.Contents ?? []).map(o => o.Key).filter((k): k is string => !!k);
        if (keys.length === 0) return removed;
        await this.remove(keys);
        removed += keys.length;
      }
    },
  };
}

/** Keys are ours (`newPhotoKey`), but a key is still never trusted to stay inside the folder. */
function localPath(root: string, key: string) {
  const full = path.resolve(root, key);
  if (!full.startsWith(root + path.sep)) throw new Error(`Refusing ID key outside storage: ${key}`);
  return full;
}

function localStorage(root: string): IdStorage {
  return {
    kind: "local",
    async put(key, body, contentType) {
      const file = localPath(root, key);
      await fs.mkdir(path.dirname(file), { recursive: true });
      await fs.writeFile(file, body);
      await fs.writeFile(`${file}.type`, contentType);
    },
    async get(key) {
      const file = localPath(root, key);
      try {
        const [body, contentType] = await Promise.all([
          fs.readFile(file),
          fs.readFile(`${file}.type`, "utf8").catch(() => "application/octet-stream"),
        ]);
        return { body, contentType };
      } catch {
        return null;
      }
    },
    async remove(keys) {
      for (const key of keys) {
        const file = localPath(root, key);
        await fs.rm(file, { force: true });
        await fs.rm(`${file}.type`, { force: true });
      }
    },
    async removeAll() {
      const dir = path.join(root, PREFIX);
      const count = await fs
        .readdir(dir, { recursive: true, withFileTypes: true })
        .then(entries => entries.filter(e => e.isFile() && !e.name.endsWith(".type")).length)
        .catch(() => 0);
      await fs.rm(dir, { recursive: true, force: true });
      return count;
    },
  };
}

/** `ids/<registration>/<member>/<random>-<side>.<ext>` — random, so a replaced photo never collides. */
export function newPhotoKey(
  registrationId: string,
  memberId: string,
  side: "front" | "back",
  ext: string
) {
  const nonce = crypto.randomBytes(8).toString("hex");
  return `ids/${registrationId}/${memberId}/${nonce}-${side}.${ext}`;
}
