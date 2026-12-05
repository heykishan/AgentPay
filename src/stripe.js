// Stripe: Checkout (subscription) + Billing meter + billing thresholds. See "Stripe plan" in CLAUDE.md.
//
// With STRIPE_SECRET_KEY set ("live" in the app's terms; always a test key here), each step below talks to Stripe.
// Without it, each one plays Stripe's part locally ("demo mode"), so the demo still runs offline.
//
//   createCheckoutSession  Owner sign-up, card step. A Checkout Session (mode=subscription) on the metered price, for a
//                          Customer we create with the owner's company name and email. $0 today. Demo: a stand-in page
//                          at /owner/checkout that redirects back to the same URLs.
//   syncCheckoutSession    checkout.session.completed (and the success page, in case the webhook is late): stores the
//                          customer, subscription and card on the owner, turns billing on, and sets the threshold.
//   ensureThresholds       customer.subscription.created: Checkout can't set billing_thresholds, so we add them here.
//   flushMeter             Every charged read or cite is written to the ledger as meter_status = 'queued'. After each
//                          request, queued rows become meter events (value = cents, identifier = events.id, so a retry
//                          can't count twice) and are marked 'sent'.
//   chargeIfDue            Bills the usage as soon as it reaches the threshold (see below for why Stripe's own threshold
//                          isn't enough on stage): charges Stripe's draft threshold invoice now, or resets the
//                          subscription's billing cycle to now so Stripe invoices the usage and charges the saved card
//                          at once. Demo: settles the usage as a stand-in card charge (0341 fails).
//   invoice.paid           The threshold invoice was charged to the card: the usage it covered becomes 'settled', and
//                          a card charge row lands in the owner's and creator's views.
//   invoice.payment_failed The threshold charge failed: the owner's agents are paused (the failure case).
//
// Every Stripe call is a form-encoded fetch, and webhook signatures are checked with node:crypto, so there are no
// dependencies.
import crypto from 'node:crypto';
import { one, all, run, tx } from './db.js';
import { METER_EVENT_NAME, PRICE_LOOKUP_KEY, stripe } from './stripe-api.js';
import { bus, newId, now, fmt } from './util.js';

export { stripe };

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

let pricePromise = null;
async function usagePriceId() {
  if (process.env.STRIPE_PRICE_ID) return process.env.STRIPE_PRICE_ID;
  pricePromise ??= stripe('GET', '/v1/prices', { lookup_keys: [PRICE_LOOKUP_KEY], active: true, limit: 1 })
    .then(({ data }) => {
      if (!data[0]) throw Object.assign(new Error('No AgentPay usage price in Stripe yet. Run: npm run stripe:setup'), { status: 503 });
      return data[0].id;
    })
    .catch((err) => {
      pricePromise = null;
      throw err;
    });
  return pricePromise;
}

const realCustomer = (id) => (id && id.startsWith('cus_') && !id.startsWith('cus_demo') ? id : null);
const ownerByCustomer = (customerId) => (customerId ? one('SELECT * FROM owners WHERE stripe_customer_id = ?', customerId) : null);

// ---------- 1. Checkout ----------

