// Read models for the creator and agent owner dashboards.
import { one, all, run, setSetting } from './db.js';
import { defaults, pricing, PUBLISHER, PLATFORM_FEE_CREATOR_PCT, receipt } from './gateway.js';
import { stripeConfigured, BILLING_THRESHOLD_CENTS } from './stripe.js';
import { subscriptionSummary, subscriptionDaily } from './subscriptions.js';
import { bus, now, startOfDay, startOfMonth, DAY, newApiKey } from './util.js';

export const DEMO_OWNER_ID = 1;
const PAID = "kind IN ('read','cite')";

function dailySeries(days, where, ...params) {
  const since = startOfDay() - (days - 1) * DAY;
  const rows = all(
    `SELECT date(created_at / 1000, 'unixepoch', 'localtime') AS day,
            COALESCE(SUM(CASE WHEN kind = 'read' THEN amount_cents END), 0) AS read_cents,
            COALESCE(SUM(CASE WHEN kind = 'cite' THEN amount_cents END), 0) AS cite_cents
     FROM events WHERE ${PAID} AND created_at >= ? ${where ? `AND ${where}` : ''}
     GROUP BY day`,
    since, ...params,
  );
  const byDay = new Map(rows.map((r) => [r.day, r]));
  return Array.from({ length: days }, (_, i) => {
    const d = new Date(since + i * DAY + DAY / 2);
    const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    const r = byDay.get(key);
    return { day: key, read_cents: r?.read_cents ?? 0, cite_cents: r?.cite_cents ?? 0 };
  });
}

const feedSql = (where) => `
  SELECT events.id, events.kind, events.amount_cents, events.attempted, events.reason, events.created_at, events.run_id,
         articles.title AS article_title, articles.slug, agents.name AS agent_name, agents.id AS agent_id, owners.name AS owner_name
  FROM events
  JOIN articles ON articles.id = events.article_id
  JOIN agents ON agents.id = events.agent_id
  JOIN owners ON owners.id = agents.owner_id
  ${where}
  ORDER BY events.created_at DESC LIMIT ?`;

// ---------- creator ----------

