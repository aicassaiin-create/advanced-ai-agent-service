// ICT benchmark: honest walk-forward evaluation of mechanical ICT setups.
// Protocol mirrors BENCHMARK.md: expanding walk-forward, 5 folds, purged
// splits with embargo = max holding horizon (48 candles). Parameters
// (swing fractal n, displacement multiple, FVG min size, target variant)
// are tuned ONLY on an inner validation slice of each train period; test
// folds are scored once with the chosen parameters.
//
// Usage: node benchmark-ict.mjs
// Writes BENCHMARK-ICT.md and model/benchmark-ict-results.json.
// Paper trading only. Not financial advice.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { detectICT, inKillzone } from "./engine/ict.mjs";
import { STRATEGY_GENERATORS, simulateSetups, rMetrics, TIME_STOP } from "./engine/ict-strategies.mjs";
import { makeWalkForwardFolds, makeInnerFolds } from "./engine/folds.mjs";
import { strategyMetrics, buyAndHoldPct } from "./engine/backtest-v2.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const EMBARGO = TIME_STOP; // 48
const WARMUP = 300;

const PARAM_GRID = [];
for (const swingN of [2, 3])
  for (const dispMult of [1.2, 1.5, 2.0])
    for (const fvgMinAtr of [0.05, 0.1, 0.2])
      for (const targetMode of ["2R", "pool"])
        PARAM_GRID.push({ swingN, dispMult, fvgMinAtr, targetMode });

const DEFAULT_PARAMS = { swingN: 2, dispMult: 1.5, fvgMinAtr: 0.1, targetMode: "2R" };

function loadDataset(file) {
  const raw = JSON.parse(fs.readFileSync(path.join(HERE, "data", file), "utf8"));
  const candles = raw.candles;
  return {
    file, candles,
    label: `${raw.symbol} ${raw.interval}, ${candles.length} candles from ${raw.source}`,
    range: `${new Date(candles[0].openTime).toISOString()} → ${new Date(candles[candles.length - 1].openTime).toISOString()}`,
  };
}

// Detection cache keyed by (swingN, dispMult, fvgMinAtr); setups cached per
// (detection key, strategy, targetMode). Detection is causal, so generating
// over the full series and slicing by index leaks nothing: tuning only ever
// scores trades inside train/validation windows.
function buildCaches(candles) {
  const detCache = new Map();
  const setupCache = new Map();
  const detKey = (p) => `${p.swingN}|${p.dispMult}|${p.fvgMinAtr}`;
  function getDet(p) {
    const k = detKey(p);
    if (!detCache.has(k)) detCache.set(k, detectICT(candles, p));
    return detCache.get(k);
  }
  function getSetups(strategyName, p) {
    const k = `${detKey(p)}|${strategyName}|${p.targetMode}`;
    if (!setupCache.has(k)) {
      const gen = STRATEGY_GENERATORS.find((g) => g.name === strategyName);
      setupCache.set(k, gen.gen(candles, getDet(p), { targetMode: p.targetMode }));
    }
    return setupCache.get(k);
  }
  return { getDet, getSetups };
}

function scoreWindow(candles, caches, strategyName, params, fromIdx, toIdx) {
  const det = caches.getDet(params);
  const setups = caches.getSetups(strategyName, params);
  const { trades, equityCurve } = simulateSetups(candles, det, setups, { fromIdx, toIdx });
  const m = strategyMetrics(trades, equityCurve, { evaluatedCandles: Math.max(1, toIdx - fromIdx) });
  return { trades, equityCurve, metrics: { ...m, ...rMetrics(trades) } };
}

function tuneOnValidation(candles, caches, strategyName, trainIdx) {
  const inner = makeInnerFolds(trainIdx, { blocks: 2, horizon: EMBARGO, initialFrac: 0.5 });
  const last = inner[inner.length - 1];
  if (!last || last.valIdx.length === 0) return { params: DEFAULT_PARAMS, val: null };
  const valStart = last.valIdx[0];
  const valEnd = last.valIdx[last.valIdx.length - 1];
  let best = null;
  for (const p of PARAM_GRID) {
    const { metrics } = scoreWindow(candles, caches, strategyName, p, valStart, valEnd);
    const feasible = metrics.trades >= 8;
    const score = feasible
      ? metrics.expectancyR * 10 + metrics.winRateCI95[0] + Math.min(metrics.profitFactor, 3) * 0.1
      : -100 + metrics.trades;
    if (!best || score > best.score) best = { params: p, score, metrics };
  }
  return { params: best.params, val: { start: valStart, end: valEnd, metrics: best.metrics } };
}

