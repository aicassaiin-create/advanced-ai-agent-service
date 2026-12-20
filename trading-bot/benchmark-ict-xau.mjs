// ICT-on-GOLD benchmark: walk-forward, validation-only tuning, honest report.
// Gold primary (GC=F futures proxy for XAUUSD), PAXG cross-check, 4h + 15m checks.
// Paper trading only. Not financial advice.
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { prepare, generateSetups, executeTrades, tradeMetrics, aggregate4h, sessionsAt } from "./engine/ict-xau.mjs";
import { makeWalkForwardFolds, makeInnerFolds } from "./engine/folds.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const load = (f) => JSON.parse(readFileSync(join(here, "data", f), "utf8"));
const gc = load("GC-1h.json"), paxg = load("PAXG-USD-1h.json");
const gc15 = existsSync(join(here, "data/GC-15m.json")) ? load("GC-15m.json") : null;

const GRID = [];
for (const dispK of [1.2, 1.5, 2.0]) for (const fvgMinAtr of [0.1, 0.25]) for (const fractalN of [2, 3]) for (const targetMode of ["2R", "oppLiq"])
  GRID.push({ dispK, fvgMinAtr, fractalN, targetMode });

const ctxCache = new Map();
function getCtx(candles, key, p) {
  const k = `${key}|${p.dispK}|${p.fvgMinAtr}|${p.fractalN}`;
  if (!ctxCache.has(k)) ctxCache.set(k, prepare(candles, p));
  return ctxCache.get(k);
}

function score(m) {
  if (m.trades < 8) return -10 + m.trades * 0.05;
  return m.ci95[0] * 2 + Math.min(m.profitFactor, 3) / 3 + m.expectancyR;
}

function runConfig(candles, key, strategy, killzoneFilter, { entryWindow = 12, timeStop = 24, costPerSide = 0.0004 } = {}) {
  const idx = candles.map((_, i) => i);
  const folds = makeWalkForwardFolds(idx, { folds: 5, horizon: 24, initialTrainFrac: 0.4 });
  const allTestTrades = [], foldInfo = [], testSetupsByFold = [];
  let testCandles = 0, bhMult = 1;
  for (const fold of folds) {
    const inner = makeInnerFolds(fold.trainIdx, { blocks: 3, horizon: 24 });
    let best = null;
    for (const p of GRID) {
      const ctx = getCtx(candles, key, p);
      const setups = generateSetups(ctx, strategy, { killzoneFilter, targetMode: p.targetMode });
      const valTrades = [];
      for (const inn of inner) {
        const r = executeTrades(candles, setups, { fromIdx: inn.valIdx[0], toIdx: inn.valIdx[inn.valIdx.length - 1], entryWindow, timeStop, costPerSide });
        valTrades.push(...r.trades);
      }
      const m = tradeMetrics(valTrades, fold.trainIdx.length);
      const s = score(m);
      if (!best || s > best.s) best = { p, s, val: m };
    }
    const ctx = getCtx(candles, key, best.p);
    const setups = generateSetups(ctx, strategy, { killzoneFilter, targetMode: best.p.targetMode });
    const fromIdx = fold.testIdx[0], toIdx = fold.testIdx[fold.testIdx.length - 1];
    const r = executeTrades(candles, setups, { fromIdx, toIdx, entryWindow, timeStop, costPerSide });
    testSetupsByFold.push({ setups, fromIdx, toIdx, params: best.p });
    allTestTrades.push(...r.trades);
    testCandles += fold.testIdx.length;
    bhMult *= candles[toIdx].close / candles[fromIdx].open;
    foldInfo.push({ fold: fold.fold, params: best.p, valTrades: best.val.trades, testTrades: r.trades.length, testWinRate: tradeMetrics(r.trades, 0).winRate });
  }
  // sequential equity at 1% risk/trade for drawdown/return
  let eq = 1, peak = 1, maxDD = 0;
  for (const t of allTestTrades) { eq *= (1 + 0.01 * t.netR); peak = Math.max(peak, eq); maxDD = Math.max(maxDD, (peak - eq) / peak); }
  const m = tradeMetrics(allTestTrades, testCandles);
  return {
    strategy, killzoneFilter, ...m,
    returnPct: (eq - 1) * 100, maxDrawdownPct: maxDD * 100,
    buyHoldPct: (bhMult - 1) * 100, testCandles, folds: foldInfo,
    tradesList: allTestTrades, testSetupsByFold,
  };
}

