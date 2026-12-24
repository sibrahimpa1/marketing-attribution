"""Builds site/index.html: the whole demo in one self-contained file. The evidence, signals,
top-down checks and the service's admin state come from the same Python the tests run;
web/engine.js re-resolves every order when someone approves a change, and tests/test_parity.py
keeps it identical to resolve.py and score.py."""
import base64
import hashlib
import json
import re
from pathlib import Path

from . import geo, learn, resolve, score, service, signals, topdown
from .data import CHANNEL_LABEL, CHANNELS, PERMISSIONS, PLATFORMS, START, SURVEY_OPTIONS, USERS
from .identity import KIND_TIER
from .pipeline import all_tenants

ROOT = Path(__file__).resolve().parent.parent
WEB = ROOT / "web"
KINDS = list(KIND_TIER)


def compact_order(o):
    ev = []
    for e in o["ev"]:
        d = {k: e[k] for k in ("id", "k", "ch", "src", "age", "conf", "dev", "brand", "flow", "ck")}
        if e.get("camp"):
            d["camp"] = e["camp"]
        if e.get("partner"):
            d["partner"] = e["partner"]
        ev.append(d)
    g = {"n": [[n["id"], n["conf"]] for n in o["g"]["nodes"]], "e": [[e["a"], e["b"], KINDS.index(e["kind"]), e["conf"]] for e in o["g"]["edges"]]}
    out = {k: o[k] for k in ("id", "store", "t", "value", "usd", "cur", "existing", "code", "code_ch", "code_owner", "survey", "cl", "truth", "ho")}
    out.update(ev=ev, g=g)
    return out


def tenant_payload(t, svc_t):
    orders = t["orders"]
    res0 = resolve.run(orders, resolve.DEFAULT_CONFIG)
    from .reconcile import reconcile
    rc = reconcile(t, res0)
    lc = score.last_click_truth(orders)
    return {
        "tenant": {k: t["tenant"][k] for k in ("id", "name", "plan", "since", "partners", "mix")},
        "orders": [compact_order(o) for o in orders],
        "tests": t["tests"], "link_audit": t["link_audit"],
        "mmm": topdown.mmm(t), "value": topdown.order_value(t), "geo": geo.table(t),
        "signals": signals.measure(t, res0),
        "claims": {"rows": [{k: r[k] for k in ("platform", "label", "window", "channel", "claimed", "claimed_revenue", "matched", "modelled", "shared")} for r in rc["rows"]],
                   "total": rc["claims"], "multi": rc["claimed_by_two_or_more"], "unclaimed": rc["unclaimed"],
                   "claimed_revenue": rc["claimed_revenue"], "revenue": rc["revenue"]},
        "last_click": lc,
        "proposals": learn.learner(t),
        "admin": svc_t,
        "counts": {"touches": t["touches"], "edges": t["edges"]},
    }


def payload():
    svc = service.payload()
    tenants = all_tenants()
    return {"start": START, "today": "2026-12-07", "channels": CHANNELS, "labels": CHANNEL_LABEL, "platforms": PLATFORMS, "survey_options": SURVEY_OPTIONS,
            "edge_kinds": KINDS, "edge_tier": KIND_TIER, "default_config": resolve.DEFAULT_CONFIG,
            "guard": {"min_gain": score.MIN_GAIN, "max_loss": score.MAX_LOSS, "min_link_precision": score.MIN_LINK_PRECISION, "ceiling": score.CEILING},
            "users": USERS, "permissions": PERMISSIONS, "tiers": signals.TIERS, "catalog": signals.CATALOG,
            "tenants": {tid: tenant_payload(t, svc["tenants"][tid]) for tid, t in tenants.items()},
            "service": {k: svc[k] for k in ("jobs", "audit", "chain", "log", "onboarding_steps", "connector_kinds")}}


def csp(html):
    """The page may run its own inline scripts, by hash, and nothing else. It can't call out anywhere."""
    hashes = " ".join("'sha256-" + base64.b64encode(hashlib.sha256(s.encode()).digest()).decode() + "'" for s in re.findall(r"<script>(.*?)</script>", html, re.S))
    return "default-src 'none'; script-src " + hashes + "; style-src 'unsafe-inline'; img-src data:; font-src data:; base-uri 'none'; form-action 'none'"


def styles():
    """The font travels inside the page, so nothing is fetched from anywhere."""
    font = base64.b64encode((WEB / "fonts" / "manrope.woff2").read_bytes()).decode()
    return (WEB / "style.css").read_text().replace("url(fonts/manrope.woff2)", "url(data:font/woff2;base64," + font + ")")


def build(out=ROOT / "site" / "index.html"):
    html = (WEB / "index.html").read_text()
    data = json.dumps(payload(), separators=(",", ":"), ensure_ascii=False).replace("</", "<\\/")
    for key, val in (("/*CSS*/", styles()), ("/*DATA*/", "window.ARBITER = " + data + ";"),
                     ("/*ENGINE*/", (WEB / "engine.js").read_text() + (WEB / "plan.js").read_text()), ("/*APP*/", (WEB / "icons.js").read_text() + (WEB / "app.js").read_text())):
        html = html.replace(key, val)
    html = html.replace("/*CSP*/", csp(html))
    assert not re.search(r"<script[^>]+src=|<link[^>]+href=\"http", html), "the demo page must be self-contained"
    Path(out).parent.mkdir(exist_ok=True)
    Path(out).write_text(html)
    return str(Path(out).relative_to(ROOT))
