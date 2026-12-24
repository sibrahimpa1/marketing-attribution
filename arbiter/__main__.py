"""python -m arbiter demo | service | site | worker | token <user>"""
import logging
import sys

from . import learn, resolve, score
from .data import CHANNEL_LABEL, CHANNELS
from .pipeline import all_tenants


def demo():
    print("Arbiter on synthetic data with the true cause of every order planted.\n")
    worst = 100.0
    for tid, t in all_tenants().items():
        O = t["orders"]
        cfg = resolve.DEFAULT_CONFIG
        v1 = score.truth(O, resolve.run(O, cfg))
        lc = score.last_click_truth(O)
        print(f"{t['tenant']['name']}: {len(O)} orders, {len(t['claims'])} platform claims ({len(t['claims']) / len(O):.2f}x)")
        print(f"  last click        {lc['accuracy']:5.1f}% right   channel error {lc['misallocated']:5.1f} pts")
        print(f"  Arbiter v1        {v1['accuracy']:5.1f}% right   channel error {v1['misallocated']:5.1f} pts")
        for p in learn.learner(t):
            e = learn.evaluate(t, cfg, p)
            verdict = "approve" if e["ok"] else "BLOCKED"
            print(f"    {verdict:8} {p['id']:<16} {e['reasons'][0]}")
            if e["ok"]:
                cfg = learn.apply(cfg, p["change"])
        res = resolve.run(O, cfg)
        now = score.truth(O, res)
        print(f"  Arbiter v{cfg['version']:<2}       {now['accuracy']:5.1f}% right   channel error {now['misallocated']:5.1f} pts")
        tot = score.totals(res)
        print("  credit: " + ", ".join(f"{CHANNEL_LABEL[c]} {tot[c]:.0f}" for c in CHANNELS) + "\n")
        worst = min(worst, now["accuracy"] - lc["accuracy"])
    return 0 if worst > 0 else 1


def main(argv):
    logging.disable(logging.WARNING)
    cmd = argv[0] if argv else "demo"
    if cmd == "demo":
        return demo()
    if cmd == "service":
        from .service import demo_run
        svc = demo_run()
        for l in svc.log:
            print(f"{l['at']}  {l['who']:<5} {'ok ' if l['ok'] else 'NO '} {l['what']}" + ("" if l["ok"] else f"  ({l['error'][:110]})"))
        print("jobs:", svc.jobs.counts(), "· audit chain:", "intact" if svc.audit.verify()["ok"] else "BROKEN")
        return 0
    if cmd == "site":
        from . import sitebuild
        print("wrote", sitebuild.build())
        return 0
    if cmd == "worker":
        logging.disable(logging.NOTSET)
        from . import worker
        return worker.main()
    if cmd == "token" and len(argv) == 2:
        import os
        import time
        from .data import USERS
        from .platform.auth import Tokens
        if argv[1] not in USERS:
            print("unknown user; one of: " + ", ".join(USERS), file=sys.stderr)
            return 1
        print(Tokens(os.environ.get("ARBITER_AUTH_SECRET", ""), time.time).issue(argv[1]))
        return 0
    print(__doc__)
    return 2


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
