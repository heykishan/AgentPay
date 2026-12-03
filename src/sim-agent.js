// A scripted stand-in for a real AI agent (no LLM). It goes through the same public HTTP protocol a
// real agent would: discover -> start a run -> preview candidates -> buy reads -> answer with citations.
// Used by `npm run agent` and the "Ask your agent" panel in the owner dashboard.
import { splitBlocks } from './markdown.js';

const STOP = new Set(
  'a an and are as at be been by can do does for from had has have how i in into is it its of on or our than that the their there these this those to was were what when where which who why will with would about much many most more chennai chennais city'.split(' '),
);

export function tokens(s) {
  return (String(s).toLowerCase().match(/[a-z0-9]+/g) || [])
    .filter((w) => w.length > 2 && !STOP.has(w))
    .map((w) => (w.length > 4 ? w.replace(/(ing|ed|es|s)$/, '') : w)); // light stemming: flood/floods/flooding all match
}

export function scoreItem(item, qTokens) {
  const title = new Set(tokens(item.title));
  const tags = new Set(tokens((item.tags || []).join(' ')));
  const summary = new Set(tokens(item.summary));
  return qTokens.reduce((s, t) => s + (title.has(t) ? 3 : 0) + (tags.has(t) ? 2 : 0) + (summary.has(t) ? 1 : 0), 0);
}

function sentences(md) {
  return splitBlocks(md)
    .filter((b) => !/^(#|\||-|\d+\.|>)/.test(b.trim()))
    .flatMap((b) => b.replace(/\n/g, ' ').match(/[^.!?]+[.!?]+(\s|$)/g) || [])
    .map((s) => s.replace(/\*\*|\*|`/g, '').trim())
    .filter((s) => s.length > 40 && s.length < 360);
}

export function bestSentence(question, md, fallback) {
  const q = new Set(tokens(question));
  let best = null;
  let bestScore = 0;
  for (const s of sentences(md)) {
    const score = tokens(s).filter((t) => q.has(t)).length + (/\d/.test(s) ? 0.5 : 0);
    if (score > bestScore) [best, bestScore] = [s, score];
  }
  return best || fallback;
}

export function composeAnswer(question, sources) {
  if (!sources.length) {
    return "I couldn't buy any full sources within my spending limits, so I can't give a sourced answer to this question.";
  }
  const lines = sources.map((s, i) => `${bestSentence(question, s.body, s.summary)} [${i + 1}]`);
  return `Here is what the research says, from ${sources.length} source${sources.length > 1 ? 's' : ''}:\n\n${lines.join('\n\n')}`;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// `fetch` can be swapped for an in-process handler, so the server can run the agent without calling itself over the network.
export async function runSimAgent({ baseUrl, apiKey, question, onStep = () => {}, paceMs = 0, maxPreviews = 5, maxReads = 3, maxCites = 2, fetch = globalThis.fetch }) {
  const headers = { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}`, 'User-Agent': 'AgentPay-SimAgent/0.1' };
  const call = async (method, path, body, extra = {}) => {
    const res = await fetch(baseUrl + path,{ method, headers: { ...headers, ...extra }, body: body ? JSON.stringify(body) : undefined });
    return { status: res.status, body: await res.json().catch(() => ({})) };
  };
  const step = async (s) => {
    onStep(s);
    if (paceMs) await sleep(paceMs);
  };

  const started = await call('POST', '/api/runs', { question });
  if (started.status !== 200) throw new Error(`Could not start a run: ${started.body.message || started.status}`);
  const runId = started.body.run_id;
  const runHeader = { 'X-AgentPay-Run': runId };
  await step({ type: 'start', text: `Started run ${runId}` });

  const cat = await call('GET', '/api/catalog');
  const q = tokens(question);
  const ranked = cat.body.items.map((it) => ({ it, score: scoreItem(it, q) })).sort((a, b) => b.score - a.score);
  const shortlist = ranked.slice(0, maxPreviews);
  await step({ type: 'catalog', text: `Catalog has ${cat.body.items.length} items. Shortlisted ${shortlist.length}.` });

  for (const { it } of shortlist) {
    await call('GET', it.urls.preview, null, runHeader);
    await step({ type: 'preview', title: it.title, cents: 0, text: `Previewed "${it.title}" (free)` });
  }

  // Only buy what looks relevant after the preview (fall back to the top two).
  const relevant = shortlist.filter((r) => r.score > 0);
  const toBuy = relevant.length ? relevant : shortlist.slice(0, 2);
  const bought = [];
  for (const { it } of toBuy) {
    if (bought.length >= maxReads) break;
    const res = await call('GET', it.urls.read, null, runHeader);
    if (res.status === 200) {
      bought.push({ slug: it.slug, title: it.title, summary: it.summary, body: res.body.content_markdown });
      const c = res.body.license.charged_cents;
      await step({ type: 'read', title: it.title, cents: c, text: `Bought "${it.title}" for $${(c / 100).toFixed(2)}${res.body.license.reused ? ' (already licensed)' : ''}` });
    } else {
      await step({ type: 'blocked', title: it.title, cents: it.price.read_cents, text: `Blocked: "${it.title}". ${res.body.message || res.body.error}` });
    }
  }

  const cited = bought.slice(0, maxCites);
  const answer = composeAnswer(question, cited);
  await step({ type: 'compose', text: `Writing the answer, citing ${cited.length} source${cited.length === 1 ? '' : 's'}` });

  const done = await call('POST', `/api/runs/${runId}/answer`, { answer, citations: cited.map((c) => c.slug) });
  if (done.status !== 200) throw new Error(`Answer failed: ${done.body.message || done.status}`);
  await step({ type: 'answer', cents: done.body.total_cents, text: `Answer submitted. Total spent $${(done.body.total_cents / 100).toFixed(2)}` });
  return done.body;
}
