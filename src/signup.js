// Agent owner sign-up: 1. wallet limit, 2. card (Stripe Checkout), 3. agent setup.
// The wallet limit is the agent's monthly cap (the owner page shows one agent). The card step goes through the
// Checkout seam in src/stripe.js, which is a local stand-in until Stripe is wired.
import { one, run } from './db.js';
import { DEMO_OWNER_ID, createAgent, ownerPublic } from './dashboards.js';
import { PUBLISHER } from './gateway.js';
import {
  BILLING_THRESHOLD_CENTS, CHECKOUT_CANCEL_URL, CHECKOUT_SUCCESS_URL, TEST_CARDS,
  createCheckoutSession, onCheckoutCompleted, stripeConfigured, syncCheckoutSession,
} from './stripe.js';
import { bus, newId, now } from './util.js';

const MAX_CENTS = 10_000_000;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const ok = (body) => ({ status: 200, body });
const fail = (status, error, message) => ({ status, body: { error, message } });

const ownerRow = (ownerId) => one('SELECT * FROM owners WHERE id = ?', ownerId);

// The owner's first agent, created if they have none (the seeded demo owner already has Atlas).
function firstAgent(ownerId) {
  const a = one('SELECT * FROM agents WHERE owner_id = ? ORDER BY id LIMIT 1', ownerId);
  if (a) return a;
  createAgent({ name: 'My agent' }, ownerId);
  return one('SELECT * FROM agents WHERE owner_id = ? ORDER BY id LIMIT 1', ownerId);
}

export const isOnboarded = (ownerId = DEMO_OWNER_ID) => Boolean(ownerRow(ownerId)?.onboarded_at);

export function signupState(ownerId = DEMO_OWNER_ID) {
  const o = ownerRow(ownerId);
  const a = firstAgent(ownerId);
  const owner = ownerPublic(o);
  return {
    owner,
    agent: {
      id: a.id, name: a.name, purpose: a.purpose, api_key: a.api_key,
      limits: { item_cents: a.cap_item_cents, answer_cents: a.cap_answer_cents, month_cents: a.cap_month_cents },
    },
    threshold_cents: BILLING_THRESHOLD_CENTS,
    stripe_mode: stripeConfigured() ? 'live' : 'demo',
    // Where to resume. The page moves from wallet to card itself, and back to card after a canceled checkout.
    step: owner.onboarded ? 'done' : owner.card ? 'agent' : 'wallet',
  };
}

const cents = (v) => (v === '' || v == null || Number.isNaN(Number(v)) ? null : Math.round(Number(v)));

// Step 1: who's paying, and the most the agent may spend in a month.
export function saveWallet(body, ownerId = DEMO_OWNER_ID) {
  const name = typeof body.name === 'string' ? body.name.trim().slice(0, 80) : '';
  const email = typeof body.email === 'string' ? body.email.trim().slice(0, 120) : '';
  const month = cents(body.month_cents);
  if (!name) return fail(400, 'name_required', 'Enter your company name.');
  if (!EMAIL.test(email)) return fail(400, 'email_required', 'Enter a billing email.');
  if (month == null || month < 100 || month > MAX_CENTS) return fail(400, 'invalid_limit', 'Set a monthly wallet limit of at least $1.00.');
  const a = firstAgent(ownerId);
  run('UPDATE owners SET name = ?, email = ? WHERE id = ?', name, email, ownerId);
  run('UPDATE agents SET cap_month_cents = ? WHERE id = ?', month, a.id);
  bus.emit('activity', { type: 'owner', owner_id: ownerId });
  return ok(signupState(ownerId));
}

// Step 2: open Checkout to save a card. Returns { url } for the browser to go to. `origin` is this site's
// scheme://host, which Stripe needs to send the owner back.
export async function startCheckout({ origin } = {}, ownerId = DEMO_OWNER_ID) {
  const o = ownerRow(ownerId);
  if (!o.email) return fail(409, 'wallet_required', 'Set your wallet limit first.');
  const session = await createCheckoutSession(o, { origin });
  return ok({ id: session.id, url: session.url });
}

