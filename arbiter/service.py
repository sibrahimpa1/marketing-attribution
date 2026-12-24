"""The multi-tenant service: tenants, stores, connectors, config versions, proposals, onboarding,
jobs with retries and a hash-chained audit trail. Every call names a tenant; every user has a role
per tenant; nothing crosses tenants except the platform operator's support access, which can't
approve anything. Integrations are adapters with mocks (platform/adapters.py), so the demo runs offline."""
import copy
import datetime as dt
import math
import os
import re

from . import learn, pipeline, resolve, score
from .data import PERMISSIONS, TENANTS, USERS
from .decisions import Decisions
from .platform.adapters import Mock, pick
from .platform.audit import Audit
from .platform.auth import Forbidden
from .platform.jobs import Jobs, Permanent
from .platform.store import Conflict, Store

CONNECTORS = {
    "shopify": {"label": "Shopify", "signals": ["Orders", "Discount codes", "Customers"], "env": ["SHOPIFY_ADMIN_TOKEN"], "required": True},
    "pixel": {"label": "Arbiter first-party cookie + server events", "signals": ["Click IDs", "UTMs", "Sessions"], "env": ["ARBITER_INGEST_KEY"], "required": True},
    "meta": {"label": "Meta Ads + Conversions API", "signals": ["Claims", "Spend", "Impressions", "CAPI"], "env": ["META_ACCESS_TOKEN", "META_PIXEL_ID"]},
    "google_ads": {"label": "Google Ads + enhanced conversions", "signals": ["Claims", "Spend", "Brand campaign"], "env": ["GOOGLE_ADS_DEVELOPER_TOKEN", "GOOGLE_ADS_REFRESH_TOKEN"]},
    "reddit_ads": {"label": "Reddit Ads + CAPI", "signals": ["Claims", "Spend", "Impressions"], "env": ["REDDIT_ADS_TOKEN"]},
    "klaviyo": {"label": "Klaviyo", "signals": ["Email clicks", "Profile links", "Claims"], "env": ["KLAVIYO_PRIVATE_KEY"]},
    "impact": {"label": "Impact (affiliates)", "signals": ["Link clicks", "Partner codes", "Claims"], "env": ["IMPACT_SID", "IMPACT_TOKEN"]},
    "survey": {"label": "Fairing post-purchase survey", "signals": ["Survey answers"], "env": ["FAIRING_API_KEY"]},
}
ONBOARDING = [
    {"id": "store", "title": "Name the store", "needs": "name, domain, currency"},
    {"id": "shopify", "title": "Connect Shopify", "needs": "a .myshopify.com shop with read_orders and read_discounts"},
    {"id": "pixel", "title": "Install the first-party cookie", "needs": "a heartbeat from the store's domain"},
    {"id": "ad_platforms", "title": "Connect ad platforms", "needs": "at least one; Meta needs a CAPI test event with match quality 6+"},
    {"id": "klaviyo", "title": "Connect Klaviyo", "needs": "optional"},
    {"id": "survey", "title": "Turn on the post-purchase survey", "needs": "Fairing or KnoCommerce, with Arbiter's question set"},
    {"id": "codes", "title": "Map partner codes", "needs": "every code with one owner and a channel"},
    {"id": "backfill", "title": "Backfill 90 days", "needs": "a job per connector, retried until done"},
    {"id": "first_report", "title": "First resolution and report", "needs": "backfill finished"},
]
EPOCH = dt.datetime(2026, 12, 1, 2, 0)
STORE_ID = re.compile(r"[a-z0-9][a-z0-9-]{1,39}")
DOMAIN = re.compile(r"(?=.{4,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}")


class NotFound(KeyError):
    """No such thing in this tenant. The API answers 404 and says nothing more."""


def text(body, key, limit=120, required=True):
    """A string field from a request body, trimmed and bounded."""
    v = body.get(key)
    v = v.strip() if isinstance(v, str) else ""
    if len(v) > limit:
        raise ValueError(f"{key} is longer than {limit} characters")
    if required and not v:
        raise ValueError(f"{key} is required")
    return v


TENANT_IDS = {t["id"] for t in TENANTS}


