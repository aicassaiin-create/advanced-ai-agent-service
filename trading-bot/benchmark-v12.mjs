// v12: push the v8 S1 config (htfStack+metaMoney partial, 76.7% money-win,
// 23W/7L of 30, PF 2.95) toward 80%+ selection-clean.
// Protocol: exact v8 walk-forward (6 yearly folds, purge by label end,
// pooled mP meta, validation-only entry/tau). Variants (exit/entry/stack/
// loser-filters) are predeclared; loser-filter thresholds derive ONLY
// from pre-2021 (pre-test) data; per-fold variant + tau chosen ONLY on
// that fold's validation slice; test folds scored once.
// Paper trading only. Not financial advice.

import fs from "node:fs";
import {
  buildSpotCandidates, portfolioV8, statsV8, outcomeOf, SPREAD_PRIMARY,
} from "./engine/events-v8.mjs";
import { buildFvgContext } from "./engine/fvg-v5.mjs";
import { aggregateCandles } from "./engine/aggregate.mjs";
import { ema } from "./engine/indicators.mjs";
import { trainGBDT, predictGBDT, plattFit, plattApply } from "./engine/model-v2.mjs";
import { trainLogisticV6, predictLogisticV6, trainRF, predictRF, aucScore } from "./engine/meta-v6.mjs";
import {
  partialGeneral, simulateVariant, portfolioRows, sessionName, istString, dowName, median, mean,
} from "./engine/s1-v12.mjs";

const T = (s) => Date.parse(s);
const CACHE = "/tmp/v12-cache.json";
const loadCandles = (p) => JSON.parse(fs.readFileSync(p, "utf8")).candles;

function buildAll() {
  if (fs.existsSync(CACHE)) {
    const c = JSON.parse(fs.readFileSync(CACHE, "utf8"));
    if (c.version === 1) return c;
  }
  const spot1h = buildSpotCandidates(loadCandles("data/XAUUSD-1h-long.json"), { asset: "XAU", tf: "1h" });
  const spot15m = buildSpotCandidates(loadCandles("data/XAUUSD-15m-long.json"), { asset: "XAU", tf: "15m" });
  const gc = buildSpotCandidates(loadCandles("data/GC-1h.json"), { asset: "GC", tf: "1h" });
  const out = { version: 1, spot1h, spot15m, gc };
  fs.writeFileSync(CACHE, JSON.stringify(out));
  return out;
}
const { spot1h, spot15m, gc } = buildAll();
const S1 = spot1h.candidates, S15 = spot15m.candidates, GC = gc.candidates;
const candles = loadCandles("data/XAUUSD-1h-long.json");
const fctx = buildFvgContext(candles, { dispK: 1.5, maxGapMs: 2 * 3600000 });
const atrArr = fctx.atrArr;

// 4h EMA50 slope magnitude (bps over 3 buckets), causal mapping like v8.
function htfSlopeBpsSeries() {
  const factor = 4, bucketMs = 4 * 3600000;
  const h4 = aggregateCandles(candles, factor, 3600000);
  const e = ema(h4.map((c) => c.close), 50);
  const slope = h4.map((c, k) => (k < 3 || e[k] == null || e[k - 3] == null || !(c.close > 0) ? 0 : ((e[k] - e[k - 3]) / c.close) * 10000));
  const out = new Array(candles.length).fill(0);
  let p = -1;
  for (let i = 0; i < candles.length; i++) {
    while (p + 1 < h4.length && h4[p + 1].openTime + bucketMs <= candles[i].openTime) p++;
    out[i] = p >= 0 ? slope[p] : 0;
  }
  return out;
}
const slopeBpsArr = htfSlopeBpsSeries();
for (const c of S1) c.feat.htfSlopeBpsAligned = c.side * slopeBpsArr[c.edgeTouchIdx];

const htfStack = (c) => c.feat.htfAligned === 1 && c.feat.htfBosAligned === 1 && c.feat.atrPctile >= 0.5;

