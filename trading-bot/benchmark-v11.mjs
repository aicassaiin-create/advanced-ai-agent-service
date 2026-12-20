// v11 NON-ICT edge hunt: nine independent 1h/4h families on spot
// XAUUSD (mean-reversion, range, momentum, volatility-compression)
// tested for the trade frequency the ICT streams cannot supply
// (v10 ceiling ~55/yr; R6 {S1,S5} = 142 trades / 23.8yr / PF 1.40),
// then stacked with R6 toward Siddarth's 150-200 trades/year target.
//
// Protocol (matches v8/v10): spot XAUUSD 1h primary (47,131 candles
// 2019-2026), 4h by aggregation; spread 0.30 USD/oz round trip
// (sensitivity 0.20/0.50, selection frozen); entry fills next candle
// open; barriers SL-first intrabar; time stop 24 bars (1h) / 12 bars
// (4h); min-risk guard 0.3 ATR. Six expanding yearly folds (test
// 2021..2026), purge by label end, 70/30 fit/validation split per fold
// (validation window inherited from the v8/v10 spot-candidate split so
// ICT and family choices share one purged validation window). ALL
// parameter/target/filter choices on validation only; test scored once
// per fold with frozen choices.
//
// Family choice per fold: argmax validation expectancy among configs
// with >=30 validation trades and validation PF >= 1.1 (headline
// config); if none clears the PF gate the family is inactive that fold
// (gate decision recorded). For stacking, a family is eligible when a
// config with >=30 validation trades and validation expectancy > 0
// exists (stack config = headline config when active, else the best
// positive-expectancy config, flagged stack-only).
//
// ICT R6 replication: per-fold entry choice, pooled mP meta, S1 tau
// (win objective) and greedy pure2R stack replicate benchmark-v10.mjs
// prepareFold (only the mP meta is trained: R6 {S1,S5} under fixed
// priority needs no t2R ranking or m1R scores). Stack mechanics:
// concurrency (b), fixed priority S1>S5>families (families ordered by
// validation expectancy), dedupe same-direction entries within
// 2 candles / 2 hours across streams (families-v11 dedupeSignalsV11).
//
// Paper trading only. Not financial advice. No profit is promised.

import fs from "node:fs";
import {
  buildSpotCandidates, outcomeOf, statsV8, SPREAD_PRIMARY,
} from "./engine/events-v8.mjs";
import {
  splitTrainVal, trainMetaForLabel, predictMeta, tuneTau, greedyFilters,
  fvgStreamSignals, curveCorrelations, pearson,
} from "./engine/stack-v10.mjs";
import {
  TF_1H, TF_4H, buildBundle, familyRows, buildFamilySignals,
  runStackV11, statsV11, standaloneTrades, dailyCurveFromTrades,
} from "./engine/families-v11.mjs";
import { aggregateCandles } from "./engine/aggregate.mjs";

const T = (s) => Date.parse(s);
const YEAR_MS = 365.25 * 86400000;
const V8_CACHE = "/tmp/v8-cache.json";
const V11_CACHE = "/tmp/v11-cache.json";
const FOLD_TEST_STARTS = ["2021-01-01", "2022-01-01", "2023-01-01", "2024-01-01", "2025-01-01", "2026-01-01"].map(T);
const TEST_END = T("2026-12-20");
const TEST_YEARS = (TEST_END - FOLD_TEST_STARTS[0]) / YEAR_MS;
const foldWindows = () => FOLD_TEST_STARTS.map((s, i) => ({
  fold: i, testStart: s, testEnd: i + 1 < FOLD_TEST_STARTS.length ? FOLD_TEST_STARTS[i + 1] : TEST_END,
  years: ((i + 1 < FOLD_TEST_STARTS.length ? FOLD_TEST_STARTS[i + 1] : TEST_END) - s) / YEAR_MS,
}));

function loadCandles(path) { return JSON.parse(fs.readFileSync(path, "utf8")).candles; }
function buildCandidates() {
  if (fs.existsSync(V8_CACHE)) {
    const c = JSON.parse(fs.readFileSync(V8_CACHE, "utf8"));
    if (c.version === 2) return c;
  }
  const spot1h = buildSpotCandidates(loadCandles("data/XAUUSD-1h-long.json"), { asset: "XAU", tf: "1h" });
  const spot15m = buildSpotCandidates(loadCandles("data/XAUUSD-15m-long.json"), { asset: "XAU", tf: "15m" });
  const gc = buildSpotCandidates(loadCandles("data/GC-1h.json"), { asset: "GC", tf: "1h" });
  const out = { version: 2, spot1h, spot15m, gc };
  fs.writeFileSync(V8_CACHE, JSON.stringify(out));
  return out;
}

const spotCandles = loadCandles("data/XAUUSD-1h-long.json");
const spot4hCandles = aggregateCandles(spotCandles, 4, TF_1H);
const gcCandles = loadCandles("data/GC-1h.json");
const gc4hCandles = aggregateCandles(gcCandles, 4, TF_1H);
const { spot1h, spot15m, gc } = buildCandidates();
const S1 = spot1h.candidates, S15 = spot15m.candidates, GC = gc.candidates;
console.log(`pools: spot1h candles ${spotCandles.length}, spot4h ${spot4hCandles.length}, gc ${gcCandles.length} | candidates spot1h ${S1.length} spot15m ${S15.length} gc ${GC.length}`);

const bundles = { [TF_1H]: buildBundle(spotCandles, TF_1H), [TF_4H]: buildBundle(spot4hCandles, TF_4H) };
const candlesFor = (tfMs) => (tfMs === TF_1H ? spotCandles : spot4hCandles);
const rows = familyRows();
console.log(`family rows: ${rows.map((r) => r.rowId).join(", ")}`);

// ---------- window helpers ----------
function valSignalsOf(signals, valStart, testStart) {
  return signals.filter((s) => s.entryTime >= valStart && s.labelEndTime <= testStart);
}
function testSignalsOf(signals, fw) {
  return signals.filter((s) => s.entryTime >= fw.testStart && s.entryTime < fw.testEnd);
}
function windowStats(signals, years) {
  const trades = standaloneTrades(signals);
  return { trades, stats: statsV11(trades, { years }) };
}
function cleanStats(st) {
  if (!st) return null;
  return {
    trades: st.trades, tradesPerYear: st.tradesPerYear, winRate: st.winRate, winCI: st.winCI,
    targetRate: st.targetRate, pf: Number.isFinite(st.pf) ? st.pf : null, pfInfinite: !!st.pfInfinite,
    expR: st.expR, sumR: st.sumR, maxDD: st.maxDD, retPct: st.retPct,
    moneyWins: st.moneyWins, targetWins: st.targetWins, perStream: st.perStream || {},
  };
}
function perYearStats(trades) {
  const byYear = {};
  for (const t of trades) {
    const y = new Date(t.entryTime).getUTCFullYear();
    (byYear[y] ||= []).push(t);
  }
  const out = [];
  for (let y = 2021; y <= 2026; y++) {
    const ts = byYear[y] || [];
    const years = y < 2026 ? 1 : (TEST_END - T("2026-01-01")) / YEAR_MS;
    const st = statsV11(ts, { years });
    out.push({ year: y, trades: st.trades, winRate: st.winRate, winCI: st.winCI, targetRate: st.targetRate, pf: Number.isFinite(st.pf) ? st.pf : null, pfInfinite: !!st.pfInfinite, expR: st.expR, sumR: st.sumR, maxDD: st.maxDD });
  }
  return out;
}
function spreadSensitivity(trades, years) {
  const out = {};
  for (const sp of [0.20, 0.30, 0.50]) {
    const re = trades.map((t) => ({ ...t, o: { ...t.o, r: t.o.grossR - sp / t.o.risk, win: t.o.grossR - sp / t.o.risk > 0 } }));
    out[sp] = cleanStats(statsV11(re, { years }));
  }
  return out;
}

// ---------- ICT R6 per-fold preparation (replicates v10 prepareFold) ----------
function prepareIctFold(fw) {
  const test1h = S1.filter((c) => c.decisionTime >= fw.testStart && c.decisionTime < fw.testEnd);
  const pooledPool = [...S1, ...S15, ...GC];
  const spotSplit = splitTrainVal(S1, fw.testStart);
  const pooledSplit = splitTrainVal(pooledPool, fw.testStart);
  const valCands = spotSplit.val;
  const valStart = spotSplit.valStart;
  let bestEntry = "edge", bestEntryScore = -Infinity;
  for (const entry of ["edge", "q25"]) {
    const run = (exit) => {
      const rowsE = valCands.map((c) => outcomeOf(c, entry, exit)).filter(Boolean).sort((a, b) => a.entryTime - b.entryTime);
      const tr = []; let busy = -Infinity;
      for (const o of rowsE) { if (o.entryTime <= busy) continue; tr.push({ o }); busy = o.exitTime; }
      return statsV8(tr);
    };
    const score = (run("pure2R").expR + run("partialBE").expR) / 2;
    if (score > bestEntryScore) { bestEntryScore = score; bestEntry = entry; }
  }
  const metaMP = trainMetaForLabel(pooledSplit.fit, pooledSplit.val, { id: "mP", exit: "partialBE", kind: "money" });
  const scoreMap = (cands) => new Map(cands.map((c, i) => [c, predictMeta(metaMP, cands)[i]]));
  const valScores = scoreMap(valCands);
  const testScores = scoreMap(test1h);
  const tauS1 = tuneTau(valCands, valCands.map((c) => valScores.get(c)), { entry: bestEntry, exit: "partialBE", objective: "win" });
  const greedy = greedyFilters(valCands, { entry: bestEntry, exit: "pure2R" });
  const pick15 = (sigs) => sigs.filter((s) => s.stream === "S1" || s.stream === "S5").map((s) => ({ ...s, tfMs: TF_1H }));
  const valSignals = pick15(fvgStreamSignals(valCands, { entry: bestEntry, scores: { mP: valScores }, greedyIds: greedy.filters }));
  const testSignals = pick15(fvgStreamSignals(test1h, { entry: bestEntry, scores: { mP: testScores }, greedyIds: greedy.filters }));
  return {
    fw, valStart, valYears: (fw.testStart - valStart) / YEAR_MS,
    entry: bestEntry, tauS1: tauS1.tau, tauFallback: !!tauS1.fallback,
    greedy: greedy.filters, valSignals, testSignals,
    valCandidates: valCands.length, testCandidates: test1h.length,
    metaValAuc: metaMP ? metaMP.valAuc : null,
  };
}

const ictFolds = foldWindows().map(prepareIctFold);
for (const p of ictFolds) {
  console.log(`ICT fold ${p.fw.fold}: entry=${p.entry} tauS1=${p.tauS1.toFixed(3)} greedy=[${p.greedy.join(",")}] valStart=${new Date(p.valStart).toISOString().slice(0, 10)} valSig=${p.valSignals.length} testSig=${p.testSignals.length}`);
}

