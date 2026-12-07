"""The resolver, the identity graph, scoring and reconciliation, on the planted synthetic world."""
import copy

from arbiter import identity, learn, resolve, score, synth
from arbiter.pipeline import all_tenants
from arbiter.reconcile import reconcile

T = all_tenants()
CFG = resolve.DEFAULT_CONFIG


def order(**kw):
    base = {"id": "X-1", "code": None, "code_ch": None, "code_owner": None, "survey": None, "cl": [], "ev": []}
    base.update(kw)
    return base


def ev(k="click", ch="meta", src="fbclid", age=1.0, conf=0.99, brand=False, flow=False, id="e1"):
    return {"id": id, "k": k, "ch": ch, "src": src, "age": age, "conf": conf, "dev": True, "brand": brand, "flow": flow}


def test_world_is_deterministic():
    a, b = synth.world(), synth.world()
    assert [o["truth"] for s in a["fernhollow"]["stores"] for o in s.orders] == [o["truth"] for s in b["fernhollow"]["stores"] for o in s.orders]
    assert sum(len(t["orders"]) for t in T.values()) == 2300


def test_code_beats_survey_beats_click_beats_view():
    o = order(code="MAYA20", code_ch="creator", code_owner="Maya", survey={"a": "Reddit"}, ev=[ev(), ev(k="view", id="e2")])
    assert resolve.resolve(o, CFG)["rule"] == "code"
    o["code"] = None
    r = resolve.resolve(o, CFG)
    assert r["rule"] == "survey" and r["credit"] == {"reddit": 1.0}
    o["survey"] = None
    assert resolve.resolve(o, CFG)["credit"] == {"meta": 1.0}
    o["ev"] = [ev(k="view", id="e2", age=0.5)]
    r = resolve.resolve(o, dict(CFG, view_weight={"meta": 0.3, "reddit": 1.0}))
    assert r["rule"] == "view" and r["credit"] == {"meta": 0.3, "organic": 0.7}
    o["ev"] = []
    assert resolve.resolve(o, CFG)["rule"] == "baseline"


def test_every_step_is_written_down():
    r = resolve.resolve(order(ev=[ev()]), CFG)
    assert [s["rule"] for s in r["steps"]] == resolve.RULES
    assert [s["out"] for s in r["steps"]] == ["absent", "absent", "absent", "won", "not reached", "not reached"]
    assert "fbclid" in r["steps"][3]["why"]


def test_leaked_code_falls_through_and_google_answer_is_settled_by_clicks():
    o = order(code="SAVE15", code_ch="affiliate", code_owner="DealDrop", survey={"a": "Google search"}, ev=[ev(ch="google", src="gclid", brand=True)])
    r = resolve.resolve(o, dict(CFG, leaked_codes=["SAVE15"]))
    assert r["steps"][0]["out"] == "demoted" and r["credit"] == {"organic": 1.0}
    o["ev"] = [ev(ch="google", src="gclid")]
    assert resolve.resolve(o, dict(CFG, leaked_codes=["SAVE15"]))["credit"] == {"google": 1.0}


def test_brand_navigation_and_flow_email_rules():
    o = order(ev=[ev(ch="reddit", src="rdt_cid", age=3, id="a"), ev(ch="email", src="klaviyo", flow=True, age=0.5, id="b"), ev(ch="google", src="gclid", brand=True, age=0.1, id="c")])
    assert resolve.resolve(o, CFG)["credit"] == {"google": 1.0}
    assert resolve.resolve(o, dict(CFG, brand_is_navigation=True))["credit"] == {"email": 1.0}
    assert resolve.resolve(o, dict(CFG, brand_is_navigation=True, email_flow_defers=True))["credit"] == {"reddit": 1.0}


def test_identity_threshold_drops_weak_links():
    o = order(ev=[ev(conf=0.54)])
    assert resolve.resolve(o, CFG)["rule"] == "baseline"
    assert resolve.resolve(o, dict(CFG, identity_threshold=0.5))["rule"] == "click"


