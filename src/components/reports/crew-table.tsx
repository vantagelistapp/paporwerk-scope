import { ROLE_META } from "@/lib/contracts/domain";
import type { CrewReport, CrewRow } from "@/server/services/reports";
import { cn } from "@/components/ui/cn";

const COLS: { key: keyof CrewRow | "visits"; label: string; short: string }[] = [
  { key: "photos", label: "Photos", short: "Photos" },
  { key: "voiceNotes", label: "Voice notes", short: "Voice" },
  { key: "notes", label: "Typed notes", short: "Notes" },
  { key: "measurements", label: "Measurements", short: "Meas." },
  { key: "visits", label: "Visits done / scheduled", short: "Visits" },
  { key: "hours", label: "Scheduled hours", short: "Hours" },
  { key: "punchClosed", label: "Punch items closed", short: "Punch" },
];

const cell = (r: Pick<CrewRow, "visitsCompleted" | "visitsScheduled" | "allDayVisits"> & Record<string, unknown>, key: string) =>
  key === "visits" ? `${r.visitsCompleted} / ${r.visitsScheduled}` : String(r[key] ?? "");
const zero = (v: string) => v === "0" || v === "0.0" || v === "0 / 0";
const roleLabel = (r: CrewRow) => (r.role ? (ROLE_META[r.role]?.label ?? r.role) : "No longer on the team");

/** Per-person activity: cards on phones, a table from `md` up. Plain numbers only (no money). */
export function CrewTable({ rows, totals }: { rows: CrewRow[]; totals: CrewReport["totals"] }) {
  return (
    <div data-testid="crew-table">
      <ul className="divide-y divide-border rounded-xl border border-border md:hidden">
        {rows.map((r) => (
          <li key={r.userId} className="px-3.5 py-3">
            <p className="flex items-baseline justify-between gap-2">
              <span className="truncate text-[15px] font-medium text-text">{r.name}</span>
              <span className="shrink-0 text-xs text-subtle">{roleLabel(r)}</span>
            </p>
            <dl className="mt-2 grid grid-cols-4 gap-x-2 gap-y-2 text-center">
              {COLS.map((c) => {
                const v = cell(r as unknown as CrewRow & Record<string, unknown>, c.key);
                return (
                  <div key={c.key} className="min-w-0 rounded-lg bg-surface-2/60 px-1 py-1.5">
                    <dt className="truncate text-[11px] text-muted">{c.short}</dt>
                    <dd className={cn("tabular text-[15px] font-semibold", zero(v) ? "text-subtle" : "text-text")}>{v}</dd>
                  </div>
                );
              })}
            </dl>
          </li>
        ))}
      </ul>
      <div className="hidden overflow-x-auto md:block">
        <table className="w-full text-sm">
          <caption className="sr-only">Activity per team member</caption>
          <thead>
            <tr className="border-b border-border text-xs text-muted">
              <th scope="col" className="py-2 pr-3 text-left font-medium">Team member</th>
              {COLS.map((c) => (
                <th key={c.key} scope="col" className="py-2 pl-3 text-right font-medium" title={c.label}>{c.short}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.userId} className="border-b border-border/60">
                <th scope="row" className="max-w-[14rem] py-2.5 pr-3 text-left font-normal">
                  <span className="block truncate font-medium text-text">{r.name}</span>
                  <span className="block truncate text-xs text-subtle">{roleLabel(r)}</span>
                </th>
                {COLS.map((c) => {
                  const v = cell(r as unknown as CrewRow & Record<string, unknown>, c.key);
                  return <td key={c.key} className={cn("tabular py-2.5 pl-3 text-right", zero(v) ? "text-subtle" : "text-text")}>{v}</td>;
                })}
              </tr>
            ))}
          </tbody>
          {rows.length > 1 ? (
            <tfoot>
              <tr className="text-text">
                <th scope="row" className="py-2.5 pr-3 text-left font-semibold">Total</th>
                {COLS.map((c) => (
                  <td key={c.key} className="tabular py-2.5 pl-3 text-right font-semibold">{cell(totals as unknown as CrewRow & Record<string, unknown>, c.key)}</td>
                ))}
              </tr>
            </tfoot>
          ) : null}
        </table>
      </div>
      {totals.allDayVisits ? <p className="mt-2 text-xs text-subtle">Includes {totals.allDayVisits} all-day visit{totals.allDayVisits === 1 ? "" : "s"} (not in hours).</p> : null}
    </div>
  );
}
