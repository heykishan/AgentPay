// The AgentPay app as a Web-standard handler: handle(Request) -> Response.
// server.js runs it locally on node:http (and adds the SSE stream). On Netlify, netlify/functions/agentpay.mjs runs it.
//   /            redirects to /creator
//   /blog        the creator's research blog (agents get a 402 + preview)
//   /creator     creator page (agent earnings, live payments, prices)
//   /owner       agent owner page (on/off, limits, ask, answer receipts). Sends the owner to sign-up first.
//   /owner/signup    sign-up: wallet limit, card (Checkout), agent setup
//   /owner/checkout  demo stand-in for Stripe Checkout
//   /receipt/:id answer receipt
//   /api/...     gateway + dashboard APIs. Agent docs: /llms.txt
//   /api/stripe/webhook  Stripe events (Checkout, subscription, threshold invoices)
import fs from 'node:fs';
import path from 'node:path';
import { ROOT, one, all, run, tx, getSetting } from './db.js';
import { syncArticles, seedIfEmpty, seedSubscriptionsIfEmpty } from './seed.js';
import { createSubscription } from './subscriptions.js';
import * as gw from './gateway.js';
import * as dash from './dashboards.js';
import * as signup from './signup.js';
import { renderIndex, renderArticle, renderSubscribe, renderSubscribed } from './blog.js';
import { runSimAgent } from './sim-agent.js';
import * as billing from './stripe.js';
import { bus } from './util.js';

const PUBLIC = path.join(ROOT, 'public');

// Loads articles from content/ and seeds an empty database. Safe to call on every start.
export function boot() {
  const loaded = syncArticles();
  const seeded = seedIfEmpty();
  seedSubscriptionsIfEmpty();
  return { loaded, seeded };
}

// The owner page's "Reset demo": what `npm run reset` + a restart do, without the restart. Empties every table
// (keeping the `rev` change counter, so polling pages see the reset) and reseeds. Meridian Labs is back at sign-up.
export function resetDemo() {
  const tables = all("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").map((t) => t.name);
  tx(() => {
    run('PRAGMA defer_foreign_keys = ON'); // check references at commit, when every table is empty
    for (const t of tables) run(t === 'settings' ? "DELETE FROM settings WHERE key != 'rev'" : `DELETE FROM "${t}"`);
  });
  const out = boot();
  bus.emit('activity', { type: 'reset' });
  return out;
}

// Change counter for pages that poll /api/version instead of holding the SSE stream (Netlify has no long-lived stream).
bus.on('activity', (msg) => {
  if (msg.type !== 'sim') run("INSERT INTO settings (key, value) VALUES ('rev', '1') ON CONFLICT(key) DO UPDATE SET value = CAST(value AS INTEGER) + 1");
});

// ---------- tiny router ----------
const routes = [];
const route = (method, pattern, handler) => {
  const keys = [];
  const re = new RegExp(`^${pattern.replace(/:(\w+)/g, (_, k) => (keys.push(k), '([^/]+)'))}/?$`);
  routes.push({ method, re, keys, handler });
};

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Expose-Headers': 'X-AgentPay-Access, X-AgentPay-Read-Price, X-AgentPay-Cite-Price, X-AgentPay-Currency',
};

const send = (status, body, headers = {}) => {
  const isStr = typeof body === 'string';
  return new Response(isStr ? body : JSON.stringify(body, null, 2), {
    status,
    headers: { 'Content-Type': isStr ? 'text/html; charset=utf-8' : 'application/json; charset=utf-8', ...CORS, ...headers },
  });
};
const json = send;

async function readRaw(request) {
  const raw = await request.text();
  if (raw.length > 1e6) throw Object.assign(new Error('Body too large'), { status: 413 });
  return raw;
}

async function readJson(request) {
  const raw = await readRaw(request);
  if (!raw) return {};
  try {
    return JSON.parse(raw);
  } catch {
    throw Object.assign(new Error('Invalid JSON body'), { status: 400 });
  }
}

const MIME = { '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.json': 'application/json', '.txt': 'text/plain' };
function serveFile(file) {
  const full = path.join(PUBLIC, file);
  if (!full.startsWith(PUBLIC + path.sep) || !fs.existsSync(full) || fs.statSync(full).isDirectory()) return json(404, { error: 'not_found' });
  return new Response(fs.readFileSync(full), {
    status: 200,
    headers: { 'Content-Type': `${MIME[path.extname(full)] || 'application/octet-stream'}; charset=utf-8`, 'Cache-Control': 'no-cache' },
  });
}

