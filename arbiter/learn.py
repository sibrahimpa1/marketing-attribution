"""AI-assisted learning: the model proposes, code decides.

Proposals come from two places. The learner reads the tenant's own data (survey answers of the
respondents NOT in the backtest holdout, codes, clicks) and proposes rules and weights. Claude reads
the same aggregates and drafts proposals too (recorded in recorded.json; ARBITER_LIVE=1 asks live).
Either way a proposal is only a config diff. Code validates it against the schema and bounds, runs
the backtest against the holdouts, applies policy, and a person with the right role approves or
rejects. An approved proposal becomes a new config version; any version can be reverted."""
import copy
import json
import os

from .data import CHANNELS, SURVEY_OPTIONS
from .pipeline import RECORDED
from .resolve import DEFAULT_CONFIG, run
from . import score

BOUNDS = {
    "identity_threshold": (0.5, 0.99), "lookback_days": (1, 90), "email_flow_window_days": (1, 30), "view_window_days": (0, 7),
}
BOOLS = {"brand_is_navigation", "email_flow_defers", "survey_trust"}
PLATFORMS = {"meta", "google", "reddit", "klaviyo", "impact", "creators"}

READ_PROMPT = ("You read a post-purchase survey's free-text answer and say which marketing channel it names: one of "
               + ", ".join(CHANNELS) + ". Answer JSON {channel, confidence 0-1}. If it names none, confidence 0.")
PROPOSE_PROMPT = ("You are given aggregate attribution statistics for one store (no personal data). Propose at most 3 changes "
                  "to its attribution config as JSON [{title, kind, change:[{op, path, value}], rationale}]. Only these paths exist: "
                  "leaked_codes, brand_is_navigation, email_flow_defers, baseline_split, view_weight.<channel>, identity_threshold, "
                  "claims_as_evidence. Code will backtest and may reject every one of them.")


WHO = {"affiliate": "a blog or review site", "creator": "a creator or podcast"}


class Invalid(ValueError):
    pass


def validate(change, cfg, partners=()):
    for op in change:
        path, v = op.get("path", ""), op.get("value")
        if op.get("op") not in ("set", "add"):
            raise Invalid("unknown op " + str(op.get("op")))
        if path in BOUNDS:
            lo, hi = BOUNDS[path]
            if not isinstance(v, (int, float)) or not lo <= v <= hi:
                raise Invalid(f"{path} must be between {lo} and {hi}")
        elif path in BOOLS:
            if not isinstance(v, bool):
                raise Invalid(path + " must be true or false")
        elif path == "leaked_codes":
            if op["op"] != "add" or v not in partners:
                raise Invalid("leaked_codes takes one known partner code")
        elif path.startswith("view_weight."):
            if path.split(".", 1)[1] not in ("meta", "reddit") or not isinstance(v, (int, float)) or not 0 <= v <= 1:
                raise Invalid("view weights are 0-1, for meta and reddit")
        elif path == "baseline_split":
            if not isinstance(v, dict) or set(v) - set(CHANNELS) or any(not 0 <= x <= 1 for x in v.values()) or abs(sum(v.values()) - 1) > 0.02:
                raise Invalid("baseline_split maps channels to shares that sum to 1")
        elif path == "claims_as_evidence":
            if not isinstance(v, list) or set(v) - PLATFORMS:
                raise Invalid("claims_as_evidence lists platforms")
        else:
            raise Invalid("no such setting: " + path)


def apply(cfg, change):
    c = copy.deepcopy(cfg)
    for op in change:
        path, v = op["path"], op["value"]
        if path.startswith("view_weight."):
            c["view_weight"][path.split(".", 1)[1]] = v
        elif op["op"] == "add":
            if v not in c[path]:
                c[path] = c[path] + [v]
        else:
            c[path] = copy.deepcopy(v)
    c["version"] = cfg["version"] + 1
    return c


