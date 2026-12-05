// Creates the Stripe objects AgentPay bills with. Safe to run again: it finds what already exists.
//   npm run stripe:setup        (reads STRIPE_SECRET_KEY from .env)
//
//   Meter    agentpay_usage_cents  sum of payload[value], customer from payload[stripe_customer_id]
//   Product  "AgentPay usage"
//   Price    1¢ per unit, monthly, metered on the meter above, lookup key agentpay_usage_cents_usd
//
// The server finds the price by its lookup key, so nothing here needs copying into .env.
import { METER_EVENT_NAME, PRICE_LOOKUP_KEY, stripe } from '../src/stripe-api.js';

const key = process.env.STRIPE_SECRET_KEY || '';
if (!/^(sk|rk)_test_/.test(key)) {
  console.error('Set STRIPE_SECRET_KEY to a test key (sk_test_… or rk_test_…) in .env first. Live keys are refused.');
  process.exit(1);
}

const meters = await stripe('GET', '/v1/billing/meters', { status: 'active', limit: 100 });
let meter = meters.data.find((m) => m.event_name === METER_EVENT_NAME);
if (meter) console.log(`Meter   ${meter.id}  (exists)`);
else {
  meter = await stripe('POST', '/v1/billing/meters', {
    display_name: 'AgentPay usage (cents)',
    event_name: METER_EVENT_NAME,
    default_aggregation: { formula: 'sum' },
    customer_mapping: { type: 'by_id', event_payload_key: 'stripe_customer_id' },
    value_settings: { event_payload_key: 'value' },
  });
  console.log(`Meter   ${meter.id}  (created)`);
}

const prices = await stripe('GET', '/v1/prices', { lookup_keys: [PRICE_LOOKUP_KEY], active: true, limit: 1, expand: ['data.product'] });
let price = prices.data[0];
if (price) console.log(`Price   ${price.id}  (exists, product ${price.product.id})`);
else {
  const product = await stripe('POST', '/v1/products', {
    name: 'AgentPay usage',
    description: 'Reads and citations of Chennai Geo Lab research by your AI agents. One unit is one US cent.',
    unit_label: 'cent',
    metadata: { agentpay: '1' },
  });
  price = await stripe('POST', '/v1/prices', {
    product: product.id,
    currency: 'usd',
    unit_amount: 1,
    nickname: 'Agent usage, per cent',
    lookup_key: PRICE_LOOKUP_KEY,
    recurring: { interval: 'month', usage_type: 'metered', meter: meter.id },
  });
  console.log(`Product ${product.id}  (created)`);
  console.log(`Price   ${price.id}  (created)`);
}

console.log('\nStripe is ready. Next: npm run stripe:listen (in its own terminal), then npm start.');