// Agent auth helper: returns { agent } or { error: Response }.
function requireAgent(req) {
  const agent = gw.agentFromRequest(req);
  if (!agent) return { error: json(401, { error: 'agent_key_required', message: 'Send "Authorization: Bearer <agent key>". Get a key from the agent owner.' }) };
  if (agent.invalid) return { error: json(401, { error: 'invalid_agent_key' }) };
  return { agent };
}

// ---------- pages ----------
route('GET', '/', () => send(302, '', { Location: '/creator' }));
route('GET', '/creator', () => serveFile('creator.html'));
// On Netlify /owner is served statically, and owner.js does the same redirect.
route('GET', '/owner', () => (signup.isOnboarded() ? serveFile('owner.html') : send(302, '', { Location: '/owner/signup' })));
route('GET', '/owner/signup', () => serveFile('signup.html'));
route('GET', '/owner/checkout', () => serveFile('checkout.html'));
route('GET', '/receipt/:id', () => serveFile('receipt.html'));
route('GET', '/static/:file', (req, p) => serveFile(p.file));
route('GET', '/blog', () => send(200, renderIndex()));
// Reader subscriptions (demo mode: records the subscription, no card is charged).
route('GET', '/blog/subscribe', () => send(200, renderSubscribe()));
route('POST', '/blog/subscribe', async (req) => {
  const out = createSubscription(Object.fromEntries(new URLSearchParams(await readRaw(req.request))).plan);
  return out ? send(200, renderSubscribed(out.plan)) : send(400, renderSubscribe('Choose a plan.'));
});
route('GET', '/blog/:slug', (req, p, url) => {
  const out = renderArticle(req, url, p.slug);
  return send(out.status, out.html, out.headers);
});

// ---------- agent discovery ----------
route('GET', '/.well-known/agentpay.json', () =>
  json(200, {
    protocol: 'agentpay',
    version: '0.1-demo',
    publisher: gw.PUBLISHER,
    currency: 'usd',
    docs: '/llms.txt',
    catalog: '/api/catalog',
    auth: { type: 'bearer', header: 'Authorization', format: 'Bearer <agent key>' },
    pricing_model: {
      preview: 'free',
      read: 'per item, set by the creator; a paid read licenses re-reads by the same agent for 24 hours',
      cite: 'per item, charged when you cite the item in an answer submitted to POST /api/runs/{run_id}/answer',
    },
    endpoints: {
      start_run: 'POST /api/runs  {"question": "..."}',
      preview: 'GET /api/articles/{slug}/preview',
      read: 'GET /api/articles/{slug}',
      answer: 'POST /api/runs/{run_id}/answer  {"answer": "... [1] ...", "citations": ["slug-for-[1]", ...]}',
      receipt: 'GET /api/receipts/{run_id}',
    },
    headers: { run: 'X-AgentPay-Run: <run_id> (optional) groups previews and reads into one answer receipt' },
  }),
);
route('GET', '/llms.txt', () => serveFile('llms.txt'));

// ---------- gateway API (agents) ----------
route('GET', '/api/catalog', () => json(200, gw.catalog()));

route('GET', '/api/articles/:slug/preview', (req, p) => {
  const a = gw.articleBySlug(p.slug);
  if (!a || a.access === 'blocked') return json(404, { error: 'not_found' });
  const pr = gw.pricing(a);
  const agent = gw.agentFromRequest(req);
  if (agent && !agent.invalid) {
    const r = gw.runFromRequest(req, agent);
    if (r.error) return json(r.error.status, r.error.body);
    gw.recordPreview(agent, a, r.runId);
  }
  return json(200, { ...gw.articleMeta(a, pr), preview_markdown: gw.previewOf(a, pr), is_preview: true });
});

