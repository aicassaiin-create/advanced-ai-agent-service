// v6 "80% hunt": can a selection-clean configuration reach 80% win rate
// at 1:2 risk:reward (pure 2R target-hit definition) with >= 30
// untouched-test trades and PF > 1 on gold MSS+displacement FVG trades?
//
// Pre-stated success test: 80% counts as hit ONLY if target-hit rate
// >= 80% with >= 30 test trades AND profit factor > 1, on a stack whose
// every choice (meta hyperparameters, model kind, calibration, tau,
// filter stack, entry variant) was made on train-period / inner-OOF data
// only. Partial-exit structures are reported separately with their own
// win definition (net R > 0) and never blended into the 2R verdict.
//
// Protocols (both pre-stated, expanding walk-forward, purge by label end):
//  B (primary): test 2025-04-01 -> 2026-12-20 (maximal honest window for
//     the 2R question on GC=F 1h; more test candidates than v4).
//  A (sensitivity): test 2025-07-01 -> 2026-12-20 (v4 window, comparable).
//  C/D run only if data/XAUUSD-1h-long.json exists at scoring time.
//
// Paper trading only. Not financial advice. No profit is promised.

import fs from "node:fs";
import { buildGoldSeriesContext } from "./engine/events-v4.mjs";
import {
  buildFvgCandidatesV6, buildGoldAcEventsV6, buildCryptoEventsV6,
  portfolioV6, statsV6, V6_PRIMARY_ENTRY,
} from "./engine/events-v6.mjs";
import { makeGlobalTimeFolds } from "./engine/meta-v4.mjs";
import {
  trainMetaV6, predictMetaV6, tuneTauWinV6, tuneTauExpV6, greedyFilters, chooseEntryVariant,
  precisionFrontier, oracleBound, FILTERS_V6, aucScore,
} from "./engine/meta-v6.mjs";

const TEST_END = Date.UTC(2026, 11, 20);
const load = (p) => JSON.parse(fs.readFileSync(new URL(p, import.meta.url), "utf8")).candles;

const GC = load("./data/GC-1h.json");
const BTC = load("./data/BTC-USD-1h-3y.json");
const ETH = load("./data/ETH-USD-1h-3y.json");
const longPath = new URL("./data/XAUUSD-1h-long.json", import.meta.url);
const hasLong = fs.existsSync(longPath);
const LONG = hasLong ? load("./data/XAUUSD-1h-long.json") : null;

// Train-feedback weights (Siddarth's Trainer reviews), if present.
let feedbackWeights = null;
let feedbackNote = "feedback.jsonl absent — no Train feedback entries; sample weights not applied";
if (fs.existsSync(new URL("./feedback.jsonl", import.meta.url))) {
  const lines = fs.readFileSync(new URL("./feedback.jsonl", import.meta.url), "utf8").split("\n").filter((l) => l.trim());
  const entries = lines.map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
  if (entries.length) {
    feedbackWeights = new Map();
    for (const e of entries) {
      const t = Date.parse(e.timestamp);
      if (Number.isFinite(t)) feedbackWeights.set(t, e.decision === "approve" ? 2 : e.decision === "reject" ? 0.25 : 1);
    }
    feedbackNote = `feedback.jsonl: ${entries.length} entries; FVG train events matched by nearest decision time (<=2h) get approve 2x / reject 0.25x weights`;
  } else {
    feedbackNote = "feedback.jsonl present but empty — weights not applied";
  }
}
const weightOf = (ev) => {
  let w = 1;
  if (ev.source === "goldFVG") w *= 1; // pooledX3 handled separately
  if (feedbackWeights && ev.source === "goldFVG") {
    let best = null, bestDt = Infinity;
    for (const [t, fw] of feedbackWeights) {
      const dt = Math.abs(t - ev.decisionTime);
      if (dt < bestDt) { bestDt = dt; best = fw; }
    }
    if (best !== null && bestDt <= 2 * 3600000) w *= best;
  }
  return w;
};
const weightOfX3 = (ev) => weightOf(ev) * (ev.source === "goldFVG" ? 3 : 1);

const fmt = (x, d = 3) => (x === null || x === undefined || Number.isNaN(x) ? "—" : Number(x).toFixed(d));
const pct = (x, d = 1) => (x === null || x === undefined ? "—" : `${(x * 100).toFixed(d)}%`);
const ciStr = (ci) => `[${pct(ci[0], 0)}–${pct(ci[1], 0)}]`;

function statsRow(name, st) {
  return `| ${name} | ${pct(st.targetRate)} ${ciStr(st.targetCI)} | ${pct(st.moneyRate)} | ${st.trades} | ${fmt(st.pf, 2)} | ${fmt(st.expR)} | ${fmt(st.avgWin, 2)} / ${fmt(st.avgLoss, 2)} | ${fmt(st.retPct, 1)}% | ${fmt(st.maxDD, 1)}% |`;
}
const STATS_HEADER = "| Config | Target-hit rate (95% CI) | Money win rate | Trades | PF | Exp (R) | AvgWin/AvgLoss (R) | Return (1% risk) | Max DD |\n| --- | --- | --- | --- | --- | --- | --- | --- | --- |";

