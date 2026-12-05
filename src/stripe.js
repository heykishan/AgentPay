// Stripe seam. NOT WIRED yet. Plan: Checkout (subscription) + Billing meter + billing thresholds (see CLAUDE.md).
//
// Each Stripe step already has a function here, and it is called from the place it will be called from once Stripe
// is wired. Until then each one plays Stripe's part locally ("demo mode"):
//
//   createCheckoutSession  Owner sign-up, card step. Wired: POST /v1/checkout/sessions with mode=subscription,
//                          line_items[0][price]=<metered price>, customer_email, client_reference_id=<owner id>,
//                          success_url and cancel_url below (made absolute). Demo: a stand-in page at /owner/checkout
//                          that redirects back to the same URLs.
//   onCheckoutCompleted    The checkout.session.completed webhook. Stores the customer, subscription and card on the
//                          owner and turns billing on. Demo: the stand-in page's "Save card" calls it.
//                          Wired, the customer.subscription.created handler then sets
//                          billing_thresholds[amount_gte] = BILLING_THRESHOLD_CENTS on the subscription.
//   meterStatusFor         Every charged read or cite is marked meter_status = 'queued' in the ledger. Wired, send it as
//                          a meter event, then mark the row 'sent':
//
//     POST /v1/billing/meter_events
//       event_name=agentpay_usage_cents, identifier=<events.id>  (so a retry can't count twice),
//       payload[stripe_customer_id]=<owner.stripe_customer_id>, payload[value]=<amount_cents>
//
//                          and 'settled' when the threshold invoice's invoice.paid webhook arrives. The creator's
//                          balance shows the queued/sent part as "pending" until then.
import { run } from './db.js';
import { bus, newId } from './util.js';

export const stripeConfigured = () => Boolean(process.env.STRIPE_SECRET_KEY);

// Usage is invoiced, and the card charged, each time it reaches this amount ($1 for the demo, $5 in production).
export const BILLING_THRESHOLD_CENTS = Number(process.env.BILLING_THRESHOLD_CENTS) || 100;

// Where Checkout sends the owner back. {CHECKOUT_SESSION_ID} is Stripe's own placeholder.
export const CHECKOUT_SUCCESS_URL = '/owner/signup?session_id={CHECKOUT_SESSION_ID}';
export const CHECKOUT_CANCEL_URL = '/owner/signup?canceled=1';

// The stand-in checkout offers Stripe's test cards by name. Nobody types a card number.
export const TEST_CARDS = [
  { id: '4242', brand: 'visa', last4: '4242', outcome: 'succeeds', declined: false },
  { id: '0341', brand: 'visa', last4: '0341', outcome: 'saves, but later charges fail', declined: false },
  { id: '0002', brand: 'visa', last4: '0002', outcome: 'is declined', declined: true },
];

export function meterStatusFor(amountCents) {
  return amountCents > 0 ? 'queued' : 'n/a';
}

// Returns { id, url } for the card step. The owner's browser goes to `url`.
export function createCheckoutSession(owner) {
  if (stripeConfigured()) {
    throw Object.assign(new Error('Stripe Checkout is not wired yet: implement createCheckoutSession in src/stripe.js, or unset STRIPE_SECRET_KEY to use the demo checkout.'), { status: 501 });
  }
  const id = newId('cs_demo');
  run('UPDATE owners SET checkout_session_id = ? WHERE id = ?', id, owner.id);
  return { id, url: `/owner/checkout?session=${encodeURIComponent(id)}` };
}

// checkout.session.completed. `card` is { brand, last4 } (wired: from the subscription's default payment method).
export function onCheckoutCompleted({ ownerId, customerId, subscriptionId, card }) {
  run(
    `UPDATE owners SET stripe_customer_id = ?, stripe_subscription_id = ?, card_brand = ?, card_last4 = ?,
       billing_status = 'active', checkout_session_id = NULL WHERE id = ?`,
    customerId, subscriptionId, card.brand, card.last4, ownerId,
  );
  bus.emit('activity', { type: 'owner', owner_id: ownerId });
}