// Returns { id, url } for the card step. The owner's browser goes to `url`. `origin` makes the return URLs absolute.
export async function createCheckoutSession(owner, { origin } = {}) {
  if (!stripeConfigured()) {
    const id = newId('cs_demo');
    run('UPDATE owners SET checkout_session_id = ? WHERE id = ?', id, owner.id);
    return { id, url: `/owner/checkout?session=${encodeURIComponent(id)}` };
  }
  const base = (process.env.PUBLIC_URL || origin || '').replace(/\/$/, '');
  const price = await usagePriceId();

  // The customer is the overseas company. India exports need its name and billing address on file: we set the name,
  // and Checkout collects the address and saves it to the customer.
  let customer = realCustomer(owner.stripe_customer_id);
  const details = { name: owner.name, email: owner.email, description: 'Agent owner (AgentPay)', metadata: { owner_id: String(owner.id) } };
  if (customer) await stripe('POST', `/v1/customers/${customer}`, details);
  else {
    customer = (await stripe('POST', '/v1/customers', details)).id;
    run('UPDATE owners SET stripe_customer_id = ? WHERE id = ?', customer, owner.id);
  }

  const session = await stripe('POST', '/v1/checkout/sessions', {
    mode: 'subscription',
    customer,
    client_reference_id: String(owner.id),
    line_items: [{ price }],
    payment_method_types: ['card'],
    billing_address_collection: 'required',
    customer_update: { address: 'auto' },
    subscription_data: {
      // Classic billing mode: billing thresholds are a classic-mode feature, and API versions from 2025-09-30 default
      // new subscriptions to flexible.
      billing_mode: { type: 'classic' },
      description: "Your AI agents' reads and citations of Chennai Geo Lab research, billed by usage",
      metadata: { owner_id: String(owner.id), agentpay: '1' },
    },
    custom_text: {
      submit: { message: `Nothing is charged today. Your agent's reads and citations add up, and this card is charged each time they reach ${fmt(BILLING_THRESHOLD_CENTS)}.` },
    },
    metadata: { owner_id: String(owner.id) },
    success_url: base + CHECKOUT_SUCCESS_URL,
    cancel_url: base + CHECKOUT_CANCEL_URL,
  });
  run('UPDATE owners SET checkout_session_id = ? WHERE id = ?', session.id, owner.id);
  return { id: session.id, url: session.url };
}

// checkout.session.completed. `card` is { brand, last4 }.
export function onCheckoutCompleted({ ownerId, customerId, subscriptionId, card }) {
  run(
    `UPDATE owners SET stripe_customer_id = ?, stripe_subscription_id = ?, card_brand = ?, card_last4 = ?,
       billing_status = 'active', checkout_session_id = NULL WHERE id = ?`,
    customerId, subscriptionId, card.brand, card.last4, ownerId,
  );
  bus.emit('activity', { type: 'owner', owner_id: ownerId });
}

// Reads a Checkout Session back from Stripe and, once it's complete, records it on the owner. Safe to call twice: the
// webhook and the success page both call it, and whichever comes first does the work.
export async function syncCheckoutSession(sessionId) {
  const s = await stripe('GET', `/v1/checkout/sessions/${encodeURIComponent(sessionId)}`, { expand: ['subscription.default_payment_method'] });
  if (s.mode !== 'subscription' || s.status !== 'complete' || !s.subscription) return { complete: false };
  const owner = one('SELECT * FROM owners WHERE id = ?', Number(s.client_reference_id || s.metadata?.owner_id));
  const sub = s.subscription;
  // Only a session this copy of the app opened (the local server and a deploy share one Stripe account and owner IDs).
  if (!owner || (owner.checkout_session_id !== s.id && owner.stripe_subscription_id !== sub.id)) return { complete: false };
  let card = sub.default_payment_method?.card;
  if (!card) card = (await stripe('GET', '/v1/payment_methods', { customer: s.customer, type: 'card', limit: 1 })).data[0]?.card;
  if (owner.billing_status !== 'active' || owner.stripe_subscription_id !== sub.id) {
    onCheckoutCompleted({ ownerId: owner.id, customerId: s.customer, subscriptionId: sub.id, card: { brand: card?.brand || 'card', last4: card?.last4 || '····' } });
  }
  await ensureThresholds(sub);
  return { complete: true };
}

// customer.subscription.created: invoice (and charge the card) each time usage reaches the threshold.
export async function ensureThresholds(sub) {
  if (sub.billing_thresholds?.amount_gte === BILLING_THRESHOLD_CENTS) return;
  if (sub.metadata?.agentpay !== '1' || ['canceled', 'incomplete_expired'].includes(sub.status)) return;
  await stripe('POST', `/v1/subscriptions/${sub.id}`, { billing_thresholds: { amount_gte: BILLING_THRESHOLD_CENTS, reset_billing_cycle_anchor: false } });
}

// ---------- 2. Meter ----------

let flushing = null;

// Sends every queued charge as a meter event. One flush at a time; a flush picks up rows queued while it ran.
export function flushMeter() {
  if (!stripeConfigured()) return Promise.resolve(0);
  flushing ??= sendQueued().finally(() => {
    flushing = null;
  });
  return flushing;
}

