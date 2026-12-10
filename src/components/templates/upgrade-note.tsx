import Link from "next/link";
import { Lock } from "lucide-react";
import { cn } from "@/components/ui/cn";
import { WebPurchaseOnly } from "@/components/shell/store-gate";

/** Honest plan note: built-in templates work on every plan; own templates need Pro or Business. */
export function UpgradeNote({ className }: { className?: string }) {
  return (
    <div className={cn("flex gap-3 rounded-2xl border border-border bg-surface-2 px-4 py-3 text-sm text-muted", className)}>
      <Lock className="mt-0.5 size-4 shrink-0" />
      <span>
        Every built-in trade template is included on your plan.{" "}
        <WebPurchaseOnly inline native="Saving, duplicating and editing your own templates isn't included in your company's current plan.">
          Saving, duplicating and editing your own templates — with optional default unit prices — is part of the Pro and Business plans.{" "}
          <Link href="/app/more/plan" className="font-medium text-brand underline underline-offset-2">Compare plans</Link>
        </WebPurchaseOnly>
      </span>
    </div>
  );
}
