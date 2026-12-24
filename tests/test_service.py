"""The multi-tenant service and its API: roles per tenant, isolation, approvals code can block,
config versions, onboarding, jobs with retries and the audit chain."""
import logging

import pytest

from arbiter.platform.auth import Forbidden
from arbiter.service import Clock, Service, demo_run

logging.disable(logging.CRITICAL)


@pytest.fixture(scope="module")
def svc():
    c = Clock()
    s = Service(clock=c)
    s.nightly()
    s.run_jobs()
    return s


def test_learning_job_files_proposals_per_tenant(svc):
    for tid in ("fernhollow", "kestrel", "lumen"):
        ps = svc.proposals("ops", tid)
        assert {"brand-nav", "meta-claims"} <= {p["id"] for p in ps}


def test_roles_and_tenant_isolation(svc):
    with pytest.raises(Forbidden):
        svc.decide("lee", "fernhollow", "brand-nav", True)          # viewer
    with pytest.raises(Forbidden):
        svc.decide("ops", "fernhollow", "brand-nav", True)          # operator can't approve
    with pytest.raises(Forbidden):
        svc.channels("ines", "fernhollow")                          # another tenant
    with pytest.raises(ValueError, match="taken"):
        svc.onboard("ines", "kestrel", "fh-us", "store", {"name": "x", "domain": "x.com", "currency": "USD"})
    assert any(a["action"] == "access.denied" for a in svc.audit.entries())


def test_approve_versions_config_and_code_can_block(svc):
    r = svc.decide("sam", "fernhollow", "brand-nav", True)
    assert r["version"] == 2 and svc.config("fernhollow")["brand_is_navigation"] is True
    with pytest.raises(ValueError, match="code blocked"):
        svc.decide("dana", "fernhollow", "meta-claims", True)
    with pytest.raises(ValueError, match="say why"):
        svc.decide("dana", "fernhollow", "meta-claims", False, " ")
    assert svc.decide("dana", "fernhollow", "meta-claims", False, "claims are not evidence")["status"] == "rejected"
    with pytest.raises(ValueError):
        svc.decide("dana", "fernhollow", "meta-claims", True)     # no longer pending
    assert svc.revert("dana", "fernhollow", 1)["version"] == 3
    assert svc.config("fernhollow")["brand_is_navigation"] is False
    with pytest.raises(Forbidden):
        svc.revert("sam", "fernhollow", 2)                          # analysts can't revert
    assert svc.audit.verify()["ok"]


def test_trail_hides_nothing_but_the_truth(svc):
    oid = svc.orders("kestrel")[5]["id"]
    tr = svc.trail("ines", "kestrel", oid)
    assert "truth" not in tr["order"] and [s["rule"] for s in tr["result"]["steps"]][0] == "code"


def test_onboarding_runs_its_checks_in_order(svc):
    with pytest.raises(ValueError, match="next step is store"):
        svc.onboard("ines", "kestrel", "ks-ca", "shopify", {})
    svc.onboard("ines", "kestrel", "ks-ca", "store", {"name": "Kestrel CA", "domain": "kestrel.ca", "currency": "CAD"})
    with pytest.raises(ValueError, match="myshopify"):
        svc.onboard("ines", "kestrel", "ks-ca", "shopify", {"shop": "kestrel.ca", "scopes": ["read_orders", "read_discounts"]})
    svc.onboard("ines", "kestrel", "ks-ca", "shopify", {"shop": "kestrel-ca.myshopify.com", "scopes": ["read_orders", "read_discounts"]})
    svc.onboard("ines", "kestrel", "ks-ca", "pixel", {})
    with pytest.raises(ValueError):
        svc.onboard("ines", "kestrel", "ks-ca", "ad_platforms", {"platforms": []})
    svc.onboard("ines", "kestrel", "ks-ca", "ad_platforms", {"platforms": ["meta"]})
    svc.onboard("ines", "kestrel", "ks-ca", "klaviyo", {"skip": True})
    svc.onboard("ines", "kestrel", "ks-ca", "survey", {"provider": "fairing"})
    with pytest.raises(ValueError, match="twice"):
        svc.onboard("ines", "kestrel", "ks-ca", "codes", {"codes": [{"code": "A", "owner": "x", "channel": "creator"}, {"code": "a", "owner": "y", "channel": "creator"}]})
    svc.onboard("ines", "kestrel", "ks-ca", "codes", {"codes": [{"code": "A", "owner": "x", "channel": "creator"}]})
    svc.adapter("ks-ca", "meta").fail_next(1, TimeoutError("meta timeout"))
    svc.onboard("ines", "kestrel", "ks-ca", "backfill", {})
    svc.run_jobs()
    with pytest.raises(ValueError, match="still running"):
        svc.onboard("ines", "kestrel", "ks-ca", "first_report", {})
    svc.clock.t += 3600
    svc.run_jobs()
    assert svc.onboard("ines", "kestrel", "ks-ca", "first_report", {})["next"] is None
    assert svc.s.get("stores", "ks-ca")["_status"] == "live"


