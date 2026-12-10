# PAPORWERK Scope — Architecture & Shared Contracts

Contract version: **1.0.0** (`src/lib/contracts/version.ts`). Changes to anything under
`src/lib/contracts/`, `src/server/db/schema.ts`, `src/server/context.ts`, `src/server/tenancy.ts`
or the route map below must be recorded in `docs/CONTRACTS.md` with a version bump.

## Stack
- Next.js 16 (App Router, Turbopack, `cacheComponents: false` → classic dynamic rendering), React 19, TypeScript strict.
- PostgreSQL 16 via Drizzle ORM (`src/server/db`). Migrations in `drizzle/` (generate with `npm run db:generate`, apply with `npm run db:migrate`).
- Tailwind CSS v4 with design tokens in `src/app/globals.css` (light/dark via `.dark` on `<html>`).
- Decimal math: `decimal.js` through `src/lib/calc/decimal.ts` (`D`, `dec`, `money2`). **Never use JS floats for money or quantities.**
- Private object storage: `src/server/storage` (local FS or S3-compatible). Media served only via HMAC-signed, expiring `/api/media/...` URLs.
- Background jobs: Postgres queue `src/server/jobs` (drained with `after()` and `npm run worker`).
- AI: provider-independent interfaces in `src/lib/contracts/ai.ts`; every call wrapped in `metered()` (`src/server/ai/metering.ts`). Default config = **zero paid AI** (rules engine, browser speech recognition).
- PDF: `pdfkit` (server). Images: `sharp`.

## Layering (modular monolith)
```
src/lib/          pure, isomorphic: contracts, calc, plans, formatting   (no DB, no server-only)
src/server/       server-only: db, auth, services, storage, ai, jobs
  services/*.ts   business logic. Signature: fn(ctx: OrgContext, ...args). Validates input with zod.
src/app/          routes. Server Components read via services; mutations via Server Actions ("use server")
                  co-located as actions.ts that call services and return ActionResult (src/server/action.ts).
src/components/   UI. ui/ = primitives, shell/ = navigation, <feature>/ = feature components.
```

## Non-negotiable rules for every lane
1. **Tenant isolation**: every query on a tenant table uses `inOrg(ctx, table, ...)`; every id from user input goes through `owned(ctx, table, id)` (404 on foreign ids). `orgId` comes ONLY from `OrgContext` (session), never from request input.
2. **Roles**: mutations call `assertRole(ctx, "member")` (viewer is read-only). Org settings/billing/team: `admin`+.
3. **Traceability**: scope items created by rules/AI carry `trace: TraceRef[]`; manual ones get `{kind:"user_instruction"}`. Items with uncertain/missing quantities set `needsReview` + `reviewFlags`. Never fill a quantity that wasn't stated.
4. **Originals immutable**: `photos.originalKey`, `recordings.storageKey`, `transcripts.originalText` are never overwritten. Edits → `editedText`, `caption`, derived keys.
5. **AI text is a suggestion** until a user confirms (`aiDescriptionStatus`, `userConfirmedAt`). Prompts include `AI_GUARDRAILS`.
6. **Audit**: significant mutations call `audit(ctx, "entity.verb", {type,id}, meta)`.
7. **Money**: NUMERIC columns ↔ decimal strings ↔ `dec()`. Pricing only via `src/lib/calc/pricing.ts`.
8. **Uploads**: validate MIME by magic bytes (not just header), size ≤ `MAX_UPLOAD_MB`, store under `orgKey(orgId, kind, name)`.
9. **Mobile-first UI**: 44px+ touch targets (`Button size="md"` or larger), inputs 16px font (no iOS zoom), bottom nav clearance (`pb-28` already on app main), progressive disclosure, no generic AI art.
10. **No live billing / paid AI** without explicit env configuration; UI must show honest status ("Billing not yet active").

