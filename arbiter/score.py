"""Scoring. Two kinds, kept apart on purpose:

- backtest(): what a real tenant has. Hide the survey answers of a fixed 30% of respondents, resolve
  without them, and see how often the rules land where the buyer said. Then compare each channel's
  credited share with what the tenant's geo holdouts and lift tests measured. No ground truth needed.
- truth(): only exists because the data is synthetic. It proves the backtest points the right way.

guard() is the code that decides whether a proposed change may be approved."""
import math

from .data import CHANNELS, SURVEY_OPTIONS
from .resolve import last_click, run

MIN_GAIN = 0.5           # points of improvement a change must show on the backtest
MAX_LOSS = 0.5           # points any backtest measure may get worse
MIN_LINK_PRECISION = 0.95
CEILING = 2.5            # points a tested channel may be credited above what its holdout measured


def r1(x):
    """A share as a percentage with one decimal, half-up like Math.round."""
    return math.floor(x * 1000 + 0.5) / 10


def d1(x):
    return math.floor(x * 10 + 0.5) / 10


def cents(x):
    return math.floor(x * 100 + 0.5) / 100


def totals(results):
    t = {c: 0.0 for c in CHANNELS}
    for r in results:
        for c, w in r["credit"].items():
            t[c] += w
    return t


def truth(orders, results):
    n = len(orders)
    acc = sum(r["credit"].get(o["truth"], 0.0) for o, r in zip(orders, results)) / n
    tot = totals(results)
    real = {c: sum(1 for o in orders if o["truth"] == c) for c in CHANNELS}
    return {"accuracy": r1(acc), "misallocated": r1(sum(abs(tot[c] - real[c]) for c in CHANNELS) / (2 * n))}


def last_click_truth(orders):
    picks = [last_click(o) for o in orders]
    n = len(orders)
    real = {c: sum(1 for o in orders if o["truth"] == c) for c in CHANNELS}
    tot = {c: sum(1 for p in picks if p == c) for c in CHANNELS}
    return {"accuracy": r1(sum(1 for o, p in zip(orders, picks) if p == o["truth"]) / n),
            "misallocated": r1(sum(abs(tot[c] - real[c]) for c in CHANNELS) / (2 * n)), "totals": tot}


def holdout(orders):
    return [o for o in orders if o["ho"] and o.get("survey") and not SURVEY_OPTIONS[o["survey"]["a"]].startswith("?")]


def backtest(orders, cfg, tests):
    ho = holdout(orders)
    masked = run(ho, cfg, mask={o["id"] for o in ho})
    agree = sum(r["credit"].get(SURVEY_OPTIONS[o["survey"]["a"]], 0.0) for o, r in zip(ho, masked)) / len(ho)
    full = totals(run(orders, cfg))
    geo = []
    for t in tests:
        share = full[t["channel"]] / len(orders)
        geo.append({"test": t["id"], "channel": t["channel"], "credited": r1(share), "measured": r1(t["measured"]), "ci": r1(t["ci"]),
                    "gap": r1(max(0.0, abs(share - t["measured"]) - t["ci"]))})   # inside the test's interval counts as no gap
    return {"n": len(ho), "agreement": r1(agree), "geo": geo,
            "geo_gap": d1(sum(g["gap"] for g in geo) / len(geo)) if geo else None}


def guard(before, after, cfg_after, kind=None, link_precision=None):
    """Code decides. Returns (ok, reasons). Policy first, then the backtest."""
    reasons, ok = [], True
    if cfg_after["claims_as_evidence"]:
        ok = False
        reasons.append("policy: a platform's own claim is never evidence for its own credit")
    for b, a in zip(before["geo"], after["geo"]):
        if a["credited"] > a["measured"] + CEILING and a["credited"] > b["credited"]:
            ok = False
            reasons.append(a["channel"] + " would get " + str(a["credited"]) + "% of orders; " + a["test"] + " measured " + str(a["measured"]) + "% incremental")
    d_ag = d1(after["agreement"] - before["agreement"])
    d_geo = None if before["geo_gap"] is None else d1(after["geo_gap"] - before["geo_gap"])
    if d_ag < -MAX_LOSS:
        ok = False
        reasons.append("survey holdout agreement falls " + str(-d_ag) + " pts (limit " + str(MAX_LOSS) + ")")
    if d_geo is not None and d_geo > MAX_LOSS:
        ok = False
        reasons.append("gap to the geo/lift tests grows " + str(d_geo) + " pts (limit " + str(MAX_LOSS) + ")")
    gain = d_ag >= MIN_GAIN or (d_geo is not None and d_geo <= -MIN_GAIN)
    if not gain:
        ok = False
        reasons.append("no backtest measure improves by " + str(MIN_GAIN) + " pts or more")
    if kind == "identity" and (link_precision is None or link_precision < MIN_LINK_PRECISION):
        ok = False
        reasons.append("probabilistic links join the same person only " + str(round((link_precision or 0) * 100)) + "% of the time (needs " + str(round(MIN_LINK_PRECISION * 100)) + "%)")
    if ok:
        reasons.append("passes: agreement " + ("+" if d_ag >= 0 else "") + str(d_ag) + " pts" + ("" if d_geo is None else ", geo gap " + ("+" if d_geo > 0 else "") + str(d_geo) + " pts"))
    return ok, reasons
