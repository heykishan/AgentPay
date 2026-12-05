// AgentPay demo server for local use. Zero dependencies: Node's http + built-in SQLite.
// Routes live in src/app.js (a Web-standard Request -> Response handler, also used by the Netlify function).
// This file adds what only a long-running server can do: the live SSE stream at /api/stream.
import http from 'node:http';
import { DEMO_AGENT_KEY } from './src/seed.js';
import { boot, handle } from './src/app.js';
import { bus } from './src/util.js';
import { BILLING_THRESHOLD_CENTS, startBillingTicker, stripeConfigured } from './src/stripe.js';

const PORT = Number(process.env.PORT || 4242);
const { loaded, seeded } = boot();
startBillingTicker(); // charge the card as soon as metered usage reaches the threshold (demo mode: the stand-in card)

// ---------- live updates (SSE) ----------
function stream(req, res) {
  res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive', 'Access-Control-Allow-Origin': '*' });
  res.write('retry: 2000\n\n');
  const onActivity = (msg) => res.write(`data: ${JSON.stringify(msg)}\n\n`);
  const ping = setInterval(() => res.write(': ping\n\n'), 20000);
  bus.on('activity', onActivity);
  req.on('close', () => {
    clearInterval(ping);
    bus.off('activity', onActivity);
  });
}

// Node request -> Web Request (body buffered, max 1 MB).
async function toRequest(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 1e6) throw Object.assign(new Error('Body too large'), { status: 413 });
    chunks.push(chunk);
  }
  const headers = new Headers();
  for (const [k, v] of Object.entries(req.headers)) {
    for (const one of [].concat(v)) headers.append(k, one);
  }
  const hasBody = !['GET', 'HEAD'].includes(req.method) && chunks.length;
  return new Request(new URL(req.url, `http://${req.headers.host || 'localhost'}`), { method: req.method, headers, body: hasBody ? Buffer.concat(chunks) : undefined });
}

const server = http.createServer(async (req, res) => {
  if (req.method === 'GET' && req.url.split('?')[0] === '/api/stream') return stream(req, res);
  try {
    const response = await handle(await toRequest(req));
    res.writeHead(response.status, Object.fromEntries(response.headers));
    res.end(Buffer.from(await response.arrayBuffer()));
  } catch (err) {
    if (!err.status) console.error(err);
    if (!res.headersSent) res.writeHead(err.status || 500, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ error: err.status ? 'bad_request' : 'server_error', message: err.message }));
  }
});

server.listen(PORT, () => {
  console.log(`\nAgentPay demo running at http://localhost:${PORT}`);
  console.log(`  Blog              http://localhost:${PORT}/blog`);
  console.log(`  Creator           http://localhost:${PORT}/creator`);
  console.log(`  Agent owner       http://localhost:${PORT}/owner  (sign-up first: /owner/signup, redo with ?restart)`);
  console.log(`  Agent docs        http://localhost:${PORT}/llms.txt`);
  console.log(`  Demo agent key    ${DEMO_AGENT_KEY}`);
  console.log(
    stripeConfigured()
      ? `  Stripe            test mode: Checkout, meter, card charged every $${(BILLING_THRESHOLD_CENTS / 100).toFixed(2)}${process.env.STRIPE_WEBHOOK_SECRET ? '' : '. No STRIPE_WEBHOOK_SECRET: run npm run stripe:listen'}`
      : '  Stripe            not configured: the card step uses the demo checkout (set STRIPE_SECRET_KEY in .env)',
  );
  console.log(`  (${loaded} articles loaded${seeded ? ', demo data seeded' : ''})\n`);
});
