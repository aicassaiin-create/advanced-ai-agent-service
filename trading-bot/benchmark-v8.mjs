// v8 SPOT-ARENA benchmark: MSS+displacement FVG scored directly on spot
// XAUUSD (Dukascopy 1h 2019-2026 primary arena; 15m secondary arena),
// spread costs 0.30 USD/oz round trip (sensitivity 0.20/0.50).
// Walk-forward yearly folds (test 2021..2026), purge by label end,
// validation-only tuning (entry, tau, greedy filters, calibration).
//
// v7 scalping findings folded in:
//  - MONEY-LABEL meta (predict P(net R > 0 after spread)) as a primary
//    variant alongside target-hit labels; both reported.
//  - Session-conditioned thresholds (tau per session bucket).
//  - Min-stop filter: stop distance >= 3x spread.
//  - Per-fold Platt recalibration on validation; calibration stability
//    reported per fold.
//
// Paper trading only. Not financial advice.

import fs from "node:fs";
import {
  buildSpotCandidates, portfolioV8, statsV8, outcomeOf,
  SPREAD_PRIMARY, SPREAD_SENS, FEATURE_NAMES_V8,
} from "./engine/events-v8.mjs";
import { trainGBDT, predictGBDT, plattFit, plattApply, brierScore } from "./engine/model-v2.mjs";
import { trainLogisticV6, predictLogisticV6, trainRF, predictRF, aucScore } from "./engine/meta-v6.mjs";

const T = (s) => Date.parse(s);
const CACHE = "/tmp/v8-cache.json";

function loadCandles(path) {
  return JSON.parse(fs.readFileSync(path, "utf8")).candles;
}
function buildAll() {
  if (fs.existsSync(CACHE)) {
    const c = JSON.parse(fs.readFileSync(CACHE, "utf8"));
    if (c.version === 2) return c;
  }
  const spot1h = buildSpotCandidates(loadCandles("data/XAUUSD-1h-long.json"), { asset: "XAU", tf: "1h" });
  const spot15m = buildSpotCandidates(loadCandles("data/XAUUSD-15m-long.json"), { asset: "XAU", tf: "15m" });
  const gc = buildSpotCandidates(loadCandles("data/GC-1h.json"), { asset: "GC", tf: "1h" });
  const out = { version: 2, spot1h, spot15m, gc };
  fs.writeFileSync(CACHE, JSON.stringify(out));
  return out;
}
const { spot1h, spot15m, gc } = buildAll();
const S1 = spot1h.candidates, S15 = spot15m.candidates, GC = gc.candidates;

// ---------- labels ----------
function labelOf(cand, exitKey, kind) {
  const o = outcomeOf(cand, "edge", exitKey);
  if (!o) return null;
  if (kind === "target") return o.targetHit ? 1 : 0;
  return o.r > 0 ? 1 : 0; // money label: net R after spread
}
const LABEL_DEFS = [
  { id: "t2R", exit: "pure2R", kind: "target" },
  { id: "m2R", exit: "pure2R", kind: "money" },
  { id: "t1R", exit: "pure1R", kind: "target" },
  { id: "m1R", exit: "pure1R", kind: "money" },
  { id: "mP", exit: "partialBE", kind: "money" },
];

// ---------- meta ensemble ----------
const GBDT_CFG = { trees: 180, maxDepth: 2, lr: 0.05, minLeaf: 15, maxFeatures: 16, subsample: 0.85, lambda: 1.0 };
function trainEnsemble(X, y, seed = 42) {
  const gbdt = trainGBDT(X, y, { ...GBDT_CFG, seed });
  const logi = trainLogisticV6(X, y, {});
  const rf = trainRF(X, y, { trees: 200, maxDepth: 6, minLeaf: 5, seed });
  return { gbdt, logi, rf };
}
function predictEnsemble(model, X) {
  const a = predictGBDT(model.gbdt, X), b = predictLogisticV6(model.logi, X), c = predictRF(model.rf, X);
  return X.map((_, i) => (a[i] + b[i] + c[i]) / 3);
}
function predictParts(model, X) {
  return { gbdt: predictGBDT(model.gbdt, X), logi: predictLogisticV6(model.logi, X), rf: predictRF(model.rf, X) };
}

