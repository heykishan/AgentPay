import { $, $$, api, money, esc, toCents, toDollars, toast, live, debounce, feedRow, barChart, ago, renderReceipt } from '/static/common.js';

const EXAMPLES = [
  'Which parts of Chennai flood most often, and why?',
  'Why is the coast north of Chennai port eroding?',
  'How has the OMR corridor changed Chennai’s land and heat?',
  'What caused Chennai’s 2019 water crisis?',
];
const SERIES = [
  { key: 'read_cents', label: 'Reads', color: 'var(--chart-read)' },
  { key: 'cite_cents', label: 'Citations', color: 'var(--chart-cite)' },
];

let summary = null;
let selectedId = Number(new URLSearchParams(location.search).get('agent')) || null;
let running = null; // sim id while the demo agent runs
const seen = new Set();

const selected = () => summary?.agents.find((a) => a.id === selectedId) || summary?.agents[0];

function renderTabs(s) {
  $('#agent-tabs').innerHTML =
    s.agents
      .map(
        (a) => `<button class="agent-tab${a.id === selected().id ? ' on' : ''}" data-id="${a.id}">
        <span><span class="nm">${esc(a.name)}</span><div class="pp">${esc(a.purpose || 'Agent')}</div></span>
        <span class="tag ${a.status === 'active' ? 'good' : 'mute'}">${a.status === 'active' ? 'Active' : 'Paused'}</span>
      </button>`,
      )
      .join('') + '<button class="agent-tab add" id="add-agent">+ New agent</button>';
}

function renderKpis(a, period, flash) {
  const m = a.month;
  const pct = Math.min(100, (m.month_cents / Math.max(1, a.limits.month_cents)) * 100);
  const tiles = [
    [`Spent in ${period.label.split(' ')[0]}`, money(m.month_cents), `<div class="meter${pct > 80 ? ' hot' : ''}" style="margin-top:8px"><i style="width:${pct}%"></i></div><div class="kpi-sub num">of ${money(a.limits.month_cents)} monthly limit</div>`],
    ['Answers', m.answers, '<div class="kpi-sub">this month</div>'],
    ['Reads bought', m.reads, `<div class="kpi-sub">${m.previews} free previews</div>`],
    ['Citations paid', m.cites, '<div class="kpi-sub">sources credited in answers</div>'],
    ['Blocked by limits', m.blocked, '<div class="kpi-sub">purchases refused</div>'],
  ];
  const el = $('#kpis');
  const prev = $$('.kpi-value', el).map((n) => n.textContent);
  el.innerHTML = tiles
    .map(([label, value, sub], i) => `<div class="kpi${flash && prev[i] && prev[i] !== String(value) ? ' flash' : ''}"><div class="kpi-label">${label}</div><div class="kpi-value num">${value}</div>${sub}</div>`)
    .join('');
}

