// Trading pipeline v4: POOLED meta-labeling across assets/timeframes with
// GOLD ICT-A candidates as the primary target. Global time folds, purged by
// label end time; ICT parameters tuned per fold on gold train inner folds
// only; meta variants: gold-only / pooled / pooled gold-x3 / per-asset-only
// (controlled pooling comparison). News-exclusion test on gold entries.
// Honest walk-forward; 93% counts as hit ONLY with >=30 test trades and
// PF>1 on untouched test folds. Paper trading only. Not financial advice.
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { prepare, generateSetups, executeTrades, tradeMetrics } from "./engine/ict-xau.mjs";
import { makeWalkForwardFolds, makeInnerFolds } from "./engine/folds.mjs";
import {
  buildCryptoEvents, buildGoldSeriesContext, buildGoldEvents, buildGoldFvgEvents, tuneGoldParams, goldCtx,
  GOLD_ENTRY_WINDOW, GOLD_TIME_STOP, GOLD_COST_PER_SIDE, FEATURE_NAMES_V4,
} from "./engine/events-v4.mjs";
import { aggregateCandles } from "./engine/aggregate.mjs";
import {
  makeGlobalTimeFolds, trainMetaV4, predictMetaV4, tuneTau, aucScore,
  goldPortfolio, fvgPortfolio, precisionCoverage, runPortfolio, portfolioMetrics, candidateStats, wilsonCI,
} from "./engine/meta-v4.mjs";
import { buildReleaseCalendar, isNewsExposed } from "./engine/news-calendar.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const load = (f) => JSON.parse(readFileSync(join(here, "data", f), "utf8"));
const t0 = Date.now();
const log = (s) => console.log(`${s} (${((Date.now() - t0) / 1000).toFixed(0)}s)`);

const gc = load("GC-1h.json");
const btc = load("BTC-USD-1h-3y.json");
const eth = load("ETH-USD-1h-3y.json");
const GC = gc.candles;

const TEST_START0 = Date.UTC(2025, 6, 1);
const TEST_END = Date.UTC(2026, 11, 20);
const releases = buildReleaseCalendar(2025, 2026);

// ---------- 1. Pipeline validation: reproduce ICT-XAU GC1h-A-noKZ ----------
function reproduceIctXauA() {
  const GRID = [];
  for (const dispK of [1.2, 1.5, 2.0]) for (const fvgMinAtr of [0.1, 0.25]) for (const fractalN of [2, 3]) for (const targetMode of ["2R", "oppLiq"])
    GRID.push({ dispK, fvgMinAtr, fractalN, targetMode });
  const score = (m) => (m.trades < 8 ? -10 + m.trades * 0.05 : m.ci95[0] * 2 + Math.min(m.profitFactor, 3) / 3 + m.expectancyR);
  const idx = GC.map((_, i) => i);
  const folds = makeWalkForwardFolds(idx, { folds: 5, horizon: 24, initialTrainFrac: 0.4 });
  const allTrades = [];
  let testCandles = 0;
  for (const fold of folds) {
    const inner = makeInnerFolds(fold.trainIdx, { blocks: 3, horizon: 24 });
    let best = null;
    for (const p of GRID) {
      const ctx = goldCtx(GC, p);
      const setups = generateSetups(ctx, "A", { killzoneFilter: false, targetMode: p.targetMode });
      const valTrades = [];
      for (const inn of inner) {
        const r = executeTrades(GC, setups, { fromIdx: inn.valIdx[0], toIdx: inn.valIdx[inn.valIdx.length - 1], entryWindow: GOLD_ENTRY_WINDOW, timeStop: GOLD_TIME_STOP, costPerSide: GOLD_COST_PER_SIDE });
        valTrades.push(...r.trades);
      }
      const m = tradeMetrics(valTrades, fold.trainIdx.length);
      const s = score(m);
      if (!best || s > best.s) best = { p, s };
    }
    const ctx = goldCtx(GC, best.p);
    const setups = generateSetups(ctx, "A", { killzoneFilter: false, targetMode: best.p.targetMode });
    const r = executeTrades(GC, setups, { fromIdx: fold.testIdx[0], toIdx: fold.testIdx[fold.testIdx.length - 1], entryWindow: GOLD_ENTRY_WINDOW, timeStop: GOLD_TIME_STOP, costPerSide: GOLD_COST_PER_SIDE });
    allTrades.push(...r.trades);
    testCandles += fold.testIdx.length;
  }
  return tradeMetrics(allTrades, testCandles);
}
const repro = reproduceIctXauA();
log(`Reproduction ICT-XAU A-noKZ: trades=${repro.trades} WR=${(repro.winRate * 100).toFixed(1)}% PF=${repro.profitFactor.toFixed(2)} exp=${repro.expectancyR.toFixed(3)}R (published: 24, 54.2%, 2.05, +0.343R)`);

// ---------- 2. Event pools ----------
const cryptoBtc = buildCryptoEvents("BTC", btc.candles);
const cryptoEth = buildCryptoEvents("ETH", eth.candles);
const cryptoEvents = [...cryptoBtc.events, ...cryptoEth.events];
log(`Crypto events: ${cryptoEvents.length}`);

const gcCtx4 = buildGoldSeriesContext(GC);
const gcTestCandles = GC.filter((c) => c.openTime >= TEST_START0 && c.openTime < TEST_END).length;

// Gold MSS+displacement FVG family (FVG deep-research; fixed pre-registered
// parameters, fold-independent causal generation).
const { events: goldFvgEventsAll, accounting: fvgAccounting } = buildGoldFvgEvents(GC, gcCtx4);
log(`Gold FVG events: ${goldFvgEventsAll.length} filled of ${fvgAccounting.mssDispFvgs} MSS+disp FVGs (noTouch ${fvgAccounting.noTouch}, invalid ${fvgAccounting.invalid})`);

// Fold boundaries (times only)
const foldBounds = makeGlobalTimeFolds([], { testStart0: TEST_START0, testEnd: TEST_END, folds: 5 })
  .map((f) => ({ fold: f.fold, testStart: f.testStart, testEnd: f.testEnd }));

const VARIANTS = ["goldOnly", "pooled", "pooledX3"];
const scored = { goldOnly: [], pooled: [], pooledX3: [] }; // {ev, p, fold, tauGold, tauCrypto}
const assetScored = { "BTC-1h": [], "BTC-4h": [], "ETH-1h": [], "ETH-4h": [] };
const goldTestEventsAll = []; // gold test events (fold-specific params), unfiltered universe
const foldReports = [];