// ---------- filters ----------
const stopDistUsd = (c) => c.entries.edge?.outcomes?.pure1R?.risk ?? null;
export const FILTERS_V8 = [
  { id: "htfEma", name: "4h EMA50-slope aligned", fn: (c) => c.feat.htfAligned === 1 },
  { id: "htfCombo", name: "HTF EMA + BOS aligned", fn: (c) => c.feat.htfAligned === 1 && c.feat.htfBosAligned === 1 },
  { id: "dailyAlign", name: "Daily EMA50-slope aligned", fn: (c) => c.feat.dailyAligned === 1 },
  { id: "atrHi", name: "ATR percentile >= 0.5", fn: (c) => c.feat.atrPctile >= 0.5 },
  { id: "disp2", name: "Displacement >= 2 ATR", fn: (c) => c.feat.dispAtrMult >= 2 },
  { id: "sizeMid", name: "FVG size 0.25-1 ATR", fn: (c) => c.feat.sizeAtr >= 0.25 && c.feat.sizeAtr <= 1 },
  { id: "sizeBig", name: "FVG size >= 0.5 ATR", fn: (c) => c.feat.sizeAtr >= 0.5 },
  { id: "ob", name: "Order-block overlap", fn: (c) => c.feat.obOverlap === 1 },
  { id: "sweepSess", name: "Session-pool sweep before", fn: (c) => c.feat.sweepSession === 1 },
  { id: "chainDisc", name: "ICT-A chain discount", fn: (c) => c.feat.chainDisc === 1 },
  { id: "roomPool2", name: "Pool room >= 2R", fn: (c) => c.feat.roomPoolR >= 2 },
  { id: "roomSwing2", name: "Swing room >= 2R", fn: (c) => c.feat.roomSwingR >= 2 },
  { id: "sessLN", name: "London KZ or NY AM touch", fn: (c) => c.feat.sessLondon === 1 || c.feat.sessNy === 1 },
  { id: "sessNoAsia", name: "Touch outside Asian session", fn: (c) => c.feat.sessAsian === 0 },
  { id: "volExp", name: "Vol expansion >= 1.1", fn: (c) => c.feat.volExp >= 1.1 },
  { id: "newsFree", name: "No CPI/NFP/FOMC +-30m at entry", fn: (c) => c.feat.newsExposed === 0 },
  { id: "minStop3x", name: "Stop distance >= 3x spread (0.90 USD)", fn: (c) => { const s = stopDistUsd(c); return s !== null && s >= 3 * SPREAD_PRIMARY; } },
  { id: "ceDepth", name: "Touch reached CE depth", fn: (c) => c.feat.reachedCE === 1 },
  { id: "trendStr", name: "Trend strength aligned > 0", fn: (c) => c.feat.trendStrength > 0 },
];
const filterById = Object.fromEntries(FILTERS_V8.map((f) => [f.id, f]));

// ---------- portfolio helpers ----------
function runConfig(cands, { entry, exit, take }) {
  const { trades } = portfolioV8(cands, take, entry, exit);
  return { trades, stats: statsV8(trades) };
}
function winOf(stats, exit) {
  return exit === "partialBE" ? stats.moneyRate : stats.targetRate;
}
function tuneTau(valCands, scores, { entry, exit, objective = "win", minTrades = 20 }) {
  const scored = valCands.map((c, i) => ({ c, p: scores[i] })).filter((s) => s.p !== null && s.p !== undefined);
  const taus = [];
  for (let v = 0.05; v <= 0.901; v += 0.025) taus.push(Number(v.toFixed(3)));
  const evalTau = (tau) => {
    const take = (c) => { const s = scored.find((x) => x.c === c); return s && s.p >= tau; };
    const { stats } = runConfig(valCands, { entry, exit, take });
    return { tau, stats };
  };
  const pick = (requirePf) => {
    let best = null;
    for (const tau of taus) {
      const { stats } = evalTau(tau);
      if (stats.trades < minTrades) continue;
      if (requirePf && !(stats.pf > 1)) continue;
      const key = objective === "win" ? winOf(stats, exit) : stats.expR;
      const tie = objective === "win" ? stats.expR : winOf(stats, exit);
      if (!best || key > best.key || (key === best.key && tie > best.tie)) best = { tau, stats, key, tie };
    }
    return best;
  };
  let best = objective === "win" ? pick(true) : null;
  if (best) return { ...best, fallback: false };
  best = pick(false);
  if (best) return { ...best, fallback: true, fallbackKind: "pf-gate-dropped" };
  // 60% coverage quantile fallback
  const ps = scored.map((s) => s.p).sort((a, b) => b - a);
  const tau = ps.length ? ps[Math.min(ps.length - 1, Math.max(0, Math.floor(0.6 * ps.length) - 1))] : 0.5;
  return { tau, stats: evalTau(tau).stats, fallback: true, fallbackKind: "quantile-60" };
}

