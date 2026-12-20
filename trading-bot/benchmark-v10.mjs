// v10 FREQUENCY-STACKED 1h portfolio: stack independent 1h signal
// streams (v4/v6/v8 recipes) into ONE account targeting Siddarth's
// 150-200 trades/year band with most trades winning. v9 proved no 15m
// scalping config clears PF>1.0; the edge lives at 1h, so frequency
// must come from stacking 1h families, not from a lower timeframe.
//
// Protocol (mirrors v8): spot XAUUSD 1h primary arena (Dukascopy
// 2019-2026), spread 0.30 USD/oz (sensitivity 0.20/0.50), 6 expanding
// yearly folds (test 2021..2026), purge by label end, 70/30
// fit/validation split. Per fold, ALL choices on validation only:
// entry variant, meta taus (win + expectancy objectives), greedy
// pure2R filter stack, and the stack itself (stream subset x
// concurrency variant x priority mode x per-stream tau variant),
// selected to land in the frequency band while maximising win rate
// subject to PF>=1.2 (then PF>=1.0). Test folds scored once.
//
// Paper trading only. Not financial advice.

import fs from "node:fs";
import {
  buildSpotCandidates, outcomeOf, statsV8, SPREAD_PRIMARY, SPREAD_SENS,
} from "./engine/events-v8.mjs";
import {
  STREAM_RANK, STREAM_INFO, META_STREAMS, LABEL_DEFS_V10,
  splitTrainVal, trainMetaForLabel, predictMeta, tuneTau, greedyFilters,
  fvgStreamSignals, aChainSignals, obRetestSignals,
  runStack, statsStack, streamEquityCurves, curveCorrelations,
} from "./engine/stack-v10.mjs";
import { aucScore } from "./engine/meta-v6.mjs";

const T = (s) => Date.parse(s);
const YEAR_MS = 365.25 * 86400000;
const V8_CACHE = "/tmp/v8-cache.json";
const V10_CACHE = "/tmp/v10-cache.json";

function loadCandles(path) {
  return JSON.parse(fs.readFileSync(path, "utf8")).candles;
}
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
function buildIctSignals() {
  const spotCandles = loadCandles("data/XAUUSD-1h-long.json");
  const gcCandles = loadCandles("data/GC-1h.json");
  const key = `${spotCandles.length}:${gcCandles.length}`;
  if (fs.existsSync(V10_CACHE)) {
    const c = JSON.parse(fs.readFileSync(V10_CACHE, "utf8"));
    if (c.key === key) return c;
  }
  const out = {
    key,
    spotS6: aChainSignals(spotCandles, { asset: "XAU" }),
    spotS7: obRetestSignals(spotCandles, { asset: "XAU" }),
    gcS6: aChainSignals(gcCandles, { asset: "GC" }),
    gcS7: obRetestSignals(gcCandles, { asset: "GC" }),
  };
  fs.writeFileSync(V10_CACHE, JSON.stringify(out));
  return out;
}

const { spot1h, spot15m, gc } = buildCandidates();
const S1 = spot1h.candidates, S15 = spot15m.candidates, GC = gc.candidates;
const ict = buildIctSignals();
console.log("pools: spot1h", S1.length, "spot15m", S15.length, "gc", GC.length,
  "| S6 spot", ict.spotS6.signals.length, "S7 spot", ict.spotS7.signals.length,
  "| S6 gc", ict.gcS6.signals.length, "S7 gc", ict.gcS7.signals.length);

const FOLD_TEST_STARTS = ["2021-01-01", "2022-01-01", "2023-01-01", "2024-01-01", "2025-01-01", "2026-01-01"].map(T);
const TEST_END = T("2026-12-20");
const TEST_YEARS = (TEST_END - FOLD_TEST_STARTS[0]) / YEAR_MS;
function foldWindows() {
  return FOLD_TEST_STARTS.map((s, i) => ({ fold: i, testStart: s, testEnd: i + 1 < FOLD_TEST_STARTS.length ? FOLD_TEST_STARTS[i + 1] : TEST_END }));
}