export function creatorSummary() {
  const d = defaults();
  const since30 = now() - 30 * DAY;
  const today = startOfDay();
  const t = one(
    `SELECT
       COALESCE(SUM(CASE WHEN ${PAID} AND created_at >= ? THEN amount_cents END), 0) AS earned_30d,
       COALESCE(SUM(CASE WHEN ${PAID} AND created_at >= ? THEN amount_cents END), 0) AS earned_today,
       COALESCE(SUM(CASE WHEN kind = 'read' AND created_at >= ? THEN amount_cents END), 0) AS read_cents_30d,
       COALESCE(SUM(CASE WHEN kind = 'cite' AND created_at >= ? THEN amount_cents END), 0) AS cite_cents_30d,
       COUNT(CASE WHEN kind = 'read' AND reason IS NULL AND created_at >= ? THEN 1 END) AS reads_30d,
       COUNT(CASE WHEN kind = 'cite' AND created_at >= ? THEN 1 END) AS cites_30d,
       COUNT(CASE WHEN kind = 'preview' AND created_at >= ? THEN 1 END) AS previews_30d,
       COUNT(DISTINCT CASE WHEN ${PAID} AND amount_cents > 0 AND created_at >= ? THEN agent_id END) AS paying_agents_30d
     FROM events`,
    since30, today, since30, since30, since30, since30, since30, since30,
  );
  // Everything agents have paid. "Pending" is metered but not yet charged to the owner's card (Stripe threshold
  // invoice); invoice.paid moves it to settled. The creator page shows the whole balance, live.
  const balance = one(
    `SELECT COALESCE(SUM(amount_cents), 0) AS cents,
            COALESCE(SUM(CASE WHEN meter_status IN ('queued','sent') THEN amount_cents END), 0) AS pending_cents,
            COALESCE(SUM(CASE WHEN meter_status = 'settled' THEN amount_cents END), 0) AS settled_cents
     FROM events WHERE ${PAID}`,
  );
  const stats = new Map(
    all(
      `SELECT article_id,
              COUNT(CASE WHEN kind = 'preview' THEN 1 END) AS previews,
              COUNT(CASE WHEN kind = 'read' AND reason IS NULL THEN 1 END) AS reads,
              COUNT(CASE WHEN kind = 'cite' THEN 1 END) AS cites,
              COUNT(CASE WHEN kind = 'blocked' THEN 1 END) AS blocked,
              COALESCE(SUM(CASE WHEN ${PAID} THEN amount_cents END), 0) AS earned_cents
       FROM events WHERE created_at >= ? GROUP BY article_id`,
      since30,
    ).map((r) => [r.article_id, r]),
  );
  const articles = all('SELECT * FROM articles ORDER BY published DESC').map((a) => {
    const p = pricing(a, d);
    const s = stats.get(a.id) || { previews: 0, reads: 0, cites: 0, blocked: 0, earned_cents: 0 };
    return {
      id: a.id, slug: a.slug, title: a.title, kind: a.kind, author: a.author, published: a.published,
      access: a.access,
      overrides: { read_cents: a.read_cents, cite_cents: a.cite_cents, preview_paras: a.preview_paras },
      effective: { read_cents: p.read_cents, cite_cents: p.cite_cents, preview_paras: p.preview_paras },
      stats: s,
    };
  });
  // Everything below is for the last 30 days. Placeholder: the AgentPay fee applies to agent revenue only.
  const subs = subscriptionSummary();
  const total30 = subs.earned_30d + t.earned_30d;
  const fee = Math.round((t.earned_30d * PLATFORM_FEE_CREATOR_PCT) / 100);
  const subsDaily = subscriptionDaily(14);
  return {
    publisher: PUBLISHER,
    defaults: d,
    balance,
    totals: {
      all: {
        earned_30d: total30,
        earned_today: subs.earned_today + t.earned_today,
        agent_share_pct: total30 ? Math.round((t.earned_30d / total30) * 100) : 0,
      },
      agents: t,
      subscriptions: subs,
    },
    payout: {
      period: 'last_30_days',
      subscriptions_cents: subs.earned_30d,
      agent_read_cents: t.read_cents_30d,
      agent_cite_cents: t.cite_cents_30d,
      gross_cents: total30,
      fee_pct: PLATFORM_FEE_CREATOR_PCT,
      fee_cents: fee,
      net_cents: total30 - fee,
      stripe_connected: false,
    },
    daily: dailySeries(14).map((r) => ({ ...r, subs_cents: subsDaily.get(r.day) ?? 0 })),
    articles,
  };
}

// Agent payments, plus each card charge (a Stripe threshold invoice) that settled them.
export function creatorActivity(limit = 40) {
  const charges = all(
    `SELECT invoices.id, 'charge' AS kind, invoices.status, invoices.amount_cents, invoices.events, invoices.url, invoices.created_at,
            owners.name AS owner_name
     FROM invoices JOIN owners ON owners.id = invoices.owner_id ORDER BY invoices.created_at DESC LIMIT 10`,
  );
  return [...all(feedSql(''), limit), ...charges].sort((a, b) => b.created_at - a.created_at).slice(0, limit);
}

export function updateDefaults(body) {
  const cents = (v, max) => Math.max(0, Math.min(max, Math.round(Number(v))));
  if (body.read_cents != null && !Number.isNaN(Number(body.read_cents))) setSetting('default_read_cents', cents(body.read_cents, 100000));
  if (body.cite_cents != null && !Number.isNaN(Number(body.cite_cents))) setSetting('default_cite_cents', cents(body.cite_cents, 100000));
  if (body.preview_paras != null && !Number.isNaN(Number(body.preview_paras))) setSetting('default_preview_paras', Math.max(0, Math.min(5, Math.round(Number(body.preview_paras)))));
  bus.emit('activity', { type: 'pricing' });
  return defaults();
}

