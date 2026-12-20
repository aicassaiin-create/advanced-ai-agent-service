// v13: ranking-skill upgrade — hunt 86% money-win (Siddarth, 2026-12-20).
// Baseline S1 (v8 htfStack+metaMoney partial 50%@1R->BE->2R): 76.7%,
// 30 trades, PF 2.95. H1 (40%@1R->BE->3R): 76.5%, 34 trades, PF 3.43.
// 86% = 26/30 wins. v12 diagnosis: losers indistinguishable by meta p;
// ranking AUC ~0.575 vs ~0.71 needed for 80%, ~0.75+ for 86%.
//
// v13 upgrades: loser-pattern features (engine/meta-v13.mjs), small
// deterministic models (logistic, GBT depth<=3/trees<=50, RF depth 4,
// CDF-rank ensemble), wider/cross-asset training pools. Same honest
// protocol as v8/v12: 6 yearly purged folds, embargo by label end,
// selection (model family, GBT hyper, calibration, tau) on validation
// only, test scored once per predeclared family. v13 families use edge
// entry (H1-style); S1-exit and H1-exit evaluations share the scores.
// The v8 baseline is reproduced with its own fold-entry protocol.
//
// Paper trading only. Not financial advice.

import fs from "node:fs";
import {
  buildSpotCandidates, portfolioV8, statsV8, outcomeOf, FEATURE_NAMES_V8,
} from "./engine/events-v8.mjs";
import { trainGBDT, predictGBDT, plattFit, plattApply } from "./engine/model-v2.mjs";
import { trainLogisticV6, predictLogisticV6, trainRF, predictRF, aucScore } from "./engine/meta-v6.mjs";
import { simulateVariant, portfolioRows } from "./engine/s1-v12.mjs";
import {
  attachV13, trainFamily13, tuneTauV13, brier, calibrationBins,
  aucNeededBinormal, gbtFeatureUsage, FEATURE_NAMES_V13_NEW,
} from "./engine/meta-v13.mjs";
import { buildFvgContext } from "./engine/fvg-v5.mjs";

const T = (s) => Date.parse(s);
const CACHE = "/tmp/v13-cache.json";
const loadCandles = (p) => JSON.parse(fs.readFileSync(p, "utf8")).candles;

function buildAll() {
  if (fs.existsSync(CACHE)) {
    const c = JSON.parse(fs.readFileSync(CACHE, "utf8"));
    if (c.version === 1) return c;
  }
  const defs = [
    ["spot1h", "data/XAUUSD-1h-long.json", "XAU", "1h"],
    ["spot15m", "data/XAUUSD-15m-long.json", "XAU", "15m"],
    ["gc", "data/GC-1h.json", "GC", "1h"],
    ["paxg", "data/PAXGUSDT-1h.json", "PAXG", "1h"],
    ["btc", "data/BTC-USD-1h-3y.json", "BTC", "1h"],
    ["eth", "data/ETH-USD-1h-3y.json", "ETH", "1h"],
  ];
  const out = { version: 1, assets: {} };
  for (const [key, path, asset, tf] of defs) {
    const t0 = Date.now();
    const candles = loadCandles(path);
    const built = buildSpotCandidates(candles, { asset, tf });
    attachV13(built.candidates, candles, { tf });
    out.assets[key] = built;
    console.log(`built ${key}: ${built.candidates.length} candidates (${Date.now() - t0}ms)`);
  }
  fs.writeFileSync(CACHE, JSON.stringify(out));
  return out;
}
const { assets } = buildAll();
const S1 = assets.spot1h.candidates, S15 = assets.spot15m.candidates, GC = assets.gc.candidates;
const PAXG = assets.paxg.candidates, BTC = assets.btc.candidates, ETH = assets.eth.candidates;
const candles = loadCandles("data/XAUUSD-1h-long.json");
const atrArr = buildFvgContext(candles, { dispK: 1.5, maxGapMs: 2 * 3600000 }).atrArr;

