# What needs John (six-feature build, Dec 2026)

## Native app (App Store + Google Play) + push notifications
Full steps: **docs/NATIVE_APP.md**. Everything is built and OFF; nothing sends a push until you add keys.
- **Accounts to buy**: Apple Developer Program **$99/year** (enroll as an organization; needs a free D-U-N-S number), Google Play Console **$25 one-time** (organization account avoids the "12 testers × 14 days" closed-test rule for new personal accounts). Firebase is free.
- **Free, do now**: browser / home-screen push. Run `npm run push:vapid`, put `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT=mailto:…` and `PUSH_ENABLED=true` on Railway. Then More → Notification settings → Enable push → Send test notification.
- **Keys to create**: Firebase project + Android app `com.paporwerk.scope` → `google-services.json` into `android/app/`, service-account key → `FCM_SERVICE_ACCOUNT_JSON`. Apple APNs Auth Key (.p8) → `APNS_KEY_ID`, `APNS_TEAM_ID`, `APNS_PRIVATE_KEY` (`APNS_PRODUCTION=true` for TestFlight/App Store builds). After the first store builds: `APP_LINKS_ANDROID_PACKAGE`, `APP_LINKS_ANDROID_SHA256`, `APP_LINKS_IOS_APP_IDS` (turns on universal / app links).
- **Builds you need to do**: iOS on a Mac with Xcode (`CAP_SERVER_URL=https://<your domain> npm run native:sync && npm run native:open:ios` → Archive → upload); Android in Android Studio (`npm run native:open:android` → Generate Signed App Bundle). **Neither project has been compiled yet**: this environment could not download the Android SDK (network policy) and has no Xcode. Both are stock Capacitor 9 projects with small edits, but expect to fix trivia on first build.
- **Run the worker** (`npm run worker`) for timely push retries (pushes still go out right after the triggering request without it).
- **Before App Store submission (Apple will reject without these)**:
  - In-app account deletion and the purchase-free plan page in the apps are now **built** — see "App Store / Play readiness" below.
  - A **demo account with sample projects** for App Review and Play review (review-note text in docs/NATIVE_APP.md §7).
  - Privacy labels / Data safety answers: copy from docs/NATIVE_APP.md §7. The privacy policy now mentions push tokens (draft wording, see legal review below).
- **Real-device checks**: camera + voice notes inside the app (iOS and Android), push on a real iPhone (sandbox then TestFlight) and Android phone, offline cold start (airplane mode → open app → "Open offline capture"), universal links, Android back button, status bar in light and dark theme.
- Decisions made on your behalf (say "fine" or change):
  - **App id `com.paporwerk.scope`**, store name **"Paporwerk Scope"**, home-screen label **"Scope"** (the full name gets truncated under the icon).
  - The app is a **native shell around the hosted web app** (Capacitor `server.url`), not a bundled copy: Scope is server-rendered and can't run from static files, and every web deploy reaches the app without a store release. Default URL is the current Railway deploy; set `CAP_SERVER_URL` to your real domain before the first store build (it's baked into the build, and changing it later needs an app update).
  - **Google sign-in is hidden inside the app** (Google blocks sign-in in embedded web views). Email/password and Sign in with Apple (once configured) are shown.
  - What pushes, and to whom: schedule (crew on the event), client signed/declined (sender + owners/admins), payment recorded / paid in full / online payment (invoice creator + owners/admins; never field techs), new team member (inviter + owners/admins). The person who did it is never notified. Everyone can switch each category off per channel (in app / push).
  - Push is **opt-in per device** ("Enable push on this device"); the app never asks for notification permission at launch. Signing out turns push off for that device.
  - Devices belong to the company you were in when you enabled push; if you switch company, enable it again there.
  - iPad support kept on (the app works on iPad; App Store then wants iPad screenshots). Say if you'd rather ship iPhone-only.

