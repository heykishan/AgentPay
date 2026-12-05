// The AgentPay gateway: pricing, spending limits, the ledger and answer receipts.
// Previews are free. Reads cost the creator's read price. Cites cost the cite price and are charged
// when the agent submits an answer that cites the piece.
import { one, all, run, tx, getSetting } from './db.js';
import { previewBlocks } from './markdown.js';
import { meterStatusFor } from './stripe.js';
import { bus, newId, now, startOfMonth, fmt } from './util.js';

export const LICENSE_MS = 24 * 60 * 60 * 1000; // a paid read lets the same agent re-read for 24h
export const PUBLISHER = 'Chennai Geo Lab';
export const PLATFORM_FEE_CREATOR_PCT = 10; // placeholder, see CLAUDE.md

export function defaults() {
  return {
    read_cents: Number(getSetting('default_read_cents', 2)),
    cite_cents: Number(getSetting('default_cite_cents', 10)),
    preview_paras: Number(getSetting('default_preview_paras', 1)),
  };
}

export function pricing(a, d = defaults()) {
  const free = a.access === 'free';
  return {
    access: a.access,
    read_cents: free ? 0 : a.read_cents ?? d.read_cents,
    cite_cents: free ? 0 : a.cite_cents ?? d.cite_cents,
    preview_paras: a.preview_paras ?? d.preview_paras,
  };
}

export const articleBySlug = (slug) => one('SELECT * FROM articles WHERE slug = ?', slug);

export function articleMeta(a, p = pricing(a)) {
  return {
    slug: a.slug,
    title: a.title,
    kind: a.kind,
    author: a.author,
    published: a.published,
    publisher: PUBLISHER,
    tags: a.tags.split(',').map((t) => t.trim()).filter(Boolean),
    summary: a.summary,
    access: p.access,
    price: { currency: 'usd', read_cents: p.read_cents, cite_cents: p.cite_cents },
    urls: { preview: `/api/articles/${a.slug}/preview`, read: `/api/articles/${a.slug}`, web: `/blog/${a.slug}` },
  };
}

export function catalog() {
  const d = defaults();
  const items = all("SELECT * FROM articles WHERE access != 'blocked' ORDER BY published DESC").map((a) => articleMeta(a, pricing(a, d)));
  return {
    publisher: PUBLISHER,
    currency: 'usd',
    how_to_pay: 'Previews are free. Send "Authorization: Bearer <agent key>" to buy a read. Cite fees are charged when you submit an answer to POST /api/runs/{run_id}/answer. See /llms.txt.',
    items,
  };
}

export const previewOf = (a, p = pricing(a)) => previewBlocks(a.body, p.preview_paras);

// ---------- agents & runs ----------

export function agentFromRequest(req) {
  const auth = req.headers['authorization'] || '';
  const key = auth.match(/^Bearer\s+(\S+)$/i)?.[1] || req.headers['x-agentpay-key'];
  if (!key) return null;
  return one('SELECT * FROM agents WHERE api_key = ?', key) || { invalid: true };
}

export function createRun(agent, question) {
  const id = newId('run');
  run('INSERT INTO runs (id, agent_id, question, created_at) VALUES (?, ?, ?, ?)', id, agent.id, question, now());
  bus.emit('activity', { type: 'run', agent_id: agent.id, run_id: id });
  return { run_id: id, question, receipt_url: `/receipt/${id}` };
}

// Resolves the X-AgentPay-Run header. Returns { runId } or { error }.
export function runFromRequest(req, agent) {
  const id = req.headers['x-agentpay-run'];
  if (!id) return { runId: null };
  const r = one('SELECT * FROM runs WHERE id = ?', id);
  if (!r || r.agent_id !== agent.id) return { error: { status: 400, body: { error: 'unknown_run', message: `No open run ${id} for this agent. Create one with POST /api/runs.` } } };
  if (r.answered_at) return { error: { status: 409, body: { error: 'run_closed', message: 'This run already has an answer. Start a new run.' } } };
  return { runId: id };
}

// ---------- ledger ----------