function runDataset(ds) {
  const candles = ds.candles;
  const n = candles.length;
  const caches = buildCaches(candles);
  const indices = [];
  for (let i = WARMUP; i < n; i++) indices.push(i);
  const folds = makeWalkForwardFolds(indices, { folds: 5, horizon: EMBARGO, initialTrainFrac: 0.4 });

  const strategyResults = {};
  const testRanges = folds.map((f) => [f.testStart, f.testEnd]);
  for (const { name } of STRATEGY_GENERATORS) {
    const perFold = [];
    const allTrades = [];
    let testCandles = 0;
    let equity = 10000;
    const equityCurveAll = [{ time: candles[folds[0].testStart].openTime, equity }];
    for (const fold of folds) {
      const { params, val } = tuneOnValidation(candles, caches, name, fold.trainIdx);
      const det = caches.getDet(params);
      const setups = caches.getSetups(name, params);
      const { trades } = simulateSetups(candles, det, setups, {
        fromIdx: fold.testStart, toIdx: fold.testEnd, startCapital: equity,
      });
      const m = strategyMetrics(trades, [{ time: 0, equity }], { startCapital: equity, evaluatedCandles: fold.testEnd - fold.testStart });
      for (const t of trades) {
        equity += t.pnl;
        equityCurveAll.push({ time: t.exitTime, equity });
      }
      perFold.push({
        fold: fold.fold, params,
        valTrades: val ? val.metrics.trades : 0,
        trades: trades.length, winRate: m.winRate,
        testStart: fold.testStart, testEnd: fold.testEnd,
      });
      allTrades.push(...trades);
      testCandles += fold.testEnd - fold.testStart;
    }
    const agg = strategyMetrics(allTrades, equityCurveAll, { evaluatedCandles: testCandles });
    strategyResults[name] = { perFold, aggregate: { ...agg, ...rMetrics(allTrades) }, trades: allTrades };
  }

  // Buy & hold over the pooled test spans (compounded per fold)
  let bh = 1;
  for (const f of folds) bh *= 1 + buyAndHoldPct(candles, f.testStart, f.testEnd) / 100;
  const buyHoldPct = (bh - 1) * 100;

  // --- Concept diagnostics on pooled test folds (default params) ---
  const det = caches.getDet(DEFAULT_PARAMS);
  const inTest = (i) => testRanges.some(([a, b]) => i >= a && i <= b);
  const diagnostics = conceptDiagnostics(candles, det, inTest);

  return { folds: folds.map((f) => ({ fold: f.fold, testStart: f.testStart, testEnd: f.testEnd, trainCount: f.trainIdx.length })), strategyResults, buyHoldPct, diagnostics };
}

