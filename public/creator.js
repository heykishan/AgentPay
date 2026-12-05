// Creator page: the live balance, agent earnings, live payments from agents, prices for agents.
import { $, api, money, esc, toCents, toDollars, toast, live, debounce, feedRow, barChart } from '/static/common.js';

const SERIES = [
  { key: 'read_cents', label: 'Reads', color: 'var(--chart-read)' },
  { key: 'cite_cents', label: 'Citations', color: 'var(--chart-cite)' },
];
const calm = matchMedia('(prefers-reduced-motion: reduce)');

let creator = null;
const seen = new Set();

// ---------- balance ----------
// The balance counts up to each new total. Each payment also pops a "+$0.05 · read" next to it: straight from the
// live stream when there is one, otherwise from the difference between refreshes.
let shown = null; // cents the balance counts towards
let announced = 0; // cents already popped from the stream that a refresh hasn't caught up with yet

function countTo(el, to) {
  cancelAnimationFrame(el._raf);
  const from = el._cents ?? to;
  const set = (c) => {
    el._cents = c;
    el.textContent = money(c);
  };
  if (calm.matches || from === to) return set(to);
  const t0 = performance.now();
  const ms = Math.min(1200, 500 + Math.abs(to - from) * 8);
  el.classList.toggle('rising', to > from);
  const frame = (t) => {
    const k = Math.min(1, (t - t0) / ms);
    set(Math.round(from + (to - from) * (1 - (1 - k) ** 3)));
    if (k < 1) el._raf = requestAnimationFrame(frame);
    else setTimeout(() => el.classList.remove('rising'), 600);
  };
  el._raf = requestAnimationFrame(frame);
}

let burst = null; // payments that land together (an answer's citations) share one pop
function pop(cents, kind) {
  const fresh = burst && performance.now() - burst.t < 300;
  burst = fresh ? burst : { cents: 0, read: 0, cite: 0 };
  burst.cents += cents;
  burst.t = performance.now();
  if (kind) burst[kind]++;
  const n = (k, word) => (burst[k] > 1 ? `${burst[k]} ${word}s` : burst[k] ? word : '');
  const what = [n('read', 'read'), n('cite', 'citation')].filter(Boolean).join(' + ');
  const el = $('#pop');
  el.textContent = `+${money(burst.cents)}${what ? ` · ${what}` : ''}`;
  el.classList.remove('show');
  void el.offsetWidth;
  el.classList.add('show');
}

function renderBalance(b) {
  if (shown != null && b.cents > shown) {
    const unannounced = b.cents - shown - announced;
    if (unannounced > 0) pop(unannounced);
    announced = Math.max(0, announced - (b.cents - shown));
  }
  shown = b.cents;
  countTo($('#balance'), b.cents);
  $('#balance-sub').textContent = b.pending_cents ? `from AI agents · ${money(b.pending_cents)} pending` : 'from AI agents';
}

function renderKpis(s, flash) {
  const a = s.totals.agents;
  renderBalance(s.balance);
  for (const [sel, value] of [
    ['#today', money(a.earned_today)],
    ['#counts', `${a.reads_30d.toLocaleString()} · ${a.cites_30d.toLocaleString()}`],
  ]) {
    const el = $(sel);
    if (el.textContent === value) continue;
    const tile = el.closest('.kpi');
    if (flash && el.textContent !== '–') {
      tile.classList.remove('flash');
      void tile.offsetWidth;
      tile.classList.add('flash');
    }
    el.textContent = value;
  }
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

async function refresh({ full = false, flash = false } = {}) {
  const [c, feed] = await Promise.all([api('/api/creator/summary'), api('/api/creator/activity')]);
  creator = c;
  $('#publisher').textContent = c.publisher;
  renderKpis(c, flash);
  renderFeed(feed);
  if (full) renderTable(c);
  else updateStats(c);
  barChart($('#chart'), c.daily, SERIES, { height: 220 });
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

const soon = debounce(() => refresh({ flash: true }).catch(console.error), 250);
live((msg) => {
  if (msg.type === 'reset') return void location.reload(); // the owner page's "Reset demo": start from the seed, no count-down
  const ev = msg.type === 'event' ? msg.event : null;
  if (ev && (ev.kind === 'read' || ev.kind === 'cite') && ev.amount_cents > 0) {
    pop(ev.amount_cents, ev.kind);
    announced += ev.amount_cents;
  }
  if (msg.type === 'billing' && msg.invoice.status === 'paid') toast(`${msg.invoice.owner_name}'s card was charged ${money(msg.invoice.amount_cents)}: ${msg.invoice.events} payments settled.`);
  if (['event', 'answer', 'billing', 'changed'].includes(msg.type)) soon();
});
window.addEventListener('resize', debounce(() => creator && barChart($('#chart'), creator.daily, SERIES, { height: 220 }), 150));
setInterval(() => refresh().catch(() => {}), 30000); // keeps "x min ago" fresh

refresh({ full: true }).catch((err) => toast(`Couldn't load: ${err.message}`));
