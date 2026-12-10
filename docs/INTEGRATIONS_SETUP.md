# Integrations setup: QuickBooks Online + Google Calendar

Both integrations are built and **OFF** until the env vars below are set. Without them, More → Integrations says "isn't switched on yet". Nothing calls Intuit or Google.

API facts were checked against the providers' docs in December 2026: Intuit OAuth 2.0, Accounting API minor version 75, Google Calendar API v3.

## 0. Common: token encryption

OAuth tokens are stored encrypted with AES-256-GCM. The key comes from HKDF, and each value is bound to its connection and field (AAD).

- Set `INTEGRATIONS_ENCRYPTION_KEY` to 64 hex chars or base64 of 32 bytes (`openssl rand -hex 32`). If you don't set it, a key derived from `APP_SECRET` is used. That works, but rotating `APP_SECRET` would then break every connection, so set a dedicated key in production.
- Rotation:
  1. Put the old key in `INTEGRATIONS_ENCRYPTION_KEY_PREVIOUS` (comma-separated) and the new one in `INTEGRATIONS_ENCRYPTION_KEY`.
  2. Deploy, then run `npm run integrations:rotate-key`. It re-encrypts everything with the new key.
  3. Remove the previous key.
  A token that can't be decrypted marks its connection "needs reconnecting". Nothing crashes.
- Run the worker (`npm run worker`) so retries happen on time. Without it, jobs still run right after the request that triggered them, and retries run when the app is next used.

## 1. QuickBooks Online (Pro and Business plans; owners/admins connect)

1. Create an app at https://developer.intuit.com → Dashboard → Create an app → QuickBooks Online and Payments. Choose the scope **`com.intuit.quickbooks.accounting`** only.
2. Under Keys & credentials (Development):
   - Copy the Client ID/Secret into `QBO_CLIENT_ID` / `QBO_CLIENT_SECRET`.
   - Add the redirect URI `https://<your domain>/api/integrations/quickbooks/callback`. Use `http://localhost:3000/...` for local work.
3. Set `QUICKBOOKS_ENABLED=true`. Leave `QBO_ENVIRONMENT=sandbox`. Intuit gives every developer account a free sandbox company (US by default).
4. In the app, go to More → Integrations → Connect QuickBooks, sign in, and pick the sandbox company. Then choose the **product/service** that invoice lines are booked to (Service or Non-inventory items only). Invoices can't sync until you do.
5. **Going live (real books)**:
   - Complete Intuit's production app assessment: questionnaire, privacy policy URL, EULA URL, host domain, and the app's launch/disconnect URLs. Point the disconnect URL at More → Integrations.
   - Then use the Production keys, set `QBO_ENVIRONMENT=production`, and set **`INTEGRATIONS_LIVE_APPROVED=true`**. Without that flag the server refuses the production host, even with production keys.

What syncs (one way, Paporwerk → QuickBooks):
- **Customers**: matched first by display name, then by email. A new customer is created only if no match is found. Existing QuickBooks customers are never edited.
- **Invoices**: sent, paid or voided ones; drafts never sync. Lines carry quantity and unit price as exact decimals.
- **Payments**: applied to the invoice. A removed payment is voided in QuickBooks.
- **Voids**: an invoice void is a QuickBooks void. **Nothing is ever deleted** in QuickBooks.

How it stays safe:
- Each write sends an idempotent `requestid`, so a retry after a lost response can't create a duplicate.
- Updates re-read the `SyncToken` first, and a stale-object error (5010) is retried once.
- 429 responses honour Retry-After. Other temporary failures back off (30 s, 1, 2, 4, 8 min; at most 6 attempts). After that, admins get a notification and the invoice shows "Sync failed — retry".
- An access token is refreshed under a database lock, so two servers can't race and burn the rotating refresh token.
- If the refresh token is rejected, the connection shows "Reconnect needed".

**Tax**: the default ("Use the tax on my invoice") marks taxable lines `TAX` and sends the invoice's tax total, so QuickBooks shows what the client saw. "Let QuickBooks calculate tax" uses QuickBooks Automated Sales Tax, and totals can then differ; a mismatch is flagged as a warning on the invoice. Taxed invoices are only supported for **US** companies; for others the sync fails with a clear message. Multi-currency invoices are refused.

**Not built**: QuickBooks webhooks / pulling changes back. The sync is push only.

## 2. Google Calendar (every plan; each person connects their own)

It uses the same Google Cloud OAuth client as Google sign-in (`GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET`).

1. Google Cloud console → APIs & Services → **Enable "Google Calendar API"**.
2. Credentials → your OAuth client → add the redirect URI `https://<your domain>/api/integrations/google-calendar/callback`.
3. OAuth consent screen → Data access → add the scope **`https://www.googleapis.com/auth/calendar.app.created`**.
   - We use it because it is the least privilege available. It lets the app create one secondary calendar ("Paporwerk Scope · Company") and manage only events on calendars it created. It cannot read anyone's other calendars.
   - It is a **sensitive** scope. Until the app is verified, users see "Google hasn't verified this app", and at most 100 test users can connect.
   - Verification needs: a privacy policy on your domain that mentions Calendar data, a verified domain, a demo video of the consent and the feature, and a written justification. Suggested justification: "We create one calendar for the user's work schedule and add, update and remove only the events in it." Expect a few days to a few weeks.
4. Set `GOOGLE_CALENDAR_ENABLED=true`.

Behaviour:
- **Connecting**:
  - Each person's upcoming assigned visits and work days are backfilled into the dedicated calendar.
  - After that, creating, editing, reassigning, cancelling or deleting events is pushed within a minute, or at once with "Sync now".
  - Cancelled events are removed from Google. Completed ones stay, titled "Completed: …".
  - Edits made in Google are overwritten by the next change in Paporwerk.
- **Disconnecting** revokes the token. The calendar is kept in the person's Google account; they can delete it there.

## 3. Test-only endpoint overrides

`QBO_OAUTH_BASE`, `QBO_API_BASE`, `GOOGLE_OAUTH_BASE` and `GOOGLE_CALENDAR_API_BASE` point the integrations at a mock server; the e2e test `tests/e2e/integrations.mjs` uses them.
- In a production build they are ignored unless `INTEGRATIONS_ALLOW_ENDPOINT_OVERRIDE=true`.
- They are never honoured for production QuickBooks.
- Never set them on Railway.
