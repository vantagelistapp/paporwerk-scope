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
