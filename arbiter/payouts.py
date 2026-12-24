"""Partner commission, month by month. Closing a month freezes what each partner is paid, and seals it.

New rules never change a closed month: its orders keep the rules it was closed under. A ruling on one order
does change it, and the difference goes on the next statement as an adjustment. An order in an open case is held
until someone rules. Amounts are whole cents.

web/plan.js is the same code for the browser; tests/test_parity.py holds them together."""
import datetime as dt
import hashlib

from .cases import commission, earner
from .data import START

DAY0 = dt.datetime.strptime(START, "%Y-%m-%d")


def month_of(t):
    return (DAY0 + dt.timedelta(days=t)).strftime("%Y-%m")


def months(orders, now):
    """Months with orders that have ended, oldest first. now: "2026-12-01 02:00"."""
    return sorted(m for m in {month_of(o["t"]) for o in orders} if m < now[:7])


def seal(tid, month, s):
    """A fingerprint of one statement. It covers the partner's previous one, so no past month can be edited quietly."""
    rows = [tid, month, s["code"], s["prev"] or "", str(s["carried"])]
    rows += [r["order"] + ":" + str(r["cents"]) for r in s["lines"]]
    rows += [r["order"] + ":" + r["month"] + ":" + str(r["cents"]) for r in s["adjustments"]]
    return hashlib.sha256("\n".join(rows + [str(s["pay"]), str(s["carry"])]).encode()).hexdigest()


def settle(tid, t, cfg, cfg_at, closed, month, cases):
    """The statements for one month. closed: the months closed before it, oldest first. cfg_at(version): old rules."""
    paid, prev, carry, frozen = {}, {}, {}, {}
    for c in closed:
        frozen[c["month"]] = c["version"]
        for s in c["statements"]:
            prev[s["code"]], carry[s["code"]] = s["seal"], s["carry"]
            for r in s["lines"] + s["adjustments"]:
                got = paid.setdefault(r["order"], {})
                got[s["code"]] = got.get(s["code"], 0) + r["cents"]
    disputed, ruled = {}, {}
    for c in cases:
        if c["status"] == "open":
            disputed.setdefault(c["order"], c["id"])
        elif c.get("version") and c["version"] >= ruled.get(c["order"], (0, ""))[0]:
            ruled[c["order"]] = (c["version"], c["id"])
    lines, adjust, held, cache = {}, {}, [], {}
    for o in t["orders"]:
        m = month_of(o["t"])
        if m > month or (m != month and m not in frozen):
            continue
        by = ruled.get(o["id"])
        v = cfg["version"] if m == month else max(frozen[m], by[0] if by else 0)
        if v not in cache:
            cache[v] = cfg if v == cfg["version"] else cfg_at(v)
        who, had = earner(o, cache[v]), paid.get(o["id"], {})
        if o["id"] in disputed:
            if who and not had.get(who):
                held.append({"order": o["id"], "case": disputed[o["id"]], "partner": who, "cents": commission(o["usd"])})
            continue
        for code in sorted(set(had) | ({who} if who else set())):
            diff = (commission(o["usd"]) if code == who else 0) - had.get(code, 0)
            if diff and m == month:
                lines.setdefault(code, []).append({"order": o["id"], "cents": diff})
            elif diff:
                adjust.setdefault(code, []).append({"order": o["id"], "month": m, "cents": diff, "case": by[1] if by else None})
    out = []
    for p in t["tenant"]["partners"]:
        s = {"code": p["code"], "owner": p["owner"], "lines": lines.get(p["code"], []), "adjustments": adjust.get(p["code"], []), "carried": carry.get(p["code"], 0), "prev": prev.get(p["code"])}
        s["earned"], s["adjusted"] = sum(r["cents"] for r in s["lines"]), sum(r["cents"] for r in s["adjustments"])
        total = s["earned"] + s["adjusted"] + s["carried"]
        s["pay"], s["carry"] = max(0, total), min(0, total)      # a partner who owes money back pays with the next statement
        s["seal"] = seal(tid, month, s)
        out.append(s)
    return {"month": month, "version": cfg["version"], "statements": out, "held": held, "pay": sum(s["pay"] for s in out),
            "digest": hashlib.sha256("\n".join(s["seal"] for s in out).encode()).hexdigest()}


def paid_orders(closed, code):
    """Orders this partner has been paid for: order to the month of the statement."""
    total, when = {}, {}
    for c in closed:
        for s in c["statements"]:
            for r in s["lines"] + s["adjustments"] if s["code"] == code else []:
                total[r["order"]], when[r["order"]] = total.get(r["order"], 0) + r["cents"], c["month"]
    return {o: when[o] for o, cents in total.items() if cents > 0}


def csv_rows(month, s):
    """One partner's statement for a spreadsheet. The amounts add up to the last line."""
    rows = [[r["order"], month, "commission", r["cents"] / 100, ""] for r in s["lines"]]
    rows += [[r["order"], r["month"], "adjustment", r["cents"] / 100, r["case"] or ""] for r in s["adjustments"]]
    if s["carried"]:
        rows.append(["", month, "carried over", s["carried"] / 100, ""])
    if s["carry"]:
        rows.append(["", month, "carried to next month", -s["carry"] / 100, ""])
    return ["order", "month", "type", "usd", "case"], rows + [["", month, "to pay", s["pay"] / 100, s["seal"]]]


def intact(tid, closed):
    """Every seal recomputed, and each partner's chain followed. Returns the first month that doesn't match, or None."""
    prev = {}
    for c in closed:
        for s in c["statements"]:
            total = sum(r["cents"] for r in s["lines"] + s["adjustments"]) + s["carried"]
            if s["prev"] != prev.get(s["code"]) or s["pay"] != max(0, total) or s["carry"] != min(0, total) or seal(tid, c["month"], s) != s["seal"]:
                return c["month"]
            prev[s["code"]] = s["seal"]
    return None
