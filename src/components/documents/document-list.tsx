import Link from "next/link";
import { ChevronRight } from "lucide-react";
import { Badge } from "@/components/ui";
import { DOCUMENT_KIND_META, type DocumentKind } from "@/lib/contracts/domain";
import { fmtDate } from "./format";
import { KindIcon } from "./kind-icon";
import { SignatureStateBadge } from "@/components/esign/signature-badge";
import type { SignatureDisplayState } from "@/lib/contracts/esign";

export function RevisionStatusBadge({ status }: { status: string | null | undefined }) {
  if (status === "approved") return <Badge tone="success">Approved</Badge>;
  if (status === "superseded") return <Badge tone="neutral">Superseded</Badge>;
  if (status === "draft") return <Badge tone="warning">Draft</Badge>;
  return <Badge>—</Badge>;
}

export interface DocumentListRow {
  document: { id: string; kind: string; number: string; title: string; updatedAt: Date };
  projectName?: string | null;
  projectRef?: string | null;
  latest: { revision: number; revisionCode: string; status: string; createdAt: Date } | null;
  approved: { revisionCode: string } | null;
  revisionCount: number;
}

/** Report cards: kind icon, kind chip, title, number/revision, status chip, date. */
export function DocumentList({ rows, showProject = false, signatureStates }: { rows: DocumentListRow[]; showProject?: boolean; signatureStates?: Record<string, SignatureDisplayState> }) {
  return (
    <ul className="grid grid-cols-1 gap-2.5 lg:grid-cols-2">
      {rows.map((r) => (
        <li key={r.document.id}>
          <Link
            href={`/app/documents/${r.document.id}`}
            className="flex min-h-[84px] items-center gap-3.5 rounded-2xl border border-border bg-surface px-3.5 py-3 transition-colors hover:border-border-strong hover:bg-surface-2"
          >
            <KindIcon kind={r.document.kind} />
            <span className="min-w-0 flex-1">
              <span className="flex items-center justify-between gap-2">
                <span className="min-w-0 truncate rounded-md border border-brand/50 px-1.5 py-px text-[10px] font-semibold tracking-[0.08em] text-brand uppercase">
                  {DOCUMENT_KIND_META[r.document.kind as DocumentKind]?.label ?? r.document.kind}
                </span>
                <span className="flex shrink-0 items-center gap-1.5">
                  {signatureStates?.[r.document.id] ? <SignatureStateBadge state={signatureStates[r.document.id]} /> : null}
                  <RevisionStatusBadge status={r.latest?.status} />
                </span>
              </span>
              <span className="mt-1 block truncate text-[15px] font-semibold text-text">{r.document.title}</span>
              <span className="mt-0.5 block truncate text-[13px] text-muted">
                {[r.latest?.revisionCode ?? r.document.number, showProject && r.projectName ? r.projectName : null, fmtDate(r.document.updatedAt.toISOString())].filter(Boolean).join(" · ")}
              </span>
              {r.approved && r.latest?.status === "draft" ? <span className="mt-0.5 block text-xs text-subtle">Last approved: {r.approved.revisionCode}</span> : null}
            </span>
            <ChevronRight className="size-5 shrink-0 text-subtle" />
          </Link>
        </li>
      ))}
    </ul>
  );
}