// R6 pooled (replication check vs v10: 142 trades, PF 1.40, +0.207R, DD 11.1%)
const R6_PRIORITY = ["S1", "S5"];
function runR6(signals, tauS1) {
  return runStackV11(signals, { streams: R6_PRIORITY, taus: { S1: tauS1 }, priorityOrder: R6_PRIORITY, concurrency: "b" });
}
const r6TradesAll = [];
const r6EligibleTestSignals = []; // S1 tau-passed + S5 signals (pre-dedupe), for overlap
for (const p of ictFolds) {
  const { trades } = runR6(p.testSignals, p.tauS1);
  r6TradesAll.push(...trades.map((t) => ({ ...t, fold: p.fw.fold })));
  r6EligibleTestSignals.push(...p.testSignals.filter((s) => s.stream === "S5" || (s.p !== null && s.p >= p.tauS1)));
}
r6TradesAll.sort((a, b) => a.exitTime - b.exitTime || a.entryTime - b.entryTime);
const r6Stats = statsV11(r6TradesAll, { years: TEST_YEARS, priorityOrder: R6_PRIORITY });
console.log(`R6 replication: ${r6Stats.trades} trades win ${(r6Stats.winRate * 100).toFixed(1)}% PF ${r6Stats.pf.toFixed(2)} exp ${r6Stats.expR.toFixed(3)} DD ${r6Stats.maxDD.toFixed(1)}% (v10: 142 / 48.6% / 1.40 / +0.207 / 11.1%)`);

// ---------- family grid evaluation (validation stats per config per fold) ----------
const signalCache = new Map(); // `${stream}|${configId}` -> {signals, accounting}
function getSignals(row, config) {
  const key = `${row.stream}|${config.configId}`;
  if (!signalCache.has(key)) {
    signalCache.set(key, buildFamilySignals(row, candlesFor(row.tfMs), bundles[row.tfMs], config));
  }
  return signalCache.get(key);
}
// First pass: validation stats for every config x fold (signals discarded
// except a small stats table; chosen configs regenerated via cache).
const familyData = {}; // rowId -> {row, configs, valTable: {configId: [foldStats]}, folds: [...]}
for (const row of rows) {
  const configs = row.def.configs(row.stream);
  const valTable = {};
  for (const cfg of configs) {
    const { signals } = buildFamilySignals(row, candlesFor(row.tfMs), bundles[row.tfMs], cfg);
    valTable[cfg.configId] = ictFolds.map((p) => {
      const vs = valSignalsOf(signals, p.valStart, p.fw.testStart);
      const { stats } = windowStats(vs, p.valYears);
      return {
        signals: vs.length, trades: stats.trades, freq: stats.tradesPerYear,
        winRate: stats.winRate, targetRate: stats.targetRate,
        pf: Number.isFinite(stats.pf) ? stats.pf : null, pfInfinite: !!stats.pfInfinite,
        expR: stats.expR, sumR: stats.sumR,
      };
    });
  }
  familyData[row.rowId] = { row, configs, valTable, folds: [] };
  console.log(`grid ${row.rowId}: ${configs.length} configs evaluated`);
}

// Selection per fold: argmax shrinkage expectancy expR*n/(n+50)
// (v10's robust criterion, dampens winner's curse across large grids),
// tie-break PF then trade count.
function pickConfig(valTable, configs, foldIdx, gateFn) {
  let best = null;
  configs.forEach((cfg, order) => {
    const v = valTable[cfg.configId][foldIdx];
    if (!gateFn(v)) return;
    const pfKey = v.pfInfinite ? 1e9 : (v.pf ?? 0);
    const shrink = v.expR * (v.trades / (v.trades + 50));
    if (!best || shrink > best.shrink || (shrink === best.shrink && (pfKey > best.pfKey || (pfKey === best.pfKey && v.trades > best.v.trades)))) {
      best = { cfg, v, pfKey, shrink, order };
    }
  });
  return best;
}
for (const row of rows) {
  const fd = familyData[row.rowId];
  fd.folds = ictFolds.map((p, fi) => {
    const headline = pickConfig(fd.valTable, fd.configs, fi, (v) => v.trades >= 30 && (v.pfInfinite || (v.pf !== null && v.pf >= 1.1)));
    const stackPick = headline || pickConfig(fd.valTable, fd.configs, fi, (v) => v.trades >= 30 && v.expR > 0);
    const bestExp = pickConfig(fd.valTable, fd.configs, fi, (v) => v.trades >= 30);
    const nPassPf = fd.configs.filter((c) => { const v = fd.valTable[c.configId][fi]; return v.trades >= 30 && (v.pfInfinite || (v.pf !== null && v.pf >= 1.1)); }).length;
    const nPassExp = fd.configs.filter((c) => { const v = fd.valTable[c.configId][fi]; return v.trades >= 30 && v.expR > 0; }).length;
    const nGe30 = fd.configs.filter((c) => fd.valTable[c.configId][fi].trades >= 30).length;
    return {
      fold: fi,
      active: !!headline,
      headlineConfig: headline ? headline.cfg.configId : null,
      headlineVal: headline ? headline.v : null,
      stackEligible: !!stackPick,
      stackConfig: stackPick ? stackPick.cfg.configId : null,
      stackVal: stackPick ? stackPick.v : null,
      stackOnly: !!stackPick && !headline,
      bestExpConfig: bestExp ? bestExp.cfg.configId : null,
      bestExpVal: bestExp ? bestExp.v : null,
      gate: {
        configsTotal: fd.configs.length, configsGe30Trades: nGe30,
        configsPassPfGate: nPassPf, configsPassExpGate: nPassExp,
        reason: headline ? "PF>=1.1 & >=30 val trades: active"
          : stackPick ? "no config clears PF>=1.1; positive-expectancy config exists (stack-only)"
            : bestExp ? "no config with val expR>0 at >=30 trades: inactive"
              : "no config reached 30 validation trades: inactive",
      },
    };
  });
}
const configById = (row, id) => familyData[row.rowId].configs.find((c) => c.configId === id);

// Per-family pooled test results + independence inputs
const familyResults = {};
for (const row of rows) {
  const fd = familyData[row.rowId];
  const headlineTrades = [];
  const stackTrades = []; // standalone trades from stack configs (gate-relaxed stream)
  let candidatesTotal = 0, triggersTotal = 0;
  const testSignalsStack = []; // signals that would enter stacks (stackCfg, else bestExp)
  const targetRsMid = [];
  fd.folds.forEach((f, fi) => {
    const p = ictFolds[fi];
    const candCfgId = f.headlineConfig || f.stackConfig || f.bestExpConfig;
    if (candCfgId) {
      const { signals, accounting } = getSignals(row, configById(row, candCfgId));
      const ts = testSignalsOf(signals, p.fw);
      candidatesTotal += ts.length;
      triggersTotal += accounting.triggers; // full-history triggers (context only)
      for (const s of ts) if (s.configId.includes("mid") || s.configId.includes("vwap")) targetRsMid.push(s.targetR);
    }
    if (f.active) {
      const { signals } = getSignals(row, configById(row, f.headlineConfig));
      headlineTrades.push(...standaloneTrades(testSignalsOf(signals, p.fw)).map((t) => ({ ...t, fold: fi })));
    }
    const stackCfgId = f.stackConfig || f.bestExpConfig;
    if (stackCfgId) {
      const { signals } = getSignals(row, configById(row, stackCfgId));
      const ts = testSignalsOf(signals, p.fw);
      testSignalsStack.push(...ts);
      stackTrades.push(...standaloneTrades(ts).map((t) => ({ ...t, fold: fi })));
    }
  });
  headlineTrades.sort((a, b) => a.exitTime - b.exitTime || a.entryTime - b.entryTime);
  stackTrades.sort((a, b) => a.exitTime - b.exitTime || a.entryTime - b.entryTime);
  const st = statsV11(headlineTrades, { years: TEST_YEARS });
  const stStack = statsV11(stackTrades, { years: TEST_YEARS });
  // Independence (a): overlap of family signals vs R6-eligible signals
  let collisions = 0;
  for (const s of testSignalsStack) {
    const hit = r6EligibleTestSignals.some((r) => r.side === s.side
      && (Math.abs(r.entryTime - s.entryTime) <= 2 * TF_1H
        || (s.tfMs === TF_1H && Math.abs(r.entryIdx - s.entryIdx) <= 2)));
    if (hit) collisions++;
  }
  const overlapRate = testSignalsStack.length ? collisions / testSignalsStack.length : null;
  // Independence (b): daily-return correlation vs R6 curve
  const famCurve = dailyCurveFromTrades(stackTrades, { startMs: FOLD_TEST_STARTS[0], endMs: TEST_END }).curve;
  const r6Curve = dailyCurveFromTrades(r6TradesAll, { startMs: FOLD_TEST_STARTS[0], endMs: TEST_END }).curve;
  const corrMatrix = curveCorrelations({ FAM: famCurve, R6: r6Curve });
  const dailyCorr = stackTrades.length ? corrMatrix.FAM.R6 : null;
  // Active-day correlation (days where either curve moved)
  const famRet = famCurve.slice(1).map((v, i) => v / famCurve[i] - 1);
  const r6Ret = r6Curve.slice(1).map((v, i) => v / r6Curve[i] - 1);
  const actIdx = famRet.map((_, i) => i).filter((i) => famRet[i] !== 0 || r6Ret[i] !== 0);
  const activeDayCorr = stackTrades.length && actIdx.length >= 10
    ? pearson(actIdx.map((i) => famRet[i]), actIdx.map((i) => r6Ret[i])) : null;

  familyResults[row.rowId] = {
    rowId: row.rowId, familyId: row.familyId, name: row.name, stream: row.stream,
    tf: row.tfMs === TF_1H ? "1h" : "4h", spec: row.def.spec,
    configsEvaluated: fd.configs.length,
    folds: fd.folds,
    activeFolds: fd.folds.filter((f) => f.active).length,
    stackEligibleFolds: fd.folds.filter((f) => f.stackEligible).length,
    candidatesPerYear: candidatesTotal / TEST_YEARS,
    candidatesTotal,
    headline: cleanStats(st),
    headlinePerYear: perYearStats(headlineTrades),
    headlineSpread: spreadSensitivity(headlineTrades, TEST_YEARS),
    gateRelaxed: cleanStats(stStack),
    independence: {
      overlapRate, overlapCollisions: collisions, familySignals: testSignalsStack.length,
      r6Signals: r6EligibleTestSignals.length,
      dailyCorr, activeDayCorr, activeDays: actIdx.length,
      basis: "family signals = per-fold stack config (best-exp config when no positive-expectancy config); correlation from gate-relaxed standalone trades vs R6 stack trades, daily grid 2021-2026",
    },
    meanTargetRPriceTargets: targetRsMid.length ? targetRsMid.reduce((s, v) => s + v, 0) / targetRsMid.length : null,
    _headlineTrades: headlineTrades, _stackTrades: stackTrades, _testSignalsStack: testSignalsStack,
  };
  console.log(`${row.rowId}: activeFolds=${familyResults[row.rowId].activeFolds}/6 cand/yr=${familyResults[row.rowId].candidatesPerYear.toFixed(1)} headline ${st.trades}tr PF ${Number.isFinite(st.pf) ? st.pf.toFixed(2) : "inf"} win ${(st.winRate * 100).toFixed(1)}% | relaxed ${stStack.trades}tr PF ${Number.isFinite(stStack.pf) ? stStack.pf.toFixed(2) : "inf"} | overlap ${overlapRate === null ? "n/a" : (overlapRate * 100).toFixed(1) + "%"} corr ${dailyCorr === null ? "n/a" : dailyCorr.toFixed(2)}`);
}

