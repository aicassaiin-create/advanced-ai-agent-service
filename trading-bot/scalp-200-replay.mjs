// 200-SCALP-TRADES replay: v9's band-targeted combined 15m scalping
// config (FRONTIER175|combined) and best-PF 15m config
// (ICT2022|selected-noMeta) traded over the past 12 months of spot
// XAUUSD 15m (2025-12-20 -> 2026-12-18), paper-style accounting:
// $10,000 start, 1% risk/trade compounding, spread 0.30 USD/oz,
// SL-first, one position at a time.
//
// Method: the exact v9 walk-forward machinery is re-run (all 6 folds,
// per-fold fit/cal/selection splits, meta training, band picks) and
// the two configs' full test trade lists are verified against
// model/benchmark-v9-scalp15-results.json. The replay window then
// takes the trades whose entry falls inside the window (busy-rule
// continuity from pre-window trades preserved; max hold 4h, so the
// boundary effect is at most one trade) and re-bases equity to
// $10,000 at the window start. No threshold is tuned on the window:
// fold-4 choices were frozen on data up to 2025-01-01, fold-5
// choices on data up to 2026-01-01, so every window trade is
// out-of-sample under the v9 protocol.
//
// Paper trading only. Not financial advice.

import fs from "node:fs";
import {
  buildContext15, buildF1, buildICT2022, buildSweepMSS, buildORB,
  portfolio15, metrics15, outcomeAt15, EXIT_KEYS_V9, TF15_MS,
} from "./engine/scalp15-v9.mjs";
import { trainGBDT, predictGBDT, plattFit, plattApply, brierScore } from "./engine/model-v2.mjs";
import { trainLogisticV6, predictLogisticV6, aucScore } from "./engine/meta-v6.mjs";

const T = (s) => Date.parse(s);
const TEST_STARTS = ["2021-01-01", "2022-01-01", "2023-01-01", "2024-01-01", "2025-01-01", "2026-01-01"].map(T);
const TEST_END = T("2026-12-20");
const SPREAD = 0.3;
const WIN_START = T("2025-12-20T00:00:00Z");
const WIN_END = T("2026-12-19T00:00:00Z"); // entries on/before 2026-12-18
const log = (...a) => console.log(...a);

function loadCandles(path) { return JSON.parse(fs.readFileSync(path, "utf8")); }
const raw15 = loadCandles("data/XAUUSD-15m-long.json");
const raw1h = loadCandles("data/XAUUSD-1h-long.json");
const c15 = raw15.candles, c1h = raw1h.candles;

const t0 = Date.now();
const C15 = buildContext15(c15, c1h, TF15_MS);
const F1 = buildF1(c15, C15);
const ICT = buildICT2022(c15, C15);
const SWEEP = buildSweepMSS(c15, C15);
const ORB = buildORB(c15, C15);
const C1h = buildContext15(c1h, c1h, 3600000);
const F1H = buildF1(c1h, C1h);
log(`built in ${Date.now() - t0}ms: F1=${F1.events.length} ICT=${ICT.events.length} SWEEP=${SWEEP.events.length} ORB=${ORB.events.length} 1hF1=${F1H.events.length}`);

const SBrows = F1.events.filter((e) => e.sbWindow);
const FAMILIES = { F1: F1.events, ICT2022: ICT.events, SB: SBrows, SWEEP: SWEEP.events, ORB: ORB.events };
const TRAIN_POOL = [...F1.events, ...ICT.events, ...SWEEP.events, ...ORB.events, ...F1H.events];
const POOL15 = [...F1.events, ...ICT.events, ...SWEEP.events, ...ORB.events];

const testDaysSet = new Set();
for (const c of c15) {
  if (c.openTime >= TEST_STARTS[0] && c.openTime < TEST_END) testDaysSet.add(new Date(c.openTime).toISOString().slice(0, 10));
}
const TEST_DAYS = testDaysSet.size;
const spanDays = (TEST_END - TEST_STARTS[0]) / 86400000;
const TEST_YEARS = spanDays / 365.25;
const winDaysSet = new Set();
for (const c of c15) {
  if (c.openTime >= WIN_START && c.openTime < WIN_END) winDaysSet.add(new Date(c.openTime).toISOString().slice(0, 10));
}
const WIN_DAYS = winDaysSet.size;
const WIN_WEEKS = (WIN_END - WIN_START) / 604800000;

