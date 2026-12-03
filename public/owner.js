// The demo stage: the agent owner (left) and the creator (right) on one screen.
import { $, $$, api, money, esc, toCents, toDollars, toast, live, debounce, feedRow, barChart, ago, renderReceipt } from '/static/common.js';

// The first example hits the $2.00 dataset, which Atlas's $0.50 per-item limit blocks.
const EXAMPLES = ['Which parts of Chennai flood most often, and why?', 'Why is the coast north of Chennai port eroding?'];
const SERIES = [
  { key: 'read_cents', label: 'Reads', color: 'var(--chart-read)' },
  { key: 'cite_cents', label: 'Citations', color: 'var(--chart-cite)' },
];
const STEP_LABEL = { catalog: 'Browse', preview: 'Preview', read: 'Paid', blocked: 'Blocked', compose: 'Writing', answer: 'Done' };

let creator = null;
let agent = null; // the owner's first agent (Atlas in the seed)
let running = null; // sim id while the demo agent runs
const seen = new Set();

// ---------- left: agent owner ----------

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
    const receipt = await api('/api/demo/ask', { method: 'POST', body: { agent_id: agent.id, question, sim_id: running } });
    $('#ask-receipt').innerHTML = renderReceipt(receipt, { id: 'ask' });
  } catch (err) {
    $('#ask-receipt').innerHTML = `<p class="tag warn">${esc(err.message)}</p>`;
  } finally {
    running = null;
    btn.disabled = false;
    btn.textContent = 'Ask';
    refresh({ flash: true });
  }
});

// ---------- right: creator ----------

function renderKpis(s, flash) {
  const a = s.totals.agents;
  const tiles = [
    ['From AI agents', money(a.earned_30d), 'last 30 days'],
    ['Earned today', money(a.earned_today), 'from agents'],
    ['Reads · citations', `${a.reads_30d.toLocaleString()} · ${a.cites_30d.toLocaleString()}`, 'paid, last 30 days'],
  ];
  const el = $('#kpis');
  const prev = $$('.kpi-value', el).map((n) => n.textContent);
  el.innerHTML = tiles
    .map(([label, value, sub], i) => `<div class="kpi${flash && prev[i] && prev[i] !== value ? ' flash' : ''}"><div class="kpi-label">${label}</div><div class="kpi-value num">${value}</div><div class="kpi-sub">${sub}</div></div>`)
    .join('');
}

function renderFeed(events) {
  const first = seen.size === 0;
  $('#feed').innerHTML = events.length
    ? events
        .map((ev) => {
          const isNew = !first && !seen.has(ev.id);
          seen.add(ev.id);
          return feedRow(ev, { who: `${ev.agent_name} (${ev.owner_name})`, isNew });
        })
        .join('')
    : '<li class="empty">No agent activity yet.</li>';
}

const priceInput = (field, value, placeholder, label) =>
  `<span class="money-input"><input class="input num" type="number" min="0" step="0.01" data-field="${field}" value="${value}" placeholder="${placeholder}" aria-label="${label}"></span>`;

function renderTable(s) {
  const d = s.defaults;
  const def = `<tr data-default>
      <td class="title-cell"><b>All other items</b><div class="sub">Default price, used unless an item sets its own</div></td>
      <td>${priceInput('read_cents', toDollars(d.read_cents), '', 'Default read price')}</td>
      <td>${priceInput('cite_cents', toDollars(d.cite_cents), '', 'Default cite price')}</td>
      <td></td>
    </tr>`;
  const rows = s.articles.map((a) => {
    const prices =
      a.access === 'paid'
        ? `<td>${priceInput('read_cents', toDollars(a.overrides.read_cents), toDollars(d.read_cents), 'Read price')}</td>
           <td>${priceInput('cite_cents', toDollars(a.overrides.cite_cents), toDollars(d.cite_cents), 'Cite price')}</td>`
        : `<td colspan="2"><span class="tag mute">${a.access === 'free' ? 'Free for agents' : 'Not sold to agents'}</span></td>`;
    return `<tr data-id="${a.id}">
      <td class="title-cell"><a href="/blog/${esc(a.slug)}?human=1" target="_blank">${esc(a.title)}</a>${a.kind === 'dataset' ? ' <span class="tag data">Dataset</span>' : ''}</td>
      ${prices}
      <td class="r num" data-stat="earned">${money(a.stats.earned_cents)}</td>
    </tr>`;
  });
  $('#pricing tbody').innerHTML = def + rows.join('');
}