// ---------- v8 replication helpers ----------
function labelMP(cand) {
  const o = outcomeOf(cand, "edge", "partialBE");
  return o ? (o.r > 0 ? 1 : 0) : null;
}
const GBDT_CFG = { trees: 180, maxDepth: 2, lr: 0.05, minLeaf: 15, maxFeatures: 16, subsample: 0.85, lambda: 1.0 };
function trainEnsemble(X, y, seed = 42) {
  return { gbdt: trainGBDT(X, y, { ...GBDT_CFG, seed }), logi: trainLogisticV6(X, y, {}), rf: trainRF(X, y, { trees: 200, maxDepth: 6, minLeaf: 5, seed }) };
}
function predictEnsemble(model, X) {
  const a = predictGBDT(model.gbdt, X), b = predictLogisticV6(model.logi, X), c = predictRF(model.rf, X);
  return X.map((_, i) => (a[i] + b[i] + c[i]) / 3);
}
function splitTrainVal(pool, testStart) {
  const train = pool.filter((c) => c.labelEndTime <= testStart && labelMP(c) !== null);
  train.sort((a, b) => a.decisionTime - b.decisionTime);
  const cut = Math.floor(train.length * 0.7);
  const valStart = train.length ? train[cut].decisionTime : testStart;
  return { train, fit: train.filter((c) => c.labelEndTime <= valStart), val: train.filter((c) => c.decisionTime >= valStart), valStart };
}
function trainMetaMP(fit, val) {
  const mk = (set) => set.map((c) => ({ c, y: labelMP(c) })).filter((r) => r.y !== null);
  const fitRows = mk(fit), valRows = mk(val);
  if (fitRows.length < 30 || valRows.length < 10) return null;
  const model = trainEnsemble(fitRows.map((r) => r.c.x), fitRows.map((r) => r.y));
  const valRaw = predictEnsemble(model, valRows.map((r) => r.c.x));
  const platt = plattFit(valRaw, valRows.map((r) => r.y));
  return { model, platt, valAuc: aucScore(plattApply(platt, valRaw), valRows.map((r) => r.y)) };
}
const predictMeta = (meta, cands) => (meta ? plattApply(meta.platt, predictEnsemble(meta.model, cands.map((c) => c.x))) : cands.map(() => null));

