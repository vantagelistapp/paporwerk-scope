"use client";
import { useEffect, useMemo, useRef, useState, useTransition, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { AlertTriangle, Bell, CalendarPlus, Check, Clock, MapPin, Repeat, Users } from "lucide-react";
import { Badge, Button, Field, FormError, Input, Select, Textarea } from "@/components/ui";
import { cn } from "@/components/ui/cn";
import { Sheet } from "@/components/pricing/sheet";
import { Avatar } from "@/components/team/avatar";
import { ROLE_META, isRole } from "@/lib/contracts/domain";
import { DURATION_OPTIONS, EVENT_TYPES, EVENT_TYPE_META, MAX_REPEAT_WORKDAYS, REMINDER_OPTIONS, durationLabel } from "@/lib/schedule/events";
import { dayKey, fmtDay, fmtTime, tzAbbrev } from "@/lib/schedule/time";
import { checkConflictsAction, saveEventAction, type ConflictDTO } from "@/app/app/schedule/actions";
import type { EventDraft, SheetOptions } from "./draft";

export type { EventDraft, SheetOptions } from "./draft";

/** Button that opens the create sheet. */
export function ScheduleEventButton({ options, initial, label = "Schedule", icon, variant = "primary", size = "md", className, testId }: {
  options: SheetOptions;
  initial: EventDraft;
  label?: ReactNode;
  icon?: ReactNode;
  variant?: "primary" | "secondary";
  size?: "md" | "lg";
  className?: string;
  testId?: string;
}) {
  const [open, setOpen] = useState(false);
  const [seed, setSeed] = useState(0);
  return (
    <>
      <Button variant={variant} size={size} className={className} data-testid={testId} onClick={() => { setSeed((s) => s + 1); setOpen(true); }}>
        {icon ?? <CalendarPlus className="size-5" />} {label}
      </Button>
      {open ? <EventSheet key={seed} options={options} initial={initial} onClose={() => setOpen(false)} /> : null}
    </>
  );
}

const fmtConflict = (c: ConflictDTO, tz: string) => {
  const s = new Date(c.startsAt);
  return c.allDay ? `${fmtDay(dayKey(s, tz))} all day` : `${fmtTime(s, tz)}–${fmtTime(new Date(c.endsAt), tz)}`;
};

export function EventSheet({ options, initial, onClose }: { options: SheetOptions; initial: EventDraft; onClose: () => void }) {
  const router = useRouter();
  const editing = !!initial.id;
  const browserTz = useMemo(() => {
    try {
      return Intl.DateTimeFormat().resolvedOptions().timeZone;
    } catch {
      return null;
    }
  }, []);
  // Until the company zone is set, the first save adopts this browser's zone.
  const tz = options.timeZoneSet || !browserTz ? options.timeZone : browserTz;
  const [d, setD] = useState<EventDraft>(initial);
  const [locationTouched, setLocationTouched] = useState(editing || !!initial.location);
  const [repeat, setRepeat] = useState(0);
  const [conflicts, setConflicts] = useState<ConflictDTO[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [pending, start] = useTransition();
  const [, startCheck] = useTransition();
  const set = <K extends keyof EventDraft>(k: K, v: EventDraft[K]) => setD((x) => ({ ...x, [k]: v }));

  const project = options.projects.find((p) => p.id === d.projectId) ?? null;
  const autoTitle = `${EVENT_TYPE_META[d.type].label}${project ? ` · ${project.name}` : ""}`;

  const input = useMemo(() => ({
    type: d.type, projectId: d.projectId, title: d.title.trim() || null, notes: d.notes.trim() || null, date: d.date, allDay: d.allDay,
    startTime: d.allDay ? null : d.startTime, durationMinutes: d.durationMinutes, days: d.days, location: d.location.trim(),
    assigneeIds: d.assigneeIds, reminderMinutes: d.reminderMinutes, repeatWorkdays: editing ? 0 : repeat, timeZone: browserTz,
  }), [d, repeat, editing, browserTz]);

  // Live double-booking check (warning only).
  const checkKey = JSON.stringify([input.date, input.allDay, input.startTime, input.durationMinutes, input.days, input.assigneeIds, input.repeatWorkdays]);
  const seq = useRef(0);
  useEffect(() => {
    if (!d.assigneeIds.length || !d.date || (!d.allDay && !d.startTime)) {
      const t = setTimeout(() => setConflicts([]), 0);
      return () => clearTimeout(t);
    }
    const my = ++seq.current;
    const t = setTimeout(() => startCheck(async () => {
      const r = await checkConflictsAction(initial.id ?? null, input);
      if (my === seq.current) setConflicts(r.ok ? r.data : []);
    }), 300);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- keyed on the fields that affect conflicts
  }, [checkKey]);

  const toggle = (id: string) => set("assigneeIds", d.assigneeIds.includes(id) ? d.assigneeIds.filter((x) => x !== id) : [...d.assigneeIds, id]);

  const save = () => {
    setError(null);
    setFieldErrors({});
    start(async () => {
      const r = await saveEventAction(initial.id ?? null, input);
      if (!r.ok) {
        setError(r.error);
        setFieldErrors(r.fieldErrors ?? {});
        return;
      }
      onClose();
      if (!editing) router.refresh();
    });
  };

  const techsOnProject = d.projectId && options.members.some((m) => m.role === "field_tech" && d.assigneeIds.includes(m.userId));
  const chip = (on: boolean) =>
    cn("inline-flex h-11 shrink-0 items-center gap-1.5 rounded-xl border px-3.5 text-[15px] font-medium transition-colors", on ? "border-brand bg-brand-soft text-brand" : "border-border bg-surface text-muted hover:text-text");

  return (
    <Sheet
      open
      onClose={onClose}
      title={editing ? "Edit event" : "Schedule"}
      footer={
        <div className="space-y-2">
          {conflicts.length > 0 && (
            <div role="status" data-testid="conflict-warning" className="rounded-xl border border-warning/40 bg-warning-soft/60 px-3.5 py-2.5 text-sm text-warning">
              <p className="flex items-center gap-2 font-semibold"><AlertTriangle className="size-4 shrink-0" /> Double booked</p>
              <ul className="mt-1 space-y-0.5 text-[13px]">
                {conflicts.slice(0, 4).map((c) => (
                  <li key={`${c.userId}-${c.eventId}`} className="truncate">{c.name} · {fmtConflict(c, tz)} · {c.title}</li>
                ))}
              </ul>
              <p className="mt-1 text-[13px] text-text/70">You can still save — this is only a heads-up.</p>
            </div>
          )}
          <Button size="lg" className="w-full" disabled={pending} onClick={save} data-testid="event-save">
            {pending ? "Saving…" : editing ? "Save changes" : repeat ? `Schedule ${repeat + 1} days` : "Schedule"}
          </Button>
        </div>
      }
    >
      <div className="space-y-5 pb-2">
        <FormError message={error} />
        <div>
          <p className="mb-2 text-sm font-medium">Type</p>
          <div className="-mx-1 flex gap-2 overflow-x-auto px-1 pb-1" role="radiogroup" aria-label="Event type">
            {EVENT_TYPES.map((t) => (
              <button key={t} type="button" role="radio" aria-checked={d.type === t} onClick={() => set("type", t)} className={chip(d.type === t)}>
                {EVENT_TYPE_META[t].label}
              </button>
            ))}
          </div>
        </div>

        <Field label="Project" htmlFor="ev-project">
          <Select id="ev-project" value={d.projectId ?? ""} onChange={(e) => {
            const id = e.target.value || null;
            const p = options.projects.find((x) => x.id === id);
            setD((x) => ({ ...x, projectId: id, location: locationTouched ? x.location : p?.address ?? "" }));
          }}>
            <option value="">No project</option>
            {options.projects.map((p) => <option key={p.id} value={p.id}>{p.name} · {p.referenceNumber}</option>)}
          </Select>
        </Field>

        <Field label="Title" htmlFor="ev-title" hint={d.title ? undefined : "Leave empty to use the suggestion."} error={fieldErrors.title}>
          <Input id="ev-title" value={d.title} maxLength={160} placeholder={autoTitle} onChange={(e) => set("title", e.target.value)} />
        </Field>

        <div className="grid grid-cols-[minmax(0,1fr)_auto] items-end gap-3">
          <Field label="Date" htmlFor="ev-date" error={fieldErrors.date}>
            <Input id="ev-date" type="date" value={d.date} required onChange={(e) => set("date", e.target.value)} />
          </Field>
          <button type="button" aria-pressed={d.allDay} onClick={() => set("allDay", !d.allDay)} className={cn(chip(d.allDay), "h-12")}>
            {d.allDay && <Check className="size-4" />} All day
          </button>
        </div>

        {d.allDay ? (
          <Field label="Length" htmlFor="ev-days">
            <Select id="ev-days" value={d.days} onChange={(e) => set("days", Number(e.target.value))}>
              {Array.from({ length: 10 }, (_, i) => i + 1).map((n) => <option key={n} value={n}>{n === 1 ? "1 day" : `${n} days in a row`}</option>)}
            </Select>
          </Field>
        ) : (
          <>
            <Field label="Start time" htmlFor="ev-time" error={fieldErrors.startTime} hint={<span className="inline-flex items-center gap-1"><Clock className="size-3.5" /> {tz.replace(/_/g, " ")} ({tzAbbrev(new Date(), tz)})</span>}>
              <Input id="ev-time" type="time" step={900} value={d.startTime} onChange={(e) => set("startTime", e.target.value)} />
            </Field>
            <div>
              <p className="mb-2 text-sm font-medium">Duration</p>
              <div className="-mx-1 flex gap-2 overflow-x-auto px-1 pb-1" role="radiogroup" aria-label="Duration">
                {DURATION_OPTIONS.map((m) => (
                  <button key={m} type="button" role="radio" aria-checked={d.durationMinutes === m} onClick={() => set("durationMinutes", m)} className={chip(d.durationMinutes === m)}>
                    {durationLabel(m)}
                  </button>
                ))}
              </div>
            </div>
          </>
        )}

        <Field label="Location" htmlFor="ev-location" hint={project && !locationTouched && project.address ? "From the project's property." : undefined}>
          <div className="relative">
            <MapPin className="pointer-events-none absolute top-1/2 left-3.5 size-4 -translate-y-1/2 text-subtle" />
            <Input id="ev-location" value={d.location} maxLength={500} placeholder="Address or meeting point" className="pl-10" onChange={(e) => { setLocationTouched(true); set("location", e.target.value); }} />
          </div>
        </Field>

        <div>
          <p className="mb-2 flex items-center gap-2 text-sm font-medium"><Users className="size-4 text-muted" /> Crew</p>
          {options.members.length <= 1 && (
            <p className="mb-2 text-sm text-muted">Invite your crew under More → Team to assign them here.</p>
          )}
          <ul className="divide-y divide-border overflow-hidden rounded-2xl border border-border" data-testid="assignee-list">
            {options.members.map((m) => {
              const on = d.assigneeIds.includes(m.userId);
              return (
                <li key={m.userId}>
                  <button type="button" onClick={() => toggle(m.userId)} aria-pressed={on} className="flex min-h-14 w-full items-center gap-3 px-3.5 py-2 text-left hover:bg-surface-2">
                    <Avatar name={m.name} size="sm" />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-[15px] font-medium">{m.name}{m.userId === options.meId ? " (you)" : ""}</span>
                    </span>
                    <Badge tone={m.role === "field_tech" ? "accent" : "neutral"}>{isRole(m.role) ? ROLE_META[m.role].label : m.role}</Badge>
                    <span className={cn("flex size-6 shrink-0 items-center justify-center rounded-md border", on ? "border-brand bg-brand text-brand-fg" : "border-border-strong")}>
                      {on && <Check className="size-4" strokeWidth={3} />}
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
          {techsOnProject ? <p className="mt-1.5 text-[13px] text-muted">Field techs you schedule on a project are added to its crew so they can open the job.</p> : null}
        </div>

        <div className={cn("grid gap-3", editing ? "grid-cols-1" : "grid-cols-2")}>
          <Field label={<span className="inline-flex items-center gap-1.5"><Bell className="size-4 text-muted" /> Reminder</span>} htmlFor="ev-reminder">
            <Select id="ev-reminder" value={d.reminderMinutes ?? ""} onChange={(e) => set("reminderMinutes", e.target.value === "" ? null : Number(e.target.value))}>
              {REMINDER_OPTIONS.map((o) => <option key={o.label} value={o.minutes ?? ""}>{o.label}</option>)}
            </Select>
          </Field>
          {!editing && (
            <Field label={<span className="inline-flex items-center gap-1.5"><Repeat className="size-4 text-muted" /> Repeat</span>} htmlFor="ev-repeat">
              <Select id="ev-repeat" value={repeat} onChange={(e) => setRepeat(Number(e.target.value))}>
                <option value={0}>Doesn&apos;t repeat</option>
                {Array.from({ length: Math.min(MAX_REPEAT_WORKDAYS, 10) }, (_, i) => i + 1).map((n) => <option key={n} value={n}>+ next {n} workday{n === 1 ? "" : "s"}</option>)}
              </Select>
            </Field>
          )}
        </div>

        <Field label="Notes" htmlFor="ev-notes">
          <Textarea id="ev-notes" value={d.notes} maxLength={4000} placeholder="Gate code, who to meet, what to bring…" onChange={(e) => set("notes", e.target.value)} />
        </Field>
      </div>
    </Sheet>
  );
}