function renderControls(a) {
  $('#controls').innerHTML = `
    <div class="card-head">
      <div><h2>${esc(a.name)}</h2><p class="hint">${esc(a.purpose || 'Agent')}</p></div>
      <label class="toggle"><input type="checkbox" id="status" ${a.status === 'active' ? 'checked' : ''}><span class="track"></span><span id="status-label">${a.status === 'active' ? 'Active' : 'Paused'}</span></label>
    </div>
    <form id="limits" class="stack">
      <div class="fields">
        <label class="field">Per item<span class="money-input"><input class="input num" name="item" type="number" min="0" step="0.01" value="${toDollars(a.limits.item_cents)}" required></span></label>
        <label class="field">Per answer<span class="money-input"><input class="input num" name="answer" type="number" min="0" step="0.01" value="${toDollars(a.limits.answer_cents)}" required></span></label>
        <label class="field">Per month<span class="money-input"><input class="input num" name="month" type="number" min="0" step="0.01" value="${toDollars(a.limits.month_cents)}" required></span></label>
      </div>
      <p class="hint" style="margin:0">The gateway refuses any read or cite that would go over a limit, before money moves.</p>
      <div class="form-actions" style="margin-top:0"><button class="btn primary" type="submit">Save limits</button></div>
    </form>
    <div style="margin-top:18px;padding-top:16px;border-top:1px solid var(--hairline)">
      <div class="kpi-label" style="margin-bottom:6px">Agent key</div>
      <div class="inline" style="flex-wrap:nowrap"><code class="key" id="key">${esc(a.api_key)}</code><button class="btn ghost small" id="copy">Copy</button><button class="btn ghost small" id="rotate">Rotate</button></div>
      <p class="hint">Send as <code>Authorization: Bearer …</code>. Agent docs: <a href="/llms.txt" target="_blank">/llms.txt</a></p>
    </div>`;

  $('#status').addEventListener('change', async (e) => {
    const status = e.target.checked ? 'active' : 'paused';
    await api(`/api/owner/agents/${a.id}`, { method: 'PUT', body: { status } });
    toast(status === 'active' ? `${a.name} is active.` : `${a.name} is paused. It can't buy anything.`);
    refresh({ controls: true });
  });
  $('#limits').addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = e.target;
    await api(`/api/owner/agents/${a.id}`, { method: 'PUT', body: { limits: { item_cents: toCents(f.item.value), answer_cents: toCents(f.answer.value), month_cents: toCents(f.month.value) } } });
    toast('Limits saved.');
    refresh({ controls: true });
  });
  $('#copy').addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(a.api_key);
      toast('Key copied.');
    } catch {
      toast('Copy failed. Select the key and copy it manually.');
    }
  });
  $('#rotate').addEventListener('click', async () => {
    if (!confirm(`Rotate ${a.name}'s key? The old key stops working right away.`)) return;
    await api(`/api/owner/agents/${a.id}`, { method: 'PUT', body: { rotate_key: true } });
    toast('New key issued.');
    refresh({ controls: true });
  });
}

function renderRuns(runs) {
  $('#runs').innerHTML = runs.length
    ? runs
        .map(
          (r) => `<li>
        <div style="min-width:0"><a class="q" href="/receipt/${esc(r.id)}" target="_blank">${esc(r.question)}</a>
          <div class="meta">${esc(r.agent_name)} · ${ago(r.created_at)} · ${r.reads} read${r.reads === 1 ? '' : 's'} · ${r.cites} cited${r.blocked ? ` · <span class="tag warn">${r.blocked} blocked</span>` : ''}${r.answered_at ? '' : ' · <span class="tag mute">in progress</span>'}</div></div>
        <div class="tot num">${money(r.total_cents)}</div>
      </li>`,
        )
        .join('')
    : '<li class="empty">No answers yet. Ask the agent a question.</li>';
}

function renderFeed(events) {
  const first = seen.size === 0;
  $('#feed').innerHTML = events.length
    ? events
        .map((ev) => {
          const isNew = !first && !seen.has(ev.id);
          seen.add(ev.id);
          return feedRow(ev, { who: ev.agent_name, isNew });
        })
        .join('')
    : '<li class="empty">No activity yet.</li>';
}

function renderBilling(s) {
  const b = s.billing;
  const month = s.agents.reduce((t, a) => t + a.month.month_cents, 0);
  $('#billing').innerHTML = `
    <div class="card-head"><div><h2>Billing</h2><p class="hint">${esc(s.period.label)}</p></div><span class="tag ${b.stripe_connected ? 'good' : 'mute'}">${b.stripe_connected ? 'Stripe connected' : 'Stripe not connected'}</span></div>
    <div class="kpi-label">Usage this period, all agents</div>
    <div class="big-money num" style="margin:4px 0 14px">${money(month)}</div>
    <div class="kv"><span>Charged reads and citations</span><span class="num">${b.meter_events_queued.toLocaleString()} usage events</span></div>
    <div class="kv"><span>Payment method</span><span class="muted">None on file</span></div>
    <div class="form-actions" style="justify-content:flex-start"><button class="btn" disabled title="Not wired in this demo">Add a card with Stripe Checkout</button></div>
    <p class="hint" style="margin-top:10px">Stripe Billing isn't wired in this demo. Each charged read and citation is recorded as a usage event ready for a Billing meter.</p>`;
}

