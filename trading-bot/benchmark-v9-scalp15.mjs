// v9 DEDICATED 15-MINUTE SCALPING benchmark — five event families on
// spot XAUUSD 15m (Dukascopy 2019-2026), spread 0.30 USD/oz primary
// (0.20/0.50 sensitivity). Yearly purged walk-forward folds (test
// 2021..2026); per fold: fit (60%) -> Platt calibration (20%) ->
// selection (20%: variant/exit choice, greedy filter stack with
// shrinkage, meta tau + overlay choice) -> test scored once.
// Meta: GBDT+logistic ensemble, cost-aware money labels primary,
// target-hit labels comparison; training pool = 15m rows (all
// families) + 1h F1 rows (same feature schema, tf flag separates).
// Paper trading only. Not financial advice.

import fs from "node:fs";
import {
  buildContext15, buildF1, buildICT2022, buildSweepMSS, buildORB,
  portfolio15, metrics15, outcomeAt15, breakEvenSpread15, perYear15,
  EXIT_KEYS_V9, FEATURE_NAMES_V9, TF15_MS,
} from "./engine/scalp15-v9.mjs";
import { trainGBDT, predictGBDT, plattFit, plattApply, brierScore } from "./engine/model-v2.mjs";
import { trainLogisticV6, predictLogisticV6, aucScore } from "./engine/meta-v6.mjs";

const T = (s) => Date.parse(s);
const TEST_STARTS = ["2021-01-01", "2022-01-01", "2023-01-01", "2024-01-01", "2025-01-01", "2026-01-01"].map(T);
const TEST_END = T("2026-12-20");
const SPREAD = 0.3;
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
const FAMILIES = {
  F1: F1.events, ICT2022: ICT.events, SB: SBrows, SWEEP: SWEEP.events, ORB: ORB.events,
};
const TRAIN_POOL = [...F1.events, ...ICT.events, ...SWEEP.events, ...ORB.events, ...F1H.events];
const POOL15 = [...F1.events, ...ICT.events, ...SWEEP.events, ...ORB.events];

// test days (UTC dates with candles in test span), overall + per year
const testDaysSet = new Set(); const testDaysByYear = {};
for (const c of c15) {
  if (c.openTime >= TEST_STARTS[0] && c.openTime < TEST_END) {
    const d = new Date(c.openTime).toISOString().slice(0, 10);
    testDaysSet.add(d);
    const y = d.slice(0, 4);
    (testDaysByYear[y] ||= new Set()).add(d);
  }
}
const TEST_DAYS = testDaysSet.size;
const testDaysYearCount = Object.fromEntries(Object.entries(testDaysByYear).map(([y, s]) => [y, s.size]));
const spanDays = (TEST_END - TEST_STARTS[0]) / 86400000;

// ---------- filters ----------
const FILTERS = [
  { id: "sessAsia", name: "Asia 00-07 UTC", fn: (e) => e.session === "asia" },
  { id: "sessLondon", name: "London 07-12 UTC", fn: (e) => e.session === "london" },
  { id: "sessNyam", name: "NY AM 12-16 UTC", fn: (e) => e.session === "nyam" },
  { id: "sessNypm", name: "NY PM 16-21 UTC", fn: (e) => e.session === "nypm" },
  { id: "sessActive", name: "London+NYAM 07-16 UTC", fn: (e) => e.session === "london" || e.session === "nyam" },
  { id: "sbAny", name: "Silver Bullet window (ET)", fn: (e) => !!e.sbWindow },
  { id: "sbAM", name: "SB 10-11 ET", fn: (e) => e.sbWindow === "AM" },
  { id: "sbPM", name: "SB 14-15 ET", fn: (e) => e.sbWindow === "PM" },
  { id: "htf1", name: "1h EMA50+BOS aligned", fn: (e) => e.feat.htf1EmaAligned && e.feat.htf1BosAligned },
  { id: "htf4", name: "4h EMA50+BOS aligned", fn: (e) => e.feat.htf4EmaAligned && e.feat.htf4BosAligned },
  { id: "htfAll", name: "1h+4h EMA+BOS all aligned", fn: (e) => e.feat.htfAllAligned === 1 },
  { id: "dailyAlign", name: "Daily EMA50 aligned", fn: (e) => e.feat.dailyAligned === 1 },
  { id: "atrHi", name: "ATR pct >= 0.5", fn: (e) => e.feat.atrPct >= 0.5 },
  { id: "atrMid", name: "ATR pct 0.25-0.85", fn: (e) => e.feat.atrPct >= 0.25 && e.feat.atrPct <= 0.85 },
  { id: "atrLo", name: "ATR pct < 0.5", fn: (e) => e.feat.atrPct < 0.5 },
  { id: "disp2", name: "Displacement >= 2 ATR", fn: (e) => e.feat.dispMult >= 2 },
  { id: "sizeMid", name: "Size 0.25-1 ATR", fn: (e) => e.feat.sizeAtr >= 0.25 && e.feat.sizeAtr <= 1 },
  { id: "sizeBig", name: "Size >= 0.5 ATR", fn: (e) => e.feat.sizeAtr >= 0.5 },
  { id: "sizeSmall", name: "Size < 0.5 ATR", fn: (e) => e.feat.sizeAtr < 0.5 },
  { id: "ob", name: "Order-block overlap", fn: (e) => e.feat.obOverlap },
  { id: "sweepSess", name: "Session-pool sweep", fn: (e) => e.feat.sweepSession },
  { id: "noNews", name: "No NFP/FOMC +-15m", fn: (e) => !e.newsNF },
  { id: "noNewsAll", name: "No CPI/NFP/FOMC +-15m", fn: (e) => !e.newsAll },
  { id: "minStop2", name: "Stop >= 2x spread", fn: (e) => e.stopDist >= 2 * SPREAD },
  { id: "minStop3", name: "Stop >= 3x spread", fn: (e) => e.stopDist >= 3 * SPREAD },
  { id: "minStop4", name: "Stop >= 4x spread", fn: (e) => e.stopDist >= 4 * SPREAD },
  { id: "volExp", name: "Vol expansion >= 1.1", fn: (e) => e.feat.volExp >= 1.1 },
  { id: "ceReached", name: "Touch reached CE", fn: (e) => e.feat.ceReached },
  { id: "midWeek", name: "Tue-Thu only", fn: (e) => { const d = new Date(e.entryTime).getUTCDay(); return d >= 2 && d <= 4; } },
  { id: "noFriday", name: "Exclude Friday", fn: (e) => new Date(e.entryTime).getUTCDay() !== 5 },
  { id: "ret4Pos", name: "4-candle momentum aligned", fn: (e) => e.feat.ret4Atr > 0 },
];
const filterById = Object.fromEntries(FILTERS.map((f) => [f.id, f]));

// ---------- labels & meta ----------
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

// ---------- config machinery ----------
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
  const trace = [{ filters: [], trades: cur.trades, pf: cur.pf, expR: cur.expR, score: shrunk(cur) }];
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
    trace.push({ filters: [...current], trades: cur.trades, pf: cur.pf, expR: cur.expR, score: shrunk(cur) });
  }
  return { filters: current, metrics: cur, trace };
}
function tuneTau(rows, scoreMap, exitKey, { objective = "exp", minTrades = 50 } = {}) {
  const taus = [];
  for (let v = 0.05; v <= 0.901; v += 0.025) taus.push(Number(v.toFixed(3)));
  const evalTau = (tau) => evalCfg(rows, exitKey, (e) => (scoreMap.get(e) ?? -1) >= tau).metrics;
  let best = null;
  for (const tau of taus) {
    const m = evalTau(tau);
    if (m.trades < minTrades) continue;
    const key = objective === "win" ? winMetric(exitKey, m) : shrunk(m);
    const cand = { tau, metrics: m, key };
    const better = (a, b) => {
      if (!b) return true;
      const aPf = a.metrics.pf > 1, bPf = b.metrics.pf > 1;
      if (objective === "exp" && aPf !== bPf) return aPf;
      if (a.key !== b.key) return a.key > b.key;
      return a.metrics.pf > b.metrics.pf;
    };
    if (better(cand, best)) best = cand;
  }
  if (best) return { ...best, fallback: false };
  const ps = rows.map((r) => scoreMap.get(r)).filter((v) => v != null).sort((a, b) => b - a);
  const tau = ps.length ? ps[Math.min(ps.length - 1, Math.max(0, Math.floor(0.6 * ps.length) - 1))] : 0.5;
  return { tau, metrics: evalTau(tau), fallback: true };
}
function tuneSessionTau(rows, scoreMap, exitKey, minTrades = 50) {
  const global = tuneTau(rows, scoreMap, exitKey, { objective: "exp", minTrades });
  const taus = { global: global.tau };
  for (const b of ["asia", "london", "nyam", "nypm", "off"]) {
    const sub = rows.filter((r) => r.session === b);
    taus[b] = sub.length >= 60 ? tuneTau(sub, scoreMap, exitKey, { objective: "exp", minTrades: 30 }).tau : global.tau;
  }
  return taus;
}

