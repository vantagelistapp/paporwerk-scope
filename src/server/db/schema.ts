/**
 * PAPORWERK Scope — database schema (contract version: see src/lib/contracts/version.ts)
 *
 * Rules:
 *  - Every tenant-owned table carries `orgId` (NOT NULL, FK organizations) and every
 *    query against it MUST be filtered by the caller's org (see src/server/tenancy.ts).
 *  - Money and quantities are NUMERIC and are handled as strings in TS, converted to
 *    Decimal (decimal.js) for arithmetic. Never use JS floats for money.
 *  - Originals (photos, recordings, raw transcripts) are immutable. Edits live in
 *    separate columns (editedText) or derived storage keys.
 */
import { sql } from "drizzle-orm";
import {
  pgTable,
  uuid,
  text,
  timestamp,
  integer,
  boolean,
  jsonb,
  numeric,
  uniqueIndex,
  index,
  primaryKey,
  bigint,
  date,
} from "drizzle-orm/pg-core";

const id = () => uuid("id").primaryKey().defaultRandom();
const createdAt = () => timestamp("created_at", { withTimezone: true }).notNull().defaultNow();
const updatedAt = () => timestamp("updated_at", { withTimezone: true }).notNull().defaultNow();
const orgRef = () =>
  uuid("org_id")
    .notNull()
    .references(() => organizations.id, { onDelete: "cascade" });
const money = (name: string) => numeric(name, { precision: 14, scale: 4 });
const qty = (name: string) => numeric(name, { precision: 14, scale: 4 });
const pct = (name: string) => numeric(name, { precision: 7, scale: 4 });

/* ───────────────────────────── Identity & tenancy ───────────────────────────── */

export const organizations = pgTable("organizations", {
  id: id(),
  name: text("name").notNull(),
  plan: text("plan").notNull().default("free"), // PlanId
  // Branding / document header
  legalName: text("legal_name"),
  email: text("email"),
  phone: text("phone"),
  website: text("website"),
  addressLine1: text("address_line1"),
  addressLine2: text("address_line2"),
  city: text("city"),
  region: text("region"),
  postalCode: text("postal_code"),
  country: text("country"),
  licenseText: text("license_text"), // free-form, user-supplied; never generated
  logoStorageKey: text("logo_storage_key"),
  brandColor: text("brand_color").default("#1F3A5F"),
  documentFooter: text("document_footer"),
  defaultTaxRatePct: pct("default_tax_rate_pct").default("0"),
  defaultMarkupPct: pct("default_markup_pct").default("0"),
  defaultWastePct: pct("default_waste_pct").default("0"),
  currency: text("currency").notNull().default("USD"),
  // Hard AI spend ceiling override in micro-USD per month (null = plan default)
  aiMonthlyLimitMicros: bigint("ai_monthly_limit_micros", { mode: "number" }),
  /** Owner/admin opt-in for paid AI drafting. Also needs AI_DRAFTING_ENABLED + a provider key (global kill switch). */
  aiDraftingEnabled: boolean("ai_drafting_enabled").notNull().default(false),
  /**
   * Billing (Stripe, see src/server/billing). `plan` above stays the single enforced value;
   * these columns record WHY it is what it is. planSource: "subscription" (kept in sync by
   * webhooks) | "operator" (comped via scripts/set-plan.ts) | null (default free).
   */
  planSource: text("plan_source"),
  stripeCustomerId: text("stripe_customer_id"),
  stripeSubscriptionId: text("stripe_subscription_id"),
  /** Plan the subscription pays for (may differ from `plan` after a past-due downgrade). */
  subscriptionPlan: text("subscription_plan"),
  /** trialing | active | past_due | unpaid | canceled | incomplete | incomplete_expired | paused */
  subscriptionStatus: text("subscription_status"),
  subscriptionInterval: text("subscription_interval"), // month | year
  currentPeriodEnd: timestamp("current_period_end", { withTimezone: true }),
  cancelAtPeriodEnd: boolean("cancel_at_period_end").notNull().default(false),
  /** First failed payment of the current delinquency; features downgrade after the grace period. */
  pastDueSince: timestamp("past_due_since", { withTimezone: true }),
  /** Stripe `event.created` of the last applied subscription change (drops out-of-order events). */
  subscriptionSyncedAt: timestamp("subscription_synced_at", { withTimezone: true }),
  /** When this org first got a Stripe subscription (any status). Set once; free trials are only offered while null. */
  firstSubscribedAt: timestamp("first_subscribed_at", { withTimezone: true }),
  /** Last Checkout Session we created; expired before a new one is started so two checkouts can't both complete. */
  lastCheckoutSessionId: text("last_checkout_session_id"),
  /* Invoicing (src/server/services/invoices.ts). */
  /** Default payment terms for new invoices (PaymentTerms: due_on_receipt | net_7 | net_15 | net_30 | net_45 | net_60). */
  invoiceDefaultTerms: text("invoice_default_terms").notNull().default("net_15"),
  /** Default note printed on new invoices (e.g. "Thank you for your business. Checks payable to …"). */
  invoiceNotes: text("invoice_notes"),
  /** The contractor's own external payment page (any https URL), shown on invoices while online payments are off. */
  paymentLinkUrl: text("payment_link_url"),
  /** Stripe Connect (online invoice payments, src/server/payments): the contractor's connected account. */
  stripeConnectAccountId: text("stripe_connect_account_id"),
  /** none | pending | active | restricted — refreshed from Stripe (account.updated / return from onboarding). */
  stripeConnectStatus: text("stripe_connect_status"),
  stripeConnectChargesEnabled: boolean("stripe_connect_charges_enabled").notNull().default(false),
  stripeConnectDetailsSubmitted: boolean("stripe_connect_details_submitted").notNull().default(false),
  stripeConnectUpdatedAt: timestamp("stripe_connect_updated_at", { withTimezone: true }),
  /**
   * IANA time zone the schedule's days are computed in (src/lib/schedule/time.ts). Null until set:
   * the first scheduled event saves the scheduler's browser zone; editable in More → Company.
   * Null reads as America/New_York.
   */
  timeZone: text("time_zone"),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
}, (t) => [uniqueIndex("organizations_stripe_customer_uq").on(t.stripeCustomerId), uniqueIndex("organizations_stripe_connect_uq").on(t.stripeConnectAccountId)]);

