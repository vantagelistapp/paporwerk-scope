"use client";
import { useState, useTransition } from "react";
import { FilePlus2, Loader2 } from "lucide-react";
import { Button, FormError } from "@/components/ui";
import type { ActionResult } from "@/server/action";

/** "Create estimate from scope": a new priced estimate document (the action redirects to it). */
export function CreateEstimateButton({ projectId, action, variant = "secondary", label = "Create estimate from scope" }: {
  projectId: string;
  action: (projectId: string) => Promise<ActionResult<null>>;
  variant?: "primary" | "secondary";
  label?: string;
}) {
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  return (
    <div className="space-y-2">
      <Button
        variant={variant}
        size="lg"
        className="w-full rounded-2xl"
        disabled={pending}
        data-testid="create-estimate"
        onClick={() =>
          start(async () => {
            setError(null);
            const r = await action(projectId);
            if (r && !r.ok) setError(r.error);
          })
        }
      >
        {pending ? <Loader2 className="size-5 animate-spin" /> : <FilePlus2 className="size-5" />} {label}
      </Button>
      <FormError message={error} />
    </div>
  );
}
