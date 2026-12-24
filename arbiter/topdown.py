"""Top-down checks that never touch a single order: a media mix model, branded search lift after
creator posts, and the direct/organic baseline. They don't assign credit. They say whether the
bottom-up totals are plausible, and the media mix model is where the budget plan starts."""
import itertools
import math

from .data import DAYS, ECONOMICS, PAID, SAMPLE
from .synth import CREATOR_POSTS, Rand


WEEKS = 78
RATIOS = [0.35, 0.7, 1.4, 2.8, 5.6]      # spend that reaches half the ceiling, over today's spend
DRAWS = 600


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


def cholesky(a):
    n = len(a)
    l = [[0.0] * n for _ in range(n)]
    for i in range(n):
        for j in range(i + 1):
            s = a[i][j]
            for k in range(j):
                s -= l[i][k] * l[j][k]
            l[i][j] = math.sqrt(max(s, 1e-18)) if i == j else s / l[j][j]
    return l


def today(t):
    """Weekly orders over all stores, and today's weekly spend per paid channel."""
    tn = t["tenant"]
    weekly = len(t["orders"]) * SAMPLE / 10.0
    cpa = ECONOMICS[tn["id"]]["cpa"]
    return weekly, {c: float(round(tn["mix"][c] * weekly * cpa[c] / 100) * 100) for c in PAID}


def order_value(t):
    """12-month contribution of one order, in USD."""
    e = ECONOMICS[t["tenant"]["id"]]
    return round(sum(o["usd"] for o in t["orders"]) / len(t["orders"]) * e["margin"] * e["repeat"], 2)


def history(t):
    """78 weeks of spend and orders, as a Shopify and ad-platform export would give. Synthetic: each channel
    has a ceiling it approaches as spend grows, planted in data.ECONOMICS and set so that today's spend
    brings in the planted share of orders."""
    tn = t["tenant"]
    rng = Rand(tn["seed"] * 7 + 1)
    weekly, level = today(t)
    sat = ECONOMICS[tn["id"]]["saturation"]
    base = weekly * (1 - sum(tn["mix"][c] for c in PAID))
    spend, orders, x = {c: [] for c in PAID}, [], {c: 0.0 for c in PAID}
    for w in range(WEEKS):
        y = base * (1 + 0.04 * rng.normal())
        for c in PAID:
            x[c] = 0.75 * x[c] + 0.35 * rng.normal()         # spend wanders around its usual level
            s = float(round(level[c] * math.exp(x[c]) / 10) * 10)
            spend[c].append(s)
            y += tn["mix"][c] * weekly * (1 + sat[c]) * s / (s + sat[c] * level[c])
        orders.append(max(0, round(y + 0.02 * weekly * rng.normal())))
    return spend, orders


def posterior(t):
    """What 78 weeks can and can't say about each channel's curve. Every mix of curve shapes is fitted by
    least squares and weighted by how well it explains the weeks; draws from that set keep the doubt that a
    single best fit would hide."""
    spend, y = history(t)
    _, level = today(t)
    combos, best = [], None
    feats = {(c, r): [s / (s + r * level[c]) for s in spend[c]] for c in PAID for r in RATIOS}
    for ratios in itertools.product(RATIOS, repeat=len(PAID)):
        cols = [[1.0] * WEEKS] + [feats[c, r] for c, r in zip(PAID, ratios)]
        k = len(cols)
        a = [[math.fsum(p * q for p, q in zip(cols[i], cols[j])) + (1e-6 if i == j else 0) for j in range(k)] for i in range(k)]
        b = [math.fsum(p * q for p, q in zip(col, y)) for col in cols]
        beta = solve(a, b)
        if beta is None:
            continue
        sse = math.fsum((v - sum(beta[i] * cols[i][w] for i in range(k))) ** 2 for w, v in enumerate(y))
        combos.append((ratios, beta, a, sse))
        best = sse if best is None else min(best, sse)
    var = best / (WEEKS - 7)
    weights = {i: math.exp(-(c[3] - best) / (2 * var)) for i, c in enumerate(combos)}
    rng, draws, tries, inv = Rand(t["tenant"]["seed"] * 13 + 5), [], 0, {}
    while len(draws) < DRAWS and tries < DRAWS * 200:
        tries += 1
        i = rng.weighted(weights)
        ratios, beta, a, _ = combos[i]
        if i not in inv:
            n = len(beta)
            cols = [solve(a, [1.0 if r == c else 0.0 for r in range(n)]) for c in range(n)]
            inv[i] = cholesky([[var * (cols[c][r] + cols[r][c]) / 2 for c in range(n)] for r in range(n)])
        z = [rng.normal() for _ in beta]
        d = [b + sum(inv[i][r][k] * z[k] for k in range(r + 1)) for r, b in enumerate(beta)]
        if min(d) > 0:                                       # an ad never loses orders
            draws.append([round(d[0], 1)] + [v for j, c in enumerate(PAID) for v in (round(d[j + 1], 1), round(ratios[j] * level[c], 1))])
    return {"draws": draws, "weeks": WEEKS, "level": level}


_POST = {}


def mmm(t):
    """The draws as one line per channel: share of orders at today's spend, with an 80% range."""
    tid = t["tenant"]["id"]
    if tid not in _POST:
        _POST[tid] = posterior(t)
    p = _POST[tid]
    out = {"weeks": p["weeks"], "level": p["level"], "draws": p["draws"], "channels": {}}
    share = {c: [] for c in PAID}
    for d in p["draws"]:
        got = {c: d[1 + 2 * j] * p["level"][c] / (p["level"][c] + d[2 + 2 * j]) for j, c in enumerate(PAID)}
        tot = d[0] + sum(got[c] for c in PAID)
        for c in PAID:
            share[c].append(100 * got[c] / tot)
    for c in PAID:
        v = sorted(share[c])
        out["channels"][c] = {"share": round(sum(v) / len(v), 1), "low": round(v[len(v) // 10], 1), "high": round(v[len(v) * 9 // 10], 1)}
    out["base_share"] = round(100 - sum(x["share"] for x in out["channels"].values()), 1)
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