const htfStack = (c) => c.feat.htfAligned === 1 && c.feat.htfBosAligned === 1 && c.feat.atrPctile >= 0.5;
const labelMP = (cand) => {
  const o = outcomeOf(cand, "edge", "partialBE");
  return o ? (o.r > 0 ? 1 : 0) : null;
};
const rMP = (cand) => {
  const o = outcomeOf(cand, "edge", "partialBE");
  return o ? o.r : null;
};
// H1 exits (edge entry, 40%@1R -> BE -> 3R) for spot candidates.
for (const c of S1) {
  c.h1o = simulateVariant(candles, atrArr, c, { depthFrac: 0, expiry: 20, partialFrac: 0.4, beTriggerR: 1, runnerR: 3, trailAfterR: null });
}

function splitTrainVal(pool, testStart) {
  const train = pool.filter((c) => c.labelEndTime <= testStart && labelMP(c) !== null);
  train.sort((a, b) => a.decisionTime - b.decisionTime);
  const cut = Math.floor(train.length * 0.7);
  const valStart = train.length ? train[cut].decisionTime : testStart;
  return { train, fit: train.filter((c) => c.labelEndTime <= valStart), val: train.filter((c) => c.decisionTime >= valStart), valStart };
}

const FOLD_TEST_STARTS = ["2021-01-01", "2022-01-01", "2023-01-01", "2024-01-01", "2025-01-01", "2026-01-01"].map(T);
const TEST_END = T("2026-12-20");
const foldWindows = FOLD_TEST_STARTS.map((s, i) => ({ fold: i, testStart: s, testEnd: i + 1 < FOLD_TEST_STARTS.length ? FOLD_TEST_STARTS[i + 1] : TEST_END }));
const testYears = (TEST_END - FOLD_TEST_STARTS[0]) / (365.25 * 86400000);

// ---------- v8 baseline replication (S1) ----------
const GBDT_CFG_V8 = { trees: 180, maxDepth: 2, lr: 0.05, minLeaf: 15, maxFeatures: 16, subsample: 0.85, lambda: 1.0 };
function trainEnsembleV8(X, y, seed = 42) {
  return { gbdt: trainGBDT(X, y, { ...GBDT_CFG_V8, seed }), logi: trainLogisticV6(X, y, {}), rf: trainRF(X, y, { trees: 200, maxDepth: 6, minLeaf: 5, seed }) };
}
function predictEnsembleV8(model, X) {
  const a = predictGBDT(model.gbdt, X), b = predictLogisticV6(model.logi, X), c = predictRF(model.rf, X);
  return X.map((_, i) => (a[i] + b[i] + c[i]) / 3);
}
function trainMetaV8(fit, val) {
  const mk = (set) => set.map((c) => ({ c, y: labelMP(c) })).filter((r) => r.y !== null);
  const fitRows = mk(fit), valRows = mk(val);
  if (fitRows.length < 30 || valRows.length < 10) return null;
  const model = trainEnsembleV8(fitRows.map((r) => r.c.x), fitRows.map((r) => r.y));
  const valRaw = predictEnsembleV8(model, valRows.map((r) => r.c.x));
  const platt = plattFit(valRaw, valRows.map((r) => r.y));
  return { model, platt, valAuc: aucScore(plattApply(platt, valRaw), valRows.map((r) => r.y)) };
}
const predictMetaV8 = (meta, cands) => (meta ? plattApply(meta.platt, predictEnsembleV8(meta.model, cands.map((c) => c.x))) : cands.map(() => null));
function tuneTauV8(rows, { minTrades = 20 } = {}) {
  const taus = [];
  for (let v = 0.05; v <= 0.901; v += 0.025) taus.push(Number(v.toFixed(3)));
  const evalTau = (tau) => statsV8(portfolioRows(rows, (r) => r.p !== null && r.p >= tau));
  const pick = (requirePf) => {
    let best = null;
    for (const tau of taus) {
      const st = evalTau(tau);
      if (st.trades < minTrades) continue;
      if (requirePf && !(st.pf > 1)) continue;
      if (!best || st.moneyRate > best.stats.moneyRate || (st.moneyRate === best.stats.moneyRate && st.expR > best.stats.expR)) best = { tau, stats: st };
    }
    return best;
  };
  let best = pick(true);
  if (best) return { ...best, fallback: false };
  best = pick(false);
  if (best) return { ...best, fallback: true, fallbackKind: "pf-gate-dropped" };
  const ps = rows.map((r) => r.p).filter((p) => p !== null).sort((a, b) => b - a);
  const tau = ps.length ? ps[Math.min(ps.length - 1, Math.max(0, Math.floor(0.6 * ps.length) - 1))] : 0.5;
  return { tau, stats: evalTau(tau), fallback: true, fallbackKind: "quantile-60" };
}