function conceptDiagnostics(candles, det, inTest) {
  const atrArr = det.atrArr;
  const H = 10;
  // P(reversal | sweep): within H candles, price moves >=1 ATR in the
  // reversal direction before >=1 ATR in the continuation direction.
  let sweepN = 0, sweepRev = 0, sweepKzN = 0, sweepKzRev = 0, sweepNoKzN = 0, sweepNoKzRev = 0;
  let baseN = 0, baseUp = 0;
  for (const s of det.sweeps) {
    if (!inTest(s.index) || s.index + H >= candles.length) continue;
    const a = atrArr[s.index];
    if (!a) continue;
    const ref = candles[s.index].close;
    const revDir = s.side === "sell" ? 1 : -1; // sell-side swept -> reversal is up
    let outcome = 0;
    for (let j = s.index + 1; j <= s.index + H; j++) {
      const up = candles[j].high - ref >= a;
      const dn = ref - candles[j].low >= a;
      if (up && dn) { outcome = 0; break; }
      if (up) { outcome = 1; break; }
      if (dn) { outcome = -1; break; }
    }
    sweepN++;
    const rev = outcome === revDir;
    if (rev) sweepRev++;
    const kz = inKillzone(candles[s.index], "london") || inKillzone(candles[s.index], "newYorkAM");
    if (kz) { sweepKzN++; if (rev) sweepKzRev++; } else { sweepNoKzN++; if (rev) sweepNoKzRev++; }
  }
  // Base rate: P(up 1 ATR first) at arbitrary test candles (every 10th)
  for (let i = 0; i + H < candles.length; i += 10) {
    if (!inTest(i)) continue;
    const a = atrArr[i];
    if (!a) continue;
    const ref = candles[i].close;
    for (let j = i + 1; j <= i + H; j++) {
      const up = candles[j].high - ref >= a;
      const dn = ref - candles[j].low >= a;
      if (up && dn) break;
      if (up) { baseN++; baseUp++; break; }
      if (dn) { baseN++; break; }
    }
  }
  // FVG fill / touch within 20 candles
  let fvgN = 0, fvgFill = 0, fvgTouch = 0, fvgDispN = 0, fvgDispFill = 0;
  for (const g of det.fvgs) {
    if (!inTest(g.index) || g.index + 20 >= candles.length) continue;
    fvgN++;
    if (g.filledAt !== null && g.filledAt - g.index <= 20) fvgFill++;
    if (g.touchedAt !== null && g.touchedAt - g.index <= 20) fvgTouch++;
    if (g.displacement) {
      fvgDispN++;
      if (g.filledAt !== null && g.filledAt - g.index <= 20) fvgDispFill++;
    }
  }
  // P(continuation | BOS): new extreme >=0.5 ATR beyond break candle within
  // H candles before a 1 ATR retrace against the break.
  let bosN = 0, bosCont = 0, mssN = 0, mssCont = 0;
  for (const e of det.events) {
    if (!inTest(e.index) || e.index + H >= candles.length) continue;
    const a = atrArr[e.index];
    if (!a) continue;
    const ext = e.extreme;
    let cont = false;
    for (let j = e.index + 1; j <= e.index + H; j++) {
      if (e.dir === "up") {
        if (candles[j].high >= ext + 0.5 * a) { cont = true; break; }
        if (candles[j].low <= ext - a) break;
      } else {
        if (candles[j].low <= ext - 0.5 * a) { cont = true; break; }
        if (candles[j].high >= ext + a) break;
      }
    }
    if (e.kind === "BOS") { bosN++; if (cont) bosCont++; } else { mssN++; if (cont) mssCont++; }
  }
  // OB first-touch reaction: >=1 ATR favourable move within H before close-through
  let obN = 0, obReact = 0;
  for (const ob of det.obs) {
    if (ob.touchedAt === null || !inTest(ob.touchedAt) || ob.touchedAt + H >= candles.length) continue;
    const a = atrArr[ob.touchedAt];
    if (!a) continue;
    const ref = candles[ob.touchedAt].close;
    obN++;
    for (let j = ob.touchedAt + 1; j <= ob.touchedAt + H; j++) {
      if (ob.dir === "bull") {
        if (candles[j].close < ob.low) break;
        if (candles[j].high - ref >= a) { obReact++; break; }
      } else {
        if (candles[j].close > ob.high) break;
        if (ref - candles[j].low >= a) { obReact++; break; }
      }
    }
  }
  const pct = (x, n) => (n ? (x / n) * 100 : 0);
  return {
    sweepReversal: { n: sweepN, p: pct(sweepRev, sweepN) },
    sweepReversalKZ: { n: sweepKzN, p: pct(sweepKzRev, sweepKzN) },
    sweepReversalNoKZ: { n: sweepNoKzN, p: pct(sweepNoKzRev, sweepNoKzN) },
    baseRateUpFirst: { n: baseN, p: pct(baseUp, baseN) },
    fvgFill20: { n: fvgN, p: pct(fvgFill, fvgN) },
    fvgTouch20: { n: fvgN, p: pct(fvgTouch, fvgN) },
    fvgDispFill20: { n: fvgDispN, p: pct(fvgDispFill, fvgDispN) },
    bosContinuation: { n: bosN, p: pct(bosCont, bosN) },
    mssContinuation: { n: mssN, p: pct(mssCont, mssN) },
    obReaction: { n: obN, p: pct(obReact, obN) },
  };
}