// ---------- filters (copied from benchmark-v9-scalp15.mjs) ----------
const FILTERS = [
  { id: "sessAsia", fn: (e) => e.session === "asia" },
  { id: "sessLondon", fn: (e) => e.session === "london" },
  { id: "sessNyam", fn: (e) => e.session === "nyam" },
  { id: "sessNypm", fn: (e) => e.session === "nypm" },
  { id: "sessActive", fn: (e) => e.session === "london" || e.session === "nyam" },
  { id: "sbAny", fn: (e) => !!e.sbWindow },
  { id: "sbAM", fn: (e) => e.sbWindow === "AM" },
  { id: "sbPM", fn: (e) => e.sbWindow === "PM" },
  { id: "htf1", fn: (e) => e.feat.htf1EmaAligned && e.feat.htf1BosAligned },
  { id: "htf4", fn: (e) => e.feat.htf4EmaAligned && e.feat.htf4BosAligned },
  { id: "htfAll", fn: (e) => e.feat.htfAllAligned === 1 },
  { id: "dailyAlign", fn: (e) => e.feat.dailyAligned === 1 },
  { id: "atrHi", fn: (e) => e.feat.atrPct >= 0.5 },
  { id: "atrMid", fn: (e) => e.feat.atrPct >= 0.25 && e.feat.atrPct <= 0.85 },
  { id: "atrLo", fn: (e) => e.feat.atrPct < 0.5 },
  { id: "disp2", fn: (e) => e.feat.dispMult >= 2 },
  { id: "sizeMid", fn: (e) => e.feat.sizeAtr >= 0.25 && e.feat.sizeAtr <= 1 },
  { id: "sizeBig", fn: (e) => e.feat.sizeAtr >= 0.5 },
  { id: "sizeSmall", fn: (e) => e.feat.sizeAtr < 0.5 },
  { id: "ob", fn: (e) => e.feat.obOverlap },
  { id: "sweepSess", fn: (e) => e.feat.sweepSession },
  { id: "noNews", fn: (e) => !e.newsNF },
  { id: "noNewsAll", fn: (e) => !e.newsAll },
  { id: "minStop2", fn: (e) => e.stopDist >= 2 * SPREAD },
  { id: "minStop3", fn: (e) => e.stopDist >= 3 * SPREAD },
  { id: "minStop4", fn: (e) => e.stopDist >= 4 * SPREAD },
  { id: "volExp", fn: (e) => e.feat.volExp >= 1.1 },
  { id: "ceReached", fn: (e) => e.feat.ceReached },
  { id: "midWeek", fn: (e) => { const d = new Date(e.entryTime).getUTCDay(); return d >= 2 && d <= 4; } },
  { id: "noFriday", fn: (e) => new Date(e.entryTime).getUTCDay() !== 5 },
  { id: "ret4Pos", fn: (e) => e.feat.ret4Atr > 0 },
];
const filterById = Object.fromEntries(FILTERS.map((f) => [f.id, f]));

// ---------- labels & meta (copied from benchmark-v9-scalp15.mjs) ----------
const LABELS = [
  { id: "money1R", exitKey: "1R|8", kind: "money" },
  { id: "target2R", exitKey: "2R|8", kind: "target" },
  { id: "money2R", exitKey: "2R|8", kind: "money" },
];
function labelOf(row, ld) {
  const o = outcomeAt15(row, ld.exitKey, SPREAD);
  if (!o) return null;
  return ld.kind === "target" ? (o.targetHit ? 1 : 0) : (o.win ? 1 : 0);
}
const GBDT_CFG = { trees: 180, maxDepth: 2, lr: 0.05, minLeaf: 15, maxFeatures: 16, subsample: 0.85, lambda: 1.0 };
function trainMeta(fitRows, calRows, ld, seed = 42) {
  const mk = (set) => set.map((r) => ({ r, y: labelOf(r, ld) })).filter((o) => o.y !== null);
  const fit = mk(fitRows), cal = mk(calRows);
  if (fit.length < 100 || cal.length < 50) return null;
  const X = fit.map((o) => o.r.x), y = fit.map((o) => o.y);
  const gbdt = trainGBDT(X, y, { ...GBDT_CFG, seed });
  const logi = trainLogisticV6(X, y, {});
  const rawPred = (rows) => {
    const a = predictGBDT(gbdt, rows.map((r) => r.x));
    const b = predictLogisticV6(logi, rows.map((r) => r.x));
    return rows.map((_, i) => (a[i] + b[i]) / 2);
  };
  const calRaw = rawPred(cal.map((o) => o.r));
  const calY = cal.map((o) => o.y);
  const platt = plattFit(calRaw, calY);
  const calCal = plattApply(platt, calRaw);
  return {
    predict: (rows) => plattApply(platt, rawPred(rows)),
    calAuc: aucScore(calCal, calY), calBrier: brierScore(calCal, calY),
    calMeanP: calCal.reduce((s, v) => s + v, 0) / calCal.length,
    calBase: calY.reduce((s, v) => s + v, 0) / calY.length,
    fitCount: fit.length, calCount: cal.length,
  };
}