const fmt = (x, d = 1) => (x === Infinity ? "inf" : Number(x).toFixed(d));
const results = {};
const t0 = Date.now();

const configs = [
  ["GC1h", gc.candles, "A", true, {}], ["GC1h", gc.candles, "A", false, {}],
  ["GC1h", gc.candles, "B", true, {}],
  ["GC1h", gc.candles, "C", true, {}], ["GC1h", gc.candles, "C", false, {}],
  ["GC1h", gc.candles, "D", true, {}], ["GC1h", gc.candles, "D", false, {}],
];
const gc4 = aggregate4h(gc.candles);
configs.push(
  ["GC4h", gc4, "A", true, { entryWindow: 3, timeStop: 6 }], ["GC4h", gc4, "A", false, { entryWindow: 3, timeStop: 6 }],
  ["GC4h", gc4, "D", true, { entryWindow: 3, timeStop: 6 }], ["GC4h", gc4, "D", false, { entryWindow: 3, timeStop: 6 }],
  ["PAXG1h", paxg.candles, "A", true, {}], ["PAXG1h", paxg.candles, "A", false, {}], ["PAXG1h", paxg.candles, "B", true, {}],
);

for (const [key, candles, strat, kz, opts] of configs) {
  const name = `${key}-${strat}${strat === "B" ? "" : kz ? "-KZ" : "-noKZ"}`;
  const r = runConfig(candles, key, strat, kz, opts);
  results[name] = r;
  console.log(`${name}: trades=${r.trades} WR=${fmt(r.winRate * 100)}% PF=${fmt(r.profitFactor, 2)} expR=${fmt(r.expectancyR, 3)} ret=${fmt(r.returnPct, 2)}% (${((Date.now() - t0) / 1000).toFixed(0)}s)`);
}

// cost sensitivity: GC A-KZ and A-noKZ at 0.05%/side total
const sens = {};
for (const name of ["GC1h-A-KZ", "GC1h-A-noKZ", "GC1h-B"]) {
  const r = results[name];
  const trades = [];
  for (const f of r.testSetupsByFold) {
    const ex = executeTrades(gc.candles, f.setups, { fromIdx: f.fromIdx, toIdx: f.toIdx, costPerSide: 0.0005 });
    trades.push(...ex.trades);
  }
  sens[name] = tradeMetrics(trades, r.testCandles);
}

// 15m exploratory: single 50/50 split, params from grid on first half
let m15 = null;
if (gc15) {
  const c = gc15.candles, mid = Math.floor(c.length / 2);
  let best = null;
  for (const p of GRID) {
    const ctx = getCtx(c, "GC15m", p);
    const setups = generateSetups(ctx, "A", { killzoneFilter: true, targetMode: p.targetMode });
    const r = executeTrades(c, setups, { fromIdx: 200, toIdx: mid, entryWindow: 48, timeStop: 96 });
    const m = tradeMetrics(r.trades, mid);
    const s = score(m);
    if (!best || s > best.s) best = { p, s };
  }
  const ctx = getCtx(c, "GC15m", best.p);
  const setups = generateSetups(ctx, "A", { killzoneFilter: true, targetMode: best.p.targetMode });
  const r = executeTrades(c, setups, { fromIdx: mid, toIdx: c.length - 1, entryWindow: 48, timeStop: 96 });
  const setupsNoKz = generateSetups(ctx, "A", { killzoneFilter: false, targetMode: best.p.targetMode });
  const rNoKz = executeTrades(c, setupsNoKz, { fromIdx: mid, toIdx: c.length - 1, entryWindow: 48, timeStop: 96 });
  m15 = { params: best.p, ...tradeMetrics(r.trades, c.length - mid), setupsTest: setups.filter((s) => s.signalIdx >= mid).length, noKz: tradeMetrics(rNoKz.trades, c.length - mid), candles: c.length, range: [gc15.firstCandle, gc15.lastCandle] };
  console.log(`GC15m-A-KZ exploratory: trades=${m15.trades} WR=${fmt(m15.winRate * 100)}% PF=${fmt(m15.profitFactor, 2)}`);
}

