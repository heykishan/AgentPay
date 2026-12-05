// Loads articles from content/articles/*.md and seeds demo owners, agents and 30 days of agent traffic.
import fs from 'node:fs';
import path from 'node:path';
import { ROOT, one, all, run, tx, setSetting } from './db.js';
import { parseFrontmatter } from './markdown.js';
import { pricing, defaults } from './gateway.js';
import { DAY, now, startOfDay, newId } from './util.js';

const CONTENT_DIR = path.join(ROOT, 'content', 'articles');

// Upserts articles by slug. Content fields are refreshed from disk on every boot; pricing set in the dashboard is kept.
export function syncArticles() {
  if (!fs.existsSync(CONTENT_DIR)) return 0;
  const files = fs.readdirSync(CONTENT_DIR).filter((f) => f.endsWith('.md'));
  let n = 0;
  for (const f of files) {
    const { meta, body } = parseFrontmatter(fs.readFileSync(path.join(CONTENT_DIR, f), 'utf8'));
    const slug = meta.slug || f.replace(/\.md$/, '');
    if (!meta.title || !body) continue;
    const row = [meta.title, meta.author || 'Chennai Geo Lab', meta.date || '2026-01-01', meta.tags || '', meta.kind === 'dataset' ? 'dataset' : 'article', meta.summary || '', body];
    const cur = one('SELECT title, author, published, tags, kind, summary, body FROM articles WHERE slug = ?', slug);
    if (cur) {
      // Only write when something changed, so a boot with unchanged content stays read-only (serverless skips the save).
      if (Object.values(cur).some((v, i) => v !== row[i])) {
        run('UPDATE articles SET title = ?, author = ?, published = ?, tags = ?, kind = ?, summary = ?, body = ? WHERE slug = ?', ...row, slug);
      }
    } else {
      run('INSERT INTO articles (title, author, published, tags, kind, summary, body, slug) VALUES (?, ?, ?, ?, ?, ?, ?, ?)', ...row, slug);
      applyStarterPricing(slug, meta.kind);
    }
    n++;
  }
  return n;
}

// A few non-default prices so the creator dashboard shows granular pricing out of the box.
function applyStarterPricing(slug, kind) {
  if (kind === 'dataset') run('UPDATE articles SET read_cents = 200, cite_cents = 25, preview_paras = 2 WHERE slug = ?', slug);
  else if (/monsoon/.test(slug)) run("UPDATE articles SET access = 'free' WHERE slug = ?", slug);
  else if (/flood/.test(slug)) run('UPDATE articles SET read_cents = 5, cite_cents = 15 WHERE slug = ?', slug);
}