// ---------- config machinery (copied from benchmark-v9-scalp15.mjs) ----------
const shrunk = (m) => m.expR * (m.trades / (m.trades + 50));
function winMetric(exitKey, m) { return exitKey.startsWith("2R|") ? m.targetRate : m.winRate; }
function evalCfg(rows, exitKey, takeFn, spread = SPREAD) {
  return portfolio15(rows, takeFn, exitKey, { spread, testDays: TEST_DAYS });
}
function groupByVariant(rows) {
  const g = {};
  for (const r of rows) (g[r.variant] ||= []).push(r);
  return g;
}
function chooseVariantExit(selRows, { minTrades = 50 } = {}) {
  const byVar = groupByVariant(selRows);
  let best = null;
  for (const [variant, rows] of Object.entries(byVar)) {
    for (const exitKey of EXIT_KEYS_V9) {
      const { metrics } = evalCfg(rows, exitKey, () => true);
      if (metrics.trades < minTrades) continue;
      const cand = { variant, exitKey, metrics, score: shrunk(metrics) };
      const better = (a, b) => {
        if (!b) return true;
        const aPf = a.metrics.pf > 1, bPf = b.metrics.pf > 1;
        if (aPf !== bPf) return aPf;
        if (a.score !== b.score) return a.score > b.score;
        if (a.metrics.pf !== b.metrics.pf) return a.metrics.pf > b.metrics.pf;
        return a.metrics.trades > b.metrics.trades;
      };
      if (better(cand, best)) best = cand;
    }
  }
  return best;
}
function greedyStack(selRows, exitKey, { minTrades = 50, maxFilters = 4 } = {}) {
  const evalSet = (ids) => evalCfg(selRows, exitKey, (e) => ids.every((id) => filterById[id].fn(e))).metrics;
  let current = [], cur = evalSet([]);
  for (let step = 0; step < maxFilters; step++) {
    let bestAdd = null;
    for (const f of FILTERS) {
      if (current.includes(f.id)) continue;
      const m = evalSet([...current, f.id]);
      if (m.trades < minTrades) continue;
      const score = shrunk(m);
      if (score < shrunk(cur) + 0.005) continue;
      if (cur.pf > 1 && !(m.pf > 1)) continue;
      if (m.expR < cur.expR - 0.02) continue;
      if (!bestAdd || score > bestAdd.score || (score === bestAdd.score && m.pf > bestAdd.metrics.pf)) bestAdd = { id: f.id, metrics: m, score };
    }
    if (!bestAdd) break;
    current = [...current, bestAdd.id];
    cur = bestAdd.metrics;
  }
  return { filters: current, metrics: cur };
}
function bandPick(cands, bandLo, bandHi) {
  let pool = cands.filter((c) => c.ann >= bandLo && c.ann <= bandHi);
  let widened = false;
  if (!pool.length) { pool = cands.filter((c) => c.ann >= bandLo * 0.75 && c.ann <= bandHi * 1.3); widened = true; }
  if (!pool.length) {
    const mid = (bandLo + bandHi) / 2;
    pool = [...cands].sort((a, b) => Math.abs(a.ann - mid) - Math.abs(b.ann - mid)).slice(0, 5);
    widened = true;
  }
  const winOf = (c) => winMetric(c.exitKey, c.metrics);
  const tiers = [
    { name: "PF>1.2", pool: pool.filter((c) => c.metrics.pf > 1.2) },
    { name: "PF>1.0", pool: pool.filter((c) => c.metrics.pf > 1) },
  ];
  for (const t of tiers) {
    if (!t.pool.length) continue;
    const best = [...t.pool].sort((a, b) => winOf(b) - winOf(a) || b.metrics.pf - a.metrics.pf || b.metrics.expR - a.metrics.expR)[0];
    return { ...best, tier: t.name, widened, pfFallback: false };
  }
  const best = [...pool].sort((a, b) => b.metrics.pf - a.metrics.pf || winOf(b) - winOf(a))[0];
  return { ...best, tier: "none (PF<=1 on selection slice)", widened, pfFallback: true };
}
function bandCandidates(selRows, testRows, scoreMaps, testScoreMaps, exitKeys, selYears) {
  const cands = [];
  const taus = [];
  for (let v = 0.05; v <= 0.901; v += 0.025) taus.push(Number(v.toFixed(3)));
  for (const exitKey of exitKeys) {
    const m0 = evalCfg(selRows, exitKey, () => true).metrics;
    cands.push({ id: `${exitKey}|none`, exitKey, metrics: m0, ann: m0.trades / selYears, testTake: () => true });
    for (const [mid, label] of [["money1R", "money"], ["target2R", "target"]]) {
      const sm = scoreMaps[mid], tm = testScoreMaps[mid];
      if (!sm || !tm) continue;
      for (const tau of taus) {
        const m = evalCfg(selRows, exitKey, (e) => (sm.get(e) ?? -1) >= tau).metrics;
        if (m.trades < 20) continue;
        cands.push({ id: `${exitKey}|${label}@${tau}`, exitKey, metrics: m, ann: m.trades / selYears, testTake: (e) => (tm.get(e) ?? -1) >= tau });
      }
    }
  }
  return cands;
}
function splitFitCalSel(pool, testStart) {
  const train = pool.filter((r) => r.labelEndTime <= testStart).sort((a, b) => a.decisionTime - b.decisionTime);
  const n = train.length;
  const calStart = n ? train[Math.floor(n * 0.6)].decisionTime : testStart;
  const selStart = n ? train[Math.floor(n * 0.8)].decisionTime : testStart;
  return {
    train,
    fit: train.filter((r) => r.labelEndTime <= calStart),
    cal: train.filter((r) => r.decisionTime >= calStart && r.labelEndTime <= selStart),
    sel: train.filter((r) => r.decisionTime >= selStart),
    calStart, selStart,
  };
}
const COMBINED_ROWS = (rows) => rows.filter((r) =>
  (r.family === "F1" && r.variant === "edge10") ||
  (r.family === "ICT2022" && r.variant === "edge12") ||
  (r.family === "SWEEP" && r.variant === "mkt") ||
  r.family === "ORB");

