import { Badge } from "@/components/ui";
import { SIGNATURE_STATE_LABELS, type SignatureDisplayState } from "@/lib/contracts/esign";

const TONE: Record<SignatureDisplayState, "info" | "brand" | "success" | "danger" | "neutral" | "warning"> = {
  awaiting: "info",
  viewed: "brand",
  signed: "success",
  declined: "danger",
  expired: "neutral",
  revoked: "neutral",
  revision_changed: "warning",
};

export function SignatureStateBadge({ state, className }: { state: SignatureDisplayState; className?: string }) {
  return (
    <Badge tone={TONE[state]} className={className}>
      {SIGNATURE_STATE_LABELS[state]}
    </Badge>
  );
}