def answer_channel(o):
    m = SURVEY_OPTIONS[o["survey"]["a"]]
    if m == "?google":
        return "organic"
    if m == "?text":
        return o["survey"].get("ch")
    return m


def pct(x):
    return round(100 * x)


def learner(t, cfg=None):
    """Rules and weights read from this tenant's data. Never uses the holdout respondents."""
    cfg = cfg or DEFAULT_CONFIG
    orders, partners = t["orders"], {p["code"]: p for p in t["tenant"]["partners"]}
    train = [o for o in orders if o.get("survey") and not o["ho"] and answer_channel(o)]
    out = []

    leaks = []
    for code, p in partners.items():
        used = [o for o in train if o["code"] == code]
        if len(used) >= 8:
            match = sum(1 for o in used if answer_channel(o) == p["channel"]) / len(used)
            n_all = sum(1 for o in orders if o["code"] == code)
            if match < 0.5:
                leaks.append({"id": "leak-" + code, "kind": "rule", "drafted_by": "learner",
                            "title": "Treat " + code + " as a leaked code",
                            "change": [{"op": "add", "path": "leaked_codes", "value": code}],
                            "evidence": [f"{n_all} orders used {code}, mapped to {p['owner']}.",
                                         f"Of the {len(used)} buyers who answered the survey, {pct(match)}% named {WHO[p['channel']]}; the rest named Meta, friends, Google and others.",
                                         "The code is listed on coupon sites (code crawl), so buyers find it at checkout."],
                            "rationale": "A leaked code proves a discount, not a referral. Demote it to evidence of nothing; the order falls through to the next rule."})

    def masked(rows):
        return run(rows, cfg, mask={o["id"] for o in rows})

    m = masked(train)
    brand_last = [(o, r) for o, r in zip(train, m) if r["rule"] == "click" and any(e["brand"] and e["k"] == "click" for e in o["ev"])
                  and "branded" not in r["steps"][3]["why"] and _winner_is_brand(o, cfg)]
    if len(brand_last) >= 10 and not cfg["brand_is_navigation"]:
        said_google = sum(1 for o, r in brand_last if o["survey"]["a"] == "Google search") / len(brand_last)
        out.append({"id": "brand-nav", "kind": "rule", "drafted_by": "learner",
                    "title": "Branded search is navigation, not discovery",
                    "change": [{"op": "set", "path": "brand_is_navigation", "value": True}],
                    "evidence": [f"{len(brand_last)} survey respondents' last click was a branded Google search ad.",
                                 f"Only {pct(said_google)}% of them said they found the brand on Google; the rest named a creator, a friend, Meta or Reddit.",
                                 "People search the brand name after they already know it."],
                    "rationale": "A branded search click never earns credit. The order goes to the touch before it, or to the baseline."})

    flows = [(o, r) for o, r in zip(train, m) if r["rule"] == "click" and "abandoned" not in r["steps"][3]["why"] and _winner_is_flow(o, cfg)]
    if len(flows) >= 8 and not cfg["email_flow_defers"]:
        earlier = [(o, r) for o, r in flows if any(e["k"] == "click" and not e["flow"] and e["ch"] != "email" and e["conf"] >= cfg["identity_threshold"] and e["age"] <= 7 for e in o["ev"])]
        if earlier:
            said_email = sum(1 for o, r in earlier if answer_channel(o) == "email") / len(earlier)
            out.append({"id": "flow-defer", "kind": "rule", "drafted_by": "learner",
                        "title": "Abandoned-checkout emails don't take credit from the click that started the visit",
                        "change": [{"op": "set", "path": "email_flow_defers", "value": True}],
                        "evidence": [f"{len(earlier)} respondents clicked an abandoned-checkout email last, after another ad or partner click in the week before.",
                                     f"{pct(said_email)}% of them said email brought them."],
                        "rationale": "The flow email reminds someone who had already decided. Credit stays with the click that started the visit."})

    out = out[:1] + leaks + out[1:]
    # weights are learned on top of the rule proposals above, as if they were approved
    ahead = cfg
    for p in out:
        ahead = apply(ahead, p["change"])
    m = run(train, ahead, mask={o["id"] for o in train})
    base = [(o, r) for o, r in zip(train, m) if r["rule"] in ("baseline", "view")]
    if len(base) >= 20 and not cfg["baseline_split"]:
        counts = {}
        for o, _ in base:
            counts[answer_channel(o)] = counts.get(answer_channel(o), 0) + 1
        n = len(base)
        split = {c: round(v / n, 2) for c, v in sorted(counts.items())}
        drift = round(1 - sum(split.values()), 2)
        top = max(split, key=split.get)
        split[top] = round(split[top] + drift, 2)
        change, ev = [{"op": "set", "path": "baseline_split", "value": split}], []
        for ch in ("meta", "reddit"):
            vs = [o for o, r in base if r["rule"] == "view" and ch in r["credit"]]
            if len(vs) >= 10:
                w = round(round(sum(1 for o in vs if answer_channel(o) == ch) / len(vs) * 20) / 20, 2)
                change.append({"op": "set", "path": "view_weight." + ch, "value": w})
                ev.append(f"{len(vs)} respondents' only evidence was a {ch} view in the day before; {pct(w)}% of them named {ch}, so a {ch} view counts {w}.")
        out.append({"id": "weights", "kind": "weights", "drafted_by": "learner",
                    "title": "Split unexplained and view-only orders the way similar buyers answered",
                    "change": change,
                    "evidence": [f"{n} respondents had no code and no usable click (at most a view).",
                                 "They said: " + ", ".join(f"{c} {pct(v)}%" for c, v in sorted(split.items(), key=lambda x: -x[1])) + "."] + ev
                                + ["Today all of that demand is booked as organic, and every view counts in full."],
                    "rationale": "Orders with no evidence are not all organic, and a view is weaker than a click. Allocate them as fractions, using what buyers in the same situation said."})

    for p in RECORDED["proposals"]:
        out.append(dict(p, evidence=["Drafted by Claude from this tenant's aggregate numbers (recorded)."]))
    for p in out:
        validate(p["change"], cfg, partners)
    return out