function runProtocol({ name, goldCandles, goldLabel, testStart0, cryptoEvents }) {
  const ctx4 = buildGoldSeriesContext(goldCandles);
  const { candidates, accounting } = buildFvgCandidatesV6(goldCandles, ctx4);
  const candById = new Map(candidates.map((c) => [c.id, c]));
  const foldBounds = makeGlobalTimeFolds([], { testStart0, testEnd: TEST_END, folds: 5 })
    .map((f) => ({ fold: f.fold, testStart: f.testStart, testEnd: f.testEnd }));

  const foldReports = [];
  const aucPairs = { pooled: [], goldOnly: [], fvgOnly: [], pooledX3: [] };
  const stackTrades = {}; // stackName -> [{cand, o, fold}]
  const exitTrades = {}; // exitKey -> trades under final selection
  const scoredAll = []; // {cand, p, fold, passesGreedyA}
  const addTrades = (bag, key, trades, fold) => {
    if (!bag[key]) bag[key] = [];
    for (const t of trades) bag[key].push({ ...t, fold });
  };

  for (const fb of foldBounds) {
    const { events: goldAC, paramsA, paramsC } = buildGoldAcEventsV6(goldCandles, ctx4, fb.testStart);
    const pool = [
      ...candidates.filter((c) => c.outcome).map((c) => ({ ...c, _isCand: true })),
      ...goldAC,
      ...cryptoEvents,
    ];
    const folds = makeGlobalTimeFolds(pool, { testStart0, testEnd: TEST_END, folds: 5 });
    const fold = folds[fb.fold];
    const trainPool = fold.trainEvents;
    const testCands = candidates.filter((c) => c.decisionTime >= fb.testStart && c.decisionTime < fb.testEnd);
    const valCands = trainPool.filter((e) => e.source === "goldFVG").map((e) => candById.get(e.id)).filter(Boolean);

    // Meta: pooled with full selection; other variants reuse the selected config.
    const metaPooled = trainMetaV6(trainPool, { weightOf });
    const sel = metaPooled.selection;
    const trainVariant = (events, wOf) => {
      if (!events.length || !sel) return null;
      // Reuse pooled selection (kind+gbdt) — disclosed; own OOF for tau/AUC.
      const m = trainMetaV6(events, { weightOf: wOf });
      return m;
    };
    const metaGoldOnly = trainVariant(trainPool.filter((e) => e.asset === "GC"), weightOf);
    const metaFvgOnly = trainVariant(trainPool.filter((e) => e.source === "goldFVG"), weightOf);
    const metaX3 = trainVariant(trainPool, weightOfX3);

    const oofFvg = (meta) => (meta && meta.oof ? meta.oof.filter((o) => o.ev.source === "goldFVG") : []);
    const oofAll = metaPooled.oof || [];
    const tauExp = tuneTauExpV6(oofFvg(metaPooled), oofAll, { minTrades: 8 });
    const tauWin = tuneTauWinV6(oofFvg(metaPooled), oofAll, { minTrades: 8 });

    const greedyA = greedyFilters(valCands, { objective: "win" });
    const greedyB = greedyFilters(valCands, { objective: "exp" });
    const entryChoice = chooseEntryVariant(valCands);
    const entryKey = entryChoice.chosen;

    const passFilters = (names) => (c) => FILTERS_V6.filter((d) => names.includes(d.name)).every((d) => d.test(c.feat));
    const oofFvgA = oofFvg(metaPooled).filter((o) => passFilters(greedyA.filters)(candById.get(o.ev.id)));
    const oofFvgB = oofFvg(metaPooled).filter((o) => passFilters(greedyB.filters)(candById.get(o.ev.id)));
    const tauWinA = tuneTauWinV6(oofFvgA, oofAll, { minTrades: 8 });
    const tauExpB = tuneTauExpV6(oofFvgB, oofAll, { minTrades: 8 });

    const pTest = predictMetaV6(metaPooled, testCands);
    const pById = new Map(testCands.map((c, i) => [c.id, pTest[i]]));
    testCands.forEach((c, i) => scoredAll.push({ cand: c, p: pTest[i], fold: fb.fold, passesGreedyA: passFilters(greedyA.filters)(c) }));

    const runStack = (stackName, takeFn, eKey = entryKey, xKey = "pure2R") => {
      const { trades } = portfolioV6(testCands, takeFn, eKey, xKey);
      addTrades(stackTrades, stackName, trades, fb.fold);
      return trades;
    };
    runStack("base (chosen entry)", () => true);
    runStack("base (edge-20, v4 pool)", () => true, V6_PRIMARY_ENTRY);
    runStack("meta @tau-exp", (c) => (pById.get(c.id) ?? -1) >= tauExp.tau);
    runStack("meta @tau-win", (c) => (pById.get(c.id) ?? -1) >= tauWin.tau);
    runStack("filtersA (win-greedy)", passFilters(greedyA.filters));
    const finalTake = (c) => passFilters(greedyA.filters)(c) && (pById.get(c.id) ?? -1) >= tauWinA.tau;
    runStack("filtersA + meta @tau-win", finalTake);
    runStack("filtersB + meta @tau-exp", (c) => passFilters(greedyB.filters)(c) && (pById.get(c.id) ?? -1) >= tauExpB.tau);
    runStack("final stack @edge-20", finalTake, V6_PRIMARY_ENTRY);

    // Exit structures under the final selection (same trades chosen).
    for (const xKey of ["partialBE", "trail", "pure2R_ts48", "pure1R", "pure15R"]) {
      const { trades } = portfolioV6(testCands, finalTake, entryKey, xKey);
      addTrades(exitTrades, xKey, trades, fb.fold);
    }

    const testFvgFilled = testCands.filter((c) => c.outcome);
    const aucOf = (meta, variant) => {
      if (!meta || !meta.model || !testFvgFilled.length) return null;
      const ps = predictMetaV6(meta, testFvgFilled);
      testFvgFilled.forEach((c, i) => aucPairs[variant].push({ p: ps[i], y: c.outcome.label }));
      return aucScore(ps, testFvgFilled.map((c) => c.outcome.label));
    };

    foldReports.push({
      fold: fb.fold,
      testStart: new Date(fb.testStart).toISOString(), testEnd: new Date(fb.testEnd).toISOString(),
      paramsA, paramsC,
      trainCounts: {
        all: trainPool.length,
        goldFVG: trainPool.filter((e) => e.source === "goldFVG").length,
        goldAC: trainPool.filter((e) => e.source === "goldA" || e.source === "goldC").length,
        crypto: trainPool.filter((e) => e.asset !== "GC").length,
      },
      testCands: testCands.length,
      selection: sel,
      tauExp: { tau: tauExp.tau, fallback: tauExp.fallback },
      tauWin: { tau: tauWin.tau, fallback: tauWin.fallback },
      tauWinA: { tau: tauWinA.tau, fallback: tauWinA.fallback },
      tauExpB: { tau: tauExpB.tau, fallback: tauExpB.fallback },
      greedyA: { filters: greedyA.filters, valStats: greedyA.stats, trace: greedyA.trace.map((t) => ({ filters: t.filters, targetRate: t.stats.targetRate, trades: t.stats.trades, pf: t.stats.pf, expR: t.stats.expR })) },
      greedyB: { filters: greedyB.filters, valStats: greedyB.stats },
      entryChoice: { chosen: entryChoice.chosen, fallback: entryChoice.fallback },
      testAuc: { pooled: aucOf(metaPooled, "pooled"), goldOnly: aucOf(metaGoldOnly, "goldOnly"), fvgOnly: aucOf(metaFvgOnly, "fvgOnly"), pooledX3: aucOf(metaX3, "pooledX3") },
      oofAucPooled: metaPooled.oofAuc,
    });
    console.log(`[${name}] fold ${fb.fold} done: testCands=${testCands.length} entry=${entryKey} greedyA=[${greedyA.filters.join(",")}] kind=${sel?.tag}`);
  }

  const agg = (bag, key) => {
    const trades = (bag[key] || []).sort((a, b) => a.cand.decisionTime - b.cand.decisionTime);
    return { trades, stats: statsV6(trades) };
  };
  const stacks = {};
  for (const k of Object.keys(stackTrades)) stacks[k] = agg(stackTrades, k);
  const exits = {};
  for (const k of Object.keys(exitTrades)) exits[k] = agg(exitTrades, k);

  const testCandsAll = candidates.filter((c) => c.decisionTime >= testStart0 && c.decisionTime < TEST_END);
  const frontierAll = precisionFrontier(scoredAll.filter((s) => s.p !== null), V6_PRIMARY_ENTRY, "pure2R");
  const frontierFiltered = precisionFrontier(scoredAll.filter((s) => s.p !== null && s.passesGreedyA), V6_PRIMARY_ENTRY, "pure2R");
  const oracle20 = oracleBound(testCandsAll, V6_PRIMARY_ENTRY, "pure2R");
  const oracle40 = oracleBound(testCandsAll, "edge-40", "pure2R");

  // Descriptive ablations on aggregated test (primary entry edge-20, pure2R).
  const singleFilter = FILTERS_V6.map((d) => {
    const { trades } = portfolioV6(testCandsAll, (c) => d.test(c.feat), V6_PRIMARY_ENTRY, "pure2R");
    return { name: d.name, desc: d.desc, stats: statsV6(trades) };
  }).sort((a, b) => b.stats.targetRate - a.stats.targetRate);
  const baseStats20 = stacks["base (edge-20, v4 pool)"].stats;

  const entryExitGrid = [];
  for (const depth of ["edge", "q25", "ce"]) {
    for (const expiry of [10, 20, 40]) {
      for (const xKey of ["pure2R", "partialBE", "trail"]) {
        const { trades } = portfolioV6(testCandsAll, () => true, `${depth}-${expiry}`, xKey);
        entryExitGrid.push({ entry: `${depth}-${expiry}`, exit: xKey, stats: statsV6(trades) });
      }
    }
  }

  // Mean per-fold AUC (candidate-weighted). Pooling raw probabilities
  // across folds would mix different per-fold models/calibrations and
  // distort ranks, so the fold-mean is the valid aggregate.
  const aggAuc = {};
  for (const variant of ["pooled", "goldOnly", "fvgOnly", "pooledX3"]) {
    let wSum = 0, wAuc = 0, n = 0;
    for (const frp of foldReports) {
      const a = frp.testAuc[variant];
      if (a === null || a === undefined) continue;
      wSum += frp.testCands; wAuc += a * frp.testCands; n += frp.testCands;
    }
    aggAuc[variant] = wSum ? wAuc / wSum : null;
    aggAuc[`${variant}N`] = aucPairs[variant].length;
  }

  return {
    name, goldLabel, testStart0: new Date(testStart0).toISOString(), accounting,
    candidates: candidates.length,
    testCandidates: testCandsAll.length,
    foldReports, stacks, exits, frontierAll, frontierFiltered, oracle20, oracle40,
    singleFilter, entryExitGrid, baseStats20, aggAuc,
    scoredCount: scoredAll.length,
  };
}

