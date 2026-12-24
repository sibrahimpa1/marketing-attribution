"""Background jobs. Enqueue with an idempotency key and the same work is never queued twice.
A worker runs due jobs; a failure is retried with exponential backoff until max_attempts, then it
is parked as dead for a person to retry or drop from the admin view. Errors that can't succeed
on retry (bad input, permission) raise Permanent and go straight to dead.

A running job holds a lease. If its worker dies, the lease runs out and the next worker takes the job
again, so handlers must be safe to repeat. A worker that comes back after losing its lease can't
write its result."""
import json
import logging
import re
import traceback

log = logging.getLogger("jobs")


SECRET = re.compile(r"(?i)(bearer\s+|(?:api[_-]?key|token|secret|password|authorization)[\"']?\s*[=:]\s*[\"']?)[^\s\"',&]+|\b(?:sk|pk|shpat|EAA)[-_A-Za-z0-9]{12,}")


def redact(text, limit=300):
    """An upstream error may echo a credential. Stored and logged errors never do."""
    return SECRET.sub(lambda m: (m.group(1) or "") + "[redacted]", str(text))[:limit]


class Permanent(Exception):
    """Retrying won't help."""


class Jobs:
    def __init__(self, store, audit=None, base_delay=30.0, lease=300.0, max_delay=6 * 3600.0):
        self.s, self.audit, self.base_delay, self.handlers = store, audit, base_delay, {}
        self.lease, self.max_delay = lease, max_delay

    def handler(self, kind):
        def wrap(fn):
            self.handlers[kind] = fn
            return fn
        return wrap

    def enqueue(self, kind, payload, key=None, max_attempts=4, delay=0.0):
        now = self.s.clock()
        with self.s.tx():
            if key:
                row = self.s.x("SELECT id, status FROM jobs WHERE idempotency_key=?", (key,)).fetchone()
                if row:
                    return {"id": row["id"], "status": row["status"], "duplicate": True}
            cur = self.s.x("INSERT INTO jobs (kind, payload, idempotency_key, status, max_attempts, run_after, created_at) VALUES (?,?,?,?,?,?,?)",
                           (kind, json.dumps(payload), key, "queued", max_attempts, now + delay, now))
            return {"id": cur.lastrowid, "status": "queued", "duplicate": False}

    def get(self, job_id):
        r = self.s.x("SELECT * FROM jobs WHERE id=?", (job_id,)).fetchone()
        return None if r is None else self._row(r)

    def _row(self, r):
        d = dict(r)
        d["payload"] = json.loads(d["payload"])
        d["result"] = json.loads(d["result"]) if d["result"] else None
        return d

    def list(self, status=None, limit=200, tenant=None):
        q, a = "SELECT * FROM jobs WHERE 1=1", []
        if status:
            q, a = q + " AND status=?", a + [status]
        if tenant:
            q, a = q + " AND json_extract(payload,'$.tenant')=?", a + [tenant]
        return [self._row(r) for r in self.s.x(q + " ORDER BY id DESC LIMIT ?", a + [limit]).fetchall()]

    def counts(self):
        return {r[0]: r[1] for r in self.s.x("SELECT status, COUNT(*) FROM jobs GROUP BY status")}

    def run_due(self, limit=100):
        """Run every job that is due now. Returns what happened, for logs and tests."""
        done = []
        for _ in range(limit):
            now = self.s.clock()
            with self.s.tx():
                self._reclaim(now)
                r = self.s.x("SELECT * FROM jobs WHERE status IN ('queued','retry') AND run_after<=? ORDER BY run_after, id LIMIT 1", (now,)).fetchone()
                if not r:
                    break
                self.s.x("UPDATE jobs SET status='running', attempts=attempts+1, lease_until=? WHERE id=?", (now + self.lease, r["id"]))
            job = self._row(r)
            job["attempts"] += 1
            done.append(self._run(job))
        return done

    def _reclaim(self, now):
        """Jobs whose worker died mid-run go back to the queue, or to dead once their tries are used up."""
        for r in self.s.x("SELECT id, kind, attempts, max_attempts FROM jobs WHERE status='running' AND COALESCE(lease_until,0)<=?", (now,)).fetchall():
            status = "dead" if r["attempts"] >= r["max_attempts"] else "retry"
            self.s.x("UPDATE jobs SET status=?, last_error='worker stopped mid-run', run_after=? WHERE id=?", (status, now, r["id"]))
            if status == "dead" and self.audit:
                self.audit.record("system", "job.dead", f"job:{r['id']}", {"kind": r["kind"], "error": "worker stopped mid-run"})

    def _finish(self, job, sql, args):
        """Write the outcome only if this run still owns the job."""
        return self.s.x("UPDATE jobs SET " + sql + " WHERE id=? AND status='running' AND attempts=?", args + (job["id"], job["attempts"])).rowcount == 1

    def _run(self, job):
        fn = self.handlers.get(job["kind"])
        try:
            if fn is None:
                raise Permanent(f"no handler for {job['kind']}")
            result = fn(job["payload"], job)
            if not self._finish(job, "status='done', result=?, last_error=NULL, finished_at=?", (json.dumps(result), self.s.clock())):
                return {"id": job["id"], "status": "lost"}
            log.info("job done", extra={"ctx": {"job": job["id"], "kind": job["kind"], "attempt": job["attempts"]}})
            return {"id": job["id"], "status": "done"}
        except Exception as e:  # noqa: BLE001 - every failure is recorded on the job
            permanent = isinstance(e, Permanent) or job["attempts"] >= job["max_attempts"]
            status = "dead" if permanent else "retry"
            delay = min(self.max_delay, self.base_delay * (2 ** (job["attempts"] - 1)))
            e_text = redact(e)
            if not self._finish(job, "status=?, last_error=?, run_after=?", (status, f"{type(e).__name__}: {e_text}", self.s.clock() + delay)):
                return {"id": job["id"], "status": "lost"}
            log.warning("job failed", extra={"ctx": {"job": job["id"], "kind": job["kind"], "attempt": job["attempts"], "status": status, "error": e_text}})
            if status == "dead" and self.audit:
                self.audit.record("system", "job.dead", f"job:{job['id']}", {"kind": job["kind"], "error": e_text})
            if not isinstance(e, (Permanent, ConnectionError, TimeoutError, RuntimeError, ValueError, KeyError)):
                log.debug(traceback.format_exc())
            return {"id": job["id"], "status": status, "error": e_text}

    def retry(self, job_id, actor="system"):
        with self.s.tx():
            hit = self.s.x("UPDATE jobs SET status='queued', run_after=?, attempts=0 WHERE id=? AND status='dead'", (self.s.clock(), job_id)).rowcount
            if hit and self.audit:
                self.audit.record(actor, "job.retry", f"job:{job_id}")
        return bool(hit)

    def drop(self, job_id, actor="system"):
        self.s.x("UPDATE jobs SET status='dropped', finished_at=? WHERE id=? AND status IN ('dead','queued','retry')", (self.s.clock(), job_id))
        if self.audit:
            self.audit.record(actor, "job.drop", f"job:{job_id}")