const BANDS = {
  headline: { lo: 150, hi: 200, label: "150-200/yr (Siddarth's band)" },
  low: { lo: 80, hi: 120, label: "~100/yr" },
  high: { lo: 250, hi: 350, label: "~300/yr" },
};
// Frontier picks (validation-selected; see pickFrontier). The requested
// 150-200/yr band is evaluated for feasibility against the measured
// frequency ceiling; picks maximise what is achievable at quality.
const PICK_DEFS = {
  quality: "max win s.t. val PF>=1.2, val trades>=30",
  balanced: "max freq s.t. val PF>=1.2, val win>=45%, val trades>=40 (headline: closest to band at quality)",
  maxfreq: "max freq s.t. val PF>=1.0, val trades>=40",
};
const REFERENCE_STACKS = [
  { id: "R1-ALL8", streams: [...STREAM_RANK], concurrency: "b", priority: "fixed" },
  { id: "R2-S1S5S8", streams: ["S1", "S5", "S8"], concurrency: "b", priority: "fixed" },
  { id: "R3-S1S3S5", streams: ["S1", "S3", "S5"], concurrency: "b", priority: "fixed" },
  { id: "R4-S4S5S8-a", streams: ["S4", "S5", "S8"], concurrency: "a", priority: "fixed" },
  { id: "R5-S1S2S3S5-prob", streams: ["S1", "S2", "S3", "S5"], concurrency: "b", priority: "prob" },
  { id: "R6-S1S5", streams: ["S1", "S5"], concurrency: "b", priority: "fixed" },
];

// ---------- per-fold preparation (metas, taus, greedy, signals) ----------
function prepareFold(fw) {
  const test1h = S1.filter((c) => c.decisionTime >= fw.testStart && c.decisionTime < fw.testEnd);
  const pooledPool = [...S1, ...S15, ...GC];
  const spotSplit = splitTrainVal(S1, fw.testStart);
  const pooledSplit = splitTrainVal(pooledPool, fw.testStart);
  const valCands = spotSplit.val;
  const valStart = spotSplit.valStart;

  // Entry choice on spot validation (v8 method)
  let bestEntry = "edge", bestEntryScore = -Infinity;
  for (const entry of ["edge", "q25"]) {
    const run = (exit) => {
      const rows = valCands.map((c) => outcomeOf(c, entry, exit)).filter(Boolean);
      const tr = [];
      let busy = -Infinity;
      for (const o of rows.sort((a, b) => a.entryTime - b.entryTime)) {
        if (o.entryTime <= busy) continue;
        tr.push({ o }); busy = o.exitTime;
      }
      return statsV8(tr);
    };
    const score = (run("pure2R").expR + run("partialBE").expR) / 2;
    if (score > bestEntryScore) { bestEntryScore = score; bestEntry = entry; }
  }

  // Train pooled metas needed by the streams (+ t2R for ranking/AUC)
  const metas = {};
  for (const ld of LABEL_DEFS_V10) metas[ld.id] = trainMetaForLabel(pooledSplit.fit, pooledSplit.val, ld);

  const scoreMaps = (cands) => {
    const out = {};
    for (const ld of LABEL_DEFS_V10) {
      const ps = predictMeta(metas[ld.id], cands);
      out[ld.id] = new Map(cands.map((c, i) => [c, ps[i]]));
    }
    return out;
  };
  const valScores = scoreMaps(valCands);
  const testScores = scoreMaps(test1h);

  const tauFor = (labelId, exit, objective) =>
    tuneTau(valCands, valCands.map((c) => valScores[labelId].get(c)), { entry: bestEntry, exit, objective });
  const taus = {
    S1: { win: tauFor("mP", "partialBE", "win"), exp: tauFor("mP", "partialBE", "exp") },
    S2: { win: tauFor("m1R", "pure1R", "win"), exp: tauFor("m1R", "pure1R", "exp") },
    S4: { win: tauFor("m1R", "pure1R", "win"), exp: tauFor("m1R", "pure1R", "exp") },
  };
  const greedy = greedyFilters(valCands, { entry: bestEntry, exit: "pure2R" });

  // Test AUCs (pooled metas on spot test candidates)
  const testAuc = {};
  for (const ld of LABEL_DEFS_V10) {
    const rows = test1h.map((c) => ({ c, o: outcomeOf(c, "edge", ld.exit) })).filter((r) => r.o);
    const y = rows.map((r) => (ld.kind === "target" ? (r.o.targetHit ? 1 : 0) : (r.o.r > 0 ? 1 : 0)));
    const ps = rows.map((r) => testScores[ld.id].get(r.c));
    testAuc[ld.id] = { auc: aucScore(ps, y), n: rows.length };
  }

  // Signals: validation (purged) and test windows.
  const attachRank = (signals, candScoreMap) => {
    for (const s of signals) {
      if (s.stream === "S6" && s.candId) {
        for (const [c, p] of candScoreMap) if (c.id === s.candId) { s.pRank = p; break; }
      }
    }
    return signals;
  };
  const valFvg = fvgStreamSignals(valCands, { entry: bestEntry, scores: { mP: valScores.mP, m1R: valScores.m1R, t2R: valScores.t2R }, greedyIds: greedy.filters });
  const testFvg = fvgStreamSignals(test1h, { entry: bestEntry, scores: { mP: testScores.mP, m1R: testScores.m1R, t2R: testScores.t2R }, greedyIds: greedy.filters });
  const valIct = [...ict.spotS6.signals, ...ict.spotS7.signals]
    .filter((s) => s.entryTime >= valStart && s.labelEndTime <= fw.testStart);
  const testIct = [...ict.spotS6.signals, ...ict.spotS7.signals]
    .filter((s) => s.entryTime >= fw.testStart && s.entryTime < fw.testEnd);
  attachRank(valIct, valScores.t2R);
  attachRank(testIct, testScores.t2R);

  return {
    fw, test1h, valCands, valStart, entry: bestEntry, metas, taus, greedy, testAuc,
    valSignals: [...valFvg, ...valIct],
    testSignals: [...testFvg, ...testIct],
    valYears: (fw.testStart - valStart) / YEAR_MS,
    trainCounts: { spot: spotSplit.train.length, pooled: pooledSplit.train.length },
  };
}

