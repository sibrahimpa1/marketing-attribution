/* The page. It holds state, checks roles and draws. Every number comes from engine.js and plan.js. */
(function () {
  "use strict";
  var D = window.ARBITER, E = window.ArbiterEngine, P = window.ArbiterPlan;
  E.init(D);
  var CH = D.channels, LBL = D.labels, PAID = P.PAID;
  var $ = function (s) { return document.querySelector(s); };
  var esc = function (s) { return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]; }); };
  var num = function (n, d) { return Number(n).toLocaleString("en-US", { maximumFractionDigits: d || 0, minimumFractionDigits: d || 0 }); };
  var usd = function (n) { return (n < 0 ? "-$" : "$") + num(Math.abs(n)); };
  var plus = function (n, f) { return (n > 0 ? "+" : "") + (f || num)(n); };
  var pts = function (n) { return plus(Math.round(n * 10) / 10, function (v) { return num(v, 1); }); };
  var pc = function (x, d) { return num(100 * x, d || 0) + "%"; };
  var copy = function (x) { return JSON.parse(JSON.stringify(x)); };
  var plural = function (n, w) { return num(n) + " " + w + (n === 1 ? "" : "s"); };
  var DAY0 = Date.parse(D.start + "T00:00:00Z");
  function day(t) { return new Date(DAY0 + t * 864e5).toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" }); }
  function before(a) { var h = a * 24; return h < 1 ? Math.max(1, Math.round(h * 60)) + " min" : h < 48 ? num(h, h < 10 ? 1 : 0) + " h" : num(a, 1) + " days"; }
  var SRC = { gclid: "Google click", fbclid: "Meta click", rdt_cid: "Reddit click", ref: "Partner link", utm: "Tagged link", klaviyo: "Email click", impression: "Ad view" };
  var RULE = { code: "Partner code", survey: "Buyer's answer", claim: "Platform claim", click: "Last click", view: "Ad view", baseline: "No evidence", ruling: "Ruling", precedent: "Precedent" };
  var OUT = { won: "Decides", absent: "Nothing", "not reached": "Not needed", ignored: "Not used", demoted: "Leaked", unclear: "Unclear", overruled: "Overruled", "held out": "Hidden" };
  var FEED = { meta: "meta", google_ads: "google", reddit_ads: "reddit", klaviyo: "email", impact: "affiliate" };

  /* ------------------------------------------------------------ state */
  var S = { tid: "fernhollow", user: "dana", view: "ledger", id: "", sub: "", unit: "orders", open: {}, actual: false, f: { q: "", rule: "", ch: "", stage: "open" }, T: {} };
  Object.keys(D.tenants).forEach(function (tid) {
    var t = D.tenants[tid], cfgs = t.admin.configs.slice().sort(function (a, b) { return a.version - b.version; }), st = {};
    var cfg = function (c) { var o = {}; Object.keys(D.default_config).forEach(function (k) { o[k] = copy(c[k] === undefined ? D.default_config[k] : c[k]); }); return o; };
    t.admin.proposals.forEach(function (p) { st[p.id] = { status: p.status, by: p.decided_by, note: p.note, version: p.version }; });
    var T = S.T[tid] = { t: t, base: t.tests, history: cfgs.map(function (c) { return { version: c.version, by: c.by, why: c.why, cfg: cfg(c) }; }), props: st, audit: [], fixed: {}, cases: copy(t.admin.cases), exps: copy(t.admin.experiments),
      plans: [], b: { move: 0.4, locks: [], budget: null, spend: null }, nt: { channel: null, share: 0.3, weeks: 6 }, ob: { done: [], notes: [], err: "" }, st: null };
    T.cfg = T.history[T.history.length - 1].cfg;
    T.v1 = E.truth(t.orders, E.run(t.orders, D.default_config));
    recompute(T);
  });
  function recompute(T) {
    var O = T.t.orders;
    T.t.tests = T.base.concat(T.exps.filter(function (x) { return x.status === "accepted"; }).map(function (x) { return { id: x.id, channel: x.channel, measured: x.result.measured, ci: x.result.ci, method: x.result.method, weeks: "" }; }));
    T.res = E.run(O, T.cfg); T.truth = E.truth(O, T.res); T.bt = E.backtest(O, T.cfg, T.t.tests); T.tot = E.totals(T.res);
    T.rev = {}; CH.forEach(function (c) { T.rev[c] = 0; });
    O.forEach(function (o, i) { Object.keys(T.res[i].credit).forEach(function (c) { T.rev[c] += o.usd * T.res[i].credit[c]; }); });
    T.evals = {}; T.best = {};
  }
  function cur() { return S.T[S.tid]; }
  function role(uid) { var m = D.users[uid || S.user].memberships; return m[S.tid] || m["*"]; }
  function can(a) { return (D.permissions[a] || []).indexOf(role()) >= 0; }
  function who(uid) { return uid === "system" ? "System" : (D.users[uid] || { name: uid }).name; }
  function people() { return Object.keys(D.users).filter(function (u) { var m = D.users[u].memberships; return m[S.tid] || m["*"]; }); }
  function log(action, target, detail) { cur().audit.unshift({ at: "This session", actor: S.user, role: role(), action: action, target: target, detail: detail || {} }); }
  function evalP(p) { var T = cur(); return T.evals[p.id] || (T.evals[p.id] = E.evaluate(T.t, T.cfg, p)); }
  function waiting(T) { return T.t.proposals.filter(function (p) { return !T.props[p.id] || T.props[p.id].status === "pending"; }); }
  function orderOf(id) { var T = cur(); for (var i = 0; i < T.t.orders.length; i++) if (T.t.orders[i].id === id) return i; return -1; }
  function newVersion(cfg, why) { var T = cur(); cfg.version = T.cfg.version + 1; T.cfg = cfg; T.history.push({ version: cfg.version, by: S.user, why: why, cfg: cfg }); recompute(T); }
  function syncs() { return D.service.jobs.filter(function (j) { return j.tenant === S.tid; }).sort(function (a, b) { return b.id - a.id; }); }
  function stale() {
    var out = {}, seen = {}, T = cur();
    syncs().forEach(function (j) {
      var k = j.store + ":" + j.what;
      if (j.kind !== "sync" || seen[k]) return;
      seen[k] = 1;
      if (j.status === "dead" && !T.fixed[j.id]) (FEED[j.what] ? [FEED[j.what]] : CH).forEach(function (c) { (out[c] = out[c] || []).push(j); });
    });
    return out;
  }
  function denied(a) { return can(a) ? "" : D.users[S.user].name + " (" + role() + ") can't do this"; }
  function btn(label, act, arg, cls, off) { return '<button type="button" class="btn ' + (cls || "") + '" id="b-' + act + "-" + esc(arg || "") + '" data-act="' + act + '" data-arg="' + esc(arg || "") + '"' + (off ? ' disabled title="' + esc(off) + '"' : "") + ">" + label + "</button>"; }
  function seg(label, act, opts, val) { return '<div class="seg" role="group" aria-label="' + label + '">' + opts.map(function (o) { return '<button type="button" id="s-' + act + "-" + o[0] + '" data-act="' + act + '" data-arg="' + o[0] + '" aria-pressed="' + (String(o[0]) === String(val)) + '">' + o[1] + "</button>"; }).join("") + "</div>"; }
  function url(v) { return "#" + (S.tid === "fernhollow" ? "" : S.tid + "/") + v; }

  /* ------------------------------------------------------------ cover */
  var TABS = [["ledger", "Ledger"], ["orders", "Orders"], ["cases", "Cases"], ["rules", "Rules"], ["budget", "Budget"], ["settings", "Settings"]];
  function cover() {
    var T = cur(), n = { cases: T.cases.filter(function (c) { return c.status === "open"; }).length, rules: waiting(T).length };
    $("#tenant").innerHTML = Object.keys(D.tenants).map(function (t) { return '<option value="' + t + '"' + (t === S.tid ? " selected" : "") + ">" + esc(D.tenants[t].tenant.name) + "</option>"; }).join("");
    $("#user").innerHTML = people().map(function (u) { return '<option value="' + u + '"' + (u === S.user ? " selected" : "") + ">" + esc(D.users[u].name) + ", " + role(u) + "</option>"; }).join("");
    $("#tabs").innerHTML = TABS.map(function (t) { return '<a href="' + url(t[0]) + '"' + (t[0] === S.view ? ' aria-current="page"' : "") + ">" + t[1] + (n[t[0]] ? "<span>" + n[t[0]] + "</span>" : "") + "</a>"; }).join("");
    document.title = TABS.filter(function (t) { return t[0] === S.view; })[0][1] + " - Arbiter";
    var a = $("#tabs [aria-current]"), bar = $("#tabs");
    if (a.offsetLeft + a.offsetWidth > bar.scrollLeft + bar.clientWidth || a.offsetLeft < bar.scrollLeft) bar.scrollLeft = a.offsetLeft - 16;
  }

  /* ------------------------------------------------------------ ledger */
  function vLedger() {
    var T = cur(), t = T.t, N = t.orders.length, rev = S.unit === "revenue", f = rev ? usd : num, bad = stale();
    var claim = {}, rows = {}, real = {}, tot = rev ? T.rev : T.tot, all = rev ? t.claims.revenue : N, max = 0;
    CH.forEach(function (c) { claim[c] = 0; real[c] = 0; });
    t.claims.rows.forEach(function (r) { claim[r.channel] += rev ? r.claimed_revenue : r.claimed; rows[r.channel] = r; });
    t.orders.forEach(function (o) { real[o.truth] += rev ? o.usd : 1; });
    CH.forEach(function (c) { max = Math.max(max, claim[c], tot[c], real[c]); });
    var X = function (v) { return (100 * v / max).toFixed(2) + "%"; }, tests = {};
    t.tests.forEach(function (x) { tests[x.channel] = x; });
    var bars = function (c) {
      var x = tests[c];
      return '<div class="bars">' + (claim[c] ? '<i class="b-claim" style="width:' + X(claim[c]) + '"></i>' : "") + (x ? '<i class="b-test" style="left:' + X(Math.max(0, x.measured - x.ci) * all) + ";width:" + X(2 * x.ci * all) + '"></i>' : "") +
        '<i class="b-cred" style="width:' + X(tot[c]) + '"></i>' + (S.actual ? '<i class="b-real" style="left:' + X(real[c]) + '"></i>' : "") + "</div>";
    };
    var body = CH.map(function (c) {
      var r = rows[c], over = claim[c] ? claim[c] / tot[c] : null, x = tests[c], open = S.open[c];
      return '<tr class="row"><td><button type="button" class="open" id="open-' + c + '" data-act="expand" data-arg="' + c + '" aria-expanded="' + !!open + '"><svg width="8" height="10" viewBox="0 0 8 10" aria-hidden="true"><path d="m2 1 4 4-4 4" fill="none" stroke="currentColor" stroke-width="1.8"/></svg>' + LBL[c] + "</button>" + (bad[c] ? '<div class="bad" style="padding-left:16px">Data stopped</div>' : "") +
        '</td><td class="r">' + (r ? f(claim[c]) : '<span class="mute">None</span>') + '</td><td class="r big">' + f(tot[c]) + '</td><td class="chart">' + bars(c) + '</td><td class="r nw ' + (over > 1.5 ? "bad" : "") + '">' + (over ? num(over, 1) + "×" : "") + '</td><td class="r nw hide-s">' + (x ? pc(x.measured) + " ±" + num(100 * x.ci, 1) : "") + "</td></tr>" +
        '<tr class="barrow"><td colspan="6">' + bars(c) + "</td></tr>" + (open ? '<tr class="detail"><td colspan="6">' + detail(c, r) + "</td></tr>" : "");
    }).join("");
    function detail(c, r) {
      var how = {}, n = 0;
      T.res.forEach(function (x) { if (x.credit[c]) { how[x.rule] = (how[x.rule] || 0) + 1; n++; } });
      return '<div class="two"><div>' + (r ? "<h3>" + esc(r.label) + '</h3><dl class="facts" style="margin-top:6px"><dt>Counts</dt><dd>' + esc(r.window) + "</dd><dt>Match an order</dt><dd>" + num(r.matched) + "</dd><dt>Match no order</dt><dd>" + num(r.modelled) + "</dd><dt>Also claimed by others</dt><dd>" + num(r.shared) + "</dd></dl>" : "<h3>No platform reports this channel</h3>") +
        '</div><div><h3>Why Arbiter credits ' + plural(n, "order") + '</h3><dl class="facts" style="margin-top:6px">' + Object.keys(how).sort(function (a, b) { return how[b] - how[a]; }).map(function (k) { return "<dt>" + RULE[k] + "</dt><dd>" + num(how[k]) + "</dd>"; }).join("") + '</dl><button type="button" class="link" style="margin-top:8px" data-act="show" data-arg="' + c + '">Open these orders</button></div></div>';
    }
    var lc = t.last_click, m = [["Last click", lc.accuracy, lc.misallocated], ["Arbiter, default rules", T.v1.accuracy, T.v1.misallocated]].concat(T.cfg.version > 1 ? [["Arbiter, rules v" + T.cfg.version, T.truth.accuracy, T.truth.misallocated]] : []);
    var total = 0; CH.forEach(function (c) { total += claim[c]; });
    return '<div class="head"><h1>Ledger</h1><span class="mute">' + day(21) + " to " + day(90.9) + " 2026, 1 in 20 orders</span><span class=\"gap\"></span>" + seg("Show", "unit", [["orders", "Orders"], ["revenue", "Revenue"]], S.unit) + "</div>" +
      '<table class="ledger"><thead><tr><th>Channel</th><th class="r">Platforms claim</th><th class="r">Evidence supports</th><th class="chart"><span class="vh">Comparison</span></th><th class="r">Claimed over</th><th class="r hide-s">Geo test</th></tr></thead><tbody>' + body +
      '<tr class="total"><td>All orders</td><td class="r bad">' + f(total) + '</td><td class="r big">' + f(all) + '</td><td class="chart"></td><td class="r bad">' + num(total / all, 1) + '×</td><td class="hide-s"></td></tr></tbody></table>' +
      '<div class="key" style="margin-top:14px"><span><i class="b-claim"></i>Claimed</span><span><i class="b-cred"></i>Supported</span><span><i class="b-test"></i>Geo test range</span><label><input type="checkbox" id="actual" data-chg="actual"' + (S.actual ? " checked" : "") + '>Actual cause <i class="b-real"></i></label></div>' +
      '<section class="sec" style="max-width:720px"><h2>Accuracy on known causes</h2><table><thead><tr><th>Method</th><th class="r">Orders credited right</th><th class="r">Credit in the wrong channel</th></tr></thead><tbody>' + m.map(function (x, i) { var b = i === m.length - 1 ? "font-weight:700" : ""; return '<tr style="' + b + '"><td>' + x[0] + '</td><td class="r">' + num(x[1], 1) + '%</td><td class="r">' + num(x[2], 1) + "%</td></tr>"; }).join("") + "</tbody></table></section>";
  }

  /* ------------------------------------------------------------ orders */
  function matches(o, r) {
    var f = S.f, q = f.q.trim().toLowerCase();
    return (!q || o.id.toLowerCase().indexOf(q) >= 0 || (o.code || "").toLowerCase().indexOf(q) >= 0) && (!f.rule || r.rule === f.rule) && (!f.ch || r.credit[f.ch]);
  }
  function creditText(c) { return Object.keys(c).sort(function (a, b) { return c[b] - c[a]; }).map(function (k) { return LBL[k] + (c[k] < 1 ? " " + Math.round(c[k] * 100) + "%" : ""); }).join(", "); }
  function firstOrder(T) {
    var O = T.t.orders;
    for (var i = 0; i < O.length; i++) { var o = O[i]; if (!o.code && !o.survey && o.cl.length >= 2 && o.ev.length >= 3 && o.ev.some(function (e) { return !e.dev && e.k === "click" && e.conf > 0.9; })) return o.id; }
    return O[0].id;
  }
  function vOrders() {
    var T = cur(), O = T.t.orders, list = [], i;
    O.forEach(function (o, k) { if (matches(o, T.res[k])) list.push(k); });
    if (S.id && orderOf(S.id) < 0) return missing("No order " + S.id + " at " + T.t.tenant.name, "orders", "All orders");
    var id = S.id || (list.length && !S.f.q && !S.f.rule && !S.f.ch ? firstOrder(T) : list.length ? O[list[0]].id : "");
    i = orderOf(id);
    var opt = function (v, l, s) { return '<option value="' + v + '"' + (s === v ? " selected" : "") + ">" + l + "</option>"; };
    var left = '<div class="list"><h1 style="margin-bottom:14px">Orders</h1><div class="filters"><input type="search" id="oq" data-inp="q" placeholder="Order or code" aria-label="Order or code" value="' + esc(S.f.q) + '"><select id="orule" data-chg="rule" aria-label="Decided by">' + opt("", "Any reason", S.f.rule) + ["code", "survey", "click", "view", "baseline", "ruling", "precedent"].map(function (r) { return opt(r, RULE[r], S.f.rule); }).join("") +
      '</select><select id="och" data-chg="ch" aria-label="Credited to">' + opt("", "Any channel", S.f.ch) + CH.map(function (c) { return opt(c, LBL[c], S.f.ch); }).join("") + '</select></div><p class="mute" style="margin-top:10px">' + plural(list.length, "order") + '</p><div class="rows">' +
      list.slice(0, 200).map(function (k) { var o = O[k]; return '<a class="item" id="o-' + o.id + '" href="' + url("orders/" + o.id) + '"' + (o.id === id ? ' aria-current="true"' : "") + '><span class="id">' + o.id + '</span><span>' + usd(o.usd) + "</span><small>" + esc(LBL[P.top(T.res[k].credit)]) + "</small><small>" + day(o.t) + "</small></a>"; }).join("") +
      (list.length > 200 ? '<p class="mute" style="padding:10px">First 200 shown. Search to narrow.</p>' : "") + (list.length ? "" : '<p class="empty">No order matches.</p>') + "</div></div>";
    return '<div class="split ' + (S.id ? "has" : "none") + '">' + left + '<article class="file">' + (i >= 0 ? orderFile(O[i], T.res[i]) : '<p class="empty">No order to show.</p>') + "</article></div>";
  }
  function orderFile(o, r) {
    var T = cur(), store = T.t.admin.stores.filter(function (s) { return s.id === o.store; })[0], open = T.cases.filter(function (c) { return c.order === o.id; })[0];
    return '<a class="btn back" href="' + url("orders") + '">All orders</a><div class="verdict"><h1><mark>' + esc(creditText(r.credit)) + '</mark></h1><span class="gap"></span>' + (open ? '<a class="btn" href="' + url("cases/" + open.id) + '">Case ' + open.id + "</a>" : btn("Dispute", "dispute", o.id, "", denied("case.open"))) + "</div>" +
      '<p><span class="id">' + o.id + "</span>, " + esc(store.name) + ", " + day(o.t) + ", " + o.cur + " " + num(o.value, 2) + ", " + (o.existing ? "returning" : "new") + " buyer</p>" + (S.disputing === o.id ? disputeForm(o, r) : "") +
      '<section class="sec"><div class="head"><h2>Path to the order</h2><span class="gap"></span><label class="mute" for="thr">Link needed</label><input type="range" id="thr" data-inp="thr" min="0.5" max="0.99" step="0.01" value="' + (S.thr || T.cfg.identity_threshold) + '" style="width:130px"><b style="width:36px">' + num(S.thr || T.cfg.identity_threshold, 2) + "</b></div>" + path(o, r) + preview(o, r) + "</section>" +
      '<section class="sec"><h2>Decision</h2><ol class="steps">' + r.steps.map(function (s) { return '<li class="' + (s.out === "won" ? "won" : s.out === "not reached" || s.out === "absent" ? "off" : "") + '"><span>' + RULE[s.rule] + "</span><span>" + OUT[s.out] + "</span><span>" + esc(say(s.why)) + "</span></li>"; }).join("") + "</ol></section>" +
      '<section class="sec two"><div><h2>Buyer</h2><dl class="facts" style="margin-top:8px"><dt>Said</dt><dd>' + (o.survey ? esc(o.survey.a === "Other" ? '"' + o.survey.text + '"' : o.survey.a) : "No answer") + "</dd><dt>Code</dt><dd>" + (o.code ? esc(o.code) + ", " + esc(o.code_owner) : "None") + '</dd></dl></div><div><h2>Claimed by</h2><p style="margin-top:8px">' + (o.cl.length ? o.cl.map(function (p) { return esc(D.platforms[p].label); }).join(", ") : "Nobody") + "</p></div></section>";
  }
  function preview(o, r) {
    var T = cur();
    if (!S.thr || Math.abs(S.thr - T.cfg.identity_threshold) < 0.005) return "";
    var c = copy(T.cfg); c.identity_threshold = S.thr;
    var x = E.resolve(o, c), a = creditText(x.credit), la = T.t.link_audit;
    return '<p style="margin-top:8px">At ' + num(S.thr, 2) + " this order goes to <b>" + esc(a) + "</b>" + (a === creditText(r.credit) ? ", as today." : ".") + (S.thr <= 0.55 ? " Links this weak join the same person " + Math.round(la.precision * 100) + "% of the time." : "") + "</p>";
  }
  /* Every device the order reaches is a lane; its label says how it was linked and how surely. */
  /* The engine's reasons carry ids; the page shows names. */
  function say(why) {
    var t = why.replace(/^last click: (\S+) \((\w+), ([\d.]+)h before the order, identity ([\d.]+)\)/, function (m, s, c, h, i) { return (SRC[s] || s) + (s === "utm" || s === "ref" ? " to " + LBL[c] : "") + ", " + before(h / 24) + " before, link " + num(i, 2); })
      .replace(/read as (\w+)/, function (m, c) { return "read as " + (LBL[c] || c); }).replace(/^claimed by ([^;]+)/, function (m, l) { return "claimed by " + l.split(", ").map(function (p) { return D.platforms[p] ? D.platforms[p].label : p; }).join(", "); });
    return t.charAt(0).toUpperCase() + t.slice(1);
  }
  function names(t) { t = t.replace(/\b(meta|google|reddit|affiliate|creator|email|organic|wom)\b/g, function (c) { return LBL[c].replace(/ (Ads|\(.*\)|& .*)$/, ""); }); return t.charAt(0).toUpperCase() + t.slice(1); }
  function lanes(o) {
    var root = "ord_" + o.id, conf = {}, via = {}, owner = {};
    o.g.n.forEach(function (n) { conf[n[0]] = n[1]; });
    var best = {}; best[root] = 1; var todo = [root];
    while (todo.length) { var n = todo.shift(); o.g.e.forEach(function (e) { [[e[0], e[1]], [e[1], e[0]]].forEach(function (x) { if (x[0] === n && best[n] * e[3] > (best[x[1]] || 0) + 1e-9) { best[x[1]] = best[n] * e[3]; via[x[1]] = [n, e[2]]; todo.push(x[1]); } }); }); }
    var mail = o.g.e.filter(function (e) { return e[0] === root || e[1] === root; }).map(function (e) { return e[0] === root ? e[1] : e[0]; })[0];
    o.g.e.forEach(function (e) { [[e[0], e[1]], [e[1], e[0]]].forEach(function (x) { if (x[0].indexOf("em_") === 0 && x[0] !== mail && x[1].indexOf("ck_") === 0 && D.edge_kinds[e[2]] === "checkout") owner[x[1]] = 1; }); });
    var out = o.g.n.filter(function (n) { return n[0].indexOf("ck_") === 0; }).map(function (n) {
      var k = D.edge_kinds[via[n[0]] ? via[n[0]][1] : 0], main = o.ev.some(function (e) { return e.ck === n[0] && e.dev; });
      return { id: n[0], conf: n[1], how: { checkout: "checked out here", "logged-in session": "logged in here", "email click (Klaviyo _kx)": "opened an email here", "IP + user agent (probabilistic)": "same network" }[k] || k, main: main, other: owner[n[0]] && k.indexOf("IP") === 0, ev: o.ev.filter(function (e) { return e.ck === n[0]; }) };
    });
    return out.sort(function (a, b) { return b.conf - a.conf || (a.id < b.id ? -1 : 1); });
  }
  function winner(o, r) {
    if (["click", "view", "precedent"].indexOf(r.rule) < 0) return null;
    var c = P.top(r.credit), T = cur(), k = r.rule === "view" ? "view" : "click";
    return o.ev.filter(function (e) { return e.k === k && e.ch === c && e.conf >= T.cfg.identity_threshold && !(k === "click" && e.brand && T.cfg.brand_is_navigation); }).sort(E.byAge)[0] || null;
  }
  function path(o, r) { var L = lanes(o); S.draw.push(function () { drawPath(o, r, L); }); return '<div id="path" style="min-height:' + (L.length * 62 + 34) + 'px"></div>'; }
  function drawPath(o, r, L) {
    var el = $("#path"), W = el.clientWidth; if (!W) return;
    var side = W < 620 ? 0 : 168, H = L.length * (side ? 56 : 88) + 30, thr = S.thr || cur().cfg.identity_threshold, win = winner(o, r), rowH = side ? 56 : 88;
    var x0 = side + 10, x1 = W - 26, X = function (a) { return x1 - 24 - (x1 - 24 - x0) * Math.log(1 + a * 24) / Math.log(1 + 24 * 30); };
    var s = '<svg width="' + W + '" height="' + H + '" role="img" aria-label="Touches by device before the order">';
    [[30, "30 days"], [7, "7 days"], [1, "1 day"], [1 / 12, "2 h"]].forEach(function (g) { s += '<line x1="' + X(g[0]) + '" x2="' + X(g[0]) + '" y1="0" y2="' + (H - 22) + '" stroke="#d5d9df"/><text x="' + X(g[0]) + '" y="' + (H - 6) + '" text-anchor="' + (g[0] === 30 ? "start" : "middle") + '">' + g[1] + "</text>"; });
    s += '<line x1="' + x1 + '" x2="' + x1 + '" y1="0" y2="' + (H - 22) + '" stroke="#14161a" stroke-width="2"/><text class="b" x="' + (x1 + 8) + '" y="' + (H - 6) + '" text-anchor="end">Order</text>';
    L.forEach(function (l, i) {
      var y = i * rowH + (side ? 28 : 62), ok = l.conf >= thr, ty = side ? y - 3 : y - 48;
      s += '<g><text class="b" x="0" y="' + ty + '">' + (l.main ? "Checkout device" : l.other ? "Another buyer's device" : "Other device") + '</text><text x="0" y="' + (ty + 15) + '" ' + (ok ? "" : 'style="fill:#b3201a"') + ">" + num(l.conf, 2) + " " + (ok ? l.how : "too weak, " + l.how) + "</text>" +
        '<line x1="' + x0 + '" x2="' + x1 + '" y1="' + y + '" y2="' + y + '" stroke="#14161a" stroke-width="1.5"' + (ok ? "" : ' stroke-dasharray="3 4"') + "/>";
      var last = -99, up = true;
      l.ev.forEach(function (e) {
        var x = X(e.age), w = win && e.id === win.id, name = (e.brand ? "Brand search" : e.flow ? "Reminder email" : e.k === "session" ? (e.src === "direct" ? "Direct visit" : "Organic visit") : e.k === "view" ? LBL[e.ch].split(" ")[0] + " view" : e.partner || LBL[e.ch].split(" ")[0] + (e.ch === "email" ? "" : " click"));
        up = x - last < 96 ? !up : true; last = x;
        s += "<g><title>" + esc((SRC[e.src] || e.src) + ", " + LBL[e.ch] + (e.camp ? ", " + e.camp : "") + ", " + before(e.age) + " before") + "</title>" +
          (e.k === "session" ? '<rect x="' + (x - 4) + '" y="' + (y - 4) + '" width="8" height="8" fill="#14161a"/>' : '<circle cx="' + x + '" cy="' + y + '" r="' + (w ? 9 : 6) + '" fill="' + (w ? "#74bdea" : e.k === "view" ? "#fff" : "#14161a") + '" stroke="#14161a" stroke-width="2"/>') +
          '<text x="' + Math.min(Math.max(x, x0 + 30), W - 40) + '" y="' + (up ? y - 13 : y + 22) + '" text-anchor="middle" class="' + (w ? "b" : "ink") + '">' + esc(name) + "</text></g>";
      });
      s += "</g>";
    });
    el.style.minHeight = ""; el.innerHTML = s + "</svg>";
    if (!o.ev.length) el.insertAdjacentHTML("beforeend", '<p class="mute">No click, view or visit was recorded.</p>');
  }
  function disputeForm(o, r) {
    var opts = cur().t.tenant.partners.map(function (p) { return ['p:' + p.code, p.owner]; }).concat(CH.filter(function (c) { return !(r.credit[c] >= 1); }).map(function (c) { return ["c:" + c, LBL[c]]; }));
    return '<form data-form="dispute" data-arg="' + o.id + '" style="background:var(--tray);padding:16px;margin-top:16px"><div class="two"><div class="field"><label class="lab" for="dwho">Credit should go to</label><select id="dwho">' + opts.map(function (x) { return '<option value="' + esc(x[0]) + '">' + esc(x[1]) + "</option>"; }).join("") + '</select></div><div class="field"><label class="lab" for="dnote">Note</label><input type="text" id="dnote" maxlength="500"></div></div><button class="btn go">Open case</button> ' + btn("Cancel", "nodispute") + "</form>";
  }

  /* ------------------------------------------------------------ cases */
  function vCases() {
    var T = cur(), open = T.cases.filter(function (c) { return c.status === "open"; }), ruled = T.cases.filter(function (c) { return c.status !== "open"; }), list = S.f.stage === "open" ? open : ruled;
    if (S.id === "statement") return statementView();
    var c = T.cases.filter(function (x) { return x.id === S.id; })[0];
    if (S.id && !c) return missing("No case " + S.id + " at " + T.t.tenant.name, "cases", "All cases");
    c = c || list[0];
    var left = '<div class="list"><div class="head" style="margin-bottom:14px"><h1>Cases</h1><span class="gap"></span><a class="btn" href="' + url("cases/statement") + '">Check a statement</a></div>' + seg("Cases", "stage", [["open", "Open " + open.length], ["ruled", "Ruled " + ruled.length]], S.f.stage) + '<div class="rows">' +
      list.map(function (x) { var o = T.t.orders[orderOf(x.order)]; return '<a class="item" id="c-' + x.id + '" href="' + url("cases/" + x.id) + '"' + (c && x.id === c.id ? ' aria-current="true"' : "") + "><b>" + esc(name(x)) + "</b><span>" + usd(o.usd) + '</span><small class="id">' + x.order + "</small><small>" + x.id + "</small></a>"; }).join("") + (list.length ? "" : '<p class="empty">' + (S.f.stage === "open" ? "No open cases." : "Nothing ruled yet.") + "</p>") + "</div></div>";
    return '<div class="split ' + (S.id ? "has" : "none") + '">' + left + '<article class="file">' + (c ? caseFile(c) : "") + "</article></div>";
  }
  function name(c) { return c.by.replace(/ \(.*\)/, "") + (c.partner ? "" : ", " + LBL[c.ch].replace(" Ads", "")); }
  function bestFor(c) { var T = cur(); return T.best[c.id] || (T.best[c.id] = P.best(T.t, T.cfg, T.t.orders[orderOf(c.order)], c.ch, c.partner)); }
  function caseFile(c) {
    var T = cur(), i = orderOf(c.order), o = T.t.orders[i], r = T.res[i], st = P.standing(o, T.cfg, c.ch, c.partner), has = r.credit[c.ch] >= 1;
    var head = '<a class="btn back" href="' + url("cases") + '">All cases</a><h1>' + esc(name(c)) + " wants " + c.order + '</h1><p style="margin-top:4px">' + usd(o.usd) + (c.partner ? ", " + "$" + num(o.usd * P.COMMISSION, 2) + " commission" : "") + ", opened " + new Date(c.opened + "T00:00:00Z").toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" }) + '. <a href="' + url("orders/" + c.order) + '">Open the order</a></p>' + (c.note ? '<p class="mute" style="margin-top:8px">"' + esc(c.note) + '"</p>' : "");
    var win = r.steps.filter(function (s) { return s.out === "won"; })[0];
    var sides = '<section class="sec two"><div><h2>For ' + esc(c.partner || LBL[c.ch]) + "</h2><ul style=\"margin-top:6px\">" + (st.length ? st.map(function (s) { return '<li class="' + (s.ok ? "" : "bad") + '">' + esc(s.text.charAt(0).toUpperCase() + s.text.slice(1)) + "</li>"; }).join("") : '<li class="mute">No evidence on this order</li>') + "</ul></div><div><h2>Credited to " + esc(creditText(r.credit)) + '</h2><p style="margin-top:6px">' + esc(say(win.why)) + "</p></div></section>";
    var pic = '<section class="sec">' + path(o, r) + "</section>";
    return head + sides + pic + (c.status === "open" ? rulingForm(c, o, has) : ruledBox(c));
  }
  function ruledBox(c) {
    var text = { keep: "Today's credit stands", order: "This order moved to " + LBL[c.ch], precedent: "Precedent set" }[c.outcome];
    return '<section class="sec"><div class="head"><h2>' + text + "</h2><span class=\"gap\"></span>" + btn("Withdraw ruling", "withdraw", c.id, "", denied("case.rule")) + '</div><dl class="facts">' + (c.precedent ? "<dt>Rule</dt><dd>" + esc(names(E.describe(c.precedent))) + "</dd><dt>Orders moved</dt><dd>" + c.moved + "</dd>" : "") + "<dt>Reason</dt><dd>" + esc(c.reason) + "</dd><dt>Ruled by</dt><dd>" + esc(who(c.ruled_by)) + "</dd></dl></section>";
  }
  function rulingForm(c, o, has) {
    var T = cur(), ok = P.canRule(o, T.cfg, c.ch, c.partner), b = bestFor(c), bad = stale(), no = denied("case.rule");
    var pick = S.pick && S.pick.c === c.id ? S.pick.v : has ? "keep" : b.pick !== null ? "p" + b.pick : "keep";
    var opt = function (v, title, text, off) { return '<label class="choice' + (pick === v ? " on" : "") + (off ? " no" : "") + '"><input type="radio" name="ruling" id="r-' + v + '" value="' + v + '" data-chg="pick"' + (pick === v ? " checked" : "") + (off || no ? " disabled" : "") + "><div><b>" + title + "</b>" + text + "</div></label>"; };
    var pre = b.rows.map(function (p, i) {
      var x = p.replay, v = x.buyers, frozen = bad[p.credit] || bad[p.over.ch], n = v["new"] + v.old + v.other, bars = "";
      ["new", "old", "other"].forEach(function (k) { for (var j = 0; j < v[k]; j++) bars += '<i class="' + (k === "old" ? "old" : k === "other" ? "oth" : "") + '"></i>'; });
      return opt("p" + i, esc(names(p.text)), "Moves " + plural(x.moved.length, "past order") + ", " + usd(x.usd) + (x.ok ? ". Survey match " + num(x.before.agreement, 1) + "% to " + num(x.after.agreement, 1) + "%" : "") +
        (n ? '<div class="votes" role="img" aria-label="' + v["new"] + " of " + n + " surveyed buyers named " + LBL[p.credit] + '">' + bars + "</div>" + v["new"] + " of " + n + " buyers in this situation named " + LBL[p.credit] : "") +
        (frozen ? '<div class="bad">Its data stopped arriving</div>' : x.ok ? "" : '<div class="bad">' + esc(x.reasons[0].charAt(0).toUpperCase() + x.reasons[0].slice(1)) + "</div>"), !x.ok || frozen);
    }).join("");
    var i = orderOf(c.order);
    return '<section class="sec"><h2>Ruling</h2><form data-form="rule" data-arg="' + c.id + '"><fieldset style="border:0;margin:8px 0 16px;padding:0"><legend class="vh">Ruling</legend>' +
      opt("keep", has ? "Close, the rules already credit " + esc(LBL[c.ch]) : "Keep " + esc(creditText(T.res[i].credit)), "") + (has ? "" : opt("order", "Move this order only", ok.ok ? "" : '<span class="bad">' + esc(ok.why.charAt(0).toUpperCase() + ok.why.slice(1)) + "</span>", !ok.ok) + pre) +
      '</fieldset><div class="field"><label class="lab" for="reason">Reason</label><textarea id="reason" data-inp="reason" rows="2" maxlength="500"' + (no ? " disabled" : "") + ">" + esc(S.reason || "") + '</textarea></div><button class="btn go" id="dorule"' + (no ? ' disabled title="' + esc(no) + '"' : "") + ">" + (pick.charAt(0) === "p" ? "Set precedent" : pick === "order" ? "Move order" : "Keep credit") + "</button>" + (no ? ' <span class="mute">' + esc(no) + "</span>" : "") + "</form></section>";
  }
  function statementView() {
    var T = cur(), ps = T.t.tenant.partners, st = T.st, sel = S.partner && ps.some(function (p) { return p.code === S.partner; }) ? S.partner : ps.filter(function (p) { return p.channel === "affiliate"; })[0].code;
    var L = { contested: "Contested", answered: "Buyer named someone else", unsupported: "No evidence", credited: "Already credited", unknown: "Not in the ledger", duplicate: "Duplicate" }, order = Object.keys(L);
    var out = "";
    if (st) {
      var openFor = function (r) { return T.cases.some(function (c) { return c.order === r.order && c.status === "open" && c.partner === st.partner; }); }, fresh = st.rows.filter(function (r) { return r.status === "contested" && !openFor(r); }).length;
      out = '<section class="sec"><div class="head"><h2>' + plural(st.rows.length, "line") + ", $" + num(st.commission, 2) + ' commission due</h2><span class="gap"></span>' + btn("Download CSV", "stcsv") + btn(fresh ? "Open " + plural(fresh, "case") : "No new cases", "stopen", "", "go", fresh ? denied("case.open") : "Every contested line has a case") + '</div><div class="scroll"><table><thead><tr><th>Order</th><th>Result</th><th>Why</th><th class="r">Order value</th></tr></thead><tbody>' +
        st.rows.slice().sort(function (a, b) { return order.indexOf(a.status) - order.indexOf(b.status); }).slice(0, 300).map(function (r) { return '<tr><td class="id">' + (r.usd ? '<a href="' + url("orders/" + r.order) + '">' + esc(r.order) + "</a>" : esc(r.order)) + '</td><td class="' + (r.status === "contested" ? "" : "mute") + '">' + (r.status === "contested" ? "<b>Contested</b>" : L[r.status]) + "</td><td>" + esc(names(r.why)) + '</td><td class="r">' + (r.usd ? usd(r.usd) : "") + "</td></tr>"; }).join("") + "</tbody></table></div></section>";
    }
    return '<div class="head"><h1>Partner statement</h1><span class="gap"></span><a class="btn" href="' + url("cases") + '">All cases</a></div><form data-form="statement" style="max-width:640px">' + (S.err ? '<p class="note" role="alert">' + esc(S.err) + "</p>" : "") + '<div class="field"><label class="lab" for="partner">Partner</label><select id="partner" data-chg="partner">' + ps.map(function (p) { return '<option value="' + p.code + '"' + (p.code === sel ? " selected" : "") + ">" + esc(p.owner) + ", " + p.code + "</option>"; }).join("") +
      '</select></div><div class="field"><label class="lab" for="lines">Orders they claim, one per line or CSV</label><textarea id="lines" data-inp="lines" rows="7" class="id">' + esc(S.lines == null || S.linesFor !== S.tid + sel ? sample(sel) : S.lines) + '</textarea></div><button class="btn' + (st ? "" : " go") + '">Check</button></form>' + out;
  }
  function sample(code) {
    var T = cur(), p = T.t.tenant.partners.filter(function (x) { return x.code === code; })[0], ids = [], k = {};
    T.t.orders.forEach(function (o, i) {
      var link = o.ev.some(function (e) { return e.partner === code; }), kind = o.code === code ? "code" : link && T.res[i].credit[p.channel] ? "link" : link ? "lost" : null;
      if (kind && (k[kind] = (k[kind] || 0) + 1) <= 6) ids.push(o.id + "," + num(o.value, 2).replace(",", ""));
    });
    var none = T.t.orders.filter(function (o) { return !o.code && !o.ev.length; }).slice(0, 2).map(function (o) { return o.id + "," + o.value; });
    return "order,amount\n" + ids.concat(none, [ids[0], "WEB-88231,59.00"]).filter(Boolean).join("\n");
  }

  /* ------------------------------------------------------------ rules */
  var SET = { leaked_codes: "Leaked codes", brand_is_navigation: "Ignore branded search clicks", email_flow_defers: "Earlier click outranks reminder emails", baseline_split: "Unexplained orders go to", identity_threshold: "Device link needed", claims_as_evidence: "Platform claims used as evidence", lookback_days: "Days to look back", view_weight: "Credit for an ad view", "view_weight.meta": "Credit for a Meta view", "view_weight.reddit": "Credit for a Reddit view" };
  function val(v) {
    if (v === true) return "Yes"; if (v === false) return "No";
    if (Array.isArray(v)) return v.length ? v.map(function (x) { return LBL[x] || x; }).join(", ") : "None";
    if (v && typeof v === "object") { var k = Object.keys(v).sort(function (a, b) { return v[b] - v[a]; }); return k.length ? k.map(function (c) { return LBL[c].replace(/ \(.*| & .*/, "") + " " + Math.round(v[c] * 100) + "%"; }).join(", ") : LBL.organic; }
    return String(v);
  }
  function vRules() {
    var T = cur(), wait = waiting(T), done = T.t.proposals.filter(function (p) { return wait.indexOf(p) < 0; }), g = !!T.t.tests.length, no = denied("proposal.approve");
    var pass = wait.filter(function (p) { return evalP(p).ok; });
    var row = function (p) {
      var e = evalP(p), open = S.open[p.id], b = e.before, a = e.after, moved = 0;
      if (open) { var r2 = E.run(T.t.orders, e.cfg); r2.forEach(function (x, i) { if (JSON.stringify(x.credit) !== JSON.stringify(T.res[i].credit)) moved++; }); }
      return '<tr class="prop"><td><button type="button" class="link" style="text-align:left;font-weight:700" id="open-' + p.id + '" data-act="expand" data-arg="' + p.id + '" aria-expanded="' + !!open + '">' + esc(p.title) + "</button>" + (p.drafted_by === "sample" ? ' <span class="mute">Sample</span>' : p.drafted_by === "claude" ? ' <span class="mute">Model draft</span>' : "") +
        (e.ok ? "" : '<div class="bad">' + esc(e.reasons[0].replace(/^policy: /, "").replace(/^./, function (m) { return m.toUpperCase(); })) + "</div>") + '</td><td class="r nw">' + num(b.agreement, 1) + "% to " + num(a.agreement, 1) + '%</td><td class="r nw">' + (g ? num(b.geo_gap, 1) + " to " + num(a.geo_gap, 1) : '<span class="mute">No test</span>') + '</td><td class="r nw">' +
        (e.ok ? btn("Approve", "approve", p.id, "", no) : "") + " " + btn("Reject", "reject", p.id, "", denied("proposal.reject")) + "</td></tr>" + (S.rejecting === p.id ? '<tr><td colspan="4"><form data-form="reject" data-arg="' + p.id + '" style="display:flex;gap:8px;align-items:end"><div style="flex:1"><label class="lab" for="rnote">Why reject it</label><input type="text" id="rnote" maxlength="500"></div><button class="btn go">Reject</button>' + btn("Cancel", "noreject") + "</form></td></tr>" : "") +
        (open ? '<tr><td colspan="4" style="background:var(--tray);padding:12px 16px"><div class="two"><div><h3>Evidence</h3><ul>' + p.evidence.map(function (x) { return "<li>" + esc(x) + "</li>"; }).join("") + '</ul></div><div><h3>Change</h3><dl class="facts">' + p.change.map(function (c) { return "<dt>" + SET[c.path] + "</dt><dd>" + esc(c.op === "add" ? "Add " + c.value : val(c.value)) + "</dd>"; }).join("") + "<dt>Orders that change</dt><dd>" + num(moved) + "</dd></dl></div></div></td></tr>" : "");
    };
    var c = T.cfg, live = ["leaked_codes", "brand_is_navigation", "email_flow_defers", "view_weight", "baseline_split", "identity_threshold", "lookback_days"];
    return '<div class="head"><h1>Rules</h1><span class="gap"></span>' + (pass.length > 1 ? btn("Approve all that pass", "all", "", "go", no) : "") + "</div>" +
      (wait.length ? '<div class="scroll"><table class="stack"><thead><tr><th>Proposed change</th><th class="r">Survey match</th><th class="r">Gap to geo tests, points</th><th><span class="vh">Decide</span></th></tr></thead><tbody>' + wait.map(row).join("") + "</tbody></table></div>" : '<p class="empty">No proposals waiting.</p>') +
      '<div class="two sec"><section><h2>In force, v' + c.version + '</h2><dl class="facts" style="margin-top:10px">' + live.map(function (k) { return "<dt>" + SET[k] + "</dt><dd>" + esc(val(c[k])) + "</dd>"; }).join("") + "</dl>" +
      (c.precedents.length || Object.keys(c.rulings).length ? '<h3 style="margin-top:20px">Precedents and rulings</h3><ul style="margin-top:6px">' + c.precedents.map(function (p) { return '<li><a href="' + url("cases/" + p.id) + '">' + p.id + "</a> " + esc(names(E.describe(p))) + "</li>"; }).join("") + Object.keys(c.rulings).map(function (o) { return '<li><a href="' + url("cases/" + c.rulings[o]["case"]) + '">' + c.rulings[o]["case"] + "</a> " + o + " goes to " + LBL[c.rulings[o].ch] + "</li>"; }).join("") + "</ul>" : "") +
      '</section><section><h2>Versions</h2><table style="margin-top:4px"><tbody>' + T.history.slice().reverse().map(function (h, i) { return '<tr><td><b>v' + h.version + "</b></td><td>" + esc(h.why.charAt(0).toUpperCase() + h.why.slice(1)) + '<div class="mute">' + esc(who(h.by)) + '</div></td><td class="r">' + (i ? btn("Restore", "restore", h.version, "", denied("config.revert")) : "Live") + "</td></tr>"; }).join("") + "</tbody></table>" +
      (done.length ? '<h3 style="margin-top:20px">Decided</h3><ul>' + done.map(function (p) { var s = T.props[p.id]; return "<li>" + esc(p.title) + ': <span class="mute">' + s.status + " by " + esc(who(s.by)) + (s.note ? ", " + esc(s.note) : "") + "</span></li>"; }).join("") + "</ul>" : "") + "</section></div>";
  }

  /* ------------------------------------------------------------ budget */
  function plan(T, best) {
    var b = T.b, o = { move: b.move, locks: b.locks };
    if (b.budget != null) o.budget = b.budget;
    if (!best && b.spend) o.spend = b.spend;
    return P.recommend(T.t.mmm, T.t.value, T.t.tests, o);
  }
  function bhead(sub, right) { return '<div class="head"><h1>Budget</h1><div class="seg">' + [["", "Split"], ["tests", "Geo tests"]].map(function (x) { return '<a href="' + url("budget" + (x[0] ? "/" + x[0] : "")) + '"' + (x[0] === sub ? ' aria-current="page"' : "") + ">" + x[1] + "</a>"; }).join("") + '</div><span class="gap"></span>' + (right || "") + "</div>"; }
  function vBudget() {
    if (S.id === "tests") return vTests();
    var T = cur(), b = T.b, r = plan(T), x = r.spend, bad = Object.keys(stale()).filter(function (c) { return PAID.indexOf(c) >= 0; }), over = PAID.reduce(function (s, c) { return s + x[c]; }, 0) - r.budget, mine = !!b.spend;
    var off = denied("plan.approve") || (bad.length ? "Data stopped for " + bad.map(function (c) { return LBL[c]; }).join(", ") : over > 1 ? "The split is over budget" : r.sure < 0.5 ? "More likely to lose money than today's split" : PAID.every(function (c) { return x[c] === r.rows[PAID.indexOf(c)].now; }) ? "Same as today" : "");
    var worth = PAID.map(function (c) { return [c, r.worth[c]]; }).sort(function (a, z) { return z[1] - a[1]; })[0];
    S.plan = r;
    S.draw.push(function () { r.rows.forEach(function (q) { drawCurve(T, r, q); }); });
    return bhead("", (mine ? btn("Best split", "best") : "") + btn("Approve split", "plan", "", "go", off)) +
      (bad.length ? '<p class="note">Data stopped for ' + bad.map(function (c) { return LBL[c]; }).join(", ") + '. <a href="' + url("settings") + '">See connections</a></p>' : "") + (r.conflict ? '<p class="note">A geo test and the spend history disagree. The split leans on the test; run another before moving much money.</p>' : "") +
      '<dl class="answer"><div><dt>Profit against today, a week</dt><dd class="' + (r.profit < 0 ? "bad" : "") + '">' + plus(Math.round(r.profit), usd) + "</dd></div><div><dt>8 in 10 chance of</dt><dd>" + usd(Math.round(r.low)) + " to " + usd(Math.round(r.high)) + "</dd></div><div><dt>Beats today</dt><dd>" + (r.sure > 0.99 ? "Over 99%" : pc(r.sure)) + "</dd></div><div><dt>Orders a week</dt><dd>" + plus(Math.round(r.orders)) + "</dd></div>" + (r.held > 1 ? "<div><dt>Held back</dt><dd>" + usd(r.held) + "</dd></div>" : over > 1 ? '<div><dt>Over budget</dt><dd class="bad">' + usd(over) + "</dd></div>" : "") + "</dl>" +
      r.rows.map(function (q) {
        var c = q.channel, lim = r.limits[c], lock = b.locks.indexOf(c) >= 0;
        return '<div class="chan"><div><h2>' + LBL[c] + '</h2><label class="check mute"><input type="checkbox" id="lock-' + c + '" data-chg="lock" data-arg="' + c + '"' + (lock ? " checked" : "") + '>Keep as is</label></div><div><label class="vh" for="n-' + c + '">Weekly spend, ' + LBL[c] + '</label><div class="money"><input type="number" id="n-' + c + '" data-chg="spend" data-arg="' + c + '" min="' + lim[0] + '" max="' + lim[1] + '" step="50" value="' + Math.round(x[c]) + '"' + (lock ? " disabled" : "") + '></div><input type="range" id="g-' + c + '" data-inp="slide" data-arg="' + c + '" min="' + lim[0] + '" max="' + lim[1] + '" step="50" value="' + x[c] + '" aria-label="Weekly spend, ' + LBL[c] + '" style="margin-top:10px"' + (lock ? " disabled" : "") + '><div class="mute">Today ' + usd(q.now) + (x[c] !== q.now ? ", " + plus(Math.round(100 * (x[c] / q.now - 1))) + "%" : "") + '</div></div><div id="curve-' + c + '" style="min-height:96px"></div><div class="cost"><div class="mute">Next order costs</div><b style="font-size:16px">' + usd(q.next) + '</b> <span class="mute">(' + usd(q.next_low) + " to " + usd(q.next_high) + ')</span><div class="' + (q.next > T.t.value ? "bad" : "mute") + '">Worth ' + usd(T.t.value) + "</div></div></div>";
      }).join("") +
      '<div class="two sec"><section><h2>Limits</h2><div style="display:flex;gap:28px;flex-wrap:wrap;margin-top:12px"><div style="width:170px"><label class="lab" for="total">Budget a week</label><div class="money"><input type="number" id="total" data-chg="total" min="500" step="100" value="' + Math.round(r.budget) + '"></div></div><div><span class="lab">Largest move per channel</span>' + seg("Largest move per channel", "move", [[0.2, "20%"], [0.4, "40%"], [0.6, "60%"]], b.move) + "</div></div></section>" +
      '<section><h2>What to test next</h2><table style="margin-top:4px"><thead><tr><th>Channel</th><th class="r">Share of orders, likely range</th><th class="r">Knowing it is worth</th><th></th></tr></thead><tbody>' + PAID.map(function (c) { return "<tr><td>" + LBL[c] + '</td><td class="r nw">' + pc(r.share[c].low) + " to " + pc(r.share[c].high) + '</td><td class="r nw">' + (r.worth[c] < 5 ? "Little" : usd(r.worth[c]) + " a week") + '</td><td class="r">' + (c === worth[0] && worth[1] >= 5 ? btn("Design test", "design", c) : "") + "</td></tr>"; }).join("") + "</tbody></table></section></div>" +
      (T.plans.length ? '<section class="sec"><h2>Approved</h2><div class="scroll"><table><thead><tr><th>Split</th>' + PAID.map(function (c) { return '<th class="r">' + LBL[c] + "</th>"; }).join("") + '<th class="r">Expected</th><th></th></tr></thead><tbody>' + T.plans.slice().reverse().map(function (p) { return "<tr><td><b>" + p.id + "</b> " + (p.status === "live" ? "Live" : '<span class="mute">Replaced</span>') + (p.status === "live" && p.basis !== basis(T) ? ' <span class="bad">Evidence changed since</span>' : "") + "</td>" + PAID.map(function (c) { return '<td class="r">' + usd(p.spend[c]) + "</td>"; }).join("") + '<td class="r">' + plus(p.profit, usd) + '</td><td class="r">' + btn("CSV", "plancsv", p.id) + "</td></tr>"; }).join("") + "</tbody></table></div></section>" : "");
  }
  function basis(T) { return T.t.tests.map(function (x) { return x.id; }).join(); }
  function drawCurve(T, r, q) {
    var el = $("#curve-" + q.channel), W = el.clientWidth, H = 96, top = Math.max(q.now, r.limits[q.channel][1]) * 1.25, xs = [];
    for (var i = 0; i <= 24; i++) xs.push(top * i / 24);
    var c = P.curve(T.t.mmm, r.w, q.channel, xs), max = c[24].high || 1, X = function (v) { return 4 + (W - 12) * v / top; }, Y = function (v) { return H - 18 - (H - 26) * v / max; };
    var line = function (k) { return c.map(function (p) { return X(p.x).toFixed(1) + "," + Y(p[k]).toFixed(1); }); };
    el.innerHTML = '<svg width="' + W + '" height="' + H + '" role="img" aria-label="Orders a week by spend: ' + num(q.was) + " today, " + num(q.orders) + ' with this split"><polygon points="' + line("low").concat(line("high").reverse()).join(" ") + '" fill="#e4e7ec"/><polyline points="' + line("mean").join(" ") + '" fill="none" stroke="#14161a" stroke-width="2"/><line x1="4" x2="' + (W - 8) + '" y1="' + (H - 18) + '" y2="' + (H - 18) + '" stroke="#8b93a0"/><circle cx="' + X(q.now) + '" cy="' + Y(q.was) + '" r="5" fill="#fff" stroke="#14161a" stroke-width="2"/><circle cx="' + X(q.plan) + '" cy="' + Y(q.orders) + '" r="7" fill="#74bdea" stroke="#14161a" stroke-width="2"/><text x="4" y="' + (H - 3) + '">$0</text><text x="' + (W - 8) + '" y="' + (H - 3) + '" text-anchor="end">' + usd(Math.round(top / 100) * 100) + '</text><text class="b" x="' + Math.max(4, Math.min(X(q.plan) - 6, W - 92)) + '" y="' + Math.min(H - 24, Y(q.orders) + 26) + '">' + num(q.orders) + " orders</text></svg>";
  }

  /* ------------------------------------------------------------ geo tests */
  var GRID = { ME: [10, 0], WI: [5, 1], NH: [10, 1], WA: [0, 2], ID: [1, 2], MT: [2, 2], ND: [3, 2], MN: [4, 2], IL: [5, 2], MI: [6, 2], NY: [8, 2], MA: [9, 2], RI: [10, 2], OR: [0, 3], NV: [1, 3], WY: [2, 3], SD: [3, 3], IA: [4, 3], IN: [5, 3], OH: [6, 3], PA: [7, 3], NJ: [8, 3], CT: [9, 3],
    CA: [0, 4], UT: [1, 4], CO: [2, 4], NE: [3, 4], MO: [4, 4], KY: [5, 4], WV: [6, 4], VA: [7, 4], MD: [8, 4], AZ: [1, 5], NM: [2, 5], KS: [3, 5], AR: [4, 5], TN: [5, 5], NC: [6, 5], SC: [7, 5], OK: [3, 6], LA: [4, 6], MS: [5, 6], AL: [6, 6], GA: [7, 6], TX: [3, 7], FL: [8, 7] };
  function tiles(held, leaked, dropped) {
    return '<div class="tiles" role="img" aria-label="Ads off in ' + held.join(", ") + '">' + cur().t.geo.states.map(function (s) { var g = GRID[s]; return '<span class="' + ((dropped || []).indexOf(s) >= 0 ? "out" : (leaked || []).indexOf(s) >= 0 ? "leak" : held.indexOf(s) >= 0 ? "held" : "") + '" style="grid-column:' + (g[0] + 1) + ";grid-row:" + (g[1] + 1) + '">' + s + "</span>"; }).join("") + "</div>";
  }
  function left(x) { return x.status === "running" ? Math.max(0, x.weeks_left - (x.skip || 0)) : 0; }
  function state(x) { return x.status === "running" ? (left(x) ? "Week " + (x.weeks - left(x) + 1) + " of " + x.weeks : "Ready to read") : x.status === "ready" ? "Ready to read" : x.status === "accepted" ? "In use" : "Not used"; }
  function openTest(T) { return T.exps.filter(function (x) { return x.status === "running" || x.status === "ready"; })[0]; }
  function vTests() {
    var T = cur(), id = S.sub, x = T.exps.filter(function (e) { return e.id === id; })[0], old = T.base.filter(function (e) { return e.id === id; })[0];
    if (id && id !== "new" && !x && !old) return missing("No test " + id + " at " + T.t.tenant.name, "budget/tests", "All tests");
    if (!id && T.exps.length) { x = T.exps[T.exps.length - 1]; id = x.id; }
    var items = T.exps.slice().reverse().map(function (e) { return [e.id, e.channel, state(e)]; }).concat(T.base.map(function (e) { return [e.id, e.channel, "In use"]; }));
    var L = '<div class="list"><div class="rows" style="margin-top:0">' + items.map(function (e) { return '<a class="item" id="t-' + e[0] + '" href="' + url("budget/tests/" + e[0]) + '"' + (id === e[0] ? ' aria-current="true"' : "") + "><b>" + LBL[e[1]] + "</b><span>" + e[0] + "</span><small>" + e[2] + "</small></a>"; }).join("") + "</div></div>";
    return bhead("tests", id === "new" ? "" : '<a class="btn' + (openTest(T) ? "" : " go") + '" href="' + url("budget/tests/new") + '">Design test</a>') + '<div class="split ' + (S.sub ? "has" : "none") + '">' + L + '<article class="file"><a class="btn back" href="' + url("budget/tests") + '">All tests</a>' + (id === "new" ? designer(T) : x ? testFile(T, x) : old ? '<h1>' + LBL[old.channel] + '</h1><dl class="facts" style="margin-top:16px"><dt>Method</dt><dd>' + esc(old.method) + "</dd><dt>When</dt><dd>" + esc(old.weeks) + "</dd><dt>Share of orders it adds</dt><dd><b>" + pc(old.measured, 1) + "</b> ±" + num(100 * old.ci, 1) + " points</dd></dl>" : "") + "</article></div>";
  }
  function read(T, x) {
    var g = T.t.geo, key = x.dropped.join();
    if (!x.r || x.r.key !== key) { x.r = P.readout(g, P.outcome(g, x.held, x.weeks, T.t.tenant.mix[x.channel], x.leaks), x.held, x.weeks, x.seed, x.leaks, x.dropped); x.r.key = key; }
    return x.r;
  }
  function testFile(T, x) {
    var head = "<h1>" + LBL[x.channel] + '</h1><p style="margin-top:4px">' + x.id + ", ads off in " + (x.held.length - x.dropped.length) + " states for " + x.weeks + " weeks, " + pc(x.share) + " of orders</p>", closed = x.status === "accepted" || x.status === "discarded", no = denied("test.accept");
    if (left(x)) return head + '<div class="two sec"><div><h2>' + state(x) + '</h2><p style="margin-top:8px">The result opens when the test ends.</p><dl class="facts" style="margin-top:14px"><dt>Smallest effect it can find</dt><dd>' + pc(x.detect, 1) + " of orders</dd><dt>Chance to find the expected one</dt><dd>" + (x.power > 0.99 ? "Over 99%" : pc(x.power)) + '</dd></dl><p style="margin-top:18px">' + btn("Demo: skip to the end", "skip", x.id) + "</p></div>" + tiles(x.held) + "</div>";
    var r = read(T, x), sure = r.lift - r.ci > 0;
    S.draw.push(function () { drawRead(x, r); });
    return head + '<section class="sec"><dl class="answer"><div><dt>Share of orders it adds</dt><dd>' + pc(r.lift, 1) + " ±" + num(100 * r.ci, 1) + "</dd></div><div><dt>Orders missing</dt><dd>" + num(r.want - r.got) + " of " + num(r.want) + "</dd></div><div><dt>Seen by chance</dt><dd>" + (r.p < 0.01 ? "Under 1%" : pc(r.p)) + '</dd></div></dl><div id="read" style="min-height:220px"></div></section>' +
      '<div class="two sec"><div><h2>Checks</h2><ul class="checks" style="margin-top:4px">' + r.checks.map(function (c) { return '<li class="' + (c.ok ? "" : "bad") + '"><b aria-hidden="true">' + (c.ok ? "✓" : "✕") + "</b><span>" + esc(c.text.charAt(0).toUpperCase() + c.text.slice(1)) + (c.id === "leak" && !c.ok && !closed ? "<br>" + btn("Leave " + (r.leaked.length > 1 ? "them" : r.leaked[0]) + " out", "drop", x.id, "", no) : "") + "</span></li>"; }).join("") + "</ul>" +
      (closed ? "<p><b>" + state(x) + "</b>" + (x.note ? ". " + esc(x.note) : "") + "</p>" : '<div style="display:flex;gap:8px;margin-top:16px;flex-wrap:wrap">' + btn("Use this result", "accept", x.id, "go", no || (r.ok ? "" : "A check failed")) + btn("Don't use it", "discard", x.id, "", no) + "</div>" + (S.discarding === x.id ? '<form data-form="discard" data-arg="' + x.id + '" style="margin-top:14px"><label class="lab" for="xnote">Why not</label><input type="text" id="xnote" maxlength="500"><button class="btn go" style="margin-top:8px">Close test</button></form>' : "")) +
      (sure || closed ? "" : '<p class="mute" style="margin-top:10px">The range includes zero.</p>') + "</div>" + tiles(x.held, r.leaked, x.dropped) + "</div>";
  }
  function drawRead(x, r) {
    var el = $("#read"), W = el.clientWidth; if (!W) return;
    var H = 220, n = r.series.length, max = 0, min = 1e9;
    r.series.forEach(function (p) { max = Math.max(max, p.got, p.want); min = Math.min(min, p.got, p.want); });
    var lo = Math.max(0, min - (max - min) * 0.3), X = function (i) { return 40 + (W - 112) * i / (n - 1); }, Y = function (v) { return 14 + (H - 44) * (1 - (v - lo) / (max * 1.03 - lo)); }, cut = X(11.5);
    var L = function (k) { return r.series.map(function (p, i) { return X(i).toFixed(1) + "," + Y(p[k]).toFixed(1); }).join(" "); }, ticks = "";
    [lo, (lo + max) / 2, max].forEach(function (v) { ticks += '<text x="34" y="' + (Y(v) + 4) + '" text-anchor="end">' + num(v) + "</text>"; });
    var last = r.series[n - 1];
    el.innerHTML = '<svg width="' + W + '" height="' + H + '" role="img" aria-label="Weekly orders in the held-out states, expected and actual"><rect x="' + cut + '" y="6" width="' + (W - 72 - cut) + '" height="' + (H - 36) + '" fill="#f0f2f5"/>' + ticks + '<polyline points="' + L("want") + '" fill="none" stroke="#4a505a" stroke-width="2" stroke-dasharray="5 4"/><polyline points="' + L("got") + '" fill="none" stroke="#14161a" stroke-width="2.5"/>' +
      '<text class="b" x="' + (cut + 8) + '" y="' + (H - 38) + '">Ads off</text><text x="' + (W - 64) + '" y="' + (Y(last.want) + 4) + '">Expected</text><text class="b" x="' + (W - 64) + '" y="' + (Y(last.got) + 4) + '">Actual</text><text x="40" y="' + (H - 8) + '">12 weeks before</text><text x="' + (W - 72) + '" y="' + (H - 8) + '" text-anchor="end">Week ' + x.weeks + "</text></svg>";
  }
  function designer(T) {
    var n = T.nt, r = plan(T, true), ch = n.channel || PAID.slice().sort(function (a, b) { return r.worth[b] - r.worth[a]; })[0], exp = r.share[ch].mean, d = P.design(T.t.geo, n.share, n.weeks, exp, 4), open = openTest(T), bad = stale()[ch];
    var off = denied("test.start") || (open ? open.id + " is still open" : bad ? "Data stopped for " + LBL[ch] : d.ok ? "" : "The effect would be lost in the noise"), cost = d.missing * T.t.value - r.rows[PAID.indexOf(ch)].now * d.share * n.weeks;
    n.channel = ch; S.design = { d: d, ch: ch };
    S.draw.push(function () { drawPower(d, exp, n.weeks); });
    return '<h1>New test</h1><div class="two" style="margin-top:20px"><div><div class="field"><span class="lab">Switch off</span>' + seg("Channel", "tch", PAID.map(function (c) { return [c, LBL[c]]; }), ch) + '</div><div class="field"><span class="lab">For</span>' + seg("Weeks", "tw", P.LENGTHS.map(function (w) { return [w, String(w)]; }), n.weeks) + ' <span class="mute">weeks</span></div><div class="field"><span class="lab">In states with</span>' + seg("Share of orders", "ts", [[0.1, "10%"], [0.2, "20%"], [0.3, "30%"], [0.4, "40%"], [0.5, "50%"]], n.share) + ' <span class="mute">of orders</span></div>' +
      '<dl class="facts" style="margin:20px 0"><dt>Expected effect</dt><dd>' + pc(exp, 1) + " of orders</dd><dt>Smallest it can find</dt><dd>" + pc(d.detect, 1) + '</dd><dt>Chance to find it</dt><dd class="' + (d.ok ? "" : "bad") + '"><b>' + (d.power > 0.99 ? "Over 99%" : pc(d.power)) + "</b></dd><dt>" + (cost >= 0 ? "Profit given up" : "Saved while off") + "</dt><dd>" + usd(Math.round(Math.abs(cost) / 100) * 100) + "</dd></dl>" + btn("Start test", "start", "", "go", off) + (off ? '<p class="mute" style="margin-top:8px">' + esc(off) + "</p>" : "") + '</div><div><h2 style="margin-bottom:10px">Ads off in ' + d.held.length + " states</h2>" + tiles(d.held) + '</div></div><section class="sec"><h2>Smallest effect by length</h2><div id="power" style="min-height:180px;margin-top:8px"></div></section>';
  }
  function drawPower(d, exp, weeks) {
    var el = $("#power"), W = Math.min(el.clientWidth, 760); if (!W) return;
    var H = 180, max = Math.max(exp, d.curve[0].detect) * 1.15, X = function (w) { return 44 + (W - 70) * (w - 2) / 6; }, Y = function (v) { return 10 + (H - 40) * (1 - v / max); };
    el.innerHTML = '<svg width="' + W + '" height="' + H + '" role="img" aria-label="Smallest effect the test can find, by weeks"><line x1="44" x2="' + (W - 16) + '" y1="' + Y(exp) + '" y2="' + Y(exp) + '" stroke="#14161a" stroke-dasharray="5 4" stroke-width="1.5"/><text class="b" x="50" y="' + (Y(exp) + 16) + '">Expected effect ' + pc(exp, 1) + '</text><line x1="44" x2="' + (W - 16) + '" y1="' + Y(0) + '" y2="' + Y(0) + '" stroke="#8b93a0"/><polyline fill="none" stroke="#14161a" stroke-width="2" points="' + d.curve.map(function (c) { return X(c.weeks) + "," + Y(c.detect); }).join(" ") + '"/>' +
      d.curve.map(function (c) { var on = c.weeks === weeks; return '<circle cx="' + X(c.weeks) + '" cy="' + Y(c.detect) + '" r="' + (on ? 7 : 4) + '" fill="' + (on ? "#74bdea" : "#14161a") + '" stroke="#14161a" stroke-width="2"/><text x="' + X(c.weeks) + '" y="' + (H - 10) + '" text-anchor="middle" class="' + (on ? "b" : "") + '">' + c.weeks + (c.weeks === 2 ? " weeks" : "") + "</text>"; }).join("") + '<text x="38" y="' + (Y(d.curve[0].detect) + 4) + '" text-anchor="end">' + pc(d.curve[0].detect) + "</text></svg>";
  }

  /* ------------------------------------------------------------ settings */
  var SUB = [["connections", "Connections"], ["signals", "Signals"], ["people", "People"], ["audit", "Audit log"], ["store", "Add a store"]];
  function vSettings() {
    var sub = SUB.some(function (x) { return x[0] === S.id; }) ? S.id : "connections";
    return '<div class="head"><h1>Settings</h1></div><div class="menu"><nav aria-label="Settings">' + SUB.map(function (x) { return '<a href="' + url("settings/" + x[0]) + '"' + (x[0] === sub ? ' aria-current="page"' : "") + ">" + x[1] + "</a>"; }).join("") + "</nav><div>" + { connections: sConn, signals: sSignals, people: sPeople, audit: sAudit, store: sStore }[sub]() + "</div></div>";
  }
  function sConn() {
    var T = cur(), A = T.t.admin, J = syncs().filter(function (j) { return j.kind === "sync"; }), kinds = D.service.connector_kinds;
    return A.stores.map(function (s) {
      var rows = A.connectors.filter(function (c) { return c.store === s.id; }).map(function (c) {
        var j = J.filter(function (x) { return x.store === s.id && x.what === c.kind; })[0], dead = j && j.status === "dead" && !T.fixed[j.id];
        return "<tr><td><b>" + esc(kinds[c.kind].label) + '</b><div class="mute">' + esc(kinds[c.kind].signals.join(", ")) + "</div></td><td>" + (dead ? '<span class="bad">Stopped after ' + plural(j.attempts, "try").replace("trys", "tries") + ". " + esc(j.error.replace(/^\w+: /, "")) + "</span>" : j && T.fixed[j.id] ? "Synced just now" : "Synced " + esc(c.last_sync || "never")) + '</td><td class="r">' + (dead ? btn("Retry", "retry", j.id, "", denied("job.retry")) : "") + "</td></tr>";
      }).join("");
      return '<section style="margin-bottom:32px"><h2>' + esc(s.name) + '</h2><p class="mute">' + esc(s.domain) + ", " + s.currency + (s.status === "live" ? "" : ", " + s.status) + '</p><table class="conn" style="margin-top:6px"><tbody>' + rows + "</tbody></table></section>";
    }).join("");
  }
  function sSignals() {
    var M = cur().t.signals;
    return D.tiers.map(function (t) {
      return '<section style="margin-bottom:28px"><h2>' + t.name + '</h2><p class="mute">' + esc(t.about) + '</p><div class="scroll"><table style="margin-top:4px;min-width:560px"><thead><tr><th style="width:36%">Signal</th><th>Weak spot</th><th class="r" style="width:12%">Orders with it</th><th class="r" style="width:8%">Right</th></tr></thead><tbody>' + D.catalog.filter(function (s) { return s.tier === t.id; }).map(function (s) { var m = M[s.id] || {}; return "<tr><td><b>" + esc(s.name) + "</b></td><td>" + esc(s.fails) + '</td><td class="r">' + (m.coverage != null ? num(m.coverage) + "%" : "") + '</td><td class="r ' + (m.precision != null && m.precision < 50 ? "bad" : "") + '">' + (m.precision != null ? m.precision + "%" : "") + "</td></tr>"; }).join("") + "</tbody></table></div></section>";
    }).join("");
  }
  function sPeople() {
    var roles = ["owner", "analyst", "viewer", "operator"], W = { read: "Read", "proposal.approve": "Approve rule changes", "proposal.reject": "Reject rule changes", "config.revert": "Restore rules", "connector.manage": "Manage connections", "store.onboard": "Add stores", "member.manage": "Manage people", "job.retry": "Retry syncs", "learn.run": "Ask for proposals", "case.open": "Open cases", "case.rule": "Rule on cases", "plan.approve": "Approve budget", "test.start": "Start geo tests", "test.accept": "Use test results" };
    return '<table><tbody>' + cur().t.admin.members.map(function (m) { return "<tr><td><b>" + esc(m.name) + '</b><div class="mute">' + esc(m.title) + '</div></td><td class="r">' + m.role + "</td></tr>"; }).join("") + '</tbody></table><h2 class="sec" style="margin-bottom:4px">Roles</h2><div class="scroll"><table style="min-width:480px"><thead><tr><th>May</th>' + roles.map(function (r) { return '<th class="r">' + r + "</th>"; }).join("") + "</tr></thead><tbody>" + Object.keys(D.permissions).map(function (a) { return "<tr><td>" + (W[a] || a) + "</td>" + roles.map(function (r) { return '<td class="r">' + (D.permissions[a].indexOf(r) >= 0 ? "Yes" : '<span class="mute">No</span>') + "</td>"; }).join("") + "</tr>"; }).join("") + "</tbody></table></div>";
  }
  function sAudit() {
    var T = cur(), jobs = {}, stores = {};
    syncs().forEach(function (j) { jobs["job:" + j.id] = j; }); T.t.admin.stores.forEach(function (s) { stores["store:" + s.id] = 1; });
    var rows = T.audit.concat(D.service.audit.filter(function (a) { var x = a.target || ""; return x === S.tid || x.indexOf(S.tid + ":") === 0 || stores[x] || jobs[x]; }));
    var note = function (a) { var d = a.detail || {}; return d.reasons ? String(d.reasons[0]).replace(/^policy: /, "") : d.note || d.reason || d.why || d.error || (d.version ? "rules v" + d.version : ""); };
    return '<p class="' + (D.service.chain.ok ? "mute" : "bad") + '">' + (D.service.chain.ok ? "Hash chain intact" : "Hash chain broken") + '</p><div class="scroll"><table style="min-width:600px"><thead><tr><th>When</th><th>Who</th><th>What</th><th>Detail</th></tr></thead><tbody>' + rows.slice(0, 60).map(function (a) { return '<tr><td class="nw">' + esc(a.at) + "</td><td>" + esc(who(a.actor)) + '</td><td class="nw' + (/blocked|denied|dead/.test(a.action) ? " bad" : "") + '">' + esc(a.action.replace(/[._]/g, " ").replace(/^./, function (m) { return m.toUpperCase(); })) + '<div class="id mute">' + esc((a.target || "").replace(S.tid + ":", "")) + "</div></td><td>" + esc(note(a)) + "</td></tr>"; }).join("") + "</tbody></table></div>";
  }
  var OB = D.service.onboarding_steps;
  function sStore() {
    var w = cur().ob, next = OB.filter(function (s) { return w.done.indexOf(s.id) < 0; })[0], no = denied("store.onboard");
    var side = '<ol>' + OB.map(function (s) { var d = w.done.indexOf(s.id) >= 0; return '<li class="line' + (next && s.id === next.id ? " now" : "") + '"><span aria-hidden="true">' + (d ? "✓" : "") + "</span><span>" + esc(s.title) + (d ? '<span class="vh"> done</span>' : "") + "</span></li>"; }).join("") + "</ol>";
    var inp = function (id, l, v) { return '<div class="field"><label class="lab" for="' + id + '">' + l + '</label><input type="text" id="' + id + '" value="' + esc(v) + '"></div>'; }, box = function (id, l, on) { return '<label class="check"><input type="checkbox" id="' + id + '"' + (on ? " checked" : "") + ">" + l + "</label>"; }, sel = function (id, l, o) { return '<div class="field"><label class="lab" for="' + id + '">' + l + '</label><select id="' + id + '">' + o.map(function (x) { return "<option>" + x + "</option>"; }).join("") + "</select></div>"; };
    var F = next && { store: inp("f_name", "Store name", cur().t.tenant.name.split(" ")[0] + " Canada") + inp("f_domain", "Domain", "example.ca") + sel("f_cur", "Currency", ["CAD", "USD", "EUR", "GBP", "AUD"]), shopify: inp("f_shop", "Shop", "my-store.myshopify.com") + box("s1", "read_orders", 1) + box("s2", "read_discounts") + box("s3", "read_customers", 1), pixel: "<p>Add this to theme.liquid.</p><p class=\"id\" style=\"background:var(--tray);padding:10px;margin-top:8px;overflow-wrap:anywhere\">&lt;script async src=\"https://ingest.example/a.js\"&gt;&lt;/script&gt;</p>",
      ad_platforms: box("p_meta", "Meta", 1) + box("p_google", "Google Ads", 1) + box("p_reddit", "Reddit Ads"), klaviyo: box("k_skip", "Skip for now"), survey: sel("f_prov", "Survey", ["", "Fairing", "KnoCommerce"]), codes: '<div class="field"><label class="lab" for="f_codes">Code, owner, affiliate or creator</label><textarea id="f_codes" rows="4" class="id">MAYA20, Maya Lin, creator\nSKINLAB10, SkinLab Reviews, affiliate</textarea></div>', backfill: "<p>Loads the last 90 days from every connection.</p>", first_report: "<p>Every backfill is done.</p>" }[next.id];
    return '<div class="two"><div>' + (next ? "<h2>" + esc(next.title) + '</h2><form data-form="ob" data-arg="' + next.id + '" style="margin-top:12px">' + F + (w.err ? '<p class="bad" role="alert" style="margin-top:12px">' + esc(w.err) + "</p>" : "") + '<button class="btn go" style="margin-top:16px"' + (no ? ' disabled title="' + esc(no) + '"' : "") + ">" + (next.id === "first_report" ? "Go live" : "Check and continue") + "</button></form>" + (no ? '<p class="mute" style="margin-top:8px">' + esc(no) + "</p>" : "") : "<h2>The store is live</h2>") + "</div>" + side + "</div>";
  }
  function obRun(step) {
    var w = cur().ob, v = function (id) { var e = document.getElementById(id); return e.type === "checkbox" ? e.checked : e.value.trim(); }, need = function (ok, m) { if (!ok) throw new Error(m); };
    try {
      if (step === "store") need(v("f_name") && /^([a-z0-9-]+\.)+[a-z]{2,}$/i.test(v("f_domain")), "Enter a name and a domain like example.ca.");
      if (step === "shopify") { need(/^[a-z0-9-]+\.myshopify\.com$/i.test(v("f_shop")), "Use the .myshopify.com address."); need(v("s1") && v("s2"), "Arbiter needs read_orders and read_discounts."); }
      if (step === "ad_platforms") need(v("p_meta") || v("p_google") || v("p_reddit"), "Pick at least one.");
      if (step === "survey") need(v("f_prov"), "Pick a survey app.");
      if (step === "codes") { var seen = {}; v("f_codes").split("\n").filter(Boolean).forEach(function (l) { var p = l.split(",").map(function (x) { return x.trim(); }); need(p[0] && p[1] && /^(affiliate|creator)$/.test(p[2]), "Each line needs a code, an owner, and affiliate or creator."); need(!seen["_" + p[0].toUpperCase()], p[0] + " is listed twice."); seen["_" + p[0].toUpperCase()] = 1; }); }
      w.done.push(step); w.err = ""; log("onboard." + step, "store:new");
    } catch (e) { w.err = e.message; }
  }

  /* ------------------------------------------------------------ actions */
  function toast(text, undo) {
    var el = $("#toast"); el.innerHTML = "<span>" + esc(text) + "</span>" + (undo ? '<button type="button">Undo</button>' : "");
    if (undo) el.querySelector("button").onclick = function () { el.className = ""; undo(); render(); };
    el.className = "on"; clearTimeout(toast.h); toast.h = setTimeout(function () { el.className = ""; }, undo ? 9000 : 4500);
  }
  function save(name, text) { var a = document.createElement("a"); a.href = URL.createObjectURL(new Blob([text], { type: "text/csv" })); a.download = name; a.click(); setTimeout(function () { URL.revokeObjectURL(a.href); }, 1000); }
  function approve(p) { var T = cur(), e = evalP(p); if (!can("proposal.approve") || !e.ok) return false; newVersion(e.cfg, p.title); T.props[p.id] = { status: "approved", by: S.user, version: T.cfg.version }; log("proposal.approve", S.tid + ":" + p.id, { version: T.cfg.version }); return true; }
  function snapshot() { var T = cur(), h = T.history.slice(), c = T.cfg, p = copy(T.props), k = copy(T.cases); return function () { T.history = h; T.cfg = c; T.props = p; T.cases = k; recompute(T); log("undo", S.tid); }; }
  var ACT = {
    expand: function (a) { S.open[a] = !S.open[a]; },
    unit: function (a) { S.unit = a; },
    stage: function (a) { S.f.stage = a; if (S.id) go("cases"); },
    show: function (a) { S.f = { q: "", rule: "", ch: a, stage: S.f.stage }; go("orders"); },
    dispute: function (a) { S.disputing = a; S.focus = "dwho"; }, nodispute: function () { S.disputing = null; },
    approve: function (a) { var T = cur(), u = snapshot(), b = T.bt.agreement; if (approve(prop(a))) toast("Rules v" + T.cfg.version + " are live. Survey match " + num(b, 1) + "% to " + num(T.bt.agreement, 1) + "%.", u); },
    all: function () {
      var T = cur(), u = snapshot(), n = 0, skipped = 0;
      waiting(T).filter(function (p) { return evalP(p).ok; }).forEach(function (p) { if (approve(p)) n++; else skipped++; });      // each is checked again on top of the ones before it
      toast(plural(n, "change") + " approved, one at a time." + (skipped ? " " + skipped + " no longer passed." : ""), u);
    },
    reject: function (a) { S.rejecting = a; S.focus = "rnote"; }, noreject: function () { S.rejecting = null; },
    restore: function (a) { if (!can("config.revert")) return; var T = cur(), u = snapshot(), h = T.history.filter(function (x) { return x.version === +a; })[0]; newVersion(copy(h.cfg), "Restore v" + a); log("config.revert", S.tid, { version: T.cfg.version }); toast("v" + a + " is live again as v" + T.cfg.version + ".", u); },
    withdraw: function (a) { withdraw(a); toast(a + " is open again."); },
    stopen: function () {
      if (!can("case.open")) return;
      var T = cur(), st = T.st, p = T.t.tenant.partners.filter(function (x) { return x.code === st.partner; })[0], n = 0;
      st.rows.forEach(function (r) { if (r.status === "contested" && !T.cases.some(function (c) { return c.order === r.order && c.partner === p.code && c.status === "open"; })) { addCase(r.order, p.channel, p.code, p.owner, "From a partner statement."); n++; } });
      S.f.stage = "open"; toast(plural(n, "case") + " opened."); go("cases");
    },
    stcsv: function () { var st = cur().st; save("statement-" + st.partner + ".csv", P.toCsv(["order", "result", "why", "usd"], st.rows.map(function (r) { return [r.order, r.status, r.why, r.usd]; }))); },
    best: function () { cur().b.spend = null; },
    move: function (a) { var b = cur().b; b.move = +a; b.spend = null; },
    design: function (a) { cur().nt.channel = a; go("budget/tests/new"); },
    plan: function () {
      var T = cur(), r = S.plan; if (!can("plan.approve")) return;
      T.plans.forEach(function (p) { p.was_status = p.status; p.status = "replaced"; });
      var p = { id: "P-" + (T.plans.length + 1), spend: r.spend, profit: Math.round(r.profit), status: "live", basis: basis(T), was: T.t.mmm.level };
      T.plans.push(p); log("plan.approve", S.tid + ":" + p.id);
      toast(p.id + " is approved. Download the CSV for the ad accounts.", function () { T.plans.pop(); T.plans.forEach(function (q) { q.status = q.was_status; }); log("plan.undo", S.tid + ":" + p.id); });
    },
    plancsv: function (a) { var p = cur().plans.filter(function (x) { return x.id === a; })[0]; save("budget-" + a + ".csv", P.toCsv(["channel", "weekly_spend_now", "weekly_spend_plan"], PAID.map(function (c) { return [c, p.was[c], p.spend[c]]; }))); },
    tch: function (a) { cur().nt.channel = a; }, tw: function (a) { cur().nt.weeks = +a; }, ts: function (a) { cur().nt.share = +a; },
    start: function () {
      var T = cur(), d = S.design.d; if (!can("test.start") || openTest(T) || !d.ok) return;
      var n = 5; Object.keys(S.T).forEach(function (t) { S.T[t].exps.forEach(function (x) { n = Math.max(n, +x.id.slice(4)); }); });
      var x = { id: "GEO-" + (n + 1), channel: S.design.ch, weeks: d.weeks, held: d.held, share: d.share, sd: d.sd, power: d.power, detect: d.detect, seed: 4, leaks: {}, dropped: [], status: "running", weeks_left: d.weeks, by: S.user };
      T.exps.push(x); log("test.start", S.tid + ":" + x.id); toast(x.id + " started. Switch " + LBL[x.channel] + " off in " + d.held.length + " states."); go("budget/tests/" + x.id);
    },
    skip: function (a) { var x = exp(a); x.skip = x.weeks_left; },
    drop: function (a) { if (!can("test.accept")) return; var x = exp(a), s = x.r.leaked; x.dropped = x.dropped.concat(s).sort(); log("test.drop", S.tid + ":" + a, { note: s.join(", ") }); toast(s.join(", ") + " left out and the result worked out again."); },
    accept: function (a) {
      var T = cur(), x = exp(a), r = x.r; if (!can("test.accept") || !r.ok) return;
      x.status = "accepted"; x.result = { measured: Math.round(Math.max(0, r.lift) * 1000) / 1000, ci: Math.round(r.ci * 1000) / 1000, method: "Geo holdout: off in " + (x.held.length - x.dropped.length) + " states for " + x.weeks + " weeks" };
      recompute(T); T.b.spend = null; log("test.accept", S.tid + ":" + a); toast(a + " now guides the budget and checks rule changes.", function () { x.status = "ready"; delete x.result; recompute(T); log("test.undo", S.tid + ":" + a); });
    },
    discard: function (a) { S.discarding = a; S.focus = "xnote"; },
    retry: function (a) { if (!can("job.retry")) return; cur().fixed[a] = 1; log("job.retry", "job:" + a); toast("Synced."); }
  };
  function prop(id) { return cur().t.proposals.filter(function (p) { return p.id === id; })[0]; }
  function exp(id) { return cur().exps.filter(function (x) { return x.id === id; })[0]; }
  function addCase(order, ch, partner, by, note) {
    var T = cur(), n = 100; T.cases.forEach(function (c) { n = Math.max(n, +c.id.slice(2)); });
    var c = { id: "C-" + (n + 1), order: order, store: T.t.orders[orderOf(order)].store, ch: ch, partner: partner, by: by, note: note, opened: "2026-12-07", status: "open" };
    T.cases.push(c); log("case.open", S.tid + ":" + c.id); return c;
  }
  function withdraw(id) {
    var T = cur(), c = T.cases.filter(function (x) { return x.id === id; })[0], cfg = copy(T.cfg), n = cfg.precedents.length + Object.keys(cfg.rulings).length;
    if (!can("case.rule") || c.status === "open") return;
    cfg.precedents = cfg.precedents.filter(function (p) { return p.id !== id; });
    Object.keys(cfg.rulings).forEach(function (o) { if (cfg.rulings[o]["case"] === id) delete cfg.rulings[o]; });
    if (cfg.precedents.length + Object.keys(cfg.rulings).length !== n) newVersion(cfg, id + " withdrawn");
    c.status = "open"; ["outcome", "reason", "ruled_by", "precedent", "moved"].forEach(function (k) { delete c[k]; });
    S.f.stage = "open"; log("case.withdraw", S.tid + ":" + id);
  }
  var FORM = {
    dispute: function (id) {
      var v = $("#dwho").value, T = cur(), p = v.charAt(0) === "p" ? T.t.tenant.partners.filter(function (x) { return x.code === v.slice(2); })[0] : null;
      var c = addCase(id, p ? p.channel : v.slice(2), p ? p.code : null, p ? p.owner : D.users[S.user].name, $("#dnote").value.trim());
      S.disputing = null; S.f.stage = "open"; go("cases/" + c.id);
    },
    rule: function (id) {
      var T = cur(), c = T.cases.filter(function (x) { return x.id === id; })[0], v = document.querySelector("input[name=ruling]:checked"), why = $("#reason").value.trim();
      if (!can("case.rule") || !v) return;
      if (!why) { S.focus = "reason"; return toast("Give a reason. The claimant will read it."); }
      var kind = v.value.charAt(0) === "p" ? "precedent" : v.value, cfg = copy(T.cfg), u = snapshot();
      if (kind === "order") { if (!P.canRule(T.t.orders[orderOf(c.order)], T.cfg, c.ch, c.partner).ok) return; cfg.rulings[c.order] = { ch: c.ch, "case": id }; newVersion(cfg, id + ": one order"); }
      if (kind === "precedent") {
        var p = bestFor(c).rows[+v.value.slice(1)]; if (!p.replay.ok) return;
        c.precedent = { id: id, over: p.over, ev: p.ev, credit: p.credit }; c.moved = p.replay.moved.length;
        cfg.precedents = cfg.precedents.concat([c.precedent]); newVersion(cfg, id + ": " + names(E.describe(p)));
      }
      c.status = "ruled"; c.outcome = kind; c.reason = why; c.ruled_by = S.user; S.reason = ""; S.pick = null; S.f.stage = "ruled";
      log("case." + kind, S.tid + ":" + id, { reason: why });
      toast(kind === "precedent" ? "Precedent set. " + plural(c.moved, "order") + " moved." : kind === "order" ? c.order + " now goes to " + LBL[c.ch] + "." : id + " closed.", function () { u(); S.f.stage = "open"; go("cases/" + id); });
      go("cases/" + id);
    },
    statement: function () {
      var T = cur(), code = $("#partner").value; S.err = "";
      try { T.st = P.statement(T.t, T.cfg, code, $("#lines").value); } catch (e) { T.st = null; S.err = e.message.charAt(0).toUpperCase() + e.message.slice(1) + "."; }
      S.lines = $("#lines").value; S.partner = code; S.linesFor = S.tid + code;
    },
    reject: function (id) { var n = $("#rnote").value.trim(); if (!n) { S.focus = "rnote"; return toast("Say why, so it isn't proposed again."); } if (!can("proposal.reject")) return; var u = snapshot(); cur().props[id] = { status: "rejected", by: S.user, note: n }; log("proposal.reject", S.tid + ":" + id, { note: n }); S.rejecting = null; toast("Rejected.", u); },
    discard: function (id) { var n = $("#xnote").value.trim(); if (!n) { S.focus = "xnote"; return toast("Say why the result isn't used."); } if (!can("test.accept")) return; var x = exp(id); x.status = "discarded"; x.note = n; S.discarding = null; log("test.discard", S.tid + ":" + id, { note: n }); },
    ob: obRun
  };
  var CHG = {
    actual: function (e) { S.actual = e.checked; }, rule: function (e) { S.f.rule = e.value; if (S.id) go("orders"); }, ch: function (e) { S.f.ch = e.value; if (S.id) go("orders"); },
    pick: function (e) { S.pick = { c: document.querySelector("[data-form=rule]").dataset.arg, v: e.value }; },
    partner: function (e) { S.partner = e.value; S.lines = null; cur().st = null; },
    lock: function (e) { var b = cur().b, c = e.dataset.arg; b.locks = e.checked ? b.locks.concat([c]) : b.locks.filter(function (x) { return x !== c; }); b.spend = null; },
    spend: function (e) { setSpend(e.dataset.arg, +e.value); },
    total: function (e) { var b = cur().b, lv = cur().t.mmm.level, today = lv.meta + lv.google + lv.reddit; b.budget = Math.max(500, Math.min(3 * today, e.value === "" ? today : +e.value)); b.spend = null; if (+e.value !== b.budget) toast("Budget kept between $500 and " + usd(3 * today) + "."); }
  };
  function setSpend(c, v) { var T = cur(), r = S.plan, x = copy(r.spend), l = r.limits[c]; x[c] = Math.min(l[1], Math.max(l[0], isFinite(v) ? v : l[0])); T.b.spend = x; }
  var INP = {
    q: function (e) { S.f.q = e.value; if (S.id) { S.id = ""; history.replaceState(null, "", url("orders")); } },
    thr: function (e) { S.thr = +e.value; }, slide: function (e) { setSpend(e.dataset.arg, +e.value); },
    reason: function (e) { S.reason = e.value; return false; }, lines: function (e) { S.lines = e.value; S.linesFor = S.tid + $("#partner").value; return false; }
  };

  /* ------------------------------------------------------------ routes and drawing */
  var VIEW = { ledger: vLedger, orders: vOrders, cases: vCases, rules: vRules, budget: vBudget, settings: vSettings };
  var OLD = { truth: "ledger", identity: "orders", signals: "settings/signals", learning: "rules", admin: "settings" };
  function missing(text, to, label) { return '<h1>' + esc(text) + '</h1><p style="margin-top:16px"><a class="btn" href="' + url(to) + '">' + label + "</a></p>"; }
  function go(to) { var h = url(to); if (location.hash === h) route(); else location.hash = h; }
  function route() {
    var parts = decode(location.hash.slice(1)).split("/").filter(Boolean), tid = "fernhollow";
    if (D.tenants[parts[0]]) tid = parts.shift();
    if (parts[0] && Object.prototype.hasOwnProperty.call(OLD, parts[0])) { history.replaceState(null, "", "#" + (tid === "fernhollow" ? "" : tid + "/") + OLD[parts[0]]); return route(); }
    if (tid !== S.tid) { S.tid = tid; owner(); }
    var view = Object.prototype.hasOwnProperty.call(VIEW, parts[0]) ? parts[0] : "ledger", key = [tid].concat(parts).join("/");
    S.view = view; S.id = view === parts[0] ? parts[1] || "" : ""; S.sub = parts[2] || "";
    if (key !== S.key) { S.thr = null; S.disputing = null; S.rejecting = null; S.discarding = null; S.reason = ""; S.err = ""; }
    var moved = S.key !== undefined && key !== S.key, page = S.page !== tid + view; S.key = key; S.page = tid + view;
    render();
    if (moved && (page || innerWidth <= 760)) { scrollTo(0, 0); if (page) $("#main").focus({ preventScroll: true }); }
  }
  function decode(h) { try { return decodeURIComponent(h); } catch (e) { return ""; } }
  function owner() { var us = people(); if (us.indexOf(S.user) < 0 || role() !== "operator") S.user = us.filter(function (u) { return D.users[u].memberships[S.tid] === "owner"; })[0]; }
  function render() {
    var a = document.activeElement, id = S.focus || (a && a.id), sel = a && a.selectionStart != null && /text|search|textarea/.test(a.type) ? [a.selectionStart, a.selectionEnd] : null, rows = $(".rows"), top = rows ? rows.scrollTop : 0, was = S.shown;
    S.draw = []; cover(); $("#main").innerHTML = VIEW[S.view](); S.shown = S.view + S.tid;
    S.draw.forEach(function (f) { f(); });
    if (was === S.shown && $(".rows")) $(".rows").scrollTop = top;
    var el = id && document.getElementById(id);
    if (el && el !== document.activeElement) { el.focus({ preventScroll: !S.focus }); if (sel && !S.focus && el.setSelectionRange) el.setSelectionRange(sel[0], sel[1]); }
    S.focus = null;
  }
  addEventListener("hashchange", route);
  var wide = innerWidth, wait;
  addEventListener("resize", function () { if (innerWidth !== wide) { wide = innerWidth; clearTimeout(wait); wait = setTimeout(render, 120); } });
  document.addEventListener("click", function (e) { var b = e.target.closest("[data-act]"); if (b && !b.disabled) { ACT[b.dataset.act](b.dataset.arg); render(); } });
  document.addEventListener("submit", function (e) { var f = e.target; e.preventDefault(); if (FORM[f.dataset.form]) { FORM[f.dataset.form](f.dataset.arg); render(); } });
  document.addEventListener("change", function (e) {
    if (e.target.id === "tenant") { S.tid = e.target.value; owner(); return go(S.view); }
    if (e.target.id === "user") { S.user = e.target.value; return render(); }
    var f = CHG[e.target.dataset.chg]; if (f) { f(e.target); render(); }
  });
  document.addEventListener("input", function (e) { var f = INP[e.target.dataset.inp]; if (f && f(e.target) !== false) render(); });
  route();
})();
