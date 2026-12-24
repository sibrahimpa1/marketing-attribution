"""Append-only audit log. Each entry carries the hash of the one before it, so editing or deleting
any past entry breaks every hash after it and verify() names the first broken entry."""
import hashlib
import json

GENESIS = "0" * 64


def _hash(prev, at, actor, role, action, target, detail):
    raw = json.dumps([prev, round(at, 6), actor, role, action, target, detail], sort_keys=True, ensure_ascii=False)
    return hashlib.sha256(raw.encode()).hexdigest()


class Audit:
    def __init__(self, store):
        self.s = store

    def record(self, actor, action, target=None, detail=None, role=None):
        with self.s.tx():
            last = self.s.x("SELECT hash FROM audit ORDER BY seq DESC LIMIT 1").fetchone()
            prev = last[0] if last else GENESIS
            at = self.s.clock()
            d = json.dumps(detail or {}, sort_keys=True, ensure_ascii=False)
            h = _hash(prev, at, actor, role, action, target, d)
            self.s.x("INSERT INTO audit (at, actor, role, action, target, detail, prev_hash, hash) VALUES (?,?,?,?,?,?,?,?)",
                     (at, actor, role, action, target, d, prev, h))
            return h

    def entries(self, target=None, limit=200, under=None, jobs_of=None):
        """under: targets equal to one of these, or below one of them ("lumen" covers "lumen:brand-nav",
        never "lumen-eu"). jobs_of adds the jobs of one tenant. The filter runs before the limit, so a busy tenant can't push out a quiet one."""
        q, a = "SELECT * FROM audit", []
        if target:
            q, a = q + " WHERE target=?", [target]
        elif under is not None:
            under = list(under)
            if not under:
                return []
            q += " WHERE " + " OR ".join(["target=? OR substr(target,1,?)=?"] * len(under))
            for u in under:
                a += [u, len(u) + 1, u + ":"]
            if jobs_of:
                q += " OR target IN (SELECT 'job:' || id FROM jobs WHERE json_extract(payload,'$.tenant')=?)"
                a.append(jobs_of)
        rows = self.s.x(q + " ORDER BY seq DESC LIMIT ?", a + [limit]).fetchall()
        return [dict(r, detail=json.loads(r["detail"])) for r in rows]

    def verify(self):
        prev = GENESIS
        for r in self.s.x("SELECT * FROM audit ORDER BY seq").fetchall():
            if r["prev_hash"] != prev or _hash(prev, r["at"], r["actor"], r["role"], r["action"], r["target"], r["detail"]) != r["hash"]:
                return {"ok": False, "broken_at": r["seq"]}
            prev = r["hash"]
        return {"ok": True, "broken_at": None}
