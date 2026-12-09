"use client";
import { useEffect, useState } from "react";
import type { TemplateItem } from "@/lib/templates/system";
import { loadTemplateItemsAction } from "@/app/app/more/templates/actions";

type Loaded = { items: TemplateItem[]; hasPricing: boolean };
const cache = new Map<string, Loaded>();

/**
 * Loads one template's items when it is opened in a picker (library lists only carry summaries).
 * `onLoad` runs once per load, e.g. to preselect every item.
 */
export function useTemplateItems(id: string | null | undefined, onLoad?: (items: TemplateItem[]) => void) {
  const [, setLoads] = useState(0);
  const [error, setError] = useState<{ id: string; message: string } | null>(null);
  useEffect(() => {
    if (!id) return;
    const hit = cache.get(id);
    if (hit) {
      onLoad?.(hit.items);
      return;
    }
    let live = true;
    loadTemplateItemsAction(id).then((r) => {
      if (!live) return;
      if (!r.ok) return setError({ id, message: r.error });
      cache.set(id, r.data);
      setLoads((n) => n + 1);
      onLoad?.(r.data.items);
    }).catch(() => live && setError({ id, message: "Couldn't load this template. Check your connection and try again." }));
    return () => { live = false; };
    // onLoad is intentionally not a dependency: it runs for a newly opened template only.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);
  const data = id ? cache.get(id) : undefined;
  const err = id && error?.id === id && !data ? error.message : null;
  return { items: data?.items ?? null, hasPricing: data?.hasPricing ?? false, loading: !!id && !data && !err, error: err };
}

/** Random v4 UUID for request nonces (crypto.randomUUID needs a secure context; getRandomValues doesn't). */
export function newRequestId(): string {
  if (typeof crypto.randomUUID === "function") return crypto.randomUUID();
  const b = crypto.getRandomValues(new Uint8Array(16));
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  const h = [...b].map((x) => x.toString(16).padStart(2, "0")).join("");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}