function sessionBucket(c) {
  if (c.feat.sessNy) return "ny";
  if (c.feat.sessLondon) return "london";
  if (c.feat.sessAsian) return "asia";
  return "other";
}
function tuneSessionTau(valCands, scores, { entry, exit }) {
  const global = tuneTau(valCands, scores, { entry, exit, objective: "win" });
  const taus = { global: global.tau };
  for (const b of ["asia", "london", "ny", "other"]) {
    const sub = valCands.filter((c) => sessionBucket(c) === b);
    const subScores = sub.map((c) => scores[valCands.indexOf(c)]);
    if (sub.length >= 15) {
      const t = tuneTau(sub, subScores, { entry, exit, objective: "win", minTrades: 10 });
      taus[b] = t.tau;
    } else taus[b] = global.tau;
  }
  return taus;
}

function greedyFilters(valCands, { entry, exit, minTrades = 25, maxFilters = 4 }) {
  const evalSet = (ids) => {
    const take = (c) => ids.every((id) => filterById[id].fn(c));
    return runConfig(valCands, { entry, exit, take }).stats;
  };
  let current = [], curStats = evalSet([]);
  const trace = [{ filters: [], win: winOf(curStats, exit), trades: curStats.trades, pf: curStats.pf, expR: curStats.expR }];
  for (let step = 0; step < maxFilters; step++) {
    let bestAdd = null;
    for (const f of FILTERS_V8) {
      if (current.includes(f.id)) continue;
      const st = evalSet([...current, f.id]);
      if (st.trades < minTrades) continue;
      const key = winOf(st, exit);
      const curKey = winOf(curStats, exit);
      const improves = (st.pf > 1 && !(curStats.pf > 1)) || (key > curKey + 0.005 && st.expR >= curStats.expR - 0.02);
      if (!improves) continue;
      if (!bestAdd || key > bestAdd.key || (key === bestAdd.key && st.expR > bestAdd.stats.expR)) bestAdd = { id: f.id, stats: st, key };
    }
    if (!bestAdd) break;
    current = [...current, bestAdd.id];
    curStats = bestAdd.stats;
    trace.push({ filters: [...current], win: winOf(curStats, exit), trades: curStats.trades, pf: curStats.pf, expR: curStats.expR });
  }
  return { filters: current, stats: curStats, trace };
}

// ---------- folds ----------
const FOLD_TEST_STARTS = ["2021-01-01", "2022-01-01", "2023-01-01", "2024-01-01", "2025-01-01", "2026-01-01"].map(T);
const TEST_END = T("2026-12-20");
function foldWindows() {
  return FOLD_TEST_STARTS.map((s, i) => ({ fold: i, testStart: s, testEnd: i + 1 < FOLD_TEST_STARTS.length ? FOLD_TEST_STARTS[i + 1] : TEST_END }));
}

function splitTrainVal(pool, testStart) {
  const train = pool.filter((c) => c.labelEndTime <= testStart && labelOf(c, "pure2R", "target") !== null);
  train.sort((a, b) => a.decisionTime - b.decisionTime);
  const cut = Math.floor(train.length * 0.7);
  const valStart = train.length ? train[cut].decisionTime : testStart;
  const fit = train.filter((c) => c.labelEndTime <= valStart);
  const val = train.filter((c) => c.decisionTime >= valStart);
  return { train, fit, val, valStart };
}