def test_demo_run_leaves_one_dead_job_and_an_intact_chain():
    s = demo_run()
    assert s.jobs.counts().get("dead") == 1
    assert s.audit.verify()["ok"]
    assert [l["ok"] for l in s.log[:5]] == [False, False, True, False, False]


def test_api():
    fastapi = pytest.importorskip("fastapi")
    from fastapi.testclient import TestClient
    from arbiter.api import make_app
    s = Service(clock=Clock())
    s.nightly()
    s.run_jobs()
    c = TestClient(make_app(s, dev_auth=True))
    assert c.get("/api/health").json()["audit_chain"] is True
    assert [t["id"] for t in c.get("/api/tenants", headers={"X-User": "ines"}).json()] == ["kestrel"]
    assert c.get("/api/t/fernhollow/channels", headers={"X-User": "ines"}).status_code == 403
    ch = c.get("/api/t/fernhollow/channels", headers={"X-User": "dana"}).json()
    assert ch["reconcile"]["ratio"] > 1.7
    oid = s.orders("fernhollow")[0]["id"]
    assert c.get(f"/api/t/fernhollow/orders/{oid}/trail", headers={"X-User": "lee"}).status_code == 200
    assert c.post("/api/t/fernhollow/proposals/brand-nav/approve", headers={"X-User": "lee"}).status_code == 403
    assert c.post("/api/t/fernhollow/proposals/meta-claims/approve", headers={"X-User": "dana"}).status_code == 409
    assert c.post("/api/t/fernhollow/proposals/brand-nav/approve", headers={"X-User": "dana"}).json()["version"] == 2
    assert len(c.get("/api/t/fernhollow/configs", headers={"X-User": "lee"}).json()) == 2
    ps = c.get("/api/t/fernhollow/proposals", headers={"X-User": "sam"}).json()
    assert any(p["check"] and not p["check"]["ok"] for p in ps if p["status"] == "pending")


# ---------------------------------------------------------------- cases, budget and geo tests
@pytest.fixture
def fresh():
    s = Service(clock=Clock())
    s.nightly()
    s.run_jobs()
    return s


def passing(s, uid, tid):
    for c in s.cases(uid, tid):
        v = s.case(uid, tid, c["id"])
        if v["recommended"] is not None:
            return c["id"], v, v["precedents"][v["recommended"]]
    raise AssertionError("no precedent passes")


def test_a_precedent_changes_the_rules_and_can_be_withdrawn(fresh):
    s = fresh
    cid, v, p = passing(s, "dana", "fernhollow")
    before = s.channels("dana", "fernhollow")["totals"]
    r = s.rule("dana", "fernhollow", cid, "precedent", "coupon typed at checkout", v["version"], {"partner": p["ev"]["partner"], "days": p["ev"]["days"]})
    assert r["version"] == 2 and r["moved"] == len(p["replay"]["moved"])
    assert s.channels("dana", "fernhollow")["totals"] != before
    assert s.trail("dana", "fernhollow", v["case"]["order"])["result"]["rule"] == "precedent"
    assert s.case("dana", "fernhollow", cid)["settled_by_rules"]
    s.withdraw("sam", "fernhollow", cid)
    assert s.channels("dana", "fernhollow")["totals"] == before and s.config("fernhollow")["version"] == 3
    assert s.case("dana", "fernhollow", cid)["case"]["status"] == "open"
    assert s.audit.verify()["ok"]


