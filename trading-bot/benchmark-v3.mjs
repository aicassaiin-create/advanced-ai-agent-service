// Trading pipeline v3 benchmark: primary signals + triple-barrier labels +
// meta-labeling, honest expanding walk-forward on real Coinbase data.
// Paper trading only; not financial advice; no live orders, no API keys.
//
// Success test (stated before running): the 93% target counts as HIT only if
// some configuration reaches win rate >= 93% with >= 30 test trades AND
// profit factor > 1 on untouched test folds. Otherwise the closest honest
// configuration is reported. Barriers are fixed (1.5R target vs 1R stop);
// win rate is never gamed by shrinking the target.
//
// Run: node data/fetch-v3.mjs && node benchmark-v3.mjs

import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { buildFeaturesV2, labelDirectional } from "./engine/features.mjs";
import { aggregateCandles } from "./engine/aggregate.mjs";
import { BARRIER, timeBarrierFor, labelEvents, breakevenPrecision } from "./engine/triple-barrier.mjs";
import { generatePrimaryEvents, PRIMARY_NAMES } from "./engine/primary-v3.mjs";
import {
  buildMetaFeatures, trainMeta, predictMeta, selectByCoverage,
  runPortfolio, portfolioMetrics, candidateStats, wilsonCI,
} from "./engine/meta-v3.mjs";
import { trainEnsemble, predictEnsemble, plattFit, plattApply, tuneDelta } from "./engine/model-v2.mjs";
import { makeInnerFolds } from "./engine/folds.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const t0 = Date.now();
const log = (...a) => console.log(`[${((Date.now() - t0) / 1000).toFixed(1)}s]`, ...a);

const pct = (x, d = 1) => `${(x * 100).toFixed(d)}%`;
const num = (x, d = 2) => (x === Infinity ? "inf" : Number(x).toFixed(d));

function loadData(asset) {
  const p = join(here, "data", `${asset}-1h-3y.json`);
  const d = JSON.parse(readFileSync(p, "utf8"));
  if (d.synthetic) throw new Error(`${p} is synthetic; v3 benchmark requires real data`);
  return d;
}

// Expanding walk-forward folds over the candle timeline.
function makeTimelineFolds(n, validStart, timeBarrier, folds = 5, initialTrainFrac = 0.4) {
  const usableEnd = n - 1 - timeBarrier; // last event index with a complete label
  const span = usableEnd - validStart;
  const initialEnd = validStart + Math.floor(span * initialTrainFrac);
  const block = Math.floor((usableEnd - initialEnd) / folds);
  const out = [];
  for (let f = 0; f < folds; f++) {
    const testStart = initialEnd + f * block;
    const testEnd = f === folds - 1 ? usableEnd + 1 : testStart + block; // exclusive
    out.push({ fold: f, testStart, testEnd });
  }
  return out;
}

// v2-style model-only baseline: directional model, |p-0.5|>=delta signals,
// same triple-barrier exits and portfolio rules as everything else.
function runModelOnly(candles, features, aux, folds, timeBarrier) {
  const labels = labelDirectional(candles, timeBarrier);
  const gbdtCfg = { trees: 120, maxDepth: 2, lr: 0.06, minLeaf: 30, maxFeatures: 12, subsample: 0.85 };
  const testEventsAll = [];
  for (const fold of folds) {
    const trainIdx = [];
    for (let i = 0; i < fold.testStart; i++) {
      if (features[i] && labels[i] !== null && i + timeBarrier < fold.testStart) trainIdx.push(i);
    }
    // Inner OOF (2 blocks) for Platt + delta.
    const inner = makeInnerFolds(trainIdx, { blocks: 2, horizon: timeBarrier });
    const oofP = [], oofY = [];
    for (const { fitIdx, valIdx } of inner) {
      if (fitIdx.length < 100 || valIdx.length === 0) continue;
      const m = trainEnsemble(fitIdx.map((i) => features[i]), fitIdx.map((i) => labels[i]), { gbdt: gbdtCfg, seed: 7 });
      const p = predictEnsemble(m, valIdx.map((i) => features[i]));
      valIdx.forEach((idx, k) => { oofP.push(p[k]); oofY.push(labels[idx]); });
    }
    let platt = { a: 0, b: 1 }, delta = 0.1;
    if (oofP.length >= 100) {
      platt = plattFit(oofP, oofY);
      delta = tuneDelta(plattApply(platt, oofP), oofY, { minCoverage: 0.2 }).delta;
    }
    const model = trainEnsemble(trainIdx.map((i) => features[i]), trainIdx.map((i) => labels[i]), { gbdt: gbdtCfg, seed: 7 });
    const testIdx = [];
    for (let i = fold.testStart; i < fold.testEnd; i++) if (features[i]) testIdx.push(i);
    const probs = plattApply(platt, predictEnsemble(model, testIdx.map((i) => features[i])));
    const signals = [];
    testIdx.forEach((idx, k) => {
      if (Math.abs(probs[k] - 0.5) >= delta) {
        signals.push({ t: idx, side: probs[k] >= 0.5 ? 1 : -1, primary: "model-only" });
      }
    });
    testEventsAll.push(...labelEvents(candles, aux.atr, signals, { timeBarrier }));
  }
  return testEventsAll;
}

