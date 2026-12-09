import { PageHeader } from "@/components/ui";
import { requirePermission } from "@/server/auth/session";
import { can } from "@/server/context";
import { orgTemplatesAllowed } from "@/server/services/templates";
import { TemplateEditor } from "@/components/templates/template-editor";
import { UpgradeNote } from "@/components/templates/upgrade-note";
import { createTemplateAction } from "../actions";

export const metadata = { title: "New template" };

export default async function NewTemplatePage() {
  const ctx = (await requirePermission("templates.edit")).ctx;
  return (
    <div className="mx-auto max-w-3xl">
      <PageHeader title="New template" back={{ href: "/app/more/templates", label: "Templates" }} subtitle="Tip: you can also select items on a project's Scope tab and choose “Save as template”, or duplicate a built-in template." />
      {orgTemplatesAllowed(ctx) ? (
        <TemplateEditor initial={{ name: "", trade: "general", description: null, items: [] }} canPrice={can(ctx, "pricing.edit")} onSave={createTemplateAction} cancelHref="/app/more/templates" />
      ) : <UpgradeNote />}
    </div>
  );
}
