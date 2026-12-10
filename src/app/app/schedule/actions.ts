"use server";
import { revalidatePath } from "next/cache";
import { requireCtx } from "@/server/auth/session";
import { toResult, type ActionResult } from "@/server/action";
import { checkConflicts, createEvent, deleteEvent, setEventStatus, updateEvent, type EventInputT } from "@/server/services/schedule";
import { createFeed, revokeFeed, type FeedScope } from "@/server/services/calendar-feed";
import { markNotificationsRead } from "@/server/services/notifications";
import type { EventStatus } from "@/lib/schedule/events";

/** Conflicts as plain data for the client. */
export interface ConflictDTO { userId: string; name: string; eventId: string; title: string; startsAt: string; endsAt: string; allDay: boolean }
const dto = (c: { userId: string; name: string; eventId: string; title: string; startsAt: Date; endsAt: Date; allDay: boolean }): ConflictDTO => ({ ...c, startsAt: c.startsAt.toISOString(), endsAt: c.endsAt.toISOString() });

function reval(projectId?: string | null, eventId?: string) {
  revalidatePath("/app/schedule");
  revalidatePath("/app");
  if (projectId) revalidatePath(`/app/projects/${projectId}`, "layout");
  if (eventId) revalidatePath(`/app/schedule/${eventId}`);
}

export async function saveEventAction(eventId: string | null, input: EventInputT): Promise<ActionResult<{ id: string; count: number; conflicts: ConflictDTO[] }>> {
  return toResult(async () => {
    const ctx = await requireCtx();
    if (eventId) {
      const { event, conflicts } = await updateEvent(ctx, eventId, input);
      reval(event.projectId, event.id);
      return { id: event.id, count: 1, conflicts: conflicts.map(dto) };
    }
    const { events, conflicts } = await createEvent(ctx, input);
    reval(events[0].projectId);
    return { id: events[0].id, count: events.length, conflicts: conflicts.map(dto) };
  });
}

export async function checkConflictsAction(eventId: string | null, input: EventInputT): Promise<ActionResult<ConflictDTO[]>> {
  return toResult(async () => (await checkConflicts(await requireCtx(), input, eventId)).map(dto));
}

export async function setEventStatusAction(eventId: string, status: EventStatus): Promise<ActionResult> {
  return toResult(async () => {
    const e = await setEventStatus(await requireCtx(), eventId, status);
    reval(e.projectId, e.id);
    return undefined;
  });
}

export async function deleteEventAction(eventId: string, projectId: string | null): Promise<ActionResult> {
  return toResult(async () => {
    await deleteEvent(await requireCtx(), eventId);
    reval(projectId);
    return undefined;
  });
}

export async function createFeedAction(scope: FeedScope): Promise<ActionResult<{ url: string }>> {
  return toResult(async () => {
    const r = await createFeed(await requireCtx(), scope);
    revalidatePath("/app/schedule/subscribe");
    return { url: r.url };
  });
}

export async function revokeFeedAction(): Promise<ActionResult> {
  return toResult(async () => {
    await revokeFeed(await requireCtx());
    revalidatePath("/app/schedule/subscribe");
    return undefined;
  });
}

export async function markAllNotificationsReadAction(): Promise<ActionResult> {
  return toResult(async () => {
    await markNotificationsRead(await requireCtx());
    revalidatePath("/app/notifications");
    return undefined;
  });
}
