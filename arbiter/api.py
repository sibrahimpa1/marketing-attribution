"""The Arbiter API (FastAPI). Every route names a tenant and every request carries a signed token.

    pip install -r requirements-service.txt
    export ARBITER_SERVICE=1 ARBITER_AUTH_SECRET=$(openssl rand -hex 32)
    uvicorn arbiter.api:app --port 8000
    curl -H "Authorization: Bearer $(python -m arbiter token dana)" localhost:8000/api/tenants

`python -m arbiter worker` runs the jobs. /healthz says the process is up, /readyz that it can serve."""
from __future__ import annotations

import logging
import os
import time
import uuid
from typing import Any, Dict, List, Optional

from fastapi import Body, Depends, FastAPI, Header, HTTPException, Request
from fastapi.responses import JSONResponse, PlainTextResponse
from pydantic import BaseModel, Field

from .cases import to_csv
from .payouts import csv_rows
from .platform.auth import Forbidden, Tokens, Unauthorized
from .platform.store import Conflict, Store
from .service import Service, _clean

log = logging.getLogger("api")
MAX_BODY = 256 * 1024
HEADERS = {"X-Content-Type-Options": "nosniff", "X-Frame-Options": "DENY", "Referrer-Policy": "no-referrer", "Cache-Control": "no-store",
           "Content-Security-Policy": "default-src 'none'; frame-ancestors 'none'"}


class Reject(BaseModel):
    note: str = Field("", max_length=500)


class Approve(BaseModel):
    version: Optional[int] = Field(None, ge=1)


class Revert(BaseModel):
    version: int = Field(..., ge=1)


class OpenCase(BaseModel):
    order: str = Field(..., max_length=40)
    channel: str = Field(..., max_length=20)
    partner: Optional[str] = Field(None, max_length=40)
    note: str = Field("", max_length=500)


class Scope(BaseModel):
    partner: Optional[str] = Field(None, max_length=40)
    days: int


class Ruling(BaseModel):
    outcome: str = Field(..., max_length=20)
    reason: str = Field(..., max_length=500)
    version: int
    precedent: Optional[Scope] = None


class Statement(BaseModel):
    partner: str = Field(..., max_length=40)
    text: str = Field(..., max_length=200_000)
    open_cases: bool = False


class CloseMonth(BaseModel):
    digest: str = Field(..., max_length=64)


class Budget(BaseModel):
    budget: Optional[float] = None
    move: float = 0.4
    locks: List[str] = Field(default_factory=list, max_length=3)
    spend: Optional[Dict[str, float]] = None


class NewPlan(BaseModel):
    spend: Dict[str, float]
    budget: float
    basis: str = Field(..., max_length=20)
    move: float = 0.4


class NewTest(BaseModel):
    channel: str = Field(..., max_length=20)
    share: float = 0.3
    weeks: int = 6


class Drop(BaseModel):
    states: List[str] = Field(..., min_length=1, max_length=48)


class Close(BaseModel):
    accept: bool
    note: str = Field("", max_length=500)


class Guarded:
    """Security headers on every response, and a body limit that also holds for chunked requests."""

    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http":
            return await self.app(scope, receive, send)
        seen, started, over = 0, False, False

        async def limited():
            nonlocal seen, over
            m = await receive()
            seen += len(m.get("body", b""))
            if seen > MAX_BODY:
                over = True
                raise TooLarge()
            return m

        async def secured(m):
            nonlocal started
            if m["type"] == "http.response.start":
                started = True
                if over:
                    m["status"] = 413          # the framework turns a failed body read into a 400
                have = {k.lower() for k, _ in m["headers"]}
                m["headers"] = list(m["headers"]) + [(k.lower().encode(), v.encode()) for k, v in HEADERS.items() if k.lower().encode() not in have]
            await send(m)
        length = dict(scope["headers"]).get(b"content-length", b"0")
        try:
            if not length.isdigit() or int(length) > MAX_BODY:
                raise TooLarge()
            await self.app(scope, limited, secured)
        except TooLarge:
            if not started:
                await JSONResponse({"detail": "Request body too large."}, 413)(scope, receive, secured)


class TooLarge(Exception):
    pass