// ---------- stack selection search (validation) ----------
function* subsets(ids) {
  const n = ids.length;
  for (let mask = 1; mask < (1 << n); mask++) {
    yield ids.filter((_, i) => mask & (1 << i));
  }
}
// Stream quality gate (validation): a stream is eligible for stacking
// in a fold only if its standalone validation expectancy is positive
// (>=5 val trades), or it has <5 val trades (insufficient evidence ->
// eligible, flagged). Prevents a validation-lucky loser stream from
// poisoning the stack (S7 on spot is the motivating case).
function streamGate(valSignals, taus, valYears) {
  const gate = {};
  const refTaus = { S1: taus.S1.win.tau, S2: taus.S2.win.tau, S4: taus.S4.win.tau };
  for (const s of STREAM_RANK) {
    const { trades } = runStack(valSignals, { streams: [s], concurrency: "a", priority: "fixed", taus: refTaus });
    const st = statsStack(trades, { years: valYears });
    const insufficient = st.trades < 5;
    gate[s] = {
      trades: st.trades, win: st.winRate, pf: st.pf, expR: st.expR,
      eligible: insufficient || st.expR > 0,
      reason: insufficient ? "insufficient val trades (<5)" : (st.expR > 0 ? "val expR>0" : "val expR<=0 -> excluded"),
    };
  }
  return gate;
}
const CARRIERS = ["S1", "S3", "S5"]; // proven PF carriers at scale (v8 evidence; predeclared restriction)
function evaluateAllConfigs(valSignals, taus, valYears, eligibleStreams) {
  const rows = [];
  const tauChoices = {
    S1: [taus.S1.win.tau, taus.S1.exp.tau],
    S2: [taus.S2.win.tau, taus.S2.exp.tau],
    S4: [taus.S4.win.tau, taus.S4.exp.tau],
  };
  for (const streams of subsets(eligibleStreams)) {
    if (!streams.some((s) => CARRIERS.includes(s))) continue;
    for (const concurrency of ["a", "b", "c"]) {
      for (const priority of ["fixed", "prob"]) {
        for (const t1 of tauChoices.S1) for (const t2 of tauChoices.S2) for (const t4 of tauChoices.S4) {
          const cfg = { streams, concurrency, priority, taus: { S1: t1, S2: t2, S4: t4 } };
          const { trades } = runStack(valSignals, cfg);
          const st = statsStack(trades, { years: valYears });
          rows.push({
            streams, concurrency, priority,
            tauMode: { S1: t1 === taus.S1.win.tau ? "win" : "exp", S2: t2 === taus.S2.win.tau ? "win" : "exp", S4: t4 === taus.S4.win.tau ? "win" : "exp" },
            taus: cfg.taus,
            trades: st.trades, freq: st.tradesPerYear, win: st.winRate, winLB: st.winCI[0], pf: st.pf, expR: st.expR,
            shrinkExp: st.expR * (st.trades / (st.trades + 50)), maxDD: st.maxDD,
          });
        }
      }
    }
  }
  return rows;
}
function pickFrontier(rows) {
  // Robust selection: Wilson lower-bound win (penalises small n),
  // shrinkage expectancy, PF margin above the 1.2 gate, parsimony
  // tie-break (fewer streams). Guards against winner's curse over
  // ~10k validation configs.
  const byWinLB = (a, b) => (b.winLB - a.winLB) || (b.shrinkExp - a.shrinkExp) || (a.streams.length - b.streams.length) || (b.freq - a.freq);
  const byFreqRobust = (a, b) => (b.freq - a.freq) || (b.shrinkExp - a.shrinkExp) || (a.streams.length - b.streams.length);
  const byShrink = (a, b) => (b.shrinkExp - a.shrinkExp) || (b.pf - a.pf) || (a.streams.length - b.streams.length);
  const pick = (filter, sort, rung) => {
    const c = rows.filter(filter).sort(sort);
    return c.length ? { config: c[0], rung } : null;
  };
  const quality =
    pick((r) => r.trades >= 30 && r.pf >= 1.2, byWinLB, "max Wilson-LB win s.t. PF>=1.2, trades>=30") ||
    pick((r) => r.trades >= 30 && r.pf >= 1.0, byWinLB, "max Wilson-LB win s.t. PF>=1.0 (PF>=1.2 infeasible)") ||
    pick((r) => r.trades >= 30, byShrink, "max shrinkage expR (no PF>=1.0 config)") ||
    pick(() => true, byShrink, "max shrinkage expR (no config reached 30 val trades)");
  const balanced =
    pick((r) => r.trades >= 40 && r.pf >= 1.3 && r.win >= 0.45 && r.shrinkExp > 0.03, byFreqRobust, "max freq s.t. PF>=1.3, win>=45%, shrinkExp>0.03, trades>=40") ||
    pick((r) => r.trades >= 40 && r.pf >= 1.2 && r.shrinkExp > 0, byFreqRobust, "max freq s.t. PF>=1.2, shrinkExp>0 (margin rung infeasible)") ||
    pick((r) => r.trades >= 40 && r.pf >= 1.0, byFreqRobust, "max freq s.t. PF>=1.0 (PF>=1.2 infeasible)") ||
    pick((r) => r.trades >= 30, byShrink, "max shrinkage expR (no PF>=1.0 config at trades>=40)") ||
    pick(() => true, byShrink, "max shrinkage expR (no config reached 30 val trades)");
  const maxfreq =
    pick((r) => r.trades >= 40 && r.pf >= 1.15 && r.shrinkExp > 0, byFreqRobust, "max freq s.t. PF>=1.15, shrinkExp>0, trades>=40") ||
    pick((r) => r.trades >= 40 && r.pf >= 1.0, byFreqRobust, "max freq s.t. PF>=1.0 (margin rung infeasible)") ||
    pick((r) => r.trades >= 30, byFreqRobust, "max freq (no PF>=1.0 config)") ||
    pick(() => true, byFreqRobust, "max freq (no config reached 30 val trades)");
  return { quality, balanced, maxfreq };
}
function pickForBand(rows, band) {
  const inBand = rows.filter((r) => r.trades >= 30 && r.freq >= band.lo && r.freq <= band.hi);
  const byWin = (a, b) => (b.win - a.win) || (b.pf - a.pf) || (b.expR - a.expR);
  const byPf = (a, b) => (b.pf - a.pf) || (b.win - a.win) || (b.expR - a.expR);
  const l1 = inBand.filter((r) => r.pf >= 1.2).sort(byWin);
  if (l1.length) return { config: l1[0], rung: "L1 PF>=1.2 in-band, max win" };
  const l2 = inBand.filter((r) => r.pf >= 1.0).sort(byWin);
  if (l2.length) return { config: l2[0], rung: "L2 PF>=1.0 in-band, max win" };
  if (inBand.length) return { config: [...inBand].sort(byPf)[0], rung: "L3 in-band, max PF (PF<1)" };
  const centre = (band.lo + band.hi) / 2;
  const near = rows.filter((r) => r.trades >= 30 && r.pf >= 1.0)
    .sort((a, b) => Math.abs(a.freq - centre) - Math.abs(b.freq - centre) || byWin(a, b));
  if (near.length) return { config: near[0], rung: "L4 nearest freq with PF>=1.0 (band unreachable on validation)" };
  const any = rows.filter((r) => r.trades >= 30).sort(byPf);
  return { config: any[0] || null, rung: "L5 max PF overall (band unreachable)" };
}
function cfgFromRow(row) {
  return { streams: row.streams, concurrency: row.concurrency, priority: row.priority, taus: row.taus };
}