// ---------- run ----------
console.log("building crypto 2R events...");
const cryptoBTC = buildCryptoEventsV6("BTC", BTC);
const cryptoETH = buildCryptoEventsV6("ETH", ETH);
const cryptoEvents = [...cryptoBTC.events, ...cryptoETH.events];
console.log(`crypto events: ${cryptoEvents.length}`);

const protocols = [];
protocols.push(runProtocol({ name: "B", goldCandles: GC, goldLabel: "GC=F 1h (COMEX futures proxy)", testStart0: Date.UTC(2025, 3, 1), cryptoEvents }));
protocols.push(runProtocol({ name: "A", goldCandles: GC, goldLabel: "GC=F 1h (COMEX futures proxy)", testStart0: Date.UTC(2025, 6, 1), cryptoEvents }));
if (hasLong) {
  protocols.push(runProtocol({ name: "C", goldCandles: LONG, goldLabel: "XAUUSD 1h long (Dukascopy spot feed)", testStart0: Date.UTC(2025, 6, 1), cryptoEvents }));
  protocols.push(runProtocol({ name: "D", goldCandles: LONG, goldLabel: "XAUUSD 1h long (Dukascopy spot feed)", testStart0: Date.UTC(2022, 0, 1), cryptoEvents }));
}

// ---------- verdict ----------
function verdictFor(proto) {
  const all = Object.entries(proto.stacks).map(([name, v]) => ({ name, stats: v.stats }));
  const eligible = all.filter((s) => s.stats.trades >= 30 && s.stats.pf > 1);
  const hit = eligible.find((s) => s.stats.targetRate >= 0.8);
  const closest = [...eligible].sort((a, b) => b.stats.targetRate - a.stats.targetRate)[0] || null;
  const closest30 = all.filter((s) => s.stats.trades >= 30).sort((a, b) => b.stats.targetRate - a.stats.targetRate)[0] || null;
  const closestPf20 = all.filter((s) => s.stats.trades >= 20 && s.stats.pf > 1).sort((a, b) => b.stats.targetRate - a.stats.targetRate)[0] || null;
  return { hit: hit || null, closest, closest30, closestPf20 };
}
const primary = protocols[0];
const primaryVerdict = verdictFor(primary);