def make_app(svc: Service, tokens: Optional[Tokens] = None, dev_auth: bool = False) -> FastAPI:
    """dev_auth trusts an X-User header instead of a token. For local work and tests only."""
    if tokens is None and not dev_auth:
        raise RuntimeError("no way to sign in: pass tokens, or dev_auth=True on your own machine")
    app = FastAPI(title="Arbiter", version="2.0", description="Marketing attribution with a credit trail per order.")
    chain = {"at": None, "ok": None}

    def caller(authorization: str = Header(""), x_user: str = Header("")) -> str:
        if dev_auth and x_user:
            uid = x_user
        elif tokens and authorization[:7].lower() == "bearer ":
            uid = tokens.verify(authorization[7:].strip())
        else:
            raise Unauthorized("sign in first")
        if uid not in svc.roles.users:
            raise Unauthorized("unknown user")
        return uid

    def on(status, detail=None):
        async def handle(request: Request, e: Exception):
            return JSONResponse({"detail": detail or str(e)}, status, headers={"WWW-Authenticate": "Bearer"} if status == 401 else None)
        return handle
    app.add_exception_handler(Unauthorized, on(401))
    app.add_exception_handler(Forbidden, on(403))
    app.add_exception_handler(KeyError, on(404, "Not found."))
    app.add_exception_handler(ValueError, on(409))
    app.add_exception_handler(Conflict, on(409))

    @app.exception_handler(Exception)
    async def broken(request: Request, e: Exception):
        ref = uuid.uuid4().hex[:12]
        log.error("unhandled error", exc_info=e, extra={"ctx": {"ref": ref, "path": request.url.path}})
        return JSONResponse({"detail": "Something went wrong on our side.", "ref": ref}, 500, headers=HEADERS)

    app.add_middleware(Guarded)

    @app.get("/healthz")
    def healthz():
        return {"ok": True}

    @app.get("/readyz")
    def readyz():
        try:
            svc.s.x("SELECT 1").fetchone()
        except Exception:  # noqa: BLE001 - any database error means not ready
            raise HTTPException(503, "database unavailable")
        return {"ok": True}

    @app.get("/api/health")
    def health():
        now = time.monotonic()
        if chain["at"] is None or now - chain["at"] > 60:        # walking the whole chain is not free
            chain.update(at=now, ok=svc.audit.verify()["ok"])
        return {"ok": True, "audit_chain": chain["ok"]}

    @app.get("/api/tenants")
    def tenants(who: str = Depends(caller)):
        return [dict(_clean(t), role=svc.roles.role(who, t["id"])) for t in svc.tenants_for(who)]

    @app.get("/api/t/{tid}/channels")
    def channels(tid: str, who: str = Depends(caller)):
        return svc.channels(who, tid)

    @app.get("/api/t/{tid}/orders/{oid}/trail")
    def trail(tid: str, oid: str, who: str = Depends(caller)):
        return svc.trail(who, tid, oid)

    @app.get("/api/t/{tid}/proposals")
    def proposals(tid: str, who: str = Depends(caller)):
        return [dict(_clean(p), status=p["_status"], check=p.get("check")) for p in svc.proposals(who, tid)]

    @app.post("/api/t/{tid}/proposals/{pid}/approve")
    def approve(tid: str, pid: str, body: Approve = Body(default=Approve()), who: str = Depends(caller)):
        return svc.decide(who, tid, pid, True, basis=body.version)

    @app.post("/api/t/{tid}/proposals/{pid}/reject")
    def reject(tid: str, pid: str, body: Reject, who: str = Depends(caller)):
        return svc.decide(who, tid, pid, False, body.note)

    @app.get("/api/t/{tid}/cases")
    def case_list(tid: str, who: str = Depends(caller)):
        return svc.cases(who, tid)

    @app.post("/api/t/{tid}/cases", status_code=201)
    def open_case(tid: str, body: OpenCase, who: str = Depends(caller)):
        return svc.open_case(who, tid, body.order, body.channel, body.partner, body.note)

    @app.get("/api/t/{tid}/cases/{cid}")
    def case(tid: str, cid: str, who: str = Depends(caller)):
        return svc.case(who, tid, cid)

    @app.post("/api/t/{tid}/cases/{cid}/rule")
    def rule(tid: str, cid: str, body: Ruling, who: str = Depends(caller)):
        return svc.rule(who, tid, cid, body.outcome, body.reason, body.version, body.precedent and {"partner": body.precedent.partner, "days": body.precedent.days})

    @app.post("/api/t/{tid}/cases/{cid}/withdraw")
    def withdraw(tid: str, cid: str, who: str = Depends(caller)):
        return svc.withdraw(who, tid, cid)

    @app.post("/api/t/{tid}/statements")
    def statement(tid: str, body: Statement, who: str = Depends(caller)):
        return svc.statement(who, tid, body.partner, body.text, body.open_cases)

    @app.get("/api/t/{tid}/payouts")
    def payouts(tid: str, who: str = Depends(caller)):
        return svc.payouts(who, tid)

    @app.get("/api/t/{tid}/payouts/{month}")
    def payout(tid: str, month: str, who: str = Depends(caller)):
        return svc.payout(who, tid, month)

    @app.get("/api/t/{tid}/payouts/{month}/{partner}.csv")
    def payout_csv(tid: str, month: str, partner: str, who: str = Depends(caller)):
        s = next((s for s in svc.payout(who, tid, month)["statements"] if s["code"] == partner), None)
        if s is None:
            raise KeyError(partner)
        return PlainTextResponse(to_csv(*csv_rows(month, s)), media_type="text/csv")

    @app.post("/api/t/{tid}/payouts/{month}/close")
    def close_month(tid: str, month: str, body: CloseMonth, who: str = Depends(caller)):
        return svc.close_month(who, tid, month, body.digest)

    @app.post("/api/t/{tid}/payouts/{month}/reopen")
    def reopen_month(tid: str, month: str, who: str = Depends(caller)):
        return svc.reopen_month(who, tid, month)

    @app.post("/api/t/{tid}/budget")
    def budget(tid: str, body: Budget = Body(default=Budget()), who: str = Depends(caller)):
        return svc.budget(who, tid, body.budget, body.move, body.locks, body.spend)

    @app.get("/api/t/{tid}/plans")
    def plans(tid: str, who: str = Depends(caller)):
        return svc.plans(who, tid)

    @app.post("/api/t/{tid}/plans", status_code=201)
    def approve_plan(tid: str, body: NewPlan, who: str = Depends(caller)):
        return svc.approve_plan(who, tid, body.spend, body.budget, body.basis, body.move)

    @app.get("/api/t/{tid}/plans/{pid}.csv")
    def plan_csv(tid: str, pid: str, who: str = Depends(caller)):
        p = next((p for p in svc.plans(who, tid) if p["id"] == pid), None)
        if p is None:
            raise KeyError(pid)
        return PlainTextResponse(to_csv(["channel", "weekly_spend_now", "weekly_spend_plan"], [[c, p["was"][c], v] for c, v in p["spend"].items()]), media_type="text/csv")

    @app.get("/api/t/{tid}/tests")
    def tests(tid: str, who: str = Depends(caller)):
        return svc.tests(who, tid)

    @app.post("/api/t/{tid}/tests/design")
    def design(tid: str, body: NewTest, who: str = Depends(caller)):
        return svc.design_test(who, tid, body.channel, body.share, body.weeks)

    @app.post("/api/t/{tid}/tests", status_code=201)
    def start_test(tid: str, body: NewTest, who: str = Depends(caller)):
        return svc.start_test(who, tid, body.channel, body.share, body.weeks)

    @app.get("/api/t/{tid}/tests/{xid}")
    def read_test(tid: str, xid: str, who: str = Depends(caller)):
        return svc.read_test(who, tid, xid)

    @app.post("/api/t/{tid}/tests/{xid}/drop")
    def drop_states(tid: str, xid: str, body: Drop, who: str = Depends(caller)):
        return svc.drop_states(who, tid, xid, body.states)

    @app.post("/api/t/{tid}/tests/{xid}/close")
    def close_test(tid: str, xid: str, body: Close, who: str = Depends(caller)):
        return svc.close_test(who, tid, xid, body.accept, body.note)

    @app.get("/api/t/{tid}/config")
    def config(tid: str, who: str = Depends(caller)):
        svc.roles.require(who, tid, "read", svc.audit)
        return svc.config(tid)

    @app.get("/api/t/{tid}/configs")
    def configs(tid: str, who: str = Depends(caller)):
        svc.roles.require(who, tid, "read", svc.audit)
        return [_clean(c) for c in svc.s.list("configs") if c["tenant"] == tid]

    @app.post("/api/t/{tid}/config/revert")
    def revert(tid: str, body: Revert, who: str = Depends(caller)):
        return svc.revert(who, tid, body.version)

    @app.post("/api/t/{tid}/stores/{sid}/onboard/{step}")
    def onboard(tid: str, sid: str, step: str, body: Dict[str, Any] = Body(default={}), who: str = Depends(caller)):
        return svc.onboard(who, tid, sid, step, body)

    @app.post("/api/t/{tid}/learn", status_code=202)
    def learn(tid: str, who: str = Depends(caller)):
        return svc.learn(who, tid)

    @app.get("/api/t/{tid}/jobs")
    def jobs(tid: str, who: str = Depends(caller)):
        return svc.jobs_for(who, tid)

    @app.post("/api/t/{tid}/jobs/{jid}/retry")
    def retry(tid: str, jid: int, who: str = Depends(caller)):
        return svc.retry(who, tid, jid)

    @app.get("/api/t/{tid}/audit")
    def audit(tid: str, who: str = Depends(caller)):
        return svc.audit_for(who, tid)

    @app.post("/api/worker/run")
    def worker(who: str = Depends(caller)):
        """Run due jobs now. Job results span tenants, so only the platform operator may."""
        if "*" not in svc.roles.users[who]["memberships"]:
            raise Forbidden("only the platform operator runs the worker")
        return svc.run_jobs()

    return app


def open_service():
    from .service import EPOCH
    clock = lambda: time.time() - EPOCH.timestamp()  # noqa: E731
    return Service(store=Store(os.environ.get("ARBITER_DB", "var/arbiter.db"), clock=clock), clock=clock)


def default_app():
    dev = os.environ.get("ARBITER_DEV_AUTH") == "1"
    secret = os.environ.get("ARBITER_AUTH_SECRET", "")
    if not secret and not dev:
        raise SystemExit("Set ARBITER_AUTH_SECRET (openssl rand -hex 32), or ARBITER_DEV_AUTH=1 on your own machine.")
    return make_app(open_service(), Tokens(secret, time.time) if secret else None, dev_auth=dev)


app = default_app() if os.environ.get("ARBITER_SERVICE") == "1" else None
