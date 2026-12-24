"""Roles, permissions and signed access tokens. A request carries a token that names a user; the user
has one role; each action names the roles allowed to do it. Swap Tokens for your identity provider's
JWT check in production."""
import base64
import binascii
import hashlib
import hmac
import json


class Unauthorized(Exception):
    pass


class Tokens:
    """HMAC-SHA256 over the user and an expiry. The signature is compared in constant time, before the
    payload is read."""

    def __init__(self, secret, clock):
        if len(secret or "") < 32:
            raise ValueError("ARBITER_AUTH_SECRET must be at least 32 characters")
        self.key, self.clock = secret.encode(), clock

    def _sign(self, body):
        return hmac.new(self.key, body.encode(), hashlib.sha256).hexdigest()

    def issue(self, uid, ttl=12 * 3600):
        body = base64.urlsafe_b64encode(json.dumps({"u": uid, "exp": int(self.clock() + ttl)}).encode()).decode().rstrip("=")
        return body + "." + self._sign(body)

    def verify(self, token):
        body, _, sig = (token or "").partition(".")
        if not hmac.compare_digest(self._sign(body).encode(), sig.encode("utf-8", "replace")):
            raise Unauthorized("invalid token")
        try:
            d = json.loads(base64.urlsafe_b64decode(body + "=" * (-len(body) % 4)))
        except (binascii.Error, ValueError):
            raise Unauthorized("invalid token")
        if d["exp"] <= self.clock():
            raise Unauthorized("token expired")
        return d["u"]


class Forbidden(Exception):
    pass


class Roles:
    def __init__(self, users, permissions):
        self.users, self.permissions = users, permissions  # users: {id: {name, role}}, permissions: {action: [roles]}

    def user(self, user_id):
        if user_id not in self.users:
            raise Forbidden("unknown user")
        return dict(self.users[user_id], id=user_id)

    def can(self, user_id, action):
        return user_id in self.users and self.users[user_id]["role"] in self.permissions.get(action, [])

    def require(self, user_id, action):
        u = self.user(user_id)
        if u["role"] not in self.permissions.get(action, []):
            allowed = ", ".join(self.permissions.get(action, [])) or "nobody"
            raise Forbidden(f"{u['name']} ({u['role']}) can't {action}; allowed: {allowed}")
        return u

    def matrix(self):
        roles = sorted({u["role"] for u in self.users.values()})
        return {"roles": roles, "actions": {a: [r in rs for r in roles] for a, rs in self.permissions.items()}}
