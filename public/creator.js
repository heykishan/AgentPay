import { $, $$, api, money, esc, toCents, toDollars, toast, live, debounce, feedRow, barChart } from '/static/common.js';

let summary = null;
const seen = new Set();

// Stack order, bottom to top. Subscriptions use the blog's teal; agent series keep indigo and ruby.
const VIEWS = {
  all: [
    { key: 'subs_cents', label: 'Reader subscriptions', color: 'var(--chart-subs)' },
    { key: 'read_cents', label: 'Agent reads', color: 'var(--chart-read)' },
    { key: 'cite_cents', label: 'Agent citations', color: 'var(--chart-cite)' },
  ],
  agents: [
    { key: 'read_cents', label: 'Agent reads', color: 'var(--chart-read)' },
    { key: 'cite_cents', label: 'Agent citations', color: 'var(--chart-cite)' },
  ],
};
let view = 'all';
try {
  if (localStorage.getItem('creator-chart-view') === 'agents') view = 'agents';
} catch {}

function renderChart(s) {
  const series = VIEWS[view];
  $('#legend').innerHTML = series.map((x) => `<span><i style="background:${x.color}"></i>${x.label}</span>`).join('');
  $$('.seg button').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.view === view)));
  barChart($('#chart'), s.daily, series, { height: 300 });
}

function renderKpis(s, flash = false) {
  const { all: t, agents: a, subscriptions: sub } = s.totals;
  const tiles = [
    ['Earned, last 30 days', money(t.earned_30d), 'readers and agents, before fees'],
    ['Reader subscriptions', money(sub.earned_30d), `${sub.active.toLocaleString()} active subscribers`],
    ['From AI agents', money(a.earned_30d), `${a.reads_30d.toLocaleString()} paid reads · ${a.cites_30d.toLocaleString()} citations`],
    ['Agent share', `${t.agent_share_pct}%`, 'of revenue, last 30 days'],
    ['Earned today', money(t.earned_today), `readers ${money(sub.earned_today)} · agents ${money(a.earned_today)}`],
  ];
  const el = $('#kpis');
  const prev = $$('.kpi-value', el).map((n) => n.textContent);
  el.innerHTML = tiles
    .map(([label, value, sub], i) => `<div class="kpi${flash && prev[i] && prev[i] !== value ? ' flash' : ''}"><div class="kpi-label">${label}</div><div class="kpi-value num">${value}</div><div class="kpi-sub">${sub}</div></div>`)
    .join('');
}

function renderSubscribers(s) {
  const sub = s.totals.subscriptions;
  const split = sub.by_plan.map((p) => `${p.active} ${p.name.toLowerCase()}`).join(' · ');
  const prices = sub.by_plan.map((p) => `${p.name} ${money(p.price_cents)}`).join(' · ');
  $('#subscribers').innerHTML = `
    <div class="card-head"><div><h2>Reader subscriptions</h2><p class="hint">People read free. Subscribers support the lab.</p></div></div>
    <div class="kpi-label">Active subscribers</div>
    <div class="big-money num" style="margin:4px 0 2px">${sub.active.toLocaleString()}</div>
    <div class="kpi-sub" style="margin-bottom:12px">${esc(split)}</div>
    <div class="kv"><span>Monthly recurring revenue</span><span class="num">${money(sub.mrr_cents)}</span></div>
    <div class="kv"><span>New, last 30 days</span><span class="num">${sub.new_30d}</span></div>
    <div class="kv"><span>Cancelled, last 30 days</span><span class="num">${sub.canceled_30d}</span></div>
    <div class="kv"><span>Plans</span><span class="num">${esc(prices)}</span></div>
    <p class="hint" style="margin-top:12px"><a href="/blog/subscribe" target="_blank">Subscribe page ↗</a> runs in demo mode: no card is charged.</p>`;
}

function renderPayout(s) {
  const p = s.payout;
  const parts = [
    ['Reader subscriptions', p.subscriptions_cents, 'var(--chart-subs)'],
    ['Agent reads', p.agent_read_cents, 'var(--chart-read)'],
    ['Agent citations', p.agent_cite_cents, 'var(--chart-cite)'],
  ];
  const gross = Math.max(1, p.gross_cents);
  $('#payout').innerHTML = `
    <div class="card-head"><div><h2>Payouts</h2><p class="hint">Last 30 days. Paid to your bank through Stripe Connect.</p></div></div>
    <div class="kpi-label">Net to you</div>
    <div class="big-money num" style="margin:4px 0 10px">${money(p.net_cents)}</div>
    <div class="mix" aria-hidden="true">${parts.map(([, c, col]) => (c ? `<i style="width:${(c / gross) * 100}%;background:${col}"></i>` : '')).join('')}</div>
    ${parts.map(([label, c, col]) => `<div class="kv"><span><i class="sw" style="background:${col}"></i>${label}</span><span class="num">${money(c)}</span></div>`).join('')}
    <div class="kv"><span>AgentPay fee (${p.fee_pct}% of agent revenue)</span><span class="num">−${money(p.fee_cents)}</span></div>
    <div class="form-actions" style="justify-content:flex-start">
      <button class="btn on-dark" disabled title="Not wired in this demo">Set up payouts with Stripe Connect</button>
    </div>
    <p class="hint" style="margin-top:10px">Before Stripe processing fees. Stripe Connect isn't wired in this demo.</p>`;
}

function accessSelect(a) {
  const opt = (v, label) => `<option value="${v}"${a.access === v ? ' selected' : ''}>${label}</option>`;
  return `<select class="input" data-field="access" aria-label="Agent access">${opt('paid', 'Paid')}${opt('free', 'Free')}${opt('blocked', 'Block agents')}</select>`;
}

