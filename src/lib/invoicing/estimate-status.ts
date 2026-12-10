/**
 * Estimate status (pure). An estimate is an "estimate" kind document; its status is derived from:
 *  - the latest APPROVED revision (no approved revision → draft),
 *  - whether it was issued: a signature request or share link for that revision, or "Mark as sent"
 *    (documents.sent_at) after that revision was approved,
 *  - the client's answer: an e-signature on that revision (accepted) or a declined signature, or the
 *    contractor's record of an answer given outside the app (documents.client_response, bound to the
 *    revision it was recorded for),
 *  - validity: an issued, unanswered estimate expires `validDays` after it was issued.
 */
export const ESTIMATE_STATUSES = ["draft", "sent", "accepted", "declined", "expired"] as const;
export type EstimateStatus = (typeof ESTIMATE_STATUSES)[number];

export const ESTIMATE_STATUS_META: Record<EstimateStatus, { label: string; tone: "neutral" | "info" | "success" | "danger" | "warning" }> = {
  draft: { label: "Draft", tone: "neutral" },
  sent: { label: "Sent", tone: "info" },
  accepted: { label: "Accepted", tone: "success" },
  declined: { label: "Declined", tone: "danger" },
  expired: { label: "Expired", tone: "warning" },
};

export const RESPONSE_METHODS = ["in_person", "paper", "email", "phone", "other"] as const;
export type ResponseMethod = (typeof RESPONSE_METHODS)[number];
export const RESPONSE_METHOD_LABELS: Record<ResponseMethod | "signature", string> = {
  in_person: "In person",
  paper: "Signed on paper",
  email: "By email",
  phone: "By phone",
  other: "Other",
  signature: "E-signature",
};

export interface EstimateStatusInput {
  approved: { id: string; approvedAt: Date | null; clientSignedAt: Date | null; validDays: number | null } | null;
  sentAt: Date | null;
  response: { kind: "accepted" | "declined"; at: Date | null; revisionId: string | null; method: string | null } | null;
  /** Signature requests and share links of the approved revision. */
  signatures: { status: string; issuedAt: Date; respondedAt: Date | null }[];
  shareLinksCreatedAt: Date[];
  now?: Date;
}

export interface EstimateStatusView {
  status: EstimateStatus;
  /** Approved and ready, but not issued yet. */
  readyToSend: boolean;
  issuedAt: Date | null;
  validUntil: Date | null;
  respondedAt: Date | null;
  responseMethod: string | null;
}

export function deriveEstimateStatus(i: EstimateStatusInput): EstimateStatusView {
  const now = i.now ?? new Date();
  const base = { readyToSend: false, issuedAt: null, validUntil: null, respondedAt: null, responseMethod: null };
  if (!i.approved) return { status: "draft", ...base };
  const approvedAt = i.approved.approvedAt?.getTime() ?? 0;
  const candidates = [
    ...(i.sentAt && i.sentAt.getTime() >= approvedAt ? [i.sentAt] : []),
    ...i.signatures.map((s) => s.issuedAt),
    ...i.shareLinksCreatedAt,
  ].sort((a, b) => a.getTime() - b.getTime());
  const issuedAt = candidates[0] ?? null;
  const validUntil = issuedAt && i.approved.validDays ? new Date(issuedAt.getTime() + i.approved.validDays * 864e5) : null;
  const resp = i.response && i.response.revisionId === i.approved.id ? i.response : null;

  if (i.approved.clientSignedAt) return { status: "accepted", readyToSend: false, issuedAt, validUntil, respondedAt: i.approved.clientSignedAt, responseMethod: "signature" };
  if (resp?.kind === "accepted") return { status: "accepted", readyToSend: false, issuedAt, validUntil, respondedAt: resp.at, responseMethod: resp.method };
  const declinedSig = i.signatures.find((s) => s.status === "declined");
  if (resp?.kind === "declined") return { status: "declined", readyToSend: false, issuedAt, validUntil, respondedAt: resp.at, responseMethod: resp.method };
  if (declinedSig) return { status: "declined", readyToSend: false, issuedAt, validUntil, respondedAt: declinedSig.respondedAt, responseMethod: "signature" };
  if (!issuedAt) return { status: "draft", ...base, readyToSend: true };
  if (validUntil && now.getTime() > validUntil.getTime()) return { status: "expired", readyToSend: false, issuedAt, validUntil, respondedAt: null, responseMethod: null };
  return { status: "sent", readyToSend: false, issuedAt, validUntil, respondedAt: null, responseMethod: null };
}