// --- Report ---------------------------------------------------------------
function fmtPct(x, d = 1) { return `${x.toFixed(d)}%`; }
function fmtPF(x) { return x === Infinity ? "inf" : x.toFixed(2); }
function paramsStr(p) { return `n=${p.swingN}, disp=${p.dispMult}xATR, fvg>=${p.fvgMinAtr}xATR, target=${p.targetMode}`; }

function strategyTable(res) {
  const rows = [];
  for (const [name, r] of Object.entries(res.strategyResults)) {
    const a = r.aggregate;
    rows.push(`| ${name} | ${fmtPct(a.winRate * 100)} [${Math.round(a.winRateCI95[0] * 100)}%–${Math.round(a.winRateCI95[1] * 100)}%] | ${a.trades} | ${fmtPct(a.selectivityPct, 2)} | ${fmtPF(a.profitFactor)} | ${a.expectancyR.toFixed(2)}R | ${a.avgWinR.toFixed(2)}R | ${a.avgLossR.toFixed(2)}R | ${fmtPct(a.totalReturnPct)} | ${fmtPct(a.maxDrawdownPct)} |`);
  }
  return rows.join("\n");
}

function verdict(res) {
  let best = null;
  for (const [name, r] of Object.entries(res.strategyResults)) {
    const a = r.aggregate;
    if (a.trades >= 30 && a.winRate >= 0.93 && a.profitFactor > 1) {
      return { hit: true, name, a };
    }
    if (a.trades >= 10 && (!best || a.winRate > best.a.winRate)) best = { name, a };
  }
  return { hit: false, best };
}

function diagnosticsTable(d) {
  const row = (label, x, note) => `| ${label} | ${x.n} | ${fmtPct(x.p)} | ${note} |`;
  return [
    row("P(reversal ≥1 ATR within 10 | liquidity sweep)", d.sweepReversal, "ICT claim: sweeps precede reversals"),
    row("…sweeps inside London/NY killzones", d.sweepReversalKZ, "killzone refinement"),
    row("…sweeps outside killzones", d.sweepReversalNoKZ, "killzone refinement"),
    row("Base rate P(up ≥1 ATR first, arbitrary candle)", d.baseRateUpFirst, "coin-flip reference ≈50%"),
    row("P(FVG fully filled within 20 candles)", d.fvgFill20, "ICT claim: price returns to fill gaps"),
    row("P(FVG touched/mitigated within 20)", d.fvgTouch20, "weaker form of the fill claim"),
    row("P(displacement FVG filled within 20)", d.fvgDispFill20, "gaps left by displacement"),
    row("P(continuation ≥0.5 ATR | BOS)", d.bosContinuation, "ICT claim: BOS = trend continues"),
    row("P(continuation ≥0.5 ATR | MSS)", d.mssContinuation, "MSS as reversal confirmation"),
    row("P(≥1 ATR reaction | first OB touch)", d.obReaction, "ICT claim: OBs react"),
  ].join("\n");
}