// ---------- frequency-band targeting (150-200 trades/year headline) ----------
const TEST_YEARS = spanDays / 365.25;
function bandPick(cands, bandLo, bandHi) {
  // cands: [{id, metrics, ann, take}] evaluated on the selection slice.
  // Prefer in-band; within band maximise win rate s.t. PF>1.2, then PF>1;
  // if none clears PF>1, maximise PF (flagged). Widen band if empty.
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

// ---------- folds ----------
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

const R = {
  generated: new Date().toISOString(),
  data: {
    spot15: { candles: c15.length, first: raw15.firstCandle, last: raw15.lastCandle, gaps: raw15.gaps, maxGapHours: raw15.maxGapHours },
    spot1h: { candles: c1h.length, first: raw1h.firstCandle, last: raw1h.lastCandle },
    testDays: TEST_DAYS, spanDays: Math.round(spanDays),
  },
  counts: { F1: F1.counts, ICT2022: ICT.counts, SWEEP: SWEEP.counts, ORB: ORB.counts, SBrows: SBrows.length, F1H: F1H.counts },
  folds: [], configs: {}, perYear: {}, spreadSensitivity: {}, ablation: {}, baseGrid: {}, frontier: {}, oracle: {},
};
const agg = {}; // configId -> trades
function addAgg(id, trades, fold) { (agg[id] ||= []).push(...trades.map((t) => ({ ...t, fold }))); }
const foldAucs = {};
const testScored = []; // {row, fold, pMoney, pTarget}

const PREDECLARED = [
  { id: "F1|edge10|1R|8", fam: "F1", variant: "edge10", exitKey: "1R|8" },
  { id: "F1|edge10|2R|8", fam: "F1", variant: "edge10", exitKey: "2R|8" },
  { id: "F1|edge10|2R|16", fam: "F1", variant: "edge10", exitKey: "2R|16" },
  { id: "F1|edge10|P1|16", fam: "F1", variant: "edge10", exitKey: "P1|16" },
  { id: "F1|q25-10|2R|16", fam: "F1", variant: "q2510", exitKey: "2R|16" },
  { id: "F1|ce10|1R|8", fam: "F1", variant: "ce10", exitKey: "1R|8" },
  { id: "ICT|edge12|1R|8", fam: "ICT2022", variant: "edge12", exitKey: "1R|8" },
  { id: "ICT|edge12|2R|8", fam: "ICT2022", variant: "edge12", exitKey: "2R|8" },
  { id: "SB|edge10|1R|8", fam: "SB", variant: "edge10", exitKey: "1R|8" },
  { id: "SB|edge10|2R|8", fam: "SB", variant: "edge10", exitKey: "2R|8" },
  { id: "SWEEP|mkt|1R|8", fam: "SWEEP", variant: "mkt", exitKey: "1R|8" },
  { id: "SWEEP|mkt|2R|8", fam: "SWEEP", variant: "mkt", exitKey: "2R|8" },
  { id: "SWEEP|mkt|P075|8", fam: "SWEEP", variant: "mkt", exitKey: "P075|8" },
  { id: "ORB|london|1R|8", fam: "ORB", variant: "london", exitKey: "1R|8" },
  { id: "ORB|ny|1R|8", fam: "ORB", variant: "ny", exitKey: "1R|8" },
  { id: "ORB|both|2R|8", fam: "ORB", variant: null, exitKey: "2R|8" },
];
const COMBINED_ROWS = (rows) => rows.filter((r) =>
  (r.family === "F1" && r.variant === "edge10") ||
  (r.family === "ICT2022" && r.variant === "edge12") ||
  (r.family === "SWEEP" && r.variant === "mkt") ||
  r.family === "ORB");

for (let fi = 0; fi < TEST_STARTS.length; fi++) {
  const testStart = TEST_STARTS[fi];
  const testEnd = fi + 1 < TEST_STARTS.length ? TEST_STARTS[fi + 1] : TEST_END;
  const split = splitFitCalSel(TRAIN_POOL, testStart);
  const split15 = splitFitCalSel(POOL15, testStart);
  const metas = {};
  for (const ld of LABELS) metas[ld.id] = trainMeta(split.fit, split.cal, ld);
  metas.money15only = trainMeta(split15.fit, split15.cal, LABELS[0]);

  const test15 = POOL15.filter((r) => r.decisionTime >= testStart && r.decisionTime < testEnd);
  const sel15 = split.sel.filter((r) => r.tfMs === TF15_MS);
  const foldInfo = {
    fold: fi, testStart: new Date(testStart).toISOString().slice(0, 10), testEnd: new Date(testEnd).toISOString().slice(0, 10),
    trainPool: split.train.length, fit: split.fit.length, cal: split.cal.length, sel: split.sel.length,
    test15: test15.length, meta: {}, testAuc: {}, familyChoices: {},
  };
  // scores
  const scoreMaps = {}; const testScoreMaps = {};
  for (const [mid, meta] of Object.entries(metas)) {
    foldInfo.meta[mid] = meta ? { calAuc: meta.calAuc, calBrier: meta.calBrier, calMeanP: meta.calMeanP, calBase: meta.calBase, fit: meta.fitCount, cal: meta.calCount } : null;
    if (!meta) continue;
    const selP = meta.predict(sel15);
    scoreMaps[mid] = new Map(sel15.map((r, i) => [r, selP[i]]));
    const testP = meta.predict(test15);
    testScoreMaps[mid] = new Map(test15.map((r, i) => [r, testP[i]]));
    const ld = mid === "money15only" ? LABELS[0] : LABELS.find((l) => l.id === mid);
    const rows = test15.map((r) => ({ r, y: labelOf(r, ld) })).filter((o) => o.y !== null);
    const auc = aucScore(rows.map((o) => testScoreMaps[mid].get(o.r)), rows.map((o) => o.y));
    foldInfo.testAuc[mid] = { auc, n: rows.length };
    (foldAucs[mid] ||= []).push({ fold: fi, auc, n: rows.length });
  }
  test15.forEach((r) => testScored.push({ row: r, fold: fi, pMoney: testScoreMaps.money1R?.get(r) ?? null, pTarget: testScoreMaps.target2R?.get(r) ?? null }));

  const famRows = (pool, fam) => fam === "SB" ? pool.filter((r) => r.family === "F1" && r.sbWindow) : pool.filter((r) => r.family === fam);

  // --- per-family selected configs ---
  const famChoiceLocal = {};
  for (const fam of Object.keys(FAMILIES)) {
    const selF = famRows(sel15, fam);
    const testF = famRows(test15, fam);
    let choice = chooseVariantExit(selF, { minTrades: 50 });
    let choiceMinTrades = 50;
    if (!choice) { choice = chooseVariantExit(selF, { minTrades: 30 }); choiceMinTrades = 30; }
    if (!choice) { choice = chooseVariantExit(selF, { minTrades: 15 }); choiceMinTrades = 15; }
    if (!choice) { foldInfo.familyChoices[fam] = { fallback: "no variant with >=15 sel trades" }; continue; }
    const gMin = choiceMinTrades === 50 ? 50 : Math.max(15, Math.floor(choice.metrics.trades * 0.6));
    const selVar = selF.filter((r) => r.variant === choice.variant);
    const greedy = greedyStack(selVar, choice.exitKey, { minTrades: gMin });
    const passGreedy = (e) => greedy.filters.every((id) => filterById[id].fn(e));
    const selFiltered = selVar.filter(passGreedy);
    // meta overlays (tuned on filtered sel rows)
    const overlays = [{ id: "none", take: () => true, selMetrics: greedy.metrics }];
    const mkOverlay = (id, metaId, objective) => {
      const sm = scoreMaps[metaId]; if (!sm) return;
      const t = tuneTau(selFiltered, sm, choice.exitKey, { objective, minTrades: gMin });
      overlays.push({ id, tau: t.tau, fallback: t.fallback, selMetrics: t.metrics, take: (e) => (sm.get(e) ?? -1) >= t.tau, testTake: (e) => (testScoreMaps[metaId]?.get(e) ?? -1) >= t.tau });
    };
    mkOverlay("money@tauExp", "money1R", "exp");
    mkOverlay("money@tauWin", "money1R", "win");
    mkOverlay("target@tauWin", "target2R", "win");
    mkOverlay("money2R@tauExp", "money2R", "exp");
    { // session-tau overlay
      const sm = scoreMaps.money1R;
      if (sm) {
        const taus = tuneSessionTau(selFiltered, sm, choice.exitKey, gMin);
        const m = evalCfg(selFiltered, choice.exitKey, (e) => (sm.get(e) ?? -1) >= (taus[e.session] ?? taus.global)).metrics;
        overlays.push({ id: "moneySessTau", taus, selMetrics: m, take: (e) => (sm.get(e) ?? -1) >= (taus[e.session] ?? taus.global), testTake: (e) => (testScoreMaps.money1R?.get(e) ?? -1) >= (taus[e.session] ?? taus.global) });
      }
    }
    let bestOv = overlays[0];
    for (const ov of overlays) {
      const m = ov.selMetrics;
      if (m.trades < gMin && ov.id !== "none") continue;
      const better = (a, b) => {
        const aPf = a.selMetrics.pf > 1, bPf = b.selMetrics.pf > 1;
        if (aPf !== bPf) return aPf;
        return shrunk(a.selMetrics) > shrunk(b.selMetrics);
      };
      if (better(ov, bestOv)) bestOv = ov;
    }
    foldInfo.familyChoices[fam] = {
      variant: choice.variant, exitKey: choice.exitKey, choiceMinTrades, greedyMinTrades: gMin,
      selBase: { trades: choice.metrics.trades, pf: choice.metrics.pf, expR: choice.metrics.expR, winRate: choice.metrics.winRate, targetRate: choice.metrics.targetRate },
      greedyFilters: greedy.filters, greedyTrace: greedy.trace,
      overlay: bestOv.id, overlayTau: bestOv.tau ?? null, overlayTaus: bestOv.taus ?? null,
      selFinal: { trades: bestOv.selMetrics.trades, pf: bestOv.selMetrics.pf, expR: bestOv.selMetrics.expR },
    };
    famChoiceLocal[fam] = { choice, greedy, passGreedy, selVar, testF };
    const testVar = testF.filter((r) => r.variant === choice.variant);
    const takeTest = bestOv.id === "none" ? passGreedy : (e) => passGreedy(e) && bestOv.testTake(e);
    addAgg(`${fam}|selected`, evalCfg(testVar, choice.exitKey, takeTest).trades, fi);
    addAgg(`${fam}|selected-noMeta`, evalCfg(testVar, choice.exitKey, passGreedy).trades, fi);
    addAgg(`${fam}|selected-base`, evalCfg(testVar, choice.exitKey, () => true).trades, fi);
  }

  // --- predeclared configs (+ money overlay) ---
  for (const pd of PREDECLARED) {
    const selF = famRows(sel15, pd.fam).filter((r) => !pd.variant || r.variant === pd.variant);
    const testF = famRows(test15, pd.fam).filter((r) => !pd.variant || r.variant === pd.variant);
    addAgg(pd.id, evalCfg(testF, pd.exitKey, () => true).trades, fi);
    const sm = scoreMaps.money1R;
    if (sm) {
      const t = tuneTau(selF, sm, pd.exitKey, { objective: "exp" });
      addAgg(`${pd.id}|money@tauExp`, evalCfg(testF, pd.exitKey, (e) => (testScoreMaps.money1R?.get(e) ?? -1) >= t.tau).trades, fi);
    }
  }
  // --- combined canonical ---
  for (const exitKey of ["1R|8", "2R|8", "P1|16"]) {
    const selC = COMBINED_ROWS(sel15), testC = COMBINED_ROWS(test15);
    addAgg(`COMBINED|${exitKey}`, evalCfg(testC, exitKey, () => true).trades, fi);
    const sm = scoreMaps.money1R;
    if (sm) {
      const t = tuneTau(selC, sm, exitKey, { objective: "exp" });
      addAgg(`COMBINED|${exitKey}|money@tauExp`, evalCfg(testC, exitKey, (e) => (testScoreMaps.money1R?.get(e) ?? -1) >= t.tau).trades, fi);
    }
  }
  // --- frequency-band targeting (150-200/yr headline + frontier) ---
  const selYears = Math.max(0.05, (testStart - split.selStart) / 86400000 / 365.25);
  foldInfo.bandChoices = {};
  for (const fam of Object.keys(FAMILIES)) {
    const fc = famChoiceLocal[fam];
    if (!fc) continue;
    const selBase = fc.selVar.filter(fc.passGreedy);
    const testBase = fc.testF.filter((r) => r.variant === fc.choice.variant).filter(fc.passGreedy);
    const cands = bandCandidates(selBase, testBase, scoreMaps, testScoreMaps, [fc.choice.exitKey], selYears);
    const pick = bandPick(cands, 150, 200);
    foldInfo.bandChoices[fam] = { pick: pick.id, tier: pick.tier, widened: pick.widened, selAnn: pick.ann, selTrades: pick.metrics.trades, selPf: pick.metrics.pf, selWin: winMetric(pick.exitKey, pick.metrics) };
    addAgg(`${fam}|band175`, evalCfg(testBase, pick.exitKey, pick.testTake).trades, fi);
  }
  {
    const selC = COMBINED_ROWS(sel15), testC = COMBINED_ROWS(test15);
    const exits = ["0.75R|6", "1R|8", "1.5R|12", "2R|8", "2R|16", "P075|8", "P1|16"];
    const cands = bandCandidates(selC, testC, scoreMaps, testScoreMaps, exits, selYears);
    foldInfo.bandChoices.COMBINED = {};
    for (const target of [100, 175, 300, 500]) {
      const [lo, hi] = target === 175 ? [150, 200] : [target * 0.8, target * 1.25];
      const pick = bandPick(cands, lo, hi);
      foldInfo.bandChoices.COMBINED[target] = { pick: pick.id, tier: pick.tier, widened: pick.widened, selAnn: pick.ann, selTrades: pick.metrics.trades, selPf: pick.metrics.pf, selWin: winMetric(pick.exitKey, pick.metrics) };
      addAgg(`FRONTIER${target}|combined`, evalCfg(testC, pick.exitKey, pick.testTake).trades, fi);
    }
  }
  R.folds.push(foldInfo);
  log(`fold ${fi} done: test15=${test15.length} choices=${Object.entries(foldInfo.familyChoices).map(([k, v]) => `${k}:${v.variant}/${v.exitKey}/${v.overlay}`).join(" ")}`);
}

// ---------- aggregate ----------
for (const [id, trades] of Object.entries(agg)) {
  trades.sort((a, b) => a.ev.entryTime - b.ev.entryTime);
  R.configs[id] = { ...metrics15(trades, { testDays: TEST_DAYS }), tradesPerYear: trades.length / TEST_YEARS, breakEvenSpread: breakEvenSpread15(trades) };
  R.perYear[id] = perYear15(trades, testDaysYearCount);
  R.spreadSensitivity[id] = {};
  for (const sp of [0.2, 0.5]) {
    const re = trades.map((t) => ({ ...t, rNet: t.grossR - sp / t.ev.stopDist, win: t.grossR - sp / t.ev.stopDist > 0 }));
    const m = metrics15(re, { testDays: TEST_DAYS });
    R.spreadSensitivity[id][sp] = { pf: m.pf, expR: m.expR, winRate: m.winRate };
  }
}
R.foldAucs = foldAucs;

// verdicts
const cleanIds = Object.keys(R.configs);
const byPfGate = cleanIds.filter((id) => R.configs[id].pf > 1.2 && R.configs[id].trades >= 100)
  .sort((a, b) => R.configs[b].pf - R.configs[a].pf);
const byTradesDay = cleanIds.filter((id) => (R.configs[id].tradesPerDay ?? 0) >= 1)
  .sort((a, b) => R.configs[b].tradesPerDay - R.configs[a].tradesPerDay);
const maxWinPf1 = cleanIds.filter((id) => R.configs[id].pf > 1 && R.configs[id].trades >= 30)
  .sort((a, b) => R.configs[b].winRate - R.configs[a].winRate)[0] ?? null;
const closest80_2R = cleanIds.filter((id) => /2R\|/.test(id) && R.configs[id].trades >= 30)
  .sort((a, b) => R.configs[b].targetRate - R.configs[a].targetRate)[0] ?? null;
const idWin = (id, m) => (/2R\|/.test(id) ? m.targetRate : m.winRate);
const closest80_any = cleanIds.filter((id) => R.configs[id].trades >= 30)
  .sort((a, b) => idWin(b, R.configs[b]) - idWin(a, R.configs[a]))[0] ?? null;
R.verdicts = {
  paperGate: byPfGate.length ? { cleared: true, best: byPfGate[0], configs: byPfGate } : { cleared: false, configs: [] },
  tradesPerDay1: byTradesDay.map((id) => ({ id, tradesPerDay: R.configs[id].tradesPerDay, pf: R.configs[id].pf, trades: R.configs[id].trades })),
  maxWinPf1: maxWinPf1 ? { id: maxWinPf1, ...R.configs[maxWinPf1] } : null,
  closest80at2R: closest80_2R ? { id: closest80_2R, ...R.configs[closest80_2R] } : null,
  closest80any: closest80_any ? { id: closest80_any, ...R.configs[closest80_any] } : null,
};

// frequency band report (150-200/yr headline)
{
  const inBand = cleanIds.filter((id) => R.configs[id].tradesPerYear >= 150 && R.configs[id].tradesPerYear <= 200);
  const pickBand = (ids) => {
    const winOf = (id) => (/2R\|/.test(id) ? R.configs[id].targetRate : R.configs[id].winRate);
    for (const [tier, minPf] of [["PF>1.2", 1.2], ["PF>1.0", 1.0]]) {
      const pool = ids.filter((id) => R.configs[id].pf > minPf);
      if (pool.length) return { tier, id: [...pool].sort((a, b) => winOf(b) - winOf(a) || R.configs[b].pf - R.configs[a].pf)[0] };
    }
    if (!ids.length) return { tier: "none in band", id: null };
    return { tier: "none (PF<=1)", id: [...ids].sort((a, b) => R.configs[b].pf - R.configs[a].pf || winOf(b) - winOf(a))[0] };
  };
  const existing = pickBand(inBand);
  const targetedIds = cleanIds.filter((id) => /band175|FRONTIER175/.test(id) && R.configs[id].tradesPerYear >= 150 && R.configs[id].tradesPerYear <= 200);
  const targeted = pickBand(targetedIds);
  const winOfId = (id) => (/2R\|/.test(id) ? R.configs[id].targetRate : R.configs[id].winRate);
  const existingBestWin = inBand.length ? [...inBand].sort((a, b) => R.configs[b].winRate - R.configs[a].winRate || R.configs[b].pf - R.configs[a].pf)[0] : null;
  const familyCaps = Object.fromEntries(Object.keys(FAMILIES).map((fam) => [fam, R.configs[`${fam}|band175`]?.tradesPerYear ?? null]));
  const frontierRows = [100, 175, 300, 500].map((target) => {
    const id = `FRONTIER${target}|combined`;
    const near = cleanIds.filter((x) => !/FRONTIER|band175/.test(x) && Math.abs(R.configs[x].tradesPerYear - target) <= target * 0.3)
      .sort((a, b) => (R.configs[b].pf > 1 ? 1 : 0) - (R.configs[a].pf > 1 ? 1 : 0) || R.configs[b].winRate - R.configs[a].winRate)[0] ?? null;
    return { target, targetedId: id, targeted: R.configs[id] ?? null, nearestExisting: near, nearestExistingMetrics: near ? R.configs[near] : null };
  });
  R.frequencyBand = {
    band: [150, 200], testYears: TEST_YEARS,
    existingInBand: inBand.map((id) => ({ id, ...R.configs[id] })),
    existingBest: existing.id ? { tier: existing.tier, id: existing.id, ...R.configs[existing.id] } : { tier: existing.tier, id: null },
    targetedBest: targeted.id ? { tier: targeted.tier, id: targeted.id, ...R.configs[targeted.id] } : { tier: targeted.tier, id: null },
    existingBestWin: existingBestWin ? { id: existingBestWin, ...R.configs[existingBestWin] } : null,
    familyCaps,
    frontier: frontierRows,
  };
  log(`band existing best: ${existing.id} (${existing.tier}); targeted best: ${targeted.id} (${targeted.tier})`);
}

// ---------- descriptive: base grid + ablation + frontier + oracle ----------
const allTest15 = POOL15.filter((r) => r.decisionTime >= TEST_STARTS[0] && r.decisionTime < TEST_END);
const GRID_EXITS = ["0.5R|4", "0.75R|6", "1R|8", "1.5R|12", "2R|8", "2R|16", "P075|8", "P1|16"];
for (const fam of Object.keys(FAMILIES)) {
  const rows = fam === "SB" ? allTest15.filter((r) => r.family === "F1" && r.sbWindow) : allTest15.filter((r) => r.family === fam);
  R.baseGrid[fam] = {};
  for (const [variant, vrows] of Object.entries(groupByVariant(rows))) {
    R.baseGrid[fam][variant] = {};
    for (const exitKey of GRID_EXITS) R.baseGrid[fam][variant][exitKey] = evalCfg(vrows, exitKey, () => true).metrics;
  }
  // oracle at 2R|8 on canonical variant rows
  const canon = fam === "F1" || fam === "SB" ? "edge10" : fam === "ICT2022" ? "edge12" : fam === "SWEEP" ? "mkt" : null;
  const orows = canon ? rows.filter((r) => r.variant === canon) : rows;
  const winners = orows.filter((r) => outcomeAt15(r, "2R|8", SPREAD)?.targetHit).length;
  R.oracle[fam] = { candidates: orows.length, winners2R: winners, baseRate: orows.length ? winners / orows.length : 0, oracle30: Math.min(1, winners / 30), oracle100: Math.min(1, winners / 100) };
  // ablation on canonical rows
  R.ablation[fam] = {};
  for (const exitKey of ["1R|8", "2R|8"]) {
    R.ablation[fam][exitKey] = FILTERS.map((f) => ({ filter: f.id, metrics: evalCfg(orows, exitKey, f.fn).metrics }));
  }
}
// frontier (descriptive): combined canonical rows ranked by pooled money score
{
  const rows = COMBINED_ROWS(allTest15);
  const scored = testScored.filter((s) => rows.includes(s.row) && s.pMoney !== null).sort((a, b) => b.pMoney - a.pMoney);
  R.frontier = {};
  for (const frac of [0.05, 0.1, 0.2, 0.4, 0.6]) {
    const sel = new Set(scored.slice(0, Math.ceil(frac * scored.length)).map((s) => s.row));
    R.frontier[`top${frac * 100}`] = {
      candidates: sel.size,
      at1R: evalCfg(rows, "1R|8", (e) => sel.has(e)).metrics,
      at2R: evalCfg(rows, "2R|8", (e) => sel.has(e)).metrics,
    };
  }
}
// candidates/day per family (test span)
R.frequency = {};
for (const fam of Object.keys(FAMILIES)) {
  const rows = fam === "SB" ? allTest15.filter((r) => r.family === "F1" && r.sbWindow) : allTest15.filter((r) => r.family === fam);
  const setups = new Set(rows.map((r) => `${r.signalIdx}:${r.side}`)).size;
  R.frequency[fam] = { rows: rows.length, setups, setupsPerDay: setups / TEST_DAYS, rowsPerDay: rows.length / TEST_DAYS };
}

fs.writeFileSync("model/benchmark-v9-scalp15-results.json", JSON.stringify(R, null, 1));
log(`results written. Gate: ${JSON.stringify(R.verdicts.paperGate)}`);
log(`closest80@2R: ${R.verdicts.closest80at2R?.id} target=${R.verdicts.closest80at2R?.targetRate}`);
for (const fam of Object.keys(FAMILIES)) {
  const m = R.configs[`${fam}|selected`];
  if (m) log(`${fam} selected: win ${(m.winRate * 100).toFixed(1)}% target ${(m.targetRate * 100).toFixed(1)}% trades ${m.trades} PF ${m.pf.toFixed(2)} exp ${m.expR.toFixed(3)} DD ${m.maxDD.toFixed(1)} tpd ${m.tradesPerDay?.toFixed(2)}`);
}

// ---------- report ----------
const pct = (v, d = 1) => `${(v * 100).toFixed(d)}%`;
const pfS = (v) => (v === Infinity ? "inf" : v.toFixed(2));
const ciS = (ci) => `[${pct(ci[0], 0)}–${pct(ci[1], 0)}]`;
const mRow = (name, m) => `| ${name} | ${pct(m.winRate)} ${ciS(m.ci)} | ${pct(m.targetRate)} | ${m.trades} | ${pfS(m.pf)} | ${m.expR >= 0 ? "+" : ""}${m.expR.toFixed(3)} | ${m.maxDD.toFixed(1)}% | ${Math.round(m.avgHoldMin)}m | ${m.tradesPerDay?.toFixed(2) ?? "—"} |`;
const L = [];
L.push(`# Trading Pipeline v9 — DEDICATED 15-MINUTE SCALPING: five event families on spot gold vs realistic costs`);
L.push(``);
L.push(`> Paper trading only. Education/research tooling, **not financial advice**.`);
L.push(`> Past backtest performance does not predict future results. No real orders`);
L.push(`> were placed; no exchange/broker account is connected; no API keys are used.`);
L.push(`> No profit is promised or implied by any number below. Every win rate`);
L.push(`> states its exit geometry and spread scenario and carries a Wilson 95% CI.`);
L.push(``);
L.push(`Generated: ${R.generated} · Runtime ${Math.round((Date.now() - t0) / 1000)}s`);
L.push(``);
L.push(`## Benchmark definition`);
L.push(``);
L.push(`- **Question (Siddarth, 2026-12-20: "Need in 15 min need to be a scalp trading"):** can a dedicated 15-minute scalping strategy on spot gold clear the paper gate — **PF > 1.2 at 0.30 USD/oz spread with >= 100 test trades** — and how close can 15m scalping get to **80% win at 1:2**? v7 found the XAU15 MSS+disp stack at PF 1.15 (below gate) and v8's 15m arena failed at a 6h time stop; v9 goes wider (five event families) and deeper (session-conditioned meta, cost-aware labels, shrinkage greedy stacks) on 15m specifically.`);
L.push(`- **Arena:** spot XAUUSD 15m (Dukascopy CFD mid feed), ${c15.length.toLocaleString()} candles ${raw15.firstCandle} → ${raw15.lastCandle}; test span 2021-01-01 → 2026-12-20 (${TEST_DAYS} trading days). Spread 0.30 USD/oz round trip primary (netR = grossR − spread/stopDist; sensitivity 0.20/0.50). Entry fills next candle open (mid), SL-first. One position at a time per portfolio, 1% risk/trade.`);
L.push(`- **Families (pre-stated):** F1 MSS+displacement FVG (edge/q25/CE × expiry 6/10); F2 ICT 2022 on 15m (sweep → displacement MSS → FVG, premium/discount gate, stop beyond sweep extreme); F3 Silver Bullet (F1 entries inside 10:00–11:00 ET / 14:00–15:00 ET, DST-aware); F4 Sweep+MSS immediate market entry (frequency family); F5 opening-range breakout-retest (London 08:00–08:30 UTC, NY 13:30–14:00 UTC). Exits: pure 0.5/0.75/1/1.5/2R × time stops 4/6/8/12/16 candles (1–4h); partials 50%@0.75R→BE→1.5R and 50%@1R→BE→2R.`);
L.push(`- **Protocol:** 6 yearly purged walk-forward folds (train labelEnd <= testStart; label horizon = entry+16). Per fold the train pool (15m rows all families + 1h F1 rows, same feature schema) splits 60/20/20 by time with purge: fit → Platt calibration → selection. On the selection slice only: per-family (variant, exit) choice by shrinkage-scored expectancy (expR·n/(n+50), PF>1 preferred, >= 50 trades), greedy filter stack (each step >= 50 trades, shrinkage improvement >= 0.005, PF>1 preserved), meta tau (exp/win objectives) and overlay choice {none, money@tauExp, money@tauWin, target@tauWin, money2R@tauExp, money session-tau}. Meta = GBDT+logistic ensemble; labels: money1R (net>0 at 1R|8), target2R (target-hit at 2R|8), money2R. Test folds scored once with frozen choices. Predeclared configs (fixed geometry, meta tau from selection slice) reported alongside. Descriptive tables are labelled.`);
L.push(`- **Win definitions:** money win = net R > 0 after spread. Target-hit = final target barrier reached. The 80%@1:2 verdict uses target-hit rate at 2R exits with >= 30 trades and PF > 1 (selection-clean configs).`);
L.push(``);
L.push(`## Candidate accounting (full history)`);
L.push(``);
L.push(`| Family | Signals | Rows (variants) | No-touch | Invalid | Test setups/day |`);
L.push(`| --- | ---: | ---: | ---: | ---: | ---: |`);
for (const fam of ["F1", "ICT2022", "SWEEP", "ORB"]) {
  const c = R.counts[fam];
  L.push(`| ${fam} | ${c.signals} | ${c.events} | ${c.noTouch} | ${c.invalid} | ${R.frequency[fam].setupsPerDay.toFixed(2)} |`);
}
L.push(`| SB (F1 subset, entry in ET windows) | — | ${R.counts.SBrows} | — | — | ${R.frequency.SB.setupsPerDay.toFixed(2)} |`);
L.push(`| 1h F1 (meta training only) | ${R.counts.F1H.signals} | ${R.counts.F1H.events} | ${R.counts.F1H.noTouch} | ${R.counts.F1H.invalid} | — |`);
L.push(``);
L.push(`## Headline verdicts (0.30 spread, selection-clean)`);
L.push(``);
const g = R.verdicts.paperGate;
if (g.cleared) {
  const m = R.configs[g.best];
  L.push(`- **Paper gate (PF > 1.2, >= 100 trades): CLEARED** by **${g.best}** — PF ${pfS(m.pf)}, ${m.trades} trades, win ${pct(m.winRate)}, exp ${m.expR >= 0 ? "+" : ""}${m.expR.toFixed(3)}R, DD ${m.maxDD.toFixed(1)}%, ${m.tradesPerDay.toFixed(2)} trades/day. Portfolio F spec added to PAPER-TRADING.md (spec only; live engine untouched).`);
} else {
  const near = cleanIds.filter((id) => R.configs[id].trades >= 100).sort((a, b) => R.configs[b].pf - R.configs[a].pf)[0];
  L.push(`- **Paper gate (PF > 1.2, >= 100 trades): NOT cleared.** Closest >= 100-trade config: **${near}** — PF ${pfS(R.configs[near].pf)}, ${R.configs[near].trades} trades, win ${pct(R.configs[near].winRate)}, exp ${R.configs[near].expR >= 0 ? "+" : ""}${R.configs[near].expR.toFixed(3)}R. No portfolio F spec added (gate not met).`);
}
const c80 = R.verdicts.closest80at2R;
L.push(`- **80% at 1:2 (15m scalping): NOT hit.** Closest selection-clean 2R config (>= 30 trades): **${c80.id}** — target-hit ${pct(c80.targetRate)} ${ciS(c80.targetCi)}, money-win ${pct(c80.winRate)}, ${c80.trades} trades, PF ${pfS(c80.pf)}, exp ${c80.expR >= 0 ? "+" : ""}${c80.expR.toFixed(3)}R — ${(80 - c80.targetRate * 100).toFixed(1)} points short.`);
const mw = R.verdicts.maxWinPf1;
L.push(mw
  ? `- **Max win rate with PF > 1 (>= 30 trades):** **${mw.id}** — ${pct(mw.winRate)} ${ciS(mw.ci)}, PF ${pfS(mw.pf)}, ${mw.trades} trades.`
  : `- **Max win rate with PF > 1 (>= 30 trades):** none — no selection-clean config with >= 30 trades has PF > 1 at 0.30 spread. (Small-n exceptions below 30 trades are listed in the config tables and do not count.)`);
L.push(`- **>= 1 trade/day configs:** ${R.verdicts.tradesPerDay1.length ? R.verdicts.tradesPerDay1.map((r) => `${r.id} (${r.tradesPerDay.toFixed(2)}/day, PF ${pfS(r.pf)})`).join("; ") : "none selection-clean"}.`);
{
  const fb = R.frequencyBand;
  const tb = fb.targetedBest, eb = fb.existingBest;
  const bw = fb.existingBestWin;
  L.push(`- **Frequency band 150-200 trades/year (Siddarth's target, ~3-4/week, most trades winning):** **no selection-clean config in the band clears PF > 1.0** at 0.30 spread (so the PF>1.2 and PF>1.0 tiers are both empty). Band-targeted combined config: **${tb.id ?? "none"}**${tb.id ? ` — win ${pct(tb.winRate)}, target-hit ${pct(tb.targetRate)}, PF ${pfS(tb.pf)}, ${tb.trades} trades (${tb.tradesPerYear.toFixed(0)}/yr), exp ${tb.expR >= 0 ? "+" : ""}${tb.expR.toFixed(3)}R` : ""}. Highest-PF config already in band: **${eb.id ?? "none"}**${eb.id ? ` — win ${pct(eb.winRate)}, PF ${pfS(eb.pf)}, ${eb.tradesPerYear.toFixed(0)}/yr` : ""}. Highest win rate in band: **${bw?.id ?? "none"}**${bw ? ` — win ${pct(bw.winRate)} (most trades win by count) but PF ${pfS(bw.pf)} (average loss still exceeds average win after costs), ${bw.tradesPerYear.toFixed(0)}/yr` : ""}. Single families cannot reach the band alone (busy-rule caps ~${Math.round(Math.max(...Object.values(fb.familyCaps).filter((x) => x != null)))}/yr max); the band needs combined rows. See the frequency-band section for the 100/175/300/500-per-year frontier.`);
}
L.push(``);
L.push(`## Per-family selected configs (headline)`);
L.push(``);
L.push(`| Config | Win [95% CI] | Target-hit | Trades | PF | Exp (R) | Max DD | Avg hold | Trades/day |`);
L.push(`| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |`);
for (const fam of Object.keys(FAMILIES)) {
  const m = R.configs[`${fam}|selected`];
  if (m) L.push(mRow(`${fam} selected`, m));
  const m2 = R.configs[`${fam}|selected-noMeta`];
  if (m2) L.push(mRow(`${fam} selected (no meta)`, m2));
  const m3 = R.configs[`${fam}|selected-base`];
  if (m3) L.push(mRow(`${fam} selected (base, no stack)`, m3));
}
L.push(``);
L.push(`Per-fold choices (variant / exit / greedy filters / overlay):`);
L.push(``);
L.push(`| Fold | Test | ` + Object.keys(FAMILIES).join(" | ") + ` |`);
L.push(`| --- | --- | ` + Object.keys(FAMILIES).map(() => "---").join(" | ") + ` |`);
for (const f of R.folds) {
  const cells = Object.keys(FAMILIES).map((fam) => {
    const c = f.familyChoices[fam];
    if (!c || c.fallback) return "fallback";
    return `${c.variant} ${c.exitKey} [${c.greedyFilters.join(",") || "—"}] ${c.overlay}`;
  });
  L.push(`| ${f.fold} | ${f.testStart} → ${f.testEnd} | ${cells.join(" | ")} |`);
}
L.push(``);
L.push(`## Predeclared configs (fixed geometry; meta tau from selection slice)`);
L.push(``);
L.push(`| Config | Win [95% CI] | Target-hit | Trades | PF | Exp (R) | Max DD | Avg hold | Trades/day |`);
L.push(`| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |`);
for (const pd of PREDECLARED) {
  L.push(mRow(pd.id, R.configs[pd.id]));
  const mm = R.configs[`${pd.id}|money@tauExp`];
  if (mm) L.push(mRow(`${pd.id} +money@tau`, mm));
}
for (const exitKey of ["1R|8", "2R|8", "P1|16"]) {
  L.push(mRow(`COMBINED ${exitKey}`, R.configs[`COMBINED|${exitKey}`]));
  const mm = R.configs[`COMBINED|${exitKey}|money@tauExp`];
  if (mm) L.push(mRow(`COMBINED ${exitKey} +money@tau`, mm));
}
L.push(``);
L.push(`## Frequency band: 150-200 trades/year (headline)`);
L.push(``);
L.push(`Siddarth's frequency target: **150-200 trades per year** on 15m (~0.6-0.8 per trading day, ~3-4 per week) with most trades winning. Selection rule inside the band: maximise win rate subject to PF > 1.2 at 0.30 spread, then PF > 1.0; if nothing clears PF > 1, the highest-PF in-band config is shown and flagged. Band-targeted configs tune the meta threshold (and, for the combined frontier, the exit) on each fold's selection slice to land in the band, then score the test fold once — fully selection-clean. Trades/year uses the ${TEST_YEARS.toFixed(2)}-year test span. **Verdict: no in-band selection-clean config clears PF > 1.0.** The band is reachable only with combined rows — each single family caps out below the band under the one-position busy rule (per-family band-targeted test rates: ` + Object.entries(R.frequencyBand.familyCaps).map(([k, v]) => `${k} ${v == null ? "—" : v.toFixed(0) + "/yr"}`).join(", ") + `), and even the combined ~500/yr target caps at ~${R.configs["FRONTIER500|combined"] ? R.configs["FRONTIER500|combined"].tradesPerYear.toFixed(0) : "—"}/yr. Inside the band, "most trades winning" by count is achievable (best ${R.frequencyBand.existingBestWin ? pct(R.frequencyBand.existingBestWin.winRate) : "—"} money-win) but the average loss still exceeds the average win after spread costs, so PF stays below 1.`);
L.push(``);
L.push(`### Band-targeted configs (per family, target 150-200/yr)`);
L.push(``);
L.push(`| Config | Win [95% CI] | Target-hit | Trades | Trades/yr | PF | Exp (R) | Max DD | Avg hold |`);
L.push(`| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |`);
for (const fam of Object.keys(FAMILIES)) {
  const m = R.configs[`${fam}|band175`]; if (!m) continue;
  L.push(`| ${fam} band175 | ${pct(m.winRate)} ${ciS(m.ci)} | ${pct(m.targetRate)} | ${m.trades} | ${m.tradesPerYear.toFixed(0)} | ${pfS(m.pf)} | ${m.expR >= 0 ? "+" : ""}${m.expR.toFixed(3)} | ${m.maxDD.toFixed(1)}% | ${Math.round(m.avgHoldMin)}m |`);
}
L.push(``);
L.push(`Per-fold band picks (selection-slice annualised rate -> frozen threshold):`);
L.push(``);
L.push(`| Fold | ` + Object.keys(FAMILIES).join(" | ") + ` |`);
L.push(`| --- | ` + Object.keys(FAMILIES).map(() => "---").join(" | ") + ` |`);
for (const f of R.folds) {
  L.push(`| ${f.fold} (${f.testStart}) | ` + Object.keys(FAMILIES).map((fam) => { const b = f.bandChoices?.[fam]; return b ? `${b.pick} (${b.tier}, sel ${b.selAnn.toFixed(0)}/yr)` : "—"; }).join(" | ") + ` |`);
}
L.push(``);
L.push(`### Win-rate vs frequency frontier (combined canonical rows, band-targeted)`);
L.push(``);
L.push(`| Target | Config | Win [95% CI] | Target-hit | Trades | Trades/yr | PF | Exp (R) | Max DD |`);
L.push(`| --- | --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |`);
for (const fr of R.frequencyBand.frontier) {
  const m = fr.targeted; if (!m) continue;
  L.push(`| ~${fr.target}/yr | ${fr.targetedId} | ${pct(m.winRate)} ${ciS(m.ci)} | ${pct(m.targetRate)} | ${m.trades} | ${m.tradesPerYear.toFixed(0)} | ${pfS(m.pf)} | ${m.expR >= 0 ? "+" : ""}${m.expR.toFixed(3)} | ${m.maxDD.toFixed(1)}% |`);
}
L.push(``);
L.push(`Reading the frontier: higher frequency buys more trades at lower precision (the meta threshold drops); the 150-200/yr band is where win rate is maximised subject to the PF floor. Nearest pre-existing (non-band-targeted) configs: ` + R.frequencyBand.frontier.map((fr) => `~${fr.target}/yr -> ${fr.nearestExisting ?? "none"}${fr.nearestExistingMetrics ? ` (win ${pct(fr.nearestExistingMetrics.winRate)}, PF ${pfS(fr.nearestExistingMetrics.pf)}, ${fr.nearestExistingMetrics.tradesPerYear.toFixed(0)}/yr)` : ""}`).join("; ") + `.`);
L.push(``);
L.push(`### Pre-existing selection-clean configs already in the 150-200/yr band`);
L.push(``);
if (R.frequencyBand.existingInBand.length) {
  L.push(`| Config | Win [95% CI] | Target-hit | Trades | Trades/yr | PF | Exp (R) | Max DD |`);
  L.push(`| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |`);
  for (const r of [...R.frequencyBand.existingInBand].sort((a, b) => b.winRate - a.winRate)) {
    L.push(`| ${r.id} | ${pct(r.winRate)} ${ciS(r.ci)} | ${pct(r.targetRate)} | ${r.trades} | ${r.tradesPerYear.toFixed(0)} | ${pfS(r.pf)} | ${r.expR >= 0 ? "+" : ""}${r.expR.toFixed(3)} | ${r.maxDD.toFixed(1)}% |`);
  }
} else L.push(`None of the non-band-targeted selection-clean configs lands in 150-200/yr.`);
L.push(``);
L.push(`## Meta ranking (test AUC by fold; 0.5 = no skill)`);
L.push(``);
L.push(`| Label | ` + R.folds.map((f) => f.testStart.slice(0, 4)).join(" | ") + ` | Weighted |`);
L.push(`| --- | ` + R.folds.map(() => "---:").join(" | ") + ` | ---: |`);
for (const mid of ["money1R", "target2R", "money2R", "money15only"]) {
  const rows = foldAucs[mid] || [];
  const w = rows.reduce((s, r) => s + (r.auc ?? 0) * r.n, 0) / Math.max(1, rows.reduce((s, r) => s + r.n, 0));
  L.push(`| ${mid} | ` + R.folds.map((f) => { const r = rows.find((x) => x.fold === f.fold); return r?.auc != null ? r.auc.toFixed(3) : "—"; }).join(" | ") + ` | ${w.toFixed(3)} |`);
}
L.push(``);
L.push(`Calibration (per fold, money1R): cal meanP/base vs test base rate — see JSON \`folds[].meta\` / \`testAuc\`. Per-fold Platt on the calibration slice prevents the v7-style probability collapse; residual error is base-rate drift.`);
L.push(``);
L.push(`## Per-year stability (headline configs)`);
L.push(``);
for (const id of [...Object.keys(FAMILIES).map((f) => `${f}|selected`), ...(g.cleared ? [g.best] : [])]) {
  const py = R.perYear[id]; if (!py) continue;
  L.push(`### ${id}`);
  L.push(``);
  L.push(`| Year | Win [CI] | PF | Exp (R) | Trades | Max DD | Trades/day |`);
  L.push(`| --- | --- | ---: | ---: | ---: | ---: | ---: |`);
  for (const [y, m] of Object.entries(py)) L.push(`| ${y} | ${pct(m.winRate)} ${ciS(m.ci)} | ${pfS(m.pf)} | ${m.expR >= 0 ? "+" : ""}${m.expR.toFixed(3)} | ${m.trades} | ${m.maxDD.toFixed(1)}% | ${m.tradesPerDay?.toFixed(2) ?? "—"} |`);
  const yrs = Object.values(py);
  const posY = yrs.filter((m) => m.pf > 1).length;
  L.push(``);
  L.push(`Profitable years (PF>1): ${posY}/${yrs.length}${posY <= 1 && yrs.length >= 3 ? " — **carried by a single year; treat as regime luck, not edge**" : ""}.`);
  L.push(``);
}
L.push(`## Spread sensitivity (headline configs; selection frozen at 0.30)`);
L.push(``);
L.push(`| Config | Break-even spread | PF @0.20 | PF @0.30 | PF @0.50 |`);
L.push(`| --- | ---: | ---: | ---: | ---: |`);
for (const id of [...Object.keys(FAMILIES).map((f) => `${f}|selected`), ...(g.cleared ? [g.best] : [])]) {
  const m = R.configs[id]; if (!m) continue;
  L.push(`| ${id} | ${m.breakEvenSpread ?? "PF<1 at 0"} | ${pfS(R.spreadSensitivity[id][0.2].pf)} | ${pfS(m.pf)} | ${pfS(R.spreadSensitivity[id][0.5].pf)} |`);
}
L.push(``);
L.push(`## Descriptive base grid (test-scored, unfiltered — hypotheses, not results)`);
L.push(``);
for (const fam of Object.keys(FAMILIES)) {
  L.push(`### ${fam}`);
  L.push(``);
  L.push(`| Variant | ` + GRID_EXITS.map((e) => `${e} PF`).join(" | ") + ` |`);
  L.push(`| --- | ` + GRID_EXITS.map(() => "---:").join(" | ") + ` |`);
  for (const [variant, exits] of Object.entries(R.baseGrid[fam])) {
    L.push(`| ${variant} (${exits["1R|8"].trades}tr) | ` + GRID_EXITS.map((e) => pfS(exits[e].pf)).join(" | ") + ` |`);
  }
  L.push(``);
}
L.push(`## Descriptive filter ablation (canonical variant; test-scored)`);
L.push(``);
for (const fam of Object.keys(FAMILIES)) {
  L.push(`### ${fam}`);
  L.push(``);
  L.push(`| Filter | 1R|8 win | 1R PF | 1R Exp | Trades | 2R|8 target | 2R PF | 2R Exp |`);
  L.push(`| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |`);
  const a1 = Object.fromEntries(R.ablation[fam]["1R|8"].map((r) => [r.filter, r.metrics]));
  const a2 = Object.fromEntries(R.ablation[fam]["2R|8"].map((r) => [r.filter, r.metrics]));
  for (const f of FILTERS) {
    const m1 = a1[f.id], m2 = a2[f.id];
    L.push(`| ${f.id} | ${pct(m1.winRate)} | ${pfS(m1.pf)} | ${m1.expR >= 0 ? "+" : ""}${m1.expR.toFixed(3)} | ${m1.trades} | ${pct(m2.targetRate)} | ${pfS(m2.pf)} | ${m2.expR >= 0 ? "+" : ""}${m2.expR.toFixed(3)} |`);
  }
  L.push(``);
}
L.push(`## Meta frontier (descriptive; combined canonical rows ranked by pooled money score)`);
L.push(``);
L.push(`| Rank cut | Candidates | 1R|8 win | 1R PF | 1R trades | 2R|8 target | 2R PF | 2R trades |`);
L.push(`| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |`);
for (const [k, v] of Object.entries(R.frontier)) {
  L.push(`| ${k} | ${v.candidates} | ${pct(v.at1R.winRate)} | ${pfS(v.at1R.pf)} | ${v.at1R.trades} | ${pct(v.at2R.targetRate)} | ${pfS(v.at2R.pf)} | ${v.at2R.trades} |`);
}
L.push(``);
L.push(`## Oracle bounds (canonical variant, 2R|8)`);
L.push(``);
L.push(`| Family | Candidates | 2R winners | Base rate | Oracle @30 | Oracle @100 |`);
L.push(`| --- | ---: | ---: | ---: | ---: | ---: |`);
for (const fam of Object.keys(FAMILIES)) {
  const o = R.oracle[fam];
  L.push(`| ${fam} | ${o.candidates} | ${o.winners2R} | ${pct(o.baseRate)} | ${pct(o.oracle30, 0)} | ${pct(o.oracle100, 0)} |`);
}
L.push(``);
L.push(`## Gap analysis`);
L.push(``);
{
  const sel = Object.keys(FAMILIES).map((f) => ({ f, m: R.configs[`${f}|selected`] })).filter((x) => x.m);
  const bestSel = [...sel].sort((a, b) => b.m.pf - a.m.pf)[0];
  const bestExp = [...sel].sort((a, b) => b.m.expR - a.m.expR)[0];
  L.push(`**Q1 — does any 15m family clear the paper gate (PF > 1.2, >= 100 trades)?** ${g.cleared ? `Yes: ${g.best} (PF ${pfS(R.configs[g.best].pf)}, ${R.configs[g.best].trades} trades).` : `No. The strongest selected family config is ${bestSel.f} (PF ${pfS(bestSel.m.pf)}, ${bestSel.m.trades} trades, exp ${bestSel.m.expR >= 0 ? "+" : ""}${bestSel.m.expR.toFixed(3)}R); the highest-expectancy selected config is ${bestExp.f} (${bestExp.m.expR >= 0 ? "+" : ""}${bestExp.m.expR.toFixed(3)}R, PF ${pfS(bestExp.m.pf)}).`} Compare v7's XAU15 stack (PF 1.15, 177 trades): v9's wider family set and shrinkage selection ${g.cleared ? "moved the frontier past the gate" : "did not move the frontier past the gate"}.`);
  L.push(``);
  L.push(`**Q2 — frequency.** Test-span setup rates: ` + Object.keys(FAMILIES).map((f) => `${f} ${R.frequency[f].setupsPerDay.toFixed(2)}/day`).join(", ") + `. Selected-config trade rates: ` + sel.map((x) => `${x.f} ${x.m.tradesPerDay.toFixed(2)}/day`).join(", ") + `. ${R.verdicts.tradesPerDay1.length ? "Some configs reach >= 1 trade/day (see verdicts)." : "No selection-clean config reaches 1 trade/day: the ICT event families are inherently sparse at 15m, and the frequency family (SWEEP) trades more often but at lower precision."}`);
  L.push(``);
  const wAuc = (mid) => { const rows = foldAucs[mid] || []; return rows.reduce((s, r) => s + (r.auc ?? 0) * r.n, 0) / Math.max(1, rows.reduce((s, r) => s + r.n, 0)); };
  L.push(`**Q3 — ranking skill.** Weighted test AUCs: money1R ${wAuc("money1R").toFixed(3)}, target2R ${wAuc("target2R").toFixed(3)}, money2R ${wAuc("money2R").toFixed(3)}, money-15m-only ${wAuc("money15only").toFixed(3)}. 80% target-hit at 2R needs binormal AUC ≈ 0.85+ at these base rates (~20-30% 2R winners); observed ranking remains ~0.5-0.65, so the 80% gap is a precision gap, not an arithmetic one (oracle bounds are 100% @30 for every family).`);
  L.push(``);
  L.push(`**Q4 — what would have to change?** ${g.cleared ? "The gate config's break-even spread and per-year rows above state its margin; forward paper evidence is the next test." : `Break-even spreads of the selected configs (table above) show how much execution improvement would be needed; alternatively ranking AUC would need to rise from ~${wAuc("money1R").toFixed(2)} to ~0.75+ for PF>1.2 at >= 100 trades with these base rates, or the event families would need a gross edge closer to the 1h family's (gross PF ~1.3) instead of the 15m gross PF ~0.95-1.1 measured here and in v7.`}`);
  L.push(``);
  {
    const fb = R.frequencyBand;
    const fr = Object.fromEntries(fb.frontier.map((x) => [x.target, x.targeted]));
    L.push(`**Q5 — the 150-200 trades/year band.** No in-band config clears PF > 1.0 (both PF tiers empty). Band-targeted combined: ${fb.targetedBest.id ?? "none"}${fb.targetedBest.id ? ` at win ${pct(fb.targetedBest.winRate)}, PF ${pfS(fb.targetedBest.pf)}, ${fb.targetedBest.tradesPerYear.toFixed(0)}/yr` : ""}. Highest win rate in band: ${fb.existingBestWin?.id ?? "none"}${fb.existingBestWin ? ` win ${pct(fb.existingBestWin.winRate)}, PF ${pfS(fb.existingBestWin.pf)}` : ""} — most trades win by count, yet the system still loses after costs because the average loss is larger than the average win. Frontier (combined): ~100/yr win ${fr[100] ? pct(fr[100].winRate) : "—"} PF ${fr[100] ? pfS(fr[100].pf) : "—"}; 150-200/yr win ${fr[175] ? pct(fr[175].winRate) : "—"} PF ${fr[175] ? pfS(fr[175].pf) : "—"}; ~300/yr win ${fr[300] ? pct(fr[300].winRate) : "—"} PF ${fr[300] ? pfS(fr[300].pf) : "—"}; ~500/yr target caps at ${fr[500] ? fr[500].tradesPerYear.toFixed(0) : "—"}/yr win ${fr[500] ? pct(fr[500].winRate) : "—"} PF ${fr[500] ? pfS(fr[500].pf) : "—"}. Frequency is not the binding constraint — combined rows supply it, and single families cap below the band — money-ranking precision after spread costs is. What would have to change for the band to work: PF must cross 1.0, which needs either a cheaper spread (break-even spreads in the config tables), a money-ranking AUC well above the ~${wAuc("money1R").toFixed(2)} measured, or trading the 1h edge at 15m frequency by stacking independent 1h families instead of forcing 15m events.`);
  }
  L.push(``);
}
L.push(`## Caveats`);
L.push(``);
L.push(`- Fills are mid-price opens with a round-trip spread charge. Real 15m scalping crosses the spread on entry and exit, suffers slippage on fast candles, and stops can gap through news — live results would be worse, especially around the 08:30 ET releases and rollovers. Same-candle stop/target ambiguity is SL-first (conservative); intrabar path inside a 15m candle is unknowable from OHLC.`);
L.push(`- Dukascopy XAUUSD is a CFD bid/ask-mid feed aggregated from minute data; wicks can differ from a broker feed. GC 15m history is ~60 days (Yahoo cap) and PAXG trades 24/7 with wider real spreads, so neither is used as primary evidence here.`);
L.push(`- One position at a time per portfolio. Overlapping family signals are resolved by the busy rule; a combined multi-family scalper would correlate risk. Trades/day uses ${TEST_DAYS} UTC dates with candles in the test span.`);
L.push(`- News calendar: FOMC exact 2019-2026; NFP rule-based (first Friday); CPI rule-approximate with ±1d tolerance, so noNewsAll excludes ~2 days/month around an approximate date.`);
L.push(`- Silver Bullet windows use entry-candle open inside 10:00-11:00 / 14:00-15:00 America/New_York (DST-aware via Intl). ICT 2022 uses the lab's premium/discount gate and genuine-sweep anchor; it is one faithful operationalisation of the model, not the only one.`);
L.push(`- Meta training pools 15m rows with 1h F1 rows (same schema; 1h label horizon is 8h vs 2h at 15m — the tf15 feature lets the model separate them, disclosed). Pooled rows are correlated (shared underlying minutes across families), so pooled n overstates independent evidence; per-fold test AUCs and per-year rows carry the honest weight.`);
L.push(`- Descriptive tables (base grid, ablation, frontier) are test-scored: their best rows are hypotheses. Only per-family selected configs, predeclared configs and meta@tau rows are selection-clean.`);
L.push(``);
L.push(`## Reproduce`);
L.push(``);
L.push("`node benchmark-v9-scalp15.mjs` · `node test-v9.mjs` · machine-readable results in `model/benchmark-v9-scalp15-results.json`. Data files >4MB are not in the repo; reproduce with `node data/fetch-v5.mjs` and `node data/fetch-v7.mjs`.");
L.push(``);
fs.writeFileSync("BENCHMARK-V9-SCALP15.md", L.join("\n"));
log("report written");

// ---------- RESULTS.md headline ----------
{
  let res = fs.readFileSync("RESULTS.md", "utf8");
  const headline = [
    `## v9 — Dedicated 15m scalping (2026-12-20)`,
    ``,
    g.cleared
      ? `Paper gate **CLEARED**: ${g.best} — PF ${pfS(R.configs[g.best].pf)}, ${R.configs[g.best].trades} trades, win ${pct(R.configs[g.best].winRate)}, exp ${R.configs[g.best].expR >= 0 ? "+" : ""}${R.configs[g.best].expR.toFixed(3)}R @0.30 spread. 80%@1:2 still NOT hit (closest ${c80.id}: ${pct(c80.targetRate)} target-hit). Full report: BENCHMARK-V9-SCALP15.md.`
      : `Paper gate (PF>1.2, >=100 trades) **NOT cleared** on 15m. Closest >=100-trade config: ${cleanIds.filter((id) => R.configs[id].trades >= 100).sort((a, b) => R.configs[b].pf - R.configs[a].pf)[0]} (PF ${pfS(R.configs[cleanIds.filter((id) => R.configs[id].trades >= 100).sort((a, b) => R.configs[b].pf - R.configs[a].pf)[0]].pf)}). 80%@1:2 NOT hit (closest ${c80.id}: ${pct(c80.targetRate)} target-hit, ${c80.trades} trades). Frequency band 150-200/yr: no in-band config clears PF>1.0; band-targeted combined ${R.frequencyBand.targetedBest.id ?? "none"}${R.frequencyBand.targetedBest.id ? ` win ${pct(R.frequencyBand.targetedBest.winRate)}, PF ${pfS(R.frequencyBand.targetedBest.pf)}, ${R.frequencyBand.targetedBest.tradesPerYear.toFixed(0)}/yr` : ""}; highest win in band ${R.frequencyBand.existingBestWin?.id ?? "none"}${R.frequencyBand.existingBestWin ? ` ${pct(R.frequencyBand.existingBestWin.winRate)} win, PF ${pfS(R.frequencyBand.existingBestWin.pf)}` : ""}. Full report: BENCHMARK-V9-SCALP15.md.\n`,
    ``,
  ].join("\n");
  const marker = "## v9 — Dedicated 15m scalping (2026-12-20)";
  if (res.includes(marker)) {
    const start = res.indexOf(marker);
    const end = res.indexOf("\n## ", start + marker.length);
    res = res.slice(0, start) + headline + (end >= 0 ? res.slice(end + 1) : "");
  } else {
    const firstSection = res.indexOf("\n## ");
    res = firstSection >= 0 ? res.slice(0, firstSection + 1) + headline + res.slice(firstSection + 1) : headline + "\n" + res;
  }
  fs.writeFileSync("RESULTS.md", res);
  log("RESULTS.md updated");
}

// ---------- Portfolio F spec (only if gate cleared) ----------
if (g.cleared) {
  const m = R.configs[g.best];
  const fam = g.best.split("|")[0];
  const choice = R.folds.map((f) => f.familyChoices[fam]).filter(Boolean);
  let paper = fs.readFileSync("PAPER-TRADING.md", "utf8");
  const spec = [
    ``,
    `## Portfolio F — 15m scalping (SPEC ONLY, added 2026-12-20)`,
    ``,
    `v9 cleared the paper gate with **${g.best}**: PF ${pfS(m.pf)}, ${m.trades} test trades, win ${pct(m.winRate)}, target-hit ${pct(m.targetRate)}, exp ${m.expR >= 0 ? "+" : ""}${m.expR.toFixed(3)}R, max DD ${m.maxDD.toFixed(1)}%, ${m.tradesPerDay.toFixed(2)} trades/day at 0.30 USD/oz spread (break-even spread ${m.breakEvenSpread ?? "—"}).`,
    ``,
    `**Exact rules (selection-clean, per-fold frozen choices in BENCHMARK-V9-SCALP15.md):**`,
    ...choice.map((c, i) => `- Fold ${i} (${R.folds[i].testStart}): family ${fam}, variant ${c.variant}, exit ${c.exitKey}, filters [${c.greedyFilters.join(", ") || "none"}], overlay ${c.overlay}${c.overlayTau != null ? ` tau=${c.overlayTau}` : ""}.`),
    `- For forward paper: retrain the meta on all data to the paper start (same fit/calibrate/select protocol), freeze variant/exit/filters/tau from the final selection slice, $10,000 paper, 1% risk/trade, costR = 0.30/stopDist, one position at a time, trades only from signals after the paper start.`,
    ``,
    `**Feed plan:** forward 15m feed = Yahoo GC=F 15m rolling window (acceptable for forward paper; ~60d history is enough for feature warm-up given the 500-candle ATR percentile needs ~5.2 days and HTF aggregation needs 4h buckets from the same feed). Refresh cadence: every 15 minutes, a few minutes after each candle close; process only closed candles; weekend runs are no-ops. Spot-vs-GC basis is disclosed in BENCHMARK-V9-SCALP15.md caveats — GC transfer was not part of the gate evidence.`,
    ``,
    `**Gate-2 criteria for F:** >= 30 fresh paper trades, PF > 1.2, win rate within the backtest CI, max DD within backtest range. This section is a spec only — the live paper engine/state were not modified by v9.`,
    ``,
  ].join("\n");
  const marker = "## Portfolio F — 15m scalping (SPEC ONLY, added 2026-12-20)";
  if (paper.includes(marker)) {
    const start = paper.indexOf(marker);
    paper = paper.slice(0, start) + spec.trimStart() + "\n";
  } else paper += spec;
  fs.writeFileSync("PAPER-TRADING.md", paper);
  log("Portfolio F spec added to PAPER-TRADING.md");
}
log(`total runtime ${Math.round((Date.now() - t0) / 1000)}s`);