## Route map
Well-known: `/.well-known/assetlinks.json`, `/.well-known/apple-app-site-association` (app links, 404 until configured)
Native app: `capacitor.config.ts`, `ios/`, `android/` — a Capacitor shell loading the hosted app (docs/NATIVE_APP.md)
Public (marketing, `src/app/(marketing)`): `/`, `/features`, `/examples`, `/examples/[slug]`, `/pricing`, `/faq`, `/support`, `/privacy`, `/terms`, `/limitations`, `/account-deletion` (how to delete an account; Play Console URL). `src/proxy.ts`: inside the store apps `/pricing` and `/about` redirect to `/welcome` (src/lib/store-policy.ts)
Auth (`src/app/(auth)`): `/login`, `/register`
Customer view: `/share/[token]`, `/sign/[token]`, `/invoice/[token]` (no login; token-gated, revocable)
App (`src/app/app`, requires session):
- `/app` Home dashboard
- `/app/capture` Capture launcher (pick project / Quick Scope new)
- `/app/projects`, `/app/projects/new`
- `/app/projects/[id]` Overview; tabs: `/capture`, `/scope`, `/photos`, `/pricing`, `/punch`, `/change-orders`, `/invoices` (Estimates & invoices), `/schedule`, `/documents`, `/activity`
- `/app/invoices` (all invoices, filters + totals), `/app/invoices/[invoiceId]`
- `/app/reports` (business reports: sales/win rate, change orders, money, crew activity; filters + CSV)
- `/app/schedule` (agenda / week / month), `/app/schedule/[eventId]`, `/app/schedule/subscribe` (private iCal link); `/app/notifications` (inbox); project tab `/app/projects/[id]/schedule`
- `/app/properties`, `/app/properties/[id]`, `/app/customers`
- `/app/documents` (all docs), `/app/documents/[docId]` (revisions, PDF, share)
- `/app/more` (settings hub): `/app/more/notifications` (notification preferences, push on this device), `/app/more/company` (branding), `/app/more/templates`, `/app/more/plan` (plan & usage), `/app/more/payments` (invoice defaults, payment link, Stripe Connect), `/app/more/integrations` (QuickBooks Online, Google Calendar), `/app/more/team`, `/app/more/export`, `/app/more/account`, `/app/more/account/delete` (delete account: per-company outcome, transfer ownership, re-auth + typed confirmation)
API: `/api/media/[...key]` (signed), `/api/reports/[section]` (CSV), `/api/calendar/[token].ics` (public, revocable token), `/api/schedule/[eventId]/ics`, `/api/notifications`, `/api/push/{status,devices,devices/lookup,test}`, `/api/invoices/[invoiceId]/pdf`, `/api/payments/webhook`, `/api/integrations/[provider]/{start,callback}`, `/api/uploads/photo`, `/api/uploads/audio`, `/api/documents/[revisionId]/pdf`, `/api/export/*`

## Service ownership (who edits what)
| Lane | Owns |
|---|---|
| A/L (lead) | `src/lib/contracts`, `src/server/{db,auth,context,tenancy,env,errors,action,audit,counters,storage,jobs}`, `src/lib/calc`, `tests/helpers`, docs |
| C/J | `services/projects.ts`, `/app` home, `/app/projects/**` (layout, overview, new, list), `/app/properties/**`, `/app/customers/**`, `/app/more/**`, PWA (`public/`, manifest, service worker) |
| D/E | `services/{recordings,transcripts}.ts`, `src/server/ai/providers/openai-transcribe.ts`, `/app/capture/**`, `/app/projects/[id]/capture/**`, `/api/uploads/audio`, `src/components/capture/**`, offline queue (`src/lib/offline/**`) |
| F | `services/photos.ts`, `src/server/media/**`, `/api/uploads/photo`, `/app/projects/[id]/photos/**`, `src/components/photos/**`, vision providers |
| G | `services/{scope-extraction,scope-items,templates}.ts`, `src/server/ai/{rules,providers/anthropic*,providers/openai-extract*}`, `/app/projects/[id]/scope/**`, `/app/more/templates/**`, `src/components/scope/**`, `scripts/seed.ts` templates |
| H | `services/{measurements,estimates,change-orders,punch}.ts`, `/app/projects/[id]/{pricing,punch,change-orders}/**`, `src/components/{pricing,punch,change-orders}/**` |
| I | `services/{documents,sharing,exports}.ts`, `src/server/pdf/**`, `/app/documents/**`, `/app/projects/[id]/documents/**`, `/share/**`, `/api/documents/**`, `/api/export/**`, `src/components/documents/**` |
| K | `src/app/(marketing)/**`, `src/components/marketing/**` |

Shared-file protocol: `schema.ts` edits are **additive only** (new columns nullable or defaulted, new tables) and listed in your hand-off notes. Do not run `drizzle-kit generate`; run `npm run db:push` against the dev DB and `DATABASE_URL=postgres://scope:scope@localhost:5432/scope_test npm run db:push` for tests. The lead generates migrations at integration.