function datasetSection(ds, res, heading) {
  const v = verdict(res);
  const perFoldRows = Object.entries(res.strategyResults).map(([name, r]) =>
    `| ${name} | ${r.perFold.map((f) => `${fmtPct(f.winRate * 100, 0)} (${f.trades})`).join(" | ")} |`).join("\n");
  const paramRows = Object.entries(res.strategyResults).map(([name, r]) =>
    `| ${name} | ${r.perFold.map((f) => paramsStr(f.params)).join(" · ")} |`).join("\n");
  const verdictText = v.hit
    ? `**93% benchmark HIT** by ${v.name}: ${fmtPct(v.a.winRate * 100)} win rate over ${v.a.trades} test trades, PF ${fmtPF(v.a.profitFactor)}.`
    : `**93% benchmark NOT hit.** Closest honest result (≥10 trades): ${v.best ? `${v.best.name} at ${fmtPct(v.best.a.winRate * 100)} win rate over ${v.best.a.trades} trades (PF ${fmtPF(v.best.a.profitFactor)}, expectancy ${v.best.a.expectancyR.toFixed(2)}R)` : "no strategy reached 10 test trades"}.`;
  return `## ${heading}

- **Data:** ${ds.label}; range ${ds.range}. Public data, no key.
- **Buy & hold (same test spans):** ${fmtPct(res.buyHoldPct)}

### Strategy results (pooled untouched test folds)

| Strategy | Win rate (95% CI) | Trades | Selectivity | Profit factor | Expectancy | Avg win | Avg loss | Return | Max DD |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
${strategyTable(res)}

Per-fold win rate (trades):

| Strategy | Fold 0 | Fold 1 | Fold 2 | Fold 3 | Fold 4 |
| --- | --- | --- | --- | --- | --- |
${perFoldRows}

Parameters chosen per fold (tuned on inner validation only; folds 0–4 left to right):

| Strategy | Chosen parameters |
| --- | --- |
${paramRows}

### Verdict vs the 93% benchmark

${verdictText}
Success required win rate ≥93% with ≥30 test trades AND profit factor >1 on untouched test folds.

### Concept diagnostics (test folds, default parameters n=2, disp=1.5×ATR, FVG≥0.1×ATR)

| Diagnostic | n | Rate | What it tests |
| --- | --- | --- | --- |
${diagnosticsTable(res.diagnostics)}
`;
}

