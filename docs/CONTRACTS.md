# Shared contract changelog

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
