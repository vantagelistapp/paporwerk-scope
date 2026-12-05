import { Badge } from "@/components/ui";
import { statusMeta } from "./format";

export function ProjectStatusBadge({ status }: { status: string }) {
  const m = statusMeta(status);
  return <Badge tone={m.tone}>{m.label}</Badge>;
}