// ---------- main ----------
const results = {
  generated: new Date().toISOString(),
  pools: {
    spot1h: { candidates: S1.length, accounting: spot1h.accounting },
    spot15m: { candidates: S15.length },
    gc: { candidates: GC.length },
    s6Spot: ict.spotS6.accounting, s7Spot: ict.spotS7.accounting,
    s6Gc: ict.gcS6.accounting, s7Gc: ict.gcS7.accounting,
  },
  testYears: TEST_YEARS,
  folds: [], bands: {}, references: {}, standalone: {}, frontier: {}, transfer: null,
};

const pickTrades = { quality: [], balanced: [], maxfreq: [] };
const refTrades = {};
const standaloneTrades = {}; // stream -> test trades (tauWin, own busy)
const allTestSignals = [];
const ceilingByFold = [];

for (const fw of foldWindows()) {
  const P = prepareFold(fw);
  const gate = streamGate(P.valSignals, P.taus, P.valYears);
  const eligible = STREAM_RANK.filter((s) => gate[s].eligible);
  const rows = evaluateAllConfigs(P.valSignals, P.taus, P.valYears, eligible);
  const picks = pickFrontier(rows);
  // Frequency ceiling: every stream, no meta filtering (tau=0), widest
  // concurrency — the maximum trades the 1h families can physically
  // produce after dedupe + busy rules.
  const ceilingCfg = { streams: [...STREAM_RANK], concurrency: "c", priority: "fixed", taus: { S1: 0, S2: 0, S4: 0 } };
  const ceilTest = runStack(P.testSignals, ceilingCfg);
  const ceilVal = runStack(P.valSignals, ceilingCfg);
  const foldYears = (fw.testEnd - fw.testStart) / YEAR_MS;
  ceilingByFold.push({
    fold: fw.fold, year: new Date(fw.testStart).getUTCFullYear(),
    testTrades: ceilTest.trades.length, testFreq: ceilTest.trades.length / foldYears,
    testDeduped: ceilTest.deduped, testSignals: P.testSignals.length,
    valFreq: ceilVal.trades.length / P.valYears,
    valMaxConfigFreq: rows.length ? Math.max(...rows.map((r) => r.freq)) : 0,
  });
  const foldInfo = {
    fold: fw.fold, testStartISO: new Date(fw.testStart).toISOString(),
    testCandidates: P.test1h.length, valCandidates: P.valCands.length,
    valSignals: P.valSignals.length, testSignals: P.testSignals.length,
    valYears: P.valYears, entry: P.entry, greedyPure2R: P.greedy.filters,
    gate, eligibleStreams: eligible,
    taus: {
      S1: { win: P.taus.S1.win.tau, exp: P.taus.S1.exp.tau },
      S2: { win: P.taus.S2.win.tau, exp: P.taus.S2.exp.tau },
      S4: { win: P.taus.S4.win.tau, exp: P.taus.S4.exp.tau },
    },
    testAuc: P.testAuc, trainCounts: P.trainCounts, picks: {},
    bandPicksVal: Object.fromEntries(Object.entries(BANDS).map(([id, band]) => {
      const p = pickForBand(rows, band);
      return [id, { rung: p.rung, valFreq: p.config?.freq ?? null, valPf: p.config?.pf ?? null, valWin: p.config?.win ?? null }];
    })),
  };
  for (const [pickId, pick] of Object.entries(picks)) {
    const { trades, deduped, skippedConcurrency } = runStack(P.testSignals, cfgFromRow(pick.config));
    const st = statsStack(trades, { years: foldYears });
    foldInfo.picks[pickId] = {
      rung: pick.rung,
      val: { streams: pick.config.streams, concurrency: pick.config.concurrency, priority: pick.config.priority, tauMode: pick.config.tauMode, trades: pick.config.trades, freq: pick.config.freq, win: pick.config.win, pf: pick.config.pf, expR: pick.config.expR },
      test: { trades: st.trades, freq: st.tradesPerYear, win: st.winRate, winCI: st.winCI, pf: st.pf, expR: st.expR, maxDD: st.maxDD, deduped, skippedConcurrency, perStream: st.perStream },
    };
    pickTrades[pickId].push(...trades.map((t) => ({ ...t, fold: fw.fold })));
  }
  // Reference stacks (predeclared; tauWin taus)
  const refTaus = { S1: P.taus.S1.win.tau, S2: P.taus.S2.win.tau, S4: P.taus.S4.win.tau };
  for (const ref of REFERENCE_STACKS) {
    const { trades } = runStack(P.testSignals, { streams: ref.streams, concurrency: ref.concurrency, priority: ref.priority, taus: refTaus });
    (refTrades[ref.id] ||= []).push(...trades.map((t) => ({ ...t, fold: fw.fold })));
  }
  // Standalone streams (own busy = single-stream stack, tauWin)
  for (const s of STREAM_RANK) {
    const { trades } = runStack(P.testSignals, { streams: [s], concurrency: "a", priority: "fixed", taus: refTaus });
    (standaloneTrades[s] ||= []).push(...trades.map((t) => ({ ...t, fold: fw.fold })));
  }
  allTestSignals.push(...P.testSignals.map((s) => ({ ...s, fold: fw.fold })));
  results.folds.push(foldInfo);
  console.log(`fold ${fw.fold} done: eligible=${eligible.join(",")} balanced pick=${JSON.stringify(foldInfo.picks.balanced.val.streams)} valFreq=${foldInfo.picks.balanced.val.freq.toFixed(1)} testTrades=${foldInfo.picks.balanced.test.trades} ceilingFreq=${ceilingByFold[ceilingByFold.length - 1].testFreq.toFixed(1)}`);
}
results.ceiling = {
  byFold: ceilingByFold,
  totalTestTrades: ceilingByFold.reduce((s, c) => s + c.testTrades, 0),
  meanFreq: ceilingByFold.reduce((s, c) => s + c.testTrades, 0) / TEST_YEARS,
  note: "All 8 streams, meta taus=0, concurrency (c): the maximum trades the 1h families can produce after dedupe + busy rules. Any quality filter only lowers this.",
};

