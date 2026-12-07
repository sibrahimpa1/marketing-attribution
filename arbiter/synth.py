"""A seeded synthetic quarter for every store, with the ground truth planted.

Each order gets a true cause first (the channel that actually created the demand). Then the
observable world is drawn from it, with the distortions real stores live with:

- people click an ad on the phone and buy on the laptop (the click is on another cookie);
- creator and word-of-mouth buyers google the brand and click a branded search ad last;
- abandoned-checkout emails get clicked by people who had already decided;
- coupon sites leak an affiliate code that anyone can type at checkout;
- Meta shows ads to people who would have bought anyway, and counts the view;
- each platform counts every order it touched, with its own windows and its own identity graph,
  and adds modelled conversions nobody can match to an order.

Nothing downstream reads `truth` except the scoring, which exists only because the data is synthetic.
Only Random.random() is used, so the world is identical on every Python version."""
import hashlib
import math
import random

from .data import DAYS, FREE_TEXT, ANSWER_FOR, PAID, TENANTS

# When people misremember, they say the big, obvious places.
WRONG = {"Google search": 3, "Instagram / Facebook": 3, "Friend or family": 2, "Creator, influencer or podcast": 1,
         "Email from you": 1, "Reddit": 0.5, "A blog or review site": 0.5}
CREATOR_POSTS = [24, 31, 38, 47, 55, 63, 71, 80]
FIRST_ORDER_DAY = 21


class Rand:
    def __init__(self, seed):
        self.r = random.Random(seed)

    def u(self, a=0.0, b=1.0):
        return a + (b - a) * self.r.random()

    def p(self, prob):
        return self.r.random() < prob

    def pick(self, seq):
        return seq[min(int(self.r.random() * len(seq)), len(seq) - 1)]

    def weighted(self, d):
        x, acc, last = self.r.random() * sum(d.values()), 0.0, None
        for k, v in d.items():
            acc, last = acc + v, k
            if x < acc:
                return k
        return last

    def exp(self, mean):
        return -mean * math.log(1.0 - self.r.random())

    def normal(self):
        return math.sqrt(-2 * math.log(1.0 - self.r.random())) * math.cos(2 * math.pi * self.r.random())


def token(*parts):
    return hashlib.sha1("|".join(map(str, parts)).encode()).hexdigest()[:10]


def spend_series(rng, mix):
    """Weekly spend per paid channel: a random walk around a level set by the channel's share."""
    out = {}
    for ch in PAID:
        level, s = 9000 * mix[ch] / 0.15, []
        for w in range(13):
            level *= math.exp(0.18 * rng.normal())
            s.append(round(level, -1))
        out[ch] = s
    return out