async function sendQueued() {
  let sent = 0;
  for (let round = 0; round < 10; round++) {
    const rows = all(
      `SELECT events.id, events.amount_cents, events.created_at, owners.stripe_customer_id AS customer
       FROM events JOIN agents ON agents.id = events.agent_id JOIN owners ON owners.id = agents.owner_id
       WHERE events.meter_status = 'queued' AND events.kind IN ('read','cite') AND events.amount_cents > 0
         AND owners.stripe_subscription_id IS NOT NULL
       ORDER BY events.created_at LIMIT 25`,
    ).filter((r) => realCustomer(r.customer));
    if (!rows.length) break;
    for (const r of rows) {
      try {
        await stripe('POST', '/v1/billing/meter_events', {
          event_name: METER_EVENT_NAME,
          identifier: r.id,
          timestamp: Math.floor(r.created_at / 1000),
          payload: { stripe_customer_id: r.customer, value: r.amount_cents },
        });
      } catch (err) {
        // Stripe already has this identifier: an earlier attempt got through.
        if (!/identifier/i.test(err.stripe?.message || '')) throw err;
      }
      run("UPDATE events SET meter_status = 'sent' WHERE id = ? AND meter_status = 'queued'", r.id);
      sent++;
    }
  }
  return sent;
}

// ---------- 3. Charge at the threshold ----------
// Every subscription carries Stripe's billing threshold (ensureThresholds), but Stripe's threshold invoice is created as
// a draft and only finalized and charged about an hour later: too slow for a demo. So the app watches too. Once an
// owner's metered, uncharged usage reaches the threshold:
//   1. An invoice Stripe has already cut for it (the threshold's draft, or an earlier cut never charged) is finalized
//      and charged to the card now.
//   2. Otherwise, once Stripe has counted all of the usage (its upcoming invoice shows at least what we sent), the app
//      resets the subscription's billing cycle to now: Stripe invoices that usage and charges the card in a few seconds.
// invoice.paid then settles it. Waiting for Stripe's count matters: usage that reaches Stripe after an invoice is cut,
// but is dated inside that invoice's period, is never billed. Meter events take about a minute to be counted.
// Every charge is made off-session (the owner isn't there). On-session, this Indian account asks for 3D Secure even on
// 4242, and the invoice stays open.
const CHECK_EVERY_MS = 10_000;
const lastCheck = new Map(); // owner id -> time of the last Stripe check
let ticking = false; // true when a long-running server checks on a timer (startBillingTicker)
let charging = null;

export function chargeIfDue() {
  charging ??= (stripeConfigured() ? checkOwners() : chargeDemoOwners()).finally(() => {
    charging = null;
  });
  return charging;
}

async function checkOwners() {
  const due = all(
    `SELECT owners.id, owners.stripe_customer_id AS customer, owners.stripe_subscription_id AS sub, SUM(events.amount_cents) AS sent
     FROM events JOIN agents ON agents.id = events.agent_id JOIN owners ON owners.id = agents.owner_id
     WHERE events.meter_status = 'sent' AND owners.billing_status = 'active' AND owners.stripe_subscription_id IS NOT NULL
     GROUP BY owners.id HAVING sent >= ?`,
    BILLING_THRESHOLD_CENTS,
  );
  for (const o of due) {
    if (!realCustomer(o.customer) || now() - (lastCheck.get(o.id) || 0) < CHECK_EVERY_MS) continue;
    lastCheck.set(o.id, now());
    try {
      await chargeOwner(o);
    } catch (err) {
      console.error(`Billing: charging owner ${o.id} failed: ${err.message}`);
    }
  }
}

