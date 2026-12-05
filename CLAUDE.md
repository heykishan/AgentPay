# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository. It is the only project doc: the pitch, the hackathon rules, the Stripe plan, the demo script, the architecture and the design tokens are all here. The organisers' PDFs in this folder are the sources for the hackathon and Stripe sections.

## What this is

**AgentPay** is a hackathon prototype for "Make it Count", run by Stripe and The Product Folks. It lets creators charge AI agents small fees for their content:

- A **preview** is free.
- A **read** costs a small fee (2¢ by default).
- A **cite** costs more (10¢ by default), and is charged only if the agent cites the item in its answer.
- The agent's **owner** sets spending caps. AgentPay blocks any purchase that would go over a cap before money moves.
- Each answer comes with an **answer receipt** that shows what each cited source earned. This is the key moment in the demo.

**Why it matters.** Agents read the web without seeing ads or visiting the source, so the ad model that pays creators breaks down. AgentPay lets creators earn from the value their work gives agents.

**Pitch in one line (the webinar asks for customer, task and unit).** AI agent companies abroad pay an Indian research creator for each piece their agents read (2¢) or cite (10¢). Stripe adds up the cents and charges their card once.

**Track: Micro-Transactions** ("Let someone buy a little … they pay for the action they need"). It also fits Cross-Border, because the paying customer is overseas.

**Positioning.** Cloudflare Pay Per Use (beta, Sep 2026) is enterprise only, and AI companies report their own use. AgentPay offers pay-per-use for any site, settled on Stripe. Stripe's MPP already does HTTP 402, so don't pitch the 402 handshake as new. What's new is pay-when-cited, the caps enforced before purchase, and the receipt.

**The demo cast.** Chennai Geo Lab (`/blog`) is the creator: an Indian research blog. Meridian Labs is the overseas agent owner, and its agent is Atlas. When describing Meridian, say it's a US or UK company: organisers reject customers in India.

## The hackathon

Sources: the organisers' PDFs in this folder. These are *Make_it_Count_Stripe_Webinar* (30 Nov slides), *Short_Guide_to_using_Stripe* (the 6-step setup), *…_full* (the same guide plus 35 FAQs) and *50_More_Problems_to_Build* (example problems, rules, judging).

- **The brief:** build an AI product, find a customer abroad, charge for usage.
- **Final showcase:** Sat 5 Dec 2026 in Chennai. In person, live demo, no slides. Submit a working prototype, a public repo and a one-page write-up. A 2–3 minute video is optional.
- **Judging, in this order:**
  1. Originality.
  2. Depth of Stripe use: two or more products working together, "such as a meter, a tiered price and an invoice, rather than a single checkout button".
  3. A working demo: "a test card charged end to end in your sandbox, with a webhook doing something visible in your product".
  4. Real-world use: a named type of customer abroad, and roughly what they'd pay.
- **Rules that constrain us:**
  - The customer must be outside India.
  - Cards are the only payment method (international cards are fine). Wallets and other methods aren't available.
  - An Indian Stripe account can use: Billing, meters, credits, Checkout, Payment Links, Invoicing, Quotes and Subscriptions.
  - **Restricted list:** no crowdfunding, no escrow, and no **passing payments on to other people**. "If your idea pays other people, show it in the sandbox and explain how you would launch it."
  - Don't charge a card per tiny action. Card charges have a minimum (50¢ in USD). Meter small actions and charge an aggregated amount (FAQ 28).
  - A meter doesn't enforce spending limits. Your backend must check budgets before the action (FAQ 29). Our gateway already does this. Say so on stage.
- **What the organisers' guide expects:**
  - Keys: `sk_test_`/`rk_test_` and `whsec_` go in server env vars only. `pk_test_` is the only key allowed in the browser. Keep keys out of the repo, screenshots and the video.
  - One currency. Price selection stays on the server.
  - Store each user's Stripe customer ID.
  - Each meter event carries an event name, a customer ID, a value and a unique `identifier`.
  - Usage is processed asynchronously, so wait before checking the upcoming invoice.
  - Webhooks are signature-verified and deduplicated.
  - **Test a failure or a cancellation as well as a success.**
  - In the demo, show the app action, then the charge it caused, then the matching Stripe record.

## Stripe plan: three products

Before 5 Dec the team weighed credit burn-down against plain pay as you go (Options A and B). The 50 Problems doc settles it: Track 3's own pattern is "Billing meters, billing thresholds, Checkout: let small purchases add up and charge the card once". That's AgentPay exactly. **Stripe is not wired yet.** This is the plan to build.

