"use client";
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { AlertTriangle, CheckCircle2, Loader2, RefreshCw } from "lucide-react";
import { Button, FormError, Textarea } from "@/components/ui";
import type { ActionResult } from "@/server/action";

/** Approve (with explicit confirmation when items still need review) and Regenerate. */
export function RevisionActions({
  docId,
  revisionId,
  canApprove,
  canRegenerate,
  warnings,
  needsReviewCount,
  approveAction,
  regenerateAction,
}: {
  docId: string;
  revisionId: string;
  canApprove: boolean;
  canRegenerate: boolean;
  warnings: string[];
  needsReviewCount: number;
  approveAction: (docId: string, revisionId: string, confirm: boolean) => Promise<ActionResult<{ revision: number }>>;
  regenerateAction: (docId: string, summary: string) => Promise<ActionResult<{ revision: number }>>;
}) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [regen, setRegen] = useState(false);
  const [summary, setSummary] = useState("");

  const approve = (confirm: boolean) => {
    setError(null);
    if (!confirm && needsReviewCount > 0) {
      setConfirming(true);
      return;
    }
    start(async () => {
      const r = await approveAction(docId, revisionId, confirm);
      if (!r.ok) return setError(r.error);
      setConfirming(false);
      router.refresh();
    });
  };
  const doRegen = () => {
    setError(null);
    start(async () => {
      const r = await regenerateAction(docId, summary);
      if (!r.ok) return setError(r.error);
      setRegen(false);
      setSummary("");
      router.push(`/app/documents/${docId}?rev=${r.data.revision}`);
      router.refresh();
    });
  };

  if (!canApprove && !canRegenerate) return null;
  return (
    <div className="space-y-3">
      {canApprove && warnings.length ? (
        <div className="rounded-xl border border-warning/30 bg-warning-soft px-4 py-3 text-sm">
          <p className="flex items-center gap-2 font-medium text-warning">
            <AlertTriangle className="size-4" /> Review before approval
          </p>
          <ul className="mt-1 list-disc pl-5 text-text">
            {warnings.map((w) => (
              <li key={w}>{w}</li>
            ))}
          </ul>
        </div>
      ) : null}
      {confirming ? (
        <div className="space-y-3 rounded-xl border border-border bg-surface-2 p-4">
          <p className="text-sm">
            {needsReviewCount} item{needsReviewCount === 1 ? " is" : "s are"} still flagged “needs review”. Approving freezes this revision exactly as shown. Approve anyway?
          </p>
          <div className="flex flex-wrap gap-2">
            <Button onClick={() => approve(true)} disabled={pending}>
              {pending ? <Loader2 className="size-4 animate-spin" /> : <CheckCircle2 className="size-4" />} Approve anyway
            </Button>
            <Button variant="secondary" onClick={() => setConfirming(false)} disabled={pending}>
              Cancel
            </Button>
          </div>
        </div>
      ) : null}
      <div className="flex flex-wrap gap-2">
        {canApprove && !confirming ? (
          <Button onClick={() => approve(false)} disabled={pending}>
            {pending && !regen ? <Loader2 className="size-4 animate-spin" /> : <CheckCircle2 className="size-4" />} Approve revision
          </Button>
        ) : null}
        {canRegenerate && !regen ? (
          <Button variant="secondary" onClick={() => setRegen(true)} disabled={pending}>
            <RefreshCw className="size-4" /> Regenerate
          </Button>
        ) : null}
      </div>
      {regen ? (
        <div className="space-y-3 rounded-xl border border-border bg-surface p-4">
          <label htmlFor="chg" className="block text-sm font-medium">
            What changed?
          </label>
          <Textarea id="chg" value={summary} maxLength={1000} onChange={(e) => setSummary(e.target.value)} placeholder="e.g. Added bathroom vanity, corrected ceiling area to 120 SF" />
          <p className="text-xs text-muted">Creates the next revision as a draft from the current project data. Earlier revisions stay exactly as they were.</p>
          <div className="flex flex-wrap gap-2">
            <Button onClick={doRegen} disabled={pending || !summary.trim()}>
              {pending ? <Loader2 className="size-4 animate-spin" /> : <RefreshCw className="size-4" />} Create new revision
            </Button>
            <Button variant="ghost" onClick={() => setRegen(false)} disabled={pending}>
              Cancel
            </Button>
          </div>
        </div>
      ) : null}
      <FormError message={error} />
    </div>
  );
}
