"""The demo page re-resolves every order in the browser after each approval. Same configs, same answers."""
import json
import shutil
import subprocess
import tempfile
from pathlib import Path

import pytest

from arbiter import learn, resolve, score
from arbiter.data import CHANNELS, SURVEY_OPTIONS
from arbiter.pipeline import all_tenants
from arbiter.sitebuild import compact_order

HERE = Path(__file__).parent


def cases(T):
    out = []
    for tid, t in T.items():
        cfg = resolve.DEFAULT_CONFIG
        props = learn.learner(t)
        out.append({"tenant": tid, "cfg": cfg})
        for p in props:
            out.append({"tenant": tid, "cfg": cfg, "proposal": p})
            if learn.evaluate(t, cfg, p)["ok"]:
                cfg = learn.apply(cfg, p["change"])
                out.append({"tenant": tid, "cfg": cfg})
        out.append({"tenant": tid, "cfg": dict(resolve.DEFAULT_CONFIG, identity_threshold=0.5, view_weight={"meta": 0.0, "reddit": 0.35})})
        out.append({"tenant": tid, "cfg": dict(cfg, claims_as_evidence=["meta", "google"], survey_trust=False, lookback_days=7)})
    return out


@pytest.mark.skipif(not shutil.which("node"), reason="needs Node.js")
def test_browser_engine_matches_python():
    T = all_tenants()
    cs = cases(T)
    data = {"meta": {"survey_options": SURVEY_OPTIONS, "channels": CHANNELS,
                     "guard": {"min_gain": score.MIN_GAIN, "max_loss": score.MAX_LOSS, "min_link_precision": score.MIN_LINK_PRECISION, "ceiling": score.CEILING}},
            "tenants": {tid: {"orders": [compact_order(o) for o in t["orders"]], "tests": t["tests"], "link_audit": t["link_audit"]} for tid, t in T.items()},
            "cases": cs}
    with tempfile.NamedTemporaryFile("w", suffix=".json", delete=False) as f:
        json.dump(data, f)
    js = json.loads(subprocess.run(["node", str(HERE / "parity.js"), f.name], capture_output=True, text=True, check=True).stdout)
    assert len(js) == len(cs) > 20
    for c, j in zip(cs, js):
        t = T[c["tenant"]]
        res = resolve.run(t["orders"], c["cfg"])
        assert [r["credit"] for r in res] == j["credit"]
        assert [r["rule"] for r in res] == j["rule"]
        assert [[s["out"] for s in r["steps"]] for r in res] == j["outs"]
        assert score.truth(t["orders"], res) == j["truth"]
        assert score.backtest(t["orders"], c["cfg"], t["tests"]) == j["backtest"]
        if "proposal" in c:
            e = learn.evaluate(t, c["cfg"], c["proposal"])
            assert {"ok": e["ok"], "n": len(e["reasons"])} == j["guard"], c["proposal"]["id"]