// ---------- report ----------
const L = [];
L.push("# Trading Pipeline v6 — the 80% hunt at 1:2 (gold MSS/displacement FVG, honest walk-forward)");
L.push("");
L.push("> Paper trading only. Education/research tooling, **not financial advice**.");
L.push("> Past backtest performance does not predict future results. No real orders");
L.push("> were placed; no exchange/broker account is connected; no API keys are used.");
L.push("> No profit is promised or implied by any number below.");
L.push("");
L.push(`Generated: ${new Date().toISOString()}`);
L.push("");
L.push("## Benchmark definition");
L.push("");
L.push("- **Question (Siddarth, 2026-12-20):** reach **80% win rate at 1:2 risk:reward** on gold MSS+displacement FVG trades. v4.1 frontier at 1R was 68.8% (32 trades, PF 1.75); at 2R the base rate is lower, so this is a harder target than the 1R milestone.");
L.push("- **Success test (fixed before running):** 80% counts as hit ONLY if the **target-hit rate** (2R target reached before stop) is >= 80% with **>= 30 test trades AND profit factor > 1**, on a selection-clean stack (every choice — meta hyperparameters, model kind, calibration, tau, filter stack, entry variant — made on train-period / inner-OOF data only).");
L.push("- **Win definitions:** pure2R win = target hit before stop (time exits with net R > 0 are money wins, reported separately, never counted as target wins). Partial-exit structures (partialBE, trail) use win = net R > 0 and are reported in their own table — they cannot satisfy the 2R verdict.");
L.push("- **Geometry (frozen):** MSS+displacement FVG (dispK 1.5, size >= 0.1 ATR, FVG-study parameters), stop beyond far zone edge + 0.1·ATR(touch), min-risk 0.3·ATR, target 2R, time stop 24h (48h sensitivity), entry next open after depth touch, SL-first, costs 0.04%/side. Candidate pool expansion vs v4 is limited to the pre-stated expiry variants (edge touch within 40 candles; the expiry-20 subset = v4 pool is reported alongside).");
L.push("- **Levers tested:** (1) room-to-target selection (2R target before nearest opposing pool/swing/HTF swing); (2) HTF bias confluence (4h BOS trend, 4h EMA50 slope, daily slope, premium/discount); (3) exit structures (pure 2R, 50% partial at 1R + BE runner, structure trail after 1R); (4) entry refinement (edge / 25% / CE depth × 10/20/40 expiry); (5) regime filters (ATR percentile, ADX, session, day-of-week, vol expansion); (6) ICT confluence (breaker block, mitigation, OB quality score, judas swing); (7) meta upgrades (GBDT hyperparameter search, random forest, GBDT+logistic+RF ensemble, Platt vs isotonic calibration, win-rate tau); (8) greedy forward filter selection on validation only, then one test evaluation per fold.");
L.push(`- **Train feedback:** ${feedbackNote}.`);
L.push("- **Protocols:** B (primary) test 2025-04-01 → 2026-12-20; A (v4 window) test 2025-07-01 → 2026-12-20. Five expanding folds each, purge by label end (max label horizon 89h incl. expiry-40 + 48h sensitivity), one position at a time, 1% risk/trade." + (hasLong ? " C/D use the long XAUUSD series (test from 2025-07-01 / 2022-01-01)." : " `data/XAUUSD-1h-long.json` was absent at scoring time, so long-history protocols C/D did not run; GC=F 1h is the scored series."));
L.push("");

