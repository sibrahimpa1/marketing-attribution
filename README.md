# Arbiter: marketing attribution that shows its work

Every ad platform claims the same orders. Arbiter gives each order to the channel the evidence supports, writes down why, and uses the result to settle disputes and decide where the next dollar goes.

**Live demo: https://sibrahimpa1.github.io/marketing-attribution/**

![Overview: what each platform claims next to what the evidence supports](docs/screenshots/overview.png)

The demo runs in the browser on three made-up brands. The real cause of every order is planted in the data, so accuracy can be measured. Switch brands at the top of the sidebar and people, with their roles, at the bottom.

## What it does

- **Overview.** Claims against evidence per channel, in orders or revenue, with geo test results on the same scale, and how credit moves from the first touch through the last click to where the evidence puts it.
- **Orders.** The path to each order across devices, how surely each device is linked, and which rule decided.
- **Cases.** A partner or a channel owner disputes an order. You can keep the credit, move that one order, or set a precedent. A precedent is first replayed over the whole ledger and is refused if surveyed buyers in the same situation don't back it. Partner statements can be pasted in, straight from a spreadsheet, and are checked line by line.
- **Payouts.** Each month's commission per partner, one partner per order. Closing a month freezes and seals it: new rules never change it, and a later ruling on a paid order shows up as an adjustment on the next statement. Disputed orders are held until someone rules, and an invoice for an order already paid is caught.
- **Rules.** Proposed rule changes are tested against held-back survey answers and geo tests. Code blocks the ones that fail, a person approves the rest, and any version can be restored.
- **Budget.** A weekly split from diminishing-returns curves, with the range of likely profit, the cost of the next order, and what one more test would be worth.
- **Geo tests.** Picks the states to switch off, works out whether the test can see the effect before it starts, keeps the result closed until it ends, and checks it for leaked ads. An accepted result feeds both the budget and the rule checks.

| | |
|---|---|
| ![A partner statement with an adjustment from a ruling](docs/screenshots/payouts.png) | ![An order's path across devices](docs/screenshots/order.png) |
| ![A disputed order with the precedent it would set](docs/screenshots/case.png) | ![The budget split with response curves](docs/screenshots/budget.png) |
| ![A geo test readout where ads kept running in one state](docs/screenshots/geo-test.png) | ![Rule changes with what the checks found](docs/screenshots/rules.png) |

## Does it work?

Share of orders credited to the right channel, on the planted causes:

| Brand | Last click | Arbiter, default rules | After approved changes | Credit in the wrong channel, last click to Arbiter |
|---|---|---|---|---|
| Fernhollow Skincare | 45.2% | 58.9% | 71.7% | 49.1% to 6.1% |
| Kestrel Outdoor Co. | 56.4% | 63.6% | 74.8% | 32.9% to 6.7% |
| Lumen Pet Nutrition | 43.9% | 64.4% | 73.9% | 47.7% to 8.2% |

`python -m arbiter demo` prints this and fails if Arbiter doesn't beat last click for every brand. The rules, the planner and the tests never read the planted causes; they are used only to score.

## Run it

```bash
python -m arbiter demo      # accuracy per brand and what was decided on each proposal
python -m arbiter service   # a week of the service on a fake clock: syncs, retries, roles, onboarding
python -m arbiter site      # rebuild the demo page
pip install -r requirements.txt -r requirements-service.txt && python -m pytest -q
```

Python 3.9 or later; the core uses only the standard library. The tests use Node.js to check that the page gives the same answers as Python.

The API and its worker:

```bash
cp .env.example .env                     # set ARBITER_AUTH_SECRET (openssl rand -hex 32)
docker compose up --build                # http://localhost:8015
docker compose exec api python -m arbiter token dana   # a 12-hour token for a demo user
```

## How credit is decided

The first rule with evidence wins: partner code, the buyer's own answer, last click, ad view, then no evidence. A ruling on one order or a precedent can overrule these, but a precedent never overrules what the buyer said. Platform claims are shown and reconciled, never used as evidence.

| Part | Files |
|---|---|
| Orders, devices and rules | `arbiter/identity.py`, `resolve.py`, `score.py`, `learn.py` |
| Disputes, payouts, budget, geo tests | `arbiter/cases.py`, `payouts.py`, `plan.py`, `geo.py`, `topdown.py` |
| Service, roles, API | `arbiter/service.py`, `decisions.py`, `api.py`, `platform/` |
| Demo page | `web/`, built into `site/index.html`. Font: Manrope (OFL). Icons: Lucide (ISC) |

## Design choices

- **Code decides.** A model may draft rule changes. Its output is treated as untrusted input, bounded, and tested like any other proposal.
- **Decisions are tied to what you saw.** If the rules or the evidence changed while a page was open, the ruling or budget approval is refused.
- **Missing data stops decisions.** When a feed dies, precedents, budgets, tests and the payout month that rest on it are frozen until it syncs again.
- **Paid months are sealed.** Each partner statement carries a SHA-256 fingerprint that covers the partner's previous one, so an edited past month shows. It detects changes; it is not a signature.
- **Tenants are separate.** Every tenant route checks the role in that tenant, refused actions are logged, and the audit log is hash-chained.
- **Uncertainty is shown.** The planner works on many plausible versions of the response curves, and says so when a geo test and the spend history disagree.

## Limits

- All brands, people, orders and test results are synthetic. The order ledger is a 1 in 20 sample; weekly and state totals are complete.
- Connectors are adapters with mocks. There are no live clients for Shopify, Meta, Google, Reddit, Klaviyo or Impact, and live mode fails instead of returning mock rows.
- Approving a split doesn't change ad accounts, and closing a month doesn't pay anyone. Both produce a CSV.
- Commission is one flat rate (12%) on the sampled orders, in US dollars. There are no refunds or per-partner rates.
- The survey readings and two sample proposals in `arbiter/samples.json` are written by hand. The optional Claude call (`ARBITER_LIVE=1`) is tested with a fake model, not by a real run.
- The planner treats channels as independent and the response curves as stable. The synthetic data follows the same curve shape the model assumes, so real accounts will fit less well.
- SQLite and one worker process. A larger deployment needs a server database.
- The demo page keeps changes in memory and doesn't call the API.

## License

MIT, see [LICENSE](LICENSE).