function main() {
  const t0 = Date.now();
  const datasets = [];
  datasets.push(loadDataset("BTC-USD-1h-real.json"));
  const threeYear = path.join(HERE, "data", "BTC-USD-1h-3y.json");
  if (fs.existsSync(threeYear)) datasets.push(loadDataset("BTC-USD-1h-3y.json"));

  const results = {};
  const sections = [];
  for (const ds of datasets) {
    console.log(`Running ${ds.file} (${ds.candles.length} candles)...`);
    const res = runDataset(ds);
    results[ds.file] = res;
    sections.push(datasetSection(ds, res,
      ds.file.includes("3y") ? "BTC 3-year data (comparison instrument)" : "BTC 1-year data (comparison instrument)"));
    for (const [name, r] of Object.entries(res.strategyResults)) {
      const a = r.aggregate;
      console.log(`  ${name}: WR ${fmtPct(a.winRate * 100)} trades=${a.trades} PF=${fmtPF(a.profitFactor)} expR=${a.expectancyR.toFixed(2)}`);
    }
  }

  const md = `# ICT Mechanical Strategies — 93% Benchmark (honest walk-forward)

> Paper trading only. Education/research tooling, **not financial advice**.
> Past backtest performance does not predict future results. No real orders
> were placed; no exchange account is connected; no API keys are used.
> **Instrument note:** BTC is the *comparison* instrument for this study
> (Siddarth's primary instrument is XAUUSD/gold; the gold run reuses these
> detectors). BTC numbers here are the secondary reference, not the target
> market.

Generated: ${new Date().toISOString()}

## Benchmark definition

- **Target:** win rate >= 93% on **taken trades only**, with >= 30 test
  trades AND profit factor > 1, on untouched walk-forward test folds.
  Reported with selectivity %, Wilson 95% CI, profit factor, expectancy in
  R per trade, avg win/loss R, max drawdown, and return vs buy-and-hold.
- **Protocol:** expanding walk-forward, 5 folds; purged splits with
  embargo = max holding horizon (48 candles); all detectors causal;
  parameters (swing fractal n ∈ {2,3}, displacement multiple ∈ {1.2, 1.5,
  2.0}×ATR, FVG min size ∈ {0.05, 0.1, 0.2}×ATR, target ∈ {2R, opposing
  pool}) tuned ONLY on an inner validation slice of each train period.
- **Costs/fills:** entries fill at the open after the trigger candle
  (+0.05% slippage); 0.1% fee per side; stop assumed before take-profit
  when both touch in one candle; 48-candle time stop; 20% paper position,
  max 5 entries/day, 15% drawdown kill-switch. Shorts simulated (paper).

## Mechanical ICT definitions used

- **Swings:** fractal highs/lows (n candles each side), usable only after
  the confirmation candle closes.
- **BOS / MSS:** close beyond the last confirmed unbroken swing; MSS
  (CHoCH) when the break is against the prevailing trend, BOS when with it.
- **Liquidity pools:** confirmed swing highs/lows; equal highs/lows merged
  within 0.1×ATR. **Sweep:** wick beyond the pool level with close back
  inside (a close beyond is a break, not a sweep).
- **Displacement:** break candle body >= multiple×ATR(14) that also leaves
  an FVG (middle candle of the gap).
- **FVG:** 3-candle gap, min size in ATR units; tracked until filled
  (price trades through the far edge) or 50 candles old.
- **Order block:** last opposite candle before a displacement break; zone
  = that candle's full high–low range; invalidated by a close through it.
- **Premium/discount:** dealing range = latest confirmed swing low→high;
  equilibrium 50%. **OTE:** 62–79% retracement of the displacement leg.
- **Killzones (UTC):** London 07:00–10:00, New York AM 12:00–15:00,
  Silver Bullet 13:00–14:00 (fixed year-round; ≈10:00–11:00 NY EST,
  DST approximated), Asian 00:00–07:00.

## Strategies

- **ICT2022:** liquidity sweep → MSS with displacement FVG → entry on
  retrace into the FVG within 20 candles, FVG in discount (longs) /
  premium (shorts) measured against the dealing-range equilibrium in
  force at the sweep; stop beyond sweep extreme + 0.1×ATR.
- **OBRetest:** displacement BOS creates an order block → entry on first
  retest of the OB zone within 30 candles; stop beyond OB far edge.
- **SilverBullet:** SB window only; sweep of Asian-range or prior-day
  high/low → MSS displacement FVG aligned with 4h EMA50-slope bias →
  FVG-retrace trigger inside the SB window; stop beyond sweep extreme.
- **OTE:** BOS displacement leg → retrace into the 62–79% OTE zone where
  it overlaps an active FVG/OB; stop beyond the leg swing.
- **+KZ variants:** ICT2022/OBRetest/OTE with the entry trigger restricted
  to London/NY-AM killzones, isolating the time filter's value.
- Targets: fixed 2R, or the opposing liquidity pool (tuned variant).

${sections.join("\n")}

## Honest caveats

- ICT was designed around forex/futures session structure; BTC trades
  24/7 with different session dynamics, so killzone effects may not
  transfer. Results on BTC do not automatically transfer to XAUUSD.
- Discretionary ICT elements (which swing "counts", narrative bias,
  manual zone refinement) are fixed mechanically here. These results test
  this mechanical translation, not Michael Huddleston's discretionary
  trading or any individual's live results.
- One venue's public candles; backtest fills assume next-open execution
  with fixed slippage; real spreads/latency differ. Shorts are simulated
  without borrow/funding costs.
- Win rate is not profitability; judge by profit factor, expectancy (R)
  and drawdown together. Small trade counts have wide confidence
  intervals — the CI column exposes that.
- 93% was treated as a target to test honestly, not a number to
  manufacture. Nothing was tuned on test folds.

## Reproduce

\`\`\`
node benchmark-ict.mjs   # writes BENCHMARK-ICT.md + model/benchmark-ict-results.json
node test-ict.mjs        # detector/backtest unit tests
\`\`\`
`;
  fs.writeFileSync(path.join(HERE, "BENCHMARK-ICT.md"), md);
  const jsonOut = {};
  for (const [file, res] of Object.entries(results)) {
    jsonOut[file] = {
      buyHoldPct: res.buyHoldPct,
      folds: res.folds,
      diagnostics: res.diagnostics,
      strategies: Object.fromEntries(Object.entries(res.strategyResults).map(([name, r]) => [name, {
        aggregate: r.aggregate,
        perFold: r.perFold,
        tradeCount: r.trades.length,
      }])),
    };
  }
  fs.writeFileSync(path.join(HERE, "model", "benchmark-ict-results.json"), JSON.stringify(jsonOut, null, 2));
  console.log(`Done in ${((Date.now() - t0) / 1000).toFixed(1)}s. Wrote BENCHMARK-ICT.md and model/benchmark-ict-results.json`);
}

main();
