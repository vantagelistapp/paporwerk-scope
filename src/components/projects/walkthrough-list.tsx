"use client";
import Link from "next/link";
import { useState, useTransition } from "react";
import { CheckCircle2, CircleDot, Footprints, Mic } from "lucide-react";
import { Badge, Button, FormError, buttonClass } from "@/components/ui";
import { completeWalkthroughAction, startWalkthroughAction } from "@/app/app/projects/[id]/actions";

type W = { id: string; title: string; status: string; startedAt: Date | string; completedAt: Date | string | null };
const fmt = (d: Date | string) => new Date(d).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });

export function WalkthroughList({ projectId, walkthroughs, canEdit }: { projectId: string; walkthroughs: W[]; canEdit: boolean }) {
  const [pending, start] = useTransition();
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const begin = () =>
    start(async () => {
      setError(null);
      const r = await startWalkthroughAction(projectId);
      if (r && !r.ok) setError(r.error);
    });
  const complete = (id: string) =>
    start(async () => {
      setError(null);
      setBusyId(id);
      const r = await completeWalkthroughAction(projectId, id);
      setBusyId(null);
      if (!r.ok) setError(r.error);
    });

  return (
    <div className="space-y-3">
      <FormError message={error} />
      {walkthroughs.length === 0 ? (
        <p className="text-sm text-muted">No walkthroughs yet. Start one to group the notes and photos from a site visit.</p>
      ) : (
        <ul className="divide-y divide-border rounded-xl border border-border">
          {walkthroughs.map((w) => (
            <li key={w.id} className="flex flex-wrap items-center gap-3 px-3.5 py-3">
              {w.status === "completed" ? <CheckCircle2 className="size-5 shrink-0 text-success" /> : <CircleDot className="size-5 shrink-0 text-accent" />}
              <div className="min-w-0 flex-1">
                <div className="truncate text-[15px] font-medium">{w.title}</div>
                <div className="text-sm text-muted">
                  Started {fmt(w.startedAt)}{w.completedAt ? ` · Completed ${fmt(w.completedAt)}` : ""}
                </div>
              </div>
              {w.status === "completed" ? (
                <Badge tone="success">Completed</Badge>
              ) : (
                <div className="flex gap-2">
                  <Link href={`/app/projects/${projectId}/capture?walkthrough=${w.id}`} className={buttonClass("secondary", "md")}>
                    <Mic className="size-4" /> Continue
                  </Link>
                  {canEdit && (
                    <Button variant="ghost" disabled={pending} onClick={() => complete(w.id)}>
                      {busyId === w.id ? "Saving…" : "Mark complete"}
                    </Button>
                  )}
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
      {canEdit && (
        <Button variant="secondary" size="lg" className="w-full sm:w-auto" disabled={pending} onClick={begin}>
          <Footprints className="size-5" /> {pending && !busyId ? "Starting…" : "Start new walkthrough"}
        </Button>
      )}
    </div>
  );
}
