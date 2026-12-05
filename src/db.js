// SQLite via Node's built-in driver (no native deps, nothing to install).
// The DB lives in data.nosync/ so iCloud Drive doesn't try to sync a live database.
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// AGENTPAY_ROOT is set by the serverless entry, where bundling can move this file away from the project root.
export const ROOT = process.env.AGENTPAY_ROOT || path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const DB_PATH = process.env.DB_PATH || path.join(ROOT, 'data.nosync', 'agentpay.db');
// WAL locally. The serverless entry uses DELETE so the database is always one self-contained file it can upload.
const JOURNAL = ['WAL', 'DELETE'].includes(process.env.DB_JOURNAL) ? process.env.DB_JOURNAL : 'WAL';

const SCHEMA = `
CREATE TABLE IF NOT EXISTS settings (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

-- Content on the creator's site. NULL price/preview columns mean "use the site default".
CREATE TABLE IF NOT EXISTS articles (
  id            INTEGER PRIMARY KEY,
  slug          TEXT UNIQUE NOT NULL,
  title         TEXT NOT NULL,
  author        TEXT NOT NULL,
  published     TEXT NOT NULL,
  tags          TEXT NOT NULL DEFAULT '',
  kind          TEXT NOT NULL DEFAULT 'article',   -- article | dataset
  summary       TEXT NOT NULL,
  body          TEXT NOT NULL,
  access        TEXT NOT NULL DEFAULT 'paid',      -- paid | free | blocked
  read_cents    INTEGER,
  cite_cents    INTEGER,
  preview_paras INTEGER
);

-- Agent owners (the paying customers). Billing columns are added by migrate() below, so older databases get them too.
CREATE TABLE IF NOT EXISTS owners (
  id   INTEGER PRIMARY KEY,
  name TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS agents (
  id               INTEGER PRIMARY KEY,
  owner_id         INTEGER NOT NULL REFERENCES owners(id),
  name             TEXT NOT NULL,
  purpose          TEXT NOT NULL DEFAULT '',
  api_key          TEXT UNIQUE NOT NULL,
  status           TEXT NOT NULL DEFAULT 'active', -- active | paused
  cap_item_cents   INTEGER NOT NULL DEFAULT 50,
  cap_answer_cents INTEGER NOT NULL DEFAULT 100,
  cap_month_cents  INTEGER NOT NULL DEFAULT 2000,
  created_at       INTEGER NOT NULL
);

-- One run = one question an agent is answering. Groups previews, reads and cites into a receipt.
CREATE TABLE IF NOT EXISTS runs (
  id          TEXT PRIMARY KEY,
  agent_id    INTEGER NOT NULL REFERENCES agents(id),
  question    TEXT NOT NULL,
  answer      TEXT,
  created_at  INTEGER NOT NULL,
  answered_at INTEGER
);

-- The gateway ledger. Every preview, read, cite and blocked attempt.
CREATE TABLE IF NOT EXISTS events (
  id           TEXT PRIMARY KEY,
  agent_id     INTEGER NOT NULL REFERENCES agents(id),
  article_id   INTEGER NOT NULL REFERENCES articles(id),
  run_id       TEXT REFERENCES runs(id),
  kind         TEXT NOT NULL,              -- preview | read | cite | blocked
  amount_cents INTEGER NOT NULL DEFAULT 0, -- charged (read/cite) or attempted (blocked)
  attempted    TEXT,                       -- blocked only: read | cite
  reason       TEXT,                       -- blocked: limit code. read: 'license_reused' when free re-read
  ref          INTEGER,                    -- cite only: footnote number in the answer
  meter_status TEXT NOT NULL DEFAULT 'n/a',-- queued | sent | settled | n/a  (Stripe Billing meter seam)
  created_at   INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS events_agent_time   ON events(agent_id, created_at);
CREATE INDEX IF NOT EXISTS events_article_time ON events(article_id, created_at);
CREATE INDEX IF NOT EXISTS events_run          ON events(run_id);
CREATE INDEX IF NOT EXISTS events_time         ON events(created_at);

-- Card charges: one row per Stripe threshold invoice (invoice.paid / invoice.payment_failed).
CREATE TABLE IF NOT EXISTS invoices (
  id             TEXT PRIMARY KEY,          -- Stripe invoice ID
  owner_id       INTEGER NOT NULL REFERENCES owners(id),
  status         TEXT NOT NULL,             -- paid | failed
  amount_cents   INTEGER NOT NULL,
  events         INTEGER NOT NULL DEFAULT 0,-- ledger rows it settled
  url            TEXT,                      -- Stripe's hosted invoice page
  billing_reason TEXT,                      -- subscription_threshold, subscription_cycle, ...
  created_at     INTEGER NOT NULL
);

-- Stripe webhook events already handled, so a repeat delivery is skipped.
CREATE TABLE IF NOT EXISTS stripe_events (
  id          TEXT PRIMARY KEY,
  type        TEXT NOT NULL,
  received_at INTEGER NOT NULL
);

-- Reader (human) subscriptions to the creator's blog. Everything stays free to read; subscribers support the lab.
CREATE TABLE IF NOT EXISTS plans (
  id          TEXT PRIMARY KEY,          -- monthly | yearly
  name        TEXT NOT NULL,
  interval    TEXT NOT NULL,             -- month | year
  price_cents INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS subscribers (
  id          INTEGER PRIMARY KEY,
  plan_id     TEXT NOT NULL REFERENCES plans(id),
  status      TEXT NOT NULL DEFAULT 'active', -- active | canceled
  started_at  INTEGER NOT NULL,
  canceled_at INTEGER
);

-- One row per charge: the first payment ('new') and each renewal.
CREATE TABLE IF NOT EXISTS subscription_payments (
  id            TEXT PRIMARY KEY,
  subscriber_id INTEGER NOT NULL REFERENCES subscribers(id),
  amount_cents  INTEGER NOT NULL,
  kind          TEXT NOT NULL,           -- new | renewal
  created_at    INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS subpay_time ON subscription_payments(created_at);
`;