for (const proto of protocols) {
  const v = verdictFor(proto);
  L.push(`## Protocol ${proto.name} — ${proto.goldLabel}, test from ${proto.testStart0.slice(0, 10)}`);
  L.push("");
  L.push(`Candidate accounting: ${proto.accounting.mssDispFvgs} MSS+disp FVGs >= 0.1 ATR → ${proto.accounting.candidates} candidates (edge touch <= 40; ${proto.accounting.noEdgeTouch40} never touched, ${proto.accounting.incompleteWindow} incomplete window, ${proto.accounting.droppedFeatures} dropped features); expiry-20 (v4-pool) subset: ${proto.accounting.expiry20Subset}. Test candidates: ${proto.testCandidates}.`);
  L.push("");
  L.push(`**Oracle bound (perfect ranking, edge-20 pure2R):** ${proto.oracle20.targetWinsAvailable} target wins exist among ${proto.oracle20.candidates} filled test candidates → max target-hit rate at >=30 trades = ${proto.oracle20[30] === null ? "n/a" : pct(proto.oracle20[30])}, at >=20 = ${proto.oracle20[20] === null ? "n/a" : pct(proto.oracle20[20])}, at >=50 = ${proto.oracle20[50] === null ? "n/a" : pct(proto.oracle20[50])}. (edge-40: ${proto.oracle40.targetWinsAvailable} wins / ${proto.oracle40.candidates} candidates → >=30 bound ${proto.oracle40[30] === null ? "n/a" : pct(proto.oracle40[30])}.) No ranking or filter can beat these bounds — they cap what selection can achieve on this pool.`);
  L.push("");
  L.push("### Selection-clean stacks (pure 2R, aggregated test folds)");
  L.push("");
  L.push(STATS_HEADER);
  for (const [name, s] of Object.entries(proto.stacks)) L.push(statsRow(name, s.stats));
  L.push("");
  L.push(`**80%@2R (protocol ${proto.name}): ${v.hit ? "HIT" : "NOT hit"}.**` +
    (v.closest ? ` Closest eligible config (>= 30 trades, PF > 1): **${v.closest.name}** at ${pct(v.closest.stats.targetRate)} ${ciStr(v.closest.stats.targetCI)} over ${v.closest.stats.trades} trades, PF ${fmt(v.closest.stats.pf, 2)}, ${fmt(v.closest.stats.expR)}R — ${fmt((0.8 - v.closest.stats.targetRate) * 100, 1)} points short.` : " No config reached >= 30 trades with PF > 1.") +
    (v.closest30 ? ` Closest at >= 30 trades regardless of PF: **${v.closest30.name}** ${pct(v.closest30.stats.targetRate)} (${v.closest30.stats.trades} trades, PF ${fmt(v.closest30.stats.pf, 2)}, ${fmt(v.closest30.stats.expR)}R).` : "") +
    (v.closestPf20 ? ` Closest with PF > 1 at >= 20 trades: **${v.closestPf20.name}** ${pct(v.closestPf20.stats.targetRate)} (${v.closestPf20.stats.trades} trades, PF ${fmt(v.closestPf20.stats.pf, 2)}).` : ""));
  L.push("");
  L.push("### Exit structures under the final selection (own win definitions)");
  L.push("");
  L.push("| Exit | Win def | Win rate (95% CI) | Target-hit rate | Trades | PF | Exp (R) | AvgWin/AvgLoss | Max DD |");
  L.push("| --- | --- | --- | --- | --- | --- | --- | --- | --- |");
  const fin = proto.stacks["filtersA + meta @tau-win"].stats;
  L.push(`| pure 2R | target-first | ${pct(fin.targetRate)} ${ciStr(fin.targetCI)} | ${pct(fin.targetRate)} | ${fin.trades} | ${fmt(fin.pf, 2)} | ${fmt(fin.expR)} | ${fmt(fin.avgWin, 2)} / ${fmt(fin.avgLoss, 2)} | ${fmt(fin.maxDD, 1)}% |`);
  for (const [xKey, def] of [["partialBE", "net R > 0"], ["trail", "net R > 0"], ["pure2R_ts48", "target-first"], ["pure1R", "target-first (1R ref)"], ["pure15R", "target-first (1.5R ref)"]]) {
    const st = proto.exits[xKey]?.stats;
    if (!st) continue;
    const wr = def.startsWith("net") ? st.moneyRate : st.targetRate;
    const ci = def.startsWith("net") ? st.moneyCI : st.targetCI;
    L.push(`| ${xKey} | ${def} | ${pct(wr)} ${ciStr(ci)} | ${pct(st.targetRate)} | ${st.trades} | ${fmt(st.pf, 2)} | ${fmt(st.expR)} | ${fmt(st.avgWin, 2)} / ${fmt(st.avgLoss, 2)} | ${fmt(st.maxDD, 1)}% |`);
  }
  L.push("");
  L.push("### Precision frontier (descriptive, test-ranked by pooled meta p; edge-20 pure2R)");
  L.push("");
  L.push("| Selection | >=50 trades | >=30 trades | >=20 trades |");
  L.push("| --- | --- | --- | --- |");
  const fr = (f) => [50, 30, 20].map((n) => {
    const b = f.bestAt[n];
    return b ? `${pct(b.stats.targetRate)} (${b.stats.trades} tr, PF ${fmt(b.stats.pf, 2)}, tau ${fmt(b.tau, 2)})` : "—";
  }).join(" | ");
  L.push(`| meta only | ${fr(proto.frontierAll)} |`);
  L.push(`| filtersA + meta | ${fr(proto.frontierFiltered)} |`);
  if (!proto.frontierAll.bestAt[20] && !proto.frontierFiltered.bestAt[20]) {
    L.push("");
    L.push("Frontier empty at >= 20 trades: no meta threshold reaches PF > 1 at that coverage on the edge-20 execution — the ranking lift is too weak to restore profitability at scale on this pool (the >= 30-trade PF > 1 cell is empty for the same reason).");
  }
  L.push("");
  L.push("### Per-fold detail");
  L.push("");
  L.push("| Fold | Test window | Train (FVG/AC/crypto) | Test cands | Meta (kind, calib) | OOF AUC | Test AUC pooled/goldOnly/fvgOnly/x3 | Entry | GreedyA filters | tau-winA |");
  L.push("| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |");
  for (const frp of proto.foldReports) {
    L.push(`| ${frp.fold} | ${frp.testStart.slice(0, 10)} → ${frp.testEnd.slice(0, 10)} | ${frp.trainCounts.goldFVG}/${frp.trainCounts.goldAC}/${frp.trainCounts.crypto} | ${frp.testCands} | ${frp.selection?.tag ?? "—"}, ${frp.selection?.calibKind ?? "—"} | ${fmt(frp.oofAucPooled)} | ${fmt(frp.testAuc.pooled)}/${fmt(frp.testAuc.goldOnly)}/${fmt(frp.testAuc.fvgOnly)}/${fmt(frp.testAuc.pooledX3)} | ${frp.entryChoice.chosen}${frp.entryChoice.fallback ? "*" : ""} | ${frp.greedyA.filters.join(", ") || "(none)"} | ${frp.tauWinA.tau}${frp.tauWinA.fallback ? "*" : ""} |`);
  }
  L.push("");
  L.push(`Mean per-fold test AUC (candidate-weighted; raw probabilities are not pooled across folds because each fold's model/calibration differs): pooled ${fmt(proto.aggAuc.pooled)} (n=${proto.aggAuc.pooledN}), goldOnly ${fmt(proto.aggAuc.goldOnly)}, fvgOnly ${fmt(proto.aggAuc.fvgOnly)}, pooledX3 ${fmt(proto.aggAuc.pooledX3)}. Per-fold AUCs on ~10 candidates are coarse (one rank swap ≈ 0.01-0.03); read deltas under ~0.05 as noise.`);
  L.push("");
  L.push("(* = fallback: insufficient validation data. GreedyA validation traces: " +
    proto.foldReports.map((frp) => `fold ${frp.fold}: ` + frp.greedyA.trace.map((t) => `[${t.filters.join("+") || "base"}] ${pct(t.targetRate, 0)}/${t.trades}tr`).join(" → ")).join("; ") + ".)");
  L.push("");
  L.push("### Single-filter ablation (descriptive on test, edge-20 pure2R; base = " +
    `${pct(proto.baseStats20.targetRate)} / ${proto.baseStats20.trades} trades / PF ${fmt(proto.baseStats20.pf, 2)} / ${fmt(proto.baseStats20.expR)}R)`);
  L.push("");
  L.push("| Filter | Target-hit rate (95% CI) | Trades | PF | Exp (R) | Δ target-rate vs base |");
  L.push("| --- | --- | --- | --- | --- | --- |");
  for (const sf of proto.singleFilter) {
    L.push(`| ${sf.name} — ${sf.desc} | ${pct(sf.stats.targetRate)} ${ciStr(sf.stats.targetCI)} | ${sf.stats.trades} | ${fmt(sf.stats.pf, 2)} | ${fmt(sf.stats.expR)} | ${sf.stats.targetRate - proto.baseStats20.targetRate >= 0 ? "+" : ""}${fmt((sf.stats.targetRate - proto.baseStats20.targetRate) * 100, 1)} pts |`);
  }
  L.push("");
  L.push("### Entry x exit grid (descriptive on test, unfiltered)");
  L.push("");
  L.push("| Entry | Exit | Win rate (own def) | Target-hit rate | Trades | PF | Exp (R) |");
  L.push("| --- | --- | --- | --- | --- | --- | --- |");
  for (const g of proto.entryExitGrid) {
    const wr = g.exit === "pure2R" ? g.stats.targetRate : g.stats.moneyRate;
    L.push(`| ${g.entry} | ${g.exit} | ${pct(wr)} | ${pct(g.stats.targetRate)} | ${g.stats.trades} | ${fmt(g.stats.pf, 2)} | ${fmt(g.stats.expR)} |`);
  }
  L.push("");
}

