# AgentPay: Stripe payment flow

Working notes, 3 December 2026. **Nothing is decided yet.** We're waiting on answers from Stripe (see [Open questions](#open-questions)). The pitch deck (version 12) still shows an older flow, and deck updates are on hold until we choose.

## What we know so far

| Date | What Stripe told us | What it means for us |
|---|---|---|
| 2 Dec | No wallets and no prepaid balances | No MPP, no x402, no Link wallet and no top-up wallet of our own. Owners pay by card. |
| 2 Dec | We may only use Payment Links, Checkout, and Checkout Sessions created through the API | Every card payment goes through one of these three. As we read it, that rules out our own card forms (Elements) and calling Payment Intents directly. |
| 3 Dec | Stripe Billing supports pay as you go or a prepaid credit burn-down | Billing's own credits might be allowed even though wallets aren't. We need to confirm this (question 1). |

One fixed fact shapes everything below: **Stripe's minimum card charge is 50¢** (in USD). Our uses cost 2–10¢, so we can't charge the card once per use. Every option below adds many uses up into one larger charge.

## What we charge

- **Preview:** free.
- **Read:** about 2¢. The creator sets the price.
- **Cite:** about 10¢ more, charged only if the agent cites the piece in its answer.
- **Caps:** the owner sets them, for example 50¢ per item. Our gateway blocks any purchase over the cap.
- **Our cut:** 5% on owner bills and 10% on creator payouts. These are placeholders.

## Two options, one setup

Both options share the same base:

- **One Billing meter.** Each read or cite sends a meter event. The event's value is the price in cents.
- **One metered price** on that meter, at 1¢ per unit.
- **Signup** through a Checkout Session we create with the API, in subscription mode, with the metered price. This saves the owner's card and starts the subscription in one step.
- **Our gateway** keeps its own live count of spending, which it checks against the caps.
- **Connect** pays the creators.

Credit burn-down is the same setup plus Billing credit grants. That means we could offer both as plans with little extra work. What we need to decide is which one the demo leads with.

### Option A: Credit burn-down (recommended for the demo)

1. **Sign up.** The owner goes through our Checkout Session in subscription mode. It has two lines: the metered price and a one-off "$5 credit pack". The owner pays $5 today.
2. **Grant credits.** When the first invoice is paid (the `invoice.paid` webhook), we create a $5 Billing credit grant for that customer. The grant applies only to metered prices.
3. **Use.** Each read or cite goes on the meter. Our gateway subtracts it from its live copy of the balance.
4. **Top up.** When the live balance drops below a threshold, the agent tells the owner and sends a "Buy $5 credits" Payment Link. The link ends in `?client_reference_id=<owner id>` so we know who paid. When `checkout.session.completed` arrives, we grant another $5.
5. **Bill.** At the end of each period, Stripe invoices the metered usage and takes it from the credits first. Anything over the credits is charged to the saved card.
6. **Pay creators.** The money is already in our Stripe balance, so we can send creators their earnings at any time.

### Option B: Pay as you go (the "monthly bill" plan)

1. **Sign up.** The same Checkout Session, with the metered price only. The card is saved and nothing is charged today.
2. **Use.** The same meter events. The gateway enforces the caps.
3. **Bill.** At the end of the period, Stripe invoices the usage and charges the saved card.
4. **Pay creators.** Once the invoice is paid, we transfer each creator their share. Setting `source_transaction` to the invoice's charge makes the transfer wait for the funds.
5. **Demo.** A test clock skips ahead to the end of the period, so the bill happens live.

### Side by side

| | A: Credit burn-down | B: Pay as you go |
|---|---|---|
| **Owner signs up** | Checkout, subscription mode, plus a $5 credit pack. Pays $5 now. | Checkout, subscription mode. Card saved, $0 now. |
| **During use** | Usage goes on the meter and comes out of the credits on each bill. | Usage goes on the meter. |
| **When money comes in** | Up front. Top-ups go through a Payment Link. | At the end of the period, from the saved card. |
| **Paying creators through Connect** | Any time. We already hold the money. | After each bill is paid. |
| **Risk** | None. Usage is paid in advance. | The card could be declined after the usage has happened. |
| **50¢ card minimum** | Not a problem. Every charge is a $5 pack. | A period's bill can come in under 50¢. |
| **Demo moment** | The agent runs low and the owner pays the Payment Link live. | A test clock jumps ahead and the bill appears. |

## Recommendation

**Lead the demo with credit burn-down (A), and offer pay as you go (B) as the "monthly bill" plan.**

