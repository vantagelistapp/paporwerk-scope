# Billing setup (Stripe) — TEST MODE

Billing is **off** by default (`BILLING_ENABLED=false`). With it off, nothing talks to Stripe, the
Plan page says "Billing isn't switched on yet", and plans are changed by the operator script
(see "Comping a plan" below). This guide switches on **test-mode** billing only: Stripe test keys
cannot move real money. Going live is a separate, owner-approved step at the end.

## How it works (short)

- Plan page (More → Plan & usage) → owner/admin picks Solo/Pro/Business → Stripe Checkout
  (subscription, `client_reference_id` = organization id, one Stripe customer per organization,
  promotion codes allowed, automatic tax OFF) → back to the Plan page.
- "Manage billing" / "Invoices & receipts" open the Stripe Customer Portal (change plan, cancel,
  update card, download invoices).
- Stripe tells the app what happened via the webhook `<APP_URL>/api/billing/webhook`. The app
  verifies the `Stripe-Signature` header itself, stores every processed event id (a replay is a
  no-op), and keeps `organizations.plan` in sync with the subscription's price.
- Failed payment: paid features continue for a **7-day grace period** (`BILLING_GRACE_DAYS`), then
  the organization drops to Free. Paying the invoice restores the plan.
- **Nothing is ever deleted on a downgrade or cancellation.** Limits apply only to new work, exactly
  as they do today: over the project limit you can't create or re-activate projects until you
  complete/archive some, over the seat limit you can't add members; existing projects, documents,
  change orders and signatures stay readable and exportable.
- Safety: a live key (`sk_live_…` / `rk_live_…`) is **refused** (billing treated as disabled and an
  error is logged) unless `BILLING_LIVE_APPROVED=true` is also set. Live-mode events are ignored by a
  test-mode deployment and vice versa.

## 1. Stripe dashboard (TEST mode)

Make sure the **Test mode** toggle (top right of the Stripe dashboard) is ON for every step.

1. **Products → Add product**, three times. Prices must match `src/lib/plans.ts`:
   | Product  | Price (recurring, monthly, USD) |
   |----------|---------------------------------|
   | Solo     | $29.00                          |
   | Pro      | $59.00                          |
   | Business | $99.00                          |
   Optional: add a yearly price to any product for annual billing.
2. Open each product and copy its **price id** (`price_…`), not the product id.
3. **Developers → API keys** → copy the **Secret key** (`sk_test_…`).
4. **Settings → Billing → Customer portal** → turn on: update payment method, view invoice history,
   cancel subscriptions (at end of period recommended), switch plans (add the three products).
   Click **Save** — the portal won't open until this has been saved once.
5. **Developers → Webhooks → Add endpoint**
   - URL: `<APP_URL>/api/billing/webhook` (e.g. `https://scope.example.com/api/billing/webhook`)
   - Events:
     - `checkout.session.completed`
     - `customer.subscription.created`
     - `customer.subscription.updated`
     - `customer.subscription.deleted`
     - `invoice.paid`
     - `invoice.payment_failed`
   - API version: the newest is fine (the app reads both the old and the 2025 "basil" shapes; it
     pins `Stripe-Version: 2025-03-31.basil` on its own requests).
   - After saving, click **Reveal** under "Signing secret" and copy it (`whsec_…`).

## 2. Railway variables (web service, and the worker service if you run one)

```
BILLING_ENABLED=true
STRIPE_SECRET_KEY=sk_test_…
STRIPE_WEBHOOK_SECRET=whsec_…
STRIPE_PRICE_SOLO=price_…
STRIPE_PRICE_PRO=price_…
STRIPE_PRICE_BUSINESS=price_…
# optional
STRIPE_PRICE_SOLO_ANNUAL=price_…
STRIPE_PRICE_PRO_ANNUAL=price_…
STRIPE_PRICE_BUSINESS_ANNUAL=price_…
STRIPE_TRIAL_DAYS=0          # e.g. 14 for a free trial on new subscriptions
BILLING_GRACE_DAYS=7
```

`APP_URL` must already be the public https URL (it builds the Checkout success/cancel and portal
return links). Do **not** set `BILLING_LIVE_APPROVED`.

If something is missing, billing stays off and owners/admins see "Billing is being set up" with the
missing piece named on the Plan page; the server log says `[billing] … billing stays OFF: <reason>`.

