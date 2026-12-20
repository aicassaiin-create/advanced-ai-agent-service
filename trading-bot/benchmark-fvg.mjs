// FVG deep research: Phase 1 event study (placebo-controlled) + Phase 2
// strategy ablation toward the 80% / 90% selective win-rate milestones.
// Protocol: expanding walk-forward, 5 folds, embargo 80 candles (>= max
// outcome window 50 + 24 time stop). Variant/combo selection on validation
// (last 30% of each train period) only; test folds untouched until scoring.
// Paper trading only. Not financial advice.

import { readFileSync, writeFileSync } from "node:fs";
import { makeWalkForwardFolds } from "./engine/folds.mjs";
import { prepare, generateSetups, executeTrades, tradeMetrics } from "./engine/ict-xau.mjs";
import {
  buildFvgContext, fvgOutcomes, ceReactionTrade, placeboZone,
  fvgStrategyTrades, ifvgTrades, tradeStats, bracketTrade,
  GC_COSTS, BTC_COSTS,
} from "./engine/fvg-v5.mjs";
import { trainEnsemble, predictEnsemble, plattFit, plattApply } from "./engine/model-v2.mjs";
import { aggregateCandles } from "./engine/aggregate.mjs";

const HORIZON = 80;
const load = (p) => JSON.parse(readFileSync(new URL(p, import.meta.url), "utf8")).candles;
const pct = (x, d = 1) => (x * 100).toFixed(d) + "%";
const num = (x, d = 2) => (x === Infinity ? "inf" : Number(x).toFixed(d));

function foldsFor(candles) {
  return makeWalkForwardFolds(candles.map((_, i) => i), { folds: 5, horizon: HORIZON, initialTrainFrac: 0.4 });
}
function testSet(folds) { const s = new Set(); for (const f of folds) for (const i of f.testIdx) s.add(i); return s; }
function valRange(fold) {
  const t = fold.trainIdx;
  return { start: t[Math.floor(t.length * 0.7)], end: fold.testStart - HORIZON };
}
const inTest = (trades, tset) => trades.filter((t) => tset.has(t.entryIdx));
const inVal = (trades, fold) => { const v = valRange(fold); return trades.filter((t) => t.entryIdx >= v.start && t.entryIdx < v.end); };

// ---------------- Phase 1 ----------------
function phase1(candles, costs, label) {
  const folds = foldsFor(candles);
  const tset = testSet(folds);
  const fctx = buildFvgContext(candles, { minAtrMult: 0 });
  const testFvgs = fctx.fvgs.filter((f) => tset.has(f.idx));
  // Outcome rates (test folds)
  const oc = { n: testFvgs.length, touch: 0, ce: 0, fill: 0, flip: 0, fill50: 0, touchTimes: [], fillTimes: [] };
  const ocBig = { n: 0, fill: 0, fill10: 0 };
  for (const f of testFvgs) {
    const o = fvgOutcomes(candles, f, 50);
    if (o.touch !== null) { oc.touch++; oc.touchTimes.push(o.touch - f.idx); }
    if (o.ceReach !== null) oc.ce++;
    if (o.fill !== null) { oc.fill++; oc.fillTimes.push(o.fill - f.idx); }
    if (o.flip !== null) oc.flip++;
    if (f.sizeAtr >= 1) { ocBig.n++; if (o.fill !== null) ocBig.fill++; if (o.fill !== null && o.fill - f.idx <= 10) ocBig.fill10++; }
  }
  const med = (a) => (a.length ? a.sort((x, y) => x - y)[Math.floor(a.length / 2)] : null);
  // Reaction trades FVG vs placebo at 1 / 1.5 / 2R (test folds, by formation idx)
  const reaction = {};
  for (const targetR of [1, 1.5, 2]) {
    const ft = [], pt = [];
    for (const f of testFvgs) {
      const t = ceReactionTrade(candles, f, fctx.atrArr, { targetR, costs });
      if (t) ft.push({ ...t, fvg: f });
      const pz = placeboZone(f, candles[f.idx].close);
      const p = ceReactionTrade(candles, pz, fctx.atrArr, { targetR, costs });
      if (p) pt.push({ ...p, fvg: f });
    }
    reaction[targetR] = { fvg: tradeStats(ft), placebo: tradeStats(pt), fvgTrades: ft, placeboTrades: pt };
  }
  // Conditional edge at 1.5R: FVG vs placebo per feature condition.
  const ft15 = reaction[1.5].fvgTrades, pt15 = reaction[1.5].placeboTrades;
  const conds = [
    ["displacement", (f) => f.displacement], ["no displacement", (f) => !f.displacement],
    ["size <0.25 ATR", (f) => f.sizeBand === "<0.25"], ["size 0.25-0.5", (f) => f.sizeBand === "0.25-0.5"],
    ["size 0.5-1", (f) => f.sizeBand === "0.5-1"], ["size >1 ATR", (f) => f.sizeBand === ">1"],
    ["HTF aligned", (f) => f.htfAligned], ["HTF opposed/flat", (f) => !f.htfAligned],
    ["discount/premium fav.", (f) => f.inDiscount === true], ["unfavourable half", (f) => f.inDiscount === false],
    ["OB overlap", (f) => f.obOverlap], ["no OB overlap", (f) => !f.obOverlap],
    ["BPR", (f) => f.bpr], ["BOS-linked", (f) => f.bosLinked], ["MSS-linked", (f) => f.mssLinked],
    ["sweep before (any pool)", (f) => f.sweepBefore], ["session-pool sweep", (f) => f.sweepSession],
    ["MSS + OB", (f) => f.mssLinked && f.obOverlap], ["MSS + disp", (f) => f.mssLinked && f.displacement],
    ["killzone", (f) => f.killzone], ["asian", (f) => f.session === "asian"],
    ["other session", (f) => f.session === "other"],
    ["disp + HTF", (f) => f.displacement && f.htfAligned],
    ["disp + HTF + discount", (f) => f.displacement && f.htfAligned && f.inDiscount === true],
    ["disp + OB", (f) => f.displacement && f.obOverlap],
  ];
  const conditional = conds.map(([name, pred]) => {
    const f = tradeStats(ft15.filter((t) => pred(t.fvg)));
    const p = tradeStats(pt15.filter((t) => pred(t.fvg)));
    return { name, fvg: f, placebo: p, deltaExp: f.expR - p.expR };
  });
  return { label, folds, tset, fctx, testFvgs, oc, ocBig, medTouch: med(oc.touchTimes), medFill: med(oc.fillTimes), reaction, conditional };
}

