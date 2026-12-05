import { FileDiff } from "lucide-react";
import { Card, CardBody, LinkButton } from "@/components/ui";

export function ChangeOrdersUpgradeCard({ planName }: { planName: string }) {
  return (
    <Card>
      <CardBody className="flex flex-col gap-4 sm:flex-row sm:items-center">
        <div className="flex size-12 shrink-0 items-center justify-center rounded-2xl bg-accent-soft text-accent"><FileDiff className="size-6" /></div>
        <div className="min-w-0 flex-1">
          <h2 className="text-base font-semibold">Change orders are part of Pro and Business</h2>
          <p className="mt-1 text-sm text-muted">
            Your {planName} plan doesn&apos;t include change orders. With them you document added or removed work with its reason, photos, schedule impact and
            optional pricing, issue a professional change order, and record the customer&apos;s acknowledgment. Existing change orders remain viewable.
          </p>
        </div>
        <LinkButton href="/app/more/plan" variant="accent">See plans</LinkButton>
      </CardBody>
    </Card>
  );
}
