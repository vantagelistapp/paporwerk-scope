# Status — PAPORWERK Scope

_Last updated: 2026-12-05 09:56 UTC_

## Done (verified by type check + 277 automated tests)
- Foundation: schema (25 tables), contracts, auth (register/login/sessions), roles, tenant isolation helpers, private signed media, AI metering with hard limits, Postgres job queue, decimal pricing engine.
- Projects/properties/customers, dashboard, settings (company branding, account, plan & usage, team), PWA (manifest, icons, service worker, offline page).
- Capture: push-to-talk + continuous recording, browser speech transcription, typed notes, audio upload, editable transcripts (originals preserved), offline upload queue with idempotent sync.
- Photos: upload, orientation correction, compression, originals kept, EXIF time, exact/near duplicate detection, annotation editor (arrows/circles/rects/text), before/after pairing, AI description suggestions (off unless configured) with safety filter.
- Scope engine: deterministic extractor (104 tests; directive example → 4 items), LLM adapters behind config with grounding check, scope editor with evidence trace, 15 trade templates, saved phrases.
- Measurements, pricing, change orders (with credits), punch lists.
- Documents: 9 kinds, snapshots + SHA-256, revisions & approval, branded PDF, print view, CSV, share links with acknowledgment records, full org export.
- Public website: home, features, examples (fictional), pricing, FAQ, support, privacy, terms, limitations.

## Not yet verified
- Nothing has been exercised in a real browser yet; production build not yet run.
- Paid AI providers untested (no keys; intentionally disabled).
- HEIC iPhone photos rejected with a message (sharp can't decode).

## Blocked on John
- GitHub: account not connected → no remote repo. Code is backed up as a git bundle in project files.
- Railway: deployment needs access + database + object storage + `APP_SECRET`.
- Legal review of privacy/terms drafts; support email (`NEXT_PUBLIC_SUPPORT_EMAIL`).