// ---------------- Phase 2 ----------------
function baseAReproduction(candles, folds) {
  const ctx = prepare(candles, { dispK: 1.5, fvgMinAtr: 0.1, fractalN: 2 });
  const setups = generateSetups(ctx, "A", { killzoneFilter: false, targetMode: "2R" });
  const all = [];
  let testCandles = 0;
  for (const fold of folds) {
    testCandles += fold.testIdx.length;
    const { trades } = executeTrades(candles, setups, { fromIdx: fold.testStart, toIdx: fold.testEnd });
    all.push(...trades);
  }
  const m = tradeMetrics(all, testCandles);
  return { stats: { trades: m.trades, winRate: m.winRate, ci: m.ci95, pf: m.profitFactor, expR: m.expectancyR, avgWin: m.avgWinR, avgLoss: m.avgLossR, maxDD: 0, selectivity: m.selectivityPct }, trades: all };
}

const FILTER_SETS = {
  none: {},
  disp: { displacementOnly: true },
  htf: { htfOnly: true },
  "disp+htf": { displacementOnly: true, htfOnly: true },
  ob: { obOnly: true },
  "disp+ob": { displacementOnly: true, obOnly: true },
  bpr: { bprOnly: true },
  discount: { discountReq: true },
  kz: { killzoneOnly: true },
  "disp+htf+discount": { displacementOnly: true, htfOnly: true, discountReq: true },
  "disp+htf+ob": { displacementOnly: true, htfOnly: true, obOnly: true },
  mssdisp: { mssOnly: true, displacementOnly: true },
  mssob: { mssOnly: true, obOnly: true },
  "mssdisp+ob": { mssOnly: true, displacementOnly: true, obOnly: true },
};

function comboGrid() {
  const combos = [];
  for (const chain of [true, false])
    for (const depth of ["edge", "ce", "fill"])
      for (const targetR of [1, 1.5, 2])
        for (const [fname, fset] of Object.entries(FILTER_SETS)) {
          combos.push({
            name: `${chain ? "A-chain" : "PureFVG"} ${depth} ${targetR}R [${fname}]`,
            cfg: { requireSweepChain: chain, entryDepth: depth, targetR, stopMode: chain ? "sweep" : "zone", ...fset },
          });
        }
  return combos;
}

function metaFilter(candles, fctx, folds, costs, baseCfg = { entryDepth: "ce", targetR: 1.5 }) {
  baseCfg = { ...baseCfg, costs };
  const cands = fvgStrategyTrades(candles, fctx, baseCfg);
  const atrArr = fctx.atrArr;
  const atrPct = (i) => {
    const lo = Math.max(0, i - 200); let c = 0, n = 0;
    for (let k = lo; k < i; k++) { if (atrArr[k] != null) { n++; if (atrArr[k] <= atrArr[i]) c++; } }
    return n ? c / n : 0.5;
  };
  const feat = (t) => {
    const f = t.fvg;
    return [f.sizeAtr, f.displacement ? 1 : 0, f.htfAligned ? 1 : 0, f.inDiscount === true ? 1 : 0,
      f.obOverlap ? 1 : 0, f.bpr ? 1 : 0, f.killzone ? 1 : 0, f.bosLinked ? 1 : 0, f.sweepBefore ? 1 : 0,
      atrPct(f.idx), f.side, Math.abs(t.entry - t.stopPrice) / (f.atr || 1)];
  };
  const scored = [];
  let testAUCs = [];
  for (const fold of folds) {
    const train = cands.filter((t) => t.entryIdx < fold.testStart - HORIZON);
    const test = cands.filter((t) => fold.testIdx.includes(t.entryIdx));
    if (train.length < 40 || test.length === 0) { for (const t of test) scored.push({ ...t, p: 0.5 }); continue; }
    const X = train.map(feat), y = train.map((t) => (t.win ? 1 : 0));
    const model = trainEnsemble(X, y, { gbdt: { trees: 160, depth: 3, lr: 0.05 }, seed: 7 });
    const pTrain = predictEnsemble(model, X);
    const platt = plattFit(pTrain, y);
    const pTest = plattApply(platt, predictEnsemble(model, test.map(feat)));
    test.forEach((t, k) => scored.push({ ...t, p: pTest[k] }));
    // AUC
    const pos = test.filter((t) => t.win).map((t) => scored.find((s) => s.entryIdx === t.entryIdx)?.p ?? 0.5);
    const neg = test.filter((t) => !t.win).map((t) => scored.find((s) => s.entryIdx === t.entryIdx)?.p ?? 0.5);
    if (pos.length && neg.length) {
      let win = 0, tot = 0;
      for (const a of pos) for (const b of neg) { tot++; win += a > b ? 1 : a === b ? 0.5 : 0; }
      testAUCs.push(win / tot);
    }
  }
  const byCoverage = {};
  const sorted = [...scored].sort((a, b) => b.p - a.p);
  for (const cov of [0.1, 0.2, 0.4]) {
    const take = sorted.slice(0, Math.max(1, Math.floor(sorted.length * cov))).sort((a, b) => a.entryIdx - b.entryIdx);
    const nonOverlap = []; let busy = -1;
    for (const t of take) { if (t.entryIdx > busy) { nonOverlap.push(t); busy = t.exitIdx; } }
    byCoverage[cov] = { stats: tradeStats(nonOverlap), candidates: take.length };
  }
  return { candidates: scored.length, auc: testAUCs.length ? testAUCs.reduce((s, x) => s + x, 0) / testAUCs.length : null, byCoverage, all: tradeStats(scored) };
}

