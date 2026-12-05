// Shared helpers for the AgentPay dashboards.
export const $ = (s, el = document) => el.querySelector(s);
export const $$ = (s, el = document) => [...el.querySelectorAll(s)];

export const esc = (s) =>
  String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

export const money = (c) => `$${(Number(c || 0) / 100).toFixed(2)}`;
export const toCents = (dollars) => (dollars === '' || dollars == null ? null : Math.round(Number(dollars) * 100));
export const toDollars = (cents) => (cents == null ? '' : (cents / 100).toFixed(2));

const BRANDS = { visa: 'Visa', mastercard: 'Mastercard', amex: 'Amex' };
export const cardLabel = (card) => (card ? `${BRANDS[card.brand] || card.brand} •••• ${card.last4}` : '');

export async function api(path, opts = {}) {
  const res = await fetch(path, {
    ...opts,
    headers: { 'Content-Type': 'application/json', ...(opts.headers || {}) },
    body: opts.body && typeof opts.body !== 'string' ? JSON.stringify(opts.body) : opts.body,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(data.message || data.error || res.statusText), { data, status: res.status });
  return data;
}

export function ago(t) {
  const s = Math.max(0, (Date.now() - new Date(t).getTime()) / 1000);
  if (s < 10) return 'just now';
  if (s < 60) return `${Math.floor(s)}s ago`;
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  return `${Math.floor(s / 86400)}d ago`;
}

export function debounce(fn, ms) {
  let t;
  return (...a) => {
    clearTimeout(t);
    t = setTimeout(() => fn(...a), ms);
  };
}

export function toast(msg) {
  let el = $('.toast');
  if (!el) {
    el = document.createElement('div');
    el.className = 'toast';
    el.setAttribute('role', 'status');
    document.body.append(el);
  }
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(el._t);
  el._t = setTimeout(() => el.classList.remove('show'), 2200);
}

// Live updates. Uses the SSE stream when the server has one (local `npm start`). Where it doesn't (Netlify), it
// polls /api/version and sends { type: 'changed' } when data changed.
// Returns { mode: 'connecting' | 'sse' | 'poll' } so callers can tell whether they'll get streamed messages.
export function live(onMsg) {
  const state = { mode: 'connecting' };
  if (new URLSearchParams(location.search).has('nolive')) return state; // for headless screenshots
  const poll = () => {
    state.mode = 'poll';
    let rev = null;
    const tick = async () => {
      try {
        const v = await api('/api/version');
        if (rev !== null && v.rev !== rev) onMsg({ type: 'changed' });
        rev = v.rev;
      } catch {}
      setTimeout(tick, document.hidden ? 15000 : 2000);
    };
    tick();
  };
  if (!('EventSource' in window)) return poll(), state;
  const es = new EventSource('/api/stream');
  es.onopen = () => {
    state.mode = 'sse';
  };
  es.onerror = () => {
    // CLOSED means the server answered with something other than a stream (no SSE here), not a dropped connection.
    if (es.readyState === EventSource.CLOSED && state.mode !== 'poll') poll();
  };
  es.onmessage = (e) => {
    try {
      onMsg(JSON.parse(e.data));
    } catch {}
  };
  return state;
}

export const REASONS = {
  over_item_limit: 'over per-item limit',
  over_answer_limit: 'over per-answer limit',
  over_monthly_limit: 'over monthly limit',
  agent_paused: 'agent paused',
  no_payment_method: 'no card on file',
  payment_failed: 'card charge failed',
};

const ICON = { preview: '◦', read: 'R', cite: 'C', blocked: '!' };

// A card charge: the Stripe threshold invoice that settled an owner's metered payments.
function chargeRow(ev, isNew) {
  const paid = ev.status === 'paid';
  const what = paid ? `card charged by Stripe, settling ${ev.events} payment${ev.events === 1 ? '' : 's'}` : 'card charge failed, agent paused';
  const id = ev.url ? `<a href="${esc(ev.url)}" target="_blank" rel="noopener">${esc(ev.id)}</a>` : esc(ev.id);
  return `<li class="${isNew ? 'new' : ''}">
    <span class="ico charge ${paid ? '' : 'failed'}" aria-hidden="true">$</span>
    <div class="what"><div class="t"><b>${esc(ev.owner_name)}</b> ${what} <span class="tag ${paid ? 'good' : 'warn'}">${id}</span></div><div class="when">${ago(ev.created_at)}</div></div>
    <div class="amt num ${paid ? '' : 'blocked'}">${money(ev.amount_cents)}</div>
  </li>`;
}

// One activity row. `who` is shown as the actor (agent name, optionally with owner).
export function feedRow(ev, { who, isNew = false } = {}) {
  if (ev.kind === 'charge') return chargeRow(ev, isNew);
  const verb = { preview: 'previewed', read: ev.reason === 'license_reused' ? 're-read (already paid)' : 'paid to read', cite: 'paid to cite', blocked: `was blocked from ${ev.attempted === 'cite' ? 'citing' : 'reading'}` }[ev.kind];
  const amtClass = ev.kind === 'blocked' ? 'blocked' : ev.amount_cents ? '' : 'zero';
  const amt = ev.kind === 'preview' ? 'free' : ev.kind === 'blocked' ? money(ev.amount_cents) : ev.amount_cents ? `+${money(ev.amount_cents)}` : '$0.00';
  const reason = ev.kind === 'blocked' ? ` <span class="tag warn">${esc(REASONS[ev.reason] || ev.reason)}</span>` : '';
  return `<li class="${isNew ? 'new' : ''}">
    <span class="ico ${ev.kind}" aria-hidden="true">${ICON[ev.kind]}</span>
    <div class="what"><div class="t"><b>${esc(who)}</b> ${verb} <a href="/blog/${esc(ev.slug)}?human=1" target="_blank">${esc(ev.article_title)}</a>${reason}</div><div class="when">${ago(ev.created_at)}</div></div>
    <div class="amt num ${amtClass}">${amt}</div>
  </li>`;
}

// Bar chart (stacked when more than one series). series: [{ key, label, color }]
export function barChart(el, rows, series, { height = 200 } = {}) {
  const W = Math.max(320, el.clientWidth || 600);
  const H = height;
  const pad = { t: 10, r: 4, b: 26, l: 44 };
  const iw = W - pad.l - pad.r;
  const ih = H - pad.t - pad.b;
  const totals = rows.map((r) => series.reduce((s, x) => s + r[x.key], 0));
  const rawMax = Math.max(1, ...totals);
  const step = Math.max(1, niceStep(rawMax / 4));
  const max = Math.ceil(rawMax / step) * step;
  const y = (v) => pad.t + ih - (v / max) * ih;
  const bw = iw / rows.length;
  const barW = Math.max(4, Math.min(28, bw * 0.62));
  const labelEvery = Math.max(1, Math.ceil(rows.length / Math.max(2, Math.floor(iw / 64)))); // counted back from today
  const gridLines = [];
  for (let v = 0; v <= max + 1e-9; v += step) {
    gridLines.push(`<line x1="${pad.l}" x2="${W - pad.r}" y1="${y(v)}" y2="${y(v)}"/>`);
  }
  const ticks = [];
  for (let v = 0; v <= max + 1e-9; v += step) ticks.push(`<text x="${pad.l - 8}" y="${y(v) + 4}" text-anchor="end">${money(v).replace('.00', '')}</text>`);
  const bars = rows
    .map((r, i) => {
      const cx = pad.l + bw * i + bw / 2;
      let acc = 0;
      const segs = series
        .map((s, si) => {
          const v = r[s.key];
          if (!v) return '';
          const y0 = y(acc);
          acc += v;
          const y1 = y(acc);
          const isTop = series.slice(si + 1).every((n) => !r[n.key]);
          const h = Math.max(1, y0 - y1 - (si > 0 ? 2 : 0)); // 2px surface gap between segments
          return roundedTopRect(cx - barW / 2, y1, barW, h, isTop ? 4 : 0, s.color);
        })
        .join('');
      const d = new Date(`${r.day}T12:00:00`);
      const label = (rows.length - 1 - i) % labelEvery === 0 ? `<text x="${cx}" y="${H - 8}" text-anchor="middle">${d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })}</text>` : '';
      return `${segs}<g class="axis">${label}</g><rect class="hit" data-i="${i}" x="${pad.l + bw * i}" y="${pad.t}" width="${bw}" height="${ih}"/>`;
    })
    .join('');
  el.innerHTML = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Daily amounts, last ${rows.length} days"><g class="grid">${gridLines.join('')}</g><g class="axis">${ticks.join('')}</g>${bars}</svg><div class="tooltip"></div>`;
  const tip = $('.tooltip', el);
  el.querySelectorAll('.hit').forEach((h) => {
    h.addEventListener('mouseenter', () => {
      const r = rows[Number(h.dataset.i)];
      const d = new Date(`${r.day}T12:00:00`).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' });
      const lines = series.map((s) => `<div class="row-t"><span>${esc(s.label)}</span><span class="num">${money(r[s.key])}</span></div>`).join('');
      const total = series.length > 1 ? `<div class="row-t" style="margin-top:4px;border-top:1px solid rgba(255,255,255,.2);padding-top:4px"><span>Total</span><span class="num">${money(totals[Number(h.dataset.i)])}</span></div>` : '';
      tip.innerHTML = `<div style="margin-bottom:4px;opacity:.75">${d}</div>${lines}${total}`;
      const box = el.getBoundingClientRect();
      const hb = h.getBoundingClientRect();
      tip.style.left = `${Math.min(box.width - 70, Math.max(70, hb.left - box.left + hb.width / 2))}px`;
      tip.style.top = `${(y(totals[Number(h.dataset.i)]) / H) * box.height}px`;
      tip.classList.add('show');
    });
    h.addEventListener('mouseleave', () => tip.classList.remove('show'));
  });
}

function roundedTopRect(x, y, w, h, r, fill) {
  r = Math.min(r, h, w / 2);
  if (!r) return `<rect x="${x}" y="${y}" width="${w}" height="${h}" style="fill:${fill}"/>`;
  return `<path style="fill:${fill}" d="M${x},${y + h} V${y + r} Q${x},${y} ${x + r},${y} H${x + w - r} Q${x + w},${y} ${x + w},${y + r} V${y + h} Z"/>`;
}

function niceStep(raw) {
  const mag = 10 ** Math.floor(Math.log10(raw));
  const n = raw / mag;
  return (n <= 1 ? 1 : n <= 2 ? 2 : n <= 5 ? 5 : 10) * mag;
}

// ---------- answer receipt ----------
const fnLinks = (s, id) => esc(s).replace(/\[(\d+)\]/g, (_, n) => `<sup class="fn"><a href="#${id}-src-${n}">${n}</a></sup>`);

export function renderReceipt(r, { id = 'r' } = {}) {
  const answer = (r.answer || '').split(/\n\s*\n/).map((p) => `<p>${fnLinks(p, id)}</p>`).join('');
  const toCreators = r.cited.reduce((s, c) => s + c.earned_cents, 0) + r.uncited_reads.reduce((s, u) => s + u.read_cents, 0);
  const readLabel = (c) => (c.read === 'preview_only' ? 'cited from preview' : c.read === 'license_reused' ? 'read earlier (already paid)' : `read ${money(c.read_cents)}`);
  const cited = r.cited.length
    ? r.cited
        .map(
          (c) => `<li id="${id}-src-${c.ref}" class="src ${c.status}">
        <span class="ref">${c.ref}</span>
        <div class="src-main"><a href="${esc(c.url)}?human=1" target="_blank">${esc(c.title)}</a><div class="sub">${esc(c.publisher)} · ${esc(c.author)}</div></div>
        <div class="src-earn">${
          c.status === 'paid'
            ? `<div class="num earn">${money(c.earned_cents)}</div><div class="sub num">${readLabel(c)} + cite ${money(c.cite_cents)}</div>`
            : `<div class="tag warn">cite blocked</div><div class="sub">${esc(c.blocked_reason)}</div>`
        }</div>
      </li>`,
        )
        .join('')
    : '<li class="empty">No sources cited.</li>';
  const extra = [];
  if (r.uncited_reads.length) extra.push(`<div class="kv"><span>Read, not cited</span><span>${r.uncited_reads.map((u) => `${esc(u.title)} <span class="num muted">${money(u.read_cents)}</span>`).join('<br>')}</span></div>`);
  if (r.blocked.length) extra.push(`<div class="kv"><span>Blocked by limits</span><span>${r.blocked.map((b) => `${esc(b.title)} <span class="tag warn">${money(b.price_cents)} · ${esc(REASONS[b.reason] || b.reason)}</span>`).join('<br>')}</span></div>`);
  extra.push(`<div class="kv"><span>Previewed for free</span><span class="num">${r.previewed.length} item${r.previewed.length === 1 ? '' : 's'}</span></div>`);
  return `<div class="rcpt">
    <div class="rcpt-q"><span class="eyebrow">Question</span><div>${esc(r.question)}</div></div>
    ${r.answer ? `<div class="rcpt-answer">${answer}</div>` : '<div class="rcpt-answer muted">Waiting for the agent to answer…</div>'}
    <div class="rcpt-sources"><div class="eyebrow">Sources, and what each one earned</div><ol>${cited}</ol></div>
    <div class="rcpt-extra">${extra.join('')}</div>
    <div class="rcpt-total"><span>Paid to creators for this answer</span><span class="num">${money(toCreators)}</span></div>
    <div class="rcpt-foot small muted">${esc(r.agent)} · ${esc(r.owner)} · ${new Date(r.answered_at || r.created_at).toLocaleString()} · <a href="${esc(r.receipt_url)}" target="_blank">Open receipt ↗</a></div>
  </div>`;
}
