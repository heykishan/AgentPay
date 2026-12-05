// Demo stand-in for Stripe Checkout. Shows Stripe's test cards by name; "Save card" completes the session the way
// the checkout.session.completed webhook will, then follows the success URL back to sign-up.
import { $, api, money, esc, cardLabel } from '/static/common.js';

const id = new URLSearchParams(location.search).get('session') || '';
const path = `/api/demo/checkout/${encodeURIComponent(id)}`;

async function start() {
  let s;
  try {
    s = await api(path);
  } catch {
    $('#co-expired').hidden = false;
    return;
  }
  $('#co-who').textContent = `${s.owner.name} · ${s.owner.email}`;
  $('#co-seller').textContent = s.seller;
  $('#co-threshold').textContent = money(s.threshold_cents);
  $('#co-wallet').textContent = money(s.month_cents);
  $('#co-cancel').href = s.cancel_url;
  $('#co-cards').innerHTML = s.cards
    .map(
      (c, i) => `<label class="choice">
        <input type="radio" name="card" value="${esc(c.id)}"${i === 0 ? ' checked' : ''}>
        <span class="num">${esc(cardLabel(c))}</span>
        <span class="small muted">${esc(c.outcome)}</span>
      </label>`,
    )
    .join('');
  $('#co').hidden = false;
}

$('#co-save').addEventListener('click', async (e) => {
  const btn = e.currentTarget;
  const card = document.querySelector('input[name=card]:checked')?.value;
  btn.disabled = true;
  btn.textContent = 'Saving…';
  $('#co-error').hidden = true;
  try {
    const r = await api(`${path}/complete`, { method: 'POST', body: { card } });
    location.assign(r.redirect);
  } catch (err) {
    if (err.status === 404) {
      $('#co').hidden = true;
      $('#co-expired').hidden = false;
      return;
    }
    $('#co-error').textContent = err.message;
    $('#co-error').hidden = false;
    btn.disabled = false;
    btn.textContent = 'Save card';
  }
});

start();