function recordEvent({ agent, article, runId = null, kind, amount = 0, attempted = null, reason = null, ref = null }) {
  const ev = {
    id: newId('evt'),
    agent_id: agent.id,
    article_id: article.id,
    run_id: runId,
    kind,
    amount_cents: amount,
    attempted,
    reason,
    ref,
    meter_status: kind === 'read' || kind === 'cite' ? meterStatusFor(amount) : 'n/a',
    created_at: now(),
  };
  run(
    `INSERT INTO events (id, agent_id, article_id, run_id, kind, amount_cents, attempted, reason, ref, meter_status, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ev.id, ev.agent_id, ev.article_id, ev.run_id, ev.kind, ev.amount_cents, ev.attempted, ev.reason, ev.ref, ev.meter_status, ev.created_at,
  );
  bus.emit('activity', { type: 'event', event: { ...ev, article_title: article.title, agent_name: agent.name, owner_id: agent.owner_id } });
  return ev;
}

const spentSince = (agentId, since) =>
  one("SELECT COALESCE(SUM(amount_cents), 0) AS s FROM events WHERE agent_id = ? AND kind IN ('read','cite') AND created_at >= ?", agentId, since).s;

const spentInRun = (runId) =>
  one("SELECT COALESCE(SUM(amount_cents), 0) AS s FROM events WHERE run_id = ? AND kind IN ('read','cite')", runId).s;

// Returns null if the purchase is allowed, or a reason it is blocked.
export function checkLimits(agent, price, runId) {
  if (agent.status !== 'active') {
    return { status: 403, error: 'agent_paused', message: "This agent's owner has paused it." };
  }
  if (price === 0) return null;
  // No card, no purchase: the owner saves one at sign-up (Stripe Checkout). A failed threshold charge also stops spending.
  const billing = one('SELECT billing_status FROM owners WHERE id = ?', agent.owner_id)?.billing_status;
  if (billing === 'past_due') {
    return { status: 402, error: 'payment_failed', message: "The last charge to this agent's owner's card failed." };
  }
  if (billing !== 'active') {
    return { status: 402, error: 'no_payment_method', message: "This agent's owner hasn't added a card yet." };
  }
  if (price > agent.cap_item_cents) {
    return { status: 402, error: 'over_item_limit', limit_cents: agent.cap_item_cents, message: `Costs ${fmt(price)}, over this agent's per-item limit of ${fmt(agent.cap_item_cents)}.` };
  }
  if (runId) {
    const spent = spentInRun(runId);
    if (spent + price > agent.cap_answer_cents) {
      return { status: 402, error: 'over_answer_limit', limit_cents: agent.cap_answer_cents, spent_cents: spent, message: `Would take this answer to ${fmt(spent + price)}, over the per-answer limit of ${fmt(agent.cap_answer_cents)}.` };
    }
  }
  const month = spentSince(agent.id, startOfMonth());
  if (month + price > agent.cap_month_cents) {
    return { status: 402, error: 'over_monthly_limit', limit_cents: agent.cap_month_cents, spent_cents: month, message: `Would take this month's spend to ${fmt(month + price)}, over the monthly limit of ${fmt(agent.cap_month_cents)}.` };
  }
  return null;
}

export function recordPreview(agent, article, runId) {
  return recordEvent({ agent, article, runId, kind: 'preview' });
}

// Buy (or re-use) a read. Returns { status, body }.
export function purchaseRead(agent, article, runId) {
  const p = pricing(article);
  if (p.access === 'blocked') {
    return { status: 403, body: { error: 'agents_not_allowed', message: 'The creator does not sell this item to agents.' } };
  }
  const meta = articleMeta(article, p);

  const license = one(
    "SELECT * FROM events WHERE agent_id = ? AND article_id = ? AND kind = 'read' AND reason IS NULL AND created_at >= ? ORDER BY created_at DESC LIMIT 1",
    agent.id, article.id, now() - LICENSE_MS,
  );
  if (license && agent.status === 'active') {
    const readInRun = runId && one("SELECT 1 AS x FROM events WHERE run_id = ? AND article_id = ? AND kind = 'read'", runId, article.id);
    if (runId && !readInRun) recordEvent({ agent, article, runId, kind: 'read', amount: 0, reason: 'license_reused' });
    return {
      status: 200,
      body: { ...meta, content_markdown: article.body, license: { purchase_id: license.id, charged_cents: 0, reused: true, expires_at: new Date(license.created_at + LICENSE_MS).toISOString() } },
    };
  }

  const blocked = checkLimits(agent, p.read_cents, runId);
  if (blocked) {
    recordEvent({ agent, article, runId, kind: 'blocked', amount: p.read_cents, attempted: 'read', reason: blocked.error });
    const { status, ...rest } = blocked;
    return { status, body: { ...rest, attempted: 'read', price_cents: p.read_cents, item: meta } };
  }

  const ev = recordEvent({ agent, article, runId, kind: 'read', amount: p.read_cents });
  return {
    status: 200,
    body: { ...meta, content_markdown: article.body, license: { purchase_id: ev.id, charged_cents: p.read_cents, reused: false, expires_at: new Date(ev.created_at + LICENSE_MS).toISOString() } },
  };
}

