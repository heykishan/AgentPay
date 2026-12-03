// Reader subscriptions: the creator's existing revenue from people, shown next to agent earnings.
// Stripe Checkout isn't wired: the blog's subscribe page records a demo subscription without charging a card.
import { one, all, run, tx } from './db.js';
import { bus, newId, now, startOfDay, DAY } from './util.js';

export const plans = () => all('SELECT * FROM plans ORDER BY price_cents');

const monthlyValue = (p) => (p.interval === 'year' ? Math.round(p.price_cents / 12) : p.price_cents);

export function createSubscription(planId) {
  const plan = one('SELECT * FROM plans WHERE id = ?', planId);
  if (!plan) return null;
  const t = now();
  const out = tx(() => {
    const r = run('INSERT INTO subscribers (plan_id, started_at) VALUES (?, ?)', plan.id, t);
    const subscriberId = Number(r.lastInsertRowid);
    run("INSERT INTO subscription_payments (id, subscriber_id, amount_cents, kind, created_at) VALUES (?, ?, ?, 'new', ?)", newId('sp'), subscriberId, plan.price_cents, t);
    return { subscriber_id: subscriberId, plan };
  });
  bus.emit('activity', { type: 'subscription', plan_id: plan.id, amount_cents: plan.price_cents });
  return out;
}

export function subscriptionSummary() {
  const since30 = now() - 30 * DAY;
  const pay = one(
    `SELECT COALESCE(SUM(CASE WHEN created_at >= ? THEN amount_cents END), 0) AS earned_30d,
            COALESCE(SUM(CASE WHEN created_at >= ? THEN amount_cents END), 0) AS earned_today
     FROM subscription_payments`,
    since30, startOfDay(),
  );
  const ps = plans();
  const active = all("SELECT plan_id, COUNT(*) AS n FROM subscribers WHERE status = 'active' GROUP BY plan_id");
  const count = (id) => active.find((a) => a.plan_id === id)?.n ?? 0;
  return {
    ...pay,
    active: active.reduce((s, a) => s + a.n, 0),
    by_plan: ps.map((p) => ({ id: p.id, name: p.name, interval: p.interval, price_cents: p.price_cents, active: count(p.id) })),
    mrr_cents: ps.reduce((s, p) => s + count(p.id) * monthlyValue(p), 0),
    new_30d: one('SELECT COUNT(*) AS n FROM subscribers WHERE started_at >= ?', since30).n,
    canceled_30d: one('SELECT COUNT(*) AS n FROM subscribers WHERE canceled_at >= ?', since30).n,
  };
}

// Map of 'YYYY-MM-DD' (local) -> cents, for the earnings chart.
export function subscriptionDaily(days) {
  const since = startOfDay() - (days - 1) * DAY;
  const rows = all(
    `SELECT date(created_at / 1000, 'unixepoch', 'localtime') AS day, SUM(amount_cents) AS cents
     FROM subscription_payments WHERE created_at >= ? GROUP BY day`,
    since,
  );
  return new Map(rows.map((r) => [r.day, r.cents]));
}
