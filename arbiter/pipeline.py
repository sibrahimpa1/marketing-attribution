"""From raw store data to per-order evidence: stitch identities, gather every linked touch,
attach the code owner, the survey answer (free text read by Claude, recorded) and the platform
claims. The resolver then only applies rules; it never looks anything up."""
import json
from functools import lru_cache
from pathlib import Path

from . import identity, synth

RECORDED = json.loads((Path(__file__).parent / "recorded.json").read_text())


def read_free_text(text):
    """Claude's reading of an "Other" answer, replayed. Below 0.6 confidence it is not used."""
    r = RECORDED["readings"].get(text)
    return r["channel"] if r and r["confidence"] >= 0.6 else None


def store_orders(sw):
    graph = identity.Graph(sw.edges)
    by_cookie = {}
    for t in sw.touches:
        by_cookie.setdefault(t["cookie"], []).append(t)
    claims = {}
    for c in sw.claims:
        if c["order"]:
            claims.setdefault(c["order"], []).append(c["platform"])
    out = []
    for o in sw.orders:
        ev, sub = identity.evidence(o, graph, by_cookie)
        survey = None
        if o["survey"]:
            survey = dict(o["survey"])
            if survey["a"] == "Other":
                survey["ch"] = read_free_text(survey["text"])
        p = sw.partners.get(o["code"]) if o["code"] else None
        out.append({"id": o["id"], "store": o["store"], "t": o["t"], "value": o["value"], "cur": o["currency"], "existing": o["existing"],
                    "code": o["code"], "code_ch": p["channel"] if p else None, "code_owner": p["owner"] if p else None,
                    "survey": survey, "ev": ev, "cl": sorted(set(claims.get(o["id"], []))), "truth": o["truth"],
                    "ho": int(synth.token("holdout", o["id"]), 16) % 20 < 7, "g": sub})
    return out, graph


@lru_cache(maxsize=None)
def tenant(tid):
    w = synth.world()[tid] if tid not in _W else _W[tid]
    orders, link_audit, claims = [], {"checked": 0, "same_person": 0, "strangers": 0}, []
    for sw in w["stores"]:
        o, g = store_orders(sw)
        orders += o
        a = identity.audit_probabilistic(sw.orders, g)
        for k in ("checked", "same_person", "strangers"):
            link_audit[k] += a[k]
        claims += [dict(c, store=sw.store["id"]) for c in sw.claims]
    link_audit["precision"] = round(link_audit["same_person"] / link_audit["checked"], 3) if link_audit["checked"] else None
    return {"tenant": w["tenant"], "orders": orders, "tests": w["tests"], "spend": w["spend"], "claims": claims,
            "link_audit": link_audit, "touches": sum(len(s.touches) for s in w["stores"]), "edges": sum(len(s.edges) for s in w["stores"]),
            "world": w}


_W = {}


def all_tenants():
    if not _W:
        _W.update(synth.world())
    return {tid: tenant(tid) for tid in _W}