for (const fb of foldBounds) {
  const pA = tuneGoldParams(GC, fb.testStart, "A");
  const pC = tuneGoldParams(GC, fb.testStart, "C");
  const { events: goldEvents, accounting } = buildGoldEvents(GC, gcCtx4, { A: pA, C: pC });
  const pool = [...goldEvents, ...goldFvgEventsAll, ...cryptoEvents];
  const folds = makeGlobalTimeFolds(pool, { testStart0: TEST_START0, testEnd: TEST_END, folds: 5 });
  const fold = folds[fb.fold];
  const train = fold.trainEvents, test = fold.testEvents;
  const goldTrain = train.filter((e) => e.asset === "GC");
  const goldTest = test.filter((e) => e.asset === "GC");
  goldTestEventsAll.push(...goldTest.map((e) => ({ ...e, fold: fb.fold })));

  const fr = {
    fold: fb.fold, testStart: new Date(fb.testStart).toISOString(), testEnd: new Date(fb.testEnd).toISOString(),
    paramsA: pA.p, paramsC: pC.p, valTradesA: pA.val.trades, valTradesC: pC.val.trades,
    accounting, trainCounts: { all: train.length, gold: goldTrain.length, goldA: goldTrain.filter((e) => e.source === "goldA").length, crypto: train.length - goldTrain.length },
    testCounts: { all: test.length, gold: goldTest.length, goldA: goldTest.filter((e) => e.source === "goldA").length, goldFVG: goldTest.filter((e) => e.source === "goldFVG").length },
    variants: {},
  };

  const variantTrain = {
    goldOnly: goldTrain,
    pooled: train,
    pooledX3: train,
  };
  for (const v of VARIANTS) {
    const meta = trainMetaV4(variantTrain[v], { weightOf: v === "pooledX3" ? (e) => (e.asset === "GC" ? 3 : 1) : null });
    const tauGold = tuneTau(meta.oof.filter((o) => o.ev.source === "goldA"), { minTrades: 8 });
    const tauGoldC = tuneTau(meta.oof.filter((o) => o.ev.source === "goldC"), { minTrades: 8 });
    const tauFvg = tuneTau(meta.oof.filter((o) => o.ev.source === "goldFVG"), { minTrades: 8 });
    const tauCrypto = tuneTau(meta.oof.filter((o) => o.ev.asset !== "GC"), { minTrades: 15 });
    const probs = predictMetaV4(meta, test);
    test.forEach((ev, i) => scored[v].push({ ev: { ...ev, fold: fb.fold }, p: probs[i], fold: fb.fold, tauGold: tauGold.tau, tauGoldC: tauGoldC.tau, tauFvg: tauFvg.tau, tauCrypto: tauCrypto.tau }));
    fr.variants[v] = {
      trainEvents: meta.trainCount, innerFolds: meta.innerFolds, oofAuc: meta.oofAuc,
      tauGold, tauGoldC, tauFvg, tauCrypto,
      testAucGoldA: aucScore(test.map((e, i) => (e.source === "goldA" ? probs[i] : null)).filter((x) => x !== null), test.filter((e) => e.source === "goldA").map((e) => e.outcome.label)),
      testAucGoldFvg: aucScore(test.map((e, i) => (e.source === "goldFVG" ? probs[i] : null)).filter((x) => x !== null), test.filter((e) => e.source === "goldFVG").map((e) => e.outcome.label)),
    };
  }

  // Per-asset/timeframe controlled comparison models
  for (const key of Object.keys(assetScored)) {
    const [asset, tf] = key.split("-");
    const subTrain = train.filter((e) => e.asset === asset && e.tf === tf);
    const subTest = test.filter((e) => e.asset === asset && e.tf === tf);
    const meta = trainMetaV4(subTrain);
    const tau = tuneTau(meta.oof, { minTrades: 15 });
    const probs = predictMetaV4(meta, subTest);
    subTest.forEach((ev, i) => assetScored[key].push({ ev: { ...ev, fold: fb.fold }, p: probs[i], fold: fb.fold, tau: tau.tau }));
    fr.variants[`assetOnly-${key}`] = { trainEvents: meta.trainCount, oofAuc: meta.oofAuc, tau };
  }
  foldReports.push(fr);
  log(`Fold ${fb.fold} done: train=${train.length} (gold ${goldTrain.length}) test=${test.length} (goldA ${fr.testCounts.goldA})`);
}

// ---------- 3. Gold A evaluation ----------
const goldAEvents = goldTestEventsAll.filter((e) => e.source === "goldA");
const goldCEvents = goldTestEventsAll.filter((e) => e.source === "goldC");
const goldMetrics = (events, takeFn) => portfolioMetrics(goldPortfolio(events, takeFn), { evaluatedCandles: gcTestCandles, candidates: events.length });

const pOf = (variant) => {
  const m = new Map();
  for (const s of scored[variant]) if (s.ev.source === "goldA" || s.ev.source === "goldC") m.set(s.ev.id + "@" + s.fold, s);
  return m;
};
const goldTake = (variant, { news = null, source = "goldA" } = {}) => {
  const m = pOf(variant);
  return (ev) => {
    const s = m.get(ev.id + "@" + ev.fold);
    if (!s || s.p === null) return false;
    const tau = source === "goldA" ? s.tauGold : s.tauGoldC;
    if (s.p < tau) return false;
    if (news) {
      const kinds = news === "exact" ? ["NFP", "FOMC"] : ["NFP", "CPI", "FOMC"];
      if (isNewsExposed(ev.entryTime, releases, { kinds }).exposed) return false;
    }
    return true;
  };
};

const goldAResults = {};
goldAResults["A unfiltered"] = goldMetrics(goldAEvents, () => true);
for (const v of VARIANTS) {
  goldAResults[`A + ${v} meta @tau`] = goldMetrics(goldAEvents, goldTake(v));
  goldAResults[`A + ${v} meta @tau + news-exact`] = goldMetrics(goldAEvents, goldTake(v, { news: "exact" }));
  goldAResults[`A + ${v} meta @tau + news-full`] = goldMetrics(goldAEvents, goldTake(v, { news: "full" }));
}
goldAResults["A unfiltered + news-exact"] = goldMetrics(goldAEvents, (ev) => !isNewsExposed(ev.entryTime, releases, { kinds: ["NFP", "FOMC"] }).exposed);
goldAResults["A unfiltered + news-full"] = goldMetrics(goldAEvents, (ev) => !isNewsExposed(ev.entryTime, releases, { kinds: ["NFP", "CPI", "FOMC"] }).exposed);

// Coverage selections (descriptive, test-ranked as in v3)
const coverageResults = {};
for (const v of VARIANTS) {
  const sc = scored[v].filter((s) => s.ev.source === "goldA" && s.p !== null);
  coverageResults[v] = precisionCoverage(sc).map((row) => ({
    ...row, metrics: goldMetrics(goldAEvents, (ev) => row.selected.some((e) => e.id === ev.id && e.fold === ev.fold)),
  }));
}

// Gold C secondary
const goldCResults = {
  "C unfiltered": goldMetrics(goldCEvents, () => true),
  "C + pooled meta @tau": goldMetrics(goldCEvents, goldTake("pooled", { source: "goldC" })),
  "C + goldOnly meta @tau": goldMetrics(goldCEvents, goldTake("goldOnly", { source: "goldC" })),
};

