// Runs web/engine.js on the cases Python wrote and prints what it decides.
const fs = require("fs"), path = require("path");
require(path.join(__dirname, "..", "web", "engine.js"));
require(path.join(__dirname, "..", "web", "plan.js"));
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
const P = globalThis.ArbiterPlan;
const more = (input.more || []).map(c => {
  const t = input.tenants[c.tenant];
  if (c.fn === "recommend") { const r = P.recommend(t.mmm, c.value, c.tests, c.opts); delete r.w; return r; }
  if (c.fn === "design") return P.design(t.geo, ...c.args);
  if (c.fn === "readout") return P.readout(t.geo, P.outcome(t.geo, c.held, c.weeks, c.effect, c.leaks), c.held, c.weeks, c.seed, c.leaks, c.drop);
  const o = t.orders.find(x => x.id === c.order);
  if (c.fn === "best") return Object.assign({ can: P.canRule(o, c.cfg, c.ch, c.partner), standing: P.standing(o, c.cfg, c.ch, c.partner) }, P.best(t, c.cfg, o, c.ch, c.partner));
  if (c.fn === "statement") return P.statement(t, c.cfg, c.partner, c.text);
  if (c.fn === "sha") return c.texts.map(P.sha256);
  if (c.fn === "payouts") {
    const closed = [], at = v => c.cfgs[v - 1];
    return c.steps.map(s => {
      const p = P.settle(c.tenant, t, at(s.version), at, closed, s.month, s.cases, c.start);
      closed.push(p);
      return Object.assign({ rows: p.statements.map(x => P.payoutRows(s.month, x)), months: P.months(c.start, t.orders, "2026-12-01 02:00") }, p);
    });
  }
  if (c.fn === "csv") return P.toCsv(c.header, c.rows);
});
process.stdout.write(JSON.stringify(input.more ? { cases: out, more } : out));
