# Online invoice payments (Stripe Connect) — setup

**Status: built, OFF.** With it off, invoices still work fully: contractors record payments by hand
(cash, check, ACH, card, other) and can save their own payment page link (More → Payments & invoices),
which shows as "Pay online" on invoices and the client invoice page.

## How it works
- Each contractor connects **their own** Stripe account (Express by default) from More → Payments &
  invoices → *Connect Stripe account*. Stripe collects their business and bank details; we never see them.
- On the client invoice page (`/invoice/<token>`), *Pay now* creates a Stripe Checkout Session **on the
  contractor's connected account** (`Stripe-Account` header) for the exact balance due. Money settles to
  the contractor; the platform takes no fee (no `application_fee_amount` is set).
- Stripe calls `POST <APP_URL>/api/payments/webhook`. The signature over the raw body is verified,
  each event id is applied once (`payment_events`), each Checkout Session can create only one payment,
  and the session must come from the invoice's own connected account (metadata alone is never trusted).
  The payment then appears on the invoice (method "Online"), and the status moves to partially paid / paid.
- Plans: online payments are a Pro / Business feature (`onlinePayments` in `src/lib/plans.ts`).

## Switching it on (test mode first)
1. In the Stripe dashboard (platform account, **test mode**): Settings → Connect → enable Connect;
   choose Express accounts; fill in the platform profile and branding.
2. Developers → Webhooks → *Add endpoint*: URL `<APP_URL>/api/payments/webhook`, **"Listen to events on
   Connected accounts"**, events: `checkout.session.completed`,
   `checkout.session.async_payment_succeeded`, `account.updated`, `charge.refunded`,
   `charge.dispute.created`, `charge.dispute.closed`. Copy its signing secret (`whsec_…`).
3. Set in Railway (or `.env`):
   ```
   INVOICE_PAYMENTS_ENABLED=true
   STRIPE_SECRET_KEY=sk_test_…            # same key as subscription billing
   STRIPE_CONNECT_WEBHOOK_SECRET=whsec_…  # from step 2 (NOT the billing webhook secret)
   STRIPE_CONNECT_ACCOUNT_TYPE=express    # or standard
   STRIPE_CONNECT_COUNTRY=US
   ```
4. Redeploy. More → Payments & invoices now shows *Connect Stripe account* (owners/admins, Pro+).
   Use Stripe's test onboarding data, then pay a sent invoice with card `4242 4242 4242 4242`.
5. Local testing of the webhook: `stripe listen --forward-connect-to localhost:3000/api/payments/webhook`
   and use the printed `whsec_` as `STRIPE_CONNECT_WEBHOOK_SECRET`.

If something is missing, the feature stays OFF and the server logs one line saying why; owners/admins
also see that reason on the settings page.

## Going live (owner decision)
- A **live** key (`sk_live_` / `rk_live_`) is refused unless `BILLING_LIVE_APPROVED=true` (same guard as
  subscription billing). Create the live-mode webhook endpoint and use its secret.
- Live events reaching a test deployment (or the reverse) are acknowledged and ignored.
- Before going live: Stripe Connect platform review, your terms of service for contractors, and who
  handles disputes/refunds (refunds are done in the contractor's own Stripe dashboard; the webhook then
  updates the invoice automatically, see below).

## Edge cases handled
- Only one Checkout Session per invoice is payable: sessions expire 60–70 minutes after creation, and
  the open one is expired in Stripe (`POST /v1/checkout/sessions/{id}/expire` on the connected account)
  when a manual payment is recorded, the invoice goes back to draft, its lines / tax change, it is
  voided, or a new session is started. "Pay now" is offered only for invoices in a 2-decimal currency
  (USD, CAD, AUD, EUR, GBP, NZD).
- A payment that still lands on a **draft** or **void** invoice (e.g. a race with the steps above) is
  recorded but keeps the invoice's status; the payment carries a "Needs review" note, the audit log
  flags it (`needsManualReview`) and owners/admins get a "Review: online payment on … invoice"
  notification so they can refund it in Stripe or send the invoice.
- Overpayment is recorded, flagged `needsManualReview`, and the notification says "overpaid by $X"
  (not "paid in full").
- **Refunds** (`charge.refunded`, cumulative): the Stripe payment is removed from the invoice with the
  reason; a partial refund replaces it with one payment for the amount kept. Balance and status are
  re-derived, owners/admins are notified, and QuickBooks is updated when connected.
- **Disputes**: `charge.dispute.created` takes the payment off the invoice while Stripe holds the funds
  (reason recorded, admins notified); `charge.dispute.closed` as *won* (or an inquiry closed without a
  chargeback) puts it back; *lost* leaves it removed.
- Disconnecting only unlinks the account from the company; the Stripe account itself is untouched.
