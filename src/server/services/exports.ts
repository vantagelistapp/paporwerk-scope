import "server-only";
import { and, asc, eq, getTableColumns, getTableName, inArray, is, isNull, sql } from "drizzle-orm";
import { PgTable, type PgColumn } from "drizzle-orm/pg-core";
import JSZip from "jszip";
import { db } from "@/server/db";
import * as schema from "@/server/db/schema";
import { annotations, areas, documentRevisions, memberships, organizations, photos, projects, recordings, scopeItemPhotos, signatureRequests, scopeItems, users } from "@/server/db/schema";
import { inOrg, owned } from "@/server/tenancy";
import { prepareImages } from "@/server/pdf/images";
import { renderDocumentDocx } from "@/server/docx/render";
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

/* ═══════════════════════ DOCX ═══════════════════════ */

/** Editable Word document of a revision's frozen snapshot (same content as the PDF). */
export async function revisionDocx(ctx: OrgContext, revisionId: string) {
  const { revision, snapshot } = await getRevisionById(ctx, revisionId);
  const images = await prepareImages(snapshot);
  const docx = await renderDocumentDocx(snapshot, { status: revision.status as "draft" | "approved" | "superseded", snapshotSha256: revision.snapshotSha256, images });
  return { docx, filename: `${revision.revisionCode.replace(/\s+/g, "-")}${revision.status === "draft" ? "-DRAFT" : ""}.docx` };
}

/* ═══════════════════════ Project photo package (ZIP) ═══════════════════════ */

/** Number of (non-duplicate) photos a project's photo package would contain. */
export async function projectPhotoCount(ctx: OrgContext, projectId: string): Promise<number> {
  const project = await owned(ctx, projects, projectId, "Project");
  const [r] = await db.select({ n: sql<string>`count(*)` }).from(photos).where(inOrg(ctx, photos, eq(photos.projectId, project.id), isNull(photos.duplicateOfId)));
  return Number(r?.n ?? 0);
}

export const PHOTO_PACKAGE_MAX_BYTES = 500 * 1024 * 1024;
const MIME_EXT: Record<string, string> = { "image/jpeg": "jpg", "image/jpg": "jpg", "image/png": "png", "image/webp": "webp", "image/heic": "heic", "image/heif": "heif", "image/gif": "gif" };

/** Safe folder/file segment: letters, digits, space, - _ . ; no traversal. */
function safeSegment(v: string, fallback: string): string {
  const out = v.normalize("NFKD").replace(/[^\w .-]+/g, "").replace(/\s+/g, " ").replace(/^[.\s]+|[.\s]+$/g, "").slice(0, 60);
  return out || fallback;
}
function stamp(d: Date): string {
  return d.toISOString().slice(0, 16).replace("T", "_").replace(":", "");
}

export const PHOTO_MANIFEST_HEADERS = [
  "File", "Annotated file", "Area", "Phase", "Taken at", "Time source", "Captured at", "Caption", "Confirmed AI description", "Linked scope items", "Original SHA-256", "Note",
];

/**
 * ZIP of a project's original photos, one folder per area (`<area>/<NN>-<phase>-<takenAt>.<ext>`),
 * the flattened annotated render next to it when present (`…-annotated.jpg`), and a `photos.csv`
 * manifest. Unconfirmed AI descriptions are never included. Stops adding files beyond `maxBytes`
 * and says so in the manifest.
 */
