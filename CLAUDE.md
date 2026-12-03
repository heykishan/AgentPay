# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this is

AgentPay is a hackathon prototype for the Stripe x The Product Folks "Make it count" event. AI agents pay creators small per-item fees: previews are free, a read costs a small fee (default 2¢), and citing an item in an answer costs more (default 10¢). `brief.md` has the pitch. `stripe.md` has the payment-flow options and Stripe's constraints. `design.md` has the visual tokens for the AgentPay pages.

## Commands

```bash
npm start        # server on http://localhost:4242 (PORT env to change)
npm run dev      # same, with node --watch
npm run reset    # delete data.nosync/agentpay.db; the next start reseeds it
npm run agent -- "question"   # scripted agent against a running server (BASE_URL, AGENT_KEY env)
```

There is no build step, no test suite and no linter. The only dependency is `@netlify/blobs`, which only the Netlify function imports, so `npm start` needs no install. Node ≥ 22.13 is required for the built-in `node:sqlite`. The npm scripts pass `--disable-warning=ExperimentalWarning`. Verify changes with curl against the API and with `npm run agent`, which goes through the whole flow: run → preview → read → answer → receipt. The seeded agent key is `ak_test_atlas_meridian_demo`.

## Architecture

**`src/app.js`** has all the routes: a small regex router exported as `handle(Request) → Response`, plus `boot()`, which runs `syncArticles()` and the seeders. It serves `public/` at `/static/*`. Handlers get a `req` shim with Node-style lower-case `req.headers` (which is what `gateway.js` and `blog.js` read) and the Web `req.request`. **`server.js`** is the local runner. It adapts `node:http` to `handle()` and adds the SSE stream at `/api/stream`.

**Netlify** (`netlify.toml`, `netlify/functions/agentpay.mjs`, `src/serverless.js`): `public/` is served statically. One function claims `/api/*`, `/blog*` and `/.well-known/agentpay.json` and runs `handle()`. The DB is a SQLite file in `/tmp`, with its shared copy in Netlify Blobs (store `agentpay`, key `agentpay.db`, strong consistency). For each request, the function pulls the blob if its ETag changed and runs the request. If `totalChanges()` moved, it uploads with `onlyIfMatch`. On a conflict it re-pulls and re-runs the request. `src/serverless.js` must reach `db.js`/`app.js` only through dynamic imports, after it sets `DB_PATH`, `DB_JOURNAL=DELETE` and `AGENTPAY_ROOT`. Netlify's esbuild keeps those modules lazy. Keep boot writes conditional (see `syncArticles`), or every cold start uploads. There is no SSE on Netlify: `/api/stream` returns 404, so `live()` in `common.js` falls back to polling `/api/version` (a `settings.rev` counter bumped on every bus message) and sends `{ type: 'changed' }`.