function evaluateCombo(asset, timeframe, dataMeta) {
  const candles1h = dataMeta.candles;
  const candles = timeframe === "4h" ? aggregateCandles(candles1h, 4) : candles1h;
  const timeBarrier = timeBarrierFor(timeframe);
  const cooldown = timeframe === "4h" ? 6 : 24;
  log(`=== ${asset} ${timeframe}: ${candles.length} candles, timeBarrier=${timeBarrier} ===`);

  const { features, aux } = buildFeaturesV2(candles);
  const validStart = features.findIndex((f) => f !== null);
  const { events: rawEvents, donchian } = generatePrimaryEvents(candles, aux, features, { cooldown });
  const events = labelEvents(candles, aux.atr, rawEvents, { timeBarrier });
  const X = buildMetaFeatures(events, candles, features, aux, donchian);
  const xByEvent = new Map(events.map((ev, i) => [ev, X[i]]));
  log(`candidates: ${events.length} labeled events (raw ${rawEvents.length})`);
  for (const p of PRIMARY_NAMES) {
    const c = events.filter((e) => e.primary === p);
    log(`  ${p}: ${c.length} events, label win ${pct(candidateStats(c).labelWinRate)}`);
  }

  const folds = makeTimelineFolds(candles.length, validStart, timeBarrier);
  const evaluatedCandles = folds.reduce((s, f) => s + (f.testEnd - f.testStart), 0);

  // --- Meta walk-forward ---
  const scored = []; // pooled test events with calibrated p + fold tau
  const oofAll = []; // pooled inner-OOF {p, y} across folds (ranking diagnostic)
  const foldReports = [];
  for (const fold of folds) {
    const trainEvents = events.filter((ev) => ev.outcome.labelEndIdx < fold.testStart);
    const testEvents = events.filter((ev) => ev.t >= fold.testStart && ev.t < fold.testEnd);
    const meta = trainMeta(trainEvents, trainEvents.map((ev) => xByEvent.get(ev)), { seed: 42 });
    for (const o of meta.oof) oofAll.push({ p: o.p, y: o.y });
    const probs = predictMeta(meta, testEvents.map((ev) => xByEvent.get(ev)));
    testEvents.forEach((ev, i) => scored.push({ ...ev, p: probs[i] ?? 0.5, tau: meta.tau, fold: fold.fold }));
    const foldTaken = scored.filter((s) => s.fold === fold.fold && s.p >= s.tau);
    const foldPort = runPortfolio(foldTaken);
    const foldM = portfolioMetrics(foldPort, { evaluatedCandles: fold.testEnd - fold.testStart, candidates: testEvents.length });
    foldReports.push({
      fold: fold.fold,
      testStart: new Date(candles[fold.testStart].openTime).toISOString(),
      testEnd: new Date(candles[fold.testEnd - 1].openTime).toISOString(),
      trainEvents: trainEvents.length,
      testEvents: testEvents.length,
      tau: meta.tau,
      tauInfo: meta.tauInfo,
      oofEvents: meta.oof.length,
      pooledMeta: foldM,
    });
    log(`fold ${fold.fold}: trainEv=${trainEvents.length} testEv=${testEvents.length} tau=${meta.tau} -> trades=${foldM.trades} win=${pct(foldM.winRate)} PF=${num(foldM.profitFactor)} expR=${num(foldM.expectancyR, 3)}`);
  }

  const M = (taken, candidates) => portfolioMetrics(runPortfolio(taken), { evaluatedCandles, candidates });
  const configs = [];
  const addConfig = (name, kind, taken, candidates) => {
    const m = M(taken, candidates);
    configs.push({ name, kind, candidatesSelected: taken.length, ...m });
    return m;
  };

  for (const p of PRIMARY_NAMES) {
    const evs = scored.filter((s) => s.primary === p);
    addConfig(`${p} (unfiltered)`, "primary-unfiltered", evs, evs.length);
    addConfig(`${p} (meta)`, "primary-meta", evs.filter((s) => s.p >= s.tau), evs.length);
  }
  addConfig("Pooled primaries (unfiltered)", "pooled-unfiltered", scored, scored.length);
  addConfig("Pooled meta @tau", "pooled-meta", scored.filter((s) => s.p >= s.tau), scored.length);

  const coverageRows = [];
  for (const frac of [0.05, 0.1, 0.2, 0.4]) {
    const sel = selectByCoverage(scored, frac);
    const m = M(sel, scored.length);
    const labelPrecision = sel.length ? sel.filter((s) => s.outcome.label === 1).length / sel.length : 0;
    coverageRows.push({ coverage: frac, candidatesSelected: sel.length, labelPrecision, ...m });
    configs.push({ name: `Pooled meta top ${frac * 100}%`, kind: "coverage", candidatesSelected: sel.length, labelPrecision, ...m });
  }

  // --- Model-only baseline ---
  log("running model-only baseline ...");
  const modelEvents = runModelOnly(candles, features, aux, folds, timeBarrier);
  const modelM = M(modelEvents, modelEvents.length);
  configs.push({ name: "Model-only (v2-style)", kind: "model-only", candidatesSelected: modelEvents.length, ...modelM });
  log(`model-only: candidates=${modelEvents.length} trades=${modelM.trades} win=${pct(modelM.winRate)} PF=${num(modelM.profitFactor)}`);

  // Buy & hold over the same test spans (compounded across folds).
  let bh = 1;
  for (const f of folds) bh *= candles[f.testEnd - 1].close / candles[f.testStart].open;
  const buyHoldPct = (bh - 1) * 100;

  const pooledCand = candidateStats(scored);
  const metaAuc = {
    test: aucScore(scored.map((s) => ({ p: s.p, y: s.outcome.label }))),
    oof: aucScore(oofAll),
  };
  log(`pooled candidates=${scored.length} labelWin=${pct(pooledCand.labelWinRate)} moneyWin=${pct(pooledCand.moneyWinRate)} avgCostR=${num(pooledCand.avgCostR, 3)} metaAUC test=${num(metaAuc.test, 3)} oof=${num(metaAuc.oof, 3)}`);

  return {
    asset, timeframe,
    candles: candles.length,
    firstCandle: new Date(candles[0].openTime).toISOString(),
    lastCandle: new Date(candles[candles.length - 1].openTime).toISOString(),
    timeBarrier, cooldown, evaluatedCandles,
    candidateStats: pooledCand,
    metaAuc,
    candidatesByPrimary: Object.fromEntries(PRIMARY_NAMES.map((p) => [p, candidateStats(scored.filter((s) => s.primary === p))])),
    folds: foldReports,
    configs, coverageRows,
    buyHoldPct,
  };
}