function trainMetaForLabel(fit, val, labelDef, seed = 42) {
  const mk = (set) => set.map((c) => ({ c, y: labelOf(c, labelDef.exit, labelDef.kind) })).filter((r) => r.y !== null);
  const fitRows = mk(fit), valRows = mk(val);
  if (fitRows.length < 30 || valRows.length < 10) return null;
  const X = fitRows.map((r) => r.c.x), y = fitRows.map((r) => r.y);
  const model = trainEnsemble(X, y, seed);
  const valRaw = predictEnsemble(model, valRows.map((r) => r.c.x));
  const valY = valRows.map((r) => r.y);
  const platt = plattFit(valRaw, valY);
  const valCal = plattApply(platt, valRaw);
  const parts = predictParts(model, valRows.map((r) => r.c.x));
  return {
    model, platt,
    valAuc: aucScore(valCal, valY),
    valAucParts: { gbdt: aucScore(parts.gbdt, valY), logi: aucScore(parts.logi, valY), rf: aucScore(parts.rf, valY) },
    valBrier: brierScore(valCal, valY),
    valMeanP: valCal.reduce((s, v) => s + v, 0) / valCal.length,
    valBaseRate: valY.reduce((s, v) => s + v, 0) / valY.length,
    fitCount: fitRows.length, valCount: valRows.length,
  };
}
function predictMeta(meta, cands) {
  if (!meta) return cands.map(() => null);
  return plattApply(meta.platt, predictEnsemble(meta.model, cands.map((c) => c.x)));
}

// ---------- main run ----------
const EXITS_MAIN = ["pure2R", "pure1R", "partialBE"];
const results = { generated: new Date().toISOString(), pools: {}, folds: [], configs: {}, frontier: {}, ablation: {}, transfer: {}, calibration: [] };
results.pools = {
  spot1h: { accounting: spot1h.accounting, candidates: S1.length },
  spot15m: { accounting: spot15m.accounting, candidates: S15.length },
  gc: { accounting: gc.accounting, candidates: GC.length },
};

const testMonths = (TEST_END - FOLD_TEST_STARTS[0]) / (30.44 * 86400000);
const aggTrades = {}; // configId -> trades[] (each tagged with fold)
function addAgg(id, trades, fold = null) { (aggTrades[id] ||= []).push(...trades.map((t) => ({ ...t, fold }))); }
const foldAucs = {}; // labelId -> [{fold, auc, n}]
const testScored = []; // {cand, pMoney2R, pTarget2R} for frontier