class TenantRoles:
    """A role per tenant. '*' is the platform operator's support access."""

    def __init__(self, users, permissions):
        self.users, self.permissions = users, permissions

    def role(self, uid, tid):
        u = self.users.get(uid)
        if not u:
            raise Forbidden("unknown user")
        if tid not in TENANT_IDS:
            return None
        return u["memberships"].get(tid) or u["memberships"].get("*")

    def require(self, uid, tid, action, audit=None):
        try:
            return self._require(uid, tid, action)
        except Forbidden as e:
            if audit:
                audit.record(uid, "access.denied", tid, {"action": action, "why": str(e)}, role=self.role(uid, tid) if uid in self.users else None)
            raise

    def _require(self, uid, tid, action):
        r = self.role(uid, tid)
        if r is None:
            raise Forbidden(f"{self.users[uid]['name']} has no access to {tid}")
        if r not in self.permissions.get(action, []):
            raise Forbidden(f"{self.users[uid]['name']} ({r}) can't {action}; allowed: {', '.join(self.permissions[action])}")
        return r


class Service(Decisions):
    def __init__(self, store=None, clock=None):
        self.t0 = 0.0
        self.clock = clock or (lambda: self.t0)
        self.s = store or Store(clock=self.clock)
        self.audit = Audit(self.s)
        self.jobs = Jobs(self.s, self.audit, base_delay=600)
        self.roles = TenantRoles(USERS, PERMISSIONS)
        self.live = os.environ.get("ARBITER_LIVE") == "1"
        self.data = pipeline.all_tenants()
        self.adapters, self._geo = {}, {}
        with self.s.tx():                                # the API and the worker may start at the same time
            self._seed()
        for st in self.s.list("stores"):
            for c in CONNECTORS:
                self.adapter(st["id"], c)
        self._handlers()

    def _seed(self):
        for tn in TENANTS:
            if not self.s.get("tenants", tn["id"]):
                self.s.put("tenants", tn["id"], {"id": tn["id"], "name": tn["name"], "plan": tn["plan"], "since": tn["since"]}, "active")
                self.s.put("configs", tn["id"] + ":1", dict(resolve.DEFAULT_CONFIG, tenant=tn["id"], by="system", why="defaults"), "active")
                self.s.set_setting("config:" + tn["id"], 1)
                for st in tn["stores"]:
                    self.s.put("stores", st["id"], dict(st, tenant=tn["id"]), "live")
                    for c in CONNECTORS:
                        self.s.put("connectors", st["id"] + ":" + c, {"store": st["id"], "tenant": tn["id"], "kind": c, "last_sync": None}, "connected")
            if not any(c["tenant"] == tn["id"] for c in self.s.list("cases")):
                self.seed_decisions(tn["id"])

    # ---------------------------------------------------------------- basics
    def now(self):
        return self.at(self.clock())

    def at(self, t):
        return (EPOCH + dt.timedelta(seconds=t)).strftime("%Y-%m-%d %H:%M")

    def adapter(self, sid, kind):
        key = sid + ":" + kind
        if key not in self.adapters:
            self.adapters[key] = pick(CONNECTORS[kind]["label"], CONNECTORS[kind]["env"],
                                      Mock(key, {"pull": lambda **kw: {"rows": 120, "since": kw.get("since")},
                                                 "heartbeat": lambda **kw: {"events": 37, "domain": kw.get("domain")},
                                                 "test_event": lambda **kw: {"received": True, "match_quality": 7.4}}))
        return self.adapters[key]

    def store_of(self, tid, sid):
        st = self.s.get("stores", sid)
        if not st or st["tenant"] != tid:
            raise NotFound(sid)                          # another tenant's store looks like no store at all
        return st

    def config(self, tid, version=None):
        v = self.s.setting("config:" + tid) if version is None else version
        c = self.s.get("configs", f"{tid}:{v}")
        if c is None:
            raise NotFound(f"config v{v}")
        return {k: c.get(k, copy.deepcopy(d)) for k, d in resolve.DEFAULT_CONFIG.items()}   # older versions lack newer settings

    def new_version(self, uid, tid, cfg, why, basis, **extra):
        """Store cfg as the next version and make it live, only if `basis` is still the live version."""
        with self.s.tx():
            live = self.s.setting("config:" + tid)
            if live != basis:
                raise Conflict(f"the rules moved to v{live} while you were looking at v{basis}; reload and check again")
            v = live + 1
            new = dict(cfg, version=v)
            self.s.put("configs", f"{tid}:{v}", dict(new, tenant=tid, by=uid, why=why, at=self.now(), **extra), "active")
            self.s.set_setting("config:" + tid, v)
            self.jobs.enqueue("resolve", {"tenant": tid, "version": v}, key=f"resolve:{tid}:{v}")
            return new

    def orders(self, tid):
        return self.data[tid]["orders"]

    def order(self, tid, oid):
        o = next((o for o in self.orders(tid) if o["id"] == oid), None)
        if o is None:
            raise NotFound(oid)
        return o

    def tenants_for(self, uid):
        u = USERS[uid]
        return [t for t in self.s.list("tenants") if t["id"] in u["memberships"] or "*" in u["memberships"]]

    # ---------------------------------------------------------------- reads
    def channels(self, uid, tid):
        self.roles.require(uid, tid, "read", self.audit)
        from .reconcile import reconcile
        cfg = self.config(tid)
        res = resolve.run(self.orders(tid), cfg)
        rc = reconcile(self.view(tid), res)
        for r in rc["rows"]:
            del r["truth"]                               # the planted cause only exists to score the demo
        return {"config": cfg["version"], "totals": score.totals(res), "reconcile": rc}

    def trail(self, uid, tid, oid):
        self.roles.require(uid, tid, "read", self.audit)
        o = self.order(tid, oid)
        r = resolve.resolve(o, self.config(tid))
        return {"order": {k: v for k, v in o.items() if k not in ("truth", "g")}, "result": r, "graph": o["g"]}

    # ---------------------------------------------------------------- learning
    def learn(self, uid, tid):
        self.roles.require(uid, tid, "learn.run", self.audit)
        return self.jobs.enqueue("learn", {"tenant": tid, "by": uid}, key=f"learn:{tid}:{self.s.setting('config:' + tid)}")

    def proposals(self, uid, tid):
        self.roles.require(uid, tid, "read", self.audit)
        out = []
        for p in self.s.list("proposals"):
            if p["tenant"] == tid:
                if p["_status"] == "pending":
                    p["check"] = learn.evaluate(self.view(tid), self.config(tid), p)
                out.append(p)
        return out

    def decide(self, uid, tid, pid, approve, note="", basis=None):
        """basis: the config version the person was looking at. If someone else changed the rules since, nothing happens."""
        role = self.roles.require(uid, tid, "proposal.approve" if approve else "proposal.reject", self.audit)
        p = self.s.get("proposals", f"{tid}:{pid}")
        if not p:
            raise NotFound(pid)
        if p["_status"] != "pending":
            raise ValueError("proposal is not pending")
        cfg = self.config(tid)
        if not approve:
            if not isinstance(note, str) or not note.strip():
                raise ValueError("say why you reject it")
            with self.s.tx():
                self.s.put("proposals", f"{tid}:{pid}", dict(_clean(p), decided_by=uid, note=note.strip()[:500], at=self.now()), "rejected", expect_version=p["_version"])
                self.audit.record(uid, "proposal.reject", f"{tid}:{pid}", {"note": note.strip()[:500]}, role=role)
            return {"status": "rejected"}
        check = learn.evaluate(self.view(tid), cfg, p)
        if not check["ok"]:
            self.audit.record(uid, "proposal.blocked", f"{tid}:{pid}", {"reasons": check["reasons"]}, role=role)
            raise ValueError("code blocked this change: " + "; ".join(check["reasons"]))
        with self.s.tx():                                # config, proposal, audit and job: all of them or none
            new = self.new_version(uid, tid, learn.apply(cfg, p["change"]), p["title"], cfg["version"] if basis is None else basis, proposal=pid)
            self.s.put("proposals", f"{tid}:{pid}", dict(_clean(p), decided_by=uid, at=self.now(), version=new["version"],
                                                        backtest={"before": check["before"]["agreement"], "after": check["after"]["agreement"]}),
                       "approved", expect_version=p["_version"])
            self.audit.record(uid, "proposal.approve", f"{tid}:{pid}", {"version": new["version"], "change": p["change"]}, role=role)
        return {"status": "approved", "version": new["version"]}

    def revert(self, uid, tid, to_version):
        role = self.roles.require(uid, tid, "config.revert", self.audit)
        with self.s.tx():
            old = self.config(tid, to_version)
            mine = {c["id"]: c for c in self.s.list("cases") if c["tenant"] == tid}
            ruled = {i for i, c in mine.items() if c["_status"] == "ruled"}
            old["rulings"] = {o: x for o, x in old["rulings"].items() if x["case"] in ruled}        # a ruling withdrawn since stays withdrawn
            old["precedents"] = [p for p in old["precedents"] if p["id"] in ruled]
            kept = {x["case"] for x in old["rulings"].values()} | {p["id"] for p in old["precedents"]}
            reopened = sorted(i for i in ruled - kept if mine[i]["outcome"] != "keep")
            for i in reopened:                           # its ruling is no longer in force, so the claim is undecided again
                self.reopen(tid, mine[i])
            new = self.new_version(uid, tid, old, f"revert to v{to_version}", self.s.setting("config:" + tid))
            self.audit.record(uid, "config.revert", tid, {"to": to_version, "version": new["version"], "reopened": reopened}, role=role)
        return {"version": new["version"]}

    # ---------------------------------------------------------------- onboarding
    def onboard(self, uid, tid, sid, step, body):
        role = self.roles.require(uid, tid, "store.onboard", self.audit)
        if not STORE_ID.fullmatch(sid):
            raise ValueError("a store id has 2 to 40 lower-case letters, digits or dashes")
        if not isinstance(body, dict):
            raise ValueError("send a JSON object")
        with self.s.tx():                                # two people on the same step: one runs it, the other is told the next step
            return self._onboard(uid, role, tid, sid, step, body)

    def _onboard(self, uid, role, tid, sid, step, body):
        ob = self.s.get("onboarding", sid) or {"store": sid, "tenant": tid, "done": [], "log": []}
        if ob["tenant"] != tid:
            raise NotFound(sid)
        order = [s["id"] for s in ONBOARDING]
        nxt = next((s for s in order if s not in ob["done"]), None)
        if step != nxt:
            raise ValueError(f"next step is {nxt}, not {step}")
        note = getattr(self, "_ob_" + step)(tid, sid, body, ob)
        ob["done"].append(step)
        ob["log"].append({"step": step, "at": self.now(), "by": uid, "note": note})
        self.s.put("onboarding", sid, {k: v for k, v in ob.items() if not k.startswith("_")}, "live" if step == order[-1] else "in progress")
        self.audit.record(uid, "onboard." + step, f"store:{sid}", {"note": note}, role=role)
        return {"done": ob["done"], "next": next((s for s in order if s not in ob["done"]), None), "note": note}

    def _ob_store(self, tid, sid, b, ob):
        if self.s.get("stores", sid):
            raise ValueError("store id taken")
        name, domain = text(b, "name", 80), text(b, "domain", 253).lower()
        if not DOMAIN.fullmatch(domain) or b.get("currency") not in ("USD", "EUR", "GBP", "CAD", "AUD"):
            raise ValueError("name, a domain and a supported currency are required")
        self.s.put("stores", sid, {"id": sid, "tenant": tid, "name": name, "domain": domain, "currency": b["currency"], "orders": 0}, "onboarding")
        return f"{name} ({domain})"

    def _ob_shopify(self, tid, sid, b, ob):
        shop = text(b, "shop", 100, required=False).lower()
        if not re.fullmatch(r"[a-z0-9][a-z0-9-]*\.myshopify\.com", shop):
            raise ValueError("shop must be a .myshopify.com domain")
        missing = {"read_orders", "read_discounts"} - {s for s in _list(b, "scopes") if isinstance(s, str)}
        if missing:
            raise ValueError("missing scopes: " + ", ".join(sorted(missing)))
        self._connect(tid, sid, "shopify")
        return "connected " + shop

    def _ob_pixel(self, tid, sid, b, ob):
        hb = self.adapter(sid, "pixel").call("heartbeat", domain=self.s.get("stores", sid)["domain"])
        if not hb.get("events"):
            raise ValueError("no events from the store yet: is the snippet in theme.liquid?")
        self._connect(tid, sid, "pixel")
        return f"{hb['events']} events seen; cookie is set server-side (1st party, 400 days)"

    def _ob_ad_platforms(self, tid, sid, b, ob):
        chosen = [c for c in _list(b, "platforms") if c in ("meta", "google_ads", "reddit_ads")]
        if not chosen:
            raise ValueError("connect at least one ad platform")
        if "meta" in chosen:
            ev = self.adapter(sid, "meta").call("test_event")
            if ev["match_quality"] < 6:
                raise ValueError(f"Meta CAPI match quality {ev['match_quality']} is below 6: send hashed email and fbp")
        for c in chosen:
            self._connect(tid, sid, c)
        return "connected " + ", ".join(chosen)

    def _ob_klaviyo(self, tid, sid, b, ob):
        if b.get("skip"):
            return "skipped"
        self._connect(tid, sid, "klaviyo")
        return "connected"

    def _ob_survey(self, tid, sid, b, ob):
        if b.get("provider") not in ("fairing", "knocommerce"):
            raise ValueError("choose Fairing or KnoCommerce")
        self._connect(tid, sid, "survey")
        return b["provider"] + " with Arbiter's question set"

    def _ob_codes(self, tid, sid, b, ob):
        codes, seen, out = _list(b, "codes", 500), set(), []
        for c in codes:
            if not isinstance(c, dict) or not isinstance(c.get("code"), str) or not isinstance(c.get("owner"), str) or not c["code"].strip() or not c["owner"].strip() or c.get("channel") not in ("affiliate", "creator"):
                raise ValueError("every code needs an owner and a channel (affiliate or creator)")
            code = c["code"].strip().upper()
            if code in seen:
                raise ValueError("code listed twice: " + code)
            seen.add(code)
            out.append({"code": code, "owner": c["owner"].strip(), "channel": c["channel"]})
        ob["codes"] = out
        return f"{len(codes)} partner codes mapped"

    def _ob_backfill(self, tid, sid, b, ob):
        n = 0
        for c in self.s.list("connectors"):
            if c["store"] == sid:
                self.jobs.enqueue("sync", {"tenant": tid, "store": sid, "kind": c["kind"], "days": 90}, key=f"backfill:{sid}:{c['kind']}")
                n += 1
        return f"{n} backfill jobs queued"

    def _ob_first_report(self, tid, sid, b, ob):
        open_jobs = [j for j in self.jobs.list(limit=10000, tenant=tid) if j["payload"].get("store") == sid and j["status"] not in ("done", "dropped")]
        if open_jobs:
            raise ValueError(f"{len(open_jobs)} backfill jobs still running")
        st = self.s.get("stores", sid)
        self.s.put("stores", sid, st, "live")
        self.jobs.enqueue("resolve", {"tenant": tid, "store": sid}, key=f"resolve:{sid}:first")
        return "store is live; first resolution queued"

    def _connect(self, tid, sid, kind):
        self.adapter(sid, kind)
        self.s.put("connectors", sid + ":" + kind, {"store": sid, "tenant": tid, "kind": kind, "last_sync": None}, "connected")

    # ---------------------------------------------------------------- jobs
    def nightly(self):
        day = self.now()[:10]
        for c in self.s.list("connectors"):
            if c["_status"] == "connected" and self.s.get("stores", c["store"])["_status"] == "live":
                self.jobs.enqueue("sync", {"tenant": c["tenant"], "store": c["store"], "kind": c["kind"], "days": 1}, key=f"sync:{c['store']}:{c['kind']}:{day}")
        for t in self.s.list("tenants"):
            self.jobs.enqueue("learn", {"tenant": t["id"], "by": "system"}, key=f"learn:{t['id']}:{self.s.setting('config:' + t['id'])}:{day}")

    def missed(self, connector):
        """Whole days since this feed last synced, so the first sync after an outage fills the gap."""
        last = connector.get("last_sync")
        gap = dt.datetime.strptime(self.now(), "%Y-%m-%d %H:%M") - dt.datetime.strptime(last, "%Y-%m-%d %H:%M") if last else dt.timedelta()
        return min(90, math.ceil(gap.total_seconds() / 86400))

    def _handlers(self):
        @self.jobs.handler("sync")
        def sync(p, job):
            key = p["store"] + ":" + p["kind"]
            c = self.s.get("connectors", key)
            r = self.adapter(p["store"], p["kind"]).call("pull", since=max(p["days"], self.missed(c)))
            self.s.put("connectors", key, dict(_clean(c), last_sync=self.now(), rows=r.get("rows")), "connected")
            return r

        @self.jobs.handler("learn")
        def learn_job(p, job):
            tid = p["tenant"]
            have = {x["id"] for x in self.s.list("proposals") if x["tenant"] == tid}
            made = 0
            for prop in learn.learner(self.view(tid), self.config(tid), live=self.live):
                if prop["id"] not in have:
                    self.s.put("proposals", f"{tid}:{prop['id']}", dict(prop, tenant=tid, at=self.now()), "pending")
                    made += 1
            return {"proposals": made}

        @self.jobs.handler("resolve")
        def resolve_job(p, job):
            res = resolve.run(self.orders(p["tenant"]), self.config(p["tenant"]))
            return {"orders": len(res), "version": self.s.setting("config:" + p["tenant"])}

    def jobs_for(self, uid, tid, limit=200):
        self.roles.require(uid, tid, "read", self.audit)
        return self.jobs.list(limit=limit, tenant=tid)

    def audit_for(self, uid, tid, limit=500):
        """Only this tenant's entries: the tenant itself, its records, its stores and its jobs."""
        self.roles.require(uid, tid, "read", self.audit)
        under = [tid] + ["store:" + s["id"] for s in self.s.list("stores") if s["tenant"] == tid]
        return self.audit.entries(limit=limit, under=under, jobs_of=tid)

    def run_jobs(self, limit=100):
        return self.jobs.run_due(limit)

    def retry(self, uid, tid, job_id):
        role = self.roles.require(uid, tid, "job.retry", self.audit)
        j = self.jobs.get(job_id)
        if not j or j["payload"].get("tenant") != tid:
            raise NotFound(job_id)
        if not self.jobs.retry(job_id, uid):
            raise ValueError(f"job {job_id} is {j['status']}; only a dead job can be retried")
        return {"retried": job_id, "role": role}


