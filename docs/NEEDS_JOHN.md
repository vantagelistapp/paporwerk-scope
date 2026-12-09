# What needs John (eight-feature build, Dec 2026)

Updated as each feature lands. Everything below is optional to merge the code; each item only unlocks a feature that is otherwise switched off.

## 1. Apple and Google sign-in
- Create a Google OAuth client and set `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` in Railway (steps: `docs/OAUTH_SETUP.md`).
- Apple: needs a paid Apple Developer account (US$99/yr). Create the Services ID + key and set `APPLE_CLIENT_ID`, `APPLE_TEAM_ID`, `APPLE_KEY_ID`, `APPLE_PRIVATE_KEY`.
- Test on a real iPhone (Apple posts back cross-site; only verifiable on https).
- Existing password users are not auto-linked (the app never verified their email). They sign in with their password once, then tap Connect Google/Apple in Account → Sign-in methods.

## 2. Offline capture
- Real-phone test: turn on airplane mode, open the installed app, capture a photo, voice note, note and measurement, turn signal back on and check they appear once. iPhone Safari clears offline data for sites not opened in ~7 days unless the app is added to the Home Screen.

## 3. Client e-signature
- Legal review of the e-sign consent text: `src/lib/contracts/esign.ts` (`ESIGN_CONSENT_TEMPLATE`, `ESIGN_CONSENT_CHECKBOX`), plus the line in `src/components/esign/signing-flow.tsx` and the certificate statement in `src/server/pdf/certificate.ts`. After approval, bump `ESIGN_CONSENT_VERSION` and set `ESIGN_CONSENT_STATUS = "approved"` (removes the "template wording" marker).
- Confirm it is adequate for consumer contracts in the states you work in.
- Real-iPhone test of drawing a signature.
- Decision: client signatures are a Pro/Business plan feature (same as share links). Say if Free should get it.

## 4. AI drafting (built, OFF)
- Approve AI spend before anything is switched on. Steps in `docs/AI_SETUP.md`: create an Anthropic API key (set a spend limit in the Anthropic console too), then in Railway set `AI_EXTRACTION_PROVIDER=anthropic`, `ANTHROPIC_API_KEY`, `AI_GLOBAL_MONTHLY_LIMIT_MICROS` (e.g. `20000000` = $20/month), `AI_DRAFTING_ENABLED=true`; optional `AI_VISION_PROVIDER=anthropic` for photos. Then turn it On per company in More → AI drafting.
- Estimated cost on the default model (Opus 5.5): about $0.08–0.10 per walkthrough, about $0.02 per photo; a 3-person crew ≈ $4–5/month (≈ $13–14 with photos). Choose the model: Opus 5.5 (default) or cheaper Sonnet 5.5 via `ANTHROPIC_MODEL`.
- Free-plan companies get no paid AI (plan allowance $0). Say if that should change.
- Until then the button uses the free built-in engine and says so.

## 5. Change orders
- Confirm policy: approving a Scope of Work sets the contract baseline (locked once the client signs); "Internal approval, no client signature" is owner/admin only; "Client signed on paper" can be recorded by any member.
- CO log export is CSV only (no PDF yet) — say if you want a PDF.
