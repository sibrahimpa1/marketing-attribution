"""The resolution hierarchy. Deterministic, in this order, and every step is written down:

  1. code      a unique partner code proves the partner sent the buyer; a leaked code proves nothing
  2. survey    the buyer's own answer beats any click ("Google search" is settled by the click evidence)
  3. claim     a platform's claim, only if a tenant ever approves it (no tenant has: it fails backtest)
  4. click     the last click by click id or UTM on a touch linked to the buyer above the merge threshold;
               branded search and abandoned-checkout emails can be ruled navigation (learned rules)
  5. view      a view-through, at the tenant's view weight; the rest stays with the baseline
  6. baseline  organic and direct

Two things a person decided sit on top: a ruling settles one disputed order, and a precedent settles
every order in the same situation (cases.py finds and tests them). A precedent never overrules what
the buyer answered. In a backtest rulings are left out, since a person may have read the answer.

web/engine.js is the same code for the browser; tests/test_parity.py holds them to identical results."""
import math

from .data import SURVEY_OPTIONS

DEFAULT_CONFIG = {
    "version": 1,
    "lookback_days": 30,
    "identity_threshold": 0.8,
    "leaked_codes": [],
    "survey_trust": True,
    "claims_as_evidence": [],
    "brand_is_navigation": False,
    "email_flow_defers": False,
    "email_flow_window_days": 7,
    "view_window_days": 1,
    "view_weight": {"meta": 1.0, "reddit": 1.0},
    "baseline_split": {},
    "rulings": {},          # order id -> {"ch", "case"}
    "precedents": [],       # [{"id", "over": {"rule", "ch", "code"}, "ev": {"ch", "partner", "days"}, "credit"}]
}

CLAIM_CHANNEL = {"meta": "meta", "google": "google", "reddit": "reddit", "klaviyo": "email", "impact": "affiliate", "creators": "creator"}
RULES = ["code", "survey", "claim", "click", "view", "baseline"]


def r3(x):
    """Half-up rounding, the same as Math.round in web/engine.js."""
    return math.floor(x * 1000 + 0.5) / 1000


def survey_channel(o, usable):
    s = o.get("survey")
    if not s:
        return None, None
    m = SURVEY_OPTIONS.get(s["a"])
    if m == "?google":
        paid = [e for e in usable if e["k"] == "click" and e["ch"] == "google" and not e["brand"]]
        return ("google", "said Google search and clicked a non-brand Google ad") if paid else ("organic", "said Google search, with no non-brand ad click: organic search")
    if m == "?text":
        if s.get("ch"):
            return s["ch"], 'free text "' + s["text"] + '", read as ' + s["ch"]
        return None, None
    return m, 'answered "' + s["a"] + '"'


def resolve(o, cfg, mask_survey=False):
    x = None if mask_survey else cfg["rulings"].get(o["id"])
    if x:
        return {"credit": {x["ch"]: 1.0}, "rule": "ruling", "conf": 0.9,
                "steps": [{"rule": "ruling", "out": "won", "why": "ruled in " + x["case"]}] + [{"rule": r, "out": "not reached", "why": ""} for r in RULES]}
    r = hierarchy(o, cfg, mask_survey)
    for p in cfg["precedents"]:
        if applies(p, o, r, cfg):
            steps = [dict(s, out="overruled") if s["out"] == "won" else s for s in r["steps"]]
            return {"credit": {p["credit"]: 1.0}, "rule": "precedent", "conf": 0.7,
                    "steps": steps + [{"rule": "precedent", "out": "won", "why": p["id"] + ": " + describe(p)}]}
    return r


def applies(p, o, r, cfg):
    """Would the hierarchy decide this order the way the precedent describes, and is its evidence there?"""
    over, ev = p["over"], p["ev"]
    if r["rule"] != over["rule"] or (over["ch"] and over["ch"] not in r["credit"]) or (over.get("code") and o.get("code") != over["code"]):
        return False
    return any(e["k"] == "click" and e["ch"] == ev["ch"] and not e["brand"] and not e["flow"] and (not ev["partner"] or e.get("partner") == ev["partner"])
               and e["age"] <= ev["days"] and e["age"] <= cfg["lookback_days"] and e["conf"] >= cfg["identity_threshold"] for e in o["ev"])


def describe(p):
    over, ev = p["over"], p["ev"]
    lost = {"code": "the code " + str(over.get("code")), "click": "the last click (" + str(over["ch"]) + ")", "view": "a view (" + str(over["ch"]) + ")", "baseline": "the baseline"}[over["rule"]]
    return (ev["partner"] or "any " + ev["ch"]) + " click within " + str(ev["days"]) + (" day" if ev["days"] == 1 else " days") + " beats " + lost


