# AgentPay demo environment

A local demo of AgentPay: a research blog that charges AI agents to read and cite it, a creator page (earnings, live payments, prices) and an agent owner page (spending limits, ask, answer receipt).

Locally it's Node only: no build step and nothing to install (the one dependency, `@netlify/blobs`, is used only on Netlify). It needs Node 22.13 or later for the built-in SQLite, and it works offline apart from Google Fonts. To put it online, see [Deploying to Netlify](#deploying-to-netlify).

```bash
npm start            # http://localhost:4242
npm run agent -- "Which parts of Chennai flood most often, and why?"   # scripted agent run in the terminal
npm run reset        # wipe the demo data; the next start reseeds it
```

| URL | What it is |
|---|---|
| `/` | Redirects to `/creator` |
| `/blog` | **Chennai Geo Lab**, the creator's site. People read it free and can subscribe to support it. Agents get the preview and an HTTP 402 with prices. |
| `/blog/subscribe` | Reader subscription plans ($5/month, $50/year). Demo mode: it records the subscription and charges no card. |
| `/creator` | **Creator page** (Chennai Geo Lab): agent earnings, live payments from agents, 14-day agent earnings chart, read and cite prices (a default row plus per-item prices) |
| `/owner` | **Agent owner page** (Meridian Labs, agent Atlas): pause/resume, limits per item, answer and month (saved on change), spend this month, "Ask Atlas" with the inline answer receipt, recent answers |
| `/receipt/:run_id` | Answer receipt: each cited source and what it earned |
| `/llms.txt`, `/.well-known/agentpay.json` | Instructions for agents |

Demo agent key: `ak_test_atlas_meridian_demo` (agent "Atlas", owned by Meridian Labs).

## How an agent pays

1. `POST /api/runs {"question": "..."}` → `run_id`. Groups everything for one answer into one receipt.
2. `GET /api/catalog` and `GET /api/articles/:slug/preview` are free.
3. `GET /api/articles/:slug` with `Authorization: Bearer <key>` and `X-AgentPay-Run: <run_id>` buys the read and returns the full Markdown. Without a key you get a **402** with the price. A paid read lets the same agent re-read for 24 hours at no charge.
4. `POST /api/runs/:run_id/answer {"answer": "… [1] … [2]", "citations": ["slug-1", "slug-2"]}` charges a cite fee for each cited item and returns the receipt.

Before any money moves, the gateway checks the owner's limits and refuses purchases that would go over: `over_item_limit`, `over_answer_limit`, `over_monthly_limit`, `agent_paused`. Blocked attempts are logged and appear on receipts and in the creator's payment feed.

Agents can also fetch `/blog/:slug` directly. A request that looks like a bot (non-browser user agent, `?agent=1`) gets the preview and a 402. With a key, the read is bought. Add `?human=1` to force the human view.

## Demo script (about 3 minutes)

1. **Blog.** Open `/blog/adyar-cooum-flood-risk`: the full article for people. Then open `/blog/adyar-cooum-flood-risk?agent=1`: the preview plus a 402 with the price.
2. **Creator.** In `/creator`: Agent earnings for the last 30 days and today. The flood article costs $0.05 to read and $0.15 to cite, the dataset costs $2.00, and the monsoon piece is free. Change a price to show it applies straight away (`/api/catalog`).
3. **Owner.** In `/owner` (best on a second screen beside `/creator`), Atlas has a $0.50 per-item limit. Click "Which parts of Chennai flood most often, and why?". The agent previews five items for free, is **blocked** from the $2.00 dataset by the per-item limit, buys two articles and cites them. The receipt shows what each source earned, and the payments land in the creator's feed at the same moment.
4. **Control.** Pause Atlas and ask again: every purchase is refused. Or raise the per-item and per-answer limits to $3.00 and ask again: the dataset sale goes through.

`npm run reset` and a restart before going on stage give clean numbers. The seeded history is the same on every reset; dates are relative to today.

## Deploying to Netlify

