import { Plus } from "lucide-react";
import { LinkButton, PageHeader, Section } from "@/components/ui";
import { requirePermission } from "@/server/auth/session";
import { listSavedPhrases, listTemplates } from "@/server/services/templates";
import { TemplateLibrary } from "@/components/templates/library";
import { PhrasesManager } from "@/components/templates/phrases-manager";
import { UpgradeNote } from "@/components/templates/upgrade-note";
import { libraryList } from "@/components/templates/types";
import { addPhraseAction, deletePhraseAction } from "./actions";

export const metadata = { title: "Templates" };

export default async function TemplatesPage() {
  const ctx = (await requirePermission("templates.view")).ctx;
  const [tpl, phrases] = await Promise.all([listTemplates(ctx), listSavedPhrases(ctx)]);
  const lib = libraryList(tpl);
  return (
    <div className="mx-auto max-w-3xl">
      <PageHeader
        title="Templates"
        back={{ href: "/app/more", label: "More" }}
        subtitle="Start any job from a trade template. Templates never include quantities, and built-ins never include prices."
        actions={tpl.canCreate && tpl.canEdit ? <LinkButton href="/app/more/templates/new" className="h-11"><Plus className="size-4" /> New template</LinkButton> : null}
      />
      {!tpl.canCreate && tpl.canEdit ? <UpgradeNote className="mb-5" /> : null}
      <Section>
        <TemplateLibrary templates={lib.templates} recentIds={lib.recentIds} hrefPrefix="/app/more/templates/" />
      </Section>
      <PhrasesManager
        phrases={phrases.map((p) => ({ id: p.id, kind: p.kind, text: p.text, useCount: p.useCount }))}
        canEdit={tpl.canEdit}
        actions={{ addPhrase: addPhraseAction, deletePhrase: deletePhraseAction }}
      />
    </div>
  );
}
