import { FileDiff } from "lucide-react";
import { PlanFeatureCard } from "@/components/billing/plan-feature-card";

export function ChangeOrdersUpgradeCard({ planName }: { planName: string }) {
  return (
    <PlanFeatureCard
      icon={<FileDiff />}
      feature="Change orders"
      keeps="Existing change orders remain viewable."
      title="Change orders are part of Pro and Business"
      body={
        <>
          Your {planName} plan doesn&apos;t include change orders. With them you document added or removed work with its reason, photos, schedule impact and
          optional pricing, issue a professional change order, and record the customer&apos;s acknowledgment. Existing change orders remain viewable.
        </>
      }
    />
  );
}
