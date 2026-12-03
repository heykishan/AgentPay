# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this is

AgentPay is a hackathon prototype for the Stripe x The Product Folks "Make it count" event. AI agents pay creators small per-item fees: previews are free, a read costs a small fee (default 2¢), and citing an item in an answer costs more (default 10¢). `brief.md` has the pitch. `stripe.md` has the payment-flow options and Stripe's constraints. `design.md` has the visual tokens for the AgentPay dashboards.

## Commands

```bash
npm start        # server on http://localhost:4242 (PORT env to change)
npm run dev      # same, with node --watch
npm run reset    # delete data.nosync/agentpay.db; the next start reseeds it
npm run agent -- "question"   # scripted agent against a running server (BASE_URL, AGENT_KEY env)
```

There are no dependencies, no build step, no test suite and no linter. Node ≥ 22.13 is required for the built-in `node:sqlite`. The npm scripts pass `--disable-warning=ExperimentalWarning`. Verify changes with curl against the API and with `npm run agent`, which goes through the whole flow: run → preview → read → answer → receipt. The seeded agent key is `ak_test_atlas_meridian_demo`.

## Architecture

**`server.js`** has a small regex router over `node:http`, serves `public/` at `/static/*` and runs the SSE stream at `/api/stream`. It calls `syncArticles()` and `seedIfEmpty()` on boot.

**`src/gateway.js` is the core.** Every money decision goes through it:
- `pricing(article)`: in the `articles` table, NULL `read_cents`, `cite_cents` and `preview_paras` mean "use the site default" from `settings`. `access = 'free'` forces both prices to 0. `'blocked'` hides the item from agents.
- `checkLimits(agent, price, runId)` runs before any charge. It checks, in order: paused, per-item, per-answer (sum of the run's spend), per-month.
- `purchaseRead`: a paid read licenses the same agent for 24h (`LICENSE_MS`). A re-read inside a run is logged as a $0 `read` with `reason = 'license_reused'`. License lookups only match `reason IS NULL` rows, so re-reads don't extend the license.
- `submitAnswer` charges a cite fee for each slug in `citations`. Footnote `[n]` in the answer is position n in that array, stored as `events.ref`.
- `receipt(runId)` builds the answer receipt from the run's events.

**The `events` table is the ledger.** It holds every preview, read, cite and blocked attempt. For `blocked` rows, `amount_cents` is the price that was attempted, not charged; `attempted` and `reason` say what was blocked and why. Every agent-revenue number is an aggregate over `events` with `kind IN ('read','cite')`. A **run** groups the events behind one answer. Agents send `X-AgentPay-Run` to attach events to a run; an unknown or answered run is rejected (400 or 409), not ignored.

**Reader subscriptions** are the creator's second revenue stream. They live in their own tables (`plans`, `subscribers`, `subscription_payments`, one row per charge) and are handled in `src/subscriptions.js`, never in `events`. `creatorSummary()` merges the two streams into `totals.all`, `totals.agents` and `totals.subscriptions`, and adds `subs_cents` to the daily series. The creator dashboard figures are for the last 30 days, and the AgentPay fee applies to agent revenue only. `seedSubscriptionsIfEmpty()` runs separately from `seedIfEmpty()`, so an older database gains subscription history without a reset. `POST /blog/subscribe` (a form post) records a demo subscription and emits a `subscription` message on the live stream.

**Live updates:** gateway and dashboard writes emit on `bus` (`src/util.js`). The SSE handler forwards these to the browser, and both dashboards refetch, debounced. The owner dashboard's "Ask your agent" calls `POST /api/demo/ask`, which runs `src/sim-agent.js` **over HTTP against this same server**, so it uses the public agent API. Its steps are streamed as SSE messages with `type: 'sim'`.

**`src/blog.js`** server-renders the creator's site. `looksLikeAgent()` treats any request whose user agent lacks `Mozilla`, matches bot/automation patterns (including `HeadlessChrome`), sends an agent key, or has `?agent=1` as an agent. Agents get the preview plus a 402, or buy the read if they sent a key. Use `?human=1` to force the human view.

**`src/seed.js`**: articles come from `content/articles/*.md` (frontmatter + a small Markdown subset rendered by `src/markdown.js`). On every boot, content fields are upserted by slug, and prices set in the dashboard are kept. `applyStarterPricing` runs only on first insert. Owners, agents and 30 days of traffic are seeded only into an empty DB, with a fixed PRNG seed and dates relative to now. The demo owner is hard-coded as `owners.id = 1` (`DEMO_OWNER_ID`). The dashboards have no auth.

**Frontend:** plain HTML + ES modules in `public/`, sharing `public/common.js`, which holds the API helper, the live feed rows, the SVG bar chart and `renderReceipt()`. The blog (`public/blog.css`) is deliberately styled as the creator's own site, not with AgentPay branding.

## Conventions and gotchas

- Money is always in **integer cents**. The UI converts to and from dollars at the edges (`toCents` / `toDollars`).
- `node:sqlite` rejects `undefined` bind params, so pass `null`. Rows are null-prototype objects. In joins with `articles`, qualify `events.kind`, because `articles` has a `kind` column too.
- The DB lives in `data.nosync/` so iCloud Drive doesn't sync a live SQLite file. Keep it there.
- **Stripe is intentionally not wired.** Charged events get `meter_status = 'queued'`, and `src/stripe.js` is the seam for sending them as Billing meter events. Before adding payment code, read `stripe.md`. Stripe told the team: no wallets or prepaid balances; card payments only through Payment Links, Checkout, or API-created Checkout Sessions; and the 50¢ card minimum means per-item charges must be aggregated.
- Articles are AI-written demo content with illustrative figures. Keep new content framed as the lab's own analysis, not as official statistics.
- Headless Chrome screenshots of the dashboards hang on the SSE connection unless you add `?nolive`. Headless Chrome also gets the agent view of blog pages; add `?human=1` for the human view.