// ---------- v13 families (predeclared) ----------
const POOLS = {
  P3: () => [...S1, ...S15, ...GC],
  P4: () => [...S1, ...S15, ...GC, ...PAXG, ...BTC, ...ETH],
  P2: () => [...S1],
  P1: () => S1.filter(htfStack),
};
const expWeightOf = (row) => {
  const r = rMP(row.cand);
  return r === null ? 1 : Math.min(2.5, Math.max(0.5, 0.5 + Math.abs(r)));
};
const FAMILIES = [
  { id: "F-logi13", pool: "P3", kind: "logi", feats: "x13", weight: "none", desc: "pooled (spot1h+15m+GC) logistic, v13 features" },
  { id: "F-gbt13", pool: "P3", kind: "gbt", feats: "x13", weight: "none", desc: "pooled small GBT (depth<=3, <=50 trees, val-AUC hyper pick), v13 features" },
  { id: "F-ens13", pool: "P3", kind: "ens", feats: "x13", weight: "none", desc: "pooled CDF-rank ensemble logistic+GBT, v13 features" },
  { id: "F-ens13-xasset", pool: "P4", kind: "ens", feats: "x13", weight: "none", desc: "cross-asset pool (+PAXG/BTC/ETH training only) ensemble, v13 features" },
  { id: "F-ens13-spot", pool: "P2", kind: "ens", feats: "x13", weight: "none", desc: "spot-1h wider MSS+disp pool only (train wider, test htfStack), ensemble, v13 features" },
  { id: "F-ens13-htf", pool: "P1", kind: "ens", feats: "x13", weight: "none", desc: "htfStack-only training pool, ensemble, v13 features" },
  { id: "F-ens13-expw", pool: "P3", kind: "ens", feats: "x13", weight: "exp", desc: "pooled ensemble, expectancy-weighted labels (w=clip(0.5+|r|,0.5,2.5)), v13 features" },
  { id: "F-ens8", pool: "P3", kind: "ens", feats: "x8", weight: "none", desc: "pooled ensemble on v8 features only (feature-upgrade ablation)" },
  { id: "F-rf13", pool: "P3", kind: "rf", feats: "x13", weight: "none", desc: "pooled random forest depth 4, v13 features" },
];

const featOf = (fam, cand) => (fam.feats === "x13" ? cand.x13 : cand.x);
const toRows = (fam, cands) => cands.map((c) => ({ cand: c, x: featOf(fam, c), y: labelMP(c) })).filter((r) => r.y !== null && r.x && r.x.every(Number.isFinite));

