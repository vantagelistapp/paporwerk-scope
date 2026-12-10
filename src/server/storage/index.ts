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
  /**
   * Up to `limit` keys that start with `prefix` (no particular order). Used by the account-deletion
   * purge to remove every object of a deleted organization in batches.
   */
  list(prefix: string, limit: number): Promise<string[]>;
  /** Delete many keys (missing keys are ignored). */
  deleteMany(keys: string[]): Promise<void>;
  /** Optional clean-up after a prefix has been emptied (local folders). */
  removeEmptyPrefix?(prefix: string): Promise<void>;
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
  async list(prefix: string, limit: number) {
    const root = path.resolve(this.root);
    // Walk the deepest folder the prefix names ("org/<id>/" → that folder), then filter by prefix.
    const dirKey = prefix.slice(0, prefix.lastIndexOf("/") + 1).replace(/\/+$/, "");
    const dir = dirKey ? this.p(dirKey) : root;
    const out: string[] = [];
    const walk = async (d: string) => {
      let entries: import("node:fs").Dirent[];
      try {
        entries = await fs.readdir(d, { withFileTypes: true });
      } catch {
        return;
      }
      for (const e of entries) {
        if (out.length >= limit) return;
        const full = path.join(d, e.name);
        if (e.isDirectory()) await walk(full);
        else {
          const key = path.relative(root, full).split(path.sep).join("/");
          if (key.startsWith(prefix)) out.push(key);
        }
      }
    };
    await walk(dir);
    return out;
  }
  async deleteMany(keys: string[]) {
    for (const k of keys) await this.delete(k);
  }
  /** Local only: remove the (now empty) folders under a purged prefix. */
  async removeEmptyPrefix(prefix: string) {
    if (!prefix.endsWith("/")) return;
    const dirKey = prefix.replace(/\/+$/, "");
    if (dirKey) await fs.rm(this.p(dirKey), { recursive: true, force: true });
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
  async list(prefix: string, limit: number) {
    const { ListObjectsV2Command } = await import("@aws-sdk/client-s3");
    const r = await (await this.clientP).send(new ListObjectsV2Command({ Bucket: env().S3_BUCKET, Prefix: prefix, MaxKeys: Math.min(limit, 1000) }));
    return (r.Contents ?? []).map((o) => o.Key).filter((k): k is string => !!k);
  }
  async deleteMany(keys: string[]) {
    if (!keys.length) return;
    const { DeleteObjectsCommand } = await import("@aws-sdk/client-s3");
    for (let i = 0; i < keys.length; i += 1000) {
      const r = await (await this.clientP).send(
        new DeleteObjectsCommand({ Bucket: env().S3_BUCKET, Delete: { Objects: keys.slice(i, i + 1000).map((Key) => ({ Key })), Quiet: true } }),
      );
      if (r.Errors?.length) throw new Error(`S3 refused to delete ${r.Errors.length} object(s): ${r.Errors[0]?.Code ?? ""} ${r.Errors[0]?.Message ?? ""}`.trim());
    }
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

/** Every object of an organization lives under this prefix (see orgKey). */
export function orgPrefix(orgId: string) {
  if (!/^[0-9a-f-]{36}$/.test(orgId)) throw new Error("Invalid orgId");
  return `org/${orgId}/`;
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
