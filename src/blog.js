// The creator's site: a research blog. Humans read for free. Requests that look like AI agents get the
// free preview and an HTTP 402 with prices, unless they send an agent key, in which case the read is bought.
import { all } from './db.js';
import { plans } from './subscriptions.js';
import { renderMarkdown } from './markdown.js';
import { PUBLISHER, articleBySlug, pricing, previewOf, purchaseRead, agentFromRequest, runFromRequest } from './gateway.js';
import { escapeHtml as e, fmt } from './util.js';

const AGENT_UA = /(bot|crawl|spider|agent|gpt|claude|anthropic|perplexity|headless|python|curl|wget|node|undici|axios|go-http|okhttp|java\/)/i;

export function looksLikeAgent(req, url) {
  if (url.searchParams.get('human') === '1') return false;
  if (url.searchParams.get('agent') === '1') return true;
  if (req.headers['authorization'] || req.headers['x-agentpay-key']) return true;
  const ua = req.headers['user-agent'] || '';
  return !/Mozilla/.test(ua) || AGENT_UA.test(ua);
}

const priceLine = (p) =>
  p.access === 'free' ? 'Free for AI agents' : p.access === 'blocked' ? 'Not offered to AI agents' : `AI agents: ${fmt(p.read_cents)} to read · ${fmt(p.cite_cents)} to cite`;

const fmtDate = (d) => new Date(`${d}T00:00:00`).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' });
const paywallBox = (title, html) => `<div class="paywall"><h3>${e(title)}</h3><p>${html}</p></div>`;
const readMins = (md) => Math.max(1, Math.round(md.split(/\s+/).length / 220));

