"""One regression test per problem found in the security and reliability review."""
import logging
import sqlite3
import threading
import time

import pytest

from arbiter import learn, resolve, worker
from arbiter.pipeline import all_tenants
from arbiter.platform.adapters import NotConfigured, Mock, pick
from arbiter.platform.auth import Tokens, Unauthorized
from arbiter.platform.audit import Audit
from arbiter.platform.jobs import Jobs, redact
from arbiter.platform.store import Conflict, Store
from arbiter.service import Clock, NotFound, Service

logging.disable(logging.CRITICAL)
SECRET = "k" * 32


@pytest.fixture
def svc():
    s = Service(clock=Clock())
    s.nightly()
    s.run_jobs()
    return s


@pytest.fixture
def api(svc):
    pytest.importorskip("fastapi")
    from fastapi.testclient import TestClient
    from arbiter.api import make_app
    tokens = Tokens(SECRET, time.time)
    c = TestClient(make_app(svc, tokens), raise_server_exceptions=False)
    c.svc, c.tokens = svc, tokens
    c.by = lambda uid, **kw: {"Authorization": "Bearer " + tokens.issue(uid, **kw)}
    return c


# ---------------------------------------------------------------- signing in
def test_a_user_header_alone_signs_nobody_in(api):
    assert api.get("/api/tenants", headers={"X-User": "dana"}).status_code == 401
    assert api.get("/api/tenants").status_code == 401
    assert api.get("/api/tenants", headers=api.by("dana")).status_code == 200


def test_tokens_refuse_forgery_expiry_and_weak_secrets():
    now = [1000.0]
    t = Tokens(SECRET, lambda: now[0])
    good = t.issue("lee", ttl=60)
    assert t.verify(good) == "lee"
    body, sig = good.split(".")
    for bad in ("", "x", body, body + ".", body + "." + "0" * 64, Tokens("z" * 32, lambda: 0).issue("dana"), "é.é"):
        with pytest.raises(Unauthorized):
            t.verify(bad)
    now[0] += 61
    with pytest.raises(Unauthorized, match="expired"):
        t.verify(good)
    with pytest.raises(ValueError):
        Tokens("short", time.time)


def test_the_app_will_not_start_without_a_way_to_sign_in(svc, monkeypatch):
    pytest.importorskip("fastapi")
    from arbiter import api as mod
    with pytest.raises(RuntimeError):
        mod.make_app(svc)
    monkeypatch.delenv("ARBITER_AUTH_SECRET", raising=False)
    monkeypatch.delenv("ARBITER_DEV_AUTH", raising=False)
    with pytest.raises(SystemExit):
        mod.default_app()


ROUTES = [("get", "channels"), ("get", "orders/FHUS-1001/trail"), ("get", "proposals"), ("get", "config"), ("get", "configs"), ("get", "jobs"), ("get", "audit"),
          ("post", "learn"), ("post", "proposals/brand-nav/approve"), ("post", "proposals/brand-nav/reject"), ("post", "config/revert"),
          ("get", "cases"), ("get", "cases/C-101"), ("post", "cases"), ("post", "cases/C-101/rule"), ("post", "cases/C-101/withdraw"), ("post", "statements"),
          ("get", "payouts"), ("get", "payouts/2026-10"), ("get", "payouts/2026-10/MAYA20.csv"), ("post", "payouts/2026-10/close"), ("post", "payouts/2026-10/reopen"),
          ("post", "budget"), ("get", "plans"), ("post", "plans"), ("get", "plans/P-1.csv"), ("get", "tests"), ("post", "tests"), ("post", "tests/design"),
          ("get", "tests/GEO-5"), ("post", "tests/GEO-5/drop"), ("post", "tests/GEO-5/close"), ("post", "jobs/1/retry"), ("post", "stores/fh-us/onboard/store")]