function evalFamilyFold(fam, fw, spotSplit, test1h) {
  const poolSplit = splitTrainVal(POOLS[fam.pool](), fw.testStart);
  const fitRows = toRows(fam, poolSplit.fit);
  const valRows = toRows(fam, poolSplit.val);
  if (fitRows.length < 30 || valRows.length < 10) {
    return { family: fam.id, insufficient: true, fitN: fitRows.length, valN: valRows.length };
  }
  const model = trainFamily13(fitRows, valRows, {
    kind: fam.kind, seed: 42,
    extraWeightsOf: fam.weight === "exp" ? expWeightOf : null,
  });
  // spot validation scores (model selection + tau)
  const spotVal = spotSplit.val;
  const pVal = model.predict(spotVal.map((c) => featOf(fam, c)));
  const yVal = spotVal.map(labelMP);
  const valPairs = spotVal.map((c, i) => ({ c, p: pVal[i], y: yVal[i] })).filter((r) => r.y !== null);
  const spotValAuc = valPairs.length >= 10 ? aucScore(valPairs.map((r) => r.p), valPairs.map((r) => r.y)) : null;
  const htfValPairs = valPairs.filter((r) => htfStack(r.c));
  const htfValAuc = htfValPairs.length >= 10 && htfValPairs.some((r) => r.y === 1) && htfValPairs.some((r) => r.y === 0)
    ? aucScore(htfValPairs.map((r) => r.p), htfValPairs.map((r) => r.y)) : null;
  // tau on validation htfStack rows (S1 exits, edge entry)
  const pValMap = new Map(spotVal.map((c, i) => [c, pVal[i]]));
  const valHtfRows = spotVal.filter(htfStack).map((c) => ({ cand: c, o: outcomeOf(c, "edge", "partialBE"), p: pValMap.get(c) })).filter((r) => r.o);
  const tuned = tuneTauV13(valHtfRows, { minTrades: 8 });
  // test
  const pTest = model.predict(test1h.map((c) => featOf(fam, c)));
  const pTestMap = new Map(test1h.map((c, i) => [c, pTest[i]]));
  const testHtf = test1h.filter(htfStack);
  const s1Rows = testHtf.map((c) => ({ cand: c, o: outcomeOf(c, "edge", "partialBE"), p: pTestMap.get(c) })).filter((r) => r.o);
  const h1Rows = testHtf.map((c) => ({ cand: c, o: c.h1o, p: pTestMap.get(c) })).filter((r) => r.o);
  const s1Trades = portfolioRows(s1Rows, (r) => r.p !== null && r.p >= tuned.tau).map((r) => ({ ...r, fold: fw.fold }));
  const h1Trades = portfolioRows(h1Rows, (r) => r.p !== null && r.p >= tuned.tau).map((r) => ({ ...r, fold: fw.fold }));
  const testScores = test1h.map((c, i) => ({ cand: c, p: pTest[i], y: labelMP(c), htf: htfStack(c), fold: fw.fold })).filter((r) => r.y !== null);
  return {
    family: fam.id, insufficient: false, fitN: fitRows.length, valN: valRows.length,
    gbtCfg: model.gbtCfg, poolValAucCalibrated: model.valAucCalibrated, poolValAucs: model.valAucs,
    spotValAuc, htfValAuc,
    tau: tuned.tau, tauFallback: tuned.fallback, tauFallbackKind: tuned.fallbackKind, valStatsAtTau: tuned.stats,
    s1Trades, h1Trades, testScores,
    gbtUsage: model.gbt ? gbtFeatureUsage(model.gbt, fam.feats === "x13" ? [...FEATURE_NAMES_V8, ...FEATURE_NAMES_V13_NEW] : FEATURE_NAMES_V8) : null,
  };
}

// ---------- main ----------
const results = {
  generated: new Date().toISOString(),
  pools: { spot1h: S1.length, spot15m: S15.length, gc: GC.length, paxg: PAXG.length, btc: BTC.length, eth: ETH.length, htfStackSpot: S1.filter(htfStack).length },
  families: FAMILIES.map(({ id, pool, kind, feats, weight, desc }) => ({ id, pool, kind, feats, weight, desc })),
  folds: [], baseline: {}, familyResults: {}, selected: {}, diagnostics: {},
};
const baselineTradesAll = [], baselineTestScores = [], h1BaselineTradesAll = [];
const famAgg = {};
for (const fam of FAMILIES) famAgg[fam.id] = { s1Trades: [], h1Trades: [], testScores: [], folds: [] };
const selectedS1 = [], selectedH1 = [], selectedScores = [];
const selectedFoldInfo = [];

