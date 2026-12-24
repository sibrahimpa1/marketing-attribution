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
      closed: [], plans: [], b: { move: 0.4, locks: [], budget: null, spend: null }, nt: { channel: null, share: 0.3, weeks: 6 }, ob: { done: [], notes: [], err: "" }, st: null };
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
    T.evals = {}; T.best = {}; T.next = undefined;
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

  /* ------------------------------------------------------------ parts */
  var IC = window.ArbiterIcons, CHI = { meta: "megaphone", google: "search", reddit: "message-circle", affiliate: "handshake", creator: "mic", email: "mail", organic: "globe", wom: "users" };
  var SHORT = { meta: "Meta", google: "Google", reddit: "Reddit", affiliate: "Affiliates", creator: "Creators", email: "Email", organic: "Organic", wom: "Word of mouth" };
  function ic(n) { return '<svg class="i" viewBox="0 0 24 24" aria-hidden="true">' + IC[n] + "</svg>"; }
  function tile(n) { return '<span class="tile">' + ic(n) + "</span>"; }
  function chip(n, text, tag) { return "<" + (tag || "h2") + ' class="chip"><span class="coin">' + ic(n) + "</span>" + text + "</" + (tag || "h2") + ">"; }
  function badge(text, cls, icon) { return '<span class="badge ' + (cls || "") + '">' + (icon ? ic(icon) : "") + text + "</span>"; }
  function card(head, body, cls) { return '<section class="card ' + (cls || "") + '">' + (head ? '<div class="card-head">' + head + "</div>" : "") + body + "</section>"; }
  function kpi(label, value, tag, color, cls) { return '<div class="card kpi ' + (cls || "") + '"><div class="label"><span class="dot" style="--c:' + (color || "var(--a1)") + '"></span>' + label + '</div><div class="row"><div class="value">' + value + "</div>" + (tag || "") + "</div></div>"; }
  function facts(rows) { return '<dl class="facts">' + rows.map(function (r) { return "<div><dt>" + r[0] + "</dt><dd>" + r[1] + "</dd></div>"; }).join("") + "</dl>"; }
  function link(to, label, cls, icon) { return '<a class="btn ' + (cls || "") + '" href="' + url(to) + '">' + label + (icon ? ic(icon) : "") + "</a>"; }
  function empty(icon, text) { return '<div class="empty">' + tile(icon) + "<p>" + text + "</p></div>"; }
  function cap(t) { return t.charAt(0).toUpperCase() + t.slice(1); }
  function first(n) { return n.split(" ").map(function (w) { return w.charAt(0); }).slice(0, 2).join(""); }

  /* ------------------------------------------------------------ sidebar */
  var TABS = [["ledger", "Overview", "layout-dashboard"], ["orders", "Orders", "route"], ["cases", "Cases", "gavel"], ["payouts", "Payouts", "receipt"], ["rules", "Rules", "sliders-horizontal"], ["budget", "Budget", "wallet"]];
  function cover() {
    var T = cur(), n = { cases: T.cases.filter(function (c) { return c.status === "open"; }).length, rules: waiting(T).length };
    $("#tenant-ico").innerHTML = ic("building-2"); $("#me").textContent = first(D.users[S.user].name);
    $("#tenant").innerHTML = Object.keys(D.tenants).map(function (t) { return '<option value="' + t + '"' + (t === S.tid ? " selected" : "") + ">" + esc(D.tenants[t].tenant.name) + "</option>"; }).join("");
    $("#user").innerHTML = people().map(function (u) { return '<option value="' + u + '"' + (u === S.user ? " selected" : "") + ">" + esc(D.users[u].name) + ", " + role(u) + "</option>"; }).join("");
    morph($("#tabs"), TABS.map(function (t) { return '<a href="' + url(t[0]) + '"' + (t[0] === S.view ? ' aria-current="page"' : "") + '><span class="ico">' + ic(t[2]) + "</span>" + t[1] + (n[t[0]] ? '<span class="count">' + n[t[0]] + "</span>" : "") + "</a>"; }).join(""));
    $(".logo").href = url("ledger"); $("#gear .ico").innerHTML = ic("settings"); $("#gear").href = url("settings");
    if (S.view === "settings") $("#gear").setAttribute("aria-current", "page"); else $("#gear").removeAttribute("aria-current");
    document.title = (TABS.filter(function (t) { return t[0] === S.view; })[0] || [0, "Settings"])[1] + " - Arbiter";
  }

  /* ------------------------------------------------------------ overview */
  function vLedger() {
    var T = cur(), t = T.t, N = t.orders.length, rev = S.unit === "revenue", f = rev ? usd : num, bad = stale();
    var claim = {}, rows = {}, real = {}, tot = rev ? T.rev : T.tot, all = rev ? t.claims.revenue : N, max = 0, total = 0;
    CH.forEach(function (c) { claim[c] = 0; real[c] = 0; });
    t.claims.rows.forEach(function (r) { claim[r.channel] += rev ? r.claimed_revenue : r.claimed; rows[r.channel] = r; });
    t.orders.forEach(function (o) { real[o.truth] += rev ? o.usd : 1; });
    CH.forEach(function (c) { max = Math.max(max, claim[c], tot[c], real[c]); total += claim[c]; });
    var X = function (v) { return (100 * v / max).toFixed(2) + "%"; }, tests = {};
    t.tests.forEach(function (x) { tests[x.channel] = x; });
    var bars = function (c) {
      var x = tests[c];
      return '<span class="bars" title="' + esc((claim[c] ? "Claimed " + f(claim[c]) + ", s" : "S") + "upported " + f(tot[c]) + (S.actual ? ", actual " + f(real[c]) : "")) + '">' + (claim[c] ? '<i class="b-claim" style="width:' + X(claim[c]) + '"></i>' : "") + '<i class="b-cred" style="width:' + X(tot[c]) + '"></i>' +
        (x ? '<i class="b-test" style="left:' + X(Math.max(0, x.measured - x.ci) * all) + ";width:" + X((Math.min(x.measured, x.ci) + x.ci) * all) + '"></i>' : "") + (S.actual ? '<i class="b-real" style="left:' + X(real[c]) + '"></i>' : "") + "</span>";
    };
    var over = function (c) { var k = claim[c] && tot[c] ? claim[c] / tot[c] : null; return k ? badge(num(k, 1) + "×", k > 1.5 ? "bad" : "") : ""; };
    var body = CH.map(function (c) {
      var r = rows[c], x = tests[c], open = S.open[c];
      return '<div class="cmp-row' + (open ? " on" : "") + '"><button type="button" class="cmp-top" id="open-' + c + '" data-act="expand" data-arg="' + c + '" aria-expanded="' + !!open + '"><span class="cmp-name">' + tile(CHI[c]) + "<span><b>" + LBL[c] + "</b>" + (bad[c] ? badge("Data stopped", "bad") : '<span class="sub">' + (x ? "Test " + pc(x.measured) + " ±" + num(100 * x.ci, 1) : r ? esc(cap(r.window.split(",")[0])) : "No platform") + "</span>") + "</span></span>" + bars(c) +
        '<span class="r claimed mute">' + (r ? f(claim[c]) : "–") + '</span><span class="r main-n">' + f(tot[c]) + '</span><span class="r">' + over(c) + "</span>" + ic("chevron-right") + "</button>" + (open ? '<div class="cmp-more">' + detail(c, r) + "</div>" : "") + "</div>";
    }).join("");
    function detail(c, r) {
      var how = {}, n = 0;
      T.res.forEach(function (x) { if (x.credit[c]) { how[x.rule] = (how[x.rule] || 0) + 1; n++; } });
      return '<div class="grid g2"><div><h3>' + (r ? esc(r.label) + "</h3>" + facts([["Counts", esc(r.window)], ["Match an order", num(r.matched)], ["Match no order", num(r.modelled)], ["Also claimed by others", num(r.shared)]]) : "No platform reports this channel</h3>") +
        "</div><div><h3>Why " + plural(n, "order") + (n === 1 ? " is" : " are") + " credited</h3>" + facts(Object.keys(how).sort(function (a, b) { return how[b] - how[a]; }).map(function (k) { return [RULE[k], num(how[k])]; })) + '</div></div><div class="acts" style="margin-top:14px">' + btn("Open these orders", "show", c, "sm") + "</div>";
    }
    var lc = t.last_click, disp = T.cases.filter(function (c) { return c.status === "open"; }), dusd = 0;
    disp.forEach(function (c) { dusd += t.orders[orderOf(c.order)].usd; });
    S.draw.push(function () { drawFlow(T, rev, f); });
    var m = [["Last click", lc.accuracy, lc.misallocated], ["Default rules", T.v1.accuracy, T.v1.misallocated]].concat(T.cfg.version > 1 ? [["Rules v" + T.cfg.version, T.truth.accuracy, T.truth.misallocated]] : []);
    return '<div class="head"><div><h1>Overview</h1><p>' + day(21) + " to " + day(90.9) + ' 2026, 1 in 20 orders</p></div><span class="gap"></span>' + seg("Show", "unit", [["orders", "Orders"], ["revenue", "Revenue"]], S.unit) + "</div>" +
      '<div class="grid g4">' + kpi(rev ? "Real revenue" : "Real orders", f(all)) + kpi("Platforms claim", f(total), badge(num(total / all, 1) + "× real", "bad"), "#a9bccd") + kpi("Credited right", num(T.truth.accuracy, 1) + "%", badge(pts(T.truth.accuracy - lc.accuracy) + " on last click", "good"), "var(--good)") + kpi("In dispute", usd(dusd), disp.length ? badge(plural(disp.length, "case"), "warn") : badge("None", "good"), "#f59e0b") + "</div>" +
      '<div class="grid g-side lead"><div class="grid"><section class="card flush"><div class="card-head">' + chip("scale", "Claims against evidence") + '<span class="gap"></span><div class="key"><span><i style="background:#c4d4e2"></i>Claimed</span><span><i style="background:var(--brand)"></i>Supported</span><span><i class="b-test"></i>Geo test</span><label><input type="checkbox" id="actual" data-chg="actual"' + (S.actual ? " checked" : "") + '><i class="b-real"></i>Actual</label></div></div><div class="cmp-top cmp-cols"><span>Channel</span><span></span><span class="r">Claimed</span><span class="r">Supported</span><span class="r">Over</span></div>' + body + "</section>" +
      '</div><div class="grid">' + hero(T) + todo(T, bad) + '</div></div><div class="grid g-side even">' + card(chip("split", "Where credit goes") + '<span class="gap"></span><div class="key"><span><i style="background:var(--a1)"></i>Moved</span><span><i style="background:#c4d4e2"></i>Same as last click</span></div>', '<div id="flow" class="flow" data-own="1"></div>') +
      card(chip("target", "Orders credited right"), ring(T.truth.accuracy, lc.accuracy) + m.map(function (x, i) { return '<div class="meter" style="margin-top:18px"><div class="row"><span>' + x[0] + "</span><b>" + num(x[1], 1) + '%</b></div><div class="bar' + (i === m.length - 1 ? "" : " dim") + '"><i style="width:' + x[1] + '%"></i></div><div class="small mute" style="margin-top:6px">' + num(x[2], 1) + "% in the wrong channel</div></div>"; }).join("")) + "</div>";
  }
  function ring(now, was) {
    var arc = function (r, v, stroke, w) { var c = 2 * Math.PI * r; return '<circle cx="80" cy="80" r="' + r + '" fill="none" stroke="' + stroke + '" stroke-width="' + w + '" stroke-linecap="round" stroke-dasharray="' + (c * v / 100).toFixed(1) + " " + c.toFixed(1) + '" transform="rotate(-90 80 80)"/>'; };
    return '<svg class="g ring" viewBox="0 0 160 160" role="img" aria-label="' + num(now, 1) + "% now, " + num(was, 1) + '% with last click"><defs><linearGradient id="rg" x1="0" x2="1" y1="0" y2="1"><stop stop-color="#38bdf8"/><stop offset="1" stop-color="#0369a1"/></linearGradient></defs><circle cx="80" cy="80" r="66" fill="none" stroke="#e6eef5" stroke-width="14"/><circle cx="80" cy="80" r="49" fill="none" stroke="#eff4f8" stroke-width="6"/>' + arc(66, now, "url(#rg)", 14) + arc(49, was, "#a9bccd", 6) + '<text class="b" x="80" y="88" text-anchor="middle" style="font-size:24px;letter-spacing:-1px">' + num(now, 1) + "%</text></svg>";
  }
  /* What approving in order gives: each change is checked on top of the ones before it, as "all" does. */
  function next(T) {
    if (T.next === undefined) {
      var c = T.cfg, n = 0, a = T.bt;
      waiting(T).forEach(function (p) { var e = E.evaluate(T.t, c, p); if (e.ok) { c = e.cfg; a = e.after; n++; } });
      T.next = n ? { n: n, to: a.agreement } : null;
    }
    return T.next;
  }
  /* The one thing worth doing next: rule changes that pass, then disputes, then the budget. */
  function hero(T) {
    next(T);
    var open = T.cases.filter(function (c) { return c.status === "open"; }).length, live = T.plans.filter(function (p) { return p.status === "live"; })[0], x;
    if (T.next) x = ["Ready to approve", plural(T.next.n, "rule change") + (T.next.n === 1 ? " passes" : " pass") + " every check", num(T.bt.agreement, 1) + "% to " + num(T.next.to, 1) + "%", "match with buyers' own answers", "rules", "Review changes"];
    else if (open) x = ["Waiting for a ruling", plural(open, "disputed order"), "", "", "cases", "Review cases"];
    else if (live) x = [live.id + " is live", "Budget split approved", plus(live.profit, usd), "expected profit a week", "budget", "Open budget"];
    else { var r = plan(T, true); x = ["Next move", "A better budget split", plus(Math.round(r.profit), usd), "expected profit a week", "budget", "See the split"]; }
    return '<section class="card hero">' + badge(x[0]) + '<h2 style="margin:14px 0 14px">' + x[1] + "</h2>" + (x[2] ? '<p class="huge">' + x[2] + '</p><p class="mute">' + x[3] + "</p>" : "") + '<div style="margin-top:18px">' + link(x[4], x[5], "", "arrow-right") + "</div></section>";
  }
  function todo(T, bad) {
    var out = [], add = function (icon, a, b, to, go) { out.push("<li>" + tile(icon) + '<div class="t"><b>' + a + '</b><span class="sub">' + b + "</span></div>" + link(to, go, "sm") + "</li>"); };
    var off = Object.keys(bad); if (off.length) add("plug", "Data stopped", esc(off.map(function (c) { return SHORT[c]; }).slice(0, 3).join(", ")), "settings", "Fix");
    T.exps.forEach(function (x) { if ((x.status === "running" || x.status === "ready") && !left(x)) add("flask-conical", SHORT[x.channel] + " test ended", x.id, "budget/tests/" + x.id, "Read"); });
    T.cases.filter(function (c) { return c.status === "open"; }).slice(0, 3).forEach(function (c) { add("gavel", esc(c.by.replace(/ \(.*\)/, "")), c.order + ", " + usd(T.t.orders[orderOf(c.order)].usd), "cases/" + c.id, "Rule"); });
    return '<section class="card flush next"><div class="card-head">' + chip("list-checks", "Needs you") + '<span class="mute small">' + (out.length || "") + "</span></div>" + (out.length ? '<ul class="list">' + out.join("") + "</ul>" : empty("check", "All clear")) + "</section>";
  }
  /* Orders flow from the first touch, through the last click, to where the evidence puts them. */
  function lastClick(o) { return (o.ev.filter(function (e) { return e.dev && (e.k === "click" || (e.k === "session" && e.src !== "direct")); }).sort(E.byAge)[0] || { ch: "organic" }).ch; }
  function firstTouch(o, thr) { var u = o.ev.filter(function (e) { return e.conf >= thr && !(e.k === "session" && e.src === "direct"); }).sort(E.byAge); return u.length ? u[u.length - 1].ch : "organic"; }
  function drawFlow(T, rev, f) {
    var el = $("#flow"), W = el.clientWidth; if (!W) return;
    var wide = W >= 560, cols = wide ? ["First touch", "Last click", "Evidence"] : ["Last click", "Evidence"], H = wide ? 400 : 420, top = 26, gap = 9, bw = 12, links = [{}, {}], sum = cols.map(function () { return {}; }), all = 0;
    T.t.orders.forEach(function (o, i) {
      var v = rev ? o.usd : 1, a = firstTouch(o, T.cfg.identity_threshold), l = lastClick(o); all += v;
      if (wide) links[0][a + ">" + l] = (links[0][a + ">" + l] || 0) + v;
      Object.keys(T.res[i].credit).forEach(function (c) { var k = l + ">" + c, g = links[wide ? 1 : 0]; g[k] = (g[k] || 0) + v * T.res[i].credit[c]; });
    });
    cols.slice(1).forEach(function (x, s) { Object.keys(links[s]).forEach(function (k) { var p = k.split(">"), v = links[s][k]; if (!s) sum[0][p[0]] = (sum[0][p[0]] || 0) + v; sum[s + 1][p[1]] = (sum[s + 1][p[1]] || 0) + v; }); });
    var pad = wide ? 112 : 92, x0 = wide ? pad : 78, step = (W - x0 - pad - bw) / (cols.length - 1), unit = (H - top - gap * (CH.length - 1)) / all, pos = sum.map(function (s) { var y = top, p = {}; CH.forEach(function (c) { var h = (s[c] || 0) * unit; p[c] = { y: y, h: h, out: y, inn: y }; if (h > 0) y += Math.max(h, 2) + gap; }); return p; });
    var ribs = "", nodes = "";
    cols.slice(1).forEach(function (x, s) {
      var xa = x0 + step * s + bw, xb = x0 + step * (s + 1), mid = (xa + xb) / 2;
      CH.forEach(function (a) { CH.forEach(function (b) {
        var v = links[s][a + ">" + b]; if (!v) return;
        var h = Math.max(v * unit, 0.6), A = pos[s][a], B = pos[s + 1][b], y1 = A.out, y2 = B.inn; A.out += v * unit; B.inn += v * unit;
        ribs += '<path class="rib' + (a === b ? " same" : "") + '" fill="' + (a === b ? "#c4d4e2" : "url(#fg)") + '" d="M' + xa + " " + y1.toFixed(1) + "C" + mid + " " + y1.toFixed(1) + " " + mid + " " + y2.toFixed(1) + " " + xb + " " + y2.toFixed(1) + "V" + (y2 + h).toFixed(1) + "C" + mid + " " + (y2 + h).toFixed(1) + " " + mid + " " + (y1 + h).toFixed(1) + " " + xa + " " + (y1 + h).toFixed(1) + 'Z"><title>' + esc(LBL[a] + " to " + LBL[b] + ": " + f(Math.round(v))) + "</title></path>";
      }); });
    });
    cols.forEach(function (name, s) {
      var x = x0 + step * s, end = s === cols.length - 1;
      nodes += '<text class="b" x="' + (s === 0 ? 0 : end ? W : x + bw / 2) + '" y="12" text-anchor="' + (s === 0 ? "start" : end ? "end" : "middle") + '">' + name + "</text>";
      var lastY = -99;
      CH.forEach(function (c) {
        var p = pos[s][c]; if (!(p.h > 0)) return;
        var ty = Math.max(p.y + p.h / 2 + 4, lastY + 13); lastY = ty;
        var lab = SHORT[c] + " ", val = f(Math.round(sum[s][c]));
        nodes += '<rect x="' + x + '" y="' + p.y + '" width="' + bw + '" height="' + Math.max(p.h, 2) + '" rx="4" fill="' + (end ? "url(#fn)" : "#7f97ad") + '"/>' +
          (s === 0 ? '<text class="ink" x="' + (x - 8) + '" y="' + ty + '" text-anchor="end">' + (wide ? lab : SHORT[c]) + "</text>" : end ? '<a href="' + url("orders") + '" data-act="show" data-arg="' + c + '" aria-label="Orders credited to ' + LBL[c] + '"><text class="ink" x="' + (x + bw + 8) + '" y="' + ty + '">' + (c === "wom" ? "Friends" : SHORT[c]) + ' <tspan style="font-weight:700">' + val + "</tspan></text></a>" : '<text class="ink" x="' + (x + bw + 7) + '" y="' + ty + '" style="paint-order:stroke;stroke:#fff;stroke-width:3px">' + SHORT[c] + "</text>");
      });
    });
    el.innerHTML = '<svg class="g" width="' + W + '" height="' + H + '" role="group" aria-label="How orders move from the last click to the channel the evidence supports"><defs><linearGradient id="fg"><stop stop-color="#38bdf8"/><stop offset="1" stop-color="#0369a1"/></linearGradient><linearGradient id="fn" x1="0" x2="0" y1="0" y2="1"><stop stop-color="#0369a1"/><stop offset="1" stop-color="#38bdf8"/></linearGradient></defs>' + ribs + nodes + "</svg>";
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
    var left = '<div class="card flush"><div class="pane filters"><label class="search">' + ic("search") + '<input type="search" id="oq" data-inp="q" placeholder="Order or code" aria-label="Order or code" value="' + esc(S.f.q) + '"></label><select id="orule" data-chg="rule" aria-label="Decided by">' + opt("", "Any reason", S.f.rule) + ["code", "survey", "click", "view", "baseline", "ruling", "precedent"].map(function (r) { return opt(r, RULE[r], S.f.rule); }).join("") +
      '</select><select id="och" data-chg="ch" aria-label="Credited to">' + opt("", "Any channel", S.f.ch) + CH.map(function (c) { return opt(c, LBL[c], S.f.ch); }).join("") + '</select></div><div class="rows">' +
      list.slice(0, 200).map(function (k) { var o = O[k], c = P.top(T.res[k].credit); return '<a class="item" id="o-' + o.id + '" href="' + url("orders/" + o.id) + '"' + (o.id === id ? ' aria-current="true"' : "") + ">" + tile(CHI[c]) + '<span class="t"><b>' + o.id + '</b><span class="sub">' + esc(LBL[c]) + '</span></span><span class="r"><b>' + usd(o.usd) + '</b><span class="sub">' + day(o.t) + "</span></span></a>"; }).join("") +
      (list.length > 200 ? '<p class="mute small" style="padding:10px">First 200 shown. Search to narrow.</p>' : "") + (list.length ? "" : empty("search", "No order matches.")) + "</div></div>";
    return '<div class="head"><div><h1>Orders</h1><p>' + plural(list.length, "order") + '</p></div></div><div class="split ' + (S.id ? "has" : "none") + '">' + left + '<article class="file">' + (i >= 0 ? orderFile(O[i], T.res[i]) : '<section class="card">' + empty("route", "No order to show.") + "</section>") + "</article></div>";
  }
  function orderFile(o, r) {
    var T = cur(), store = T.t.admin.stores.filter(function (s) { return s.id === o.store; })[0], open = T.cases.filter(function (c) { return c.order === o.id; })[0], thr = S.thr || T.cfg.identity_threshold;
    return '<a class="btn back" href="' + url("orders") + '">' + ic("arrow-left") + 'All orders</a><section class="card hero"><div class="verdict">' + tile(CHI[P.top(r.credit)]) + '<div class="t"><p class="mute">' + o.id + ", " + usd(o.usd) + "</p><h1>" + esc(creditText(r.credit).split(", ")[0]) + "</h1>" + (Object.keys(r.credit).length > 1 ? "<p>" + esc(creditText(r.credit).split(", ").slice(1).join(", ")) + "</p>" : "") + '<p class="mute">' + esc(store.name) + ", " + day(o.t) + ", " + o.cur + " " + num(o.value, 2) + ", " + (o.existing ? "returning" : "new") + " buyer</p></div>" + (open ? link("cases/" + open.id, "Case " + open.id, "", "arrow-right") : btn("Dispute", "dispute", o.id, "", denied("case.open"))) + "</div></section>" + (S.disputing === o.id ? disputeForm(o, r) : "") +
      card(chip("route", "Path to the order") + '<span class="gap"></span><div class="slide"><label class="mute small" for="thr">Link needed</label><input type="range" id="thr" data-inp="thr" min="0.5" max="0.99" step="0.01" value="' + thr + '"><output for="thr">' + num(thr, 2) + "</output></div>", path(o, r) + preview(o, r)) +
      '<div class="grid g2">' + card(chip("list-checks", "Decision"), '<ol class="steps">' + r.steps.map(function (s) { return '<li class="' + (s.out === "won" ? "won" : s.out === "not reached" || s.out === "absent" ? "off" : "") + '"><span class="n">' + ic({ code: "ticket-percent", survey: "message-square-text", claim: "megaphone", click: "mouse-pointer-click", view: "eye", baseline: "split", ruling: "gavel", precedent: "scale" }[s.rule]) + "</span><b>" + RULE[s.rule] + "</b>" + badge(OUT[s.out], s.out === "won" ? "accent" : s.out === "demoted" || s.out === "overruled" ? "warn" : "") + (s.why ? "<p>" + esc(say(s.why)) + "</p>" : "") + "</li>"; }).join("") + "</ol>") +
      '<div class="grid" style="align-content:start">' + card(chip("users", "Buyer"), facts([["Said", o.survey ? esc(o.survey.a === "Other" ? '"' + o.survey.text + '"' : o.survey.a) : "No answer"], ["Code", o.code ? esc(o.code) + ", " + esc(o.code_owner) : "None"]])) +
      card(chip("megaphone", "Claimed by") + (o.cl.length > 1 ? '<span class="gap"></span>' + badge(o.cl.length + " claims", "bad") : ""), o.cl.length ? '<div class="acts">' + o.cl.map(function (p) { return badge(esc(D.platforms[p].label), "accent"); }).join("") + "</div>" : '<p class="mute">Nobody</p>') + "</div></div>";
  }
  function preview(o, r) {
    var T = cur();
    if (!S.thr || Math.abs(S.thr - T.cfg.identity_threshold) < 0.005) return "";
    var c = copy(T.cfg); c.identity_threshold = S.thr;
    var x = E.resolve(o, c), a = creditText(x.credit), la = T.t.link_audit;
    return '<p class="well" style="margin-top:14px">At ' + num(S.thr, 2) + " this order goes to <b>" + esc(a) + "</b>" + (a === creditText(r.credit) ? ", as today." : ".") + (S.thr <= 0.55 ? " Links this weak join the same person " + Math.round(la.precision * 100) + "% of the time." : "") + "</p>";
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
  function path(o, r) { var L = lanes(o); S.draw.push(function () { drawPath(o, r, L); }); return '<div id="path" data-own="1" style="min-height:' + (L.length * 64 + 34) + 'px"></div>'; }
  function drawPath(o, r, L) {
    var el = $("#path"), W = el.clientWidth; if (!W) return;
    var wide = W >= 620, side = wide ? 186 : 0, rowH = wide ? 68 : 96, H = L.length * rowH + 30, thr = S.thr || cur().cfg.identity_threshold, win = winner(o, r);
    var x0 = side + 14, x1 = W - 22, X = function (a) { return x1 - 34 - (x1 - 34 - x0) * Math.log(1 + a * 24) / Math.log(1 + 24 * 30); };
    var s = '<svg class="g" width="' + W + '" height="' + H + '" role="img" aria-label="Touches by device before the order"><defs><linearGradient id="pw" x1="0" x2="1" y1="0" y2="1"><stop stop-color="#0369a1"/><stop offset="1" stop-color="#1c93cf"/></linearGradient></defs>';
    [[30, "30 days"], [7, "7 days"], [1, "1 day"], [1 / 12, "2 h"]].forEach(function (g) { s += '<line x1="' + X(g[0]) + '" x2="' + X(g[0]) + '" y1="0" y2="' + (H - 24) + '" stroke="#dfe8f0" stroke-dasharray="3 5"/><text x="' + X(g[0]) + '" y="' + (H - 6) + '" text-anchor="' + (g[0] === 30 ? "start" : "middle") + '">' + g[1] + "</text>"; });
    L.forEach(function (l, i) {
      var y = i * rowH + (wide ? 34 : 68), ok = l.conf >= thr, ty = wide ? y - 3 : y - 50;
      s += '<g><text class="b" x="0" y="' + ty + '">' + (l.main ? "Checkout device" : l.other ? "Another buyer's device" : "Other device") + '</text><text x="0" y="' + (ty + 16) + '" ' + (ok ? "" : 'style="fill:#be123c"') + ">" + num(l.conf, 2) + " " + (ok ? l.how : "too weak, " + l.how) + "</text>" +
        '<line x1="' + x0 + '" x2="' + x1 + '" y1="' + y + '" y2="' + y + '" stroke="' + (ok ? "#9cc9e6" : "#cbd5e1") + '" stroke-width="' + (ok ? 6 : 3) + '" stroke-linecap="round"' + (ok ? "" : ' stroke-dasharray="1 9"') + "/>";
      var last = -99, up = true;
      l.ev.forEach(function (e) {
        var x = X(e.age), w = win && e.id === win.id, name = (e.brand ? "Brand search" : e.flow ? "Reminder email" : e.k === "session" ? (e.src === "direct" ? "Direct visit" : "Organic visit") : e.k === "view" ? LBL[e.ch].split(" ")[0] + " view" : e.partner || LBL[e.ch].split(" ")[0] + (e.ch === "email" ? "" : " click"));
        up = x - last < 96 ? !up : true; last = x;
        var lx = Math.min(Math.max(x, x0 + 36), W - 48), ly = up ? y - 17 : y + 27;
        s += "<g><title>" + esc((SRC[e.src] || e.src) + ", " + LBL[e.ch] + (e.camp ? ", " + e.camp : "") + ", " + before(e.age) + " before") + "</title>" + (w ? '<circle cx="' + x + '" cy="' + y + '" r="17" fill="#38bdf8" opacity=".25"/>' : "") +
          (e.k === "session" ? '<rect x="' + (x - 6) + '" y="' + (y - 6) + '" width="12" height="12" rx="4" fill="#fff" stroke="' + (ok ? "#64809b" : "#94a3b8") + '" stroke-width="2.5"/>' : '<circle cx="' + x + '" cy="' + y + '" r="' + (w ? 11 : 7) + '" fill="' + (w ? "url(#pw)" : e.k === "view" || !ok ? "#fff" : "#0369a1") + '" stroke="' + (ok ? (w ? "#fff" : "#0369a1") : "#94a3b8") + '" stroke-width="2.5"/>') +
          (w ? '<path d="m' + (x - 4) + " " + y + ' 3 3 5-6" fill="none" stroke="#fff" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/>' : "") +
          '<text x="' + lx + '" y="' + ly + '" text-anchor="middle" class="' + (w ? "b" : "ink") + '" style="paint-order:stroke;stroke:#fff;stroke-width:4px">' + esc(name) + "</text></g>";
      });
      s += "</g>";
    });
    s += '<rect x="' + (x1 - 5) + '" y="6" width="10" height="' + (H - 36) + '" rx="5" fill="url(#pw)"/><text class="b" x="' + (x1 + 10) + '" y="' + (H - 6) + '" text-anchor="end">Order</text>';
    el.style.minHeight = ""; el.innerHTML = s + "</svg>";
    if (!o.ev.length) el.insertAdjacentHTML("beforeend", '<p class="mute">No click, view or visit was recorded.</p>');
  }
  function disputeForm(o, r) {
    var opts = cur().t.tenant.partners.map(function (p) { return ['p:' + p.code, p.owner]; }).concat(CH.filter(function (c) { return !(r.credit[c] >= 1); }).map(function (c) { return ["c:" + c, LBL[c]]; }));
    return '<form class="card" data-form="dispute" data-arg="' + o.id + '"><div class="grid g2" style="gap:0 20px"><div class="field"><label class="lab" for="dwho">Credit should go to</label><select id="dwho">' + opts.map(function (x) { return '<option value="' + esc(x[0]) + '">' + esc(x[1]) + "</option>"; }).join("") + '</select></div><div class="field"><label class="lab" for="dnote">Note</label><input type="text" id="dnote" maxlength="500"></div></div><div class="acts"><button class="btn go">Open case</button>' + btn("Cancel", "nodispute") + "</div></form>";
  }

  /* ------------------------------------------------------------ cases */
  function vCases() {
    var T = cur(), open = T.cases.filter(function (c) { return c.status === "open"; }), ruled = T.cases.filter(function (c) { return c.status !== "open"; }), list = S.f.stage === "open" ? open : ruled;
    if (S.id === "statement") return statementView();
    var c = T.cases.filter(function (x) { return x.id === S.id; })[0];
    if (S.id && !c) return missing("No case " + S.id + " at " + T.t.tenant.name, "cases", "All cases");
    c = c || list[0];
    var left = '<div class="card flush"><div class="pane">' + seg("Cases", "stage", [["open", "Open " + open.length], ["ruled", "Ruled " + ruled.length]], S.f.stage) + '</div><div class="rows">' +
      list.map(function (x) { var o = T.t.orders[orderOf(x.order)]; return '<a class="item" id="c-' + x.id + '" href="' + url("cases/" + x.id) + '"' + (c && x.id === c.id ? ' aria-current="true"' : "") + ">" + tile(CHI[x.ch]) + '<span class="t"><b>' + esc(name(x)) + '</b><span class="sub">' + x.order + '</span></span><span class="r"><b>' + usd(o.usd) + '</b><span class="sub">' + x.id + "</span></span></a>"; }).join("") + (list.length ? "" : empty("gavel", S.f.stage === "open" ? "No open cases." : "Nothing ruled yet.")) + "</div></div>";
    return '<div class="head"><h1>Cases</h1><span class="gap"></span>' + link("cases/statement", "Check a statement") + '</div><div class="split ' + (S.id ? "has" : "none") + '">' + left + '<article class="file">' + (c ? caseFile(c) : '<section class="card">' + empty("check", "Nothing to rule on.") + "</section>") + "</article></div>";
  }
  function name(c) { return c.by.replace(/ \(.*\)/, "") + (c.partner ? "" : ", " + LBL[c.ch].replace(" Ads", "")); }
  function bestFor(c) { var T = cur(); return T.best[c.id] || (T.best[c.id] = P.best(T.t, T.cfg, T.t.orders[orderOf(c.order)], c.ch, c.partner)); }
  /* A partner's claim is settled when that partner is the one paid, not just their channel. */
  function settled(c, o, r) { return c.partner ? P.earner(o, cur().cfg, r) === c.partner : r.credit[c.ch] >= 1; }
  function partner(code) { return cur().t.tenant.partners.filter(function (p) { return p.code === code; })[0]; }
  function short(p) { return p.owner.replace(/ \(.*\)/, ""); }
  function goesTo(o, r) { var e = P.earner(o, cur().cfg, r); return e ? short(partner(e)) + ", " + LBL[P.top(r.credit)] : creditText(r.credit); }
  function caseFile(c) {
    var T = cur(), i = orderOf(c.order), o = T.t.orders[i], r = T.res[i], st = P.standing(o, T.cfg, c.ch, c.partner), has = settled(c, o, r);
    var head = '<a class="btn back" href="' + url("cases") + '">' + ic("arrow-left") + 'All cases</a><section class="card hero"><div class="verdict">' + tile(CHI[c.ch]) + '<div class="t"><p class="mute">' + c.id + ", opened " + new Date(c.opened + "T00:00:00Z").toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" }) + "</p><h1>" + esc(name(c)) + " wants " + c.order + '</h1><p class="mute">' + usd(o.usd) + (c.partner ? ", $" + num(P.commission(o.usd) / 100, 2) + " commission" : "") + (c.note ? '. <span class="wrap">"' + esc(c.note) + '"</span>' : "") + "</p></div>" + link("orders/" + c.order, "Open order") + "</div></section>";
    var win = r.steps.filter(function (s) { return s.out === "won"; })[0];
    var sides = card(chip("scale", "Evidence"), '<div class="versus"><div class="well"><h2>' + tile(CHI[c.ch]) + esc(c.partner || LBL[c.ch]) + "</h2><ul>" + (st.length ? st.map(function (s) { return '<li class="' + (s.ok ? "" : "bad") + '">' + ic(s.ok ? "check" : "x") + "<span>" + esc(cap(s.text)) + "</span></li>"; }).join("") : '<li class="mute">No evidence on this order</li>') + '</ul></div><span class="vs">vs</span><div class="well"><h2>' + tile(CHI[P.top(r.credit)]) + esc(goesTo(o, r)) + "</h2><p>" + esc(say(win.why)) + '</p><p style="margin-top:8px">' + badge("Credited now", "accent") + "</p></div></div>");
    return head + sides + (c.status === "open" ? rulingForm(c, o, has) : ruledBox(c)) + card(chip("route", "Path to the order"), path(o, r));
  }
  function ruledBox(c) {
    var text = { keep: "Today's credit stands", order: "This order moved to " + esc(c.partner ? name(c) : LBL[c.ch]), precedent: "Precedent set" }[c.outcome];
    return card(chip("gavel", "Ruling") + '<span class="gap"></span>' + btn("Withdraw ruling", "withdraw", c.id, "sm", denied("case.rule")), "<h3>" + text + "</h3>" + facts((c.precedent ? [["Rule", esc(names(E.describe(c.precedent)))], ["Orders moved", c.moved]] : []).concat([["Reason", esc(c.reason)], ["Ruled by", esc(who(c.ruled_by))]])));
  }
  function rulingForm(c, o, has) {
    var T = cur(), ok = P.canRule(o, T.cfg, c.ch, c.partner), b = bestFor(c), bad = stale(), no = denied("case.rule");
    var pick = S.pick && S.pick.c === c.id ? S.pick.v : has ? "keep" : b.pick !== null ? "p" + b.pick : "keep";
    var opt = function (v, title, text, off, tag) { return '<label class="choice' + (pick === v ? " on" : "") + (off ? " no" : "") + '"><input type="radio" name="ruling" id="r-' + v + '" value="' + v + '" data-chg="pick"' + (pick === v ? " checked" : "") + (off || no ? " disabled" : "") + "><div><b>" + title + "</b>" + text + "</div>" + (tag || "") + "</label>"; };
    var pre = b.rows.map(function (p, i) {
      var x = p.replay, v = x.buyers, frozen = bad[p.credit] || bad[p.over.ch], n = v["new"] + v.old + v.other, bars = "";
      ["new", "old", "other"].forEach(function (k) { for (var j = 0; j < v[k]; j++) bars += '<i class="' + (k === "old" ? "old" : k === "other" ? "oth" : "") + '"></i>'; });
      return opt("p" + i, esc(names(p.text)), "Moves " + plural(x.moved.length, "past order") + ", " + usd(x.usd) + (x.ok ? ". Survey match " + num(x.before.agreement, 1) + "% to " + num(x.after.agreement, 1) + "%" : "") +
        (n ? '<div class="votes" role="img" aria-label="' + v["new"] + " of " + n + " surveyed buyers named " + LBL[p.credit] + '">' + bars + "</div>" + v["new"] + " of " + n + " buyers in this situation named " + LBL[p.credit] : "") +
        (frozen ? '<div class="bad">Its data stopped arriving</div>' : x.ok ? "" : '<div class="bad">' + esc(cap(x.reasons[0])) + "</div>"), !x.ok || frozen, badge("Precedent", x.ok && !frozen ? "accent" : ""));
    }).join("");
    var i = orderOf(c.order);
    return card(chip("gavel", "Ruling"), '<form data-form="rule" data-arg="' + c.id + '"><fieldset class="choices"><legend class="vh">Ruling</legend>' +
      opt("keep", has ? "Close, the rules already credit " + esc(c.partner ? name(c) : LBL[c.ch]) : "Keep " + esc(goesTo(o, T.res[i])), "") + (has ? "" : opt("order", "Move this order only", ok.ok ? "" : '<span class="bad">' + esc(cap(ok.why)) + "</span>", !ok.ok) + pre) +
      '</fieldset><div class="field"><label class="lab" for="reason">Reason</label><textarea id="reason" data-inp="reason" rows="2" maxlength="500"' + (no ? " disabled" : "") + ">" + esc(S.reason || "") + '</textarea></div><div class="acts"><button class="btn go" id="dorule"' + (no ? ' disabled title="' + esc(no) + '"' : "") + ">" + (pick.charAt(0) === "p" ? "Set precedent" : pick === "order" ? "Move order" : "Keep credit") + "</button>" + (no ? '<span class="mute">' + esc(no) + "</span>" : "") + "</div></form>");
  }
  function statementView() {
    var T = cur(), ps = T.t.tenant.partners, st = T.st, sel = S.partner && ps.some(function (p) { return p.code === S.partner; }) ? S.partner : ps.filter(function (p) { return p.channel === "affiliate"; })[0].code;
    var L = { contested: ["Contested", "warn"], answered: ["Buyer named someone else", ""], unsupported: ["No evidence", "bad"], credited: ["Already credited", "good"], paid: ["Paid", "good"], unknown: ["Not in the ledger", "bad"], duplicate: ["Duplicate", "bad"] }, order = Object.keys(L);
    var out = '<section class="card">' + empty("file-check", "The result shows here.") + "</section>";
    if (st) {
      var openFor = function (r) { return T.cases.some(function (c) { return c.order === r.order && c.partner === st.partner; }); }, fresh = st.rows.filter(function (r) { return r.status === "contested" && !openFor(r); }).length;
      out = '<section class="card flush"><div class="card-head">' + chip("file-check", plural(st.rows.length, "line")) + "<span><b>$" + num(st.commission, 2) + '</b> <span class="mute">commission due</span></span><span class="gap"></span>' + btn(ic("download") + "CSV", "stcsv", "", "sm") + btn(fresh ? "Open " + plural(fresh, "case") : "No new cases", "stopen", "", "go sm", fresh ? denied("case.open") : "Every contested line has a case") + '</div><div class="scroll" tabindex="0" role="region" aria-label="Statement lines"><table><thead><tr><th>Order</th><th>Result</th><th class="r">Value</th></tr></thead><tbody>' +
        st.rows.slice().sort(function (a, b) { return order.indexOf(a.status) - order.indexOf(b.status); }).slice(0, 300).map(function (r) { return "<tr><td><b>" + (r.usd ? '<a href="' + url("orders/" + r.order) + '">' + esc(r.order) + "</a>" : esc(r.order)) + '</b><span class="sub">' + esc(names(r.why).replace(/\d{4}-\d{2}(?= statement)/, function (m) { return mname(m, true); })) + "</span></td><td>" + badge(L[r.status][0], L[r.status][1]) + '</td><td class="r">' + (r.usd ? usd(r.usd) : "") + "</td></tr>"; }).join("") + "</tbody></table></div></section>";
    }
    return '<div class="head"><h1>Partner statement</h1><span class="gap"></span>' + link("cases", "All cases") + '</div><div class="grid stmt"><form class="card" data-form="statement" data-arg="' + S.tid + '">' + (S.err ? '<p class="note err" role="alert" style="margin-bottom:16px">' + ic("triangle-alert") + esc(S.err) + "</p>" : "") + '<div class="field"><label class="lab" for="partner">Partner</label><select id="partner" data-chg="partner">' + ps.map(function (p) { return '<option value="' + p.code + '"' + (p.code === sel ? " selected" : "") + ">" + esc(p.owner) + ", " + p.code + "</option>"; }).join("") +
      '</select></div><div class="field"><label class="lab" for="lines">Orders they claim, one per line or CSV</label><textarea id="lines" data-inp="lines" rows="12">' + esc(S.lines == null || S.linesFor !== S.tid + sel ? sample(sel) : S.lines) + '</textarea></div><button class="btn go">Check statement</button></form>' + out + "</div>";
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
  /* ------------------------------------------------------------ payouts */
  function money(c) { return (c < 0 ? "-$" : "$") + num(Math.abs(c) / 100, 2); }
  function mname(m, long) { return new Date(m + "-01T00:00:00Z").toLocaleDateString("en-GB", { month: long ? "long" : "short", year: long === "year" ? "numeric" : undefined, timeZone: "UTC" }); }
  function cfgAt(v) { return cur().history.filter(function (h) { return h.version === v; })[0].cfg; }
  function months() { return P.months(D.start, cur().t.orders, D.today); }
  function payout(m) {
    var T = cur(), done = T.closed.filter(function (c) { return c.month === m; })[0];
    if (done) return done;
    return P.settle(S.tid, T.t, T.cfg, cfgAt, T.closed.filter(function (c) { return c.month < m; }), m, T.cases, D.start);
  }
  /* A dead nightly sync misses the day before it, so only that month waits for it. */
  function blocked(m) {
    var T = cur(), first = months().filter(function (x) { return !T.closed.some(function (c) { return c.month === x; }); })[0], bad = stale(), lost;
    if (first !== m) return { text: "Close " + mname(first, true) + " first", to: "payouts/" + first, go: mname(first, true) };
    lost = (bad.affiliate || []).concat(bad.creator || []).some(function (j) { return new Date(Date.parse(j.at.slice(0, 10) + "T00:00:00Z") - 864e5).toISOString().slice(0, 7) <= m; });
    return lost ? { text: "Partner data is missing", to: "settings", go: "Fix" } : null;
  }
  function vPayouts() {
    var T = cur(), all = months(), m = S.id || all.filter(function (x) { return !T.closed.some(function (c) { return c.month === x; }); })[0] || all[all.length - 1];
    if (all.indexOf(m) < 0) return missing("No payout " + m, "payouts", "Payouts");
    var ps = T.t.tenant.partners, p = payout(m), shut = T.closed.indexOf(p) >= 0, no = shut ? null : blocked(m), last = shut && T.closed[T.closed.length - 1] === p;
    var rich = p.statements.slice().sort(function (a, b) { return b.pay - a.pay; })[0].code, code = S.sub || rich, s = p.statements.filter(function (x) { return x.code === code; })[0];
    if (!s) return missing("No partner " + code + " at " + T.t.tenant.name, "payouts/" + m, mname(m, true));
    S.pay = p;
    var adj = 0, moved = {}, n, held = 0; p.statements.forEach(function (x) { adj += x.adjusted; x.adjustments.forEach(function (r) { moved[r.order] = 1; }); }); n = Object.keys(moved).length; p.held.forEach(function (h) { held += h.cents; });
    var max = Math.max.apply(null, p.statements.map(function (x) { return x.pay; }).concat([1]));
    return '<div class="head"><div><h1>Payouts</h1><p>12% commission, 1 in 20 orders</p></div><span class="gap"></span><div class="seg" role="group" aria-label="Month">' + all.map(function (x) { var c = T.closed.some(function (y) { return y.month === x; }); return '<a href="' + url("payouts/" + x + (S.sub ? "/" + S.sub : "")) + '"' + (x === m ? ' aria-current="page"' : "") + ">" + (c ? ic("lock") : "") + mname(x) + (c ? '<span class="vh">, closed</span>' : "") + "</a>"; }).join("") + "</div></div>" +
      '<div class="grid paytop"><section class="card hero"><div class="verdict"><div class="t">' + badge(shut ? "Closed" : no ? esc(no.text) : "Ready to close", "", shut ? "lock" : "") + '<h2 style="margin-top:12px">' + mname(m, "year") + '</h2><p class="huge">' + money(p.pay) + "</p></div>" +
      (shut ? (last ? btn("Reopen", "unclose", m, "", denied("payout.close")) : "") : no ? link(no.to, no.go, "", "arrow-right") : btn(ic("lock") + "Close " + mname(m, true), "close", m, "", denied("payout.close"))) + "</div></section>" +
      kpi("Adjustments", money(adj), n ? badge(plural(n, "order"), "accent") : "", "var(--a2)") + kpi("Held in dispute", money(held), p.held.length ? badge(plural(p.held.length, "order"), "warn") : "", "#f59e0b") + "</div>" +
      '<div class="split pays ' + (S.sub ? "has" : "none") + '"><div class="card flush"><div class="card-head">' + chip("handshake", "Partners") + '</div><div class="rows">' + p.statements.map(function (x) {
        return '<a class="item" id="p-' + x.code + '" href="' + url("payouts/" + m + "/" + x.code) + '"' + (x.code === code ? ' aria-current="true"' : "") + ">" + tile(CHI[partner(x.code).channel]) + '<span class="t"><b>' + esc(short(x)) + '</b><span class="bar" style="display:block;margin-top:7px"><i style="width:' + (100 * x.pay / max).toFixed(1) + '%"></i></span></span><span class="r"><b>' + money(x.pay) + '</b><span class="sub">' + plural(x.lines.length, "order") + "</span></span></a>"; }).join("") + '</div></div><article class="file"><a class="btn back" href="' + url("payouts/" + m) + '">' + ic("arrow-left") + "All partners</a>" + sheet(T, p, s, shut) + "</article></div>";
  }
  /* One partner's statement, laid out as the document they receive. */
  function sheet(T, p, s, shut) {
    var m = p.month, held = p.held.filter(function (h) { return h.partner === s.code; }), row = function (r, what, cents, cls) { return "<tr" + (cls ? ' class="' + cls + '"' : "") + '><td><a href="' + url("orders/" + r.order) + '"><b>' + r.order + "</b></a></td><td>" + what + '</td><td class="r"><b>' + cents + "</b></td></tr>"; };
    var toCase = function (id) { return id ? ' <a href="' + url("cases/" + id) + '">' + id + "</a>" : ""; }, day0 = function (r) { var o = T.t.orders[orderOf(r.order)]; return day(o.t) + ", " + usd(o.usd); };
    var body = s.adjustments.map(function (r) { return row(r, badge(mname(r.month, true) + " adjustment", r.cents < 0 ? "bad" : "good") + toCase(r["case"]), money(r.cents), "adj"); }).join("") +
      held.map(function (h) { return row(h, badge("Held", "warn") + toCase(h["case"]), '<span class="mute">' + money(h.cents) + "</span>"); }).join("") + s.lines.map(function (r) { return row(r, '<span class="mute">' + day0(r) + "</span>", money(r.cents)); }).join("");
    var past = months().filter(function (x) { return x <= m; }).map(function (x) { var c = T.closed.filter(function (y) { return y.month === x; })[0], st = x === m ? s : c && c.statements.filter(function (y) { return y.code === s.code; })[0]; return st ? { m: x, s: st, shut: !!c } : null; }).filter(Boolean);
    return '<section class="card flush sheet"><div class="sheet-top"><div><h2>' + esc(s.owner) + '</h2><p class="mute">Code ' + s.code + ", " + mname(m, "year") + '</p></div><span class="gap"></span>' + btn(ic("download") + "CSV", "paycsv", s.code, "sm") + "</div>" +
      (body ? '<div class="scroll" tabindex="0" role="region" aria-label="Statement lines"><table><thead><tr><th>Order</th><th>Sold</th><th class="r">Commission</th></tr></thead><tbody>' + body + "</tbody></table></div>" : empty("receipt", "Nothing earned this month.")) +
      '<div class="sheet-sum">' + facts([["Orders", money(s.earned)]].concat(s.adjustments.length ? [["Adjustments", money(s.adjusted)]] : [], s.carried ? [["Owed from last month", money(s.carried)]] : [], s.carry ? [["Carried to next month", money(s.carry)]] : [])) + '<div class="total"><span>To pay</span><b>' + money(s.pay) + "</b></div></div></section>" +
      (!past.some(function (x) { return x.shut; }) ? "" : card(chip("lock-keyhole", "Seals"), '<ol class="chain">' + past.map(function (x) { return '<li class="' + (x.shut ? "on" : "") + '"><span class="tick' + (x.shut ? "" : " off") + '">' + ic(x.shut ? "lock" : "eye") + "</span><div><b>" + mname(x.m, true) + ", " + money(x.s.pay) + '</b><code title="' + x.s.seal + '">' + (x.shut ? x.s.seal.slice(0, 16).replace(/(.{4})(?=.)/g, "$1 ") : "Not closed") + "</code></div></li>"; }).join("") + "</ol>"));
  }
  /* ------------------------------------------------------------ rules */
  var SET = { leaked_codes: "Leaked codes", brand_is_navigation: "Ignore branded search clicks", email_flow_defers: "Earlier click outranks reminder emails", baseline_split: "Unexplained orders go to", identity_threshold: "Device link needed", claims_as_evidence: "Platform claims used as evidence", lookback_days: "Days to look back", view_weight: "Credit for an ad view", "view_weight.meta": "Credit for a Meta view", "view_weight.reddit": "Credit for a Reddit view" };
  function val(v) {
    if (v === true) return "Yes"; if (v === false) return "No";
    if (Array.isArray(v)) return v.length ? v.map(function (x) { return LBL[x] || x; }).join(", ") : "None";
    if (v && typeof v === "object") { var k = Object.keys(v).sort(function (a, b) { return v[b] - v[a]; }); return k.length ? k.map(function (c) { return LBL[c].replace(/ \(.*| & .*/, "") + " " + Math.round(v[c] * 100) + "%"; }).join(", ") : LBL.organic; }
    return String(v);
  }
  function meter(label, was, now, max, unit, up) {
    var lo = Math.min(was, now), hi = Math.max(was, now), better = up ? now >= was : now <= was, w = function (v) { return Math.min(100, 100 * v / max).toFixed(1) + "%"; };
    return '<div class="well meter"><div class="row"><span class="mute small">' + label + "</span><b>" + num(was, 1) + unit + ' <span class="mute">→</span> ' + num(now, 1) + unit + '</b></div><div class="span"><i class="was" style="left:0;width:' + w(lo) + '"></i><i class="' + (better ? "gain" : "loss") + '" style="left:' + w(lo) + ";width:" + w(hi - lo) + '"></i></div></div>';
  }
  function vRules() {
    var T = cur(), wait = waiting(T), done = T.t.proposals.filter(function (p) { return wait.indexOf(p) < 0; }), g = !!T.t.tests.length, no = denied("proposal.approve"), c = T.cfg;
    var ready = next(T);
    var row = function (p) {
      var e = evalP(p), open = S.open[p.id], b = e.before, a = e.after, moved = 0;
      if (open) { var r2 = E.run(T.t.orders, e.cfg); r2.forEach(function (x, i) { if (JSON.stringify(x.credit) !== JSON.stringify(T.res[i].credit)) moved++; }); }
      return '<section class="card prop" id="prop-' + p.id + '"><div class="acts">' + badge(e.ok ? "Passes every check" : "Blocked", e.ok ? "good" : "bad", e.ok ? "shield-check" : "lock") + (p.drafted_by === "sample" ? badge("Sample") : p.drafted_by === "claude" ? badge("Model draft") : "") + '</div><h2 style="margin-top:10px">' + esc(p.title) + '</h2><div class="meters">' + meter("Survey match", b.agreement, a.agreement, 100, "%", true) + (g ? meter("Gap to geo tests, points", b.geo_gap, a.geo_gap, Math.max(10, b.geo_gap, a.geo_gap), "", false) : '<div class="well meter"><div class="row" style="margin:0"><span class="mute small">Gap to geo tests</span><span class="mute">No test yet</span></div></div>') + "</div>" +
        (e.ok ? "" : '<p class="why">' + ic("triangle-alert") + "<span>" + esc(cap(e.reasons[0].replace(/^policy: /, ""))) + "</span></p>") +
        (S.rejecting === p.id ? '<form data-form="reject" data-arg="' + p.id + '"><label class="lab" for="rnote">Why reject it</label><input type="text" id="rnote" maxlength="500"><div class="acts" style="margin-top:10px"><button class="btn go">Reject</button>' + btn("Cancel", "noreject") + "</div></form>" : '<div class="acts">' + (e.ok ? btn("Approve", "approve", p.id, "go", no) : "") + btn("Reject", "reject", p.id, "", denied("proposal.reject")) + '<span class="gap"></span><button type="button" class="link" id="open-' + p.id + '" data-act="expand" data-arg="' + p.id + '" aria-expanded="' + !!open + '">' + (open ? "Hide evidence" : "Evidence") + "</button></div>") +
        (open ? '<div class="grid g2 well" style="margin-top:16px"><div><h3 style="margin-bottom:6px">Evidence</h3><ul style="display:grid;gap:6px">' + p.evidence.map(function (x) { return "<li>" + esc(x) + "</li>"; }).join("") + "</ul></div><div><h3>Change</h3>" + facts(p.change.map(function (c) { return [SET[c.path], esc(c.op === "add" ? "Add " + c.value : val(c.value))]; }).concat([["Orders that change", num(moved)]])) + "</div></div>" : "") + "</section>";
    };
    var live = ["leaked_codes", "brand_is_navigation", "email_flow_defers", "view_weight", "baseline_split", "identity_threshold", "lookback_days"], rul = Object.keys(c.rulings);
    return '<div class="head"><div><h1>Rules</h1><p>' + (wait.length ? plural(wait.length, "proposed change") : "No changes waiting") + '</p></div></div><div class="grid g-side lead"><div class="grid">' + (wait.length ? wait.map(row).join("") : '<section class="card">' + empty("check", "No proposals waiting.") + "</section>") +
      (done.length ? '<section class="card flush"><div class="card-head">' + chip("history", "Decided") + '</div><ul class="list">' + done.map(function (p) { var s = T.props[p.id]; return '<li><div class="t"><b>' + esc(p.title) + '</b><span class="sub">' + esc(who(s.by)) + (s.note ? ", " + esc(s.note) : "") + "</span></div>" + badge(cap(s.status), s.status === "approved" ? "good" : "") + "</li>"; }).join("") + "</ul></section>" : "") + '</div><div class="grid"><section class="card hero">' + badge("Rules v" + c.version + " live") + '<p class="huge" style="margin-top:14px">' + num(T.bt.agreement, 1) + '%</p><p class="mute">match with buyers\' own answers</p>' + (ready && ready.n > 1 ? '<div style="margin-top:18px">' + btn("Approve " + ready.n + " that pass", "all", "", "", no) + "</div>" : "") + "</section>" +
      card(chip("sliders-horizontal", "In force"), facts(live.map(function (k) { return [SET[k], esc(val(c[k]))]; }))) +
      (c.precedents.length || rul.length ? '<section class="card flush"><div class="card-head">' + chip("scale", "Precedents and rulings") + '</div><ul class="list">' + c.precedents.map(function (p) { return '<li><div class="t"><b>' + esc(names(E.describe(p))) + '</b></div><a href="' + url("cases/" + p.id) + '">' + p.id + "</a></li>"; }).join("") + rul.map(function (o) { return '<li><div class="t"><b>' + o + " goes to " + LBL[c.rulings[o].ch] + '</b></div><a href="' + url("cases/" + c.rulings[o]["case"]) + '">' + c.rulings[o]["case"] + "</a></li>"; }).join("") + "</ul></section>" : "") +
      card(chip("history", "Versions"), '<ol class="time">' + T.history.slice().reverse().map(function (h, i) { return '<li class="' + (i ? "" : "on") + '"><div class="row"><div><b>v' + h.version + " " + esc(cap(h.why)) + '</b><span class="sub">' + esc(who(h.by)) + "</span></div>" + (i ? btn("Restore", "restore", h.version, "sm", denied("config.revert")) : badge("Live", "good")) + "</div></li>"; }).join("") + "</ol>") + "</div></div>";
  }

  /* ------------------------------------------------------------ budget */
  function plan(T, best) {
    var b = T.b, o = { move: b.move, locks: b.locks };
    if (b.budget != null) o.budget = b.budget;
    if (!best && b.spend) o.spend = b.spend;
    return P.recommend(T.t.mmm, T.t.value, T.t.tests, o);
  }
  function bhead(sub, right) { return '<div class="head"><h1>Budget</h1><div class="seg">' + [["", "Split"], ["tests", "Geo tests"]].map(function (x) { return '<a href="' + url("budget" + (x[0] ? "/" + x[0] : "")) + '"' + (x[0] === sub ? ' aria-current="page"' : "") + ">" + x[1] + "</a>"; }).join("") + '</div><span class="gap"></span>' + (right || "") + "</div>"; }
  function stackbar(label, v, held) { var t = PAID.reduce(function (s, c) { return s + v[c]; }, 0) + (held > 1 ? held : 0); return '<div><div class="acts" style="justify-content:space-between;margin-bottom:6px"><b>' + label + '</b><span class="mute">' + usd(t) + ' a week</span></div><div class="stackbar" role="img" aria-label="' + label + ": " + PAID.map(function (c) { return LBL[c] + " " + usd(v[c]); }).join(", ") + '">' + PAID.map(function (c, i) { return '<i class="c' + i + '" style="flex:' + Math.max(1, Math.round(v[c])) + ' 1 0">' + (v[c] / t > 0.12 ? pc(v[c] / t) : "") + "</i>"; }).join("") + (held > 1 ? '<i class="c3" style="flex:' + Math.round(held) + ' 1 0">' + (held / t > 0.12 ? "Held" : "") + "</i>" : "") + "</div></div>"; }
  function vBudget() {
    if (S.id === "tests") return vTests();
    var T = cur(), b = T.b, r = plan(T), x = r.spend, bad = Object.keys(stale()).filter(function (c) { return PAID.indexOf(c) >= 0; }), over = PAID.reduce(function (s, c) { return s + x[c]; }, 0) - r.budget, mine = !!b.spend;
    var off = denied("plan.approve") || (bad.length ? "Data stopped for " + bad.map(function (c) { return LBL[c]; }).join(", ") : over > 1 ? "The split is over budget" : r.sure < 0.5 ? "More likely to lose money than today's split" : PAID.every(function (c) { return x[c] === r.rows[PAID.indexOf(c)].now; }) ? "Same as today" : "");
    var worth = PAID.map(function (c) { return [c, r.worth[c]]; }).sort(function (a, z) { return z[1] - a[1]; })[0], now = {};
    r.rows.forEach(function (q) { now[q.channel] = q.now; });
    S.plan = r;
    S.draw.push(function () { r.rows.forEach(function (q) { drawCurve(T, r, q); }); });
    return bhead("", (off && !bad.length ? badge(esc(off), "warn") : "") + (mine ? btn("Best split", "best") : "") + btn("Approve split", "plan", "", "go", off)) +
      (bad.length ? '<p class="note">' + ic("plug") + "<span>Data stopped for " + bad.map(function (c) { return LBL[c]; }).join(", ") + '. <a href="' + url("settings") + '">See connections</a></span></p>' : "") + (r.conflict ? '<p class="note">' + ic("triangle-alert") + "<span>A geo test and the spend history disagree. The split leans on the test; run another before moving much money.</span></p>" : "") +
      '<div class="grid g4">' + kpi("Profit against today, a week", plus(Math.round(r.profit), usd), "", "#fff", "hero") + kpi("8 in 10 chance of", '<span style="font-size:20px">' + usd(Math.round(r.low)) + " to " + usd(Math.round(r.high)) + "</span>") + kpi("Beats today", r.sure > 0.99 ? "Over 99%" : pc(r.sure), r.sure < 0.5 ? badge("Unlikely", "bad") : r.sure > 0.9 ? badge("Likely", "good") : "", "var(--good)") + kpi("Orders a week", plus(Math.round(r.orders)), over > 1 ? badge(usd(over) + " over budget", "bad") : r.held > 1 ? badge(usd(r.held) + " held back", "warn") : "", "var(--a2)") + "</div>" +
      card(chip("wallet", "Split") + '<span class="gap"></span><div class="key">' + PAID.map(function (c, i) { return '<span><i style="background:' + ["#075985", "#0b78b3", "#7dd3fc"][i] + '"></i>' + LBL[c] + "</span>"; }).join("") + "</div>", '<div class="grid g2">' + stackbar("Today", now, 0) + stackbar(mine ? "Your split" : "Best split", x, r.held) + "</div>") +
      '<div class="grid g3">' + r.rows.map(function (q) {
        var c = q.channel, lim = r.limits[c], lock = b.locks.indexOf(c) >= 0, d = Math.round(100 * (x[c] / q.now - 1));
        return '<section class="card chan"><div class="acts">' + tile(CHI[c]) + "<h2>" + LBL[c] + '</h2><span class="gap"></span>' + badge(d ? plus(d) + "%" : "As today", d ? "accent" : "") + '</div><div class="curve" id="curve-' + c + '" data-own="1"></div><div><label class="vh" for="n-' + c + '">Weekly spend, ' + LBL[c] + '</label><div class="money"><input type="number" id="n-' + c + '" data-chg="spend" data-arg="' + c + '" min="' + lim[0] + '" max="' + lim[1] + '" step="50" value="' + Math.round(x[c]) + '"' + (lock ? " disabled" : "") + '></div><input type="range" id="g-' + c + '" data-inp="slide" data-arg="' + c + '" min="' + lim[0] + '" max="' + lim[1] + '" step="50" value="' + x[c] + '" aria-label="Weekly spend, ' + LBL[c] + '" style="margin-top:12px"' + (lock ? " disabled" : "") + "></div>" +
          facts([["Today", usd(q.now)], ["Next order costs", '<span class="' + (q.next > T.t.value ? "bad" : "") + '">' + usd(q.next) + '</span> <span class="mute">(' + usd(q.next_low) + " to " + usd(q.next_high) + ")</span>"], ["An order is worth", usd(T.t.value)]]) + '<label class="check"><input type="checkbox" id="lock-' + c + '" data-chg="lock" data-arg="' + c + '"' + (lock ? " checked" : "") + ">Keep as today</label></section>";
      }).join("") + "</div>" +
      '<div class="grid g2">' + card(chip("sliders-horizontal", "Limits"), '<div class="field"><label class="lab" for="total">Budget a week</label><div class="money"><input type="number" id="total" data-chg="total" min="500" step="100" value="' + Math.round(r.budget) + '"></div></div><span class="lab">Largest move per channel</span>' + seg("Largest move per channel", "move", [[0.2, "20%"], [0.4, "40%"], [0.6, "60%"]], b.move)) +
      '<section class="card flush"><div class="card-head">' + chip("flask-conical", "What to test next") + '</div><ul class="list">' + PAID.map(function (c) { return "<li>" + tile(CHI[c]) + '<div class="t"><b>' + LBL[c] + '</b><span class="sub">Adds ' + pc(r.share[c].low) + " to " + pc(r.share[c].high) + ' of orders</span></div><span class="r"><b>' + (r.worth[c] < 5 ? "Little" : usd(r.worth[c]) + " a week") + '</b><span class="sub">worth of knowing</span></span>' + (c === worth[0] && worth[1] >= 5 ? btn("Design", "design", c, "sm") : "") + "</li>"; }).join("") + "</ul></section></div>" +
      (T.plans.length ? '<section class="card flush"><div class="card-head">' + chip("calendar-check", "Approved") + '</div><div class="scroll" tabindex="0" role="region" aria-label="Approved splits"><table><thead><tr><th>Split</th>' + PAID.map(function (c) { return '<th class="r">' + LBL[c] + "</th>"; }).join("") + '<th class="r">Expected</th><th><span class="vh">Download</span></th></tr></thead><tbody>' + T.plans.slice().reverse().map(function (p) { return "<tr><td><b>" + p.id + "</b> " + (p.status === "live" ? badge("Live", "good") : badge("Replaced")) + (p.status === "live" && p.basis !== basis(T) ? " " + badge("Evidence changed since", "warn") : "") + "</td>" + PAID.map(function (c) { return '<td class="r">' + usd(p.spend[c]) + "</td>"; }).join("") + '<td class="r"><b>' + plus(p.profit, usd) + '</b></td><td class="r">' + btn(ic("download") + "CSV", "plancsv", p.id, "sm") + "</td></tr>"; }).join("") + "</tbody></table></div></section>" : "");
  }
  function basis(T) { return T.t.tests.map(function (x) { return x.id; }).join(); }
  function drawCurve(T, r, q) {
    var el = $("#curve-" + q.channel), W = el.clientWidth, H = 130, top = Math.max(q.now, r.limits[q.channel][1]) * 1.25, xs = [], id = "cu" + q.channel;
    for (var i = 0; i <= 24; i++) xs.push(top * i / 24);
    var c = P.curve(T.t.mmm, r.w, q.channel, xs), max = c[24].high || 1, X = function (v) { return 4 + (W - 12) * v / top; }, Y = function (v) { return H - 20 - (H - 34) * v / max; };
    var line = function (k) { return c.map(function (p) { return X(p.x).toFixed(1) + "," + Y(p[k]).toFixed(1); }); };
    el.innerHTML = '<svg class="g" width="' + W + '" height="' + H + '" role="img" aria-label="Orders a week by spend: ' + num(q.was) + " today, " + num(q.orders) + ' with this split"><defs><linearGradient id="' + id + '" x1="0" x2="0" y1="0" y2="1"><stop stop-color="#38bdf8" stop-opacity=".45"/><stop offset="1" stop-color="#38bdf8" stop-opacity="0"/></linearGradient></defs><polygon points="' + line("low").concat(line("high").reverse()).join(" ") + '" fill="#d6ecfa"/><polygon points="' + line("mean").join(" ") + " " + X(top) + "," + Y(0) + " " + X(0) + "," + Y(0) + '" fill="url(#' + id + ')"/><polyline points="' + line("mean").join(" ") + '" fill="none" stroke="#0369a1" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"/><line x1="4" x2="' + (W - 8) + '" y1="' + (H - 20) + '" y2="' + (H - 20) + '" stroke="#dfe8f0"/><circle cx="' + X(q.now) + '" cy="' + Y(q.was) + '" r="5" fill="#fff" stroke="#64809b" stroke-width="2.5"><title>Today: ' + usd(q.now) + ", " + num(q.was) + ' orders</title></circle><circle cx="' + X(q.plan) + '" cy="' + Y(q.orders) + '" r="8" fill="#0369a1" stroke="#fff" stroke-width="3"><title>This split: ' + usd(q.plan) + ", " + num(q.orders) + ' orders</title></circle><text x="4" y="' + (H - 4) + '">$0</text><text x="' + (W - 8) + '" y="' + (H - 4) + '" text-anchor="end">' + usd(Math.round(top / 100) * 100) + '</text><text class="b" x="' + Math.max(4, Math.min(X(q.plan) - 6, W - 92)) + '" y="' + Math.min(H - 27, Y(q.orders) + 28) + '" style="paint-order:stroke;stroke:#fff;stroke-width:4px">' + num(q.orders) + " orders</text></svg>";
  }

  /* ------------------------------------------------------------ geo tests */
  var GRID = { ME: [10, 0], WI: [5, 1], NH: [10, 1], WA: [0, 2], ID: [1, 2], MT: [2, 2], ND: [3, 2], MN: [4, 2], IL: [5, 2], MI: [6, 2], NY: [8, 2], MA: [9, 2], RI: [10, 2], OR: [0, 3], NV: [1, 3], WY: [2, 3], SD: [3, 3], IA: [4, 3], IN: [5, 3], OH: [6, 3], PA: [7, 3], NJ: [8, 3], CT: [9, 3],
    CA: [0, 4], UT: [1, 4], CO: [2, 4], NE: [3, 4], MO: [4, 4], KY: [5, 4], WV: [6, 4], VA: [7, 4], MD: [8, 4], AZ: [1, 5], NM: [2, 5], KS: [3, 5], AR: [4, 5], TN: [5, 5], NC: [6, 5], SC: [7, 5], OK: [3, 6], LA: [4, 6], MS: [5, 6], AL: [6, 6], GA: [7, 6], TX: [3, 7], FL: [8, 7] };
  function tiles(held, leaked, dropped) {
    return '<div class="tiles" role="img" aria-label="Ads off in ' + held.join(", ") + '">' + cur().t.geo.states.map(function (s) { var g = GRID[s]; return '<span class="' + ((dropped || []).indexOf(s) >= 0 ? "out" : (leaked || []).indexOf(s) >= 0 ? "leak" : held.indexOf(s) >= 0 ? "held" : "") + '" style="grid-column:' + (g[0] + 1) + ";grid-row:" + (g[1] + 1) + '">' + s + "</span>"; }).join("") + "</div>";
  }
  function mapkey(leak, out) { return '<div class="key" style="margin-top:14px"><span><i style="background:var(--a1)"></i>Ads off</span><span><i style="background:#cfdbe6"></i>Ads on</span>' + (leak ? '<span><i style="background:#be123c"></i>Leaked</span>' : "") + (out ? '<span><i style="background:#fff;border:1px dashed #94a3b8"></i>Left out</span>' : "") + "</div>"; }
  function left(x) { return x.status === "running" ? Math.max(0, x.weeks_left - (x.skip || 0)) : 0; }
  function state(x) { return x.status === "running" ? (left(x) ? "Week " + (x.weeks - left(x) + 1) + " of " + x.weeks : "Ready to read") : x.status === "ready" ? "Ready to read" : x.status === "accepted" ? "In use" : "Not used"; }
  function stateBadge(x) { var s = state(x); return badge(s, s === "In use" ? "good" : s === "Ready to read" ? "warn" : s === "Not used" ? "" : "accent"); }
  function openTest(T) { return T.exps.filter(function (x) { return x.status === "running" || x.status === "ready"; })[0]; }
  function vTests() {
    var T = cur(), id = S.sub, x = T.exps.filter(function (e) { return e.id === id; })[0], old = T.base.filter(function (e) { return e.id === id; })[0];
    if (id && id !== "new" && !x && !old) return missing("No test " + id + " at " + T.t.tenant.name, "budget/tests", "All tests");
    if (!id) { x = T.exps[T.exps.length - 1]; old = x ? null : T.base[0]; id = (x || old || { id: "" }).id; }
    var item = function (e, tag) { return '<a class="item" id="t-' + e.id + '" href="' + url("budget/tests/" + e.id) + '"' + (id === e.id ? ' aria-current="true"' : "") + ">" + tile(CHI[e.channel]) + '<span class="t"><b>' + LBL[e.channel] + '</b><span class="sub">' + e.id + "</span></span>" + tag + "</a>"; };
    var L = '<div class="card flush"><div class="rows">' + (T.exps.length + T.base.length ? T.exps.slice().reverse().map(function (e) { return item(e, stateBadge(e)); }).join("") + T.base.map(function (e) { return item(e, badge("In use", "good")); }).join("") : empty("flask-conical", "No tests yet.")) + "</div></div>";
    return bhead("tests", id === "new" ? "" : link("budget/tests/new", "Design test", openTest(T) ? "" : "go")) + '<div class="split ' + (S.sub ? "has" : "none") + '">' + L + '<article class="file"><a class="btn back" href="' + url("budget/tests") + '">' + ic("arrow-left") + "All tests</a>" + (id === "new" ? designer(T) : x ? testFile(T, x) : old ? '<section class="card hero"><div class="verdict">' + tile(CHI[old.channel]) + '<div class="t"><p class="mute">' + old.id + "</p><h1>" + pc(old.measured, 1) + ' of orders</h1><p class="mute">±' + num(100 * old.ci, 1) + " points, added by " + LBL[old.channel] + "</p></div></div></section>" + card(chip("flask-conical", "Test"), facts([["Method", esc(old.method)], ["When", esc(old.weeks)]])) : '<section class="card">' + empty("flask-conical", "Design a test to see one here.") + "</section>") + "</article></div>";
  }
  function read(T, x) {
    var g = T.t.geo, key = x.dropped.join();
    if (!x.r || x.r.key !== key) { x.r = P.readout(g, P.outcome(g, x.held, x.weeks, T.t.tenant.mix[x.channel], x.leaks), x.held, x.weeks, x.seed, x.leaks, x.dropped); x.r.key = key; }
    return x.r;
  }
  function testFile(T, x) {
    var closed = x.status === "accepted" || x.status === "discarded", no = denied("test.accept");
    var top = function (big, sub, right) { return '<section class="card hero"><div class="verdict">' + tile(CHI[x.channel]) + '<div class="t"><p class="mute">' + x.id + ", " + LBL[x.channel] + "</p><h1>" + big + '</h1><p class="mute">' + sub + "</p></div>" + (right || "") + "</div></section>"; }, where = "Ads off in " + (x.held.length - x.dropped.length) + " states for " + x.weeks + " weeks, " + pc(x.share) + " of orders";
    if (left(x)) return top(state(x), where, btn("Demo: skip to the end", "skip", x.id)) + '<div class="grid g2">' + card(chip("lock", "Result opens when the test ends"), '<div class="bar" style="margin:6px 0 16px"><i style="width:' + Math.round(100 * (x.weeks - left(x)) / x.weeks) + '%"></i></div>' + facts([["Smallest effect it can find", pc(x.detect, 1) + " of orders"], ["Chance to find the expected one", x.power > 0.99 ? "Over 99%" : pc(x.power)]])) + card(chip("map", "States"), tiles(x.held) + mapkey()) + "</div>";
    var r = read(T, x), sure = r.lift - r.ci > 0;
    S.draw.push(function () { drawRead(x, r); });
    return top(pc(r.lift, 1) + ' of orders <span style="font-size:18px;font-weight:500">±' + num(100 * r.ci, 1) + "</span>", where, stateBadge(x)) +
      card(chip("flask-conical", "Orders where ads were off") + '<span class="gap"></span>' + badge(num(r.want - r.got) + " of " + num(r.want) + " missing", "accent") + badge("By chance: " + (r.p < 0.01 ? "under 1%" : pc(r.p)), r.p < 0.1 ? "good" : "warn"), '<div id="read" data-own="1" style="min-height:240px"></div>') +
      '<div class="grid g2">' + card(chip("shield-check", "Checks"), '<ul class="checks">' + r.checks.map(function (c) { return "<li>" + '<span class="tick' + (c.ok ? "" : " no") + '">' + ic(c.ok ? "check" : "x") + "</span><span>" + esc(cap(c.text)) + "</span>" + (c.id === "leak" && !c.ok && !closed ? btn("Leave " + (r.leaked.length > 1 ? "them" : r.leaked[0]) + " out", "drop", x.id, "sm", no) : "") + "</li>"; }).join("") + (sure || closed ? "" : '<li><span class="tick no">' + ic("x") + "</span><span>The range includes zero</span></li>") + "</ul>" +
      (closed ? (x.note ? '<p class="well" style="margin-top:12px">' + esc(x.note) + "</p>" : "") : S.discarding === x.id ? '<form data-form="discard" data-arg="' + x.id + '" style="margin-top:14px"><label class="lab" for="xnote">Why not</label><input type="text" id="xnote" maxlength="500"><button class="btn go" style="margin-top:10px">Close test</button></form>' : '<div class="acts" style="margin-top:16px">' + btn("Use this result", "accept", x.id, "go", no || (r.ok ? "" : "A check failed")) + btn("Don't use it", "discard", x.id, "", no) + "</div>")) +
      card(chip("map", "States"), tiles(x.held, r.leaked, x.dropped) + mapkey(r.leaked.length, x.dropped.length)) + "</div>";
  }
  function drawRead(x, r) {
    var el = $("#read"), W = el.clientWidth; if (!W) return;
    var H = 240, n = r.series.length, max = 0, min = 1e9;
    r.series.forEach(function (p) { max = Math.max(max, p.got, p.want); min = Math.min(min, p.got, p.want); });
    var lo = Math.max(0, min - (max - min) * 0.3), X = function (i) { return 44 + (W - 122) * i / (n - 1); }, Y = function (v) { return 14 + (H - 48) * (1 - (v - lo) / (max * 1.03 - lo)); }, cut = X(11.5);
    var L = function (k, a) { return r.series.slice(a || 0).map(function (p, i) { return X(i + (a || 0)).toFixed(1) + "," + Y(p[k]).toFixed(1); }); }, ticks = "";
    [lo, (lo + max) / 2, max].forEach(function (v) { ticks += '<line x1="44" x2="' + (W - 78) + '" y1="' + Y(v) + '" y2="' + Y(v) + '" stroke="#e6eef5"/><text x="36" y="' + (Y(v) + 4) + '" text-anchor="end">' + num(v) + "</text>"; });
    var last = r.series[n - 1], ye = Y(last.want) + 4, ya = Y(last.got) + 4;
    if (Math.abs(ye - ya) < 15) { if (ya >= ye) ya = ye + 15; else ye = ya + 15; }
    el.innerHTML = '<svg class="g" width="' + W + '" height="' + H + '" role="img" aria-label="Weekly orders in the held-out states, expected and actual"><defs><linearGradient id="rd" x1="0" x2="0" y1="0" y2="1"><stop stop-color="#38bdf8" stop-opacity=".35"/><stop offset="1" stop-color="#38bdf8" stop-opacity="0"/></linearGradient></defs><rect x="' + cut + '" y="4" width="' + (W - 74 - cut) + '" height="' + (H - 34) + '" rx="12" fill="#eef7fd"/>' + ticks + '<polygon points="' + L("got").join(" ") + " " + X(n - 1) + "," + (H - 30) + " 44," + (H - 30) + '" fill="url(#rd)"/><polygon points="' + L("want", 12).concat(L("got", 12).reverse()).join(" ") + '" fill="#fb7185" opacity=".22"/><polyline points="' + L("want").join(" ") + '" fill="none" stroke="#7f97ad" stroke-width="2.5" stroke-dasharray="2 6" stroke-linecap="round"/><polyline points="' + L("got").join(" ") + '" fill="none" stroke="#0369a1" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/>' +
      r.series.map(function (p, i) { return '<circle cx="' + X(i) + '" cy="' + Y(p.got) + '" r="9" fill="transparent"><title>' + (i < 12 ? 12 - i + " weeks before" : "Week " + (i - 11)) + ": " + num(p.got) + " orders, " + num(p.want) + " expected</title></circle>"; }).join("") +
      '<text class="b" x="' + (cut + 10) + '" y="22">Ads off</text><text x="' + (W - 68) + '" y="' + ye + '">Expected</text><text class="b" x="' + (W - 68) + '" y="' + ya + '">Actual</text><text x="44" y="' + (H - 6) + '">12 weeks before</text><text x="' + (W - 78) + '" y="' + (H - 6) + '" text-anchor="end">Week ' + x.weeks + "</text></svg>";
  }
  function designer(T) {
    var n = T.nt, r = plan(T, true), ch = n.channel || PAID.slice().sort(function (a, b) { return r.worth[b] - r.worth[a]; })[0], exp = r.share[ch].mean, d = P.design(T.t.geo, n.share, n.weeks, exp, 4), open = openTest(T), bad = stale()[ch];
    var off = denied("test.start") || (open ? open.id + " is still open" : bad ? "Data stopped for " + LBL[ch] : d.ok ? "" : "The effect would be lost in the noise"), cost = d.missing * T.t.value - r.rows[PAID.indexOf(ch)].now * d.share * n.weeks;
    n.channel = ch; S.design = { d: d, ch: ch };
    S.draw.push(function () { drawPower(d, exp, n.weeks); });
    return '<div class="grid g2">' + card(chip("flask-conical", "New test"), '<div class="field"><span class="lab">Switch off</span>' + seg("Channel", "tch", PAID.map(function (c) { return [c, SHORT[c]]; }), ch) + '</div><div class="field"><span class="lab">Weeks</span>' + seg("Weeks", "tw", P.LENGTHS.map(function (w) { return [w, String(w)]; }), n.weeks) + '</div><div class="field"><span class="lab">Share of orders in those states</span>' + seg("Share of orders", "ts", [[0.1, "10%"], [0.2, "20%"], [0.3, "30%"], [0.4, "40%"], [0.5, "50%"]], n.share) + "</div>" +
      facts([["Expected effect", pc(exp, 1) + " of orders"], ["Smallest it can find", pc(d.detect, 1)], ["Chance to find it", badge(d.power > 0.99 ? "Over 99%" : pc(d.power), d.ok ? "good" : "bad")], [cost >= 0 ? "Profit given up" : "Saved while off", usd(Math.round(Math.abs(cost) / 100) * 100)]]) + '<div class="acts" style="margin-top:18px">' + btn("Start test", "start", "", "go", off) + (off ? '<span class="mute">' + esc(off) + "</span>" : "") + "</div>") + card(chip("map", "Ads off in " + d.held.length + " states"), tiles(d.held) + mapkey()) + "</div>" + card(chip("target", "Smallest effect by length"), '<div id="power" data-own="1" style="min-height:190px"></div>');
  }
  function drawPower(d, exp, weeks) {
    var el = $("#power"), W = el.clientWidth; if (!W) return;
    var H = 190, max = Math.max(exp, d.curve[0].detect) * 1.15, X = function (w) { return 48 + (W - 76) * (w - 2) / 6; }, Y = function (v) { return 10 + (H - 42) * (1 - v / max); }, pts = d.curve.map(function (c) { return X(c.weeks) + "," + Y(c.detect); }).join(" ");
    el.innerHTML = '<svg class="g" width="' + W + '" height="' + H + '" role="img" aria-label="Smallest effect the test can find, by weeks"><defs><linearGradient id="po" x1="0" x2="0" y1="0" y2="1"><stop stop-color="#38bdf8" stop-opacity=".35"/><stop offset="1" stop-color="#38bdf8" stop-opacity="0"/></linearGradient></defs><line x1="48" x2="' + (W - 16) + '" y1="' + Y(0) + '" y2="' + Y(0) + '" stroke="#dfe8f0"/><polygon points="' + pts + " " + X(8) + "," + Y(0) + " " + X(2) + "," + Y(0) + '" fill="url(#po)"/><line x1="48" x2="' + (W - 16) + '" y1="' + Y(exp) + '" y2="' + Y(exp) + '" stroke="#047857" stroke-dasharray="2 6" stroke-linecap="round" stroke-width="2.5"/><text class="b" x="' + (W - 16) + '" text-anchor="end" y="' + (Y(exp) - 8 < 12 ? Y(exp) + 18 : Y(exp) - 8) + '" style="fill:#047857;paint-order:stroke;stroke:#fff;stroke-width:4px">Expected effect ' + pc(exp, 1) + '</text><polyline fill="none" stroke="#0369a1" stroke-width="3" stroke-linejoin="round" points="' + pts + '"/>' +
      d.curve.map(function (c) { var on = c.weeks === weeks; return '<circle cx="' + X(c.weeks) + '" cy="' + Y(c.detect) + '" r="' + (on ? 9 : 5) + '" fill="' + (on ? "#0369a1" : "#fff") + '" stroke="' + (on ? "#fff" : "#0369a1") + '" stroke-width="' + (on ? 3 : 2.5) + '"><title>' + c.weeks + " weeks: " + pc(c.detect, 1) + '</title></circle><text x="' + X(c.weeks) + '" y="' + (H - 6) + '" text-anchor="middle" class="' + (on ? "b" : "") + '">' + c.weeks + (c.weeks === 2 ? " weeks" : "") + "</text>"; }).join("") + '<text x="38" y="' + (Y(d.curve[0].detect) + 4) + '" text-anchor="end">' + pc(d.curve[0].detect) + "</text></svg>";
  }

  /* ------------------------------------------------------------ settings */
  var SUB = [["connections", "Connections"], ["signals", "Signals"], ["people", "People"], ["audit", "Audit log"], ["store", "Add a store"]];
  function vSettings() {
    var sub = SUB.some(function (x) { return x[0] === S.id; }) ? S.id : "connections";
    return '<div class="head"><h1>Settings</h1><span class="gap"></span><nav class="seg" aria-label="Settings">' + SUB.map(function (x) { return '<a href="' + url("settings/" + x[0]) + '"' + (x[0] === sub ? ' aria-current="page"' : "") + ">" + x[1] + "</a>"; }).join("") + "</nav></div>" + { connections: sConn, signals: sSignals, people: sPeople, audit: sAudit, store: sStore }[sub]();
  }
  function table(label, head, rows, min) { return '<div class="scroll" tabindex="0" role="region" aria-label="' + label + '"><table style="min-width:' + min + 'px"><thead><tr>' + head + "</tr></thead><tbody>" + rows + "</tbody></table></div>"; }
  var KI = { shopify: "store", pixel: "mouse-pointer-click", meta: "megaphone", google_ads: "search", reddit_ads: "message-circle", klaviyo: "mail", impact: "handshake", survey: "message-square-text" };
  function sConn() {
    var T = cur(), A = T.t.admin, J = syncs().filter(function (j) { return j.kind === "sync"; }), kinds = D.service.connector_kinds;
    return A.stores.map(function (s) {
      var rows = A.connectors.filter(function (c) { return c.store === s.id; }).map(function (c) {
        var j = J.filter(function (x) { return x.store === s.id && x.what === c.kind; })[0], dead = j && j.status === "dead" && !T.fixed[j.id];
        return '<div class="well">' + tile(KI[c.kind] || "plug") + '<div class="t"><b>' + esc(kinds[c.kind].label) + '</b><span class="sub">' + esc(kinds[c.kind].signals.join(", ")) + "</span>" + (dead ? badge("Stopped after " + plural(j.attempts, "try").replace("trys", "tries") + ". " + esc(j.error.replace(/^\w+: /, "")), "bad") : badge(j && T.fixed[j.id] ? "Synced just now" : "Synced " + esc(c.last_sync || "never"), "good")) + "</div>" + (dead ? btn("Retry", "retry", j.id, "sm go", denied("job.retry")) : "") + "</div>";
      }).join("");
      return card(chip("store", esc(s.name)) + '<span class="mute">' + esc(s.domain) + ", " + s.currency + '</span><span class="gap"></span>' + badge(cap(s.status), s.status === "live" ? "good" : "warn"), '<div class="conn">' + rows + "</div>");
    }).join("");
  }
  function sSignals() {
    var M = cur().t.signals;
    return D.tiers.map(function (t) {
      return '<section class="card flush"><div class="card-head">' + chip("shield-check", t.name) + '<span class="mute">' + esc(t.about) + "</span></div>" + table(t.name, '<th style="width:32%">Signal</th><th>Weak spot</th><th style="width:18%">Orders with it</th><th class="r" style="width:10%">Right</th>', D.catalog.filter(function (s) { return s.tier === t.id; }).map(function (s) { var m = M[s.id] || {}; return "<tr><td><b>" + esc(s.name) + "</b></td><td>" + esc(s.fails) + "</td><td>" + (m.coverage != null ? '<div class="acts" style="flex-wrap:nowrap"><div class="bar" style="flex:1"><i style="width:' + m.coverage + '%"></i></div><span style="width:36px" class="r">' + num(m.coverage) + "%</span></div>" : "") + '</td><td class="r">' + (m.precision != null ? badge(m.precision + "%", m.precision < 50 ? "bad" : m.precision >= 80 ? "good" : "warn") : "") + "</td></tr>"; }).join(""), 720) + "</section>";
    }).join("");
  }
  function sPeople() {
    var roles = ["owner", "analyst", "viewer", "operator"], W = { read: "Read", "proposal.approve": "Approve rule changes", "proposal.reject": "Reject rule changes", "config.revert": "Restore rules", "connector.manage": "Manage connections", "store.onboard": "Add stores", "member.manage": "Manage people", "job.retry": "Retry syncs", "learn.run": "Ask for proposals", "case.open": "Open cases", "case.rule": "Rule on cases", "payout.close": "Close payouts", "plan.approve": "Approve budget", "test.start": "Start geo tests", "test.accept": "Use test results" };
    return '<section class="card flush"><div class="card-head">' + chip("users", "People") + '</div><ul class="list">' + cur().t.admin.members.map(function (m) { return '<li><span class="avatar">' + first(m.name) + '</span><div class="t"><b>' + esc(m.name) + '</b><span class="sub">' + esc(m.title) + "</span></div>" + badge(cap(m.role), "accent") + "</li>"; }).join("") + '</ul></section><section class="card flush"><div class="card-head">' + chip("lock-keyhole", "Roles") + "</div>" + table("Roles", "<th>May</th>" + roles.map(function (r) { return "<th>" + cap(r) + "</th>"; }).join(""), Object.keys(D.permissions).map(function (a) { return "<tr><td><b>" + (W[a] || a) + "</b></td>" + roles.map(function (r) { var y = D.permissions[a].indexOf(r) >= 0; return '<td><span class="tick' + (y ? "" : " off") + '">' + ic(y ? "check" : "x") + '<span class="vh">' + (y ? "Yes" : "No") + "</span></span></td>"; }).join("") + "</tr>"; }).join(""), 560) + "</section>";
  }
  function sAudit() {
    var T = cur(), jobs = {}, stores = {};
    syncs().forEach(function (j) { jobs["job:" + j.id] = j; }); T.t.admin.stores.forEach(function (s) { stores["store:" + s.id] = 1; });
    var rows = T.audit.concat(D.service.audit.filter(function (a) { var x = a.target || ""; return x === S.tid || x.indexOf(S.tid + ":") === 0 || stores[x] || jobs[x]; }));
    var note = function (a) { var d = a.detail || {}; return d.reasons ? String(d.reasons[0]).replace(/^policy: /, "") : d.note || d.reason || d.why || d.error || (d.version ? "rules v" + d.version : ""); };
    return '<section class="card flush"><div class="card-head">' + chip("history", "Audit log") + '<span class="gap"></span>' + (D.service.chain.ok ? badge("Hash chain intact", "good", "shield-check") : badge("Hash chain broken", "bad", "triangle-alert")) + "</div>" + table("Audit log", "<th>What</th><th>Who</th><th>Detail</th><th>When</th>", rows.slice(0, 60).map(function (a) { return "<tr><td>" + badge(esc(cap(a.action.replace(/[._]/g, " "))), /blocked|denied|dead/.test(a.action) ? "bad" : "accent") + '<span class="sub" style="margin-top:4px">' + esc((a.target || "").replace(S.tid + ":", "")) + '</span></td><td class="nw">' + esc(who(a.actor)) + '</td><td class="wrap">' + esc(note(a)) + '</td><td class="nw mute">' + esc(a.at) + "</td></tr>"; }).join(""), 720) + "</section>";
  }
  var OB = D.service.onboarding_steps;
  function sStore() {
    var w = cur().ob, next = OB.filter(function (s) { return w.done.indexOf(s.id) < 0; })[0], no = denied("store.onboard");
    var side = '<ol class="steps">' + OB.map(function (s, i) { var d = w.done.indexOf(s.id) >= 0, now = next && s.id === next.id; return '<li class="' + (d || now ? "won" : "off") + '"' + (now ? ' aria-current="step"' : "") + '><span class="n small">' + (d ? ic("check") : i + 1) + "</span><b>" + esc(s.title) + (d ? '<span class="vh"> done</span>' : "") + "</b></li>"; }).join("") + "</ol>";
    var inp = function (id, l, v) { return '<div class="field"><label class="lab" for="' + id + '">' + l + '</label><input type="text" id="' + id + '" value="' + esc(v) + '"></div>'; }, box = function (id, l, on) { return '<label class="check"><input type="checkbox" id="' + id + '"' + (on ? " checked" : "") + ">" + l + "</label>"; }, sel = function (id, l, o) { return '<div class="field"><label class="lab" for="' + id + '">' + l + '</label><select id="' + id + '">' + o.map(function (x) { return '<option value="' + x + '">' + (x || "Choose") + "</option>"; }).join("") + "</select></div>"; };
    var F = next && { store: inp("f_name", "Store name", cur().t.tenant.name.split(" ")[0] + " Canada") + inp("f_domain", "Domain", "example.ca") + sel("f_cur", "Currency", ["CAD", "USD", "EUR", "GBP", "AUD"]), shopify: inp("f_shop", "Shop", "my-store.myshopify.com") + box("s1", "read_orders", 1) + box("s2", "read_discounts") + box("s3", "read_customers", 1), pixel: '<p>Add this to theme.liquid.</p><p class="code">&lt;script async src="https://ingest.example/a.js"&gt;&lt;/script&gt;</p>',
      ad_platforms: box("p_meta", "Meta", 1) + box("p_google", "Google Ads", 1) + box("p_reddit", "Reddit Ads"), klaviyo: box("k_skip", "Skip for now"), survey: sel("f_prov", "Survey", ["", "Fairing", "KnoCommerce"]), codes: '<div class="field"><label class="lab" for="f_codes">Code, owner, affiliate or creator</label><textarea id="f_codes" rows="4">MAYA20, Maya Lin, creator\nSKINLAB10, SkinLab Reviews, affiliate</textarea></div>', backfill: "<p>Loads the last 90 days from every connection.</p>", first_report: "<p>Every backfill is done.</p>" }[next.id];
    return '<div class="onb">' + (next ? '<form class="card" data-form="ob" data-arg="' + next.id + '"><h2 style="margin-bottom:16px">' + esc(next.title) + "</h2>" + F + (w.err ? '<p class="note err" role="alert" style="margin-top:14px">' + ic("triangle-alert") + esc(w.err) + "</p>" : "") + '<div class="acts" style="margin-top:18px"><button class="btn go"' + (no ? ' disabled title="' + esc(no) + '"' : "") + ">" + (next.id === "first_report" ? "Go live" : "Check and continue") + "</button>" + (no ? '<span class="mute">' + esc(no) + "</span>" : "") + "</div></form>" : '<section class="card hero"><h2>The store is live</h2><p class="mute">First report ready</p></section>') + card(chip("list-checks", w.done.length + " of " + OB.length), side) + "</div>";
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
    if (undo) el.querySelector("button").onclick = function () { el.className = "toast"; undo(); render(); };
    el.className = "toast on"; clearTimeout(toast.h); toast.h = setTimeout(function () { el.className = "toast"; }, undo ? 9000 : 4500);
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
      var T = cur(), u = snapshot(), n = 0;
      waiting(T).forEach(function (p) { if (approve(p)) n++; });      // each is checked on top of the ones before it
      toast(plural(n, "change") + " approved, one at a time.", u);
    },
    reject: function (a) { S.rejecting = a; S.focus = "rnote"; }, noreject: function () { S.rejecting = null; },
    restore: function (a) { if (!can("config.revert")) return; var T = cur(), u = snapshot(), h = T.history.filter(function (x) { return x.version === +a; })[0]; newVersion(reinstate(T, copy(h.cfg)), "Restore v" + a); log("config.revert", S.tid, { version: T.cfg.version }); toast("v" + a + " is live again as v" + T.cfg.version + ".", u); },
    withdraw: function (a) { withdraw(a); toast(a + " is open again."); },
    stopen: function () {
      if (!can("case.open")) return;
      var T = cur(), st = T.st, p = T.t.tenant.partners.filter(function (x) { return x.code === st.partner; })[0], n = 0;
      st.rows.forEach(function (r) { if (r.status === "contested" && !T.cases.some(function (c) { return c.order === r.order && c.partner === p.code; })) { addCase(r.order, p.channel, p.code, p.owner, "From a partner statement."); n++; } });
      S.f.stage = "open"; toast(plural(n, "case") + " opened."); go("cases");
    },
    stcsv: function () { var st = cur().st; save("statement-" + st.partner + ".csv", P.toCsv(["order", "result", "why", "usd"], st.rows.map(function (r) { return [r.order, r.status, r.why, r.usd]; }))); },
    close: function (m) {
      var T = cur(), p = S.pay; if (!can("payout.close") || p.month !== m || blocked(m)) return;
      T.closed.push(p); log("payout.close", S.tid + ":" + m, { note: money(p.pay) + ", rules v" + p.version });
      toast(mname(m, true) + " closed and sealed.", function () { unclose(T, m); });
    },
    unclose: function (m) { if (can("payout.close") && unclose(cur(), m)) toast(mname(m, true) + " is open again."); },
    paycsv: function (c) { var p = S.pay, s = p.statements.filter(function (x) { return x.code === c; })[0]; save("payout-" + p.month + "-" + c + ".csv", P.toCsv.apply(null, P.payoutRows(p.month, s))); },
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
  /* Only the newest closed month: later statements build on the older ones. */
  function unclose(T, m) { var p = T.closed[T.closed.length - 1]; if (!p || p.month !== m) return false; T.closed.pop(); log("payout.reopen", S.tid + ":" + m); return true; }
  function prop(id) { return cur().t.proposals.filter(function (p) { return p.id === id; })[0]; }
  function exp(id) { return cur().exps.filter(function (x) { return x.id === id; })[0]; }
  function addCase(order, ch, partner, by, note) {
    var T = cur(), n = 100; T.cases.forEach(function (c) { n = Math.max(n, +c.id.slice(2)); });
    var c = { id: "C-" + (n + 1), order: order, store: T.t.orders[orderOf(order)].store, ch: ch, partner: partner, by: by, note: note, opened: D.today, status: "open" };
    T.cases.push(c); log("case.open", S.tid + ":" + c.id); return c;
  }
  function reopen(c) { c.status = "open"; ["outcome", "reason", "ruled_by", "precedent", "moved", "version"].forEach(function (k) { delete c[k]; }); }
  /* Old rules come back without rulings withdrawn since, and a case whose ruling they lack is undecided again. */
  function reinstate(T, cfg) {
    var ruled = {}, kept = {};
    T.cases.forEach(function (c) { if (c.status === "ruled") ruled[c.id] = c; });
    Object.keys(cfg.rulings).forEach(function (o) { var id = cfg.rulings[o]["case"]; if (ruled[id]) kept[id] = 1; else delete cfg.rulings[o]; });
    cfg.precedents = cfg.precedents.filter(function (p) { if (ruled[p.id]) kept[p.id] = 1; return ruled[p.id]; });
    Object.keys(ruled).forEach(function (id) { if (!kept[id] && ruled[id].outcome !== "keep") reopen(ruled[id]); });
    return cfg;
  }
  function withdraw(id) {
    var T = cur(), c = T.cases.filter(function (x) { return x.id === id; })[0], cfg = copy(T.cfg), n = cfg.precedents.length + Object.keys(cfg.rulings).length;
    if (!can("case.rule") || c.status === "open") return;
    cfg.precedents = cfg.precedents.filter(function (p) { return p.id !== id; });
    Object.keys(cfg.rulings).forEach(function (o) { if (cfg.rulings[o]["case"] === id) delete cfg.rulings[o]; });
    if (cfg.precedents.length + Object.keys(cfg.rulings).length !== n) newVersion(cfg, id + " withdrawn");
    reopen(c);
    S.f.stage = "open"; log("case.withdraw", S.tid + ":" + id);
  }
  var FORM = {
    dispute: function (id) {
      var v = $("#dwho").value, T = cur(), p = v.charAt(0) === "p" ? T.t.tenant.partners.filter(function (x) { return x.code === v.slice(2); })[0] : null;
      var c = addCase(id, p ? p.channel : v.slice(2), p ? p.code : null, p ? p.owner : D.users[S.user].name, $("#dnote").value.trim());
      S.disputing = null; S.f.stage = "open"; toast(c.id + " opened."); go("cases/" + c.id);
    },
    rule: function (id) {
      var T = cur(), c = T.cases.filter(function (x) { return x.id === id; })[0], v = document.querySelector("input[name=ruling]:checked"), why = $("#reason").value.trim();
      if (!can("case.rule") || !v) return;
      if (!why) { S.focus = "reason"; return toast("Give a reason. The claimant will read it."); }
      var kind = v.value.charAt(0) === "p" ? "precedent" : v.value, cfg = copy(T.cfg), u = snapshot();
      if (kind === "order") { if (!P.canRule(T.t.orders[orderOf(c.order)], T.cfg, c.ch, c.partner).ok) return; cfg.rulings[c.order] = { ch: c.ch, "case": id, partner: c.partner }; newVersion(cfg, id + ": one order"); }
      if (kind === "precedent") {
        var p = bestFor(c).rows[+v.value.slice(1)]; if (!p.replay.ok) return;
        c.precedent = { id: id, over: p.over, ev: p.ev, credit: p.credit }; c.moved = p.replay.moved.length;
        cfg.precedents = cfg.precedents.concat([c.precedent]); newVersion(cfg, id + ": " + names(E.describe(p)));
      }
      c.status = "ruled"; c.version = T.cfg.version; c.outcome = kind; c.reason = why; c.ruled_by = S.user; S.reason = ""; S.pick = null; S.f.stage = "ruled";
      log("case." + kind, S.tid + ":" + id, { reason: why });
      toast(kind === "precedent" ? "Precedent set. " + plural(c.moved, "order") + " moved." : kind === "order" ? c.order + " now goes to " + (c.partner ? name(c) : LBL[c.ch]) + "." : id + " closed.", function () { u(); S.f.stage = "open"; go("cases/" + id); });
      go("cases/" + id);
    },
    statement: function () {
      var T = cur(), code = $("#partner").value; S.err = "";
      try { T.st = P.statement(T.t, T.cfg, code, $("#lines").value, P.paidOrders(T.closed, code)); } catch (e) { T.st = null; S.err = e.message.charAt(0).toUpperCase() + e.message.slice(1) + "."; }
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
  var VIEW = { ledger: vLedger, orders: vOrders, cases: vCases, payouts: vPayouts, rules: vRules, budget: vBudget, settings: vSettings };
  var OLD = { truth: "ledger", identity: "orders", signals: "settings/signals", learning: "rules", admin: "settings" };
  function missing(text, to, label) { return '<section class="card"><div class="empty">' + tile("search") + '<h1 style="font-size:20px;color:var(--ink)">' + esc(text) + "</h1>" + link(to, label) + "</div></section>"; }
  function go(to) { var h = url(to); if (location.hash === h) route(); else location.hash = h; }
  function route() {
    var parts = decode(location.hash.slice(1)).split("/").filter(Boolean), tid = "fernhollow";
    if (D.tenants[parts[0]]) tid = parts.shift();
    if (parts[0] && Object.prototype.hasOwnProperty.call(OLD, parts[0])) { history.replaceState(null, "", "#" + (tid === "fernhollow" ? "" : tid + "/") + OLD[parts[0]]); return route(); }
    if (tid !== S.tid) { S.tid = tid; owner(); $("#toast").className = "toast"; }
    var view = Object.prototype.hasOwnProperty.call(VIEW, parts[0]) ? parts[0] : "ledger", key = [tid].concat(parts).join("/");
    S.view = view; S.id = view === parts[0] ? parts[1] || "" : ""; S.sub = parts[2] || "";
    if (key !== S.key) { S.thr = null; S.disputing = null; S.rejecting = null; S.discarding = null; S.reason = ""; S.err = ""; }
    var moved = S.key !== undefined && key !== S.key, page = S.page !== tid + view; S.key = key; S.page = tid + view;
    render();
    if (moved && (page || innerWidth <= 760)) { scrollTo(0, 0); if (page) $("#main").focus({ preventScroll: true }); }
  }
  function decode(h) { try { return decodeURIComponent(h); } catch (e) { return ""; } }
  function owner() { var us = people(); if (us.indexOf(S.user) < 0 || role() !== "operator") S.user = us.filter(function (u) { return D.users[u].memberships[S.tid] === "owner"; })[0]; }
  /* Draws by changing only what differs. The control being dragged or typed in stays the same element,
     and text typed into a form survives a redraw. */
  function morph(el, html) { var t = document.createElement("template"); t.innerHTML = html; sync(el, t.content); }
  function same(a, b) { return a.nodeType === b.nodeType && a.nodeName === b.nodeName && (a.id || "") === (b.id || "") && (a.nodeName !== "FORM" || a.dataset.arg === b.dataset.arg && a.dataset.form === b.dataset.form); }
  function sync(el, to) {
    var x = el.firstChild, y = to.firstChild, nx, ny;
    while (y) {
      ny = y.nextSibling;
      if (!x) el.appendChild(y);
      else if (!same(x, y)) { nx = x.nextSibling; el.replaceChild(y, x); x = nx; }
      else {
        if (x.nodeType === 1) { attrs(x, y); if (!x.dataset.own) sync(x, y); settle(x, y); }
        else if (x.data !== y.data) x.data = y.data;
        x = x.nextSibling;
      }
      y = ny;
    }
    while (x) { nx = x.nextSibling; el.removeChild(x); x = nx; }
  }
  function attrs(x, y) {
    var i, a;
    x.fresh = x.getAttribute("value") !== y.getAttribute("value") || x.hasAttribute("checked") !== y.hasAttribute("checked");
    for (i = x.attributes.length - 1; i >= 0; i--) { a = x.attributes[i].name; if (!y.hasAttribute(a)) x.removeAttribute(a); }
    for (i = 0; i < y.attributes.length; i++) { a = y.attributes[i]; if (x.getAttribute(a.name) !== a.value) x.setAttribute(a.name, a.value); }
  }
  function settle(x, y) {
    var held = x.dataset.inp || x.dataset.chg || x.fresh;      // the page owns this value, or it has just changed
    if (!held) return;
    if (x.nodeName === "INPUT" && /checkbox|radio/.test(x.type)) x.checked = y.hasAttribute("checked");
    else if (x.nodeName === "INPUT") { if (x.value !== y.value) x.value = y.value; }
    else if (x.nodeName === "TEXTAREA" && x.value !== y.value) x.value = y.value;
    else if (x.nodeName === "SELECT") { var v = y.value; if (x.value !== v) x.value = v; }
  }
  function render() {
    S.draw = []; cover();
    var key = S.view + S.tid + S.id, html = VIEW[S.view]();
    var typing = document.activeElement && document.activeElement.dataset && document.activeElement.dataset.inp;
    if (S.shown !== key && !typing) $("#main").innerHTML = "";      // typing in a list's search keeps its place
    var rows = $(".rows"), topAt = S.rowsAt && S.rowsAt.k === S.view + S.tid ? S.rowsAt.y : 0;
    morph($("#main"), html); S.shown = key;
    S.draw.forEach(function (f) { f(); });
    document.querySelectorAll(".main .seg [aria-current]").forEach(function (a) { var b = a.parentNode; if (a.offsetLeft + a.offsetWidth > b.scrollLeft + b.clientWidth) b.scrollLeft = a.offsetLeft; });
    if (!rows && $(".rows")) $(".rows").scrollTop = topAt;
    var el = S.focus && document.getElementById(S.focus); if (el) el.focus();
    S.focus = null;
  }
  document.addEventListener("scroll", function (e) { if (e.target.classList && e.target.classList.contains("rows")) S.rowsAt = { k: S.view + S.tid, y: e.target.scrollTop }; }, true);
  addEventListener("hashchange", route);
  var wide = innerWidth, wait;
  addEventListener("resize", function () { if (innerWidth !== wide) { wide = innerWidth; clearTimeout(wait); wait = setTimeout(render, 120); } });
  document.addEventListener("click", function (e) { var b = e.target.closest("[data-act]"); if (b && !b.disabled) { if (b.nodeName.toLowerCase() === "a") e.preventDefault(); ACT[b.dataset.act](b.dataset.arg); render(); } });
  document.addEventListener("submit", function (e) { var f = e.target; e.preventDefault(); if (FORM[f.dataset.form]) { FORM[f.dataset.form](f.dataset.arg); render(); } });
  document.addEventListener("change", function (e) {
    if (e.target.id === "tenant") { S.tid = e.target.value; owner(); $("#toast").className = "toast"; return go(S.view); }
    if (e.target.id === "user") { S.user = e.target.value; return render(); }
    var f = CHG[e.target.dataset.chg]; if (f) { f(e.target); render(); }
  });
  document.addEventListener("input", function (e) { var f = INP[e.target.dataset.inp]; if (f && f(e.target) !== false) render(); });
  route();
})();
