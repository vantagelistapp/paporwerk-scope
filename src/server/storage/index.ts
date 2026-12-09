import "server-only";
import { promises as fs } from "node:fs";
import path from "node:path";
import { env } from "@/server/env";
import { hmac, safeEqual } from "@/server/auth/crypto";

/**
 * Private object storage. Objects are NEVER publicly addressable; the app serves them
 * through /api/media/<key> with an HMAC signature + expiry minted only after a
 * tenant-checked lookup. Keys always start with `org/<orgId>/`.
 */
export interface StorageDriver {
  put(key: string, body: Buffer, contentType: string): Promise<void>;
  get(key: string): Promise<Buffer>;
  delete(key: string): Promise<void>;
}

class LocalDriver implements StorageDriver {
  constructor(private root: string) {}
  private p(key: string) {
    const full = path.resolve(this.root, key);
    if (!full.startsWith(path.resolve(this.root) + path.sep)) throw new Error("Invalid storage key");
    return full;
  }
  async put(key: string, body: Buffer) {
    const f = this.p(key);
    await fs.mkdir(path.dirname(f), { recursive: true });
    await fs.writeFile(f, body);
  }
  async get(key: string) {
    return fs.readFile(this.p(key));
  }
  async delete(key: string) {
    await fs.rm(this.p(key), { force: true });
  }
}

class S3Driver implements StorageDriver {
  private clientP = (async () => {
    const { S3Client } = await import("@aws-sdk/client-s3");
    const e = env();
    return new S3Client({
      region: e.S3_REGION ?? "auto",
      endpoint: e.S3_ENDPOINT,
      forcePathStyle: !!e.S3_ENDPOINT,
      credentials: e.S3_ACCESS_KEY_ID ? { accessKeyId: e.S3_ACCESS_KEY_ID, secretAccessKey: e.S3_SECRET_ACCESS_KEY ?? "" } : undefined,
    });
  })();
  async put(key: string, body: Buffer, contentType: string) {
    const { PutObjectCommand } = await import("@aws-sdk/client-s3");
    await (await this.clientP).send(new PutObjectCommand({ Bucket: env().S3_BUCKET, Key: key, Body: body, ContentType: contentType }));
  }
  async get(key: string) {
    const { GetObjectCommand } = await import("@aws-sdk/client-s3");
    const r = await (await this.clientP).send(new GetObjectCommand({ Bucket: env().S3_BUCKET, Key: key }));
    return Buffer.from(await r.Body!.transformToByteArray());
  }
  async delete(key: string) {
    const { DeleteObjectCommand } = await import("@aws-sdk/client-s3");
    await (await this.clientP).send(new DeleteObjectCommand({ Bucket: env().S3_BUCKET, Key: key }));
  }
}

let driver: StorageDriver | null = null;
export function storage(): StorageDriver {
  if (!driver) {
    const e = env();
    if (e.STORAGE_DRIVER === "local" && e.NODE_ENV === "production")
      console.warn(
        `[storage] STORAGE_DRIVER=local in production (${path.resolve(e.STORAGE_LOCAL_DIR)}). On Railway/containers this directory is wiped on every deploy unless it is on a mounted volume — use STORAGE_DRIVER=s3 or mount a volume there.`,
      );
    if (e.STORAGE_DRIVER === "s3" && !e.S3_BUCKET) throw new Error("STORAGE_DRIVER=s3 requires S3_BUCKET");
    driver = e.STORAGE_DRIVER === "s3" ? new S3Driver() : new LocalDriver(path.resolve(e.STORAGE_LOCAL_DIR));
  }
  return driver;
}

export function orgKey(orgId: string, kind: "photos" | "audio" | "documents" | "branding" | "exports" | "signatures", name: string) {
  if (!/^[0-9a-f-]{36}$/.test(orgId)) throw new Error("Invalid orgId");
  if (!/^[A-Za-z0-9._-]+$/.test(name)) throw new Error("Invalid object name");
  return `org/${orgId}/${kind}/${name}`;
}

/** Signed, expiring URL for a private object. Call ONLY after verifying the caller may read it. */
export function signedMediaUrl(key: string, opts: { ttlSec?: number; download?: string } = {}): string {
  const exp = Math.floor(Date.now() / 1000) + (opts.ttlSec ?? 3600);
  const sig = hmac(`${key}|${exp}`);
  const q = new URLSearchParams({ exp: String(exp), sig });
  if (opts.download) q.set("dl", opts.download);
  return `/api/media/${key.split("/").map(encodeURIComponent).join("/")}?${q}`;
}
export function verifyMediaSignature(key: string, exp: string | null, sig: string | null): boolean {
  if (!exp || !sig || !/^\d+$/.test(exp)) return false;
  if (Number(exp) < Date.now() / 1000) return false;
  return safeEqual(hmac(`${key}|${exp}`), sig);
}
