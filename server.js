// AgentPay demo server. Zero dependencies: Node's http + built-in SQLite.
//   /            launcher
//   /blog        the creator's research blog (agents get a 402 + preview)
//   /creator     creator dashboard (pricing + earnings)
//   /owner       agent owner dashboard (agents, limits, receipts)
//   /receipt/:id answer receipt
//   /api/...     gateway + dashboard APIs. Agent docs: /llms.txt
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { ROOT, one } from './src/db.js';
import { syncArticles, seedIfEmpty, seedSubscriptionsIfEmpty, DEMO_AGENT_KEY } from './src/seed.js';
import { createSubscription } from './src/subscriptions.js';
import * as gw from './src/gateway.js';
import * as dash from './src/dashboards.js';
import { renderIndex, renderArticle, renderSubscribe, renderSubscribed } from './src/blog.js';
import { runSimAgent } from './src/sim-agent.js';
import { bus } from './src/util.js';

const PORT = Number(process.env.PORT || 4242);
const PUBLIC = path.join(ROOT, 'public');

const loaded = syncArticles();
const seeded = seedIfEmpty();
seedSubscriptionsIfEmpty();

// ---------- tiny router ----------
const routes = [];
const route = (method, pattern, handler) => {
  const keys = [];
  const re = new RegExp(`^${pattern.replace(/:(\w+)/g, (_, k) => (keys.push(k), '([^/]+)'))}/?$`);
  routes.push({ method, re, keys, handler });
};

const send = (res, status, body, headers = {}) => {
  const isStr = typeof body === 'string';
  res.writeHead(status, {
    'Content-Type': isStr ? 'text/html; charset=utf-8' : 'application/json; charset=utf-8',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Expose-Headers': 'X-AgentPay-Access, X-AgentPay-Read-Price, X-AgentPay-Cite-Price, X-AgentPay-Currency',
    ...headers,
  });
  res.end(isStr ? body : JSON.stringify(body, null, 2));
};
const json = (res, status, body, headers) => send(res, status, body, headers);
const text = (res, status, body, type = 'text/plain') => send(res, status, body, { 'Content-Type': `${type}; charset=utf-8` });

async function readRaw(req) {
  let raw = '';
  for await (const chunk of req) {
    raw += chunk;
    if (raw.length > 1e6) throw Object.assign(new Error('Body too large'), { status: 413 });
  }
  return raw;
}

const readForm = async (req) => Object.fromEntries(new URLSearchParams(await readRaw(req)));

async function readJson(req) {
  const raw = await readRaw(req);
  if (!raw) return {};
  try {
    return JSON.parse(raw);
  } catch {
    throw Object.assign(new Error('Invalid JSON body'), { status: 400 });
  }
}

const MIME = { '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.json': 'application/json' };
function serveFile(res, file) {
  const full = path.join(PUBLIC, file);
  if (!full.startsWith(PUBLIC) || !fs.existsSync(full) || fs.statSync(full).isDirectory()) return json(res, 404, { error: 'not_found' });
  res.writeHead(200, { 'Content-Type': `${MIME[path.extname(full)] || 'application/octet-stream'}; charset=utf-8`, 'Cache-Control': 'no-cache' });
  fs.createReadStream(full).pipe(res);
}

// Agent auth helper: returns the agent or sends an error.
function requireAgent(req, res) {
  const agent = gw.agentFromRequest(req);
  if (!agent) {
    json(res, 401, { error: 'agent_key_required', message: 'Send "Authorization: Bearer <agent key>". Get a key from the agent owner dashboard at /owner.' });
    return null;
  }
  if (agent.invalid) {
    json(res, 401, { error: 'invalid_agent_key' });
    return null;
  }
  return agent;
}

