"""Edge cases found by using the product the way partners, two people at once and Excel do."""
import datetime as dt
import logging

import pytest

from arbiter import cases, plan, resolve, topdown
from arbiter.data import PAID
from arbiter.pipeline import all_tenants
from arbiter.service import Clock, Service

logging.disable(logging.CRITICAL)
T = all_tenants()
CFG = resolve.DEFAULT_CONFIG


@pytest.fixture
def svc():
    return Service(clock=Clock())


# ---------------------------------------------------------------- partner statements
@pytest.mark.parametrize("tid", sorted(T))
def test_one_order_pays_one_partner(tid):
    t, paid = T[tid], {}
    text = "\n".join(o["id"] for o in t["orders"])
    for p in t["tenant"]["partners"]:
        for r in cases.statement(t, CFG, p["code"], text)["rows"]:
            if r["status"] == "credited":
                paid.setdefault(r["order"], []).append(p["code"])
    assert paid and [k for k, v in paid.items() if len(v) > 1] == []


def test_a_partner_with_a_click_can_contest_an_order_another_partner_earned():
    t = T["fernhollow"]
    text = "\n".join(o["id"] for o in t["orders"])
    rows = [r for r in cases.statement(t, CFG, "GLOWDAILY", text)["rows"] if r["status"] == "contested" and "MAYA20" in r["why"]]
    for r in rows:
        o = next(o for o in t["orders"] if o["id"] == r["order"])
        assert cases.earner(o, CFG) == "MAYA20" and any(e.get("partner") == "GLOWDAILY" for e in o["ev"])


def test_statements_exported_from_a_spreadsheet_are_read():
    t = T["fernhollow"]
    mine = [o["id"] for o in t["orders"] if o["code"] == "SKINLAB10"][:3]
    want = ["credited"] * 3
    for text in ("\ufeff" + "\n".join(mine), "\n".join(i + ";85,83" for i in mine), "\n".join(i + "\t85.83" for i in mine), "\r".join('"' + i + '","1,200.00"' for i in mine)):
        assert [r["status"] for r in cases.statement(t, CFG, "SKINLAB10", text)["rows"]] == want, repr(text[:30])


def test_a_stray_quote_spoils_one_line_only():
    t = T["fernhollow"]
    a, b = [o["id"] for o in t["orders"] if o["code"] == "SKINLAB10"][:2]
    assert [r["order"] for r in cases.statement(t, CFG, "SKINLAB10", '"' + a + "\n" + b)["rows"]] == [a, b]
    assert cases.statement(t, CFG, "SKINLAB10", '"1' + "a" * 140_000)["counts"]["unknown"] == 1       # was a crash


def test_sending_a_statement_again_does_not_reopen_what_was_ruled(svc):
    text = "\n".join(o["id"] for o in svc.orders("fernhollow"))
    first = svc.statement("lee", "fernhollow", "SKINLAB10", text, open_cases=True)["opened"]
    svc.rule("dana", "fernhollow", first[0], "keep", "The reminder came first.", 1)
    assert svc.statement("lee", "fernhollow", "SKINLAB10", text, open_cases=True)["opened"] == []


def test_two_partners_can_claim_the_same_order(svc):
    o = next(o for o in svc.orders("fernhollow") if not o["code"])
    a = svc.open_case("lee", "fernhollow", o["id"], "creator", "MAYA20")["id"]
    b = svc.open_case("lee", "fernhollow", o["id"], "creator", "GLOWDAILY")["id"]
    assert a != b
    with pytest.raises(ValueError, match="already"):
        svc.open_case("lee", "fernhollow", o["id"], "creator", "MAYA20")


# ---------------------------------------------------------------- rules
def test_restoring_old_rules_reopens_the_cases_whose_ruling_it_removes(svc):
    c = next(c for c in svc.cases("dana", "fernhollow") if svc.case("dana", "fernhollow", c["id"])["order_ruling"]["ok"])
    svc.rule("dana", "fernhollow", c["id"], "order", "Click was first.", 1)
    svc.revert("dana", "fernhollow", 1)
    assert svc.case("dana", "fernhollow", c["id"])["case"]["status"] == "open"
    svc.revert("dana", "fernhollow", 2)                  # v2 still names the ruling, the case no longer does
    assert svc.config("fernhollow")["rulings"] == {}


# ---------------------------------------------------------------- budget
@pytest.mark.parametrize("move", [0.0, 0.05, 0.2, 0.25, 0.4, 0.6])
def test_a_channel_never_moves_further_than_the_limit(move):
    for t in T.values():
        level = topdown.mmm(t)["level"]
        for c, (lo, hi) in plan.limits(level, move).items():
            assert level[c] * (1 - move) - 1e-6 <= lo <= level[c] <= hi <= level[c] * (1 + move) + 1e-6
    lv = {c: 5500.0 for c in PAID}
    assert plan.limits(lv, 0.4)["meta"] == (3300.0, 7700.0)      # 5500 * 1.4 is 7699.99... in floating point


# ---------------------------------------------------------------- jobs
def test_a_sync_after_an_outage_asks_for_every_missed_day(svc):
    svc.nightly()
    svc.run_jobs()
    meta = svc.adapter("fh-us", "meta")
    meta.fail_next(4, ConnectionError("down"))
    svc.clock.t = 86400
    svc.nightly()
    for _ in range(5):
        svc.run_jobs()
        svc.clock.t += 7200
    svc.clock.t = 2 * 86400
    svc.nightly()
    svc.run_jobs()
    assert meta.calls[-1]["since"] == 2


def test_learning_runs_every_night_not_once_per_rules_version(svc):
    svc.nightly()
    svc.run_jobs()
    svc.clock.t = 86400
    svc.nightly()
    assert sum(1 for j in svc.jobs.list(tenant="lumen") if j["kind"] == "learn") == 2


def test_mapped_partner_codes_are_kept(svc):
    codes = [{"code": " trailjo ", "owner": "Trail Jo", "channel": "creator"}, {"code": "GEARLAB", "owner": "GearLab", "channel": "affiliate"}]
    ob = {"store": "ks-eu"}
    svc._ob_codes("kestrel", "ks-eu", {"codes": codes}, ob)
    assert [c["code"] for c in ob["codes"]] == ["TRAILJO", "GEARLAB"]
    with pytest.raises(ValueError, match="twice"):
        svc._ob_codes("kestrel", "ks-eu", {"codes": codes + [{"code": "Trailjo", "owner": "x", "channel": "creator"}]}, ob)
