import { FileText } from "lucide-react";
import { EmptyState, Section } from "@/components/ui";
import { GenerateDocumentForm, type KindOption } from "@/components/documents/generate-form";
import { DocumentList } from "@/components/documents/document-list";
import { documentFormData, listDocuments } from "@/server/services/documents";
import { canEdit } from "@/server/context";
import { planFor } from "@/lib/plans";
import { DOCUMENT_KINDS, DOCUMENT_KIND_META, ORGANIZE_BY, type DocumentKind, type OrganizeBy } from "@/lib/contracts/domain";
import { DOCUMENT_KIND_DEFAULTS, DOCUMENT_KIND_DESCRIPTIONS } from "@/lib/contracts/document";
import { loadProject } from "../_data";
import { generateDocumentAction } from "./actions";

export const metadata = { title: "Documents" };

export default async function ProjectDocumentsPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const { id } = await params;
  const sp = await searchParams;
  const { ctx, project } = await loadProject(id);
  const [form, docs] = await Promise.all([documentFormData(ctx, id), listDocuments(ctx, { projectId: id })]);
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

  return (
    <div className="space-y-2">
      {canEdit(ctx) ? (
        <Section title="Generate a document">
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
        </Section>
      ) : null}
      <Section title={`Project documents${docs.length ? ` (${docs.length})` : ""}`}>
        {docs.length ? (
          <DocumentList rows={docs} />
        ) : (
          <EmptyState icon={<FileText />} title="No documents yet" body="Pick a document type above. Each document keeps a full revision history; nothing is sent to a customer until you approve and share it." />
        )}
      </Section>
    </div>
  );
}
