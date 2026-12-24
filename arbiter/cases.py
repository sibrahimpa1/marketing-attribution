"""Disputes over credit. A partner or a channel owner says an order is theirs; the evidence is laid out;
someone rules. A ruling can settle that one order, or become a precedent for every order in the same
situation. Before a precedent can be used it is replayed over the whole ledger, and the buyers who were
in that situation and answered the survey say who was right."""
import csv
import io
import math
import re

from . import score
from .data import CHANNELS, COMMISSION, SURVEY_OPTIONS
from .resolve import applies, describe, resolve, run

WINDOWS = [1, 3, 7, 14, 30]
MIN_BUYERS = 5
MIN_LINK = 0.5
MAX_LINES = 2000


def top(credit):
    return sorted(credit, key=lambda c: (-credit[c], CHANNELS.index(c)))[0]


def answer(o):
    """The channel the buyer named. "Google search" could be an ad or organic, so it names neither."""
    s = o.get("survey")
    if not s:
        return None
    m = SURVEY_OPTIONS[s["a"]]
    return s.get("ch") if m == "?text" else None if m == "?google" else m


def standing(o, cfg, ch, partner=None):
    """What supports the claimant on this order, strongest first. A platform's own claim is not on the list."""
    out = []
    if o.get("code") and o["code_ch"] == ch and (not partner or o["code"] == partner):
        leaked = o["code"] in cfg["leaked_codes"]
        out.append({"kind": "code", "ok": not leaked, "text": "code " + o["code"] + (" is on coupon sites" if leaked else " used at checkout")})
    if answer(o) == ch:
        out.append({"kind": "survey", "ok": True, "text": "the buyer named this channel"})
    for e in sorted(o["ev"], key=lambda e: (e["age"], e["id"])):
        if e["ch"] == ch and e["k"] == "click" and not e["brand"] and not e["flow"] and (not partner or e.get("partner") == partner):
            ok = e["conf"] >= cfg["identity_threshold"] and e["age"] <= cfg["lookback_days"]
            out.append({"kind": "click", "ok": ok, "conf": e["conf"], "age": e["age"], "text": "click " + format(score.d1(e["age"]), "g") + " days before" + ("" if ok else ", link too weak to count")})
    return out


def commission(usd):
    """Whole cents a partner earns on one order, so the lines of a statement always add up to its total."""
    return math.floor(usd * COMMISSION * 100 + 0.5)


def earner(o, cfg, r=None):
    """The one partner an order's commission belongs to, or None. Two partners in the same channel can both
    have a click; only the one whose evidence decided the order is paid."""
    r = r or resolve(o, cfg)
    ch = next((c for c in ("affiliate", "creator") if r["credit"].get(c, 0) >= 1), None)
    if not ch:
        return None
    if r["rule"] == "code":
        return o["code"]
    if r.get("partner"):
        return r["partner"]
    mine = [e for e in o["ev"] if e["ch"] == ch and e.get("partner") and e["k"] == "click" and not e["brand"] and not e["flow"]
            and e["conf"] >= cfg["identity_threshold"] and e["age"] <= cfg["lookback_days"]]
    return min(mine, key=lambda e: (e["age"], e["id"]))["partner"] if mine else None


def can_rule(o, cfg, ch, partner=None):
    """One order may go to a channel only if something other than the platform's claim points there."""
    s = [x for x in standing(o, cfg, ch, partner) if x["ok"] or (x["kind"] == "click" and x["conf"] >= MIN_LINK)]
    return (True, "") if s else (False, "nothing on this order points to that channel except its own claim")


def candidates(o, cfg, ch, partner=None):
    """Precedents this order could set, narrow to wide: this partner or the whole channel, short window to long."""
    r = resolve(o, dict(cfg, rulings={}))
    if r["rule"] not in ("code", "click", "view", "baseline") or ch in r["credit"] and r["credit"][ch] >= 1:
        return []
    over = {"rule": r["rule"], "ch": top(r["credit"]) if r["rule"] in ("click", "view") else None, "code": o["code"] if r["rule"] == "code" else None}
    out = []
    for who in ([partner, None] if partner else [None]):
        for d in WINDOWS:
            p = {"id": "", "over": over, "ev": {"ch": ch, "partner": who, "days": d}, "credit": ch}
            if applies(p, o, r, cfg):
                out.append(p)
    return out


