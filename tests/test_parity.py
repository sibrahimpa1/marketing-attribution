"""The demo page re-resolves every order in the browser after each approval. Same configs, same answers."""
import hashlib
import json
import shutil
import subprocess
import tempfile
from pathlib import Path

import pytest

from arbiter import cases as cases_mod
from arbiter import geo, learn, payouts, plan, resolve, score, topdown
from arbiter.data import CHANNELS, START, SURVEY_OPTIONS
from arbiter.pipeline import all_tenants
from arbiter.sitebuild import compact_order

HERE = Path(__file__).parent


def cases(T):
    out = []
    for tid, t in T.items():
        cfg = resolve.DEFAULT_CONFIG
        props = learn.learner(t)
        out.append({"tenant": tid, "cfg": cfg})
        for p in props:
            out.append({"tenant": tid, "cfg": cfg, "proposal": p})
            if learn.evaluate(t, cfg, p)["ok"]:
                cfg = learn.apply(cfg, p["change"])
                out.append({"tenant": tid, "cfg": cfg})
        out.append({"tenant": tid, "cfg": dict(resolve.DEFAULT_CONFIG, identity_threshold=0.5, view_weight={"meta": 0.0, "reddit": 0.35})})
        out.append({"tenant": tid, "cfg": dict(cfg, claims_as_evidence=["meta", "google"], survey_trust=False, lookback_days=7)})
        p = {"id": "C-1", "over": {"rule": "click", "ch": "google", "code": None}, "ev": {"ch": "meta", "partner": None, "days": 7}, "credit": "meta"}
        q = {"id": "C-2", "over": {"rule": "code", "ch": None, "code": t["tenant"]["partners"][-1]["code"]}, "ev": {"ch": "reddit", "partner": None, "days": 14}, "credit": "reddit"}
        out.append({"tenant": tid, "cfg": dict(resolve.DEFAULT_CONFIG, precedents=[p, q], rulings={t["orders"][4]["id"]: {"ch": "wom", "case": "C-9"}})})
    return out


@pytest.mark.skipif(not shutil.which("node"), reason="needs Node.js")
def test_browser_engine_matches_python():
    T = all_tenants()
    cs = cases(T)
    data = {"meta": {"survey_options": SURVEY_OPTIONS, "channels": CHANNELS,
                     "guard": {"min_gain": score.MIN_GAIN, "max_loss": score.MAX_LOSS, "min_link_precision": score.MIN_LINK_PRECISION, "ceiling": score.CEILING}},
            "tenants": {tid: {"orders": [compact_order(o) for o in t["orders"]], "tests": t["tests"], "link_audit": t["link_audit"]} for tid, t in T.items()},
            "cases": cs}
    with tempfile.NamedTemporaryFile("w", suffix=".json", delete=False) as f:
        json.dump(data, f)
    js = json.loads(subprocess.run(["node", str(HERE / "parity.js"), f.name], capture_output=True, text=True, check=True).stdout)
    assert len(js) == len(cs) > 20
    for c, j in zip(cs, js):
        t = T[c["tenant"]]
        res = resolve.run(t["orders"], c["cfg"])
        assert [r["credit"] for r in res] == j["credit"]
        assert [r["rule"] for r in res] == j["rule"]
        assert [[s["out"] for s in r["steps"]] for r in res] == j["outs"]
        assert score.truth(t["orders"], res) == j["truth"]
        assert score.backtest(t["orders"], c["cfg"], t["tests"]) == j["backtest"]
        if "proposal" in c:
            e = learn.evaluate(t, c["cfg"], c["proposal"])
            assert {"ok": e["ok"], "n": len(e["reasons"])} == j["guard"], c["proposal"]["id"]


def close(a, b, path=""):
    """Same structure, same text, same numbers up to the last bits of exp()."""
    if isinstance(a, dict):
        assert set(a) == set(b), path
        for k in a:
            close(a[k], b[k], path + "." + str(k))
    elif isinstance(a, (list, tuple)):
        assert len(a) == len(b), path
        for i, (x, y) in enumerate(zip(a, b)):
            close(x, y, path + "[" + str(i) + "]")
    elif isinstance(a, float) or isinstance(b, float):
        assert a == pytest.approx(b, rel=1e-7, abs=1e-7), path
    else:
        assert a == b, path


