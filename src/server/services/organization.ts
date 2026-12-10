import "server-only";
import { and, eq, ne } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import sharp from "sharp";
import { z } from "zod";
import { db } from "@/server/db";
import { organizations, sessions, users } from "@/server/db/schema";
import type { OrgContext } from "@/server/context";
import { assertRole } from "@/server/context";
import { audit } from "@/server/audit";
import { invalid, notFound } from "@/server/errors";
import { env } from "@/server/env";
import { sniffMime } from "@/server/auth/api";
import { orgKey, signedMediaUrl, storage } from "@/server/storage";
import { hashPassword, verifyPassword } from "@/server/auth/crypto";
import { isValidTimeZone } from "@/lib/schedule/time";

/* ─────────── Organization branding ─────────── */
const opt = (max = 500) => z.string().trim().max(max).optional().nullable().transform((v) => (v ? v : null));
const pctField = (label: string) =>
  z
    .string()
    .trim()
    .optional()
    .nullable()
    .transform((v) => (v ? v : "0"))
    .refine((v) => /^\d{1,3}(\.\d{1,4})?$/.test(v) && Number(v) <= 100, `${label} must be a number between 0 and 100`);

export const OrgBrandingInput = z.object({
  name: z.string().trim().min(1, "Company name is required").max(160),
  legalName: opt(200),
  email: z.string().trim().toLowerCase().email("Enter a valid email").max(200).optional().nullable().or(z.literal("")).transform((v) => v || null),
  phone: opt(60),
  website: opt(200),
  addressLine1: opt(200),
  addressLine2: opt(200),
  city: opt(100),
  region: opt(100),
  postalCode: opt(20),
  country: opt(60),
  licenseText: opt(1000),
  brandColor: z.string().trim().regex(/^#[0-9a-fA-F]{6}$/, "Brand color must be a hex color like #1F3A5F").transform((v) => v.toUpperCase()),
  documentFooter: opt(1000),
  defaultTaxRatePct: pctField("Tax rate"),
  defaultMarkupPct: pctField("Markup"),
  defaultWastePct: pctField("Waste"),
  currency: z.string().trim().toUpperCase().regex(/^[A-Z]{3}$/, "Use a 3-letter currency code").default("USD"),
  /** IANA zone for the schedule. Empty = leave unchanged (still unset until the first event is scheduled). */
  timeZone: z
    .string()
    .trim()
    .optional()
    .nullable()
    .transform((v) => v || undefined)
    .refine((v) => v === undefined || isValidTimeZone(v), "Pick a valid time zone"),
});

export async function getOrganization(ctx: OrgContext) {
  const [o] = await db.select().from(organizations).where(eq(organizations.id, ctx.orgId)).limit(1);
  if (!o) throw notFound("Organization");
  return { ...o, logoUrl: o.logoStorageKey ? signedMediaUrl(o.logoStorageKey) : null };
}

/** Branding is "complete enough" for professional documents when these are set. */
export function brandingGaps(o: Pick<typeof organizations.$inferSelect, "logoStorageKey" | "phone" | "email" | "addressLine1">) {
  const gaps: string[] = [];
  if (!o.logoStorageKey) gaps.push("logo");
  if (!o.phone && !o.email) gaps.push("contact details");
  if (!o.addressLine1) gaps.push("business address");
  return gaps;
}

export async function updateOrganization(ctx: OrgContext, input: z.input<typeof OrgBrandingInput>) {
  assertRole(ctx, "admin");
  const d = OrgBrandingInput.parse(input);
  const [o] = await db.update(organizations).set({ ...d, updatedAt: new Date() }).where(eq(organizations.id, ctx.orgId)).returning();
  await audit(ctx, "organization.update", { type: "organization", id: ctx.orgId }, { fields: Object.keys(input) });
  return o;
}

const LOGO_TYPES = new Set(["image/png", "image/jpeg", "image/webp"]);
/** Validates by magic bytes, normalizes to PNG (max 600px), stores privately, replaces previous logo. */
export async function uploadLogo(ctx: OrgContext, bytes: Buffer) {
  assertRole(ctx, "admin");
  if (bytes.length === 0) throw invalid("Choose an image file");
  if (bytes.length > env().MAX_UPLOAD_MB * 1024 * 1024) throw invalid(`Logo must be smaller than ${env().MAX_UPLOAD_MB} MB`);
  const mime = sniffMime(bytes);
  if (!mime || !LOGO_TYPES.has(mime)) throw invalid("Logo must be a PNG, JPEG or WebP image");
  let png: Buffer;
  try {
    png = await sharp(bytes, { limitInputPixels: 40_000_000 })
      .rotate()
      .resize({ width: 600, height: 600, fit: "inside", withoutEnlargement: true })
      .png({ compressionLevel: 9 })
      .toBuffer();
  } catch {
    throw invalid("That image could not be read. Try a different file.");
  }
  const key = orgKey(ctx.orgId, "branding", `logo-${randomUUID()}.png`);
  await storage().put(key, png, "image/png");
  const [prev] = await db.select({ k: organizations.logoStorageKey }).from(organizations).where(eq(organizations.id, ctx.orgId));
  await db.update(organizations).set({ logoStorageKey: key, updatedAt: new Date() }).where(eq(organizations.id, ctx.orgId));
  if (prev?.k && prev.k !== key) await storage().delete(prev.k).catch(() => undefined);
  await audit(ctx, "organization.logo_upload", { type: "organization", id: ctx.orgId });
  return { key, url: signedMediaUrl(key) };
}

export async function removeLogo(ctx: OrgContext) {
  assertRole(ctx, "admin");
  const [prev] = await db.select({ k: organizations.logoStorageKey }).from(organizations).where(eq(organizations.id, ctx.orgId));
  await db.update(organizations).set({ logoStorageKey: null, updatedAt: new Date() }).where(eq(organizations.id, ctx.orgId));
  if (prev?.k) await storage().delete(prev.k).catch(() => undefined);
  await audit(ctx, "organization.logo_remove", { type: "organization", id: ctx.orgId });
}

/* ─────────── Own account ─────────── */
export async function updateMyName(ctx: OrgContext, name: string) {
  const n = z.string().trim().min(1, "Name is required").max(120).parse(name);
  await db.update(users).set({ name: n, updatedAt: new Date() }).where(eq(users.id, ctx.userId));
  await audit(ctx, "user.update_name", { type: "user", id: ctx.userId });
}

export const PasswordChangeInput = z
  .object({
    current: z.string().min(1, "Enter your current password").max(200),
    next: z.string().min(10, "Use at least 10 characters").max(200),
    confirm: z.string().max(200),
  })
  .refine((v) => v.next === v.confirm, { message: "New passwords don't match", path: ["confirm"] });

/** Verifies the current password, sets the new one, and signs out all OTHER sessions of this user. */
export async function changeMyPassword(ctx: OrgContext, input: z.input<typeof PasswordChangeInput>, keepSessionId?: string | null) {
  const d = PasswordChangeInput.parse(input);
  const [u] = await db.select().from(users).where(eq(users.id, ctx.userId)).limit(1);
  if (!u) throw notFound("User");
  if (!u.passwordHash) throw invalid("Your account has no password yet — use “Set a password” instead.");
  if (!(await verifyPassword(d.current, u.passwordHash))) throw invalid("Current password is incorrect");
  if (d.current === d.next) throw invalid("Choose a password different from your current one");
  await db.update(users).set({ passwordHash: await hashPassword(d.next), updatedAt: new Date() }).where(eq(users.id, ctx.userId));
  await db.delete(sessions).where(keepSessionId ? and(eq(sessions.userId, ctx.userId), ne(sessions.id, keepSessionId)) : eq(sessions.userId, ctx.userId));
  await audit(ctx, "user.password_change", { type: "user", id: ctx.userId });
}
