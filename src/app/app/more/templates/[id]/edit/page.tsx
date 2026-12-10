import { notFound } from "next/navigation";
import { PageHeader } from "@/components/ui";
import { requirePermission } from "@/server/auth/session";
import { can } from "@/server/context";
import { AppError } from "@/server/errors";
import { getTemplate, orgTemplatesAllowed } from "@/server/services/templates";
import { TemplateEditor } from "@/components/templates/template-editor";
import { UpgradeNote } from "@/components/templates/upgrade-note";
import { updateTemplateAction } from "../../actions";

export const metadata = { title: "Edit template" };

export default async function EditTemplatePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const ctx = (await requirePermission("templates.edit")).ctx;
  const t = await getTemplate(ctx, id).catch((e) => {
    if (e instanceof AppError && e.code === "not_found") notFound();
    throw e;
  });
  if (t.system) notFound(); // built-ins are duplicated, never edited
  return (
    <div className="mx-auto max-w-3xl">
      <PageHeader title="Edit template" back={{ href: `/app/more/templates/${t.id}`, label: t.name }} />
      {orgTemplatesAllowed(ctx) ? (
        <TemplateEditor
          initial={{ name: t.name, trade: t.trade, description: t.description, items: t.items.map((i) => ({ ...i, unit: i.unit ?? null })) }}
          canPrice={can(ctx, "pricing.edit")}
          onSave={updateTemplateAction.bind(null, t.id)}
          cancelHref={`/app/more/templates/${t.id}`}
        />
      ) : <UpgradeNote />}
    </div>
  );
}
