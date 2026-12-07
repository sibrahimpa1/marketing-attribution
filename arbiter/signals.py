"""Every signal Arbiter knows about, its stated reliability tier, and what it can and can't prove.
For the signals that exist in a tenant's data, coverage (share of orders that have it) and, in the
demo only, precision against the planted truth are measured, so the stated tier can be checked."""
from .data import SURVEY_OPTIONS

TIERS = [
    {"id": 1, "name": "Proof", "about": "Deterministic: identifies the person or the partner. Wins outright."},
    {"id": 2, "name": "Strong", "about": "Machine-recorded touch tied to this buyer. Wins when no proof exists."},
    {"id": 3, "name": "Directional", "about": "Real signal with known bias. Used with weights or as a tie-breaker."},
    {"id": 4, "name": "Aggregate check", "about": "Never touches an order. Calibrates and caps channel totals."},
    {"id": 5, "name": "Claim", "about": "A platform grading its own homework. Reconciled, never used as evidence."},
    {"id": 6, "name": "Theoretical", "about": "Not in this MVP's scoring. Listed with what it would add and why it's off."},
]

CATALOG = [
    # tier 1
    {"id": "order", "name": "Shopify order", "tier": 1, "family": "Commerce", "source": "Shopify Admin API (orders, customers)",
     "proves": "That a sale happened, its value, the email and the checkout cookie.", "fails": "Nothing about why."},
    {"id": "code_unique", "name": "Unique partner code", "tier": 1, "family": "Partners", "source": "Shopify discount codes + partner map",
     "proves": "A specific creator or affiliate sent the buyer.", "fails": "Only while the code stays private; leaked codes drop to nothing."},
    {"id": "id_deterministic", "name": "Deterministic identity links", "tier": 1, "family": "Identity", "source": "Checkout, login, Klaviyo _kx click",
     "proves": "Two devices or cookies are the same person.", "fails": "Coverage: only buyers who log in or click an email get linked."},
    # tier 2
    {"id": "click_ids", "name": "Click IDs (gclid, fbclid, rdt_cid)", "tier": 2, "family": "Paid clicks", "source": "Landing-page URL, stored in a first-party cookie",
     "proves": "This browser clicked this ad.", "fails": "Lost across devices; branded search clicks are navigation, not discovery."},
    {"id": "server_events", "name": "Server-side events (Meta CAPI, Google enhanced conversions, Reddit CAPI)", "tier": 2, "family": "Paid clicks",
     "source": "Arbiter's server sends purchases with order id, hashed email and click id",
     "proves": "Lets platforms match the order without the browser pixel; the order id lets Arbiter reconcile every claim.",
     "fails": "Improves the platform's matching, so it raises claims too. Dedup by event_id against the pixel."},
    {"id": "affiliate_link", "name": "Affiliate and creator links", "tier": 2, "family": "Partners", "source": "ref / utm parameters, Impact click id",
     "proves": "The buyer clicked a partner's link.", "fails": "Coupon-site clicks at checkout steal credit (last-second 'cookie stuffing')."},
    {"id": "klaviyo_click", "name": "Email clicks (Klaviyo)", "tier": 2, "family": "Owned", "source": "Klaviyo click events with profile id",
     "proves": "The buyer clicked an email; also links the device to the email.", "fails": "Abandoned-checkout flows reach people who already decided. Opens prove nothing (Apple MPP)."},
    # tier 3
    {"id": "utm", "name": "UTMs and first-party cookie", "tier": 3, "family": "Paid clicks", "source": "Landing-page URL, _arb_id cookie (1st party, server-set)",
     "proves": "The session's claimed source.", "fails": "Hand-typed, inconsistent, stripped by some apps; Safari caps JS cookies at 7 days (server-set avoids it)."},
    {"id": "survey", "name": "Post-purchase survey (how did you hear about us)", "tier": 3, "family": "Self-reported", "source": "Fairing / KnoCommerce on the thank-you page",
     "proves": "What the buyer remembers: the only signal that sees podcasts, word of mouth and creator videos without codes.",
     "fails": "Recall bias toward big names (Google, Instagram); about 45% answer."},
    {"id": "survey_text", "name": "Free-text survey answers, read by Claude", "tier": 3, "family": "Self-reported", "source": "The 'Other' box",
     "proves": "Names that aren't on the list (a podcast, a vet, a subreddit).", "fails": "Claude can misread; used only above 0.6 confidence."},
    {"id": "views", "name": "View-through (impressions)", "tier": 3, "family": "Paid views", "source": "Meta / Reddit impression logs",
     "proves": "The buyer may have seen an ad.", "fails": "Retargeting shows ads to people already buying. Weighted, never full credit."},
    {"id": "id_probabilistic", "name": "Probabilistic identity (IP + user agent)", "tier": 3, "family": "Identity", "source": "Server logs",
     "proves": "Two devices are often in the same household.", "fails": "Offices, campuses and VPNs join strangers. Drawn, not merged (threshold 0.8)."},
    # tier 4
    {"id": "geo_holdout", "name": "Geo holdouts and lift tests", "tier": 4, "family": "Experiments", "source": "Matched-market tests, platform lift studies",
     "proves": "How many orders a channel really adds (incrementality).", "fails": "Slow and costly; one channel and period at a time. Caps credit and grades the backtest."},
    {"id": "mmm", "name": "Media mix model", "tier": 4, "family": "Models", "source": "78 weeks of spend and orders",
     "proves": "A top-down estimate per paid channel.", "fails": "Wide error (about ±6 pts here), blind to channels without spend."},
    {"id": "brand_lift", "name": "Branded search lift", "tier": 4, "family": "Models", "source": "Google Ads brand campaign + Search Console",
     "proves": "Creators and word of mouth create searches for the brand name.", "fails": "Says that demand exists, not who created it."},
    {"id": "baseline", "name": "Direct and organic baseline", "tier": 4, "family": "Models", "source": "Orders with no evidence; MMM intercept",
     "proves": "The demand that exists without any touch.", "fails": "Mixes real organic with dark social and offline word of mouth."},
    # tier 5
    {"id": "claims", "name": "Platform-reported conversions", "tier": 5, "family": "Claims", "source": "Meta, Google, Reddit, Klaviyo, Impact, creator platform",
     "proves": "Which orders each platform touched, by its own rules.", "fails": "Every platform counts the same order; windows overlap; modelled conversions match no order."},
    # tier 6
    {"id": "clean_room", "name": "Data clean rooms (Amazon Marketing Cloud, Google Ads Data Hub)", "tier": 6, "family": "Theoretical", "source": "—",
     "proves": "Impression-level overlap without sharing raw data.", "fails": "Needs spend minimums and SQL in each room; not wired in this MVP."},
    {"id": "creator_timing", "name": "Creator post timing to session spikes", "tier": 6, "family": "Theoretical", "source": "—",
     "proves": "Code-less creator influence, by the shape of traffic after a post.", "fails": "Confounded by anything else that day. Brand lift covers part of it today."},
    {"id": "llm_mentions", "name": "Mentions in reviews and support tickets, read by an LLM", "tier": 6, "family": "Theoretical", "source": "—",
     "proves": "Word-of-mouth paths the survey misses.", "fails": "Biased toward people who write in; useful as a prior, not per order."},
    {"id": "skan", "name": "Aggregated platform APIs (SKAdNetwork, Meta AEM)", "tier": 6, "family": "Theoretical", "source": "—",
     "proves": "Privacy-safe campaign-level counts.", "fails": "Delayed, coarse, no order ids: only usable as another aggregate check."},
]