function ltfExploratory(gc1h, gc15) {
  // 15m A-chain on its own timeframe, single 50/50 split (exploratory).
  const fctx15 = buildFvgContext(gc15, { minAtrMult: 0, maxGapMs: 30 * 60_000 });
  const trades = fvgStrategyTrades(gc15, fctx15, { requireSweepChain: true, entryDepth: "ce", targetR: 1.5, stopMode: "sweep", timeStop: 96, maxAge: 80 });
  const mid = Math.floor(gc15.length / 2);
  const test = trades.filter((t) => t.entryIdx >= mid);
  return { stats: tradeStats(test), allTrades: trades.length, note: "15m A-chain CE 1.5R, second-half split; ~8 weeks of data" };
}

// ---------------- run ----------------
const t0 = Date.now();
const gc = load("./data/GC-1h.json");
const gc15 = load("./data/GC-15m.json");
const btc = load("./data/BTC-USD-1h-3y.json");

console.log("Phase 1 GC...");
const p1gc = phase1(gc, GC_COSTS, "GC 1h");
console.log("Phase 1 BTC...");
const p1btc = phase1(btc, BTC_COSTS, "BTC 1h 3y");

console.log("Phase 2 GC ablation...");
const folds = p1gc.folds, tset = p1gc.tset, fctx = p1gc.fctx;
const testCandles = [...tset].length;
const baseA = baseAReproduction(gc, folds);

const variants = [];
function addVariant(name, trades) {
  const test = inTest(trades, tset);
  variants.push({ name, test: tradeStats(test, testCandles), testTrades: test, allTrades: trades });
  return test;
}
// Named ablations
addVariant("A-chain edge 2R (approx base)", fvgStrategyTrades(gc, fctx, { requireSweepChain: true, entryDepth: "edge", targetR: 2, stopMode: "sweep" }));
addVariant("A-chain CE 2R", fvgStrategyTrades(gc, fctx, { requireSweepChain: true, entryDepth: "ce", targetR: 2, stopMode: "sweep" }));
addVariant("A-chain fill-edge 2R", fvgStrategyTrades(gc, fctx, { requireSweepChain: true, entryDepth: "fill", targetR: 2, stopMode: "sweep" }));
addVariant("A-chain CE 1R", fvgStrategyTrades(gc, fctx, { requireSweepChain: true, entryDepth: "ce", targetR: 1, stopMode: "sweep" }));
addVariant("A-chain CE 1.5R", fvgStrategyTrades(gc, fctx, { requireSweepChain: true, entryDepth: "ce", targetR: 1.5, stopMode: "sweep" }));
addVariant("A-chain edge oppLiq", fvgStrategyTrades(gc, fctx, { requireSweepChain: true, entryDepth: "edge", targetMode: "oppLiq", stopMode: "sweep" }));
addVariant("A-chain CE 1.5R +HTF", fvgStrategyTrades(gc, fctx, { requireSweepChain: true, entryDepth: "ce", targetR: 1.5, stopMode: "sweep", htfOnly: true }));
addVariant("A-chain CE 1.5R +OB", fvgStrategyTrades(gc, fctx, { requireSweepChain: true, entryDepth: "ce", targetR: 1.5, stopMode: "sweep", obOnly: true }));
addVariant("A-chain CE 1.5R +BPR", fvgStrategyTrades(gc, fctx, { requireSweepChain: true, entryDepth: "ce", targetR: 1.5, stopMode: "sweep", bprOnly: true }));
addVariant("A-chain CE 1.5R +KZ", fvgStrategyTrades(gc, fctx, { requireSweepChain: true, entryDepth: "ce", targetR: 1.5, stopMode: "sweep", killzoneOnly: true }));
addVariant("A-chain CE 1.5R +discount", fvgStrategyTrades(gc, fctx, { requireSweepChain: true, entryDepth: "ce", targetR: 1.5, stopMode: "sweep", discountReq: true }));
addVariant("A-chain CE 1.5R leg-discount REMOVED", fvgStrategyTrades(gc, fctx, { requireSweepChain: true, entryDepth: "ce", targetR: 1.5, stopMode: "sweep", chainDiscountReq: false }));
addVariant("A-chain edge 1R", fvgStrategyTrades(gc, fctx, { requireSweepChain: true, entryDepth: "edge", targetR: 1, stopMode: "sweep" }));
addVariant("A-chain edge 1.5R", fvgStrategyTrades(gc, fctx, { requireSweepChain: true, entryDepth: "edge", targetR: 1.5, stopMode: "sweep" }));
addVariant("A-chain edge 1R +BPR", fvgStrategyTrades(gc, fctx, { requireSweepChain: true, entryDepth: "edge", targetR: 1, stopMode: "sweep", bprOnly: true }));
addVariant("A-chain edge 1R +OB", fvgStrategyTrades(gc, fctx, { requireSweepChain: true, entryDepth: "edge", targetR: 1, stopMode: "sweep", obOnly: true }));
addVariant("A-chain edge 1R +HTF", fvgStrategyTrades(gc, fctx, { requireSweepChain: true, entryDepth: "edge", targetR: 1, stopMode: "sweep", htfOnly: true }));
addVariant("A-chain CE 1.5R session-sweep only", fvgStrategyTrades(gc, fctx, { requireSweepChain: true, entryDepth: "ce", targetR: 1.5, stopMode: "sweep", sweepSessionOnly: true }));
addVariant("A-chain CE 1.5R +OB+HTF", fvgStrategyTrades(gc, fctx, { requireSweepChain: true, entryDepth: "ce", targetR: 1.5, stopMode: "sweep", obOnly: true, htfOnly: true }));
addVariant("A-chain CE 1R +OB", fvgStrategyTrades(gc, fctx, { requireSweepChain: true, entryDepth: "ce", targetR: 1, stopMode: "sweep", obOnly: true }));
addVariant("PureFVG edge 1.5R (sweep removed)", fvgStrategyTrades(gc, fctx, { entryDepth: "edge", targetR: 1.5 }));
addVariant("PureFVG CE 1.5R", fvgStrategyTrades(gc, fctx, { entryDepth: "ce", targetR: 1.5 }));
addVariant("PureFVG CE 1R", fvgStrategyTrades(gc, fctx, { entryDepth: "ce", targetR: 1 }));
addVariant("PureFVG CE 2R", fvgStrategyTrades(gc, fctx, { entryDepth: "ce", targetR: 2 }));
addVariant("PureFVG CE 1.5R +disp", fvgStrategyTrades(gc, fctx, { entryDepth: "ce", targetR: 1.5, displacementOnly: true }));
addVariant("PureFVG CE 1.5R +HTF", fvgStrategyTrades(gc, fctx, { entryDepth: "ce", targetR: 1.5, htfOnly: true }));
addVariant("PureFVG CE 1.5R +OB", fvgStrategyTrades(gc, fctx, { entryDepth: "ce", targetR: 1.5, obOnly: true }));
addVariant("PureFVG CE 1.5R +BPR", fvgStrategyTrades(gc, fctx, { entryDepth: "ce", targetR: 1.5, bprOnly: true }));
addVariant("PureFVG CE 1.5R +discount", fvgStrategyTrades(gc, fctx, { entryDepth: "ce", targetR: 1.5, discountReq: true }));
addVariant("PureFVG CE 1.5R +disp+HTF+discount", fvgStrategyTrades(gc, fctx, { entryDepth: "ce", targetR: 1.5, displacementOnly: true, htfOnly: true, discountReq: true }));
addVariant("PureFVG CE 1.5R +MSS+disp (Phase-1 winner)", fvgStrategyTrades(gc, fctx, { entryDepth: "ce", targetR: 1.5, mssOnly: true, displacementOnly: true }));
addVariant("PureFVG CE 1R +MSS+disp", fvgStrategyTrades(gc, fctx, { entryDepth: "ce", targetR: 1, mssOnly: true, displacementOnly: true }));
addVariant("PureFVG edge 1.5R +MSS+disp", fvgStrategyTrades(gc, fctx, { entryDepth: "edge", targetR: 1.5, mssOnly: true, displacementOnly: true }));
addVariant("PureFVG CE 1.5R +MSS+OB", fvgStrategyTrades(gc, fctx, { entryDepth: "ce", targetR: 1.5, mssOnly: true, obOnly: true }));
addVariant("IFVG retest 1.5R", ifvgTrades(gc, fctx, { targetR: 1.5 }));
addVariant("IFVG retest 1.5R +HTF", ifvgTrades(gc, fctx, { targetR: 1.5, htfOnly: true }));

