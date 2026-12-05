"use server";
import { redirect } from "next/navigation";
import { requireCtx } from "@/server/auth/session";
import { toResult, type ActionResult } from "@/server/action";
import { createProject } from "@/server/services/projects";

const LABEL_RE = /^[A-Z][a-z]{2} \d{1,2}, \d{1,2}:\d{2} [AP]M$/;
const serverLabel = () =>
  new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }).format(new Date()).replace(" at ", ", ").replace(/\u202f/g, " ");

/**
 * Create a Quick Scope project and jump straight into capture.
 * `label` is the user's local "Mon D, h:mm a" (the server's time zone may differ); validated strictly.
 */
export async function quickScopeAction(_: unknown, fd: FormData): Promise<ActionResult> {
  const ctx = await requireCtx();
  const raw = String(fd.get("label") ?? "").replace(/ /g, " ");
  const label = LABEL_RE.test(raw) ? raw : serverLabel();
  const r = await toResult(() => createProject(ctx, { name: `Quick Scope — ${label}`, mode: "quick_scope" }));
  if (!r.ok) return r;
  redirect(`/app/projects/${r.data.id}/capture`);
}
