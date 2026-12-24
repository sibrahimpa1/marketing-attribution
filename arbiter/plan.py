"""Where the next dollar goes. The media mix model gives several hundred plausible sets of response curves;
geo tests reweight them; the planner moves money until the next dollar earns the same everywhere, or
stops earning. The same draws say how sure that is, and what one more test would be worth.

web/plan.js is the same code for the browser; tests/test_parity.py holds them together."""
import math

from .data import PAID

Z90 = 1.645
STEPS = 160
MIN_ESS = 40.0


def orders_at(d, j, spend):
    """Weekly orders channel j brings in at this spend, under one draw [base, ceiling, half-way spend, ...]."""
    return d[1 + 2 * j] * spend / (spend + d[2 + 2 * j]) if spend > 0 else 0.0


def shares(draws, level):
    out = []
    for d in draws:
        got = [orders_at(d, j, level[c]) for j, c in enumerate(PAID)]
        tot = d[0]
        for g in got:
            tot += g
        out.append([g / tot for g in got])
    return out


def weigh(draws, level, tests):
    """Draws that disagree with a geo test count for less. If the test and the model disagree so much that
    only a few draws would be left, the test is applied more softly and the conflict is reported."""
    sh, n = shares(draws, level), len(draws)
    logs = [0.0] * n
    for t in tests:
        if t["channel"] in PAID:
            j, se = PAID.index(t["channel"]), max(t["ci"] / Z90, 0.004)
            for i in range(n):
                logs[i] -= 0.5 * ((sh[i][j] - t["measured"]) / se) ** 2
    soft = 1.0
    while True:
        m = max(logs) * soft
        w = [math.exp(v * soft - m) for v in logs]
        tot = 0.0
        for v in w:
            tot += v
        w = [v / tot for v in w]
        sq = 0.0
        for v in w:
            sq += v * v
        if 1 / sq >= MIN_ESS or soft < 1e-4:
            return {"w": w, "ess": 1 / sq, "conflict": soft < 1.0, "shares": sh}
        soft *= 0.7


def quantile(vals, w, q):
    acc = 0.0
    order = sorted(range(len(vals)), key=lambda i: (vals[i], i))
    for i in order:
        acc += w[i]
        if acc >= q - 1e-12:
            return vals[i]
    return vals[order[-1]]


def mean_orders(draws, w, j, spend):
    s = 0.0
    for d, p in zip(draws, w):
        if p > 0:
            s += p * orders_at(d, j, spend)
    return s


def allocate(draws, w, value, budget, bounds, step=None):
    """Curves only bend down, so giving each next step to the channel that earns most from it is optimal.
    Money that would earn less than it costs is held back."""
    step = step or max(50.0, math.ceil(budget / STEPS / 50.0) * 50.0)
    x = {c: float(bounds[c][0]) for c in PAID}
    left = float(budget)
    for c in PAID:
        left -= x[c]
    now = {c: mean_orders(draws, w, j, x[c]) for j, c in enumerate(PAID)}
    nxt = {c: mean_orders(draws, w, j, x[c] + step) for j, c in enumerate(PAID)}
    while left >= step - 1e-9:
        pick, gain = None, step
        for c in PAID:
            g = (nxt[c] - now[c]) * value
            if x[c] + step <= bounds[c][1] + 1e-9 and g > gain + 1e-9:
                pick, gain = c, g
        if pick is None:
            break
        j = PAID.index(pick)
        x[pick] += step
        left -= step
        now[pick] = nxt[pick]
        nxt[pick] = mean_orders(draws, w, j, x[pick] + step)
    return {"spend": x, "held": max(0.0, left)}


def limits(level, move, locks=()):
    """The range each channel may move in, in steps of $50, rounded towards today so it never passes the limit."""
    return {c: (level[c], level[c]) if c in locks else (min(level[c], math.ceil(level[c] * (1 - move) / 50 - 1e-9) * 50.0), max(level[c], math.floor(level[c] * (1 + move) / 50 + 1e-9) * 50.0)) for c in PAID}


