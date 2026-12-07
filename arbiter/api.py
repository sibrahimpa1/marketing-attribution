"""The Arbiter API (FastAPI). X-User stands in for single sign-on; every route names a tenant.

    pip install -r requirements-service.txt
    uvicorn arbiter.api:app --port 8000

    GET  /api/tenants                                   tenants the caller belongs to
    GET  /api/t/{tenant}/channels                       credit per channel and the reconciliation
    GET  /api/t/{tenant}/orders/{id}/trail              one order's credit, step by step, and its identity graph
    GET  /api/t/{tenant}/proposals                      learning proposals with a live backtest
    POST /api/t/{tenant}/proposals/{id}/approve         owner or analyst; code may still block it (409)
    POST /api/t/{tenant}/proposals/{id}/reject {note}   owner or analyst, with a reason
    GET  /api/t/{tenant}/config, /configs               current config and its history
    POST /api/t/{tenant}/config/revert {version}        owner
    POST /api/t/{tenant}/stores/{store}/onboard/{step}  owner or operator; steps in service.ONBOARDING
    POST /api/t/{tenant}/learn                          queue the learner
    GET  /api/t/{tenant}/jobs, /audit                   jobs (with the error queue) and the audit trail
    POST /api/t/{tenant}/jobs/{id}/retry                owner or operator
    POST /api/worker/run                                run due jobs (a real deployment runs a worker)
    GET  /api/health
"""
from __future__ import annotations

import os

from fastapi import Body, FastAPI, Header, HTTPException

from .platform.auth import Forbidden
from .platform.store import Store
from .service import Service, _clean


def make_app(svc: Service) -> FastAPI:
    app = FastAPI(title="Arbiter", version="1.0", description="Multi-tenant marketing attribution: evidence, hierarchy, reconciliation, learning with approval.")

    def guard(fn, *a):
        try:
            return fn(*a)
        except Forbidden as e:
            raise HTTPException(403, str(e))
        except (KeyError, StopIteration):
            raise HTTPException(404, "Not found.")
        except ValueError as e:
            raise HTTPException(409, str(e))

    def read(who, tid):
        guard(svc.roles.require, who, tid, "read", svc.audit)

    @app.get("/api/health")
    def health():
        return {"ok": True, "jobs": svc.jobs.counts(), "audit_chain": svc.audit.verify()["ok"]}

    @app.get("/api/tenants")
    def tenants(x_user: str = Header(...)):
        if x_user not in svc.roles.users:
            raise HTTPException(403, "unknown user")
        return [dict(_clean(t), role=svc.roles.role(x_user, t["id"])) for t in svc.tenants_for(x_user)]

    @app.get("/api/t/{tid}/channels")
    def channels(tid: str, x_user: str = Header(...)):
        return guard(svc.channels, x_user, tid)

    @app.get("/api/t/{tid}/orders/{oid}/trail")
    def trail(tid: str, oid: str, x_user: str = Header(...)):
        return guard(svc.trail, x_user, tid, oid)

    @app.get("/api/t/{tid}/proposals")
    def proposals(tid: str, x_user: str = Header(...)):
        return [dict(_clean(p), status=p["_status"], check=p.get("check")) for p in guard(svc.proposals, x_user, tid)]

    @app.post("/api/t/{tid}/proposals/{pid}/approve")
    def approve(tid: str, pid: str, x_user: str = Header(...)):
        return guard(svc.decide, x_user, tid, pid, True)

    @app.post("/api/t/{tid}/proposals/{pid}/reject")
    def reject(tid: str, pid: str, body: dict = Body(...), x_user: str = Header(...)):
        return guard(svc.decide, x_user, tid, pid, False, body.get("note", ""))

    @app.get("/api/t/{tid}/config")
    def config(tid: str, x_user: str = Header(...)):
        read(x_user, tid)
        return svc.config(tid)

    @app.get("/api/t/{tid}/configs")
    def configs(tid: str, x_user: str = Header(...)):
        read(x_user, tid)
        return [_clean(c) for c in svc.s.list("configs") if c["tenant"] == tid]

    @app.post("/api/t/{tid}/config/revert")
    def revert(tid: str, body: dict = Body(...), x_user: str = Header(...)):
        return guard(svc.revert, x_user, tid, int(body.get("version", 0)))

    @app.post("/api/t/{tid}/stores/{sid}/onboard/{step}")
    def onboard(tid: str, sid: str, step: str, body: dict = Body(default={}), x_user: str = Header(...)):
        return guard(svc.onboard, x_user, tid, sid, step, body)

    @app.post("/api/t/{tid}/learn", status_code=202)
    def learn(tid: str, x_user: str = Header(...)):
        return guard(svc.learn, x_user, tid)

    @app.get("/api/t/{tid}/jobs")
    def jobs(tid: str, x_user: str = Header(...)):
        read(x_user, tid)
        return [j for j in svc.jobs.list() if j["payload"].get("tenant") == tid]

    @app.post("/api/t/{tid}/jobs/{jid}/retry")
    def retry(tid: str, jid: int, x_user: str = Header(...)):
        return guard(svc.retry, x_user, tid, jid)

    @app.get("/api/t/{tid}/audit")
    def audit(tid: str, x_user: str = Header(...)):
        read(x_user, tid)
        stores = {s["id"] for s in svc.s.list("stores") if s["tenant"] == tid}
        return [a for a in svc.audit.entries(limit=500) if (a["target"] or "").startswith(tid) or (a["target"] or "")[6:] in stores]

    @app.post("/api/worker/run")
    def worker():
        return svc.run_jobs()

    return app


def default_app():
    import time
    from .service import EPOCH
    path = os.environ.get("ARBITER_DB", "var/arbiter.db")
    clock = lambda: time.time() - EPOCH.timestamp()  # noqa: E731
    svc = Service(store=Store(path, clock=clock), clock=clock)
    if not svc.s.list("proposals"):
        svc.nightly()
        svc.run_jobs()
    return make_app(svc)


app = default_app() if os.environ.get("ARBITER_SERVICE") == "1" else None
