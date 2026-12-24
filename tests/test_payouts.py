"""Closing a month of partner commission: what is paid stays paid, once, and to the cent."""
import copy
import logging

import pytest

from arbiter import payouts
from arbiter.cases import commission
from arbiter.platform.auth import Forbidden
from arbiter.platform.store import Conflict
from arbiter.service import Clock, Service

logging.disable(logging.CRITICAL)
TID = "fernhollow"


@pytest.fixture
def svc():
    return Service(clock=Clock())


def shut(s, month, tid=TID, who="dana"):
    return s.close_month(who, tid, month, s.payout(who, tid, month)["digest"])


def by_order(s, month, tid=TID):
    p = s.payout("dana" if tid == TID else "ops", tid, month)
    return {r["order"]: (x["code"], r["cents"]) for x in p["statements"] for r in x["lines"]}


def test_months_that_ended_are_offered_and_lines_add_up(svc):
    p = svc.payouts("lee", TID)
    assert [m["month"] for m in p["months"]] == ["2026-09", "2026-10", "2026-11"] and p["broken_at"] is None
    usd = {o["id"]: o["usd"] for o in svc.orders(TID)}
    for m in p["months"]:
        orders = [r["order"] for s in m["statements"] for r in s["lines"]]
        assert orders and len(orders) == len(set(orders))
        for s in m["statements"]:
            assert all(r["cents"] == commission(usd[r["order"]]) for r in s["lines"])
            assert s["pay"] == s["earned"] == sum(r["cents"] for r in s["lines"])
    svc.clock.t = -86400                                 # 30 November: the month is still running
    assert [m["month"] for m in svc.payouts("lee", TID)["months"]] == ["2026-09", "2026-10"]


def test_new_rules_never_change_a_closed_month(svc):
    shut(svc, "2026-09")
    shut(svc, "2026-10")
    before, open_month = svc.payout("dana", TID, "2026-10"), by_order(svc, "2026-11")
    svc.nightly()
    svc.run_jobs()
    svc.decide("dana", TID, "brand-nav", True)
    svc.decide("dana", TID, "leak-SAVE15", True)
    assert svc.payout("dana", TID, "2026-10") == before
    now = svc.payout("dana", TID, "2026-11")
    assert by_order(svc, "2026-11") != open_month                             # the open month follows the new rules
    assert [r for s in now["statements"] for r in s["adjustments"]] == []


def test_a_disputed_order_is_held_then_paid_once_as_an_adjustment(svc):
    month, o, who = next((m, r["order"], s["code"]) for m in ("2026-09", "2026-10") for s in svc.payout("dana", TID, m)["statements"] for r in s["lines"])
    case = svc.open_case("sam", TID, o, "meta")["id"]
    held = svc.payout("dana", TID, month)["held"]
    assert [(h["order"], h["case"], h["partner"]) for h in held if h["order"] == o] == [(o, case, who)] and o not in by_order(svc, month)
    for m in ("2026-09", "2026-10"):
        if m <= month:
            shut(svc, m)
    svc.rule("dana", TID, case, "keep", "The code decided it.", 1)
    nxt = "2026-10" if month == "2026-09" else "2026-11"
    s = next(s for s in svc.payout("dana", TID, nxt)["statements"] if s["code"] == who)
    want = commission(next(x["usd"] for x in svc.orders(TID) if x["id"] == o))
    assert s["adjustments"] == [{"order": o, "month": month, "cents": want, "case": case}]
    shut(svc, nxt)
    if nxt == "2026-10":
        assert all(r["order"] != o for x in svc.payout("dana", TID, "2026-11")["statements"] for r in x["adjustments"])


def find_move(svc):
    """A paid order in an early month that another partner can win by a ruling."""
    from arbiter import cases
    for m in ("2026-09", "2026-10"):
        for o, (who, cents) in by_order(svc, m).items():
            order = svc.order(TID, o)
            for p in svc.data[TID]["tenant"]["partners"]:
                if p["code"] != who and cases.can_rule(order, svc.config(TID), p["channel"], p["code"])[0] and any(e.get("partner") == p["code"] for e in order["ev"]):
                    return m, o, who, p, cents
    raise AssertionError("no such order")


def test_a_ruling_after_closing_moves_the_money_on_the_next_statement(svc):
    month, o, loser, winner, cents = find_move(svc)
    for m in ("2026-09", "2026-10"):
        if m <= month:
            shut(svc, m)
    before = svc.payout("dana", TID, month)
    case = svc.open_case("sam", TID, o, winner["channel"], winner["code"])["id"]
    svc.rule("dana", TID, case, "order", "Their click came first.", 1)
    nxt = "2026-10" if month == "2026-09" else "2026-11"
    adj = {s["code"]: [(r["order"], r["cents"], r["case"]) for r in s["adjustments"]] for s in svc.payout("dana", TID, nxt)["statements"]}
    assert adj[loser] == [(o, -cents, case)] and adj[winner["code"]] == [(o, cents, case)]
    assert svc.payout("dana", TID, month) == before
    shut(svc, nxt)
    svc.withdraw("dana", TID, case)                     # undecided again: nothing moves until someone rules
    if nxt == "2026-10":
        assert all(not s["adjustments"] for s in svc.payout("dana", TID, "2026-11")["statements"])