**`src/gateway.js` is the core.** Every money decision goes through it:
- `pricing(article)`: in the `articles` table, NULL `read_cents`, `cite_cents` and `preview_paras` mean "use the site default" from `settings`. `access = 'free'` forces both prices to 0. `'blocked'` hides the item from agents.
- `checkLimits(agent, price, runId)` runs before any charge. It checks, in order: paused, per-item, per-answer (sum of the run's spend), per-month.
- `purchaseRead`: a paid read licenses the same agent for 24h (`LICENSE_MS`). A re-read inside a run is logged as a $0 `read` with `reason = 'license_reused'`. License lookups only match `reason IS NULL` rows, so re-reads don't extend the license.
- `submitAnswer` charges a cite fee for each slug in `citations`. Footnote `[n]` in the answer is position n in that array, stored as `events.ref`.
- `receipt(runId)` builds the answer receipt from the run's events.

**The `events` table is the ledger.** It holds every preview, read, cite and blocked attempt. For `blocked` rows, `amount_cents` is the price that was attempted, not charged; `attempted` and `reason` say what was blocked and why. Every agent-revenue number is an aggregate over `events` with `kind IN ('read','cite')`. A **run** groups the events behind one answer. Agents send `X-AgentPay-Run` to attach events to a run; an unknown or answered run is rejected (400 or 409), not ignored.

**Reader subscriptions** are the creator's second revenue stream. They live in their own tables (`plans`, `subscribers`, `subscription_payments`, one row per charge) and are handled in `src/subscriptions.js`, never in `events`. `creatorSummary()` merges the two streams into `totals.all`, `totals.agents` and `totals.subscriptions`, and adds `subs_cents` to the daily series. The summary figures are for the last 30 days, and the AgentPay fee applies to agent revenue only. The creator page shows only the agent figures (`totals.agents`); subscriptions stay in the API and on the blog. `seedSubscriptionsIfEmpty()` runs separately from `seedIfEmpty()`, so an older database gains subscription history without a reset. `POST /blog/subscribe` (a form post) records a demo subscription and emits a `subscription` message on the live stream.

**Live updates:** gateway and dashboard writes emit on `bus` (`src/util.js`). The SSE handler forwards these to the browser, and the creator and owner pages refetch, debounced. The owner page's "Ask" box calls `POST /api/demo/ask`, which runs `src/sim-agent.js` against the public agent API **in-process**: its `fetch` is `handle()`. Its steps are streamed as SSE messages with `type: 'sim'`, paced by `pace_ms`, and are also returned in `steps`. Without SSE the page sends `pace_ms: 0` and replays the steps itself.

**`src/blog.js`** server-renders the creator's site. `looksLikeAgent()` treats any request whose user agent lacks `Mozilla`, matches bot/automation patterns (including `HeadlessChrome`), sends an agent key, or has `?agent=1` as an agent. Agents get the preview plus a 402, or buy the read if they sent a key. Use `?human=1` to force the human view.

**`src/seed.js`**: articles come from `content/articles/*.md` (frontmatter + a small Markdown subset rendered by `src/markdown.js`). On every boot, content fields are upserted by slug, and prices set in the dashboard are kept. `applyStarterPricing` runs only on first insert. Owners, agents and 30 days of traffic are seeded only into an empty DB, with a fixed PRNG seed and dates relative to now. The demo owner is hard-coded as `owners.id = 1` (`DEMO_OWNER_ID`). The dashboards have no auth.

**Frontend:** plain HTML + ES modules in `public/`. The pages are deliberately barebones for the stage. `/creator` (`creator.html` + `creator.js`) has the agent KPIs, the payment feed, a chart and a pricing table whose first row edits the site defaults. `/owner` (`owner.html` + `owner.js`) has Atlas's on/off toggle, limits saved on change, the ask box with its inline receipt, and recent answers. `/` redirects to `/creator`. The owner page shows the owner's first agent only; agent creation and key rotation remain in the API but have no UI. Pages share `public/common.js`, which holds the API helper, the live feed rows, the SVG bar chart and `renderReceipt()`. The blog (`public/blog.css`) is deliberately styled as the creator's own site, not with AgentPay branding.

## Conventions and gotchas

- Money is always in **integer cents**. The UI converts to and from dollars at the edges (`toCents` / `toDollars`).
- `node:sqlite` rejects `undefined` bind params, so pass `null`. Rows are null-prototype objects. In joins with `articles`, qualify `events.kind`, because `articles` has a `kind` column too.
- The DB lives in `data.nosync/` so iCloud Drive doesn't sync a live SQLite file. Keep it there. For the same reason, don't `npm install` in this folder (node_modules is about 24 MB). To test the Netlify function, copy the repo to a temp dir.
- `db` in `db.js` is a live binding that the serverless runtime swaps (`closeDb`/`openDb`). Always go through `one/all/run/tx`, and never keep prepared statements at module level.
- **Stripe is intentionally not wired.** Charged events get `meter_status = 'queued'`, and `src/stripe.js` is the seam for sending them as Billing meter events. Before adding payment code, read `stripe.md`. Stripe told the team: no wallets or prepaid balances; card payments only through Payment Links, Checkout, or API-created Checkout Sessions; and the 50¢ card minimum means per-item charges must be aggregated.
- Articles are AI-written demo content with illustrative figures. Keep new content framed as the lab's own analysis, not as official statistics.
- Headless Chrome screenshots of the creator and owner pages hang on the SSE connection unless you add `?nolive`. Headless Chrome also gets the agent view of blog pages; add `?human=1` for the human view.