export async function projectPhotoPackage(ctx: OrgContext, projectId: string, opts: { maxBytes?: number } = {}) {
  const project = await owned(ctx, projects, projectId, "Project");
  const maxBytes = opts.maxBytes ?? PHOTO_PACKAGE_MAX_BYTES;
  const rows = await db
    .select({ p: photos, renderedKey: annotations.renderedKey, areaName: areas.name, areaOrder: areas.sortOrder })
    .from(photos)
    .leftJoin(annotations, and(eq(annotations.photoId, photos.id), eq(annotations.orgId, ctx.orgId)))
    .leftJoin(areas, and(eq(areas.id, photos.areaId), eq(areas.orgId, ctx.orgId)))
    .where(inOrg(ctx, photos, eq(photos.projectId, project.id), isNull(photos.duplicateOfId)))
    .orderBy(asc(photos.capturedAt), asc(photos.id));
  const time = (p: typeof photos.$inferSelect) => p.takenAt ?? p.capturedAt;
  rows.sort((a, b) => (a.areaOrder ?? 1e9) - (b.areaOrder ?? 1e9) || (a.areaName ?? "").localeCompare(b.areaName ?? "") || time(a.p).getTime() - time(b.p).getTime() || a.p.id.localeCompare(b.p.id));

  // Linked scope items: explicit photo links + items created from the photo's observation.
  const ids = rows.map((r) => r.p.id);
  const linked = new Map<string, string[]>();
  const push = (pid: string, label: string) => {
    const l = linked.get(pid) ?? [];
    if (!l.includes(label)) l.push(label);
    linked.set(pid, l);
  };
  if (ids.length) {
    const links = await db
      .select({ photoId: scopeItemPhotos.photoId, action: scopeItems.proposedAction })
      .from(scopeItemPhotos)
      .innerJoin(scopeItems, and(eq(scopeItems.id, scopeItemPhotos.scopeItemId), eq(scopeItems.orgId, ctx.orgId)))
      .where(inOrg(ctx, scopeItemPhotos, inArray(scopeItemPhotos.photoId, ids)));
    for (const l of links) push(l.photoId, l.action);
    const obsIds = [...new Set(rows.map((r) => r.p.observationId).filter((x): x is string => !!x))];
    if (obsIds.length) {
      const items = await db
        .select({ observationId: scopeItems.observationId, action: scopeItems.proposedAction })
        .from(scopeItems)
        .where(inOrg(ctx, scopeItems, eq(scopeItems.projectId, project.id), inArray(scopeItems.observationId, obsIds)));
      for (const r of rows) for (const it of items) if (r.p.observationId && it.observationId === r.p.observationId) push(r.p.id, it.action);
    }
  }

  const zip = new JSZip();
  const folders = new Map<string, string>(); // areaId|none → folder
  const used = new Set<string>();
  const counters = new Map<string, number>();
  const manifest: unknown[][] = [];
  const prefix = `org/${ctx.orgId}/`;
  let total = 0;
  let included = 0;
  let skipped = 0;
  let limitHit = false;
  for (const r of rows) {
    const p = r.p;
    const fkey = p.areaId ?? "none";
    let folder = folders.get(fkey);
    if (!folder) {
      const base = safeSegment(r.areaName ?? "General", "Area");
      folder = base;
      for (let n = 2; used.has(folder.toLowerCase()); n++) folder = `${base} (${n})`;
      used.add(folder.toLowerCase());
      folders.set(fkey, folder);
    }
    const nn = (counters.get(folder) ?? 0) + 1;
    counters.set(folder, nn);
    const ext = MIME_EXT[p.mimeType.toLowerCase()] ?? (p.originalKey.match(/\.([a-z0-9]{2,5})$/i)?.[1]?.toLowerCase() || "jpg");
    const base = `${folder}/${String(nn).padStart(2, "0")}-${safeSegment(p.phase, "general")}-${stamp(time(p))}`;
    let file = "";
    let annotatedFile = "";
    let note = "";
    if (limitHit || total + p.sizeBytes > maxBytes) {
      limitHit = true;
      skipped++;
      note = `Not included: package limit of ${Math.round(maxBytes / 1048576)} MB reached. Download the remaining photos from the project.`;
    } else if (!p.originalKey.startsWith(prefix)) {
      note = "Not included: storage key outside this organization.";
    } else {
      try {
        const buf = await storage().get(p.originalKey);
        file = `${base}.${ext}`;
        zip.file(file, buf, { compression: "STORE", date: time(p) });
        total += buf.length;
        included++;
      } catch {
        note = "Original file is missing from storage.";
      }
      if (r.renderedKey && r.renderedKey.startsWith(prefix) && file) {
        try {
          const ann = await storage().get(r.renderedKey);
          if (total + ann.length <= maxBytes) {
            annotatedFile = `${base}-annotated.jpg`;
            zip.file(annotatedFile, ann, { compression: "STORE", date: time(p) });
            total += ann.length;
          } else note = "Annotated version not included: package size limit reached.";
        } catch {
          note = "Annotated version is missing from storage.";
        }
      }
    }
    manifest.push([
      file, annotatedFile, r.areaName ?? "General", p.phase, time(p).toISOString(), p.takenAt ? "EXIF" : "Capture time", p.capturedAt.toISOString(),
      p.caption, p.aiDescriptionStatus === "confirmed" ? p.aiDescription : null, (linked.get(p.id) ?? []).join("; "), p.sha256, note,
    ]);
  }
  zip.file("photos.csv", `\uFEFF${toCsv(PHOTO_MANIFEST_HEADERS, manifest)}`);
  zip.file(
    "README.txt",
    [
      `Photo package — ${project.name} (${project.referenceNumber})`,
      `Exported ${new Date().toISOString()}`,
      "",
      "<area>/NN-<phase>-<taken>.<ext>   original photo exactly as uploaded (unaltered)",
      "<area>/NN-…-annotated.jpg          flattened copy with markup, when the photo was annotated",
      "photos.csv                         caption, confirmed description, area, phase, times, linked scope items, checksum",
      "",
      "Times are UTC. 'Taken at' is the camera (EXIF) time when available, otherwise the upload time.",
      "AI photo descriptions appear only after a person confirmed them.",
      ...(skipped ? ["", `${skipped} photo(s) were not included because the package reached ${Math.round(maxBytes / 1048576)} MB. See photos.csv.`] : []),
      "",
    ].join("\n"),
  );
  const buf = await zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE", compressionOptions: { level: 1 } });
  await audit(ctx, "project.photo_export", { type: "project", id: project.id }, { projectId: project.id, photos: included, skipped, bytes: buf.length });
  const slug = project.name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40) || "project";
  return { zip: buf, filename: `${slug}-photos-${new Date().toISOString().slice(0, 10)}.zip`, included, skipped, bytes: buf.length };
}

/* ═══════════════════════ Organization export ═══════════════════════ */

/** Tables that are never exported (secrets / internal plumbing). */
const EXCLUDED_TABLES = new Set(["sessions", "password_resets", "jobs"]);
/** Columns stripped from export (secrets). */
const STRIPPED_COLUMNS: Record<string, string[]> = { share_links: ["tokenHash"], signature_requests: ["tokenHash"], invitations: ["tokenHash"] };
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
    const sigs = await db.select({ a: signatureRequests.signatureKey, b: signatureRequests.signedPdfKey }).from(signatureRequests).where(eq(signatureRequests.orgId, ctx.orgId)).orderBy(asc(signatureRequests.id));
    const sigKeys = sigs.flatMap((r) => [{ k: r.a }, { k: r.b }]);
    for (const r of [...ph, ...au, ...pdfs, ...sigKeys]) if (r.k) keys.push(r.k);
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