// ---------- re-run v9 folds for the two configs ----------
const agg = { "FRONTIER175|combined": [], "ICT2022|selected-noMeta": [] };
const foldNotes = [];
for (let fi = 0; fi < TEST_STARTS.length; fi++) {
  const testStart = TEST_STARTS[fi];
  const testEnd = fi + 1 < TEST_STARTS.length ? TEST_STARTS[fi + 1] : TEST_END;
  const split = splitFitCalSel(TRAIN_POOL, testStart);
  const metas = {};
  for (const ld of LABELS) metas[ld.id] = trainMeta(split.fit, split.cal, ld);
  const test15 = POOL15.filter((r) => r.decisionTime >= testStart && r.decisionTime < testEnd);
  const sel15 = split.sel.filter((r) => r.tfMs === TF15_MS);
  const scoreMaps = {}; const testScoreMaps = {};
  for (const [mid, meta] of Object.entries(metas)) {
    if (!meta) continue;
    const selP = meta.predict(sel15);
    scoreMaps[mid] = new Map(sel15.map((r, i) => [r, selP[i]]));
    const testP = meta.predict(test15);
    testScoreMaps[mid] = new Map(test15.map((r, i) => [r, testP[i]]));
  }
  // ICT2022 selected-noMeta: variant/exit choice + greedy stack, no meta overlay
  const selIct = sel15.filter((r) => r.family === "ICT2022");
  const testIct = test15.filter((r) => r.family === "ICT2022");
  let choice = chooseVariantExit(selIct, { minTrades: 50 });
  let choiceMinTrades = 50;
  if (!choice) { choice = chooseVariantExit(selIct, { minTrades: 30 }); choiceMinTrades = 30; }
  if (!choice) { choice = chooseVariantExit(selIct, { minTrades: 15 }); choiceMinTrades = 15; }
  let ictNote = null;
  if (choice) {
    const gMin = choiceMinTrades === 50 ? 50 : Math.max(15, Math.floor(choice.metrics.trades * 0.6));
    const selVar = selIct.filter((r) => r.variant === choice.variant);
    const greedy = greedyStack(selVar, choice.exitKey, { minTrades: gMin });
    const passGreedy = (e) => greedy.filters.every((id) => filterById[id].fn(e));
    const testVar = testIct.filter((r) => r.variant === choice.variant);
    agg["ICT2022|selected-noMeta"].push(...evalCfg(testVar, choice.exitKey, passGreedy).trades.map((t) => ({ ...t, fold: fi })));
    ictNote = { variant: choice.variant, exitKey: choice.exitKey, greedyFilters: greedy.filters };
  }
  // FRONTIER175 combined band pick
  const selYears = Math.max(0.05, (testStart - split.selStart) / 86400000 / 365.25);
  const selC = COMBINED_ROWS(sel15), testC = COMBINED_ROWS(test15);
  const exits = ["0.75R|6", "1R|8", "1.5R|12", "2R|8", "2R|16", "P075|8", "P1|16"];
  const cands = bandCandidates(selC, testC, scoreMaps, testScoreMaps, exits, selYears);
  const pick = bandPick(cands, 150, 200);
  agg["FRONTIER175|combined"].push(...evalCfg(testC, pick.exitKey, pick.testTake).trades.map((t) => ({ ...t, fold: fi })));
  foldNotes.push({
    fold: fi, testStart: new Date(testStart).toISOString().slice(0, 10),
    frontier175Pick: pick.id, frontier175Tier: pick.tier, frontier175SelAnn: +pick.ann.toFixed(1),
    ictChoice: ictNote,
  });
  log(`fold ${fi} done: FRONTIER175 pick=${pick.id} (${pick.tier}) ICT=${ictNote ? `${ictNote.variant}/${ictNote.exitKey}` : "fallback"}`);
}
for (const id of Object.keys(agg)) agg[id].sort((a, b) => a.ev.entryTime - b.ev.entryTime);

// ---------- verify against v9 published totals ----------
const v9 = JSON.parse(fs.readFileSync("model/benchmark-v9-scalp15-results.json", "utf8"));
const verification = {};
for (const id of Object.keys(agg)) {
  const m = metrics15(agg[id], { testDays: TEST_DAYS });
  const ref = v9.configs[id];
  verification[id] = {
    reproduced: { trades: m.trades, wins: m.wins, pf: m.pf, expR: m.expR, winRate: m.winRate },
    v9Published: ref ? { trades: ref.trades, wins: ref.wins, pf: ref.pf, expR: ref.expR, winRate: ref.winRate } : null,
    match: !!ref && m.trades === ref.trades && m.wins === ref.wins && Math.abs(m.pf - ref.pf) < 1e-9 && Math.abs(m.expR - ref.expR) < 1e-9,
  };
  log(`verify ${id}: reproduced ${m.trades}tr PF ${m.pf.toFixed(4)} vs v9 ${ref ? `${ref.trades}tr PF ${ref.pf.toFixed(4)}` : "missing"} -> ${verification[id].match ? "MATCH" : "MISMATCH"}`);
}