async function refresh({ controls = false, flash = false } = {}) {
  const [s, events] = await Promise.all([api('/api/owner/summary'), api('/api/owner/activity')]);
  summary = s;
  if (!selectedId || !s.agents.some((a) => a.id === selectedId)) selectedId = s.agents[0]?.id;
  const a = selected();
  $('#owner-name').textContent = s.owner.name;
  renderTabs(s);
  renderKpis(a, s.period, flash);
  if (controls || !$('#limits') || !$('#controls').contains(document.activeElement)) renderControls(a);
  renderFeed(events);
  renderBilling(s);
  barChart($('#chart'), s.daily, SERIES);
  renderRuns(await api('/api/owner/runs'));
}

$('#agent-tabs').addEventListener('click', async (e) => {
  if (e.target.closest('#add-agent')) {
    const name = prompt('Name for the new agent', 'Analyst');
    if (!name) return;
    const a = await api('/api/owner/agents', { method: 'POST', body: { name, purpose: 'New agent' } });
    selectedId = a.id;
    toast(`${a.name} created with its own key.`);
    return refresh({ controls: true });
  }
  const tab = e.target.closest('.agent-tab');
  if (!tab) return;
  selectedId = Number(tab.dataset.id);
  history.replaceState(null, '', `?agent=${selectedId}`);
  refresh({ controls: true });
});

$('#examples').innerHTML = EXAMPLES.map((q) => `<button type="button" class="chip">${esc(q)}</button>`).join('');
$('#examples').addEventListener('click', (e) => {
  const chip = e.target.closest('.chip');
  if (!chip) return;
  $('#ask').q.value = chip.textContent;
  $('#ask').requestSubmit();
});

const STEP_LABEL = { start: 'Run', catalog: 'Catalog', preview: 'Preview', read: 'Bought', blocked: 'Blocked', compose: 'Writing', answer: 'Done' };

$('#ask').addEventListener('submit', async (e) => {
  e.preventDefault();
  if (running) return;
  const a = selected();
  const question = e.target.q.value.trim();
  if (!question) return;
  running = `sim_${Date.now()}`;
  const btn = $('#ask button[type=submit]');
  btn.disabled = true;
  btn.textContent = 'Working…';
  $('#ask-out').innerHTML = `<div class="eyebrow">${esc(a.name)} is working</div><ul class="trace" id="trace"></ul><div id="ask-receipt"></div>`;
  try {
    const receipt = await api('/api/demo/ask', { method: 'POST', body: { agent_id: a.id, question, sim_id: running } });
    $('#ask-receipt').innerHTML = `<div style="margin-top:18px">${renderReceipt(receipt, { id: 'ask' })}</div>`;
  } catch (err) {
    $('#ask-receipt').innerHTML = `<p class="tag warn" style="margin-top:12px">${esc(err.message)}</p>`;
  } finally {
    running = null;
    btn.disabled = false;
    btn.textContent = 'Ask';
    refresh({ flash: true });
  }
});

const soon = debounce(() => refresh({ flash: true }).catch(console.error), 250);
live((msg) => {
  if (msg.type === 'sim' && msg.sim_id === running) {
    const s = msg.step;
    $('#trace')?.insertAdjacentHTML('beforeend', `<li class="${s.type}"><span class="k">${STEP_LABEL[s.type] || s.type}</span><span>${esc(s.text)}</span></li>`);
    return;
  }
  if (msg.type === 'event' || msg.type === 'answer' || msg.type === 'agent') soon();
});
window.addEventListener('resize', debounce(() => summary && barChart($('#chart'), summary.daily, SERIES), 150));
setInterval(() => !running && refresh().catch(() => {}), 30000);

refresh({ controls: true }).catch((err) => toast(`Couldn't load: ${err.message}`));