for (const fw of foldWindows) {
  const test1h = S1.filter((c) => c.decisionTime >= fw.testStart && c.decisionTime < fw.testEnd);
  const spotSplit = splitTrainVal(S1, fw.testStart);
  // baseline (v8 protocol)
  const pooledSplit = splitTrainVal([...S1, ...S15, ...GC], fw.testStart);
  let bestEntry = "edge", bestScore = -Infinity;
  for (const entry of ["edge", "q25"]) {
    const s2 = statsV8(portfolioV8(spotSplit.val, () => true, entry, "pure2R").trades);
    const sP = statsV8(portfolioV8(spotSplit.val, () => true, entry, "partialBE").trades);
    const score = (s2.expR + sP.expR) / 2;
    if (score > bestScore) { bestScore = score; bestEntry = entry; }
  }
  const meta8 = trainMetaV8(pooledSplit.fit, pooledSplit.val);
  const p8Val = predictMetaV8(meta8, spotSplit.val);
  const p8ValMap = new Map(spotSplit.val.map((c, i) => [c, p8Val[i]]));
  const baseValRows = spotSplit.val.map((c) => ({ cand: c, o: outcomeOf(c, bestEntry, "partialBE"), p: p8ValMap.get(c) })).filter((r) => r.o);
  const baseTau = tuneTauV8(baseValRows, { minTrades: 20 });
  const p8Test = predictMetaV8(meta8, test1h);
  const p8TestMap = new Map(test1h.map((c, i) => [c, p8Test[i]]));
  const baseTrades = portfolioV8(test1h, (c) => htfStack(c) && (p8TestMap.get(c) ?? -1) >= baseTau.tau, bestEntry, "partialBE").trades
    .map((t) => ({ ...t, fold: fw.fold, p: p8TestMap.get(t.cand) }));
  baselineTradesAll.push(...baseTrades);
  // H1 baseline (v12): v8 selection (htfStack + per-fold v8 tau), edge
  // entry, 40%@1R -> BE -> 3R runner.
  const h1BaseRows = test1h.filter((c) => htfStack(c) && (p8TestMap.get(c) ?? -1) >= baseTau.tau)
    .map((c) => ({ cand: c, o: c.h1o })).filter((r) => r.o);
  h1BaselineTradesAll.push(...portfolioRows(h1BaseRows, () => true).map((r) => ({ ...r, fold: fw.fold })));
  baselineTestScores.push(...test1h.map((c, i) => ({ cand: c, p: p8Test[i], y: labelMP(c), htf: htfStack(c), fold: fw.fold })).filter((r) => r.y !== null));

  // families
  const famFold = [];
  for (const fam of FAMILIES) {
    const r = evalFamilyFold(fam, fw, spotSplit, test1h);
    famFold.push(r);
    if (!r.insufficient) {
      famAgg[fam.id].s1Trades.push(...r.s1Trades);
      famAgg[fam.id].h1Trades.push(...r.h1Trades);
      famAgg[fam.id].testScores.push(...r.testScores);
    }
    famAgg[fam.id].folds.push({
      fold: fw.fold, insufficient: !!r.insufficient, fitN: r.fitN, valN: r.valN,
      gbtCfg: r.gbtCfg ?? null, poolValAucCalibrated: r.poolValAucCalibrated ?? null,
      spotValAuc: r.spotValAuc ?? null, htfValAuc: r.htfValAuc ?? null,
      tau: r.tau ?? null, tauFallback: r.tauFallback ?? null, tauFallbackKind: r.tauFallbackKind ?? null,
      valStatsAtTau: r.valStatsAtTau ?? null,
      s1Test: r.insufficient ? null : statsV8(r.s1Trades),
      h1Test: r.insufficient ? null : statsV8(r.h1Trades),
    });
  }
  // selected track: family with best spot-validation AUC (predeclared);
  // tie-break pool val AUC, then val money-win at tau.
  const eligible = famFold.filter((r) => !r.insufficient && r.spotValAuc !== null);
  eligible.sort((a, b) => (b.spotValAuc - a.spotValAuc) || ((b.poolValAucCalibrated ?? -1) - (a.poolValAucCalibrated ?? -1)) || ((b.valStatsAtTau?.moneyRate ?? -1) - (a.valStatsAtTau?.moneyRate ?? -1)));
  const chosen = eligible[0] || null;
  if (chosen) {
    selectedS1.push(...chosen.s1Trades);
    selectedH1.push(...chosen.h1Trades);
    selectedScores.push(...chosen.testScores);
    selectedFoldInfo.push({ fold: fw.fold, family: chosen.family, spotValAuc: chosen.spotValAuc, tau: chosen.tau, tauFallback: chosen.tauFallback });
  }
  results.folds.push({
    fold: fw.fold, year: new Date(fw.testStart).getUTCFullYear(),
    baseline: { entry: bestEntry, tau: baseTau.tau, tauFallback: baseTau.fallback, metaValAuc: meta8?.valAuc ?? null, test: statsV8(baseTrades) },
    selectedFamily: chosen ? chosen.family : null,
    familyValAucs: Object.fromEntries(famFold.map((r) => [r.family, r.insufficient ? null : r.spotValAuc])),
  });
  console.log(`fold ${fw.fold} baselineTrades=${baseTrades.length} selected=${chosen ? chosen.family : "none"} selS1=${chosen ? chosen.s1Trades.length : 0}`);
}

