"""Cases and precedents, the budget planner and geo tests, checked against the planted world."""
import math

import pytest

from arbiter import cases, geo, plan, resolve, topdown
from arbiter.data import ECONOMICS, PAID
from arbiter.pipeline import all_tenants

T = all_tenants()
CFG = resolve.DEFAULT_CONFIG


def find(t, oid):
    return next(o for o in t["orders"] if o["id"] == oid)


# ---------------------------------------------------------------- cases
def test_a_precedent_that_passes_makes_the_ledger_more_accurate():
    from arbiter import score
    for tid, ch in (("fernhollow", "meta"), ("lumen", "meta")):
        t = T[tid]
        done = 0
        for c in cases.seeds(t, CFG):
            rows, pick = cases.best(t, CFG, find(t, c["order"]), c["ch"], c["partner"])
            if pick is None:
                continue
            done += 1
            p = {k: rows[pick][k] for k in ("id", "over", "ev", "credit")}
            after = dict(CFG, precedents=[p])
            assert c["ch"] == ch and score.truth(t["orders"], resolve.run(t["orders"], after))["accuracy"] > score.truth(t["orders"], resolve.run(t["orders"], CFG))["accuracy"]
            assert set(rows[pick]["replay"]["moved"]) == {o["id"] for o in t["orders"] if resolve.resolve(o, CFG)["credit"] != resolve.resolve(o, after)["credit"]}
        assert done, tid


def test_a_precedent_never_overrules_the_buyers_answer():
    t = T["lumen"]
    p = {"id": "C-1", "over": {"rule": "survey", "ch": None, "code": None}, "ev": {"ch": "meta", "partner": None, "days": 30}, "credit": "meta"}
    ruled = [o for o in t["orders"] if resolve.resolve(o, CFG)["rule"] == "survey"]
    for o in ruled:
        assert all(c["over"]["rule"] != "survey" for c in cases.candidates(o, CFG, "meta"))
    assert ruled and p


def test_too_few_buyers_or_the_wrong_answer_blocks_a_precedent():
    bt = {"geo": [], "agreement": 40.0}
    assert cases.verdict(4, 0, 4, bt, bt) == (False, ["only 4 surveyed buyers were in this situation; it takes 5"])
    assert not cases.verdict(3, 3, 6, bt, bt)[0]
    assert not cases.verdict(9, 0, 9, bt, {"geo": [], "agreement": 39.0})[0]
    assert cases.verdict(9, 0, 9, bt, bt) == (True, [])


def test_one_order_needs_more_than_the_platforms_own_claim():
    o = {"id": "X", "code": None, "code_ch": None, "survey": None, "cl": ["meta"], "ev": []}
    assert not cases.can_rule(o, CFG, "meta")[0]
    o["ev"] = [{"id": "e", "k": "click", "ch": "meta", "src": "fbclid", "age": 1.0, "conf": 0.54, "dev": False, "brand": False, "flow": False}]
    assert cases.can_rule(o, CFG, "meta")[0]


def test_rulings_stay_out_of_the_backtest():
    t = T["kestrel"]
    o = next(o for o in t["orders"] if o["ho"] and o["survey"] and o["survey"]["a"] == "Reddit")
    cfg = dict(CFG, rulings={o["id"]: {"ch": "reddit", "case": "C-1"}})
    assert resolve.resolve(o, cfg)["rule"] == "ruling"
    assert resolve.resolve(o, cfg, mask_survey=True) == resolve.resolve(o, CFG, mask_survey=True)


def test_statement_sorts_every_line():
    t = T["fernhollow"]
    mine = next(o for o in t["orders"] if o["code"] == "SKINLAB10")
    lost = next(o for o in t["orders"] if o["id"] == next(c for c in cases.seeds(t, CFG) if c["partner"] == "SKINLAB10")["order"])
    none = next(o for o in t["orders"] if not o["code"] and not o["survey"] and not o["ev"])
    s = cases.statement(t, CFG, "SKINLAB10", "Order,Total\n" + "\n".join([mine["id"], mine["id"], lost["id"], none["id"], "FHUS-9999", '"=HYPERLINK(1)"']))
    assert [r["status"] for r in s["rows"]] == ["credited", "duplicate", "contested", "unsupported", "unknown", "unknown"]
    assert s["commission"] == cases.score.cents(mine["usd"] * cases.COMMISSION)
    with pytest.raises(ValueError):
        cases.statement(t, CFG, "SKINLAB10", "x1\n" * 3000)
    with pytest.raises(ValueError):
        cases.statement(t, CFG, "NOPE", "x")


def test_csv_cells_cannot_become_formulas():
    out = cases.to_csv(["order", "n"], [["=cmd|' /C calc'!A0", -5], ["@SUM(1)", 1], ["-1+1", 2], ["\t=1", 3]])
    assert [line.split(",")[0].strip('"')[0] for line in out.strip().split("\r\n")[1:]] == ["'"] * 4 and ",-5" in out