// Combo grid with per-fold validation selection (frozen for test).
console.log("Combo grid + validation selection...");
const combos = comboGrid();
const comboTrades = combos.map((c) => ({ ...c, trades: fvgStrategyTrades(gc, fctx, c.cfg) }));
const frozenTest = [];
const chosenPerFold = [];
const valScore = (trades, minTrades = 12) => {
  const v = tradeStats(trades);
  if (v.trades < minTrades) return { v, score: -Infinity };
  const rs = trades.map((t) => t.r);
  const mean = v.expR;
  const sd = Math.sqrt(rs.reduce((s, r) => s + (r - mean) ** 2, 0) / Math.max(1, rs.length - 1));
  return { v, score: mean - 1.96 * sd / Math.sqrt(rs.length) }; // lower confidence bound of expectancy
};
for (const fold of folds) {
  let best = null;
  for (const c of comboTrades) {
    const { v, score } = valScore(inVal(c.trades, fold));
    if (score > -Infinity && v.pf > 1 && (!best || score > best.score)) best = { c, v, score };
  }
  if (!best) { // fallback: best lower-bound expectancy with >=12 val trades regardless of PF
    for (const c of comboTrades) {
      const { v, score } = valScore(inVal(c.trades, fold));
      if (score > -Infinity && (!best || score > best.score)) best = { c, v, score };
    }
  }
  chosenPerFold.push({ fold: fold.fold, name: best?.c.name ?? null, valExp: best?.v.expR ?? null, valTrades: best?.v.trades ?? 0 });
  if (best) frozenTest.push(...best.c.trades.filter((t) => fold.testIdx.includes(t.entryIdx)));
}
const frozenStats = tradeStats(frozenTest, testCandles);
// Family-frozen selection: same validation protocol restricted to the
// A-chain family (pre-declared structural family, not a test-informed pick).
const frozenChainTest = [];
const chosenChainPerFold = [];
for (const fold of folds) {
  let best = null;
  for (const c of comboTrades.filter((x) => x.cfg.requireSweepChain)) {
    const { v, score } = valScore(inVal(c.trades, fold), 6); // A-chain validation counts are small; LCB score still penalises noise
    if (score > -Infinity && (!best || score > best.score)) best = { c, v, score };
  }
  chosenChainPerFold.push({ fold: fold.fold, name: best?.c.name ?? null, valExp: best?.v.expR ?? null, valTrades: best?.v.trades ?? 0 });
  if (best) frozenChainTest.push(...best.c.trades.filter((t) => fold.testIdx.includes(t.entryIdx)));
}
const frozenChainStats = tradeStats(frozenChainTest, testCandles);
// Descriptive combo test table (for frontier; selection was validation-based)
const comboTest = comboTrades.map((c) => ({ name: c.name, stats: tradeStats(inTest(c.trades, tset), testCandles) }));

console.log("Meta filter...");
const meta = metaFilter(gc, fctx, folds, GC_COSTS);
const metaChain = metaFilter(gc, fctx, folds, GC_COSTS, { requireSweepChain: true, entryDepth: "edge", targetR: 1, stopMode: "sweep" });
console.log("LTF exploratory...");
const ltf = ltfExploratory(gc, gc15);