// ---------- aggregate ----------
function aggStats(trades) {
  const sorted = [...trades].sort((a, b) => a.exitTime - b.exitTime || a.entryTime - b.entryTime);
  return { trades: sorted, stats: statsStack(sorted, { years: TEST_YEARS }) };
}
results.picks = {};
for (const [pickId, trades] of Object.entries(pickTrades)) {
  const { stats } = aggStats(trades);
  results.picks[pickId] = { def: PICK_DEFS[pickId], stats };
}
results.bands = {
  headline: { band: BANDS.headline, stats: results.picks.balanced.stats, note: "Headline product = balanced pick (max freq at PF>=1.2 quality); the 150-200/yr band itself is infeasible — see ceiling." },
};
// Band feasibility verdicts (requested 100 / 150-200 / 300 per year)
results.bandVerdicts = {};
for (const [bandId, band] of Object.entries(BANDS)) {
  const feasible = results.ceiling.meanFreq >= band.lo;
  results.bandVerdicts[bandId] = {
    band, feasible,
    ceilingFreq: results.ceiling.meanFreq,
    verdict: feasible ? "reachable" : `INFEASIBLE: ceiling ${results.ceiling.meanFreq.toFixed(1)}/yr < band low ${band.lo}/yr`,
  };
}
for (const [id, trades] of Object.entries(refTrades)) {
  const { stats } = aggStats(trades);
  results.references[id] = { def: REFERENCE_STACKS.find((r) => r.id === id), stats };
}
for (const [s, trades] of Object.entries(standaloneTrades)) {
  const { stats } = aggStats(trades);
  results.standalone[s] = { name: STREAM_INFO[s].name, stats };
}

