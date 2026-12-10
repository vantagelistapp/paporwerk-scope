/**
 * Client e-signature contract (isomorphic: used by the signing page, the server and the PDF certificate).
 *
 * ⚠ LEGAL REVIEW REQUIRED ⚠
 * ESIGN_CONSENT_TEXT below is a TEMPLATE modelled on common U.S. ESIGN Act (15 U.S.C. § 7001)
 * and UETA consumer-disclosure practice. It has NOT been reviewed by counsel. Before relying on
 * signatures commercially, have it reviewed, then change the text AND bump ESIGN_CONSENT_VERSION
 * (and set ESIGN_CONSENT_STATUS to "approved"). Every signature stores the exact text + version
 * that was shown, so older signatures keep their original wording.
 */

export const ESIGN_CONSENT_VERSION = "esign-consent-2026-12-template-1";
/** "template" until counsel approves the wording. Shown as a small marker on the signing page. */
export const ESIGN_CONSENT_STATUS: "template" | "approved" = "template";

/** Disclosure shown to the signer before signing. `{org}` is replaced with the sender's company name. */
export const ESIGN_CONSENT_TEMPLATE = [
  "Consent to use electronic records and signatures.",
  "By checking the box and selecting “Sign”, you agree that: (1) {org} may provide this document and related records to you electronically; (2) your electronic signature on this document has the same legal effect as a handwritten signature; and (3) you intend to sign this document.",
  "You may choose not to sign electronically. To receive a paper copy or to sign on paper instead, contact {org} directly before signing; you may withdraw this consent at any time before signing by closing this page. Withdrawing consent does not affect signatures already given.",
  "To view and keep this document you need a device with a current web browser and the ability to open or save PDF files. You can download the signed copy after signing; keep a copy for your records.",
  "A record of your signature (your typed name, signature image, date and time, IP address, browser details and a fingerprint of the exact document version) will be kept with the document as evidence of signing.",
].join("\n\n");

export function esignConsentText(orgName: string): string {
  return ESIGN_CONSENT_TEMPLATE.replaceAll("{org}", orgName.trim() || "the sender");
}

/** Checkbox label next to the disclosure. */
export const ESIGN_CONSENT_CHECKBOX = "I have read the disclosure above and agree to sign electronically.";

export const SIGNATURE_REQUEST_STATUSES = ["pending", "signed", "declined", "revoked", "expired"] as const;
export type SignatureRequestStatus = (typeof SIGNATURE_REQUEST_STATUSES)[number];

/** What the contractor sees (derived from stored status + expiry + views + revision state). */
export type SignatureDisplayState = "awaiting" | "viewed" | "signed" | "declined" | "expired" | "revoked" | "revision_changed";

export const SIGNATURE_STATE_LABELS: Record<SignatureDisplayState, string> = {
  awaiting: "Awaiting signature",
  viewed: "Viewed",
  signed: "Signed",
  declined: "Declined",
  expired: "Expired",
  revoked: "Revoked",
  revision_changed: "Revision changed",
};

export function signatureDisplayState(r: {
  status: string;
  expiresAt: Date | string | null;
  firstViewedAt: Date | string | null;
  revisionStatus?: string | null;
  now?: number;
}): SignatureDisplayState {
  if (r.status === "signed") return "signed";
  if (r.status === "declined") return "declined";
  if (r.status === "revoked") return "revoked";
  if (r.status === "expired") return "expired";
  if (r.expiresAt && new Date(r.expiresAt).getTime() < (r.now ?? Date.now())) return "expired";
  if (r.revisionStatus && r.revisionStatus !== "approved") return "revision_changed";
  return r.firstViewedAt ? "viewed" : "awaiting";
}

/** Limits for the drawn signature image (validated again on the server by magic bytes + IHDR). */
export const SIGNATURE_PNG_MAX_BYTES = 400 * 1024;
export const SIGNATURE_PNG_MAX_DIM = 2400;
export const SIGNATURE_PNG_MIN_DIM = 40;

/** Ink colour of the drawn signature (brand navy). The pad is always a light "paper" surface so the PNG is legible on the PDF. */
export const SIGNATURE_INK = "#0B141A";