def hierarchy(o, cfg, mask_survey=False):
    steps = []
    usable = [e for e in o["ev"] if e["conf"] >= cfg["identity_threshold"] and e["age"] <= cfg["lookback_days"]]
    dropped = len(o["ev"]) - len(usable)

    def done(rule, credit, why, conf):
        steps.append({"rule": rule, "out": "won", "why": why})
        for r in RULES[RULES.index(rule) + 1:]:
            steps.append({"rule": r, "out": "not reached", "why": ""})
        return {"credit": {k: r3(v) for k, v in credit.items() if v > 0}, "rule": rule, "conf": r3(conf), "steps": steps}

    # 1. code
    code = o.get("code")
    if code and code in cfg["leaked_codes"]:
        steps.append({"rule": "code", "out": "demoted", "why": code + " is on this tenant's leaked-code list: it proves a discount, not a referral"})
    elif code:
        return done("code", {o["code_ch"]: 1.0}, "unique code " + code + " belongs to " + o["code_owner"], 0.97)
    else:
        steps.append({"rule": "code", "out": "absent", "why": "no partner code at checkout"})

    # 2. survey
    s = o.get("survey")
    if s and mask_survey:
        steps.append({"rule": "survey", "out": "held out", "why": "answer hidden for the backtest"})
    elif s and cfg["survey_trust"]:
        ch, why = survey_channel(o, usable)
        if ch:
            return done("survey", {ch: 1.0}, why, 0.8)
        steps.append({"rule": "survey", "out": "unclear", "why": 'answer "' + s["a"] + '" names no channel'})
    else:
        steps.append({"rule": "survey", "out": "absent", "why": "no post-purchase survey answer"})

    # 3. platform claims (only as an approved rule)
    for p in cfg["claims_as_evidence"]:
        if p in o["cl"]:
            return done("claim", {CLAIM_CHANNEL[p]: 1.0}, p + " claims this order", 0.5)
    steps.append({"rule": "claim", "out": "ignored" if o["cl"] else "absent",
                  "why": ("claimed by " + ", ".join(o["cl"]) + "; claims are checked, never used as evidence") if o["cl"] else "no platform claims it"})

    # 4. clicks
    clicks = [e for e in usable if e["k"] == "click"]
    notes = []
    if cfg["brand_is_navigation"]:
        brand = [e for e in clicks if e["brand"]]
        if brand:
            clicks = [e for e in clicks if not e["brand"]]
            notes.append(str(len(brand)) + " branded search click" + ("s" if len(brand) > 1 else "") + " treated as navigation")
    if cfg["email_flow_defers"]:
        flows = [e for e in clicks if e["flow"]]
        if flows:
            earlier = [e for e in clicks if not e["flow"] and e["ch"] != "email" and e["age"] <= cfg["email_flow_window_days"]]
            if earlier:
                clicks = [e for e in clicks if not e["flow"]]
                notes.append("abandoned-checkout email deferred to the click that started the visit")
    if clicks:
        w = sorted(clicks, key=lambda e: (e["age"], e["id"]))[0]
        why = "last click: " + w["src"] + " (" + w["ch"] + ", " + str(round(w["age"] * 24, 1)) + "h before the order, identity " + str(w["conf"]) + ")"
        if notes:
            why += "; " + "; ".join(notes)
        return done("click", {w["ch"]: 1.0}, why, 0.75 * w["conf"])
    steps.append({"rule": "click", "out": "absent", "why": "; ".join(notes) if notes else ("no click linked above the identity threshold" + (" (" + str(dropped) + " touches below it)" if dropped else ""))})

    # 5. views
    views = [e for e in usable if e["k"] == "view" and e["age"] <= cfg["view_window_days"]]
    if views:
        v = sorted(views, key=lambda e: (e["age"], e["id"]))[0]
        wt = cfg["view_weight"].get(v["ch"], 0.0)
        if wt > 0:
            credit = {c: (1.0 - wt) * share for c, share in split(cfg).items()}
            credit[v["ch"]] = credit.get(v["ch"], 0.0) + wt
            return done("view", credit, v["ch"] + " view " + str(round(v["age"] * 24, 1)) + "h before the order, at view weight " + str(wt) + ("; the rest split like unexplained orders" if cfg["baseline_split"] else ""), 0.4)
        steps.append({"rule": "view", "out": "ignored", "why": v["ch"] + " views carry no weight for this tenant"})
    else:
        steps.append({"rule": "view", "out": "absent", "why": "no view in the window"})

    # 6. baseline
    if cfg["baseline_split"]:
        steps.append({"rule": "baseline", "out": "won", "why": "nothing else qualifies: split the way buyers with no other evidence answered the survey"})
        return {"credit": {c: r3(w) for c, w in split(cfg).items() if w > 0}, "rule": "baseline", "conf": 0.35, "steps": steps}
    steps.append({"rule": "baseline", "out": "won", "why": "nothing else qualifies: organic and direct demand"})
    return {"credit": {"organic": 1.0}, "rule": "baseline", "conf": 0.6, "steps": steps}


def split(cfg):
    """Where unexplained demand goes: organic, or the survey-learned split once a tenant approves it."""
    s = cfg["baseline_split"]
    if not s:
        return {"organic": 1.0}
    tot = sum(s.values())
    return {c: s[c] / tot for c in sorted(s)}


def last_click(o):
    """What GA-style last non-direct click says: the checkout cookie only, no stitching, no codes or surveys."""
    mine = [e for e in o["ev"] if e["dev"] and (e["k"] == "click" or (e["k"] == "session" and e["src"] != "direct"))]
    if not mine:
        return "organic"
    return sorted(mine, key=lambda e: (e["age"], e["id"]))[0]["ch"]


def run(orders, cfg, mask=None):
    return [resolve(o, cfg, mask_survey=bool(mask and o["id"] in mask)) for o in orders]
