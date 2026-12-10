/**
 * Upserts the built-in template catalogue (orgId null, keyed by `systemKey`). Shared by the deploy
 * seed (scripts/seed.ts) and the app's one-time startup guard, so it must not import "server-only".
 *
 * Rules: a row is only written when its stored `catalogue_version` is lower than CATALOGUE_VERSION,
 * or equal with drifted content (compared canonically — jsonb does not keep key order). Rows
 * written by a newer build are never overwritten, also not by a racing insert (the conflict update
 * carries the same version guard). Org templates are never touched.
 */
import { isNull, sql } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import { templates } from "./schema";
import { CATALOGUE_VERSION, SYSTEM_TEMPLATES, canonicalJson } from "../../lib/templates/system";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AnyDb = NodePgDatabase<any>;

const content = (t: { name: string; trade: string; description: string | null; items: unknown }) => canonicalJson([t.name, t.trade, t.description, t.items]);

export interface SyncResult { written: string[]; skipped: number; newer: string[] }

export async function syncSystemTemplates(db: AnyDb): Promise<SyncResult> {
  const existing = await db
    .select({ systemKey: templates.systemKey, version: templates.catalogueVersion, name: templates.name, trade: templates.trade, description: templates.description, items: templates.items })
    .from(templates)
    .where(isNull(templates.orgId));
  const byKey = new Map(existing.map((r) => [r.systemKey, r]));
  const out: SyncResult = { written: [], skipped: 0, newer: [] };
  for (const t of SYSTEM_TEMPLATES) {
    const row = byKey.get(t.systemKey);
    const stored = row?.version ?? 0;
    if (row && stored > CATALOGUE_VERSION) {
      out.newer.push(t.systemKey); // written by a newer build: leave it alone
      continue;
    }
    if (row && stored === CATALOGUE_VERSION && content(row) === content(t)) {
      out.skipped++;
      continue;
    }
    const values = { trade: t.trade, name: t.name, description: t.description, items: t.items, catalogueVersion: CATALOGUE_VERSION };
    await db
      .insert(templates)
      .values({ orgId: null, systemKey: t.systemKey, ...values })
      .onConflictDoUpdate({
        target: templates.systemKey,
        set: { ...values, updatedAt: new Date() },
        setWhere: sql`coalesce(${templates.catalogueVersion}, 0) <= ${CATALOGUE_VERSION}`,
      });
    out.written.push(t.systemKey);
  }
  return out;
}

/** Cheap check (no item payloads): true when every catalogue key exists at the current version or newer. */
export async function systemTemplatesCurrent(db: AnyDb): Promise<boolean> {
  const rows = await db.select({ systemKey: templates.systemKey, version: templates.catalogueVersion }).from(templates).where(isNull(templates.orgId));
  const v = new Map(rows.map((r) => [r.systemKey, r.version ?? 0]));
  return SYSTEM_TEMPLATES.every((t) => (v.get(t.systemKey) ?? -1) >= CATALOGUE_VERSION);
}
