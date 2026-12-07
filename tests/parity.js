// Runs web/engine.js on the cases Python wrote and prints what it decides.
const fs = require("fs"), path = require("path");
require(path.join(__dirname, "..", "web", "engine.js"));
const E = globalThis.ArbiterEngine;
const input = JSON.parse(fs.readFileSync(process.argv[2], "utf8"));
E.init(input.meta);
const out = input.cases.map(c => {
  const t = input.tenants[c.tenant];
  const res = E.run(t.orders, c.cfg);
  const r = { credit: res.map(x => x.credit), rule: res.map(x => x.rule), outs: res.map(x => x.steps.map(s => s.out)),
              truth: E.truth(t.orders, res), backtest: E.backtest(t.orders, c.cfg, t.tests) };
  if (c.proposal) { const e = E.evaluate(t, c.cfg, c.proposal); r.guard = { ok: e.ok, n: e.reasons.length }; }
  return r;
});
process.stdout.write(JSON.stringify(out));