// ---------- diagnostics on GC 1h test folds (default ctx) ----------
const dctx = getCtx(gc.candles, "GC1h", { dispK: 1.5, fvgMinAtr: 0.1, fractalN: 2 });
const foldsGC = makeWalkForwardFolds(gc.candles.map((_, i) => i), { folds: 5, horizon: 24, initialTrainFrac: 0.4 });
const testSet = new Set(foldsGC.flatMap((f) => f.testIdx));
const inTest = (i) => testSet.has(i);
const C = gc.candles, A = dctx.atrArr;

function reversalWithin(s, horizon = 6, mult = 0.5) {
  const a = A[s.idx] || 1;
  for (let t = s.idx + 1; t <= Math.min(C.length - 1, s.idx + horizon); t++) {
    if (s.side === "long" && C[t].close >= C[s.idx].close + mult * a) return true;
    if (s.side === "short" && C[t].close <= C[s.idx].close - mult * a) return true;
  }
  return false;
}
const dedupeSweeps = (arr) => { const seen = new Set(); return arr.filter((s) => { const k = `${s.idx}:${s.side}`; if (seen.has(k)) return false; seen.add(k); return true; }); };
const sessSweeps = dedupeSweeps(dctx.sweeps.filter((s) => inTest(s.idx) && !s.pool.round));
const roundSweeps = dedupeSweeps(dctx.sweeps.filter((s) => inTest(s.idx) && s.pool.round));
const rate = (arr, fn) => arr.length ? arr.filter(fn).length / arr.length : 0;
const diag = {
  sessionSweeps: sessSweeps.length,
  pReversalAfterSessionSweep: rate(sessSweeps, (s) => reversalWithin(s)),
  roundSweeps: roundSweeps.length,
  pReversalAfterRoundSweep: rate(roundSweeps, (s) => reversalWithin(s)),
  sweepByKind: {},
};
for (const kind of [...new Set(dctx.sweeps.map((s) => s.pool.kind))]) {
  const arr = dedupeSweeps(dctx.sweeps.filter((s) => inTest(s.idx) && s.pool.kind === kind));
  diag.sweepByKind[kind] = { n: arr.length, pReversal6: +rate(arr, (s) => reversalWithin(s)).toFixed(3) };
}
const testFvgs = dctx.fvgs.filter((f) => inTest(f.idx));
diag.fvgCount = testFvgs.length;
diag.pFvgFill24 = rate(testFvgs, (f) => {
  for (let t = f.idx + 1; t <= Math.min(C.length - 1, f.idx + 24); t++) {
    if (f.side === "long" && C[t].low <= f.hi) return true;
    if (f.side === "short" && C[t].high >= f.lo) return true;
  }
  return false;
});
const testBos = dctx.bosEvents.filter((b) => inTest(b.idx));
diag.bosCount = testBos.length;
diag.pContinuationAfterBos = rate(testBos, (b) => {
  const t = Math.min(C.length - 1, b.idx + 6);
  return b.side === "long" ? C[t].close > C[b.idx].close : C[t].close < C[b.idx].close;
});
diag.pContinuationAfterDispBos = rate(testBos.filter((b) => b.displacement), (b) => {
  const t = Math.min(C.length - 1, b.idx + 6);
  return b.side === "long" ? C[t].close > C[b.idx].close : C[t].close < C[b.idx].close;
});
// killzone vs non-killzone expectancy of identical A setups (A-noKZ test trades split by flag)
const aTrades = results["GC1h-A-noKZ"].tradesList;
diag.kzSplit = {
  inKZ: tradeMetrics(aTrades.filter((t) => t.killzone), 0),
  notKZ: tradeMetrics(aTrades.filter((t) => !t.killzone), 0),
};
// hour-of-day expectancy pooled from A/C/D noKZ test trades
const pooled = [...results["GC1h-A-noKZ"].tradesList, ...results["GC1h-C-noKZ"].tradesList, ...results["GC1h-D-noKZ"].tradesList];
diag.hourHeat = {};
for (let h = 0; h < 24; h++) {
  const arr = pooled.filter((t) => t.entryUtcHour === h);
  if (arr.length) diag.hourHeat[h] = { n: arr.length, expR: +(arr.reduce((s, t) => s + t.netR, 0) / arr.length).toFixed(3), winRate: +(arr.filter((t) => t.netR > 0).length / arr.length).toFixed(2) };
}
diag.roundPoolShareOfASweeps = (() => {
  const su = generateSetups(dctx, "A", { killzoneFilter: false });
  const inT = su.filter((s) => inTest(s.signalIdx));
  return inT.length ? +(inT.filter((s) => s.roundPool).length / inT.length).toFixed(3) : 0;
})();