async function chargeOwner(o) {
  // 1. Usage Stripe has already invoiced but not charged. An open invoice that was tried and failed is left alone:
  //    invoice.payment_failed has paused the owner's agents.
  const { data } = await stripe('GET', '/v1/invoices', { subscription: o.sub, limit: 10 });
  const waiting = data.filter((i) => i.amount_due > 0 && (i.status === 'draft' || (i.status === 'open' && !i.attempt_count)));
  for (const inv of waiting) await collect(inv);
  if (waiting.length) return;

  // 2. Cut an invoice now. Once it's cut, the new period starts empty while the billed rows stay 'sent' until
  //    invoice.paid, so this can't pass twice for the same usage.
  const preview = await stripe('POST', '/v1/invoices/create_preview', { subscription: o.sub });
  if (preview.amount_due < o.sent) return; // Stripe is still counting: look again shortly
  await stripe('POST', `/v1/subscriptions/${o.sub}`, { billing_cycle_anchor: 'now', proration_behavior: 'none', off_session: true });
  console.log(`Billing: usage of ${fmt(preview.amount_due)} reached ${fmt(BILLING_THRESHOLD_CENTS)}; charged owner ${o.id}'s card.`);
}

// Finalizes an invoice if it's still a draft, then charges the saved card for it.
async function collect(inv) {
  if (inv.status === 'draft') inv = await stripe('POST', `/v1/invoices/${inv.id}/finalize`, { auto_advance: true });
  if (inv.status !== 'open') return;
  try {
    await stripe('POST', `/v1/invoices/${inv.id}/pay`, { off_session: true });
    console.log(`Billing: charged ${fmt(inv.amount_due)} for invoice ${inv.id} (${inv.billing_reason}).`);
  } catch (err) {
    if (err.stripe?.type !== 'card_error') throw err; // a decline: invoice.payment_failed pauses the agents
  }
}

// Demo mode (no Stripe key): play Stripe's part. Once an owner's charged usage reaches the threshold, it's "metered"
// and invoiced in one go, and the stand-in card is charged: 0341 fails (the agents pause), any other card pays.
async function chargeDemoOwners() {
  const due = all(
    `SELECT owners.id, owners.stripe_customer_id AS customer, owners.card_last4, SUM(events.amount_cents) AS usage
     FROM events JOIN agents ON agents.id = events.agent_id JOIN owners ON owners.id = agents.owner_id
     WHERE events.meter_status IN ('queued','sent') AND events.kind IN ('read','cite') AND events.amount_cents > 0
       AND owners.billing_status = 'active'
     GROUP BY owners.id HAVING usage >= ?`,
    BILLING_THRESHOLD_CENTS,
  );
  for (const o of due) {
    if (realCustomer(o.customer)) continue; // a real Stripe customer is never charged by the stand-in
    run(
      `UPDATE events SET meter_status = 'sent' WHERE meter_status = 'queued' AND amount_cents > 0
         AND agent_id IN (SELECT id FROM agents WHERE owner_id = ?)`,
      o.id,
    );
    const inv = { id: newId('in_demo'), customer: o.customer, amount_due: o.usage, billing_reason: 'subscription_threshold' };
    if (o.card_last4 === '0341') onInvoiceFailed(inv);
    else onInvoicePaid({ ...inv, amount_paid: o.usage });
    console.log(`Billing (demo): usage of ${fmt(o.usage)} reached ${fmt(BILLING_THRESHOLD_CENTS)}; the demo card ${o.card_last4 === '0341' ? 'was declined' : 'was charged'}.`);
  }
}

// A long-running server checks every few seconds, so a charge doesn't wait for the next request. Without one
// (serverless), each request checks instead: the pages poll every 2 seconds.
export function startBillingTicker(ms = 5000) {
  if (ticking) return;
  ticking = true;
  setInterval(() => chargeIfDue().catch((err) => console.error(`Billing check failed: ${err.message}`)), ms).unref();
}
export const billingTicking = () => ticking;

// ---------- 4. Webhooks ----------

// Checks the Stripe-Signature header against the raw body. STRIPE_WEBHOOK_SECRET may hold several secrets,
// comma-separated (the Stripe CLI's for local forwarding, and a Dashboard endpoint's for a deployed site).
export function verifyWebhook(raw, header, toleranceSec = 300) {
  const secrets = (process.env.STRIPE_WEBHOOK_SECRET || '').split(',').map((s) => s.trim()).filter(Boolean);
  if (!secrets.length) throw Object.assign(new Error('STRIPE_WEBHOOK_SECRET is not set'), { status: 500 });
  let t = null;
  const sigs = [];
  for (const part of String(header || '').split(',')) {
    const [k, v] = part.split('=');
    if (k === 't') t = v;
    else if (k === 'v1' && v) sigs.push(v);
  }
  const bad = (msg) => Object.assign(new Error(msg), { status: 400 });
  if (!t || !sigs.length) throw bad('Missing Stripe-Signature');
  const valid = secrets.some((secret) => {
    const expected = Buffer.from(crypto.createHmac('sha256', secret).update(`${t}.${raw}`, 'utf8').digest('hex'));
    return sigs.some((s) => s.length === expected.length && crypto.timingSafeEqual(Buffer.from(s), expected));
  });
  if (!valid) throw bad('Bad webhook signature');
  if (Math.abs(now() / 1000 - Number(t)) > toleranceSec) throw bad('Webhook timestamp outside the tolerance');
  return JSON.parse(raw);
}

