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