function moneyCell(a, field, defCents) {
  const disabled = a.access !== 'paid';
  const val = a.overrides[field];
  return `<span class="money-input"><input class="input num" type="number" min="0" step="0.01" data-field="${field}"
    value="${disabled ? '' : toDollars(val)}" placeholder="${disabled ? (a.access === 'free' ? '0.00' : '—') : toDollars(defCents)}"
    ${disabled ? 'disabled' : ''} aria-label="${field === 'read_cents' ? 'Read' : 'Cite'} price"></span>`;
}

function statCells(a) {
  return `<td class="r num" data-stat="reads">${a.stats.reads}</td><td class="r num" data-stat="cites">${a.stats.cites}</td><td class="r num" data-stat="earned">${money(a.stats.earned_cents)}</td>`;
}

function renderTable(s) {
  const d = s.defaults;
  $('#pricing tbody').innerHTML = s.articles
    .map(
      (a) => `<tr data-id="${a.id}">
      <td class="title-cell"><a href="/blog/${esc(a.slug)}?human=1" target="_blank">${esc(a.title)}</a>
        <div class="sub">${a.kind === 'dataset' ? '<span class="tag data">Dataset</span> ' : ''}${esc(a.author)}</div></td>
      <td>${accessSelect(a)}</td>
      <td>${moneyCell(a, 'read_cents', d.read_cents)}</td>
      <td>${moneyCell(a, 'cite_cents', d.cite_cents)}</td>
      <td><input class="input num paras" type="number" min="0" max="5" step="1" data-field="preview_paras" value="${a.overrides.preview_paras ?? ''}" placeholder="${d.preview_paras}" aria-label="Preview paragraphs"></td>
      ${statCells(a)}
    </tr>`,
    )
    .join('');
}

function updateStats(s) {
  for (const a of s.articles) {
    const tr = $(`#pricing tr[data-id="${a.id}"]`);
    if (!tr) continue;
    for (const [k, v] of [['reads', a.stats.reads], ['cites', a.stats.cites], ['earned', money(a.stats.earned_cents)]]) {
      const td = $(`[data-stat="${k}"]`, tr);
      if (td && td.textContent !== String(v)) {
        td.textContent = v;
        td.classList.remove('flash');
        void td.offsetWidth;
        td.classList.add('flash');
      }
    }
  }
}

function renderDefaults(d) {
  const f = $('#defaults');
  f.read.value = toDollars(d.read_cents);
  f.cite.value = toDollars(d.cite_cents);
  f.paras.value = d.preview_paras;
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

async function refresh({ full = false } = {}) {
  const [s, events] = await Promise.all([api('/api/creator/summary'), api('/api/creator/activity')]);
  summary = s;
  renderKpis(s, !full);
  renderChart(s);
  renderSubscribers(s);
  renderPayout(s);
  renderFeed(events);
  if (full) {
    renderTable(s);
    renderDefaults(s.defaults);
  } else updateStats(s);
}

$('.seg').addEventListener('click', (e) => {
  const b = e.target.closest('button[data-view]');
  if (!b || !summary) return;
  view = b.dataset.view;
  try {
    localStorage.setItem('creator-chart-view', view);
  } catch {}
  renderChart(summary);
});

// Save a row field as soon as it changes.
$('#pricing').addEventListener('change', async (e) => {
  const input = e.target.closest('[data-field]');
  if (!input) return;
  const tr = input.closest('tr');
  const field = input.dataset.field;
  let value = input.value;
  if (field === 'read_cents' || field === 'cite_cents') value = toCents(value);
  else if (field === 'preview_paras') value = value === '' ? null : Number(value);
  tr.classList.add('saving');
  try {
    await api(`/api/creator/articles/${tr.dataset.id}`, { method: 'PUT', body: { [field]: value } });
    const s = await api('/api/creator/summary');
    summary = s;
    renderTable(s);
    const row = $(`#pricing tr[data-id="${tr.dataset.id}"]`);
    row?.classList.add('saved');
    const a = s.articles.find((x) => String(x.id) === tr.dataset.id);
    toast(a.access === 'paid' ? `Saved. Agents now pay ${money(a.effective.read_cents)} to read, ${money(a.effective.cite_cents)} to cite.` : a.access === 'free' ? 'Saved. Free for agents.' : 'Saved. Blocked for agents.');
  } catch (err) {
    toast(`Couldn't save: ${err.message}`);
    tr.classList.remove('saving');
  }
});

$('#defaults').addEventListener('submit', async (e) => {
  e.preventDefault();
  const f = e.target;
  try {
    const d = await api('/api/creator/defaults', { method: 'PUT', body: { read_cents: toCents(f.read.value), cite_cents: toCents(f.cite.value), preview_paras: Number(f.paras.value) } });
    renderDefaults(d);
    await refresh({ full: true });
    toast(`Defaults saved: ${money(d.read_cents)} read, ${money(d.cite_cents)} cite.`);
  } catch (err) {
    toast(`Couldn't save: ${err.message}`);
  }
});

const soon = debounce(() => refresh().catch(console.error), 250);
live((msg) => {
  if (msg.type === 'event' || msg.type === 'answer') soon();
  if (msg.type === 'subscription') {
    toast(`New reader subscription: +${money(msg.amount_cents)}`);
    soon();
  }
});
window.addEventListener('resize', debounce(() => summary && renderChart(summary), 150));
setInterval(() => refresh().catch(() => {}), 30000); // keeps "x min ago" fresh

refresh({ full: true }).catch((err) => toast(`Couldn't load: ${err.message}`));
