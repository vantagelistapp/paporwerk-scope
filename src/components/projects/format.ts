import { PROJECT_MODE_LABELS, type ProjectMode } from "@/lib/contracts/domain";

export function relativeTime(d: Date | string | null | undefined, now = Date.now()): string {
  if (!d) return "";
  const t = typeof d === "string" ? new Date(d).getTime() : d.getTime();
  const s = Math.round((now - t) / 1000);
  if (s < 45) return "just now";
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h} hr${h === 1 ? "" : "s"} ago`;
  const days = Math.round(h / 24);
  if (days === 1) return "yesterday";
  if (days < 7) return `${days} days ago`;
  return new Date(t).toLocaleDateString("en-US", { month: "short", day: "numeric", year: new Date(t).getFullYear() === new Date(now).getFullYear() ? undefined : "numeric" });
}

export function formatDateTime(d: Date | string) {
  return new Date(d).toLocaleString("en-US", { month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" });
}

type Addr = { addressLine1?: string | null; addressLine2?: string | null; city?: string | null; region?: string | null; postalCode?: string | null };
export function formatAddress(a: Addr | null | undefined): string {
  if (!a) return "";
  const cityLine = [a.city, [a.region, a.postalCode].filter(Boolean).join(" ")].filter(Boolean).join(", ");
  return [a.addressLine1, a.addressLine2, cityLine].filter(Boolean).join(", ");
}

export function modeLabel(mode: string): string {
  return PROJECT_MODE_LABELS[mode as ProjectMode] ?? mode;
}

export const PROJECT_STATUS_META: Record<string, { label: string; tone: "neutral" | "brand" | "success" | "warning" }> = {
  draft: { label: "Draft", tone: "neutral" },
  active: { label: "Active", tone: "brand" },
  completed: { label: "Completed", tone: "success" },
  archived: { label: "Archived", tone: "neutral" },
};
export const statusMeta = (s: string) => PROJECT_STATUS_META[s] ?? { label: s, tone: "neutral" as const };

export const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