- Both allowed payment methods get a clear job: Checkout signs owners up, and a Payment Link tops them up.
- We hold the money before agents spend it. That means no unpaid usage, and creators can be paid right away.
- The 50¢ minimum never comes up, because every charge is a $5 pack.
- Judges already know this model from prepaid API credits such as OpenAI's and Anthropic's.
- The top-up gives the demo a live moment: the agent runs low and the owner pays on stage.

**If Stripe says credit burn-down counts as a prepaid balance, we switch to B.** The meter, the price and the signup stay the same. We drop the credit pack and the grants, and use a test clock to produce the bill.

## What our gateway has to do

Stripe tallies meters and credits later, not at the moment of each purchase. As far as we understand, credits come off the balance only when Stripe finalises an invoice. So the gateway needs its own ledger that can answer instantly:

- **Caps.** Check every purchase against the owner's per-item and per-period caps before it goes through, and block it if it's over.
- **Live balance (Option A only).** Track opening credits minus spending so far, and send the top-up prompt when the balance runs low. We still need to decide what happens at zero: block (strictly prepaid), or let usage spill over onto the card.
- **Meter events.** Send one for each read or cite. Include an `identifier` (our purchase ID) so a retry can't be counted twice.
- **Creator earnings.** Record what each piece earned in each answer. This feeds the answer receipt and the payouts.

Stripe stays the record of what was billed. Our ledger handles real-time decisions and the receipt.

## Stripe objects to set up

| Object | Setup | Used for |
|---|---|---|
| Billing meter | Event name `agentpay_usage_cents`, aggregation `sum` | Recording each read and cite |
| Product and metered price | "AgentPay usage", USD, `unit_amount: 1`, monthly, `usage_type: metered`, linked to the meter | The rate reads and cites are billed at |
| One-off price | "$5 credit pack", $5.00 | The credit pack at signup (Option A) |
| Payment Link | The credit pack price | Top-ups (Option A) |
| Checkout Session (created through the API) | `mode: subscription`, our `customer`, the line items above | Signup |
| Credit grant | $5, `category: paid`, scope `price_type: metered` | The balance in Option A |
| Connect Express accounts | One per creator | Signing creators up and paying them |
| Transfers | One per creator per settle run, sharing a `transfer_group` | Paying creators |
| Test clock | The demo customer is created on the clock | Skipping ahead to the bill in the demo |

Optionally, use two meters, one for reads and one for cites. The owner's invoice then shows two lines instead of one.

## Webhooks

Grant credits on exactly one event per payment. Otherwise a single payment could grant credits twice.

- **`invoice.paid`**
  - If it's the first invoice and includes the credit pack: grant the credits (Option A).
  - If it's a period invoice: mark the period settled and start the creator transfers (Option B).
- **`checkout.session.completed`**
  - On signup: store the customer ID and subscription ID.
  - On a Payment Link top-up: find the owner by `client_reference_id` and grant the credits.
- **`invoice.payment_failed`**: pause the owner's agent.

## Code sketch (Node)

This is untested. Check it against the current Stripe API docs before use.

```js
import Stripe from 'stripe';
const stripe = new Stripe(process.env.STRIPE_SECRET_KEY);

// One-time setup
const meter = await stripe.billing.meters.create({
  display_name: 'AgentPay usage (cents)',
  event_name: 'agentpay_usage_cents',
  default_aggregation: { formula: 'sum' },
  // Defaults: customer comes from payload.stripe_customer_id, value from payload.value
});

const usage = await stripe.products.create({ name: 'AgentPay usage' });
const meteredPrice = await stripe.prices.create({
  product: usage.id,
  currency: 'usd',
  unit_amount: 1, // 1¢ per unit, so one unit = one cent of reads or cites
  recurring: { interval: 'month', usage_type: 'metered', meter: meter.id },
});

const pack = await stripe.products.create({ name: 'AgentPay credits' });
const packPrice = await stripe.prices.create({
  product: pack.id,
  currency: 'usd',
  unit_amount: 500,
});

const topUpLink = await stripe.paymentLinks.create({
  line_items: [{ price: packPrice.id, quantity: 1 }],
});
// Send the owner: `${topUpLink.url}?client_reference_id=${ownerId}`

// Signup. Option A includes the pack; for Option B, drop the second line.
const session = await stripe.checkout.sessions.create({
  mode: 'subscription',
  customer: customerId,
  line_items: [
    { price: meteredPrice.id }, // no quantity for metered prices
    { price: packPrice.id, quantity: 1 },
  ],
  success_url: 'https://example.com/welcome',
  cancel_url: 'https://example.com/signup',
});

// Each read or cite, after the gateway approves it
await stripe.billing.meterEvents.create({
  event_name: 'agentpay_usage_cents',
  identifier: purchaseId, // stops a retry from counting twice
  payload: { stripe_customer_id: customerId, value: String(priceInCents) },
});

// Option A: when a credit pack is paid
await stripe.billing.creditGrants.create({
  customer: customerId,
  name: 'Credit pack',
  category: 'paid',
  amount: { type: 'monetary', monetary: { currency: 'usd', value: 500 } },
  applicability_config: { scope: { price_type: 'metered' } },
});

// Settle: pay each creator what they earned
await stripe.transfers.create({
  amount: earnedCents,
  currency: 'usd',
  destination: creatorAccountId,
  transfer_group: `settle_${runId}`,
});
```

