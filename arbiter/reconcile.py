"""Reconciliation: what each platform claims against the orders that exist.

A claim is matched to a real order by order id (server-side events carry it) or not at all
(modelled conversions). Matched claims are de-duplicated across platforms: one order claimed by
Meta, Google and Klaviyo is still one order. Revenue is in USD: a tenant may sell in several currencies. The over-count is claims over Arbiter's credit."""
from .data import CHANNELS, PLATFORMS
from .resolve import CLAIM_CHANNEL


def reconcile(t, results):
    orders = t["orders"]
    ids = {o["id"] for o in orders}
    credit = {c: 0.0 for c in CHANNELS}
    revenue = {c: 0.0 for c in CHANNELS}
    for o, r in zip(orders, results):
        for c, w in r["credit"].items():
            credit[c] += w
            revenue[c] += w * o["usd"]
    by_order = {}
    for c in t["claims"]:
        if c["order"] in ids:
            by_order.setdefault(c["order"], set()).add(c["platform"])
    rows = []
    for p, meta in PLATFORMS.items():
        mine = [c for c in t["claims"] if c["platform"] == p]
        matched = [c for c in mine if c["order"] in ids]
        shared = [c for c in matched if len(by_order[c["order"]]) > 1]
        ch = CLAIM_CHANNEL[p]
        truth = sum(1 for o in orders if o["truth"] == ch)
        rows.append({"platform": p, "label": meta["label"], "window": meta["window"], "channel": ch,
                     "claimed": len(mine), "claimed_revenue": round(sum(c["usd"] for c in mine)),
                     "matched": len(matched), "modelled": len(mine) - len(matched), "shared": len(shared),
                     "credited": round(credit[ch], 1), "credited_revenue": round(revenue[ch]),
                     "overcount": round(len(mine) / credit[ch], 2) if credit[ch] else None, "truth": truth})
    n = len(orders)
    multi = sum(1 for s in by_order.values() if len(s) > 1)
    return {"rows": rows, "orders": n, "claims": len(t["claims"]), "ratio": round(len(t["claims"]) / n, 2),
            "claimed_by_two_or_more": multi, "unclaimed": n - len(by_order),
            "revenue": round(sum(o["usd"] for o in orders)), "claimed_revenue": round(sum(c["usd"] for c in t["claims"]))}