| # | Product | What it does for us |
|---|---|---|
| 1 | **Checkout** (a Session created through the API, `mode=subscription`) | The overseas owner signs up. It saves their card and starts a subscription on the metered price in one step. $0 today. |
| 2 | **Billing meter + metered price** | Every charged read or cite sends one meter event. The value is the price in cents, and `identifier` is our `events.id`, so a retry can't count twice. The price is 1¢ per unit, linked to the meter. |
| 3 | **Billing thresholds** (`billing_thresholds.amount_gte` on the subscription) | When accrued usage reaches the threshold ($5, or $1 for the demo), Stripe invoices it and charges the saved card straight away. The 50¢ minimum never comes up, and there's no wallet or prepaid balance. |

**Webhooks** tie these together and are the "visible in the product" part:

- `checkout.session.completed`: store `stripe_customer_id` and `subscription_id` on the owner.
- `customer.subscription.created`: set `billing_thresholds`. Checkout can't set thresholds itself, so we add them here.
- `invoice.paid`: mark the agent's queued events `settled` and show "Paid $1.04 by card" in the owner and creator feeds, with the Stripe invoice ID.
- `invoice.payment_failed`: pause the agent. This is the failure case the guide asks for.
- Verify each signature against the raw body with `whsec_`. Store processed event IDs and skip repeats.

**Seams already in code** (`src/stripe.js`). Each Stripe step has a function that is called from its real place and plays Stripe's part locally until wired:

- `createCheckoutSession(owner)`: the card step of the owner sign-up. Today it returns a stand-in page at `/owner/checkout`. Wired, it creates the Checkout Session (`mode=subscription`, metered price, `client_reference_id` = owner ID) with `CHECKOUT_SUCCESS_URL` / `CHECKOUT_CANCEL_URL`.
- `onCheckoutCompleted({ ownerId, customerId, subscriptionId, card })`: the body of the `checkout.session.completed` handler. The stand-in's "Save card" calls it today with `cus_demo_…` / `sub_demo_…` IDs.
- `BILLING_THRESHOLD_CENTS` (env, default 100): the `amount_gte` to set in `customer.subscription.created`.
- The sign-up page polls `GET /api/owner/signup` after the redirect, so a webhook that lands just after the owner returns is fine.
- The creator's balance already splits `pending` (`meter_status` queued/sent) from `settled`, so `invoice.paid` moving events to `settled` shows up there.

