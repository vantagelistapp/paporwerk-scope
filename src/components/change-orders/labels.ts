export const CO_REASON_LABELS: Record<string, string> = {
  customer_request: "Customer request",
  hidden_condition: "Hidden / unforeseen condition",
  design_change: "Design change",
  code_requirement: "Code or inspector requirement",
  other: "Other",
};
export const CO_STATUS_META: Record<string, { label: string; tone: "neutral" | "info" | "success" | "danger" | "warning" }> = {
  draft: { label: "Draft", tone: "neutral" },
  issued: { label: "Issued", tone: "info" },
  acknowledged: { label: "Acknowledged", tone: "success" },
  declined: { label: "Declined", tone: "danger" },
  void: { label: "Void", tone: "warning" },
};
export const coNumber = (n: number) => `CO #${n}`;
