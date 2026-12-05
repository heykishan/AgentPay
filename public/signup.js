// Agent owner sign-up: 1. wallet limit, 2. card (Stripe Checkout, or the demo stand-in), 3. agent setup.
// The server keeps the state, so the page can leave for Checkout and pick up where it left off.
import { $, $$, api, money, esc, toCents, toDollars, toast, cardLabel } from '/static/common.js';

const PRESETS = [1000, 2000, 5000, 10000]; // cents
const STEPS = ['wallet', 'card', 'agent']; // 'confirming' sits on the card step, 'done' is past the end
const params = new URLSearchParams(location.search);
let state = null;

function show(panel) {
  for (const p of $$('[data-panel]')) p.hidden = p.dataset.panel !== panel;
  const at = panel === 'done' ? STEPS.length : panel === 'confirming' ? 1 : STEPS.indexOf(panel);
  $$('#steps li').forEach((li, i) => {
    li.classList.toggle('on', i === at);
    li.classList.toggle('done', i < at);
    li.querySelector('.dot').textContent = i < at ? '✓' : String(i + 1);
    if (i === at) li.setAttribute('aria-current', 'step');
    else li.removeAttribute('aria-current');
  });
  $(`[data-panel="${panel}"] input:not([type=hidden])`)?.focus({ preventScroll: true });
}

// Fills every panel from the server state. Inputs the user is typing in are left alone.
function fill(s) {
  state = s;
  const set = (input, value) => {
    if (input !== document.activeElement) input.value = value ?? '';
  };
  const a = s.agent;
  for (const el of $$('[data-threshold]')) el.textContent = money(s.threshold_cents);
  $('#mode-note').hidden = s.stripe_mode !== 'demo';
  $('#test-card').hidden = s.stripe_mode !== 'live';

  const w = $('#wallet-form');
  set(w.name, s.owner.name);
  set(w.email, s.owner.email);
  set(w.month, toDollars(a.limits.month_cents));
  markPreset();

  $('#sum-wallet').textContent = `${money(a.limits.month_cents)} a month`;

  const g = $('#agent-form');
  set(g.name, a.name);
  set(g.purpose, a.purpose);
  set(g.item, toDollars(a.limits.item_cents));
  set(g.answer, toDollars(a.limits.answer_cents));
  $('#card-saved').textContent = s.owner.card ? `${cardLabel(s.owner.card)} saved` : '';
  $('#agent-wallet').textContent = money(a.limits.month_cents);

  $('#done-title').textContent = `${a.name} is ready`;
  $('#api-key').textContent = a.api_key;
  $('#done-summary').innerHTML = [
    ['Card', esc(cardLabel(s.owner.card))],
    ['Monthly wallet limit', money(a.limits.month_cents)],
    ['Max per item', money(a.limits.item_cents)],
    ['Max per answer', money(a.limits.answer_cents)],
    ['Billing', `Charged every ${money(s.threshold_cents)} of usage`],
  ]
    .map(([k, v]) => `<div class="kv"><span>${k}</span><span class="num">${v}</span></div>`)
    .join('');
}

// ---------- 1. wallet limit ----------
$('#presets').innerHTML = PRESETS.map((c) => `<button type="button" class="chip num" data-cents="${c}">${money(c).replace('.00', '')}</button>`).join('');
function markPreset() {
  const cents = toCents($('#wallet-form').month.value);
  for (const b of $$('#presets .chip')) b.classList.toggle('on', Number(b.dataset.cents) === cents);
}
$('#presets').addEventListener('click', (e) => {
  const b = e.target.closest('.chip');
  if (!b) return;
  $('#wallet-form').month.value = toDollars(Number(b.dataset.cents));
  markPreset();
});
$('#wallet-form').month.addEventListener('input', markPreset);

$('#wallet-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const f = e.target;
  await busy(f.querySelector('[type=submit]'), 'Saving…', async () => {
    const s = await api('/api/owner/signup/wallet', { method: 'PUT', body: { name: f.name.value, email: f.email.value, month_cents: toCents(f.month.value) } });
    fill(s);
    $('#canceled').hidden = true;
    show(s.owner.card ? 'agent' : 'card');
  });
});

// ---------- 2. card ----------
$('#back').addEventListener('click', () => show('wallet'));
$('#add-card').addEventListener('click', async (e) => {
  await busy(e.currentTarget, 'Opening checkout…', async () => {
    const { url } = await api('/api/owner/signup/checkout', { method: 'POST' });
    location.assign(url);
    await new Promise(() => {}); // keep the button busy while the browser leaves
  });
});

// Back from Checkout. With Stripe the card arrives by webhook, which can land just after the redirect. If it hasn't
// after 2 seconds (say the webhook forwarder isn't running), ask the server to confirm the session with Stripe directly.
async function waitForCard(sessionId) {
  for (let i = 0; i < 20; i++) {
    const s = await api('/api/owner/signup');
    if (s.owner.card) return s;
    if (i === 4 && s.stripe_mode === 'live') await api('/api/owner/signup/confirm', { method: 'POST', body: { session_id: sessionId } }).catch(() => {});
    await new Promise((r) => setTimeout(r, 500));
  }
  toast("We couldn't confirm your card yet. Try again in a moment.");
  return api('/api/owner/signup');
}

// ---------- 3. agent ----------
$('#agent-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const f = e.target;
  await busy(f.querySelector('[type=submit]'), 'Creating…', async () => {
    const s = await api('/api/owner/signup/agent', {
      method: 'PUT',
      body: { name: f.name.value, purpose: f.purpose.value, item_cents: toCents(f.item.value), answer_cents: toCents(f.answer.value) },
    });
    fill(s);
    show('done');
  });
});

$('#copy').addEventListener('click', async () => {
  try {
    await navigator.clipboard.writeText(state.agent.api_key);
    toast('Key copied.');
  } catch {
    toast("Couldn't copy. Select the key and copy it.");
  }
});

// Disables a button while `fn` runs, and shows its error.
async function busy(btn, label, fn) {
  const text = btn.textContent;
  btn.disabled = true;
  btn.textContent = label;
  try {
    await fn();
  } catch (err) {
    toast(err.message);
  } finally {
    btn.disabled = false;
    btn.textContent = text;
  }
}

// ---------- start ----------
async function start() {
  if (params.has('restart')) await api('/api/owner/signup/reset', { method: 'POST' }); // rehearsals
  let s = await api('/api/owner/signup');
  if (params.has('session_id') && !s.owner.card) {
    show('confirming');
    s = await waitForCard(params.get('session_id'));
  }
  fill(s);
  const canceled = params.has('canceled') && !s.owner.card;
  $('#canceled').hidden = !canceled;
  if (location.search) history.replaceState(null, '', location.pathname);
  show(canceled ? 'card' : s.step);
}

start().catch((err) => toast(`Couldn't load: ${err.message}`));