for (const fw of foldWindows()) {
  const test1h = S1.filter((c) => c.decisionTime >= fw.testStart && c.decisionTime < fw.testEnd);
  const test15 = S15.filter((c) => c.decisionTime >= fw.testStart && c.decisionTime < fw.testEnd);
  const pooledPool = [...S1, ...S15, ...GC];
  const spotSplit = splitTrainVal(S1, fw.testStart);
  const pooledSplit = splitTrainVal(pooledPool, fw.testStart);
  const foldInfo = { ...fw, testStartISO: new Date(fw.testStart).toISOString(), test1h: test1h.length, test15m: test15.length, trainSpot: spotSplit.train.length, trainPooled: pooledSplit.train.length, choices: {} };

  // Entry choice on spot validation (unfiltered, avg exp of pure2R+partial)
  let bestEntry = "edge", bestEntryScore = -Infinity;
  for (const entry of ["edge", "q25"]) {
    const s2 = runConfig(spotSplit.val, { entry, exit: "pure2R", take: () => true }).stats;
    const sP = runConfig(spotSplit.val, { entry, exit: "partialBE", take: () => true }).stats;
    const score = (s2.expR + sP.expR) / 2;
    if (score > bestEntryScore) { bestEntryScore = score; bestEntry = entry; }
  }
  foldInfo.choices.entry = bestEntry;

  // Train metas (pooled primary + spot-only secondary) per label
  const metas = {};
  for (const ld of LABEL_DEFS) {
    metas[`pooled-${ld.id}`] = trainMetaForLabel(pooledSplit.fit, pooledSplit.val, ld);
    metas[`spot-${ld.id}`] = trainMetaForLabel(spotSplit.fit, spotSplit.val, ld);
  }
  foldInfo.metaVal = {};
  for (const [k, m] of Object.entries(metas)) {
    foldInfo.metaVal[k] = m ? { valAuc: m.valAuc, parts: m.valAucParts, valBrier: m.valBrier, valMeanP: m.valMeanP, valBaseRate: m.valBaseRate, fit: m.fitCount, val: m.valCount } : null;
  }

  // Test AUCs (spot 1h test candidates, edge labels)
  foldInfo.testAuc = {};
  for (const ld of LABEL_DEFS) {
    for (const poolKind of ["pooled", "spot"]) {
      const m = metas[`${poolKind}-${ld.id}`];
      if (!m) continue;
      const rows = test1h.map((c) => ({ c, y: labelOf(c, ld.exit, ld.kind) })).filter((r) => r.y !== null);
      const ps = predictMeta(m, rows.map((r) => r.c));
      const auc = aucScore(ps, rows.map((r) => r.y));
      foldInfo.testAuc[`${poolKind}-${ld.id}`] = { auc, n: rows.length };
      (foldAucs[`${poolKind}-${ld.id}`] ||= []).push({ fold: fw.fold, auc, n: rows.length });
      if (poolKind === "pooled" && (ld.id === "m2R" || ld.id === "t2R")) {
        const testBrier = brierScore(ps, rows.map((r) => r.y));
        results.calibration.push({ fold: fw.fold, label: ld.id, valMeanP: m.valMeanP, valBaseRate: m.valBaseRate, testMeanP: ps.reduce((s, v) => s + v, 0) / ps.length, testBaseRate: rows.reduce((s, r) => s + r.y, 0) / rows.length, testBrier, valBrier: m.valBrier });
      }
    }
  }
  // frontier scoring capture
  {
    const pM = predictMeta(metas["pooled-m2R"], test1h);
    const pT = predictMeta(metas["pooled-t2R"], test1h);
    test1h.forEach((c, i) => testScored.push({ cand: c, fold: fw.fold, entry: bestEntry, pMoney: pM[i], pTarget: pT[i] }));
  }

  // Validation scores for tau/filter tuning (spot val candidates scored by pooled metas)
  const valCands = spotSplit.val;
  const valScores = {};
  for (const ld of LABEL_DEFS) valScores[ld.id] = predictMeta(metas[`pooled-${ld.id}`], valCands);
  const testScores = {};
  for (const ld of LABEL_DEFS) testScores[ld.id] = predictMeta(metas[`pooled-${ld.id}`], test1h);
  const testScoresSpot = {};
  for (const ld of LABEL_DEFS) testScoresSpot[ld.id] = predictMeta(metas[`spot-${ld.id}`], test1h);

  foldInfo.choices.perExit = {};
  for (const exit of EXITS_MAIN) {
    const moneyLd = exit === "pure2R" ? "m2R" : exit === "pure1R" ? "m1R" : "mP";
    const targetLd = exit === "pure2R" ? "t2R" : exit === "pure1R" ? "t1R" : null;
    const tauWinM = tuneTau(valCands, valScores[moneyLd], { entry: bestEntry, exit, objective: "win" });
    const tauExpM = tuneTau(valCands, valScores[moneyLd], { entry: bestEntry, exit, objective: "exp" });
    const tauWinT = targetLd ? tuneTau(valCands, valScores[targetLd], { entry: bestEntry, exit, objective: "win" }) : null;
    const sessTaus = tuneSessionTau(valCands, valScores[moneyLd], { entry: bestEntry, exit });
    const greedy = greedyFilters(valCands, { entry: bestEntry, exit });
    foldInfo.choices.perExit[exit] = {
      tauWinMoney: tauWinM.tau, tauExpMoney: tauExpM.tau, tauWinTarget: tauWinT?.tau ?? null,
      sessTaus, greedyFilters: greedy.filters, greedyTrace: greedy.trace,
    };

    const scoreMap = (cands, scores) => { const m = new Map(); cands.forEach((c, i) => m.set(c, scores[i])); return m; };
    const tMapM = scoreMap(test1h, testScores[moneyLd]);
    const tMapT = targetLd ? scoreMap(test1h, testScores[targetLd]) : null;
    const tMapMSpot = scoreMap(test1h, testScoresSpot[moneyLd]);
    const passesGreedy = (c) => greedy.filters.every((id) => filterById[id].fn(c));

    const cfgs = [
      [`${exit}|unfiltered-edge`, { entry: "edge", take: () => true }],
      [`${exit}|unfiltered-q25`, { entry: "q25", take: () => true }],
      [`${exit}|unfiltered-chosen`, { entry: bestEntry, take: () => true }],
      [`${exit}|metaMoney@tauWin`, { entry: bestEntry, take: (c) => (tMapM.get(c) ?? -1) >= tauWinM.tau }],
      [`${exit}|metaMoney@tauExp`, { entry: bestEntry, take: (c) => (tMapM.get(c) ?? -1) >= tauExpM.tau }],
      [`${exit}|metaMoneySpot@tauWin`, { entry: bestEntry, take: (c) => (tMapMSpot.get(c) ?? -1) >= tauWinM.tau }],
      [`${exit}|metaMoneySessTau`, { entry: bestEntry, take: (c) => (tMapM.get(c) ?? -1) >= (sessTaus[sessionBucket(c)] ?? sessTaus.global) }],
      [`${exit}|filtersOnly`, { entry: bestEntry, take: passesGreedy }],
      [`${exit}|filters+metaMoney`, { entry: bestEntry, take: (c) => passesGreedy(c) && (tMapM.get(c) ?? -1) >= tauWinM.tau }],
      [`${exit}|minStop3x+metaMoney`, { entry: bestEntry, take: (c) => filterById.minStop3x.fn(c) && (tMapM.get(c) ?? -1) >= tauWinM.tau }],
      [`${exit}|minStop3xOnly`, { entry: bestEntry, take: (c) => filterById.minStop3x.fn(c) }],
      // Predeclared HTF stack (from v6 GC evidence + v8 brief, fixed before v8 test scoring):
      // 4h EMA50-slope + BOS aligned AND ATR percentile >= 0.5.
      [`${exit}|htfStack`, { entry: bestEntry, take: (c) => filterById.htfCombo.fn(c) && filterById.atrHi.fn(c) }],
      [`${exit}|htfStack+metaMoney`, { entry: bestEntry, take: (c) => filterById.htfCombo.fn(c) && filterById.atrHi.fn(c) && (tMapM.get(c) ?? -1) >= tauWinM.tau }],
    ];
    if (tMapT) {
      cfgs.push([`${exit}|metaTarget@tauWin`, { entry: bestEntry, take: (c) => (tMapT.get(c) ?? -1) >= tauWinT.tau }]);
      cfgs.push([`${exit}|htfStack+metaTarget`, { entry: bestEntry, take: (c) => filterById.htfCombo.fn(c) && filterById.atrHi.fn(c) && (tMapT.get(c) ?? -1) >= tauWinT.tau }]);
    }
    for (const [id, cfg] of cfgs) {
      const { trades } = runConfig(test1h, { entry: cfg.entry, exit, take: cfg.take });
      addAgg(id, trades, fw.fold);
    }
    // 15m arena (secondary): unfiltered + pooled money-meta @tauWin (tau from 1h val, disclosed)
    const tMap15 = scoreMap(test15, predictMeta(metas[`pooled-${moneyLd}`], test15));
    addAgg(`${exit}|15m-unfiltered`, runConfig(test15, { entry: "edge", exit, take: () => true }).trades);
    addAgg(`${exit}|15m-metaMoney@tauWin`, runConfig(test15, { entry: "edge", exit, take: (c) => (tMap15.get(c) ?? -1) >= tauWinM.tau }).trades);
    addAgg(`${exit}|15m-minStop3x`, runConfig(test15, { entry: "edge", exit, take: (c) => filterById.minStop3x.fn(c) }).trades);
    addAgg(`${exit}|15m-htfStack`, runConfig(test15, { entry: "edge", exit, take: (c) => filterById.htfCombo.fn(c) && filterById.atrHi.fn(c) }).trades);
  }
  results.folds.push(foldInfo);
  console.log(`fold ${fw.fold} done: test1h=${test1h.length} entry=${bestEntry}`);
}