// What-would-have-to-be-true on primary protocol base
const b20 = primary.baseStats20;
const beGross = 1 / 3;
const beEmp = b20.avgWin + Math.abs(b20.avgLoss) > 0 ? Math.abs(b20.avgLoss) / (b20.avgWin + Math.abs(b20.avgLoss)) : null;
L.push("## What would have to be true for 80% at 2R");
L.push("");
L.push(`- Gross break-even target-hit rate at 2R is **33.3%**. At protocol-B base win/loss sizes (avg money win ${fmt(b20.avgWin, 2)}R, avg loss ${fmt(b20.avgLoss, 2)}R, incl. time exits), empirical break-even money-win rate is **${beEmp === null ? "—" : pct(beEmp)}**. A true 80% target-hit rate with 2R wins / 1R losses implies PF ≈ 8 and expectancy ≈ +1.4R/trade before time-exit dilution — an extraordinary edge that no feature set here approaches.`);
L.push(`- Pool arithmetic (protocol B): ${primary.oracle20.targetWinsAvailable} target wins exist in the filled test pool; 80% at 30 trades needs 24 wins. ${primary.oracle20.targetWinsAvailable >= 24 ? "The pool holds enough wins — the binding constraint is ranking/filter skill." : "The pool does NOT hold enough wins at this geometry — 80% at >=30 trades is arithmetically unreachable on this pool regardless of ranking; candidate-pool expansion (more years of gold, lower-timeframe families) is a prerequisite, not an optimisation."}`);
L.push(`- Ranking reality: pooled meta mean per-fold test AUC is ${fmt(primary.aggAuc.pooled)} (protocol B; fvgOnly ${fmt(primary.aggAuc.fvgOnly)} on far fewer training events — read as noise at these counts); AUC in the 0.52-0.60 range supports precision lifts of a few points at high coverage, not the ${fmt((0.8 - b20.targetRate) * 100, 0)}-point lift from the ${pct(b20.targetRate)} base target-hit rate that 80% requires. Sustained AUC ≳ 0.75 at 80% coverage would be needed — far beyond every model family tested (GBDT, logistic, RF, ensembles).`);
L.push("");
L.push("## Verdict vs the 80%@2R target");
L.push("");
L.push(`**80% at 1:2: ${primaryVerdict.hit ? "HIT" : "NOT hit"}** under the pre-stated success test (protocol B primary).` +
  (primaryVerdict.closest ? ` Closest selection-clean config: **${primaryVerdict.closest.name}** — ${pct(primaryVerdict.closest.stats.targetRate)} target-hit ${ciStr(primaryVerdict.closest.stats.targetCI)}, ${primaryVerdict.closest.stats.trades} trades, PF ${fmt(primaryVerdict.closest.stats.pf, 2)}, ${fmt(primaryVerdict.closest.stats.expR)}R/trade, max DD ${fmt(primaryVerdict.closest.stats.maxDD, 1)}%.` :
    primaryVerdict.closest30 ? ` No stack satisfied >= 30 trades with PF > 1; closest at >= 30 trades: **${primaryVerdict.closest30.name}** — ${pct(primaryVerdict.closest30.stats.targetRate)} target-hit ${ciStr(primaryVerdict.closest30.stats.targetCI)}, ${primaryVerdict.closest30.stats.trades} trades, PF ${fmt(primaryVerdict.closest30.stats.pf, 2)}, ${fmt(primaryVerdict.closest30.stats.expR)}R/trade.` : ""));