// Back from Stripe Checkout: confirm the session with Stripe, in case its webhook hasn't arrived yet. The webhook does
// the same, so whichever comes first saves the card.
export async function confirmCheckout(sessionId, ownerId = DEMO_OWNER_ID) {
  if (!stripeConfigured()) return ok(signupState(ownerId));
  if (typeof sessionId !== 'string' || !sessionId.startsWith('cs_')) return fail(400, 'session_required', 'Missing checkout session.');
  await syncCheckoutSession(sessionId);
  return ok(signupState(ownerId));
}

const ownerBySession = (sessionId) => (sessionId ? one('SELECT * FROM owners WHERE checkout_session_id = ?', sessionId) : null);

// Demo only: what the stand-in checkout page shows.
export function demoCheckout(sessionId) {
  const o = ownerBySession(sessionId);
  if (!o) return fail(404, 'session_expired', 'This checkout has expired. Go back and try again.');
  return ok({
    id: sessionId,
    owner: { name: o.name, email: o.email },
    seller: PUBLISHER,
    product: 'AgentPay usage',
    due_today_cents: 0,
    threshold_cents: BILLING_THRESHOLD_CENTS,
    month_cents: firstAgent(o.id).cap_month_cents,
    cards: TEST_CARDS.map(({ id, brand, last4, outcome }) => ({ id, brand, last4, outcome })),
    cancel_url: CHECKOUT_CANCEL_URL,
  });
}

// Demo only: "Save card" on the stand-in page. Does what the checkout.session.completed webhook will do.
export function completeDemoCheckout(sessionId, cardId) {
  if (stripeConfigured()) return fail(409, 'stripe_connected', 'Stripe is connected, so cards are saved through Stripe Checkout.');
  const o = ownerBySession(sessionId);
  if (!o) return fail(404, 'session_expired', 'This checkout has expired. Go back and try again.');
  const card = TEST_CARDS.find((c) => c.id === cardId);
  if (!card) return fail(400, 'card_required', 'Choose a test card.');
  if (card.declined) return fail(402, 'card_declined', 'Your card was declined. Try another card.');
  onCheckoutCompleted({ ownerId: o.id, customerId: newId('cus_demo'), subscriptionId: newId('sub_demo'), card });
  return ok({ redirect: CHECKOUT_SUCCESS_URL.replace('{CHECKOUT_SESSION_ID}', encodeURIComponent(sessionId)) });
}

// Step 3: name the agent and set its per-item and per-answer limits. Finishes sign-up.
export function saveAgent(body, ownerId = DEMO_OWNER_ID) {
  const o = ownerRow(ownerId);
  if (o.billing_status !== 'active') return fail(409, 'card_required', 'Add a card first.');
  const name = typeof body.name === 'string' ? body.name.trim().slice(0, 60) : '';
  const purpose = typeof body.purpose === 'string' ? body.purpose.trim().slice(0, 120) : '';
  const item = cents(body.item_cents);
  const answer = cents(body.answer_cents);
  if (!name) return fail(400, 'name_required', 'Name your agent.');
  if (item == null || item < 0 || item > MAX_CENTS) return fail(400, 'invalid_limit', 'Set a per-item limit.');
  if (answer == null || answer < 0 || answer > MAX_CENTS) return fail(400, 'invalid_limit', 'Set a per-answer limit.');
  const a = firstAgent(ownerId);
  run("UPDATE agents SET name = ?, purpose = ?, cap_item_cents = ?, cap_answer_cents = ?, status = 'active' WHERE id = ?", name, purpose, item, answer, a.id);
  run('UPDATE owners SET onboarded_at = COALESCE(onboarded_at, ?) WHERE id = ?', now(), ownerId);
  bus.emit('activity', { type: 'agent', agent_id: a.id });
  return ok(signupState(ownerId));
}

// For rehearsals (/owner/signup?restart): forget the card and sign-up, keep the ledger, name and email.
export function resetSignup(ownerId = DEMO_OWNER_ID) {
  run(
    `UPDATE owners SET billing_status = 'none', card_brand = NULL, card_last4 = NULL, stripe_customer_id = NULL,
       stripe_subscription_id = NULL, checkout_session_id = NULL, onboarded_at = NULL WHERE id = ?`,
    ownerId,
  );
  bus.emit('activity', { type: 'owner', owner_id: ownerId });
  return signupState(ownerId);
}