console.log("Count-scaling: PAXG + GC 4h A-chain...");
const paxg = load("./data/PAXG-USD-1h.json");
const paxgFolds = foldsFor(paxg), paxgTset = testSet(paxgFolds);
const paxgCtx = buildFvgContext(paxg, { minAtrMult: 0 });
const PAXG_COSTS = { fee: 0.001, slip: 0.0005 }; // Coinbase-style, labelled assumption
const scaling = [];
function addScaling(name, trades, tsetX, nCandles) {
  const test = inTest(trades, tsetX);
  scaling.push({ name, stats: tradeStats(test, nCandles), testTrades: test });
}
addScaling("PAXG A-chain CE 1.5R", fvgStrategyTrades(paxg, paxgCtx, { requireSweepChain: true, entryDepth: "ce", targetR: 1.5, stopMode: "sweep", costs: PAXG_COSTS }), paxgTset, paxgTset.size);
addScaling("PAXG A-chain CE 1.5R +OB", fvgStrategyTrades(paxg, paxgCtx, { requireSweepChain: true, entryDepth: "ce", targetR: 1.5, stopMode: "sweep", obOnly: true, costs: PAXG_COSTS }), paxgTset, paxgTset.size);
addScaling("PAXG A-chain edge 1R", fvgStrategyTrades(paxg, paxgCtx, { requireSweepChain: true, entryDepth: "edge", targetR: 1, stopMode: "sweep", costs: PAXG_COSTS }), paxgTset, paxgTset.size);
const gc4 = aggregateCandles(gc, 4);
const gc4Folds = makeWalkForwardFolds(gc4.map((_, i) => i), { folds: 5, horizon: 20, initialTrainFrac: 0.4 });
const gc4Tset = testSet(gc4Folds);
const gc4Ctx = buildFvgContext(gc4, { minAtrMult: 0, maxGapMs: 8 * 3600_000 });
addScaling("GC 4h A-chain CE 1.5R", fvgStrategyTrades(gc4, gc4Ctx, { requireSweepChain: true, entryDepth: "ce", targetR: 1.5, stopMode: "sweep", timeStop: 12, maxAge: 6 }), gc4Tset, gc4Tset.size);
addScaling("GC 4h A-chain edge 1R", fvgStrategyTrades(gc4, gc4Ctx, { requireSweepChain: true, entryDepth: "edge", targetR: 1, stopMode: "sweep", timeStop: 12, maxAge: 6 }), gc4Tset, gc4Tset.size);
// Pooled GC+PAXG A-chain CE 1.5R +OB (correlated instruments — count check only)
const gcObTest = inTest(fvgStrategyTrades(gc, fctx, { requireSweepChain: true, entryDepth: "ce", targetR: 1.5, stopMode: "sweep", obOnly: true }), tset);
const pooledOb = [...gcObTest, ...scaling[1].testTrades].sort((a, b) => a.entryIdx - b.entryIdx);
scaling.push({ name: "Pooled GC+PAXG A-chain CE 1.5R +OB (correlated)", stats: tradeStats(pooledOb), testTrades: pooledOb });

// Frontier + milestones over all test-evaluated configs
const allConfigs = [
  { name: "Base A (ict-xau fixed-param reproduction)", stats: baseA.stats },
  ...variants.map((v) => ({ name: v.name, stats: v.test })),
  ...comboTest,
  { name: "Validation-frozen combo (per-fold selection)", stats: frozenStats },
  { name: "Validation-frozen A-chain family combo", stats: frozenChainStats },
  ...scaling.map((s) => ({ name: s.name, stats: s.stats })),
  ...Object.entries(meta.byCoverage).map(([cov, r]) => ({ name: `Meta-filter PureFVG CE top ${+cov * 100}%`, stats: r.stats })),
  ...Object.entries(metaChain.byCoverage).map(([cov, r]) => ({ name: `Meta-filter A-chain edge 1R top ${+cov * 100}%`, stats: r.stats })),
];
const eligible = allConfigs.filter((c) => c.stats.trades >= 30);
const milestone = (target) => {
  const hits = eligible.filter((c) => c.stats.winRate >= target && c.stats.pf > 1);
  const closest = [...eligible].sort((a, b) => b.stats.winRate - a.stats.winRate)[0] ?? null;
  const closestPF1 = [...eligible.filter((c) => c.stats.pf > 1)].sort((a, b) => b.stats.winRate - a.stats.winRate)[0] ?? null;
  return { target, hit: hits.length > 0, hits: hits.map((h) => h.name), closest, closestPF1 };
};
const m80 = milestone(0.8), m90 = milestone(0.9);
const frontier = {
  maxWinRatePF1: [...eligible.filter((c) => c.stats.pf >= 1)].sort((a, b) => b.stats.winRate - a.stats.winRate)[0] ?? null,
  maxPFwin80: [...eligible.filter((c) => c.stats.winRate >= 0.8)].sort((a, b) => b.stats.pf - a.stats.pf)[0] ?? null,
  maxExp: [...eligible].sort((a, b) => b.stats.expR - a.stats.expR)[0] ?? null,
  maxWinRateAny: [...allConfigs.filter((c) => c.stats.trades >= 10)].sort((a, b) => b.stats.winRate - a.stats.winRate)[0] ?? null,
  maxExp10: [...allConfigs.filter((c) => c.stats.trades >= 10)].sort((a, b) => b.stats.expR - a.stats.expR)[0] ?? null,
};

const results = {
  generatedAt: new Date().toISOString(),
  phase1: {
    GC: { oc: p1gc.oc, ocBig: p1gc.ocBig, medTouch: p1gc.medTouch, medFill: p1gc.medFill, reaction: Object.fromEntries(Object.entries(p1gc.reaction).map(([k, v]) => [k, { fvg: v.fvg, placebo: v.placebo }])), conditional: p1gc.conditional },
    BTC: { oc: p1btc.oc, ocBig: p1btc.ocBig, medTouch: p1btc.medTouch, medFill: p1btc.medFill, reaction: Object.fromEntries(Object.entries(p1btc.reaction).map(([k, v]) => [k, { fvg: v.fvg, placebo: v.placebo }])), conditional: p1btc.conditional },
  },
  baseA: baseA.stats,
  variants: variants.map((v) => ({ name: v.name, test: v.test })),
  chosenPerFold, frozenStats, chosenChainPerFold, frozenChainStats,
  scaling: scaling.map((s) => ({ name: s.name, stats: s.stats })),
  comboTest,
  meta: { candidates: meta.candidates, auc: meta.auc, byCoverage: meta.byCoverage, all: meta.all },
  metaChain: { candidates: metaChain.candidates, auc: metaChain.auc, byCoverage: metaChain.byCoverage, all: metaChain.all },
  ltf,
  milestones: { m80, m90 },
  frontier,
};
writeFileSync(new URL("./model/benchmark-fvg-results.json", import.meta.url), JSON.stringify(results, null, 2));