// ---------- 3b. Gold MSS+displacement FVG evaluation (primary family) ----------
const goldFvgEvents = goldTestEventsAll.filter((e) => e.source === "goldFVG");
const fvgMetrics = (events, takeFn, outcomeKey = null) => {
  const evs = outcomeKey ? events.map((e) => ({ ...e, outcome: e[outcomeKey], exitIdx: e[outcomeKey].exitIdx })) : events;
  return portfolioMetrics(fvgPortfolio(evs, takeFn), { evaluatedCandles: gcTestCandles, candidates: events.length });
};
const fvgTake = (variant) => {
  const m = new Map();
  for (const s of scored[variant]) if (s.ev.source === "goldFVG") m.set(s.ev.id + "@" + s.fold, s);
  return (ev) => {
    const s = m.get(ev.id + "@" + ev.fold);
    return !!s && s.p !== null && s.p >= s.tauFvg;
  };
};
const goldFvgResults = {};
goldFvgResults["FVG MSS+disp unfiltered (1R)"] = fvgMetrics(goldFvgEvents, () => true);
for (const v of VARIANTS) goldFvgResults[`FVG + ${v} meta @tau (1R)`] = fvgMetrics(goldFvgEvents, fvgTake(v));
goldFvgResults["FVG MSS+disp unfiltered (1.5R)"] = fvgMetrics(goldFvgEvents, () => true, "outcome15");
goldFvgResults["FVG + pooled meta @tau (1.5R outcomes)"] = fvgMetrics(goldFvgEvents, fvgTake("pooled"), "outcome15");
goldFvgResults["FVG + goldOnly meta @tau (1.5R outcomes)"] = fvgMetrics(goldFvgEvents, fvgTake("goldOnly"), "outcome15");

const fvgCoverageResults = {};
for (const v of VARIANTS) {
  const sc = scored[v].filter((s) => s.ev.source === "goldFVG" && s.p !== null);
  fvgCoverageResults[v] = precisionCoverage(sc).map((row) => ({
    ...row, metrics: fvgMetrics(goldFvgEvents, (ev) => row.selected.some((e) => e.id === ev.id && e.fold === ev.fold)),
  }));
}
// Overlap with ICT-A family: same FVG formation candle (A uses per-fold tuned
// params, FVG family fixed params — count is indicative).
const fvgOverlapA = goldFvgEvents.filter((f) => goldAEvents.some((a) => a.signalIdx === f.signalIdx && a.fold === f.fold)).length;
// 80% milestone (FVG-study rule: win >= 80% AND >= 30 trades AND PF > 1),
// judged on selection-clean configs (unfiltered / tau-filtered).
const fvgCleanConfigs = Object.entries(goldFvgResults).map(([name, m]) => ({ name, ...m }));
const fvg80Hit = fvgCleanConfigs.filter((c) => c.winRate >= 0.8 && c.trades >= 30 && c.profitFactor > 1);
const fvgEligible = fvgCleanConfigs.filter((c) => c.trades >= 30 && c.profitFactor > 1).sort((a, b) => b.winRate - a.winRate);
const fvgClosest80 = fvgEligible[0] || null;

// News diagnostics: expectancy of excluded vs kept (unfiltered A trades)
const aTradesAll = goldPortfolio(goldAEvents, () => true).trades;
const newsDiag = {};
for (const [name, kinds] of [["exact (NFP+FOMC)", ["NFP", "FOMC"]], ["full (+CPI approx)", ["NFP", "CPI", "FOMC"]]]) {
  const ex = aTradesAll.filter((t) => isNewsExposed(t.entryTime, releases, { kinds }).exposed);
  const kept = aTradesAll.filter((t) => !isNewsExposed(t.entryTime, releases, { kinds }).exposed);
  const exp = (arr) => (arr.length ? arr.reduce((s, t) => s + t.outcome.rNet, 0) / arr.length : null);
  newsDiag[name] = { excluded: ex.length, excludedExpR: exp(ex), kept: kept.length, keptExpR: exp(kept), excludedKinds: ex.map((t) => isNewsExposed(t.entryTime, releases, { kinds }).release?.kind) };
}

// ---------- 4. AUC comparison ----------
function aucOf(scoredList, filterFn) {
  const sub = scoredList.filter((s) => s.p !== null && filterFn(s.ev));
  return { auc: aucScore(sub.map((s) => s.p), sub.map((s) => s.ev.outcome.label)), n: sub.length, baseRate: sub.length ? sub.filter((s) => s.ev.outcome.label === 1).length / sub.length : null };
}
const aucTable = {};
for (const v of VARIANTS) {
  aucTable[v] = {
    goldA: aucOf(scored[v], (e) => e.source === "goldA"),
    goldFvg: aucOf(scored[v], (e) => e.source === "goldFVG"),
    goldAll: aucOf(scored[v], (e) => e.asset === "GC"),
    cryptoAll: aucOf(scored[v], (e) => e.asset !== "GC"),
    btc1h: aucOf(scored[v], (e) => e.asset === "BTC" && e.tf === "1h"),
    btc4h: aucOf(scored[v], (e) => e.asset === "BTC" && e.tf === "4h"),
    eth1h: aucOf(scored[v], (e) => e.asset === "ETH" && e.tf === "1h"),
    eth4h: aucOf(scored[v], (e) => e.asset === "ETH" && e.tf === "4h"),
  };
}
const assetAuc = {};
for (const key of Object.keys(assetScored)) assetAuc[key] = aucOf(assetScored[key], () => true);

// ---------- 5. Crypto pooling test ----------
const cryptoTestEvents = {};
for (const key of Object.keys(assetScored)) {
  const [asset, tf] = key.split("-");
  cryptoTestEvents[key] = scored.pooled.filter((s) => s.ev.asset === asset && s.ev.tf === tf).map((s) => s.ev);
}
const testCandlesFor = (candles) => candles.filter((c) => c.openTime >= TEST_START0 && c.openTime < TEST_END).length;
const cryptoCandles = { "BTC-1h": btc.candles, "ETH-1h": eth.candles };
cryptoCandles["BTC-4h"] = aggregateCandles(btc.candles, 4);
cryptoCandles["ETH-4h"] = aggregateCandles(eth.candles, 4);

const cryptoResults = {};
for (const key of Object.keys(assetScored)) {
  const events = cryptoTestEvents[key];
  const evalCandles = testCandlesFor(cryptoCandles[key]);
  const pm = (taken) => portfolioMetrics(runPortfolio(taken), { evaluatedCandles: evalCandles, candidates: events.length });
  const pooledSc = scored.pooled.filter((s) => s.ev.asset + "-" + s.ev.tf === key);
  const assetSc = assetScored[key];
  const topFrac = (sc, frac) => {
    const sorted = [...sc].filter((s) => s.p !== null).sort((a, b) => (b.p - a.p) || (a.ev.decisionTime - b.ev.decisionTime));
    return sorted.slice(0, Math.ceil(frac * sorted.length)).map((s) => s.ev);
  };
  cryptoResults[key] = {
    unfiltered: pm(events),
    pooledTau: pm(pooledSc.filter((s) => s.p !== null && s.p >= s.tauCrypto).map((s) => s.ev)),
    pooledTop5: pm(topFrac(pooledSc, 0.05)),
    assetOnlyTau: pm(assetSc.filter((s) => s.p !== null && s.p >= s.tau).map((s) => s.ev)),
    assetOnlyTop5: pm(topFrac(assetSc, 0.05)),
    candidates: candidateStats(events),
  };
}

// Buy & hold over test span (compounded per fold)
function buyHold(candles) {
  let mult = 1;
  for (const fb of foldBounds) {
    const inSpan = candles.filter((c) => c.openTime >= fb.testStart && c.openTime < fb.testEnd);
    if (inSpan.length) mult *= inSpan[inSpan.length - 1].close / inSpan[0].open;
  }
  return (mult - 1) * 100;
}
const bh = { GC: buyHold(GC), "BTC-1h": buyHold(btc.candles), "ETH-1h": buyHold(eth.candles), "BTC-4h": buyHold(cryptoCandles["BTC-4h"]), "ETH-4h": buyHold(cryptoCandles["ETH-4h"]) };