def test_ruling_is_refused_without_a_role_a_reason_the_current_rules_or_evidence(fresh):
    s = fresh
    cid, v, p = passing(s, "dana", "fernhollow")
    scope = {"partner": p["ev"]["partner"], "days": p["ev"]["days"]}
    with pytest.raises(Forbidden):
        s.rule("lee", "fernhollow", cid, "precedent", "x", 1, scope)
    with pytest.raises(ValueError, match="reason"):
        s.rule("dana", "fernhollow", cid, "order", " ", 1)
    with pytest.raises(ValueError, match="does not fit"):
        s.rule("dana", "fernhollow", cid, "precedent", "x", 1, {"partner": "MAYA20", "days": 2})
    s.decide("dana", "fernhollow", "brand-nav", True)
    with pytest.raises(Exception, match="moved to v2"):
        s.rule("dana", "fernhollow", cid, "precedent", "x", 1, scope)
    weak = next(c["id"] for c in s.cases("dana", "fernhollow") if any(not p["replay"]["ok"] for p in s.case("dana", "fernhollow", c["id"])["precedents"]))
    w = s.case("dana", "fernhollow", weak)["precedents"][0]
    with pytest.raises(ValueError, match="surveyed buyers"):
        s.rule("dana", "fernhollow", weak, "precedent", "x", 2, {"partner": w["ev"]["partner"], "days": w["ev"]["days"]})
    assert s.config("fernhollow")["version"] == 2


def test_a_statement_opens_each_contested_order_once(fresh):
    s = fresh
    text = "\n".join(o["id"] for o in s.orders("fernhollow"))
    first = s.statement("lee", "fernhollow", "SKINLAB10", text, open_cases=True)
    known = {c["order"] for c in s.cases("lee", "fernhollow")}
    assert first["opened"] and {r["order"] for r in first["rows"] if r["status"] == "contested"} <= known
    assert s.statement("lee", "fernhollow", "SKINLAB10", text, open_cases=True)["opened"] == []


def test_missing_data_freezes_what_rests_on_it(fresh):
    s = fresh
    cid, v, p = passing(s, "dana", "fernhollow")
    s.adapter("fh-us", "meta").fail_next(4, ConnectionError("token expired"))
    s.clock.t = 86400
    s.nightly()
    for _ in range(5):
        s.run_jobs()
        s.clock.t += 7200
    assert s.stale("fernhollow") == {"meta": ["fh-us:meta"]} and s.stale("kestrel") == {}
    with pytest.raises(ValueError, match="data is missing for meta"):
        s.rule("dana", "fernhollow", cid, "precedent", "x", 1, {"partner": None, "days": p["ev"]["days"]})
    b = s.budget("dana", "fernhollow")
    with pytest.raises(ValueError, match="data is missing"):
        s.approve_plan("dana", "fernhollow", b["spend"], b["budget"], b["basis"])
    for j in s.jobs.list("dead"):
        s.retry("dana", "fernhollow", j["id"])
    s.run_jobs()
    assert s.stale("fernhollow") == {}
    assert s.approve_plan("dana", "fernhollow", b["spend"], b["budget"], b["basis"])["id"] == "P-1"


def test_an_accepted_geo_test_reaches_the_guard_and_the_plan(fresh):
    s = fresh
    s.adapter("lp-us", "meta")
    b = s.budget("theo", "lumen")
    r = s.read_test("theo", "lumen", "GEO-3")
    assert r["ok"] and r["test"]["status"] == "ready" and "leaks" not in r["test"]
    s.close_test("theo", "lumen", "GEO-3", True)
    after = s.budget("theo", "lumen")
    assert after["basis"] != b["basis"] and after["share"]["meta"]["high"] - after["share"]["meta"]["low"] < b["share"]["meta"]["high"] - b["share"]["meta"]["low"]
    assert [g["test"] for g in s.proposals("theo", "lumen")[0]["check"]["before"]["geo"]] == ["GEO-3"]
    with pytest.raises(Exception, match="evidence changed"):
        s.approve_plan("theo", "lumen", b["spend"], b["budget"], b["basis"])
    with pytest.raises(ValueError, match="already closed"):
        s.close_test("theo", "lumen", "GEO-3", True)