def test_identity_graph_confidence_is_the_best_path_product():
    g = identity.Graph([{"a": "ord_1", "b": "em_a", "kind": "order email", "conf": 1.0}, {"a": "ck_m", "b": "em_a", "kind": "checkout", "conf": 0.99},
                        {"a": "ck_m", "b": "ck_d", "kind": "IP + user agent (probabilistic)", "conf": 0.55}, {"a": "ck_d", "b": "em_a", "kind": "logged-in session", "conf": 0.98}])
    best, via = g.reach("ord_1")
    assert best["ck_d"] == 0.98 and via["ck_d"][1] == "logged-in session"
    g2 = identity.Graph([e for e in [{"a": "ord_1", "b": "em_a", "kind": "order email", "conf": 1.0}, {"a": "ck_m", "b": "em_a", "kind": "checkout", "conf": 0.99},
                                     {"a": "ck_m", "b": "ck_d", "kind": "IP + user agent (probabilistic)", "conf": 0.55}]])
    assert abs(g2.reach("ord_1")[0]["ck_d"] - 0.5445) < 1e-9


def test_probabilistic_links_fail_the_precision_bar():
    for t in T.values():
        assert t["link_audit"]["checked"] > 50 and t["link_audit"]["precision"] < score.MIN_LINK_PRECISION


def test_arbiter_beats_last_click_and_platforms():
    for t in T.values():
        O = t["orders"]
        lc = score.last_click_truth(O)
        v1 = score.truth(O, resolve.run(O, CFG))
        assert v1["accuracy"] > lc["accuracy"] + 5 and v1["misallocated"] < lc["misallocated"] - 10
        assert len(t["claims"]) / len(O) > 1.7


def test_learning_improves_truth_and_bad_changes_are_blocked():
    for tid, t in T.items():
        cfg, O = CFG, t["orders"]
        start = score.truth(O, resolve.run(O, cfg))
        ok_ids = []
        for p in learn.learner(t):
            e = learn.evaluate(t, cfg, p)
            if p["id"].startswith("claude-"):
                assert not e["ok"], (tid, p["id"])
            if e["ok"]:
                ok_ids.append(p["id"])
                cfg = learn.apply(cfg, p["change"])
        end = score.truth(O, resolve.run(O, cfg))
        assert {"brand-nav", "weights"} <= set(ok_ids)
        assert end["accuracy"] > start["accuracy"] + 7 and end["misallocated"] < start["misallocated"] - 3, tid


def test_claims_policy_blocks_even_a_backtest_win():
    t = T["lumen"]
    p = next(p for p in learn.learner(t) if p["id"] == "claude-claims")
    e = learn.evaluate(t, CFG, p)
    assert not e["ok"] and e["reasons"][0].startswith("policy")


def test_validation_refuses_unknown_and_out_of_bounds_changes():
    import pytest
    for bad in ([{"op": "set", "path": "identity_threshold", "value": 0.1}], [{"op": "set", "path": "secret_mode", "value": True}],
                [{"op": "set", "path": "baseline_split", "value": {"meta": 0.9}}], [{"op": "add", "path": "leaked_codes", "value": "NOPE"}],
                [{"op": "set", "path": "view_weight.google", "value": 0.5}]):
        with pytest.raises(learn.Invalid):
            learn.validate(bad, CFG, {"SAVE15"})


def test_learner_never_reads_the_holdout():
    t = copy.deepcopy(T["fernhollow"])
    before = learn.learner(t)
    for o in t["orders"]:
        if o["ho"] and o["survey"]:
            o["survey"] = {"a": "Reddit"}
    assert [p["change"] for p in learn.learner(t)] == [p["change"] for p in before]


def test_reconciliation_counts_each_order_once():
    t = T["kestrel"]
    rc = reconcile(t, resolve.run(t["orders"], CFG))
    assert rc["claims"] > len(t["orders"]) and rc["claimed_by_two_or_more"] > 200
    meta = next(r for r in rc["rows"] if r["platform"] == "meta")
    assert meta["modelled"] > 0 and meta["overcount"] > 2
    assert abs(sum(sum(r["credit"].values()) for r in resolve.run(t["orders"], CFG)) - len(t["orders"])) < 0.5