export function updateArticle(id, body) {
  const a = one('SELECT * FROM articles WHERE id = ?', id);
  if (!a) return null;
  // null / '' clears the override (falls back to the site default)
  const opt = (v, max) => (v === null || v === '' ? null : Number.isNaN(Number(v)) ? undefined : Math.max(0, Math.min(max, Math.round(Number(v)))));
  const next = { ...a };
  if (['paid', 'free', 'blocked'].includes(body.access)) next.access = body.access;
  for (const [k, max] of [['read_cents', 100000], ['cite_cents', 100000], ['preview_paras', 5]]) {
    if (k in body) {
      const v = opt(body[k], max);
      if (v !== undefined) next[k] = v;
    }
  }
  run('UPDATE articles SET access = ?, read_cents = ?, cite_cents = ?, preview_paras = ? WHERE id = ?', next.access, next.read_cents, next.cite_cents, next.preview_paras, id);
  bus.emit('activity', { type: 'pricing' });
  return next;
}

// ---------- agent owner ----------

// Owner fields the pages may see (no Stripe IDs).
export const ownerPublic = (o) => ({
  id: o.id,
  name: o.name,
  email: o.email,
  billing_status: o.billing_status,
  card: o.card_last4 ? { brand: o.card_brand, last4: o.card_last4 } : null,
  onboarded: Boolean(o.onboarded_at),
});

const agentPublic = (a) => ({
  id: a.id, name: a.name, purpose: a.purpose, status: a.status, api_key: a.api_key,
  limits: { item_cents: a.cap_item_cents, answer_cents: a.cap_answer_cents, month_cents: a.cap_month_cents },
  created_at: new Date(a.created_at).toISOString(),
});

export function ownerSummary(ownerId = DEMO_OWNER_ID) {
  const owner = one('SELECT * FROM owners WHERE id = ?', ownerId);
  const month = startOfMonth();
  const today = startOfDay();
  const agents = all('SELECT * FROM agents WHERE owner_id = ? ORDER BY id', ownerId).map((a) => {
    const s = one(
      `SELECT
         COALESCE(SUM(CASE WHEN ${PAID} AND created_at >= ? THEN amount_cents END), 0) AS month_cents,
         COALESCE(SUM(CASE WHEN ${PAID} AND created_at >= ? THEN amount_cents END), 0) AS today_cents,
         COUNT(CASE WHEN kind = 'read' AND reason IS NULL AND created_at >= ? THEN 1 END) AS reads,
         COUNT(CASE WHEN kind = 'cite' AND created_at >= ? THEN 1 END) AS cites,
         COUNT(CASE WHEN kind = 'preview' AND created_at >= ? THEN 1 END) AS previews,
         COUNT(CASE WHEN kind = 'blocked' AND created_at >= ? THEN 1 END) AS blocked
       FROM events WHERE agent_id = ?`,
      month, today, month, month, month, month, a.id,
    );
    const runs = one('SELECT COUNT(*) AS n FROM runs WHERE agent_id = ? AND answered_at IS NOT NULL AND created_at >= ?', a.id, month).n;
    return { ...agentPublic(a), month: { ...s, answers: runs } };
  });
  const ids = agents.map((a) => a.id);
  const inIds = ids.length ? `agent_id IN (${ids.join(',')})` : '0';
  const queued = one(`SELECT COUNT(*) AS n, COALESCE(SUM(amount_cents), 0) AS cents FROM events WHERE ${inIds} AND meter_status = 'queued' AND created_at >= ?`, month);
  // Paid for by the agents but not yet charged to the card (metered, waiting for the next threshold invoice).
  const unbilled = one(`SELECT COALESCE(SUM(amount_cents), 0) AS cents FROM events WHERE ${inIds} AND meter_status IN ('queued','sent')`).cents;
  const lastInvoice = one('SELECT id, status, amount_cents, events, url, billing_reason, created_at FROM invoices WHERE owner_id = ? ORDER BY created_at DESC LIMIT 1', ownerId);
  const topSources = all(
    `SELECT articles.title, articles.slug, COALESCE(SUM(events.amount_cents), 0) AS cents, COUNT(CASE WHEN events.kind = 'cite' THEN 1 END) AS cites
     FROM events JOIN articles ON articles.id = events.article_id
     WHERE ${ids.length ? `events.agent_id IN (${ids.join(',')})` : '0'} AND events.kind IN ('read','cite') AND events.created_at >= ? GROUP BY articles.id ORDER BY cents DESC LIMIT 5`,
    month,
  );
  return {
    owner: ownerPublic(owner),
    period: { start: new Date(month).toISOString(), label: new Date(month).toLocaleString('en-US', { month: 'long', year: 'numeric' }) },
    agents,
    daily: dailySeries(14, inIds),
    top_sources: topSources,
    billing: {
      stripe_connected: stripeConfigured(),
      threshold_cents: BILLING_THRESHOLD_CENTS,
      meter_events_queued: queued.n,
      queued_cents: queued.cents,
      unbilled_cents: unbilled,
      last_invoice: lastInvoice || null,
    },
  };
}