// Deterministic PRNG so every reset produces the same demo history.
function mulberry32(seed) {
  return () => {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export const DEMO_AGENT_KEY = 'ak_test_atlas_meridian_demo';

// Owner 1 (Meridian Labs) starts without a card: the demo begins with its sign-up at /owner/signup.
// The others signed up weeks ago.
const OWNERS = ['Meridian Labs', 'Coastline Analytics', 'CivicDesk', 'Wayfarer Travel'];
const DEMO_OWNER_EMAIL = 'billing@meridian.example';
const AGENTS = [
  // owner, name, purpose, key, status, item, answer, month (cents)
  [1, 'Atlas', 'Research assistant', DEMO_AGENT_KEY, 'active', 50, 100, 2000],
  [1, 'Scout', 'Daily news digest', 'ak_test_scout_meridian_demo', 'paused', 20, 50, 500],
  [2, 'TerraGPT', 'Climate risk analyst', 'ak_test_terragpt_demo', 'active', 500, 800, 20000],
  [2, 'ShoreWatch', 'Coastal monitoring', 'ak_test_shorewatch_demo', 'active', 50, 100, 5000],
  [3, 'CivicBot', 'Citizen help desk', 'ak_test_civicbot_demo', 'active', 25, 60, 3000],
  [4, 'Wayfarer', 'Trip planner', 'ak_test_wayfarer_demo', 'active', 20, 40, 2000],
];

// Seeded history counts as already billed and paid ('settled'), so the creator's pending balance starts at zero
// and only live purchases show as pending.
function insertEvent(e) {
  run(
    `INSERT INTO events (id, agent_id, article_id, run_id, kind, amount_cents, attempted, reason, ref, meter_status, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    newId('evt'), e.agent_id, e.article_id, e.run_id ?? null, e.kind, e.amount ?? 0, e.attempted ?? null, e.reason ?? null, e.ref ?? null,
    (e.kind === 'read' || e.kind === 'cite') && e.amount > 0 ? 'settled' : 'n/a', e.t,
  );
}

// Reader subscriptions: ~18 months of signups (skewed recent), some churn, and every payment since.
// Runs on its own check so databases created before subscriptions existed get them too.
export function seedSubscriptionsIfEmpty() {
  if (one('SELECT COUNT(*) AS n FROM plans').n > 0) return false;
  const rand = mulberry32(5122026);
  const end = now();
  const addPeriod = (t, interval) => {
    const d = new Date(t);
    if (interval === 'year') d.setFullYear(d.getFullYear() + 1);
    else d.setMonth(d.getMonth() + 1);
    return d.getTime();
  };
  tx(() => {
    run("INSERT INTO plans (id, name, interval, price_cents) VALUES ('monthly', 'Monthly', 'month', 500), ('yearly', 'Yearly', 'year', 5000)");
    // plan, interval, price, signups, churn probability
    for (const [plan, interval, price, n, churn] of [['monthly', 'month', 500, 62, 0.4], ['yearly', 'year', 5000, 15, 0.15]]) {
      for (let i = 0; i < n; i++) {
        const start = end - Math.floor((1 - Math.sqrt(rand())) * 540 * DAY) - Math.floor(rand() * DAY);
        const canceledAt = rand() < churn ? start + Math.floor(rand() * (end - start)) : null;
        const r = run('INSERT INTO subscribers (plan_id, status, started_at, canceled_at) VALUES (?, ?, ?, ?)', plan, canceledAt ? 'canceled' : 'active', start, canceledAt);
        const id = Number(r.lastInsertRowid);
        const stop = canceledAt ?? end;
        for (let t = start, k = 0; t <= stop; t = addPeriod(t, interval), k++) {
          run('INSERT INTO subscription_payments (id, subscriber_id, amount_cents, kind, created_at) VALUES (?, ?, ?, ?, ?)', newId('sp'), id, price, k === 0 ? 'new' : 'renewal', t);
        }
      }
    }
  });
  return true;
}

export function seedIfEmpty() {
  if (one('SELECT COUNT(*) AS n FROM owners').n > 0) return false;
  const rand = mulberry32(20261205);
  const articles = all("SELECT * FROM articles WHERE access != 'blocked'");
  if (!articles.length) return false;

  tx(() => {
    setSetting('default_read_cents', 2);
    setSetting('default_cite_cents', 10);
    setSetting('default_preview_paras', 1);
    run('INSERT INTO owners (id, name, email) VALUES (1, ?, ?)', OWNERS[0], DEMO_OWNER_EMAIL);
    OWNERS.slice(1).forEach((name, i) =>
      run(
        "INSERT INTO owners (id, name, billing_status, card_brand, card_last4, onboarded_at) VALUES (?, ?, 'active', 'visa', '4242', ?)",
        i + 2, name, now() - 40 * DAY,
      ),
    );
    for (const [owner, name, purpose, key, status, item, answer, month] of AGENTS) {
      run(
        'INSERT INTO agents (owner_id, name, purpose, api_key, status, cap_item_cents, cap_answer_cents, cap_month_cents, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
        owner, name, purpose, key, status, item, answer, month, now() - 40 * DAY,
      );
    }

    // Background traffic from other owners' agents, growing over 30 days.
    const others = all('SELECT * FROM agents WHERE owner_id != 1');
    const popularity = articles.map((a) => (a.kind === 'dataset' ? 0.4 : 0.6 + rand() * 1.4));
    const pick = () => {
      let r = rand() * popularity.reduce((s, w) => s + w, 0);
      for (let i = 0; i < articles.length; i++) if ((r -= popularity[i]) <= 0) return articles[i];
      return articles[0];
    };
    const d = defaults();
    for (let day = 29; day >= 0; day--) {
      const start = startOfDay(now() - day * DAY);
      const visits = 5 + Math.floor(rand() * 6) + Math.floor((29 - day) / 5);
      for (let v = 0; v < visits; v++) {
        const agent = others[Math.floor(rand() * others.length)];
        let t = start + Math.floor(rand() * DAY);
        if (t > now() - 15 * 60 * 1000) continue;
        const seen = new Set();
        const n = 3 + Math.floor(rand() * 3);
        for (let i = 0; i < n; i++) seen.add(pick());
        const items = [...seen];
        items.forEach((a) => insertEvent({ agent_id: agent.id, article_id: a.id, kind: 'preview', t: (t += 2000) }));
        const reads = items.slice(0, 1 + Math.floor(rand() * 2));
        const paid = [];
        for (const a of reads) {
          const p = pricing(a, d);
          if (p.read_cents > agent.cap_item_cents) {
            insertEvent({ agent_id: agent.id, article_id: a.id, kind: 'blocked', amount: p.read_cents, attempted: 'read', reason: 'over_item_limit', t: (t += 2000) });
          } else {
            insertEvent({ agent_id: agent.id, article_id: a.id, kind: 'read', amount: p.read_cents, t: (t += 2000) });
            paid.push(a);
          }
        }
        paid.slice(0, Math.floor(rand() * 3)).forEach((a, i) =>
          insertEvent({ agent_id: agent.id, article_id: a.id, kind: 'cite', amount: pricing(a, d).cite_cents, ref: i + 1, t: (t += 4000) }),
        );
      }
    }
    // Atlas has no history: Meridian Labs signs up during the demo, so its first answer is the live one.
  });
  return true;
}