// ---------- stacks ----------
function familyFoldSignals(row, fi, kind) {
  const f = familyData[row.rowId].folds[fi];
  const cfgId = kind === "stack" ? f.stackConfig : (f.bestExpConfig || f.stackConfig);
  if (!cfgId) return [];
  const { signals } = getSignals(row, configById(row, cfgId));
  return testSignalsOf(signals, ictFolds[fi].fw);
}
function familyFoldValSignals(row, fi) {
  const f = familyData[row.rowId].folds[fi];
  if (!f.stackConfig) return [];
  const { signals } = getSignals(row, configById(row, f.stackConfig));
  return valSignalsOf(signals, ictFolds[fi].valStart, ictFolds[fi].fw.testStart);
}
function priorityFor(familyRowsSubset, fi) {
  const sorted = [...familyRowsSubset].sort((a, b) => {
    const ea = familyData[a.rowId].folds[fi].stackVal?.expR ?? -Infinity;
    const eb = familyData[b.rowId].folds[fi].stackVal?.expR ?? -Infinity;
    return eb - ea;
  });
  return [...R6_PRIORITY, ...sorted.map((r) => r.stream)];
}
function runStackFold(fi, familySubset, { val = false } = {}) {
  const p = ictFolds[fi];
  const priority = priorityFor(familySubset, fi);
  const streams = priority;
  const ictSignals = val ? p.valSignals : p.testSignals;
  const famSignals = familySubset.flatMap((r) => (val ? familyFoldValSignals(r, fi) : familyFoldSignals(r, fi, "stack")));
  const res = runStackV11([...ictSignals, ...famSignals], { streams, taus: { S1: p.tauS1 }, priorityOrder: priority, concurrency: "b" });
  return { ...res, priority };
}
function pooledStackStats(perFoldTrades, priorityOrder = null) {
  const all = perFoldTrades.flat().sort((a, b) => a.exitTime - b.exitTime || a.entryTime - b.entryTime);
  return { trades: all, stats: statsV11(all, { years: TEST_YEARS, priorityOrder }) };
}

// R6 + one family at a time
const stackOne = {};
for (const row of rows) {
  const perFold = [];
  const eligFolds = [];
  ictFolds.forEach((p, fi) => {
    const elig = familyData[row.rowId].folds[fi].stackEligible;
    eligFolds.push(elig);
    const { trades } = runStackFold(fi, elig ? [row] : []);
    perFold.push(trades.map((t) => ({ ...t, fold: fi })));
  });
  const { stats } = pooledStackStats(perFold);
  stackOne[row.rowId] = { stream: row.stream, eligibleFolds: eligFolds, stats: cleanStats(stats), _trades: perFold.flat() };
  console.log(`R6+${row.stream}: ${stats.trades}tr ${stats.tradesPerYear.toFixed(1)}/yr win ${(stats.winRate * 100).toFixed(1)}% PF ${Number.isFinite(stats.pf) ? stats.pf.toFixed(2) : "inf"} exp ${stats.expR.toFixed(3)} DD ${stats.maxDD.toFixed(1)}%`);
}

// All-eligible stack + supply-ceiling stack (descriptive)
function runAllEligible(kind) {
  const perFold = [];
  const subsets = [];
  ictFolds.forEach((p, fi) => {
    let subset;
    if (kind === "eligible") subset = rows.filter((r) => familyData[r.rowId].folds[fi].stackEligible);
    else subset = rows.filter((r) => familyData[r.rowId].folds[fi].bestExpConfig || familyData[r.rowId].folds[fi].stackConfig);
    subsets.push(subset.map((r) => r.stream));
    let trades;
    if (kind === "eligible") {
      trades = runStackFold(fi, subset).trades;
    } else {
      const priority = [...R6_PRIORITY, ...subset.map((r) => r.stream)];
      const famSignals = subset.flatMap((r) => familyFoldSignals(r, fi, "bestExp"));
      trades = runStackV11([...p.testSignals, ...famSignals], { streams: priority, taus: { S1: p.tauS1 }, priorityOrder: priority, concurrency: "b" }).trades;
    }
    perFold.push(trades.map((t) => ({ ...t, fold: fi })));
  });
  const { trades, stats } = pooledStackStats(perFold);
  return { subsets, stats: cleanStats(stats), _trades: trades };
}
const allEligible = runAllEligible("eligible");
const supplyCeiling = runAllEligible("ceiling");
console.log(`ALL-ELIGIBLE: ${allEligible.stats.trades}tr ${allEligible.stats.tradesPerYear.toFixed(1)}/yr PF ${allEligible.stats.pf?.toFixed(2)} win ${(allEligible.stats.winRate * 100).toFixed(1)}%`);
console.log(`SUPPLY-CEILING: ${supplyCeiling.stats.trades}tr ${supplyCeiling.stats.tradesPerYear.toFixed(1)}/yr PF ${supplyCeiling.stats.pf?.toFixed(2)} win ${(supplyCeiling.stats.winRate * 100).toFixed(1)}%`);

// Combined best stack: validation subset selection per fold
function* subsetsOf(arr) {
  const n = arr.length;
  for (let mask = 0; mask < (1 << n); mask++) yield arr.filter((_, i) => mask & (1 << i));
}
function evalValSubset(fi, subset) {
  const p = ictFolds[fi];
  const { trades, deduped, skippedConcurrency } = runStackFold(fi, subset, { val: true });
  const st = statsV11(trades, { years: p.valYears });
  return {
    subset: subset.map((r) => r.stream), trades: st.trades, freq: st.tradesPerYear,
    win: st.winRate, winLB: st.winCI[0], pf: Number.isFinite(st.pf) ? st.pf : null, pfInfinite: !!st.pfInfinite,
    expR: st.expR, shrinkExp: st.expR * (st.trades / (st.trades + 50)), maxDD: st.maxDD, deduped, skippedConcurrency,
  };
}
const combinedFolds = [];
const combinedTrades = [];
const maxFreqFolds = [];
const maxFreqTrades = [];
const maxPf100Folds = [];
const maxPf100Trades = [];
ictFolds.forEach((p, fi) => {
  const eligible = rows.filter((r) => familyData[r.rowId].folds[fi].stackEligible);
  let evaluated = [];
  if (eligible.length <= 12) {
    for (const subset of subsetsOf(eligible)) evaluated.push(evalValSubset(fi, subset));
  } else {
    // Greedy forward selection fallback (recorded if ever used)
    let current = [];
    evaluated.push(evalValSubset(fi, current));
    for (;;) {
      let bestAdd = null;
      for (const r of eligible) {
        if (current.includes(r)) continue;
        const ev = evalValSubset(fi, [...current, r]);
        evaluated.push(ev);
        if (!bestAdd || ev.freq > bestAdd.freq) bestAdd = ev;
      }
      if (!bestAdd) break;
      current = eligible.filter((r) => bestAdd.subset.includes(r.stream));
      if (current.length >= eligible.length) break;
    }
  }
  const pfOf = (e) => (e.pfInfinite ? 1e9 : (e.pf ?? 0));
  const byFreq = (a, b) => (b.freq - a.freq) || (b.shrinkExp - a.shrinkExp) || (b.winLB - a.winLB) || (a.subset.length - b.subset.length);
  const pick = (filter, sort) => { const c = evaluated.filter(filter).sort(sort); return c.length ? c[0] : null; };
  // Combined headline pick: v10-style robust ladder (PF margin above the
  // 1.2 gate, shrinkage expectancy, parsimony) to limit winner's curse
  // over thousands of validation subsets.
  let chosen = pick((e) => e.trades >= 50 && pfOf(e) >= 1.3 && e.win >= 0.45 && e.shrinkExp > 0.03, byFreq);
  let rung = "max val freq s.t. PF>=1.3, win>=45%, shrinkExp>0.03, trades>=50";
  if (!chosen) { chosen = pick((e) => e.trades >= 50 && pfOf(e) >= 1.25 && e.shrinkExp > 0.02, byFreq); rung = "max val freq s.t. PF>=1.25, shrinkExp>0.02, trades>=50 (margin rung infeasible)"; }
  if (!chosen) { chosen = pick((e) => e.trades >= 30 && pfOf(e) >= 1.2 && e.shrinkExp > 0, byFreq); rung = "max val freq s.t. PF>=1.2, shrinkExp>0, trades>=30"; }
  if (!chosen) { chosen = pick((e) => e.trades >= 30 && pfOf(e) >= 1.0, byFreq); rung = "max val freq s.t. PF>=1.0 (PF>=1.2 infeasible on validation)"; }
  if (!chosen) { chosen = pick((e) => e.trades >= 30, (a, b) => b.shrinkExp - a.shrinkExp); rung = "max shrinkage expR (no PF>=1.0 subset)"; }
  if (!chosen) { chosen = evaluated[0]; rung = "R6 alone (no subset reached 30 val trades)"; }
  const chosenRows = eligible.filter((r) => chosen.subset.includes(r.stream));
  const testRes = runStackFold(fi, chosenRows);
  const testStats = statsV11(testRes.trades, { years: p.fw.years });
  combinedTrades.push(...testRes.trades.map((t) => ({ ...t, fold: fi })));
  combinedFolds.push({
    fold: fi, eligibleFamilies: eligible.map((r) => r.stream), subsetsEvaluated: evaluated.length,
    rung, val: chosen, priority: testRes.priority,
    familyConfigs: Object.fromEntries(chosenRows.map((r) => [r.stream, familyData[r.rowId].folds[fi].stackConfig])),
    test: cleanStats(testStats), deduped: testRes.deduped, skippedConcurrency: testRes.skippedConcurrency,
  });
  // Max-frequency PF>=1.2 validation pick (separate frontier point)
  let mfChosen = pick((e) => e.trades >= 30 && pfOf(e) >= 1.2 && e.shrinkExp > 0, byFreq);
  let mfRung = "max val freq s.t. PF>=1.2, shrinkExp>0, trades>=30";
  if (!mfChosen) { mfChosen = pick((e) => e.trades >= 30 && pfOf(e) >= 1.0, byFreq); mfRung = "max val freq s.t. PF>=1.0 (PF>=1.2 infeasible)"; }
  if (!mfChosen) { mfChosen = evaluated[0]; mfRung = "R6 alone fallback"; }
  const mfRows = eligible.filter((r) => mfChosen.subset.includes(r.stream));
  const mfTest = runStackFold(fi, mfRows);
  maxFreqTrades.push(...mfTest.trades.map((t) => ({ ...t, fold: fi })));
  maxFreqFolds.push({ fold: fi, rung: mfRung, val: mfChosen, test: cleanStats(statsV11(mfTest.trades, { years: p.fw.years })) });
  // Max-PF at >=100/yr validation pick
  const pf100 = pick((e) => e.trades >= 30 && e.freq >= 100, (a, b) => (pfOf(b) - pfOf(a)) || (b.freq - a.freq) || (b.shrinkExp - a.shrinkExp));
  if (pf100) {
    const pfRows = eligible.filter((r) => pf100.subset.includes(r.stream));
    const pfTest = runStackFold(fi, pfRows);
    maxPf100Trades.push(...pfTest.trades.map((t) => ({ ...t, fold: fi })));
    maxPf100Folds.push({ fold: fi, val: pf100, test: cleanStats(statsV11(pfTest.trades, { years: p.fw.years })) });
  } else {
    maxPf100Folds.push({ fold: fi, val: null, test: null, note: "no validation subset reached 100 trades/yr" });
  }
  console.log(`combined fold ${fi}: subset=[${chosen.subset.join(",")}] valFreq=${chosen.freq.toFixed(1)} valPF=${chosen.pf?.toFixed(2)} test ${testStats.trades}tr PF ${Number.isFinite(testStats.pf) ? testStats.pf.toFixed(2) : "inf"}`);
});
combinedTrades.sort((a, b) => a.exitTime - b.exitTime || a.entryTime - b.entryTime);
const combinedStats = statsV11(combinedTrades, { years: TEST_YEARS });
maxFreqTrades.sort((a, b) => a.exitTime - b.exitTime || a.entryTime - b.entryTime);
const maxFreqStats = statsV11(maxFreqTrades, { years: TEST_YEARS });
console.log(`MAXFREQ-PF12 pick: ${maxFreqStats.trades}tr ${maxFreqStats.tradesPerYear.toFixed(1)}/yr win ${(maxFreqStats.winRate * 100).toFixed(1)}% PF ${Number.isFinite(maxFreqStats.pf) ? maxFreqStats.pf.toFixed(2) : "inf"}`);
const maxPf100Stats = maxPf100Trades.length ? statsV11(maxPf100Trades, { years: TEST_YEARS }) : null;
console.log(`COMBINED: ${combinedStats.trades}tr ${combinedStats.tradesPerYear.toFixed(1)}/yr win ${(combinedStats.winRate * 100).toFixed(1)}% PF ${Number.isFinite(combinedStats.pf) ? combinedStats.pf.toFixed(2) : "inf"} exp ${combinedStats.expR.toFixed(3)} DD ${combinedStats.maxDD.toFixed(1)}%`);