@pytest.mark.parametrize("method,path", ROUTES)
def test_every_tenant_route_refuses_strangers(api, method, path):
    body = {"json": {"note": "x", "version": 1, "order": "FHUS-1001", "channel": "meta", "outcome": "keep", "reason": "x", "partner": "MAYA20", "text": "x", "move": 0.4,
                     "spend": {"meta": 1, "google": 1, "reddit": 1}, "budget": 9000, "basis": "x", "states": ["TX"], "accept": True, "digest": "x"}} if method == "post" else {}
    url = "/api/t/fernhollow/" + path
    assert getattr(api, method)(url, **body).status_code == 401
    assert getattr(api, method)(url, headers=api.by("ines"), **body).status_code == 403       # another tenant's owner
    assert getattr(api, method)(url.replace("fernhollow", "nowhere"), headers=api.by("ops"), **body).status_code == 403


def test_only_the_operator_runs_the_worker(api):
    assert api.post("/api/worker/run").status_code == 401
    assert api.post("/api/worker/run", headers=api.by("dana")).status_code == 403
    assert api.post("/api/worker/run", headers=api.by("ops")).status_code == 200


# ---------------------------------------------------------------- what the API gives away
def test_audit_does_not_leak_a_tenant_whose_name_starts_the_same(svc):
    svc.audit.record("x", "secret", "lumen-eu:thing", {"plan": "private"})
    svc.audit.record("x", "secret", "lumen-eu")
    assert not [a for a in svc.audit_for("theo", "lumen") if a["action"] == "secret"]


def test_a_busy_tenant_does_not_push_out_a_quiet_one(svc):
    svc.audit.record("theo", "mine", "lumen")
    mine = {j["id"] for j in svc.jobs_for("theo", "lumen")}
    for i in range(600):
        svc.audit.record("dana", "noise", "fernhollow")
        svc.jobs.enqueue("resolve", {"tenant": "fernhollow", "n": i})
    assert any(a["action"] == "mine" for a in svc.audit_for("theo", "lumen"))
    assert {j["id"] for j in svc.jobs_for("theo", "lumen")} == mine


def test_dead_jobs_show_in_their_own_tenants_audit_only():
    s = Service(clock=Clock())
    s.adapter("lp-us", "klaviyo").fail_next(4, ConnectionError("401"))
    s.nightly()
    for _ in range(5):
        s.run_jobs()
        s.clock.t += 7200
    assert any(a["action"] == "job.dead" for a in s.audit_for("theo", "lumen"))
    assert not any(a["action"] == "job.dead" for a in s.audit_for("ines", "kestrel"))


def test_the_planted_truth_never_leaves_through_the_api(api):
    assert "truth" not in api.get("/api/t/fernhollow/channels", headers=api.by("dana")).text


def test_internal_errors_say_nothing_about_the_inside(api, monkeypatch):
    monkeypatch.setattr(api.svc, "channels", lambda *a: 1 / 0)
    r = api.get("/api/t/fernhollow/channels", headers=api.by("dana"))
    assert r.status_code == 500 and "division" not in r.text and r.json()["ref"]


def test_stored_errors_are_redacted():
    for raw in ("401 for Bearer abc.def.ghi", "bad api_key=sk-live-1234567890", 'token: "shpat_0123456789abcdef"', "key sk-ant-REDACTED rejected"):
        out = redact(raw)
        assert "[redacted]" in out and not any(x in out for x in ("abc.def", "1234567890", "0123456789", "abcdefghijkl")), out
    assert len(redact("x" * 9999)) == 300


# ---------------------------------------------------------------- requests
def test_bad_input_is_a_4xx_not_a_crash(api):
    h = api.by("dana")
    for v in ("abc", 0, -1, None, 99):
        assert api.post("/api/t/fernhollow/config/revert", headers=h, json={"version": v}).status_code in (404, 422), v
    assert api.post("/api/t/fernhollow/proposals/none/approve", headers=h).status_code == 404
    assert api.get("/api/t/fernhollow/orders/none/trail", headers=h).status_code == 404
    bad = [{"name": 5, "domain": "x.com", "currency": "USD"}, {"name": "x", "domain": ["x.com"], "currency": "USD"},
           {"name": "x", "domain": "javascript:alert(1)//.x", "currency": "USD"}, {"name": "x" * 500, "domain": "x.com", "currency": "USD"}]
    for b in bad:
        assert api.post("/api/t/fernhollow/stores/fh-new/onboard/store", headers=h, json=b).status_code == 409, b
    assert api.post("/api/t/fernhollow/stores/Bad%20Id/onboard/store", headers=h, json=bad[0]).status_code == 409


