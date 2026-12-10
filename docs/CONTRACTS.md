# Shared contract changelog

## 1.11.1 — 2026-12-10 (review fixes: team offboarding, payments, money totals)
- No migration. `push_devices.disabled_reason` gains the value `removed`; `annotations.created_by` now means "saved the markup last" (updated on every save).
- Team removal (`removeMember`) also deletes the person's `schedule_event_assignees` and `schedule_event_sync` rows in that org, revokes their `calendar_feeds`, disables their `push_devices`, and offboards Google Calendar: new `gcal.sync` payload `{ kind: "offboard", orgId, userId, removedAt, deletes[] }` deletes their synced copies, then revokes + clears the connection (cleared at once when sync is off). Google sync only pushes to connections whose owner is still a member (`userConnections` joins `memberships`). Audit `team.remove` metadata adds counts.
- Payments: `createInvoiceCheckout` requires the INVOICE's currency to be a 2-decimal one; `InvoiceDocument.payOnline` likewise. Checkout sessions carry `expires_at` (60–70 min) and a 10-minute reuse window in the idempotency key; `expireInvoiceCheckout(orgId, invoiceId)` expires `last_checkout_session_id` on manual payment, reopen, draft edits (header / lines), void and when a new session replaces it.
- Webhook (`HANDLED_PAYMENT_EVENTS`) adds `charge.refunded` (cumulative; payment soft-removed with reason, partial refund → replacement payment for the net), `charge.dispute.created` (payment removed, reason `Disputed in Stripe (<dp id>)…`), `charge.dispute.closed` (won / warning_closed restores; lost keeps removed). Audits `invoice.payment_refund`, `invoice.payment_dispute`, `invoice.payment_dispute_won|lost`; notification kinds `invoice.refund`, `invoice.dispute`, `invoice.payment_review`, `invoice.overpaid` (payments category).
- An online payment on a draft or void invoice is now recorded (note "Needs review…", `needsManualReview`) without changing the status; `applyPayments` never moves a draft out of draft.
- `recordPayment(ctx, id, input, { confirmOverContract })` runs the over-contract guard when the payment sends a draft (throws `OverContractError`); `recordPaymentAction` is confirmable.
- `InvoiceDocument.voidReason` removed (internal note; the client page / PDF say only "This invoice was voided").
- `InvoiceSummary.otherCurrencyCount`, `MoneyReport.otherCurrencies`: sums only include invoices in the organization's currency.