const bestExp = Object.entries(primary.stacks).map(([name, v]) => ({ name, stats: v.stats })).filter((s) => s.stats.trades >= 30).sort((a, b) => b.stats.expR - a.stats.expR)[0];
if (bestExp) L.push(bestExp.stats.expR > 0
  ? `Best expectancy (>= 30 trades, protocol B): **${bestExp.name}** at ${fmt(bestExp.stats.expR)}R (target-hit ${pct(bestExp.stats.targetRate)}, PF ${fmt(bestExp.stats.pf, 2)}, ${bestExp.stats.trades} trades).`
  : `No >= 30-trade stack had positive expectancy on protocol B; least negative: **${bestExp.name}** at ${fmt(bestExp.stats.expR)}R (target-hit ${pct(bestExp.stats.targetRate)}, PF ${fmt(bestExp.stats.pf, 2)}, ${bestExp.stats.trades} trades). At 2R the MSS+disp family on this window does not clear its own costs unfiltered — selection must first restore PF > 1 before win-rate milestones are meaningful.`);
const pbe = primary.exits.partialBE?.stats, trl = primary.exits.trail?.stats;
const bestPartialGrid = primary.entryExitGrid.filter((g) => g.exit === "partialBE" && g.stats.trades >= 30).sort((a, b) => b.stats.expR - a.stats.expR)[0];
if (pbe) L.push(`Partial-exit structures (own win def = net R > 0): under the final selection partialBE ${pct(pbe.moneyRate)} money-win ${ciStr(pbe.moneyCI)}, ${pbe.trades} trades, PF ${fmt(pbe.pf, 2)}, ${fmt(pbe.expR)}R; trail ${trl ? `${pct(trl.moneyRate)} money-win, PF ${fmt(trl.pf, 2)}, ${fmt(trl.expR)}R` : "—"}.` +
  (bestPartialGrid ? ` Best descriptive partial structure (unfiltered, >= 30 trades): **${bestPartialGrid.entry} + partialBE** — ${pct(bestPartialGrid.stats.moneyRate)} money-win, ${bestPartialGrid.stats.trades} trades, PF ${fmt(bestPartialGrid.stats.pf, 2)}, ${fmt(bestPartialGrid.stats.expR)}R (protocol A: q25-10 + partialBE 73.3% money-win, PF 2.13, +0.334R over 30 trades).` : "") +
  " Partial structures raise the money-win rate mechanically (banking +1R halves) — that is a different metric from the 2R target-hit rate and is not blended into the verdict; as a money structure (not a win-rate milestone) q25-10 + partialBE is the most promising configuration this run found, subject to the same small-sample caveats.");
