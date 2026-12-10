/**
 * Account deletion rules (pure, isomorphic). The server service (src/server/services/account-deletion.ts)
 * and the "Delete account" screen both use these, so the screen always explains exactly what the
 * server will do.
 *
 * For every company the person belongs to:
 *  - they are its only member            → the company is deleted with the account (all its data);
 *  - they aren't an owner, or another owner exists → they simply leave; the company keeps its records;
 *  - they are the only owner and others are members → blocked until they transfer ownership
 *    (make someone else the owner) or choose to delete the whole company too.
 */
import type { Role } from "@/lib/contracts/domain";

export type OrgDeletionOutcome = "delete_company" | "leave" | "blocked";

export function orgDeletionOutcome(m: { role: Role | string; memberCount: number; ownerCount: number }): OrgDeletionOutcome {
  if (m.memberCount <= 1) return "delete_company";
  if (m.role !== "owner") return "leave";
  return m.ownerCount > 1 ? "leave" : "blocked";
}

/** The word typed to confirm (compared case-insensitively, surrounding spaces ignored). */
export const DELETE_CONFIRM_WORD = "DELETE";
export const isDeleteConfirmation = (typed: string | null | undefined) => (typed ?? "").trim().toUpperCase() === DELETE_CONFIRM_WORD;

/** Typed company name for "delete the company too" (case and surrounding spaces ignored). */
export const companyNameMatches = (typed: string | null | undefined, name: string) =>
  (typed ?? "").trim().replace(/\s+/g, " ").toLowerCase() === name.trim().replace(/\s+/g, " ").toLowerCase();

/** OAuth-only accounts (no password) re-authenticate by having signed in this recently. */
export const DELETE_RECENT_AUTH_MS = 15 * 60e3;

/** What deletion removes and what is kept, shown in the app and on the public /account-deletion page. */
export const DELETION_REMOVES = [
  "Your sign-in: name, email, password, connected Apple or Google sign-in (Apple access is revoked), and every session on every device",
  "Your push notification devices, notification settings, calendar subscription links and your Google Calendar connection (access is revoked)",
  "Your membership in every company you belong to",
  "For a company where you are the only member: the whole company — projects, photos, voice notes and transcripts, measurements, scopes, documents and their PDFs, signatures, invoices, clients, templates, schedule, integrations (QuickBooks access is revoked), and its subscription is cancelled",
] as const;

export const DELETION_KEEPS = [
  "Companies you leave keep their own business records: projects and documents you worked on, documents already issued or signed (your name stays printed on those, because signed and issued documents can't be changed), invoices and their activity history. Your account is removed from them and shown as a former member.",
  "In those companies we remove your email address from the activity history and invitation records, and the IP addresses recorded for your actions.",
  "A short deletion record without your name or email (account id, deleted company ids, date) so we can prove the deletion was done.",
  "Subscription invoices and payment records that Stripe, our payment processor, must keep for tax law (only if you ever paid for a plan).",
  "Copies in our hosting provider's database backups, until those backups roll over on their normal schedule.",
] as const;
