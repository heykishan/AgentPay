// Agent owner page: the agent's on/off switch and limits, "Ask", the answer receipt, recent answers.
import { $, $$, api, money, esc, toCents, toDollars, toast, live, debounce, ago, renderReceipt, cardLabel } from '/static/common.js';

// The first example hits the $2.00 dataset, which Atlas's $0.50 per-item limit blocks.
const EXAMPLES = ['Which parts of Chennai flood most often, and why?', 'Why is the coast north of Chennai port eroding?'];
const STEP_LABEL = { catalog: 'Browse', preview: 'Preview', read: 'Paid', blocked: 'Blocked', compose: 'Writing', answer: 'Done' };

let agent = null; // the owner's first agent (Atlas in the seed)
let running = null; // sim id while the demo agent runs

function buildControls(a) {
  $('#controls').dataset.id = a.id;
  $('#controls').innerHTML = `
    <div class="card-head">
      <div><h2>${esc(a.name)}</h2><p class="hint">${esc(a.purpose || 'Agent')}</p></div>
      <label class="toggle"><input type="checkbox" id="status"><span class="track"></span><span id="status-label"></span></label>
    </div>
    <div class="fields">
      <label class="field">Max per item<span class="money-input"><input class="input num" data-limit="item_cents" type="number" min="0" step="0.01"></span></label>
      <label class="field">Max per answer<span class="money-input"><input class="input num" data-limit="answer_cents" type="number" min="0" step="0.01"></span></label>
      <label class="field">Max per month<span class="money-input"><input class="input num" data-limit="month_cents" type="number" min="0" step="0.01"></span></label>
    </div>
    <div class="spent">
      <div class="inline" style="justify-content:space-between"><span class="small">Spent this month</span><span class="small num" id="spent-text"></span></div>
      <div class="meter"><i id="spent-bar"></i></div>
      <div class="small muted" id="blocked-text"></div>
    </div>`;
  $('#ask-title').textContent = `Ask ${a.name}`;
}

function updateControls(a) {
  const active = a.status === 'active';
  $('#status').checked = active;
  $('#status-label').textContent = active ? 'Active' : 'Paused';
  for (const input of $$('[data-limit]')) {
    if (input !== document.activeElement) input.value = toDollars(a.limits[input.dataset.limit]);
  }
  const m = a.month;
  const pct = Math.min(100, (m.month_cents / Math.max(1, a.limits.month_cents)) * 100);
  $('#spent-text').textContent = `${money(m.month_cents)} of ${money(a.limits.month_cents)}`;
  $('#spent-bar').style.width = `${pct}%`;
  $('#spent-bar').parentElement.classList.toggle('hot', pct > 80);
  $('#blocked-text').textContent = m.blocked ? `${m.blocked} purchase${m.blocked === 1 ? '' : 's'} refused by limits this month` : 'No purchases refused this month';
}

function renderRuns(runs) {
  $('#runs').innerHTML = runs.length
    ? runs
        .map(
          (r) => `<li>
        <div style="min-width:0"><a class="q" href="/receipt/${esc(r.id)}" target="_blank">${esc(r.question)}</a>
          <div class="meta">${ago(r.created_at)} · ${r.reads} bought · ${r.cites} cited${r.blocked ? ` · <span class="tag warn">${r.blocked} blocked</span>` : ''}</div></div>
        <div class="tot num">${money(r.total_cents)}</div>
      </li>`,
        )
        .join('')
    : '<li class="empty">No answers yet.</li>';
}

// "Paying with Visa •••• 4242 · charged every $1.00 · $0.42 since the last charge · last charge $1.04 (in_…)"
function billingLine(o) {
  const b = o.billing;
  if (o.owner.billing_status === 'past_due') return `<span class="tag warn">Card charge failed</span> ${esc(cardLabel(o.owner.card))} was declined, so ${esc(agent?.name || 'the agent')} is paused.`;
  if (!o.owner.card) return '';
  const parts = [`Paying with ${esc(cardLabel(o.owner.card))}`, `charged every ${money(b.threshold_cents)} of usage`];
  if (b.stripe_connected) parts.push(`<span class="num">${money(b.unbilled_cents)}</span> since the last charge`);
  const inv = b.last_invoice;
  if (inv?.status === 'paid') parts.push(`last charge <span class="num">${money(inv.amount_cents)}</span> (${inv.url ? `<a href="${esc(inv.url)}" target="_blank" rel="noopener">${esc(inv.id)}</a>` : esc(inv.id)})`);
  return parts.join(' · ');
}

