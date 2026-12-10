"use client";
import { useMemo, useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { AlertTriangle, CheckCircle2, ChevronRight, Info, Loader2, Lock, Upload } from "lucide-react";
import { Button, FormError, cn } from "@/components/ui";
import { FileTypeBadge } from "./kind-icon";
import { Switch } from "./switch";
import type { ActionResult } from "@/server/action";
import { WebPurchaseOnly } from "@/components/shell/store-gate";

export type ExportFormat = "pdf" | "csv" | "docx" | "zip";
export interface ExportTogglesValue {
  includePhotos: boolean;
  includeMeasurements: boolean;
  includeQuantities: boolean;
  useBranding: boolean;
}
type ToggleKey = keyof ExportTogglesValue;

const FORMATS: { id: ExportFormat; title: string; description: string }[] = [
  { id: "pdf", title: "Export as PDF", description: "Professional report, ready to share" },
  { id: "csv", title: "Export as CSV", description: "Item list with quantities" },
  { id: "docx", title: "Export as DOCX", description: "Editable scope document" },
  { id: "zip", title: "Photo Package (ZIP)", description: "All project photos, organized" },
];
const TOGGLES: { key: ToggleKey; label: string }[] = [
  { key: "includePhotos", label: "Include photos" },
  { key: "includeMeasurements", label: "Include measurements" },
  { key: "includeQuantities", label: "Include quantities" },
  { key: "useBranding", label: "Use branded template" },
];

function download(url: string) {
  const a = document.createElement("a");
  a.href = url;
  a.rel = "noopener";
  a.download = "";
  document.body.appendChild(a);
  a.click();
  a.remove();
}

export function ExportForm({
  docId,
  projectId,
  revisionId,
  revisionNumber,
  status,
  current,
  brandingAvailable,
  planName,
  canEdit,
  photoCount,
  action,
}: {
  docId: string;
  projectId: string;
  revisionId: string;
  revisionNumber: number;
  status: string;
  current: ExportTogglesValue;
  brandingAvailable: boolean;
  planName: string;
  canEdit: boolean;
  photoCount: number;
  action: (docId: string, revisionId: string, toggles: ExportTogglesValue) => Promise<ActionResult<{ revisionId: string; revision: number; status: string; created: boolean }>>;
}) {
  const router = useRouter();
  const [format, setFormat] = useState<ExportFormat>("pdf");
  const [toggles, setToggles] = useState<ExportTogglesValue>(brandingAvailable ? current : { ...current, useBranding: false });
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<{ text: string; href?: string } | null>(null);

  const togglesApply = format === "pdf" || format === "docx";
  const changed = useMemo(
    () => (["includePhotos", "includeMeasurements", "includeQuantities", ...(brandingAvailable ? (["useBranding"] as const) : [])] as ToggleKey[]).some((k) => toggles[k] !== current[k]),
    [toggles, current, brandingAvailable],
  );
  const willCreate = togglesApply && changed;
  const exportsDraft = togglesApply && (willCreate || status === "draft");

  const run = () => {
    setError(null);
    setDone(null);
    if (format === "zip") {
      download(`/api/export/project/${projectId}/photos`);
      setDone({ text: "Preparing the photo package. Large projects can take a minute to download." });
      return;
    }
    if (format === "csv") {
      download(`/api/documents/${revisionId}/csv`);
      setDone({ text: `Item list of Rev ${revisionNumber} downloaded.` });
      return;
    }
    if (!willCreate) {
      download(`/api/documents/${revisionId}/${format}`);
      setDone({ text: `Rev ${revisionNumber} ${format.toUpperCase()} downloaded${status === "draft" ? " (DRAFT watermark)" : ""}.` });
      return;
    }
    if (!canEdit) return setError("You have view-only access, so you can't create a new revision. Reset the options to export this revision as it is.");
    start(async () => {
      const r = await action(docId, revisionId, toggles);
      if (!r.ok) return setError(r.error);
      download(`/api/documents/${r.data.revisionId}/${format}`);
      setDone({ text: `Rev ${r.data.revision} created as a draft with these options and downloaded.`, href: `/app/documents/${docId}?rev=${r.data.revision}` });
      // Point the screen at the new revision (its options now match the toggles).
      router.replace(`/app/documents/${docId}/export?rev=${r.data.revision}`);
    });
  };

  return (
    <div className="space-y-5">
      <div role="radiogroup" aria-label="Export format" className="space-y-2.5">
        {FORMATS.map((f) => {
          const selected = format === f.id;
          return (
            <button
              key={f.id}
              type="button"
              role="radio"
              aria-checked={selected}
              onClick={() => setFormat(f.id)}
              className={cn(
                "flex min-h-[68px] w-full items-center gap-3.5 rounded-2xl border bg-surface px-3.5 py-3 text-left transition-colors hover:bg-surface-2",
                selected ? "border-brand ring-1 ring-brand" : "border-border",
              )}
            >
              <FileTypeBadge type={f.id} />
              <span className="min-w-0 flex-1">
                <span className="block text-[15px] font-semibold text-text">{f.title}</span>
                <span className="block text-[13px] text-muted">
                  {f.id === "zip" ? `${f.description}${photoCount ? ` · ${photoCount} photo${photoCount === 1 ? "" : "s"}` : ""}` : f.description}
                </span>
              </span>
              {selected ? <CheckCircle2 className="size-5 shrink-0 text-brand" aria-hidden /> : <ChevronRight className="size-5 shrink-0 text-subtle" aria-hidden />}
            </button>
          );
        })}
      </div>

      <div className={cn("overflow-hidden rounded-2xl border border-border bg-surface", !togglesApply && "opacity-60")}>
        <ul className="divide-y divide-border">
          {TOGGLES.map((t) => {
            const brandingLocked = t.key === "useBranding" && !brandingAvailable;
            return (
              <li key={t.key} className="flex min-h-[52px] items-center gap-3 px-4 py-2">
                <label htmlFor={`exp-${t.key}`} className="flex-1 text-[15px] text-text">
                  {t.label}
                  {brandingLocked ? (
                    <span className="mt-0.5 flex items-center gap-1 text-xs text-muted">
                      <Lock className="size-3" /> Logo, brand color and footer need a paid plan (you&apos;re on {planName}).
                    </span>
                  ) : null}
                </label>
                <Switch
                  id={`exp-${t.key}`}
                  label={t.label}
                  checked={toggles[t.key]}
                  disabled={!togglesApply || brandingLocked || pending}
                  onChange={(v) => setToggles((s) => ({ ...s, [t.key]: v }))}
                />
              </li>
            );
          })}
        </ul>
      </div>
      {!togglesApply ? (
        <p className="-mt-2 text-xs text-muted">
          {format === "csv" ? `The item list always includes quantities, from Rev ${revisionNumber} as it is.` : "The photo package contains every project photo as an unaltered original; report options don't apply."}
        </p>
      ) : null}
      {brandingAvailable ? null : (
        <p className="-mt-2 text-xs text-muted">
          <WebPurchaseOnly inline native="Branded reports aren't included in your company's current plan.">
            <Link href="/app/more/plan" className="font-medium text-brand">
              See plans
            </Link>{" "}
            for branded reports.
          </WebPurchaseOnly>
        </p>
      )}

      {willCreate ? (
        <div className="flex gap-2.5 rounded-xl border border-border bg-surface-2 px-3.5 py-3 text-sm">
          <Info className="mt-0.5 size-4 shrink-0 text-brand" />
          <span>
            These options differ from Rev {revisionNumber}. Exporting creates <strong>Rev {revisionNumber + 1}</strong> as a new draft from current project data. Rev {revisionNumber} stays exactly as it is.
          </span>
        </div>
      ) : null}
      {exportsDraft ? (
        <div className="flex gap-2.5 rounded-xl border border-warning/30 bg-warning-soft px-3.5 py-3 text-sm">
          <AlertTriangle className="mt-0.5 size-4 shrink-0 text-warning" />
          <span>Draft exports carry a DRAFT watermark. Approval is still required before you share the report externally.</span>
        </div>
      ) : null}

      <Button size="xl" className="w-full rounded-2xl" onClick={run} disabled={pending}>
        {pending ? <Loader2 className="size-5 animate-spin" /> : <Upload className="size-5" />} {pending ? "Preparing…" : "Export Report"}
      </Button>
      <FormError message={error} />
      {done ? (
        <p className="flex flex-wrap items-center gap-x-2 gap-y-1 rounded-xl border border-success/30 bg-success-soft px-3.5 py-3 text-sm text-success" role="status">
          <CheckCircle2 className="size-4 shrink-0" /> <span className="text-text">{done.text}</span>
          {done.href ? (
            <Link href={done.href} className="font-medium text-brand">
              Review it
            </Link>
          ) : null}
        </p>
      ) : null}
    </div>
  );
}