def test_a_partner_who_owes_money_carries_it_over():
    t = {"tenant": {"partners": [{"code": "A", "owner": "A", "channel": "creator"}, {"code": "B", "owner": "B", "channel": "affiliate"}]},
         "orders": [{"id": "1", "t": 25, "usd": 100.0, "code": "A", "code_ch": "creator", "code_owner": "A", "ev": [], "cl": [], "survey": None},
                    {"id": "2", "t": 40, "usd": 10.0, "code": "A", "code_ch": "creator", "code_owner": "A", "ev": [], "cl": [], "survey": None},
                    {"id": "3", "t": 70, "usd": 200.0, "code": "A", "code_ch": "creator", "code_owner": "A", "ev": [], "cl": [], "survey": None}]}
    from arbiter.resolve import DEFAULT_CONFIG as C
    after = dict(C, version=2, rulings={"1": {"ch": "affiliate", "case": "C-1", "partner": "B"}})
    at = {1: C, 2: after}.get
    ruled = [{"id": "C-1", "order": "1", "status": "ruled", "version": 2}]
    a = payouts.settle("x", t, C, at, [], "2026-09", [])
    b = payouts.settle("x", t, after, at, [a], "2026-10", ruled)
    c = payouts.settle("x", t, after, at, [a, b], "2026-11", ruled)
    assert [[s["pay"] for s in m["statements"]] for m in (a, b, c)] == [[1200, 0], [0, 1200], [1320, 0]]
    assert b["statements"][0]["carry"] == -1080 and c["statements"][0]["carried"] == -1080
    assert payouts.intact("x", [a, b, c]) is None
    header, rows = payouts.csv_rows("2026-10", b["statements"][0])
    assert round(sum(r[3] for r in rows[:-1]), 2) == rows[-1][3] == 0


def test_months_close_in_order_once_and_only_as_seen(svc):
    seen = svc.payout("dana", TID, "2026-09")["digest"]
    with pytest.raises(ValueError, match="close 2026-09 first"):
        shut(svc, "2026-10")
    with pytest.raises(Forbidden):
        shut(svc, "2026-09", who="sam")
    with pytest.raises(KeyError):
        svc.close_month("dana", TID, "2027-01", seen)
    o = next(iter(by_order(svc, "2026-09")))
    svc.open_case("sam", TID, o, "meta")                 # someone disputes an order while the page is open
    with pytest.raises(Conflict):
        svc.close_month("dana", TID, "2026-09", seen)
    shut(svc, "2026-09")
    with pytest.raises(ValueError, match="already closed"):
        svc.close_month("dana", TID, "2026-09", seen)
    shut(svc, "2026-10")
    with pytest.raises(ValueError, match="reopen 2026-10 first"):
        svc.reopen_month("dana", TID, "2026-09")
    svc.reopen_month("dana", TID, "2026-10")
    assert svc.payout("dana", TID, "2026-10")["status"] == "open"
    shut(svc, "2026-10")
    assert svc.audit.verify()["ok"]


def test_missing_partner_data_blocks_the_month_it_belongs_to(svc):
    svc.adapter("fh-uk", "impact").fail_next(4, ConnectionError("403"))
    svc.nightly()
    for _ in range(5):
        svc.run_jobs()
        svc.clock.t += 7200
    shut(svc, "2026-09")
    shut(svc, "2026-10")                                 # the sync of 1 December misses 30 November only
    with pytest.raises(ValueError, match="fh-uk:impact"):
        shut(svc, "2026-11")
    for j in svc.jobs.list("dead"):
        svc.retry("dana", TID, j["id"])
    svc.run_jobs()
    assert shut(svc, "2026-11")["pay"] > 0


def test_a_partner_invoice_for_a_closed_month_is_not_paid_twice(svc):
    text = "\n".join(by_order(svc, "2026-09"))
    due = svc.statement("dana", TID, "MAYA20", text)
    assert due["commission"] > 0 and due["counts"]["paid"] == 0
    shut(svc, "2026-09")
    again = svc.statement("dana", TID, "MAYA20", text)
    assert again["commission"] == 0 and again["counts"]["paid"] == due["counts"]["credited"]


def test_an_edited_statement_breaks_its_seal(svc):
    shut(svc, "2026-09")
    shut(svc, "2026-10")
    good = svc._closed(TID)
    assert payouts.intact(TID, good) is None
    for edit in (lambda s: s["lines"][0].update(cents=1), lambda s: s.update(pay=s["pay"] + 1), lambda s: s["lines"].pop(), lambda s: s.update(prev="0")):
        bad = copy.deepcopy(good)
        edit(next(s for s in bad[0]["statements"] if s["lines"]))
        assert payouts.intact(TID, bad) == "2026-09"
    svc.s.put("payouts", TID + ":2026-09", dict(good[0], statements=[]), "closed")
    assert svc.payouts("dana", TID)["broken_at"] == "2026-10"


def test_payout_routes(svc):
    pytest.importorskip("fastapi")
    from fastapi.testclient import TestClient
    from arbiter.api import make_app
    c, h, u = TestClient(make_app(svc, dev_auth=True)), {"X-User": "dana"}, "/api/t/fernhollow/payouts"
    p = c.get(u + "/2026-09", headers=h).json()
    assert c.post(u + "/2026-09/close", headers=h, json={"digest": "old"}).status_code == 409
    assert c.post(u + "/2026-09/close", headers={"X-User": "lee"}, json={"digest": p["digest"]}).status_code == 403
    assert c.post(u + "/2026-09/close", headers=h, json={"digest": p["digest"]}).json()["pay"] == p["pay"]
    assert c.get(u, headers=h).json()["months"][0]["status"] == "closed"
    r = c.get(u + "/2026-09/MAYA20.csv", headers=h)
    assert r.headers["content-type"].startswith("text/csv") and p["statements"][0]["seal"] in r.text
    assert c.get(u + "/2026-09/NOPE.csv", headers=h).status_code == 404 and c.get(u + "/x", headers=h).status_code == 404
    assert c.post(u + "/2026-09/reopen", headers=h).status_code == 200
