import { formatCoNumber } from "@/lib/calc/contract";

export const CO_REASON_LABELS: Record<string, string> = {
  customer_request: "Customer request",
  hidden_condition: "Hidden / unforeseen condition",
  design_change: "Design change",
  code_requirement: "Code or inspector requirement",
  other: "Other",
};
export type CoTone = "neutral" | "info" | "success" | "danger" | "warning" | "brand" | "accent";
export const CO_STATUS_META: Record<string, { label: string; tone: CoTone }> = {
  draft: { label: "Draft", tone: "neutral" },
  issued: { label: "Sent", tone: "info" },
  acknowledged: { label: "Client reviewed", tone: "brand" },
  approved: { label: "Approved", tone: "success" },
  declined: { label: "Declined", tone: "danger" },
  void: { label: "Void", tone: "warning" },
};
export const CO_APPROVAL_LABELS: Record<string, string> = {
  client_signature: "Client e-signature",
  internal: "Internal approval — no client signature",
  paper: "Client signed on paper",
};
export const CO_CHANGE_META: Record<string, { label: string; tone: CoTone }> = {
  add: { label: "Add", tone: "accent" },
  remove: { label: "Remove", tone: "danger" },
  modify: { label: "Qty change", tone: "info" },
};
export const coNumber = formatCoNumber;