// Per-fold gold A stability (unfiltered vs filtered)
const perFoldGoldA = foldBounds.map((fb) => {
  const evs = goldAEvents.filter((e) => e.fold === fb.fold);
  const un = goldMetrics(evs, () => true);
  const po = goldMetrics(evs, goldTake("pooled"));
  const go = goldMetrics(evs, goldTake("goldOnly"));
  return { fold: fb.fold, cands: evs.length, unfiltered: un, pooled: po, goldOnly: go };
});

// ---------- 6. What would have to be true ----------
const aUnf = goldAResults["A unfiltered"];
const avgWin = aUnf.avgWinR, avgLoss = Math.abs(aUnf.avgLossR);
const empiricalBE = avgWin + avgLoss > 0 ? avgLoss / (avgWin + avgLoss) : null;
const impliedPF = (p) => (p * avgWin) / Math.max(1e-9, (1 - p) * avgLoss);
const precisionForPF = (pf) => (pf * avgLoss) / (avgWin + pf * avgLoss);
const pooledCoverage = coverageResults.pooled;

// FVG 1R geometry: empirical break-even + precision needed for the 80% milestone
const fvgUnf = goldFvgResults["FVG MSS+disp unfiltered (1R)"];
const fvgAvgWin = fvgUnf.avgWinR, fvgAvgLoss = Math.abs(fvgUnf.avgLossR);
const fvgEmpiricalBE = fvgAvgWin + fvgAvgLoss > 0 ? fvgAvgLoss / (fvgAvgWin + fvgAvgLoss) : null;
const fvgImpliedPF = (p) => (p * fvgAvgWin) / Math.max(1e-9, (1 - p) * fvgAvgLoss);
const fvgPrecisionForPF = (pf) => (pf * fvgAvgLoss) / (fvgAvgWin + pf * fvgAvgLoss);
const fvgPooledCoverage = fvgCoverageResults.pooled;
const fvgPooledTau = goldFvgResults["FVG + pooled meta @tau (1R)"];

// Descriptive univariate feature AUCs on gold A test events (post-hoc diagnostics)
const uniAuc = FEATURE_NAMES_V4.map((name, j) => {
  const sub = scored.pooled.filter((s) => s.ev.source === "goldA");
  const auc = aucScore(sub.map((s) => s.ev.x[j]), sub.map((s) => s.ev.outcome.label));
  return { name, auc, strength: auc === null ? 0 : Math.abs(auc - 0.5) };
}).sort((a, b) => b.strength - a.strength).slice(0, 12);

// ---------- 7. Verdict ----------
const allConfigs = [];
for (const [name, m] of Object.entries(goldAResults)) allConfigs.push({ name: `Gold ${name}`, ...m });
for (const [name, m] of Object.entries(goldCResults)) allConfigs.push({ name: `Gold ${name}`, ...m });
for (const [name, m] of Object.entries(goldFvgResults)) allConfigs.push({ name: `Gold ${name}`, ...m });
for (const v of VARIANTS) for (const row of fvgCoverageResults[v]) allConfigs.push({ name: `Gold FVG + ${v} top${Math.round(row.frac * 100)}% (1R)`, ...row.metrics });
for (const v of VARIANTS) for (const row of coverageResults[v]) allConfigs.push({ name: `Gold A + ${v} top${Math.round(row.frac * 100)}%`, ...row.metrics });
for (const [key, r] of Object.entries(cryptoResults)) {
  allConfigs.push({ name: `${key} pooled@tau`, ...r.pooledTau });
  allConfigs.push({ name: `${key} pooled top5%`, ...r.pooledTop5 });
  allConfigs.push({ name: `${key} assetOnly@tau`, ...r.assetOnlyTau });
  allConfigs.push({ name: `${key} assetOnly top5%`, ...r.assetOnlyTop5 });
}
const hit = allConfigs.filter((c) => c.winRate >= 0.93 && c.trades >= 30 && c.profitFactor > 1);
const closest = [...allConfigs].filter((c) => c.trades >= 30).sort((a, b) => b.winRate - a.winRate)[0];
const bestExp = [...allConfigs].filter((c) => c.trades >= 30).sort((a, b) => b.expectancyR - a.expectancyR)[0];
const bestGold = [...allConfigs].filter((c) => c.name.startsWith("Gold A") && c.trades >= 10).sort((a, b) => b.expectancyR - a.expectancyR)[0];

// ---------- 8. Report ----------
const fmt = (x, d = 1) => (x === Infinity ? "inf" : x === null || x === undefined ? "—" : Number(x).toFixed(d));
const mRow = (name, m) => `| ${name} | ${fmt(m.winRate * 100)}% [${fmt(m.winRateCI95[0] * 100, 0)}–${fmt(m.winRateCI95[1] * 100, 0)}] | ${m.trades} | ${fmt(m.selectivityCandlesPct, 2)}% | ${fmt(m.selectivityCandidatesPct, 1)}% | ${fmt(m.profitFactor, 2)} | ${fmt(m.expectancyR, 3)} | ${fmt(m.avgWinR, 2)} / ${fmt(m.avgLossR, 2)} | ${fmt(m.totalReturnPct, 2)}% | ${fmt(m.maxDrawdownPct, 2)}% |`;
const mHead = `| Config | Win rate (95% CI) | Trades | Sel. % candles | Sel. % cands | PF | Exp (R) | AvgWin/AvgLoss (R) | Return (1% risk) | Max DD |\n| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |`;