**Objects to create** (a setup script, e.g. `scripts/stripe-setup.js`, since the MCP can't make meters):

- Meter: `agentpay_usage_cents`, aggregation `sum`.
- Product "AgentPay usage", with a USD price: `unit_amount: 1`, monthly, `usage_type: metered`, `meter: <id>`.
- Optionally, two meters (reads and cites), so the invoice shows two lines.

**Money model.** The sandbox is the **creator's own Stripe account**. Chennai Geo Lab sells its own content straight to agent owners, and AgentPay is the software it runs. No money passes to a third party, so we stay off the restricted list. AgentPay's fee is a placeholder of 10% of agent revenue (`PLATFORM_FEE_CREATOR_PCT`). Many creators paid through Connect is the launch plan, explained on stage, not built.

**Set aside:**

- Connect payouts: restricted ("passing payments on").
- Credit grants and prepaid packs: credits are allowed, but they add a balance to track. On 2 Dec Stripe told us "no prepaid balances", and thresholds give the same single charge more simply.
- Test clocks: keep only as a backup, to show a month-end invoice.
- Metronome: Stripe says use Billing by default.
- ACP Shared Payment Tokens: US, Canada and some EU countries only.
- MPP or x402: stablecoin wallets.
- Elements and direct Payment Intents: only Payment Links and Checkout are allowed.
- One Checkout per answer: most come to less than 50¢.

**Test cards.** Use `4242 4242 4242 4242` for success. `4000 0000 0000 0341` attaches fine, but the later charge fails: use it for the threshold-invoice failure, which pauses Atlas. `4000 0000 0000 0002` is declined at Checkout. In server code, use test PaymentMethod IDs, not raw card numbers.

**Implementation notes:**

- Prefer `fetch` against the REST API (form-encoded) and `node:crypto` HMAC for webhook signatures. That keeps the server free of dependencies; see the install rule under gotchas.
- The webhook route needs the raw request body.
- Locally, run `stripe listen --forward-to localhost:4242/api/stripe/webhook`. The CLI has its own `whsec_`.
- On Netlify, the route has to be under `/api/*`.

**Open questions:**

1. Is the sandbox "New business" (`acct_1UiptASIT9HuKLVp`, country IN, default currency INR, `charges_enabled: false`) the organisers' assigned account?
2. Can it bill in USD? If not, price in INR and re-check the minimum.
3. Do test charges work while the account shows `charges_enabled: false`? Test with a 4242 Checkout first.
4. What's the lowest `amount_gte` Stripe accepts?

**Stripe MCP** (`https://mcp.stripe.com/`, OAuth; run `/mcp` to sign in again, it expires after 14 days). It reaches only the sandbox above.

- **Works for:** customers, products and prices (including metered prices once a meter exists), Checkout Sessions, Payment Links, subscriptions, invoices (with the upcoming-invoice preview) and webhook endpoints.
- **Not available:** meters, meter events and usage summaries. Credit grants, creating transfers, Connect onboarding and advancing test clocks are missing too.
- So create meters and send meter events from code. Use the MCP to inspect the Stripe records during rehearsal.

## Demo script (about 3 minutes)

1. **Blog.** Open `/blog/adyar-cooum-flood-risk` for the full article people see. Then open it with `?agent=1`: the preview and a 402 with the price.
2. **Creator.** Open `/creator`: the balance (everything agents have paid, about $50 from the seeded history), earnings today, and reads and citations. The flood piece costs $0.05 to read and $0.15 to cite, the dataset $2.00, and the monsoon piece is free. Change a price: it applies straight away.
3. **Owner sign-up.** Open `/owner` beside `/creator`. Meridian Labs hasn't signed up, so it opens `/owner/signup`:
   - **Wallet limit:** $20 a month. Nothing is charged today; usage is charged each time it reaches $1.
   - **Card:** "Add card" opens the checkout. Pick Visa 4242. (Visa 0002 shows a decline first, if you want the failure case.)
   - **Agent:** Atlas, with a 50¢ per-item and $1.00 per-answer cap. "Create agent" shows its key, then "Open dashboard".
4. **Owner.** Ask "Which parts of Chennai flood most often, and why?":
   - Atlas previews five items for free.
   - The per-item cap **blocks** the $2.00 dataset.
   - Atlas buys two pieces and cites them.
   - The receipt shows what each source earned. At the same moment the creator's balance counts up, with a "+$0.05 · read" pop for each payment, and the payments land in the feed.
5. **Stripe (once wired).** The card step is real Checkout. Ask again until usage crosses the threshold. Stripe charges the card, `invoice.paid` marks the events settled in the app, and the matching invoice and meter usage are shown in the Stripe Dashboard. Then show the failure: switch to a `…0341` owner, the threshold charge fails, and Atlas pauses.
6. **Control.** Pause Atlas and ask again: every purchase is refused. Or raise the caps to $3.00 and the dataset sale goes through.

Before going on stage, run `npm run reset` and restart for clean numbers; that also brings back the sign-up. The "Reset demo" button in the `/owner` footer (`POST /api/demo/reset`) does the same without a restart, and works on Netlify too: it empties every table, reseeds, and an open `/creator` page reloads. To rehearse just the sign-up, open `/owner/signup?restart` (it forgets the card and sign-up, and keeps the ledger). The seeded history is the same on every reset, and its dates are relative to today. For the stage, the local server is safer than Netlify: no cold starts, and each payment appears live.

## Commands

```bash
npm start        # server on http://localhost:4242 (PORT env to change)
npm run dev      # same, with node --watch
npm run reset    # delete data.nosync/agentpay.db; the next start reseeds it
npm run agent -- "question"   # scripted agent against a running server (BASE_URL, AGENT_KEY env)
```

There is no build step, no test suite and no linter. The only dependency is `@netlify/blobs`, which only the Netlify function imports, so `npm start` needs no install. Node ≥ 22.13 is required for the built-in `node:sqlite`. The npm scripts pass `--disable-warning=ExperimentalWarning`. Verify changes with curl against the API and with `npm run agent`, which goes through the whole flow: run → preview → read → answer → receipt. The seeded agent key is `ak_test_atlas_meridian_demo`.

## Routes and the agent API

| URL | What it is |
|---|---|
| `/` | Redirects to `/creator` |
| `/blog`, `/blog/:slug` | Chennai Geo Lab, the creator's site. People read free, and agents get the preview and a 402. |
| `/blog/subscribe` | Reader plans ($5/month, $50/year). Demo mode: it records a subscription and charges no card. |
| `/creator` | The live balance (counts up with each payment), earned today, reads and citations, the live payment feed, a 14-day chart, and read and cite prices (a default row plus per-item rows) |
| `/owner` | Atlas: pause/resume, per-item, per-answer and monthly caps (saved on change), spend this month, "Ask Atlas" with the inline receipt, recent answers, and a "Reset demo" button in the footer. Sends the owner to `/owner/signup` until sign-up is done. |
| `/owner/signup` | Owner sign-up: 1. monthly wallet limit, 2. card (Checkout), 3. agent name, per-item and per-answer caps. Ends with the agent key. `?restart` starts over. |
| `/owner/checkout` | Demo stand-in for Stripe Checkout: pick a test card by name (4242, 0341, 0002) |
| `/receipt/:run_id` | Answer receipt |
| `/llms.txt`, `/.well-known/agentpay.json` | Instructions for agents |

How an agent pays:

1. `POST /api/runs {"question"}` returns a `run_id`.
2. `GET /api/catalog` and `GET /api/articles/:slug/preview` are free.
3. `GET /api/articles/:slug` with `Authorization: Bearer <key>` and `X-AgentPay-Run` buys the read and returns the Markdown. Without a key, you get a 402 with the price.
4. `POST /api/runs/:run_id/answer {"answer": "… [1] …", "citations": [slugs]}` charges the cite fees and returns the receipt.

Block reasons: `no_payment_method` (the owner has no card yet), `over_item_limit`, `over_answer_limit`, `over_monthly_limit`, `agent_paused`. Until Meridian Labs finishes sign-up, `npm run agent` gets `no_payment_method` on every paid read.

**What's real and what isn't:**

- **Real:** pricing, the 402 flow, caps enforced before purchase, the ledger, receipts and live updates.
- **Simulated:**
  - The Ask box and `npm run agent` run a scripted agent with no LLM. It ranks sources by keyword overlap but uses the public HTTP API exactly as a real agent would.
  - The card step of the sign-up: a stand-in page plays Stripe Checkout and stores a demo customer, subscription and card. No card is charged.
  - 30 days of traffic from four other agents is seeded, and about 18 months of reader subscriptions.
  - The articles are AI-written, and their figures are illustrative.

## Architecture

**`src/app.js`** has all the routes: a small regex router exported as `handle(Request) → Response`, plus `boot()`, which runs `syncArticles()` and the seeders. It serves `public/` at `/static/*`. Handlers get a `req` shim with Node-style lower-case `req.headers` (which is what `gateway.js` and `blog.js` read) and the Web `req.request`. **`server.js`** is the local runner. It adapts `node:http` to `handle()` and adds the SSE stream at `/api/stream`.

**Netlify** (`netlify.toml`, `netlify/functions/agentpay.mjs`, `src/serverless.js`):

- `public/` is served statically. One function claims `/api/*`, `/blog*` and `/.well-known/agentpay.json` and runs `handle()`.
- **Data:** the DB is a SQLite file in `/tmp`, with its shared copy in Netlify Blobs (store `agentpay`, key `agentpay.db`, strong consistency). For each request, the function pulls the blob if its ETag changed and runs the request. If `totalChanges()` moved, it uploads with `onlyIfMatch`. On a conflict it re-pulls and re-runs the request.
- **Imports:** `src/serverless.js` must reach `db.js`/`app.js` only through dynamic imports, after it sets `DB_PATH`, `DB_JOURNAL=DELETE` and `AGENTPAY_ROOT`. Netlify's esbuild keeps those modules lazy.
- **Boot writes:** keep them conditional (see `syncArticles`), or every cold start uploads.
- **No SSE:** `/api/stream` returns 404 on Netlify, so `live()` in `common.js` falls back to polling `/api/version` (a `settings.rev` counter bumped on every bus message) and sends `{ type: 'changed' }`.
- **Operations:**
  - Deploy with `npx netlify-cli deploy --prod`.
  - Reset the data with `npx netlify-cli blobs:delete agentpay agentpay.db`.
  - Daily figures use the `APP_TZ` time zone (default `Asia/Kolkata`). Set it in the Netlify UI with the Functions scope, because `netlify.toml` variables don't reach functions.

**`src/gateway.js` is the core.** Every money decision goes through it:
- `pricing(article)`: in the `articles` table, NULL `read_cents`, `cite_cents` and `preview_paras` mean "use the site default" from `settings`. `access = 'free'` forces both prices to 0. `'blocked'` hides the item from agents.
- `checkLimits(agent, price, runId)` runs before any charge. It checks, in order: paused, then (free items pass) a card on file (owner `billing_status = 'active'`), per-item, per-answer (sum of the run's spend), per-month.
- `purchaseRead`: a paid read licenses the same agent for 24h (`LICENSE_MS`). A re-read inside a run is logged as a $0 `read` with `reason = 'license_reused'`. License lookups only match `reason IS NULL` rows, so re-reads don't extend the license.
- `submitAnswer` charges a cite fee for each slug in `citations`. Footnote `[n]` in the answer is position n in that array, stored as `events.ref`.
- `receipt(runId)` builds the answer receipt from the run's events.

**The `events` table is the ledger.** It holds every preview, read, cite and blocked attempt. For `blocked` rows, `amount_cents` is the price that was attempted, not charged; `attempted` and `reason` say what was blocked and why. Every agent-revenue number is an aggregate over `events` with `kind IN ('read','cite')`. A **run** groups the events behind one answer. Agents send `X-AgentPay-Run` to attach events to a run; an unknown or answered run is rejected (400 or 409), not ignored. Charged events get `meter_status = 'queued'`. `src/stripe.js` is the seam where they become meter events (`sent`), then `settled` on `invoice.paid`. Seeded history is already `settled`. The creator's **balance** (`creatorSummary().balance`) is every paid event ever; its `pending_cents` is the queued/sent part, shown as "$0.32 pending" under the balance.

**Owner sign-up** (`src/signup.js`, `public/signup.*`, `public/checkout.*`) has three steps. The state lives on the server, so the page can leave for Checkout and come back to `?session_id=…` (or `?canceled=1`). The wallet limit is the first agent's `cap_month_cents`. The billing fields are on `owners`: `email`, `billing_status` (`none` | `active`), `card_brand`/`card_last4`, `stripe_customer_id`, `stripe_subscription_id`, `checkout_session_id` (the open session) and `onboarded_at`. `migrate()` in `db.js` adds them to older databases. The step-3 save sets `onboarded_at`. `/owner` redirects to sign-up until then: on the server locally, and in `owner.js` on Netlify.

**Reader subscriptions** are the creator's second revenue stream. They live in their own tables (`plans`, `subscribers`, `subscription_payments`, one row per charge) and are handled in `src/subscriptions.js`, never in `events`. `creatorSummary()` merges the two streams into `totals.all`, `totals.agents` and `totals.subscriptions`, and adds `subs_cents` to the daily series. The summary figures are for the last 30 days, and the AgentPay fee applies to agent revenue only. The creator page shows only the agent figures (`totals.agents`); subscriptions stay in the API and on the blog. `seedSubscriptionsIfEmpty()` runs separately from `seedIfEmpty()`, so an older database gains subscription history without a reset. `POST /blog/subscribe` (a form post) records a demo subscription and emits a `subscription` message on the live stream. They aren't part of the Stripe plan above.

**Live updates:** gateway and dashboard writes emit on `bus` (`src/util.js`). The SSE handler forwards these to the browser, and the creator and owner pages refetch, debounced. The owner page's "Ask" box calls `POST /api/demo/ask`, which runs `src/sim-agent.js` against the public agent API **in-process**: its `fetch` is `handle()`. Its steps are streamed as SSE messages with `type: 'sim'`, paced by `pace_ms`, and are also returned in `steps`. Without SSE the page sends `pace_ms: 0` and replays the steps itself. The creator page pops "+$0.05 · read" from each streamed `event` message straight away and counts the balance up on the refetch. Without SSE it pops the difference between refetches instead.

**`src/blog.js`** server-renders the creator's site. `looksLikeAgent()` treats any request whose user agent lacks `Mozilla`, matches bot/automation patterns (including `HeadlessChrome`), sends an agent key, or has `?agent=1` as an agent. Agents get the preview plus a 402, or buy the read if they sent a key. Use `?human=1` to force the human view.

**`src/seed.js`**: articles come from `content/articles/*.md` (frontmatter + a small Markdown subset rendered by `src/markdown.js`). On every boot, content fields are upserted by slug, and prices set in the dashboard are kept. `applyStarterPricing` runs only on first insert. Owners, agents and 30 days of traffic are seeded only into an empty DB, with a fixed PRNG seed and dates relative to now. The demo owner is hard-coded as `owners.id = 1` (`DEMO_OWNER_ID`). It starts without a card, and Atlas has no history, so the demo opens with the sign-up and Atlas's first answer is the live one. The other owners are seeded as signed up. The dashboards have no auth.

**Frontend:** plain HTML + ES modules in `public/`. The pages are deliberately barebones for the stage. `/creator` (`creator.html` + `creator.js`) has the live balance tile, the agent KPIs, the payment feed, a chart and a pricing table whose first row edits the site defaults. `/owner` (`owner.html` + `owner.js`) has the card on file, Atlas's on/off toggle, limits saved on change, the ask box with its inline receipt, and recent answers. `/owner/signup` (`signup.html` + `signup.js`) is the three-step sign-up, and `/owner/checkout` (`checkout.html` + `checkout.js`) is the demo checkout. `/` redirects to `/creator`. The owner page shows the owner's first agent only; agent creation and key rotation remain in the API but have no UI. Pages share `public/common.js`, which holds the API helper, the live feed rows, the SVG bar chart and `renderReceipt()`.

## Design

The AgentPay pages (`public/app.css`) use a Stripe-like look. The blog (`public/blog.css`) is deliberately the creator's own site: warm paper, Source Serif 4, sea-teal accents, and no AgentPay branding.

- **Type:** Inter (standing in for Sohne) at weight 300, with negative tracking on display sizes (-1.4px at 56px down to -0.2px at 20px). Body is 15px. Apply `font-feature-settings: "ss01"` on body. **Every money or number cell uses `tnum`.**
- **Colour tokens:**

  | Token | Value | Use |
  |---|---|---|
  | `--primary` | `#533afd` | Indigo, for filled CTAs and links only, one filled button per band |
  | `--primary-press` | `#2e2b8c` | Pressed state |
  | `--primary-tint` | `#efedff` | Soft background |
  | `--ink` | `#0d253d` | Text: navy, never black |
  | `--ink-2` | `#273951` | Secondary text |
  | `--mute` | `#64748d` | Captions and table labels |
  | `--canvas` | `#ffffff` | Page background |
  | `--canvas-soft` | `#f6f9fc` | Soft band |
  | `--cream` | `#f5e9d4` | Warm band |
  | `--hairline` | `#e3e8ee` | 1px borders |
  | `--hairline-input` | `#a8c3de` | Input borders |
  | `--brand-dark` | `#1c1e54` | Dark surfaces |
  | `--chart-read` | `#533afd` | Chart series: reads |
  | `--chart-cite` | `#ea2261` | Chart series: cites (ruby, never a button colour) |
  | `--good` / `--warn` | | Status, each with a `-bg` tint |

- **Shapes:** buttons are pills (9999px) with `8px 16px` padding. Inputs have a 6px radius, cards 12px. Shadows: `--shadow-1` for card lift, `--shadow-2` for floating panels.
- **Spacing:** an 8px base, with 32–48px padding on dashboard sections.

## Conventions and gotchas

- Money is always in **integer cents**. The UI converts to and from dollars at the edges (`toCents` / `toDollars`).
- `node:sqlite` rejects `undefined` bind params, so pass `null`. Rows are null-prototype objects. In joins with `articles`, qualify `events.kind`, because `articles` has a `kind` column too.
- The DB lives in `data.nosync/` so iCloud Drive doesn't sync a live SQLite file. Keep it there. For the same reason, don't `npm install` in this folder (node_modules is about 24 MB). To test the Netlify function, copy the repo to a temp dir.
- `db` in `db.js` is a live binding that the serverless runtime swaps (`closeDb`/`openDb`). Always go through `one/all/run/tx`, and never keep prepared statements at module level.
- Stripe keys only ever go in env vars (`STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`). Never commit them or show them in screenshots.
- Articles are AI-written demo content with illustrative figures. Keep new content framed as the lab's own analysis, not as official statistics.
- Headless Chrome screenshots of the creator and owner pages hang on the SSE connection unless you add `?nolive`. Headless Chrome also gets the agent view of blog pages; add `?human=1` for the human view.
- The pitch deck is https://claude.ai/artifact/7AXUxc4ce7BtpR9YBtWQwF. Since 5 Dec it has 9 slides: cover, problem, personas (content owners and agent owners, with AgentPay as the bridge), solution, receipt, flow diagram, Stripe components, demo, why us. It matches the Checkout + meter + thresholds plan.
