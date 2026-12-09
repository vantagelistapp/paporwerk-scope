import { describe, it, expect } from "vitest";
import sharp from "sharp";
import { eq } from "drizzle-orm";
import { makeTenant } from "../helpers/ctx";
import { db } from "@/server/db";
import { organizations, users } from "@/server/db/schema";
import { hashPassword, verifyPassword } from "@/server/auth/crypto";
import { storage } from "@/server/storage";
import { changeMyPassword, getOrganization, removeLogo, updateOrganization, uploadLogo } from "@/server/services/organization";
import type { OrgContext } from "@/server/context";

const base = { name: "Acme Renovation", brandColor: "#1f3a5f", defaultTaxRatePct: "8.25", defaultMarkupPct: "15", defaultWastePct: "", currency: "usd" };

describe("organization settings", () => {
  it("admin+ only, validates percentages and color, writes only own org", async () => {
    const a = await makeTenant();
    const b = await makeTenant();
    const member: OrgContext = { ...a, role: "member" };
    await expect(updateOrganization(member, base)).rejects.toThrow(/permission/i);
    await expect(updateOrganization(a, { ...base, defaultTaxRatePct: "120" })).rejects.toThrow(/between 0 and 100/i);
    await expect(updateOrganization(a, { ...base, brandColor: "red" })).rejects.toThrow(/hex/i);
    const o = await updateOrganization(a, base);
    expect(o).toMatchObject({ id: a.orgId, brandColor: "#1F3A5F", defaultTaxRatePct: "8.2500", defaultWastePct: "0.0000", currency: "USD" });
    expect((await getOrganization(b)).name).not.toBe("Acme Renovation");
  });

  it("logo upload: rejects non-images, normalizes to ≤600px PNG under the org prefix", async () => {
    const a = await makeTenant();
    await expect(uploadLogo(a, Buffer.from("%PDF-1.4 not an image at all"))).rejects.toThrow(/PNG, JPEG or WebP/);
    const big = await sharp({ create: { width: 1600, height: 400, channels: 3, background: "#336699" } }).jpeg().toBuffer();
    const { key, url } = await uploadLogo(a, big);
    expect(key.startsWith(`org/${a.orgId}/branding/`)).toBe(true);
    expect(url).toMatch(/^\/api\/media\//);
    const meta = await sharp(await storage().get(key)).metadata();
    expect(meta.format).toBe("png");
    expect(meta.width).toBe(600);
    await removeLogo(a);
    const [o] = await db.select().from(organizations).where(eq(organizations.id, a.orgId));
    expect(o.logoStorageKey).toBeNull();
  });

  it("password change requires the current password", async () => {
    const a = await makeTenant();
    await db.update(users).set({ passwordHash: await hashPassword("old-password-123") }).where(eq(users.id, a.userId));
    await expect(changeMyPassword(a, { current: "wrong-password", next: "new-password-456", confirm: "new-password-456" })).rejects.toThrow(/incorrect/i);
    await expect(changeMyPassword(a, { current: "old-password-123", next: "new-password-456", confirm: "mismatch-000" })).rejects.toThrow(/match/i);
    await changeMyPassword(a, { current: "old-password-123", next: "new-password-456", confirm: "new-password-456" });
    const [u] = await db.select().from(users).where(eq(users.id, a.userId));
    expect(await verifyPassword("new-password-456", u.passwordHash!)).toBe(true);
  });
});