def _list(body, key, limit=50):
    v = body.get(key, [])
    if not isinstance(v, list) or len(v) > limit:
        raise ValueError(f"{key} must be a list of at most {limit}")
    return v


def _clean(d):
    return {k: v for k, v in d.items() if not k.startswith("_") and k != "check"}


class Clock:
    def __init__(self):
        self.t = 0.0

    def __call__(self):
        return self.t


def demo_run():
    """A week of the service on a fake clock: nightly syncs with a Reddit timeout and an expired
    Klaviyo key, learning, approvals and a blocked change, a viewer who can't approve, a tenant who
    can't see another tenant, and a new store onboarded end to end."""
    c = Clock()
    svc = Service(clock=c)
    log = []

    def step(who, what, fn, *a):
        try:
            r = fn(*a)
            log.append({"at": svc.now(), "who": who, "what": what, "ok": True, "result": r})
        except (Forbidden, ValueError, KeyError) as e:
            log.append({"at": svc.now(), "who": who, "what": what, "ok": False, "error": str(e)})

    svc.adapter("ks-us", "reddit_ads").fail_next(1, TimeoutError("Reddit Ads API timed out"))
    svc.adapter("lp-us", "klaviyo").fail_next(4, ConnectionError("401 Unauthorized: private key revoked"))
    svc.adapter("fh-uk", "impact").fail_next(4, ConnectionError("403 Forbidden: API user lacks the Actions report"))
    svc.nightly()
    svc.run_jobs()
    c.t += 600
    svc.run_jobs()
    for _ in range(4):
        c.t += 3600
        svc.run_jobs()
    c.t += 6 * 3600
    step("lee", "approve brand-nav at Fernhollow (viewer)", svc.decide, "lee", "fernhollow", "brand-nav", True)
    step("dana", "approve meta-claims at Fernhollow", svc.decide, "dana", "fernhollow", "meta-claims", True)
    step("dana", "reject meta-claims at Fernhollow", svc.decide, "dana", "fernhollow", "meta-claims", False,
         "Platform claims are what we reconcile against; they can't be the evidence.")
    step("ops", "approve loose-identity at Fernhollow (operator)", svc.decide, "ops", "fernhollow", "loose-identity", True)
    step("ines", "read Fernhollow's channels (other tenant)", svc.channels, "ines", "fernhollow")
    step("ines", "approve brand-nav at Kestrel", svc.decide, "ines", "kestrel", "brand-nav", True)
    c.t += 3600
    step("ops", "retry the Klaviyo sync at Lumen after the key was replaced", lambda: [svc.retry("ops", "lumen", j["id"]) for j in svc.jobs.list("dead") if j["payload"]["tenant"] == "lumen"])
    svc.adapter("lp-us", "klaviyo")._fail.clear()
    svc.run_jobs()
    c.t += 3600
    sid = "ks-eu"
    for st, body in (("store", {"name": "Kestrel Outdoor EU", "domain": "kestreloutdoor.eu", "currency": "EUR"}),
                     ("shopify", {"shop": "kestrel-eu.myshopify.com", "scopes": ["read_orders"]}),
                     ("shopify", {"shop": "kestrel-eu.myshopify.com", "scopes": ["read_orders", "read_discounts", "read_customers"]}),
                     ("pixel", {}), ("ad_platforms", {"platforms": ["meta", "google_ads"]}), ("klaviyo", {}),
                     ("survey", {"provider": "fairing"}),
                     ("codes", {"codes": [{"code": "TRAILJO", "owner": "Trail Jo", "channel": "creator"}, {"code": "GEARLAB", "owner": "GearLab Tested", "channel": "affiliate"}]}),
                     ("backfill", {}), ("first_report", {})):
        step("ines", "onboard " + st, svc.onboard, "ines", "kestrel", sid, st, body)
        if st == "backfill":
            svc.run_jobs()
    svc.run_jobs()
    svc.log = log
    return svc