// ---------- pages ----------
route('GET', '/', (req, res) => serveFile(res, 'index.html'));
route('GET', '/creator', (req, res) => serveFile(res, 'creator.html'));
route('GET', '/owner', (req, res) => serveFile(res, 'owner.html'));
route('GET', '/receipt/:id', (req, res) => serveFile(res, 'receipt.html'));
route('GET', '/static/:file', (req, res, p) => serveFile(res, p.file));
route('GET', '/blog', (req, res) => send(res, 200, renderIndex()));
// Reader subscriptions (demo mode: records the subscription, no card is charged).
route('GET', '/blog/subscribe', (req, res) => send(res, 200, renderSubscribe()));
route('POST', '/blog/subscribe', async (req, res) => {
  const out = createSubscription((await readForm(req)).plan);
  out ? send(res, 200, renderSubscribed(out.plan)) : send(res, 400, renderSubscribe('Choose a plan.'));
});
route('GET', '/blog/:slug', (req, res, p, url) => {
  const out = renderArticle(req, url, p.slug);
  send(res, out.status, out.html, out.headers);
});

// ---------- agent discovery ----------
route('GET', '/.well-known/agentpay.json', (req, res) =>
  json(res, 200, {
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
route('GET', '/llms.txt', (req, res) => serveFile(res, 'llms.txt'));

// ---------- gateway API (agents) ----------
route('GET', '/api/catalog', (req, res) => json(res, 200, gw.catalog()));

route('GET', '/api/articles/:slug/preview', (req, res, p) => {
  const a = gw.articleBySlug(p.slug);
  if (!a || a.access === 'blocked') return json(res, 404, { error: 'not_found' });
  const pr = gw.pricing(a);
  const agent = gw.agentFromRequest(req);
  if (agent && !agent.invalid) {
    const r = gw.runFromRequest(req, agent);
    if (r.error) return json(res, r.error.status, r.error.body);
    gw.recordPreview(agent, a, r.runId);
  }
  json(res, 200, { ...gw.articleMeta(a, pr), preview_markdown: gw.previewOf(a, pr), is_preview: true });
});

route('GET', '/api/articles/:slug', (req, res, p) => {
  const a = gw.articleBySlug(p.slug);
  if (!a) return json(res, 404, { error: 'not_found' });
  const pr = gw.pricing(a);
  const priceHeaders = { 'X-AgentPay-Access': pr.access, 'X-AgentPay-Read-Price': String(pr.read_cents), 'X-AgentPay-Cite-Price': String(pr.cite_cents), 'X-AgentPay-Currency': 'usd' };
  const agent = gw.agentFromRequest(req);
  if (!agent) {
    if (pr.access === 'free') return json(res, 200, { ...gw.articleMeta(a, pr), content_markdown: a.body }, priceHeaders);
    return json(
      res,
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
  if (agent.invalid) return json(res, 401, { error: 'invalid_agent_key' });
  const r = gw.runFromRequest(req, agent);
  if (r.error) return json(res, r.error.status, r.error.body);
  const out = gw.purchaseRead(agent, a, r.runId);
  json(res, out.status, out.body, priceHeaders);
});

route('POST', '/api/runs', async (req, res) => {
  const agent = requireAgent(req, res);
  if (!agent) return;
  const body = await readJson(req);
  const question = typeof body.question === 'string' ? body.question.trim().slice(0, 500) : '';
  if (!question) return json(res, 400, { error: 'question_required', message: 'Send { "question": "..." }' });
  json(res, 200, gw.createRun(agent, question));
});

route('POST', '/api/runs/:id/answer', async (req, res, p) => {
  const agent = requireAgent(req, res);
  if (!agent) return;
  const out = gw.submitAnswer(agent, p.id, await readJson(req));
  json(res, out.status, out.body);
});

route('GET', '/api/receipts/:id', (req, res, p) => {
  const r = gw.receipt(p.id);
  r ? json(res, 200, r) : json(res, 404, { error: 'not_found' });
});

route('GET', '/api/me', (req, res) => {
  const agent = requireAgent(req, res);
  if (!agent) return;
  const s = dash.ownerSummary(agent.owner_id).agents.find((a) => a.id === agent.id);
  json(res, 200, { name: s.name, status: s.status, limits: s.limits, this_month: s.month });
});

// ---------- creator dashboard API ----------
route('GET', '/api/creator/summary', (req, res) => json(res, 200, dash.creatorSummary()));
route('GET', '/api/creator/activity', (req, res) => json(res, 200, dash.creatorActivity()));
route('PUT', '/api/creator/defaults', async (req, res) => json(res, 200, dash.updateDefaults(await readJson(req))));
route('PUT', '/api/creator/articles/:id', async (req, res, p) => {
  const out = dash.updateArticle(Number(p.id), await readJson(req));
  out ? json(res, 200, out) : json(res, 404, { error: 'not_found' });
});

// ---------- agent owner dashboard API ----------
route('GET', '/api/owner/summary', (req, res) => json(res, 200, dash.ownerSummary()));
route('GET', '/api/owner/activity', (req, res) => json(res, 200, dash.ownerActivity()));
route('GET', '/api/owner/runs', (req, res, p, url) => json(res, 200, dash.ownerRuns(dash.DEMO_OWNER_ID, Number(url.searchParams.get('agent')) || null)));
route('GET', '/api/owner/runs/:id', (req, res, p) => {
  const r = dash.ownerReceipt(p.id);
  r ? json(res, 200, r) : json(res, 404, { error: 'not_found' });
});
route('POST', '/api/owner/agents', async (req, res) => json(res, 200, dash.createAgent(await readJson(req))));
route('PUT', '/api/owner/agents/:id', async (req, res, p) => {
  const out = dash.updateAgent(Number(p.id), await readJson(req));
  out ? json(res, 200, out) : json(res, 404, { error: 'not_found' });
});

// Runs the scripted demo agent against this server, streaming its steps over SSE.
route('POST', '/api/demo/ask', async (req, res) => {
  const body = await readJson(req);
  const agent = one('SELECT * FROM agents WHERE id = ? AND owner_id = ?', Number(body.agent_id), dash.DEMO_OWNER_ID);
  if (!agent) return json(res, 404, { error: 'unknown_agent' });
  const question = typeof body.question === 'string' ? body.question.trim().slice(0, 500) : '';
  if (!question) return json(res, 400, { error: 'question_required' });
  const simId = String(body.sim_id || Date.now());
  try {
    const receipt = await runSimAgent({
      baseUrl: `http://127.0.0.1:${PORT}`,
      apiKey: agent.api_key,
      question,
      paceMs: Number(body.pace_ms ?? 450),
      onStep: (step) => bus.emit('activity', { type: 'sim', sim_id: simId, step }),
    });
    json(res, 200, receipt);
  } catch (err) {
    json(res, 500, { error: 'sim_failed', message: err.message });
  }
});

// ---------- live updates (SSE) ----------
route('GET', '/api/stream', (req, res) => {
  res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive', 'Access-Control-Allow-Origin': '*' });
  res.write('retry: 2000\n\n');
  const onActivity = (msg) => res.write(`data: ${JSON.stringify(msg)}\n\n`);
  const ping = setInterval(() => res.write(': ping\n\n'), 20000);
  bus.on('activity', onActivity);
  req.on('close', () => {
    clearInterval(ping);
    bus.off('activity', onActivity);
  });
});

// ---------- server ----------
const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  if (req.method === 'OPTIONS') {
    res.writeHead(204, {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, POST, PUT, OPTIONS',
      'Access-Control-Allow-Headers': 'Authorization, Content-Type, X-AgentPay-Run, X-AgentPay-Key',
    });
    return res.end();
  }
  for (const r of routes) {
    if (r.method !== req.method && !(r.method === 'GET' && req.method === 'HEAD')) continue;
    const m = url.pathname.match(r.re);
    if (!m) continue;
    const params = Object.fromEntries(r.keys.map((k, i) => [k, decodeURIComponent(m[i + 1])]));
    try {
      await r.handler(req, res, params, url);
    } catch (err) {
      if (!err.status) console.error(err);
      if (!res.headersSent) json(res, err.status || 500, { error: err.status ? 'bad_request' : 'server_error', message: err.message });
    }
    return;
  }
  json(res, 404, { error: 'not_found' });
});

server.listen(PORT, () => {
  console.log(`\nAgentPay demo running at http://localhost:${PORT}`);
  console.log(`  Blog              http://localhost:${PORT}/blog`);
  console.log(`  Creator dashboard http://localhost:${PORT}/creator`);
  console.log(`  Owner dashboard   http://localhost:${PORT}/owner`);
  console.log(`  Agent docs        http://localhost:${PORT}/llms.txt`);
  console.log(`  Demo agent key    ${DEMO_AGENT_KEY}`);
  console.log(`  (${loaded} articles loaded${seeded ? ', demo data seeded' : ''})\n`);
});
