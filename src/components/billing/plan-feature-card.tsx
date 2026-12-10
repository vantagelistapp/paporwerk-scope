import type { ReactNode } from "react";
import { Card, CardBody, LinkButton } from "@/components/ui";
import { WebPurchaseOnly } from "@/components/shell/store-gate";
import { STORE_FEATURE_NOTE } from "@/lib/store-policy";

/**
 * "This feature is part of a bigger plan" card. On the web: the explanation and a "See plans" button.
 * Inside the iOS / Android app (store rules, src/lib/store-policy.ts): a neutral note only, with no
 * plan names to buy, no prices and no button.
 */
export function PlanFeatureCard({ icon, title, body, feature, keeps, testId }: { icon: ReactNode; title: string; body: ReactNode; feature: string; keeps?: string; testId?: string }) {
  return (
    <Card data-testid={testId}>
      <CardBody className="flex flex-col gap-4 sm:flex-row sm:items-center">
        <div className="flex size-12 shrink-0 items-center justify-center rounded-2xl bg-accent-soft text-accent [&_svg]:size-6">{icon}</div>
        <div className="min-w-0 flex-1">
          <WebPurchaseOnly
            native={
              <>
                <h2 className="text-base font-semibold">{feature}</h2>
                <p className="mt-1 text-sm text-muted" data-testid="store-feature-note">{STORE_FEATURE_NOTE}{keeps ? ` ${keeps}` : ""}</p>
              </>
            }
          >
            <h2 className="text-base font-semibold">{title}</h2>
            <p className="mt-1 text-sm text-muted">{body}</p>
          </WebPurchaseOnly>
        </div>
        <WebPurchaseOnly>
          <LinkButton href="/app/more/plan" variant="accent">See plans</LinkButton>
        </WebPurchaseOnly>
      </CardBody>
    </Card>
  );
}