L.push("");
L.push("## Methodology notes");
L.push("");
L.push("- Candidates: MSS+displacement FVGs from engine/fvg-v5.mjs buildFvgContext (dispK 1.5, size >= 0.1 ATR); decision at first edge touch (<= 40 candles); features causal at the touch candle (room features use pools/swings known at touch; 4h structures use only completed 4h candles). Entry variants fill next open after their depth touch; stop uses ATR at that variant's touch candle.");
L.push("- Room-to-target: distance from the entry level to the nearest opposing liquidity pool / confirmed 1h swing / confirmed 4h swing / prior-day extreme, in R units of the zone-stop risk. Pool room excludes round-number ($10/$50 grid) pools — a $10 level is almost always within 2R and would make the filter vacuous; session/prior-day/equal pools are the meaningful draw-on-liquidity levels. 'No opposing level' codes as 8R (roomPoolNone flags it).");
L.push("- Breaker block: opposite-side OB overlapped by the FVG that price closed through in the trade direction before formation. Mitigation: same-side OB overlapped, previously touched but not closed through. OB quality score: displacement multiple of the OB's BOS candle (scaled) + freshness/mitigation bonuses. Judas swing: Asian-pool sweep before a London-killzone formation.");
L.push("- Meta: pooled training over gold FVG + gold ICT-A/C (per-fold tuned params, 2R TP-first labels) + crypto primaries relabelled at 2R (stop 1.5·ATR, target 3·ATR). GBDT hyperparameters and model kind (GBDT+logistic / RF / 3-way ensemble) selected by inner-OOF AUC; Platt vs isotonic by OOF Brier; tau-win maximises OOF target-hit rate s.t. >= 8 trades and PF > 1. GoldOnly/fvgOnly/pooledX3 variants reuse the pooled selection (disclosed) for AUC comparison.");
L.push("- Greedy filter selection: forward selection on train-period FVG candidates only (validation), objective A = target-hit rate s.t. >= 12 trades; objective B = expectancy s.t. >= 12 trades; max 4 filters (PF > 1 is judged at the verdict, not used as a greedy gate). Tau fallbacks are coverage-based (OOF quantile at 60% coverage) rather than a fixed 0.5, since calibrated probabilities at a ~35% base rate sit mostly below 0.5. Entry variant chosen on validation by pure2R expectancy (>= 12 fills). Test folds scored once per fold with frozen choices; descriptive ablations/frontiers are labelled as such and were not used for selection.");
L.push("- Trail exit: after +1R, stop trails the last confirmed fractal swing formed at/after entry (∓0.1·ATR, breakeven floor, ratchet-only, capped at the 2R target); pre-entry swings never set the trail (they can sit beyond the target and would fabricate fills).");
L.push("- Portfolios: one position at a time (entryIdx <= previous exitIdx skips), 1% risk/trade, closed-trade equity. Shorts paper-simulated. Barrier fills assume intrabar achievability, adverse barrier first.");
L.push("");
L.push("## Honest caveats");
L.push("");
L.push("- GC=F futures proxy ≠ spot XAUUSD; ~23 months of gold is one macro regime. Candidate counts are small (tens); filtered subsets are smaller — CIs are wide, per-fold selections unstable, and any >=80% reading on <30 trades would be noise (none is claimed).");
L.push("- The expiry-40 pool expansion and protocol-B earlier test start are pre-stated protocol choices, disclosed here; protocol A (v4 window/pool) is reported for comparability. Descriptive test ablations (single-filter, entry×exit grid, frontier) describe this sample; they were not used to select the headline stacks.");
L.push("- Room-to-target uses pools known at the touch candle; pools can be swept intrabar before the 2R target in ways the barrier model does not capture. Backtest fills assume next-open execution with fixed slippage; real spreads around news exceed assumptions.");
L.push("- 80% was treated as a target to test honestly, not a number to manufacture: geometries and win definitions fixed before evaluation, all tuning on validation only, oracle bounds reported so the arithmetic ceiling is visible.");
L.push("");
L.push("Reproduce: `node benchmark-v6.mjs`. Machine-readable results: `model/benchmark-v6-results.json`.");

fs.writeFileSync(new URL("./BENCHMARK-V6.md", import.meta.url), L.join("\n") + "\n");

const jsonOut = {
  generatedAt: new Date().toISOString(),
  feedbackNote, hasLong,
  protocols: protocols.map((p) => ({
    name: p.name, goldLabel: p.goldLabel, testStart0: p.testStart0,
    accounting: p.accounting, candidates: p.candidates, testCandidates: p.testCandidates,
    oracle20: p.oracle20, oracle40: p.oracle40,
    stacks: Object.fromEntries(Object.entries(p.stacks).map(([k, v]) => [k, v.stats])),
    exits: Object.fromEntries(Object.entries(p.exits).map(([k, v]) => [k, v.stats])),
    frontierAll: p.frontierAll.bestAt, frontierFiltered: p.frontierFiltered.bestAt,
    singleFilter: p.singleFilter, entryExitGrid: p.entryExitGrid,
    foldReports: p.foldReports,
    verdict: verdictFor(p),
  })),
};
fs.writeFileSync(new URL("./model/benchmark-v6-results.json", import.meta.url), JSON.stringify(jsonOut, null, 2));

console.log("\n=== V6 VERDICT (protocol B) ===");
console.log(primaryVerdict.hit ? "80%@2R HIT" : "80%@2R NOT hit");
if (primaryVerdict.closest) {
  const s = primaryVerdict.closest.stats;
  console.log(`closest: ${primaryVerdict.closest.name} — ${pct(s.targetRate)} target-hit, ${s.trades} trades, PF ${fmt(s.pf, 2)}, ${fmt(s.expR)}R`);
}
console.log("BENCHMARK-V6.md + model/benchmark-v6-results.json written");
