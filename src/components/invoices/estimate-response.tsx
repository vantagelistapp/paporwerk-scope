"use client";
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { CheckCircle2, Loader2, Send, ThumbsDown, ThumbsUp, Undo2 } from "lucide-react";
import { Button, Field, FormError, Select, Textarea } from "@/components/ui";
import { cn } from "@/components/ui/cn";
import { Sheet } from "@/components/pricing/sheet";
import { RESPONSE_METHODS, RESPONSE_METHOD_LABELS, type EstimateStatus, type ResponseMethod } from "@/lib/invoicing/estimate-status";
import type { ActionResult } from "@/server/action";

export interface EstimateResponseActions {
  markSent: (projectId: string, documentId: string) => Promise<ActionResult<null>>;
  record: (projectId: string, documentId: string, input: { response: "accepted" | "declined"; method: ResponseMethod; note: string }) => Promise<ActionResult<null>>;
  clear: (projectId: string, documentId: string) => Promise<ActionResult<null>>;
}

/**
 * Estimate lifecycle controls: "Mark as sent" (sent outside the app) and "Record client's answer"
 * (accepted / declined in person, on paper, by email or phone). E-signatures are recorded by the
 * e-sign flow on the document screen and need nothing here.
 */
export function EstimateResponseControls({
  projectId,
  documentId,
  status,
  approved,
  signed,
  manual,
  issued,
  actions,
  compact,
}: {
  projectId: string;
  documentId: string;
  status: EstimateStatus;
  /** The estimate has an approved revision. */
  approved: boolean;
  /** Accepted by e-signature (can't be undone here). */
  signed: boolean;
  /** The current answer was recorded by hand (can be undone). */
  manual: boolean;
  issued: boolean;
  actions: EstimateResponseActions;
  compact?: boolean;
}) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [sheet, setSheet] = useState<null | "accepted" | "declined">(null);
  const [method, setMethod] = useState<ResponseMethod | "">("");
  const [note, setNote] = useState("");

  if (!approved) return <p className="text-sm text-muted">Approve the estimate on its document screen to send it to the client.</p>;

  const run = (fn: () => Promise<ActionResult<null>>, after?: () => void) => {
    setError(null);
    start(async () => {
      const r = await fn();
      if (!r.ok) return setError(r.error);
      after?.();
      router.refresh();
    });
  };
  const save = () => {
    if (!sheet || !method) return setError("Choose how the client answered.");
    run(() => actions.record(projectId, documentId, { response: sheet, method, note }), () => {
      setSheet(null);
      setMethod("");
      setNote("");
    });
  };

  const answered = status === "accepted" || status === "declined";
  return (
    <>
    <div className="space-y-2">
      <div className={cn("flex flex-wrap gap-2", compact && "gap-1.5")}>
        {!issued && !answered ? (
          <Button variant="secondary" size="md" disabled={pending} onClick={() => run(() => actions.markSent(projectId, documentId))} data-testid="estimate-mark-sent">
            {pending ? <Loader2 className="size-4 animate-spin" /> : <Send className="size-4" />} Mark as sent
          </Button>
        ) : null}
        {!answered ? (
          <>
            <Button variant="secondary" size="md" disabled={pending} onClick={() => setSheet("accepted")} data-testid="estimate-accept">
              <ThumbsUp className="size-4 text-success" /> Client accepted
            </Button>
            <Button variant="ghost" size="md" disabled={pending} onClick={() => setSheet("declined")}>
              <ThumbsDown className="size-4 text-danger" /> Declined
            </Button>
          </>
        ) : manual && !signed ? (
          <Button variant="ghost" size="md" disabled={pending} onClick={() => run(() => actions.clear(projectId, documentId))}>
            <Undo2 className="size-4" /> Undo answer
          </Button>
        ) : null}
      </div>
      <FormError message={sheet ? null : error} />
    </div>

      <Sheet
        open={!!sheet}
        onClose={() => setSheet(null)}
        title={sheet === "accepted" ? "Client accepted the estimate" : "Client declined the estimate"}
        footer={
          <Button size="lg" className="w-full" disabled={pending || !method} onClick={save} data-testid="estimate-response-save">
            {pending ? <Loader2 className="size-5 animate-spin" /> : <CheckCircle2 className="size-5" />} Save answer
          </Button>
        }
      >
        <div className="space-y-4">
          <p className="text-sm text-muted">
            {sheet === "accepted"
              ? "Records the client's acceptance of the approved revision. Its total becomes the contract you invoice against (unless a Scope of Work is approved)."
              : "Records that the client turned this estimate down. You can still revise it and send a new revision."}
          </p>
          <Field label="How did they answer?" htmlFor="est-method">
            <Select id="est-method" value={method} onChange={(e) => setMethod(e.target.value as ResponseMethod)} data-testid="estimate-response-method">
              <option value="">Choose…</option>
              {RESPONSE_METHODS.map((m) => (
                <option key={m} value={m}>{RESPONSE_METHOD_LABELS[m]}</option>
              ))}
            </Select>
          </Field>
          <Field label="Note (optional)" htmlFor="est-note" hint="E.g. who you spoke with, or where the signed copy is filed.">
            <Textarea id="est-note" value={note} maxLength={1000} onChange={(e) => setNote(e.target.value)} />
          </Field>
          <FormError message={error} />
        </div>
      </Sheet>
    </>
  );
}
