"use client";

/**
 * Browser-side photo upload helpers: per-file XHR upload with progress, optional client-side
 * downscale of very large images, and fallback to the offline queue (src/lib/offline/queue.ts)
 * when the network is unavailable. The server endpoint is idempotent by clientId, so a queued
 * retry of a request that actually reached the server never creates a duplicate.
 */

export const PHOTO_UPLOAD_ENDPOINT = "/api/uploads/photo";
/** Only images larger than this are downscaled before upload; everything else is sent untouched. */
export const DOWNSCALE_THRESHOLD_BYTES = 15 * 1024 * 1024;
export const DOWNSCALE_MAX_EDGE = 4096;

export interface PhotoUploadFields {
  projectId: string;
  areaId?: string | null;
  walkthroughId?: string | null;
  observationId?: string | null;
  phase?: string | null;
}

export interface UploadedPhotoInfo {
  id: string;
  thumbUrl?: string;
}

export type PhotoUploadResult =
  | { status: "uploaded"; photo: UploadedPhotoInfo; duplicate: "exact" | "near" | null; duplicateOfId: string | null }
  | { status: "queued" }
  | { status: "error"; error: string };

interface ServerFileResult {
  ok: boolean;
  error?: string;
  photo?: { id: string; thumbUrl?: string };
  duplicate?: "exact" | "near" | null;
  duplicateOfId?: string | null;
}

export function newClientId(): string {
  if (typeof crypto !== "undefined" && "randomUUID" in crypto) return crypto.randomUUID();
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
}

function fieldsRecord(fields: PhotoUploadFields, clientId: string): Record<string, string> {
  const out: Record<string, string> = { projectId: fields.projectId, clientId };
  if (fields.areaId) out.areaId = fields.areaId;
  if (fields.walkthroughId) out.walkthroughId = fields.walkthroughId;
  if (fields.observationId) out.observationId = fields.observationId;
  if (fields.phase) out.phase = fields.phase;
  return out;
}

/** Downscale to ≤ 4096px long edge, but only for files over 15 MB. Returns the original otherwise. */
export async function maybeDownscale(file: File): Promise<{ blob: Blob; filename: string; downscaled: boolean }> {
  if (file.size <= DOWNSCALE_THRESHOLD_BYTES || typeof createImageBitmap !== "function") return { blob: file, filename: file.name || "photo.jpg", downscaled: false };
  try {
    const bmp = await createImageBitmap(file, { imageOrientation: "from-image" });
    const scale = Math.min(1, DOWNSCALE_MAX_EDGE / Math.max(bmp.width, bmp.height));
    if (scale >= 1) {
      bmp.close();
      return { blob: file, filename: file.name || "photo.jpg", downscaled: false };
    }
    const w = Math.round(bmp.width * scale);
    const h = Math.round(bmp.height * scale);
    const canvas = document.createElement("canvas");
    canvas.width = w;
    canvas.height = h;
    const g = canvas.getContext("2d");
    if (!g) throw new Error("no 2d context");
    g.imageSmoothingQuality = "high";
    g.drawImage(bmp, 0, 0, w, h);
    bmp.close();
    const blob = await new Promise<Blob | null>((res) => canvas.toBlob(res, "image/jpeg", 0.9));
    if (!blob) throw new Error("encode failed");
    const base = (file.name || "photo").replace(/\.[^.]+$/, "");
    return { blob, filename: `${base}.jpg`, downscaled: true };
  } catch {
    // Browser can't decode (e.g. HEIC on non-Safari): send the original and let the server decide.
    return { blob: file, filename: file.name || "photo.jpg", downscaled: false };
  }
}

class NetworkError extends Error {}

function xhrUpload(form: FormData, onProgress: (fraction: number) => void): Promise<{ status: number; body: unknown }> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("POST", PHOTO_UPLOAD_ENDPOINT);
    xhr.responseType = "json";
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable) onProgress(e.loaded / e.total);
    };
    xhr.onload = () => resolve({ status: xhr.status, body: xhr.response });
    xhr.onerror = () => reject(new NetworkError("Network error"));
    xhr.ontimeout = () => reject(new NetworkError("Upload timed out"));
    xhr.timeout = 5 * 60 * 1000;
    xhr.send(form);
  });
}

async function enqueue(clientId: string, fields: Record<string, string>, blob: Blob, filename: string) {
  const { enqueueUpload } = await import("@/lib/offline/queue");
  await enqueueUpload({ id: clientId, kind: "photo", endpoint: PHOTO_UPLOAD_ENDPOINT, fields, blob, filename, createdAt: Date.now() });
}

/**
 * Upload one photo. Falls back to the offline queue on network failure / offline / 5xx.
 * 4xx responses (validation, permissions) are reported as errors — retrying would not help.
 */
export async function uploadPhoto(file: File, fields: PhotoUploadFields, onProgress: (fraction: number) => void, clientId = newClientId()): Promise<PhotoUploadResult> {
  const { blob, filename } = await maybeDownscale(file);
  const rec = fieldsRecord(fields, clientId);
  const queue = async (): Promise<PhotoUploadResult> => {
    try {
      await enqueue(clientId, rec, blob, filename);
      return { status: "queued" };
    } catch {
      return { status: "error", error: "Offline and could not save the photo for later upload." };
    }
  };
  if (typeof navigator !== "undefined" && navigator.onLine === false) return queue();

  const form = new FormData();
  for (const [k, v] of Object.entries(rec)) form.append(k, v);
  form.append("file", blob, filename);
  try {
    const { status, body } = await xhrUpload(form, onProgress);
    if (status >= 500 || status === 0) return queue();
    const b = (body ?? {}) as { error?: string; results?: ServerFileResult[] };
    if (status >= 400) return { status: "error", error: b.results?.[0]?.error ?? b.error ?? `Upload failed (${status})` };
    const r = b.results?.[0];
    if (!r || !r.ok || !r.photo) return { status: "error", error: r?.error ?? "Upload failed" };
    return { status: "uploaded", photo: r.photo, duplicate: r.duplicate ?? null, duplicateOfId: r.duplicateOfId ?? null };
  } catch (e) {
    if (e instanceof NetworkError) return queue();
    return { status: "error", error: e instanceof Error ? e.message : "Upload failed" };
  }
}
