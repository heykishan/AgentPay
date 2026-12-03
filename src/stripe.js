// Stripe seam. NOT WIRED: the payment flow is still being decided (see stripe.md).
//
// Every charged read or cite is marked meter_status = 'queued' in the ledger. When the flow is settled,
// replace queueMeterEvent() with a call to Stripe Billing meter events, e.g.
//
//   await stripe.billing.meterEvents.create({
//     event_name: 'agentpay_usage_cents',
//     identifier: event.id,                       // our ledger id, so retries can't double count
//     payload: { stripe_customer_id: owner.stripe_customer_id, value: String(event.amount_cents) },
//   });
//
// then mark the row 'sent'. Both options in stripe.md (credit burn-down and pay as you go) use this meter.

export const stripeConfigured = () => Boolean(process.env.STRIPE_SECRET_KEY);

export function meterStatusFor(amountCents) {
  return amountCents > 0 ? 'queued' : 'n/a';
}