def order_day(rng, ch, spend):
    if ch in spend:                                   # paid demand follows spend
        weeks = {w: spend[ch][w] for w in range(FIRST_ORDER_DAY // 7, 13)}
        w = rng.weighted(weeks)
        return max(FIRST_ORDER_DAY, w * 7) + rng.u(0, 7)
    if ch == "creator":                               # creator demand comes in waves after posts
        for _ in range(20):
            t = rng.pick(CREATOR_POSTS) + rng.exp(2.0)
            if FIRST_ORDER_DAY <= t < DAYS:
                return t
    return rng.u(FIRST_ORDER_DAY, DAYS)


class StoreWorld:
    def __init__(self, tenant, store, spend, rng):
        self.tenant, self.store, self.spend, self.rng = tenant, store, spend, rng
        self.orders, self.touches, self.edges, self.claims = [], [], [], []
        self.partners = {p["code"]: p for p in tenant["partners"]}
        self._n = 0

    def touch(self, cookie, t, kind, channel, src, **kw):
        self._n += 1
        self.touches.append(dict({"id": f"{self.store['id']}-T{self._n}", "cookie": cookie, "t": round(t, 3), "kind": kind,
                                  "channel": channel, "src": src}, **kw))

    def edge(self, a, b, kind, conf):
        self.edges.append({"a": a, "b": b, "kind": kind, "conf": conf})

    def build(self):
        rng, st, tn = self.rng, self.store, self.tenant
        creators = [c for c, p in self.partners.items() if p["channel"] == "creator"]
        affiliates = [c for c, p in self.partners.items() if p["channel"] == "affiliate" and not p.get("leaks")]
        leaked = [c for c, p in self.partners.items() if p.get("leaks")]
        for i in range(st["orders"]):
            first = len(self.touches)
            ch = rng.weighted(tn["mix"])
            T = order_day(rng, ch, self.spend)
            oid = f"{st['id'].upper().replace('-', '')}-{1001 + i}"
            email = "em_" + token(st["id"], i)
            mob, desk = f"ck_{token(st['id'], i, 'm')}", (f"ck_{token(st['id'], i, 'd')}" if rng.p(0.58) else None)
            cross = desk is not None and rng.p({"meta": .35, "reddit": .45, "google": .3}.get(ch, .35))
            buy = desk if (cross or (desk and rng.p(0.25))) else mob
            other = mob if buy == desk else desk
            existing = ch == "email" or rng.p(0.16)
            subscriber = existing or rng.p(0.45)
            code, flow_click = None, False

            # 1. the touch that actually caused the order
            if ch == "meta":
                if rng.p(0.74):
                    self.touch(mob if cross else buy, T - rng.u(0.05, 6), "click", "meta", "fbclid", campaign="prospecting")
                else:
                    self.touch(mob, T - rng.u(0.02, 0.9), "view", "meta", "impression", campaign="prospecting")
            elif ch == "google":
                self.touch(mob if cross else buy, T - rng.u(0.01, 3), "click", "google", "gclid", campaign="non-brand", brand=False)
            elif ch == "reddit":
                if rng.p(0.85):
                    self.touch(mob if cross else buy, T - rng.u(0.1, 8), "click", "reddit", "rdt_cid", campaign="community")
                else:
                    self.touch(mob, T - rng.u(0.05, 0.9), "view", "reddit", "impression", campaign="community")
            elif ch == "affiliate":
                partner = rng.pick(affiliates)
                if rng.p(0.75):
                    self.touch(buy if rng.p(.7) else mob, T - rng.u(0.02, 10), "click", "affiliate", "ref", partner=partner)
                if rng.p(0.45):
                    code = partner
            elif ch == "creator":
                partner = rng.pick(creators)
                if rng.p(0.25):
                    self.touch(mob, T - rng.u(0.05, 5), "click", "creator", "utm", partner=partner)
                if rng.p(0.55):
                    code = partner
            elif ch == "email":
                self.touch(mob if rng.p(.55) else buy, T - rng.u(0.01, 2), "click", "email", "klaviyo", campaign="campaign")
            elif ch == "organic":
                self.touch(buy, T - rng.u(0.0, 0.2), "session", "organic", rng.pick(["organic search", "organic search", "pinterest"]))
            # wom: no trackable touch at all

            # 2. the noise around it
            if rng.p({"meta": .35, "reddit": .45, "creator": .55, "wom": .55, "organic": .25, "affiliate": .15, "email": .06, "google": .08}[ch]):
                self.touch(buy, T - rng.u(0.0, 0.25), "click", "google", "gclid", campaign="brand", brand=True)
            if rng.p(0.58):
                self.touch(mob, T - rng.u(0.0, 1.0), "view", "meta", "impression", campaign="retargeting")
            if rng.p(0.08):
                self.touch(mob, T - rng.u(0.0, 1.0), "view", "reddit", "impression", campaign="retargeting")
            if subscriber and ch != "email" and rng.p(0.22):
                flow_click = True
                self.touch(buy, T - rng.u(0.0, 0.8), "click", "email", "klaviyo", campaign="abandoned checkout", flow=True)
            if code is None and leaked and rng.p(self.partners[leaked[0]]["leaks"] / (1 - tn["mix"]["affiliate"])):
                code = leaked[0]                                    # typed from a coupon site at checkout
            if rng.p(0.12):
                self.touch(buy, T - rng.u(0.0, 3), "session", "organic", "direct")

            # 3. identity: what links the devices to the person
            self.edge("ord_" + oid, email, "order email", 1.0)
            self.edge(buy, email, "checkout", 0.99)
            if rng.p(0.22) and other:
                self.edge(other, email, "logged-in session", 0.98)
            for t in self.touches[first:]:
                if t["src"] == "klaviyo":
                    self.edge(t["cookie"], email, "email click (Klaviyo _kx)", 0.97)
            if desk and rng.p(0.6):
                self.edge(mob, desk, "IP + user agent (probabilistic)", 0.55)

            survey = None
            if rng.p(0.45):
                if rng.p(0.07):
                    survey = {"a": "Other", "text": rng.pick(FREE_TEXT[ch])}
                else:
                    right = {"meta": .76, "google": .82, "reddit": .86, "affiliate": .66, "creator": .86, "email": .72, "organic": .6, "wom": .86}[ch]
                    survey = {"a": ANSWER_FOR[ch] if rng.p(right) else rng.weighted(WRONG)}

            self.orders.append({"id": oid, "tenant": tn["id"], "store": st["id"], "t": round(T, 3), "value": round(st["aov"] * math.exp(0.35 * rng.normal()), 2),
                                "currency": st["currency"], "email": email, "cookie": buy, "devices": [d for d in (mob, desk) if d],
                                "existing": existing, "subscriber": subscriber, "code": code, "survey": survey, "truth": ch,
                                "_cross": cross, "_flow": flow_click})
        self.false_merges()
        self.platform_claims()
        return self

    def false_merges(self):
        """Shared offices, campuses and VPN exits: IP + user agent links some strangers."""
        rng = self.rng
        by_t = sorted(self.orders, key=lambda o: o["t"])
        for k, o in enumerate(by_t):
            if rng.p(0.09):
                near = by_t[max(0, k - 6):k] + by_t[k + 1:k + 7]
                stranger = rng.pick(near)
                self.edge(o["cookie"], rng.pick(stranger["devices"]), "IP + user agent (probabilistic)", 0.55)

    def platform_claims(self):
        """Every platform counts what it touched, through its own graph and windows."""
        rng = self.rng
        by_cookie = {}
        for t in self.touches:
            by_cookie.setdefault(t["cookie"], []).append(t)
        for o in self.orders:
            mine = [t for d in o["devices"] for t in by_cookie.get(d, []) if t["t"] < o["t"]]
            knows = {"meta": rng.p(0.85), "google": rng.p(0.7), "reddit": rng.p(0.5)}   # platform's own cross-device graph

            def seen(t):
                return t["cookie"] == o["cookie"] or knows.get(t["channel"], False)
            age = lambda t: o["t"] - t["t"]
            claim = set()
            for t in mine:
                if t["channel"] == "meta" and seen(t) and ((t["kind"] == "click" and age(t) <= 7) or (t["kind"] == "view" and age(t) <= 1)):
                    claim.add("meta")
                if t["channel"] == "google" and seen(t) and age(t) <= 30:
                    claim.add("google")
                if t["channel"] == "reddit" and seen(t) and ((t["kind"] == "click" and age(t) <= 28) or (t["kind"] == "view" and age(t) <= 1)):
                    claim.add("reddit")
                if t["src"] == "klaviyo" and age(t) <= 5:
                    claim.add("klaviyo")
                if t["channel"] == "affiliate" and t["cookie"] == o["cookie"] and age(t) <= 30:
                    claim.add("impact")
                if t["channel"] == "creator":
                    claim.add("creators")
            if o["subscriber"] and rng.p(0.5):
                claim.add("klaviyo")                                         # an open within 5 days counts
            if o["code"]:
                claim.add("creators" if self.partners[o["code"]]["channel"] == "creator" else "impact")
            for p in sorted(claim):
                self.claims.append({"platform": p, "order": o["id"], "value": o["value"], "t": o["t"]})
        for p, extra in (("meta", 0.07), ("google", 0.04), ("reddit", 0.05)):
            n = sum(1 for c in self.claims if c["platform"] == p)
            for k in range(int(round(n * extra))):
                self.claims.append({"platform": p, "order": None, "value": round(self.store["aov"] * rng.u(0.6, 1.4), 2), "t": round(rng.u(FIRST_ORDER_DAY, DAYS), 3),
                                    "modelled": True})


def tenant_world(tenant):
    rng = Rand(tenant["seed"])
    spend = spend_series(rng, tenant["mix"])
    stores = []
    for k, st in enumerate(tenant["stores"]):
        s_spend = {ch: [round(v * st["orders"] / 700) for v in vals] for ch, vals in spend.items()}
        stores.append(StoreWorld(tenant, st, s_spend, Rand(tenant["seed"] * 100 + k)).build())
    orders = [o for s in stores for o in s.orders]
    truth_share = {ch: sum(1 for o in orders if o["truth"] == ch) / len(orders) for ch in tenant["mix"]}
    tests = [dict(t, measured=round(truth_share[t["channel"]] + t["noise"], 3), ci=0.025, result="incremental share of orders") for t in tenant["tests"]]
    return {"tenant": tenant, "stores": stores, "spend": spend, "tests": tests}


def world():
    return {t["id"]: tenant_world(t) for t in TENANTS}