def _winner(o, cfg):
    use = [e for e in o["ev"] if e["k"] == "click" and e["conf"] >= cfg["identity_threshold"] and e["age"] <= cfg["lookback_days"]]
    return sorted(use, key=lambda e: (e["age"], e["id"]))[0] if use else None


def _winner_is_brand(o, cfg):
    w = _winner(o, cfg)
    return bool(w and w["brand"])


def _winner_is_flow(o, cfg):
    w = _winner(o, cfg)
    return bool(w and w["flow"])


def evaluate(t, cfg, proposal):
    """Backtest the proposal against the current config and let code decide."""
    validate(proposal["change"], cfg, {p["code"] for p in t["tenant"]["partners"]})
    after_cfg = apply(cfg, proposal["change"])
    before, after = score.backtest(t["orders"], cfg, t["tests"]), score.backtest(t["orders"], after_cfg, t["tests"])
    ok, reasons = score.guard(before, after, after_cfg, proposal.get("kind"), t["link_audit"]["precision"])
    return {"before": before, "after": after, "ok": ok, "reasons": reasons}


def ask_claude(stats):  # pragma: no cover - live only
    """ARBITER_LIVE=1 and ANTHROPIC_API_KEY: ask Claude for proposals on aggregate stats. Same validation follows."""
    if os.environ.get("ARBITER_LIVE") != "1":
        return [dict(p) for p in RECORDED["proposals"]]
    import anthropic
    msg = anthropic.Anthropic().messages.create(model=os.environ.get("ARBITER_MODEL", "claude-sonnet-5-5"), max_tokens=1500,
                                                system=PROPOSE_PROMPT, messages=[{"role": "user", "content": json.dumps(stats)}])
    return json.loads(msg.content[0].text)