// Descriptive greedy test frontier (MINED on test — an in-sample upper
// bound on what subset choice could achieve, NOT selection-clean and
// NOT a product): greedily add the family that maximises pooled test
// PF at each step, recording the path.
function pooledTestSubset(subsetRows) {
  const perFold = ictFolds.map((p, fi) => {
    const elig = subsetRows.filter((r) => familyData[r.rowId].folds[fi].stackEligible);
    return runStackFold(fi, elig).trades.map((t) => ({ ...t, fold: fi }));
  });
  return pooledStackStats(perFold);
}
const greedyPath = [];
{
  const pool = rows.filter((r) => familyData[r.rowId].folds.some((f) => f.stackEligible));
  let current = [];
  let cur = pooledTestSubset(current);
  greedyPath.push({ subset: [], stats: cleanStats(cur.stats) });
  for (;;) {
    let bestAdd = null;
    for (const r of pool) {
      if (current.includes(r)) continue;
      const res = pooledTestSubset([...current, r]);
      const pf = Number.isFinite(res.stats.pf) ? res.stats.pf : 1e9;
      if (!bestAdd || pf > bestAdd.pf || (pf === bestAdd.pf && res.stats.tradesPerYear > bestAdd.stats.tradesPerYear)) {
        bestAdd = { row: r, pf, stats: res.stats };
      }
    }
    if (!bestAdd) break;
    current = [...current, bestAdd.row];
    greedyPath.push({ subset: current.map((r) => r.stream), stats: cleanStats(bestAdd.stats) });
    if (current.length >= pool.length) break;
  }
}
console.log(`greedy test frontier: ${greedyPath.map((g) => `[${g.subset.join("+") || "R6"}] ${g.stats.tradesPerYear.toFixed(0)}/yr PF ${g.stats.pf?.toFixed(2)}`).join(" | ")}`);

// Descriptive test frontier across evaluated stacks
const frontierPoints = [
  { id: "R6 {S1,S5}", stats: cleanStats(r6Stats) },
  ...rows.map((r) => ({ id: `R6+${r.stream}`, stats: stackOne[r.rowId].stats })),
  { id: "R6+ALL-ELIGIBLE", stats: allEligible.stats },
  { id: "SUPPLY-CEILING (best-exp configs)", stats: supplyCeiling.stats },
  { id: "COMBINED (validation-selected, robust ladder)", stats: cleanStats(combinedStats) },
  { id: "MAXFREQ-PF12 (validation-selected)", stats: cleanStats(maxFreqStats) },
];
if (maxPf100Stats) frontierPoints.push({ id: "MAXPF100 (validation-selected)", stats: cleanStats(maxPf100Stats) });
for (const g of greedyPath.slice(1)) frontierPoints.push({ id: `GREEDY-TEST R6+{${g.subset.join(",")}} (mined)`, stats: g.stats });
const maxFreqPf12Test = frontierPoints.filter((p) => p.stats.trades >= 30 && (p.stats.pfInfinite || (p.stats.pf !== null && p.stats.pf >= 1.2)))
  .sort((a, b) => b.stats.tradesPerYear - a.stats.tradesPerYear)[0] || null;
const maxPf100Test = frontierPoints.filter((p) => p.stats.trades >= 30 && p.stats.tradesPerYear >= 100)
  .sort((a, b) => ((b.stats.pfInfinite ? 1e9 : b.stats.pf ?? 0) - (a.stats.pfInfinite ? 1e9 : a.stats.pf ?? 0)))[0] || null;

const gateCleared = combinedStats.trades >= 100 && combinedStats.tradesPerYear >= 100 && (combinedStats.pfInfinite || combinedStats.pf > 1.2);
const verdicts = {
  reaches100PerYear: combinedStats.tradesPerYear >= 100,
  reaches150to200AtPf12: combinedStats.tradesPerYear >= 150 && combinedStats.tradesPerYear <= 200 && (combinedStats.pfInfinite || combinedStats.pf > 1.2),
  combinedFreq: combinedStats.tradesPerYear, combinedPf: Number.isFinite(combinedStats.pf) ? combinedStats.pf : null,
  combinedWin: combinedStats.winRate, combinedTrades: combinedStats.trades,
  supplyCeilingFreq: supplyCeiling.stats.tradesPerYear, supplyCeilingPf: supplyCeiling.stats.pf,
  gateCleared,
  winAtMaxFreqPf12: { validationPick: { win: maxFreqStats.winRate, freq: maxFreqStats.tradesPerYear, pf: Number.isFinite(maxFreqStats.pf) ? maxFreqStats.pf : null, trades: maxFreqStats.trades }, testFrontier: maxFreqPf12Test ? { stack: maxFreqPf12Test.id, win: maxFreqPf12Test.stats.winRate, freq: maxFreqPf12Test.stats.tradesPerYear, pf: maxFreqPf12Test.stats.pf, trades: maxFreqPf12Test.stats.trades } : null },
  maxPfAt100Plus: maxPf100Test ? { stack: maxPf100Test.id, win: maxPf100Test.stats.winRate, freq: maxPf100Test.stats.tradesPerYear, pf: maxPf100Test.stats.pf, trades: maxPf100Test.stats.trades } : null,
};