@pytest.mark.skipif(not shutil.which("node"), reason="needs Node.js")
def test_browser_planner_tests_and_cases_match_python():
    T = all_tenants()
    want, more = [], []

    def add(tid, fn, result, **kw):
        want.append(json.loads(json.dumps(result)))
        more.append(dict(kw, tenant=tid, fn=fn))
    for tid, t in T.items():
        mm, v, g, cfg = topdown.mmm(t), topdown.order_value(t), geo.table(t), resolve.DEFAULT_CONFIG
        for tests, opts in ((t["tests"], {}), ([], {"budget": 12000, "move": 0.25}), (t["tests"], {"locks": ["meta"], "move": 0.6}), (t["tests"], {"spend": {"meta": 5000, "google": 5000, "reddit": 2000}})):
            add(tid, "recommend", plan.recommend(mm, v, tests, **opts), value=v, tests=tests, opts=opts)
        d = geo.design(g, 0.3, 5, 0.2, 7)
        add(tid, "design", d, args=[0.3, 5, 0.2, 7])
        for leaks, drop in ({}, []), ({d["held"][0]: 0.8}, []), ({d["held"][0]: 0.8}, [d["held"][0]]):
            r = geo.readout(g, geo.outcome(g, d["held"], 5, 0.2, leaks), d["held"], 5, 7, leaks, drop)
            add(tid, "readout", r, held=d["held"], weeks=5, effect=0.2, seed=7, leaks=leaks, drop=drop)
        for c in cases_mod.seeds(t, cfg):
            o = next(o for o in t["orders"] if o["id"] == c["order"])
            rows, pick = cases_mod.best(t, cfg, o, c["ch"], c["partner"])
            ok, why = cases_mod.can_rule(o, cfg, c["ch"], c["partner"])
            add(tid, "best", {"can": {"ok": ok, "why": why}, "standing": cases_mod.standing(o, cfg, c["ch"], c["partner"]), "rows": rows, "pick": pick}, cfg=cfg, order=o["id"], ch=c["ch"], partner=c["partner"])
        code = t["tenant"]["partners"][0]["code"]
        text = "order,amount\n" + "\r\n".join(o["id"].lower() + ",1" for o in t["orders"][:300]) + "\n\nNOPE-1\n" + t["orders"][0]["id"]
        add(tid, "statement", cases_mod.statement(t, cfg, code, text), cfg=cfg, partner=code, text=text)
        for p in t["tenant"]["partners"]:
            text = "\ufeff" + "\r".join('"' + o["id"] + '";85,83' for o in t["orders"][300:]) + '\n"FHUS-1\nx\t9'
            for c in (cfg, dict(cfg, leaked_codes=[t["tenant"]["partners"][-1]["code"]], brand_is_navigation=True, email_flow_defers=True)):
                add(tid, "statement", cases_mod.statement(t, c, p["code"], text), cfg=c, partner=p["code"], text=text)
        # three months: closed under the first rules, then new rules, then a ruling that moves a paid order and one held order
        a = t["tenant"]["partners"][0]["code"]
        first = payouts.settle(tid, t, cfg, None, [], "2026-09", [])
        o = next(r["order"] for s in first["statements"] for r in s["lines"])
        other = next(p for p in t["tenant"]["partners"] if p["code"] != next(s["code"] for s in first["statements"] if s["lines"]))
        two = dict(cfg, version=2, leaked_codes=[t["tenant"]["partners"][-1]["code"]], brand_is_navigation=True)
        three = dict(two, version=3, rulings={o: {"ch": other["channel"], "case": "C-1", "partner": other["code"]}})
        cfgs, held = [cfg, two, three], next(x["id"] for x in t["orders"] if x["code"] == a and payouts.month_of(x["t"]) == "2026-10")
        steps = [{"month": "2026-09", "version": 1, "cases": []}, {"month": "2026-10", "version": 3, "cases": [{"id": "C-1", "order": o, "status": "ruled", "version": 3}, {"id": "C-2", "order": held, "status": "open"}]},
                 {"month": "2026-11", "version": 3, "cases": [{"id": "C-1", "order": o, "status": "ruled", "version": 3}, {"id": "C-2", "order": held, "status": "ruled", "version": 3}]}]
        closed, out = [], []
        for s in steps:
            p = payouts.settle(tid, t, cfgs[s["version"] - 1], lambda v: cfgs[v - 1], closed, s["month"], s["cases"])
            closed.append(p)
            out.append(dict(p, rows=[payouts.csv_rows(s["month"], x) for x in p["statements"]], months=payouts.months(t["orders"], "2026-12-01 02:00")))
        assert any(r["cents"] < 0 for s in out[1]["statements"] for r in s["adjustments"]) and out[1]["held"] and payouts.intact(tid, closed) is None
        add(tid, "payouts", out, cfgs=cfgs, steps=steps, start=START)
    texts = ["", "abc", "é€𝄞", "a" * 55, "a" * 56, "a" * 64, "b" * 1000]
    add("lumen", "sha", [hashlib.sha256(x.encode()).hexdigest() for x in texts], texts=texts)
    rows = [["=1+1", 5, "a,b"], ["+x", -3, 'q"q'], ["@s", 1.5, "-2"]]
    add("lumen", "csv", cases_mod.to_csv(["a", "b", "c"], rows), header=["a", "b", "c"], rows=rows)
    data = {"meta": {"survey_options": SURVEY_OPTIONS, "channels": CHANNELS,
                     "guard": {"min_gain": score.MIN_GAIN, "max_loss": score.MAX_LOSS, "min_link_precision": score.MIN_LINK_PRECISION, "ceiling": score.CEILING}},
            "tenants": {tid: {"orders": [compact_order(o) for o in t["orders"]], "tests": t["tests"], "link_audit": t["link_audit"], "tenant": t["tenant"],
                              "mmm": topdown.mmm(t), "geo": geo.table(t)} for tid, t in T.items()}, "cases": [], "more": more}
    with tempfile.NamedTemporaryFile("w", suffix=".json", delete=False) as f:
        json.dump(data, f)
    js = json.loads(subprocess.run(["node", str(HERE / "parity.js"), f.name], capture_output=True, text=True, check=True).stdout)["more"]
    assert len(js) == len(want) > 30
    for m, a, b in zip(more, want, js):
        close(a, b, m["tenant"] + ":" + m["fn"])
