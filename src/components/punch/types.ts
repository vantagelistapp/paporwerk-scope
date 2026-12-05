import type { PunchListRow } from "@/server/services/punch";

export interface ClientPunch {
  id: string;
  title: string;
  description: string;
  areaId: string | null;
  areaName: string | null;
  trade: string | null;
  priority: string;
  status: "open" | "in_progress" | "done" | "verified";
  assignee: string;
  dueDate: string;
  completedAt: string | null;
  photoCount: number;
  scopeItemId: string | null;
}

export function toClientPunch(r: Omit<PunchListRow, "areaName" | "photoCount"> & { areaName?: string | null; photoCount?: number }): ClientPunch {
  return {
    id: r.id,
    title: r.title,
    description: r.description ?? "",
    areaId: r.areaId,
    areaName: r.areaName ?? null,
    trade: r.trade,
    priority: r.priority,
    status: (["open", "in_progress", "done", "verified"].includes(r.status) ? r.status : "open") as ClientPunch["status"],
    assignee: r.assignee ?? "",
    dueDate: r.dueDate ?? "",
    completedAt: r.completedAt ? r.completedAt.toISOString() : null,
    photoCount: r.photoCount ?? 0,
    scopeItemId: r.scopeItemId,
  };
}

export const PUNCH_STATUS_LABELS: Record<ClientPunch["status"], string> = {
  open: "Open",
  in_progress: "In progress",
  done: "Done",
  verified: "Verified",
};
