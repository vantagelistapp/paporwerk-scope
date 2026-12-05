import "server-only";
import { asc, eq, getTableColumns, getTableName, is, sql } from "drizzle-orm";
import { PgTable, type PgColumn } from "drizzle-orm/pg-core";
import JSZip from "jszip";
import { db } from "@/server/db";
import * as schema from "@/server/db/schema";
import { documentRevisions, memberships, organizations, photos, recordings, users } from "@/server/db/schema";
import type { OrgContext } from "@/server/context";
import { assertRole } from "@/server/context";
import { audit } from "@/server/audit";
import { storage } from "@/server/storage";
import { sha256 } from "@/server/auth/crypto";
import { getRevisionById } from "./documents";
import { QUANTITY_STATUS_LABELS, type DocumentSnapshot } from "@/lib/contracts/document";

/* ═══════════════════════ CSV ═══════════════════════ */

/**
 * RFC 4180 escaping plus spreadsheet formula-injection defence: cells starting with
 * = + - @ (or tab/CR/LF) are prefixed with a single quote, except plain numbers.
 */
export function csvCell(v: unknown): string {
  if (v === null || v === undefined) return "";
  let s = v instanceof Date ? v.toISOString() : typeof v === "object" ? JSON.stringify(v) : String(v);
  if (/^[=+\-@\t\r\n]/.test(s) && !/^-?\d+(\.\d+)?$/.test(s)) s = `'${s}`;
  return /[",\r\n]/.test(s) || s !== s.trim() ? `"${s.replace(/"/g, '""')}"` : s;
}
export function toCsv(headers: string[], rows: unknown[][]): string {
  return [headers, ...rows].map((r) => r.map(csvCell).join(",")).join("\r\n") + "\r\n";
}
function objectsToCsv(rows: Record<string, unknown>[], columns?: string[]): string {
  const cols = columns ?? (rows[0] ? Object.keys(rows[0]) : []);
  return toCsv(cols, rows.map((r) => cols.map((c) => r[c])));
}

export const SCOPE_CSV_HEADERS = [
  "Number", "Group", "Location", "Trade", "Category", "Existing condition", "Proposed action", "Quantity", "Unit", "Quantity status",
  "Materials", "Labor", "Exclusions", "Assumptions", "Priority", "Status", "Needs review", "Line total",
];

export function snapshotToCsv(s: DocumentSnapshot): string {
  const rows: unknown[][] = [];
  for (const sec of s.sections)
    for (const b of sec.blocks) {
      if (b.type === "scope")
        for (const g of b.groups)
          for (const i of g.items)
            rows.push([
              i.ref, g.label, i.location, i.tradeLabel, i.category, i.existingCondition, i.proposedAction, i.quantity, i.unitLabel ?? i.unit,
              QUANTITY_STATUS_LABELS[i.quantityStatus] ?? i.quantityStatus, i.materials, i.labor, i.exclusions, i.assumptions, i.priority, i.status,
              i.needsReview ? "yes" : "", i.lineTotal,
            ]);
      if (b.type === "punch")
        for (const p of b.items)
          rows.push([p.ref, p.areaName, p.areaName, p.trade, "punch", null, p.title + (p.description ? ` — ${p.description}` : ""), null, null, null, null, null, null, null, p.priority, p.status, "", null]);
    }
  return toCsv(SCOPE_CSV_HEADERS, rows);
}

export async function revisionCsv(ctx: OrgContext, revisionId: string) {
  const { revision, snapshot } = await getRevisionById(ctx, revisionId);
  return { csv: snapshotToCsv(snapshot), filename: `${revision.revisionCode.replace(/\s+/g, "-")}${revision.status === "draft" ? "-DRAFT" : ""}.csv` };
}

/* ═══════════════════════ Organization export ═══════════════════════ */

/** Tables that are never exported (secrets / internal plumbing). */
const EXCLUDED_TABLES = new Set(["sessions", "password_resets", "jobs"]);
/** Columns stripped from export (secrets). */
const STRIPPED_COLUMNS: Record<string, string[]> = { share_links: ["tokenHash"] };
const CSV_TABLES = ["projects", "scope_items", "punch_items", "measurements"];
export const DEFAULT_EXPORT_MAX_BYTES = 500 * 1024 * 1024;

function tenantTables(): { name: string; table: PgTable; orgId: PgColumn; id?: PgColumn }[] {
  const out: { name: string; table: PgTable; orgId: PgColumn; id?: PgColumn }[] = [];
  for (const v of Object.values(schema)) {
    if (!is(v, PgTable)) continue;
    const name = getTableName(v);
    if (EXCLUDED_TABLES.has(name) || name === "organizations") continue;
    const cols = getTableColumns(v) as Record<string, PgColumn>;
    if (!cols.orgId) continue;
    out.push({ name, table: v, orgId: cols.orgId, id: cols.id });
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

export interface OrgExportResult {
  zip: Buffer;
  filename: string;
  manifest: OrgExportManifest;
}
export interface OrgExportManifest {
  format: "paporwerk-scope-export/1";
  exportedAt: string;
  organization: { id: string; name: string };
  tables: Record<string, number>;
  media: { included: boolean; files: { path: string; key: string; bytes: number; sha256: string }[]; missing: string[]; notes: string[] };
}

/**
 * Full organization export (admin+): every tenant table as JSON (org-filtered), CSVs for
 * the most-used tables, and media originals + document PDFs under media/, with a manifest.
 * Built in memory; media are skipped (and the manifest says so) beyond `maxBytes`.
 */
export async function exportOrganization(ctx: OrgContext, opts: { maxBytes?: number; includeMedia?: boolean } = {}): Promise<OrgExportResult> {
  assertRole(ctx, "admin");
  const maxBytes = opts.maxBytes ?? DEFAULT_EXPORT_MAX_BYTES;
  const zip = new JSZip();
  const [org] = await db.select().from(organizations).where(eq(organizations.id, ctx.orgId));
  const now = new Date();
  const manifest: OrgExportManifest = {
    format: "paporwerk-scope-export/1",
    exportedAt: now.toISOString(),
    organization: { id: org.id, name: org.name },
    tables: {},
    media: { included: false, files: [], missing: [], notes: [] },
  };
  const json = (v: unknown) => JSON.stringify(v, null, 2);

  zip.file("data/organization.json", json(org));
  manifest.tables.organization = 1;
  const members = await db
    .select({ id: users.id, email: users.email, name: users.name, role: memberships.role, joinedAt: memberships.createdAt })
    .from(memberships)
    .innerJoin(users, eq(users.id, memberships.userId))
    .where(eq(memberships.orgId, ctx.orgId));
  zip.file("data/users.json", json(members));
  manifest.tables.users = members.length;

  for (const t of tenantTables()) {
    let q = db.select().from(t.table).where(eq(t.orgId, ctx.orgId)).$dynamic();
    if (t.id) q = q.orderBy(asc(t.id));
    let rows = (await q) as Record<string, unknown>[];
    const strip = STRIPPED_COLUMNS[t.name];
    if (strip) rows = rows.map((r) => Object.fromEntries(Object.entries(r).filter(([k]) => !strip.includes(k))));
    zip.file(`data/${t.name}.json`, json(rows));
    manifest.tables[t.name] = rows.length;
    if (CSV_TABLES.includes(t.name)) zip.file(`csv/${t.name}.csv`, objectsToCsv(rows, Object.keys(getTableColumns(t.table)).filter((c) => !(strip ?? []).includes(c))));
  }

  // Media
  const [{ photoBytes }] = await db.select({ photoBytes: sql<string>`coalesce(sum(${photos.sizeBytes}),0)` }).from(photos).where(eq(photos.orgId, ctx.orgId));
  const [{ audioBytes }] = await db.select({ audioBytes: sql<string>`coalesce(sum(${recordings.sizeBytes}),0)` }).from(recordings).where(eq(recordings.orgId, ctx.orgId));
  const estimate = Number(photoBytes) + Number(audioBytes);
  if (opts.includeMedia === false) {
    manifest.media.notes.push("Media were not requested in this export.");
  } else if (estimate > maxBytes) {
    manifest.media.notes.push(
      `Media originals total about ${Math.round(estimate / 1048576)} MB, above the ${Math.round(maxBytes / 1048576)} MB single-download limit, so media were excluded. Data files reference every storage key; contact support for a bulk media transfer.`,
    );
  } else {
    manifest.media.included = true;
    const keys: string[] = [];
    const ph = await db.select({ k: photos.originalKey }).from(photos).where(eq(photos.orgId, ctx.orgId)).orderBy(asc(photos.id));
    const au = await db.select({ k: recordings.storageKey }).from(recordings).where(eq(recordings.orgId, ctx.orgId)).orderBy(asc(recordings.id));
    const pdfs = await db.select({ k: documentRevisions.pdfKey }).from(documentRevisions).where(eq(documentRevisions.orgId, ctx.orgId)).orderBy(asc(documentRevisions.id));
    for (const r of [...ph, ...au, ...pdfs]) if (r.k) keys.push(r.k);
    if (org.logoStorageKey) keys.push(org.logoStorageKey);
    let total = 0;
    const prefix = `org/${ctx.orgId}/`;
    for (const key of [...new Set(keys)]) {
      if (!key.startsWith(prefix)) continue; // defence in depth: only this org's objects
      let buf: Buffer;
      try {
        buf = await storage().get(key);
      } catch {
        manifest.media.missing.push(key);
        continue;
      }
      if (total + buf.length > maxBytes) {
        manifest.media.notes.push(`Stopped adding media at the ${Math.round(maxBytes / 1048576)} MB limit; remaining files are listed in data files by storage key.`);
        break;
      }
      total += buf.length;
      const p = `media/${key.slice(prefix.length)}`;
      zip.file(p, buf, { compression: "STORE" });
      manifest.media.files.push({ path: p, key, bytes: buf.length, sha256: sha256(buf) });
    }
  }
  zip.file("manifest.json", json(manifest));
  zip.file(
    "README.txt",
    [
      `PAPORWERK Scope export for ${org.name}`,
      `Exported ${manifest.exportedAt}`,
      "",
      "data/*.json   every record that belongs to this organization, one file per table",
      "csv/*.csv     spreadsheet-friendly copies of projects, scope items, punch items and measurements",
      "media/        original photos and audio exactly as uploaded, plus generated document PDFs",
      "manifest.json row counts, media file list with SHA-256 checksums, and notes",
      "",
    ].join("\n"),
  );
  const buf = await zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE", compressionOptions: { level: 6 } });
  await audit(ctx, "org.export", { type: "organization", id: ctx.orgId }, { bytes: buf.length, mediaIncluded: manifest.media.included, mediaFiles: manifest.media.files.length });
  const slug = org.name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40) || "organization";
  return { zip: buf, filename: `paporwerk-scope-${slug}-${now.toISOString().slice(0, 10)}.zip`, manifest };
}

/** Summary shown on the export page before downloading. */
export async function exportSummary(ctx: OrgContext) {
  const one = async (q: Promise<{ n: string; b: string }[]>) => {
    const [r] = await q;
    return { count: Number(r?.n ?? 0), bytes: Number(r?.b ?? 0) };
  };
  const [ph, au, docs] = await Promise.all([
    one(db.select({ n: sql<string>`count(*)`, b: sql<string>`coalesce(sum(${photos.sizeBytes}),0)` }).from(photos).where(eq(photos.orgId, ctx.orgId))),
    one(db.select({ n: sql<string>`count(*)`, b: sql<string>`coalesce(sum(${recordings.sizeBytes}),0)` }).from(recordings).where(eq(recordings.orgId, ctx.orgId))),
    one(db.select({ n: sql<string>`count(*)`, b: sql<string>`0` }).from(documentRevisions).where(eq(documentRevisions.orgId, ctx.orgId))),
  ]);
  const [{ n: projectCount }] = await db.select({ n: sql<string>`count(*)` }).from(schema.projects).where(eq(schema.projects.orgId, ctx.orgId));
  return { projects: Number(projectCount), photos: ph, recordings: au, documentRevisions: docs.count, mediaBytes: ph.bytes + au.bytes, maxBytes: DEFAULT_EXPORT_MAX_BYTES };
}
