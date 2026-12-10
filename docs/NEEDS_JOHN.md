# What needs John (six-feature build, Dec 2026)

## Estimates & invoices
- **Online payments (Stripe Connect) are built but OFF.** To switch on: Stripe platform account with Connect enabled, a Connect webhook, and the env vars in `docs/PAYMENTS_SETUP.md` (test mode first). Live keys stay refused until you set `BILLING_LIVE_APPROVED=true`. Needs your decision on Connect platform terms, fees (default: **no platform fee**) and who handles refunds/disputes (default: the contractor, in their own Stripe dashboard).
- Until then contractors can save their own payment page link (Square, PayPal, QuickBooks…) shown as "Pay online", or record payments by hand.
- Decisions made on your behalf (say "fine" or change):
  - Plans: invoicing on **Solo, Pro, Business**; online payments on **Pro, Business**. Estimate status tracking (sent / accepted / declined / expired) works on every plan, since estimates were already a Free document type.
  - Invoices bill against the approved Scope of Work; if there is none, against the latest **accepted estimate**. Approved change orders are added.
  - Draft invoices count as "already invoiced" when computing the next progress/final invoice (prevents double billing while drafts exist). Void invoices don't count.
  - Billing beyond the contract value is allowed only after an explicit "Bill anyway" (stored with who/when and audited).
  - **Recording** a payment: owner, admin, estimator. **Removing** a payment, connecting Stripe and the payment link: owner and admin only. Viewers read only; field techs never see estimates or invoices.
  - Default terms Net 15 (changeable in More → Payments & invoices). Due date = invoice date + terms.
  - "Send" = a secure link the contractor copies or shares from the phone's share sheet — the app sends no emails.
  - An estimate "expires" `validDays` after it was first issued (share link, signature request or "Mark as sent") if the client hasn't answered.
- Real-device check: the native share sheet on iPhone/Android (headless tests can only check Copy).
- QuickBooks sync is not built; the tables carry external-id columns ready for it.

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

## 6. Stripe billing (built, OFF, test mode only)
- Approve billing before anything is switched on. Test-mode setup is in `docs/BILLING_SETUP.md`: create Solo/Pro/Business monthly prices in the Stripe **test** dashboard, save Customer Portal settings, add webhook `<APP_URL>/api/billing/webhook`, then set `BILLING_ENABLED=true`, `STRIPE_SECRET_KEY` (sk_test_…), `STRIPE_WEBHOOK_SECRET`, `STRIPE_PRICE_SOLO/PRO/BUSINESS` in Railway. Test with card 4242 4242 4242 4242.
- Live keys are refused unless you also set `BILLING_LIVE_APPROVED=true` (only after legal/tax review; `/terms` still says "not yet billed").
- **Important today:** with billing off, every company is on Free, which has no change orders, e-signatures, share links, team or company templates. To use them on the live site, comp your own company: `npx tsx scripts/set-plan.ts <org-id> business` (shown as "Complimentary").
- Decisions: over-limit projects after a downgrade stay fully usable (limits only block new ones); billing can be managed by Admins as well as Owners (`billing.manage` in `src/lib/permissions.ts`).

## 7. Team roles
- Roles: Owner, Admin, Estimator, Field tech (assigned projects only, never sees prices), Viewer. Team is a Business-plan feature.
- Invites are links you copy/share (no emails are sent). Password resets: no email provider is set up, so an owner/admin uses Team → "Reset link" for a member. Email reset is behind `RESET_EMAIL_ENABLED` (off; needs an email provider, which costs money).
- Decisions: field techs can't open documents at all (no price-free document view yet); someone signed in with a different email can accept an invite after an explicit confirmation (needed for Apple private-relay emails).
- Real-device check of the invite share sheet on iOS/Android.

## 8. Trade templates
- 26 built-in templates in 17 trade groups, with safety wording (asbestos/lead exclusions, 811, permits, RRP, mold licensing). Worth a skim by someone in each trade.
- Decision: company templates are available on Pro and Business (Pro is sold with "Advanced templates"). Say if it should be Business only.

## Not done anywhere yet
- Nothing has been tested on a real phone (mic, offline mode, signature drawing, share sheets).
- Legal review of /privacy and /terms (still open from before).
- Merging PR #1 deploys everything to the live site; migrations 0002–0012 run automatically and are additive.
