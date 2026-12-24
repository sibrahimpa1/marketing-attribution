/* Arbiter's resolver, scoring, backtest and guard for the browser: the same code as
   arbiter/resolve.py and arbiter/score.py, line for line. tests/test_parity.py runs both on the same
   orders and configs and requires identical credit, rules, backtests and guard decisions. */
(function (root) {
  "use strict";
  var SURVEY = {}, CHANNELS = [], G = {};
  var RULES = ["code", "survey", "claim", "click", "view", "baseline"];
  var CLAIM_CHANNEL = { meta: "meta", google: "google", reddit: "reddit", klaviyo: "email", impact: "affiliate", creators: "creator" };

  function init(D) { SURVEY = D.survey_options; CHANNELS = D.channels; G = D.guard; }
  function r3(x) { return Math.floor(x * 1000 + 0.5) / 1000; }
  function r1(x) { return Math.floor(x * 1000 + 0.5) / 10; }
  function d1(x) { return Math.floor(x * 10 + 0.5) / 10; }
  function byAge(a, b) { return a.age - b.age || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0); }
  function h1(age) { return String(Math.round(age * 24 * 10) / 10); }

  function split(cfg) {
    var s = cfg.baseline_split, keys = Object.keys(s).sort(), tot = 0, out = {};
    if (!keys.length) return { organic: 1.0 };
    keys.forEach(function (k) { tot += s[k]; });
    keys.forEach(function (k) { out[k] = s[k] / tot; });
    return out;
  }

  function surveyChannel(o, usable) {
    var s = o.survey;
    if (!s) return [null, null];
    var m = SURVEY[s.a];
    if (m === "?google") {
      var paid = usable.filter(function (e) { return e.k === "click" && e.ch === "google" && !e.brand; });
      return paid.length ? ["google", "said Google search and clicked a non-brand Google ad"] : ["organic", "said Google search, with no non-brand ad click: organic search"];
    }
    if (m === "?text") return s.ch ? [s.ch, 'free text "' + s.text + '", read as ' + s.ch] : [null, null];
    return [m, 'answered "' + s.a + '"'];
  }

  function resolve(o, cfg, maskSurvey) {
    var x = maskSurvey ? null : cfg.rulings[o.id], c = {};
    if (x) {
      c[x.ch] = 1.0;
      return { credit: c, rule: "ruling", conf: 0.9, steps: [{ rule: "ruling", out: "won", why: "ruled in " + x["case"] }].concat(RULES.map(function (r) { return { rule: r, out: "not reached", why: "" }; })) };
    }
    var r = hierarchy(o, cfg, maskSurvey);
    for (var i = 0; i < cfg.precedents.length; i++) {
      var p = cfg.precedents[i];
      if (applies(p, o, r, cfg)) {
        c[p.credit] = 1.0;
        return { credit: c, rule: "precedent", conf: 0.7, steps: r.steps.map(function (s) { return s.out === "won" ? { rule: s.rule, out: "overruled", why: s.why } : s; })
          .concat([{ rule: "precedent", out: "won", why: p.id + ": " + describe(p) }]) };
      }
    }
    return r;
  }

  function applies(p, o, r, cfg) {
    var over = p.over, ev = p.ev;
    if (r.rule !== over.rule || (over.ch && !(over.ch in r.credit)) || (over.code && o.code !== over.code)) return false;
    return o.ev.some(function (e) {
      return e.k === "click" && e.ch === ev.ch && !e.brand && !e.flow && (!ev.partner || e.partner === ev.partner) && e.age <= ev.days && e.age <= cfg.lookback_days && e.conf >= cfg.identity_threshold;
    });
  }

  function describe(p) {
    var over = p.over, ev = p.ev;
    var lost = { code: "the code " + over.code, click: "the last click (" + over.ch + ")", view: "a view (" + over.ch + ")", baseline: "the baseline" }[over.rule];
    return (ev.partner || "any " + ev.ch) + " click within " + ev.days + (ev.days === 1 ? " day" : " days") + " beats " + lost;
  }

  function hierarchy(o, cfg, maskSurvey) {
    var steps = [];
    var usable = o.ev.filter(function (e) { return e.conf >= cfg.identity_threshold && e.age <= cfg.lookback_days; });
    var dropped = o.ev.length - usable.length;
    function done(rule, credit, why, conf) {
      steps.push({ rule: rule, out: "won", why: why });
      RULES.slice(RULES.indexOf(rule) + 1).forEach(function (r) { steps.push({ rule: r, out: "not reached", why: "" }); });
      var c = {};
      Object.keys(credit).forEach(function (k) { if (credit[k] > 0) c[k] = r3(credit[k]); });
      return { credit: c, rule: rule, conf: r3(conf), steps: steps };
    }
    // 1. code
    var code = o.code;
    if (code && cfg.leaked_codes.indexOf(code) >= 0) steps.push({ rule: "code", out: "demoted", why: code + " is on this tenant's leaked-code list: it proves a discount, not a referral" });
    else if (code) { var cc = {}; cc[o.code_ch] = 1.0; return done("code", cc, "unique code " + code + " belongs to " + o.code_owner, 0.97); }
    else steps.push({ rule: "code", out: "absent", why: "no partner code at checkout" });
    // 2. survey
    var s = o.survey;
    if (s && maskSurvey) steps.push({ rule: "survey", out: "held out", why: "answer hidden for the backtest" });
    else if (s && cfg.survey_trust) {
      var sc = surveyChannel(o, usable);
      if (sc[0]) { var c2 = {}; c2[sc[0]] = 1.0; return done("survey", c2, sc[1], 0.8); }
      steps.push({ rule: "survey", out: "unclear", why: 'answer "' + s.a + '" names no channel' });
    } else steps.push({ rule: "survey", out: "absent", why: "no post-purchase survey answer" });
    // 3. claims
    for (var i = 0; i < cfg.claims_as_evidence.length; i++) {
      var p = cfg.claims_as_evidence[i];
      if (o.cl.indexOf(p) >= 0) { var c3 = {}; c3[CLAIM_CHANNEL[p]] = 1.0; return done("claim", c3, p + " claims this order", 0.5); }
    }
    steps.push({ rule: "claim", out: o.cl.length ? "ignored" : "absent", why: o.cl.length ? "claimed by " + o.cl.join(", ") + "; claims are checked, never used as evidence" : "no platform claims it" });
    // 4. clicks
    var clicks = usable.filter(function (e) { return e.k === "click"; }), notes = [];
    if (cfg.brand_is_navigation) {
      var brand = clicks.filter(function (e) { return e.brand; });
      if (brand.length) {
        clicks = clicks.filter(function (e) { return !e.brand; });
        notes.push(brand.length + " branded search click" + (brand.length > 1 ? "s" : "") + " treated as navigation");
      }
    }
    if (cfg.email_flow_defers) {
      var flows = clicks.filter(function (e) { return e.flow; });
      if (flows.length) {
        var earlier = clicks.filter(function (e) { return !e.flow && e.ch !== "email" && e.age <= cfg.email_flow_window_days; });
        if (earlier.length) {
          clicks = clicks.filter(function (e) { return !e.flow; });
          notes.push("abandoned-checkout email deferred to the click that started the visit");
        }
      }
    }
    if (clicks.length) {
      var w = clicks.slice().sort(byAge)[0];
      var why = "last click: " + w.src + " (" + w.ch + ", " + h1(w.age) + "h before the order, identity " + w.conf + ")";
      if (notes.length) why += "; " + notes.join("; ");
      var c4 = {}; c4[w.ch] = 1.0;
      return done("click", c4, why, 0.75 * w.conf);
    }
    steps.push({ rule: "click", out: "absent", why: notes.length ? notes.join("; ") : "no click linked above the identity threshold" + (dropped ? " (" + dropped + " touches below it)" : "") });
    // 5. views
    var views = usable.filter(function (e) { return e.k === "view" && e.age <= cfg.view_window_days; });
    if (views.length) {
      var v = views.slice().sort(byAge)[0], wt = cfg.view_weight[v.ch] || 0.0;
      if (wt > 0) {
        var sp = split(cfg), credit = {};
        Object.keys(sp).forEach(function (k) { credit[k] = (1.0 - wt) * sp[k]; });
        credit[v.ch] = (credit[v.ch] || 0.0) + wt;
        return done("view", credit, v.ch + " view " + h1(v.age) + "h before the order, at view weight " + wt + (Object.keys(cfg.baseline_split).length ? "; the rest split like unexplained orders" : ""), 0.4);
      }
      steps.push({ rule: "view", out: "ignored", why: v.ch + " views carry no weight for this tenant" });
    } else steps.push({ rule: "view", out: "absent", why: "no view in the window" });
    // 6. baseline
    if (Object.keys(cfg.baseline_split).length) {
      steps.push({ rule: "baseline", out: "won", why: "nothing else qualifies: split the way buyers with no other evidence answered the survey" });
      var spl = split(cfg), bc = {};
      Object.keys(spl).forEach(function (k) { if (spl[k] > 0) bc[k] = r3(spl[k]); });
      return { credit: bc, rule: "baseline", conf: 0.35, steps: steps };
    }
    steps.push({ rule: "baseline", out: "won", why: "nothing else qualifies: organic and direct demand" });
    return { credit: { organic: 1.0 }, rule: "baseline", conf: 0.6, steps: steps };
  }

  function run(orders, cfg, mask) { return orders.map(function (o) { return resolve(o, cfg, !!(mask && mask[o.id])); }); }

  function totals(results) {
    var t = {};
    CHANNELS.forEach(function (c) { t[c] = 0.0; });
    results.forEach(function (r) { Object.keys(r.credit).forEach(function (c) { t[c] += r.credit[c]; }); });
    return t;
  }

  function truth(orders, results) {
    var n = orders.length, acc = 0, tot = totals(results), real = {}, mis = 0;
    orders.forEach(function (o, i) { acc += results[i].credit[o.truth] || 0.0; });
    CHANNELS.forEach(function (c) { real[c] = 0; });
    orders.forEach(function (o) { real[o.truth] += 1; });
    CHANNELS.forEach(function (c) { mis += Math.abs(tot[c] - real[c]); });
    return { accuracy: r1(acc / n), misallocated: r1(mis / (2 * n)) };
  }

  function holdout(orders) { return orders.filter(function (o) { return o.ho && o.survey && SURVEY[o.survey.a].charAt(0) !== "?"; }); }

  function backtest(orders, cfg, tests) {
    var ho = holdout(orders), mask = {};
    ho.forEach(function (o) { mask[o.id] = true; });
    var masked = run(ho, cfg, mask), agree = 0;
    ho.forEach(function (o, i) { agree += masked[i].credit[SURVEY[o.survey.a]] || 0.0; });
    agree = agree / ho.length;
    var full = totals(run(orders, cfg)), geo = [], gsum = 0;
    tests.forEach(function (t) {
      var share = full[t.channel] / orders.length;
      var g = { test: t.id, channel: t.channel, credited: r1(share), measured: r1(t.measured), ci: r1(t.ci), gap: r1(Math.max(0.0, Math.abs(share - t.measured) - t.ci)) };
      geo.push(g); gsum += g.gap;
    });
    return { n: ho.length, agreement: r1(agree), geo: geo, geo_gap: geo.length ? d1(gsum / geo.length) : null };
  }

  function guard(before, after, cfgAfter, kind, linkPrecision) {
    var reasons = [], ok = true;
    if (cfgAfter.claims_as_evidence.length) { ok = false; reasons.push("policy: a platform's own claim is never evidence for its own credit"); }
    after.geo.forEach(function (a, i) {
      var b = before.geo[i];
      if (a.credited > a.measured + G.ceiling && a.credited > b.credited) { ok = false; reasons.push(a.channel + " would get " + a.credited + "% of orders; " + a.test + " measured " + a.measured + "% incremental"); }
    });
    var dAg = d1(after.agreement - before.agreement);
    var dGeo = before.geo_gap === null ? null : d1(after.geo_gap - before.geo_gap);
    if (dAg < -G.max_loss) { ok = false; reasons.push("survey holdout agreement falls " + (-dAg) + " pts (limit " + G.max_loss + ")"); }
    if (dGeo !== null && dGeo > G.max_loss) { ok = false; reasons.push("gap to the geo/lift tests grows " + dGeo + " pts (limit " + G.max_loss + ")"); }
    var gain = dAg >= G.min_gain || (dGeo !== null && dGeo <= -G.min_gain);
    if (!gain) { ok = false; reasons.push("no backtest measure improves by " + G.min_gain + " pts or more"); }
    if (kind === "identity" && (linkPrecision === null || linkPrecision === undefined || linkPrecision < G.min_link_precision)) {
      ok = false; reasons.push("probabilistic links join the same person only " + Math.round((linkPrecision || 0) * 100) + "% of the time (needs " + Math.round(G.min_link_precision * 100) + "%)");
    }
    if (ok) reasons.push("passes: agreement " + (dAg >= 0 ? "+" : "") + dAg + " pts" + (dGeo === null ? "" : ", geo gap " + (dGeo > 0 ? "+" : "") + dGeo + " pts"));
    return { ok: ok, reasons: reasons, d_ag: dAg, d_geo: dGeo };
  }

  function apply(cfg, change) {
    var c = JSON.parse(JSON.stringify(cfg));
    change.forEach(function (op) {
      if (op.path.indexOf("view_weight.") === 0) c.view_weight[op.path.split(".")[1]] = op.value;
      else if (op.op === "add") { if (c[op.path].indexOf(op.value) < 0) c[op.path] = c[op.path].concat([op.value]); }
      else c[op.path] = JSON.parse(JSON.stringify(op.value));
    });
    c.version = cfg.version + 1;
    return c;
  }

  function evaluate(t, cfg, p) {
    var after = apply(cfg, p.change), b = backtest(t.orders, cfg, t.tests), a = backtest(t.orders, after, t.tests);
    var g = guard(b, a, after, p.kind, t.link_audit.precision);
    return { before: b, after: a, ok: g.ok, reasons: g.reasons, d_ag: g.d_ag, d_geo: g.d_geo, cfg: after };
  }

  root.ArbiterEngine = { init: init, applies: applies, describe: describe, byAge: byAge, channels: function () { return CHANNELS; }, survey: function () { return SURVEY; }, guards: function () { return G; }, resolve: resolve, run: run, totals: totals, truth: truth, holdout: holdout, backtest: backtest, guard: guard, apply: apply, evaluate: evaluate, split: split, RULES: RULES, CLAIM_CHANNEL: CLAIM_CHANNEL };
})(typeof window !== "undefined" ? window : globalThis);