## 3. Test it

1. Sign in as an organization **owner** → More → Plan & usage. You should see a "Test mode" badge and
   Choose Solo/Pro/Business buttons.
2. Choose Pro → Stripe Checkout. Card **4242 4242 4242 4242**, any future expiry, any CVC, any ZIP.
3. You return to the Plan page with "Stripe has your checkout…". Within seconds the plan shows
   **Pro · Active · Renews on …** (refresh if needed). Change orders / share links / e-signatures unlock.
4. **Manage billing** → portal: switch to Business (plan updates), cancel (page shows "Cancels on …";
   at period end Stripe deletes the subscription and the org drops to Free, data kept).
5. Failure path: in the portal set the card to **4000 0000 0000 0341** (attaches, then fails on
   charge); or use Stripe's test clocks to advance to renewal. The page shows a red "payment didn't go
   through — update your card by <date>" banner; after the grace period the org moves to Free.
6. Webhook deliveries: Developers → Webhooks → your endpoint → every delivery should be `200`.
   A `400` means the signing secret doesn't match; `503` means billing is off on the server.

### Optional: Stripe CLI (local development)

```
stripe login
stripe listen --forward-to localhost:3000/api/billing/webhook
# copy the whsec_… it prints into STRIPE_WEBHOOK_SECRET for your local server
stripe trigger checkout.session.completed
```

## Comping a plan (works with billing on or off)

Operator-only, from a shell with `DATABASE_URL` pointing at the production database (e.g. `railway run`):

```
npx tsx scripts/set-plan.ts <orgId> <free|solo|pro|business>
```

This sets the plan, marks it as operator-set (the Plan page shows "Complimentary" / "nothing to
pay"), and writes an `organization.plan_change` audit event. It refuses if the org has a live Stripe
subscription (the next webhook would overwrite the change) unless you add `--force`; cancel the
subscription in Stripe first instead. Find an org id with
`select id, name, plan from organizations where name ilike '%acme%';`.

A comped org (operator-set, any plan but Free) can't start Stripe Checkout — the Plan page says
"Your plan is complimentary". To let it buy a plan itself, clear the comp with
`npx tsx scripts/set-plan.ts <orgId> free`.

Billing safety rules (enforced in `src/server/billing/index.ts`):
- Before a new Checkout Session, the org's previous open session is expired and Stripe is asked for
  any live subscription of the customer (refused if one exists).
- If a second checkout still completes while the org has a live subscription, the org is NOT
  re-pointed: a `billing.duplicate_subscription` audit event is written and the newer subscription
  is cancelled via the API (`billing.duplicate_subscription_canceled`). If that cancel fails, a
  `billing.duplicate_subscription_review` event (`needsManualReview: true`) is written and an error
  logged — cancel/refund it by hand in the Stripe dashboard.
- `customer.subscription.*` events re-fetch the subscription from Stripe and apply its current
  state (a transient fetch failure returns 500 so Stripe retries).
- `STRIPE_TRIAL_DAYS` applies only to an org's first ever subscription (`first_subscribed_at`).

Why a script and not an in-app "operator" screen (e.g. `OPERATOR_EMAILS`)? It needs no new
privileged web surface that could be abused if an account were compromised, is already audited, and
comps are rare. An in-app admin screen can be added later if comps become frequent.

## Going live (requires your approval)

Do not do this until you've decided to charge real customers. Checklist:

1. Decide final prices; update `src/lib/plans.ts` (pricing page and Plan page read from it) and the
   terms page ("Early access: paid plans are not yet billed …" must be rewritten).
2. Activate the Stripe account (business details, bank account) and decide on tax (Stripe Tax is off
   in this integration: `automatic_tax[enabled]=false`).
3. In **live** mode repeat step 1 (products/prices, customer portal, webhook endpoint) — test and live
   objects are separate, so all ids and the signing secret change.
4. Railway: replace `STRIPE_SECRET_KEY` (`sk_live_…`), `STRIPE_WEBHOOK_SECRET` and all
   `STRIPE_PRICE_*` with the live values, **and** set `BILLING_LIVE_APPROVED=true`. Without that last
   variable the app refuses the live key and billing stays off.
5. Make one real purchase with your own card, refund it in Stripe, and confirm the plan sync and the
   cancellation path.