def replay(t, cfg, p):
    """What the precedent would have done to every past order."""
    after_cfg = dict(cfg, precedents=cfg["precedents"] + [p])
    orders, moved, usd = t["orders"], [], 0.0
    for o, b, a in zip(orders, run(orders, cfg), run(orders, after_cfg)):
        if b["credit"] != a["credit"]:
            moved.append(o["id"])
            usd += o["usd"]
    said = [o for o in orders if answer(o)]
    mask = {o["id"] for o in said}
    new = old = other = 0
    for o, b, a in zip(said, run(said, cfg, mask), run(said, after_cfg, mask)):
        if b["credit"] != a["credit"]:
            if answer(o) == p["credit"]:
                new += 1
            elif answer(o) == top(b["credit"]):
                old += 1
            else:
                other += 1
    before, after = score.backtest(orders, cfg, t["tests"]), score.backtest(orders, after_cfg, t["tests"])
    ok, reasons = verdict(new, old, new + old + other, before, after)
    return {"moved": moved, "usd": score.cents(usd), "commission": score.cents(usd * COMMISSION), "buyers": {"new": new, "old": old, "other": other},
            "before": before, "after": after, "ok": ok, "reasons": reasons}


def verdict(new, old, n, before, after):
    reasons = []
    if n < MIN_BUYERS:
        reasons.append("only " + str(n) + " surveyed buyers were in this situation; it takes " + str(MIN_BUYERS))
    elif new <= old:
        reasons.append("buyers in this situation named today's channel " + str(old) + " times and the claimant " + str(new))
    for b, a in zip(before["geo"], after["geo"]):
        if a["credited"] > a["measured"] + score.CEILING and a["credited"] > b["credited"]:
            reasons.append(a["channel"] + " would get " + str(a["credited"]) + "% of orders; " + a["test"] + " measured " + str(a["measured"]) + "%")
    drop = score.d1(before["agreement"] - after["agreement"])
    if drop > score.MAX_LOSS:
        reasons.append("agreement with the survey holdout falls " + str(drop) + " points")
    return not reasons, reasons


def best(t, cfg, o, ch, partner=None):
    """Every distinct candidate with its replay. The recommended one passes, and moves the most orders the buyers agree with."""
    rows, same = [], set()
    for p in candidates(o, cfg, ch, partner):
        r = replay(t, cfg, p)
        key = (tuple(r["moved"]), tuple(r["buyers"].values()))
        if key not in same:                              # a wider rule that catches nothing more is the same rule
            same.add(key)
            rows.append(dict(p, text=describe(p), replay=r))
    pick, top_score = None, 0
    for i, r in enumerate(rows):
        b = r["replay"]["buyers"]
        if r["replay"]["ok"] and b["new"] - b["old"] > top_score:
            pick, top_score = i, b["new"] - b["old"]
    return rows, pick


