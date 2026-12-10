"use client";
import { useTransition } from "react";
import { CheckCheck } from "lucide-react";
import { markAllNotificationsReadAction } from "@/app/app/schedule/actions";

export function MarkAllRead() {
  const [pending, start] = useTransition();
  return (
    <button type="button" disabled={pending} onClick={() => start(async () => void (await markAllNotificationsReadAction()))} aria-label="Mark all as read" title="Mark all as read"
      className="flex size-11 items-center justify-center rounded-full text-text hover:bg-surface-2 disabled:opacity-50" data-testid="mark-all-read">
      <CheckCheck className="size-6" />
    </button>
  );
}
