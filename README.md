# Arbiter: marketing attribution that shows its work

Arbiter is a multi-tenant attribution platform for brands that sell through Meta, Google Ads, Reddit, affiliates, creators, email, organic and word of mouth. Every platform claims the same orders: in the demo the ad platforms, Klaviyo, Impact and the creator tool claim **1.9 orders for every real one**. Arbiter collects every signal it can get, says how far each one can be trusted, joins devices into people with a confidence on every link, and gives each order its credit through a fixed hierarchy that writes down every step. A learner proposes changes to the rules. Code backtests each proposal against holdouts the learner never sees and blocks the ones that fail, and a person approves the rest.

**Live demo: https://sibrahimpa1.github.io/marketing-attribution/**

The demo runs on three made-up brands (Fernhollow Skincare with a US and a UK store, Kestrel Outdoor Co. and Lumen Pet Nutrition): 2,300 orders over 91 days, with the real cause of every order planted in the data so accuracy can be scored. Switch tenants and users at the left. You can:
- compare each channel's real share with what Arbiter credits, what last click credits, and what the platforms claim;
- open any order and read its credit trail: which rule won, which were absent, which were demoted and why;
- see the identity graph behind an order and move the link threshold to watch weak links drop out;
- see every signal with its reliability tier and how much of this tenant's data it covers;
- approve or reject the learner's proposals (with a reason), watch the score move, and revert to an earlier config version;
- as an owner or operator, retry failed sync jobs and onboard a new store step by step.