## Demo script (Option A)

1. **A creator publishes.** The creator signs up through Connect and publishes pieces, each with a preview, a read price and a cite price.
2. **The owner signs up.** The owner goes through Checkout, buys the credit pack, and caps items at 50¢.
3. **The agent answers.** Ask the question. The agent reads 5 previews for free, buys 3 and cites 2. The answer receipt shows what each source earned, and the creator dashboard updates.
4. **A purchase is blocked.** The agent tries a $2 dataset, and the cap blocks it.
5. **The owner tops up.** The balance runs low. The agent posts the "Buy $5 credits" Payment Link, the owner pays it live, and the balance goes back up.
6. **Settle.** Advance the test clock to the end of the period. The Stripe invoice shows the usage paid from credits, and the creator transfers appear in Stripe.

Demo tips:

- **Make the top-up happen quickly.** An answer costs about 26¢, so $5 lasts a long time. Use a $1 pack for the demo, or set a high low-balance threshold, so the top-up happens within a question or two.
- **Pay with test card `4000 0000 0000 0077`.** Funds then land in the available balance straight away, so creator transfers don't fail for lack of funds.
- **Option B: get the bill over 50¢.** We believe Stripe carries smaller amounts forward to the next invoice, but we haven't checked. For the demo, make sure the bill is over 50¢ before you settle.

## Open questions

Ask Stripe or the organisers:

1. **Is Billing credit burn-down allowed?** Stripe said "no prepaid balance". Is credit burn-down allowed anyway, or only pay as you go?
2. **Can we use Connect to pay creators?** If not, we show earnings in our dashboard and explain that payouts would use Connect.
3. **Which country is our Stripe account in?** That sets the currency and the minimum charge, and accounts in India may have restrictions.
4. **Is Metronome required** for the Micro-Transactions track, or is Stripe Billing enough?
5. **Can a Checkout Session in subscription mode use a metered price?** We assume yes, since it's still Checkout.

## Ideas we set aside

| Idea | Why we dropped it |
|---|---|
| Top-ups through ACP Shared Payment Tokens | Only available in the US, Canada and some EU countries, and it works like a wallet. |
| Stripe MPP or x402, charging per request | Needs stablecoin wallets, and wallets are ruled out. |
| Saving a card with Checkout in setup mode, then a separate usage subscription (deck version 12) | It works, but subscription-mode Checkout does both steps at once. This idea is now Option B. |
| "The tab": one Checkout Session per answer or session, with a line per source, plus a Payment Link for each item over the cap | Most tabs come to less than 50¢, and the owner would have to approve each one, which interrupts the agent. Billing already adds the uses up for us. |

## Deck changes once we decide

The deck is at https://claude.ai/artifact/7AXUxc4ce7BtpR9YBtWQwF, currently version 12. If we choose Option A:

- **flow:**
  - The first lane changes from "Owner saves a card" to the owner buying credits.
  - The Billing lane becomes "credits burn down".
  - The Connect lane changes from "Paid from invoices" to "Paid from credits".
- **stripe:**
  - Change "Checkout, setup mode" to "Checkout, subscription mode".
  - Add rows for Payment Links (top-ups) and Billing credit grants.
  - Keep test clocks only if we still show a bill.
- **demo:**
  - Step 2 becomes "Owner buys credits, caps items at 50¢".
  - Add the top-up moment.
- **fit:** change "None: cents add up to one card bill" to "None: cents come out of prepaid credits".
- **sides:** "5% on owner bills" may become "5% on credit packs".
