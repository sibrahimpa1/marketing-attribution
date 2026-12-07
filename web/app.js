/* Arbiter demo. Evidence, signals and admin state come from Python; every approval re-runs
   web/engine.js (held identical to resolve.py and score.py by a parity test) over all orders,
   so credit, accuracy and the backtest move live. */
(function () {
  "use strict";
  var D = window.ARBITER, E = window.ArbiterEngine;
  E.init(D);
  var $ = function (s) { return document.querySelector(s); };
  var esc = function (s) { return String(s == null ? "" : s).replace(/[&<>"]/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]; }); };
  var fmt = function (n, d) { return Number(n).toLocaleString("en-US", { maximumFractionDigits: d || 0, minimumFractionDigits: d || 0 }); };
  var CH = D.channels, LBL = D.labels;
  var COLOR = { meta: "#7fa6f2", google: "#e9c46a", reddit: "#f0895a", affiliate: "#c3a6ec", creator: "#ef82b4", email: "#5fc9c9", organic: "#9c947f", wom: "#86d4ad" };
  var RULE_INFO = {
    code: ["Partner code", "A unique code proves the partner. Leaked codes prove nothing."],
    survey: ["Buyer's answer", "Beats any click. 'Google search' is settled by click evidence."],
    claim: ["Platform claim", "Checked against orders, never evidence."],
    click: ["Last linked click", "Click id or UTM on a touch linked above the identity threshold."],
    view: ["View-through", "Counts at the tenant's view weight."],
    baseline: ["Baseline", "Organic and direct, or the learned split."]
  };
  var START = new Date(D.start + "T00:00:00Z");
  function day(t) { var d = new Date(START.getTime() + t * 86400000); return d.toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" }); }
  function ago(a) { return a < 1 ? (Math.round(a * 24 * 10) / 10) + " h" : (Math.round(a * 10) / 10) + " d"; }
  function toast(t) { var el = $("#toast"); el.textContent = t; el.classList.add("show"); clearTimeout(toast.h); toast.h = setTimeout(function () { el.classList.remove("show"); }, 3400); }
  function sw(c) { return '<span class="dot" style="background:' + COLOR[c] + '"></span>'; }
  function cfgKeys(c) { var o = {}; Object.keys(D.default_config).forEach(function (k) { o[k] = JSON.parse(JSON.stringify(c[k])); }); return o; }

  /* ------------------------------------------------------------ state */
  var S = { tid: "fernhollow", user: "dana", view: "truth", order: {}, gorder: {}, thr: null, filter: { q: "", rule: "", ch: "" }, reject: null, T: {}, ob: {} };
  Object.keys(D.tenants).forEach(function (tid) {
    var t = D.tenants[tid], cfgs = t.admin.configs.slice().sort(function (a, b) { return a.version - b.version; });
    var status = {};
    t.admin.proposals.forEach(function (p) { status[p.id] = { status: p.status, by: p.decided_by, note: p.note, version: p.version }; });
    var T = S.T[tid] = { t: t, cfg: cfgKeys(cfgs[cfgs.length - 1]), history: cfgs.map(function (c) { return { version: c.version, by: c.by, why: c.why, cfg: cfgKeys(c) }; }),
      status: status, audit: [], jobs: {} };
    T.v1 = E.truth(t.orders, E.run(t.orders, D.default_config));
    T.v1bt = E.backtest(t.orders, D.default_config, t.tests);
    recompute(tid);
  });
  function recompute(tid) {
    var T = S.T[tid], O = T.t.orders;
    T.res = E.run(O, T.cfg); T.truth = E.truth(O, T.res); T.bt = E.backtest(O, T.cfg, T.t.tests); T.tot = E.totals(T.res);
    T.evals = {};
  }
  function cur() { return S.T[S.tid]; }
  function role(uid, tid) { var m = D.users[uid || S.user].memberships; return m[tid || S.tid] || m["*"]; }
  function can(action) { return (D.permissions[action] || []).indexOf(role()) >= 0; }
  function usersFor(tid) { return Object.keys(D.users).filter(function (u) { var m = D.users[u].memberships; return m[tid] || m["*"]; }); }
  function evalP(p) { var T = cur(); if (!T.evals[p.id]) T.evals[p.id] = E.evaluate(T.t, T.cfg, p); return T.evals[p.id]; }
  function pending() { var T = cur(); return T.t.proposals.filter(function (p) { return !T.status[p.id] || T.status[p.id].status === "pending"; }); }
  function stamp() { return "2026-12-07 " + new Date().toTimeString().slice(0, 5); }
  function audit(action, target, detail) { cur().audit.unshift({ at: stamp(), actor: S.user, role: role(), action: action, target: target, detail: detail || {}, local: true }); }

  /* ------------------------------------------------------------ chrome */
  function chrome() {
    var T = cur(), t = T.t;
    $("#tenantSel").innerHTML = Object.keys(D.tenants).map(function (tid) { return '<option value="' + tid + '"' + (tid === S.tid ? " selected" : "") + ">" + esc(D.tenants[tid].tenant.name) + "</option>"; }).join("");
    $("#stores").innerHTML = t.admin.stores.map(function (s) { return "<span><b>" + esc(s.name) + '</b><em class="status ' + s.status + '">' + s.status + "</em></span>"; }).join("");
    $("#userSel").innerHTML = usersFor(S.tid).map(function (u) { return '<option value="' + u + '"' + (u === S.user ? " selected" : "") + ">" + esc(D.users[u].name) + " · " + role(u) + "</option>"; }).join("");
    var r = role();
    $("#roleNote").textContent = D.users[S.user].title + ". " + (r === "viewer" ? "Can read, can't approve." : r === "operator" ? "Support access across tenants; can't approve changes." : r === "analyst" ? "Can approve and reject proposals." : "Owns this tenant: approves, reverts, manages connectors and members.");
    document.querySelectorAll("#nav a").forEach(function (a) { a.classList.toggle("on", a.dataset.v === S.view); });
    $("#pendingCount").textContent = pending().length || "";
    var lc = t.last_click, d = T.truth.accuracy - T.v1.accuracy;
    $("#score").innerHTML =
      cell("main", "Arbiter · orders credited right", fmt(T.truth.accuracy, 1) + "%", d ? '<span class="delta ' + (d > 0 ? "up" : "down") + '">' + (d > 0 ? "+" : "") + fmt(d, 1) + " since v1</span>" : "") +
      cell("", "Channel accuracy", fmt(100 - T.truth.misallocated, 1) + "%", "") +
      cell("bad", "Last click", fmt(lc.accuracy, 1) + "%", "") +
      cell("bad", "Platforms claim", fmt(t.claims.total / t.orders.length, 2) + "×", "<i>of real orders</i>") +
      cell("", "Backtest agreement", fmt(T.bt.agreement, 1) + "%", "<i>" + T.bt.n + " held out</i>") +
      '<div class="cell cfg"><small>Config</small><b class="num">v' + T.cfg.version + '</b><span class="demo-only" style="margin-top:4px">accuracy uses planted truth</span></div>';
    function cell(cls, label, val, extra) { return '<div class="cell ' + cls + '"><small>' + label + '</small><b>' + val + (extra || "") + "</b></div>"; }
  }

  /* ------------------------------------------------------------ 01 truth vs claims */
  function vTruth() {
    var T = cur(), t = T.t, N = t.orders.length, rc = t.claims;
    var lcTot = t.last_click.totals, claimBy = {};
    rc.rows.forEach(function (r) { claimBy[r.channel] = (claimBy[r.channel] || 0) + r.claimed; });
    var real = {}; CH.forEach(function (c) { real[c] = 0; }); t.orders.forEach(function (o) { real[o.truth]++; });
    var geo = {}; T.bt.geo.forEach(function (g) { geo[g.channel] = g; });
    var max = 0; CH.forEach(function (c) { max = Math.max(max, claimBy[c] || 0, T.tot[c], lcTot[c], real[c]); });
    var X = function (v) { return (100 * v / max).toFixed(2) + "%"; };
    var rows = CH.map(function (c) {
      var mm = t.mmm.channels[c], cl = claimBy[c] || 0, ov = cl && T.tot[c] ? cl / T.tot[c] : null;
      return '<div class="chrow"><div class="lab">' + "<b>" + sw(c) + " " + LBL[c] + "</b><span>" + (cl ? fmt(cl) + " claimed" : "no platform reports it") + '</span></div><div class="bars">' +
        (cl ? '<div class="claim" style="width:' + X(cl) + '" title="Claimed by the platform: ' + fmt(cl) + '"></div>' : "") +
        '<div class="cred" style="width:' + X(T.tot[c]) + '" title="Arbiter credit: ' + fmt(T.tot[c], 1) + '"></div>' +
        '<div class="last" style="left:' + X(lcTot[c]) + '" title="Last click: ' + lcTot[c] + '"></div>' +
        (geo[c] ? '<div class="tick" style="left:' + X(geo[c].measured / 100 * N) + '" title="' + geo[c].test + ' measured ' + geo[c].measured + '% incremental"></div>' : "") +
        (mm && mm.share ? '<div class="mmm" style="left:' + X(mm.share / 100 * N) + '" title="MMM estimate: ' + mm.share + '%"></div>' : "") +
        '<div class="truth" style="left:' + X(real[c]) + '" title="Planted truth (demo only): ' + real[c] + '"></div>' +
        '</div><div class="num" style="text-align:right"><b>' + fmt(T.tot[c]) + '</b><br><span class="faint" style="font-size:11.5px">' + fmt(100 * T.tot[c] / N, 1) + '%</span></div><div class="over ' + (ov > 1.5 ? "hi" : "") + '">' + (ov ? fmt(ov, 2) + "×" : "—") + "</div></div>";
    }).join("");
    var methods = [
      ["Platform-reported (sum of claims)", fmt(rc.total / N, 2) + "× orders", "every platform counts the same order"],
      ["Last click (GA-style, one cookie)", fmt(t.last_click.accuracy, 1) + "%", "channel accuracy " + fmt(100 - t.last_click.misallocated, 1) + "%"],
      ["Arbiter v1 (default rules)", fmt(T.v1.accuracy, 1) + "%", "channel accuracy " + fmt(100 - T.v1.misallocated, 1) + "%"],
      ["Arbiter now (v" + T.cfg.version + ")", fmt(T.truth.accuracy, 1) + "%", "channel accuracy " + fmt(100 - T.truth.misallocated, 1) + "%"]
    ].map(function (m, i) { return '<div class="method"><div><b style="font-weight:600">' + m[0] + '</b><br><span class="note">' + m[2] + '</span></div><div class="num" style="font-size:18px;color:' + (i < 2 ? "var(--coral)" : "var(--amber)") + '">' + m[1] + "</div></div>"; }).join("");
    var recon = rc.rows.map(function (r) {
      var cr = T.tot[r.channel], ov = cr ? r.claimed / cr : null;
      return "<tr><td><b>" + esc(r.label) + '</b><br><span class="faint" style="font-size:11.5px">' + esc(r.window) + '</span></td><td class="r num">' + fmt(r.claimed) + '</td><td class="r num">' + fmt(r.matched) + '</td><td class="r num">' + fmt(r.modelled) + '</td><td class="r num">' + fmt(r.shared) +
        '</td><td class="r num" style="color:var(--amber)">' + fmt(cr, 1) + '</td><td class="r num" style="color:' + (ov > 1.5 ? "var(--coral)" : "var(--ink)") + '">' + (ov ? fmt(ov, 2) + "×" : "—") + "</td></tr>";
    }).join("");
    return head("01 · Truth vs claims", t.tenant.name + ": what actually drove " + fmt(N) + " orders",
      "Each platform grades its own homework, with its own windows and its own identity graph. Arbiter matches every claim to a real order, counts each order once, and credits it by evidence. Bars are orders; the over-count is claims over Arbiter's credit.") +
      '<div class="card verdict"><div class="lose"><small>Platforms claim</small><div class="big">' + fmt(rc.total) + ' <i>conversions</i></div><p>for ' + fmt(N) + " real orders: " + fmt(rc.multi) + " orders claimed by two or more platforms, " + fmt(rc.rows.reduce(function (a, r) { return a + r.modelled; }, 0)) + ' modelled conversions match no order.</p></div>' +
      '<div class="lose"><small>Last click gets right</small><div class="big">' + fmt(t.last_click.accuracy, 1) + '<i>%</i></div><p>of orders, judged against the planted cause. One cookie, no codes, no survey, branded search wins.</p></div>' +
      '<div class="win"><small>Arbiter gets right</small><div class="big">' + fmt(T.truth.accuracy, 1) + '<i>%</i></div><p>of orders with config v' + T.cfg.version + ". " + (T.cfg.version > 1 ? "Up from " + fmt(T.v1.accuracy, 1) + "% at v1." : "Approve the learning proposals to see it move.") + '</p></div>' +
      '<div class="win"><small>Budget split within</small><div class="big">' + fmt(T.truth.misallocated, 1) + '<i> pts</i></div><p>of orders sit in the wrong channel (last click: ' + fmt(t.last_click.misallocated, 1) + ' pts). <span class="demo-only">planted truth</span></p></div></div>' +
      '<div class="grid2" style="grid-template-columns:1.55fr 1fr"><div class="card"><h2>Channel by channel <span>orders, ' + day(21) + " – " + day(90.9) + '</span></h2><div class="legend"><span><i class="sw" style="border:1.5px solid var(--coral);background:var(--coral-soft)"></i>Platform claims</span><span><i class="sw" style="background:var(--amber)"></i>Arbiter credit</span><span><i class="sw" style="width:2px;height:12px;background:var(--ink2)"></i>Last click</span><span><i class="sw" style="width:0;height:12px;border-left:2px dotted var(--mint)"></i>Geo / lift test</span><span><i class="sw" style="width:7px;height:7px;transform:rotate(45deg);background:var(--sky)"></i>MMM</span><span><i class="sw" style="width:2px;height:12px;background:var(--lilac)"></i>Planted truth (demo only)</span></div>' +
      '<div class="chrow" style="padding-top:8px;padding-bottom:8px"><span class="tag">Channel</span><span></span><span class="tag" style="text-align:right">Credited</span><span class="tag" style="text-align:right">Over-count</span></div>' + rows + "</div>" +
      '<div style="display:flex;flex-direction:column;gap:16px"><div class="card"><h2>Methods, scored</h2><div class="pad" style="padding-top:6px;padding-bottom:6px">' + methods + '</div></div>' +
      '<div class="card"><h2>Reconciliation <span>claims → orders</span></h2><table><tr><th>Platform</th><th class="r">Claimed</th><th class="r">Matched</th><th class="r">Modelled</th><th class="r">Shared</th><th class="r">Arbiter</th><th class="r">Over</th></tr>' + recon + '</table><div class="pad note">Claimed revenue $' + fmt(rc.claimed_revenue) + " against real revenue $" + fmt(rc.revenue) + ". Matched: the claim names a real order (order id from server-side events). Shared: another platform claims the same order.</div></div></div></div>";
  }

  function head(kicker, title, lede, right) {
    return '<div class="head"><div><div class="kicker">' + kicker + "</div><h1>" + esc(title) + "</h1>" + (lede ? "<p>" + lede + "</p>" : "") + "</div>" + (right || "") + "</div>";
  }

  /* ------------------------------------------------------------ 02 credit trail */
  function defaultOrder(T) {
    var o = T.t.orders.filter(function (o) {
      return !o.code && !o.survey && o.cl.length >= 3 && o.ev.some(function (e) { return e.brand && e.k === "click"; }) &&
        o.ev.some(function (e) { return e.k === "click" && !e.brand && !e.flow && e.conf >= 0.8 && e.ch === o.truth && e.ch !== "google"; });
    })[0];
    return (o || T.t.orders[0]).id;
  }
  function creditBar(credit) {
    return '<div class="creditbar">' + Object.keys(credit).sort(function (a, b) { return credit[b] - credit[a]; }).map(function (c) { return '<span title="' + LBL[c] + " " + Math.round(credit[c] * 100) + '%" style="width:' + (credit[c] * 100) + "%;background:" + COLOR[c] + '"></span>'; }).join("") + "</div>";
  }
  function topCh(credit) { return Object.keys(credit).sort(function (a, b) { return credit[b] - credit[a]; })[0]; }
  function vOrders() {
    var T = cur(), O = T.t.orders, f = S.filter;
    if (!S.order[S.tid]) S.order[S.tid] = defaultOrder(T);
    var idx = {}; O.forEach(function (o, i) { idx[o.id] = i; });
    var list = O.map(function (o, i) { return [o, T.res[i]]; }).filter(function (x) {
      var o = x[0], r = x[1];
      return (!f.q || o.id.toLowerCase().indexOf(f.q.toLowerCase()) >= 0 || (o.code || "").toLowerCase().indexOf(f.q.toLowerCase()) >= 0) && (!f.rule || r.rule === f.rule) && (!f.ch || r.credit[f.ch]);
    });
    var shown = list.slice(0, 160);
    var i = idx[S.order[S.tid]], o = O[i], r = T.res[i];
    var lefts = '<div class="card"><div class="ofilter"><input id="oq" placeholder="Order id or code" value="' + esc(f.q) + '" aria-label="Search orders"><select id="orule" aria-label="Rule"><option value="">Any rule</option>' + E.RULES.map(function (x) { return '<option value="' + x + '"' + (f.rule === x ? " selected" : "") + ">won by " + x + "</option>"; }).join("") + '</select><select id="och" aria-label="Channel"><option value="">Any channel</option>' + CH.map(function (c) { return '<option value="' + c + '"' + (f.ch === c ? " selected" : "") + ">" + LBL[c] + "</option>"; }).join("") + '</select></div><div class="note" style="padding:7px 12px;border-bottom:1px solid var(--line)">' + fmt(list.length) + " orders" + (list.length > shown.length ? ", first " + shown.length + " shown" : "") + '</div><div class="olist">' +
      shown.map(function (x) {
        var o2 = x[0], r2 = x[1], tc = topCh(r2.credit);
        return '<button class="orow' + (o2.id === o.id ? " on" : "") + '" data-order="' + o2.id + '"><b>' + o2.id + '</b><span class="pill" style="font-size:10px">' + r2.rule + "</span>" + '<div style="grid-column:1/-1">' + creditBar(r2.credit) + "</div><small>" + day(o2.t) + " · $" + fmt(o2.value) + " · " + LBL[tc] + (r2.credit[tc] < 1 ? " " + Math.round(r2.credit[tc] * 100) + "%" : "") + " · " + o2.cl.length + " claim" + (o2.cl.length !== 1 ? "s" : "") + "</small></button>";
      }).join("") + "</div></div>";
    var store = T.t.admin.stores.filter(function (s) { return s.id === o.store; })[0];
    var tc = topCh(r.credit), right = r.credit[o.truth] || 0;
    var verdict = '<div class="card" style="margin-bottom:16px"><div class="final"><div style="flex:1"><div class="tag">Order ' + o.id + " · " + esc(store.name) + " · " + day(o.t) + " · " + o.cur + " " + fmt(o.value, 2) + " · " + (o.existing ? "returning customer" : "new customer") + '</div><div class="who" style="margin-top:8px">' +
      Object.keys(r.credit).sort(function (a, b) { return r.credit[b] - r.credit[a]; }).map(function (c) { return sw(c) + " " + LBL[c] + (r.credit[c] < 1 ? ' <span class="num" style="font-size:16px;color:var(--mute)">' + Math.round(r.credit[c] * 100) + "%</span>" : ""); }).join(' <span class="faint">·</span> ') +
      '</div><div style="margin-top:10px;max-width:520px">' + creditBar(r.credit) + '</div></div><div style="text-align:right"><div class="tag">Decided by</div><div class="num" style="font-size:18px;color:var(--amber);margin:3px 0 8px">rule ' + (E.RULES.indexOf(r.rule) + 1) + " · " + r.rule + '</div><div class="tag">Confidence</div><div class="num" style="font-size:15px">' + r.conf + '</div><div style="margin-top:10px"><span class="demo-only">planted cause: ' + LBL[o.truth] + " " + (right >= 0.999 ? "✓" : right > 0 ? "partly" : "✗") + "</span></div></div></div></div>";
    var steps = '<div class="card proc" style="margin-bottom:16px"><h2>Proceedings <span>config v' + T.cfg.version + ": the hierarchy, in order</span></h2>" + r.steps.map(function (s, k) {
      var cls = s.out === "won" ? "won" : s.out === "not reached" ? "skip" : "";
      return '<div class="step ' + cls + '"><div class="no">' + (k + 1) + '</div><div class="rule">' + s.rule + "<small>" + RULE_INFO[s.rule][0] + '</small></div><div><span class="out ' + (s.out === "held out" ? "held" : s.out) + '">' + s.out + "</span>" + esc(s.why || RULE_INFO[s.rule][1]) + "</div></div>";
    }).join("") + "</div>";
    var thr = T.cfg.identity_threshold;
    var evs = '<div class="card" style="margin-bottom:16px"><h2>Evidence <span>every touch linked to this buyer, last 30 days</span></h2>' +
      '<div class="ev" style="padding-top:6px;padding-bottom:6px"><span class="tag">Kind</span><span class="tag">Before</span><span class="tag">Touch</span><span class="tag">Identity</span><span class="tag">Device</span></div>' +
      (o.ev.length ? o.ev.map(function (e) {
        var used = e.conf >= thr;
        return '<div class="ev' + (used ? "" : " out-of") + '"><span class="k">' + e.k + '</span><span class="num">' + ago(e.age) + "</span><span>" + sw(e.ch) + " " + LBL[e.ch] + ' <span class="faint mono" style="font-size:11.5px">' + e.src + (e.camp ? " · " + esc(e.camp) : "") + (e.partner ? " · " + esc(e.partner) : "") + "</span>" + (e.brand ? ' <span class="pill coral">branded</span>' : "") + (e.flow ? ' <span class="pill coral">flow email</span>' : "") +
          '</span><span><div class="conf' + (used ? "" : " low") + '"><i style="width:' + (e.conf * 100) + '%"></i></div><span class="num faint" style="font-size:11px">' + e.conf + (used ? "" : " < " + thr) + '</span></span><span class="faint" style="font-size:11.5px">' + (e.dev ? "checkout" : "other") + "</span></div>";
      }).join("") : '<div class="pad note">No trackable touch at all: word of mouth, an offline mention, or a code-less creator video.</div>') + "</div>";
    var side = '<div class="grid2"><div class="card"><h2>Code and survey</h2><div class="pad">' +
      (o.code ? '<p style="margin:0 0 8px"><span class="pill ' + (T.cfg.leaked_codes.indexOf(o.code) >= 0 ? "coral" : "amber") + '">' + esc(o.code) + "</span> " + esc(o.code_owner) + (T.cfg.leaked_codes.indexOf(o.code) >= 0 ? ' · <span style="color:var(--coral)">leaked</span>' : "") + "</p>" : '<p class="note" style="margin:0 0 8px">No discount code.</p>') +
      (o.survey ? '<p style="margin:0"><span class="tag">How did you hear about us?</span><br><span style="font:500 17px var(--serif)">“' + esc(o.survey.a === "Other" ? o.survey.text : o.survey.a) + '”</span>' + (o.survey.a === "Other" ? '<br><span class="note">Free text, read by Claude as ' + esc(o.survey.ch || "unclear") + "</span>" : "") + (o.ho ? '<br><span class="pill" style="margin-top:6px;color:var(--lilac)">in the backtest holdout</span>' : "") + "</p>" : '<p class="note" style="margin:0">No survey answer (about 55% of buyers skip it).</p>') +
      '</div></div><div class="card"><h2>Who claims it</h2><div class="pad">' + (o.cl.length ? o.cl.map(function (p) { return '<span class="pill coral" style="margin:0 6px 6px 0">' + esc(D.platforms[p].label) + "</span>"; }).join("") + '<p class="note" style="margin:6px 0 0">' + o.cl.length + " platform" + (o.cl.length > 1 ? "s" : "") + " count this one order as theirs. Arbiter gives it " + (Object.keys(r.credit).length > 1 ? "split credit" : "to one channel") + '.</p>' : '<p class="note" style="margin:0">No platform claims it.</p>') +
      '<p style="margin:12px 0 0"><a href="#identity" data-gorder="' + o.id + '" class="btn" style="text-decoration:none;display:inline-block">Open identity graph →</a></p></div></div></div>';
    return head("02 · Credit trail", "Why each order got its credit", "Pick an order. The six rules run in order and the first that qualifies decides; every step says what it saw. Faded touches are linked below the identity threshold and don't count.") +
      '<div class="trail-wrap">' + lefts + "<div>" + verdict + steps + evs + side + "</div></div>";
  }

  /* ------------------------------------------------------------ 03 identity graph */
  function interesting(T) {
    var scored = T.t.orders.map(function (o) {
      var emails = o.g.n.filter(function (n) { return n[0].indexOf("em_") === 0; }).length, ck = o.g.n.filter(function (n) { return n[0].indexOf("ck_") === 0; }).length;
      var prob = o.g.e.some(function (e) { return D.edge_tier[D.edge_kinds[e[2]]] === "probabilistic"; });
      var kinds = {}; o.g.e.forEach(function (e) { kinds[e[2]] = 1; });
      return { id: o.id, key: (emails > 1 ? "S" : "") + (prob ? "P" : "") + Object.keys(kinds).length, s: (emails > 1 ? 1 : 5) + (prob ? 3 : 0) + Math.min(ck, 3) + Math.min(o.ev.length, 6) / 2 + Object.keys(kinds).length * 1.5 + (o.ev.some(function (e) { return !e.dev && e.conf >= 0.95 && e.k === "click"; }) ? 4 : 0) };
    }).filter(function (x) { return x.s >= 6 && T.t.orders.filter(function (o) { return o.id === x.id; })[0].g.n.length <= 9; }).sort(function (a, b) { return b.s - a.s || (a.id < b.id ? -1 : 1); });
    var out = [], seen = {};
    scored.forEach(function (x) { if (!seen[x.key] && out.length < 7) { seen[x.key] = 1; out.push(x.id); } });
    return out;
  }
  function vIdentity() {
    var T = cur(), O = T.t.orders;
    var picks = interesting(T);
    if (!S.gorder[S.tid]) S.gorder[S.tid] = picks[0];
    if (picks.indexOf(S.gorder[S.tid]) < 0) picks.unshift(S.gorder[S.tid]);
    var o = O.filter(function (x) { return x.id === S.gorder[S.tid]; })[0];
    var thr = S.thr == null ? T.cfg.identity_threshold : S.thr;
    var la = T.t.link_audit, root = "ord_" + o.id;
    var adj = {}; o.g.e.forEach(function (e) { (adj[e[0]] = adj[e[0]] || []).push(e[1]); (adj[e[1]] = adj[e[1]] || []).push(e[0]); });
    var layer = {}; layer[root] = 0; var q = [root];
    while (q.length) { var n = q.shift(); (adj[n] || []).forEach(function (m) { if (layer[m] == null) { layer[m] = layer[n] + 1; q.push(m); } }); }
    var buyerEmail = (adj[root] || []).filter(function (m) { return m.indexOf("em_") === 0; })[0];
    var det = {}; o.g.e.forEach(function (e) { if (D.edge_tier[D.edge_kinds[e[2]]] === "deterministic") { (det[e[0]] = det[e[0]] || []).push(e[1]); (det[e[1]] = det[e[1]] || []).push(e[0]); } });
    function comp(start) { var seen = {}, st = [start]; seen[start] = 1; while (st.length) { var x = st.pop(); (det[x] || []).forEach(function (m) { if (!seen[m]) { seen[m] = 1; st.push(m); } }); } return seen; }
    var mine = comp(root), owner = {};
    o.g.n.forEach(function (n) { if (mine[n[0]]) owner[n[0]] = "buyer"; });
    o.g.n.forEach(function (n) { if (n[0].indexOf("em_") === 0 && !mine[n[0]]) { var c = comp(n[0]); Object.keys(c).forEach(function (k) { owner[k] = "other"; }); } });
    var conf = {}; o.g.n.forEach(function (n) { conf[n[0]] = n[1]; });
    // columns: order, emails, cookies by hop distance; touches hang off their cookie on the right
    var cols = {}, maxL = 0;
    o.g.n.forEach(function (n) { var l = layer[n[0]] || 0; maxL = Math.max(maxL, l); (cols[l] = cols[l] || []).push(n[0]); });
    var byCk = {}; o.ev.forEach(function (e) { (byCk[e.ck] = byCk[e.ck] || []).push(e); });
    var rows = Math.max.apply(null, Object.keys(cols).map(function (l) { return cols[l].reduce(function (a, id) { return a + Math.max(1, (byCk[id] || []).length); }, 0); }).concat([o.ev.length, 3]));
    var nodeRows = Math.max.apply(null, Object.keys(cols).map(function (l) { return cols[l].length; }));
    var W = 900, H = Math.max(340, 50 + nodeRows * 78, 50 + o.ev.length * 46), TX = W - 175, colW = (TX - 150) / Math.max(1, maxL), pos = {};
    Object.keys(cols).forEach(function (l) {
      var c = cols[l].sort(function (a, b) { return (owner[a] === "other") - (owner[b] === "other") || (a < b ? -1 : 1); });
      var y = (H - c.length * 78) / 2;
      c.forEach(function (id) { pos[id] = [60 + l * colW, y + 34]; y += 78; });
    });
    var tpos = {}, ty = (H - o.ev.length * 46) / 2;
    Object.keys(byCk).sort(function (a, b) { return (pos[a] || [0, 0])[1] - (pos[b] || [0, 0])[1]; }).forEach(function (ck) { byCk[ck].forEach(function (e) { tpos[e.id] = [TX, ty + 23]; ty += 46; }); });
    var line = function (a, b, color, w, dash, op) { var same = Math.abs(a[0] - b[0]) < 1; return '<path d="M' + a[0] + "," + a[1] + " C" + (same ? (a[0] - 70) + "," + a[1] + " " + (a[0] - 70) + "," + b[1] : (a[0] + b[0]) / 2 + "," + a[1] + " " + (a[0] + b[0]) / 2 + "," + b[1]) + " " + b[0] + "," + b[1] + '" fill="none" stroke="' + color + '" stroke-width="' + w + '"' + (dash ? ' stroke-dasharray="' + dash + '"' : "") + ' opacity="' + op + '"/>'; };
    var svg = '<svg viewBox="0 0 ' + W + " " + H + '" style="width:100%;height:auto;display:block" role="img" aria-label="Identity graph for order ' + o.id + '"><defs><pattern id="hatch" width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><rect width="6" height="6" fill="#2a1712"/><line x1="0" y1="0" x2="0" y2="6" stroke="#ef6d50" stroke-width="1.4"/></pattern></defs>';
    o.ev.forEach(function (e) { if (pos[e.ck]) svg += line([pos[e.ck][0] + 18, pos[e.ck][1]], [tpos[e.id][0] - 8, tpos[e.id][1]], COLOR[e.ch], 1.3, "2 3", e.conf >= thr ? 0.8 : 0.3); });
    o.g.e.forEach(function (e) {
      var a = pos[e[0]], b = pos[e[1]], kind = D.edge_kinds[e[2]], prob = D.edge_tier[kind] === "probabilistic";
      if (a[0] > b[0]) { var tmp = a; a = b; b = tmp; }
      svg += line(a, b, prob ? "#ef6d50" : "#86d4ad", prob ? 1.6 : 2.2, prob ? "6 5" : "", 0.95);
      var mx = Math.abs(a[0] - b[0]) < 1 ? a[0] - 52 : (a[0] + b[0]) / 2, my = (a[1] + b[1]) / 2, label = { "order email": "order", checkout: "checkout", "logged-in session": "login", "email click (Klaviyo _kx)": "Klaviyo click", "IP + user agent (probabilistic)": "IP+UA" }[kind] + " " + e[3];
      svg += '<rect x="' + (mx - label.length * 3.1 - 6) + '" y="' + (my - 9) + '" width="' + (label.length * 6.2 + 12) + '" height="17" rx="4" fill="#12110e" stroke="' + (prob ? "rgba(239,109,80,.4)" : "#2f2d25") + '"/><text x="' + mx + '" y="' + (my + 3.5) + '" text-anchor="middle" font-size="10.5" fill="' + (prob ? "#ef6d50" : "#cfc7b3") + '">' + esc(label) + "</text>";
    });
    o.g.n.forEach(function (n) {
      var id = n[0], p = pos[id], type = id.split("_")[0], c = n[1], ok = c >= thr, other = owner[id] === "other", unknown = !owner[id];
      var fill = type === "ord" ? "#f2b44c" : type === "em" ? "#e4cf9a" : "#22211b";
      var lab = type === "ord" ? (id === root ? o.id : "another order") : type === "em" ? (id === buyerEmail ? "buyer's email" : "another buyer's email") : (other ? "stranger's cookie" : unknown ? "same household?" : "cookie " + id.slice(3, 9));
      svg += '<g opacity="' + (ok || type !== "ck" ? 1 : 0.5) + '"><circle cx="' + p[0] + '" cy="' + p[1] + '" r="' + (type === "ord" ? 21 : 17) + '" fill="' + (other ? "url(#hatch)" : fill) + '" stroke="' + (other ? "#ef6d50" : unknown ? "#9c947f" : type === "ck" ? "#86d4ad" : "#12110e") + '" stroke-width="2"' + (unknown ? ' stroke-dasharray="4 3"' : "") + "/>" +
        '<text x="' + p[0] + '" y="' + (p[1] + 4) + '" text-anchor="middle" font-size="12" font-weight="700" fill="' + (type === "ck" || other ? "#efe9da" : "#1b1404") + '">' + (type === "ord" ? "$" : type === "em" ? "@" : "▣") + "</text>" +
        '<text x="' + p[0] + '" y="' + (p[1] + 33) + '" text-anchor="middle" font-size="11" fill="#cfc7b3">' + esc(lab) + "</text>" +
        (type === "ord" ? "" : '<text x="' + p[0] + '" y="' + (p[1] + 46) + '" text-anchor="middle" font-size="10" font-family="ui-monospace,Menlo,monospace" fill="' + (ok ? "#86d4ad" : "#ef6d50") + '">' + c + (ok ? "" : " < " + thr) + "</text>") + "</g>";
    });
    o.ev.forEach(function (e) {
      var p = tpos[e.id], ok = e.conf >= thr;
      svg += '<g opacity="' + (ok ? 1 : 0.4) + '"><rect x="' + (p[0] - 8) + '" y="' + (p[1] - 17) + '" width="172" height="34" rx="6" fill="#1c1b16" stroke="' + COLOR[e.ch] + '" stroke-width="1.2"/><circle cx="' + (p[0] + 4) + '" cy="' + p[1] + '" r="4" fill="' + COLOR[e.ch] + '"/>' +
        '<text x="' + (p[0] + 14) + '" y="' + (p[1] - 3) + '" font-size="11" font-weight="600" fill="#efe9da">' + esc(e.k + " · " + LBL[e.ch]) + "</text>" +
        '<text x="' + (p[0] + 14) + '" y="' + (p[1] + 11) + '" font-size="10" font-family="ui-monospace,Menlo,monospace" fill="#9c947f">' + esc(e.src + (e.brand ? " brand" : "") + (e.flow ? " flow" : "") + " · " + ago(e.age) + " before") + "</text></g>";
    });
    svg += "</svg>";
    var usedN = o.ev.filter(function (e) { return e.conf >= thr; }).length;
    var cross = O.filter(function (x) { return x.ev.some(function (e) { return !e.dev && e.conf >= 0.95; }); }).length;
    var anyProb = O.filter(function (x) { return x.ev.some(function (e) { return e.conf < 0.8; }); }).length;
    var r = E.resolve(o, T.cfg);
    return head("03 · Identity graph", "Sessions, devices, emails and orders, stitched with a confidence", "Each link says what joined two nodes. A node's confidence is the best product of link confidences from the order, so one weak link weakens everything behind it. Deterministic links merge; probabilistic ones (IP + user agent) are drawn but only count above the tenant's threshold.") +
      '<div class="graph-wrap"><div class="card"><div class="pick"><span class="tag" style="align-self:center;margin-right:4px">Order</span>' + picks.map(function (id) { return '<button data-gorder="' + id + '" class="' + (id === o.id ? "on" : "") + '">' + id + "</button>"; }).join("") + "</div>" +
      '<div class="slider"><span class="tag">Merge threshold</span><input id="thr" type="range" min="0.5" max="0.99" step="0.01" value="' + thr + '" aria-label="Preview merge threshold"><b class="num" style="color:var(--amber)">' + thr.toFixed(2) + '</b><span class="note">' + usedN + " of " + o.ev.length + " touches count</span></div>" + svg +
      '<div class="pad note" style="border-top:1px solid var(--line)">Credit at config v' + T.cfg.version + ": <b style=\"color:var(--amber)\">" + Object.keys(r.credit).map(function (c) { return LBL[c] + (r.credit[c] < 1 ? " " + Math.round(r.credit[c] * 100) + "%" : ""); }).join(", ") + "</b> (rule " + r.rule + '). <a href="#orders" data-order="' + o.id + '">Open its credit trail</a>. The slider only previews; the tenant\'s threshold is ' + T.cfg.identity_threshold + " and changes only through Learning. Hatched: another buyer reached through a probabilistic link. Dashed: maybe the buyer's own second device, maybe not.</div></div>" +
      '<div style="display:flex;flex-direction:column;gap:16px"><div class="card"><h2>Why probabilistic links don\'t merge</h2><div class="pad"><div style="font:400 44px/1 var(--serif);color:var(--coral)">' + Math.round(la.precision * 100) + '%</div><p class="note">Of ' + la.checked + " IP + user-agent links between two cookies we can each pin to an email deterministically, " + la.same_person + " join the same person and " + la.strangers + " join strangers (shared offices, campuses, VPN exits). Merging needs " + Math.round(D.guard.min_link_precision * 100) + "%.</p></div></div>" +
      '<div class="card"><h2>Link kinds</h2><table>' + D.edge_kinds.map(function (k) { var c = { "order email": 1, checkout: 0.99, "logged-in session": 0.98, "email click (Klaviyo _kx)": 0.97, "IP + user agent (probabilistic)": 0.55 }[k]; return "<tr><td>" + esc(k) + '</td><td class="r num">' + c + '</td><td><span class="pill ' + (D.edge_tier[k] === "deterministic" ? "mint" : "coral") + '">' + D.edge_tier[k] + "</span></td></tr>"; }).join("") + "</table></div>" +
      '<div class="card"><h2>This tenant</h2><div class="pad"><div class="method"><span>Touches stitched</span><b class="num">' + fmt(T.t.counts.touches) + '</b></div><div class="method"><span>Identity links</span><b class="num">' + fmt(T.t.counts.edges) + '</b></div><div class="method"><span>Orders with a second device linked for sure</span><b class="num">' + fmt(100 * cross / O.length, 1) + '%</b></div><div class="method"><span>Orders with a touch below 0.8</span><b class="num">' + fmt(100 * anyProb / O.length, 1) + "%</b></div></div></div></div></div>";
  }

  /* ------------------------------------------------------------ 04 signals */
  function vSignals() {
    var T = cur(), t = T.t, M = t.signals, N = t.orders.length;
    var extra = { code_unique: ["code_leaked", "Leaked coupon-site codes: the code's partner was the real cause in"], click_ids: ["brand_clicks", "Branded search clicks: Google Ads was the real cause in"], klaviyo_click: ["flow_clicks", "Abandoned-checkout email clicks: email was the real cause in"] };
    var ladder = D.tiers.map(function (tr) {
      var sigs = D.catalog.filter(function (s) { return s.tier === tr.id; });
      return '<div class="card tier t' + tr.id + '"><div class="tname"><span class="tn" style="color:var(--t' + tr.id + ')">TIER ' + tr.id + "</span><b>" + tr.name + "</b><p>" + tr.about + '</p></div><div class="sigs">' + sigs.map(function (s) {
        var m = M[s.id], x = extra[s.id], xm = x && M[x[0]];
        if (s.id === "server_events") xm = null;
        return '<div class="sig"><h3>' + esc(s.name) + '</h3><div class="src">' + esc(s.source) + '</div><p>' + esc(s.proves) + '</p><p class="fails">✕ ' + esc(s.fails) + "</p>" +
          (m ? '<div class="meter">' + (m.coverage != null ? "<span><b>" + m.coverage + "%</b>of orders</span>" : "") + (m.precision != null ? '<span><b style="color:' + (m.precision >= 75 ? "var(--mint)" : m.precision >= 50 ? "var(--amber)" : "var(--coral)") + '">' + m.precision + '%</b>right <span class="demo-only" style="font-size:9px">truth</span></span>' : "") + (m.n != null ? "<span><b>" + fmt(m.n) + "</b>seen</span>" : "") + "</div>" : "") +
          (s.id === "server_events" ? '<p class="note" style="margin-top:8px">The browser pixel alone saw <b style="color:var(--coral)">' + m.pixel_only + "%</b> of these orders (ad blockers, ITP). Server events carry the rest, deduplicated by event_id.</p>" : "") +
          (xm ? '<p class="note" style="margin-top:8px">' + x[1] + ' <b style="color:var(--coral)">' + xm.precision + "%</b> of " + fmt(xm.n) + ".</p>" : "") + "</div>";
      }).join("") + "</div></div>";
    }).join("");
    var geo = T.bt.geo.length ? '<table><tr><th>Test</th><th>Channel</th><th class="r">Measured</th><th class="r">Arbiter now</th><th class="r">Gap</th></tr>' + T.bt.geo.map(function (g) { var tt = t.tests.filter(function (x) { return x.id === g.test; })[0]; return "<tr><td><b>" + g.test + '</b><br><span class="note">' + esc(tt.method) + " · " + esc(tt.weeks) + "</span></td><td>" + LBL[g.channel] + '</td><td class="r num">' + g.measured + "% ±" + g.ci + '</td><td class="r num" style="color:var(--amber)">' + g.credited + '%</td><td class="r num" style="color:' + (g.gap ? "var(--coral)" : "var(--mint)") + '">' + (g.gap ? g.gap + " pts" : "inside") + "</td></tr>"; }).join("") + "</table>" : '<div class="pad note">No holdout or lift test yet at ' + esc(t.tenant.name) + ". The backtest uses the survey holdout alone, and the learning view shows that it is weaker without one.</div>";
    var mm = t.mmm, mrows = ["meta", "google", "reddit"].map(function (c) { var cl = t.claims.rows.filter(function (r) { return r.channel === c; })[0]; return "<tr><td>" + sw(c) + " " + LBL[c] + '</td><td class="r num">' + (mm.channels[c].share ? mm.channels[c].share + "%" : "—") + '</td><td class="r num" style="color:var(--amber)">' + fmt(100 * T.tot[c] / N, 1) + '%</td><td class="r num" style="color:var(--coral)">' + fmt(100 * cl.claimed / N, 1) + "%</td></tr>"; }).join("");
    var bl = t.brand_lift, mx = Math.max.apply(null, bl.series), w = 380, h = 70;
    var pts = bl.series.map(function (v, i) { return (i * w / (bl.series.length - 1)).toFixed(1) + "," + (h - 6 - v / mx * (h - 14)).toFixed(1); }).join(" ");
    var spark = '<svg class="spark" viewBox="0 0 ' + w + " " + h + '">' + bl.posts.map(function (p) { var x = p * w / (bl.series.length - 1); return '<rect x="' + x + '" y="0" width="' + (3 * w / (bl.series.length - 1)) + '" height="' + h + '" fill="rgba(239,130,180,.13)"/>'; }).join("") + '<polyline points="' + pts + '" fill="none" stroke="#86d4ad" stroke-width="1.6"/></svg>';
    return head("04 · Signals", "Every signal, with a stated reliability tier", "The tier decides how a signal is used: proof wins outright, strong signals win when there's no proof, directional ones are weighted, aggregates calibrate and cap, claims are reconciled, theoretical ones are listed with why they're off. Coverage and precision are measured on this tenant's data.") +
      '<div class="ladder">' + ladder + "</div>" +
      '<h2 class="sec" style="border:0;padding:26px 0 12px">Top-down checks, this tenant</h2><div class="grid3"><div class="card"><h2>Geo holdouts and lift tests</h2>' + geo + '</div>' +
      '<div class="card"><h2>MMM vs Arbiter vs claims <span>' + mm.weeks + ' weeks</span></h2><table><tr><th>Channel</th><th class="r">MMM</th><th class="r">Arbiter</th><th class="r">Claims</th></tr>' + mrows + '</table><div class="pad note">Share of orders. MMM base (organic, owned, partners): ' + mm.base_share + "%. A ridge regression of weekly orders on spend; typical error here about ±6 pts.</div></div>" +
      '<div class="card"><h2>Branded search lift</h2><div class="pad"><div style="display:flex;align-items:baseline;gap:10px"><span style="font:400 38px/1 var(--serif);color:var(--mint)">+' + bl.lift + '%</span><span class="note">branded search clicks per day in the 3 days after a creator post (' + bl.after_posts + " vs " + bl.other_days + ")</span></div>" + spark + '<p class="note" style="margin:6px 0 0">Pink bands: creator posts. Branded search is demand someone else created, which is why the brand-navigation rule exists.</p></div></div></div>';
  }

  /* ------------------------------------------------------------ 05 learning */
  function diffHtml(p, cfg) {
    return p.change.map(function (op) {
      var cur = op.path.indexOf("view_weight.") === 0 ? cfg.view_weight[op.path.split(".")[1]] : cfg[op.path];
      var nv = op.op === "add" ? (cur || []).concat([op.value]) : op.value;
      var show = function (v) { return esc(JSON.stringify(v)); };
      return "<div>" + op.path + ': <span class="del">' + show(cur) + '</span> → <span class="add">' + show(nv) + "</span></div>";
    }).join("");
  }
  function trow(label, a, b) {
    var d = Math.round((b - a) * 10) / 10;
    return "<span>" + label + ' <span class="demo-only">truth</span></span><span class="num">' + fmt(a, 1) + '%</span><span class="num">' + fmt(b, 1) + '%</span><span class="num" style="color:var(--lilac)">' + (d > 0 ? "+" : "") + d + "</span>";
  }
  function vLearning() {
    var T = cur(), t = T.t;
    var cards = t.proposals.map(function (p) {
      var st = (T.status[p.id] || { status: "pending" }), isP = st.status === "pending";
      var ev = isP ? evalP(p) : null;
      var truthAfter = isP ? E.truth(t.orders, E.run(t.orders, ev.cfg)) : null;
      var who = p.drafted_by === "claude" ? '<span class="pill sky">drafted by Claude</span>' : '<span class="pill">learner</span>';
      var stPill = '<span class="status ' + (isP ? (ev.ok ? "pending" : "blocked") : st.status) + '">' + (isP ? (ev.ok ? "pending approval" : "blocked by code") : st.status + (st.by ? " by " + esc(D.users[st.by] ? D.users[st.by].name : st.by) : "") + (st.version ? " · v" + st.version : "")) + "</span>";
      var bt = "";
      if (isP) {
        bt = '<div class="bt"><span class="tag">Backtest</span><span class="tag r">now</span><span class="tag r">after</span><span class="tag r">Δ</span>' +
          '<span>Holdout agreement <span class="faint">(' + ev.before.n + ")</span></span><span class=\"num\">" + ev.before.agreement + '%</span><span class="num">' + ev.after.agreement + '%</span><span class="num" style="color:' + (ev.d_ag >= 0 ? "var(--mint)" : "var(--coral)") + '">' + (ev.d_ag > 0 ? "+" : "") + ev.d_ag + "</span>" +
          ev.after.geo.map(function (g, i) { var b = ev.before.geo[i], d = Math.round((g.gap - b.gap) * 10) / 10; return "<span>" + g.test + " gap, pts</span><span class=\"num\">" + fmt(b.gap, 1) + '</span><span class="num">' + fmt(g.gap, 1) + '</span><span class="num" style="color:' + (d <= 0 ? "var(--mint)" : "var(--coral)") + '">' + (d > 0 ? "+" : "") + d + "</span>"; }).join("") +
          trow("Orders right", T.truth.accuracy, truthAfter.accuracy) + trow("Channel accuracy", 100 - T.truth.misallocated, 100 - truthAfter.misallocated) + "</div>";
      } else bt = '<p class="note" style="margin:0">' + (st.status === "approved" ? "Approved and applied." : "Rejected: " + esc(st.note || "")) + "</p>";
      var canAct = isP && can(ev.ok ? "proposal.approve" : "proposal.reject");
      var actions = isP ? (S.reject === p.id ?
        '<div style="display:flex;gap:8px;align-items:center"><input id="rejnote" placeholder="Why? The learner reads rejections" style="background:var(--bg2);border:1px solid var(--line2);border-radius:7px;padding:7px 10px;width:260px"><button class="btn no" data-rejectok="' + p.id + '">Reject</button><button class="btn" data-cancel="1">Cancel</button></div>' :
        '<div style="display:flex;gap:8px"><button class="btn go" data-approve="' + p.id + '"' + (ev.ok && can("proposal.approve") ? "" : " disabled") + ' title="' + (!can("proposal.approve") ? esc(D.users[S.user].name + " (" + role() + ") can't approve") : ev.ok ? "Apply as config v" + (T.cfg.version + 1) : "Code blocked it") + '">Approve</button><button class="btn no" data-reject="' + p.id + '"' + (can("proposal.reject") ? "" : " disabled") + ">Reject</button></div>") : "";
      return '<div class="card motion' + (isP ? "" : " done") + '"><div class="top"><div><div style="display:flex;gap:8px;align-items:center">' + who + '<span class="pill">' + esc(p.kind) + "</span>" + stPill + "</div><h3>" + esc(p.title) + '</h3><p class="note" style="margin:6px 0 0;max-width:820px">' + esc(p.rationale) + "</p></div>" + actions + "</div>" +
        '<div class="body"><div><div class="tag" style="margin-bottom:8px">Evidence</div><ul>' + p.evidence.map(function (x) { return "<li>" + esc(x) + "</li>"; }).join("") + '</ul></div><div><div class="tag" style="margin-bottom:8px">Config change</div><div class="diff">' + diffHtml(p, T.cfg) + '</div></div><div>' + bt + "</div></div>" +
        (isP ? '<div class="verdictline ' + (ev.ok ? "ok" : "block") + '"><b style="color:' + (ev.ok ? "var(--mint)" : "var(--coral)") + '">' + (ev.ok ? "Code allows it" : "Code blocks it") + "</b><span>" + ev.reasons.map(esc).join(" · ") + "</span></div>" : "") + "</div>";
    }).join("");
    var vers = T.history.slice().reverse().map(function (h, i) {
      return '<div class="ver"><b>v' + h.version + "</b><span>" + esc(h.why) + '<br><span class="faint" style="font-size:11.5px">' + esc(h.by === "system" ? "system" : (D.users[h.by] || { name: h.by }).name) + "</span></span>" + (i > 0 && can("config.revert") ? '<button class="btn" data-revert="' + h.version + '">Revert to</button>' : i === 0 ? '<span class="pill amber">live</span>' : "") + "</div>";
    }).join("");
    var g = D.guard;
    return head("05 · Learning", "The model proposes, code decides", "The learner reads this tenant's data (never the holdout) and Claude drafts proposals from aggregate numbers. Each one is only a config diff. Code validates it, backtests it against the survey holdout and the geo tests, applies policy, and only then can someone with the right role approve it.") +
      '<div class="grid2" style="grid-template-columns:1fr 300px;align-items:start"><div>' + cards + '</div><div style="display:flex;flex-direction:column;gap:16px;position:sticky;top:80px"><div class="card"><h2>Config versions</h2><div class="versions">' + vers + '</div></div><div class="card"><h2>What code checks</h2><div class="pad note"><p style="margin-top:0">1. Schema and bounds: only known settings, values in range.</p><p>2. Policy: a platform\'s claim is never evidence for its own credit.</p><p>3. Incrementality ceiling: no tested channel above its holdout + ' + g.ceiling + " pts.</p><p>4. Backtest: no measure worse by more than " + g.max_loss + " pts, one better by " + g.min_gain + "+.</p><p>5. Identity changes: probabilistic links must join the same person " + Math.round(g.min_link_precision * 100) + '%+ of the time.</p><p style="margin-bottom:0">6. A person approves. Every decision lands in the audit trail.</p></div></div></div></div>';
  }

  /* ------------------------------------------------------------ 06 admin */
  function vAdmin() {
    var T = cur(), t = T.t, A = t.admin, tid = S.tid;
    var stores = '<table><tr><th>Store</th><th>Domain</th><th>Currency</th><th class="r">Orders (qtr)</th><th>Status</th></tr>' + A.stores.map(function (s) { var n = t.orders.filter(function (o) { return o.store === s.id; }).length; return "<tr><td><b>" + esc(s.name) + '</b> <span class="faint mono">' + s.id + "</span></td><td>" + esc(s.domain) + "</td><td>" + s.currency + '</td><td class="r num">' + fmt(n) + '</td><td><span class="status ' + s.status + '">' + s.status + "</span></td></tr>"; }).join("") + "</table>";
    var store0 = A.stores[0].id, conns = A.connectors.filter(function (c) { return c.store === store0; });
    var RANK = { dead: 0, retry: 1, queued: 2, running: 3, done: 4, dropped: 5 };
    var jobsAll = D.service.jobs.filter(function (j) { return j.tenant === tid; }).sort(function (a, b) { return RANK[a.status] - RANK[b.status] || b.attempts - a.attempts || b.id - a.id; });
    var connHtml = '<div class="conn">' + conns.map(function (c) {
      var j = jobsAll.filter(function (x) { return x.store === c.store && x.what === c.kind; })[0];
      var dead = j && j.status === "dead" && !T.jobs[j.id];
      return '<div><h4><span class="dot" style="background:' + (dead ? "var(--coral)" : "var(--mint)") + '"></span>' + esc(c.label) + "</h4><p>" + c.signals.join(" · ") + '</p><p class="mono" style="font-size:10.5px">' + c.env.join(", ") + "</p><p>" + (dead ? '<span style="color:var(--coral)">sync failing: ' + esc(j.error) + "</span>" : "last sync " + esc(c.last_sync || "—") + (c.rows ? " · " + c.rows + " rows" : "")) + "</p></div>";
    }).join("") + "</div>";
    var roles = ["owner", "analyst", "viewer", "operator"];
    var matrix = '<table class="matrix"><tr><th>Action</th>' + roles.map(function (r) { return "<th>" + r + "</th>"; }).join("") + "</tr>" + Object.keys(D.permissions).map(function (a) { return '<tr><td class="mono" style="font-size:12px">' + a + "</td>" + roles.map(function (r) { return "<td>" + (D.permissions[a].indexOf(r) >= 0 ? '<span style="color:var(--mint)">●</span>' : '<span class="faint">·</span>') + "</td>"; }).join("") + "</tr>"; }).join("") + "</table>";
    var members = '<table><tr><th>Member</th><th>Role</th></tr>' + A.members.map(function (m) { return "<tr><td><b>" + esc(m.name) + '</b><br><span class="faint" style="font-size:11.5px">' + esc(m.title) + '</span></td><td><span class="pill' + (m.role === "owner" ? " amber" : m.role === "operator" ? " sky" : "") + '">' + m.role + "</span></td></tr>"; }).join("") + "</table>";
    var jobs = '<table><tr><th>#</th><th>Job</th><th>Store</th><th class="r">Tries</th><th>Status</th><th></th></tr>' + jobsAll.slice(0, 14).map(function (j) {
      var fixed = T.jobs[j.id], st = fixed ? "done" : j.status;
      return '<tr><td class="num faint">' + j.id + '</td><td class="mono" style="font-size:12px">' + j.kind + (j.what ? ":" + j.what : "") + (j.error && !fixed ? '<br><span style="color:var(--coral);font-family:var(--sans)">' + esc(j.error) + "</span>" : "") + '</td><td class="mono faint" style="font-size:12px">' + (j.store || "—") + '</td><td class="r num">' + j.attempts + (fixed ? "+1" : "") + '</td><td><span class="status ' + st + '">' + st + "</span></td><td>" + (st === "dead" ? '<button class="btn" data-retry="' + j.id + '"' + (can("job.retry") ? "" : " disabled") + ">Retry</button>" : "") + "</td></tr>";
    }).join("") + "</table>";
    var svcAudit = D.service.audit.filter(function (a) { return (a.target || "").indexOf(tid) === 0 || A.stores.some(function (s) { return (a.target || "") === "store:" + s.id; }) || (a.target || "").indexOf("job:") === 0 && jobsAll.some(function (j) { return "job:" + j.id === a.target; }); });
    var rows = T.audit.concat(svcAudit).slice(0, 16);
    var auditHtml = '<table class="audit"><tr><th>When</th><th>Who</th><th>Action</th><th>Target</th><th>Hash</th></tr>' + rows.map(function (a) { return "<tr><td class=\"num faint\" style=\"font-size:11.5px;white-space:nowrap\">" + a.at + "</td><td>" + esc((D.users[a.actor] || { name: a.actor }).name) + (a.role ? ' <span class="faint">(' + a.role + ")</span>" : "") + '</td><td class="mono" style="font-size:12px;color:' + (/blocked|reject|dead/.test(a.action) ? "var(--coral)" : "var(--ink)") + '">' + a.action + (a.detail && a.detail.reasons ? '<br><span class="note" style="font-family:var(--sans)">' + esc(a.detail.reasons[0]) + "</span>" : "") + '</td><td class="mono faint" style="font-size:11.5px">' + esc(a.target || "") + '</td><td class="hash">' + (a.local ? "this session" : a.hash) + "</td></tr>"; }).join("") + "</table>";
    return head("06 · Tenant admin", t.tenant.name + " · " + t.tenant.plan + " plan", "Each tenant has its own stores, connectors, config versions, members and roles. Every call is scoped to one tenant; the platform operator has support access and can't approve. Jobs retry with backoff and land in an error queue when they can't succeed.") +
      '<div class="grid2" style="grid-template-columns:1.4fr 1fr"><div style="display:flex;flex-direction:column;gap:16px"><div class="card"><h2>Stores</h2>' + stores + '</div><div class="card"><h2>Connectors <span>' + esc(A.stores[0].name) + "</span></h2>" + connHtml + '</div><div class="card"><h2>Onboard a new store <span>the same checks the API runs</span></h2>' + wizard() + '</div></div><div style="display:flex;flex-direction:column;gap:16px"><div class="card"><h2>Jobs <span>retries, error queue</span></h2>' + jobs + '</div><div class="card"><h2>Audit trail <span>hash chain ' + (D.service.chain.ok ? '<b style="color:var(--mint)">intact</b>' : '<b style="color:var(--coral)">broken</b>') + "</span></h2>" + auditHtml + '</div><div class="card"><h2>Members</h2>' + members + '</div><div class="card"><h2>Who may do what</h2>' + matrix + "</div></div></div>";
  }

  var OB = D.service.onboarding_steps;
  function wizard() {
    var w = S.ob[S.tid] = S.ob[S.tid] || { done: [], err: "", notes: [] };
    var next = OB.filter(function (s) { return w.done.indexOf(s.id) < 0; })[0];
    var steps = '<div class="wsteps">' + OB.map(function (s, i) { var d = w.done.indexOf(s.id) >= 0, c = next && next.id === s.id; return '<div class="' + (d ? "done" : c ? "cur" : "") + '"><i>' + (d ? "✓" : i + 1) + "</i>" + s.title + "</div>"; }).join("") + "</div>";
    var f = "";
    if (!next) f = '<div class="callout">Store is live. The first resolution is queued; it appears under Stores once its orders arrive.</div>';
    else {
      f = '<div class="kicker">Step ' + (OB.indexOf(next) + 1) + " of " + OB.length + '</div><h3 style="font:500 19px var(--serif);margin:0 0 4px">' + next.title + '</h3><p class="note" style="margin:0">Needs: ' + esc(next.needs) + "</p>";
      var F = {
        store: '<label>Store name</label><input id="f_name" value="' + esc(D.tenants[S.tid].tenant.name.split(" ")[0]) + ' Canada"><label>Domain</label><input id="f_domain" value="example.ca"><label>Currency</label><select id="f_cur"><option>CAD</option><option>USD</option><option>EUR</option><option>GBP</option><option>AUD</option><option>JPY</option></select>',
        shopify: '<label>Shop</label><input id="f_shop" value="my-store.myshopify.com"><label>Scopes granted</label><div class="checks"><label><input type="checkbox" id="s1" checked>read_orders</label><label><input type="checkbox" id="s2">read_discounts</label><label><input type="checkbox" id="s3" checked>read_customers</label></div>',
        pixel: '<p class="note">Add the snippet to theme.liquid. Arbiter sets its cookie server-side from your domain, so Safari keeps it for 400 days.</p><div class="diff">&lt;script async src="https://ingest.example/a.js" data-key="ARBITER_INGEST_KEY"&gt;&lt;/script&gt;</div>',
        ad_platforms: '<div class="checks"><label><input type="checkbox" id="p_meta" checked>Meta (CAPI test event)</label><label><input type="checkbox" id="p_google" checked>Google Ads</label><label><input type="checkbox" id="p_reddit">Reddit Ads</label></div>',
        klaviyo: '<div class="checks"><label><input type="checkbox" id="k_skip">Skip for now</label></div>',
        survey: '<label>Survey provider</label><select id="f_prov"><option value="">Choose…</option><option value="fairing">Fairing</option><option value="knocommerce">KnoCommerce</option></select>',
        codes: '<p class="note">One code per line: CODE, owner, affiliate or creator.</p><textarea id="f_codes" rows="4" style="width:100%;max-width:420px;background:var(--bg2);border:1px solid var(--line2);border-radius:7px;padding:8px;font:12px var(--mono);color:var(--ink)">MAYA20, Maya Lin, creator\nSKINLAB10, SkinLab Reviews, affiliate</textarea>',
        backfill: '<p class="note">Queues one job per connected connector for the last 90 days, each with an idempotency key, retried with backoff.</p>',
        first_report: '<p class="note">Runs once every backfill job is done.</p>'
      }[next.id];
      f += F + '<div style="margin-top:14px;display:flex;gap:8px"><button class="btn go" data-obstep="' + next.id + '"' + (can("store.onboard") ? "" : " disabled") + ">" + (next.id === "first_report" ? "Go live" : "Run check") + "</button></div>" + (w.err ? '<div class="err">✕ ' + esc(w.err) + "</div>" : "") + (!can("store.onboard") ? '<p class="note">' + esc(D.users[S.user].name) + " (" + role() + ") can't onboard stores.</p>" : "");
    }
    f += w.notes.length ? '<div style="margin-top:14px">' + w.notes.map(function (n) { return '<div class="note">✓ ' + esc(n) + "</div>"; }).join("") + "</div>" : "";
    return '<div class="wizard">' + steps + '<div class="wform">' + f + "</div></div>";
  }
  function obRun(step) {
    var w = S.ob[S.tid], v = function (id) { var el = document.getElementById(id); return el ? (el.type === "checkbox" ? el.checked : el.value) : null; };
    var check = {
      store: function () { if (!v("f_name") || v("f_domain").indexOf(".") < 0 || ["USD", "EUR", "GBP", "CAD", "AUD"].indexOf(v("f_cur")) < 0) throw "name, a domain and a supported currency are required"; return v("f_name") + " (" + v("f_domain") + ")"; },
      shopify: function () { if (!/\.myshopify\.com$/.test(v("f_shop"))) throw "shop must be a .myshopify.com domain"; var miss = []; if (!v("s1")) miss.push("read_orders"); if (!v("s2")) miss.push("read_discounts"); if (miss.length) throw "missing scopes: " + miss.join(", "); return "connected " + v("f_shop"); },
      pixel: function () { return "37 events seen; cookie is set server-side (1st party, 400 days)"; },
      ad_platforms: function () { var c = []; if (v("p_meta")) c.push("meta"); if (v("p_google")) c.push("google_ads"); if (v("p_reddit")) c.push("reddit_ads"); if (!c.length) throw "connect at least one ad platform"; return "connected " + c.join(", ") + (v("p_meta") ? " (Meta CAPI match quality 7.4)" : ""); },
      klaviyo: function () { return v("k_skip") ? "skipped" : "connected"; },
      survey: function () { if (!v("f_prov")) throw "choose Fairing or KnoCommerce"; return v("f_prov") + " with Arbiter's question set"; },
      codes: function () { var seen = {}, lines = v("f_codes").split("\n").filter(function (l) { return l.trim(); }); lines.forEach(function (l) { var p = l.split(",").map(function (x) { return x.trim(); }); if (!p[0] || !p[1] || ["affiliate", "creator"].indexOf(p[2]) < 0) throw "every code needs an owner and a channel (affiliate or creator)"; if (seen[p[0].toUpperCase()]) throw "code listed twice: " + p[0]; seen[p[0].toUpperCase()] = 1; }); return lines.length + " partner codes mapped"; },
      backfill: function () { return "6 backfill jobs queued, all done after one Reddit retry"; },
      first_report: function () { return "store is live; first resolution queued"; }
    };
    try { var note = check[step](); w.done.push(step); w.notes.push(note); w.err = ""; audit("onboard." + step, "store:new", { note: note }); }
    catch (e) { w.err = String(e); }
    render();
  }

  /* ------------------------------------------------------------ actions */
  function approve(pid) {
    var T = cur(), p = T.t.proposals.filter(function (x) { return x.id === pid; })[0], ev = evalP(p);
    if (!can("proposal.approve")) return toast(D.users[S.user].name + " (" + role() + ") can't approve.");
    if (!ev.ok) { audit("proposal.blocked", S.tid + ":" + pid, { reasons: ev.reasons }); return toast("Code blocked it: " + ev.reasons[0]); }
    var before = T.truth;
    T.cfg = ev.cfg; T.history.push({ version: T.cfg.version, by: S.user, why: p.title, cfg: T.cfg });
    T.status[pid] = { status: "approved", by: S.user, version: T.cfg.version };
    audit("proposal.approve", S.tid + ":" + pid, { version: T.cfg.version });
    recompute(S.tid);
    toast("Config v" + T.cfg.version + " is live. " + fmt(T.t.orders.length) + " orders re-resolved: credited right " + fmt(before.accuracy, 1) + "% → " + fmt(T.truth.accuracy, 1) + "%, channel accuracy " + fmt(100 - before.misallocated, 1) + "% → " + fmt(100 - T.truth.misallocated, 1) + "%.");
    render();
  }
  function reject(pid, note) {
    var T = cur();
    if (!note) return toast("Say why: the learner reads rejections.");
    T.status[pid] = { status: "rejected", by: S.user, note: note };
    audit("proposal.reject", S.tid + ":" + pid, { note: note });
    S.reject = null; toast("Rejected. Logged with your reason."); render();
  }
  function revert(v) {
    var T = cur(), h = T.history.filter(function (x) { return x.version === v; })[0];
    var nv = T.cfg.version + 1; T.cfg = JSON.parse(JSON.stringify(h.cfg)); T.cfg.version = nv;
    T.history.push({ version: nv, by: S.user, why: "revert to v" + v, cfg: T.cfg });
    audit("config.revert", S.tid, { to: v, version: nv }); recompute(S.tid);
    toast("Reverted: config v" + nv + " = v" + v + ". Accuracy now " + T.truth.accuracy + "%."); render();
  }

  /* ------------------------------------------------------------ render */
  var VIEWS = { truth: vTruth, orders: vOrders, identity: vIdentity, signals: vSignals, learning: vLearning, admin: vAdmin };
  function render() { chrome(); $("#view").innerHTML = VIEWS[S.view](); }
  function route() { var v = (location.hash || "#truth").slice(1); S.view = VIEWS[v] ? v : "truth"; S.thr = null; render(); window.scrollTo(0, 0); }
  window.addEventListener("hashchange", route);
  $("#tenantSel").addEventListener("change", function (e) { S.tid = e.target.value; var us = usersFor(S.tid); S.user = us.filter(function (u) { return D.users[u].memberships[S.tid] === "owner"; })[0] || us[0]; S.reject = null; render(); });
  $("#userSel").addEventListener("change", function (e) { S.user = e.target.value; S.reject = null; render(); });
  document.addEventListener("click", function (e) {
    var b = e.target.closest("[data-order],[data-gorder],[data-approve],[data-reject],[data-rejectok],[data-cancel],[data-revert],[data-retry],[data-obstep]");
    if (!b) return;
    if (b.dataset.order) { S.order[S.tid] = b.dataset.order; render(); }
    else if (b.dataset.gorder) { S.gorder[S.tid] = b.dataset.gorder; S.thr = null; if (S.view === "identity") { e.preventDefault(); render(); } }
    else if (b.dataset.approve) approve(b.dataset.approve);
    else if (b.dataset.reject) { S.reject = b.dataset.reject; render(); var n = document.getElementById("rejnote"); if (n) n.focus(); }
    else if (b.dataset.rejectok) reject(b.dataset.rejectok, ($("#rejnote").value || "").trim());
    else if (b.dataset.cancel) { S.reject = null; render(); }
    else if (b.dataset.revert) revert(+b.dataset.revert);
    else if (b.dataset.retry) { var T = cur(); if (!can("job.retry")) return toast("Only an owner or the operator can retry jobs."); T.jobs[b.dataset.retry] = true; audit("job.retry", "job:" + b.dataset.retry); toast("Job " + b.dataset.retry + " retried and done."); render(); }
    else if (b.dataset.obstep) obRun(b.dataset.obstep);
  });
  document.addEventListener("input", function (e) {
    if (e.target.id === "oq") { S.filter.q = e.target.value; var pos = e.target.selectionStart; render(); var q = $("#oq"); q.focus(); q.setSelectionRange(pos, pos); }
    if (e.target.id === "thr") { S.thr = +e.target.value; render(); var t = $("#thr"); if (t) t.focus(); }
  });
  document.addEventListener("change", function (e) {
    if (e.target.id === "orule") { S.filter.rule = e.target.value; render(); }
    if (e.target.id === "och") { S.filter.ch = e.target.value; render(); }
  });
  route();
})();