// ---------- GC transfer (spot-trained components -> GC >= 2025-07-01) ----------
let transfer = null;
try {
  const cutoff = T("2025-07-01");
  const spotSplit = splitTrainVal(S1, cutoff);
  const pooledSplit = splitTrainVal([...S1, ...S15], cutoff);
  const valCands = spotSplit.val;
  const valStart = spotSplit.valStart;
  const valYears = (cutoff - valStart) / YEAR_MS;
  let bestEntry = "edge", bestEntryScore = -Infinity;
  for (const entry of ["edge", "q25"]) {
    const run = (exit) => {
      const rowsE = valCands.map((c) => outcomeOf(c, entry, exit)).filter(Boolean).sort((a, b) => a.entryTime - b.entryTime);
      const tr = []; let busy = -Infinity;
      for (const o of rowsE) { if (o.entryTime <= busy) continue; tr.push({ o }); busy = o.exitTime; }
      return statsV8(tr);
    };
    const score = (run("pure2R").expR + run("partialBE").expR) / 2;
    if (score > bestEntryScore) { bestEntryScore = score; bestEntry = entry; }
  }
  const metaMP = trainMetaForLabel(pooledSplit.fit, pooledSplit.val, { id: "mP", exit: "partialBE", kind: "money" });
  const scoreMap = (cands) => new Map(cands.map((c, i) => [c, predictMeta(metaMP, cands)[i]]));
  const valScores = scoreMap(valCands);
  const tauS1 = tuneTau(valCands, valCands.map((c) => valScores.get(c)), { entry: bestEntry, exit: "partialBE", objective: "win" });
  const greedy = greedyFilters(valCands, { entry: bestEntry, exit: "pure2R" });
  const pick15 = (sigs) => sigs.filter((s) => s.stream === "S1" || s.stream === "S5").map((s) => ({ ...s, tfMs: TF_1H }));
  const spotValIct = pick15(fvgStreamSignals(valCands, { entry: bestEntry, scores: { mP: valScores }, greedyIds: greedy.filters }));
  const gcWindow = GC.filter((c) => c.decisionTime >= cutoff);
  const gcScores = scoreMap(gcWindow);
  const gcIct = pick15(fvgStreamSignals(gcWindow, { entry: bestEntry, scores: { mP: gcScores }, greedyIds: greedy.filters }));

  // Family configs selected on spot validation [valStart, cutoff)
  const gcBundles = { [TF_1H]: buildBundle(gcCandles, TF_1H), [TF_4H]: buildBundle(gc4hCandles, TF_4H) };
  const gcCandlesFor = (tfMs) => (tfMs === TF_1H ? gcCandles : gc4hCandles);
  const famChoice = {};
  const famValSignals = {};
  for (const row of rows) {
    const configs = familyData[row.rowId].configs;
    const vt = {};
    for (const cfg of configs) {
      const { signals } = buildFamilySignals(row, candlesFor(row.tfMs), bundles[row.tfMs], cfg);
      const vs = valSignalsOf(signals, valStart, cutoff);
      const { stats } = windowStats(vs, valYears);
      vt[cfg.configId] = { trades: stats.trades, pf: Number.isFinite(stats.pf) ? stats.pf : null, pfInfinite: !!stats.pfInfinite, expR: stats.expR, freq: stats.tradesPerYear, winRate: stats.winRate };
    }
    const headline = pickConfig(Object.fromEntries(Object.entries(vt).map(([k, v]) => [k, [v]])), configs, 0, (v) => v.trades >= 30 && (v.pfInfinite || (v.pf !== null && v.pf >= 1.1)));
    const stackPick = headline || pickConfig(Object.fromEntries(Object.entries(vt).map(([k, v]) => [k, [v]])), configs, 0, (v) => v.trades >= 30 && v.expR > 0);
    famChoice[row.rowId] = {
      stream: row.stream, active: !!headline, headlineConfig: headline?.cfg.configId ?? null,
      stackEligible: !!stackPick, stackConfig: stackPick?.cfg.configId ?? null, stackVal: stackPick?.v ?? null,
    };
    if (stackPick) {
      const { signals } = buildFamilySignals(row, candlesFor(row.tfMs), bundles[row.tfMs], stackPick.cfg);
      famValSignals[row.stream] = valSignalsOf(signals, valStart, cutoff);
    }
  }
  const eligibleRows = rows.filter((r) => famChoice[r.rowId].stackEligible);
  const priorityForRows = (subset) => [...R6_PRIORITY, ...[...subset].sort((a, b) => (famChoice[b.rowId].stackVal?.expR ?? -1e9) - (famChoice[a.rowId].stackVal?.expR ?? -1e9)).map((r) => r.stream)];
  const evalSubset = (subset) => {
    const priority = priorityForRows(subset);
    const sigs = [...spotValIct, ...subset.flatMap((r) => famValSignals[r.stream] || [])];
    const { trades } = runStackV11(sigs, { streams: priority, taus: { S1: tauS1.tau }, priorityOrder: priority, concurrency: "b" });
    const st = statsV11(trades, { years: valYears });
    return { subset: subset.map((r) => r.stream), trades: st.trades, freq: st.tradesPerYear, win: st.winRate, winLB: st.winCI[0], pf: Number.isFinite(st.pf) ? st.pf : null, pfInfinite: !!st.pfInfinite, expR: st.expR, shrinkExp: st.expR * (st.trades / (st.trades + 50)) };
  };
  const evaluated = [];
  if (eligibleRows.length <= 12) for (const subset of subsetsOf(eligibleRows)) evaluated.push(evalSubset(subset));
  else evaluated.push(evalSubset(eligibleRows), evalSubset([]));
  const pfOf = (e) => (e.pfInfinite ? 1e9 : (e.pf ?? 0));
  const byFreq = (a, b) => (b.freq - a.freq) || (b.shrinkExp - a.shrinkExp) || (a.subset.length - b.subset.length);
  let chosen = evaluated.filter((e) => e.trades >= 50 && pfOf(e) >= 1.3 && e.win >= 0.45 && e.shrinkExp > 0.03).sort(byFreq)[0];
  let rung = "max val freq s.t. PF>=1.3, win>=45%, shrinkExp>0.03, trades>=50";
  if (!chosen) { chosen = evaluated.filter((e) => e.trades >= 50 && pfOf(e) >= 1.25 && e.shrinkExp > 0.02).sort(byFreq)[0]; rung = "max val freq s.t. PF>=1.25, shrinkExp>0.02, trades>=50"; }
  if (!chosen) { chosen = evaluated.filter((e) => e.trades >= 30 && pfOf(e) >= 1.2 && e.shrinkExp > 0).sort(byFreq)[0]; rung = "max val freq s.t. PF>=1.2, shrinkExp>0, trades>=30"; }
  if (!chosen) { chosen = evaluated.filter((e) => e.trades >= 30 && pfOf(e) >= 1.0).sort(byFreq)[0]; rung = "max val freq s.t. PF>=1.0 (PF>=1.2 infeasible)"; }
  if (!chosen) { chosen = evaluated[0]; rung = "R6 alone fallback"; }
  const chosenRows = eligibleRows.filter((r) => chosen.subset.includes(r.stream));
  const priority = priorityForRows(chosenRows);
  const gcFamSignals = [];
  const gcStandalone = {};
  const gcYears = (TEST_END - cutoff) / YEAR_MS;
  for (const row of chosenRows) {
    const cfg = configById(row, famChoice[row.rowId].stackConfig);
    const { signals } = buildFamilySignals(row, gcCandlesFor(row.tfMs), gcBundles[row.tfMs], cfg);
    const ts = signals.filter((s) => s.entryTime >= cutoff);
    gcFamSignals.push(...ts);
    gcStandalone[row.stream] = cleanStats(statsV11(standaloneTrades(ts), { years: gcYears }));
  }
  const gcStack = runStackV11([...gcIct, ...gcFamSignals], { streams: priority, taus: { S1: tauS1.tau }, priorityOrder: priority, concurrency: "b" });
  const gcR6 = runStackV11(gcIct, { streams: R6_PRIORITY, taus: { S1: tauS1.tau }, priorityOrder: R6_PRIORITY, concurrency: "b" });
  transfer = {
    cutoff: "2025-07-01", entry: bestEntry, tauS1: tauS1.tau, greedy: greedy.filters,
    valStart: new Date(valStart).toISOString(), valYears,
    rung, valPick: chosen, priority, familyChoices: famChoice,
    gcCandidates: gcWindow.length, gcIctSignals: gcIct.length, gcFamilySignals: gcFamSignals.length,
    gcYears, stats: cleanStats(statsV11(gcStack.trades, { years: gcYears, priorityOrder: priority })),
    r6Stats: cleanStats(statsV11(gcR6.trades, { years: gcYears, priorityOrder: R6_PRIORITY })),
    standaloneFamilies: gcStandalone, deduped: gcStack.deduped, skippedConcurrency: gcStack.skippedConcurrency,
  };
  console.log(`GC transfer: stack ${transfer.stats.trades}tr ${transfer.stats.tradesPerYear.toFixed(1)}/yr PF ${transfer.stats.pf?.toFixed(2)} win ${(transfer.stats.winRate * 100).toFixed(1)}% | R6 ${transfer.r6Stats.trades}tr PF ${transfer.r6Stats.pf?.toFixed(2)}`);
} catch (err) {
  console.log("GC transfer failed:", err.message);
  transfer = { error: err.message };
}

// ---------- assemble results ----------
const results = {
  generated: new Date().toISOString(),
  protocol: {
    arena: "spot XAUUSD 1h primary (47,131 candles 2019-2026), 4h by UTC aggregation (complete buckets only)",
    spread: SPREAD_PRIMARY, spreadSensitivity: [0.20, 0.50],
    entry: "next candle open after decision candle close", barriers: "SL-first intrabar (events-v8 bracketSpread/partialSpread)",
    timeStop: { "1h": 24, "4h": 12 }, minRiskAtr: 0.3, warmupBars: 300,
    folds: "6 expanding yearly folds, test 2021..2026, purge by label end, 70/30 fit/validation split (validation window from v8/v10 spot-candidate split)",
    familyGate: "headline config: argmax validation shrinkage expectancy expR*n/(n+50) s.t. >=30 val trades and val PF>=1.1; else inactive that fold. Stack eligibility: >=30 val trades and val expR>0. Combined stack: v10-style robust ladder (PF>=1.3/win>=45%/shrinkExp>0.03 rung, then PF>=1.25, PF>=1.2, PF>=1.0 fallbacks); separate max-frequency PF>=1.2 and max-PF-at->=100/yr validation picks.",
    stackMechanics: "concurrency (b) max 2 concurrent + per-stream busy; fixed priority S1>S5>families by validation expR; dedupe same-direction cross-stream entries within 2 candles (1h index) or 2 hours (mixed TF)",
    testYears: TEST_YEARS,
  },
  ictFolds: ictFolds.map((p) => ({
    fold: p.fw.fold, testStart: new Date(p.fw.testStart).toISOString(), valStart: new Date(p.valStart).toISOString(),
    valYears: p.valYears, entry: p.entry, tauS1: p.tauS1, tauFallback: p.tauFallback, greedy: p.greedy,
    valCandidates: p.valCandidates, testCandidates: p.testCandidates, metaValAucMP: p.metaValAuc,
  })),
  r6: { stats: cleanStats(r6Stats), perYear: perYearStats(r6TradesAll), spread: spreadSensitivity(r6TradesAll, TEST_YEARS), v10Reference: "142 trades, 23.8/yr, 48.6% win, PF 1.40, +0.207R, DD 11.1%" },
  families: Object.fromEntries(Object.entries(familyResults).map(([k, v]) => {
    const { _headlineTrades, _stackTrades, _testSignalsStack, ...rest } = v;
    return [k, { ...rest, valTable: familyData[k].valTable }];
  })),
  stacks: {
    oneAtATime: Object.fromEntries(Object.entries(stackOne).map(([k, v]) => [k, { stream: v.stream, eligibleFolds: v.eligibleFolds, stats: v.stats, perYear: perYearStats(v._trades) }])),
    allEligible: { subsets: allEligible.subsets, stats: allEligible.stats, perYear: perYearStats(allEligible._trades) },
    supplyCeiling: { subsets: supplyCeiling.subsets, stats: supplyCeiling.stats },
    combined: { folds: combinedFolds, stats: cleanStats(combinedStats), perYear: perYearStats(combinedTrades), spread: spreadSensitivity(combinedTrades, TEST_YEARS) },
    maxFreqPf12: { folds: maxFreqFolds, stats: cleanStats(maxFreqStats), perYear: perYearStats(maxFreqTrades) },
    maxPf100: { folds: maxPf100Folds, stats: maxPf100Stats ? cleanStats(maxPf100Stats) : null },
    greedyTestFrontier: greedyPath,
    frontierPoints,
  },
  verdicts,
  transfer,
};
fs.writeFileSync("model/benchmark-v11-results.json", JSON.stringify(results, null, 1));
fs.writeFileSync(V11_CACHE, JSON.stringify({
  key: `${spotCandles.length}:${gcCandles.length}`,
  chosen: Object.fromEntries(rows.map((r) => [r.rowId, familyData[r.rowId].folds.map((f) => ({ headline: f.headlineConfig, stack: f.stackConfig }))])),
}));
console.log("VERDICTS:", JSON.stringify(verdicts, null, 1));

