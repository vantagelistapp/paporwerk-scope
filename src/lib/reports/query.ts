import type { RangePreset } from "./range";

export interface ReportFilterState {
  preset: RangePreset;
  from: string;
  to: string;
  member: string;
  type: string;
}

/** Builds the query string for the reports page / CSV routes (defaults left out). */
export function reportQuery(f: Partial<ReportFilterState>): string {
  const p = new URLSearchParams();
  if (f.preset && f.preset !== "this_month") p.set("preset", f.preset);
  if (f.preset === "custom") {
    if (f.from) p.set("from", f.from);
    if (f.to) p.set("to", f.to);
  }
  if (f.member) p.set("member", f.member);
  if (f.type) p.set("type", f.type);
  return p.toString();
}