// ---------- aggregates ----------
const aggStats = (trades) => {
  const sorted = [...trades].sort((a, b) => a.o.entryTime - b.o.entryTime);
  const st = statsV8(sorted);
  return { ...st, tradesPerYear: st.trades / testYears };
};
const perFoldStats = (trades) => foldWindows.map((fw) => ({ fold: fw.fold, year: new Date(fw.testStart).getUTCFullYear(), ...statsV8(trades.filter((t) => t.fold === fw.fold)) }));
const pooledAuc = (scores, htfOnly) => {
  const s = scores.filter((r) => r.p !== null && (!htfOnly || r.htf));
  if (s.length < 10 || !s.some((r) => r.y === 1) || !s.some((r) => r.y === 0)) return null;
  return aucScore(s.map((r) => r.p), s.map((r) => r.y));
};

baselineTradesAll.sort((a, b) => a.o.entryTime - b.o.entryTime);
const baseStats = aggStats(baselineTradesAll);
results.baseline = {
  stats: baseStats,
  expected: { trades: 30, moneyWins: 23, pf: 2.9461181671270804, expR: 0.47712271895419345 },
  verified: baseStats.trades === 30 && baseStats.moneyWins === 23 && Math.abs(baseStats.pf - 2.9461181671270804) < 1e-6 && Math.abs(baseStats.expR - 0.47712271895419345) < 1e-6,
  testAucHtf: pooledAuc(baselineTestScores, true),
  testAucAll: pooledAuc(baselineTestScores, false),
  perFold: perFoldStats(baselineTradesAll),
};
h1BaselineTradesAll.sort((a, b) => a.o.entryTime - b.o.entryTime);
const h1BaseStats = aggStats(h1BaselineTradesAll);
results.h1Baseline = {
  stats: h1BaseStats,
  expected: { trades: 34, moneyWins: 26, pf: 3.43, expR: 0.598 },
  verified: h1BaseStats.trades === 34 && h1BaseStats.moneyWins === 26 && Math.abs(h1BaseStats.pf - 3.43) < 0.02 && Math.abs(h1BaseStats.expR - 0.598) < 0.005,
  perFold: perFoldStats(h1BaselineTradesAll),
};
console.log("BASELINE", JSON.stringify(baseStats), "verified:", results.baseline.verified, "AUC htf:", results.baseline.testAucHtf);
console.log("H1 BASELINE", JSON.stringify(h1BaseStats), "verified:", results.h1Baseline.verified);

const milestoneOf = (st, target) => st.trades >= 30 && st.pf > 1 && st.moneyRate >= target;
for (const fam of FAMILIES) {
  const agg = famAgg[fam.id];
  const s1 = aggStats(agg.s1Trades), h1 = aggStats(agg.h1Trades);
  const htfScores = agg.testScores.filter((r) => r.htf && r.p !== null);
  results.familyResults[fam.id] = {
    s1, h1,
    s1PerFold: perFoldStats(agg.s1Trades), h1PerFold: perFoldStats(agg.h1Trades),
    testAucHtf: pooledAuc(agg.testScores, true), testAucAll: pooledAuc(agg.testScores, false),
    testBrierHtf: htfScores.length ? brier(htfScores.map((r) => r.p), htfScores.map((r) => r.y)) : null,
    calibrationHtf: htfScores.length ? calibrationBins(htfScores.map((r) => r.p), htfScores.map((r) => r.y)) : null,
    meanSpotValAuc: (() => { const v = agg.folds.map((f) => f.spotValAuc).filter((x) => x !== null); return v.length ? v.reduce((s, x) => s + x, 0) / v.length : null; })(),
    milestone80S1: milestoneOf(s1, 0.8), milestone86S1: milestoneOf(s1, 0.86),
    milestone80H1: milestoneOf(h1, 0.8), milestone86H1: milestoneOf(h1, 0.86),
    folds: agg.folds,
  };
}
results.selected = {
  s1: aggStats(selectedS1), h1: aggStats(selectedH1),
  s1PerFold: perFoldStats(selectedS1), h1PerFold: perFoldStats(selectedH1),
  testAucHtf: pooledAuc(selectedScores, true), testAucAll: pooledAuc(selectedScores, false),
  foldChoices: selectedFoldInfo,
  milestone80S1: milestoneOf(aggStats(selectedS1), 0.8), milestone86S1: milestoneOf(aggStats(selectedS1), 0.86),
  milestone80H1: milestoneOf(aggStats(selectedH1), 0.8), milestone86H1: milestoneOf(aggStats(selectedH1), 0.86),
};