// ---------- aggregate configs ----------
for (const [id, trades] of Object.entries(aggTrades)) {
  trades.sort((a, b) => a.o.entryTime - b.o.entryTime);
  results.configs[id] = statsV8(trades, { months: testMonths });
}
// spread sensitivity for headline configs
results.spreadSensitivity = {};
for (const id of Object.keys(aggTrades)) {
  if (!/metaMoney@tauWin|unfiltered-chosen|filters\+metaMoney/.test(id)) continue;
  const [exit, name] = id.split("|");
  results.spreadSensitivity[id] = {};
  for (const sp of SPREAD_SENS) {
    const trades = aggTrades[id].map((t) => ({ cand: t.cand, o: outcomeOf(t.cand, t.cand.entries.edge && id.includes("edge") ? "edge" : "edge", exit, sp) })).filter((t) => t.o);
    // NOTE: sensitivity recomputes R at the other spread on the same taken trades (selection frozen at 0.30)
    const reTrades = aggTrades[id].map((t) => ({ cand: t.cand, o: { ...t.o, r: t.o.grossR - sp / t.o.risk, win: t.o.grossR - sp / t.o.risk > 0 } }));
    results.spreadSensitivity[id][sp] = statsV8(reTrades, { months: testMonths });
  }
}

// ---------- oracle bounds + frontier (descriptive) ----------
const allTest1h = S1.filter((c) => c.decisionTime >= FOLD_TEST_STARTS[0] && c.decisionTime < TEST_END);
results.oracle = {};
for (const exit of EXITS_MAIN) {
  const filled = allTest1h.filter((c) => outcomeOf(c, "edge", exit));
  const wins = filled.filter((c) => { const o = outcomeOf(c, "edge", exit); return exit === "partialBE" ? o.r > 0 : o.targetHit; }).length;
  results.oracle[exit] = { candidates: filled.length, wins, baseRate: filled.length ? wins / filled.length : 0, oracle30: Math.min(1, wins / 30), oracle50: Math.min(1, wins / 50), oracle100: Math.min(1, wins / 100) };
}
function frontierFor(scoreKey, exit) {
  const out = {};
  for (const k of [30, 50, 100]) {
    let best = null;
    for (let v = 0.05; v <= 0.95; v += 0.025) {
      const tau = Number(v.toFixed(3));
      const cands = testScored.filter((s) => s[scoreKey] !== null && s[scoreKey] >= tau).map((s) => s.cand);
      const { trades } = portfolioV8(cands, () => true, "edge", exit);
      const st = statsV8(trades, { months: testMonths });
      if (st.trades < k) continue;
      const win = winOf(st, exit);
      if (!best || win > best.win || (win === best.win && st.expR > best.stats.expR)) best = { tau, win, stats: st };
    }
    out[`ge${k}`] = best;
  }
  return out;
}
results.frontier = {
  moneyMeta_pure2R: frontierFor("pMoney", "pure2R"),
  targetMeta_pure2R: frontierFor("pTarget", "pure2R"),
  moneyMeta_partial: frontierFor("pMoney", "partialBE"),
};