function layout({ title, description = '', body, head = '' }) {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${e(title)}</title>
<meta name="description" content="${e(description)}">
<link rel="agentpay" href="/.well-known/agentpay.json">
<link rel="alternate" type="text/plain" title="Instructions for AI agents" href="/llms.txt">
${head}
<link rel="preconnect" href="https://fonts.googleapis.com">
<link href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600&family=Source+Serif+4:ital,opsz,wght@0,8..60,400;0,8..60,600;1,8..60,400&display=swap" rel="stylesheet">
<link rel="stylesheet" href="/static/blog.css">
</head>
<body>
<header class="mast">
  <div class="wrap mast-row">
    <a class="logo" href="/blog"><span class="logo-mark" aria-hidden="true"></span>${e(PUBLISHER)}</a>
    <nav><a href="/blog#research">Research</a><a href="/blog#datasets">Datasets</a><a class="ap" href="/llms.txt" title="This site sells agent access through AgentPay">AgentPay enabled</a><a class="subscribe" href="/blog/subscribe">Subscribe</a></nav>
  </div>
</header>
${body}
<footer class="foot">
  <div class="wrap">
    <p><strong>${e(PUBLISHER)}</strong> publishes open research on the geography of Chennai.</p>
    <p class="fine">Demo content for the AgentPay prototype. Figures are illustrative and should not be used for research or decisions. AI agents: see <a href="/llms.txt">/llms.txt</a> for prices and how to pay.</p>
  </div>
</footer>
</body>
</html>`;
}

export function renderIndex() {
  const rows = all('SELECT * FROM articles ORDER BY published DESC');
  const card = (a) => {
    const p = pricing(a);
    const tags = a.tags.split(',').map((t) => t.trim()).filter(Boolean).slice(0, 3);
    return `<article class="card${a.kind === 'dataset' ? ' card-data' : ''}">
      <div class="kicker">${a.kind === 'dataset' ? '<span class="pill">Dataset</span>' : ''}${tags.map((t) => `<span>${e(t)}</span>`).join('')}</div>
      <h3><a href="/blog/${e(a.slug)}">${e(a.title)}</a></h3>
      <p>${e(a.summary)}</p>
      <div class="meta"><span>${e(a.author)} · ${fmtDate(a.published)}</span><span class="price price-${p.access}">${priceLine(p)}</span></div>
    </article>`;
  };
  const research = rows.filter((a) => a.kind !== 'dataset');
  const datasets = rows.filter((a) => a.kind === 'dataset');
  const [lead, ...rest] = research;
  return layout({
    title: `${PUBLISHER}: research on the geography of Chennai`,
    description: 'Open research on Chennai’s coast, water, heat and the growing city.',
    body: `<main>
  <section class="hero"><div class="wrap">
    <p class="eyebrow">Field notes · remote sensing · open data</p>
    <h1>Research on the geography of Chennai</h1>
    <p class="lede">Coastlines, lakes, heat, floods and the growing city, measured from satellites, field transects and public records.</p>
  </div></section>
  <div class="wrap">
    ${lead ? `<section class="lead">${card(lead)}</section>` : ''}
    <h2 class="section-title" id="research">Latest research</h2>
    <section class="grid">${rest.map(card).join('')}</section>
    ${datasets.length ? `<h2 class="section-title" id="datasets">Datasets</h2><section class="grid">${datasets.map(card).join('')}</section>` : ''}
  </div>
</main>`,
  });
}

// Returns { status, html, headers }.
export function renderArticle(req, url, slug) {
  const a = articleBySlug(slug);
  if (!a) return { status: 404, html: layout({ title: 'Not found', body: '<main class="wrap"><h1 class="title">Not found</h1><p><a href="/blog">Back to the blog</a></p></main>' }) };
  const p = pricing(a);
  const isAgent = looksLikeAgent(req, url);
  const tags = a.tags.split(',').map((t) => t.trim()).filter(Boolean);
  const headers = {
    'X-AgentPay-Access': p.access,
    'X-AgentPay-Read-Price': String(p.read_cents),
    'X-AgentPay-Cite-Price': String(p.cite_cents),
    'X-AgentPay-Currency': 'usd',
  };

  let status = 200;
  let bodyMd = a.body;
  let notice = '';

  if (isAgent) {
    const agent = agentFromRequest(req);
    const keyed = agent && !agent.invalid;
    const r = keyed ? runFromRequest(req, agent) : { runId: null };
    const preview = () => {
      bodyMd = previewOf(a, p);
    };
    if (r.error) {
      status = r.error.status;
      preview();
      notice = paywallBox('Run problem', e(r.error.body.message));
    } else if (p.access === 'blocked') {
      status = 403;
      preview();
      notice = paywallBox('Not available to AI agents', 'The publisher does not sell this item to agents.');
    } else if (p.access === 'free') {
      if (keyed) purchaseRead(agent, a, r.runId); // logged as a $0 read
    } else if (keyed) {
      const result = purchaseRead(agent, a, r.runId);
      if (result.status === 200) {
        const lic = result.body.license;
        notice = `<div class="receipt-note">Paid read for agent <strong>${e(agent.name)}</strong>: ${fmt(lic.charged_cents)}${lic.reused ? ' (already licensed)' : ''}. Cite this piece in an answer for ${fmt(p.cite_cents)}.</div>`;
      } else {
        status = result.status;
        preview();
        notice = paywallBox('Purchase blocked', e(result.body.message || result.body.error));
      }
    } else if (agent?.invalid) {
      status = 401;
      preview();
      notice = paywallBox('Unknown agent key', 'Check the key in your AgentPay owner dashboard.');
    } else {
      status = 402;
      preview();
      notice = `<div class="paywall">
          <p class="eyebrow">Payment required · AgentPay</p>
          <h3>You're reading the free preview</h3>
          <p>AI agents can buy the full ${a.kind === 'dataset' ? 'dataset' : 'article'} for <strong>${fmt(p.read_cents)}</strong>, and pay <strong>${fmt(p.cite_cents)}</strong> more only if they cite it in an answer.</p>
          <pre>GET /api/articles/${e(a.slug)}
Authorization: Bearer &lt;agent key&gt;</pre>
          <p class="fine">Details: <a href="/llms.txt">/llms.txt</a> · <a href="/.well-known/agentpay.json">/.well-known/agentpay.json</a></p>
        </div>`;
    }
  }

  const html = layout({
    title: `${a.title} · ${PUBLISHER}`,
    description: a.summary,
    head: `<meta name="agentpay:read_price_cents" content="${p.read_cents}"><meta name="agentpay:cite_price_cents" content="${p.cite_cents}"><link rel="alternate" type="application/json" href="/api/articles/${e(a.slug)}/preview">`,
    body: `<main class="wrap article">
  <p class="kicker">${a.kind === 'dataset' ? '<span class="pill">Dataset</span>' : ''}${tags.map((t) => `<span>${e(t)}</span>`).join('')}</p>
  <h1 class="title">${e(a.title)}</h1>
  <p class="dek">${e(a.summary)}</p>
  <p class="byline">${e(a.author)} · ${fmtDate(a.published)} · ${readMins(a.body)} min read</p>
  <div class="agent-strip price-${p.access}"><span class="dot"></span>${priceLine(p)}<a href="/llms.txt">How agents pay</a></div>
  ${notice && status === 200 ? notice : ''}
  <div class="prose">${renderMarkdown(bodyMd)}</div>
  ${notice && status !== 200 ? notice : ''}
  <p class="back"><a href="/blog">← All research</a></p>
</main>`,
  });
  return { status, html, headers };
}

const planCopy = {
  monthly: { per: 'month', note: 'Cancel any time.' },
  yearly: { per: 'year', note: 'Two months free.' },
};

export function renderSubscribe(error = '') {
  const cards = plans()
    .map((p) => {
      const c = planCopy[p.id] || { per: p.interval, note: '' };
      return `<form class="plan${p.id === 'yearly' ? ' plan-best' : ''}" method="post" action="/blog/subscribe">
        <input type="hidden" name="plan" value="${e(p.id)}">
        <p class="eyebrow">${e(p.name)}</p>
        <p class="plan-price"><span>${fmt(p.price_cents)}</span> / ${e(c.per)}</p>
        <p class="plan-note">${e(c.note)}</p>
        <button type="submit">Subscribe ${p.id === 'yearly' ? 'yearly' : 'monthly'}</button>
      </form>`;
    })
    .join('');
  return layout({
    title: `Subscribe · ${PUBLISHER}`,
    description: 'Support open research on the geography of Chennai.',
    body: `<main class="wrap article">
  <p class="eyebrow">Support the lab</p>
  <h1 class="title">Keep Chennai's geography research open</h1>
  <p class="dek">Everything we publish stays free to read. Subscribers pay for the fieldwork, satellite imagery and mapping behind it.</p>
  ${error ? `<div class="paywall"><p>${e(error)}</p></div>` : ''}
  <div class="plans">${cards}</div>
  <p class="fine">Demo mode: subscribing records a demo subscription and no card is charged. In production this step opens Stripe Checkout.</p>
  <p class="back"><a href="/blog">← All research</a></p>
</main>`,
  });
}

export function renderSubscribed(plan) {
  return layout({
    title: `Thank you · ${PUBLISHER}`,
    body: `<main class="wrap article">
  <p class="eyebrow">Subscribed</p>
  <h1 class="title">Thank you for supporting the lab</h1>
  <p class="dek">You're on the ${e(plan.name.toLowerCase())} plan at ${fmt(plan.price_cents)} a ${e(plan.interval)}.</p>
  <div class="receipt-note">Demo mode: no card was charged. The subscription now shows in the creator dashboard.</div>
  <p class="back"><a href="/blog">← Back to the research</a></p>
</main>`,
  });
}