def measure(t, results):
    """Coverage and, in the demo, precision against the planted truth."""
    O, n = t["orders"], len(t["orders"])
    out = {}

    def put(sid, have, right):
        out[sid] = {"coverage": round(100 * len(have) / n, 1), "precision": round(100 * right / len(have)) if have else None, "n": len(have)}

    lk = set(t["tenant"]["partners"][i]["code"] for i in range(len(t["tenant"]["partners"])) if t["tenant"]["partners"][i].get("leaks"))
    uniq = [o for o in O if o["code"] and o["code"] not in lk]
    put("code_unique", uniq, sum(1 for o in uniq if o["code_ch"] == o["truth"]))
    leak = [o for o in O if o["code"] in lk]
    out["code_leaked"] = {"coverage": round(100 * len(leak) / n, 1), "precision": round(100 * sum(1 for o in leak if o["truth"] == "affiliate") / len(leak)) if leak else None, "n": len(leak)}
    put("order", O, n)

    def last(o, pred):
        es = sorted([e for e in o["ev"] if pred(e)], key=lambda e: (e["age"], e["id"]))
        return es[0] if es else None
    for sid, pred in (("click_ids", lambda e: e["k"] == "click" and e["src"] in ("gclid", "fbclid", "rdt_cid") and e["conf"] >= 0.8),
                      ("affiliate_link", lambda e: e["k"] == "click" and e["ch"] in ("affiliate", "creator") and e["conf"] >= 0.8),
                      ("klaviyo_click", lambda e: e["k"] == "click" and e["src"] == "klaviyo" and e["conf"] >= 0.8),
                      ("views", lambda e: e["k"] == "view" and e["conf"] >= 0.8 and e["age"] <= 1)):
        have = [(o, last(o, pred)) for o in O if last(o, pred)]
        put(sid, have, sum(1 for o, e in have if e["ch"] == o["truth"]))
    brand = [o for o in O if any(e["brand"] for e in o["ev"])]
    out["brand_clicks"] = {"coverage": round(100 * len(brand) / n, 1), "precision": round(100 * sum(1 for o in brand if o["truth"] == "google") / len(brand)) if brand else None, "n": len(brand)}
    flows = [o for o in O if any(e["flow"] for e in o["ev"])]
    out["flow_clicks"] = {"coverage": round(100 * len(flows) / n, 1), "precision": round(100 * sum(1 for o in flows if o["truth"] == "email") / len(flows)) if flows else None, "n": len(flows)}
    sv = [o for o in O if o["survey"] and not SURVEY_OPTIONS[o["survey"]["a"]].startswith("?")]
    put("survey", sv, sum(1 for o in sv if SURVEY_OPTIONS[o["survey"]["a"]] == o["truth"]))
    tx = [o for o in O if o["survey"] and o["survey"]["a"] == "Other" and o["survey"].get("ch")]
    put("survey_text", tx, sum(1 for o in tx if o["survey"]["ch"] == o["truth"]))
    from .resolve import CLAIM_CHANNEL
    ids = {o["id"]: o for o in O}
    cl = [c for c in t["claims"]]
    put("claims", cl, sum(1 for c in cl if c["order"] and ids[c["order"]]["truth"] == CLAIM_CHANNEL[c["platform"]]))
    out["claims"]["coverage"] = round(100 * len({c["order"] for c in cl if c["order"]}) / n, 1)
    from .synth import token
    pixel = sum(1 for o in O if int(token("pixel", o["id"]), 16) % 100 < 78)
    out["server_events"] = {"coverage": 100.0, "precision": None, "n": n, "pixel_only": round(100 * pixel / n, 1)}
    la = t["link_audit"]
    out["id_probabilistic"] = {"coverage": None, "precision": round(100 * la["precision"]) if la["precision"] else None, "n": la["checked"]}
    out["id_deterministic"] = {"coverage": round(100 * sum(1 for o in O if any(e["conf"] >= 0.95 and not e["dev"] for e in o["ev"])) / n, 1), "precision": 100, "n": None}
    utm = [o for o in O if any(e["k"] in ("click", "session") and e["dev"] for e in o["ev"])]
    out["utm"] = {"coverage": round(100 * len(utm) / n, 1), "precision": None, "n": len(utm)}
    return out
