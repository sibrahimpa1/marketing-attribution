"""The identity graph: orders, emails and first-party cookies, joined by evidence.

Every edge says what joined two nodes and how sure that is (checkout 0.99, logged-in session 0.98,
a Klaviyo click that carries the profile id 0.97, IP + user agent 0.55). A node's confidence for an
order is the best product of edge confidences along any path from the order, so one weak link
weakens everything behind it. The resolver only uses touches whose confidence clears the tenant's
merge threshold (0.8 by default): probabilistic links are drawn, never trusted, unless a tenant
approves a lower threshold."""
import heapq
import math

FLOOR = 0.3   # paths weaker than this are not explored at all

KIND_TIER = {"order email": "deterministic", "checkout": "deterministic", "logged-in session": "deterministic",
             "email click (Klaviyo _kx)": "deterministic", "IP + user agent (probabilistic)": "probabilistic"}


class Graph:
    def __init__(self, edges):
        self.adj = {}
        for e in edges:
            for a, b in ((e["a"], e["b"]), (e["b"], e["a"])):
                cur = self.adj.setdefault(a, {}).get(b)
                if cur is None or e["conf"] > cur["conf"]:
                    self.adj[a][b] = {"conf": e["conf"], "kind": e["kind"]}

    def reach(self, start):
        """Best confidence to every node from start, and the edge used to get there."""
        best, via, heap = {start: 1.0}, {}, [(-0.0, start)]
        while heap:
            nl, n = heapq.heappop(heap)
            conf = math.exp(nl)
            if conf < best.get(n, 0) - 1e-12:
                continue
            for m, e in self.adj.get(n, {}).items():
                c = conf * e["conf"]
                if c >= FLOOR and c > best.get(m, 0) + 1e-12:
                    best[m], via[m] = c, (n, e["kind"], e["conf"])
                    heapq.heappush(heap, (math.log(c), m))
        return best, via


def label(node, order_ids=None):
    if node.startswith("ord_"):
        return "order " + node[4:]
    if node.startswith("em_"):
        return "email " + node[3:7] + "…"
    return "cookie " + node[3:9]


def evidence(order, graph, touches_by_cookie, lookback=30):
    """Every touch on any cookie the order reaches, with how sure we are it's the same person."""
    best, via = graph.reach("ord_" + order["id"])
    items = []
    for node, conf in best.items():
        if not node.startswith("ck_"):
            continue
        for t in touches_by_cookie.get(node, []):
            age = order["t"] - t["t"]
            if 0 <= age <= lookback:
                items.append({"id": t["id"], "k": t["kind"], "ch": t["channel"], "src": t["src"], "age": round(age, 3),
                              "conf": round(conf, 3), "dev": node == order["cookie"], "brand": bool(t.get("brand")),
                              "flow": bool(t.get("flow")), "ck": node, "camp": t.get("campaign"), "partner": t.get("partner")})
    items.sort(key=lambda e: (-e["age"], e["id"]))
    nodes = sorted(best)
    sub = {"nodes": [{"id": n, "type": n.split("_")[0], "label": label(n), "conf": round(best[n], 3)} for n in nodes],
           "edges": [{"a": via[n][0], "b": n, "kind": via[n][1], "conf": via[n][2]} for n in nodes if n in via]}
    # extra edges between reached nodes (the graph is not a tree)
    seen = {(e["a"], e["b"]) for e in sub["edges"]} | {(e["b"], e["a"]) for e in sub["edges"]}
    for a in nodes:
        for b, e in graph.adj.get(a, {}).items():
            if b in best and (a, b) not in seen and a < b:
                sub["edges"].append({"a": a, "b": b, "kind": e["kind"], "conf": e["conf"]})
                seen |= {(a, b), (b, a)}
    return items, sub


def audit_probabilistic(orders, graph):
    """Of the probabilistic links between two cookies we can each pin to an email deterministically,
    how many join the same person? This is the precision a lower merge threshold would rely on."""
    owner = {}
    for o in orders:
        best, _ = graph.reach("ord_" + o["id"])
        for n, c in best.items():
            if n.startswith("ck_") and c >= 0.95:
                owner.setdefault(n, set()).add(o["email"])
    right = wrong = 0
    for a, nbrs in graph.adj.items():
        for b, e in nbrs.items():
            if a < b and e["kind"].startswith("IP") and a in owner and b in owner:
                if owner[a] & owner[b]:
                    right += 1
                else:
                    wrong += 1
    n = right + wrong
    return {"checked": n, "same_person": right, "strangers": wrong, "precision": round(right / n, 3) if n else None}