def seeds(t, cfg):
    """The open cases of the demo, found in the data: a partner's click that lost to a branded search ad, to a
    reminder email or on a weak device link, and an ad click that lost to a coupon code."""
    out, seen = [], set()
    partners = {p["code"]: p for p in t["tenant"]["partners"]}
    leaky = {c for c, p in partners.items() if p.get("leaks")}

    def add(kind, o, ch, partner, by, note):
        if kind not in seen and o["id"] not in {c["order"] for c in out}:
            seen.add(kind)
            out.append({"id": "C-" + str(101 + len(out)), "order": o["id"], "store": o["store"], "ch": ch, "partner": partner, "by": by, "note": note, "opened": "2026-12-0" + str(1 + len(out) % 6)})
    for o in t["orders"]:
        if answer(o) or o.get("survey"):
            continue
        r = resolve(o, cfg)
        w = top(r["credit"])
        clicks = [e for e in o["ev"] if e["k"] == "click" and not e["brand"] and not e["flow"]]
        mine = [e for e in clicks if e.get("partner") in partners and e["age"] > 0.5]
        if r["rule"] == "click" and mine and mine[-1]["conf"] >= cfg["identity_threshold"] and w != mine[-1]["ch"]:
            e = mine[-1]
            add("partner-" + w, o, e["ch"], e["partner"], partners[e["partner"]]["owner"], "We sent this buyer. Our dashboard shows the click.")
        if r["rule"] in ("click", "view", "baseline") and mine and max(e["conf"] for e in mine) < cfg["identity_threshold"]:
            e = mine[-1]
            add("weak", o, e["ch"], e["partner"], partners[e["partner"]]["owner"], "The buyer opened our link on their phone.")
        ads = [e for e in clicks if e["ch"] in ("meta", "google", "reddit") and e["conf"] >= cfg["identity_threshold"] and 0.3 < e["age"] <= 7]
        if r["rule"] == "code" and o["code"] in leaky and ads:
            add("coupon", o, ads[-1]["ch"], None, "Paid media", "The buyer came from our ad and typed a coupon at checkout.")
        if r["rule"] == "click" and w == "google" and any(e["ch"] in ("meta", "reddit") for e in ads) and any(e["brand"] for e in o["ev"]):
            e = [e for e in ads if e["ch"] in ("meta", "reddit")][-1]
            add("brand", o, e["ch"], None, "Paid media", "They clicked our ad first and only then searched the brand.")
    return out


def statement(t, cfg, partner, text, paid=None):
    """A partner's monthly list of orders, checked line by line. Only lines with evidence and no credit are worth a case."""
    if len(text) > 200_000:
        raise ValueError("the statement is larger than 200 KB")
    p = next((p for p in t["tenant"]["partners"] if p["code"] == partner), None)
    if not p:
        raise ValueError("unknown partner")
    by_id, seen, rows = {o["id"]: o for o in t["orders"]}, set(), []
    for line in re.split(r"\r\n|\r|\n", text):
        oid = first_cell(line)
        if not oid or (not rows and not re.search("[0-9]", oid)):
            continue                                                           # blank lines and a header
        if len(rows) >= MAX_LINES:
            raise ValueError("a statement holds at most " + str(MAX_LINES) + " lines")
        o, st, why = by_id.get(oid), None, ""
        if oid in seen:
            st, why = "duplicate", "listed twice"
        elif o is None:
            st, why = "unknown", "no such order in the ledger"
        else:
            r, a = resolve(o, cfg), answer(o)
            got = earner(o, cfg, r)
            here = [x for x in standing(o, cfg, p["channel"], partner) if x["ok"] and x["kind"] != "survey"]
            if got == partner and paid and oid in paid:
                st, why = "paid", "paid on the " + paid[oid] + " statement"
            elif got == partner:
                st, why = "credited", "already yours"
            elif not here:
                st, why = "unsupported", "no click or code from you on this order"
            elif r["rule"] == "survey" and a and a != p["channel"]:
                st, why = "answered", "the buyer named " + a
            else:
                st, why = "contested", here[0]["text"] + "; credited to " + (got or top(r["credit"]))
        seen.add(oid)
        rows.append({"order": oid[:40], "status": st, "why": why, "usd": o["usd"] if o else 0.0})
    owed = sum(commission(r["usd"]) for r in rows if r["status"] == "credited")
    return {"partner": partner, "rows": rows, "counts": {s: sum(1 for r in rows if r["status"] == s) for s in ("credited", "contested", "answered", "unsupported", "unknown", "duplicate", "paid")},
            "commission": owed / 100}


def first_cell(line):
    """The order number of one line: Excel saves with commas, semicolons or tabs, sometimes behind a byte-order mark."""
    return re.split("[,;\t]", line)[0].strip().strip("\ufeff").strip('"').strip().upper()


def safe_cell(v):
    """A spreadsheet runs a cell that starts with one of these. A leading quote makes it text."""
    s = str(v)
    return "'" + s if s[:1] in ("=", "+", "-", "@", "\t", "\r") and not isinstance(v, (int, float)) else s


def to_csv(header, rows):
    out = io.StringIO()
    w = csv.writer(out, lineterminator="\r\n")
    w.writerow(header)
    for r in rows:
        w.writerow([safe_cell(c) for c in r])
    return out.getvalue()