function updateStats(s) {
  for (const a of s.articles) {
    const td = $(`#pricing tr[data-id="${a.id}"] [data-stat="earned"]`);
    const v = money(a.stats.earned_cents);
    if (td && td.textContent !== v) {
      td.textContent = v;
      td.classList.remove('flash');
      void td.offsetWidth;
      td.classList.add('flash');
    }
  }
}

// Save a price as soon as it changes. An empty item price falls back to the default.
$('#pricing').addEventListener('change', async (e) => {
  const input = e.target.closest('[data-field]');
  if (!input) return;
  const tr = input.closest('tr');
  const field = input.dataset.field;
  const cents = toCents(input.value);
  tr.classList.add('saving');
  try {
    if (tr.hasAttribute('data-default')) {
      if (cents == null) throw new Error('enter a default price');
      await api('/api/creator/defaults', { method: 'PUT', body: { [field]: cents } });
    } else {
      await api(`/api/creator/articles/${tr.dataset.id}`, { method: 'PUT', body: { [field]: cents } });
    }
    creator = await api('/api/creator/summary');
    renderTable(creator);
    const id = tr.dataset.id;
    $(id ? `#pricing tr[data-id="${id}"]` : '#pricing tr[data-default]')?.classList.add('saved');
    if (id) {
      const a = creator.articles.find((x) => String(x.id) === id);
      toast(`Saved. Agents now pay ${money(a.effective.read_cents)} to read, ${money(a.effective.cite_cents)} to cite.`);
    } else toast(`Default saved: ${money(creator.defaults.read_cents)} to read, ${money(creator.defaults.cite_cents)} to cite.`);
  } catch (err) {
    toast(`Couldn't save: ${err.message}`);
    tr.classList.remove('saving');
  }
});

// ---------- both ----------

async function refresh({ full = false, flash = false } = {}) {
  const [c, feed, o, runs] = await Promise.all([api('/api/creator/summary'), api('/api/creator/activity'), api('/api/owner/summary'), api('/api/owner/runs')]);
  creator = c;
  $('#publisher').textContent = c.publisher?.name || c.publisher || 'Chennai Geo Lab';
  renderKpis(c, flash);
  renderFeed(feed);
  if (full) renderTable(c);
  else updateStats(c);
  barChart($('#chart'), c.daily, SERIES, { height: 220 });

  $('#owner-name').textContent = o.owner.name;
  const next = o.agents.find((a) => a.id === agent?.id) || o.agents[0];
  if (next) {
    if (String(next.id) !== $('#controls').dataset.id) buildControls(next);
    agent = next;
    updateControls(next);
    renderRuns(runs.filter((r) => r.agent_id === next.id).slice(0, 3));
  }
}

const soon = debounce(() => refresh({ flash: true }).catch(console.error), 250);
live((msg) => {
  if (msg.type === 'sim' && msg.sim_id === running) {
    const s = msg.step;
    if (!STEP_LABEL[s.type]) return;
    $('#trace')?.insertAdjacentHTML('beforeend', `<li class="${s.type}"><span class="k">${STEP_LABEL[s.type]}</span><span>${esc(s.text)}</span></li>`);
    return;
  }
  if (['event', 'answer', 'agent'].includes(msg.type)) soon();
});
window.addEventListener('resize', debounce(() => creator && barChart($('#chart'), creator.daily, SERIES, { height: 220 }), 150));
setInterval(() => !running && refresh().catch(() => {}), 30000); // keeps "x min ago" fresh

refresh({ full: true }).catch((err) => toast(`Couldn't load: ${err.message}`));