def test_no_peeking_no_overlap_and_no_picking_states(fresh):
    s = fresh
    with pytest.raises(ValueError, match="when the test ends"):
        s.read_test("dana", "fernhollow", "GEO-5")
    with pytest.raises(ValueError, match="still open"):
        s.start_test("dana", "fernhollow", "meta")
    r = s.read_test("ines", "kestrel", "GEO-4")
    assert not r["ok"] and r["leaked"]
    with pytest.raises(ValueError, match="ads kept running"):
        s.close_test("ines", "kestrel", "GEO-4", True)
    clean_state = next(x for x in r["test"]["held"] if x not in r["leaked"])
    with pytest.raises(ValueError, match="only a state"):
        s.drop_states("ines", "kestrel", "GEO-4", [clean_state])
    assert s.drop_states("ines", "kestrel", "GEO-4", r["leaked"])["ok"]
    assert s.close_test("ines", "kestrel", "GEO-4", True)["result"]["measured"] > 0
    with pytest.raises(ValueError, match="chance"):
        s.start_test("theo", "lumen", "reddit", 0.1, 2)
    s.close_test("theo", "lumen", "GEO-3", True)
    xid = s.start_test("theo", "lumen", "google", 0.4, 8)["id"]
    s.clock.t += 8 * 7 * 86400
    assert s.read_test("theo", "lumen", xid)["test"]["status"] == "ready"


def test_plan_limits_are_checked_on_the_server(fresh):
    s = fresh
    b = s.budget("dana", "fernhollow")
    for spend, budget in (({"meta": 1e9, "google": 1, "reddit": 1}, b["budget"]), ({"meta": float("nan"), "google": 1, "reddit": 1}, b["budget"]), (b["spend"], -5), (b["spend"], 100), ({"meta": 1}, b["budget"])):
        with pytest.raises(ValueError):
            s.approve_plan("dana", "fernhollow", spend, budget, b["basis"])
    with pytest.raises(Forbidden):
        s.approve_plan("sam", "fernhollow", b["spend"], b["budget"], b["basis"])
    s.approve_plan("dana", "fernhollow", b["spend"], b["budget"], b["basis"])
    s.approve_plan("dana", "fernhollow", b["spend"], b["budget"], b["basis"])
    assert [p["status"] for p in s.plans("lee", "fernhollow")] == ["replaced", "live"]


def test_decision_routes(fresh):
    pytest.importorskip("fastapi")
    from fastapi.testclient import TestClient
    from arbiter.api import make_app
    c, h = TestClient(make_app(fresh, dev_auth=True)), {"X-User": "dana"}
    u = "/api/t/fernhollow/"
    b = c.post(u + "budget", headers=h, json={}).json()
    assert c.post(u + "plans", headers=h, json={"spend": b["spend"], "budget": b["budget"], "basis": b["basis"]}).status_code == 201
    assert c.get(u + "plans/P-1.csv", headers=h).text.startswith("channel,weekly_spend_now")
    assert c.get(u + "plans/P-9.csv", headers=h).status_code == 404
    assert c.post(u + "tests/design", headers=h, json={"channel": "meta"}).json()["ok"]
    assert c.get(u + "tests/GEO-5", headers=h).status_code == 409 and c.get(u + "tests/GEO-4", headers=h).status_code == 404
    cid = c.get(u + "cases", headers=h).json()[0]["id"]
    v = c.get(u + "cases/" + cid, headers=h).json()
    assert c.post(u + "cases/" + cid + "/rule", headers=h, json={"outcome": "keep", "reason": "no", "version": v["version"]}).status_code == 200
    assert c.post(u + "cases/" + cid + "/withdraw", headers=h).json()["version"] == 1
    assert c.post(u + "cases", headers=h, json={"order": "nope", "channel": "meta"}).status_code == 404
    assert c.post(u + "statements", headers=h, json={"partner": "MAYA20", "text": "FHUS-1001"}).json()["rows"][0]["order"] == "FHUS-1001"
