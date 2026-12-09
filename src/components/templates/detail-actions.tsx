"use client";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { ChevronRight, Copy, ListPlus, Pencil, Trash2 } from "lucide-react";
import { Button, FormError, LinkButton } from "@/components/ui";
import { Sheet } from "@/components/pricing/sheet";
import type { ActionResult } from "@/server/action";

export function TemplateDetailActions({ templateId, system, planOk, projects, actions }: {
  templateId: string; system: boolean; planOk: boolean;
  projects: { id: string; name: string; sub: string | null }[];
  actions: { duplicate: (id: string) => Promise<ActionResult<string>>; remove: (id: string) => Promise<ActionResult<null>> };
}) {
  const router = useRouter();
  const [pickOpen, setPickOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const run = <T,>(fn: () => Promise<ActionResult<T>>, ok: (d: T) => void) => {
    setError(null);
    start(async () => {
      const r = await fn();
      if (!r.ok) setError(r.error);
      else ok(r.data);
    });
  };
  return (
    <>
      <Button variant="secondary" size="lg" className="w-full" onClick={() => setPickOpen(true)}><ListPlus className="size-5" /> Add to a project</Button>
      {planOk && !system ? <LinkButton href={`/app/more/templates/${templateId}/edit`} variant="secondary" size="lg" className="w-full"><Pencil className="size-5" /> Edit template</LinkButton> : null}
      {planOk ? (
        <Button variant="secondary" size="lg" className="w-full" disabled={pending}
          onClick={() => run(() => actions.duplicate(templateId), (id) => router.push(`/app/more/templates/${id}/edit`))}>
          <Copy className="size-5" /> {system ? "Duplicate & customize" : "Duplicate"}
        </Button>
      ) : null}
      {!system ? (
        <Button variant="ghost" size="lg" className="w-full text-danger!" disabled={pending}
          onClick={() => { if (confirm("Delete this template? Projects that used it keep their items.")) run(() => actions.remove(templateId), () => router.push("/app/more/templates")); }}>
          <Trash2 className="size-5" /> Delete
        </Button>
      ) : null}
      {error ? <div className="sm:col-span-2"><FormError message={error} /></div> : null}

      <Sheet open={pickOpen} onClose={() => setPickOpen(false)} title="Add to which project?">
        {projects.length === 0 ? <p className="text-sm text-muted">No open projects yet. Start a new project from this template instead.</p> : (
          <ul className="space-y-2">
            {projects.map((p) => (
              <li key={p.id}>
                <button type="button" onClick={() => router.push(`/app/projects/${p.id}/scope?template=${templateId}`)}
                  className="flex min-h-14 w-full items-center gap-3 rounded-2xl border border-border bg-surface px-4 py-3 text-left hover:border-border-strong">
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[15px] font-semibold">{p.name}</span>
                    {p.sub ? <span className="block truncate text-sm text-muted">{p.sub}</span> : null}
                  </span>
                  <ChevronRight className="size-5 shrink-0 text-subtle" />
                </button>
              </li>
            ))}
          </ul>
        )}
      </Sheet>
    </>
  );
}
