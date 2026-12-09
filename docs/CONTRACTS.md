# Shared contract changelog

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
