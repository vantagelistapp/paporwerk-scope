import Link from "next/link";
import { FileText, Plus, Search } from "lucide-react";
import { EmptyState, Input, LinkButton, Select, cn } from "@/components/ui";
import { DocumentList } from "@/components/documents/document-list";
import { ScreenBar } from "@/components/documents/screen-bar";
import { requirePermission } from "@/server/auth/session";
import { canEdit } from "@/server/context";
import { listDocuments } from "@/server/services/documents";
import { signatureStatesByDocument } from "@/server/services/signatures";
import { DOCUMENT_KINDS, DOCUMENT_KIND_META } from "@/lib/contracts/domain";

export const metadata = { title: "Reports" };

const STATUS_TABS = [
  { id: "", label: "All" },
  { id: "draft", label: "Drafts" },
  { id: "approved", label: "Approved" },
];

export default async function DocumentsPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const ctx = (await requirePermission("documents.view")).ctx;
  const sp = await searchParams;
  const str = (k: string) => (typeof sp[k] === "string" ? (sp[k] as string).slice(0, 200) : "");
  const q = str("q");
  const kind = str("kind");
  const status = str("status");
  const rows = await listDocuments(ctx, { q: q || undefined, kind: kind || undefined, status: status || undefined });
  const sigStates = await signatureStatesByDocument(ctx, rows.map((r) => r.document.id));
  const filtered = !!(q || kind || status);
  const qs = (patch: Record<string, string>) => {
    const p = new URLSearchParams({ ...(q ? { q } : {}), ...(kind ? { kind } : {}), ...(status ? { status } : {}), ...patch });
    for (const [k, v] of [...p.entries()]) if (!v) p.delete(k);
    const s = p.toString();
    return s ? `/app/documents?${s}` : "/app/documents";
  };

  return (
    <div>
      <ScreenBar title="Reports" />
      {canEdit(ctx) ? (
        <LinkButton href="/app/documents/new" size="lg" className="mb-4 w-full rounded-2xl sm:w-auto">
          <Plus className="size-5" /> New report
        </LinkButton>
      ) : null}

      <form method="get" className="mb-3 grid gap-2 sm:grid-cols-[1fr_13rem_auto]" role="search">
        {status ? <input type="hidden" name="status" value={status} /> : null}
        <label className="relative">
          <span className="sr-only">Search reports</span>
          <Search className="pointer-events-none absolute top-1/2 left-3.5 size-4 -translate-y-1/2 text-subtle" />
          <Input name="q" defaultValue={q} placeholder="Search title, number or project" className="pl-10" />
        </label>
        <Select name="kind" defaultValue={kind} aria-label="Report type">
          <option value="">All types</option>
          {DOCUMENT_KINDS.map((k) => (
            <option key={k} value={k}>
              {DOCUMENT_KIND_META[k].label}
            </option>
          ))}
        </Select>
        <button type="submit" className="h-11 rounded-xl border border-border bg-surface-2 px-4 text-[15px] font-medium hover:bg-surface-3">
          Search
        </button>
      </form>
      <nav aria-label="Status" className="mb-4 flex items-center gap-2">
        {STATUS_TABS.map((t) => (
          <Link
            key={t.id || "all"}
            href={qs({ status: t.id })}
            aria-current={status === t.id ? "page" : undefined}
            className={cn("inline-flex h-9 items-center rounded-lg px-3.5 text-sm font-medium", status === t.id ? "bg-brand bg-cta text-brand-fg" : "border border-border bg-surface text-muted hover:text-text")}
          >
            {t.label}
          </Link>
        ))}
        {filtered ? (
          <Link href="/app/documents" className="ml-auto text-sm text-muted hover:text-text">
            Clear
          </Link>
        ) : null}
      </nav>

      {rows.length ? (
        <DocumentList rows={rows} showProject signatureStates={sigStates} />
      ) : (
        <EmptyState
          icon={<FileText />}
          title={filtered ? "No matching reports" : "No reports yet"}
          body={filtered ? "Try a different search or filter." : "Generate a scope of work, condition report, punch list and more from any project."}
          action={
            filtered ? undefined : (
              <Link href="/app/documents/new" className="text-sm font-medium text-brand">
                Start a report
              </Link>
            )
          }
        />
      )}
    </div>
  );
}