// Handles a verified event once. A repeat delivery of the same event ID is skipped.
export async function handleWebhook(event) {
  if (one('SELECT 1 AS x FROM stripe_events WHERE id = ?', event.id)) return { duplicate: true };
  const o = event.data?.object || {};
  switch (event.type) {
    case 'checkout.session.completed':
      if (o.mode === 'subscription') await syncCheckoutSession(o.id);
      break;
    case 'customer.subscription.created':
      await ensureThresholds(o);
      break;
    case 'invoice.paid':
      onInvoicePaid(o);
      break;
    case 'invoice.payment_failed':
      onInvoiceFailed(o);
      break;
  }
  run('INSERT OR IGNORE INTO stripe_events (id, type, received_at) VALUES (?, ?, ?)', event.id, event.type, now());
  return { handled: true };
}

function recordInvoice(inv, owner, status, events) {
  const row = { id: inv.id, owner_id: owner.id, status, amount_cents: status === 'paid' ? inv.amount_paid : inv.amount_due, events, url: inv.hosted_invoice_url || null, billing_reason: inv.billing_reason || null, created_at: now() };
  run(
    `INSERT INTO invoices (id, owner_id, status, amount_cents, events, url, billing_reason, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET status = excluded.status, amount_cents = excluded.amount_cents, events = excluded.events, url = excluded.url, created_at = excluded.created_at`,
    row.id, row.owner_id, row.status, row.amount_cents, row.events, row.url, row.billing_reason, row.created_at,
  );
  return row;
}

// The threshold invoice was paid. Its amount is the usage Stripe metered, in cents, so the oldest sent rows that add up
// to it are the ones it covered: mark them settled.
function onInvoicePaid(inv) {
  const owner = ownerByCustomer(inv.customer);
  if (!owner || !inv.amount_paid) return; // the $0 invoice at sign-up, or not ours
  const rows = all(
    `SELECT events.id, events.amount_cents FROM events JOIN agents ON agents.id = events.agent_id
     WHERE agents.owner_id = ? AND events.meter_status = 'sent' ORDER BY events.created_at`,
    owner.id,
  );
  let left = inv.amount_paid;
  const ids = [];
  for (const r of rows) {
    if (r.amount_cents > left) break;
    left -= r.amount_cents;
    ids.push(r.id);
  }
  const row = tx(() => {
    for (const id of ids) run("UPDATE events SET meter_status = 'settled' WHERE id = ?", id);
    if (owner.billing_status === 'past_due') run("UPDATE owners SET billing_status = 'active' WHERE id = ?", owner.id);
    return recordInvoice(inv, owner, 'paid', ids.length);
  });
  bus.emit('activity', { type: 'billing', invoice: { ...row, owner_name: owner.name, card: { brand: owner.card_brand, last4: owner.card_last4 } } });
}

// The threshold charge failed: stop spending until the owner sorts out their card.
function onInvoiceFailed(inv) {
  const owner = ownerByCustomer(inv.customer);
  if (!owner) return;
  const row = tx(() => {
    run("UPDATE agents SET status = 'paused' WHERE owner_id = ?", owner.id);
    run("UPDATE owners SET billing_status = 'past_due' WHERE id = ?", owner.id);
    return recordInvoice(inv, owner, 'failed', 0);
  });
  bus.emit('activity', { type: 'billing', invoice: { ...row, owner_name: owner.name, card: { brand: owner.card_brand, last4: owner.card_last4 } } });
}