// ---------- ablation (descriptive, test, edge entry) ----------
for (const exit of ["pure2R", "partialBE"]) {
  const base = runConfig(allTest1h, { entry: "edge", exit, take: () => true }).stats;
  results.ablation[exit] = { base, filters: {} };
  for (const f of FILTERS_V8) {
    const st = runConfig(allTest1h, { entry: "edge", exit, take: (c) => f.fn(c) }).stats;
    results.ablation[exit].filters[f.id] = { name: f.name, ...st, dWin: winOf(st, exit) - winOf(base, exit) };
  }
}

// ---------- AUC summary ----------
results.aucSummary = {};
for (const [k, rows] of Object.entries(foldAucs)) {
  const wMean = rows.reduce((s, r) => s + (r.auc ?? 0) * r.n, 0) / rows.reduce((s, r) => s + r.n, 0);
  results.aucSummary[k] = { folds: rows, weightedMean: wMean };
}

// ---------- GC transfer ----------
{
  const cutoff = T("2025-07-01");
  const spotSplit = splitTrainVal(S1, cutoff);
  const pooledSplit = splitTrainVal([...S1, ...S15], cutoff);
  const gcWindow = GC.filter((c) => c.decisionTime >= cutoff);
  results.transfer = { gcWindowCandidates: gcWindow.length };
  for (const exit of EXITS_MAIN) {
    const moneyLd = LABEL_DEFS.find((l) => l.exit === exit && l.kind === "money");
    const meta = trainMetaForLabel(pooledSplit.fit, pooledSplit.val, moneyLd);
    const valScores = predictMeta(meta, spotSplit.val);
    const tau = tuneTau(spotSplit.val, valScores, { entry: "edge", exit, objective: "win" });
    const gcScores = predictMeta(meta, gcWindow);
    const m = new Map(); gcWindow.forEach((c, i) => m.set(c, gcScores[i]));
    const unfiltered = runConfig(gcWindow, { entry: "edge", exit, take: () => true }).stats;
    const filtered = runConfig(gcWindow, { entry: "edge", exit, take: (c) => (m.get(c) ?? -1) >= tau.tau }).stats;
    const htfStackGc = runConfig(gcWindow, { entry: "edge", exit, take: (c) => filterById.htfCombo.fn(c) && filterById.atrHi.fn(c) }).stats;
    const htfStackMetaGc = runConfig(gcWindow, { entry: "edge", exit, take: (c) => filterById.htfCombo.fn(c) && filterById.atrHi.fn(c) && (m.get(c) ?? -1) >= tau.tau }).stats;
    const rows = gcWindow.map((c) => ({ c, y: labelOf(c, exit, "money") })).filter((r) => r.y !== null);
    const auc = meta ? aucScore(predictMeta(meta, rows.map((r) => r.c)), rows.map((r) => r.y)) : null;
    results.transfer[exit] = { tau: tau.tau, gcAucMoney: auc, unfiltered, spotMetaFiltered: filtered, htfStack: htfStackGc, htfStackMeta: htfStackMetaGc };
  }
}