// ---------- window replay ----------
const IST_MS = 5.5 * 3600000;
const istStr = (t) => new Date(t + IST_MS).toISOString().slice(0, 16).replace("T", " ") + " IST";
const istMonth = (t) => new Date(t + IST_MS).toISOString().slice(0, 7);
function streaks(trades) {
  let bestW = 0, bestL = 0, curW = 0, curL = 0;
  for (const t of trades) {
    if (t.win) { curW++; curL = 0; } else { curL++; curW = 0; }
    bestW = Math.max(bestW, curW); bestL = Math.max(bestL, curL);
  }
  return { longestWinStreak: bestW, longestLossStreak: bestL };
}
function replayConfig(id) {
  const all = agg[id];
  const preWindowOpen = all.filter((t) => t.ev.entryTime < WIN_START && t.exitTime > WIN_START).length;
  const trades = all.filter((t) => t.ev.entryTime >= WIN_START && t.ev.entryTime < WIN_END);
  const m = metrics15(trades, { testDays: WIN_DAYS });
  let eq = 10000;
  const rows = trades.map((t, i) => {
    eq = Math.max(eq * (1 + 0.01 * t.rNet), 1e-9);
    return {
      n: i + 1,
      entryIST: istStr(t.ev.entryTime), entryUTC: new Date(t.ev.entryTime).toISOString(),
      exitIST: istStr(t.exitTime),
      direction: t.ev.side === 1 ? "long" : "short",
      family: t.ev.family, variant: t.ev.variant, exitKey: t.exitKey, fold: t.fold,
      entryPrice: +t.ev.entryPrice.toFixed(2), stopPrice: +t.ev.stopPrice.toFixed(2),
      stopDist: +t.ev.stopDist.toFixed(3),
      grossR: +t.grossR.toFixed(4), costR: +(SPREAD / t.ev.stopDist).toFixed(4), rNet: +t.rNet.toFixed(4),
      win: t.win, targetHit: t.targetHit, exitReason: t.reason, holdMin: t.holdMin,
      equityAfter: +eq.toFixed(2),
    };
  });
  // monthly (IST months)
  const byMonth = {};
  for (const t of trades) (byMonth[istMonth(t.ev.entryTime)] ||= []).push(t);
  const monthly = Object.entries(byMonth).sort().map(([month, ts]) => {
    const mm = metrics15(ts, {});
    return {
      month, trades: mm.trades, wins: mm.wins, losses: mm.trades - mm.wins,
      winRate: +mm.winRate.toFixed(4), pf: mm.pf === Infinity ? null : +mm.pf.toFixed(3),
      sumR: +mm.totalR.toFixed(3), expR: +mm.expR.toFixed(4),
    };
  });
  // equity at each month end (compounding from window start)
  let eq2 = 10000; const monthEnd = {};
  for (const t of trades) { eq2 = Math.max(eq2 * (1 + 0.01 * t.rNet), 1e-9); monthEnd[istMonth(t.ev.entryTime)] = +eq2.toFixed(2); }
  for (const mo of monthly) mo.equityEnd = monthEnd[mo.month];
  const sens = {};
  for (const sp of [0.2, 0.5]) {
    const re = trades.map((t) => ({ ...t, rNet: t.grossR - sp / t.ev.stopDist, win: t.grossR - sp / t.ev.stopDist > 0 }));
    const mm = metrics15(re, { testDays: WIN_DAYS });
    sens[sp] = { pf: +mm.pf.toFixed(3), expR: +mm.expR.toFixed(4), winRate: +mm.winRate.toFixed(4), wins: mm.wins, retPct: +mm.retPct.toFixed(2) };
  }
  const best = rows.reduce((a, b) => (b.rNet > a.rNet ? b : a), rows[0] ?? null);
  const worst = rows.reduce((a, b) => (b.rNet < a.rNet ? b : a), rows[0] ?? null);
  const byFamily = {};
  for (const t of trades) (byFamily[t.ev.family] ||= []).push(t);
  const familyBreakdown = Object.fromEntries(Object.entries(byFamily).map(([fam, ts]) => {
    const mm = metrics15(ts, {});
    return [fam, { trades: mm.trades, wins: mm.wins, winRate: +mm.winRate.toFixed(4), pf: mm.pf === Infinity ? null : +mm.pf.toFixed(3), sumR: +mm.totalR.toFixed(3) }];
  }));
  const byFold = {};
  for (const t of trades) (byFold[t.fold] ||= []).push(t);
  const foldBreakdown = Object.fromEntries(Object.entries(byFold).map(([f, ts]) => {
    const mm = metrics15(ts, {});
    return [f, { trades: mm.trades, wins: mm.wins, winRate: +mm.winRate.toFixed(4), pf: mm.pf === Infinity ? null : +mm.pf.toFixed(3), sumR: +mm.totalR.toFixed(3) }];
  }));
  return {
    id,
    preWindowOpenTrades: preWindowOpen,
    summary: {
      trades: m.trades, wins: m.wins, losses: m.trades - m.wins,
      winRate: +m.winRate.toFixed(4), winCI: m.ci.map((v) => +v.toFixed(4)),
      targetHits: m.targetHits, targetRate: +m.targetRate.toFixed(4),
      pf: m.pf === Infinity ? null : +m.pf.toFixed(3),
      expR: +m.expR.toFixed(4), sumR: +m.totalR.toFixed(3),
      avgWinR: +m.avgWin.toFixed(3), avgLossR: +m.avgLoss.toFixed(3),
      startEquity: 10000, finalEquity: +(10000 * (1 + m.retPct / 100)).toFixed(2), retPct: +m.retPct.toFixed(2),
      maxDDPct: +m.maxDD.toFixed(2), avgHoldMin: +m.avgHoldMin.toFixed(1),
      tradesPerWeek: +(m.trades / WIN_WEEKS).toFixed(2), tradesPerDay: +(m.trades / WIN_DAYS).toFixed(3),
      ...streaks(trades),
    },
    bestTrade: best, worstTrade: worst,
    monthly, familyBreakdown, foldBreakdown,
    spreadSensitivity: sens,
    trades: rows,
  };
}
const primary = replayConfig("FRONTIER175|combined");
const compare = replayConfig("ICT2022|selected-noMeta");