export function ownerActivity(ownerId = DEMO_OWNER_ID, limit = 40) {
  return all(feedSql('WHERE agents.owner_id = ?'), ownerId, limit);
}

export function ownerRuns(ownerId = DEMO_OWNER_ID, agentId = null, limit = 30) {
  return all(
    `SELECT runs.id, runs.question, runs.created_at, runs.answered_at, agents.name AS agent_name, agents.id AS agent_id,
            COALESCE((SELECT SUM(amount_cents) FROM events WHERE run_id = runs.id AND kind IN ('read','cite')), 0) AS total_cents,
            (SELECT COUNT(*) FROM events WHERE run_id = runs.id AND kind = 'cite') AS cites,
            (SELECT COUNT(*) FROM events WHERE run_id = runs.id AND kind = 'read' AND amount_cents > 0) AS reads,
            (SELECT COUNT(*) FROM events WHERE run_id = runs.id AND kind = 'blocked') AS blocked
     FROM runs JOIN agents ON agents.id = runs.agent_id
     WHERE agents.owner_id = ? ${agentId ? 'AND agents.id = ?' : ''}
     ORDER BY runs.created_at DESC LIMIT ?`,
    ...(agentId ? [ownerId, agentId, limit] : [ownerId, limit]),
  );
}

export function ownerReceipt(runId, ownerId = DEMO_OWNER_ID) {
  const ok = one('SELECT 1 AS x FROM runs JOIN agents ON agents.id = runs.agent_id WHERE runs.id = ? AND agents.owner_id = ?', runId, ownerId);
  return ok ? receipt(runId) : null;
}

export function updateAgent(id, body, ownerId = DEMO_OWNER_ID) {
  const a = one('SELECT * FROM agents WHERE id = ? AND owner_id = ?', id, ownerId);
  if (!a) return null;
  const cents = (v) => Math.max(0, Math.min(10_000_000, Math.round(Number(v))));
  const next = { ...a };
  if (typeof body.name === 'string' && body.name.trim()) next.name = body.name.trim().slice(0, 60);
  if (['active', 'paused'].includes(body.status)) next.status = body.status;
  const l = body.limits || {};
  if (l.item_cents != null && !Number.isNaN(Number(l.item_cents))) next.cap_item_cents = cents(l.item_cents);
  if (l.answer_cents != null && !Number.isNaN(Number(l.answer_cents))) next.cap_answer_cents = cents(l.answer_cents);
  if (l.month_cents != null && !Number.isNaN(Number(l.month_cents))) next.cap_month_cents = cents(l.month_cents);
  if (body.rotate_key) next.api_key = newApiKey();
  run(
    'UPDATE agents SET name = ?, status = ?, cap_item_cents = ?, cap_answer_cents = ?, cap_month_cents = ?, api_key = ? WHERE id = ?',
    next.name, next.status, next.cap_item_cents, next.cap_answer_cents, next.cap_month_cents, next.api_key, id,
  );
  bus.emit('activity', { type: 'agent', agent_id: id });
  return agentPublic(next);
}

export function createAgent(body, ownerId = DEMO_OWNER_ID) {
  const name = (typeof body.name === 'string' && body.name.trim().slice(0, 60)) || 'New agent';
  const purpose = (typeof body.purpose === 'string' && body.purpose.trim().slice(0, 120)) || '';
  const r = run('INSERT INTO agents (owner_id, name, purpose, api_key, created_at) VALUES (?, ?, ?, ?, ?)', ownerId, name, purpose, newApiKey(), now());
  bus.emit('activity', { type: 'agent' });
  return agentPublic(one('SELECT * FROM agents WHERE id = ?', Number(r.lastInsertRowid)));
}
