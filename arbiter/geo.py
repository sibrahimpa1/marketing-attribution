"""Geo tests: switch a channel off in some states and see how many orders go missing.

design() picks the states, measures how much the comparison wobbles when nothing is switched off, and says
what the test could detect before anyone spends money on it. readout() estimates the lift, checks that the
test ran as planned, and refuses to conclude when it didn't.

web/plan.js is the same code for the browser; tests/test_parity.py holds them together."""
import math

from .data import SAMPLE
from .synth import Rand

# Share of US orders by state, roughly population (millions).
STATES = {"AL": 5.1, "AR": 3.1, "AZ": 7.4, "CA": 39.0, "CO": 5.9, "CT": 3.6, "FL": 22.6, "GA": 11.0, "IA": 3.2, "ID": 2.0, "IL": 12.5, "IN": 6.9, "KS": 2.9, "KY": 4.5,
          "LA": 4.6, "MA": 7.0, "MD": 6.2, "ME": 1.4, "MI": 10.0, "MN": 5.7, "MO": 6.2, "MS": 2.9, "MT": 1.1, "NC": 10.8, "NE": 2.0, "NH": 1.4, "NJ": 9.3, "NM": 2.1,
          "NV": 3.2, "NY": 19.6, "OH": 11.8, "OK": 4.1, "OR": 4.2, "PA": 13.0, "RI": 1.1, "SC": 5.4, "TN": 7.1, "TX": 30.5, "UT": 3.4, "VA": 8.7, "WA": 7.8, "WI": 5.9,
          "WV": 1.8, "WY": 0.6}
PRE = 26          # weeks of history before a test
AHEAD = 8          # weeks a test may run
LENGTHS = (2, 3, 4, 5, 6, 8)
TRIES = 300       # state splits considered, and placebo tests run
DETECT = 2.487    # 95% one-sided confidence, 80% power
Z95 = Z90 = 1.645
MIN_POWER = 0.5
MAX_LEAK = 0.05
MAX_WOBBLE = 0.12


class Mulberry:
    """A small generator that gives the same numbers in Python and JavaScript."""

    def __init__(self, seed):
        self.a = seed & 0xFFFFFFFF

    def next(self):
        self.a = (self.a + 0x6D2B79F5) & 0xFFFFFFFF
        t = self.a
        t = ((t ^ (t >> 15)) * (t | 1)) & 0xFFFFFFFF
        t ^= (t + (((t ^ (t >> 7)) * (t | 61)) & 0xFFFFFFFF)) & 0xFFFFFFFF
        return ((t ^ (t >> 14)) & 0xFFFFFFFF) / 4294967296.0


def table(t):
    """Weekly orders per state: 26 weeks behind us, then 8 as they would turn out with no test running."""
    tn = t["tenant"]
    rng = Rand(tn["seed"] * 31 + 9)
    us = sum(s["orders"] for s in tn["stores"] if s["currency"] == "USD") * SAMPLE / 10.0
    tot = sum(STATES.values())
    names = sorted(STATES)
    taste = {s: math.exp(0.12 * rng.normal()) for s in names}
    drift, season, rows = {s: 0.0 for s in names}, 0.0, {s: [] for s in names}
    for _ in range(PRE + AHEAD):
        season = 0.8 * season + 0.05 * rng.normal()
        for s in names:
            drift[s] = 0.7 * drift[s] + 0.025 * rng.normal()
            mean = us * STATES[s] / tot * taste[s] * math.exp(season + drift[s])
            rows[s].append(max(0, int(math.floor(mean + math.sqrt(mean) * rng.normal() + 0.5))))
    return {"states": names, "weeks": [rows[s] for s in names]}


def total(g, picks, a, b):
    s = 0
    for i in picks:
        s += sum(g["weeks"][i][a:b])
    return s


def split(g, share, rnd, banned=()):
    """A random set of states holding about `share` of past orders."""
    ids = [i for i in range(len(g["states"])) if g["states"][i] not in banned]
    for i in range(len(ids) - 1, 0, -1):
        j = int(rnd.next() * (i + 1))
        ids[i], ids[j] = ids[j], ids[i]
    size = {i: total(g, [i], 0, PRE) for i in ids}
    goal = 0.0
    for i in range(len(g["states"])):
        if g["states"][i] not in banned:
            goal += size[i]
    goal *= share
    out, got = [], 0.0
    for i in ids:
        if got + size[i] <= goal * 1.02:
            out.append(i)
            got += size[i]
    return sorted(out)


def rest(g, picks, banned=()):
    return [i for i in range(len(g["states"])) if i not in picks and g["states"][i] not in banned]


def lift(g, held, control, fit, run, treated=None):
    """Share of orders missing in the held-out states, against what the other states say they should have had."""
    src = treated or g
    ratio = total(g, held, fit[0], fit[1]) / total(g, control, fit[0], fit[1])
    want = ratio * total(src, control, run[0], run[1])
    got = total(src, held, run[0], run[1])
    return (want - got) / want, want, got