// Win-vs-frequency frontier (test, descriptive across evaluated configs):
// frontier picks + references + standalones + ceiling.
{
  const pts = [];
  for (const [pickId, b] of Object.entries(results.picks)) pts.push({ id: `pick-${pickId}`, freq: b.stats.tradesPerYear, win: b.stats.winRate, pf: b.stats.pf, expR: b.stats.expR, trades: b.stats.trades, maxDD: b.stats.maxDD });
  for (const [id, r] of Object.entries(results.references)) pts.push({ id, freq: r.stats.tradesPerYear, win: r.stats.winRate, pf: r.stats.pf, expR: r.stats.expR, trades: r.stats.trades, maxDD: r.stats.maxDD });
  for (const [s, r] of Object.entries(results.standalone)) pts.push({ id: `standalone-${s}`, freq: r.stats.tradesPerYear, win: r.stats.winRate, pf: r.stats.pf, expR: r.stats.expR, trades: r.stats.trades, maxDD: r.stats.maxDD });
  pts.sort((a, b) => a.freq - b.freq);
  results.frontier.points = pts;
  const inBand = pts.filter((p) => p.freq >= 150 && p.freq <= 200 && p.trades >= 30);
  results.frontier.closestTo80InBand = inBand.length ? [...inBand].sort((a, b) => b.win - a.win)[0] : null;
  const any30 = pts.filter((p) => p.trades >= 30);
  results.frontier.closestTo80Any = any30.length ? [...any30].sort((a, b) => b.win - a.win)[0] : null;
}

// Per-year stability (balanced headline product)
{
  const { trades } = aggStats(pickTrades.balanced);
  const byYear = {};
  for (const t of trades) {
    const y = new Date(t.entryTime).getUTCFullYear();
    (byYear[y] ||= []).push(t);
  }
  results.headlinePerYear = Object.entries(byYear).map(([y, ts]) => {
    const st = statsStack(ts, { years: 1 });
    return { year: Number(y), trades: st.trades, win: st.winRate, winCI: st.winCI, pf: st.pf, expR: st.expR, sumR: st.sumR, maxDD: st.maxDD, retPct: st.retPct, perStream: st.perStream };
  }).sort((a, b) => a.year - b.year);
  // headline trades detail (for report tables)
  results.headlineTrades = trades.map((t) => ({
    stream: t.stream, side: t.side, entryTime: t.entryTime, exitTime: t.exitTime,
    r: t.o.r, targetHit: t.o.targetHit, reason: t.o.reason, fold: t.fold,
    clusterStreams: t.clusterStreams,
  }));
}