async function refresh() {
  const [o, runs] = await Promise.all([api('/api/owner/summary'), api('/api/owner/runs')]);
  if (!o.owner.onboarded) return void location.replace('/owner/signup'); // the local server redirects before this
  $('#owner-name').textContent = o.owner.name;
  $('#billing').innerHTML = billingLine(o);
  const next = o.agents.find((a) => a.id === agent?.id) || o.agents[0];
  if (!next) return;
  if (String(next.id) !== $('#controls').dataset.id) buildControls(next);
  agent = next;
  updateControls(next);
  renderRuns(runs.filter((r) => r.agent_id === next.id).slice(0, 3));
}

$('#controls').addEventListener('change', async (e) => {
  if (!agent) return;
  try {
    if (e.target.id === 'status') {
      const status = e.target.checked ? 'active' : 'paused';
      await api(`/api/owner/agents/${agent.id}`, { method: 'PUT', body: { status } });
      toast(status === 'active' ? `${agent.name} can buy again.` : `${agent.name} is paused. Every purchase will be refused.`);
    } else if (e.target.dataset.limit) {
      const cents = toCents(e.target.value);
      if (cents == null) return refresh();
      await api(`/api/owner/agents/${agent.id}`, { method: 'PUT', body: { limits: { [e.target.dataset.limit]: cents } } });
      toast(`Limit saved: ${money(cents)}.`);
    }
  } catch (err) {
    toast(`Couldn't save: ${err.message}`);
  }
  refresh();
});

$('#examples').innerHTML = EXAMPLES.map((q) => `<button type="button" class="chip">${esc(q)}</button>`).join('');
$('#examples').addEventListener('click', (e) => {
  const chip = e.target.closest('.chip');
  if (!chip) return;
  $('#ask').q.value = chip.textContent;
  $('#ask').requestSubmit();
});

$('#ask').addEventListener('submit', async (e) => {
  e.preventDefault();
  if (running || !agent) return;
  const question = e.target.q.value.trim();
  if (!question) return;
  running = `sim_${Date.now()}`;
  const btn = $('#ask button[type=submit]');
  btn.disabled = true;
  btn.textContent = 'Working…';
  $('#ask-out').innerHTML = `<ul class="trace" id="trace"></ul><div id="ask-receipt"></div>`;
  try {
    // With the live stream, the server paces the agent and its steps arrive as they happen. Without it (Netlify),
    // the agent runs at full speed and we replay its steps here.
    const streamed = feed.mode === 'sse';
    const receipt = await api('/api/demo/ask', { method: 'POST', body: { agent_id: agent.id, question, sim_id: running, pace_ms: streamed ? 450 : 0 } });
    if (!$('#trace')?.children.length) {
      for (const s of receipt.steps || []) {
        if (addStep(s)) await new Promise((r) => setTimeout(r, 350));
      }
    }
    $('#ask-receipt').innerHTML = renderReceipt(receipt, { id: 'ask' });
  } catch (err) {
    $('#ask-receipt').innerHTML = `<p class="tag warn">${esc(err.message)}</p>`;
  } finally {
    running = null;
    btn.disabled = false;
    btn.textContent = 'Ask';
    refresh();
  }
});

// Adds one agent step to the trace. Returns false for steps the trace doesn't show.
function addStep(s) {
  if (!STEP_LABEL[s.type] || !$('#trace')) return false;
  $('#trace').insertAdjacentHTML('beforeend', `<li class="${s.type}"><span class="k">${STEP_LABEL[s.type]}</span><span>${esc(s.text)}</span></li>`);
  return true;
}

// Demo only: wipes the data back to the seed, then starts over at sign-up.
$('#reset-demo').addEventListener('click', async (e) => {
  if (running) return toast('Wait for the answer to finish.');
  if (!confirm('Reset the demo? Meridian Labs goes back to sign-up, every live payment is cleared and the seeded data is restored.')) return;
  e.target.disabled = true;
  try {
    await api('/api/demo/reset', { method: 'POST' });
    location.replace('/owner/signup');
  } catch (err) {
    toast(`Couldn't reset: ${err.message}`);
    e.target.disabled = false;
  }
});

const soon = debounce(() => refresh().catch(console.error), 250);
const feed = live((msg) => {
  if (msg.type === 'sim' && msg.sim_id === running) return void addStep(msg.step);
  if (msg.type === 'billing') {
    const inv = msg.invoice;
    toast(inv.status === 'paid' ? `Stripe charged ${money(inv.amount_cents)} to ${cardLabel(inv.card)}.` : `The ${money(inv.amount_cents)} charge to ${cardLabel(inv.card)} failed. ${agent?.name || 'Your agent'} is paused.`);
  }
  if (['event', 'answer', 'agent', 'owner', 'billing', 'reset', 'changed'].includes(msg.type)) soon();
});
setInterval(() => !running && refresh().catch(() => {}), 30000); // keeps "x min ago" fresh

refresh().catch((err) => toast(`Couldn't load: ${err.message}`));