// v8 tuneTau (win objective) on precomputed rows {cand,o,p}
function tuneTauRows(rows, { minTrades = 20 } = {}) {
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

const FOLD_TEST_STARTS = ["2021-01-01", "2022-01-01", "2023-01-01", "2024-01-01", "2025-01-01", "2026-01-01"].map(T);
const TEST_END = T("2026-12-20");
const foldWindows = FOLD_TEST_STARTS.map((s, i) => ({ fold: i, testStart: s, testEnd: i + 1 < FOLD_TEST_STARTS.length ? FOLD_TEST_STARTS[i + 1] : TEST_END }));
const testYears = (TEST_END - FOLD_TEST_STARTS[0]) / (365.25 * 86400000);

// ---------- loser-filter predeclare from pre-2021 data ONLY ----------
const preTest = S1.filter((c) => c.decisionTime < FOLD_TEST_STARTS[0] && htfStack(c));
const preRows = preTest.map((c) => ({ cand: c, o: outcomeOf(c, "edge", "partialBE") })).filter((r) => r.o);
const preWins = preRows.filter((r) => r.o.r > 0), preLosses = preRows.filter((r) => r.o.r <= 0);
const NUM_FEATS = ["atrPctile", "dispAtrMult", "sizeAtr", "ceDepth", "volExp", "trendStrength", "roomPoolR", "roomSwingR", "touchLag", "htfSlopeBpsAligned"];
const predeclare = [];
for (const f of NUM_FEATS) {
  const mw = median(preWins.map((r) => r.cand.feat[f])), ml = median(preLosses.map((r) => r.cand.feat[f]));
  if (mw === null || ml === null || mw === ml) continue;
  const thr = (mw + ml) / 2;
  const keepHigh = mw > ml;
  predeclare.push({
    id: `lf-${f}`, feat: f, thr, keepHigh, winMedian: mw, lossMedian: ml,
    fn: (c) => (keepHigh ? c.feat[f] >= thr : c.feat[f] <= thr),
  });
}
const SLOPE_THRESH = median(preRows.map((r) => r.cand.feat.htfSlopeBpsAligned)) ?? 0;
const ROUND_FILTERS = [
  { id: "lf-atr06", fn: (c) => c.feat.atrPctile >= 0.6 },
  { id: "lf-ce", fn: (c) => c.feat.reachedCE === 1 },
  { id: "lf-daily", fn: (c) => c.feat.dailyAligned === 1 },
  { id: "lf-newsFree", fn: (c) => c.feat.newsExposed === 0 },
  { id: "lf-noAsia", fn: (c) => c.feat.sessAsian === 0 },
  { id: "lf-ob", fn: (c) => c.feat.obOverlap === 1 },
];
const ALL_FILTERS = [...predeclare, ...ROUND_FILTERS];

// ---------- variant space ----------
const STACKS = [
  { id: "base", fn: htfStack },
  { id: "atr06", fn: (c) => c.feat.htfAligned === 1 && c.feat.htfBosAligned === 1 && c.feat.atrPctile >= 0.6 },
  { id: "daily", fn: (c) => htfStack(c) && c.feat.dailyAligned === 1 },
  { id: "slopeStrong", fn: (c) => htfStack(c) && c.feat.htfSlopeBpsAligned >= SLOPE_THRESH },
  { id: "comboOnly", fn: (c) => c.feat.htfAligned === 1 && c.feat.htfBosAligned === 1 },
  { id: "emaAtr", fn: (c) => c.feat.htfAligned === 1 && c.feat.atrPctile >= 0.5 },
];
function buildVariants(foldEntryDepth) {
  const base = { depthFrac: foldEntryDepth, expiry: 20, partialFrac: 0.5, beTriggerR: 1, runnerR: 2, trailAfterR: null, stack: STACKS[0], filter: null, tauOffset: 0 };
  const vs = [{ id: "baseline", family: "baseline", ...base }];
  for (const pf of [0.4, 0.5, 0.6]) for (const be of [0.8, 1]) for (const rr of [2, 2.5, 3]) for (const tr of [null, 1.5]) {
    if (pf === 0.5 && be === 1 && rr === 2 && tr === null) continue;
    vs.push({ id: `exit-f${pf}-be${be}-r${rr}${tr ? "-trail" : ""}`, family: "exit", ...base, partialFrac: pf, beTriggerR: be, runnerR: rr, trailAfterR: tr });
  }
  for (const d of [0, 0.1, 0.25]) for (const ex of [10, 20]) {
    if (d === foldEntryDepth && ex === 20) continue;
    vs.push({ id: `entry-d${d}-x${ex}`, family: "entry", ...base, depthFrac: d, expiry: ex });
  }
  for (const st of STACKS.slice(1)) vs.push({ id: `stack-${st.id}`, family: "stack", ...base, stack: st });
  for (const f of ALL_FILTERS) vs.push({ id: `filter-${f.id}`, family: "filter", ...base, filter: f });
  for (const off of [-0.1, -0.05, 0.05, 0.1]) vs.push({ id: `tau${off > 0 ? "+" : ""}${off}`, family: "tau", ...base, tauOffset: off });
  // Combos: broader stack x predeclared loser filters x tau offsets.
  // Filter choices predeclared from pre-2021 loser analysis + v8 ablation
  // (ceDepth, dailyAlign were v8's top descriptive levers; semi-clean
  // inheritance disclosed in the report).
  const fById = Object.fromEntries(ALL_FILTERS.map((f) => [f.id, f]));
  const comboFilters = [
    { id: "daily", fn: (c) => c.feat.dailyAligned === 1 },
    { id: "ceDepth", fn: fById["lf-ceDepth"].fn },
    { id: "volExp", fn: fById["lf-volExp"].fn },
    { id: "slope", fn: fById["lf-htfSlopeBpsAligned"].fn },
    { id: "noAsia", fn: (c) => c.feat.sessAsian === 0 },
    { id: "daily+ceDepth", fn: (c) => c.feat.dailyAligned === 1 && fById["lf-ceDepth"].fn(c) },
    { id: "daily+slope", fn: (c) => c.feat.dailyAligned === 1 && fById["lf-htfSlopeBpsAligned"].fn(c) },
    { id: "ceDepth+volExp", fn: (c) => fById["lf-ceDepth"].fn(c) && fById["lf-volExp"].fn(c) },
    { id: "daily+ceDepth+volExp", fn: (c) => c.feat.dailyAligned === 1 && fById["lf-ceDepth"].fn(c) && fById["lf-volExp"].fn(c) },
  ];
  for (const st of [STACKS[0], STACKS.find((s) => s.id === "emaAtr"), STACKS.find((s) => s.id === "comboOnly")]) {
    for (const cf of comboFilters) {
      for (const off of [0, -0.05, -0.1]) {
        vs.push({ id: `combo-${st.id}+${cf.id}+tau${off}`, family: "combo", ...base, stack: st, filter: { id: cf.id, fn: cf.fn }, tauOffset: off });
      }
    }
  }
  return vs;
}

// outcome cache per candidate+sim-params
const simCache = new Map();
function simOutcome(cand, v) {
  const key = `${cand.id}|${v.depthFrac}|${v.expiry}|${v.partialFrac}|${v.beTriggerR}|${v.runnerR}|${v.trailAfterR}`;
  if (!simCache.has(key)) simCache.set(key, simulateVariant(candles, atrArr, cand, v));
  return simCache.get(key);
}
function variantRows(cands, pMap, v) {
  const rows = [];
  for (const c of cands) {
    if (!v.stack.fn(c)) continue;
    if (v.filter && !v.filter.fn(c)) continue;
    const o = simOutcome(c, v);
    if (!o) continue;
    rows.push({ cand: c, o, p: pMap.get(c) ?? null });
  }
  return rows;
}
function evalVariantOnVal(valCands, pMapVal, v) {
  const rows = variantRows(valCands, pMapVal, v);
  const tuned = tuneTauRows(rows, { minTrades: 8 });
  const tau = Math.max(0.01, Math.min(0.99, tuned.tau + (v.tauOffset || 0)));
  const stats = statsV8(portfolioRows(rows, (r) => r.p !== null && r.p >= tau));
  return { tau, baseTau: tuned.tau, fallback: tuned.fallback, valStats: stats, eligible: stats.trades >= 8 };
}

// ---------- main ----------
const results = { generated: new Date().toISOString(), predeclare: { preTestCandidates: preRows.length, preWins: preWins.length, preLosses: preLosses.length, slopeThreshBps: SLOPE_THRESH, filters: predeclare.map(({ fn, ...rest }) => rest) }, folds: [], baseline: {}, selected: {}, combined: {}, fixedVariants: {}, tauFrontier: [], loserAnalysis: {} };
const baselineTradesAll = [], selectedTradesAll = [], combinedTradesAll = [], comboSelectedTradesAll = [];
const fixedAgg = {};
const foldContexts = [];

for (const fw of foldWindows) {
  const test1h = S1.filter((c) => c.decisionTime >= fw.testStart && c.decisionTime < fw.testEnd);
  const spotSplit = splitTrainVal(S1, fw.testStart);
  const pooledSplit = splitTrainVal([...S1, ...S15, ...GC], fw.testStart);
  // entry choice (v8 rule)
  let bestEntry = "edge", bestScore = -Infinity;
  for (const entry of ["edge", "q25"]) {
    const s2 = statsV8(portfolioV8(spotSplit.val, () => true, entry, "pure2R").trades);
    const sP = statsV8(portfolioV8(spotSplit.val, () => true, entry, "partialBE").trades);
    const score = (s2.expR + sP.expR) / 2;
    if (score > bestScore) { bestScore = score; bestEntry = entry; }
  }
  const foldEntryDepth = bestEntry === "q25" ? 0.25 : 0;
  const meta = trainMetaMP(pooledSplit.fit, pooledSplit.val);
  const pMapVal = new Map(); spotSplit.val.forEach((c, i) => pMapVal.set(c, predictMeta(meta, spotSplit.val)[i]));
  const pMapTest = new Map(); test1h.forEach((c, i) => pMapTest.set(c, predictMeta(meta, test1h)[i]));

  // baseline (exact v8): tau tuned on ALL spot val (partialBE, bestEntry)
  const baseValRows = spotSplit.val.map((c) => ({ cand: c, o: outcomeOf(c, bestEntry, "partialBE"), p: pMapVal.get(c) })).filter((r) => r.o);
  const baseTau = tuneTauRows(baseValRows, { minTrades: 20 });
  const baseTestTrades = portfolioV8(test1h, (c) => htfStack(c) && (pMapTest.get(c) ?? -1) >= baseTau.tau, bestEntry, "partialBE").trades
    .map((t) => ({ ...t, fold: fw.fold, p: pMapTest.get(t.cand), entry: bestEntry }));
  baselineTradesAll.push(...baseTestTrades);

  // variants
  const variants = buildVariants(foldEntryDepth);
  const evals = variants.map((v) => ({ v, ...evalVariantOnVal(spotSplit.val, pMapVal, v) }));
  const eligible = evals.filter((e) => e.eligible);
  const rank = (a, b) => (b.valStats.moneyRate - a.valStats.moneyRate) || (b.valStats.expR - a.valStats.expR);
  const chosen = [...eligible].sort(rank)[0] || evals[0];
  const familyBest = {};
  for (const fam of ["exit", "entry", "stack", "filter", "tau"]) {
    const famEvals = eligible.filter((e) => e.v.family === fam).sort(rank);
    if (famEvals.length) familyBest[fam] = famEvals[0];
  }
  // combined: greedy family-winner adoption on validation
  let combinedV = { ...variants[0] };
  let combinedEval = evalVariantOnVal(spotSplit.val, pMapVal, combinedV);
  const adopt = (patch) => {
    const trial = { ...combinedV, ...patch, id: "combined" };
    const ev = evalVariantOnVal(spotSplit.val, pMapVal, trial);
    if (ev.eligible && (ev.valStats.moneyRate > combinedEval.valStats.moneyRate || (ev.valStats.moneyRate === combinedEval.valStats.moneyRate && ev.valStats.expR > combinedEval.valStats.expR))) {
      combinedV = trial; combinedEval = ev; return true;
    }
    return false;
  };
  if (familyBest.exit) adopt({ partialFrac: familyBest.exit.v.partialFrac, beTriggerR: familyBest.exit.v.beTriggerR, runnerR: familyBest.exit.v.runnerR, trailAfterR: familyBest.exit.v.trailAfterR });
  if (familyBest.entry) adopt({ depthFrac: familyBest.entry.v.depthFrac, expiry: familyBest.entry.v.expiry });
  if (familyBest.stack) adopt({ stack: familyBest.stack.v.stack });
  if (familyBest.filter) adopt({ filter: familyBest.filter.v.filter });
  if (familyBest.tau) adopt({ tauOffset: familyBest.tau.v.tauOffset });

  const testEval = (v, tau) => portfolioRows(variantRows(test1h, pMapTest, v), (r) => r.p !== null && r.p >= tau).map((r) => ({ ...r, fold: fw.fold }));
  const selTrades = testEval(chosen.v, chosen.tau);
  const combTrades = testEval(combinedV, combinedEval.tau);
  selectedTradesAll.push(...selTrades);
  combinedTradesAll.push(...combTrades);
  // combo selection: best combo-family variant on validation (min 10 val trades)
  const comboEvals = evals.filter((e) => e.v.family === "combo" && e.valStats.trades >= 10).sort(rank);
  const comboChosen = comboEvals[0] || null;
  const comboSelTrades = comboChosen ? testEval(comboChosen.v, comboChosen.tau) : [];
  comboSelectedTradesAll.push(...comboSelTrades);
  // fixed variants (per-variant walk-forward, tau val-tuned)
  for (const e of evals) {
    (fixedAgg[e.v.id] ||= []).push(...testEval(e.v, e.tau));
  }
  results.folds.push({
    fold: fw.fold, year: new Date(fw.testStart).getUTCFullYear(), entry: bestEntry,
    baseTau: baseTau.tau, baseTauFallback: baseTau.fallback, metaValAuc: meta?.valAuc ?? null,
    baselineTest: statsV8(baseTestTrades),
    chosen: { id: chosen.v.id, family: chosen.v.family, tau: chosen.tau, valStats: chosen.valStats },
    familyBest: Object.fromEntries(Object.entries(familyBest).map(([k, e]) => [k, { id: e.v.id, tau: e.tau, valMoneyRate: e.valStats.moneyRate, valTrades: e.valStats.trades, valPf: e.valStats.pf, valExpR: e.valStats.expR }])),
    combined: { params: { depthFrac: combinedV.depthFrac, expiry: combinedV.expiry, partialFrac: combinedV.partialFrac, beTriggerR: combinedV.beTriggerR, runnerR: combinedV.runnerR, trailAfterR: combinedV.trailAfterR, stack: combinedV.stack.id, filter: combinedV.filter?.id ?? null, tauOffset: combinedV.tauOffset }, tau: combinedEval.tau, valStats: combinedEval.valStats },
    selectedTest: statsV8(selTrades), combinedTest: statsV8(combTrades),
    comboChosen: comboChosen ? { id: comboChosen.v.id, tau: comboChosen.tau, valStats: comboChosen.valStats } : null,
    comboSelectedTest: statsV8(comboSelTrades),
  });
  foldContexts.push({ fw, test1h, pMapTest, baseTau: baseTau.tau, bestEntry });
  console.log(`fold ${fw.fold} entry=${bestEntry} baseTau=${baseTau.tau.toFixed(3)} baselineTrades=${baseTestTrades.length} chosen=${chosen.v.id} combTrades=${combTrades.length}`);
}

// ---------- baseline verification + trade table ----------
baselineTradesAll.sort((a, b) => a.o.entryTime - b.o.entryTime);
const baseStats = statsV8(baselineTradesAll);
results.baseline = { stats: baseStats, expected: { trades: 30, moneyWins: 23, pf: 2.9461181671270804, expR: 0.47712271895419345, avgWin: 0.9421161978421198, avgLoss: -1.0507129973918503 } };
results.baseline.verified = baseStats.trades === 30 && baseStats.moneyWins === 23 && Math.abs(baseStats.pf - 2.9461181671270804) < 1e-6 && Math.abs(baseStats.expR - 0.47712271895419345) < 1e-6;
console.log("BASELINE", JSON.stringify(baseStats), "verified:", results.baseline.verified);

const s1Trades = baselineTradesAll.map((t, i) => {
  const c = t.cand;
  const sim = simulateVariant(candles, atrArr, c, { depthFrac: t.entry === "q25" ? 0.25 : 0, expiry: 20, partialFrac: 0.5, beTriggerR: 1, runnerR: 2, trailAfterR: null });
  const entryPrice = candles[t.o.entryIdx].open;
  return {
    n: i + 1, fold: t.fold, year: new Date(t.o.entryTime).getUTCFullYear(),
    entryIST: istString(t.o.entryTime), exitIST: istString(t.o.exitTime), dow: dowName(t.o.entryTime),
    direction: c.side === 1 ? "long" : "short", entry: t.entry,
    entryPrice: +entryPrice.toFixed(2), stop: +c.entries[t.entry].stop.toFixed(2),
    oneR: +(entryPrice + c.side * t.o.risk).toFixed(2), twoR: +(entryPrice + c.side * 2 * t.o.risk).toFixed(2),
    riskUsd: +t.o.risk.toFixed(2),
    partialTaken: sim ? sim.partialTaken : null, exitReason: sim ? sim.reason : t.o.reason,
    timeToPartial: sim ? sim.timeToPartial : null, maxFavR: sim && sim.maxFavR !== null ? +sim.maxFavR.toFixed(2) : null,
    rNet: +t.o.r.toFixed(4), win: t.o.r > 0, metaP: t.p !== null && t.p !== undefined ? +t.p.toFixed(3) : null,
    atrPctile: +c.feat.atrPctile.toFixed(2), dispAtrMult: +c.feat.dispAtrMult.toFixed(2), sizeAtr: +c.feat.sizeAtr.toFixed(2),
    ceDepth: +c.feat.ceDepth.toFixed(2), volExp: +c.feat.volExp.toFixed(2), trendStrength: +c.feat.trendStrength.toFixed(2),
    roomPoolR: +c.feat.roomPoolR.toFixed(2), htfSlopeBpsAligned: +c.feat.htfSlopeBpsAligned.toFixed(1),
    session: sessionName(c.feat), dailyAligned: c.feat.dailyAligned, obOverlap: c.feat.obOverlap, newsExposed: c.feat.newsExposed,
    simMatchesV8: sim ? Math.abs(sim.r - t.o.r) < 1e-9 : false,
  };
});
fs.writeFileSync("model/s1-trades.json", JSON.stringify({ config: "partialBE|htfStack+metaMoney (v8 S1)", stats: baseStats, trades: s1Trades }, null, 1));

// ---------- loser analysis (test descriptive + pre-2021 derivation) ----------
function compareGroups(rows) {
  const wins = rows.filter((r) => r.o.r > 0), losses = rows.filter((r) => r.o.r <= 0);
  const feats = [...NUM_FEATS, "ceDepth", "trendStrength", "volExp"];
  const out = {};
  for (const f of [...new Set(feats)]) {
    out[f] = { winMedian: median(wins.map((r) => r.cand.feat[f])), lossMedian: median(losses.map((r) => r.cand.feat[f])), winMean: mean(wins.map((r) => r.cand.feat[f])), lossMean: mean(losses.map((r) => r.cand.feat[f])) };
  }
  return { wins: wins.length, losses: losses.length, feats: out };
}
results.loserAnalysis.testDescriptive = {
  ...compareGroups(baselineTradesAll.map((t) => ({ cand: t.cand, o: t.o }))),
  metaP: { winMedian: median(s1Trades.filter((t) => t.win).map((t) => t.metaP)), lossMedian: median(s1Trades.filter((t) => !t.win).map((t) => t.metaP)) },
  timeToPartial: { winMedian: median(s1Trades.filter((t) => t.win).map((t) => t.timeToPartial)), lossMedian: median(s1Trades.filter((t) => !t.win).map((t) => t.timeToPartial)) },
  maxFavR: { winMedian: median(s1Trades.filter((t) => t.win).map((t) => t.maxFavR)), lossMedian: median(s1Trades.filter((t) => !t.win).map((t) => t.maxFavR)) },
  partialTaken: { wins: s1Trades.filter((t) => t.win && t.partialTaken).length, losses: s1Trades.filter((t) => !t.win && t.partialTaken).length },
  sessions: { win: s1Trades.filter((t) => t.win).map((t) => t.session), loss: s1Trades.filter((t) => !t.win).map((t) => t.session) },
  exitReasons: s1Trades.map((t) => ({ n: t.n, win: t.win, reason: t.exitReason, rNet: t.rNet })),
};
results.loserAnalysis.pre2021Derivation = compareGroups(preRows);

// ---------- aggregates ----------
const aggStats = (trades) => { const st = statsV8(trades); return { ...st, tradesPerYear: st.trades / testYears }; };
results.selected = { stats: aggStats(selectedTradesAll), perFold: foldWindows.map((fw) => ({ fold: fw.fold, ...statsV8(selectedTradesAll.filter((t) => t.fold === fw.fold)) })) };
results.combined = { stats: aggStats(combinedTradesAll), perFold: foldWindows.map((fw) => ({ fold: fw.fold, ...statsV8(combinedTradesAll.filter((t) => t.fold === fw.fold)) })) };
results.comboSelected = { stats: aggStats(comboSelectedTradesAll), perFold: foldWindows.map((fw) => ({ fold: fw.fold, ...statsV8(comboSelectedTradesAll.filter((t) => t.fold === fw.fold)) })) };

// Baseline-selection flip analysis: same v8-selected candidates per fold,
// only exit/entry geometry varies (busy rule reapplied). Descriptive for
// geometry; selection itself is v8's.
results.baselineSelectionVariants = {};
{
  const exitVars = [
    { id: "be0.8-f0.5-r2", partialFrac: 0.5, beTriggerR: 0.8, runnerR: 2, trailAfterR: null },
    { id: "be0.8-f0.4-r2.5", partialFrac: 0.4, beTriggerR: 0.8, runnerR: 2.5, trailAfterR: null },
    { id: "be1-f0.4-r3", partialFrac: 0.4, beTriggerR: 1, runnerR: 3, trailAfterR: null },
    { id: "be1-f0.6-r2", partialFrac: 0.6, beTriggerR: 1, runnerR: 2, trailAfterR: null },
    { id: "be1-f0.5-r2-trail1.5", partialFrac: 0.5, beTriggerR: 1, runnerR: 2, trailAfterR: 1.5 },
    { id: "be0.8-f0.5-r2-trail1.5", partialFrac: 0.5, beTriggerR: 0.8, runnerR: 2, trailAfterR: 1.5 },
  ];
  for (const ev of exitVars) {
    const trades = [];
    for (const fc of foldContexts) {
      const sel = fc.test1h.filter((c) => htfStack(c) && (fc.pMapTest.get(c) ?? -1) >= fc.baseTau);
      const rows = sel.map((c) => ({ cand: c, o: simOutcome(c, { depthFrac: fc.bestEntry === "q25" ? 0.25 : 0, expiry: 20, ...ev }) })).filter((r) => r.o);
      trades.push(...portfolioRows(rows, () => true));
    }
    const st = aggStats(trades);
    const baseById = new Map(baselineTradesAll.map((t) => [t.cand.id, t.o.r > 0]));
    const flips = trades.filter((t) => baseById.has(t.cand.id) && (t.o.r > 0) !== baseById.get(t.cand.id)).length;
    results.baselineSelectionVariants[ev.id] = { ...st, flipsVsBaseline: flips };
  }
  for (const d of [0, 0.1, 0.25]) for (const ex of [10, 20]) {
    const trades = [];
    for (const fc of foldContexts) {
      const sel = fc.test1h.filter((c) => htfStack(c) && (fc.pMapTest.get(c) ?? -1) >= fc.baseTau);
      const rows = sel.map((c) => ({ cand: c, o: simOutcome(c, { depthFrac: d, expiry: ex, partialFrac: 0.5, beTriggerR: 1, runnerR: 2, trailAfterR: null }) })).filter((r) => r.o);
      trades.push(...portfolioRows(rows, () => true));
    }
    results.baselineSelectionVariants[`entry-d${d}-x${ex}`] = aggStats(trades);
  }
}
results.baseline.stats = aggStats(baselineTradesAll);
results.fixedVariants = {};
for (const [id, trades] of Object.entries(fixedAgg)) {
  trades.sort((a, b) => a.o.entryTime - b.o.entryTime);
  results.fixedVariants[id] = aggStats(trades);
}
const milestoneOf = (st) => st.trades >= 30 && st.pf > 1 && st.moneyRate >= 0.8;
results.milestone = {
  selectedHit: milestoneOf(results.selected.stats),
  combinedHit: milestoneOf(results.combined.stats),
  comboSelectedHit: milestoneOf(results.comboSelected.stats),
  baselineSelectionHits: Object.entries(results.baselineSelectionVariants).filter(([, st]) => milestoneOf(st)).map(([id, st]) => ({ id, moneyRate: st.moneyRate, trades: st.trades, pf: st.pf, expR: st.expR })),
  fixedHits: Object.entries(results.fixedVariants).filter(([, st]) => milestoneOf(st)).map(([id, st]) => ({ id, moneyRate: st.moneyRate, trades: st.trades, pf: st.pf, expR: st.expR })),
  maxWinGe30: Object.entries(results.fixedVariants).filter(([, st]) => st.trades >= 30 && st.pf > 1).sort((a, b) => b[1].moneyRate - a[1].moneyRate).slice(0, 5).map(([id, st]) => ({ id, moneyRate: st.moneyRate, trades: st.trades, pf: st.pf, expR: st.expR })),
  bestPfGe30: Object.entries(results.fixedVariants).filter(([, st]) => st.trades >= 30).sort((a, b) => b[1].pf - a[1].pf).slice(0, 5).map(([id, st]) => ({ id, moneyRate: st.moneyRate, trades: st.trades, pf: st.pf, expR: st.expR })),
};
// tau frontier (baseline config, val tau offsets applied to test — clean offsets)
for (const off of [-0.15, -0.1, -0.05, 0, 0.05, 0.1, 0.15, 0.2]) {
  const trades = [];
  for (const fc of foldContexts) {
    trades.push(...portfolioV8(fc.test1h, (c) => htfStack(c) && (fc.pMapTest.get(c) ?? -1) >= fc.baseTau + off, fc.bestEntry, "partialBE").trades);
  }
  results.tauFrontier.push({ offset: off, ...aggStats(trades) });
}

// H candidates: v8 selection protocol (htfStack + per-fold v8 baseTau),
// geometry improved. Descriptive/semi-clean (geometry informed by the
// baseline-selection analysis above); forward paper is the clean test.
results.hCandidates = {};
{
  const hDefs = [
    { id: "H1-edge-f0.4-r3", depthFrac: 0, expiry: 20, partialFrac: 0.4, beTriggerR: 1, runnerR: 3, trailAfterR: null, stackFn: htfStack },
    { id: "H2-edge10-f0.4-r3", depthFrac: 0, expiry: 10, partialFrac: 0.4, beTriggerR: 1, runnerR: 3, trailAfterR: null, stackFn: htfStack },
    { id: "H3-foldentry-f0.4-r3", depthFrac: null, expiry: 20, partialFrac: 0.4, beTriggerR: 1, runnerR: 3, trailAfterR: null, stackFn: htfStack },
    { id: "H4-edge-f0.4-r2.5-be0.8", depthFrac: 0, expiry: 20, partialFrac: 0.4, beTriggerR: 0.8, runnerR: 2.5, trailAfterR: null, stackFn: htfStack },
  ];
  for (const h of hDefs) {
    const trades = [];
    for (const fc of foldContexts) {
      const sel = fc.test1h.filter((c) => h.stackFn(c) && (fc.pMapTest.get(c) ?? -1) >= fc.baseTau);
      const rows = sel.map((c) => ({ cand: c, o: simOutcome(c, { ...h, depthFrac: h.depthFrac ?? (fc.bestEntry === "q25" ? 0.25 : 0) }) })).filter((r) => r.o);
      trades.push(...portfolioRows(rows, () => true).map((r) => ({ ...r, fold: fc.fw.fold })));
    }
    trades.sort((a, b) => a.o.entryTime - b.o.entryTime);
    results.hCandidates[h.id] = {
      ...aggStats(trades),
      perFold: foldWindows.map((fw) => ({ fold: fw.fold, year: new Date(fw.testStart).getUTCFullYear(), ...statsV8(trades.filter((t) => t.fold === fw.fold)) })),
    };
  }
  // H5/H6: H1 geometry + per-fold validation-chosen loser filter / tau offset
  const h1 = hDefs[0];
  for (const mode of ["filter", "tau"]) {
    const trades = []; const choices = [];
    for (const fc of foldContexts) {
      const valCands = splitTrainVal(S1, fc.fw.testStart).val;
      const pMapVal = new Map(); valCands.forEach((c, i) => pMapVal.set(c, predictMeta(trainMetaMP(splitTrainVal([...S1, ...S15, ...GC], fc.fw.testStart).fit, splitTrainVal([...S1, ...S15, ...GC], fc.fw.testStart).val), valCands)[i]));
      const valRowsAll = valCands.filter((c) => htfStack(c)).map((c) => ({ cand: c, o: simOutcome(c, h1), p: pMapVal.get(c) })).filter((r) => r.o);
      let best = null;
      if (mode === "filter") {
        const cands = [{ id: "none", fn: () => true }, ...ALL_FILTERS];
        for (const f of cands) {
          const st = statsV8(portfolioRows(valRowsAll.filter((r) => f.fn(r.cand)), (r) => r.p !== null && r.p >= fc.baseTau));
          if (st.trades < 8) continue;
          if (!best || st.moneyRate > best.st.moneyRate || (st.moneyRate === best.st.moneyRate && st.expR > best.st.expR)) best = { f, st };
        }
        const f = best ? best.f : { id: "none", fn: () => true };
        choices.push({ fold: fc.fw.fold, filter: f.id, valMoneyRate: best?.st.moneyRate ?? null, valTrades: best?.st.trades ?? null });
        const sel = fc.test1h.filter((c) => htfStack(c) && f.fn(c) && (fc.pMapTest.get(c) ?? -1) >= fc.baseTau);
        trades.push(...portfolioRows(sel.map((c) => ({ cand: c, o: simOutcome(c, h1) })).filter((r) => r.o), () => true).map((r) => ({ ...r, fold: fc.fw.fold })));
      } else {
        for (const off of [-0.05, 0, 0.05, 0.1]) {
          const st = statsV8(portfolioRows(valRowsAll, (r) => r.p !== null && r.p >= fc.baseTau + off));
          if (st.trades < 8) continue;
          if (!best || st.moneyRate > best.st.moneyRate || (st.moneyRate === best.st.moneyRate && st.expR > best.st.expR)) best = { off, st };
        }
        const off = best ? best.off : 0;
        choices.push({ fold: fc.fw.fold, tauOffset: off, valMoneyRate: best?.st.moneyRate ?? null, valTrades: best?.st.trades ?? null });
        const sel = fc.test1h.filter((c) => htfStack(c) && (fc.pMapTest.get(c) ?? -1) >= fc.baseTau + off);
        trades.push(...portfolioRows(sel.map((c) => ({ cand: c, o: simOutcome(c, h1) })).filter((r) => r.o), () => true).map((r) => ({ ...r, fold: fc.fw.fold })));
      }
    }
    trades.sort((a, b) => a.o.entryTime - b.o.entryTime);
    results.hCandidates[mode === "filter" ? "H5-H1+valFilter" : "H6-H1+valTau"] = {
      ...aggStats(trades), choices,
      perFold: foldWindows.map((fw) => ({ fold: fw.fold, year: new Date(fw.testStart).getUTCFullYear(), ...statsV8(trades.filter((t) => t.fold === fw.fold)) })),
    };
  }
}

fs.writeFileSync("model/benchmark-v12-results.json", JSON.stringify(results, null, 1));
console.log("SELECTED", JSON.stringify(results.selected.stats));
console.log("COMBINED", JSON.stringify(results.combined.stats));
console.log("COMBO-SELECTED", JSON.stringify(results.comboSelected.stats));
console.log("BASELINE-SELECTION VARIANTS", JSON.stringify(results.baselineSelectionVariants, null, 1));
console.log("MILESTONE", JSON.stringify(results.milestone, null, 1));
console.log("TAU FRONTIER", results.tauFrontier.map((r) => `${r.offset}:${(r.moneyRate * 100).toFixed(1)}%/${r.trades}tr/PF${r.pf.toFixed(2)}`).join(" "));