## Photo markup
- **Nothing to buy or switch on.** Markup is rendered on the server with sharp; the Geist font ships in `node_modules/geist` and is wired to the renderer automatically, so labels also render on the slim Docker image (which has no system fonts).
- Real-device checks: pinch-zoom / two-finger pan and drawing on a real iPhone and Android phone (tests simulate touch pointers); Apple Pencil on iPad.
- Decisions made on your behalf (say "fine" or change):
  - **Field techs can mark up any photo on projects they're assigned to** (not only their own), but can't change or remove markup someone else saved. Office roles can edit any markup.
  - **Dimension lengths are always typed** (feet + inches with 1/8" fractions, or a decimal value in ft / in / m / cm / mm) or picked from an existing project measurement. Nothing is estimated from the photo.
  - "Save as measurement" stores feet + inches as **linear feet** (exact decimal, e.g. 12' 4 1/2" → 12.375 LF) with the typed text kept; decimal entries keep their unit (in, m, cm, mm). The measurement is tagged with the photo's area and links back to the photo.
  - Pins are numbered **in the order they were placed** (deleting pin 2 renumbers 3 → 2). Only pins with a note appear in the legend under the photo; dimension labels are listed there too.
  - Documents keep the "ANNOTATED" badge on marked-up photos (the evidence note says photos are unaltered unless marked).
  - Unsaved markup is kept on the device (local storage) until saved or discarded.

## Scheduling
- **Nothing to buy or switch on.** Calendar subscriptions use a free private iCal link (Google / Apple / Outlook). Google Calendar push sync is now built (see Integrations below).
- **Run the worker** (`npm run worker`, already a Railway service if you set one up) so reminders go out on time. Without it, reminders still go out, but only when someone is using the app (checked at most once a minute). Alternative: a Railway cron calling `npm run reminders` every minute.
- Reminders are **in-app** only for now (bell + inbox). Push to phones plugs into `notify()` with the native app.
- Decisions made on your behalf (say "fine" or change):
  - Scheduling is on **every plan**. Assigning other people naturally needs a plan with team seats (Business).
  - Who can do what: owner / admin / estimator schedule, edit, cancel, delete; **field techs** see only events they're on or on projects they're assigned to, and can mark their own events completed; viewers read only.
  - **Scheduling a field tech on a project visit adds them to the project crew** (so they can open the job and capture). Removing them from the event does not remove them from the crew.
  - Double booking is a **warning, never a block**. Back-to-back events don't count; an all-day work day overlaps any visit that day.
  - Default reminder **1 hour before** (options: none, 15 min, 1 h, 1 day). All-day events remind relative to **7:00 am** on the day. A reminder whose time has already passed when the event is saved is not sent; one for an event that has already started is skipped.
  - Notifications: crew get one when assigned, removed, when the time changes, when cancelled, and the reminder. The person making the change is never notified about their own change.
  - Company time zone: set from the first scheduler's device, changeable in More → Company profile. Weeks start on **Sunday**.
  - Calendar link: shown once (only a hash is stored); "Make a new link" kills the old one. Office roles may subscribe to the whole company schedule; field techs only their own events. Feeds cover 60 days back to a year ahead; cancelled events stay in the feed as cancelled so calendars remove them.
  - Field techs' tab bar: the Activity tab became **Schedule** (Activity is still under More). The Home bell now opens Notifications (was Activity).
- Real-device checks: subscribe to a calendar link on an iPhone and in Google Calendar; "Open in Maps" on iPhone/Android; "Add to calendar" download on iPhone Safari.

## Estimates & invoices
- **Online payments (Stripe Connect) are built but OFF.** To switch on: Stripe platform account with Connect enabled, a Connect webhook, and the env vars in `docs/PAYMENTS_SETUP.md` (test mode first). Live keys stay refused until you set `BILLING_LIVE_APPROVED=true`. Needs your decision on Connect platform terms, fees (default: **no platform fee**) and who handles refunds/disputes (default: the contractor, in their own Stripe dashboard).
- Until then contractors can save their own payment page link (Square, PayPal, QuickBooks…) shown as "Pay online", or record payments by hand.
- Decisions made on your behalf (say "fine" or change):
  - Plans: invoicing on **Solo, Pro, Business**; online payments on **Pro, Business**. Estimate status tracking (sent / accepted / declined / expired) works on every plan, since estimates were already a Free document type.
  - Invoices bill against the approved Scope of Work; if there is none, against the latest **accepted estimate**. Approved change orders are added.
  - Draft invoices count as "already invoiced" when computing the next progress/final invoice (prevents double billing while drafts exist). Void invoices don't count.
  - Billing beyond the contract value is allowed only after an explicit "Bill anyway" (stored with who/when and audited). Recording a payment on a draft (which sends it) asks the same question.
  - Online payments (once on): refunds and disputes done in Stripe update the invoice automatically (payment removed with the reason; a partial refund keeps the net; a won dispute restores it). A client payment that lands on a draft or void invoice is **recorded and flagged for review** (not silently ignored or used to change the status) — you refund it in Stripe or send the invoice. Totals and reports add up only invoices in your company's currency.
  - **Recording** a payment: owner, admin, estimator. **Removing** a payment, connecting Stripe and the payment link: owner and admin only. Viewers read only; field techs never see estimates or invoices.
  - Default terms Net 15 (changeable in More → Payments & invoices). Due date = invoice date + terms.
  - "Send" = a secure link the contractor copies or shares from the phone's share sheet — the app sends no emails.
  - An estimate "expires" `validDays` after it was first issued (share link, signature request or "Mark as sent") if the client hasn't answered.
- Real-device check: the native share sheet on iPhone/Android (headless tests can only check Copy).
- QuickBooks sync is now built (see Integrations below).

## Integrations: QuickBooks Online + Google Calendar
Full steps: **docs/INTEGRATIONS_SETUP.md**. Both are built and **OFF**. Tested only against mocked Intuit/Google servers, never real accounts.
- **Accounts / keys (free)**:
  - **Intuit developer account** + an app with the Accounting scope: `QBO_CLIENT_ID`, `QBO_CLIENT_SECRET`, `QUICKBOOKS_ENABLED=true`. It stays on the **sandbox** company until you change it.
  - In Google Cloud (same OAuth client as Google sign-in): enable the Calendar API, add the redirect URI and the scope, and set `GOOGLE_CALENDAR_ENABLED=true`.
  - Set a dedicated `INTEGRATIONS_ENCRYPTION_KEY` (`openssl rand -hex 32`) before anyone connects.
- **Approvals before real use**:
  - Intuit's **production app assessment**: privacy policy, EULA, questionnaire. Then set production keys, `QBO_ENVIRONMENT=production` and **`INTEGRATIONS_LIVE_APPROVED=true`**; real QuickBooks companies are refused without that flag.
  - Google **sensitive-scope verification**: privacy policy mentioning Calendar data, verified domain, demo video. Until then there is an "unverified app" warning and a 100-test-user cap.
  - **Legal**: the privacy policy needs a line about QuickBooks and Google Calendar data. The wording is yours.
- **Run the worker** (`npm run worker`) so retries happen on schedule.
- **Real-account tests needed**:
  - Connect a real Intuit sandbox company: send, pay and void an invoice; also try a taxed invoice.
  - Connect a real Google account (phone + desktop) and check that events appear, move and disappear.
- **Decisions made on your behalf** (say "fine" or change):
  - QuickBooks on **Pro and Business**. Google Calendar on **every plan**.
  - Only **owners/admins** connect, disconnect or change QuickBooks settings. Estimators can press "Retry sync" on an invoice. Field techs never see QuickBooks. Everyone can connect their own Google Calendar.
  - **One way only** (Paporwerk → QuickBooks / Google). QuickBooks webhooks and pulling changes back are not built.
  - **Auto-sync on** by default: sent invoices, payments, removed payments (voided) and voids. **Drafts never sync. Nothing is ever deleted in QuickBooks**; voids are voids.
  - **Customer matching**: by display name, then by email. Matched QuickBooks customers are never edited. Later changes to a client's details here are not pushed.
  - Every invoice line is booked to **one product/service you choose** (no per-line mapping).
  - Tax default: **"Use the tax on my invoice"** (taxable lines + the invoice's tax total). Taxed invoices are supported for **US QuickBooks companies only**. Multi-currency is refused.
  - Failed syncs are tried 6 times over about 15 minutes (longer if QuickBooks asks us to slow down), then **owners/admins get a notification** and the invoice shows "Sync failed — retry".
  - Google uses the narrowest scope (`calendar.app.created`): events go to a separate **"Paporwerk Scope · <company>" calendar**. Cancelled events are removed, and completed ones stay, marked "Completed". Edits made in Google are overwritten.
  - **Disconnecting Google keeps that calendar** in the person's account. Disconnecting QuickBooks keeps everything already synced.

## Business reports
- **Nothing to buy, no keys, no env vars.** More → Business reports (also in the desktop sidebar and on Home for office roles).
- Check once with your real data: do the win rate and average job value match what you'd expect for last quarter? If not, tell me which definition to change.
- Decisions made on your behalf (say "fine" or change):
  - **Plan: Pro and Business** (Free and Solo see an honest upgrade card). Pro's marketing list now says "Business reports".
  - **Who sees it: Owner, Admin, Estimator and Viewer (read-only, incl. CSV).** **Field techs get no reports at all** (no money, and per-person activity stays with the office). Easy to give them a "my activity" view later.
  - Named **"Business reports"** because the bottom tab "Reports" already means your documents.
  - **A proposal = an estimate or Scope of Work**, counted in the period it was **first sent**, with its status today. Win rate (of decided) = accepted ÷ (accepted + declined + **expired**); also shown ÷ everything sent. A declined first revision that the client later accepts is one win. Scopes of work are accepted by e-signature and never expire. If you send both an estimate and a SOW for one job, both count.
  - **Average job value** = contract (approved/signed SOW, else accepted estimate) + all approved change orders (credits subtracted), for jobs won in the period; unpriced jobs left out.
  - **Change orders**: approved ones count on their approval date at the locked price; a negative CO is a credit; "% of original contract" uses the contracts of the projects with approved COs in the period. Pending/declined are valued at today's price.
  - **Money**: invoiced by issue date (no drafts/void), collected by payment date; outstanding/overdue and aging are "as of today", aging in your company's time zone (1–30, 31–60, 61–90, 90+).
  - **Crew**: visits = schedule events the person is assigned to; hours count timed visits only (all-day visits are listed separately); "punch closed" = items they marked done.
  - Comparisons: this month vs the same days last month, quarter vs the same days last quarter, YTD vs last year's YTD, last 12 months vs the 12 before, custom vs the same number of days before.
  - The project-type filter uses the project's mode (Quick Scope, Walkthrough, …). There is **no trade filter**: projects don't have one trade (trades live on scope items), so it would mislead.

## App Store / Play readiness (account deletion + no purchase UI in the apps)
Built and tested; details in docs/NATIVE_APP.md §7 and §9.
- **Legal review needed (privacy page wording is a draft)**: `/privacy#deletion`, `/account-deletion` and the in-app "What's kept" list (`src/lib/account-deletion.ts`). Please have counsel confirm:
  - **Deleting a company deletes everything**, including signed documents, signature certificates, sent invoices and payments. My reasoning: the contractor is the controller of those business records and we are their processor; their clients got their own copies (signed PDF download on the signing page, invoice PDF). Scope warns before deletion ("Client links … stop working", "Export your data first"). If you'd rather keep signed records for N years, that's a bigger change (an org "tombstone" that keeps only signed PDFs).
  - **Companies a person leaves keep their records**, including documents the person prepared: issued/signed documents keep the preparer's name because changing them would break their integrity hash. Their email is scrubbed from that company's activity log and accepted-invitation rows; their IPs are removed from audit entries; `created_by` style links become null.
  - We keep a **deletion record without name/email** (account id, company ids, counts, date) in `audit_events` (org null). Account ids are pseudonymous; counsel may want a retention limit.
  - **Database backups**: the wording says copies remain "until those backups roll over on their normal schedule". Check Railway's actual backup retention and put the number in the privacy page.
  - Stripe keeps our subscription invoices (tax); a contractor's own Stripe Connect account is not deleted (it's theirs).
- **Set `NEXT_PUBLIC_SUPPORT_EMAIL`** before submitting: the Support page and `/account-deletion` ("Can't sign in?") need a real contact for App Review and Google Play's deletion-request requirement. Without it they fall back to "ask your owner/admin or use Forgot password".
- **Play Console**: Data safety → "Delete account URL" = `https://<host>/account-deletion`.
- **Sign in with Apple token revocation** needs nothing extra: it uses the existing `APPLE_*` keys. Tokens are stored only for Apple sign-ins made after this deploy; older Apple users are simply not revoked (best effort, logged in the deletion record).
- **Stripe**: if a company with a live subscription is deleted while billing is OFF, nothing can be called; the server logs `MANUAL REVIEW NEEDED` and the deletion record has `billing_off` — cancel it by hand in Stripe. With billing ON, the subscription is cancelled immediately (no proration/refund); a Stripe error stops the deletion.
- **Real-device checks**: delete an account inside the iOS and Android app (and see it land on the confirmation page), check the Plan page and an upgrade card show no prices or buttons in the app, tap the header logo on Support (should go back into the app).
- Decisions made on your behalf (say "fine" or change):
  - **Conservative purchase rule on both iOS and Android**: no prices, upgrade / "See plans" buttons, checkout, billing portal, or links/calls to action to buy, anywhere in the apps (guideline 3.1.3(f) "free stand-alone companion app"). Not using the US-only external-link allowance: its commission is still being decided in court (2026) and other storefronts forbid it. One switch to change: `PURCHASE_RESTRICTED_PLATFORMS` in `src/lib/store-policy.ts`.
  - App copy: "Plan changes aren't available in the app." and "This isn't included in your company's current plan." (no mention of the website, to stay clear of anti-steering).
  - `/pricing` and `/about` (the pages with prices) redirect back into the app when opened inside it.
  - Account deletion rules: only member → company deleted with the account; others → you just leave; **only owner with other members → blocked** until you transfer ownership (you become admin) or explicitly delete the company too (typing its name; everyone else loses access).
  - Re-authentication: password; for Apple/Google-only accounts a sign-in within the last 15 minutes (same rule as "Set a password"). Confirmation word: DELETE.
  - Any role (including field techs and viewers) can delete their own account.
  - Deletion is **immediate**, no grace period / undo. Say if you want a 7- or 30-day "scheduled deletion" instead (Apple allows it if it's clearly explained).
  - Connect QuickBooks / Google Calendar / Stripe onboarding are replaced in the apps by "open Scope in a web browser to connect" (those sign-in pages open in Safari/Chrome, which don't share the app's session).
  - Corrected two inaccurate claims while there: the privacy page said users can delete individual projects (there is no project deletion; it now says photos and voice notes), and the project-limit error no longer says "or upgrade".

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
