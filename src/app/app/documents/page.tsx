import Link from "next/link";
import { FileText, Search } from "lucide-react";
import { Button, EmptyState, Input, PageHeader, Select } from "@/components/ui";
import { DocumentList } from "@/components/documents/document-list";
import { requireCtx } from "@/server/auth/session";
import { listDocuments } from "@/server/services/documents";
import { DOCUMENT_KINDS, DOCUMENT_KIND_META } from "@/lib/contracts/domain";

export const metadata = { title: "Documents" };

export default async function DocumentsPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const ctx = await requireCtx();
  const sp = await searchParams;
  const str = (k: string) => (typeof sp[k] === "string" ? (sp[k] as string).slice(0, 200) : "");
  const q = str("q");
  const kind = str("kind");
  const status = str("status");
  const rows = await listDocuments(ctx, { q: q || undefined, kind: kind || undefined, status: status || undefined });
  const filtered = !!(q || kind || status);

  return (
    <div>
      <PageHeader title="Documents" subtitle="Scopes, reports, punch lists and change orders across all projects" />
      <form method="get" className="mb-5 grid gap-2 sm:grid-cols-[1fr_12rem_10rem_auto]" role="search">
        <label className="relative">
          <span className="sr-only">Search</span>
          <Search className="pointer-events-none absolute top-1/2 left-3.5 size-4 -translate-y-1/2 text-subtle" />
          <Input name="q" defaultValue={q} placeholder="Search title, number or project" className="pl-10" />
        </label>
        <Select name="kind" defaultValue={kind} aria-label="Document type">
          <option value="">All types</option>
          {DOCUMENT_KINDS.map((k) => (
            <option key={k} value={k}>
              {DOCUMENT_KIND_META[k].label}
            </option>
          ))}
        </Select>
        <Select name="status" defaultValue={status} aria-label="Latest revision status">
          <option value="">Any status</option>
          <option value="draft">Draft</option>
          <option value="approved">Approved</option>
        </Select>
        <div className="flex gap-2">
          <Button type="submit" variant="secondary" className="flex-1 sm:flex-none">
            Filter
          </Button>
          {filtered ? (
            <Link href="/app/documents" className="inline-flex h-11 items-center px-3 text-sm text-muted hover:text-text">
              Clear
            </Link>
          ) : null}
        </div>
      </form>
      {rows.length ? (
        <DocumentList rows={rows} showProject />
      ) : (
        <EmptyState
          icon={<FileText />}
          title={filtered ? "No matching documents" : "No documents yet"}
          body={filtered ? "Try a different search or filter." : "Open a project and choose Documents to generate a scope of work, condition report, punch list and more."}
          action={
            filtered ? undefined : (
              <Link href="/app/projects" className="text-sm font-medium text-brand">
                Go to projects
              </Link>
            )
          }
        />
      )}
    </div>
  );
}