const goldATable = Object.entries(goldAResults).map(([n, m]) => mRow(n, m)).join("\n");
const goldCTable = Object.entries(goldCResults).map(([n, m]) => mRow(n, m)).join("\n");
const goldFvgTable = Object.entries(goldFvgResults).map(([n, m]) => mRow(n, m)).join("\n");
const covTable = (v) => coverageResults[v].map((r) => `| top ${Math.round(r.frac * 100)}% | ${r.candidates} | ${fmt(r.labelPrecision * 100, 1)}% | ${fmt(r.moneyPrecision * 100, 1)}% | ${r.metrics.trades} | ${fmt(r.metrics.winRate * 100)}% | ${fmt(r.metrics.profitFactor, 2)} | ${fmt(r.metrics.expectancyR, 3)} |`).join("\n");
const fvgCovTable = (v) => fvgCoverageResults[v].map((r) => `| top ${Math.round(r.frac * 100)}% | ${r.candidates} | ${fmt(r.labelPrecision * 100, 1)}% | ${fmt(r.moneyPrecision * 100, 1)}% | ${r.metrics.trades} | ${fmt(r.metrics.winRate * 100)}% | ${fmt(r.metrics.profitFactor, 2)} | ${fmt(r.metrics.expectancyR, 3)} |`).join("\n");
const aucFmt = (a) => (a.auc === null ? "—" : `${a.auc.toFixed(3)} (n=${a.n})`);
const foldRows = foldReports.map((fr) => `| ${fr.fold} | ${fr.testStart.slice(0, 10)} → ${fr.testEnd.slice(0, 10)} | A: k=${fr.paramsA.dispK}, fvg=${fr.paramsA.fvgMinAtr}, n=${fr.paramsA.fractalN}; C: k=${fr.paramsC.dispK}, fvg=${fr.paramsC.fvgMinAtr}, n=${fr.paramsC.fractalN} | ${fr.trainCounts.all} (${fr.trainCounts.gold} gold, ${fr.trainCounts.goldA} A) | ${fr.testCounts.goldA} | ${fmt(fr.variants.pooled.oofAuc, 3)} | ${fmt(fr.variants.goldOnly.oofAuc, 3)} | ${fr.variants.pooled.tauGold.tau}${fr.variants.pooled.tauGold.fallback ? "*" : ""} |`).join("\n");
const perFoldRows = perFoldGoldA.map((r) => `| ${r.fold} | ${r.cands} | ${fmt(r.unfiltered.winRate * 100, 0)}% / ${fmt(r.unfiltered.profitFactor, 2)} / ${fmt(r.unfiltered.expectancyR, 3)} (${r.unfiltered.trades}) | ${fmt(r.pooled.winRate * 100, 0)}% / ${fmt(r.pooled.profitFactor, 2)} / ${fmt(r.pooled.expectancyR, 3)} (${r.pooled.trades}) | ${fmt(r.goldOnly.winRate * 100, 0)}% / ${fmt(r.goldOnly.profitFactor, 2)} / ${fmt(r.goldOnly.expectancyR, 3)} (${r.goldOnly.trades}) |`).join("\n");
const cryptoTable = Object.entries(cryptoResults).map(([key, r]) =>
  `| ${key} | ${fmt(r.unfiltered.winRate * 100)}% / ${fmt(r.unfiltered.profitFactor, 2)} / ${fmt(r.unfiltered.expectancyR, 3)} (${r.unfiltered.trades}) | ${fmt(r.assetOnlyTau.winRate * 100)}% / ${fmt(r.assetOnlyTau.profitFactor, 2)} / ${fmt(r.assetOnlyTau.expectancyR, 3)} (${r.assetOnlyTau.trades}) | ${fmt(r.pooledTau.winRate * 100)}% / ${fmt(r.pooledTau.profitFactor, 2)} / ${fmt(r.pooledTau.expectancyR, 3)} (${r.pooledTau.trades}) | ${fmt(r.pooledTop5.winRate * 100)}% / ${fmt(r.pooledTop5.profitFactor, 2)} / ${fmt(r.pooledTop5.expectancyR, 3)} (${r.pooledTop5.trades}) | ${fmt(r.assetOnlyTop5.winRate * 100)}% / ${fmt(r.assetOnlyTop5.profitFactor, 2)} / ${fmt(r.assetOnlyTop5.expectancyR, 3)} (${r.assetOnlyTop5.trades}) |`).join("\n");

