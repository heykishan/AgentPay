# AgentPay demo environment

A local demo of AgentPay: a research blog that charges AI agents to read and cite it, a creator dashboard for setting prices, and an owner dashboard where agent owners set spending limits and see answer receipts.

Node only. No dependencies, no build step, nothing to install. It needs Node 22.13 or later for the built-in SQLite, and it works offline apart from Google Fonts.

```bash
npm start            # http://localhost:4242
npm run agent -- "Which parts of Chennai flood most often, and why?"   # scripted agent run in the terminal
npm run reset        # wipe the demo data; the next start reseeds it
```

| URL | What it is |
|---|---|
| `/` | Launcher |
| `/blog` | **Chennai Geo Lab**, the creator's site. People read it free and can subscribe to support it. Agents get the preview and an HTTP 402 with prices. |
| `/blog/subscribe` | Reader subscription plans ($5/month, $50/year). Demo mode: it records the subscription and charges no card. |
| `/creator` | **Creator dashboard**: earnings from reader subscriptions and from agents (reads, citations), shown together and split out; prices per item (read, cite, preview length, paid/free/blocked); default prices; subscriber stats; live agent activity; payout after fees |
| `/owner` | **Agent owner dashboard**: agents and keys, pause/resume, limits per item, answer and month, "Ask your agent", answer receipts, spend, billing |
| `/receipt/:run_id` | Answer receipt: each cited source and what it earned |
| `/llms.txt`, `/.well-known/agentpay.json` | Instructions for agents |

Demo agent key: `ak_test_atlas_meridian_demo` (agent "Atlas", owned by Meridian Labs).

## How an agent pays

1. `POST /api/runs {"question": "..."}` → `run_id`. Groups everything for one answer into one receipt.
2. `GET /api/catalog` and `GET /api/articles/:slug/preview` are free.
3. `GET /api/articles/:slug` with `Authorization: Bearer <key>` and `X-AgentPay-Run: <run_id>` buys the read and returns the full Markdown. Without a key you get a **402** with the price. A paid read lets the same agent re-read for 24 hours at no charge.
4. `POST /api/runs/:run_id/answer {"answer": "… [1] … [2]", "citations": ["slug-1", "slug-2"]}` charges a cite fee for each cited item and returns the receipt.

Before any money moves, the gateway checks the owner's limits and refuses purchases that would go over: `over_item_limit`, `over_answer_limit`, `over_monthly_limit`, `agent_paused`. Blocked attempts are logged and appear on receipts and in both activity feeds.

Agents can also fetch `/blog/:slug` directly. A request that looks like a bot (non-browser user agent, `?agent=1`) gets the preview and a 402. With a key, the read is bought. Add `?human=1` to force the human view.

## Demo script (about 3 minutes)

1. **Blog.** Open `/blog/adyar-cooum-flood-risk`: the full article for people. Then open `/blog/adyar-cooum-flood-risk?agent=1`: the preview plus a 402 with the price.
2. **Creator.** `/creator` opens on total earnings: reader subscriptions plus agent reads and citations, with the agents' share of revenue. Switch the chart to "Agents only" for the agent detail. The flood article costs $0.05 to read and $0.15 to cite, the dataset costs $2.00, and the monsoon piece is free. Change a price to show it applies straight away (`/api/catalog`).
3. **Owner.** In `/owner` (best on a second screen beside `/creator`), Atlas has a $0.50 per-item limit. Click "Which parts of Chennai flood most often, and why?". The agent previews five items for free, is **blocked** from the $2.00 dataset by the per-item limit, buys two articles and cites them. The receipt shows what each source earned. The creator dashboard updates live.
4. **Control.** Pause Atlas and ask again: every purchase is refused. Or raise the per-item and per-answer limits to $3.00 and ask again: the dataset sale goes through.

`npm run reset` and a restart before going on stage give clean numbers. The seeded history is the same on every reset; dates are relative to today.

## What's real and what isn't

- **Real:** pricing, the 402 flow, limits enforced before purchase, the ledger, receipts, the live updates.
- **Simulated:** the "Ask your agent" button and `npm run agent` run a scripted agent with no LLM. It ranks sources by keyword overlap and quotes the best-matching sentence, but it still goes through the public HTTP API exactly as a real agent would. 30 days of traffic from four other agents is seeded. About 18 months of reader subscriptions (signups, renewals, cancellations) are seeded too, and the subscribe page records new ones without charging.
- **Placeholder fees:** AgentPay's 10% fee applies only to agent revenue. Subscriptions carry no AgentPay fee, and Stripe processing fees aren't modelled.
- **Not wired:** Stripe. Every charged read and cite is stored with `meter_status = 'queued'`, ready to become a Billing meter event once the flow is decided (see `stripe.md` and `src/stripe.js`). The Stripe Checkout and Stripe Connect buttons are disabled placeholders.
- **No auth on the dashboards.** The demo has one creator (Chennai Geo Lab) and one owner (Meridian Labs).
- **Content:** the articles are AI-written demo content. Their figures are illustrative, and the site says so in its footer.

## Layout

```
server.js            routes, static files, SSE live stream
src/gateway.js       pricing, limits, ledger, receipts  (the core)
src/dashboards.js    creator and owner read models and settings updates
src/subscriptions.js reader subscriptions: plans, demo signup, revenue summary
src/blog.js          server-rendered blog with agent detection and 402
src/sim-agent.js     scripted demo agent (HTTP client of the public API)
src/seed.js          loads content/articles/*.md, seeds owners, agents and history
src/stripe.js        Stripe seam (not wired)
content/articles/    the 9 pieces (Markdown with frontmatter); edits are picked up on restart, prices kept
public/              dashboards (plain HTML, CSS and JS modules)
data.nosync/         SQLite database (".nosync" keeps iCloud from syncing it)
```
