import Link from "next/link";
import { Lock } from "lucide-react";
import { PageHeader } from "@/components/ui";
import { requirePermission } from "@/server/auth/session";
import { canEdit } from "@/server/context";
import { listSavedPhrases, listTemplates } from "@/server/services/templates";
import { TemplatesManager } from "@/components/scope/templates-manager";
import { addPhraseAction, createTemplateAction, deletePhraseAction, deleteTemplateAction, updateTemplateAction } from "./actions";

export const metadata = { title: "Templates" };

export default async function TemplatesPage() {
  const ctx = (await requirePermission("templates.view")).ctx;
  const [tpl, phrases] = await Promise.all([listTemplates(ctx), listSavedPhrases(ctx)]);
  const editable = canEdit(ctx);
  return (
    <div className="mx-auto max-w-3xl">
      <PageHeader title="Templates" back={{ href: "/app/more", label: "More" }} subtitle="Trade templates add common scope items to a project. They never include quantities or prices." />
      {!tpl.canCreate && (
        <p className="mb-5 flex gap-2 rounded-xl border border-border bg-surface-2 px-4 py-3 text-sm text-muted">
          <Lock className="mt-0.5 size-4 shrink-0" />
          <span>Saving your own company templates is part of the Pro and Business plans. <Link href="/app/more/plan" className="font-medium text-brand underline underline-offset-2">Compare plans</Link></span>
        </p>
      )}
      <TemplatesManager
        system={tpl.system}
        org={tpl.org}
        canCreate={tpl.canCreate && editable}
        canEdit={editable}
        phrases={phrases.map((p) => ({ id: p.id, kind: p.kind, text: p.text, useCount: p.useCount }))}
        actions={{ create: createTemplateAction, update: updateTemplateAction, remove: deleteTemplateAction, addPhrase: addPhraseAction, deletePhrase: deletePhraseAction }}
      />
    </div>
  );
}
