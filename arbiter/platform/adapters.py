"""Integration adapters. Each integration is an interface with two implementations: a mock that
records calls and can be told to fail (for the demo, tests and failure drills), and a live client
that needs the client's credentials from the environment. Live clients are thin on purpose: the
product logic never knows which one it has."""
import os


class NotConfigured(RuntimeError):
    pass


class Adapter:
    name = "adapter"
    env = ()  # environment variables the live client needs

    def status(self):
        return {"name": self.name, "mode": "mock", "configured": True, "calls": 0}


class Mock(Adapter):
    """Records every call. fail_next(n, error) makes the next n calls raise, for retry drills."""

    def __init__(self, name, responses=None):
        self.name, self.calls, self.responses, self._fail = name, [], responses or {}, []

    def fail_next(self, n=1, error=ConnectionError("upstream timeout")):
        self._fail += [error] * n

    def call(self, op, **kw):
        self.calls.append({"op": op, **kw})
        if self._fail:
            raise self._fail.pop(0)
        r = self.responses.get(op)
        return r(**kw) if callable(r) else (r if r is not None else {"ok": True, "op": op})

    def status(self):
        return {"name": self.name, "mode": "mock", "configured": True, "calls": len(self.calls)}


class Live(Adapter):
    """Base for a real client: refuses to run until its credentials are set."""

    def __init__(self, name, env):
        self.name, self.env = name, tuple(env)

    def missing(self):
        return [e for e in self.env if not os.environ.get(e)]

    def call(self, op, **kw):
        if self.missing():
            raise NotConfigured(f"{self.name}: set {', '.join(self.missing())}")
        return self.request(op, **kw)

    def request(self, op, **kw):
        raise NotConfigured(f"{self.name}: no live client in this repository")

    def status(self):
        return {"name": self.name, "mode": "live", "configured": not self.missing(), "needs": list(self.env)}


def pick(name, env, mock, live_cls=None):
    """The mock, unless ARBITER_LIVE=1. Live mode never falls back to a mock: without a client or its
    credentials every call fails with NotConfigured, so made-up rows can't pass for a store's data."""
    if os.environ.get("ARBITER_LIVE") == "1":
        return (live_cls or Live)(name, env)
    return mock