route('GET', '/api/articles/:slug', (req, p) => {
  const a = gw.articleBySlug(p.slug);
  if (!a) return json(404, { error: 'not_found' });
  const pr = gw.pricing(a);
  const priceHeaders = { 'X-AgentPay-Access': pr.access, 'X-AgentPay-Read-Price': String(pr.read_cents), 'X-AgentPay-Cite-Price': String(pr.cite_cents), 'X-AgentPay-Currency': 'usd' };
  const agent = gw.agentFromRequest(req);
  if (!agent) {
    if (pr.access === 'free') return json(200, { ...gw.articleMeta(a, pr), content_markdown: a.body }, priceHeaders);
    return json(
      pr.access === 'blocked' ? 403 : 402,
      {
        error: pr.access === 'blocked' ? 'agents_not_allowed' : 'payment_required',
        message: pr.access === 'blocked' ? 'The creator does not sell this item to agents.' : `Reading costs $${(pr.read_cents / 100).toFixed(2)}. Send "Authorization: Bearer <agent key>" to buy. Citing it in an answer costs $${(pr.cite_cents / 100).toFixed(2)} more.`,
        item: gw.articleMeta(a, pr),
        preview_markdown: gw.previewOf(a, pr),
        docs: '/llms.txt',
      },
      priceHeaders,
    );
  }
  if (agent.invalid) return json(401, { error: 'invalid_agent_key' });
  const r = gw.runFromRequest(req, agent);
  if (r.error) return json(r.error.status, r.error.body);
  const out = gw.purchaseRead(agent, a, r.runId);
  return json(out.status, out.body, priceHeaders);
});

route('POST', '/api/runs', async (req) => {
  const { agent, error } = requireAgent(req);
  if (error) return error;
  const body = await readJson(req.request);
  const question = typeof body.question === 'string' ? body.question.trim().slice(0, 500) : '';
  if (!question) return json(400, { error: 'question_required', message: 'Send { "question": "..." }' });
  return json(200, gw.createRun(agent, question));
});

route('POST', '/api/runs/:id/answer', async (req, p) => {
  const { agent, error } = requireAgent(req);
  if (error) return error;
  const out = gw.submitAnswer(agent, p.id, await readJson(req.request));
  return json(out.status, out.body);
});

route('GET', '/api/receipts/:id', (req, p) => {
  const r = gw.receipt(p.id);
  return r ? json(200, r) : json(404, { error: 'not_found' });
});

route('GET', '/api/me', (req) => {
  const { agent, error } = requireAgent(req);
  if (error) return error;
  const s = dash.ownerSummary(agent.owner_id).agents.find((a) => a.id === agent.id);
  return json(200, { name: s.name, status: s.status, limits: s.limits, this_month: s.month });
});

// ---------- creator dashboard API ----------
route('GET', '/api/creator/summary', () => json(200, dash.creatorSummary()));
route('GET', '/api/creator/activity', () => json(200, dash.creatorActivity()));
route('PUT', '/api/creator/defaults', async (req) => json(200, dash.updateDefaults(await readJson(req.request))));
route('PUT', '/api/creator/articles/:id', async (req, p) => {
  const out = dash.updateArticle(Number(p.id), await readJson(req.request));
  return out ? json(200, out) : json(404, { error: 'not_found' });
});

// ---------- agent owner dashboard API ----------
route('GET', '/api/owner/summary', () => json(200, dash.ownerSummary()));
route('GET', '/api/owner/activity', () => json(200, dash.ownerActivity()));
route('GET', '/api/owner/runs', (req, p, url) => json(200, dash.ownerRuns(dash.DEMO_OWNER_ID, Number(url.searchParams.get('agent')) || null)));
route('GET', '/api/owner/runs/:id', (req, p) => {
  const r = dash.ownerReceipt(p.id);
  return r ? json(200, r) : json(404, { error: 'not_found' });
});
// Sign-up. Each step returns the sign-up state, or { error, message }.
const reply = (out) => json(out.status, out.body);
route('GET', '/api/owner/signup', () => json(200, signup.signupState()));
route('PUT', '/api/owner/signup/wallet', async (req) => reply(signup.saveWallet(await readJson(req.request))));
route('POST', '/api/owner/signup/checkout', async (req, p, url) => reply(await signup.startCheckout({ origin: url.origin })));
route('POST', '/api/owner/signup/confirm', async (req) => reply(await signup.confirmCheckout((await readJson(req.request)).session_id)));
route('PUT', '/api/owner/signup/agent', async (req) => reply(signup.saveAgent(await readJson(req.request))));
route('POST', '/api/owner/signup/reset', () => json(200, signup.resetSignup()));
route('POST', '/api/demo/reset', () => json(200, resetDemo()));
// Demo stand-in for Stripe Checkout, used when STRIPE_SECRET_KEY isn't set. With Stripe, /api/stripe/webhook replaces /complete.
route('GET', '/api/demo/checkout/:id', (req, p) => reply(signup.demoCheckout(p.id)));
route('POST', '/api/demo/checkout/:id/complete', async (req, p) => reply(signup.completeDemoCheckout(p.id, (await readJson(req.request)).card)));