def payload(svc=None):
    """What the demo page shows on its admin views, from a real run of the service."""
    svc = svc or demo_run()
    tenants = {}
    for t in svc.s.list("tenants"):
        tid = t["id"]
        tenants[tid] = {
            "stores": [dict(_clean(s), status=s["_status"]) for s in svc.s.list("stores") if s["tenant"] == tid],
            "connectors": [dict(_clean(c), status=c["_status"], **{k: CONNECTORS[c["kind"]][k] for k in ("label", "signals", "env")})
                           for c in svc.s.list("connectors") if c["tenant"] == tid],
            "configs": [dict(_clean(c), status=c["_status"]) for c in svc.s.list("configs") if c["tenant"] == tid],
            "proposals": [dict(_clean(p), status=p["_status"]) for p in svc.s.list("proposals") if p["tenant"] == tid],
            "members": [{"id": u, "name": v["name"], "title": v["title"], "role": v["memberships"].get(tid) or v["memberships"].get("*")}
                        for u, v in USERS.items() if tid in v["memberships"] or "*" in v["memberships"]],
            "cases": svc.cases("ops", tid),
            "experiments": [dict(_clean(x), status=svc._test(x)["status"], weeks_left=svc._test(x)["weeks_left"]) for x in svc.s.list("experiments") if x["tenant"] == tid],
            "onboarding": [dict(_clean(o), status=o["_status"]) for o in svc.s.list("onboarding") if o["tenant"] == tid],
        }
    jobs = [{"id": j["id"], "kind": j["kind"], "tenant": j["payload"].get("tenant"), "store": j["payload"].get("store"), "what": j["payload"].get("kind"),
             "status": j["status"], "attempts": j["attempts"], "error": j["last_error"], "at": svc.at(j["created_at"])} for j in svc.jobs.list(limit=400)]
    audit = [{"seq": a["seq"], "at": (EPOCH + dt.timedelta(seconds=a["at"])).strftime("%Y-%m-%d %H:%M"), "actor": a["actor"], "role": a["role"],
              "action": a["action"], "target": a["target"], "detail": a["detail"], "hash": a["hash"][:12]} for a in svc.audit.entries(limit=200)]
    return {"tenants": tenants, "jobs": jobs, "audit": audit, "chain": svc.audit.verify(), "log": svc.log,
            "permissions": PERMISSIONS, "onboarding_steps": ONBOARDING, "connector_kinds": CONNECTORS}

