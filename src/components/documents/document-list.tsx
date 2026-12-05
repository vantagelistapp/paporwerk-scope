import Link from "next/link";
import { ChevronRight, FileText } from "lucide-react";
import { Badge } from "@/components/ui";
import { DOCUMENT_KIND_META, type DocumentKind } from "@/lib/contracts/domain";
import { fmtDate } from "./format";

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

export function DocumentList({ rows, showProject = false }: { rows: DocumentListRow[]; showProject?: boolean }) {
  return (
    <ul className="divide-y divide-border overflow-hidden rounded-2xl border border-border bg-surface shadow-card">
      {rows.map((r) => (
        <li key={r.document.id}>
          <Link href={`/app/documents/${r.document.id}`} className="flex min-h-[72px] items-center gap-3.5 px-4 py-3 hover:bg-surface-2/60">
            <span className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-brand-soft text-brand">
              <FileText className="size-5" />
            </span>
            <span className="min-w-0 flex-1">
              <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
                <span className="truncate text-[15px] font-medium">{r.document.title}</span>
                <RevisionStatusBadge status={r.latest?.status} />
              </span>
              <span className="mt-0.5 block truncate text-sm text-muted">
                {[
                  r.latest?.revisionCode ?? r.document.number,
                  DOCUMENT_KIND_META[r.document.kind as DocumentKind]?.label ?? r.document.kind,
                  showProject && r.projectName ? `${r.projectName}${r.projectRef ? ` (${r.projectRef})` : ""}` : null,
                  fmtDate(r.document.updatedAt.toISOString()),
                ]
                  .filter(Boolean)
                  .join(" · ")}
              </span>
              {r.approved && r.latest?.status === "draft" ? <span className="mt-0.5 block text-xs text-muted">Last approved: {r.approved.revisionCode}</span> : null}
            </span>
            <ChevronRight className="size-5 shrink-0 text-subtle" />
          </Link>
        </li>
      ))}
    </ul>
  );
}