// ---------- milestones + best product ----------
function milestone(exit, target) {
  const rows = Object.entries(results.configs)
    .filter(([id]) => id.startsWith(`${exit}|`) && !id.includes("15m"))
    .map(([id, st]) => ({ id, win: winOf(st, exit), ...st }));
  const eligible = rows.filter((r) => r.trades >= 30 && r.pf > 1);
  const hit = eligible.filter((r) => r.win >= target).sort((a, b) => b.win - a.win)[0] || null;
  const closest = [...eligible].sort((a, b) => b.win - a.win)[0] || null;
  const closestAny = [...rows.filter((r) => r.trades >= 30)].sort((a, b) => b.win - a.win)[0] || null;
  return { target, hit: !!hit, hitConfig: hit, closestEligible: closest, closestAnyPf: closestAny };
}
results.milestones = {
  pure2R_80: milestone("pure2R", 0.8), pure2R_90: milestone("pure2R", 0.9),
  pure1R_80: milestone("pure1R", 0.8), pure1R_90: milestone("pure1R", 0.9),
  partial_80: milestone("partialBE", 0.8), partial_90: milestone("partialBE", 0.9),
};
{
  const rows = Object.entries(results.configs)
    .filter(([id, st]) => !id.includes("15m") && st.pf >= 1.3 && st.trades >= 50)
    .map(([id, st]) => ({ id, ...st }))
    .sort((a, b) => b.expR - a.expR);
  results.bestProduct = rows[0] || null;
  results.bestProductTop5 = rows.slice(0, 5);
}

// per-fold stability for key configs
results.perFold = {};
for (const id of ["pure2R|htfStack", "pure2R|htfStack+metaTarget", "pure2R|metaTarget@tauWin", "pure2R|filtersOnly", "pure1R|htfStack+metaMoney", "partialBE|htfStack+metaMoney", "pure2R|unfiltered-chosen"]) {
  const trades = aggTrades[id] || [];
  results.perFold[id] = foldWindows().map((fw) => {
    const ft = trades.filter((t) => t.fold === fw.fold);
    const st = statsV8(ft);
    return { fold: fw.fold, year: new Date(fw.testStart).getUTCFullYear(), trades: st.trades, targetRate: st.targetRate, moneyRate: st.moneyRate, pf: st.pf, expR: st.expR };
  });
}

fs.writeFileSync("model/benchmark-v8-results.json", JSON.stringify(results, null, 1));
console.log("configs:", Object.keys(results.configs).length);
for (const [k, m] of Object.entries(results.milestones)) console.log(k, "hit:", m.hit, "closest:", m.closestEligible ? `${m.closestEligible.id} ${(m.closestEligible.win * 100).toFixed(1)}%/${m.closestEligible.trades}tr PF${m.closestEligible.pf.toFixed(2)}` : "none");
console.log("bestProduct:", results.bestProduct ? `${results.bestProduct.id} exp ${results.bestProduct.expR.toFixed(3)} PF ${results.bestProduct.pf.toFixed(2)} ${results.bestProduct.trades}tr` : "none");
console.log("AUC pooled-m2R:", results.aucSummary["pooled-m2R"]?.weightedMean?.toFixed(3), "pooled-t2R:", results.aucSummary["pooled-t2R"]?.weightedMean?.toFixed(3));