def test_large_bodies_are_refused_with_or_without_a_length(api):
    h = api.by("dana")
    url = "/api/t/fernhollow/stores/fh-new/onboard/store"
    assert api.post(url, headers=h, content=b"x" * 300_000).status_code == 413

    def chunks():
        for _ in range(40):
            yield b"x" * 10_000
    assert api.post(url, headers=h, content=chunks()).status_code == 413


def test_every_response_has_security_headers(api):
    for r in (api.get("/healthz"), api.get("/api/tenants"), api.get("/nope"), api.post("/api/worker/run", content=b"x" * 300_000)):
        assert r.headers["x-content-type-options"] == "nosniff" and "frame-ancestors 'none'" in r.headers["content-security-policy"]


def test_ready_means_the_database_answers(api):
    assert api.get("/readyz").status_code == 200
    api.svc.s.db.close()
    assert api.get("/readyz").status_code == 503 and api.get("/healthz").status_code == 200


# ---------------------------------------------------------------- races and crashes
def test_two_approvals_from_the_same_version_cannot_overwrite_each_other(svc):
    svc.decide("dana", "fernhollow", "brand-nav", True, basis=1)
    with pytest.raises(Conflict, match="v2"):
        svc.decide("sam", "fernhollow", "leak-SAVE15", True, basis=1)
    assert svc.config("fernhollow")["leaked_codes"] == [] and svc.s.get("proposals", "fernhollow:leak-SAVE15")["_status"] == "pending"


def test_parallel_approvals_each_get_their_own_version(svc):
    got, errs = [], []

    def go(pid):
        try:
            got.append(svc.decide("dana", "fernhollow", pid, True)["version"])
        except (Conflict, ValueError) as e:
            errs.append(e)
    ts = [threading.Thread(target=go, args=(p,)) for p in ("brand-nav", "leak-SAVE15", "brand-nav", "flow-defer")]
    [t.start() for t in ts]
    [t.join() for t in ts]
    assert len(got) + len(errs) == 4 and len(set(got)) == len(got) >= 1
    assert sorted(got) == list(range(2, 2 + len(got))) and svc.s.setting("config:fernhollow") == max(got)
    assert svc.audit.verify()["ok"]


def test_an_approval_that_fails_halfway_leaves_nothing_behind(svc, monkeypatch):
    real = svc.audit.record

    def boom(actor, action, *a, **kw):
        if action == "proposal.approve":
            raise sqlite3.OperationalError("disk full")
        return real(actor, action, *a, **kw)
    monkeypatch.setattr(svc.audit, "record", boom)
    with pytest.raises(sqlite3.OperationalError):
        svc.decide("dana", "fernhollow", "brand-nav", True)
    assert svc.config("fernhollow")["version"] == 1 and svc.s.get("configs", "fernhollow:2") is None
    assert svc.s.get("proposals", "fernhollow:brand-nav")["_status"] == "pending"


def test_a_job_whose_worker_died_runs_again():
    c = Clock()
    s = Store(clock=c)
    j = Jobs(s, Audit(s), lease=60)
    ran = []
    j.handler("w")(lambda p, job: ran.append(job["attempts"]))
    jid = j.enqueue("w", {})["id"]
    s.x("UPDATE jobs SET status='running', attempts=1, lease_until=60 WHERE id=?", (jid,))
    assert j.run_due() == []
    c.t = 61
    assert j.run_due()[0]["status"] == "done" and ran == [2]


def test_a_worker_that_lost_its_lease_cannot_write_its_result():
    c = Clock()
    s = Store(clock=c)
    j = Jobs(s, lease=60)

    @j.handler("slow")
    def slow(p, job):
        if job["attempts"] == 1:
            c.t += 120
            assert j.run_due()[0]["status"] == "done"          # another worker takes over
        return {"by": job["attempts"]}
    jid = j.enqueue("slow", {})["id"]
    assert j.run_due()[0]["status"] == "lost"
    assert j.get(jid)["result"] == {"by": 2}


def test_retry_only_touches_dead_jobs(svc):
    jid = svc.jobs_for("dana", "fernhollow")[0]["id"]
    with pytest.raises(ValueError, match="only a dead job"):
        svc.retry("dana", "fernhollow", jid)
    with pytest.raises(NotFound):
        svc.retry("ines", "kestrel", jid)