export const users = pgTable(
  "users",
  {
    id: id(),
    email: text("email").notNull(),
    name: text("name").notNull(),
    /** Null for accounts that only sign in with Apple/Google (see userIdentities). */
    passwordHash: text("password_hash"),
    emailVerifiedAt: timestamp("email_verified_at", { withTimezone: true }),
    themePreference: text("theme_preference").default("system"),
    /** Org the person last signed in to / switched to / joined. Preferred at login while the membership exists. */
    lastOrgId: uuid("last_org_id").references(() => organizations.id, { onDelete: "set null" }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex("users_email_uq").on(sql`lower(${t.email})`)],
);

export const memberships = pgTable(
  "memberships",
  {
    id: id(),
    orgId: orgRef(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    role: text("role").notNull().default("member"), // owner | admin | member (Estimator) | field_tech | viewer
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("memberships_org_user_uq").on(t.orgId, t.userId)],
);

/**
 * Project crew assignments ("project sharing"). Field techs only see projects they're assigned to;
 * owners/admins/estimators/viewers see every project regardless. Tenant-scoped (orgId).
 */
export const projectMembers = pgTable(
  "project_members",
  {
    id: id(),
    orgId: orgRef(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    addedBy: uuid("added_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("project_members_project_user_uq").on(t.projectId, t.userId), index("project_members_org_user_idx").on(t.orgId, t.userId)],
);

/**
 * Team invitations: a single-use link (raw token only in the link; sha256 at rest), expires after
 * 7 days, role preselected. Accepting creates the membership (and the account if needed).
 */
export const invitations = pgTable(
  "invitations",
  {
    id: id(),
    orgId: orgRef(),
    email: text("email").notNull(),
    role: text("role").notNull(), // Role (never "owner")
    tokenHash: text("token_hash").notNull(),
    invitedBy: uuid("invited_by").references(() => users.id, { onDelete: "set null" }),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    acceptedAt: timestamp("accepted_at", { withTimezone: true }),
    acceptedBy: uuid("accepted_by").references(() => users.id, { onDelete: "set null" }),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    lastSentAt: timestamp("last_sent_at", { withTimezone: true }).notNull().defaultNow(),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("invitations_token_uq").on(t.tokenHash), index("invitations_org_idx").on(t.orgId, t.createdAt)],
);

export const sessions = pgTable(
  "sessions",
  {
    // sha256(token) hex — raw token only lives in the cookie
    id: text("id").primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    orgId: uuid("org_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    userAgent: text("user_agent"),
    ip: text("ip"),
    createdAt: createdAt(),
  },
  (t) => [index("sessions_user_idx").on(t.userId)],
);

/** External sign-in identities (Sign in with Apple / Google) linked to a user. Not tenant-scoped: belongs to the user. */
export const userIdentities = pgTable(
  "user_identities",
  {
    id: id(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    provider: text("provider").notNull(), // google | apple
    subject: text("subject").notNull(), // provider's stable `sub`
    email: text("email"), // email the provider reported at link time (may be an Apple private-relay address)
    lastLoginAt: timestamp("last_login_at", { withTimezone: true }),
    /**
     * Sign in with Apple only: the latest refresh token, AES-256-GCM encrypted (integrations/crypto,
     * AAD `identity:<provider>:<subject>`). Kept solely so account deletion can revoke the app's
     * access at Apple (POST /auth/revoke), as App Review requires. Null for Google / older links.
     */
    revokeTokenEnc: text("revoke_token_enc"),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("user_identities_provider_subject_uq").on(t.provider, t.subject), index("user_identities_user_idx").on(t.userId)],
);

export const passwordResets = pgTable("password_resets", {
  id: text("id").primaryKey(), // sha256(token)
  userId: uuid("user_id")
    .notNull()
    .references(() => users.id, { onDelete: "cascade" }),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  usedAt: timestamp("used_at", { withTimezone: true }),
  /** Admin/owner who generated a one-time reset link from the Team screen (null = self-service email). */
  issuedBy: uuid("issued_by").references(() => users.id, { onDelete: "set null" }),
  /** Org the issuing admin acted in (audit context). */
  issuedOrgId: uuid("issued_org_id").references(() => organizations.id, { onDelete: "set null" }),
  createdAt: createdAt(),
});

/* ───────────────────────────── Customers & properties ───────────────────────────── */

export const customers = pgTable(
  "customers",
  {
    id: id(),
    orgId: orgRef(),
    name: text("name").notNull(),
    company: text("company"),
    email: text("email"),
    phone: text("phone"),
    addressLine1: text("address_line1"),
    city: text("city"),
    region: text("region"),
    postalCode: text("postal_code"),
    notes: text("notes"),
    /** Accounting sync (e.g. QuickBooks Online): provider name + the provider's customer id. Written by the QuickBooks sync (src/server/integrations/quickbooks). */
    externalProvider: text("external_provider"),
    externalId: text("external_id"),
    externalSyncedAt: timestamp("external_synced_at", { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index("customers_org_idx").on(t.orgId),
    uniqueIndex("customers_external_uq").on(t.orgId, t.externalProvider, t.externalId).where(sql`external_id is not null`),
  ],
);

export const properties = pgTable(
  "properties",
  {
    id: id(),
    orgId: orgRef(),
    customerId: uuid("customer_id").references(() => customers.id, { onDelete: "set null" }),
    name: text("name").notNull(),
    propertyType: text("property_type"), // residential | multifamily | commercial | industrial | land | other
    addressLine1: text("address_line1"),
    addressLine2: text("address_line2"),
    city: text("city"),
    region: text("region"),
    postalCode: text("postal_code"),
    country: text("country"),
    notes: text("notes"),
    archivedAt: timestamp("archived_at", { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index("properties_org_idx").on(t.orgId)],
);

/* ───────────────────────────── Projects & field capture ───────────────────────────── */

export const projects = pgTable(
  "projects",
  {
    id: id(),
    orgId: orgRef(),
    propertyId: uuid("property_id").references(() => properties.id, { onDelete: "set null" }),
    customerId: uuid("customer_id").references(() => customers.id, { onDelete: "set null" }),
    referenceNumber: text("reference_number").notNull(), // e.g. P-2026-0001, unique per org
    name: text("name").notNull(),
    mode: text("mode").notNull().default("quick_scope"), // ProjectMode
    status: text("status").notNull().default("active"), // draft | active | completed | archived
    description: text("description"),
    organizeBy: text("organize_by").notNull().default("area"), // area | trade | sequence
    coverPhotoId: uuid("cover_photo_id"), // optional project cover image (a photos row in this project)
    notes: text("notes"), // free-form project notes
    createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index("projects_org_idx").on(t.orgId),
    uniqueIndex("projects_org_ref_uq").on(t.orgId, t.referenceNumber),
  ],
);

export const areas = pgTable(
  "areas",
  {
    id: id(),
    orgId: orgRef(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    name: text("name").notNull(), // "Master bathroom"
    kind: text("kind").notNull().default("room"), // room | exterior | floor | section | system | other
    floor: text("floor"),
    sortOrder: integer("sort_order").notNull().default(0),
    createdAt: createdAt(),
  },
  (t) => [index("areas_project_idx").on(t.orgId, t.projectId)],
);

export const walkthroughs = pgTable(
  "walkthroughs",
  {
    id: id(),
    orgId: orgRef(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    kind: text("kind").notNull().default("walkthrough"), // quick | walkthrough | condition | progress | punch
    conditionContext: text("condition_context"), // move_in | move_out | turnover | routine | pre_work | post_work
    title: text("title").notNull(),
    status: text("status").notNull().default("in_progress"), // in_progress | completed
    startedAt: timestamp("started_at", { withTimezone: true }).notNull().defaultNow(),
    completedAt: timestamp("completed_at", { withTimezone: true }),
    createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: createdAt(),
  },
  (t) => [index("walkthroughs_project_idx").on(t.orgId, t.projectId)],
);

export const recordings = pgTable(
  "recordings",
  {
    id: id(),
    orgId: orgRef(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    walkthroughId: uuid("walkthrough_id").references(() => walkthroughs.id, { onDelete: "set null" }),
    areaId: uuid("area_id").references(() => areas.id, { onDelete: "set null" }),
    clientId: text("client_id"), // idempotency key from offline queue
    storageKey: text("storage_key").notNull(), // ORIGINAL audio, immutable
    mimeType: text("mime_type").notNull(),
    sizeBytes: integer("size_bytes").notNull(),
    durationMs: integer("duration_ms"),
    sha256: text("sha256").notNull(),
    mode: text("mode").notNull().default("push_to_talk"), // push_to_talk | continuous | upload
    status: text("status").notNull().default("uploaded"), // uploaded | transcribing | transcribed | failed
    recordedAt: timestamp("recorded_at", { withTimezone: true }).notNull().defaultNow(),
    createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: createdAt(),
  },
  (t) => [
    index("recordings_project_idx").on(t.orgId, t.projectId),
    uniqueIndex("recordings_client_uq").on(t.orgId, t.clientId),
    index("recordings_org_recorded_idx").on(t.orgId, t.recordedAt),
  ],
);

export const transcripts = pgTable(
  "transcripts",
  {
    id: id(),
    orgId: orgRef(),
    recordingId: uuid("recording_id").references(() => recordings.id, { onDelete: "cascade" }),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    provider: text("provider").notNull(), // browser_speech | openai | manual | ...
    language: text("language").default("en"),
    originalText: text("original_text").notNull(), // immutable provider/user output
    editedText: text("edited_text"), // user corrections; null = unedited
    segments: jsonb("segments"), // TranscriptSegment[]
    status: text("status").notNull().default("ready"), // pending | ready | failed
    editedBy: uuid("edited_by").references(() => users.id, { onDelete: "set null" }),
    editedAt: timestamp("edited_at", { withTimezone: true }),
    // Lane D/E (additive): capture context + processing state, so typed notes and re-processing
    // after edits keep the walkthrough/area the user was in, and failures are retryable.
    walkthroughId: uuid("walkthrough_id").references(() => walkthroughs.id, { onDelete: "set null" }),
    areaId: uuid("area_id").references(() => areas.id, { onDelete: "set null" }),
    clientId: text("client_id"), // idempotency key for typed notes from the offline queue
    processingStatus: text("processing_status").notNull().default("pending"), // pending | done | failed
    processingError: text("processing_error"),
    processedAt: timestamp("processed_at", { withTimezone: true }),
    processingMeta: jsonb("processing_meta"), // { engine, clarifications: {scopeItemId|null, question}[] }
    /** Who captured it (typed note author, or the recording's author). Field techs may only change their own. */
    createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: createdAt(),
  },
  (t) => [
    index("transcripts_project_idx").on(t.orgId, t.projectId),
    uniqueIndex("transcripts_client_uq").on(t.orgId, t.clientId),
    index("transcripts_recording_idx").on(t.recordingId),
    index("transcripts_org_created_idx").on(t.orgId, t.createdAt),
  ],
);

export const observations = pgTable(
  "observations",
  {
    id: id(),
    orgId: orgRef(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    walkthroughId: uuid("walkthrough_id").references(() => walkthroughs.id, { onDelete: "set null" }),
    areaId: uuid("area_id").references(() => areas.id, { onDelete: "set null" }),
    transcriptId: uuid("transcript_id").references(() => transcripts.id, { onDelete: "set null" }),
    source: text("source").notNull(), // voice | text | photo | manual
    text: text("text").notNull(), // verbatim segment / user text
    sourceSpan: jsonb("source_span"), // {start,end} char offsets into transcript text
    kind: text("kind").notNull().default("note"), // existing_condition | damage | deficiency | maintenance | progress | request | note
    trade: text("trade"),
    severity: text("severity"), // info | minor | moderate | major
    createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: createdAt(),
  },
  (t) => [index("observations_project_idx").on(t.orgId, t.projectId)],
);

export const photos = pgTable(
  "photos",
  {
    id: id(),
    orgId: orgRef(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    walkthroughId: uuid("walkthrough_id").references(() => walkthroughs.id, { onDelete: "set null" }),
    areaId: uuid("area_id").references(() => areas.id, { onDelete: "set null" }),
    observationId: uuid("observation_id").references(() => observations.id, { onDelete: "set null" }),
    clientId: text("client_id"),
    originalKey: text("original_key").notNull(), // exact uploaded bytes, immutable
    displayKey: text("display_key").notNull(), // orientation-corrected, compressed JPEG/WebP
    thumbKey: text("thumb_key").notNull(),
    mimeType: text("mime_type").notNull(),
    width: integer("width"),
    height: integer("height"),
    sizeBytes: integer("size_bytes").notNull(),
    sha256: text("sha256").notNull(),
    dhash: text("dhash"), // 64-bit perceptual hash hex for near-duplicate detection
    duplicateOfId: uuid("duplicate_of_id"),
    takenAt: timestamp("taken_at", { withTimezone: true }), // EXIF DateTimeOriginal when available
    capturedAt: timestamp("captured_at", { withTimezone: true }).notNull().defaultNow(),
    caption: text("caption"), // user-authored
    aiDescription: text("ai_description"), // AI suggestion — never shown as fact until confirmed
    aiDescriptionStatus: text("ai_description_status").notNull().default("none"), // none | suggested | confirmed | rejected
    phase: text("phase").notNull().default("general"), // before | during | after | general
    pairedPhotoId: uuid("paired_photo_id"), // before↔after pairing
    createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: createdAt(),
  },
  (t) => [
    index("photos_project_idx").on(t.orgId, t.projectId),
    uniqueIndex("photos_client_uq").on(t.orgId, t.clientId),
    // Business reports: captures per person over a date range.
    index("photos_org_captured_idx").on(t.orgId, t.capturedAt),
  ],
);

export const annotations = pgTable(
  "annotations",
  {
    id: id(),
    orgId: orgRef(),
    photoId: uuid("photo_id")
      .notNull()
      .references(() => photos.id, { onDelete: "cascade" }),
    shapes: jsonb("shapes").notNull(), // AnnotationShape[] in normalized 0..1 coordinates
    renderedKey: text("rendered_key"), // flattened annotated JPEG (derived)
    createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex("annotations_photo_uq").on(t.photoId)],
);

/* ───────────────────────────── Scope, measurements, pricing ───────────────────────────── */

export const changeOrders = pgTable(
  "change_orders",
  {
    id: id(),
    orgId: orgRef(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    number: integer("number").notNull(),
    title: text("title").notNull(),
    reason: text("reason"), // customer_request | hidden_condition | design_change | code_requirement | other
    reasonDetail: text("reason_detail"),
    description: text("description"),
    scheduleImpactDays: integer("schedule_impact_days"),
    // draft | issued ("Sent") | acknowledged (client reviewed, NOT approved) | approved | declined | void
    status: text("status").notNull().default("draft"),
    sentAt: timestamp("sent_at", { withTimezone: true }),
    /** client_signature | internal (owner/admin-approved, no client signature) | paper (client signed outside the app) */
    approvalMethod: text("approval_method"),
    approvalNote: text("approval_note"),
    approvedAt: timestamp("approved_at", { withTimezone: true }),
    approvedBy: uuid("approved_by").references(() => users.id, { onDelete: "set null" }),
    /** Price locked at approval (decimal strings; signed: credits negative). */
    approvedSubtotal: money("approved_subtotal"),
    approvedTax: money("approved_tax"),
    approvedTotal: money("approved_total"),
    declinedAt: timestamp("declined_at", { withTimezone: true }),
    voidReason: text("void_reason"),
    voidedAt: timestamp("voided_at", { withTimezone: true }),
    voidedBy: uuid("voided_by").references(() => users.id, { onDelete: "set null" }),
    createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex("change_orders_project_number_uq").on(t.projectId, t.number), index("change_orders_org_status_idx").on(t.orgId, t.status)],
);

/**
 * Contract baseline: the approved scope items + price snapshot captured when a Scope of Work
 * revision is approved (source "approved") or client-signed (source "signed"). One ACTIVE row per
 * project; older rows are kept as "superseded". A signed baseline is locked: later SOW approvals
 * do not replace it (changes go through change orders).
 */
export const contractBaselines = pgTable(
  "contract_baselines",
  {
    id: id(),
    orgId: orgRef(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    documentId: uuid("document_id").references(() => documents.id, { onDelete: "set null" }),
    revisionId: uuid("revision_id").references(() => documentRevisions.id, { onDelete: "set null" }),
    revisionCode: text("revision_code"),
    source: text("source").notNull().default("approved"), // approved | signed
    status: text("status").notNull().default("active"), // active | superseded
    items: jsonb("items").notNull(), // BaselineItem[] (src/lib/calc/contract.ts)
    settings: jsonb("settings").notNull(), // PricingSettings used for the snapshot
    currency: text("currency").notNull().default("USD"),
    subtotal: money("subtotal").notNull().default("0"),
    discount: money("discount").notNull().default("0"),
    tax: money("tax").notNull().default("0"),
    total: money("total").notNull().default("0"),
    pricedCount: integer("priced_count").notNull().default(0),
    itemCount: integer("item_count").notNull().default(0),
    signedAt: timestamp("signed_at", { withTimezone: true }),
    capturedBy: uuid("captured_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index("contract_baselines_project_idx").on(t.orgId, t.projectId),
    uniqueIndex("contract_baselines_active_uq").on(t.projectId).where(sql`status = 'active'`),
  ],
);

export const scopeItems = pgTable(
  "scope_items",
  {
    id: id(),
    orgId: orgRef(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    areaId: uuid("area_id").references(() => areas.id, { onDelete: "set null" }),
    observationId: uuid("observation_id").references(() => observations.id, { onDelete: "set null" }),
    changeOrderId: uuid("change_order_id").references(() => changeOrders.id, { onDelete: "cascade" }),
    locationLabel: text("location_label"),
    trade: text("trade").notNull().default("general"),
    category: text("category"), // repair | replace | install | remove | paint | clean | inspect | maintain | other
    existingCondition: text("existing_condition"),
    requestedWork: text("requested_work"), // user's words
    proposedAction: text("proposed_action").notNull(),
    quantity: qty("quantity"),
    unit: text("unit"), // UnitCode or custom label
    quantityStatus: text("quantity_status").notNull().default("missing"), // confirmed | approximate | needs_verification | missing
    quantityNote: text("quantity_note"), // calculation assumptions, e.g. "12 ft spoken as 'approximately'"
    materialSpec: text("material_spec"),
    laborDescription: text("labor_description"),
    exclusions: text("exclusions"),
    assumptions: text("assumptions"),
    dependencies: text("dependencies"),
    notes: text("notes"),
    priority: text("priority").notNull().default("normal"), // low | normal | high | urgent
    status: text("status").notNull().default("draft"), // draft | proposed | approved | in_progress | completed | excluded
    sequence: integer("sequence").notNull().default(0), // work sequence
    sortOrder: integer("sort_order").notNull().default(0),
    origin: text("origin").notNull().default("manual"), // manual | template | rules | ai
    needsReview: boolean("needs_review").notNull().default(false),
    reviewFlags: jsonb("review_flags"), // ReviewFlag[]
    trace: jsonb("trace"), // TraceRef[] — what this item is based on
    userConfirmedAt: timestamp("user_confirmed_at", { withTimezone: true }),
    // Optional pricing (all decimal strings)
    pricingEnabled: boolean("pricing_enabled").notNull().default(false),
    materialUnitCost: money("material_unit_cost"),
    laborHours: qty("labor_hours"),
    laborRate: money("labor_rate"),
    laborUnitCost: money("labor_unit_cost"), // alternative to hours×rate
    equipmentCost: money("equipment_cost"),
    wastePct: pct("waste_pct"),
    markupPct: pct("markup_pct"),
    taxable: boolean("taxable").notNull().default(true),
    // Change-order credit line (work removed from contract scope). Priced positively by the
    // engine and subtracted from totals (src/lib/calc/signed.ts). Always false for base scope.
    isCredit: boolean("is_credit").notNull().default(false),
    /** Change-order lines only: add | remove | modify (relative to the contract baseline). */
    coChange: text("co_change"),
    /** Change-order lines only: the base-scope / baseline item this line changes or was copied from. */
    sourceItemId: uuid("source_item_id"),
    /** Change-order "modify" lines: baseline quantity; the line's quantity is |new − baseline|. */
    baselineQuantity: qty("baseline_quantity"),
    /** Set when the item was produced by "Draft scope" (an unapproved suggestion until userConfirmedAt). */
    draftRunId: uuid("draft_run_id").references(() => aiDraftRuns.id, { onDelete: "set null" }),
    /** Extractor confidence 0..1 for drafted items (null for manual/template items). */
    draftConfidence: numeric("draft_confidence", { precision: 4, scale: 3 }),
    /** Drafted suggestions only: untouched per-capture items this suggestion replaces once accepted (string[]). */
    draftReplaces: jsonb("draft_replaces"),
    createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
    updatedBy: uuid("updated_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index("scope_items_project_idx").on(t.orgId, t.projectId),
    index("scope_items_co_idx").on(t.changeOrderId),
  ],
);

export const scopeItemPhotos = pgTable(
  "scope_item_photos",
  {
    scopeItemId: uuid("scope_item_id")
      .notNull()
      .references(() => scopeItems.id, { onDelete: "cascade" }),
    photoId: uuid("photo_id")
      .notNull()
      .references(() => photos.id, { onDelete: "cascade" }),
    orgId: orgRef(),
  },
  (t) => [primaryKey({ columns: [t.scopeItemId, t.photoId] })],
);

export const measurements = pgTable(
  "measurements",
  {
    id: id(),
    orgId: orgRef(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    areaId: uuid("area_id").references(() => areas.id, { onDelete: "set null" }),
    scopeItemId: uuid("scope_item_id").references(() => scopeItems.id, { onDelete: "set null" }),
    observationId: uuid("observation_id").references(() => observations.id, { onDelete: "set null" }),
    /** Photo this measurement was taken from (a dimension line drawn in photo markup). */
    photoId: uuid("photo_id").references(() => photos.id, { onDelete: "set null" }),
    label: text("label").notNull(),
    value: qty("value").notNull(),
    unit: text("unit").notNull(),
    inputs: jsonb("inputs"), // MeasurementInputs — user-entered dimensions preserved verbatim
    formula: text("formula"), // e.g. "rect_area(length,width)"
    source: text("source").notNull().default("manual"), // manual | spoken | derived | cutlist | photo
    status: text("status").notNull().default("confirmed"), // confirmed | approximate | needs_verification
    rawText: text("raw_text"),
    clientId: text("client_id"), // idempotency key from the offline capture queue
    createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: createdAt(),
  },
  (t) => [index("measurements_project_idx").on(t.orgId, t.projectId), uniqueIndex("measurements_client_uq").on(t.orgId, t.clientId), index("measurements_photo_idx").on(t.photoId), index("measurements_org_created_idx").on(t.orgId, t.createdAt)],
);

export const estimates = pgTable(
  "estimates",
  {
    id: id(),
    orgId: orgRef(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    taxRatePct: pct("tax_rate_pct").notNull().default("0"),
    defaultMarkupPct: pct("default_markup_pct").notNull().default("0"),
    defaultWastePct: pct("default_waste_pct").notNull().default("0"),
    discountType: text("discount_type").notNull().default("none"), // none | percent | amount
    discountValue: money("discount_value").notNull().default("0"),
    taxBasis: text("tax_basis").notNull().default("taxable_items"), // taxable_items | materials_only
    validDays: integer("valid_days").default(30),
    notes: text("notes"),
    updatedAt: updatedAt(),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("estimates_project_uq").on(t.projectId)],
);

export const punchItems = pgTable(
  "punch_items",
  {
    id: id(),
    orgId: orgRef(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    areaId: uuid("area_id").references(() => areas.id, { onDelete: "set null" }),
    scopeItemId: uuid("scope_item_id").references(() => scopeItems.id, { onDelete: "set null" }),
    title: text("title").notNull(),
    description: text("description"),
    trade: text("trade"),
    priority: text("priority").notNull().default("normal"),
    status: text("status").notNull().default("open"), // open | in_progress | done | verified
    assignee: text("assignee"),
    dueDate: date("due_date"),
    completedAt: timestamp("completed_at", { withTimezone: true }),
    sortOrder: integer("sort_order").notNull().default(0),
    createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index("punch_items_project_idx").on(t.orgId, t.projectId)],
);

export const punchItemPhotos = pgTable(
  "punch_item_photos",
  {
    punchItemId: uuid("punch_item_id")
      .notNull()
      .references(() => punchItems.id, { onDelete: "cascade" }),
    photoId: uuid("photo_id")
      .notNull()
      .references(() => photos.id, { onDelete: "cascade" }),
    orgId: orgRef(),
  },
  (t) => [primaryKey({ columns: [t.punchItemId, t.photoId] })],
);

export const templates = pgTable(
  "templates",
  {
    id: id(),
    orgId: uuid("org_id").references(() => organizations.id, { onDelete: "cascade" }), // null = system template
    trade: text("trade").notNull(),
    name: text("name").notNull(),
    description: text("description"),
    items: jsonb("items").notNull(), // TemplateItem[]
    systemKey: text("system_key"), // stable key for system templates
    /** Org templates duplicated from a system template: that template's key (library grouping). */
    sourceSystemKey: text("source_system_key"),
    /** System templates: CATALOGUE_VERSION that last wrote this row (older builds never overwrite newer content). */
    catalogueVersion: integer("catalogue_version"),
    createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  // Lane G (additive): one row per system template key (org templates have system_key = null)
  (t) => [index("templates_org_idx").on(t.orgId), uniqueIndex("templates_system_key_uq").on(t.systemKey)],
);

/** Per-org template usage (system templates are shared rows, so counts live here). */
export const templateUsage = pgTable(
  "template_usage",
  {
    orgId: orgRef(),
    templateId: uuid("template_id")
      .notNull()
      .references(() => templates.id, { onDelete: "cascade" }),
    useCount: integer("use_count").notNull().default(0),
    lastUsedAt: timestamp("last_used_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.orgId, t.templateId] }), index("template_usage_recent_idx").on(t.orgId, t.lastUsedAt)],
);

export const savedPhrases = pgTable(
  "saved_phrases",
  {
    id: id(),
    orgId: orgRef(),
    kind: text("kind").notNull(), // proposed_action | exclusion | assumption | material | note
    trade: text("trade"),
    text: text("text").notNull(),
    useCount: integer("use_count").notNull().default(0),
    createdAt: createdAt(),
  },
  (t) => [index("saved_phrases_org_idx").on(t.orgId)],
);

/* ───────────────────────────── Documents ───────────────────────────── */

export const documents = pgTable(
  "documents",
  {
    id: id(),
    orgId: orgRef(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    changeOrderId: uuid("change_order_id").references(() => changeOrders.id, { onDelete: "set null" }),
    kind: text("kind").notNull(), // DocumentKind
    number: text("number").notNull(), // e.g. SOW-0007, unique per org
    title: text("title").notNull(),
    options: jsonb("options"), // DocumentOptions (organizeBy, includePricing, includePhotos...)
    /**
     * Estimates (kind "estimate"): the contractor's record of sending it and the client's answer when
     * it was given outside the app (paper, phone, email). An e-signature on the approved revision also
     * counts as acceptance (see src/lib/invoicing/estimate-status.ts). Null for other kinds.
     */
    sentAt: timestamp("sent_at", { withTimezone: true }),
    clientResponse: text("client_response"), // accepted | declined
    clientResponseAt: timestamp("client_response_at", { withTimezone: true }),
    clientResponseMethod: text("client_response_method"), // in_person | paper | email | phone | other
    clientResponseNote: text("client_response_note"),
    clientResponseBy: uuid("client_response_by").references(() => users.id, { onDelete: "set null" }),
    clientResponseRevisionId: uuid("client_response_revision_id"),
    createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index("documents_project_idx").on(t.orgId, t.projectId),
    uniqueIndex("documents_org_number_uq").on(t.orgId, t.number),
    index("documents_org_kind_idx").on(t.orgId, t.kind),
  ],
);

export const documentRevisions = pgTable(
  "document_revisions",
  {
    id: id(),
    orgId: orgRef(),
    documentId: uuid("document_id")
      .notNull()
      .references(() => documents.id, { onDelete: "cascade" }),
    revision: integer("revision").notNull(), // 1, 2, 3...
    revisionCode: text("revision_code").notNull(), // "SOW-0007 Rev 2"
    snapshot: jsonb("snapshot").notNull(), // DocumentSnapshot — frozen content
    pdfKey: text("pdf_key"),
    pdfSha256: text("pdf_sha256"),
    snapshotSha256: text("snapshot_sha256").notNull(),
    status: text("status").notNull().default("draft"), // draft | approved | superseded
    approvedBy: uuid("approved_by").references(() => users.id, { onDelete: "set null" }),
    approvedAt: timestamp("approved_at", { withTimezone: true }),
    changeSummary: text("change_summary"),
    /** Set once a client e-signature is completed for this exact revision (locks it; edits need a new revision + signature). */
    clientSignedAt: timestamp("client_signed_at", { withTimezone: true }),
    signatureRequestId: uuid("signature_request_id"),
    /** Scope of Work revisions: internal pricing inputs + line totals of the snapshot items at revision time (not shown to clients). */
    pricingInputs: jsonb("pricing_inputs"),
    createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("document_revisions_doc_rev_uq").on(t.documentId, t.revision)],
);

export const shareLinks = pgTable(
  "share_links",
  {
    id: id(),
    orgId: orgRef(),
    revisionId: uuid("revision_id")
      .notNull()
      .references(() => documentRevisions.id, { onDelete: "cascade" }),
    tokenHash: text("token_hash").notNull(),
    allowAcknowledgment: boolean("allow_acknowledgment").notNull().default(true),
    expiresAt: timestamp("expires_at", { withTimezone: true }),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    viewCount: integer("view_count").notNull().default(0),
    lastViewedAt: timestamp("last_viewed_at", { withTimezone: true }),
    createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("share_links_token_uq").on(t.tokenHash), index("share_links_revision_idx").on(t.revisionId)],
);

export const acknowledgments = pgTable(
  "acknowledgments",
  {
    id: id(),
    orgId: orgRef(),
    revisionId: uuid("revision_id")
      .notNull()
      .references(() => documentRevisions.id, { onDelete: "cascade" }),
    shareLinkId: uuid("share_link_id").references(() => shareLinks.id, { onDelete: "set null" }),
    response: text("response").notNull(), // acknowledged | declined | questions
    signerName: text("signer_name").notNull(),
    signerEmail: text("signer_email"),
    comment: text("comment"),
    statementShown: text("statement_shown").notNull(), // exact text the customer agreed to
    snapshotSha256: text("snapshot_sha256").notNull(), // binds ack to exact content
    ip: text("ip"),
    userAgent: text("user_agent"),
    createdAt: createdAt(),
  },
  (t) => [index("acknowledgments_revision_idx").on(t.revisionId)],
);

/**
 * Client e-signature requests. One request = one signer for one exact approved revision
 * (bound by snapshotSha256). The raw token lives only in the URL; we store sha256 like share links.
 * Status: pending → signed | declined | revoked (expiry is derived from expiresAt).
 */
export const signatureRequests = pgTable(
  "signature_requests",
  {
    id: id(),
    orgId: orgRef(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    documentId: uuid("document_id")
      .notNull()
      .references(() => documents.id, { onDelete: "cascade" }),
    revisionId: uuid("revision_id")
      .notNull()
      .references(() => documentRevisions.id, { onDelete: "cascade" }),
    snapshotSha256: text("snapshot_sha256").notNull(),
    tokenHash: text("token_hash").notNull(),
    status: text("status").notNull().default("pending"), // pending | signed | declined | revoked
    signerName: text("signer_name").notNull(),
    signerEmail: text("signer_email"),
    signerPhone: text("signer_phone"),
    message: text("message"),
    expiresAt: timestamp("expires_at", { withTimezone: true }),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    viewCount: integer("view_count").notNull().default(0),
    firstViewedAt: timestamp("first_viewed_at", { withTimezone: true }),
    lastViewedAt: timestamp("last_viewed_at", { withTimezone: true }),
    linkIssuedAt: timestamp("link_issued_at", { withTimezone: true }).notNull().defaultNow(),
    // Evidence (set when signed / declined)
    signedAt: timestamp("signed_at", { withTimezone: true }),
    declinedAt: timestamp("declined_at", { withTimezone: true }),
    declineReason: text("decline_reason"),
    typedName: text("typed_name"),
    signatureKey: text("signature_key"),
    signatureSha256: text("signature_sha256"),
    consentVersion: text("consent_version"),
    consentText: text("consent_text"),
    signerIp: text("signer_ip"),
    signerUserAgent: text("signer_user_agent"),
    signerTimezone: text("signer_timezone"),
    originalPdfSha256: text("original_pdf_sha256"),
    signedPdfKey: text("signed_pdf_key"),
    signedPdfSha256: text("signed_pdf_sha256"),
    createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex("signature_requests_token_uq").on(t.tokenHash),
    index("signature_requests_doc_idx").on(t.orgId, t.documentId),
    index("signature_requests_project_idx").on(t.orgId, t.projectId),
    // At most one open or completed signature per revision.
    uniqueIndex("signature_requests_revision_active_uq").on(t.revisionId).where(sql`status in ('pending', 'signed')`),
  ],
);

/* ───────────────────────────── Invoicing ───────────────────────────── */

const externalRef = () => ({
  /** Accounting sync (e.g. "quickbooks"): provider + the provider's id for this record. Written by the QuickBooks sync. */
  externalProvider: text("external_provider"),
  externalId: text("external_id"),
  externalSyncedAt: timestamp("external_synced_at", { withTimezone: true }),
});

/**
 * Invoices. Numbered INV-0001 per org (org_counters key "invoice"). Lines/amounts are editable only
 * while draft. Status: draft → sent → partially_paid → paid, or void; "overdue" is derived from dueDate.
 * amountPaid / balanceDue are recomputed from invoice_payments (status "recorded") on every change.
 * The public client link stores sha256("invoice:" + token) like share / signing links.
 */
export const invoices = pgTable(
  "invoices",
  {
    id: id(),
    orgId: orgRef(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    customerId: uuid("customer_id").references(() => customers.id, { onDelete: "set null" }),
    number: text("number").notNull(),
    status: text("status").notNull().default("draft"), // draft | sent | partially_paid | paid | void
    billingType: text("billing_type").notNull().default("lines"), // full | deposit | progress | lines
    title: text("title"),
    issueDate: date("issue_date").notNull(),
    terms: text("terms").notNull().default("net_15"),
    dueDate: date("due_date").notNull(),
    currency: text("currency").notNull().default("USD"),
    /** Rate applied to taxable custom lines (contract-derived lines carry their share of the contract's tax). */
    taxRatePct: pct("tax_rate_pct").notNull().default("0"),
    subtotal: money("subtotal").notNull().default("0"),
    taxTotal: money("tax_total").notNull().default("0"),
    total: money("total").notNull().default("0"),
    amountPaid: money("amount_paid").notNull().default("0"),
    balanceDue: money("balance_due").notNull().default("0"),
    billTo: jsonb("bill_to"), // InvoiceParty snapshot of the customer at creation (editable while draft)
    notes: text("notes"),
    /** How the invoice was derived: contract source, contract total, already invoiced, percent / amount. */
    basis: jsonb("basis"),
    /** Set when someone confirmed billing beyond the contract value (with the amount over). */
    overContractAmount: money("over_contract_amount"),
    overContractConfirmedAt: timestamp("over_contract_confirmed_at", { withTimezone: true }),
    overContractConfirmedBy: uuid("over_contract_confirmed_by").references(() => users.id, { onDelete: "set null" }),
    sentAt: timestamp("sent_at", { withTimezone: true }),
    paidAt: timestamp("paid_at", { withTimezone: true }),
    voidedAt: timestamp("voided_at", { withTimezone: true }),
    voidedBy: uuid("voided_by").references(() => users.id, { onDelete: "set null" }),
    voidReason: text("void_reason"),
    publicTokenHash: text("public_token_hash"),
    publicLinkCreatedAt: timestamp("public_link_created_at", { withTimezone: true }),
    publicLinkRevokedAt: timestamp("public_link_revoked_at", { withTimezone: true }),
    viewCount: integer("view_count").notNull().default(0),
    lastViewedAt: timestamp("last_viewed_at", { withTimezone: true }),
    /** Last Stripe Checkout Session started from the public page (online payments). */
    lastCheckoutSessionId: text("last_checkout_session_id"),
    ...externalRef(),
    /** QuickBooks-style optimistic-concurrency token of the external record. */
    externalSyncToken: text("external_sync_token"),
    /** sha256 of the last payload pushed to the accounting system (skip no-op updates). */
    externalSyncHash: text("external_sync_hash"),
    createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex("invoices_org_number_uq").on(t.orgId, t.number),
    uniqueIndex("invoices_token_uq").on(t.publicTokenHash),
    uniqueIndex("invoices_external_uq").on(t.orgId, t.externalProvider, t.externalId).where(sql`external_id is not null`),
    index("invoices_org_status_idx").on(t.orgId, t.status, t.dueDate),
    index("invoices_project_idx").on(t.orgId, t.projectId),
    index("invoices_org_issue_idx").on(t.orgId, t.issueDate),
  ],
);

/**
 * Invoice lines. amount = round2(quantity × unitPrice) (may be negative: "less previously invoiced").
 * taxAmount is the line's tax: a contract-derived line carries its exact share of the contract's tax;
 * a custom taxable line gets round2(amount × invoice.taxRatePct). sourceType/sourceId record what the
 * line bills (contract, baseline_item, change_order, estimate_line, previous) for double-billing checks.
 */
export const invoiceLines = pgTable(
  "invoice_lines",
  {
    id: id(),
    orgId: orgRef(),
    invoiceId: uuid("invoice_id")
      .notNull()
      .references(() => invoices.id, { onDelete: "cascade" }),
    sortOrder: integer("sort_order").notNull().default(0),
    kind: text("kind").notNull().default("custom"), // contract | change_order | item | deposit | progress | previous | custom
    description: text("description").notNull(),
    detail: text("detail"),
    quantity: qty("quantity").notNull().default("1"),
    unit: text("unit"),
    unitPrice: money("unit_price").notNull().default("0"),
    amount: money("amount").notNull().default("0"),
    taxable: boolean("taxable").notNull().default(false),
    taxAmount: money("tax_amount").notNull().default("0"),
    sourceType: text("source_type"),
    sourceId: text("source_id"),
    /** Accounting sync line id (e.g. QuickBooks Line.Id). */
    externalLineId: text("external_line_id"),
    createdAt: createdAt(),
  },
  (t) => [index("invoice_lines_invoice_idx").on(t.invoiceId, t.sortOrder), index("invoice_lines_source_idx").on(t.orgId, t.sourceType, t.sourceId)],
);

/**
 * Payments against an invoice. Manual (cash, check, ACH/bank, card, other) or online (Stripe Checkout
 * on the contractor's connected account). Removal is soft (status "removed" + who/why) so the audit
 * trail stays complete; only "recorded" payments count toward amountPaid.
 */
export const invoicePayments = pgTable(
  "invoice_payments",
  {
    id: id(),
    orgId: orgRef(),
    invoiceId: uuid("invoice_id")
      .notNull()
      .references(() => invoices.id, { onDelete: "cascade" }),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    amount: money("amount").notNull(),
    method: text("method").notNull(), // cash | check | ach | card | other | stripe
    receivedOn: date("received_on").notNull(),
    reference: text("reference"), // check number, transfer reference…
    note: text("note"),
    source: text("source").notNull().default("manual"), // manual | stripe
    status: text("status").notNull().default("recorded"), // recorded | removed
    removedAt: timestamp("removed_at", { withTimezone: true }),
    removedBy: uuid("removed_by").references(() => users.id, { onDelete: "set null" }),
    removeReason: text("remove_reason"),
    stripeCheckoutSessionId: text("stripe_checkout_session_id"),
    stripePaymentIntentId: text("stripe_payment_intent_id"),
    stripeEventId: text("stripe_event_id"),
    ...externalRef(),
    createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: createdAt(),
  },
  (t) => [
    index("invoice_payments_invoice_idx").on(t.invoiceId, t.createdAt),
    index("invoice_payments_org_received_idx").on(t.orgId, t.receivedOn),
    uniqueIndex("invoice_payments_checkout_uq").on(t.stripeCheckoutSessionId),
    uniqueIndex("invoice_payments_external_uq").on(t.orgId, t.externalProvider, t.externalId).where(sql`external_id is not null`),
  ],
);

/** Stripe Connect webhook events already applied (idempotency for /api/payments/webhook). */
export const paymentEvents = pgTable(
  "payment_events",
  {
    id: text("id").primaryKey(), // Stripe event id (evt_…)
    type: text("type").notNull(),
    account: text("account"), // connected account id (acct_…)
    orgId: uuid("org_id").references(() => organizations.id, { onDelete: "set null" }),
    invoiceId: uuid("invoice_id").references(() => invoices.id, { onDelete: "set null" }),
    outcome: text("outcome").notNull().default("applied"), // applied | ignored
    stripeCreatedAt: timestamp("stripe_created_at", { withTimezone: true }),
    processedAt: timestamp("processed_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("payment_events_org_idx").on(t.orgId, t.processedAt)],
);

/* ───────────────────────────── Scheduling ───────────────────────────── */

/**
 * Calendar events: site visits, work days, inspections, estimate appointments, meetings
 * (src/server/services/schedule.ts). Instants are UTC; days are computed in the org's time zone.
 * All-day events span local midnight → local midnight (end exclusive). `sequence` increments on
 * every time / status change (iCalendar SEQUENCE, so subscribed calendars replace the old copy).
 * Reminders: `reminderAt` = start − reminderMinutes; `reminderSentAt` is set in the same
 * transaction as the reminder notifications (never sent twice); a reschedule clears it.
 * `seriesId` groups events created together by "repeat on the next N workdays".
 */
export const scheduleEvents = pgTable(
  "schedule_events",
  {
    id: id(),
    orgId: orgRef(),
    projectId: uuid("project_id").references(() => projects.id, { onDelete: "cascade" }),
    type: text("type").notNull().default("site_visit"), // EventType
    title: text("title").notNull(),
    notes: text("notes"),
    startsAt: timestamp("starts_at", { withTimezone: true }).notNull(),
    endsAt: timestamp("ends_at", { withTimezone: true }).notNull(),
    allDay: boolean("all_day").notNull().default(false),
    location: text("location"),
    status: text("status").notNull().default("scheduled"), // scheduled | completed | cancelled
    reminderMinutes: integer("reminder_minutes"),
    reminderAt: timestamp("reminder_at", { withTimezone: true }),
    reminderSentAt: timestamp("reminder_sent_at", { withTimezone: true }),
    sequence: integer("sequence").notNull().default(0),
    seriesId: uuid("series_id"),
    completedAt: timestamp("completed_at", { withTimezone: true }),
    completedBy: uuid("completed_by").references(() => users.id, { onDelete: "set null" }),
    cancelledAt: timestamp("cancelled_at", { withTimezone: true }),
    createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index("schedule_events_org_time_idx").on(t.orgId, t.startsAt),
    index("schedule_events_project_idx").on(t.orgId, t.projectId, t.startsAt),
    index("schedule_events_reminder_idx").on(t.reminderAt).where(sql`reminder_sent_at is null and status = 'scheduled'`),
  ],
);

/** Crew on an event (event × user). Tenant-scoped; visibility follows the event. */
export const scheduleEventAssignees = pgTable(
  "schedule_event_assignees",
  {
    id: id(),
    orgId: orgRef(),
    eventId: uuid("event_id")
      .notNull()
      .references(() => scheduleEvents.id, { onDelete: "cascade" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("schedule_event_assignees_uq").on(t.eventId, t.userId), index("schedule_event_assignees_user_idx").on(t.orgId, t.userId)],
);

/**
 * Per-user mapping of an event to a copy in an external calendar (Google Calendar push sync,
 * src/server/integrations/google). One row per (event, user, provider) so each crew member's own
 * calendar can hold the event; etag is sent as If-Match on updates.
 */
export const scheduleEventSync = pgTable(
  "schedule_event_sync",
  {
    id: id(),
    orgId: orgRef(),
    eventId: uuid("event_id")
      .notNull()
      .references(() => scheduleEvents.id, { onDelete: "cascade" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    externalProvider: text("external_provider").notNull(), // google | microsoft
    externalCalendarId: text("external_calendar_id"),
    externalId: text("external_id").notNull(),
    externalEtag: text("external_etag"),
    externalSyncedAt: timestamp("external_synced_at", { withTimezone: true }),
    /** The event's `sequence` last pushed (detects local changes not yet synced). */
    syncedSequence: integer("synced_sequence"),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex("schedule_event_sync_uq").on(t.eventId, t.userId, t.externalProvider),
    uniqueIndex("schedule_event_sync_external_uq").on(t.userId, t.externalProvider, t.externalId),
  ],
);

/**
 * Private iCalendar subscription feeds (/api/calendar/<token>.ics). The raw token is shown once;
 * only sha256("calendar:"+token) is stored. One active feed per user per org (regenerate revokes
 * the previous one). scope: "mine" (events I'm assigned to) | "all" (every event I can see; office roles).
 */
export const calendarFeeds = pgTable(
  "calendar_feeds",
  {
    id: id(),
    orgId: orgRef(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    tokenHash: text("token_hash").notNull(),
    scope: text("scope").notNull().default("mine"),
    lastAccessedAt: timestamp("last_accessed_at", { withTimezone: true }),
    accessCount: integer("access_count").notNull().default(0),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("calendar_feeds_token_uq").on(t.tokenHash), uniqueIndex("calendar_feeds_active_uq").on(t.orgId, t.userId).where(sql`revoked_at is null`)],
);

/**
 * In-app notifications (src/server/services/notifications.ts). The row IS the in-app delivery;
 * other channels (push, later) are plugged into notify(). `dedupeKey` makes a notification
 * idempotent per user (e.g. one reminder per event start time).
 */
export const notifications = pgTable(
  "notifications",
  {
    id: id(),
    orgId: orgRef(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    kind: text("kind").notNull(), // schedule.assigned | schedule.unassigned | schedule.changed | schedule.cancelled | schedule.reminder | …
    title: text("title").notNull(),
    body: text("body"),
    link: text("link"), // in-app path (/app/…)
    entityType: text("entity_type"),
    entityId: text("entity_id"),
    dedupeKey: text("dedupe_key"),
    actorId: uuid("actor_id").references(() => users.id, { onDelete: "set null" }),
    readAt: timestamp("read_at", { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [
    index("notifications_user_idx").on(t.userId, t.orgId, t.createdAt),
    index("notifications_unread_idx").on(t.userId, t.orgId).where(sql`read_at is null`),
    uniqueIndex("notifications_dedupe_uq").on(t.userId, t.dedupeKey).where(sql`dedupe_key is not null`),
  ],
);

/**
 * Push devices (src/server/services/push.ts): one row per device token / Web Push subscription,
 * owned by the (org, user) that was signed in when it registered. `token` is the FCM registration
 * token (android), the APNs device token in hex (ios) or the Web Push endpoint URL (web; its
 * p256dh/auth keys in `webKeys`). A token is globally unique: registering it again (another user
 * signs in on the same phone) moves it to the new owner. `disabledAt` is set when the user turns
 * push off on that device, signs out, or the provider reports the token invalid (never re-used
 * until the device registers again).
 */
export const pushDevices = pgTable(
  "push_devices",
  {
    id: id(),
    orgId: orgRef(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    platform: text("platform").notNull(), // ios | android | web
    token: text("token").notNull(),
    webKeys: jsonb("web_keys").$type<{ p256dh: string; auth: string } | null>(),
    /** Native app version (e.g. "1.0.0 (12)") or null for the browser. */
    appVersion: text("app_version"),
    /** Short human label: "iPhone", "Android", "Chrome on Mac"… */
    label: text("label"),
    lastSeenAt: timestamp("last_seen_at", { withTimezone: true }).notNull().defaultNow(),
    lastSuccessAt: timestamp("last_success_at", { withTimezone: true }),
    failureCount: integer("failure_count").notNull().default(0),
    lastError: text("last_error"),
    disabledAt: timestamp("disabled_at", { withTimezone: true }),
    disabledReason: text("disabled_reason"), // user | signed_out | invalid_token | rotated | removed (left the team)
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex("push_devices_token_uq").on(t.platform, t.token),
    index("push_devices_user_idx").on(t.orgId, t.userId).where(sql`disabled_at is null`),
  ],
);

/**
 * Per-person notification preferences in one org: `prefs` maps a category
 * (src/lib/notifications/categories.ts) to { inApp, push }. Missing categories use the defaults.
 */
export const notificationPreferences = pgTable(
  "notification_preferences",
  {
    id: id(),
    orgId: orgRef(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    prefs: jsonb("prefs").$type<Record<string, { inApp?: boolean; push?: boolean }>>().notNull().default({}),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex("notification_preferences_uq").on(t.orgId, t.userId)],
);

/* ───────────────────────────── Platform ───────────────────────────── */

export const auditEvents = pgTable(
  "audit_events",
  {
    id: id(),
    orgId: uuid("org_id").references(() => organizations.id, { onDelete: "cascade" }),
    userId: uuid("user_id").references(() => users.id, { onDelete: "set null" }),
    projectId: uuid("project_id"), // denormalized for project activity feeds (no FK: survives deletes)
    action: text("action").notNull(), // e.g. "scope_item.update"
    entityType: text("entity_type"),
    entityId: text("entity_id"),
    metadata: jsonb("metadata"),
    ip: text("ip"),
    createdAt: createdAt(),
  },
  (t) => [index("audit_events_org_idx").on(t.orgId, t.createdAt), index("audit_events_project_idx").on(t.projectId, t.createdAt)],
);

export const aiUsage = pgTable(
  "ai_usage",
  {
    id: id(),
    orgId: orgRef(),
    userId: uuid("user_id").references(() => users.id, { onDelete: "set null" }),
    provider: text("provider").notNull(),
    operation: text("operation").notNull(), // transcribe | extract | describe_photo
    units: numeric("units", { precision: 14, scale: 4 }).notNull().default("0"), // seconds / tokens / images
    costMicros: bigint("cost_micros", { mode: "number" }).notNull().default(0), // estimated micro-USD
    status: text("status").notNull().default("ok"), // ok | blocked | failed | reserved (paid call in flight)
    createdAt: createdAt(),
  },
  (t) => [index("ai_usage_org_month_idx").on(t.orgId, t.createdAt)],
);

/**
 * One "Draft scope" run (project or walkthrough). Executed by the Postgres job queue ("ai.draft");
 * progress is polled by the scope screen. Paid usage itself is recorded in ai_usage by metered().
 */
export const aiDraftRuns = pgTable(
  "ai_draft_runs",
  {
    id: id(),
    orgId: orgRef(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    walkthroughId: uuid("walkthrough_id").references(() => walkthroughs.id, { onDelete: "set null" }),
    status: text("status").notNull().default("queued"), // queued | running | done | failed
    requestedMode: text("requested_mode").notNull().default("rules"), // rules | ai (what the UI promised at start)
    engine: text("engine"), // what actually ran: "rules@1" | "anthropic:<model>" | mixed "anthropic:<model>+rules@1"
    fallbackReason: text("fallback_reason"),
    includePhotos: boolean("include_photos").notNull().default(false),
    estimateMicros: bigint("estimate_micros", { mode: "number" }).notNull().default(0),
    costMicros: bigint("cost_micros", { mode: "number" }).notNull().default(0),
    progress: jsonb("progress"), // { step, total, label }
    summary: jsonb("summary"), // { sources, items, highConfidence, fieldChecks, dropped, kept, replaced }
    error: text("error"),
    createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
    startedAt: timestamp("started_at", { withTimezone: true }),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [
    index("ai_draft_runs_project_idx").on(t.orgId, t.projectId, t.createdAt),
    // At most one queued/running run per project: a double tap can't start two paid runs.
    uniqueIndex("ai_draft_runs_active_uq").on(t.projectId).where(sql`status in ('queued', 'running')`),
  ],
);

export const orgCounters = pgTable(
  "org_counters",
  {
    orgId: orgRef(),
    key: text("key").notNull(),
    value: integer("value").notNull().default(0),
  },
  (t) => [primaryKey({ columns: [t.orgId, t.key] })],
);

export const jobs = pgTable(
  "jobs",
  {
    id: id(),
    orgId: uuid("org_id").references(() => organizations.id, { onDelete: "cascade" }),
    type: text("type").notNull(),
    payload: jsonb("payload").notNull(),
    status: text("status").notNull().default("queued"), // queued | running | done | failed
    runAt: timestamp("run_at", { withTimezone: true }).notNull().defaultNow(),
    attempts: integer("attempts").notNull().default(0),
    maxAttempts: integer("max_attempts").notNull().default(3),
    lockedAt: timestamp("locked_at", { withTimezone: true }),
    lastError: text("last_error"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index("jobs_ready_idx").on(t.status, t.runAt)],
);

/* ───────────────────────────── Integrations ───────────────────────────── */

/**
 * Connections to outside services (src/server/integrations). QuickBooks Online is org-level
 * (user_id null, one per org); Google Calendar is per person (one per org × user). OAuth tokens are
 * stored ONLY encrypted (AES-256-GCM, src/server/integrations/crypto.ts; `key_id` names the key that
 * encrypted them). Disconnecting revokes the tokens at the provider and clears them here; the row
 * stays (status "disconnected") so history and mappings survive a reconnect.
 * status: connected | needs_reauth (refresh token rejected) | disconnected.
 */
export const integrationConnections = pgTable(
  "integration_connections",
  {
    id: id(),
    orgId: orgRef(),
    provider: text("provider").notNull(), // quickbooks | google_calendar
    userId: uuid("user_id").references(() => users.id, { onDelete: "cascade" }),
    status: text("status").notNull().default("connected"),
    /** QuickBooks realmId (company id) / Google account subject. */
    externalAccountId: text("external_account_id"),
    /** QuickBooks company name / Google account email (shown as "Connected as …"). */
    externalAccountName: text("external_account_name"),
    /** sandbox | production (QuickBooks); null for Google. */
    environment: text("environment"),
    scopes: text("scopes"),
    accessTokenEnc: text("access_token_enc"),
    refreshTokenEnc: text("refresh_token_enc"),
    accessTokenExpiresAt: timestamp("access_token_expires_at", { withTimezone: true }),
    refreshTokenExpiresAt: timestamp("refresh_token_expires_at", { withTimezone: true }),
    tokenRefreshedAt: timestamp("token_refreshed_at", { withTimezone: true }),
    keyId: text("key_id"),
    /** Provider settings: QuickBooks { itemId, itemName, incomeAccountName, taxMode, country, autoSync }, Google { calendarId, calendarName, timeZone }. */
    settings: jsonb("settings").notNull().default({}),
    connectedBy: uuid("connected_by").references(() => users.id, { onDelete: "set null" }),
    connectedAt: timestamp("connected_at", { withTimezone: true }),
    disconnectedAt: timestamp("disconnected_at", { withTimezone: true }),
    lastSyncAt: timestamp("last_sync_at", { withTimezone: true }),
    lastErrorAt: timestamp("last_error_at", { withTimezone: true }),
    lastError: text("last_error"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex("integration_connections_org_uq").on(t.orgId, t.provider).where(sql`user_id is null`),
    uniqueIndex("integration_connections_user_uq").on(t.orgId, t.provider, t.userId).where(sql`user_id is not null`),
    index("integration_connections_provider_idx").on(t.provider, t.status),
  ],
);

/**
 * One row per sync attempt of one record (shown on the Integrations screen and the invoice badge).
 * direction is always "push" today (Paporwerk → provider). status: pending | success | warning |
 * retrying | failed | skipped. entity_type: customer | invoice | payment | event | calendar | connection.
 */
export const integrationSyncLog = pgTable(
  "integration_sync_log",
  {
    id: id(),
    orgId: orgRef(),
    connectionId: uuid("connection_id").references(() => integrationConnections.id, { onDelete: "set null" }),
    provider: text("provider").notNull(),
    userId: uuid("user_id").references(() => users.id, { onDelete: "set null" }),
    entityType: text("entity_type").notNull(),
    entityId: text("entity_id"),
    /** Human label at the time (e.g. "INV-0007", event title). */
    entityLabel: text("entity_label"),
    direction: text("direction").notNull().default("push"),
    action: text("action"), // create | update | void | delete | match | backfill | refresh
    status: text("status").notNull().default("pending"),
    attempt: integer("attempt").notNull().default(1),
    error: text("error"),
    externalId: text("external_id"),
    startedAt: timestamp("started_at", { withTimezone: true }).notNull().defaultNow(),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
    nextAttemptAt: timestamp("next_attempt_at", { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [index("integration_sync_log_org_idx").on(t.orgId, t.provider, t.createdAt), index("integration_sync_log_entity_idx").on(t.orgId, t.entityType, t.entityId, t.createdAt)],
);

/** Fixed-window rate-limit counters (shared across instances, survive restarts). */
export const rateLimits = pgTable("rate_limits", {
  key: text("key").primaryKey(),
  count: integer("count").notNull().default(0),
  resetAt: timestamp("reset_at", { withTimezone: true }).notNull(),
});

/** Stripe webhook events already applied (idempotency). Stored in the same transaction as their effects. */
export const billingEvents = pgTable(
  "billing_events",
  {
    id: text("id").primaryKey(), // Stripe event id (evt_…)
    type: text("type").notNull(),
    orgId: uuid("org_id").references(() => organizations.id, { onDelete: "set null" }),
    /** applied | ignored (no matching org / not relevant) */
    outcome: text("outcome").notNull().default("applied"),
    stripeCreatedAt: timestamp("stripe_created_at", { withTimezone: true }),
    processedAt: timestamp("processed_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("billing_events_org_idx").on(t.orgId, t.processedAt)],
);