## 1.11.0 — 2026-12-10 (store readiness: account deletion + purchase-free app plan page)
- Migration `0019_account_deletion` (additive): `user_identities.revoke_token_enc` (nullable; Sign in with Apple refresh token, AES-256-GCM via `integrations/crypto` with AAD `identity:<provider>:<subject>`, kept only to revoke Apple access on account deletion; re-encrypted by `npm run integrations:rotate-key`). `exchangeCode` now returns `OAuthProfile.refreshToken` (Apple only); `rememberRevokeToken()` stores it after sign-in / connect; `revokeAppleToken()` (POST `https://appleid.apple.com/auth/revoke`, best effort).
- Pure rules `src/lib/account-deletion.ts`: `orgDeletionOutcome` (only member → `delete_company`; not owner or another owner exists → `leave`; only owner with other members → `blocked`), `isDeleteConfirmation` ("DELETE"), `companyNameMatches`, `DELETE_RECENT_AUTH_MS` (15 min), `DELETION_REMOVES` / `DELETION_KEEPS` (copy shared by the app, `/account-deletion` and the privacy page).
- Service `src/server/services/account-deletion.ts` (user-level, not org-scoped): `deletionPlan(userId)`, `deletionOverview`, `verifyReauth` (password, or a session created ≤ 15 min ago for accounts without a password), `transferOwnership` (caller must be an owner of that org; target becomes owner, caller admin; audit `team.ownership_transfer`; any plan), `deleteMyAccount` (confirm + re-auth → blocked companies must be transferred or explicitly deleted by typing their name → cancel Stripe subscriptions of deleted companies → revoke integrations + Apple tokens → one transaction: re-check plan under locks, scrub the person's email from audit metadata + accepted invitations and null their audit IPs in companies they leave, delete companies (cascade), delete user (cascade: sessions on every device, identities, push devices, calendar feeds, preferences, memberships, notifications), queue `storage.purge_org`, audit `account.delete` (org/user null, no name/email) and `team.member_account_deleted` per company left). Job `storage.purge_org` (`purgeOrgStorage`): batches of 200 × 10 per run, requeues itself, idempotent, refuses while the org row exists.
- Storage driver: `list(prefix, limit)`, `deleteMany(keys)`, optional `removeEmptyPrefix(prefix)` (local + S3 ListObjectsV2 / DeleteObjects); `orgPrefix(orgId)`.
- Billing: `cancelSubscriptionForDeletion(orgId)` → `none` | `canceled` | `already_canceled` | `billing_off` (logged for manual review); Stripe errors abort the deletion. Integrations: `revokeConnectionsForDeletion({ userId, deleteOrgIds })`.
- Store policy `src/lib/store-policy.ts`: `shellPlatformFromUserAgent`, `PURCHASE_RESTRICTED_PLATFORMS` (ios, android), `purchaseUiAllowed`, `STORE_BLOCKED_PATHS` (`/pricing`, `/about`), `storeClassScript()` (pre-paint `<html>` classes `native-shell`, `native-<platform>`, `store-restricted`). Server: `requestShellPlatform()`, `purchaseUiAllowedForRequest()` (`src/server/native/request.ts`). Components `WebPurchaseOnly` / `WebOnly` (`src/components/shell/store-gate.tsx`, CSS in globals.css), `PlanFeatureCard` (`src/components/billing/plan-feature-card.tsx`, now used by the change-order, invoicing and reports upgrade cards). `src/proxy.ts` redirects `/pricing` and `/about` to `/welcome` for the app user agent. Plan page renders no prices / checkout / portal / "Compare plans" in the apps; `startCheckoutAction` / `openBillingPortalAction` refuse there. QuickBooks / Google Calendar / Stripe Connect connect buttons are replaced in the apps by "connect in a web browser".
- Routes: `/app/more/account/delete` (actions `transferOwnershipAction`, `deleteAccountAction`), public `/account-deletion` (`?deleted=1|company`; in the sitemap), privacy policy section `#deletion`.
- Project-limit error text no longer says "or upgrade".

## 1.10.0 — 2026-12-10 (business reports)
- Migration `0018_reports` (additive, indexes only): `documents_org_kind_idx` (org_id, kind), `share_links_revision_idx` (revision_id), `change_orders_org_status_idx` (org_id, status), `invoices_org_issue_idx` (org_id, issue_date), `invoice_payments_org_received_idx` (org_id, received_on), `photos_org_captured_idx` (org_id, captured_at), `recordings_org_recorded_idx` (org_id, recorded_at), `transcripts_org_created_idx` (org_id, created_at), `measurements_org_created_idx` (org_id, created_at). Checked with EXPLAIN on an org with 1,500 projects / 6,000 documents / 16,000 photos / 3,000 invoices (whole report ≈ 250 ms).
- Permission `reports.view` (owner, admin, estimator, viewer; never field techs). Sales and change-order sections also need `pricing.view`; the money section `pricing.view` + `invoices.view`.
- Plan feature `reports` (Pro and Business). Free/Solo see an upgrade card; the service throws `limit`.
- Pure modules: `src/lib/reports/range.ts` (presets this month / last month / this quarter / YTD / last 12 months / custom, previous equivalent period, week-or-month buckets, all as org-local day keys), `src/lib/reports/metrics.ts` (proposal status via `deriveEstimateStatus`, win rates, job value, CO net, AR aging, deltas; decimal only), `src/lib/reports/query.ts`.
- Service `src/server/services/reports.ts`: `reportScope`, `salesReport`, `changeOrderReport`, `moneyReport`, `crewReport`, `getReports`, `reportCsv` (audited `report.export`; reuses `exports.csvCell`/`toCsv`).
- Routes: `/app/reports`; API `GET /api/reports/[section]` (section `sales` | `change-orders` | `money` | `crew`, same query params as the page: `preset`, `from`, `to`, `member`, `type`).
- Design tokens `--chart-1`, `--chart-2`, `--chart-grid` (light + dark, validated for colour-blind separation and 3:1 contrast).
- Entry points: More → Records → Business reports, desktop sidebar, Home row (office roles).

## 1.9.0 — 2026-12-10 (integrations: QuickBooks Online + Google Calendar)
- Migration `0017_integrations` (additive):
  - New table `integration_connections`: org; provider `quickbooks` | `google_calendar`; `user_id` null for org-wide QuickBooks, set for per-user Google; status connected | needs_reauth | disconnected; external account id/name; environment; scopes; AES-256-GCM `access_token_enc` / `refresh_token_enc` with expiries and `key_id`; `settings` jsonb; connected/disconnected/last sync/last error. Partial unique indexes: one per org+provider (org-wide), one per org+provider+user (per user).
  - New table `integration_sync_log`: entity type/id/label, action, status pending | retrying | success | warning | failed | skipped, attempt, error, external id, next attempt.
  - `invoices.external_sync_hash` (content hash of the last pushed invoice, or `void`).
  - The existing `external_*` columns on customers/invoices/invoice_lines/invoice_payments and `schedule_event_sync` are now written.
- Permissions:
  - `integrations.view` (all roles); the QuickBooks card also needs `invoices.view`.
  - `integrations.manage` (owner/admin): connect, disconnect, settings, Sync now.
  - `integrations.sync` (owner/admin/estimator): retry one invoice.
  - `integrations.calendar` (all roles): connect your own Google Calendar.
- Plan feature `accountingSync` (Pro and Business).
- Modules `src/server/integrations/`:
  - `config`, `crypto`, `oauth-state`, `errors`, `http`, `connections`, `hooks`, `oauth-handlers`.
  - `quickbooks/{mapping,client,sync}`, `google/{mapping,client,sync}`.
  - Service `services/integrations.ts`.
  - OAuth state is HMAC-signed, expires in 10 minutes, is bound to the session (plus an httpOnly nonce cookie) and is single-use. Google also uses PKCE.
- Hooks: `markInvoiceSent`, `voidInvoice`, `recordPayment`, `removePayment`, Stripe `processPaymentEvent` and schedule create/update/status/delete enqueue syncs (never throw).
- Jobs `qbo.sync` and `gcal.sync` (lazy handlers, own retry/backoff, at most 6 attempts).
- Notification kinds `integration.reauth` and `integration.sync_failed` (category system).
- Routes:
  - `/app/more/integrations`.
  - API `GET /api/integrations/[provider]/start` and `GET /api/integrations/[provider]/callback`, where provider is `quickbooks` | `google-calendar`.
  - The invoice page shows a QuickBooks sync card.
- Env: `INTEGRATIONS_ENCRYPTION_KEY`, `INTEGRATIONS_ENCRYPTION_KEY_PREVIOUS`, `QUICKBOOKS_ENABLED`, `QBO_CLIENT_ID`, `QBO_CLIENT_SECRET`, `QBO_ENVIRONMENT` (sandbox), `QBO_MINOR_VERSION` (75), `INTEGRATIONS_LIVE_APPROVED`, `GOOGLE_CALENDAR_ENABLED`; test-only `QBO_OAUTH_BASE`, `QBO_API_BASE`, `GOOGLE_OAUTH_BASE`, `GOOGLE_CALENDAR_API_BASE`, `INTEGRATIONS_ALLOW_ENDPOINT_OVERRIDE`.
- Script `integrations:rotate-key`. Setup doc: `docs/INTEGRATIONS_SETUP.md`.

## 1.8.0 — 2026-12-10 (native app shell + push notifications)
- Migration `0016_native_push` (additive): new tables `push_devices` (org, user, platform ios|android|web, token — FCM token / APNs hex token / Web Push endpoint, unique `(platform, token)`; `web_keys` {p256dh, auth}; app_version, label, last_seen/last_success, failure_count, last_error, `disabled_at` + `disabled_reason` user|signed_out|invalid_token|rotated) and `notification_preferences` (org × user, `prefs` jsonb `{category: {inApp, push}}`).
- Notification categories (`src/lib/notifications/categories.ts`): schedule, signatures, payments, team (+ non-configurable `system`). `notify()` now honours preferences (both channels off → no row; in-app off → row stored read), enqueues `notifications.deliver` inside the caller's transaction (`enqueue(..., {tx, maxAttempts})`) and kicks the queue with `after()` (`kickJobs()`); `NotificationChannel.enabled?()`; helpers `preferencesFor`, `membersWith(orgId, permission)`. New kinds: `signature.signed|declined|change_order_signed|change_order_declined`, `invoice.payment|payment_online|paid`, `team.joined`, `system.test`.
- Jobs: `enqueueMany`, lazy handler loading for `notifications.deliver` / `push.send` in any process.
- Push: `src/server/push/{config,crypto,providers}.ts` (FCM HTTP v1 with RS256 OAuth assertion, APNs token auth ES256 over HTTP/2, Web Push RFC 8291 aes128gcm + VAPID; swappable transport) and `services/push.ts` (`registerPushDevice`, `unregisterPushDevice`, `listMyPushDevices`, `isMyDeviceActive`, `get/saveNotificationPreferences`, `preferencesOverview`, `sendTestNotification`, channel `push` + job `push.send`, 5 attempts, invalid tokens disabled).
- Routes: `/app/more/notifications` (preferences, this device, devices, admin push setup); API `GET /api/push/status`, `GET|POST|DELETE /api/push/devices`, `POST /api/push/devices/lookup`, `POST /api/push/test`; `/.well-known/assetlinks.json` and `/.well-known/apple-app-site-association` (404 until configured).
- Native: `capacitor.config.ts`, `ios/`, `android/`, `native/shell` → `native/www`; `src/lib/native.ts` (`isNativeShell`, `nativePlatform`, UA mark `PaporwerkScopeApp/`), `src/server/native/request.ts` (`isNativeRequest`, `signInProviders` hides Google in the app), `NativeBridge` in the root layout. Service worker handles `push`, `notificationclick`, `pushsubscriptionchange`.
- Env: `PUSH_ENABLED`, `FCM_SERVICE_ACCOUNT_JSON`, `APNS_KEY_ID`, `APNS_TEAM_ID`, `APNS_PRIVATE_KEY`, `APNS_BUNDLE_ID`, `APNS_PRODUCTION`, `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT`, `APP_LINKS_ANDROID_PACKAGE`, `APP_LINKS_ANDROID_SHA256`, `APP_LINKS_IOS_APP_IDS`, `CAP_SERVER_URL` (build time). Scripts `push:vapid`, `native:assets`, `native:sync`, `native:open:ios|android`.

## 1.7.0 — 2026-12-10 (photo markup)
- Migration `0015_photo_markup` (additive): `measurements` + `photo_id` (nullable FK → photos, `on delete set null`, index `measurements_photo_idx`) — the photo a dimension line was saved from. Measurement `source` may now be `photo` (raw typed text such as `12' 4 1/2"` kept in `raw_text`).
- `AnnotationShape` (`src/lib/contracts/annotation.ts`) union extended, backward compatible (v1 arrow/circle/rect/text unchanged): `dimension` (x1..y2, colour, width, `label` ≤ 32, optional `value: DimensionValue` = `{mode:"ftin", ft, in, frac?}` | `{mode:"decimal", value, unit: ft|in|m|cm|mm}` as decimal strings, optional `measurementId`), `pen` / `highlight` (`points: [x,y][]`, 2..300 per stroke, ≤ 6000 per photo), `pin` (x, y, colour, size, optional `note` ≤ 200; numbered by order, ≤ 99). Palette + `#FFE14D` (yellow). `MarkupLegend` type.
- `src/components/photos/annotation-geometry.ts` (isomorphic): schema, `readStoredShapes`, `shapesToSvg`/`shapesToSvgBody` (Geist Bold text, label pills, pins), `dimensionLayout`, `finalizeStroke`/`simplifyPoints`, `markupLegend`/`legendLines`/`pinNumbers`, editing helpers (`hitShape`, `moveShape`, `dragHandle`, `shapeHandles`, `withWeight`). `src/lib/calc/dimension.ts`: `formatDimension`, `dimensionToMeasurement` (decimal.js; ft-in → `lf`).
- Server render (`src/server/media/annotate.ts`): `ensureMarkupFonts()` points fontconfig (`FONTCONFIG_FILE`, unless already set) at the bundled Geist TTFs so librsvg renders text even on font-less images. `geistDir()` moved to `src/server/media/fonts.ts` (re-exported from `server/pdf/render.ts`).
- `SnapshotPhoto` + optional `markup: MarkupLegend | null` (pin notes + dimension labels), printed under the photo in HTML/PDF/DOCX. Measurement section lines for photo measurements add `(12' 4", from photo markup)`.
- Services: `services/photo-markup.ts` (`saveMarkupMeasurement`, `listMarkupMeasurements`, `measurementLineLabel`); `createMeasurement` accepts `photoId` (same project); `saveAnnotations` drops `measurementId`s that aren't measurements of the photo's project. Field techs may mark up any photo on an assigned project but not change/remove markup saved by someone else (was: only their own photos). Action `saveMarkupMeasurementAction`.
- Routes: `/app/projects/[id]/photos/[photoId]/annotate?from=capture|photos` (return target for Cancel). `ClientMeasurement` + optional `photoId`, `rawText`. Capture `Notice` + optional `action` link.

## 1.6.0 — 2026-12-10 (scheduling, notifications, calendar feeds)
- Migration `0014_scheduling` (additive): new tables `schedule_events` (type, title, notes, UTC `starts_at`/`ends_at`, `all_day`, `location`, `status` scheduled|completed|cancelled, `reminder_minutes`/`reminder_at`/`reminder_sent_at`, iCal `sequence`, `series_id` for "repeat on next N workdays"), `schedule_event_assignees` (event × user), `schedule_event_sync` (per-user external calendar mapping: provider, external id/etag/synced_at — for a later Google Calendar sync, unused), `calendar_feeds` (token stored as `sha256("calendar:"+token)`, one active per user per org, scope mine|all), `notifications` (user inbox; unique `(user_id, dedupe_key)`). `organizations` + `time_zone` (nullable IANA zone; null reads as America/New_York; first scheduled event stores the scheduler's browser zone).
- Tenancy: `schedule_events` role scope — field techs see events on their assigned projects OR events they are assigned to.
- Permissions: `schedule.view` (all), `schedule.edit` (owner/admin/estimator), `schedule.complete` (crew; field techs only their own events), `schedule.feedAll` (office roles).
- Pure modules `src/lib/schedule/{time,events,ics}.ts`. Services `services/{schedule,notifications,calendar-feed}.ts`. `notify(target, userIds, payload, {tx, skipActor})` + `registerNotificationChannel()` (external channels delivered through job `notifications.deliver`). Reminder sweep `sweepDueReminders()` runs in the worker every minute, via a throttled `after()` on app requests, and `npm run reminders [-- --at=ISO]`.
- Routes: `/app/schedule` (agenda + week strip on mobile; week / month / agenda on desktop), `/app/schedule/[eventId]`, `/app/schedule/subscribe`, `/app/notifications` (+ `/app/notifications/[id]` open-and-redirect), `/app/projects/[id]/schedule`; API `GET /api/calendar/[token].ics` (public, token-gated), `GET /api/schedule/[eventId]/ics`, `GET /api/notifications` (unread count). Home bell → notifications (was activity).

## 1.5.0 — 2026-12-10 (estimates & invoices)
- Migration `0013_invoicing` (additive): new tables `invoices` (per-org `INV-0001` numbers via `org_counters` key `invoice`; client link token stored as `sha256("invoice:"+token)`), `invoice_lines`, `invoice_payments` (soft removal: status `removed` + who/why), `payment_events` (Stripe Connect webhook idempotency). `organizations` + `invoice_default_terms`, `invoice_notes`, `payment_link_url`, `stripe_connect_*`. `documents` + `sent_at`, `client_response*` (estimate answers recorded by hand). `customers` / `invoices` / `invoice_payments` + `external_provider/external_id/external_synced_at` (+ `invoices.external_sync_token`, `invoice_lines.external_line_id`) for a later accounting (QuickBooks) sync — unused yet.
- Tenancy: `invoices`, `invoice_lines`, `invoice_payments` are money tables (hidden without `pricing.view`, i.e. from field techs).
- Permissions: `invoices.view` (office roles), `invoices.edit` / `payments.record` (owner, admin, estimator), `payments.remove` / `payments.manage` (owner, admin). Plan features `invoicing` (Solo+) and `onlinePayments` (Pro+).
- Pure modules: `src/lib/invoicing/{math,terms,document,estimate-status}.ts`. Services: `services/{invoices,invoice-public,estimate-flow}.ts`, `src/server/payments/{core,index}.ts`. `DOCUMENT_KIND_META.estimate.label` is now "Estimate"; `pricingValidityNote()` in `contracts/document.ts`.
- Routes: `/app/invoices`, `/app/invoices/[invoiceId]`, `/app/projects/[id]/invoices` (Estimates & invoices), `/app/more/payments`; public `/invoice/[token]` + `/invoice/[token]/pdf`; API `GET /api/invoices/[invoiceId]/pdf`, `POST /api/payments/webhook` (Stripe Connect, OFF unless configured).
- Env: `INVOICE_PAYMENTS_ENABLED`, `STRIPE_CONNECT_WEBHOOK_SECRET`, `STRIPE_CONNECT_ACCOUNT_TYPE`, `STRIPE_CONNECT_COUNTRY` (see `docs/PAYMENTS_SETUP.md`).

## 1.4.0 — 2026-12-09 (team roles, project sharing, invitations)
- Roles: `ROLES` += `field_tech`; `ROLE_RANK` = viewer 0 < field_tech 1 < member 2 < admin 3 < owner 4 (relative order of existing roles unchanged; `member` is shown as **Estimator**). `ROLE_META` labels/descriptions, `isRole()`.
- Permission matrix `src/lib/permissions.ts` (`roleCan`, `Permission`); server helpers in `src/server/context.ts`: `can(ctx, p)`, `assertCan(ctx, p)`, `effectiveRole`, `isProjectRestricted`, `asCapture(ctx, p?)` (capture entry points only: lets a field tech through the capture services' `assertRole(ctx, "member")`, keeping the real role in `OrgContext.actualRole`). Page guard `requirePermission(p)` in `src/server/auth/session.ts` (404 when missing).
- Tenancy (`src/server/tenancy.ts`): `inOrg`/`owned` add role scoping — field techs only see projects in `project_members` (projects + every table with `projectId`, + annotations); without `pricing.view` the money tables (estimates, change_orders, contract_baselines, documents, document_revisions, share_links, acknowledgments, signature_requests) read as empty / not found. Raw SQL uses `projectScopeSql(ctx, expr)`.
- New tables `project_members`, `invitations` (token sha256 at rest, 7-day expiry, single use) — migration `0009_team_roles`. `safeNext` also allows `/invite/<token>`.
- Routes: public `/invite/[token]` (accept / sign up / sign in with `next`).

## 1.3.0 — 2026-12-09 (client e-signature)
- New table `signature_requests` (token hashed `sha256("sign:"+token)`, partial unique index: one pending/signed request per revision); `document_revisions` + `client_signed_at`, `signature_request_id` — migration `0004_client_esignature`.
- New contract `src/lib/contracts/esign.ts` (consent text + `ESIGN_CONSENT_VERSION`, display states, PNG limits). Plan feature `clientSignatures` (Pro/Business).
- Routes: public `/sign/[token]`; `GET /api/signatures/[requestId]/pdf` (session). Storage kind `signatures` in `orgKey`.
- Service `src/server/services/signatures.ts`; PDF `src/server/pdf/{append,certificate}.ts` (signed PDF = original bytes + incremental-update certificate pages).

## 1.2.0 — 2026-12-09 (offline capture)
- `measurements`: + `client_id` with unique index `measurements_client_uq (org_id, client_id)` — migration `0003_offline_measurements`.
- New API routes: `POST /api/capture/measurement` (queue-idempotent), `GET /api/offline/bootstrap` (no-store). New static route `/offline/capture` (service-worker precached shell).
- Offline queue items carry `queueUserId`/`queueOrgId`; every capture route (`/api/uploads/photo`, `/api/uploads/audio`, `/api/capture/text`, `/api/capture/measurement`) rejects a mismatch with the session (403) via `assertQueueOwner`.
- `UploadKind` += `"measurement"`; pure queue rules in `src/lib/offline/queue-logic.ts`.

## 1.1.0 — 2026-12-05 (lane integration)
- `transcripts`: + `walkthrough_id`, `area_id`, `client_id` (unique per org), `processing_status` (default `pending`), `processing_error`, `processed_at`, `processing_meta` (Lane D/E).
- `scope_items`: + `is_credit boolean default false` — change-order credit lines, priced via `priceSignedDocument` (Lane H).
- `templates`: unique index on `system_key` (Lane G).
- `audit_events`: + `project_id` (lead) — set automatically from `metadata.projectId`.
- New contract file `src/lib/contracts/document.ts` v1.0.0 — `DocumentSnapshot` (Lane I).
- `src/lib/scope/group.ts` `groupScopeItems` is the single grouping implementation (scope editor + documents).
- `src/server/auth/ip.ts` trusted client IP (`TRUSTED_PROXY_HOPS`, default 1); `readBodyLimited`/`readFormDataLimited` in `auth/api.ts`.

## 1.0.0 — 2026-12-05
Initial schema and contracts (see ARCHITECTURE.md).