// Stream equity correlations (standalone test trades, daily grid)
{
  const byStream = {};
  for (const [s, trades] of Object.entries(standaloneTrades)) byStream[s] = trades;
  const { days, curves } = streamEquityCurves(byStream, { startMs: FOLD_TEST_STARTS[0], endMs: TEST_END });
  results.correlations = { days: days.length, matrix: curveCorrelations(curves) };
  // overlap: share of test days with >=2 streams simultaneously in market (standalone)
  const dayMs = 86400000;
  let multiDays = 0, activeDays = 0;
  for (const d of days) {
    let active = 0;
    for (const trades of Object.values(byStream)) {
      if (trades.some((t) => t.entryTime < d + dayMs && t.exitTime >= d)) active++;
    }
    if (active >= 1) activeDays++;
    if (active >= 2) multiDays++;
  }
  results.correlations.overlap = { activeDays, multiStreamDays: multiDays, multiShareOfActive: activeDays ? multiDays / activeDays : 0 };
}

// Concurrency x priority ablation (descriptive; components fold-tuned,
// comparison itself is test-scored and labelled descriptive)
{
  results.ablation = {};
  const stacksToTest = [
    { id: "S1S5", streams: ["S1", "S5"] },
    { id: "S1S3S5", streams: ["S1", "S3", "S5"] },
    { id: "S1S4S5S8", streams: ["S1", "S4", "S5", "S8"] },
  ];
  for (const st of stacksToTest) {
    results.ablation[st.id] = {};
    for (const concurrency of ["a", "b", "c"]) {
      for (const priority of ["fixed", "prob"]) {
        const all = [];
        for (const fw of foldWindows()) {
          const foldSignals = allTestSignals.filter((s) => s.fold === fw.fold);
          const foldInfo = results.folds[fw.fold];
          const taus = { S1: foldInfo.taus.S1.win, S2: foldInfo.taus.S2.win, S4: foldInfo.taus.S4.win };
          const { trades } = runStack(foldSignals, { streams: st.streams, concurrency, priority, taus });
          all.push(...trades);
        }
        results.ablation[st.id][`${concurrency}-${priority}`] = statsStack(all, { years: TEST_YEARS });
      }
    }
  }
}

// Spread sensitivity on balanced headline trades (selection frozen at 0.30)
results.spreadSensitivity = {};
for (const sp of SPREAD_SENS) {
  const reTrades = pickTrades.balanced.map((t) => ({ ...t, o: { ...t.o, r: t.o.grossR - sp / t.o.risk, win: t.o.grossR - sp / t.o.risk > 0 } }));
  results.spreadSensitivity[sp] = statsStack(reTrades, { years: TEST_YEARS });
}

// Paper gate for portfolio F (brief: PF>1.2 in-band with >=100 trades;
// the band is infeasible, so also record the quality-only candidate gate)
{
  const h = results.picks.balanced.stats;
  results.paperGate = {
    pfGt12: h.pf > 1.2, tradesGe100: h.trades >= 100,
    inBand: h.tradesPerYear >= 150 && h.tradesPerYear <= 200,
    cleared: h.pf > 1.2 && h.trades >= 100 && h.tradesPerYear >= 150 && h.tradesPerYear <= 200,
    candidateGate: h.pf > 1.2 && h.trades >= 100,
    note: "cleared = brief's in-band gate; candidateGate = PF>1.2 & >=100 trades at achievable frequency (parent decision).",
  };
}