The repo deploys as is: connect it in Netlify (or run `npx netlify-cli deploy --prod`). `netlify.toml` has the settings: no build command, `public/` is published, and Node 22.

- **Static:** `/creator`, `/owner`, `/receipt/*`, `/static/*` and `/llms.txt` are files from `public/`.
- **Function:** `/api/*`, `/blog`, `/blog/*` and `/.well-known/agentpay.json` run in one function, `netlify/functions/agentpay.mjs`. It runs the same `src/app.js` as the local server.
- **Data:** the SQLite database is a single blob, `agentpay.db` in the `agentpay` Netlify Blobs store. Each function instance keeps a copy in `/tmp`. Before every request it checks the blob's ETag and downloads it only if it changed. After a write it uploads with a compare-and-swap. If another instance saved first, it reloads and runs the request again. The first request on a new site seeds the demo data. See `src/serverless.js`.
- **Live updates:** Netlify has no long-lived SSE stream. The pages notice that and poll `/api/version` every 2 seconds instead. On Netlify, "Ask Atlas" runs the agent at full speed and the page replays its steps. Its payments reach an open creator page in one batch when the answer finishes, not one at a time.
- **Reset the demo data:** delete the blob (`npx netlify-cli blobs:delete agentpay agentpay.db`, or delete it from the Blobs tab in the Netlify UI). The next request reseeds it.
- **Time zone:** daily figures use `Asia/Kolkata`. To change that, set `APP_TZ` in the Netlify UI, with the Functions scope. Variables in `netlify.toml` don't reach functions.
- **The scripted agent against the live site:** `BASE_URL=https://<site>.netlify.app npm run agent -- "question"`.

For the stage, the local server is still the safer choice. It has no cold starts, and each payment appears live as it happens.

## What's real and what isn't

- **Real:** pricing, the 402 flow, limits enforced before purchase, the ledger, receipts, the live updates.
- **Simulated:** the "Ask your agent" button and `npm run agent` run a scripted agent with no LLM. It ranks sources by keyword overlap and quotes the best-matching sentence, but it still goes through the public HTTP API exactly as a real agent would. 30 days of traffic from four other agents is seeded. About 18 months of reader subscriptions (signups, renewals, cancellations) are seeded too, and the subscribe page records new ones without charging.
- **Placeholder fees:** AgentPay's 10% fee applies only to agent revenue. Subscriptions carry no AgentPay fee, and Stripe processing fees aren't modelled.
- **Not wired:** Stripe. Every charged read and cite is stored with `meter_status = 'queued'`, ready to become a Billing meter event once the flow is decided (see `stripe.md` and `src/stripe.js`). The pages show no Stripe UI yet.
- **No auth on the creator and owner pages.** The demo has one creator (Chennai Geo Lab) and one owner (Meridian Labs).
- **Content:** the articles are AI-written demo content. Their figures are illustrative, and the site says so in its footer.

## Layout

```
server.js            local server: Node http adapter for src/app.js, plus the SSE live stream
src/app.js           routes and static files, as a Web-standard Request -> Response handler
src/serverless.js    Netlify runtime: SQLite snapshot in Netlify Blobs, kept consistent across instances
netlify/functions/   the Netlify function (entry point and paths); netlify.toml has the site settings
src/gateway.js       pricing, limits, ledger, receipts  (the core)
src/dashboards.js    creator and owner read models and settings updates
src/subscriptions.js reader subscriptions: plans, demo signup, revenue summary
src/blog.js          server-rendered blog with agent detection and 402
src/sim-agent.js     scripted demo agent (client of the public API; in-process for the Ask box)
src/seed.js          loads content/articles/*.md, seeds owners, agents and history
src/stripe.js        Stripe seam (not wired)
content/articles/    the 9 pieces (Markdown with frontmatter); edits are picked up on restart, prices kept
public/              creator, owner and receipt pages (plain HTML, CSS and JS modules)
data.nosync/         SQLite database (".nosync" keeps iCloud from syncing it)
```
