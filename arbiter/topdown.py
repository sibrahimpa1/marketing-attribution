"""Top-down checks that never touch a single order: a small media-mix regression, branded
search lift after creator posts, and the direct/organic baseline. They don't assign credit; they
say whether the bottom-up totals are plausible."""
import math

from .data import DAYS, PAID
from .synth import CREATOR_POSTS, Rand


def solve(a, b):
    """Gaussian elimination for the normal equations (tiny systems only)."""
    n = len(b)
    m = [row[:] + [b[i]] for i, row in enumerate(a)]
    for c in range(n):
        p = max(range(c, n), key=lambda r: abs(m[r][c]))
        m[c], m[p] = m[p], m[c]
        if abs(m[c][c]) < 1e-12:
            return None
        for r in range(n):
            if r != c:
                f = m[r][c] / m[c][c]
                m[r] = [x - f * y for x, y in zip(m[r], m[c])]
    return [m[i][n] / m[i][i] for i in range(n)]


def ols(xs, y, ridge=0.0):
    k = len(xs[0])
    a = [[sum(x[i] * x[j] for x in xs) + (ridge if i == j and i > 0 else 0) for j in range(k)] for i in range(k)]
    b = [sum(x[i] * v for x, v in zip(xs, y)) for i in range(k)]
    return solve(a, b)


def history(t, weeks=78):
    """78 weeks of aggregate spend and orders, as a Shopify + ad-platform export would give.
    Synthetic: orders = base + sum(response x spend) + noise, with responses set from the planted mix."""
    tn = t["tenant"]
    rng = Rand(tn["seed"] * 7 + 1)
    per_week = len(t["orders"]) / 10.0
    level = {c: max(400.0, sum(t["spend"][c]) / 13) for c in PAID}
    resp = {c: tn["mix"][c] * per_week / level[c] for c in PAID}
    base = per_week * (1 - sum(tn["mix"][c] for c in PAID))
    spend, orders, x = {c: [] for c in PAID}, [], {c: 0.0 for c in PAID}
    for w in range(weeks):
        y = base * (1 + 0.04 * rng.normal())
        for c in PAID:
            x[c] = 0.75 * x[c] + 0.3 * rng.normal()          # spend moves around its usual level
            s = round(level[c] * math.exp(x[c]), -1)
            spend[c].append(s)
            y += resp[c] * s
        orders.append(max(0, round(y + 3 * rng.normal())))
    return spend, orders


def mmm(t):
    """Weekly orders on weekly spend (ridge OLS), non-negative by dropping channels that come out below zero."""
    spend, y = history(t)
    weeks = len(y)
    chans = list(PAID)
    beta = None
    while chans:
        xs = [[1.0] + [spend[c][w] / 1000 for c in chans] for w in range(weeks)]
        beta = ols(xs, y, ridge=0.5)
        if beta is None:
            break
        neg = [c for c, b in zip(chans, beta[1:]) if b < 0]
        if not neg:
            break
        chans = [c for c in chans if c not in neg]
    recent = range(weeks - 13, weeks)
    total = sum(y[w] for w in recent)
    out = {"weeks": weeks, "base_share": round(100 * beta[0] * 13 / total, 1), "channels": {},
           "orders": [y[w] for w in range(weeks)], "spend": {c: spend[c] for c in PAID}}
    for c in PAID:
        if c in chans:
            b = beta[1 + chans.index(c)]
            out["channels"][c] = {"per_1k": round(b, 2), "share": round(100 * b * sum(spend[c][w] for w in recent) / 1000 / total, 1)}
        else:
            out["channels"][c] = {"per_1k": 0.0, "share": 0.0, "note": "no reliable signal in the spend history"}
    return out


def brand_lift(t):
    """Branded search clicks per day, in the 3 days after a creator post against all other days."""
    days = [0] * DAYS
    for o in t["orders"]:
        for e in o["ev"]:
            if e["brand"] and e["dev"]:
                d = int(o["t"] - e["age"])
                if 0 <= d < DAYS:
                    days[d] += 1
    after = {d for p in CREATOR_POSTS for d in range(p, p + 3)}
    a = [days[d] for d in range(21, DAYS) if d in after]
    b = [days[d] for d in range(21, DAYS) if d not in after]
    ma, mb = sum(a) / len(a), sum(b) / len(b)
    return {"after_posts": round(ma, 2), "other_days": round(mb, 2), "lift": round(100 * (ma / mb - 1)) if mb else None,
            "series": days[14:], "posts": [p - 14 for p in CREATOR_POSTS]}


def baseline(t, results):
    """Orders with no evidence at all: the floor that exists without any marketing touch."""
    none = sum(1 for r in results if r["rule"] == "baseline")
    return {"orders": none, "share": round(100 * none / len(results), 1)}