// ---------- GC transfer ----------
{
  const cutoff = T("2025-07-01");
  const spotSplit = splitTrainVal(S1, cutoff);
  const pooledSplit = splitTrainVal([...S1, ...S15], cutoff);
  const valCands = spotSplit.val;
  let bestEntry = "edge", bestEntryScore = -Infinity;
  for (const entry of ["edge", "q25"]) {
    const run = (exit) => {
      const rows = valCands.map((c) => outcomeOf(c, entry, exit)).filter(Boolean).sort((a, b) => a.entryTime - b.entryTime);
      const tr = []; let busy = -Infinity;
      for (const o of rows) { if (o.entryTime <= busy) continue; tr.push({ o }); busy = o.exitTime; }
      return statsV8(tr);
    };
    const score = (run("pure2R").expR + run("partialBE").expR) / 2;
    if (score > bestEntryScore) { bestEntryScore = score; bestEntry = entry; }
  }
  const metas = {};
  for (const ld of LABEL_DEFS_V10) metas[ld.id] = trainMetaForLabel(pooledSplit.fit, pooledSplit.val, ld);
  const scoreMaps = (cands) => {
    const out = {};
    for (const ld of LABEL_DEFS_V10) {
      const ps = predictMeta(metas[ld.id], cands);
      out[ld.id] = new Map(cands.map((c, i) => [c, ps[i]]));
    }
    return out;
  };
  const valScores = scoreMaps(valCands);
  const tauFor = (labelId, exit, objective) =>
    tuneTau(valCands, valCands.map((c) => valScores[labelId].get(c)), { entry: bestEntry, exit, objective });
  const taus = {
    S1: { win: tauFor("mP", "partialBE", "win"), exp: tauFor("mP", "partialBE", "exp") },
    S2: { win: tauFor("m1R", "pure1R", "win"), exp: tauFor("m1R", "pure1R", "exp") },
    S4: { win: tauFor("m1R", "pure1R", "win"), exp: tauFor("m1R", "pure1R", "exp") },
  };
  const greedy = greedyFilters(valCands, { entry: bestEntry, exit: "pure2R" });
  const valFvg = fvgStreamSignals(valCands, { entry: bestEntry, scores: { mP: valScores.mP, m1R: valScores.m1R, t2R: valScores.t2R }, greedyIds: greedy.filters });
  const valIct = [...ict.spotS6.signals, ...ict.spotS7.signals]
    .filter((s) => s.entryTime >= spotSplit.valStart && s.labelEndTime <= cutoff);
  const valYears = (cutoff - spotSplit.valStart) / YEAR_MS;
  const gate = streamGate([...valFvg, ...valIct], taus, valYears);
  const eligible = STREAM_RANK.filter((s) => gate[s].eligible);
  const rows = evaluateAllConfigs([...valFvg, ...valIct], taus, valYears, eligible);
  const pick = pickFrontier(rows).balanced;

  const gcWindow = GC.filter((c) => c.decisionTime >= cutoff);
  const gcScores = scoreMaps(gcWindow);
  const gcFvg = fvgStreamSignals(gcWindow, { entry: bestEntry, scores: { mP: gcScores.mP, m1R: gcScores.m1R, t2R: gcScores.t2R }, greedyIds: greedy.filters });
  const gcIct = [...ict.gcS6.signals, ...ict.gcS7.signals].filter((s) => s.entryTime >= cutoff);
  const gcYears = (T("2026-12-20") - cutoff) / YEAR_MS;
  const { trades, deduped, skippedConcurrency } = runStack([...gcFvg, ...gcIct], cfgFromRow(pick.config));
  const st = statsStack(trades, { years: gcYears });
  // GC standalone reference: unfiltered GC base + htfStack partial (v8 transfer context)
  const gcRefTaus = { S1: taus.S1.win.tau, S2: taus.S2.win.tau, S4: taus.S4.win.tau };
  const gcStandalone = {};
  for (const s of STREAM_RANK) {
    const { trades: tt } = runStack([...gcFvg, ...gcIct], { streams: [s], concurrency: "a", priority: "fixed", taus: gcRefTaus });
    gcStandalone[s] = statsStack(tt, { years: gcYears });
  }
  const gcFixedStacks = {};
  for (const ref of REFERENCE_STACKS) {
    const { trades: tt } = runStack([...gcFvg, ...gcIct], { streams: ref.streams, concurrency: ref.concurrency, priority: ref.priority, taus: gcRefTaus });
    gcFixedStacks[ref.id] = statsStack(tt, { years: gcYears });
  }
  results.transfer = {
    cutoff: "2025-07-01", entry: bestEntry, greedyPure2R: greedy.filters,
    pick: { rung: pick.rung, val: { streams: pick.config.streams, concurrency: pick.config.concurrency, priority: pick.config.priority, tauMode: pick.config.tauMode, freq: pick.config.freq, win: pick.config.win, pf: pick.config.pf } },
    gcCandidates: gcWindow.length, gcSignals: gcFvg.length + gcIct.length,
    stats: st, deduped, skippedConcurrency, standalone: gcStandalone, fixedStacks: gcFixedStacks,
  };
}

fs.writeFileSync("model/benchmark-v10-results.json", JSON.stringify(results, null, 1));
for (const [pickId, p] of Object.entries(results.picks)) {
  const s = p.stats;
  console.log(`${pickId.toUpperCase()}: ${s.trades} trades (${s.tradesPerYear.toFixed(1)}/yr) win ${(s.winRate * 100).toFixed(1)}% PF ${s.pf.toFixed(2)} exp ${s.expR.toFixed(3)}R DD ${s.maxDD.toFixed(1)}%`);
}
console.log("CEILING:", results.ceiling.meanFreq.toFixed(1) + "/yr", JSON.stringify(results.bandVerdicts.headline));
console.log("paperGate:", JSON.stringify(results.paperGate));
console.log("transfer GC:", results.transfer.stats.trades, "trades win", (results.transfer.stats.winRate * 100).toFixed(1) + "% PF", results.transfer.stats.pf.toFixed(2));
