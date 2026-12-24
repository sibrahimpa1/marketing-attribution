"""What people decide with the ledger: rule on a disputed order, set a precedent, approve a budget split,
run a geo test, close a month of partner commission. Mixed into Service. Every write is one transaction, is tied to the version of the rules
or of the evidence the person was looking at, and is refused when that has changed."""
import datetime as dt
import hashlib
import json
import math

from . import cases, geo, payouts, plan, topdown
from .data import CHANNELS, PAID
from .platform.store import Conflict

FEEDS = {"meta": "meta", "google_ads": "google", "reddit_ads": "reddit", "klaviyo": "email", "impact": "affiliate"}
EVERY = {"shopify", "pixel", "survey"}
MAX_MOVE = 0.6
WEEK = 7 * 86400.0


def clean(d):
    return {k: v for k, v in d.items() if not k.startswith("_")}


class Decisions:
    def seed_decisions(self, tid):
        """The demo's open disputes, and one geo test per tenant: finished, finished with a fault, and running."""
        from .resolve import DEFAULT_CONFIG
        t = self.data[tid]
        for c in cases.seeds(t, DEFAULT_CONFIG):
            self.s.put("cases", tid + ":" + c["id"], dict(c, tenant=tid), "open")
        ch, weeks, begun, leaks = {"lumen": ("meta", 6, -6.2, {}), "kestrel": ("meta", 6, -6.1, {"GA": 0.85}), "fernhollow": ("google", 5, -2.3, {})}[tid]
        d = geo.design(self.geo(tid), 0.3, weeks, t["tenant"]["mix"][ch], 4)
        held = d["held"] if not leaks or set(leaks) & set(d["held"]) else None
        if held is None:                                             # put the fault in a state that is held out
            leaks = {d["held"][0]: 0.85}
            held = d["held"]
        tid_no = {"lumen": "GEO-3", "kestrel": "GEO-4", "fernhollow": "GEO-5"}[tid]
        self.s.put("experiments", tid + ":" + tid_no, {"id": tid_no, "tenant": tid, "channel": ch, "weeks": weeks, "held": held, "share": d["share"], "sd": d["sd"], "power": d["power"],
                                                      "detect": d["detect"], "seed": 4, "leaks": leaks, "dropped": [], "started": begun * WEEK, "by": "system"}, "running")

    # ---------------------------------------------------------------- shared reads
    def geo(self, tid):
        if tid not in self._geo:
            self._geo[tid] = geo.table(self.data[tid])
        return self._geo[tid]

    def view(self, tid):
        """The tenant's data with every accepted geo test. The guard, the backtest and the planner all read this one."""
        extra = [dict(x["result"], id=x["id"], channel=x["channel"]) for x in self.s.list("experiments", "accepted") if x["tenant"] == tid]
        t = self.data[tid]
        return dict(t, tests=t["tests"] + extra) if extra else t

    def dead_syncs(self, tid):
        """The feeds whose newest sync is dead: [(channels, "store:feed", job)]."""
        out, seen = [], set()
        for j in self.jobs.list(limit=5000, tenant=tid):             # newest first
            key = (j["payload"].get("store"), j["payload"].get("kind"))
            if j["kind"] != "sync" or key in seen or j["status"] not in ("dead", "done"):
                continue
            seen.add(key)
            if j["status"] == "dead":
                out.append((CHANNELS if key[1] in EVERY else [FEEDS[key[1]]], key[0] + ":" + key[1], j))
        return out

    def stale(self, tid):
        """Channels whose data stopped arriving, with the feeds at fault."""
        out = {}
        for channels, feed, _ in self.dead_syncs(tid):
            for ch in channels:
                out.setdefault(ch, []).append(feed)
        return out

    def _fresh(self, tid, channels):
        bad = {c: v for c, v in self.stale(tid).items() if c in channels}
        if bad:
            raise ValueError("data is missing for " + ", ".join(sorted(bad)) + " (" + ", ".join(sorted({s for v in bad.values() for s in v})) + "); fix the sync first")

    def _record(self, kind, tid, rid):
        r = self.s.get(kind, f"{tid}:{rid}")
        if not r:
            from .service import NotFound
            raise NotFound(rid)
        return r

    # ---------------------------------------------------------------- cases
    def cases(self, uid, tid):
        self.roles.require(uid, tid, "read", self.audit)
        return [dict(clean(c), status=c["_status"]) for c in self.s.list("cases") if c["tenant"] == tid]

    def case(self, uid, tid, cid):
        self.roles.require(uid, tid, "read", self.audit)
        c, t, cfg = self._record("cases", tid, cid), self.view(tid), self.config(tid)
        o = self.order(tid, c["order"])
        r = cases.resolve(o, cfg)
        rows, pick = cases.best(t, cfg, o, c["ch"], c["partner"])
        ok, why = cases.can_rule(o, cfg, c["ch"], c["partner"])
        return {"case": dict(clean(c), status=c["_status"]), "version": cfg["version"], "result": r, "standing": cases.standing(o, cfg, c["ch"], c["partner"]),
                "settled_by_rules": cases.earner(o, cfg, r) == c["partner"] if c["partner"] else r["credit"].get(c["ch"], 0) >= 1, "order_ruling": {"ok": ok, "why": why}, "precedents": rows, "recommended": pick, "stale": sorted(self.stale(tid))}

    def _open(self, uid, role, tid, order, ch, partner, by, note, again=True):
        """again=False leaves an order alone that this claimant already had a ruling on."""
        o = self.order(tid, order)
        mine = [c for c in self.s.list("cases") if c["tenant"] == tid]
        if any(c["order"] == order and c["ch"] == ch and c["partner"] == partner and (c["_status"] == "open" or not again) for c in mine):
            return None
        cid = "C-" + str(max([100] + [int(c["id"][2:]) for c in mine]) + 1)
        self.s.put("cases", f"{tid}:{cid}", {"id": cid, "tenant": tid, "order": order, "store": o["store"], "ch": ch, "partner": partner, "by": by, "note": note, "opened": self.now()[:10]}, "open")
        self.audit.record(uid, "case.open", f"{tid}:{cid}", {"order": order, "for": partner or ch}, role=role)
        return cid

    def open_case(self, uid, tid, order, ch, partner=None, note=""):
        role = self.roles.require(uid, tid, "case.open", self.audit)
        p = next((p for p in self.data[tid]["tenant"]["partners"] if p["code"] == partner), None)
        if ch not in CHANNELS or partner and (not p or p["channel"] != ch):
            raise ValueError("unknown channel or partner")
        with self.s.tx():
            cid = self._open(uid, role, tid, order, ch, partner, p["owner"] if p else self.roles.users[uid]["name"], str(note).strip()[:500])
        if not cid:
            raise ValueError("this order already has an open case for that claimant")
        return {"id": cid}

    def statement(self, uid, tid, partner, text, open_cases=False):
        """Check a partner's list. With open_cases, every contested line that never had a case gets one. Sending it twice changes nothing."""
        role = self.roles.require(uid, tid, "case.open" if open_cases else "read", self.audit)
        out = cases.statement(self.data[tid], self.config(tid), partner, text, payouts.paid_orders(self._closed(tid), partner))
        if open_cases:
            p = next(p for p in self.data[tid]["tenant"]["partners"] if p["code"] == partner)
            with self.s.tx():
                got = [self._open(uid, role, tid, r["order"], p["channel"], partner, p["owner"], "From a partner statement.", again=False) for r in out["rows"] if r["status"] == "contested"]
            out["opened"] = [c for c in got if c]
        return out

    def rule(self, uid, tid, cid, outcome, reason, basis, precedent=None):
        """outcome: keep | order | precedent. precedent: {"partner", "days"} of one of the case's candidates."""
        role = self.roles.require(uid, tid, "case.rule", self.audit)
        c = self._record("cases", tid, cid)
        if c["_status"] != "open":
            raise ValueError("this case is already ruled")
        reason = str(reason or "").strip()[:500]
        if outcome not in ("keep", "order", "precedent"):
            raise ValueError("outcome is keep, order or precedent")
        if not reason:
            raise ValueError("give a reason; the claimant will read it")
        cfg, o = self.config(tid), self.order(tid, c["order"])
        if cfg["version"] != basis:
            raise Conflict(f"the rules moved to v{cfg['version']} while you were looking at v{basis}; reload and check again")
        new, done = None, {"outcome": outcome, "reason": reason, "ruled_by": uid, "ruled_at": self.now(), "version": basis}
        if outcome == "order":
            ok, why = cases.can_rule(o, cfg, c["ch"], c["partner"])
            if not ok:
                self.audit.record(uid, "case.blocked", f"{tid}:{cid}", {"reasons": [why]}, role=role)
                raise ValueError(why)
            new = dict(cfg, rulings=dict(cfg["rulings"], **{o["id"]: {"ch": c["ch"], "case": cid, "partner": c["partner"]}}))
        elif outcome == "precedent":
            want = precedent or {}
            p = next((p for p in cases.candidates(o, cfg, c["ch"], c["partner"]) if p["ev"]["partner"] == want.get("partner") and p["ev"]["days"] == want.get("days")), None)
            if not p:
                raise ValueError("that precedent does not fit this case")
            self._fresh(tid, {p["credit"], p["over"]["ch"]})
            r = cases.replay(self.view(tid), cfg, p)
            if not r["ok"]:
                self.audit.record(uid, "case.blocked", f"{tid}:{cid}", {"reasons": r["reasons"]}, role=role)
                raise ValueError("; ".join(r["reasons"]))
            new = dict(cfg, precedents=cfg["precedents"] + [dict(p, id=cid)])
            done.update(precedent=dict(p, id=cid), moved=len(r["moved"]))
        with self.s.tx():
            if new:
                done["version"] = self.new_version(uid, tid, new, cid + ": " + ("one order" if outcome == "order" else cases.describe(p)), basis, case=cid)["version"]
            self.s.put("cases", f"{tid}:{cid}", dict(clean(c), **done), "ruled", expect_version=c["_version"])
            self.audit.record(uid, "case." + outcome, f"{tid}:{cid}", {"reason": reason, "version": done.get("version")}, role=role)
        return dict(done, id=cid)

    def withdraw(self, uid, tid, cid):
        """Undo a ruling: its order ruling or precedent leaves the rules, and the case is open again."""
        role = self.roles.require(uid, tid, "case.rule", self.audit)
        with self.s.tx():
            c, cfg = self._record("cases", tid, cid), self.config(tid)
            if c["_status"] != "ruled":
                raise ValueError("this case has no ruling")
            rulings = {k: v for k, v in cfg["rulings"].items() if v["case"] != cid}
            precedents = [p for p in cfg["precedents"] if p["id"] != cid]
            version = cfg["version"]
            if len(rulings) != len(cfg["rulings"]) or len(precedents) != len(cfg["precedents"]):
                version = self.new_version(uid, tid, dict(cfg, rulings=rulings, precedents=precedents), cid + " withdrawn", cfg["version"])["version"]
            self.reopen(tid, c)
            self.audit.record(uid, "case.withdraw", f"{tid}:{cid}", {"version": version}, role=role)
        return {"id": cid, "version": version}

    def reopen(self, tid, c):
        kept = {k: v for k, v in clean(c).items() if k not in ("outcome", "reason", "ruled_by", "ruled_at", "precedent", "moved", "version")}
        self.s.put("cases", f"{tid}:{c['id']}", kept, "open", expect_version=c["_version"])

    # ---------------------------------------------------------------- partner payouts
    def _closed(self, tid):
        return sorted((clean(p) for p in self.s.list("payouts", "closed") if p["tenant"] == tid), key=lambda p: p["month"])

    def _settle(self, tid, month, closed):
        mine = [dict(clean(c), status=c["_status"]) for c in self.s.list("cases") if c["tenant"] == tid]
        return payouts.settle(tid, self.data[tid], self.config(tid), lambda v: self.config(tid, v), [c for c in closed if c["month"] < month], month, mine)

    def _payout_block(self, tid, month, closed):
        """Why this month can't be closed yet, or an empty string."""
        first = next(m for m in payouts.months(self.orders(tid), self.now()) if m not in {c["month"] for c in closed})
        if month != first:
            return "close " + first + " first"
        for channels, feed, job in self.dead_syncs(tid):                       # a dead nightly sync misses the day before it
            lost = (dt.datetime.strptime(self.at(job["created_at"]), "%Y-%m-%d %H:%M") - dt.timedelta(days=1)).strftime("%Y-%m")
            if lost <= month and {"affiliate", "creator"} & set(channels):
                return "partner data is missing (" + feed + "); fix the sync first"
        return ""

    def payouts(self, uid, tid):
        """Every month that has ended, oldest first, with its statements. An open month is a live preview."""
        self.roles.require(uid, tid, "read", self.audit)
        closed, out = self._closed(tid), []
        done = {c["month"]: c for c in closed}
        for m in payouts.months(self.orders(tid), self.now()):
            out.append(dict(done[m], status="closed") if m in done else dict(self._settle(tid, m, closed), status="open", blocked=self._payout_block(tid, m, closed)))
        return {"months": out, "broken_at": payouts.intact(tid, closed)}

    def payout(self, uid, tid, month):
        p = next((p for p in self.payouts(uid, tid)["months"] if p["month"] == month), None)
        if p is None:
            from .service import NotFound
            raise NotFound(month)
        return p

    def close_month(self, uid, tid, month, digest):
        """digest: of the preview the person was looking at. If any amount has changed since, nothing is closed."""
        role = self.roles.require(uid, tid, "payout.close", self.audit)
        with self.s.tx():
            p = self.payout(uid, tid, month)
            if p["status"] == "closed":
                raise ValueError(month + " is already closed")
            if p["blocked"]:
                raise ValueError(p["blocked"])
            if p["digest"] != digest:
                raise Conflict("the amounts changed while you were looking; check them again")
            body = {k: v for k, v in p.items() if k not in ("status", "blocked")}
            self.s.put("payouts", f"{tid}:{month}", dict(body, tenant=tid, by=uid, at=self.now()), "closed")
            self.audit.record(uid, "payout.close", f"{tid}:{month}", {"version": p["version"], "cents": p["pay"], "digest": digest}, role=role)
        return {"month": month, "pay": p["pay"], "digest": digest}

    def reopen_month(self, uid, tid, month):
        """Only the newest closed month: a later statement already builds on the older ones."""
        role = self.roles.require(uid, tid, "payout.close", self.audit)
        with self.s.tx():
            closed = self._closed(tid)
            if month not in {c["month"] for c in closed}:
                raise ValueError(month + " is not closed")
            if closed[-1]["month"] != month:
                raise ValueError("reopen " + closed[-1]["month"] + " first")
            self.s.put("payouts", f"{tid}:{month}", closed[-1], "reopened")
            self.audit.record(uid, "payout.reopen", f"{tid}:{month}", {"digest": closed[-1]["digest"]}, role=role)
        return {"month": month}

    # ---------------------------------------------------------------- budget
    def basis(self, tid):
        """A fingerprint of everything a plan rests on. A new test result or order value changes it."""
        t = self.view(tid)
        raw = json.dumps([[(x["id"], x["channel"], x["measured"], x["ci"]) for x in t["tests"]], topdown.order_value(t), topdown.mmm(t)["level"]], sort_keys=True)
        return hashlib.sha256(raw.encode()).hexdigest()[:12]

    def budget(self, uid, tid, budget=None, move=0.4, locks=(), spend=None):
        self.roles.require(uid, tid, "read", self.audit)
        return self._budget(tid, budget, move, locks, spend)

    def _budget(self, tid, budget, move, locks, spend):
        t = self.view(tid)
        mm = topdown.mmm(t)
        today = sum(mm["level"].values())
        budget = today if budget is None else budget
        if not math.isfinite(budget) or not 0 < budget <= 3 * today:
            raise ValueError("a weekly budget is above 0 and at most three times today's")
        if not 0 <= move <= MAX_MOVE:
            raise ValueError("a channel may move by at most 60% at a time")
        if set(locks) - set(PAID):
            raise ValueError("unknown channel")
        lim = plan.limits(mm["level"], move, locks)
        if spend is not None:
            if set(spend) != set(PAID) or any(not math.isfinite(v) for v in spend.values()):
                raise ValueError("a split names every paid channel")
            for c in PAID:
                if not lim[c][0] - 1e-6 <= spend[c] <= lim[c][1] + 1e-6:
                    raise ValueError(f"{c} must stay between {lim[c][0]:.0f} and {lim[c][1]:.0f} a week")
            if sum(spend.values()) > budget + 1e-6:
                raise ValueError("the split is larger than the budget")
        elif sum(v[0] for v in lim.values()) > budget:
            raise ValueError("that budget is below what the limits allow")
        out = plan.recommend(mm, topdown.order_value(t), t["tests"], budget, move, list(locks), spend)
        return dict(out, value=topdown.order_value(t), basis=self.basis(tid), stale=sorted(c for c in self.stale(tid) if c in PAID))

    def approve_plan(self, uid, tid, spend, budget, basis, move=0.4):
        role = self.roles.require(uid, tid, "plan.approve", self.audit)
        if basis != self.basis(tid):
            raise Conflict("the evidence changed since this split was worked out; look at it again")
        self._fresh(tid, set(PAID))
        out = self._budget(tid, budget, move, (), spend)
        if out["sure"] < 0.5:
            raise ValueError("this split is more likely to lose money than today's")
        with self.s.tx():
            old = [p for p in self.s.list("plans") if p["tenant"] == tid]
            for p in old:
                if p["_status"] == "live":
                    self.s.put("plans", f"{tid}:{p['id']}", clean(p), "replaced", expect_version=p["_version"])
            pid = "P-" + str(len(old) + 1)
            self.s.put("plans", f"{tid}:{pid}", {"id": pid, "tenant": tid, "spend": spend, "was": {r["channel"]: r["now"] for r in out["rows"]}, "budget": budget, "basis": basis,
                                                "profit": round(out["profit"]), "low": round(out["low"]), "high": round(out["high"]), "sure": round(out["sure"], 3), "by": uid, "at": self.now()}, "live")
            self.audit.record(uid, "plan.approve", f"{tid}:{pid}", {"spend": spend}, role=role)
        return {"id": pid}

    def plans(self, uid, tid):
        self.roles.require(uid, tid, "read", self.audit)
        return [dict(clean(p), status=p["_status"], outdated=p["basis"] != self.basis(tid)) for p in self.s.list("plans") if p["tenant"] == tid]

    # ---------------------------------------------------------------- geo tests
    def _expected(self, tid, ch):
        t = self.view(tid)
        return plan.recommend(topdown.mmm(t), topdown.order_value(t), t["tests"])["share"][ch]["mean"]

    def design_test(self, uid, tid, channel, share=0.3, weeks=6):
        self.roles.require(uid, tid, "read", self.audit)
        if channel not in PAID or not 0.1 <= share <= 0.5 or weeks not in geo.LENGTHS:
            raise ValueError("pick a paid channel, 10% to 50% of orders and " + ", ".join(map(str, geo.LENGTHS)) + " weeks")
        return dict(geo.design(self.geo(tid), share, weeks, self._expected(tid, channel), 4), channel=channel, expected=self._expected(tid, channel))

    def start_test(self, uid, tid, channel, share=0.3, weeks=6):
        role = self.roles.require(uid, tid, "test.start", self.audit)
        d = self.design_test(uid, tid, channel, share, weeks)
        if not d["ok"]:
            raise ValueError(f"this test would miss the effect more often than it finds it ({d['power']:.0%} chance): " + d["why"])
        self._fresh(tid, {channel})
        with self.s.tx():
            if any(x["tenant"] == tid for x in self.s.list("experiments", "running")):
                raise ValueError("another test is still open; two at once would blur each other")
            nums = [int(x["id"][4:]) for x in self.s.list("experiments")] + [int(x["id"].split("-")[1]) for t in self.data.values() for x in t["tests"]]
            xid = "GEO-" + str(max(nums) + 1)
            self.s.put("experiments", f"{tid}:{xid}", {"id": xid, "tenant": tid, "channel": channel, "weeks": weeks, "held": d["held"], "share": d["share"], "sd": d["sd"], "power": d["power"],
                                                      "detect": d["detect"], "seed": 4, "leaks": {}, "dropped": [], "started": self.clock(), "by": uid}, "running")
            self.audit.record(uid, "test.start", f"{tid}:{xid}", {"channel": channel, "weeks": weeks, "states": d["held"]}, role=role)
        return {"id": xid}

    def tests(self, uid, tid):
        self.roles.require(uid, tid, "read", self.audit)
        return [self._test(x) for x in self.s.list("experiments") if x["tenant"] == tid]

    def _test(self, x):
        """The record without its fault list: a user learns about leaked ads from the readout."""
        left = x["started"] + x["weeks"] * WEEK - self.clock()
        return dict({k: v for k, v in clean(x).items() if k != "leaks"}, status="ready" if x["_status"] == "running" and left <= 0 else x["_status"], weeks_left=max(0, math.ceil(left / WEEK)))

    def _readout(self, tid, x):
        if x["_status"] == "running" and self.clock() < x["started"] + x["weeks"] * WEEK:
            raise ValueError("the result opens when the test ends; stopping at a good-looking week would fool you")
        g = self.geo(tid)
        seen = geo.outcome(g, x["held"], x["weeks"], self.data[tid]["tenant"]["mix"][x["channel"]], x["leaks"])     # stands in for the store's own orders
        return geo.readout(g, seen, x["held"], x["weeks"], x["seed"], x["leaks"], x["dropped"])

    def read_test(self, uid, tid, xid):
        self.roles.require(uid, tid, "read", self.audit)
        x = self._record("experiments", tid, xid)
        return dict(self._readout(tid, x), test=self._test(x))

    def drop_states(self, uid, tid, xid, states):
        """Leave a state out, only if its ads kept running. Dropping states because of their result is not allowed."""
        role = self.roles.require(uid, tid, "test.accept", self.audit)
        with self.s.tx():
            x = self._record("experiments", tid, xid)
            leaked = self._readout(tid, x)["leaked"]
            if x["_status"] != "running" or not states or set(states) - set(leaked):
                raise ValueError("only a state where ads kept running can be left out")
            self.s.put("experiments", f"{tid}:{xid}", dict(clean(x), dropped=sorted(set(x["dropped"]) | set(states))), "running", expect_version=x["_version"])
            self.audit.record(uid, "test.drop", f"{tid}:{xid}", {"states": sorted(states)}, role=role)
        return self.read_test(uid, tid, xid)

    def close_test(self, uid, tid, xid, accept, note=""):
        role = self.roles.require(uid, tid, "test.accept", self.audit)
        with self.s.tx():
            x = self._record("experiments", tid, xid)
            if x["_status"] != "running":
                raise ValueError("this test is already closed")
            if accept:
                r = self._readout(tid, x)
                if not r["ok"]:
                    raise ValueError("; ".join(c["text"] for c in r["checks"] if not c["ok"]))
                x["result"] = {"measured": round(max(0.0, r["lift"]), 3), "ci": round(r["ci"], 3), "method": "Geo holdout: off in " + str(len(x["held"]) - len(x["dropped"])) + " states for " + str(x["weeks"]) + " weeks", "weeks": "", "noise": 0}
            elif not str(note).strip():
                raise ValueError("say why the result is not used")
            self.s.put("experiments", f"{tid}:{xid}", dict(clean(x), closed_by=uid, note=str(note).strip()[:500]), "accepted" if accept else "discarded", expect_version=x["_version"])
            self.audit.record(uid, "test.accept" if accept else "test.discard", f"{tid}:{xid}", x.get("result") or {"note": str(note).strip()[:500]}, role=role)
        return {"id": xid, "result": x.get("result")}