def weekly_profit(d, spend, value):
    s = 0.0
    for j, c in enumerate(PAID):
        s += value * orders_at(d, j, spend[c]) - spend[c]
    return s


def compare(draws, w, value, level, spend):
    """A plan against today, draw by draw: both face the same curves, so shared doubt cancels out."""
    dp, do = [], []
    for d in draws:
        dp.append(weekly_profit(d, spend, value) - weekly_profit(d, level, value))
        o = 0.0
        for j, c in enumerate(PAID):
            o += orders_at(d, j, spend[c]) - orders_at(d, j, level[c])
        do.append(o)
    mp = mo = sure = 0.0
    for p, a, b in zip(w, dp, do):
        mp += p * a
        mo += p * b
        sure += p if a > 0 else 0.0
    rows = []
    for j, c in enumerate(PAID):
        at = []
        for d in draws:
            v, k = d[1 + 2 * j], d[2 + 2 * j]
            at.append((spend[c] + k) ** 2 / (v * k))                           # cost of one more order
        a = mean_orders(draws, w, j, spend[c])
        rows.append({"channel": c, "now": level[c], "plan": spend[c], "orders": a, "was": mean_orders(draws, w, j, level[c]),
                     "next": quantile(at, w, 0.5), "next_low": quantile(at, w, 0.1), "next_high": quantile(at, w, 0.9)})
    return {"profit": mp, "low": quantile(dp, w, 0.1), "high": quantile(dp, w, 0.9), "orders": mo, "sure": sure, "rows": rows}


def worth(draws, w, sh, value, budget, bounds, best):
    """What knowing one channel's true share would be worth a week. Split the draws into five groups by that
    share, plan for each group as if it were the truth, and compare with one plan for all of them."""
    out = {}
    for j, c in enumerate(PAID):
        order = sorted(range(len(draws)), key=lambda i: (sh[i][j], i))
        gain, acc, group, groups = 0.0, 0.0, [], []
        for i in order:
            group.append(i)
            acc += w[i]
            if acc >= 0.2 * (len(groups) + 1) - 1e-12 and len(groups) < 4:
                groups.append(group)
                group = []
        groups.append(group)
        for g in groups:
            tot = 0.0
            for i in g:
                tot += w[i]
            if tot <= 1e-9:
                continue
            ds, ws = [draws[i] for i in g], [w[i] / tot for i in g]
            x = allocate(ds, ws, value, budget, bounds)["spend"]
            a = b = 0.0
            for d, p in zip(ds, ws):
                a += p * weekly_profit(d, x, value)
                b += p * weekly_profit(d, best, value)
            gain += tot * (a - b)
        out[c] = max(0.0, gain)
    return out


def recommend(mm, value, tests, budget=None, move=0.4, locks=(), spend=None):
    """The whole planner in one call. Pass `spend` to price a split of your own instead of the best one."""
    draws, level = mm["draws"], mm["level"]
    if budget is None:
        budget = 0.0
        for c in PAID:
            budget += level[c]
    lim = limits(level, move, locks)
    wt = weigh(draws, level, tests)
    best = allocate(draws, wt["w"], value, budget, lim)
    x = spend or best["spend"]
    out = compare(draws, wt["w"], value, level, x)
    out.update(spend=x, held=best["held"] if not spend else max(0.0, budget - sum(spend[c] for c in PAID)), budget=budget, limits=lim, ess=wt["ess"], conflict=wt["conflict"], best=best["spend"],
               worth=worth(draws, wt["w"], wt["shares"], value, budget, lim, best["spend"]),
               share={c: {"mean": sum(p * s[j] for p, s in zip(wt["w"], wt["shares"])), "low": quantile([s[j] for s in wt["shares"]], wt["w"], 0.1),
                          "high": quantile([s[j] for s in wt["shares"]], wt["w"], 0.9)} for j, c in enumerate(PAID)})
    return out