// Owner sign-up and billing. Each Stripe field is filled by the webhook handlers in src/stripe.js.
const OWNER_COLUMNS = {
  email: 'TEXT',
  billing_status: "TEXT NOT NULL DEFAULT 'none'", // none (no card yet) | active (card saved, subscription running) | past_due (a charge failed)
  card_brand: 'TEXT',
  card_last4: 'TEXT',
  stripe_customer_id: 'TEXT',
  stripe_subscription_id: 'TEXT',
  checkout_session_id: 'TEXT', // the open Checkout Session while the owner is on the card step
  onboarded_at: 'INTEGER', // sign-up finished
};

// Adds columns that older databases lack. Only writes when one is missing.
function migrate() {
  const have = new Set(db.prepare('PRAGMA table_info(owners)').all().map((c) => c.name));
  for (const [col, type] of Object.entries(OWNER_COLUMNS)) {
    if (!have.has(col)) db.exec(`ALTER TABLE owners ADD COLUMN ${col} ${type}`);
  }
}

// `db` is a live binding: closeDb/openDb swap it when the serverless entry loads a newer snapshot.
export let db = null;

export function openDb() {
  if (DB_PATH !== ':memory:') fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });
  db = new DatabaseSync(DB_PATH);
  db.exec(`PRAGMA journal_mode = ${JOURNAL}; PRAGMA foreign_keys = ON;`);
  db.exec(SCHEMA);
  migrate();
}

export function closeDb() {
  db?.close();
  db = null;
}

// Rows changed on this connection since it was opened. Lets the serverless entry skip saving after reads.
export const totalChanges = () => db.prepare('SELECT total_changes() AS n').get().n;

openDb();

export const one = (sql, ...p) => db.prepare(sql).get(...p);
export const all = (sql, ...p) => db.prepare(sql).all(...p);
export const run = (sql, ...p) => db.prepare(sql).run(...p);

export function tx(fn) {
  db.exec('BEGIN');
  try {
    const out = fn();
    db.exec('COMMIT');
    return out;
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

export function getSetting(key, fallback) {
  const row = one('SELECT value FROM settings WHERE key = ?', key);
  return row ? row.value : fallback;
}

export function setSetting(key, value) {
  run('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', key, String(value));
}