const md = `# Trading Pipeline v4 — Pooled Meta-Labeling, Gold ICT-A + MSS/Displacement FVG Primary (honest walk-forward)

> Paper trading only. Education/research tooling, **not financial advice**.
> Past backtest performance does not predict future results. No real orders
> were placed; no exchange/broker account is connected; no API keys are used.

Generated: ${new Date().toISOString()}

## Benchmark definition

- **Target:** win rate >= 93% on **trades actually taken** by a selective strategy (not every candle). Win = net R > 0 after costs. Judged with profit factor, expectancy (R), max drawdown, trade count, Wilson 95% CI.
- **Success test (fixed before running):** 93% counts as hit ONLY if win rate >= 93% with >= 30 test trades AND profit factor > 1 on untouched test folds.
- **Primary targets:** gold ICT-A (2022 Model) candidates and gold MSS+displacement FVG candidates on GC=F 1h. Unfiltered ICT-XAU baseline: 54.2% win, 24 trades, PF 2.05, +0.343R (see reproduction below). FVG-study baseline (MSS+disp, edge, 1R): 67.7% win, 31 trades, PF 1.67, +0.235R. The 80% milestone (win >= 80% with >= 30 trades and PF > 1) is judged on the FVG family in its section below; the 93% success test applies across all configs.
- **Geometries fixed before evaluation (no win-rate gaming):** gold ICT-A/C — stop beyond sweep extreme + 0.1·ATR (C: beyond OB edge), target 2R, time stop 24h, entry on zone touch → next open, costs 0.04%/side; gold MSS+displacement FVG (primary family, below) — edge entry, stop beyond far zone edge + 0.1·ATR, target **1R** primary (1.5R reported as sensitivity), time stop 24h, min-risk 0.3·ATR, costs 0.04%/side; crypto — stop 1.5·ATR (1R), target 2.25·ATR (1.5R), time barrier 72 (1h) / 18 (4h), entry next open, costs 0.1% fee + 0.05% slippage/side. SL assumed first on same-candle double touch.
- **Method:** candidate events (gold ICT-A/C setups that filled; gold MSS+displacement FVG retraces that filled; v3 crypto primaries) are labelled by their standalone barrier outcome (money-win). A meta-labeler (GBDT+logistic, Platt-calibrated) predicts P(win) from side-aligned causal features + event context + higher-timeframe/daily context. Gold decision point = zone-touch candle (features use candles <= touch). Variants: **goldOnly** (train on gold A+C+FVG events), **pooled** (train on all assets/timeframes), **pooledX3** (pooled, gold events weighted ×3), plus per-asset/timeframe **assetOnly** models as the controlled pooling comparison. Trade iff p >= tau, tau tuned per fold on inner-OOF (gold-A subset for A trades, gold-FVG subset for FVG trades, crypto subset for crypto). Precision-coverage at top 5/10/20/40% also reported (descriptive).
- **FVG family (from BENCHMARK-FVG.md):** placebo-controlled FVG research found the unconditional FVG reaction edge equals placebo, but MSS+displacement FVGs carry a real conditional edge (Δ+1.02R vs placebo); best selection-clean config there: MSS+disp FVG edge entry 1R = 67.7% win [50–81%], 31 trades, PF 1.67, +0.235R (1.5R: 58.1%, PF 1.77, +0.344R); FVG-only meta-filter AUC was 0.512. v4 adds these candidates as a primary event family with Phase-1 features (displacement multiple, FVG size/ATR band, OB overlap, CE depth at touch, pool kind) and tests whether pooled meta training lifts MSS+disp precision toward the 80% milestone (>= 30 trades, PF > 1). IFVG candidates are excluded (FVG study: -0.50R). FVG generation parameters are the FVG study's frozen ones (dispK 1.5, size >= 0.1 ATR, edge entry within 20 candles) — not re-tuned here.
- **Protocol:** global expanding time folds (5 test blocks ${new Date(TEST_START0).toISOString().slice(0, 10)} → ${new Date(TEST_END).toISOString().slice(0, 10)}), shared across assets. Train events admissible only if labelEndTime <= testStart (purge; embargo >= 72h max label horizon). Gold ICT parameters (displacement k, FVG min, fractal n) tuned per fold on gold train inner folds only; target fixed 2R. Test folds untouched until scoring. Portfolios: one position at a time, 1% risk/trade.
- **News test:** gold entries whose entry candle overlaps ±30 min around CPI/NFP/FOMC releases are excluded. FOMC dates are real (federalreserve.gov, fetched 2026-12-20); NFP uses the first-Friday rule (near-exact); CPI uses an approximate Wednesday-closest-to-12th rule with ±1 day tolerance (BLS/FRED calendars unreachable from this VM: 403/timeouts). "news-exact" = NFP+FOMC only; "news-full" adds CPI-approx.

## Data

- **GC=F 1h (gold primary, COMEX futures proxy for XAUUSD):** ${gc.candleCount} candles, ${gc.firstCandle} → ${gc.lastCandle} (Yahoo Finance). Session gaps preserved; never forward-filled.
- **BTC-USD 1h / ETH-USD 1h (real):** ${btc.candleCount} / ${eth.candleCount} candles, ${btc.firstCandle} → ${btc.lastCandle} (Coinbase public). 4h aggregated in code (complete UTC buckets).
- Buy & hold over v4 test spans: GC ${fmt(bh.GC, 1)}%, BTC-1h ${fmt(bh["BTC-1h"], 1)}%, ETH-1h ${fmt(bh["ETH-1h"], 1)}%.
- Test candles: GC ${gcTestCandles}.

## Pipeline validation (ICT-XAU reproduction)

Re-running the BENCHMARK-ICT-XAU protocol for GC1h-A-noKZ (candle-index folds, per-fold grid tuning incl. oppLiq variant) reproduces: **${repro.trades} trades, ${fmt(repro.winRate * 100)}% win, PF ${fmt(repro.profitFactor, 2)}, expectancy ${fmt(repro.expectancyR, 3)}R** (published: 24 trades, 54.2%, PF 2.05, +0.343R). v4 numbers below differ from that row because v4 uses global time folds, fixed 2R target, and complete-window labels — filtered vs unfiltered comparisons inside v4 are on identical folds.

## Event inventory (test folds pooled)

Gold A test candidates: ${goldAEvents.length} (label win rate ${fmt(candidateStats(goldAEvents).labelWinRate * 100, 1)}%, expectancy ${fmt(candidateStats(goldAEvents).expectancyR, 3)}R before portfolio overlap filter). Gold C: ${goldCEvents.length}. Gold MSS+disp FVG test candidates: ${goldFvgEvents.length} (label win rate ${fmt(candidateStats(goldFvgEvents).labelWinRate * 100, 1)}% at 1R, expectancy ${fmt(candidateStats(goldFvgEvents).expectancyR, 3)}R before portfolio overlap filter; full-series accounting: ${fvgAccounting.mssDispFvgs} MSS+disp FVGs >= 0.1 ATR, ${fvgAccounting.filled} filled, ${fvgAccounting.noTouch} never touched edge within 20 candles, ${fvgAccounting.invalid} invalid/incomplete; ${fvgOverlapA} test FVG events share their formation candle with a test ICT-A event). Crypto test candidates: ${Object.entries(cryptoResults).map(([k, r]) => `${k} ${r.candidates.candidates} (base ${fmt(r.candidates.labelWinRate * 100, 1)}%)`).join(", ")}.

| Fold | Test window | Gold A params (tuned) | Train events | Gold A test cands | Pooled OOF AUC | GoldOnly OOF AUC | Pooled tau (gold A) |
| --- | --- | --- | --- | --- | --- | --- | --- |
${foldRows}

(* = tau fallback 0.5, insufficient OOF trades to tune. Gold train counts vary by fold because ICT parameters are re-tuned per fold. GoldOnly OOF AUCs rest on very few OOF events in early folds — read as unstable.)

Per-fold gold A stability (win% / PF / expR (trades)):

| Fold | A cands | Unfiltered | Pooled @tau | GoldOnly @tau |
| --- | --- | --- | --- | --- |
${perFoldRows}

## Gold ICT-A results (primary)

${mHead}
${goldATable}

## Gold A precision–coverage (descriptive, test-ranked)

Pooled meta:
| Coverage | Candidates | Label precision | Money precision | Trades | Win rate | PF | Exp (R) |
| --- | --- | --- | --- | --- | --- | --- | --- |
${covTable("pooled")}

GoldOnly meta:
| Coverage | Candidates | Label precision | Money precision | Trades | Win rate | PF | Exp (R) |
| --- | --- | --- | --- | --- | --- | --- | --- |
${covTable("goldOnly")}

## Gold ICT-C results (secondary)

${mHead}
${goldCTable}

## Gold MSS+displacement FVG results (primary family)

MSS+displacement FVG retraces, edge entry, zone stop, 1R primary geometry
(1.5R rows are a sensitivity: same candidates, outcomes recomputed at 1.5R;
the meta-filter rows apply the 1R-trained probabilities). FVG-study reference
(its own folds): edge 1R 67.7% [50–81%], 31 trades, PF 1.67, +0.235R; edge
1.5R 58.1%, PF 1.77, +0.344R. v4 numbers use v4 global time folds and
complete-window labels, so counts differ.

${mHead}
${goldFvgTable}

### FVG precision–coverage (descriptive, test-ranked; 1R)

Pooled meta:
| Coverage | Candidates | Label precision | Money precision | Trades | Win rate | PF | Exp (R) |
| --- | --- | --- | --- | --- | --- | --- | --- |
${fvgCovTable("pooled")}

GoldOnly meta:
| Coverage | Candidates | Label precision | Money precision | Trades | Win rate | PF | Exp (R) |
| --- | --- | --- | --- | --- | --- | --- | --- |
${fvgCovTable("goldOnly")}

### 80% milestone check (MSS+disp FVG, selection-clean configs)

${fvg80Hit.length ? `**80% milestone HIT** by ${fvg80Hit.map((h) => `${h.name} (${fmt(h.winRate * 100)}% over ${h.trades} trades, PF ${fmt(h.profitFactor, 2)})`).join(", ")}.` : `**80% milestone: NOT hit.** ${fvgClosest80 ? `Closest eligible selection-clean config (>= 30 trades, PF > 1): **${fvgClosest80.name}** at ${fmt(fvgClosest80.winRate * 100)}% [${fmt(fvgClosest80.winRateCI95[0] * 100, 0)}–${fmt(fvgClosest80.winRateCI95[1] * 100, 0)}] over ${fvgClosest80.trades} trades, PF ${fmt(fvgClosest80.profitFactor, 2)}, expectancy ${fmt(fvgClosest80.expectancyR, 3)}R — ${fmt(80 - fvgClosest80.winRate * 100, 1)} points short of 80%.` : "No selection-clean FVG config reached >= 30 trades with PF > 1."} Pooled meta @tau on FVG candidates: ${fmt(fvgPooledTau.winRate * 100)}% over ${fvgPooledTau.trades} trades, PF ${fmt(fvgPooledTau.profitFactor, 2)} (unfiltered: ${fmt(fvgUnf.winRate * 100)}% over ${fvgUnf.trades} trades, PF ${fmt(fvgUnf.profitFactor, 2)}).`}

## AUC comparison (test folds pooled; 0.5 = no ranking skill)

| Variant | Gold A | Gold FVG | Gold all | Crypto all | BTC-1h | BTC-4h | ETH-1h | ETH-4h |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
${VARIANTS.map((v) => `| ${v} | ${aucFmt(aucTable[v].goldA)} | ${aucFmt(aucTable[v].goldFvg)} | ${aucFmt(aucTable[v].goldAll)} | ${aucFmt(aucTable[v].cryptoAll)} | ${aucFmt(aucTable[v].btc1h)} | ${aucFmt(aucTable[v].btc4h)} | ${aucFmt(aucTable[v].eth1h)} | ${aucFmt(aucTable[v].eth4h)} |`).join("\n")}
| assetOnly (per asset/tf) | — | — | — | — | ${aucFmt(assetAuc["BTC-1h"])} | ${aucFmt(assetAuc["BTC-4h"])} | ${aucFmt(assetAuc["ETH-1h"])} | ${aucFmt(assetAuc["ETH-4h"])} |

v3 published test AUCs (different folds, per-asset models): BTC-4h 0.521, ETH-4h 0.522, BTC-1h 0.509, ETH-1h 0.531.

## Crypto pooling test (win% / PF / expR (trades))

| Asset-TF | Unfiltered | assetOnly @tau | pooled @tau | pooled top5% | assetOnly top5% |
| --- | --- | --- | --- | --- | --- |
${cryptoTable}

## News-exclusion diagnostics (unfiltered gold A trades)

${Object.entries(newsDiag).map(([name, d]) => `- **${name}:** excluded ${d.excluded} trades (expectancy ${d.excludedExpR === null ? "—" : fmt(d.excludedExpR, 3) + "R"}), kept ${d.kept} (expectancy ${d.keptExpR === null ? "—" : fmt(d.keptExpR, 3) + "R"}).`).join("\n")}

## What would have to be true for 93% (gold A geometry)

- Gold A fixed geometry is 2R target vs 1R stop: gross break-even precision = **33.3%**. Using observed unfiltered gold A win/loss sizes (avg win ${fmt(avgWin, 2)}R, avg loss ${fmt(-avgLoss, 2)}R, net of costs incl. time exits), empirical break-even precision is **${fmt(empiricalBE * 100, 1)}%**; precision needed for PF=2 at those sizes is ${fmt(precisionForPF(2) * 100, 1)}%.
- A true 93% win rate at observed sizes implies PF ≈ ${fmt(impliedPF(0.93), 1)} and expectancy ≈ ${fmt(0.93 * avgWin - 0.07 * avgLoss, 2)}R/trade.
- Observed pooled-meta precision on gold A (test-ranked): ${pooledCoverage.map((r) => `top ${Math.round(r.frac * 100)}% → money precision ${fmt(r.moneyPrecision * 100, 1)}% (implied PF ${fmt(impliedPF(r.moneyPrecision), 2)}, ${r.candidates} cands)`).join("; ")}. Unfiltered base money precision: ${fmt(candidateStats(goldAEvents).moneyWinRate * 100, 1)}%.
- Sample-size honesty: Wilson 95% lower bounds at 93%: n=30 → [79%–98%], n=100 → [86%–97%], n=300 → [90%–95%].

### MSS+displacement FVG at 1R (80% milestone geometry)

- Gross break-even precision at 1R is 50%. Using observed unfiltered FVG win/loss sizes (avg win ${fmt(fvgAvgWin, 2)}R, avg loss ${fmt(-fvgAvgLoss, 2)}R, net of costs incl. time exits), empirical break-even precision is **${fmt(fvgEmpiricalBE * 100, 1)}%**; precision needed for PF=1.5 at those sizes is ${fmt(fvgPrecisionForPF(1.5) * 100, 1)}%, for PF=2 is ${fmt(fvgPrecisionForPF(2) * 100, 1)}%.
- A true 80% win rate at observed FVG sizes implies PF ≈ ${fmt(fvgImpliedPF(0.8), 1)} and expectancy ≈ ${fmt(0.8 * fvgAvgWin - 0.2 * fvgAvgLoss, 2)}R/trade; a true 93% implies PF ≈ ${fmt(fvgImpliedPF(0.93), 1)}.
- Observed pooled-meta precision on FVG candidates (test-ranked): ${fvgPooledCoverage.map((r) => `top ${Math.round(r.frac * 100)}% → money precision ${fmt(r.moneyPrecision * 100, 1)}% (implied PF ${fmt(fvgImpliedPF(r.moneyPrecision), 2)}, ${r.candidates} cands)`).join("; ")}. Unfiltered base money precision: ${fmt(candidateStats(goldFvgEvents).moneyWinRate * 100, 1)}%. Pooled @tau (selection-clean): ${fmt(fvgPooledTau.winRate * 100, 1)}% over ${fvgPooledTau.trades} trades.

## Verdict vs the 93% target

${hit.length ? `**93% HIT** by ${hit.map((h) => `${h.name} (${fmt(h.winRate * 100)}% over ${h.trades} trades, PF ${fmt(h.profitFactor, 2)})`).join(", ")}.` : `**93% target: NOT hit** under the success test (win rate >= 93% with >= 30 test trades and PF > 1). Closest honest configuration (>= 30 trades): **${closest.name}** at ${fmt(closest.winRate * 100)}% [${fmt(closest.winRateCI95[0] * 100, 0)}–${fmt(closest.winRateCI95[1] * 100, 0)}] over ${closest.trades} trades, PF ${fmt(closest.profitFactor, 2)}, expectancy ${fmt(closest.expectancyR, 3)}R. Best expectancy (>= 30 trades): **${bestExp.name}** at ${fmt(bestExp.expectancyR, 3)}R (win ${fmt(bestExp.winRate * 100)}%, PF ${fmt(bestExp.profitFactor, 2)}, ${bestExp.trades} trades). Best gold-A configuration (>= 10 trades): **${bestGold.name}** at ${fmt(bestGold.expectancyR, 3)}R (win ${fmt(bestGold.winRate * 100)}%, PF ${fmt(bestGold.profitFactor, 2)}, ${bestGold.trades} trades).`}

## Descriptive feature diagnostics (post-hoc, gold A test events)

Univariate AUC per feature (descriptive only — not used for selection/tuning; small n, read cautiously):
${uniAuc.map((u) => `- ${u.name}: AUC ${u.auc === null ? "—" : u.auc.toFixed(3)}`).join("\n")}

## Methodology notes

- Gold candidates: ICT-A/C setups from engine/ict-xau.mjs (fractal swings, displacement, FVG, order blocks, session/round/equal liquidity pools), killzone NOT used as a hard filter (session flags are features; ICT-XAU found noKZ >= KZ). Only setups that touched their zone and have a complete outcome window become events; decision features are taken at the touch candle.
- FVG candidates: MSS+displacement FVGs from engine/fvg-v5.mjs (buildFvgContext, dispK 1.5, size >= 0.1 ATR), edge entry within 20 candles, outcomes via fvg-v5 bracketTrade (slippage in fill prices, fees on notional; total cost 0.04%/side, same as ICT-A accounting). Phase-1 features: displacement ATR multiple, FVG size/ATR + size-band flags, OB overlap, CE depth at the touch candle (penetration into the zone as a fraction of zone size; reached-CE flag), pool-kind flags (session vs round sweep), BPR, HTF alignment, premium/discount favour, chain discount, formation session, touch lag, stop distance. FVG features are 0 for non-FVG events (src_goldFVG one-hot flags presence). The FVG portfolio uses the fvg-v5 busy rule (skip when entry candle is not after the previous exit). 1.5R rows reuse the same candidates with 1.5R outcomes; meta probabilities come from the 1R-trained model (transfer sensitivity, not a separately trained 1.5R model).
- Gold context features: pool kind flags (session/equal/round10/round50), displacement ATR multiple, zone size ATR, sweep lag, touch lag, sweep depth ATR, premium/discount favour of zone in dealing range, distance to opposing liquidity in R, stop distance ATR, zone distance at touch, session flags (Asian/London KZ/NY AM/London close/Silver Bullet/killzone).
- HTF context: last completed 4h candle (1h events) or daily candle (4h events): EMA50 slope (side-aligned), ADX, distance to EMA50 in HTF ATR, HTF ATR percentile, trend alignment; daily: prior-day range position favour, EMA200 daily slope sign, prior-day range in ATR, distance to opposing prior-day extreme.
- Meta model: GBDT (180 trees, depth 2) + logistic ensemble, Platt on inner OOF; class-weighted; pooledX3 multiplies gold sample weights by 3. Tau is tuned to maximise OOF expectancy (gold-A OOF subset for gold trades, crypto OOF subset for crypto trades); pooled crypto taus landed conservative on test folds (few takes), so the coverage rows are the more stable crypto comparison.
- Crypto events reuse v3 primaries + triple-barrier labels unchanged; v4 folds differ from v3 folds, so crypto comparisons to v3 published numbers are indicative — the assetOnly-vs-pooled comparison inside v4 is the controlled pooling test.
- Returns/drawdown: closed-trade equity at 1% risk/trade. Shorts paper-simulated.

## Honest caveats

- GC=F futures proxy ≠ spot XAUUSD (basis, rolls, halts); PAXG data on disk was not used for v4 events. ~23 months of gold is one macro regime.
- Gold A candidate counts are small (tens); filtered subsets are smaller — CIs are wide and fold-to-fold variance is large. Treat any high win rate on <30 trades as noise.
- FVG family: MSS+disp candidates partially overlap ICT-A setups (same formation candle in ${fvgOverlapA} test cases; A adds a sweep+discount chain and a sweep stop, FVG uses a zone stop at 1R) — the families are reported separately and never traded as one portfolio here, so no double-counting arises in the tables, but pooled training sees some near-duplicate gold events with different geometries.
- The FVG 1R geometry was chosen because the FVG study found it win-rate-favourable with positive expectancy under its own protocol; that is a prior-study-informed choice, disclosed here — the 1.5R sensitivity rows guard against geometry cherry-picking.
- CPI release dates are approximate (rule-based, ±1 day tolerance); NFP first-Friday rule has rare exceptions; FOMC dates are exact. News-exclusion effects on a handful of trades cannot be estimated precisely.
- Index-based features treat gappy GC series as contiguous (same convention as ICT-XAU/v3).
- Backtest fills assume next-open execution with fixed slippage; real spreads around news exceed assumptions. Barrier fills assume intrabar achievability (SL-first).
- 93% was treated as a target to test honestly, not a number to manufacture: geometries fixed before evaluation, all tuning on validation only.

Reproduce: \`node benchmark-v4.mjs\`. Machine-readable results: \`model/benchmark-v4-results.json\`.
`;