route('POST', '/api/owner/agents', async (req) => json(200, dash.createAgent(await readJson(req.request))));
route('PUT', '/api/owner/agents/:id', async (req, p) => {
  const out = dash.updateAgent(Number(p.id), await readJson(req.request));
  return out ? json(200, out) : json(404, { error: 'not_found' });
});

// Runs the scripted demo agent against this app, in-process. Steps go out on the live stream as they happen
// (paced by pace_ms) and come back in `steps`, so a page without the stream can replay them.
route('POST', '/api/demo/ask', async (req) => {
  const body = await readJson(req.request);
  const agent = one('SELECT * FROM agents WHERE id = ? AND owner_id = ?', Number(body.agent_id), dash.DEMO_OWNER_ID);
  if (!agent) return json(404, { error: 'unknown_agent' });
  const question = typeof body.question === 'string' ? body.question.trim().slice(0, 500) : '';
  if (!question) return json(400, { error: 'question_required' });
  const simId = String(body.sim_id || Date.now());
  const steps = [];
  try {
    const receipt = await runSimAgent({
      baseUrl: 'http://agentpay.internal',
      fetch: (u, init) => handle(new Request(u, init)),
      apiKey: agent.api_key,
      question,
      paceMs: Math.min(2000, Math.max(0, Number(body.pace_ms ?? 450) || 0)),
      onStep: (step) => {
        steps.push(step);
        bus.emit('activity', { type: 'sim', sim_id: simId, step });
      },
    });
    return json(200, { ...receipt, steps });
  } catch (err) {
    return json(500, { error: 'sim_failed', message: err.message });
  }
});

// Stripe webhooks. The signature is checked against the raw body; a repeat delivery is skipped. An error answers 4xx/5xx,
// so Stripe retries.
route('POST', '/api/stripe/webhook', async (req) => {
  const event = billing.verifyWebhook(await readRaw(req.request), req.headers['stripe-signature']);
  return json(200, { received: true, type: event.type, ...(await billing.handleWebhook(event)) });
});

// Cheap change check for pages that poll instead of streaming.
route('GET', '/api/version', () => json(200, { rev: Number(getSetting('rev', '0')) }, { 'Cache-Control': 'no-store' }));

// ---------- handler ----------
export async function handle(request) {
  const url = new URL(request.url);
  if (request.method === 'OPTIONS') {
    return new Response(null, {
      status: 204,
      headers: {
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Methods': 'GET, POST, PUT, OPTIONS',
        'Access-Control-Allow-Headers': 'Authorization, Content-Type, X-AgentPay-Run, X-AgentPay-Key',
      },
    });
  }
  for (const r of routes) {
    if (r.method !== request.method && !(r.method === 'GET' && request.method === 'HEAD')) continue;
    const m = url.pathname.match(r.re);
    if (!m) continue;
    try {
      const params = Object.fromEntries(r.keys.map((k, i) => [k, decodeURIComponent(m[i + 1])]));
      // gateway.js and blog.js read headers Node-style (req.headers['x-...']); Web header names are already lower-case.
      const req = { headers: Object.fromEntries(request.headers), request };
      const response = await r.handler(req, params, url);
      // Charged reads and cites become Stripe meter events before the request ends (serverless hosts may stop right
      // after). A failure leaves them queued for the next request.
      // Then, without a server-side timer, the card is charged here once usage reaches the threshold.
      if (billing.stripeConfigured()) await billing.flushMeter().catch((err) => console.error(`Meter flush failed: ${err.message}`));
      if (!billing.billingTicking()) await billing.chargeIfDue().catch((err) => console.error(`Billing check failed: ${err.message}`));
      return response;
    } catch (err) {
      if (!err.status) console.error(err);
      return json(err.status || 500, { error: err.status ? 'bad_request' : 'server_error', message: err.message });
    }
  }
  return json(404, { error: 'not_found' });
}
