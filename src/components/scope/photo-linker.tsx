"use client";
import { useState, useTransition } from "react";
import { Check, ImagePlus } from "lucide-react";
import { Button, FormError } from "@/components/ui";
import { cn } from "@/components/ui/cn";
import { Sheet } from "@/components/pricing/sheet";
import type { ActionResult } from "@/server/action";

export function PhotoLinker({ photos, linkedIds, onToggle }: {
  photos: { id: string; thumbUrl: string; caption: string | null }[]; linkedIds: string[];
  onToggle: (photoId: string, linked: boolean) => Promise<ActionResult<null>>;
}) {
  const [open, setOpen] = useState(false);
  const [linked, setLinked] = useState(() => new Set(linkedIds));
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const toggle = (id: string) => {
    const next = !linked.has(id);
    setError(null);
    start(async () => {
      const r = await onToggle(id, next);
      if (!r.ok) setError(r.error);
      else setLinked((s) => { const n = new Set(s); if (next) n.add(id); else n.delete(id); return n; });
    });
  };
  return (
    <>
      <Button variant="secondary" size="sm" className="mt-2 h-11" onClick={() => setOpen(true)}><ImagePlus className="size-4" /> Link photos</Button>
      <Sheet open={open} onClose={() => setOpen(false)} title="Link project photos" wide>
        <FormError message={error} />
        {photos.length === 0 ? <p className="text-sm text-muted">This project has no photos yet. Add them on the Photos tab.</p> : (
          <ul className="grid grid-cols-3 gap-2 sm:grid-cols-4">
            {photos.map((p) => (
              <li key={p.id}>
                <button type="button" disabled={pending} onClick={() => toggle(p.id)} aria-pressed={linked.has(p.id)}
                  className={cn("relative block w-full overflow-hidden rounded-xl border-2", linked.has(p.id) ? "border-brand" : "border-transparent")}>
                  {/* eslint-disable-next-line @next/next/no-img-element -- signed URLs */}
                  <img src={p.thumbUrl} alt={p.caption ?? "Project photo"} className="aspect-square w-full object-cover" />
                  {linked.has(p.id) && <span className="absolute top-1 right-1 flex size-6 items-center justify-center rounded-full bg-brand text-brand-fg"><Check className="size-4" /></span>}
                </button>
              </li>
            ))}
          </ul>
        )}
      </Sheet>
    </>
  );
}