// ---------- verdict ----------
const all = Object.entries(results).map(([name, r]) => ({ name, ...r }));
const hit = all.filter((r) => r.winRate >= 0.93 && r.trades >= 30 && r.profitFactor > 1);
const closest = [...all].filter((r) => r.trades >= 10).sort((a, b) => b.winRate - a.winRate)[0];
const bestPF = [...all].filter((r) => r.trades >= 20).sort((a, b) => b.profitFactor - a.profitFactor)[0];

// ---------- report ----------
const row = (name, r) => `| ${name} | ${fmt(r.winRate * 100)}% [${fmt(r.ci95[0] * 100, 0)}–${fmt(r.ci95[1] * 100, 0)}] | ${r.trades} | ${fmt(r.selectivityPct, 2)}% | ${fmt(r.profitFactor, 2)} | ${fmt(r.expectancyR, 3)} | ${fmt(r.avgWinR, 2)} / ${fmt(r.avgLossR, 2)} | ${fmt(r.returnPct, 2)}% | ${fmt(r.maxDrawdownPct, 2)}% | ${fmt(r.buyHoldPct, 1)}% |`;
const table = (names) => names.map((n) => row(n, results[n])).join("\n");
const hourRows = Object.entries(diag.hourHeat).sort((a, b) => b[1].expR - a[1].expR)
  .map(([h, v]) => `| ${String(h).padStart(2, "0")}:00 | ${v.n} | ${v.expR} | ${fmt(v.winRate * 100, 0)}% |`).join("\n");
const kindRows = Object.entries(diag.sweepByKind).sort((a, b) => b[1].n - a[1].n)
  .map(([k, v]) => `| ${k} | ${v.n} | ${fmt(v.pReversal6 * 100, 1)}% |`).join("\n");