def test_worker_survives_a_failing_pass_and_stops_when_asked(svc):
    stop, calls = threading.Event(), []

    class Flaky:
        def nightly(self):
            calls.append(1)
            if len(calls) == 1:
                raise sqlite3.OperationalError("database is locked")

        def run_jobs(self, limit):
            stop.set()
            return []
    worker.run(Flaky(), stop, idle=0)
    assert len(calls) == 2


def test_an_older_database_is_upgraded_in_place(tmp_path):
    p = str(tmp_path / "old.db")
    db = sqlite3.connect(p)
    from arbiter.platform.store import SCHEMA
    for sql in SCHEMA[:7]:
        db.execute(sql)
    db.execute("INSERT INTO schema_version VALUES (7)")
    db.execute("INSERT INTO records VALUES ('configs','lumen:1','active','{\"version\": 1}',1,0,0)")
    db.commit()
    db.close()
    s = Store(p, clock=lambda: 0.0)
    assert s.x("SELECT COUNT(lease_until) FROM jobs").fetchone()[0] == 0
    assert s.get("configs", "lumen:1")["version"] == 1
    Store(p, clock=lambda: 0.0)                                 # a second start changes nothing


# ---------------------------------------------------------------- live mode and the model
def test_live_mode_never_falls_back_to_mock_data(monkeypatch):
    m = Mock("shopify", {"pull": {"rows": 120}})
    assert pick("Shopify", ["SHOPIFY_ADMIN_TOKEN"], m) is m
    monkeypatch.setenv("ARBITER_LIVE", "1")
    with pytest.raises(NotConfigured, match="SHOPIFY_ADMIN_TOKEN"):
        pick("Shopify", ["SHOPIFY_ADMIN_TOKEN"], m).call("pull")
    monkeypatch.setenv("SHOPIFY_ADMIN_TOKEN", "x")
    with pytest.raises(NotConfigured, match="no live client"):
        pick("Shopify", ["SHOPIFY_ADMIN_TOKEN"], m).call("pull")


def test_model_drafts_are_untrusted_input():
    t = all_tenants()["fernhollow"]
    codes = {p["code"] for p in t["tenant"]["partners"]}
    cfg = resolve.DEFAULT_CONFIG
    good = {"title": "Lower view weight", "change": [{"op": "set", "path": "view_weight.meta", "value": 0.4}], "rationale": "r", "kind": "x", "drafted_by": "system"}
    ask = lambda out: lambda stats: out  # noqa: E731
    assert [p["drafted_by"] for p in learn.drafted(t, cfg, codes, ask([good]))] == ["claude"]
    for bad in ("text", None, [1], [{}], [dict(good, change=[])], [dict(good, change=[{"op": "set", "path": "precedents", "value": []}])],
                [dict(good, change=[{"op": "set", "path": "identity_threshold", "value": True}])], [dict(good, change=[{"op": "set", "path": ["x"], "value": 1}])],
                [dict(good, change=[{"op": "add", "path": "leaked_codes", "value": {}}])], [dict(good, change=[{"op": "set", "path": "claims_as_evidence", "value": [{}]}])]):
        assert learn.drafted(t, cfg, codes, ask(bad)) == [], bad

    def down(stats):
        raise TimeoutError
    assert learn.drafted(t, cfg, codes, down) == []


def test_the_model_sees_totals_only():
    t = all_tenants()["fernhollow"]
    import json
    sent = json.dumps(learn.aggregates(t, resolve.DEFAULT_CONFIG))
    assert '"em_' not in sent and '"ck_' not in sent and "FHUS" not in sent and "truth" not in sent


# ---------------------------------------------------------------- money
def test_revenue_is_not_summed_across_currencies():
    from arbiter.reconcile import reconcile
    t = all_tenants()["fernhollow"]
    rc = reconcile(t, resolve.run(t["orders"], resolve.DEFAULT_CONFIG))
    us = sum(o["value"] for o in t["orders"] if o["cur"] == "USD")
    uk = sum(o["value"] for o in t["orders"] if o["cur"] == "GBP")
    assert uk > 0 and abs(rc["revenue"] - (us + 1.3 * uk)) < 2