// Mann-Whitney AUC: P(random winner scored above random loser). 0.5 = no skill.
function aucScore(pairs) {
  const pos = pairs.filter((x) => x.y === 1).map((x) => x.p);
  const neg = pairs.filter((x) => x.y === 0).map((x) => x.p);
  if (!pos.length || !neg.length) return 0.5;
  let wins = 0;
  for (const p of pos) for (const q of neg) wins += p > q ? 1 : p === q ? 0.5 : 0;
  return wins / (pos.length * neg.length);
}

function configRow(c) {
  return `| ${c.name} | ${pct(c.winRate)} [${pct(c.winRateCI95[0], 0)}–${pct(c.winRateCI95[1], 0)}] | ${c.trades} | ${num(c.selectivityCandlesPct, 2)}% | ${num(c.selectivityCandidatesPct, 1)}% | ${num(c.profitFactor)} | ${num(c.expectancyR, 3)} | ${num(c.avgWinR)} / ${num(c.avgLossR)} | ${num(c.totalReturnPct)}% | ${num(c.maxDrawdownPct)}% |`;
}

function main() {
  const results = { generatedAt: new Date().toISOString(), barrier: BARRIER, combos: [] };
  const dataMetas = {};
  for (const asset of ["BTC-USD", "ETH-USD"]) {
    dataMetas[asset] = loadData(asset);
    log(`${asset}: ${dataMetas[asset].candleCount} candles ${dataMetas[asset].firstCandle} -> ${dataMetas[asset].lastCandle} (source ${dataMetas[asset].source}, maxGap ${dataMetas[asset].maxGapHours}h)`);
  }
  for (const [asset, tf] of [["BTC-USD", "4h"], ["ETH-USD", "4h"], ["BTC-USD", "1h"], ["ETH-USD", "1h"]]) {
    results.combos.push(evaluateCombo(asset, tf, dataMetas[asset]));
  }

  // --- Success test + closest honest config ---
  const allConfigs = [];
  for (const combo of results.combos) {
    for (const c of combo.configs) allConfigs.push({ asset: combo.asset, timeframe: combo.timeframe, ...c });
  }
  const hit = allConfigs.find((c) => c.winRate >= 0.93 && c.trades >= 30 && c.profitFactor > 1) || null;
  const eligible = allConfigs.filter((c) => c.trades >= 30);
  const closest = eligible.length ? [...eligible].sort((a, b) => b.winRate - a.winRate)[0] : null;
  const bestExpectancy = eligible.length ? [...eligible].sort((a, b) => b.expectancyR - a.expectancyR)[0] : null;
  const maxWinAny = [...allConfigs].sort((a, b) => b.winRate - a.winRate)[0];
  results.verdict = { hit, closest, bestExpectancy, maxWinAny };
  log(`VERDICT: 93% ${hit ? "HIT" : "NOT hit"}. Closest (>=30 trades): ${closest ? `${closest.asset} ${closest.timeframe} ${closest.name} win=${pct(closest.winRate)} trades=${closest.trades} PF=${num(closest.profitFactor)}` : "none"}`);

  // --- What would have to be true ---
  const rr = BARRIER.tpAtrMult / BARRIER.stopAtrMult;
  const beGross = breakevenPrecision(rr);
  const primaryCombo = results.combos[0]; // BTC 4h
  const pooledUnfiltered = primaryCombo.configs.find((c) => c.kind === "pooled-unfiltered");
  const empBE = Math.abs(pooledUnfiltered.avgLossR) / (pooledUnfiltered.avgWinR + Math.abs(pooledUnfiltered.avgLossR) || 1);
  const pfAt93 = (0.93 * pooledUnfiltered.avgWinR) / (0.07 * Math.abs(pooledUnfiltered.avgLossR) || 1);
  const ciAt93 = [30, 100, 300, 1000].map((n) => {
    const w = Math.round(0.93 * n);
    const ci = wilsonCI(w, n);
    return { n, wins: w, winRate: w / n, ciLow: ci[0], ciHigh: ci[1] };
  });
  results.whatWouldHaveToBeTrue = {
    rewardRisk: rr, breakevenGross: beGross, breakevenEmpiricalBtc4h: empBE,
    pfImpliedBy93: pfAt93, expectancyAt93GrossR: 0.93 * rr - 0.07, ciAt93,
  };

  // --- Save JSON ---
  const jsonPath = join(here, "model", "benchmark-v3-results.json");
  writeFileSync(jsonPath, JSON.stringify(results, (k, v) => (v === Infinity ? "Infinity" : v), 2));
  log(`saved ${jsonPath}`);

  // --- Write BENCHMARK-V3.md ---
  const L = [];
  L.push("# Trading Pipeline v3 — 93% Benchmark (meta-labeling, honest walk-forward)");
  L.push("");
  L.push("> Paper trading only. Education/research tooling, **not financial advice**.");
  L.push("> Past backtest performance does not predict future results. No real orders");
  L.push("> were placed; no exchange account is connected; no API keys are used.");
  L.push("");
  L.push(`Generated: ${results.generatedAt}`);
  L.push("");
  L.push("## Benchmark definition");
  L.push("");
  L.push("- **Target:** win rate >= 93% on **trades actually taken** by a selective strategy (not every candle). Win = net R > 0 after costs. Judged together with profit factor, expectancy per trade (R), max drawdown, trade count, and Wilson 95% CI.");
  L.push("- **Success test (fixed before running):** 93% counts as hit ONLY if win rate >= 93% with >= 30 test trades AND profit factor > 1 on untouched test folds.");
  L.push("- **Barriers fixed before evaluation:** stop = 1.5×ATR(14) (1R), take-profit = 2.25×ATR (1.5R), time barrier 18 candles (4h) / 72 (1h). Entry at next candle open. If stop and target touch in one candle, stop is assumed first. Costs 0.1% fee/side + 0.05% slippage/side, converted to R. Win rate is never gamed by shrinking the target vs the stop.");
  L.push("- **Method:** rule-based primary signals emit sparse candidates (long+short); a meta-labeler (GBDT+logistic ensemble) trained ONLY on candidates predicts P(barrier win). Trade iff calibrated p >= tau, tau tuned per fold on inner out-of-fold validation to maximise expectancy subject to >= 15 validation trades. Precision-coverage at top 5/10/20/40% of candidates also reported.");
  L.push("- **Protocol:** expanding walk-forward, 5 folds per asset/timeframe; purged splits with embargo = time barrier (train labels must end before test starts); causal features only; scalers/Platt/tau fitted on train/inner-OOF only; test folds untouched until scoring. Portfolio: one position at a time, fixed 1% risk per trade for return/drawdown.");
  L.push("");
  L.push("## Data");
  L.push("");
  for (const asset of ["BTC-USD", "ETH-USD"]) {
    const d = dataMetas[asset];
    L.push(`- **${asset} 1h (real):** ${d.candleCount} candles from ${d.source}, fetched ${d.fetchedAt}; range ${d.firstCandle} → ${d.lastCandle}; max gap ${d.maxGapHours}h, ${d.gapCount} non-1h gaps. Public data, no key. 4h series aggregated in code (complete UTC-aligned buckets only).`);
  }
  L.push("- Primary evaluation timeframe: **4h**. 1h runs included for continuity with v2.");
  L.push("");

  for (const combo of results.combos) {
    L.push(`## ${combo.asset} ${combo.timeframe} (${combo.candles} candles, ${combo.evaluatedCandles} test candles)`);
    L.push("");
    const cs = combo.candidateStats;
    L.push(`Candidates (test folds pooled): ${cs.candidates} events; barrier-label win rate ${pct(cs.labelWinRate)}, money win rate ${pct(cs.moneyWinRate)}, TP ${pct(cs.tpRate)} / stop ${pct(cs.stopRate)} / time ${pct(cs.timeRate)}, avg cost ${num(cs.avgCostR, 3)}R per trade. Buy & hold over test spans: ${num(combo.buyHoldPct)}%.`);
    L.push(`Meta ranking skill: test AUC ${num(combo.metaAuc.test, 3)} (0.5 = no ranking skill), inner-OOF AUC ${num(combo.metaAuc.oof, 3)}. AUC near 0.5 means the meta model cannot separate winners from losers out-of-sample, so coverage filtering cannot lift precision much.`);
    L.push("");
    L.push("| Config | Win rate (95% CI) | Trades | Sel. % candles | Sel. % cands | PF | Exp (R) | AvgWin/AvgLoss (R) | Return (1% risk) | Max DD |");
    L.push("| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |");
    for (const c of combo.configs) L.push(configRow(c));
    L.push("");
    L.push("Precision–coverage (pooled candidates ranked by meta probability):");
    L.push("");
    L.push("| Coverage | Candidates | Label precision | Trades (non-overlap) | Win rate | PF | Exp (R) |");
    L.push("| --- | --- | --- | --- | --- | --- | --- |");
    for (const r of combo.coverageRows) {
      L.push(`| top ${r.coverage * 100}% | ${r.candidatesSelected} | ${pct(r.labelPrecision)} | ${r.trades} | ${pct(r.winRate)} | ${num(r.profitFactor)} | ${num(r.expectancyR, 3)} |`);
    }
    L.push("");
    L.push("Per-fold pooled-meta stability:");
    L.push("");
    L.push("| Fold | Test range | Train events | Test events | tau | Trades | Win rate | PF | Exp (R) |");
    L.push("| --- | --- | --- | --- | --- | --- | --- | --- | --- |");
    for (const f of combo.folds) {
      L.push(`| ${f.fold} | ${f.testStart.slice(0, 10)} → ${f.testEnd.slice(0, 10)} | ${f.trainEvents} | ${f.testEvents} | ${f.tau} | ${f.pooledMeta.trades} | ${pct(f.pooledMeta.winRate)} | ${num(f.pooledMeta.profitFactor)} | ${num(f.pooledMeta.expectancyR, 3)} |`);
    }
    L.push("");
  }

  L.push("## Verdict on the 93% target");
  L.push("");
  if (hit) {
    L.push(`**93% target: HIT** by ${hit.asset} ${hit.timeframe} — ${hit.name}: win rate ${pct(hit.winRate)} over ${hit.trades} trades, PF ${num(hit.profitFactor)}, expectancy ${num(hit.expectancyR, 3)}R. See caveats before trusting it.`);
  } else {
    L.push("**93% target: NOT hit** under the success test (win rate >= 93% with >= 30 test trades and PF > 1).");
    if (closest) {
      L.push(`Closest honest configuration (>= 30 trades): **${closest.asset} ${closest.timeframe} — ${closest.name}** at ${pct(closest.winRate)} win rate [${pct(closest.winRateCI95[0], 0)}–${pct(closest.winRateCI95[1], 0)}] over ${closest.trades} trades, PF ${num(closest.profitFactor)}, expectancy ${num(closest.expectancyR, 3)}R/trade.`);
    }
    if (bestExpectancy) {
      L.push(`Best expectancy configuration (>= 30 trades): ${bestExpectancy.asset} ${bestExpectancy.timeframe} — ${bestExpectancy.name} at ${num(bestExpectancy.expectancyR, 3)}R/trade (win rate ${pct(bestExpectancy.winRate)}, PF ${num(bestExpectancy.profitFactor)}, ${bestExpectancy.trades} trades).`);
    }
    if (maxWinAny && maxWinAny.trades < 30) {
      L.push(`Highest raw win rate overall was ${pct(maxWinAny.winRate)} (${maxWinAny.asset} ${maxWinAny.timeframe} — ${maxWinAny.name}) but on only ${maxWinAny.trades} trades — small-sample noise, CI [${pct(maxWinAny.winRateCI95[0], 0)}–${pct(maxWinAny.winRateCI95[1], 0)}]; it does not count toward the target.`);
    }
  }
  L.push("");
  L.push("## What would have to be true for 93%");
  L.push("");
  L.push(`- At a fixed 1.5R target vs 1R stop, break-even precision before costs/time-exits is **${pct(beGross, 0)}** (p×1.5 = (1−p)×1). Using the observed BTC 4h pooled avg win ${num(pooledUnfiltered.avgWinR)}R / avg loss ${num(pooledUnfiltered.avgLossR)}R (net of costs, incl. time exits), empirical break-even precision is **${pct(empBE)}**.`);
  L.push(`- The unfiltered primaries start below break-even: BTC 4h candidate base precision is ${pct(primaryCombo.candidateStats.labelWinRate)} vs the ${pct(empBE)} empirical break-even, so the meta filter must add ~${num((empBE - primaryCombo.candidateStats.labelWinRate) * 100, 0)} points of precision just to reach zero expectancy — before any progress toward 93%. Meta test AUCs (${results.combos.map((c) => `${c.asset} ${c.timeframe} ${num(c.metaAuc.test, 2)}`).join(", ")}) show how much ranking skill was available to do that lifting.`);
  L.push(`- A true 93% win rate at these barriers implies expectancy ≈ ${num(results.whatWouldHaveToBeTrue.expectancyAt93GrossR)}R/trade gross and PF ≈ ${num(pfAt93, 1)} at the observed win/loss sizes — an edge no public-OHLCV causal system has demonstrated at this horizon.`);
  L.push("- Observed meta precision at each coverage (BTC 4h): " + primaryCombo.coverageRows.map((r) => `top ${r.coverage * 100}% → label precision ${pct(r.labelPrecision)}, portfolio win ${pct(r.winRate)} (${r.trades} trades)`).join("; ") + ". The gap to 93% is visible at every coverage, including the most selective.");
  L.push("- Sample size honesty: even a genuine 93% observed rate needs trades to mean anything — Wilson 95% lower bounds at 93%: " + ciAt93.map((c) => `n=${c.n} → [${pct(c.ciLow, 0)}–${pct(c.ciHigh, 0)}]`).join(", ") + ".");
  L.push("");
  L.push("## Methodology notes");
  L.push("");
  L.push("- Primaries: (a) trend-breakout — Donchian-20 breakout + EMA50 slope agreement + ADX>20; (b) pullback — EMA21/55 regime, pullback touch of EMA21 within 3 candles, RSI reset turn; (c) mean-reversion — ADX<20, Bollinger %B extreme with RSI turning back; (d) vol-breakout — Bollinger bandwidth percentile <20 within 5 candles + close beyond band + volume z>1.5. Per-(primary,side) cooldown 6 candles (4h) / 24 (1h).");
  L.push("- Meta features: 35 causal v2 features side-aligned (directional features × side; wicks/close-position mirrored) + context (primary one-hot, stop distance %, causal cost-in-R estimate, EMA21/BB-mid distances in ATR units, Donchian extension, regime/squeeze flags). Model: GBDT (180 trees, depth 2) + logistic ensemble, Platt on inner OOF.");
  L.push("- Model-only baseline: v2-style directional ensemble (label = direction over the time-barrier horizon), delta tuned on inner OOF at >=20% coverage, same triple-barrier exits/portfolio — included for reference, not as a v3 candidate.");
  L.push("- Returns/drawdown use closed-trade equity at fixed 1% risk per trade (intra-trade mark-to-market drawdown would be deeper). Shorts simulated without borrow/funding costs.");
  L.push("");
  L.push("## Honest caveats");
  L.push("");
  L.push("- Two symbols, one venue's public candles, ~3 years. Results may not generalise across regimes, symbols, or timeframes; 4h buckets spanning data gaps are dropped, and index-based features treat the remaining series as contiguous.");
  L.push("- Backtests assume next-open fills with fixed slippage; real spreads, partial fills and latency differ. Barrier fills assume the barrier price is achievable intrabar.");
  L.push("- Win rate is not profitability: judge PF, expectancy and drawdown together. A 93% win rate at 1.5R would be extraordinary; treat any near-93% small-sample number as noise until its CI says otherwise.");
  L.push("- 93% was treated as a target to test honestly, not a number to manufacture: barriers were fixed before evaluation, thresholds tuned on validation only, test folds never used for tuning.");
  L.push("");
  L.push("Reproduce: `node data/fetch-v3.mjs && node benchmark-v3.mjs`. Machine-readable results: `model/benchmark-v3-results.json`.");
  L.push("");

  const mdPath = join(here, "BENCHMARK-V3.md");
  writeFileSync(mdPath, L.join("\n"));
  log(`saved ${mdPath}`);
  log(`done in ${((Date.now() - t0) / 1000).toFixed(1)}s`);
}

main();
