"use client";
import { useState, useTransition } from "react";
import { Check, HardHat, UserPlus, Users } from "lucide-react";
import { Badge, Button, FormError } from "@/components/ui";
import { cn } from "@/components/ui/cn";
import { ROLE_META, isRole } from "@/lib/contracts/domain";
import { Avatar, AvatarStack } from "@/components/team/avatar";
import { Sheet } from "./sheet";

type Opt = { userId: string; name: string; email: string; role: string; assigned: boolean };

/**
 * Crew on this project: avatars for everyone, plus "Assign crew" (a checklist sheet) for people
 * allowed to assign. Field techs only see projects they're assigned to.
 */
export function CrewStrip({ crew, options, save }: {
  crew: { userId: string; name: string }[];
  /** null = viewer can't assign crew. */
  options: Opt[] | null;
  save: (userIds: string[]) => Promise<{ ok: boolean; error?: string }>;
}) {
  const [open, setOpen] = useState(false);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  if (!options && crew.length === 0) return null;

  const openSheet = () => {
    setPicked(new Set((options ?? []).filter((o) => o.assigned).map((o) => o.userId)));
    setError(null);
    setOpen(true);
  };
  const toggle = (id: string) => setPicked((p) => {
    const n = new Set(p);
    if (n.has(id)) n.delete(id);
    else n.add(id);
    return n;
  });

  const summary = crew.length === 0 ? "No crew assigned" : crew.length === 1 ? crew[0].name : `${crew[0].name} + ${crew.length - 1} more`;
  return (
    <>
      <div className="mb-3 flex min-h-14 items-center gap-3 rounded-2xl border border-border bg-surface px-3.5 py-2 shadow-card">
        {crew.length ? <AvatarStack names={crew.map((c) => c.name)} /> : <span className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-brand-soft text-brand"><HardHat className="size-5" /></span>}
        <span className="min-w-0 flex-1">
          <span className="block text-[15px] font-semibold">Crew</span>
          <span className="block truncate text-[13px] text-muted">{summary}</span>
        </span>
        {options && (
          <Button variant="secondary" size="md" onClick={openSheet}>
            <UserPlus className="size-4" /> Assign crew
          </Button>
        )}
      </div>
      {options && (
        <Sheet open={open} onClose={() => setOpen(false)} title="Assign crew">
          <div className="space-y-4">
            <p className="text-sm text-muted">Field techs only see projects they&apos;re assigned to. Estimators, admins and owners already see every project.</p>
            <FormError message={error} />
            {options.length <= 1 ? (
              <p className="flex items-start gap-2 rounded-xl border border-border bg-surface-2 px-4 py-3 text-sm text-muted">
                <Users className="mt-0.5 size-4 shrink-0" /> Invite your crew under More → Team, then assign them here.
              </p>
            ) : (
              <ul className="divide-y divide-border overflow-hidden rounded-2xl border border-border">
                {options.map((o) => {
                  const on = picked.has(o.userId);
                  return (
                    <li key={o.userId}>
                      <button type="button" onClick={() => toggle(o.userId)} aria-pressed={on}
                        className="flex min-h-14 w-full items-center gap-3 px-4 py-2.5 text-left hover:bg-surface-2">
                        <Avatar name={o.name} />
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-[15px] font-medium">{o.name}</span>
                          <span className="block truncate text-sm text-muted">{o.email}</span>
                        </span>
                        <Badge tone={o.role === "field_tech" ? "accent" : "neutral"}>{isRole(o.role) ? ROLE_META[o.role].label : o.role}</Badge>
                        <span className={cn("flex size-6 shrink-0 items-center justify-center rounded-md border", on ? "border-brand bg-brand text-brand-fg" : "border-border-strong")}>
                          {on && <Check className="size-4" strokeWidth={3} />}
                        </span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
            <Button size="lg" className="w-full" disabled={pending} onClick={() => start(async () => {
              const r = await save([...picked]);
              if (!r.ok) setError(r.error ?? "Couldn't save the crew");
              else setOpen(false);
            })}>
              {pending ? "Saving…" : "Save crew"}
            </Button>
          </div>
        </Sheet>
      )}
    </>
  );
}