// Submit the final answer. Each citation (in footnote order) is charged its cite fee.
export function submitAnswer(agent, runId, input) {
  const r = one('SELECT * FROM runs WHERE id = ? AND agent_id = ?', runId, agent.id);
  if (!r) return { status: 404, body: { error: 'unknown_run' } };
  if (r.answered_at) return { status: 409, body: { error: 'run_closed', message: 'This run already has an answer.' } };
  const answer = typeof input?.answer === 'string' ? input.answer.trim() : '';
  if (!answer) return { status: 400, body: { error: 'answer_required', message: 'Send { "answer": "...", "citations": ["slug", ...] }' } };

  const slugs = (Array.isArray(input.citations) ? input.citations : [])
    .map((c) => (typeof c === 'string' ? c : c?.slug))
    .filter(Boolean)
    .slice(0, 20);

  tx(() => {
    slugs.forEach((slug, i) => {
      const article = articleBySlug(slug);
      if (!article || article.access === 'blocked') return;
      if (all("SELECT 1 FROM events WHERE run_id = ? AND article_id = ? AND kind = 'cite'", runId, article.id).length) return;
      const price = pricing(article).cite_cents;
      const blocked = checkLimits(agent, price, runId);
      if (blocked) recordEvent({ agent, article, runId, kind: 'blocked', amount: price, attempted: 'cite', reason: blocked.error, ref: i + 1 });
      else recordEvent({ agent, article, runId, kind: 'cite', amount: price, ref: i + 1 });
    });
    run('UPDATE runs SET answer = ?, answered_at = ? WHERE id = ?', answer, now(), runId);
  });
  bus.emit('activity', { type: 'answer', agent_id: agent.id, run_id: runId });
  return { status: 200, body: receipt(runId) };
}

// ---------- receipts ----------

export function receipt(runId) {
  const r = one(
    `SELECT runs.*, agents.name AS agent_name, owners.name AS owner_name
     FROM runs JOIN agents ON agents.id = runs.agent_id JOIN owners ON owners.id = agents.owner_id WHERE runs.id = ?`,
    runId,
  );
  if (!r) return null;
  const evs = all(
    `SELECT events.*, articles.slug, articles.title, articles.kind AS article_kind, articles.author
     FROM events JOIN articles ON articles.id = events.article_id WHERE run_id = ? ORDER BY created_at`,
    runId,
  );
  const readFor = (aid) => evs.filter((e) => e.kind === 'read' && e.article_id === aid);
  const src = (e) => ({ slug: e.slug, title: e.title, kind: e.article_kind, author: e.author, publisher: PUBLISHER, url: `/blog/${e.slug}` });

  const cited = evs
    .filter((e) => e.kind === 'cite' || (e.kind === 'blocked' && e.attempted === 'cite'))
    .sort((a, b) => a.ref - b.ref)
    .map((e) => {
      const reads = readFor(e.article_id);
      const read_cents = reads.reduce((s, x) => s + x.amount_cents, 0);
      const cite_cents = e.kind === 'cite' ? e.amount_cents : 0;
      return {
        ref: e.ref,
        ...src(e),
        status: e.kind === 'cite' ? 'paid' : 'blocked',
        blocked_reason: e.kind === 'blocked' ? e.reason : null,
        read: reads.length ? (reads.some((x) => x.reason === 'license_reused') && read_cents === 0 ? 'license_reused' : 'paid') : 'preview_only',
        read_cents,
        cite_cents,
        earned_cents: read_cents + cite_cents,
      };
    });

  const citedIds = new Set(evs.filter((e) => e.kind === 'cite' || (e.kind === 'blocked' && e.attempted === 'cite')).map((e) => e.article_id));
  const seen = new Set();
  const uncited = evs
    .filter((e) => e.kind === 'read' && !citedIds.has(e.article_id) && !seen.has(e.article_id) && seen.add(e.article_id))
    .map((e) => ({ ...src(e), read_cents: readFor(e.article_id).reduce((s, x) => s + x.amount_cents, 0), read: e.reason === 'license_reused' ? 'license_reused' : 'paid' }));

  const previewed = [...new Map(evs.filter((e) => e.kind === 'preview').map((e) => [e.article_id, src(e)])).values()];
  const blocked = [
    ...new Map(
      evs
        .filter((e) => e.kind === 'blocked' && e.attempted === 'read')
        .map((e) => [e.article_id, { ...src(e), attempted: 'read', price_cents: e.amount_cents, reason: e.reason }]),
    ).values(),
  ];

  const total = evs.filter((e) => e.kind === 'read' || e.kind === 'cite').reduce((s, e) => s + e.amount_cents, 0);
  return {
    id: r.id,
    question: r.question,
    answer: r.answer,
    agent: r.agent_name,
    owner: r.owner_name,
    created_at: new Date(r.created_at).toISOString(),
    answered_at: r.answered_at ? new Date(r.answered_at).toISOString() : null,
    currency: 'usd',
    total_cents: total,
    cited,
    uncited_reads: uncited,
    previewed,
    blocked,
    receipt_url: `/receipt/${r.id}`,
  };
}
