"use client";
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { CalendarPlus, CheckCircle2, Pencil, RotateCcw, Trash2, XCircle } from "lucide-react";
import { Button, FormError, buttonClass } from "@/components/ui";
import { deleteEventAction, setEventStatusAction } from "@/app/app/schedule/actions";
import type { EventStatus } from "@/lib/schedule/events";
import { EventSheet, type EventDraft, type SheetOptions } from "./event-sheet";

export function EventActions({ eventId, projectId, status, canEdit, canComplete, options, draft }: {
  eventId: string;
  projectId: string | null;
  status: string;
  canEdit: boolean;
  canComplete: boolean;
  options: SheetOptions | null;
  draft: EventDraft;
}) {
  const router = useRouter();
  const [editing, setEditing] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const run = (fn: () => Promise<{ ok: boolean; error?: string }>, after?: () => void) => {
    setError(null);
    start(async () => {
      const r = await fn();
      if (!r.ok) setError(r.error ?? "Something went wrong");
      else {
        after?.();
        router.refresh();
      }
    });
  };
  const setStatus = (s: EventStatus) => run(() => setEventStatusAction(eventId, s));

  return (
    <div className="space-y-3">
      <FormError message={error} />
      {status === "scheduled" && canComplete && (
        <Button size="lg" className="w-full" disabled={pending} onClick={() => setStatus("completed")} data-testid="event-complete">
          <CheckCircle2 className="size-5" /> Mark completed
        </Button>
      )}
      {status === "completed" && canComplete && (
        <Button size="lg" variant="secondary" className="w-full" disabled={pending} onClick={() => setStatus("scheduled")}>
          <RotateCcw className="size-5" /> Not done yet
        </Button>
      )}
      <div className="grid grid-cols-2 gap-2">
        {canEdit && options && status !== "cancelled" && (
          <Button variant="secondary" size="lg" onClick={() => setEditing(true)} data-testid="event-edit"><Pencil className="size-4" /> Edit</Button>
        )}
        <a href={`/api/schedule/${eventId}/ics`} download className={buttonClass("secondary", "lg", canEdit && options && status !== "cancelled" ? "" : "col-span-2")} data-testid="event-ics">
          <CalendarPlus className="size-4 shrink-0" /> Add to calendar
        </a>
      </div>
      {canEdit && (
        <div className="grid grid-cols-2 gap-2 pt-2">
          {status === "cancelled" ? (
            <Button variant="secondary" size="lg" disabled={pending} onClick={() => setStatus("scheduled")}><RotateCcw className="size-4" /> Restore</Button>
          ) : (
            <Button variant="ghost" size="lg" disabled={pending} className="text-danger!" onClick={() => setStatus("cancelled")} data-testid="event-cancel"><XCircle className="size-4" /> Cancel event</Button>
          )}
          {confirmDelete ? (
            <Button variant="danger" size="lg" disabled={pending} onClick={() => run(() => deleteEventAction(eventId, projectId), () => router.push(projectId ? `/app/projects/${projectId}/schedule` : "/app/schedule"))}>
              <Trash2 className="size-4" /> Delete for good
            </Button>
          ) : (
            <Button variant="ghost" size="lg" disabled={pending} className="text-muted!" onClick={() => setConfirmDelete(true)}><Trash2 className="size-4" /> Delete</Button>
          )}
        </div>
      )}
      {editing && options ? <EventSheet options={options} initial={draft} onClose={() => { setEditing(false); router.refresh(); }} /> : null}
    </div>
  );
}