const md = `# ICT on GOLD (XAUUSD) — honest walk-forward benchmark

> Paper trading only. Education/research tooling, **not financial advice**.
> Past backtest performance does not predict future results. No real orders
> were placed; no exchange/broker account is connected; no API keys are used.
> Win rate is reported with Wilson 95% CIs; judge PF/expectancy/drawdown too.

Generated: ${new Date().toISOString()}

## Data secured

- **Primary: GC=F (COMEX gold futures), 1h, ${gc.candleCount} candles**, ${gc.firstCandle} → ${gc.lastCandle}, Yahoo Finance chart API. Null (market-closed) candles dropped: ${gc.droppedNullCandles}; session gaps: ${gc.gaps} (max ${gc.maxGapHours}h, weekends/holidays). Prices are **never forward-filled** across closures.
- **15m check: GC=F, ${gc15 ? gc15.candleCount : 0} candles**, ${gc15 ? `${gc15.firstCandle} → ${gc15.lastCandle}` : "unavailable"}.
- **Cross-check: PAXG-USD (tokenized gold, 24/7), 1h, ${paxg.candleCount} candles**, ${paxg.firstCandle} → ${paxg.lastCandle}, Coinbase public candles.
- **Proxy caveat (plain):** free true spot XAUUSD intraday history was not directly obtainable from this VM (Stooq blocked by JS verification). GC=F futures is the primary proxy — it tracks spot closely and has real session structure, but it is a futures contract: front-month rolls, futures-vs-spot basis, and exchange halts (daily break ~22:00–23:00 UTC) differ from a spot CFD feed. PAXG is the 24/7 cross-check (token premium/discount and thinner liquidity are its caveats). Spot CFD spreads are typically wider and variable; see cost sensitivity below.

## Definitions (all causal)

- Swings: fractal n (tuned 2/3), usable only after confirmation candle. Displacement: body >= k·ATR(14), k tuned {1.2,1.5,2.0}. FVG: 3-candle wick gap >= f·ATR, f tuned {0.1,0.25}. Order block: last opposite candle within 12 before a displacement BOS. BOS: close beyond last confirmed swing; MSS: BOS against prior structure trend.
- Sessions (UTC, NY windows DST-aware via America/New_York): Asian range 00:00–07:00 UTC; London killzone 07:00–10:00 UTC; NY AM killzone 07:00–10:00 NY local (11:00–14:00 UTC EDT / 12:00–15:00 UTC EST); London close 15:00–17:00 UTC; Silver Bullet 10:00–11:00 NY local; killzone = London KZ ∪ NY AM ∪ London close.
- Liquidity pools: prior-day H/L, Asian H/L, London H/L, equal highs/lows (two confirmed swings within 0.1·ATR), and round numbers every $10 plus $50 levels. Sweep: wick beyond pool level with close back inside.
- Strategies (long+short symmetric):
  - **A Gold 2022 Model:** liquidity sweep → MSS with displacement + FVG → retrace entry into FVG in discount (long) / premium (short) of the sweep→displacement dealing range → 2R.
  - **B Silver Bullet Gold:** Silver Bullet window only; sweep of Asian range or London H/L → MSS → first FVG entry → 2R.
  - **C Order Block Retest:** displacement BOS → OB retest entry → 2R.
  - **D OTE Continuation:** displacement BOS → retrace to 62–79% OTE overlapping FVG/OB → entry → 2R.
- Fills: zone touch on candle t → fill at open t+1 (conservative). Stop beyond sweep extreme + 0.1·ATR (C: beyond OB edge; D: beyond leg extreme). Target 2R primary; opposing-liquidity variant in the tuning grid. Time stop 24h (24×1h / 6×4h / 96×15m). SL assumed first when stop and target touch in one candle. One position at a time.
- Costs: 0.02% fee/side + 0.02% slippage/side (0.04%/side total, futures-style assumption for GC). Sensitivity at 0.05%/side total below. Return/drawdown assume fixed 1% equity risk per trade.
- Protocol: expanding walk-forward, 5 folds, purged, embargo 24 candles. All tuning (displacement k, FVG min, fractal n, target variant) on inner validation folds only (3 blocks inside each train period); test folds untouched. Tuning score: Wilson lower bound + PF + expectancy, requiring >=8 validation trades.

## Results — GC=F 1h (primary, gold)

| Strategy | Win rate [95% CI] | Trades | Selectivity | PF | Exp (R) | Avg win/loss (R) | Return | Max DD | Buy&hold |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
${table(["GC1h-A-KZ", "GC1h-A-noKZ", "GC1h-B", "GC1h-C-KZ", "GC1h-C-noKZ", "GC1h-D-KZ", "GC1h-D-noKZ"])}

## Results — GC=F 4h (timeframe comparison)

| Strategy | Win rate [95% CI] | Trades | Selectivity | PF | Exp (R) | Avg win/loss (R) | Return | Max DD | Buy&hold |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
${table(["GC4h-A-KZ", "GC4h-A-noKZ", "GC4h-D-KZ", "GC4h-D-noKZ"])}

## Results — PAXG-USD 1h (24/7 cross-check)

| Strategy | Win rate [95% CI] | Trades | Selectivity | PF | Exp (R) | Avg win/loss (R) | Return | Max DD | Buy&hold |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
${table(["PAXG1h-A-KZ", "PAXG1h-A-noKZ", "PAXG1h-B"])}

## Cost sensitivity (0.05%/side total, same test setups)

| Strategy | Win rate | Trades | PF | Exp (R) |
| --- | --- | --- | --- | --- |
${Object.entries(sens).map(([n, m]) => `| ${n} | ${fmt(m.winRate * 100)}% | ${m.trades} | ${fmt(m.profitFactor, 2)} | ${fmt(m.expectancyR, 3)} |`).join("\n")}

## 15m exploratory check (GC=F, single 50/50 split — weaker evidence)

${m15 ? `Strategy A on 15m (${m15.candles} candles, ${m15.range[0]} → ${m15.range[1]}; tuned on first half only, params k=${m15.params.dispK}, fvg=${m15.params.fvgMinAtr}, n=${m15.params.fractalN}, target=${m15.params.targetMode}): killzone-filtered produced **${m15.trades} test trades** (${m15.setupsTest} setups in the test half — the strict 2022-model chain rarely completes on 15m GC in this window); unfiltered produced **${m15.noKz.trades} test trades, win rate ${fmt(m15.noKz.winRate * 100)}% [${fmt(m15.noKz.ci95[0] * 100, 0)}–${fmt(m15.noKz.ci95[1] * 100, 0)}], PF ${fmt(m15.noKz.profitFactor, 2)}, expectancy ${fmt(m15.noKz.expectancyR, 3)}R**. One split on ~8 weeks of data — a hint about setup frequency, not a verdict on edge.` : "15m data unavailable."}

## Concept diagnostics (GC 1h test folds, default params k=1.5/fvg=0.1/n=2)

- P(reversal ≥0.5·ATR within 6 candles | session/prior-day liquidity sweep): **${fmt(diag.pReversalAfterSessionSweep * 100, 1)}%** over ${diag.sessionSweeps} sweeps.
- P(reversal | round-number sweep): **${fmt(diag.pReversalAfterRoundSweep * 100, 1)}%** over ${diag.roundSweeps} sweeps. Round $10 levels are crossed/swept far more often than session pools (price lives near one), so raw counts are not comparable — compare reversal rates.
- Share of strategy-A setups whose sweep pool was a round number: ${fmt(diag.roundPoolShareOfASweeps * 100, 1)}%.

| Pool kind | Sweeps (test) | P(reversal ≤6) |
| --- | --- | --- |
${kindRows}

- P(FVG touched/filled within 24 candles): **${fmt(diag.pFvgFill24 * 100, 1)}%** over ${diag.fvgCount} FVGs.
- P(continuation 6 candles after BOS): **${fmt(diag.pContinuationAfterBos * 100, 1)}%** over ${diag.bosCount} BOS; after displacement BOS: **${fmt(diag.pContinuationAfterDispBos * 100, 1)}%**.
- Killzone value (identical A setups, split by MSS-in-killzone): in-KZ expectancy **${fmt(diag.kzSplit.inKZ.expectancyR, 3)}R** (${diag.kzSplit.inKZ.trades} trades, WR ${fmt(diag.kzSplit.inKZ.winRate * 100, 1)}%) vs not-KZ **${fmt(diag.kzSplit.notKZ.expectancyR, 3)}R** (${diag.kzSplit.notKZ.trades} trades, WR ${fmt(diag.kzSplit.notKZ.winRate * 100, 1)}%).

### Hour-of-day expectancy (UTC, pooled A/C/D unfiltered test trades)

| Entry hour (UTC) | Trades | Exp (R) | Win rate |
| --- | --- | --- | --- |
${hourRows}

(Small per-hour samples — read as a heatmap hint, not proof. London/NY overlap hours are where gold volatility concentrates.)

## Verdict vs the 93% benchmark

${hit.length ? `**93% HIT** by ${hit.map((h) => `${h.name} (${fmt(h.winRate * 100)}% over ${h.trades} trades, PF ${fmt(h.profitFactor, 2)})`).join(", ")} — meets the >=30 test trades + PF>1 rule. Still read the CI: small-sample win rates are fragile.` : `**93% NOT hit on gold.** No strategy reached 93% win rate with >=30 test trades and PF>1. Closest by win rate (≥10 trades): **${closest.name} at ${fmt(closest.winRate * 100)}% [${fmt(closest.ci95[0] * 100, 0)}–${fmt(closest.ci95[1] * 100, 0)}] over ${closest.trades} trades, PF ${fmt(closest.profitFactor, 2)}**. Best profit factor (≥20 trades): **${bestPF.name}, PF ${fmt(bestPF.profitFactor, 2)}, WR ${fmt(bestPF.winRate * 100)}%, expectancy ${fmt(bestPF.expectancyR, 3)}R over ${bestPF.trades} trades**.`}

Why: ICT setups on 1h gold are genuinely selective (well under 1% of candles) but a 2R target needs only ~34% wins to break even before costs — the strategies live or die on expectancy, not win rate. A 93% win rate at 2R would be an extraordinary edge; honest causal ICT rules on public OHLCV do not deliver it here. What the numbers do support: compare expectancy/PF across killzone filters and timeframes above, and treat any sub-30-trade "high win rate" as noise (the CIs show it).

## Most promising next lever for gold

1. **Meta-label filter on ICT candidates** — train a classifier (v3 pipeline) to take/skip strategy-A/B setups using context features (sweep pool kind, round-number proximity, displacement size, session, ATR percentile, distance to opposing liquidity). ICT gives high-quality candidates; meta-labeling is the standard way to lift precision without inventing new rules.
2. **15m refinement of 1h setups** — the 15m check above hints whether finer entries improve fill/stop placement; needs more 15m history than Yahoo's ~60 days for a real verdict.
3. **News-time exclusion** — gold's worst ICT failures cluster around US CPI/NFP/FOMC minutes; excluding ±30 min around scheduled releases (calendar is public) is a cheap, causal filter to test next.
4. **Round-number-aware targets** — if round-pool sweeps reverse at a different rate (see diagnostics), bias entries/targets around $10/$50 levels instead of treating them as ordinary pools.

## Caveats

- GC=F ≠ spot XAUUSD: futures basis, rolls, halts; PAXG ≠ spot either. A broker CFD feed would differ in spread and candle construction.
- Fills are next-open after zone touch; intrabar path is unknown (SL-first assumed). Real slippage around news can exceed assumptions.
- Shorts are paper-simulated; futures margin/roll costs are not modelled beyond per-side costs.
- ~23 months of 1h gold is one macro regime (strong uptrend); buy&hold columns show the tailwind. Results may not generalise to range-bound gold.
`;

writeFileSync(join(here, "BENCHMARK-ICT-XAU.md"), md);
const strip = ({ tradesList, testSetupsByFold, ...rest }) => rest;
writeFileSync(join(here, "model/benchmark-ict-xau-results.json"), JSON.stringify({
  generatedAt: new Date().toISOString(),
  data: { gc: { candles: gc.candleCount, first: gc.firstCandle, last: gc.lastCandle }, paxg: { candles: paxg.candleCount, first: paxg.firstCandle, last: paxg.lastCandle }, gc4hCandles: gc4.length },
  results: Object.fromEntries(Object.entries(results).map(([k, v]) => [k, strip(v)])),
  sensitivity: sens, m15, diagnostics: diag,
  verdict: { hit: hit.map((h) => h.name), closest: closest?.name, bestPF: bestPF?.name },
}, null, 2));
console.log(`\nDone in ${((Date.now() - t0) / 1000).toFixed(0)}s. BENCHMARK-ICT-XAU.md written.`);