// tau frontier on selected track (clean offsets to per-fold taus)
results.selected.tauFrontier = [];
{
  // rebuild per-fold selected rows from stored scores
  for (const off of [-0.15, -0.1, -0.05, 0, 0.05, 0.1, 0.15, 0.2]) {
    const trades = [];
    for (const info of selectedFoldInfo) {
      const rows = selectedScores.filter((r) => r.fold === info.fold && r.htf)
        .map((r) => ({ cand: r.cand, o: outcomeOf(r.cand, "edge", "partialBE"), p: r.p })).filter((r) => r.o);
      trades.push(...portfolioRows(rows, (r) => r.p !== null && r.p >= info.tau + off));
    }
    results.selected.tauFrontier.push({ offset: off, ...aggStats(trades) });
  }
}

// diagnostics: base rates, AUC needed, descriptive frontier, loser flips
{
  const htfTestScores = baselineTestScores.filter((r) => r.htf);
  const baseRate = htfTestScores.length ? htfTestScores.filter((r) => r.y === 1).length / htfTestScores.length : null;
  const selFrac30 = htfTestScores.length ? 30 / htfTestScores.length : null;
  results.diagnostics.htfTestPool = { candidates: htfTestScores.length, moneyWinBaseRate: baseRate, selFracFor30: selFrac30 };
  results.diagnostics.aucNeeded = {
    for80: baseRate !== null ? aucNeededBinormal(baseRate, selFrac30, 0.8) : null,
    for86: baseRate !== null ? aucNeededBinormal(baseRate, selFrac30, 0.86) : null,
  };
  // descriptive test frontier per family (max win at >=30 trades, PF>1) — NOT selection-clean
  results.diagnostics.descriptiveFrontier = {};
  for (const fam of FAMILIES) {
    const scores = famAgg[fam.id].testScores.filter((r) => r.htf && r.p !== null);
    const taus = [...new Set(scores.map((r) => r.p))].sort((a, b) => b - a);
    let best = null;
    for (const tau of taus) {
      const rows = scores.map((r) => ({ cand: r.cand, o: outcomeOf(r.cand, "edge", "partialBE"), p: r.p })).filter((r) => r.o);
      const st = statsV8(portfolioRows(rows, (r) => r.p >= tau));
      if (st.trades >= 30 && st.pf > 1 && (!best || st.moneyRate > best.moneyRate)) best = { tau, ...st };
    }
    results.diagnostics.descriptiveFrontier[fam.id] = best;
  }
  // S1 loser flips under selected track (descriptive)
  const s1Losers = baselineTradesAll.filter((t) => t.o.r <= 0).map((t) => t.cand.id);
  const selIds = new Set(selectedS1.map((t) => t.cand.id));
  const selScoreById = new Map(selectedScores.map((r) => [r.cand.id, r.p]));
  const selTauByFold = new Map(selectedFoldInfo.map((i) => [i.fold, i.tau]));
  const baseFoldById = new Map(baselineTradesAll.map((t) => [t.cand.id, t.fold]));
  results.diagnostics.s1LoserFate = s1Losers.map((id) => ({
    id, stillTaken: selIds.has(id),
    selectedP: selScoreById.get(id) ?? null,
    selectedTau: selTauByFold.get(baseFoldById.get(id)) ?? null,
  }));
  // univariate AUC of new features (pooled spot validation slices)
  const valAll = [];
  for (const fw of foldWindows) valAll.push(...splitTrainVal(S1, fw.testStart).val);
  const seen = new Set(); const valUniq = valAll.filter((c) => (seen.has(c.id) ? false : (seen.add(c.id), true)));
  const yValAll = valUniq.map(labelMP);
  results.diagnostics.univariateValAuc = FEATURE_NAMES_V13_NEW.map((name, i) => {
    const idx = FEATURE_NAMES_V8.length + i;
    const pairs = valUniq.map((c, k) => ({ x: c.x13[idx], y: yValAll[k] })).filter((r) => r.y !== null);
    return { name, auc: pairs.length >= 20 ? aucScore(pairs.map((r) => r.x), pairs.map((r) => r.y)) : null, n: pairs.length };
  }).sort((a, b) => Math.abs((b.auc ?? 0.5) - 0.5) - Math.abs((a.auc ?? 0.5) - 0.5));
  // GBT usage from the last fold of F-gbt13 / F-ens13 (recompute fold 5 usage stored per fold is not kept; use pooled refit on pre-2026 data for reporting only)
  const refitSplit = splitTrainVal(POOLS.P3(), T("2026-01-01"));
  const refitFam = FAMILIES.find((f) => f.id === "F-ens13");
  const refit = trainFamily13(toRows(refitFam, refitSplit.fit), toRows(refitFam, refitSplit.val), { kind: "ens", seed: 42 });
  results.diagnostics.gbtUsageRefit = refit.gbt ? gbtFeatureUsage(refit.gbt, [...FEATURE_NAMES_V8, ...FEATURE_NAMES_V13_NEW]).slice(0, 15) : null;
}

