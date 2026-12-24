/* The budget planner, geo tests and cases for the browser: the same code as arbiter/plan.py,
   arbiter/geo.py and arbiter/cases.py. tests/test_parity.py runs both sides on the same inputs. */
(function (root) {
  "use strict";
  var PAID = ["meta", "google", "reddit"], Z90 = 1.645, STEPS = 160, MIN_ESS = 40;

  /* ------------------------------------------------------------ plan */
  function ordersAt(d, j, spend) { return spend > 0 ? d[1 + 2 * j] * spend / (spend + d[2 + 2 * j]) : 0; }
  function shares(draws, level) {
    return draws.map(function (d) {
      var got = PAID.map(function (c, j) { return ordersAt(d, j, level[c]); }), tot = d[0];
      got.forEach(function (g) { tot += g; });
      return got.map(function (g) { return g / tot; });
    });
  }
  function weigh(draws, level, tests) {
    var sh = shares(draws, level), n = draws.length, logs = new Array(n).fill(0), soft = 1;
    tests.forEach(function (t) {
      var j = PAID.indexOf(t.channel);
      if (j < 0) return;
      var se = Math.max(t.ci / Z90, 0.004);
      for (var i = 0; i < n; i++) logs[i] -= 0.5 * Math.pow((sh[i][j] - t.measured) / se, 2);
    });
    for (;;) {
      var m = -Infinity, tot = 0, sq = 0;
      logs.forEach(function (v) { if (v > m) m = v; });
      m *= soft;
      var w = logs.map(function (v) { return Math.exp(v * soft - m); });
      w.forEach(function (v) { tot += v; });
      w = w.map(function (v) { return v / tot; });
      w.forEach(function (v) { sq += v * v; });
      if (1 / sq >= MIN_ESS || soft < 1e-4) return { w: w, ess: 1 / sq, conflict: soft < 1, shares: sh };
      soft *= 0.7;
    }
  }
  function ranked(vals) { return vals.map(function (v, i) { return i; }).sort(function (a, b) { return vals[a] - vals[b] || a - b; }); }
  function quantile(vals, w, q) {
    var acc = 0, order = ranked(vals);
    for (var k = 0; k < order.length; k++) { acc += w[order[k]]; if (acc >= q - 1e-12) return vals[order[k]]; }
    return vals[order[order.length - 1]];
  }
  function meanOrders(draws, w, j, spend) {
    var s = 0;
    for (var i = 0; i < draws.length; i++) if (w[i] > 0) s += w[i] * ordersAt(draws[i], j, spend);
    return s;
  }
  function allocate(draws, w, value, budget, bounds) {
    var step = Math.max(50, Math.ceil(budget / STEPS / 50) * 50), x = {}, left = budget, now = {}, nxt = {};
    PAID.forEach(function (c) { x[c] = bounds[c][0]; left -= x[c]; });
    PAID.forEach(function (c, j) { now[c] = meanOrders(draws, w, j, x[c]); nxt[c] = meanOrders(draws, w, j, x[c] + step); });
    while (left >= step - 1e-9) {
      var pick = null, gain = step;
      PAID.forEach(function (c) { var g = (nxt[c] - now[c]) * value; if (x[c] + step <= bounds[c][1] + 1e-9 && g > gain + 1e-9) { pick = c; gain = g; } });
      if (!pick) break;
      x[pick] += step; left -= step; now[pick] = nxt[pick];
      nxt[pick] = meanOrders(draws, w, PAID.indexOf(pick), x[pick] + step);
    }
    return { spend: x, held: Math.max(0, left) };
  }
  function limits(level, move, locks) {
    var out = {};
    PAID.forEach(function (c) { out[c] = (locks || []).indexOf(c) >= 0 ? [level[c], level[c]] : [Math.min(level[c], Math.ceil(level[c] * (1 - move) / 50 - 1e-9) * 50), Math.max(level[c], Math.floor(level[c] * (1 + move) / 50 + 1e-9) * 50)]; });
    return out;
  }
  function weeklyProfit(d, spend, value) { var s = 0; PAID.forEach(function (c, j) { s += value * ordersAt(d, j, spend[c]) - spend[c]; }); return s; }
  function compare(draws, w, value, level, spend) {
    var dp = [], dor = [], mp = 0, mo = 0, sure = 0;
    draws.forEach(function (d) {
      dp.push(weeklyProfit(d, spend, value) - weeklyProfit(d, level, value));
      var o = 0; PAID.forEach(function (c, j) { o += ordersAt(d, j, spend[c]) - ordersAt(d, j, level[c]); }); dor.push(o);
    });
    w.forEach(function (p, i) { mp += p * dp[i]; mo += p * dor[i]; sure += dp[i] > 0 ? p : 0; });
    var rows = PAID.map(function (c, j) {
      var at = draws.map(function (d) { var v = d[1 + 2 * j], k = d[2 + 2 * j]; return Math.pow(spend[c] + k, 2) / (v * k); });
      return { channel: c, now: level[c], plan: spend[c], orders: meanOrders(draws, w, j, spend[c]), was: meanOrders(draws, w, j, level[c]),
        next: quantile(at, w, 0.5), next_low: quantile(at, w, 0.1), next_high: quantile(at, w, 0.9) };
    });
    return { profit: mp, low: quantile(dp, w, 0.1), high: quantile(dp, w, 0.9), orders: mo, sure: sure, rows: rows };
  }
  function worth(draws, w, sh, value, budget, bounds, best) {
    var out = {};
    PAID.forEach(function (c, j) {
      var order = ranked(sh.map(function (s) { return s[j]; })), gain = 0, acc = 0, group = [], groups = [];
      order.forEach(function (i) { group.push(i); acc += w[i]; if (acc >= 0.2 * (groups.length + 1) - 1e-12 && groups.length < 4) { groups.push(group); group = []; } });
      groups.push(group);
      groups.forEach(function (g) {
        var tot = 0; g.forEach(function (i) { tot += w[i]; });
        if (tot <= 1e-9) return;
        var ds = g.map(function (i) { return draws[i]; }), ws = g.map(function (i) { return w[i] / tot; }), x = allocate(ds, ws, value, budget, bounds).spend, a = 0, b = 0;
        ds.forEach(function (d, k) { a += ws[k] * weeklyProfit(d, x, value); b += ws[k] * weeklyProfit(d, best, value); });
        gain += tot * (a - b);
      });
      out[c] = Math.max(0, gain);
    });
    return out;
  }
  function recommend(mm, value, tests, o) {
    o = o || {};
    var draws = mm.draws, level = mm.level, budget = o.budget, share = {};
    if (budget == null) { budget = 0; PAID.forEach(function (c) { budget += level[c]; }); }
    var lim = limits(level, o.move == null ? 0.4 : o.move, o.locks), wt = weigh(draws, level, tests), best = allocate(draws, wt.w, value, budget, lim), x = o.spend || best.spend;
    var out = compare(draws, wt.w, value, level, x);
    out.spend = x; out.budget = budget; out.limits = lim; out.ess = wt.ess; out.conflict = wt.conflict; out.best = best.spend;
    out.held = o.spend ? Math.max(0, budget - x.meta - x.google - x.reddit) : best.held;
    out.worth = worth(draws, wt.w, wt.shares, value, budget, lim, best.spend);
    PAID.forEach(function (c, j) {
      var v = wt.shares.map(function (s) { return s[j]; }), m = 0;
      v.forEach(function (s, i) { m += wt.w[i] * s; });
      share[c] = { mean: m, low: quantile(v, wt.w, 0.1), high: quantile(v, wt.w, 0.9) };
    });
    out.share = share; out.w = wt.w;
    return out;
  }
  function curve(mm, w, c, xs) {
    var j = PAID.indexOf(c);
    return xs.map(function (x) {
      var v = mm.draws.map(function (d) { return ordersAt(d, j, x); });
      return { x: x, mean: meanOrders(mm.draws, w, j, x), low: quantile(v, w, 0.1), high: quantile(v, w, 0.9) };
    });
  }

  /* ------------------------------------------------------------ geo tests */
  var PRE = 26, LENGTHS = [2, 3, 4, 5, 6, 8], TRIES = 300, DETECT = 2.487, Z95 = 1.645, MIN_POWER = 0.5, MAX_LEAK = 0.05, MAX_WOBBLE = 0.12;
  function mulberry(seed) {
    var a = seed >>> 0;
    return function () {
      a = (a + 0x6D2B79F5) >>> 0;
      var t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  function range(n) { var o = []; for (var i = 0; i < n; i++) o.push(i); return o; }
  function total(g, picks, a, b) { var s = 0; picks.forEach(function (i) { var r = g.weeks[i]; for (var w = a; w < b; w++) s += r[w]; }); return s; }
  function split(g, share, rnd, banned) {
    var ids = range(g.states.length).filter(function (i) { return (banned || []).indexOf(g.states[i]) < 0; }), size = {}, goal = 0, got = 0, out = [];
    ids.forEach(function (i) { size[i] = total(g, [i], 0, PRE); goal += size[i]; });
    for (var i = ids.length - 1; i > 0; i--) { var j = Math.floor(rnd() * (i + 1)), x = ids[i]; ids[i] = ids[j]; ids[j] = x; }
    goal *= share;
    ids.forEach(function (i) { if (got + size[i] <= goal * 1.02) { out.push(i); got += size[i]; } });
    return out.sort(function (a, b) { return a - b; });
  }
  function rest(g, picks, banned) { return range(g.states.length).filter(function (i) { return picks.indexOf(i) < 0 && (banned || []).indexOf(g.states[i]) < 0; }); }
  function lift(g, held, control, fit, run, treated) {
    var src = treated || g, ratio = total(g, held, fit[0], fit[1]) / total(g, control, fit[0], fit[1]);
    var want = ratio * total(src, control, run[0], run[1]), got = total(src, held, run[0], run[1]);
    return [(want - got) / want, want, got];
  }
  function wobble(g, picks, control) {
    var r = range(PRE).map(function (w) { return total(g, picks, w, w + 1) / total(g, control, w, w + 1); }), m = 0, s = 0;
    r.forEach(function (v) { m += v; }); m /= PRE;
    r.forEach(function (v) { s += (v - m) * (v - m); });
    return Math.sqrt(s / (PRE - 1)) / m;
  }
  function placebo(g, share, weeks, seed, banned) {
    var rnd = mulberry(seed), vals = [], s = 0;
    for (var k = 0; k < TRIES; k++) { var p = split(g, share, rnd, banned); vals.push(lift(g, p, rest(g, p, banned), [0, PRE - weeks], [PRE - weeks, PRE])[0]); }
    vals.forEach(function (v) { s += v * v; });
    return [Math.sqrt(s / vals.length), vals];
  }
  function phi(x) {
    var k = 1 / (1 + 0.2316419 * Math.abs(x));
    var p = 1 - Math.exp(-x * x / 2) / 2.5066282746310002 * k * (0.319381530 + k * (-0.356563782 + k * (1.781477937 + k * (-1.821255978 + k * 1.330274429))));
    return x >= 0 ? p : 1 - p;
  }
  function design(g, share, weeks, expected, seed) {
    var rnd = mulberry(seed), best = null, held = [];
    for (var k = 0; k < TRIES; k++) { var p = split(g, share, rnd), v = wobble(g, p, rest(g, p)); if (best === null || v < best) { best = v; held = p; } }
    var curve = LENGTHS.map(function (w) { var sd = placebo(g, share, w, seed + w)[0]; return { weeks: w, detect: DETECT * sd, power: phi(expected / sd - Z95) }; });
    var sd = placebo(g, share, weeks, seed + weeks)[0], per = total(g, held, 0, PRE) / PRE, power = phi(expected / sd - Z95);
    return { held: held.map(function (i) { return g.states[i]; }), share: total(g, held, 0, PRE) / total(g, range(g.states.length), 0, PRE), weeks: weeks, wobble: best, sd: sd, detect: DETECT * sd,
      power: power, curve: curve, missing: expected * per * weeks, ok: power >= MIN_POWER, why: power >= MIN_POWER ? "" : "the effect would be lost in the noise" };
  }
  function outcome(g, held, weeks, effect, leaks) {
    leaks = leaks || {};
    return { states: g.states, weeks: g.weeks.map(function (r, i) {
      var row = r.slice(), n = g.states[i];
      if (held.indexOf(n) >= 0) for (var w = PRE; w < PRE + weeks; w++) row[w] = Math.floor(row[w] * (1 - effect * (1 - (leaks[n] || 0))) + 0.5);
      return row;
    }) };
  }
  function readout(g, seen, held, weeks, seed, leaks, drop) {
    drop = drop || []; leaks = leaks || {};
    var idx = held.filter(function (s) { return drop.indexOf(s) < 0; }).map(function (s) { return g.states.indexOf(s); });
    var control = range(g.states.length).filter(function (i) { return held.indexOf(g.states[i]) < 0; });
    var L = lift(g, idx, control, [0, PRE], [PRE, PRE + weeks], seen), est = L[0], beat = 0;
    var share = total(g, idx, 0, PRE) / total(g, range(g.states.length), 0, PRE), pl = placebo(g, share, weeks, seed + 77, drop);
    pl[1].forEach(function (v) { if (Math.abs(v) >= Math.abs(est)) beat++; });
    var leaked = Object.keys(leaks).sort().filter(function (s) { return drop.indexOf(s) < 0 && held.indexOf(s) >= 0 && leaks[s] > MAX_LEAK; }), drift = wobble(g, idx, control);
    var checks = [{ id: "leak", ok: !leaked.length, text: leaked.length ? "ads kept running in " + leaked.join(", ") : "ads were off in every held-out state" },
      { id: "fit", ok: drift <= MAX_WOBBLE, text: drift <= MAX_WOBBLE ? "the two groups moved together before the test" : "the two groups drifted apart before the test" },
      { id: "size", ok: idx.length >= 3, text: idx.length + " states held out" }];
    var ratio = total(g, idx, 0, PRE) / total(g, control, 0, PRE), series = [];
    for (var w = PRE - 12; w < PRE + weeks; w++) series.push({ got: total(seen, idx, w, w + 1), want: ratio * total(seen, control, w, w + 1) });
    return { lift: est, ci: Z90 * pl[0], want: L[1], got: L[2], p: (beat + 1) / (pl[1].length + 1), checks: checks, leaked: leaked, ok: checks.every(function (c) { return c.ok; }), series: series, placebo: pl[1] };
  }

  /* ------------------------------------------------------------ cases */
  var WINDOWS = [1, 3, 7, 14, 30], MIN_BUYERS = 5, MIN_LINK = 0.5, COMMISSION = 0.12;
  function E() { return root.ArbiterEngine; }
  function cents(x) { return Math.floor(x * 100 + 0.5) / 100; }
  function d1(x) { return Math.floor(x * 10 + 0.5) / 10; }
  function top(credit) { var ch = E().channels(); return Object.keys(credit).sort(function (a, b) { return credit[b] - credit[a] || ch.indexOf(a) - ch.indexOf(b); })[0]; }
  function answer(o) {
    if (!o.survey) return null;
    var m = E().survey()[o.survey.a];
    return m === "?text" ? o.survey.ch || null : m === "?google" ? null : m;
  }
  function standing(o, cfg, ch, partner) {
    var out = [];
    if (o.code && o.code_ch === ch && (!partner || o.code === partner)) {
      var leaked = cfg.leaked_codes.indexOf(o.code) >= 0;
      out.push({ kind: "code", ok: !leaked, text: "code " + o.code + (leaked ? " is on coupon sites" : " used at checkout") });
    }
    if (answer(o) === ch) out.push({ kind: "survey", ok: true, text: "the buyer named this channel" });
    o.ev.slice().sort(E().byAge).forEach(function (e) {
      if (e.ch === ch && e.k === "click" && !e.brand && !e.flow && (!partner || e.partner === partner)) {
        var ok = e.conf >= cfg.identity_threshold && e.age <= cfg.lookback_days;
        out.push({ kind: "click", ok: ok, conf: e.conf, age: e.age, text: "click " + d1(e.age) + " days before" + (ok ? "" : ", link too weak to count") });
      }
    });
    return out;
  }
  function commission(usd) { return Math.floor(usd * COMMISSION * 100 + 0.5); }
  function earner(o, cfg, r) {
    r = r || E().resolve(o, cfg);
    var ch = ["affiliate", "creator"].filter(function (c) { return r.credit[c] >= 1; })[0];
    if (!ch) return null;
    if (r.rule === "code") return o.code;
    if (r.partner) return r.partner;
    var mine = o.ev.filter(function (e) { return e.ch === ch && e.partner && e.k === "click" && !e.brand && !e.flow && e.conf >= cfg.identity_threshold && e.age <= cfg.lookback_days; }).sort(E().byAge);
    return mine.length ? mine[0].partner : null;
  }
  function canRule(o, cfg, ch, partner) {
    var s = standing(o, cfg, ch, partner).some(function (x) { return x.ok || (x.kind === "click" && x.conf >= MIN_LINK); });
    return s ? { ok: true, why: "" } : { ok: false, why: "nothing on this order points to that channel except its own claim" };
  }
  function withCfg(cfg, kv) { var c = {}; Object.keys(cfg).forEach(function (k) { c[k] = cfg[k]; }); Object.keys(kv).forEach(function (k) { c[k] = kv[k]; }); return c; }
  function candidates(o, cfg, ch, partner) {
    var r = E().resolve(o, withCfg(cfg, { rulings: {} }));
    if (["code", "click", "view", "baseline"].indexOf(r.rule) < 0 || r.credit[ch] >= 1) return [];
    var over = { rule: r.rule, ch: r.rule === "click" || r.rule === "view" ? top(r.credit) : null, code: r.rule === "code" ? o.code : null }, out = [];
    (partner ? [partner, null] : [null]).forEach(function (who) {
      WINDOWS.forEach(function (d) { var p = { id: "", over: over, ev: { ch: ch, partner: who, days: d }, credit: ch }; if (E().applies(p, o, r, cfg)) out.push(p); });
    });
    return out;
  }
  function same(a, b) { var k = Object.keys(a); return k.length === Object.keys(b).length && k.every(function (c) { return a[c] === b[c]; }); }
  function replay(t, cfg, p, cache) {
    var after = withCfg(cfg, { precedents: cfg.precedents.concat([p]) }), O = t.orders, moved = [], usd = 0, n = { "new": 0, old: 0, other: 0 };
    cache = cache || {};
    var b = cache.b = cache.b || E().run(O, cfg), a = E().run(O, after);
    O.forEach(function (o, i) { if (!same(b[i].credit, a[i].credit)) { moved.push(o.id); usd += o.usd; } });
    var said = O.filter(answer), mask = {};
    said.forEach(function (o) { mask[o.id] = true; });
    var mb = cache.mb = cache.mb || E().run(said, cfg, mask), ma = E().run(said, after, mask);
    said.forEach(function (o, i) { if (!same(mb[i].credit, ma[i].credit)) { var x = answer(o); if (x === p.credit) n["new"]++; else if (x === top(mb[i].credit)) n.old++; else n.other++; } });
    var before = cache.bt = cache.bt || E().backtest(O, cfg, t.tests), aft = E().backtest(O, after, t.tests), v = verdict(n["new"], n.old, n["new"] + n.old + n.other, before, aft);
    return { moved: moved, usd: cents(usd), commission: cents(usd * COMMISSION), buyers: n, before: before, after: aft, ok: v.ok, reasons: v.reasons };
  }
  function verdict(nw, old, n, before, after) {
    var reasons = [], G = E().guards();
    if (n < MIN_BUYERS) reasons.push("only " + n + " surveyed buyers were in this situation; it takes " + MIN_BUYERS);
    else if (nw <= old) reasons.push("buyers in this situation named today's channel " + old + " times and the claimant " + nw);
    after.geo.forEach(function (a, i) { var b = before.geo[i]; if (a.credited > a.measured + G.ceiling && a.credited > b.credited) reasons.push(a.channel + " would get " + a.credited + "% of orders; " + a.test + " measured " + a.measured + "%"); });
    var drop = d1(before.agreement - after.agreement);
    if (drop > G.max_loss) reasons.push("agreement with the survey holdout falls " + drop + " points");
    return { ok: !reasons.length, reasons: reasons };
  }
  function best(t, cfg, o, ch, partner) {
    var rows = [], seen = {}, pick = null, score = 0, cache = {};
    candidates(o, cfg, ch, partner).forEach(function (p) {
      var r = replay(t, cfg, p, cache), key = r.moved.join() + "|" + r.buyers["new"] + "," + r.buyers.old + "," + r.buyers.other;
      if (!seen[key]) { seen[key] = 1; p.text = E().describe(p); p.replay = r; rows.push(p); }
    });
    rows.forEach(function (r, i) { var b = r.replay.buyers; if (r.replay.ok && b["new"] - b.old > score) { pick = i; score = b["new"] - b.old; } });
    return { rows: rows, pick: pick };
  }
  function statement(t, cfg, partner, text, paid) {
    var p = t.tenant.partners.filter(function (x) { return x.code === partner; })[0], by = {}, seen = {}, rows = [], counts = { credited: 0, contested: 0, answered: 0, unsupported: 0, unknown: 0, duplicate: 0, paid: 0 }, owed = 0;
    if (text.length > 200000) throw new Error("the statement is larger than 200 KB");
    if (!p) throw new Error("unknown partner");
    t.orders.forEach(function (o) { by[o.id] = o; });
    text.split(/\r\n|\r|\n/).forEach(function (line) {
      var id = line.split(/[,;\t]/)[0].trim().replace(/^"+|"+$/g, "").trim().toUpperCase();
      if (!id || (!rows.length && !/[0-9]/.test(id))) return;
      if (rows.length >= 2000) throw new Error("a statement holds at most 2000 lines");
      var o = Object.prototype.hasOwnProperty.call(by, id) ? by[id] : null, st, why;
      if (seen["_" + id]) { st = "duplicate"; why = "listed twice"; }
      else if (!o) { st = "unknown"; why = "no such order in the ledger"; }
      else {
        var r = E().resolve(o, cfg), a = answer(o), got = earner(o, cfg, r), here = standing(o, cfg, p.channel, partner).filter(function (x) { return x.ok && x.kind !== "survey"; });
        if (got === partner && paid && paid[id]) { st = "paid"; why = "paid on the " + paid[id] + " statement"; }
        else if (got === partner) { st = "credited"; why = "already yours"; }
        else if (!here.length) { st = "unsupported"; why = "no click or code from you on this order"; }
        else if (r.rule === "survey" && a && a !== p.channel) { st = "answered"; why = "the buyer named " + a; }
        else { st = "contested"; why = here[0].text + "; credited to " + (got || top(r.credit)); }
      }
      seen["_" + id] = 1;
      rows.push({ order: id.slice(0, 40), status: st, why: why, usd: o ? o.usd : 0 });
      counts[st]++;
      if (st === "credited") owed += commission(o.usd);
    });
    return { partner: partner, rows: rows, counts: counts, commission: owed / 100 };
  }
  function safeCell(v) { var s = String(v); if (typeof v !== "number" && /^[=+\-@\t\r]/.test(s)) s = "'" + s; return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; }
  function toCsv(header, rows) { return [header].concat(rows.map(function (r) { return r; })).map(function (r, i) { return r.map(i ? safeCell : String).join(","); }).join("\r\n") + "\r\n"; }

  /* ------------------------------------------------------------ payouts (arbiter/payouts.py) */
  var K = [];
  (function () { for (var n = 2; K.length < 64; n++) { for (var d = 2, ok = true; d * d <= n; d++) if (n % d === 0) { ok = false; break; } if (ok) K.push((Math.cbrt(n) % 1) * 4294967296 | 0); } })();
  /* SHA-256 without crypto.subtle, which is asynchronous. Input is text. */
  function sha256(text) {
    var bytes = Array.from(new TextEncoder().encode(text)), bits = bytes.length * 8, h = [2, 3, 5, 7, 11, 13, 17, 19].map(function (p) { return (Math.sqrt(p) % 1) * 4294967296 | 0; }), w = [], i, j;
    var rot = function (x, n) { return (x >>> n) | (x << (32 - n)); };
    bytes.push(128); while (bytes.length % 64 !== 56) bytes.push(0);
    for (i = 7; i >= 0; i--) bytes.push(Math.floor(bits / Math.pow(2, 8 * i)) & 255);
    for (i = 0; i < bytes.length; i += 64) {
      for (j = 0; j < 16; j++) w[j] = bytes[i + 4 * j] << 24 | bytes[i + 4 * j + 1] << 16 | bytes[i + 4 * j + 2] << 8 | bytes[i + 4 * j + 3];
      for (; j < 64; j++) { var a = w[j - 15], b = w[j - 2]; w[j] = w[j - 16] + (rot(a, 7) ^ rot(a, 18) ^ a >>> 3) + w[j - 7] + (rot(b, 17) ^ rot(b, 19) ^ b >>> 10) | 0; }
      var s = h.slice();
      for (j = 0; j < 64; j++) {
        var t1 = s[7] + (rot(s[4], 6) ^ rot(s[4], 11) ^ rot(s[4], 25)) + (s[4] & s[5] ^ ~s[4] & s[6]) + K[j] + w[j] | 0, t2 = (rot(s[0], 2) ^ rot(s[0], 13) ^ rot(s[0], 22)) + (s[0] & s[1] ^ s[0] & s[2] ^ s[1] & s[2]) | 0;
        s = [t1 + t2 | 0, s[0], s[1], s[2], s[3] + t1 | 0, s[4], s[5], s[6]];
      }
      h = h.map(function (x, k) { return x + s[k] | 0; });
    }
    return h.map(function (x) { return (x >>> 0).toString(16).padStart(8, "0"); }).join("");
  }
  function monthOf(start, t) { return new Date(Date.parse(start + "T00:00:00Z") + Math.floor(t) * 864e5).toISOString().slice(0, 7); }
  function months(start, orders, now) { var m = {}; orders.forEach(function (o) { m[monthOf(start, o.t)] = 1; }); return Object.keys(m).filter(function (x) { return x < now.slice(0, 7); }).sort(); }
  function seal(tid, month, s) {
    return sha256([tid, month, s.code, s.prev || "", s.carried].concat(s.lines.map(function (r) { return r.order + ":" + r.cents; }), s.adjustments.map(function (r) { return r.order + ":" + r.month + ":" + r.cents; }), [s.pay, s.carry]).join("\n"));
  }
  function sum(rows) { return rows.reduce(function (a, r) { return a + r.cents; }, 0); }
  function settle(tid, t, cfg, cfgAt, closed, month, cases, start) {
    var paid = {}, prev = {}, carry = {}, frozen = {}, disputed = {}, ruled = {}, lines = {}, adjust = {}, held = [], cache = {};
    var put = function (d, k, v) { (d[k] = d[k] || []).push(v); };
    closed.forEach(function (c) {
      frozen[c.month] = c.version;
      c.statements.forEach(function (s) {
        prev[s.code] = s.seal; carry[s.code] = s.carry;
        s.lines.concat(s.adjustments).forEach(function (r) { var g = paid[r.order] = paid[r.order] || {}; g[s.code] = (g[s.code] || 0) + r.cents; });
      });
    });
    cases.forEach(function (c) {
      if (c.status === "open") disputed[c.order] = disputed[c.order] || c.id;
      else if (c.version && c.version >= (ruled[c.order] || [0])[0]) ruled[c.order] = [c.version, c.id];
    });
    t.orders.forEach(function (o) {
      var m = monthOf(start, o.t); if (m > month || (m !== month && !frozen[m])) return;
      var by = ruled[o.id], v = m === month ? cfg.version : Math.max(frozen[m], by ? by[0] : 0);
      var who = earner(o, cache[v] = cache[v] || (v === cfg.version ? cfg : cfgAt(v))), had = paid[o.id] || {}, due = commission(o.usd);
      if (disputed[o.id]) { if (who && !had[who]) held.push({ order: o.id, "case": disputed[o.id], partner: who, cents: due }); return; }
      var codes = Object.keys(had); if (who && codes.indexOf(who) < 0) codes.push(who);
      codes.sort().forEach(function (code) {
        var diff = (code === who ? due : 0) - (had[code] || 0);
        if (diff && m === month) put(lines, code, { order: o.id, cents: diff });
        else if (diff) put(adjust, code, { order: o.id, month: m, cents: diff, "case": by ? by[1] : null });
      });
    });
    var out = t.tenant.partners.map(function (p) {
      var s = { code: p.code, owner: p.owner, lines: lines[p.code] || [], adjustments: adjust[p.code] || [], carried: carry[p.code] || 0, prev: prev[p.code] || null };
      s.earned = sum(s.lines); s.adjusted = sum(s.adjustments);
      var total = s.earned + s.adjusted + s.carried;
      s.pay = Math.max(0, total); s.carry = Math.min(0, total); s.seal = seal(tid, month, s);
      return s;
    });
    return { month: month, version: cfg.version, statements: out, held: held, pay: out.reduce(function (a, s) { return a + s.pay; }, 0), digest: sha256(out.map(function (s) { return s.seal; }).join("\n")) };
  }
  /* Orders this partner has been paid for: order to the month of the statement. */
  function paidOrders(closed, code) {
    var sum = {}, when = {}, out = {};
    closed.forEach(function (c) { c.statements.forEach(function (s) { if (s.code === code) s.lines.concat(s.adjustments).forEach(function (r) { sum[r.order] = (sum[r.order] || 0) + r.cents; when[r.order] = c.month; }); }); });
    Object.keys(sum).forEach(function (o) { if (sum[o] > 0) out[o] = when[o]; });
    return out;
  }
  function payoutRows(month, s) {
    var rows = s.lines.map(function (r) { return [r.order, month, "commission", r.cents / 100, ""]; }).concat(s.adjustments.map(function (r) { return [r.order, r.month, "adjustment", r.cents / 100, r["case"] || ""]; }));
    if (s.carried) rows.push(["", month, "carried over", s.carried / 100, ""]);
    if (s.carry) rows.push(["", month, "carried to next month", -s.carry / 100, ""]);
    return [["order", "month", "type", "usd", "case"], rows.concat([["", month, "to pay", s.pay / 100, s.seal]])];
  }

  root.ArbiterPlan = { PAID: PAID, recommend: recommend, curve: curve, ordersAt: ordersAt, PRE: PRE, LENGTHS: LENGTHS, design: design, outcome: outcome, readout: readout,
    top: top, answer: answer, standing: standing, canRule: canRule, best: best, replay: replay, statement: statement, toCsv: toCsv, commission: commission, earner: earner,
    sha256: sha256, monthOf: monthOf, months: months, settle: settle, payoutRows: payoutRows, paidOrders: paidOrders };
})(typeof window !== "undefined" ? window : globalThis);
