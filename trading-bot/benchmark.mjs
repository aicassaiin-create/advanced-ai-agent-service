// Benchmark v2: honest walk-forward evaluation of the learning pipeline +
// strategy layer against the 93% target.
//
// Benchmark definitions (also stated in BENCHMARK.md):
//  - MODEL: held-out directional accuracy, and selective accuracy on
//    high-confidence signals (|p-0.5| >= delta tuned on validation only)
//    with coverage >= 20%. Target: 93% selective accuracy.
//  - STRATEGY (primary, per Siddarth's refinement): win rate on TAKEN trades
//    only — strategies trade selectively, not every candle. Target: >= 93%
//    win rate with meaningful trade count, reported with selectivity %,
//    profit factor, expectancy, max drawdown, vs buy-and-hold and vs the
//    every-candle model-only baseline.
//
// Leakage controls: features causal; scaler fitted on train only; purged
// splits with embargo = label horizon; hyperparameters, calibration,
// selective delta and strategy thresholds tuned ONLY on inner out-of-fold
// (validation) predictions inside each train period; test folds untouched
// until final scoring. Paper trading only. Not financial advice.

import { readFileSync, writeFileSync, existsSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { buildFeaturesV2, labelDirectional, HORIZON } from "./engine/features.mjs";
import { makeWalkForwardFolds, makeInnerFolds } from "./engine/folds.mjs";
import {
  trainEnsemble, predictEnsemble, plattFit, plattApply,
  accuracyFromProbs, confusionFromProbs, precisionRecall,
  selectiveMetrics, tuneDelta, brierScore,
} from "./engine/model-v2.mjs";
import { STRATEGIES, buildSignals } from "./engine/strategy-v2.mjs";
import { runStrategyBacktest, strategyMetrics, buyAndHoldPct } from "./engine/backtest-v2.mjs";

const here = dirname(fileURLToPath(import.meta.url));

const CANDIDATES = [
  { name: "gbdt-d3-t200-lr05", gbdt: { maxDepth: 3, trees: 200, lr: 0.05 } },
  { name: "gbdt-d3-t120-lr10", gbdt: { maxDepth: 3, trees: 120, lr: 0.1 } },
  { name: "gbdt-d4-t160-lr05", gbdt: { maxDepth: 4, trees: 160, lr: 0.05 } },
  { name: "gbdt-d4-t100-lr10", gbdt: { maxDepth: 4, trees: 100, lr: 0.1 } },
  { name: "gbdt-d2-t240-lr05", gbdt: { maxDepth: 2, trees: 240, lr: 0.05 } },
  { name: "gbdt-d3-t300-lr03", gbdt: { maxDepth: 3, trees: 300, lr: 0.03 } },
  { name: "gbdt-d4-t240-lr03", gbdt: { maxDepth: 4, trees: 240, lr: 0.03 } },
  { name: "gbdt-d3-t200-lr05-reg", gbdt: { maxDepth: 3, trees: 200, lr: 0.05, minLeaf: 40, lambda: 3 } },
  { name: "gbdt-d2-t300-lr03-reg", gbdt: { maxDepth: 2, trees: 300, lr: 0.03, minLeaf: 40, lambda: 3 } },
];

// Label horizon is a hyperparameter selected on inner OOF (validation) only.
// Folds use the max horizon as embargo so no horizon choice can leak.
const HORIZONS = [6, 12, 24];
const MAX_HORIZON = Math.max(...HORIZONS);

function btOptsFromParams(params) {
  return params.useReversal === false
    ? { reversalLow: -1, reversalHigh: 2 }
    : { reversalLow: 0.4, reversalHigh: 0.6 };
}

// Tuning objective: Wilson lower bound of win rate (penalises lucky small
// samples) blended with profit factor. Feasible = enough trades + PF>=1 +
// positive expectancy on validation (OOF) data.
function tuningScore(m) {
  return 0.7 * m.winRateCI95[0] + 0.3 * (Math.min(m.profitFactor, 2) / 2);
}
function pickStrategyParams(results) {
  const feasible = results.filter((r) => r.metrics.trades >= 12 && r.metrics.profitFactor >= 1.0 && r.metrics.expectancy > 0);
  if (feasible.length) return feasible.sort((a, b) => tuningScore(b.metrics) - tuningScore(a.metrics))[0];
  const some = results.filter((r) => r.metrics.trades >= 8);
  if (some.length) return some.sort((a, b) => tuningScore(b.metrics) - tuningScore(a.metrics))[0];
  const few = results.filter((r) => r.metrics.trades >= 3);
  if (few.length) return few.sort((a, b) => b.metrics.winRateCI95[0] - a.metrics.winRateCI95[0])[0];
  return results.sort((a, b) => b.metrics.trades - a.metrics.trades)[0];
}

function runBenchmark(candles, datasetLabel) {
  const { features, aux } = buildFeaturesV2(candles);
  const labelsByHorizon = {};
  for (const h of HORIZONS) labelsByHorizon[h] = labelDirectional(candles, h);
  const sampleIdx = [];
  for (let i = 0; i < candles.length; i++) {
    if (features[i] && labelsByHorizon[MAX_HORIZON][i] !== null) sampleIdx.push(i);
  }
  const Xof = (idxs) => idxs.map((i) => features[i]);
  const yof = (idxs, h) => idxs.map((i) => labelsByHorizon[h][i]);

  const folds = makeWalkForwardFolds(sampleIdx, { folds: 5, horizon: MAX_HORIZON, initialTrainFrac: 0.4 });
  const foldReports = [];
  const allTestProbs = [], allTestY = [];
  let selectiveSelected = 0, selectiveCorrect = 0;
  const stratState = {}; // per strategy: chained capital + trades + equity
  for (const key of Object.keys(STRATEGIES)) {
    stratState[key] = { capital: 10000, trades: [], equityCurve: [], perFold: [], tunedParams: [] };
  }
  let bhCompound = 1;

  for (const fold of folds) {
    const t0 = Date.now();
    const innerFolds = makeInnerFolds(fold.trainIdx, { blocks: 3, horizon: MAX_HORIZON });

    // --- Hyperparameter + horizon selection on inner OOF predictions ---
    let best = null;
    for (const h of HORIZONS) {
      for (const cand of CANDIDATES) {
        const oofProbs = [], oofY = [];
        for (const inner of innerFolds) {
          const model = trainEnsemble(Xof(inner.fitIdx), yof(inner.fitIdx, h), { gbdt: cand.gbdt, seed: 1000 + fold.fold });
          const p = predictEnsemble(model, Xof(inner.valIdx));
          oofProbs.push(...p); oofY.push(...yof(inner.valIdx, h));
        }
        const sel = tuneDelta(oofProbs, oofY, { minCoverage: 0.2 });
        const overall = accuracyFromProbs(oofProbs, oofY);
        const score = { cand, horizon: h, oofProbs, oofY, sel, overall };
        if (best === null || sel.selectiveAccuracy > best.sel.selectiveAccuracy ||
            (sel.selectiveAccuracy === best.sel.selectiveAccuracy && overall > best.overall)) {
          best = score;
        }
      }
    }

    // OOF index alignment for calibration + strategy tuning
    const oofIdx = [];
    for (const inner of innerFolds) oofIdx.push(...inner.valIdx);
    const platt = plattFit(best.oofProbs, best.oofY);
    const oofCal = plattApply(platt, best.oofProbs);
    const tunedDelta = tuneDelta(oofCal, best.oofY, { minCoverage: 0.2 });

    const probsArrOOF = new Array(candles.length).fill(null);
    oofIdx.forEach((idx, k) => { probsArrOOF[idx] = oofCal[k]; });
    const oofStart = Math.min(...oofIdx);
    const trainEnd = Math.max(...fold.trainIdx);

    // --- Strategy threshold tuning on OOF span only ---
    const tunedParams = {};
    for (const [key, strat] of Object.entries(STRATEGIES)) {
      const results = [];
      for (const params of strat.tuningGrid) {
        const ctx = { candles, aux, probs: probsArrOOF };
        const signals = buildSignals(key, ctx, params, oofStart, trainEnd);
        const bt = runStrategyBacktest(candles, signals, {
          atrArr: aux.atr, probs: probsArrOOF, startCapital: 10000,
          fromIdx: oofStart, toIdx: trainEnd, ...btOptsFromParams(params),
        });
        const metrics = strategyMetrics(bt.trades, bt.equityCurve, { startCapital: 10000, evaluatedCandles: oofIdx.length });
        results.push({ params, metrics });
      }
      const picked = pickStrategyParams(results);
      tunedParams[key] = picked.params;
      stratState[key].tunedParams.push({ fold: fold.fold, params: picked.params, oofWinRate: picked.metrics.winRate, oofTrades: picked.metrics.trades });
    }

    // --- Final fold model on full train, predict untouched test ---
    const finalModel = trainEnsemble(Xof(fold.trainIdx), yof(fold.trainIdx, best.horizon), { gbdt: best.cand.gbdt, seed: 2000 + fold.fold });
    const testProbsRaw = predictEnsemble(finalModel, Xof(fold.testIdx));
    const testProbs = plattApply(platt, testProbsRaw);
    const testY = yof(fold.testIdx, best.horizon);

    const conf = confusionFromProbs(testProbs, testY);
    const pr = precisionRecall(conf);
    const selTest = selectiveMetrics(testProbs, testY, tunedDelta.delta);
    const baseline = Math.max(testY.reduce((s, v) => s + v, 0) / testY.length, 1 - testY.reduce((s, v) => s + v, 0) / testY.length);

    allTestProbs.push(...testProbs); allTestY.push(...testY);
    selectiveSelected += selTest.selected;
    selectiveCorrect += Math.round(selTest.selectiveAccuracy * selTest.selected);

    // --- Strategy evaluation on test fold ---
    const probsArrTest = new Array(candles.length).fill(null);
    fold.testIdx.forEach((idx, k) => { probsArrTest[idx] = testProbs[k]; });
    const testStart = fold.testIdx[0], testEnd = fold.testIdx[fold.testIdx.length - 1];
    const foldStrat = {};
    for (const key of Object.keys(STRATEGIES)) {
      const ctx = { candles, aux, probs: probsArrTest };
      const signals = buildSignals(key, ctx, tunedParams[key], testStart, testEnd);
      const st = stratState[key];
      const bt = runStrategyBacktest(candles, signals, {
        atrArr: aux.atr, probs: probsArrTest, startCapital: st.capital,
        fromIdx: testStart, toIdx: testEnd, ...btOptsFromParams(tunedParams[key]),
      });
      const metrics = strategyMetrics(bt.trades, bt.equityCurve, { startCapital: st.capital, evaluatedCandles: fold.testIdx.length });
      foldStrat[key] = { ...metrics, params: tunedParams[key] };
      st.trades.push(...bt.trades);
      st.equityCurve.push(...bt.equityCurve);
      st.capital = bt.finalEquity;
      st.perFold.push({ fold: fold.fold, ...metrics });
    }

    const bh = buyAndHoldPct(candles, testStart, testEnd);
    bhCompound *= 1 + bh / 100;

    foldReports.push({
      fold: fold.fold,
      trainSamples: fold.trainIdx.length,
      testSamples: fold.testIdx.length,
      testRange: [new Date(candles[testStart].openTime).toISOString(), new Date(candles[testEnd].openTime).toISOString()],
      chosenCandidate: best.cand.name,
      chosenHorizon: best.horizon,
      oofSelective: best.sel,
      tunedDelta: tunedDelta.delta,
      testOverallAccuracy: accuracyFromProbs(testProbs, testY),
      testSelective: selTest,
      majorityBaseline: baseline,
      confusion: conf, precisionRecall: pr,
      brier: brierScore(testProbs, testY),
      buyAndHoldPct: bh,
      strategies: foldStrat,
      seconds: Number(((Date.now() - t0) / 1000).toFixed(1)),
    });
    console.log(`[${datasetLabel}] fold ${fold.fold}: model=${best.cand.name} h=${best.horizon} overall=${(foldReports[fold.fold].testOverallAccuracy * 100).toFixed(1)}% selective=${(selTest.selectiveAccuracy * 100).toFixed(1)}% cov=${(selTest.coverage * 100).toFixed(0)}% | confluence WR=${(foldStrat.confluence.winRate * 100).toFixed(0)}% (${foldStrat.confluence.trades} trades) | ${foldReports[fold.fold].seconds}s`);
  }

  // --- Aggregates ---
  const aggConf = confusionFromProbs(allTestProbs, allTestY);
  const modelAgg = {
    testSamples: allTestY.length,
    overallAccuracy: accuracyFromProbs(allTestProbs, allTestY),
    selectiveAccuracy: selectiveSelected > 0 ? selectiveCorrect / selectiveSelected : 0,
    selectiveCoverage: allTestY.length ? selectiveSelected / allTestY.length : 0,
    selectiveSelected,
    majorityBaseline: Math.max(allTestY.reduce((s, v) => s + v, 0) / allTestY.length, 1 - allTestY.reduce((s, v) => s + v, 0) / allTestY.length),
    confusion: aggConf,
    precisionRecall: precisionRecall(aggConf),
    brier: brierScore(allTestProbs, allTestY),
  };
  const stratAgg = {};
  for (const [key, st] of Object.entries(stratState)) {
    stratAgg[key] = {
      ...strategyMetrics(st.trades, st.equityCurve, { startCapital: 10000, evaluatedCandles: allTestY.length }),
      perFold: st.perFold,
      tunedParams: st.tunedParams,
    };
  }
  return {
    datasetLabel,
    candleCount: candles.length,
    sampleCount: sampleIdx.length,
    folds: foldReports,
    model: modelAgg,
    strategies: stratAgg,
    buyAndHoldPct: (bhCompound - 1) * 100,
  };
}

function pct(x, d = 1) { return `${(x * 100).toFixed(d)}%`; }
function num(x, d = 2) { return Number.isFinite(x) ? x.toFixed(d) : "inf"; }

function strategyTable(stratAgg, bhPct) {
  const rows = Object.entries(stratAgg).map(([key, m]) => {
    const name = STRATEGIES[key].name.split(" (")[0];
    return `| ${name} | ${pct(m.winRate)} [${pct(m.winRateCI95[0], 0)}–${pct(m.winRateCI95[1], 0)}] | ${m.trades} | ${m.selectivityPct.toFixed(2)}% | ${num(m.profitFactor)} | ${num(m.expectancy)} | ${num(m.totalReturnPct)}% | ${num(m.maxDrawdownPct)}% |`;
  });
  return [
    "| Strategy | Win rate (95% CI) | Trades | Selectivity | Profit factor | Expectancy/trade (USDT) | Return | Max DD |",
    "| --- | --- | --- | --- | --- | --- | --- | --- |",
    ...rows,
    `| Buy & hold (same test spans) | — | — | — | — | — | ${num(bhPct)}% | — |`,
  ].join("\n");
}

function verdictText(real) {
  const lines = [];
  const target = 0.93;
  let hit = [];
  for (const [key, m] of Object.entries(real.strategies)) {
    if (key === "modelOnly") continue;
    if (m.winRate >= target && m.trades >= 20) hit.push(`${STRATEGIES[key].name.split(" (")[0]} (${pct(m.winRate)} over ${m.trades} trades, selectivity ${m.selectivityPct.toFixed(2)}%)`);
  }
  if (hit.length) {
    lines.push(`**93% strategy win-rate target: HIT on real data** by ${hit.join("; ")}. Treat with care: win rate alone is not profit — check profit factor, expectancy and drawdown in the table, and the confidence interval width.`);
  } else {
    const ranked = Object.entries(real.strategies)
      .filter(([k]) => k !== "modelOnly")
      .sort((a, b) => b[1].winRate - a[1].winRate);
    const [bestKey, bestM] = ranked[0];
    lines.push(`**93% strategy win-rate target: NOT hit on real data.** Closest: ${STRATEGIES[bestKey].name.split(" (")[0]} at ${pct(bestM.winRate)} win rate over ${bestM.trades} trades (selectivity ${bestM.selectivityPct.toFixed(2)}%, 95% CI ${pct(bestM.winRateCI95[0], 0)}–${pct(bestM.winRateCI95[1], 0)}).`);
    lines.push(`Model selective accuracy on real data: ${pct(real.model.selectiveAccuracy)} at ${pct(real.model.selectiveCoverage, 0)} coverage; overall directional accuracy ${pct(real.model.overallAccuracy)} vs majority baseline ${pct(real.model.majorityBaseline)}.`);
    lines.push("Why 93% is hard honestly: hourly BTC direction is close to a coin flip after costs; published and practical edges at this horizon are a few percentage points, not 40+. A 93% win rate with 2.5-3R targets would require near-perfect entries, which no causal feature set on public OHLCV honestly delivers. What could plausibly move the number: (1) more data (years, multiple symbols) for stabler estimates, (2) higher timeframe (4h/1d) where trends persist longer, (3) richer inputs (order-book, funding, on-chain) beyond OHLCV, (4) accepting far lower selectivity (a handful of trades can show 93%+ by luck — the CI column exposes that). We report the honest number instead of inflating it.");
  }
  return lines.join("\n\n");
}

function buildReport(real, realMeta, synth, synthMeta) {
  const foldRows = real.folds.map((f) =>
    `| ${f.fold} | ${f.testRange[0].slice(0, 10)} → ${f.testRange[1].slice(0, 10)} | ${f.chosenCandidate} (h=${f.chosenHorizon}) | ${pct(f.testOverallAccuracy)} | ${pct(f.testSelective.selectiveAccuracy)} | ${pct(f.testSelective.coverage, 0)} | ${pct(f.majorityBaseline)} | ${num(f.buyAndHoldPct)}% |`
  ).join("\n");
  const stratFoldRows = Object.entries(real.strategies).map(([key, m]) =>
    `| ${STRATEGIES[key].name.split(" (")[0]} | ${m.perFold.map((pf) => `${pct(pf.winRate, 0)} (${pf.trades})`).join(" | ")} |`
  ).join("\n");

  return `# Trading Pipeline v2 — 93% Benchmark (honest walk-forward)

> Paper trading only. Education/research tooling, **not financial advice**.
> Past backtest performance does not predict future results. No real orders
> were placed; no exchange account is connected; no API keys are used.

Generated: ${new Date().toISOString()}

## Benchmark definition

- **Primary (strategy) target:** win rate >= 93% on **taken trades only**.
  Strategies are selective by design (regime gate + confluence + model
  probability); they do not trade every candle. Reported with selectivity %
  (trades / test candles), profit factor, expectancy per trade, max
  drawdown, and a Wilson 95% confidence interval for win rate.
- **Model target:** selective directional accuracy >= 93% on high-confidence
  signals (|p-0.5| >= delta) with coverage >= 20%, plus overall directional
  accuracy. Delta tuned on validation (inner OOF) only.
- **Protocol:** expanding walk-forward, 5 folds; purged splits with embargo
  = max label horizon (${MAX_HORIZON} candles); features causal; scaler fitted on
  train only; hyperparameters, label horizon, Platt calibration, selective
  delta and strategy thresholds tuned only on inner out-of-fold predictions
  inside each train period. Test folds are untouched until scoring.
- **Labels:** directional — 1 if close rises over the next H candles, with
  H selected per fold on validation from {${HORIZONS.join(", ")}}.
- **Costs:** 0.1% fee per side + 0.05% slippage; entries fill at next open;
  stop assumed before take-profit when both touch in one candle.

## Data

- **Real (primary):** ${realMeta.symbol} ${realMeta.interval}, ${realMeta.candleCount} candles from ${realMeta.source}, fetched ${realMeta.fetchedAt}; range ${realMeta.firstCandle} → ${realMeta.lastCandle}; max gap ${realMeta.maxGapHours}h. Public data, no key.
- **Synthetic (sanity only):** ${synthMeta.symbol} ${synthMeta.interval}, ${synthMeta.candles.length} candles, synthetic=${synthMeta.synthetic}. Synthetic numbers demonstrate the pipeline only and are **not market evidence**.

## Model results — REAL data

| Fold | Test range | Chosen model | Overall acc | Selective acc | Coverage | Majority baseline | Buy & hold |
| --- | --- | --- | --- | --- | --- | --- | --- |
${foldRows}

**Aggregate (all test folds, ${real.model.testSamples} samples):**
- Overall directional accuracy: **${pct(real.model.overallAccuracy)}** (majority baseline ${pct(real.model.majorityBaseline)})
- Selective accuracy: **${pct(real.model.selectiveAccuracy)}** at ${pct(real.model.selectiveCoverage, 0)} coverage (${real.model.selectiveSelected} selected)
- Precision/recall (up class): ${pct(real.model.precisionRecall.precisionPos)} / ${pct(real.model.precisionRecall.recallPos)}; (down class): ${pct(real.model.precisionRecall.precisionNeg)} / ${pct(real.model.precisionRecall.recallNeg)}
- Confusion: TP ${real.model.confusion.tp}, FP ${real.model.confusion.fp}, TN ${real.model.confusion.tn}, FN ${real.model.confusion.fn}
- Brier score: ${num(real.model.brier, 4)} (0.25 = coin flip)

## Strategy results — REAL data (primary benchmark)

${strategyTable(real.strategies, real.buyAndHoldPct)}

Per-fold win rate (trades):

| Strategy | Fold 0 | Fold 1 | Fold 2 | Fold 3 | Fold 4 |
| --- | --- | --- | --- | --- | --- |
${stratFoldRows}

Strategy definitions:
- **Confluence:** trending regime only (EMA21/55 alignment + slope, ADX>20; flat in range regime or ATR percentile >=92) and model probability above tuned threshold are mandatory; then a confluence score over 4 factors — pullback to EMA21/BB-mid zone, RSI reset (dipped 40-55 within 3 candles, turning up; mirror down), MACD histogram momentum turn, volume z above tuned floor — must reach the tuned minimum (2-4). Exit: ATR stop/target (tuned 1.5-2x / 2-3.5x), trailing after +1R (tuned on/off), 24-candle time stop, optional model-reversal exit.
- **Breakout Momentum:** Bollinger squeeze (bandwidth percentile <25 within 5 candles) + close beyond band + volume surge + model support. Exit: 1.8xATR stop, 3xATR target, 36-candle time stop.
- **Mean Reversion:** range regime (ADX<22), close at BB extreme, RSI extreme turning back, model support; target BB mid / 1.5xATR, stop 1.5xATR, 18-candle time stop.
- **Model-only baseline:** trades every high-probability candle signal (the "every candle" comparison).
- Position size 20% of paper capital per trade, max 5 trades/day, 15% drawdown kill-switch. Shorts are simulated (paper).

## Verdict on the 93% target

${verdictText(real)}

## Synthetic sanity run (NOT market evidence)

Model: overall ${pct(synth.model.overallAccuracy)}, selective ${pct(synth.model.selectiveAccuracy)} at ${pct(synth.model.selectiveCoverage, 0)}% coverage (baseline ${pct(synth.model.majorityBaseline)}).

${strategyTable(synth.strategies, synth.buyAndHoldPct)}

Synthetic regimes are learnable by construction; high numbers here validate code paths (training, calibration, strategy plumbing), not trading edge.

## Methodology notes

- Features v2 (${"35"} causal features): multi-horizon log returns, RSI 7/14/21, EMA ratios + slope, MACD hist/line/slope, Bollinger %B/bandwidth/mid-distance, ATR% + ATR percentile (volatility regime), volume z-score, OBV slope, candle body/wick ratios, hour-of-day cyclical, SMA distances, ADX + DI difference, lagged return/RSI/MACD.
- Model: gradient-boosted trees (histogram splits, Newton leaf values, row/feature subsampling) ensembled 70/30 with logistic regression on train-fitted scaler; class-weighted; Platt calibration fitted on inner OOF predictions.
- Hyperparameter grid per fold: ${CANDIDATES.map((c) => c.name).join(", ")} x horizons {${HORIZONS.join(", ")}} — selected by inner-OOF selective accuracy (coverage >= 20%).
- Strategy tuning objective: Wilson lower bound of win rate blended with profit factor; feasible requires >=12 validation trades, PF >= 1, positive expectancy. Exit variants (TP/stop multiples, trailing on/off, model-reversal on/off, long-only) are part of the tuned grid.
- Human-feedback weighting remains supported in train-v2.mjs (approve 2x, reject 0.25x); this benchmark run used no feedback entries.

## Honest caveats

- One symbol (BTC), one venue's public candles, ~12.5 months of hourly data. Results may not generalise across regimes, symbols, or timeframes.
- Backtests assume fills at next open with fixed slippage; real spreads, partial fills, and latency differ. Shorts are simulated without borrow/funding costs.
- Win rate is not profitability: a strategy can win often and still lose money if average loss >> average win. Judge by profit factor, expectancy and drawdown together.
- 93% was treated as a target to test honestly, not a number to manufacture. Thresholds were tuned on validation only; test folds were never used for tuning.
`;
}

function loadDataset(path) {
  const d = JSON.parse(readFileSync(path, "utf8"));
  return d;
}

const realPath = join(here, "data", "BTC-USD-1h-real.json");
const synthPath = join(here, "data", "BTCUSDT-1h.json");
if (!existsSync(realPath)) {
  console.error("Real dataset missing. Run: node data/fetch-real.mjs");
  process.exit(1);
}
const realData = loadDataset(realPath);
console.log(`REAL: ${realData.candleCount} candles from ${realData.source}`);
const real = runBenchmark(realData.candles, "real");

let synth = null, synthData = null;
if (existsSync(synthPath)) {
  synthData = loadDataset(synthPath);
  console.log(`SYNTHETIC sanity: ${synthData.candles.length} candles`);
  synth = runBenchmark(synthData.candles, "synthetic");
}

const report = buildReport(real, realData, synth, synthData);
writeFileSync(join(here, "BENCHMARK.md"), report);
mkdirSync(join(here, "model"), { recursive: true });
writeFileSync(join(here, "model", "benchmark-results.json"), JSON.stringify({ generatedAt: new Date().toISOString(), real, synth }, null, 2));
console.log("\nBENCHMARK.md written.");
console.log(`REAL model: overall ${(real.model.overallAccuracy * 100).toFixed(1)}% selective ${(real.model.selectiveAccuracy * 100).toFixed(1)}% cov ${(real.model.selectiveCoverage * 100).toFixed(0)}%`);
for (const [k, m] of Object.entries(real.strategies)) {
  console.log(`REAL ${k}: WR ${(m.winRate * 100).toFixed(1)}% trades ${m.trades} sel ${m.selectivityPct.toFixed(2)}% PF ${Number.isFinite(m.profitFactor) ? m.profitFactor.toFixed(2) : "inf"} ret ${m.totalReturnPct.toFixed(2)}% DD ${m.maxDrawdownPct.toFixed(2)}%`);
}
