/** Event sheet data (shared by server pages and the client sheet). */
import type { EventType } from "@/lib/schedule/events";

export interface SheetOptions {
  members: { userId: string; name: string; email: string; role: string }[];
  projects: { id: string; name: string; referenceNumber: string; address: string }[];
  timeZone: string;
  timeZoneSet: boolean;
  /** The current user (preselected as crew when creating). */
  meId: string;
}

export interface EventDraft {
  id?: string;
  type: EventType;
  projectId: string | null;
  title: string;
  notes: string;
  date: string;
  allDay: boolean;
  startTime: string;
  durationMinutes: number;
  days: number;
  location: string;
  assigneeIds: string[];
  reminderMinutes: number | null;
}

export function newDraft(date: string, projectId: string | null = null, opts?: { address?: string; meId?: string }): EventDraft {
  return {
    type: "site_visit", projectId, title: "", notes: "", date, allDay: false, startTime: "09:00", durationMinutes: 60, days: 1,
    location: opts?.address ?? "", assigneeIds: opts?.meId ? [opts.meId] : [], reminderMinutes: 60,
  };
}