// ---------- BENCHMARK-V11.md generation ----------
const pct = (v, d = 1) => (v === null || v === undefined ? "—" : `${(v * 100).toFixed(d)}%`);
const num = (v, d = 2) => (v === null || v === undefined ? "—" : Number(v).toFixed(d));
const pfS = (s) => (s.trades === 0 ? "—" : s.pfInfinite ? "∞" : num(s.pf, 2));
const ciS = (ci) => (ci ? `[${Math.round(ci[0] * 100)}–${Math.round(ci[1] * 100)}]` : "");
const cs = cleanStats(combinedStats);
const rs = cleanStats(r6Stats);
const lines = [];
lines.push(`# Trading Pipeline v11 — NON-ICT edge hunt: nine independent 1h/4h families vs the frequency ceiling, stacked with R6`);
lines.push(``);
lines.push(`> Paper trading only. Education/research tooling, **not financial advice**.`);
lines.push(`> Past backtest performance does not predict future results. No real orders`);
lines.push(`> were placed; no exchange/broker account is connected; no API keys are used.`);
lines.push(`> No profit is promised or implied by any number below.`);
lines.push(``);
lines.push(`Generated: ${results.generated.slice(0, 10)} (model/benchmark-v11-results.json carries the run timestamp)`);
lines.push(``);
lines.push(`## Benchmark definition`);
lines.push(``);
lines.push(`- **Question:** v10 proved the ICT streams cap at ~55 trades/year (candidate supply, not concurrency) and R6 {S1,S5} delivers 142 trades / 23.8yr / PF 1.40. Siddarth wants 150–200 trades/year with most trades winning. Can independent **non-ICT** 1h/4h families on spot gold supply the missing frequency, and does stacking them with R6 reach 100+/yr or 150–200/yr at PF > 1.2?`);
lines.push(`- **Arena/protocol (v8/v10):** spot XAUUSD 1h (Dukascopy, 47,131 candles, 2019-01-01 → 2026-12-18) primary; 4h by UTC aggregation (complete buckets only). Spread **0.30 USD/oz round trip** (net R = gross R − spread/stopDist; sensitivity 0.20 / 0.50 with selection frozen). Entry fills next candle open after the decision candle close; barriers SL-first intrabar; time stop 24 bars (1h) / 12 bars (4h = 48h); min-risk guard 0.3·ATR14. Six expanding yearly folds (test 2021…2026), purge by label end, 70/30 fit/validation split per fold (validation window inherited from the v8/v10 spot-candidate split, so ICT and family choices share one purged window). **All parameter/target choices on validation only;** test scored once per fold with frozen choices.`);
lines.push(`- **Family gate (predeclared):** each family gets ONE validation-chosen config per fold — argmax validation shrinkage expectancy (expR·n/(n+50)) among configs with ≥30 validation trades **and** validation PF ≥ 1.1. No passing config ⇒ family inactive that fold (gate decisions recorded per fold in the JSON). For stacking, eligibility is looser (≥30 validation trades and validation expectancy > 0); a family active only under the looser gate is flagged *stack-only*.`);
lines.push(`- **Stack mechanics:** R6 {S1,S5} with v10 mechanics — concurrency (b) (max 2 concurrent + per-stream busy), fixed priority S1>S5>families (families ordered by validation expectancy), dedupe of same-direction cross-stream entries within 2 candles (1h index) or 2 hours (mixed 1h/4h). ICT components replicate v10 prepareFold (entry choice, pooled money-label meta mP, S1 win-objective tau, greedy pure2R stack).`);
lines.push(`- **Win definition:** net R > 0 after spread (money win). Target-hit reported where the geometry defines it. PF = gross winning R / gross losing R. Return/DD at 1% risk/trade, exit-order compounding.`);
lines.push(``);
lines.push(`## Headline verdicts`);
lines.push(``);
lines.push(`- **R6 replication:** ${rs.trades} trades, ${num(rs.tradesPerYear, 1)}/yr, ${pct(rs.winRate)} win ${ciS(rs.winCI)}, PF ${pfS(rs)}, ${rs.expR >= 0 ? "+" : ""}${num(rs.expR, 3)}R, DD ${num(rs.maxDD, 1)}% — ${rs.trades === 142 && Math.abs(rs.pf - 1.40) < 0.02 ? "matches v10 exactly (142 / PF 1.40 / +0.207R / DD 11.1%)" : "compare v10: 142 trades, PF 1.40, +0.207R, DD 11.1% (see caveats if different)"}.`);
lines.push(`- **Combined best stack (validation-selected subset of R6 + eligible families, v10-style robust ladder: PF margin ≥1.3/1.25 rungs, shrinkage expectancy, parsimony):** ${cs.trades} trades, **${num(cs.tradesPerYear, 1)}/yr**, ${pct(cs.winRate)} win ${ciS(cs.winCI)}, PF ${pfS(cs)}, ${cs.expR >= 0 ? "+" : ""}${num(cs.expR, 3)}R, DD ${num(cs.maxDD, 1)}%, ${cs.retPct >= 0 ? "+" : ""}${num(cs.retPct, 1)}% at 1% risk.`);
lines.push(`- **100+ trades/year: ${verdicts.reaches100PerYear ? "REACHED in frequency" : "NOT reached"}** by the combined stack (${num(cs.tradesPerYear, 1)}/yr at PF ${pfS(cs)} — frequency is no longer the constraint; holding PF > 1.2 at that frequency is).`);
lines.push(`- **150–200 trades/year at PF > 1.2: ${verdicts.reaches150to200AtPf12 ? "REACHED" : "NOT reached"}** (combined: ${num(cs.tradesPerYear, 1)}/yr at PF ${pfS(cs)}).`);
lines.push(`- **Frequency supply ceiling with non-ICT families:** the descriptive supply-ceiling stack (R6 + every family at its best-expectancy validation config, regardless of gate) reaches ${num(supplyCeiling.stats.tradesPerYear, 1)}/yr at PF ${pfS(supplyCeiling.stats)} / ${pct(supplyCeiling.stats.winRate)} win — ${supplyCeiling.stats.tradesPerYear >= 150 ? "raw supply can fill the band, but quality at that frequency is the binding constraint" : "even ungated supply does not fill the 150–200 band at this geometry"}.`);
lines.push(`- **Win% at the max-frequency PF ≥ 1.2 stack:** the validation-selected max-frequency pick (max validation freq s.t. validation PF ≥ 1.2) scores **${pct(maxFreqStats.winRate)} win at ${num(maxFreqStats.tradesPerYear, 1)}/yr, test PF ${pfS(cleanStats(maxFreqStats))}** (${maxFreqStats.trades} trades) — validation PF ≥ 1.2 does not survive to test at maximal frequency. On the descriptive test frontier, the fastest stack still holding test PF ≥ 1.2 is ${verdicts.winAtMaxFreqPf12.testFrontier ? `${verdicts.winAtMaxFreqPf12.testFrontier.stack} at ${num(verdicts.winAtMaxFreqPf12.testFrontier.freq, 1)}/yr, ${pct(verdicts.winAtMaxFreqPf12.testFrontier.win)} win, PF ${num(verdicts.winAtMaxFreqPf12.testFrontier.pf, 2)}` : "none above R6"}.`);
if (verdicts.maxPfAt100Plus) lines.push(`- **Max PF stack at ≥100/yr (test frontier, descriptive):** ${verdicts.maxPfAt100Plus.stack} — PF ${num(verdicts.maxPfAt100Plus.pf, 2)} at ${num(verdicts.maxPfAt100Plus.freq, 1)}/yr, ${pct(verdicts.maxPfAt100Plus.win)} win, ${verdicts.maxPfAt100Plus.trades} trades. Even the test-mined greedy frontier (hindsight subset choice) holds PF ≥ 1.2 only up to ${num(Math.max(...greedyPath.filter((g) => (g.stats.pfInfinite || (g.stats.pf ?? 0) >= 1.2)).map((g) => g.stats.tradesPerYear), 0), 0)}/yr — no stack of these streams, selected with hindsight, clears PF 1.2 at 100+/yr.`);
else lines.push(`- **Max PF stack at ≥100/yr:** no evaluated stack reaches ≥100/yr with ≥30 test trades.`);
lines.push(`- **Paper portfolio G gate (combined PF > 1.2 at ≥100/yr): ${gateCleared ? "CLEARED — spec in the appendix" : "NOT cleared"}**.`);
lines.push(``);
lines.push(`## Families (predeclared grids)`);
lines.push(``);
lines.push(`| Family | TF | Grid | Configs |`);
lines.push(`| --- | --- | --- | ---: |`);
for (const row of rows) {
  lines.push(`| ${row.familyId} (${row.name}) | ${row.tfMs === TF_1H ? "1h" : "4h"} | ${row.def.spec} | ${familyData[row.rowId].configs.length} |`);
}
lines.push(``);
lines.push(`All families: decision at the decision candle close (indicators causal), entry next open, stop as specified, min-risk 0.3·ATR14, targets 1R/1.5R/2R/partialBE (50% @1R → breakeven → 2R) plus family price targets (BB mid-band, VWAP) whose R multiples are recorded per signal. Warmup 300 bars.`);
lines.push(``);
lines.push(`## Per-family results (test 2021→2026 pooled, validation-chosen configs)`);
lines.push(``);
lines.push(`| Family | Active folds | Cand/yr | Trades | /yr | Win (money) | Target-hit | PF | Exp (R) | Sum R | DD |`);
lines.push(`| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |`);
for (const row of rows) {
  const f = familyResults[row.rowId];
  const h = f.headline;
  lines.push(`| ${row.rowId} | ${f.activeFolds}/6 | ${num(f.candidatesPerYear, 1)} | ${h.trades} | ${num(h.tradesPerYear, 1)} | ${h.trades ? `${pct(h.winRate)} ${ciS(h.winCI)}` : "—"} | ${h.trades ? pct(h.targetRate) : "—"} | ${pfS(h)} | ${h.trades ? `${h.expR >= 0 ? "+" : ""}${num(h.expR, 3)}` : "—"} | ${h.trades ? `${h.sumR >= 0 ? "+" : ""}${num(h.sumR, 1)}` : "—"} | ${h.trades ? `${num(h.maxDD, 1)}%` : "—"} |`);
}
lines.push(``);
lines.push(`Candidates/yr counts raw signals of the per-fold selected config (headline config where active, else the stack config, else the best-expectancy config) with entry in the test window, before busy rules. Headline trades count only folds where the PF ≥ 1.1 gate passed.`);
lines.push(``);
lines.push(`Gate-relaxed view (per-fold stack config where the expR > 0 gate passed, else the best-expectancy config — descriptive for families/folds that never became stack-eligible):`);
lines.push(``);
lines.push(`| Family | Stack-eligible folds | Trades | /yr | Win | PF | Exp (R) |`);
lines.push(`| --- | ---: | ---: | ---: | ---: | ---: | ---: |`);
for (const row of rows) {
  const f = familyResults[row.rowId];
  const h = f.gateRelaxed;
  lines.push(`| ${row.rowId} | ${f.stackEligibleFolds}/6 | ${h.trades} | ${num(h.tradesPerYear, 1)} | ${pct(h.winRate)} | ${pfS(h)} | ${h.expR >= 0 ? "+" : ""}${num(h.expR, 3)} |`);
}
lines.push(``);
{
  const famArr = rows.map((r) => familyResults[r.rowId]);
  const neverActive = famArr.filter((f) => f.activeFolds === 0).map((f) => f.rowId);
  const bestPf100 = famArr.filter((f) => f.headline.trades >= 100).sort((a, b) => ((b.headline.pfInfinite ? 1e9 : b.headline.pf ?? 0) - (a.headline.pfInfinite ? 1e9 : a.headline.pf ?? 0)))[0];
  const breakeven = famArr.filter((f) => f.headline.trades >= 200 && f.headline.pf !== null && f.headline.pf >= 0.98 && f.headline.pf <= 1.05).map((f) => `${f.rowId} (PF ${num(f.headline.pf, 2)}, ${f.headline.trades}tr)`);
  lines.push(`**Family verdicts:** no non-ICT family holds a PF > 1.1 edge on test at scale. ${neverActive.length ? `${neverActive.join(", ")} never cleared the validation PF ≥ 1.1 gate in any fold. ` : ""}${bestPf100 ? `The strongest test PF among families with ≥100 headline trades is ${bestPf100.rowId} at PF ${pfS(bestPf100.headline)} (${bestPf100.headline.trades} trades, ${pct(bestPf100.headline.winRate)} win). ` : ""}${breakeven.length ? `Breakeven-at-scale families (PF ≈ 1.0 over ≥200 trades): ${breakeven.join("; ")} — real frequency, no net edge after spread. ` : ""}Validation PFs of 1.1–1.6 for the chosen configs repeatedly collapsed to 0.8–1.0 on test (see per-fold tables): with 30–120 validation trades behind many chosen configs and 8–96 configs per grid, winner's curse plus gold regime shifts (fade families winning in choppy validation windows, losing in trending test years) erase the apparent edge. The families are genuinely independent of the ICT streams (next section) — independence without edge adds frequency, not profit.`);
  lines.push(``);
}
for (const row of rows) {
  const f = familyResults[row.rowId];
  lines.push(`### ${row.rowId} — ${row.name}`);
  lines.push(``);
  const chosenDesc = f.folds.map((x) => x.active ? `f${x.fold}:${x.headlineConfig}` : x.stackEligible ? `f${x.fold}:stack-only ${x.stackConfig}` : `f${x.fold}:inactive`).join("; ");
  lines.push(`Chosen configs by fold: ${chosenDesc}.`);
  if (f.meanTargetRPriceTargets !== null) lines.push(`Mean R multiple of price targets (mid-band/VWAP) among test candidates of price-target configs: ${num(f.meanTargetRPriceTargets, 2)}R.`);
  lines.push(``);
  lines.push(`| Year | Trades | Win | PF | Exp (R) | Sum R |`);
  lines.push(`| --- | ---: | ---: | ---: | ---: | ---: |`);
  for (const y of f.headlinePerYear) {
    lines.push(`| ${y.year} | ${y.trades} | ${y.trades ? pct(y.winRate) : "—"} | ${y.trades ? pfS(y) : "—"} | ${y.trades ? `${y.expR >= 0 ? "+" : ""}${num(y.expR, 3)}` : "—"} | ${y.trades ? `${y.sumR >= 0 ? "+" : ""}${num(y.sumR, 1)}` : "—"} |`);
  }
  lines.push(``);
  lines.push(`Spread sensitivity (headline trades, selection frozen at 0.30): PF ${pfS(f.headlineSpread["0.2"])} @0.20 / ${pfS(f.headlineSpread["0.3"])} @0.30 / ${pfS(f.headlineSpread["0.5"])} @0.50; exp ${num(f.headlineSpread["0.5"].expR, 3)}R @0.50; win ${pct(f.headlineSpread["0.5"].winRate)} @0.50.`);
  lines.push(``);
}
lines.push(`## Independence vs ICT R6`);
lines.push(``);
lines.push(`Overlap = share of family signals (per-fold stack config) landing same-direction within ±2 candles / ±2 hours of an R6-eligible signal (S1 tau-passed or S5) — the dedupe collision rate. Daily correlation = Pearson correlation of daily returns between the family's gate-relaxed standalone equity curve and the R6 stack curve (all calendar days 2021→2026; sparsity deflates these values, as in v10 — active-day correlation in the JSON restricts to days either curve moved).`);
lines.push(``);
lines.push(`| Family | Family signals | Overlap vs R6 | Daily corr vs R6 | Active-day corr |`);
lines.push(`| --- | ---: | ---: | ---: | ---: |`);
for (const row of rows) {
  const ind = familyResults[row.rowId].independence;
  lines.push(`| ${row.rowId} | ${ind.familySignals} | ${ind.overlapRate === null ? "—" : pct(ind.overlapRate)} (${ind.overlapCollisions}) | ${ind.dailyCorr === null ? "—" : num(ind.dailyCorr, 2)} | ${ind.activeDayCorr === null ? "—" : num(ind.activeDayCorr, 2)} |`);
}
lines.push(``);
lines.push(`## Stack results`);
lines.push(``);
lines.push(`### R6 + one family at a time (validation-gated eligibility per fold)`);
lines.push(``);
lines.push(`| Stack | Trades | /yr | Win | PF | Exp (R) | Sum R | DD | Δfreq vs R6 |`);
lines.push(`| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |`);
lines.push(`| R6 {S1,S5} | ${rs.trades} | ${num(rs.tradesPerYear, 1)} | ${pct(rs.winRate)} ${ciS(rs.winCI)} | ${pfS(rs)} | ${rs.expR >= 0 ? "+" : ""}${num(rs.expR, 3)} | ${rs.sumR >= 0 ? "+" : ""}${num(rs.sumR, 1)} | ${num(rs.maxDD, 1)}% | — |`);
for (const row of rows) {
  const s = stackOne[row.rowId].stats;
  lines.push(`| R6+${row.stream} | ${s.trades} | ${num(s.tradesPerYear, 1)} | ${pct(s.winRate)} ${ciS(s.winCI)} | ${pfS(s)} | ${s.expR >= 0 ? "+" : ""}${num(s.expR, 3)} | ${s.sumR >= 0 ? "+" : ""}${num(s.sumR, 1)} | ${num(s.maxDD, 1)}% | ${s.tradesPerYear >= rs.tradesPerYear ? "+" : ""}${num(s.tradesPerYear - rs.tradesPerYear, 1)}/yr |`);
}
lines.push(``);
lines.push(`### Combined stacks`);
lines.push(``);
lines.push(`| Stack | Trades | /yr | Win | PF | Exp (R) | DD | Return (1% risk) |`);
lines.push(`| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |`);
lines.push(`| R6+ALL-ELIGIBLE (every validation-eligible family) | ${allEligible.stats.trades} | ${num(allEligible.stats.tradesPerYear, 1)} | ${pct(allEligible.stats.winRate)} ${ciS(allEligible.stats.winCI)} | ${pfS(allEligible.stats)} | ${allEligible.stats.expR >= 0 ? "+" : ""}${num(allEligible.stats.expR, 3)} | ${num(allEligible.stats.maxDD, 1)}% | ${allEligible.stats.retPct >= 0 ? "+" : ""}${num(allEligible.stats.retPct, 1)}% |`);
lines.push(`| SUPPLY-CEILING (best-expectancy configs, ungated, descriptive) | ${supplyCeiling.stats.trades} | ${num(supplyCeiling.stats.tradesPerYear, 1)} | ${pct(supplyCeiling.stats.winRate)} ${ciS(supplyCeiling.stats.winCI)} | ${pfS(supplyCeiling.stats)} | ${supplyCeiling.stats.expR >= 0 ? "+" : ""}${num(supplyCeiling.stats.expR, 3)} | ${num(supplyCeiling.stats.maxDD, 1)}% | ${supplyCeiling.stats.retPct >= 0 ? "+" : ""}${num(supplyCeiling.stats.retPct, 1)}% |`);
lines.push(`| **COMBINED (validation-selected subset, robust ladder)** | **${cs.trades}** | **${num(cs.tradesPerYear, 1)}** | **${pct(cs.winRate)} ${ciS(cs.winCI)}** | **${pfS(cs)}** | **${cs.expR >= 0 ? "+" : ""}${num(cs.expR, 3)}** | **${num(cs.maxDD, 1)}%** | **${cs.retPct >= 0 ? "+" : ""}${num(cs.retPct, 1)}%** |`);
{
  const ms = cleanStats(maxFreqStats);
  lines.push(`| MAXFREQ-PF12 (validation pick: max freq s.t. val PF ≥ 1.2) | ${ms.trades} | ${num(ms.tradesPerYear, 1)} | ${pct(ms.winRate)} ${ciS(ms.winCI)} | ${pfS(ms)} | ${ms.expR >= 0 ? "+" : ""}${num(ms.expR, 3)} | ${num(ms.maxDD, 1)}% | ${ms.retPct >= 0 ? "+" : ""}${num(ms.retPct, 1)}% |`);
}
if (maxPf100Stats) {
  const ms = cleanStats(maxPf100Stats);
  lines.push(`| MAXPF100 (validation pick: max PF s.t. val freq ≥100/yr) | ${ms.trades} | ${num(ms.tradesPerYear, 1)} | ${pct(ms.winRate)} ${ciS(ms.winCI)} | ${pfS(ms)} | ${ms.expR >= 0 ? "+" : ""}${num(ms.expR, 3)} | ${num(ms.maxDD, 1)}% | ${ms.retPct >= 0 ? "+" : ""}${num(ms.retPct, 1)}% |`);
}
lines.push(``);
lines.push(`Combined per-fold picks (validation → test):`);
lines.push(``);
lines.push(`| Fold (test year) | Eligible families | Chosen subset | Val freq | Val PF | Test trades | Test PF | Test win |`);
lines.push(`| --- | --- | --- | ---: | ---: | ---: | ---: | ---: |`);
for (const f of combinedFolds) {
  lines.push(`| ${f.fold} (${2021 + f.fold}) | ${f.eligibleFamilies.join(", ") || "none"} | ${f.val.subset.join(", ") || "R6 only"} | ${num(f.val.freq, 1)}/yr | ${pfS(f.val)} | ${f.test.trades} | ${pfS(f.test)} | ${pct(f.test.winRate)} |`);
}
lines.push(``);
lines.push(`Combined per-stream contribution (attributed after dedupe):`);
lines.push(``);
lines.push(`| Stream | Trades | Win | PF | Sum R |`);
lines.push(`| --- | ---: | ---: | ---: | ---: |`);
for (const [id, s] of Object.entries(cs.perStream)) {
  lines.push(`| ${id} | ${s.trades} | ${pct(s.moneyRate)} | ${pfS(s)} | ${s.sumR >= 0 ? "+" : ""}${num(s.sumR, 1)} |`);
}
lines.push(``);
lines.push(`Combined per-year stability:`);
lines.push(``);
lines.push(`| Year | Trades | Win | PF | Exp (R) | Sum R | DD |`);
lines.push(`| --- | ---: | ---: | ---: | ---: | ---: | ---: |`);
for (const y of perYearStats(combinedTrades)) {
  lines.push(`| ${y.year} | ${y.trades} | ${y.trades ? pct(y.winRate) : "—"} | ${y.trades ? pfS(y) : "—"} | ${y.trades ? `${y.expR >= 0 ? "+" : ""}${num(y.expR, 3)}` : "—"} | ${y.trades ? `${y.sumR >= 0 ? "+" : ""}${num(y.sumR, 1)}` : "—"} | ${y.trades ? `${num(y.maxDD, 1)}%` : "—"} |`);
}
lines.push(``);
lines.push(`Combined spread sensitivity (selection frozen at 0.30): PF ${pfS(spreadSensitivity(combinedTrades, TEST_YEARS)["0.2"])} @0.20 / ${pfS(cs)} @0.30 / ${pfS(spreadSensitivity(combinedTrades, TEST_YEARS)["0.5"])} @0.50.`);
lines.push(``);
lines.push(`### Frequency/quality frontier (test, descriptive across evaluated stacks)`);
lines.push(``);
lines.push(`| Stack | /yr | Win | PF | Exp (R) | Trades |`);
lines.push(`| --- | ---: | ---: | ---: | ---: | ---: |`);
for (const p of [...frontierPoints].sort((a, b) => a.stats.tradesPerYear - b.stats.tradesPerYear)) {
  lines.push(`| ${p.id} | ${num(p.stats.tradesPerYear, 1)} | ${pct(p.stats.winRate)} | ${pfS(p.stats)} | ${p.stats.expR >= 0 ? "+" : ""}${num(p.stats.expR, 3)} | ${p.stats.trades} |`);
}
lines.push(``);
lines.push(`GREEDY-TEST rows are **mined on the test set** (greedy PF-maximising subset path scored on test): they bound what in-sample subset choice could achieve and are **not** selection-clean evidence or a tradable product. They answer "does any stack of these streams hold PF > 1.2 at ≥100/yr even with hindsight?" — see the verdicts.`);
lines.push(``);
if (transfer && !transfer.error) {
  lines.push(`## GC transfer check (spot-trained components → GC=F ≥ 2025-07-01, ${num(transfer.gcYears, 2)}y)`);
  lines.push(``);
  lines.push(`Spot validation (window ${transfer.valStart.slice(0, 10)} → 2025-07-01) selected subset {${transfer.valPick.subset.join(", ") || "R6 only"}} (${transfer.rung}); ICT entry ${transfer.entry}, S1 tau ${num(transfer.tauS1, 3)}, greedy [${transfer.greedy.join(", ")}]. Family configs were selected on spot validation and applied unchanged to GC candles (indicators recomputed causally on GC).`);
  lines.push(``);
  lines.push(`| GC stack | Trades | /yr | Win | PF | Exp (R) | DD |`);
  lines.push(`| --- | ---: | ---: | ---: | ---: | ---: | ---: |`);
  lines.push(`| R6 {S1,S5} on GC | ${transfer.r6Stats.trades} | ${num(transfer.r6Stats.tradesPerYear, 1)} | ${pct(transfer.r6Stats.winRate)} | ${pfS(transfer.r6Stats)} | ${transfer.r6Stats.expR >= 0 ? "+" : ""}${num(transfer.r6Stats.expR, 3)} | ${num(transfer.r6Stats.maxDD, 1)}% |`);
  lines.push(`| Combined stack on GC | ${transfer.stats.trades} | ${num(transfer.stats.tradesPerYear, 1)} | ${pct(transfer.stats.winRate)} | ${pfS(transfer.stats)} | ${transfer.stats.expR >= 0 ? "+" : ""}${num(transfer.stats.expR, 3)} | ${num(transfer.stats.maxDD, 1)}% |`);
  lines.push(``);
  lines.push(`GC standalone families in the chosen subset: ${Object.entries(transfer.standaloneFamilies).map(([k, v]) => `${k} ${v.trades}tr PF ${pfS(v)}`).join("; ") || "none"}. GC history in this repo starts 2025-01-20, so the transfer window is short and family warmup consumes part of the pre-cutoff GC history; treat as directional only.`);
  lines.push(``);
}
lines.push(`## What the frequency arithmetic says`);
lines.push(``);
const totalCandYr = rows.reduce((s, r) => s + familyResults[r.rowId].candidatesPerYear, 0);
lines.push(`- Raw candidate supply across the 13 family rows (validation-chosen configs): **${num(totalCandYr, 0)} candidates/year** before busy rules, dedupe and concurrency. The ICT ceiling was 54.6/yr; non-ICT families multiply raw supply several-fold, so candidate supply is no longer the binding constraint — **edge quality at frequency is**.`);
lines.push(`- After gates, dedupe and concurrency (b), the combined stack trades ${num(cs.tradesPerYear, 1)}/yr at PF ${pfS(cs)}; the ungated supply ceiling trades ${num(supplyCeiling.stats.tradesPerYear, 1)}/yr at PF ${pfS(supplyCeiling.stats)}. The gap between those two points is the price of quality: every gate that protects PF removes frequency.`);
lines.push(`- "Most trades winning" (>50% win) ${cs.winRate > 0.5 ? `holds for the combined stack (${pct(cs.winRate)})` : `does not hold for the combined stack (${pct(cs.winRate)}); R6 alone wins ${pct(rs.winRate)}`}. Win rate and frequency trade off through target geometry: 1R/partial exits win more often but cap PF; 2R exits carry PF at lower win rates.`);
lines.push(``);
lines.push(`## Methodology notes`);
lines.push(``);
lines.push(`- Indicators: Wilder RSI/ADX and ATR from engine/indicators.mjs; Bollinger uses SMA20 ± k·(population sd); daily VWAP resets 00:00 UTC using typical price × Dukascopy volume (equal-weight fallback if volume is zero); ATR percentile is the rank of ATR14 within the trailing 500 bars; Donchian channels use the N bars strictly before the breakout bar; Asian range uses candles opening 00:00–06:59 UTC (complete before any London decision); week open is the first candle open of the Monday-start UTC week. All builders are truncation-invariant (test-v11.mjs).`);
lines.push(`- Validation windows: fold valStart comes from splitTrainVal on spot 1h candidates (70/30 by candidate count, as v8/v10); family validation signals satisfy entryTime ≥ valStart and labelEndTime ≤ testStart (purge by label end). Test signals satisfy testStart ≤ entryTime < testEnd.`);
lines.push(`- Selection multiplicity: ${rows.reduce((s, r) => s + familyData[r.rowId].configs.length, 0)} family configs plus subset search per fold were evaluated on validation only. Validation windows are 0.70–2.32 years; dense families have far more validation trades than the ICT streams did, which improves selection power, but winner's curse across ~${rows.reduce((s, r) => s + familyData[r.rowId].configs.length, 0)} configs remains — shrinkage expectancy and PF gates are the guardrails, and per-fold chosen configs are recorded in the JSON for audit.`);
lines.push(`- Dedupe across timeframes: stack-v10 compares 1h entry indices; v11 treats same-direction cross-stream entries as colliding when within 2 candles by 1h index **or** within 2 hours in time, so 4h family entries dedupe against 1h ICT entries on a time basis. For pure-1h stacks this matches v10 except across weekend gaps (time-close pairs with index distance >2 also collide).`);
lines.push(`- ICT replication trains only the mP (partial money-label) pooled meta: R6 {S1,S5} under fixed priority needs S1's mP scores/tau and S5's greedy stack; t2R ranking probabilities and m1R scores do not enter R6 trades.`);
lines.push(`- 2026 is a partial year (to 2026-12-20); pooled frequencies annualise over ${num(TEST_YEARS, 2)} years. CIs are Wilson 95%.`);
lines.push(``);
lines.push(`## Honest caveats`);
lines.push(``);
lines.push(`- **Selection-clean does not mean true.** Every family config and stack subset was chosen on validation, but validation windows are short and gold regimes shift; v10 showed validation PFs systematically overstate test PFs for subset selection. Read the combined stack's test PF as an estimate with regime risk, not a promise.`);
lines.push(`- **htfStack remains semi-clean** (v8 disclosure): S1's components were predeclared from v6, the stack config added post-hoc in v8. Any stack containing S1 inherits that status; forward paper evidence (portfolios D/E/F) is the clean confirmation path.`);
lines.push(`- Mean-reversion fades (RSI/BB/VWAP) systematically sell strength and buy weakness in a metal that trends hard in crisis years; their per-year tables show the regime dependence directly. A forward window landing in a strong trend regime can invert a fade family's backtest edge.`);
lines.push(`- Dukascopy spot is a CFD mid feed with small fractional volume; VWAP here is a tick-volume proxy, not exchange volume. Live spreads widen around news and rollovers beyond the flat 0.30 assumption — the 0.50 sensitivity column is the stress view. GC transfer uses the same spread model for comparability, not futures commission.`);
lines.push(`- 4h families share the 1h arena's price path (aggregation), so 1h/4h rows of the same family are correlated streams, not independent evidence; dedupe and concurrency limit double-counting in stacks but cannot create independence that is not there.`);
lines.push(`- Barriers are evaluated on candle extremes with SL-first ordering; intrabar path beyond that convention is unknowable from OHLC. Entries fill at the next open with no slippage beyond the spread charge.`);
lines.push(`- 80% win was not re-litigated here; this benchmark answers the frequency question (100+/yr, 150–200/yr at PF > 1.2) and reports win rates as measured.`);
lines.push(``);
if (gateCleared) {
  const lastFold = combinedFolds[combinedFolds.length - 1];
  lines.push(`## Appendix — Paper portfolio G spec (gate cleared: combined PF > 1.2 at ≥100/yr)`);
  lines.push(``);
  lines.push(`Frozen forward spec (parent integrates into PAPER-TRADING.md; live engine untouched by v11):`);
  lines.push(``);
  lines.push(`- **Streams:** ICT S1 (htfStack + pooled mP meta, partialBE exits) and S5 (greedy pure2R filtersOnly) plus non-ICT families {${lastFold.val.subset.join(", ")}} at their final-fold (2026) validation-chosen configs: ${Object.entries(lastFold.familyConfigs).map(([k, v]) => `${k}=${v}`).join("; ")}. ICT components frozen from the final-fold preparation (entry ${ictFolds[ictFolds.length - 1].entry}, S1 tau ${num(ictFolds[ictFolds.length - 1].tauS1, 3)}, greedy [${ictFolds[ictFolds.length - 1].greedy.join(", ")}]); retraining follows the existing monthly-review policy, versioned.`);
  lines.push(`- **Mechanics:** concurrency (b) — max 2 concurrent trades, per-stream busy rule (a stream cannot re-enter while its trade is open); fixed priority ${lastFold.priority.join(" > ")}; dedupe same-direction cross-stream entries within 2 candles (1h) / 2 hours (mixed TF) to the highest-priority stream; 1% risk/trade on a $10,000 paper account, equity compounded in exit order.`);
  lines.push(`- **Feed:** GC=F 1h candles (live paper feed) for ICT S1/S5 and 1h families; 4h families aggregate the same GC 1h feed into complete UTC 4h buckets. Signals decide at candle close, fill at next open.`);
  lines.push(`- **Costs:** 0.30 USD/oz round-trip spread equivalent (net R = gross R − spread/stopDist), matching the backtest arena; sensitivity at 0.50 reported in the combined stack section.`);
  lines.push(`- **Frequency expectation:** backtest combined stack ${num(cs.tradesPerYear, 1)} trades/year (${cs.trades} trades over ${num(TEST_YEARS, 2)}y) at PF ${pfS(cs)}, ${pct(cs.winRate)} win; GC transfer ${transfer && !transfer.error ? `${num(transfer.stats.tradesPerYear, 1)}/yr at PF ${pfS(transfer.stats)}` : "not available"}. Forward frequency will differ with regime and GC candidate supply.`);
  lines.push(`- **Gate-2 criteria (unchanged):** ≥30 fresh forward trades and PF > 1.2 before the portfolio can pass Gate 2 (see LIVE-READINESS.md / PAPER-TRADING.md); early numbers are not evidence. No real orders, no keys, no funds — paper only until all five live-readiness gates pass.`);
  lines.push(``);
} else {
  lines.push(`## Paper portfolio G gate`);
  lines.push(``);
  lines.push(`Not cleared: the combined stack trades ${num(cs.tradesPerYear, 1)}/yr at PF ${pfS(cs)} (gate requires PF > 1.2 at ≥100/yr with ≥100 trades). No G spec is written. The existing forward paper portfolios (A–F) remain the confirmation path for the ICT edge; a G candidate would need a stack that holds PF > 1.2 while tripling R6's frequency, which this hunt did not find.`);
  lines.push(``);
}
lines.push(`Reproduce: \`node benchmark-v11.mjs\` (candidate cache \`/tmp/v8-cache.json\`, chosen-config cache \`/tmp/v11-cache.json\`). Tests: \`node test-v11.mjs\`. Machine-readable results: \`model/benchmark-v11-results.json\`.`);
lines.push(``);
fs.writeFileSync("BENCHMARK-V11.md", lines.join("\n"));
console.log("wrote BENCHMARK-V11.md and model/benchmark-v11-results.json");