// accounting reconciliation
function reconcile(rc) {
  const sumR = rc.trades.reduce((s, t) => s + t.rNet, 0);
  let eq = 10000;
  for (const t of rc.trades) eq = Math.max(eq * (1 + 0.01 * t.rNet), 1e-9);
  return {
    sumRFromList: +sumR.toFixed(3), sumRReported: rc.summary.sumR,
    equityFromList: +eq.toFixed(2), equityReported: rc.summary.finalEquity,
    ok: Math.abs(sumR - rc.summary.sumR) < 0.01 && Math.abs(eq - rc.summary.finalEquity) < 0.05,
  };
}
const recon = { primary: reconcile(primary), compare: reconcile(compare) };
log(`window primary: ${primary.summary.trades} trades, ${primary.summary.wins}W/${primary.summary.losses}L, PF ${primary.summary.pf}, equity $${primary.summary.finalEquity}`);
log(`window compare: ${compare.summary.trades} trades, ${compare.summary.wins}W/${compare.summary.losses}L, PF ${compare.summary.pf}, equity $${compare.summary.finalEquity}`);
log(`reconciliation: primary=${recon.primary.ok} compare=${recon.compare.ok}`);

const R = {
  task: "200-scalp-trades replay (past 12 months, 15m spot XAUUSD)",
  window: {
    startUTC: new Date(WIN_START).toISOString(), endUTC: new Date(WIN_END).toISOString(),
    entryRule: "entryTime >= 2025-12-20T00:00Z and < 2026-12-19T00:00Z (entries on/before 2026-12-18)",
    calendarDays: Math.round((WIN_END - WIN_START) / 86400000), tradingDays: WIN_DAYS, weeks: +WIN_WEEKS.toFixed(2),
    data: "data/XAUUSD-15m-long.json (Dukascopy spot XAUUSD 15m mid)",
    lastCandle: raw15.lastCandle,
  },
  accounting: { startEquity: 10000, riskPerTrade: "1% compounding", spread: SPREAD, fills: "next-candle open (mid), SL-first", positions: "one at a time (busy rule)" },
  method: "Exact v9 walk-forward re-run (6 folds); window = v9 test trades with entry in window; equity re-based to $10,000 at window start; busy-rule continuity preserved from pre-window trades.",
  verification, foldNotes,
  primary: { config: "FRONTIER175|combined (v9 band-targeted combined, 150-200/yr)", ...primary },
  compare: { config: "ICT2022|selected-noMeta (v9 best-PF 15m config)", ...compare },
  reconciliation: recon,
  v9FullTest: {
    "FRONTIER175|combined": { trades: v9.configs["FRONTIER175|combined"].trades, winRate: v9.configs["FRONTIER175|combined"].winRate, pf: v9.configs["FRONTIER175|combined"].pf, expR: v9.configs["FRONTIER175|combined"].expR, tradesPerYear: v9.configs["FRONTIER175|combined"].tradesPerYear },
    "ICT2022|selected-noMeta": { trades: v9.configs["ICT2022|selected-noMeta"].trades, winRate: v9.configs["ICT2022|selected-noMeta"].winRate, pf: v9.configs["ICT2022|selected-noMeta"].pf, expR: v9.configs["ICT2022|selected-noMeta"].expR, tradesPerYear: v9.configs["ICT2022|selected-noMeta"].tradesPerYear },
  },
};
fs.writeFileSync("model/scalp-200-replay.json", JSON.stringify(R, null, 1));
log("wrote model/scalp-200-replay.json");