![Truth vs claims: each channel's real share, Arbiter's credit, last click and the platforms' claims](docs/screenshots/truth.png)

## Does it work?

On the planted ground truth, share of orders credited to the right channel:

| Tenant | Platforms claim | Last click | Arbiter v1 | After approved learning | Channel-share error (last click → Arbiter) |
|---|---|---|---|---|---|
| Fernhollow Skincare | 1.9× orders | 45.2% | 58.9% | 71.7% | 49.1 → 6.1 pts |
| Kestrel Outdoor Co. | 1.9× orders | 56.4% | 63.6% | 74.8% | 32.9 → 6.7 pts |
| Lumen Pet Nutrition | 1.9× orders | 43.9% | 64.4% | 73.9% | 47.7 → 8.2 pts |

`python -m arbiter demo` prints this table and fails if Arbiter does not beat last click for every tenant. CI runs it on every push. The learner never sees the planted truth: it is used only to score.

## Signals and how far each one is trusted

| Tier | Signals |
|---|---|
| 1 Proof | The Shopify order itself; a discount code unique to one partner; deterministic identity links (order email, checkout, logged-in session, Klaviyo `_kx`) |
| 2 Strong | Click IDs (`gclid`, `fbclid`, `rdt_cid`); server-side events (Meta CAPI, Google enhanced conversions, Reddit CAPI); affiliate links; Klaviyo email clicks |
| 3 Directional | UTMs and first-party cookies; the post-purchase "how did you hear about us?" survey and its free-text answers; view-throughs; probabilistic identity links (IP + user agent) |
| 4 Aggregate check | Geo holdouts and lift tests; MMM as a top-down check; branded search lift; the direct and organic baseline |
| 5 Claim | What each ad platform, Klaviyo, Impact and the creator tool report. Shown and reconciled, never used as evidence for its own credit |
| 6 Theoretical | Clean rooms, creator post timing, LLM mentions, SKAdNetwork: listed and labelled as not used |

## The resolution hierarchy

Each order goes through the same rules in the same order, and the first one with evidence wins: **unique code → survey → (platform claim: never) → click → view-through → baseline**. Every rule writes what it saw: absent, won, demoted (a leaked code, a branded-search click that was only navigation, an abandoned-checkout email that only reminded) or not reached. The trail is stored with the order and shown in the page.

The rules read a versioned config per tenant: leaked codes, whether a branded search click counts as a cause, whether flow emails defer to an earlier click, view-through weights, how the baseline is split, the identity link threshold. Changing it is the only thing learning can do.

## Learning: proposals, backtested

1. The learner reads the tenant's data and proposes config changes: "SAVE15 appears on a coupon site, treat it as leaked", "branded search clicks are navigation", new view weights.
2. Code backtests each proposal on a **masked survey holdout** (35% of survey answers, hidden from the learner) and on the tenant's **geo holdouts and lift tests**. It blocks a change that loses more than 0.5 points on either, gains nothing, moves a channel past what its incrementality test allows, uses a platform's own claim as evidence, or relies on identity links that join the same person less than 95% of the time.
3. A person with the right role approves or rejects (a rejection needs a reason). Each approval is a new config version; any version can be restored. Two hand-written sample proposals are blocked in the demo, each for a different reason.

## Run it

```bash
python -m arbiter demo      # accuracy per tenant: last click, Arbiter, each proposal and what code decided
python -m arbiter service   # the multi-tenant service on a fake clock: jobs, retries, roles, onboarding
python -m arbiter site      # rebuild the live demo page
pip install -r requirements.txt && python -m pytest -q
```

Python 3.9+ with the standard library. The tests also use Node.js, to check that the page's engine gives the same answers as Python. No API key is needed. The readings of free-text survey answers and two sample proposals in `arbiter/samples.json` are hand-written; no model produced them. With `ARBITER_LIVE=1` and `ANTHROPIC_API_KEY` the service asks Claude for proposals from tenant totals and treats the answer as untrusted input: malformed or out-of-bounds drafts are dropped, and the same backtest decides. That call is covered by tests with a fake model, not by a real run.

## How it works

| Part | File | What it decides |
|---|---|---|
| Tenants and world | `arbiter/data.py`, `arbiter/synth.py` | Tenants, stores, partners, codes, tests, users; the synthetic orders with a planted cause, the noise around them, and what each platform claims |
| Identity | `arbiter/identity.py` | The identity graph: best-path confidence from an order to each device, and an audit of probabilistic links |
| Resolution | `arbiter/resolve.py` | The hierarchy, the config it reads, and the step-by-step trail |
| Scoring | `arbiter/score.py` | Accuracy against the planted truth, the masked holdout, the geo/lift backtest, the guard |
| Learning | `arbiter/learn.py` | Proposals, their bounds, evaluation, and the Claude client |
| Reconciliation | `arbiter/reconcile.py` | Claimed vs deduplicated per platform: matched, modelled, shared with other platforms, over-count |
| Top-down checks | `arbiter/topdown.py` | MMM, branded search lift, the direct and organic baseline |
| Signals | `arbiter/signals.py` | The catalogue, tiers and coverage per tenant |
| Browser engine | `web/engine.js` | Resolution, scoring and the guard in the page; `tests/test_parity.py` requires the same results as Python |

## The service

A FastAPI service with a SQLite store runs the platform for many tenants: per-tenant roles (owner, analyst, viewer, plus an operator for support), per-tenant connectors and config versions, background jobs with retries, idempotency keys and an error queue, a nine-step onboarding flow for a new store with a check at each step, and a hash-chained audit log that records refused actions too.

```bash
cp .env.example .env                     # then set ARBITER_AUTH_SECRET (openssl rand -hex 32)
docker compose up --build                # API on http://localhost:8015, plus a worker
docker compose exec api python -m arbiter token dana   # a signed 12-hour token for a demo user
```

The demo week: a Reddit sync times out and succeeds on retry; Lumen's Klaviyo key expires, the job dies after four tries and support retries it after the key is replaced; a viewer can't approve; Fernhollow's owner tries to approve the claims proposal and code refuses; Kestrel's owner can't see Fernhollow; a new Kestrel EU store is onboarded, with a Shopify step that fails on a missing scope first.

| Part | File | What it decides |
|---|---|---|
| Service | `arbiter/service.py` | Connectors, onboarding and its checks, nightly sync and learning jobs, approvals through the guard, config versions, retries, roles per tenant |
| API | `arbiter/api.py` | The HTTP endpoints under `/api/t/{tenant}/…`, behind signed, expiring tokens |
| Platform | `arbiter/platform/` | The SQLite store, jobs, roles, the audit chain, adapters with mocks, structured logs |

Every connector (Shopify, the first-party pixel, Meta, Google Ads, Reddit Ads, Klaviyo, Impact, the survey) is an adapter with a mock. There are no live clients here: in live mode a sync fails instead of returning mock rows.

## Design choices

- **A claim is not evidence.** Platform numbers are shown next to the truth and reconciled order by order, but the hierarchy never lets a platform vote for itself, and the guard blocks any change that would.
- **Trust is written down.** Every signal has a tier, every identity link a confidence, every credit a trail. When Arbiter is unsure, the order goes to the baseline instead of to whoever clicked last.
- **Learning can only move the config.** The learner can't touch code or data. Its proposals are bounded, backtested on data it never saw, and approved by a person, and every version can be restored.
- **The truth sits beside the claims.** The home view puts each channel's share, Arbiter's credit, last click and the platforms' claims on one row, because the question a brand asks is "which number do I believe?".

## Screenshots

| | |
|---|---|
| ![An order's credit trail: each rule, what it saw, and why one won](docs/screenshots/trail.png) | ![The identity graph behind an order, with a confidence on every link](docs/screenshots/identity.png) |
| ![Every signal with its tier and coverage](docs/screenshots/signals.png) | ![Learning: proposals, the backtest, and what code blocked](docs/screenshots/learning.png) |
| ![Tenant admin: stores, connectors, jobs, onboarding, members and the audit log](docs/screenshots/admin.png) | |

## License

MIT, see [LICENSE](LICENSE). All people, brands and orders are made up.
