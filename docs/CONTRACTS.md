# Shared contract changelog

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
