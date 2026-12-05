# Status — PAPORWERK Scope

_Last updated: 2026-12-05 10:27 UTC_

## Done (verified by type check + 277 automated tests)
- Foundation: schema (25 tables), contracts, auth (register/login/sessions), roles, tenant isolation helpers, private signed media, AI metering with hard limits, Postgres job queue, decimal pricing engine.
- Projects/properties/customers, dashboard, settings (company branding, account, plan & usage, team), PWA (manifest, icons, service worker, offline page).
- Capture: push-to-talk + continuous recording, browser speech transcription, typed notes, audio upload, editable transcripts (originals preserved), offline upload queue with idempotent sync.
- Photos: upload, orientation correction, compression, originals kept, EXIF time, exact/near duplicate detection, annotation editor (arrows/circles/rects/text), before/after pairing, AI description suggestions (off unless configured) with safety filter.
- Scope engine: deterministic extractor (104 tests; directive example → 4 items), LLM adapters behind config with grounding check, scope editor with evidence trace, 15 trade templates, saved phrases.
- Measurements, pricing, change orders (with credits), punch lists.
- Documents: 9 kinds, snapshots + SHA-256, revisions & approval, branded PDF, print view, CSV, share links with acknowledgment records, full org export.
- Public website: home, features, examples (fictional), pricing, FAQ, support, privacy, terms, limitations.

## Verified end to end (production build, headless Chrome, iPhone 13 viewport) — tests/e2e/flow1-3.mjs
Register → create walkthrough project with new property → typed walkthrough note → 6 scope items (2 flagged) + 1 observation → photo upload → scope review → pricing page → generate Scope of Work → approve → PDF (2 pages, branded, integrity hash) → share link → customer acknowledgment recorded → regenerate Rev 2 → CSV export → full org ZIP export. No console/page errors.

## Not yet verified
- Real microphone recording + live speech recognition (headless has no speech engine; typed path verified).
- Desktop layouts only spot-checked.
- Paid AI providers untested (no keys; intentionally disabled).
- HEIC iPhone photos rejected with a message (sharp can't decode).

## Blocked on John
- GitHub: account not connected → no remote repo. Code is backed up as a git bundle in project files.
- Railway: deployment needs access + database + object storage + `APP_SECRET`.
- Legal review of privacy/terms drafts; support email (`NEXT_PUBLIC_SUPPORT_EMAIL`).

## Deployment readiness
- `Dockerfile` + `railway.json` (health check `/api/health`). Image verified locally: migrations + template seed run on boot, app serves.
- Required env: see `.env.example`. Production needs `STORAGE_DRIVER=s3` (or a Railway volume) — local disk is wiped on redeploy.
- Optional worker service: `npm run worker`.

## Security review (2026-12-05)
7 issues fixed with regression tests (viewer role on CO status, frozen CO lines via scope service, spoofable X-Forwarded-For, unbounded chunked uploads, session reuse on login, share URL host, CSV newline injection). Follow-ups done: Content-Security-Policy (production), Postgres-backed shared rate limiter, photo batch cap 10. Remaining known limit: signed media URLs stay valid up to 1 hour after a share link is revoked.
