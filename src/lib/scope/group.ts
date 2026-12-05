/**
 * Pure grouping of scope items for the scope editor and documents (Lane I).
 *  - "area":     project areas in area.sortOrder, then items with only a spoken locationLabel
 *                (alphabetical), then "General / unassigned location".
 *  - "trade":    trades alphabetically by label.
 *  - "sequence": trades in TRADE_SEQUENCE order (typical work sequence); within a group items
 *                are ordered by item.sequence, then sortOrder.
 * Within groups: sortOrder, then createdAt, then id (deterministic).
 */
import { TRADE_LABELS, TRADE_SEQUENCE, type OrganizeBy, type Trade } from "@/lib/contracts/domain";

export interface GroupableItem {
  id: string;
  areaId: string | null;
  locationLabel: string | null;
  trade: string;
  sequence: number;
  sortOrder: number;
  createdAt?: Date | string | null;
}
export interface GroupableArea {
  id: string;
  name: string;
  sortOrder: number;
}
export interface ScopeGroup<T> {
  key: string;
  label: string;
  items: T[];
}

export const UNASSIGNED_LOCATION_LABEL = "General / unassigned location";

function time(v: Date | string | null | undefined): number {
  if (!v) return 0;
  return v instanceof Date ? v.getTime() : new Date(v).getTime();
}

export function groupScopeItems<T extends GroupableItem>(items: T[], by: OrganizeBy, areas: GroupableArea[]): ScopeGroup<T>[] {
  const areaById = new Map(areas.map((a) => [a.id, a]));
  const groups = new Map<string, { key: string; label: string; order: [number, number, string]; items: T[] }>();
  for (const it of items) {
    let key: string;
    let label: string;
    let order: [number, number, string];
    if (by === "area") {
      const a = it.areaId ? areaById.get(it.areaId) : undefined;
      if (a) [key, label, order] = [`area:${a.id}`, a.name, [0, a.sortOrder, a.name.toLowerCase()]];
      else if (it.locationLabel?.trim()) [key, label, order] = [`loc:${it.locationLabel.trim().toLowerCase()}`, it.locationLabel.trim(), [1, 0, it.locationLabel.trim().toLowerCase()]];
      else [key, label, order] = ["none", UNASSIGNED_LOCATION_LABEL, [2, 0, ""]];
    } else {
      const t = it.trade as Trade;
      const tl = TRADE_LABELS[t] ?? it.trade;
      const seq = by === "sequence" ? (TRADE_SEQUENCE[t] ?? 99) : 0;
      [key, label, order] = [`trade:${it.trade}`, tl, [seq, 0, tl.toLowerCase()]];
    }
    const g = groups.get(key) ?? { key, label, order, items: [] };
    g.items.push(it);
    groups.set(key, g);
  }
  const cmp = (a: [number, number, string], b: [number, number, string]) => a[0] - b[0] || a[1] - b[1] || a[2].localeCompare(b[2]);
  const itemCmp = (a: T, b: T) => (by === "sequence" ? a.sequence - b.sequence : 0) || a.sortOrder - b.sortOrder || time(a.createdAt) - time(b.createdAt) || a.id.localeCompare(b.id);
  return [...groups.values()].sort((a, b) => cmp(a.order, b.order)).map((g) => ({ key: g.key, label: g.label, items: [...g.items].sort(itemCmp) }));
}
