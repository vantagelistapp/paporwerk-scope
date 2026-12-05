import type { PhotoPhase } from "@/lib/contracts/domain";

export const PHASE_LABELS: Record<PhotoPhase, string> = { before: "Before", during: "During", after: "After", general: "General" };
export const PHASE_TONES: Record<PhotoPhase, "info" | "warning" | "success" | "neutral"> = { before: "info", during: "warning", after: "success", general: "neutral" };

export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(0)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}
