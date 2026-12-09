import type { TemplateGroup } from "@/lib/templates/system";

/**
 * Serializable library entry for client components (dates as ISO strings). Summaries only: the
 * items of a template are loaded when it is opened (see useTemplateItems).
 */
export interface ClientTemplate {
  id: string;
  name: string;
  trade: string;
  group: TemplateGroup;
  description: string | null;
  system: boolean;
  itemCount: number;
  /** Item wording (truncated) for the library search. */
  searchText: string;
  hasPricing: boolean;
  useCount: number;
  lastUsedAt: string | null;
}

export function toClientTemplate(t: {
  id: string; name: string; trade: string; group: TemplateGroup; description: string | null; system: boolean; itemCount: number; searchText: string; hasPricing: boolean; useCount: number; lastUsedAt: Date | null;
}): ClientTemplate {
  return {
    id: t.id, name: t.name, trade: t.trade, group: t.group, description: t.description, system: t.system, itemCount: t.itemCount, searchText: t.searchText,
    hasPricing: t.hasPricing, useCount: t.useCount, lastUsedAt: t.lastUsedAt ? t.lastUsedAt.toISOString() : null,
  };
}

/** Library order: your company templates first, then built-ins; with ids of the recently used ones. */
export function libraryList(lib: { system: Parameters<typeof toClientTemplate>[0][]; org: Parameters<typeof toClientTemplate>[0][]; recent: { id: string }[] }) {
  return { templates: [...lib.org, ...lib.system].map(toClientTemplate), recentIds: lib.recent.map((r) => r.id) };
}