// milestone summary
const famEntries = Object.entries(results.familyResults);
results.milestones = {
  hit80: famEntries.filter(([, r]) => r.milestone80S1 || r.milestone80H1).map(([id, r]) => ({ id, s1: r.milestone80S1, h1: r.milestone80H1 })),
  hit86: famEntries.filter(([, r]) => r.milestone86S1 || r.milestone86H1).map(([id, r]) => ({ id, s1: r.milestone86S1, h1: r.milestone86H1 })),
  selectedHit80: results.selected.milestone80S1 || results.selected.milestone80H1,
  selectedHit86: results.selected.milestone86S1 || results.selected.milestone86H1,
  bestWinGe30S1: famEntries.filter(([, r]) => r.s1.trades >= 30 && r.s1.pf > 1).sort((a, b) => b[1].s1.moneyRate - a[1].s1.moneyRate).slice(0, 5).map(([id, r]) => ({ id, moneyRate: r.s1.moneyRate, trades: r.s1.trades, pf: r.s1.pf, expR: r.s1.expR })),
  bestWinGe30H1: famEntries.filter(([, r]) => r.h1.trades >= 30 && r.h1.pf > 1).sort((a, b) => b[1].h1.moneyRate - a[1].h1.moneyRate).slice(0, 5).map(([id, r]) => ({ id, moneyRate: r.h1.moneyRate, trades: r.h1.trades, pf: r.h1.pf, expR: r.h1.expR })),
  bestAucHtf: famEntries.filter(([, r]) => r.testAucHtf !== null).sort((a, b) => b[1].testAucHtf - a[1].testAucHtf).map(([id, r]) => ({ id, testAucHtf: r.testAucHtf, testAucAll: r.testAucAll })),
};

fs.writeFileSync("model/benchmark-v13-results.json", JSON.stringify(results, null, 1));
console.log("SELECTED S1", JSON.stringify(results.selected.s1));
console.log("SELECTED H1", JSON.stringify(results.selected.h1));
for (const [id, r] of famEntries) {
  console.log(id, `S1 ${(r.s1.moneyRate * 100).toFixed(1)}%/${r.s1.trades}tr/PF${r.s1.pf.toFixed(2)}/${r.s1.expR.toFixed(3)}R`, `H1 ${(r.h1.moneyRate * 100).toFixed(1)}%/${r.h1.trades}tr/PF${r.h1.pf.toFixed(2)}`, `AUChtf ${r.testAucHtf?.toFixed(3)}`);
}
console.log("MILESTONES", JSON.stringify(results.milestones, null, 1));
console.log("AUC NEEDED", JSON.stringify(results.diagnostics.aucNeeded));