writeFileSync(join(here, "BENCHMARK-V4.md"), md);
writeFileSync(join(here, "model/benchmark-v4-results.json"), JSON.stringify({
  generatedAt: new Date().toISOString(),
  reproduction: { trades: repro.trades, winRate: repro.winRate, profitFactor: repro.profitFactor, expectancyR: repro.expectancyR, published: { trades: 24, winRate: 0.542, profitFactor: 2.05, expectancyR: 0.343 } },
  folds: foldReports,
  goldA: goldAResults, goldC: goldCResults,
  goldFvg: {
    accounting: fvgAccounting, overlapWithA: fvgOverlapA,
    results: goldFvgResults,
    coverage: Object.fromEntries(Object.entries(fvgCoverageResults).map(([v, rows]) => [v, rows.map(({ selected, ...r }) => r)])),
    milestone80: { hit: fvg80Hit.map((h) => h.name), closest: fvgClosest80 ? { name: fvgClosest80.name, winRate: fvgClosest80.winRate, trades: fvgClosest80.trades, profitFactor: fvgClosest80.profitFactor, expectancyR: fvgClosest80.expectancyR } : null },
    whatWouldHaveToBeTrue: { avgWinR: fvgAvgWin, avgLossR: -fvgAvgLoss, empiricalBreakevenPrecision: fvgEmpiricalBE, precisionForPF15: fvgPrecisionForPF(1.5), precisionForPF2: fvgPrecisionForPF(2), impliedPFat80: fvgImpliedPF(0.8), impliedPFat93: fvgImpliedPF(0.93) },
  },
  coverage: Object.fromEntries(Object.entries(coverageResults).map(([v, rows]) => [v, rows.map(({ selected, ...r }) => r)])),
  auc: aucTable, assetAuc, crypto: cryptoResults, newsDiag, buyHold: bh,
  whatWouldHaveToBeTrue: { avgWinR: avgWin, avgLossR: -avgLoss, empiricalBreakevenPrecision: empiricalBE, precisionForPF2: precisionForPF(2), impliedPFat93: impliedPF(0.93) },
  univariateFeatureAucGoldA: uniAuc,
  verdict: { hit: hit.map((h) => h.name), closest: closest?.name, bestExpectancy: bestExp?.name, bestGoldA: bestGold?.name },
  eventCounts: { goldA: goldAEvents.length, goldC: goldCEvents.length, goldFvg: goldFvgEvents.length, crypto: cryptoEvents.length, gcTestCandles },
}, null, 2));

