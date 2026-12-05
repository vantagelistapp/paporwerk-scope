# Rules for parallel build lanes

You are one of seven engineers building PAPORWERK Scope **simultaneously in this same working tree** (`/home/user/paporwerk-scope`). Others are editing other files right now.

## Product in one paragraph
Mobile-first field documentation & scope-of-work app for contractors, property managers, landlords, restoration/maintenance companies, inspectors (non-certified) and investors. A user walks a property, speaks observations, takes photos and measurements, and leaves with a substantially complete professional scope of work / condition report / punch list / change order as a branded PDF. NOT a CRM. Principles: voice-first, AI interprets but deterministic code calculates, every generated assertion traceable to evidence, AI never invents conditions/dimensions/defects, originals preserved and distinguishable from AI text, user approves documents before external delivery, no structural-engineering conclusions, no fabricated certifications, no automatic customer commitments.

## Read first
`AGENTS.md`, `docs/ARCHITECTURE.md` (rules + route map + file ownership), `src/server/db/schema.ts`, `src/lib/contracts/*`, `src/server/{context,tenancy,action,errors,audit,env}.ts`, `src/server/auth/{session,api}.ts`, `src/server/storage/index.ts`, `src/server/ai/metering.ts`, `src/server/services/projects.ts` (reference service pattern), `src/components/ui/*`, `tests/integration/tenancy-projects.test.ts` (reference test pattern).

## Hard rules
- Edit ONLY files your lane owns (see ownership table) plus new files inside your owned directories. `schema.ts`: additive changes only (nullable/defaulted columns, new tables), then run `npm run db:push` AND `DATABASE_URL=postgres://scope:scope@localhost:5432/scope_test npm run db:push`. Never run `drizzle-kit generate`.
- Do NOT run `next dev`, `next build`, `npm install`, or any git command. Available packages: next 16, react 19, drizzle-orm, pg, zod 4, decimal.js, bcryptjs, sharp, pdfkit, exif-reader, jszip, idb-keyval, lucide-react, clsx, @aws-sdk/client-s3, geist, vitest. If you truly need another package, say so in your report instead.
- Verify with `npx tsc --noEmit` (errors in other lanes' in-progress files may appear: fix only yours), `npx eslint <your paths>`, and `npm test -- <your test files>` (integration tests hit the `scope_test` DB; make tenants with `makeTenant()` from `tests/helpers/ctx.ts`).
- Next.js 16: `params`, `searchParams`, `cookies()`, `headers()` are async. When unsure, read `node_modules/next/dist/docs/`. Pages: Server Components that call services with `const ctx = await requireCtx()` (or `requireSession()`). Mutations: `"use server"` functions in a co-located `actions.ts`, returning `ActionResult` via `toResult()`, then `revalidatePath(...)`. API routes: wrap with `apiRoute()` from `src/server/auth/api.ts`; validate uploads with `sniffMime()`.
- Every service function: `fn(ctx: OrgContext, ...)`, zod-validate input, `owned()`/`inOrg()` for tenant safety, `assertRole(ctx, "member")` for mutations, `audit(ctx, "thing.verb", {type,id}, { projectId, ... })`.
- Money/quantities: decimal strings + `src/lib/calc`. No floats.
- UI: mobile-first, premium, calm. Use `src/components/ui` primitives and design tokens (`bg-surface`, `text-muted`, `border-border`, `bg-brand`, `bg-accent`, etc.; they adapt to dark mode automatically — never hard-code hex colors in components). Touch targets ≥ 44px, inputs `text-[16px]`, progressive disclosure, minimal typing, persistent drafts where data entry is long. Icons: lucide-react. No stock/AI artwork. Desktop (`lg:`) layouts should support efficient editing.
- No mock data in the app. No placeholder "coming soon" for features your lane owns — build them. Where something genuinely can't work without credentials (paid AI, S3), build it behind config and make the UI honest about it.
- Write tests for your services (tenant isolation for every new service: another org must get "not found").
- Finish with a report (≤ 400 words): files created/changed, schema changes, exported contracts other lanes use, tests + results, honest list of gaps.