# ---------------------------------------------------------------- plan
def real_profit(t, spend, value):
    weekly, level = topdown.today(t)
    sat, mix, s = ECONOMICS[t["tenant"]["id"]]["saturation"], t["tenant"]["mix"], 0.0
    for c in PAID:
        s += value * mix[c] * weekly * (1 + sat[c]) * spend[c] / (spend[c] + sat[c] * level[c]) - spend[c]
    return s


@pytest.mark.parametrize("tid", sorted(T))
def test_the_plan_earns_more_on_the_planted_curves(tid):
    t = T[tid]
    v = topdown.order_value(t)
    r = plan.recommend(topdown.mmm(t), v, t["tests"])
    assert real_profit(t, r["spend"], v) > real_profit(t, topdown.today(t)[1], v) + 100
    assert sum(r["spend"].values()) <= r["budget"] + 1e-6 and r["sure"] > 0.8 and r["low"] < r["profit"] < r["high"]
    for c in PAID:
        assert r["limits"][c][0] <= r["spend"][c] <= r["limits"][c][1]


def test_the_split_beats_every_small_move_away_from_it():
    t = T["fernhollow"]
    mm, v = topdown.mmm(t), topdown.order_value(t)
    r = plan.recommend(mm, v, t["tests"], move=0.9)
    for a in PAID:
        for b in PAID:
            if a != b:
                x = dict(r["spend"])
                x[a] += 300
                x[b] -= 300
                assert plan.recommend(mm, v, t["tests"], move=0.9, spend=x)["profit"] <= r["profit"] + 1


def test_a_geo_test_moves_and_narrows_the_estimate():
    t = T["lumen"]
    mm, v = topdown.mmm(t), topdown.order_value(t)
    before = plan.recommend(mm, v, [])["share"]["google"]
    after = plan.recommend(mm, v, [{"channel": "google", "measured": 0.09, "ci": 0.015}])["share"]["google"]
    assert after["high"] - after["low"] < 0.6 * (before["high"] - before["low"])
    assert abs(after["mean"] - 0.09) < abs(before["mean"] - 0.09) + 0.001


def test_a_test_the_model_cannot_explain_is_reported():
    mm = topdown.mmm(T["lumen"])
    assert not plan.weigh(mm["draws"], mm["level"], [])["conflict"]
    w = plan.weigh(mm["draws"], mm["level"], [{"channel": "meta", "measured": 0.6, "ci": 0.01}])
    assert w["conflict"] and w["ess"] >= 20


def test_money_that_would_lose_is_held_back_and_locks_hold():
    t = T["kestrel"]
    mm = topdown.mmm(t)
    r = plan.recommend(mm, 20.0, [], move=0.9)
    assert r["held"] > 0.3 * r["budget"]
    r = plan.recommend(mm, topdown.order_value(t), [], locks=["google"], move=0.9)
    assert r["spend"]["google"] == mm["level"]["google"]


# ---------------------------------------------------------------- geo tests
def test_readout_covers_the_planted_effect_about_nine_times_in_ten():
    t, hit, n = T["fernhollow"], 0, 24
    for k in range(n):
        g = geo.table(dict(t, tenant=dict(t["tenant"], seed=1000 * k + 7)))
        d = geo.design(g, 0.3, 6, 0.2, k)
        r = geo.readout(g, geo.outcome(g, d["held"], 6, 0.2), d["held"], 6, k)
        hit += abs(r["lift"] - 0.2) <= r["ci"]
    assert hit >= 0.75 * n


def test_with_nothing_switched_off_the_test_finds_nothing():
    t, false = T["kestrel"], 0
    for k in range(20):
        g = geo.table(dict(t, tenant=dict(t["tenant"], seed=500 * k + 3)))
        d = geo.design(g, 0.3, 6, 0.2, k)
        false += geo.readout(g, g, d["held"], 6, k)["p"] < 0.05
    assert false <= 4


def test_design_refuses_a_test_that_cannot_see_the_effect():
    g = geo.table(T["lumen"])
    assert not geo.design(g, 0.3, 4, 0.02, 1)["ok"] and geo.design(g, 0.3, 6, 0.2, 1)["ok"]


def test_leaked_ads_void_a_readout_until_the_state_is_dropped():
    g = geo.table(T["kestrel"])
    held = geo.design(g, 0.3, 6, 0.25, 1)["held"]
    leaks = {held[0]: 0.9}
    seen = geo.outcome(g, held, 6, 0.25, leaks)
    bad = geo.readout(g, seen, held, 6, 1, leaks)
    good = geo.readout(g, seen, held, 6, 1, leaks, (held[0],))
    assert not bad["ok"] and bad["leaked"] == [held[0]] and good["ok"] and good["lift"] > bad["lift"]


def test_normal_curve():
    for x in (-3, -1, 0, 0.5, 2):
        assert geo.phi(x) == pytest.approx(0.5 * (1 + math.erf(x / math.sqrt(2))), abs=1e-6)