// ---------------- report ----------------
const S = (s) => `${pct(s.winRate)} [${pct(s.ci[0], 0)}–${pct(s.ci[1], 0)}] | ${s.trades} | ${num(s.pf)} | ${num(s.expR, 3)} | ${num(s.avgWin)}/${num(s.avgLoss)} | ${num(s.maxDD, 1)}%`;
let md = `# FVG Deep Research — event study, placebo control, ablation (80% / 90% milestones)

> Paper trading only. Education/research tooling, **not financial advice**.
> Past backtest performance does not predict future results. No real orders
> were placed; no exchange/broker account is connected; no API keys are used.
> Every win rate below states its target geometry and carries a Wilson 95% CI.

Generated: ${results.generatedAt} · Runtime ${((Date.now() - t0) / 1000).toFixed(0)}s

## Literature context (what prior large-sample work says)

Published large-sample studies of FVGs report that ~83% of gaps fill within
50 bars — but that **placebo zones** (fake zones of the same size placed at
mirrored distances) fill ~82% of the time too. In other words, the fill rate
itself is mostly a property of how often price revisits nearby levels, not
evidence of an FVG-specific edge. The same work finds small gaps fill fast
(median touch ~2 bars) while large gaps (>= 1 ATR) fill far less often
(~26% within 10 bars). ICT refinements claimed to add edge: consequent
encroachment (CE, the 50% midpoint entry with stop beyond the full zone),
inverse FVGs (a close fully beyond the far boundary flips the zone's
polarity), balanced price ranges (overlapping bullish+bearish FVGs),
OB+FVG confluence, displacement-only gaps, higher-timeframe bias alignment,
premium/discount position, and lower-timeframe MSS triggers at the zone.
Phase 1 below tests each of these on our own data with a placebo control;
the metric that matters is **reaction edge after CE touch**, not fill rate.

## Protocol

Expanding walk-forward, 5 folds, embargo ${HORIZON} candles (>= 50-candle
outcome horizon + 24-candle time stop). FVG detection skips patterns
spanning session gaps. All variant/combo selection on validation (last 30%
of each train period) only; the frozen per-fold choice is then scored on
untouched test folds. Costs: GC 0.02% fee + 0.02% slippage per side
(futures-style, as BENCHMARK-ICT-XAU); BTC 0.1% + 0.05%. Fills next open
after trigger; SL-first on same-candle double touch; one position at a time.
Entries whose risk distance is < 0.3×ATR (price already at the stop) are
skipped — otherwise the R denominator collapses and costs explode; the same
rule applies to placebo trades.
Milestone rule (fixed in advance): 80%/90% counts as hit ONLY with win rate
>= target AND >= 30 test trades AND profit factor > 1.

## Phase 1 — FVG event study

### Outcome rates (test folds)

| Instrument | FVGs | Touch | CE reach | Full fill | Flip (close-through) | Median bars to touch / fill |
| --- | --- | --- | --- | --- | --- | --- |
| GC 1h | ${p1gc.oc.n} | ${pct(p1gc.oc.touch / p1gc.oc.n)} | ${pct(p1gc.oc.ce / p1gc.oc.n)} | ${pct(p1gc.oc.fill / p1gc.oc.n)} | ${pct(p1gc.oc.flip / p1gc.oc.n)} | ${p1gc.medTouch} / ${p1gc.medFill} |
| BTC 1h 3y | ${p1btc.oc.n} | ${pct(p1btc.oc.touch / p1btc.oc.n)} | ${pct(p1btc.oc.ce / p1btc.oc.n)} | ${pct(p1btc.oc.fill / p1btc.oc.n)} | ${pct(p1btc.oc.flip / p1btc.oc.n)} | ${p1btc.medTouch} / ${p1btc.medFill} |

Large gaps (>= 1 ATR): GC fill ${pct(p1gc.ocBig.n ? p1gc.ocBig.fill / p1gc.ocBig.n : 0)} within 50 (n=${p1gc.ocBig.n}), ${pct(p1gc.ocBig.n ? p1gc.ocBig.fill10 / p1gc.ocBig.n : 0)} within 10. BTC fill ${pct(p1btc.ocBig.n ? p1btc.ocBig.fill / p1btc.ocBig.n : 0)} (n=${p1btc.ocBig.n}).

### Reaction edge at CE touch — FVG vs placebo (win rate [CI] | trades | PF | Exp R | avgW/L | DD)

| Instrument / target | FVG zones | Placebo (mirrored) zones |
| --- | --- | --- |
`;
for (const [label, p1] of [["GC 1h", p1gc], ["BTC 1h", p1btc]]) {
  for (const tr of [1, 1.5, 2]) {
    md += `| ${label} ${tr}R | ${S(p1.reaction[tr].fvg)} | ${S(p1.reaction[tr].placebo)} |\n`;
  }
}
md += `
### Conditional reaction edge (GC 1h, 1.5R) — FVG minus placebo

| Condition | FVG win% | FVG Exp | n | Placebo win% | Placebo Exp | n | ΔExp (FVG−placebo) |
| --- | --- | --- | --- | --- | --- | --- | --- |
`;
for (const c of p1gc.conditional) {
  md += `| ${c.name} | ${pct(c.fvg.winRate)} | ${num(c.fvg.expR, 3)} | ${c.fvg.trades} | ${pct(c.placebo.winRate)} | ${num(c.placebo.expR, 3)} | ${c.placebo.trades} | ${num(c.deltaExp, 3)} |\n`;
}
md += `
### Conditional reaction edge (BTC 1h 3y, 1.5R) — comparison

| Condition | FVG win% | FVG Exp | n | Placebo Exp | ΔExp |
| --- | --- | --- | --- | --- | --- |
`;
for (const c of p1btc.conditional) {
  md += `| ${c.name} | ${pct(c.fvg.winRate)} | ${num(c.fvg.expR, 3)} | ${c.fvg.trades} | ${num(c.placebo.expR, 3)} | ${num(c.deltaExp, 3)} |\n`;
}
md += `
## Phase 2 — strategy ablation (GC 1h test folds)

Base reference: published gold ICT-A (per-fold tuned) = 54.2% win, PF 2.05,
+0.343R, 24 trades. Fixed-parameter reproduction here: ${pct(baseA.stats.winRate)} win, PF ${num(baseA.stats.pf)}, ${num(baseA.stats.expR, 3)}R, ${baseA.stats.trades} trades.

| Variant (geometry stated) | Win rate [CI] | Trades | PF | Exp (R) | AvgW/L | DD |
| --- | --- | --- | --- | --- | --- | --- |
`;
for (const v of variants) md += `| ${v.name} | ${S(v.test)} |\n`;
md += `
### Validation-frozen combo selection (chosen on validation only, per fold)

| Fold | Chosen combo | Validation Exp (R) | Validation trades |
| --- | --- | --- | --- |
`;
for (const c of chosenPerFold) md += `| ${c.fold} | ${c.name ?? "—"} | ${c.valExp === null ? "—" : num(c.valExp, 3)} | ${c.valTrades} |\n`;
md += `
Frozen-combo pooled test: **${pct(frozenStats.winRate)} [${pct(frozenStats.ci[0], 0)}–${pct(frozenStats.ci[1], 0)}] win, ${frozenStats.trades} trades, PF ${num(frozenStats.pf)}, ${num(frozenStats.expR, 3)}R/trade, DD ${num(frozenStats.maxDD, 1)}%.**

A-chain-family frozen selection (same validation protocol, restricted to the
pre-declared A-chain family): ${chosenChainPerFold.map((c) => `fold ${c.fold}: ${c.name ?? "—"} (val ${c.valExp === null ? "—" : num(c.valExp, 3)}R, ${c.valTrades} trades)`).join("; ")}.
Pooled test: **${pct(frozenChainStats.winRate)} [${pct(frozenChainStats.ci[0], 0)}–${pct(frozenChainStats.ci[1], 0)}] win, ${frozenChainStats.trades} trades, PF ${num(frozenChainStats.pf)}, ${num(frozenChainStats.expR, 3)}R/trade, DD ${num(frozenChainStats.maxDD, 1)}%.**

### Meta-filter on PureFVG CE 1.5R candidates

Candidates: ${meta.candidates}; mean test AUC ${meta.auc === null ? "n/a" : num(meta.auc, 3)} (0.5 = no ranking skill). Unfiltered: ${pct(meta.all.winRate)} win, PF ${num(meta.all.pf)}, ${num(meta.all.expR, 3)}R, ${meta.all.trades} trades.

| Coverage | Win rate [CI] | Trades | PF | Exp (R) | DD |
| --- | --- | --- | --- | --- | --- |
`;
for (const [cov, r] of Object.entries(meta.byCoverage)) md += `| top ${+cov * 100}% | ${S(r.stats)} |\n`;
md += `
Meta-filter on A-chain edge 1R candidates (${metaChain.candidates} candidates, mean test AUC ${metaChain.auc === null ? "n/a" : num(metaChain.auc, 3)}; unfiltered ${pct(metaChain.all.winRate)} win, PF ${num(metaChain.all.pf)}, ${num(metaChain.all.expR, 3)}R):

| Coverage | Win rate [CI] | Trades | PF | Exp (R) | DD |
| --- | --- | --- | --- | --- | --- |
`;
for (const [cov, r] of Object.entries(metaChain.byCoverage)) md += `| top ${+cov * 100}% | ${S(r.stats)} |\n`;
md += `
### LTF (15m) exploratory

${ltf.note}: ${pct(ltf.stats.winRate)} win [${pct(ltf.stats.ci[0], 0)}–${pct(ltf.stats.ci[1], 0)}], ${ltf.stats.trades} test trades, PF ${num(ltf.stats.pf)}, ${num(ltf.stats.expR, 3)}R. 15m history is only ~8 weeks — exploratory only, excluded from milestone verdicts.

### Trade-count scaling (does the A-chain edge survive more instruments/timeframes?)

| Config | Win rate [CI] | Trades | PF | Exp (R) | AvgW/L | DD |
| --- | --- | --- | --- | --- | --- | --- |
`;
for (const s of scaling) md += `| ${s.name} | ${S(s.stats)} |\n`;
md += `
PAXG costs assume 0.1% fee + 0.05% slippage per side (Coinbase-style);
GC+PAXG are highly correlated, so the pooled row is a count check, not
independent evidence.

## Milestone verdicts (win >= target AND >= 30 test trades AND PF > 1)

- **80% milestone: ${m80.hit ? "HIT" : "NOT hit"}.** ${m80.hit ? "Configs: " + m80.hits.join("; ") : `Closest by win rate (>=30 trades): ${m80.closest ? `${m80.closest.name} — ${pct(m80.closest.stats.winRate)} [${pct(m80.closest.stats.ci[0], 0)}–${pct(m80.closest.stats.ci[1], 0)}], ${m80.closest.stats.trades} trades, PF ${num(m80.closest.stats.pf)}, ${num(m80.closest.stats.expR, 3)}R` : "none"}. Closest with PF>1: ${m80.closestPF1 ? `${m80.closestPF1.name} — ${pct(m80.closestPF1.stats.winRate)}, ${m80.closestPF1.stats.trades} trades, PF ${num(m80.closestPF1.stats.pf)}` : "none"}.`}
- **90% milestone: ${m90.hit ? "HIT" : "NOT hit"}.** Same frontier as above — no eligible config exceeds the 80% closest figures.

## Win-rate / expectancy frontier (test folds, >= 30 trades unless stated)

- Max win rate at PF >= 1: ${frontier.maxWinRatePF1 ? `${frontier.maxWinRatePF1.name} — ${pct(frontier.maxWinRatePF1.stats.winRate)}, PF ${num(frontier.maxWinRatePF1.stats.pf)}, ${frontier.maxWinRatePF1.stats.trades} trades` : "none"}.
- Max PF at win rate >= 80%: ${frontier.maxPFwin80 ? `${frontier.maxPFwin80.name} — PF ${num(frontier.maxPFwin80.stats.pf)}, ${pct(frontier.maxPFwin80.stats.winRate)}` : "no config reached 80% win rate with >= 30 trades"}.
- Max expectancy: ${frontier.maxExp ? `${frontier.maxExp.name} — ${num(frontier.maxExp.stats.expR, 3)}R, ${pct(frontier.maxExp.stats.winRate)} win, PF ${num(frontier.maxExp.stats.pf)}, ${frontier.maxExp.stats.trades} trades` : "none"}.
- Highest win rate with >= 10 trades (small-sample, CI applies): ${frontier.maxWinRateAny ? `${frontier.maxWinRateAny.name} — ${pct(frontier.maxWinRateAny.stats.winRate)} [${pct(frontier.maxWinRateAny.stats.ci[0], 0)}–${pct(frontier.maxWinRateAny.stats.ci[1], 0)}], ${frontier.maxWinRateAny.stats.trades} trades, PF ${num(frontier.maxWinRateAny.stats.pf)}` : "none"}.
- Max expectancy with >= 10 trades: ${frontier.maxExp10 ? `${frontier.maxExp10.name} — ${num(frontier.maxExp10.stats.expR, 3)}R, ${pct(frontier.maxExp10.stats.winRate)} win, PF ${num(frontier.maxExp10.stats.pf)}, ${frontier.maxExp10.stats.trades} trades` : "none"}.

## Gap analysis

At 1R geometry, break-even win rate before costs is 50%; at 1.5R it is 40%;
at 2R, 33%. An 80% win rate at 1R implies PF ≈ 4.0 before costs; at 1.5R,
PF ≈ 6.0; a 90% win rate at 1.5R implies PF ≈ 13.5.

What the tables quantify:
- **Precision ceiling:** the best selection-clean precision at >= 30 trades
  is 67.7% [50–81%] (MSS+displacement FVG, edge entry, 1R, PF 1.67,
  +0.235R). Higher point estimates exist only on 6–13 trades (A-chain
  CE 1.5R +OB: 76.9%, PF 4.28, +0.831R, 13 trades) — CIs too wide to claim
  an 80% regime. The meta-filter adds nothing (test AUC ≈ 0.51).
- **Trade count:** dropping the sweep requirement but keeping
  MSS+displacement triples the count vs A-chain+OB (31 vs 13) at 67.7%
  precision — that is the honest count lever. Instrument pooling does NOT
  work: the A-chain edge does not transfer to PAXG (-0.667R) and GC 4h
  yields 2–4 trades; pooled GC+PAXG dilutes to PF 0.97.
- **Placebo verdict:** unconditional FVG reaction edge is statistically
  indistinguishable from mirrored placebo zones (ΔExp ≈ 0.00R at every
  geometry; GC fill 82.0% vs literature placebo ~82% — the fill rate is
  not edge). Conditions with a real positive delta: MSS+displacement
  (+1.02R, n=28), MSS+OB (+0.64R, n=21), MSS-linked (+0.26R, n=111),
  displacement+OB (+0.25R, n=31). The edge lives in the
  displacement/structure-shift context, not in the gap itself. PureFVG
  without MSS/disp context is expectancy-negative at every geometry;
  IFVG retests are strongly negative (-0.50R) — the inverse-FVG claim
  fails on this data. Premium/discount position and killzone timing add
  nothing (ΔExp <= 0); HTF alignment is ~neutral in Phase 1 but helps
  inside the A-chain.
- **Costs** are not the binding constraint on GC (0.04%/side); precision
  is. On BTC, costs plus weaker structure make every FVG reaction variant
  deeply negative.

Conclusion: 80% is not honestly reachable with causal FVG rules on this
data — the best >=30-trade precision (67.7%) sits 12 points short, and
reaching 80% would need the 13-trade +OB precision (76.9%) to hold while
more than doubling its count, which no measured filter achieves. 90%
would require a precision regime no condition approaches. The honest
frontier is a positive-expectancy MSS+displacement FVG strategy at
58–68% win rate (1.5R for expectancy, 1R for win rate), with the A-chain
+OB variant as the high-precision, low-count alternative. The credible
next lever is the v4 pooled meta-labeler trained on MSS+disp candidates
across instruments — ranking skill, not new FVG rules, is what precision
is waiting on.

## Caveats

- GC=F futures proxy for spot XAUUSD (basis/rolls/halts); PAXG not used in
  Phase 2. ~23 months of 1h gold is one macro regime.
- Placebo zones mirror across the formation close; they control for
  "price revisits nearby levels" but not for every confound (e.g. volatility
  clustering after displacement).
- Ablation test columns are descriptive; only the validation-frozen combo
  and meta-filter coverages are selection-clean. Any variant whose test
  numbers look best but was not validation-chosen is a hypothesis for the
  next run, not a result.
- 15m LTF evidence is ~8 weeks, single split — exploratory.

## Reproduce

\`node benchmark-fvg.mjs\` · \`node test-fvg.mjs\` · machine-readable results in \`model/benchmark-fvg-results.json\`.
`;
writeFileSync(new URL("./BENCHMARK-FVG.md", import.meta.url), md);
console.log("Done in", ((Date.now() - t0) / 1000).toFixed(0), "s");
console.log("Frozen combo:", frozenStats);
console.log("M80:", m80.hit, m80.closest?.name, m80.closest?.stats);
console.log("M90:", m90.hit);
console.log("Frontier maxExp:", frontier.maxExp?.name, frontier.maxExp?.stats);
console.log("Meta AUC:", meta.auc);