def wobble(g, picks, control):
    """How much the weekly ratio between the two groups moved before the test, as a share of the ratio."""
    r = [total(g, picks, w, w + 1) / total(g, control, w, w + 1) for w in range(PRE)]
    m = 0.0
    for v in r:
        m += v
    m /= PRE
    s = 0.0
    for v in r:
        s += (v - m) ** 2
    return math.sqrt(s / (PRE - 1)) / m


def placebo(g, share, weeks, seed, banned=()):
    """The same test run on the past, where nothing was switched off. Its spread is the noise to beat."""
    rnd, vals = Mulberry(seed), []
    for _ in range(TRIES):
        p = split(g, share, rnd, banned)
        vals.append(lift(g, p, rest(g, p, banned), (0, PRE - weeks), (PRE - weeks, PRE))[0])
    s = 0.0
    for v in vals:
        s += v * v
    return math.sqrt(s / len(vals)), vals


def phi(x):
    """Normal distribution function (Abramowitz and Stegun 26.2.17)."""
    k = 1 / (1 + 0.2316419 * abs(x))
    p = 1 - math.exp(-x * x / 2) / 2.5066282746310002 * k * (0.319381530 + k * (-0.356563782 + k * (1.781477937 + k * (-1.821255978 + k * 1.330274429))))
    return p if x >= 0 else 1 - p


def design(g, share, weeks, expected, seed=1):
    """The most stable split of the states, and the chance that it finds an effect of the expected size."""
    rnd, best, held = Mulberry(seed), None, []
    for _ in range(TRIES):
        p = split(g, share, rnd)
        v = wobble(g, p, rest(g, p))
        if best is None or v < best:
            best, held = v, p
    curve = []
    for w in LENGTHS:
        sd = placebo(g, share, w, seed + w)[0]
        curve.append({"weeks": w, "detect": DETECT * sd, "power": phi(expected / sd - Z95)})
    sd = placebo(g, share, weeks, seed + weeks)[0]
    per_week = total(g, held, 0, PRE) / PRE
    power = phi(expected / sd - Z95)
    return {"held": [g["states"][i] for i in held], "share": total(g, held, 0, PRE) / total(g, range(len(g["states"])), 0, PRE), "weeks": weeks, "wobble": best,
            "sd": sd, "detect": DETECT * sd, "power": power, "curve": curve, "missing": expected * per_week * weeks, "ok": power >= MIN_POWER,
            "why": "" if power >= MIN_POWER else "the effect would be lost in the noise"}


def outcome(g, held, weeks, effect, leaks=None):
    """What the store would record: held-out states lose the channel's share of orders, less where ads kept running."""
    leaks = leaks or {}
    out = []
    for i, name in enumerate(g["states"]):
        row = list(g["weeks"][i])
        if name in held:
            for w in range(PRE, PRE + weeks):
                row[w] = int(math.floor(row[w] * (1 - effect * (1 - leaks.get(name, 0.0))) + 0.5))
        out.append(row)
    return {"states": g["states"], "weeks": out}


def readout(g, seen, held, weeks, seed=1, leaks=None, drop=()):
    """g: the history. seen: what was recorded during the test. leaks: share of normal ad spend that still ran
    in a held-out state. drop: states left out of the analysis."""
    leaks = {s: v for s, v in (leaks or {}).items() if s not in drop}
    idx = [g["states"].index(s) for s in held if s not in drop]
    control = [i for i in range(len(g["states"])) if g["states"][i] not in held]
    est, want, got = lift(g, idx, control, (0, PRE), (PRE, PRE + weeks), seen)
    share = total(g, idx, 0, PRE) / total(g, range(len(g["states"])), 0, PRE)
    sd, vals = placebo(g, share, weeks, seed + 77, drop)
    beat = 0
    for v in vals:
        beat += 1 if abs(v) >= abs(est) else 0
    leaked = [s for s in sorted(leaks) if s in held and leaks[s] > MAX_LEAK]
    drift = wobble(g, idx, control)
    checks = [{"id": "leak", "ok": not leaked, "text": "ads kept running in " + ", ".join(leaked) if leaked else "ads were off in every held-out state"},
              {"id": "fit", "ok": drift <= MAX_WOBBLE, "text": "the two groups moved together before the test" if drift <= MAX_WOBBLE else "the two groups drifted apart before the test"},
              {"id": "size", "ok": len(idx) >= 3, "text": str(len(idx)) + " states held out"}]
    ratio = total(g, idx, 0, PRE) / total(g, control, 0, PRE)
    series = [{"got": total(seen, idx, w, w + 1), "want": ratio * total(seen, control, w, w + 1)} for w in range(PRE - 12, PRE + weeks)]
    return {"lift": est, "ci": Z90 * sd, "want": want, "got": got, "p": (beat + 1) / (len(vals) + 1), "checks": checks, "leaked": leaked, "ok": all(c["ok"] for c in checks),
            "series": series, "placebo": vals}