log("BENCHMARK-V4.md written");
console.log("\n=== GOLD A ===");
for (const [n, m] of Object.entries(goldAResults)) console.log(`${n}: WR=${fmt(m.winRate * 100)}% trades=${m.trades} PF=${fmt(m.profitFactor, 2)} exp=${fmt(m.expectancyR, 3)}R DD=${fmt(m.maxDrawdownPct, 1)}%`);
console.log("\n=== GOLD FVG (MSS+disp) ===");
for (const [n, m] of Object.entries(goldFvgResults)) console.log(`${n}: WR=${fmt(m.winRate * 100)}% trades=${m.trades} PF=${fmt(m.profitFactor, 2)} exp=${fmt(m.expectancyR, 3)}R DD=${fmt(m.maxDrawdownPct, 1)}%`);
console.log(`80% milestone: ${fvg80Hit.length ? "HIT " + fvg80Hit.map((h) => h.name).join(", ") : "NOT HIT" + (fvgClosest80 ? ` (closest eligible: ${fvgClosest80.name} ${fmt(fvgClosest80.winRate * 100)}%/${fvgClosest80.trades}tr PF${fmt(fvgClosest80.profitFactor, 2)})` : " (no eligible config)")}`);
console.log("\n=== AUC goldA / goldFvg ===");
for (const v of VARIANTS) console.log(`${v}: A ${aucFmt(aucTable[v].goldA)} | FVG ${aucFmt(aucTable[v].goldFvg)} | cryptoAll ${aucFmt(aucTable[v].cryptoAll)}`);
console.log("\n=== VERDICT ===");
console.log(hit.length ? `HIT: ${hit.map((h) => h.name).join(", ")}` : `NOT HIT. Closest>=30: ${closest.name} ${fmt(closest.winRate * 100)}%/${closest.trades}tr PF${fmt(closest.profitFactor, 2)}. BestExp>=30: ${bestExp.name} ${fmt(bestExp.expectancyR, 3)}R. BestGoldA>=10: ${bestGold.name} ${fmt(bestGold.expectancyR, 3)}R WR${fmt(bestGold.winRate * 100)}% ${bestGold.trades}tr.`);
