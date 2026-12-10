/**
 * Notification categories and per-person preferences (pure, isomorphic).
 *
 * Every notification kind ("schedule.reminder", "invoice.paid"…) belongs to one category. A person
 * chooses per category whether it shows in the app (bell + unread badge) and whether it is pushed to
 * their phones / browsers. The inbox keeps a record either way unless both are off.
 * "system" (test notifications) is not configurable.
 */
import type { Role } from "@/lib/contracts/domain";
import { roleCan, type Permission } from "@/lib/permissions";

export const NOTIFICATION_CATEGORIES = ["schedule", "signatures", "payments", "team"] as const;
export type NotificationCategory = (typeof NOTIFICATION_CATEGORIES)[number] | "system";

export interface CategoryInfo {
  id: (typeof NOTIFICATION_CATEGORIES)[number];
  label: string;
  description: string;
  /** People without this permission never receive the category, so it isn't shown to them. */
  requires?: Permission;
}

export const CATEGORY_INFO: readonly CategoryInfo[] = [
  { id: "schedule", label: "Schedule", description: "When you're scheduled, a visit moves or is cancelled, and reminders before it starts." },
  { id: "signatures", label: "Signatures", description: "A client signed or declined a document or change order.", requires: "documents.view" },
  { id: "payments", label: "Payments", description: "A payment was recorded, an invoice was paid in full, or an online payment arrived.", requires: "invoices.view" },
  { id: "team", label: "Team", description: "Someone accepted an invitation and joined the team.", requires: "team.view" },
];

export const categoryOf = (kind: string): NotificationCategory => {
  const k = kind.split(".")[0];
  if (k === "schedule") return "schedule";
  if (k === "signature" || k === "document") return "signatures";
  if (k === "invoice" || k === "payment") return "payments";
  if (k === "team") return "team";
  return "system";
};

export interface ChannelPrefs {
  inApp: boolean;
  push: boolean;
}
export type NotificationPrefs = Record<(typeof NOTIFICATION_CATEGORIES)[number], ChannelPrefs>;

export const DEFAULT_PREFS: NotificationPrefs = {
  schedule: { inApp: true, push: true },
  signatures: { inApp: true, push: true },
  payments: { inApp: true, push: true },
  team: { inApp: true, push: true },
};

/** Stored (partial, possibly stale) JSON → complete preferences. Unknown keys are dropped. */
export function normalizePrefs(raw: unknown): NotificationPrefs {
  const src = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const out = {} as NotificationPrefs;
  for (const c of NOTIFICATION_CATEGORIES) {
    const v = src[c] && typeof src[c] === "object" ? (src[c] as Record<string, unknown>) : {};
    out[c] = {
      inApp: typeof v.inApp === "boolean" ? v.inApp : DEFAULT_PREFS[c].inApp,
      push: typeof v.push === "boolean" ? v.push : DEFAULT_PREFS[c].push,
    };
  }
  return out;
}

/** What a stored notification of `kind` should do for a person with `prefs`. */
export function channelsFor(prefs: NotificationPrefs, kind: string): ChannelPrefs {
  const c = categoryOf(kind);
  if (c === "system") return { inApp: true, push: true };
  return prefs[c];
}

/** Categories a role can receive (and so sees on the preferences screen). */
export const categoriesForRole = (role: Role): CategoryInfo[] => CATEGORY_INFO.filter((c) => !c.requires || roleCan(role, c.requires));
