// The Stripe REST API over fetch (form-encoded), with no dependencies and no database: scripts/stripe-setup.js uses it
// too. src/stripe.js has the billing logic.

// Created by scripts/stripe-setup.js. The price is found by its lookup key, so no price ID needs configuring.
export const METER_EVENT_NAME = 'agentpay_usage_cents';
export const PRICE_LOOKUP_KEY = 'agentpay_usage_cents_usd';

// Pinned, so the shape of what we send and get back doesn't move with the account's default version.
const API_VERSION = '2025-09-30.clover';

// { a: { b: [ { c: 1 } ] } } -> a[b][0][c]=1, the way Stripe's API reads nested parameters.
function encode(params, prefix = '', out = new URLSearchParams()) {
  for (const [k, v] of Object.entries(params)) {
    if (v === undefined || v === null) continue;
    const key = prefix ? `${prefix}[${k}]` : k;
    if (typeof v === 'object') encode(Array.isArray(v) ? Object.fromEntries(v.entries()) : v, key, out);
    else out.append(key, String(v));
  }
  return out;
}

export async function stripe(method, path, params = {}, { idempotencyKey } = {}) {
  if (/^(sk|rk)_live_/.test(process.env.STRIPE_SECRET_KEY || '')) throw Object.assign(new Error('This demo only runs on a Stripe test key.'), { status: 500 });
  const query = encode(params).toString();
  const hasBody = method !== 'GET' && method !== 'DELETE';
  const res = await fetch(`https://api.stripe.com${path}${!hasBody && query ? `?${query}` : ''}`, {
    method,
    headers: {
      Authorization: `Bearer ${process.env.STRIPE_SECRET_KEY}`,
      'Stripe-Version': API_VERSION,
      ...(hasBody ? { 'Content-Type': 'application/x-www-form-urlencoded' } : {}),
      ...(idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : {}),
    },
    body: hasBody ? query : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const e = data.error || {};
    console.error(`Stripe ${method} ${path} failed (${res.status}): ${e.message || res.statusText}`);
    throw Object.assign(new Error(`Stripe: ${e.message || res.statusText}`), { status: 502, stripe: e });
  }
  return data;
}