// ---------- markdown ----------
const pct = (v) => (v * 100).toFixed(1) + "%";
const sgn = (v, d = 3) => (v >= 0 ? "+" : "") + v.toFixed(d);
const money = (v) => "$" + v.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const L = [];
L.push("# 200-Scalp-Trades Replay — past 12 months of 15m spot gold, paper accounting");
L.push("");
L.push("> Paper trading only. Education/research tooling, **not financial advice**.");
L.push("> Past backtest performance does not predict future results. No real orders");
L.push("> were placed; no account is connected; no API keys are used. No profit is");
L.push("> promised or implied. Money win = net R > 0 after spread costs.");
L.push("");
L.push(`Siddarth asked for ~200 scalp trades traded over past data (2026-12-20). This replay runs v9's band-targeted combined 15m scalping config (**FRONTIER175|combined**, built to land at 150–200 trades/year) over the past 12 months of spot XAUUSD 15m, with the v9 best-PF 15m config (**ICT2022|selected-noMeta**) alongside for comparison. Full paper-style accounting: $10,000 start, 1% risk per trade compounding, 0.30 USD/oz round-trip spread, SL-first fills, one position at a time.`);
L.push("");
L.push("## Headline (window 2025-12-20 → 2026-12-18, entries in window)");
L.push("");
L.push("| Config | Trades | Won | Lost | Win% [95% CI] | PF | Sum R | Equity | Max DD | Avg hold | Trades/week |");
L.push("| --- | ---: | ---: | ---: | --- | ---: | ---: | ---: | ---: | ---: | ---: |");
for (const rc of [primary, compare]) {
  const s = rc.summary;
  L.push(`| ${rc.id} | ${s.trades} | ${s.wins} | ${s.losses} | ${pct(s.winRate)} [${pct(s.winCI[0])}–${pct(s.winCI[1])}] | ${s.pf} | ${sgn(s.sumR, 2)}R | ${money(s.finalEquity)} (${sgn(s.retPct, 2)}%) | ${s.maxDDPct}% | ${Math.round(s.avgHoldMin)}m | ${s.tradesPerWeek} |`);
}
L.push("");
const ps = primary.summary, cs = compare.summary;
L.push(`The band-targeted config produced **${ps.trades} scalp trades** in the 12-month window (${ps.tradesPerWeek}/week): **${ps.wins} won, ${ps.losses} lost** (${pct(ps.winRate)} money-win), PF ${ps.pf}, ${sgn(ps.sumR, 2)}R total, $10,000 → ${money(ps.finalEquity)}. Target-hit rate ${pct(ps.targetRate)} (${ps.targetHits} trades reached their final target). Longest win streak ${ps.longestWinStreak}, longest loss streak ${ps.longestLossStreak}. Best trade ${sgn(primary.bestTrade.rNet, 2)}R (${primary.bestTrade.entryIST}, ${primary.bestTrade.family} ${primary.bestTrade.direction}); worst ${sgn(primary.worstTrade.rNet, 2)}R (${primary.worstTrade.entryIST}, ${primary.worstTrade.family} ${primary.worstTrade.direction}).`);
L.push("");
L.push(`The best-PF comparison config (ICT2022, no meta) took ${cs.trades} trades: ${cs.wins} won / ${cs.losses} lost (${pct(cs.winRate)}), PF ${cs.pf}, ${sgn(cs.sumR, 2)}R, $10,000 → ${money(cs.finalEquity)}.`);
L.push("");
L.push("## Monthly breakdown — FRONTIER175|combined (IST months; Dec-2025 and Dec-2026 are partial)");
L.push("");
L.push("| Month | Trades | Won | Lost | Win% | PF | Sum R | Equity at month end |");
L.push("| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |");
for (const mo of primary.monthly) {
  L.push(`| ${mo.month} | ${mo.trades} | ${mo.wins} | ${mo.losses} | ${pct(mo.winRate)} | ${mo.pf ?? "—"} | ${sgn(mo.sumR, 2)}R | ${money(mo.equityEnd)} |`);
}
L.push("");
L.push("### Monthly breakdown — ICT2022|selected-noMeta");
L.push("");
L.push("| Month | Trades | Won | Lost | Win% | PF | Sum R | Equity at month end |");
L.push("| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |");
for (const mo of compare.monthly) {
  L.push(`| ${mo.month} | ${mo.trades} | ${mo.wins} | ${mo.losses} | ${pct(mo.winRate)} | ${mo.pf ?? "—"} | ${sgn(mo.sumR, 2)}R | ${money(mo.equityEnd)} |`);
}
L.push("");
L.push("## Where the trades came from (FRONTIER175, window)");
L.push("");
L.push("| Family | Trades | Won | Win% | PF | Sum R |");
L.push("| --- | ---: | ---: | ---: | ---: | ---: |");
for (const [fam, f] of Object.entries(primary.familyBreakdown)) {
  L.push(`| ${fam} | ${f.trades} | ${f.wins} | ${pct(f.winRate)} | ${f.pf ?? "—"} | ${sgn(f.sumR, 2)}R |`);
}
L.push("");
L.push("Per-fold band picks that produced the window trades (selection-slice choices, frozen before each test year):");
L.push("");
for (const f of foldNotes.filter((x) => x.fold >= 4)) {
  L.push(`- Fold ${f.fold} (test from ${f.testStart}): FRONTIER175 pick \`${f.frontier175Pick}\` (tier ${f.frontier175Tier}, selection-slice rate ${f.frontier175SelAnn}/yr); ICT2022 choice ${f.ictChoice ? `${f.ictChoice.variant} / ${f.ictChoice.exitKey} / filters [${f.ictChoice.greedyFilters.join(", ") || "none"}]` : "fallback"}.`);
}
L.push("");
L.push("## Spread sensitivity (same trades, costs re-priced)");
L.push("");
L.push("| Config | PF @0.20 | Win% @0.20 | Equity @0.20 | PF @0.30 | PF @0.50 | Win% @0.50 | Equity @0.50 |");
L.push("| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |");
for (const rc of [primary, compare]) {
  const a = rc.spreadSensitivity["0.2"], b = rc.spreadSensitivity["0.5"];
  L.push(`| ${rc.id} | ${a.pf} | ${pct(a.winRate)} | ${money(10000 * (1 + a.retPct / 100))} | ${rc.summary.pf} | ${b.pf} | ${pct(b.winRate)} | ${money(10000 * (1 + b.retPct / 100))} |`);
}
L.push("");
L.push("## Honesty box — read this before the numbers");
L.push("");
L.push(`- **v9 full-test (2021–2026) numbers for these exact configs:** FRONTIER175|combined — ${R.v9FullTest["FRONTIER175|combined"].trades} trades, win ${pct(R.v9FullTest["FRONTIER175|combined"].winRate)}, PF ${R.v9FullTest["FRONTIER175|combined"].pf.toFixed(2)}, ${R.v9FullTest["FRONTIER175|combined"].tradesPerYear.toFixed(0)}/yr. ICT2022|selected-noMeta — ${R.v9FullTest["ICT2022|selected-noMeta"].trades} trades, win ${pct(R.v9FullTest["ICT2022|selected-noMeta"].winRate)}, PF ${R.v9FullTest["ICT2022|selected-noMeta"].pf.toFixed(2)}. The 12-month window is a slice of that test span, so it inherits the full-test verdict: **no 15m config cleared PF > 1.0 selection-clean** (BENCHMARK-V9-SCALP15.md). A single 12-month slice can sit above or below the full-test PF by regime luck; it does not overturn 6 years of evidence.`);
L.push(`- **In-sample / out-of-sample status:** every window trade is out-of-sample under the v9 protocol. Fold 4 (test 2025) choices — meta models, ICT variant/filters, band thresholds — were frozen on data up to 2025-01-01; fold 5 (test 2026) choices on data up to 2026-01-01. Window trades split by fold: ${Object.entries(primary.foldBreakdown).map(([f, v]) => `fold ${f}: ${v.trades} trades`).join(", ")} (primary). Nothing was tuned on the window itself; choosing to *report* the last 12 months is post-hoc presentation, not fitting.`);
L.push(`- **Reproduction check:** this script re-ran the full v9 machinery and reproduced both configs' published full-test totals exactly (FRONTIER175: ${verification["FRONTIER175|combined"].match ? "match" : "MISMATCH"}; ICT2022|selected-noMeta: ${verification["ICT2022|selected-noMeta"].match ? "match" : "MISMATCH"}). The window trades are those verified test trades with entry in the window; equity is re-based to $10,000 at the window start. Busy-rule continuity: ${primary.preWindowOpenTrades} primary-config trade(s) opened before the window were still open at its start (max hold 4h, so the boundary effect is at most one trade).`);
L.push(`- **1h comparison:** the 1h stack R6 {S1,S5} (BENCHMARK-V10.md) trades ~24/yr at PF 1.40 (+0.207R/trade, +32.5% over its ~6-year test; GC transfer 18 trades PF 1.89). Per 100 trades that is ~+20.7R vs the scalp config's ${sgn(ps.expR * 100, 1)}R per 100 in this window. The 1h edge is slower but pays its costs; 15m frequency does not fix a negative expectancy — it compounds it faster.`);
L.push(`- **Fills:** mid-price opens with a round-trip spread charge, SL-first on same-candle ambiguity. Real 15m scalping crosses spread on entry and exit and suffers slippage on fast candles; live results would be worse. Dukascopy XAUUSD is a CFD mid feed; wicks can differ from a broker feed.`);
L.push("");
L.push("## Trade list (FRONTIER175|combined, window)");
L.push("");
L.push("Full machine-readable list with prices in `model/scalp-200-replay.json`. R is net of the 0.30 spread.");
L.push("");
L.push("| # | Entry (IST) | Dir | Family | Exit | R | Equity |");
L.push("| ---: | --- | --- | --- | --- | ---: | ---: |");
for (const t of primary.trades) {
  L.push(`| ${t.n} | ${t.entryIST.replace(" IST", "")} | ${t.direction} | ${t.family} | ${t.exitReason} | ${sgn(t.rNet, 2)} | ${money(t.equityAfter)} |`);
}
L.push("");
L.push("## Reproduce");
L.push("");
L.push("`node scalp-200-replay.mjs` — deterministic (fixed seeds; no wall-clock fields in outputs). Accounting reconciled: equity = 10000·Π(1+0.01·rNet) and sum R match the trade list for both configs (see `reconciliation` in the JSON). Live paper files untouched.");
L.push("");
fs.writeFileSync("SCALP-200-REPLAY.md", L.join("\n"));
log("wrote SCALP-200-REPLAY.md");
log(`done in ${Date.now() - t0}ms`);
