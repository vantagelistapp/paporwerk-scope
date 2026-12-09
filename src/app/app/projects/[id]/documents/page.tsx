import { requirePermission } from "@/server/auth/session";
import Link from "next/link";
import { Download, FileSignature, FileText, Plus } from "lucide-react";
import { listSignatureRequests, signatureStatesByDocument } from "@/server/services/signatures";
import { SignatureStateBadge } from "@/components/esign/signature-badge";
import { fmtDateTime } from "@/components/documents/format";
import { EmptyState } from "@/components/ui";
import { GenerateDocumentForm, type KindOption } from "@/components/documents/generate-form";
import { DocumentList } from "@/components/documents/document-list";
import { documentFormData, listDocuments } from "@/server/services/documents";
import { canEdit } from "@/server/context";
import { planFor } from "@/lib/plans";
import { DOCUMENT_KINDS, DOCUMENT_KIND_META, ORGANIZE_BY, type DocumentKind, type OrganizeBy } from "@/lib/contracts/domain";
import { DOCUMENT_KIND_DEFAULTS, DOCUMENT_KIND_DESCRIPTIONS } from "@/lib/contracts/document";
import { loadProject } from "../_data";
import { generateDocumentAction } from "./actions";

export const metadata = { title: "Reports" };

export default async function ProjectDocumentsPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const { id } = await params;
  const sp = await searchParams;
  await requirePermission("documents.view");
  const { ctx, project } = await loadProject(id);
  const [form, docs, sigs] = await Promise.all([documentFormData(ctx, id), listDocuments(ctx, { projectId: id }), listSignatureRequests(ctx, { projectId: id })]);
  const sigStates = await signatureStatesByDocument(ctx, docs.map((d) => d.document.id));
  const plan = planFor(ctx.plan);
  const kindParam = typeof sp.kind === "string" && (DOCUMENT_KINDS as readonly string[]).includes(sp.kind) ? (sp.kind as DocumentKind) : null;
  const coParam = typeof sp.changeOrderId === "string" && form.changeOrders.some((c) => c.id === sp.changeOrderId) ? sp.changeOrderId : null;
  const kinds: KindOption[] = DOCUMENT_KINDS.map((k) => ({
    kind: k,
    label: DOCUMENT_KIND_META[k].label,
    description: DOCUMENT_KIND_DESCRIPTIONS[k],
    defaults: DOCUMENT_KIND_DEFAULTS[k],
    disabledReason: k === "change_order" && !form.changeOrders.length ? "No change orders on this project yet." : null,
  }));
  const organizeBy: OrganizeBy = (ORGANIZE_BY as readonly string[]).includes(project.organizeBy) ? (project.organizeBy as OrganizeBy) : "area";

  const editor = canEdit(ctx);

  return (
    <div className="space-y-8">
      <section aria-labelledby="reports-h">
        <div className="mb-3 flex items-center justify-between gap-3">
          <h2 id="reports-h" className="text-lg font-semibold text-text">
            Reports{docs.length ? <span className="ml-1.5 text-sm font-normal text-muted">{docs.length}</span> : null}
          </h2>
          {editor && docs.length ? (
            <a href="#generate" className="inline-flex h-10 items-center gap-1.5 rounded-xl bg-brand bg-cta px-3.5 text-sm font-semibold text-brand-fg shadow-glow hover:brightness-110">
              <Plus className="size-4" /> New report
            </a>
          ) : null}
        </div>
        {docs.length ? (
          <DocumentList rows={docs} signatureStates={sigStates} />
        ) : (
          <EmptyState icon={<FileText />} title="No reports yet" body="Pick a report type below. Each report keeps a full revision history; nothing is sent to a customer until you approve and share it." />
        )}
      </section>
      {sigs.length ? (
        <section aria-labelledby="sigs-h" data-testid="project-signatures">
          <h2 id="sigs-h" className="mb-3 flex items-center gap-2 text-lg font-semibold text-text">
            <FileSignature className="size-5 text-muted" /> Client signatures<span className="text-sm font-normal text-muted">{sigs.length}</span>
          </h2>
          <ul className="divide-y divide-border rounded-2xl border border-border bg-surface">
            {sigs.map((x) => (
              <li key={x.req.id} className="flex flex-wrap items-center gap-x-3 gap-y-2 px-4 py-3">
                <Link href={`/app/documents/${x.req.documentId}`} className="min-w-0 basis-full hover:underline sm:basis-0 sm:flex-1">
                  <span className="block truncate text-[15px] font-medium text-text">{x.documentTitle}</span>
                  <span className="block truncate text-[13px] text-muted">
                    {x.revisionCode} · {x.req.signerName} ·{" "}
                    {x.state === "signed" && x.req.signedAt ? `signed ${fmtDateTime(x.req.signedAt.toISOString())}` : `sent ${fmtDateTime(x.req.linkIssuedAt.toISOString())}`}
                  </span>
                </Link>
                <SignatureStateBadge state={x.state} />
                {x.state === "signed" ? (
                  <a href={`/api/signatures/${x.req.id}/pdf`} className="ml-auto inline-flex h-11 items-center gap-1.5 rounded-xl border border-border px-3 text-sm font-medium hover:bg-surface-2" aria-label={`Download signed PDF of ${x.revisionCode}`}>
                    <Download className="size-4" /> Signed PDF
                  </a>
                ) : null}
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      {editor ? (
        <section id="generate" aria-labelledby="generate-h" className="scroll-mt-20">
          <h2 id="generate-h" className="mb-1 text-lg font-semibold text-text">
            New report
          </h2>
          <p className="mb-4 text-sm text-muted">Choose a type. The draft is built from this project&apos;s items, photos and notes.</p>
          <GenerateDocumentForm
            projectId={id}
            kinds={kinds}
            areas={form.areas}
            walkthroughs={form.walkthroughs}
            changeOrders={form.changeOrders}
            initialKind={kindParam ?? (coParam ? "change_order" : null)}
            initialChangeOrderId={coParam}
            defaultOrganizeBy={organizeBy}
            action={generateDocumentAction}
          />
          {!plan.features.brandedDocuments ? (
            <p className="mt-3 text-sm text-muted">On the {plan.name} plan, documents show your company name without a logo and carry a small “Prepared with PAPORWERK Scope” line.</p>
          ) : null}
        </section>
      ) : null}
    </div>
  );
}
