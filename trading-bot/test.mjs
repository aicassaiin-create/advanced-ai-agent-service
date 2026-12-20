// Tests: indicator known-values, logistic learning, risk manager guards,
// plus v2: ADX, causal features, GBDT (XOR), no-leakage shuffle test,
// embargo folds, Platt calibration, strategy regime gate, backtest exits.
import { sma, ema, rsi, bollinger, atr, adx } from "./engine/indicators.mjs";
import { trainLogistic, accuracy, RiskManager, sigmoid } from "./engine/strategy.mjs";
import { buildFeaturesV2, labelDirectional, HORIZON } from "./engine/features.mjs";
import { makeWalkForwardFolds, makeInnerFolds } from "./engine/folds.mjs";
import {
  trainGBDT, predictGBDT, trainEnsemble, predictEnsemble,
  plattFit, plattApply, accuracyFromProbs, selectiveMetrics, mulberry32,
} from "./engine/model-v2.mjs";
import { confluenceSignal, regimeAt } from "./engine/strategy-v2.mjs";
import { runStrategyBacktest, strategyMetrics } from "./engine/backtest-v2.mjs";

let pass = 0, fail = 0;
function check(name, cond) {
  if (cond) { pass++; console.log(`PASS ${name}`); }
  else { fail++; console.log(`FAIL ${name}`); }
}
const approx = (a, b, tol = 1e-6) => Math.abs(a - b) <= tol;

// SMA known value
check("sma [1,2,3,4] period2 last=3.5", approx(sma([1, 2, 3, 4], 2)[3], 3.5));
check("sma warmup null", sma([1, 2, 3], 3)[0] === null);
// EMA: first value equals first input; constant series stays constant
check("ema constant series", approx(ema([5, 5, 5, 5], 3)[3], 5));
// RSI: strictly rising series -> 100
const rising = Array.from({ length: 30 }, (_, i) => 100 + i);
check("rsi rising = 100", approx(rsi(rising, 14)[29], 100, 1e-9));
// RSI: strictly falling -> 0
const falling = Array.from({ length: 30 }, (_, i) => 200 - i);
check("rsi falling = 0", approx(rsi(falling, 14)[29], 0, 1e-9));
// Bollinger: constant series -> bands equal mid
const bb = bollinger(new Array(25).fill(10), 20, 2);
check("bollinger constant bands", approx(bb.upper[24], 10) && approx(bb.lower[24], 10));
// ATR: flat candles high-low=2 -> ATR 2
const flat = Array.from({ length: 20 }, () => ({ high: 11, low: 9, close: 10, volume: 1 }));
check("atr flat = 2", approx(atr(flat, 14)[19], 2, 1e-9));
// Sigmoid sanity
check("sigmoid(0)=0.5", approx(sigmoid(0), 0.5));

// Logistic regression learns a separable synthetic problem
let seed = 7;
const rand = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
const X = [], y = [];
for (let i = 0; i < 200; i++) {
  const label = i % 2;
  const x1 = label === 1 ? 1 + rand() : -1 - rand();
  const x2 = (rand() - 0.5) * 0.5;
  X.push([1, x1, x2]); y.push(label);
}
const w = trainLogistic(X, y, { epochs: 300, lr: 0.2 });
check("logistic separable accuracy > 0.95", accuracy(w, X, y) > 0.95);

// Risk manager guards
const rm = new RiskManager({ maxPositionPct: 0.2, maxDrawdownPct: 0.15, maxTradesPerDay: 2 }, 10000);
check("risk allows normal size", rm.check({ equity: 10000, day: "2026-12-20", positionValue: 1500 }).allowed === true);
check("risk blocks oversize", rm.check({ equity: 10000, day: "2026-12-20", positionValue: 3000 }).allowed === false);
rm.recordTrade(); rm.recordTrade();
check("risk blocks max trades/day", rm.check({ equity: 10000, day: "2026-12-20", positionValue: 1000 }).allowed === false);
const rm2 = new RiskManager({ maxDrawdownPct: 0.15 }, 10000);
check("risk kill-switch on 20% drawdown", rm2.check({ equity: 8000, day: "2026-12-20", positionValue: 500 }).allowed === false);
const stops = rm.stops(100, 2);
check("stops: SL=96 TP=106", approx(stops.stopLoss, 96) && approx(stops.takeProfit, 106));

// ---------- v2 tests ----------

// ADX: strong trend scores higher than sideways chop
const trendCandles = Array.from({ length: 120 }, (_, i) => {
  const base = 100 + i * 0.8;
  return { openTime: i * 3600_000, open: base, high: base + 1, low: base - 0.4, close: base + 0.7, volume: 100 };
});
const chopCandles = Array.from({ length: 120 }, (_, i) => {
  const base = 100 + Math.sin(i / 3) * 0.5;
  return { openTime: i * 3600_000, open: base, high: base + 0.6, low: base - 0.6, close: base + (i % 2 ? 0.2 : -0.2), volume: 100 };
});
const adxTrend = adx(trendCandles, 14).adx[119];
const adxChop = adx(chopCandles, 14).adx[119];
check("adx trend > chop", adxTrend !== null && adxChop !== null && adxTrend > adxChop + 10);

// Features are causal: truncating the future must not change earlier rows
const rngC = mulberry32(123);
const synthCandles = [];
let px = 100;
for (let i = 0; i < 400; i++) {
  const drift = Math.sin(i / 25) * 0.004;
  const open = px;
  px = px * (1 + drift + (rngC() - 0.5) * 0.01);
  synthCandles.push({
    openTime: 1700000000000 + i * 3600_000,
    open, high: Math.max(open, px) * 1.002, low: Math.min(open, px) * 0.998,
    close: px, volume: 100 + rngC() * 50,
  });
}
const fullF = buildFeaturesV2(synthCandles).features;
const truncF = buildFeaturesV2(synthCandles.slice(0, 300)).features;
const rowA = fullF[280], rowB = truncF[280];
check("features causal (future truncation invariant)",
  rowA !== null && rowB !== null && rowA.every((v, j) => Math.abs(v - rowB[j]) < 1e-9));

// Directional labels: null in last horizon, correct sign
const lab = labelDirectional(synthCandles, HORIZON);
check("labels null in final horizon", lab[synthCandles.length - 1] === null && lab[synthCandles.length - HORIZON - 1] !== null);
check("label sign correct", lab[250] === (synthCandles[250 + HORIZON].close > synthCandles[250].close ? 1 : 0));

// Embargo: every train index satisfies i + horizon < testStart
const sampleIdx = [];
for (let i = 0; i < synthCandles.length; i++) if (fullF[i] && lab[i] !== null) sampleIdx.push(i);
const folds = makeWalkForwardFolds(sampleIdx, { folds: 5, horizon: HORIZON });
check("walk-forward makes 5 folds", folds.length === 5);
check("embargo respected in all folds",
  folds.every((f) => f.trainIdx.every((i) => i + HORIZON < f.testStart) && Math.min(...f.testIdx) - Math.max(...f.trainIdx) > HORIZON));
const inner = makeInnerFolds(folds[4].trainIdx, { blocks: 3, horizon: HORIZON });
check("inner folds embargo respected",
  inner.every((f) => f.fitIdx.every((i) => i + HORIZON < Math.min(...f.valIdx))));

// GBDT learns XOR-ish pattern (nonlinear interaction logistic regression cannot)
const rngX = mulberry32(99);
const Xx = [], yx = [];
for (let i = 0; i < 800; i++) {
  const a = rngX() > 0.5 ? 1 : 0;
  const b = rngX() > 0.5 ? 1 : 0;
  const noise = (rngX() - 0.5) * 0.3;
  Xx.push([a + noise, b + noise, rngX(), rngX()]);
  yx.push(a ^ b);
}
const gb = trainGBDT(Xx.slice(0, 600), yx.slice(0, 600), { trees: 120, maxDepth: 3, lr: 0.1, minLeaf: 10, seed: 5 });
const xorAcc = accuracyFromProbs(predictGBDT(gb, Xx.slice(600)), yx.slice(600));
check(`gbdt XOR held-out accuracy > 0.85 (got ${xorAcc.toFixed(2)})`, xorAcc > 0.85);

// No-leakage: shuffled labels must destroy accuracy (near chance)
const rngS = mulberry32(7);
const Xs = [], ysTrue = [];
for (let i = 0; i < 600; i++) {
  const x1 = rngS() * 2 - 1, x2 = rngS() * 2 - 1;
  Xs.push([x1, x2, rngS(), rngS()]);
  ysTrue.push(x1 + x2 > 0 ? 1 : 0);
}
const ysShuffled = [...ysTrue];
for (let i = ysShuffled.length - 1; i > 0; i--) {
  const j = Math.floor(rngS() * (i + 1));
  [ysShuffled[i], ysShuffled[j]] = [ysShuffled[j], ysShuffled[i]];
}
const gbShuf = trainGBDT(Xs.slice(0, 400), ysShuffled.slice(0, 400), { trees: 100, maxDepth: 3, lr: 0.1, minLeaf: 15, seed: 11 });
const shufAcc = accuracyFromProbs(predictGBDT(gbShuf, Xs.slice(400)), ysShuffled.slice(400));
check(`shuffled-label accuracy near chance < 0.62 (got ${shufAcc.toFixed(2)})`, shufAcc < 0.62);
const gbReal = trainGBDT(Xs.slice(0, 400), ysTrue.slice(0, 400), { trees: 100, maxDepth: 3, lr: 0.1, minLeaf: 15, seed: 11 });
const realAcc = accuracyFromProbs(predictGBDT(gbReal, Xs.slice(400)), ysTrue.slice(400));
check(`true-label accuracy >> shuffled (got ${realAcc.toFixed(2)})`, realAcc > shufAcc + 0.2);

// Platt calibration: outputs in [0,1], Brier not worse on held-out
const ens = trainEnsemble(Xs.slice(0, 300), ysTrue.slice(0, 300), { gbdt: { trees: 60, maxDepth: 3, lr: 0.1 }, seed: 3 });
const valP = predictEnsemble(ens, Xs.slice(300, 450));
const testP = predictEnsemble(ens, Xs.slice(450));
const platt = plattFit(valP, ysTrue.slice(300, 450));
const calP = plattApply(platt, testP);
check("platt outputs in [0,1]", calP.every((p) => p >= 0 && p <= 1));
const brier = (ps, ys) => ps.reduce((s, p, i) => s + (p - ys[i]) ** 2, 0) / ps.length;
check("platt brier <= raw brier + 0.02", brier(calP, ysTrue.slice(450)) <= brier(testP, ysTrue.slice(450)) + 0.02);

// Selective metrics sanity
const selM = selectiveMetrics([0.95, 0.05, 0.55, 0.45], [1, 0, 1, 1], 0.3);
check("selective metrics coverage/accuracy", selM.selected === 2 && selM.selectiveAccuracy === 1 && Math.abs(selM.coverage - 0.5) < 1e-9);

// Strategy regime gate: range regime blocks confluence even at p=0.99
const { aux } = buildFeaturesV2(chopCandles.concat(synthCandles.slice(0, 200)));
const fakeAux = {
  ...aux,
  adx: aux.adx.map(() => 10),
  ema21: aux.ema21.map(() => 100), ema55: aux.ema55.map(() => 99),
  atrPercentile: aux.atrPercentile.map(() => 0.5),
};
const fakeCtx = { candles: synthCandles, aux: fakeAux, probs: new Array(synthCandles.length).fill(0.99) };
check("regime range when ADX low", regimeAt(fakeAux, 100).trend === "range");
check("confluence blocked in range regime", confluenceSignal(fakeCtx, 100, { probThreshold: 0.6 }) === null);

// Backtest v2: time-stop exit fires; next-open entry (no same-candle fill)
const btCandles = Array.from({ length: 60 }, (_, i) => ({
  openTime: 1700000000000 + i * 3600_000,
  open: 100, high: 100.3, low: 99.7, close: 100.05, volume: 100,
}));
const btSignals = new Map([[10, { side: "long", reasons: ["test"], stopAtrMult: 5, tpAtrMult: 50, timeStop: 10, trailAtrMult: 1.5 }]]);
const bt = runStrategyBacktest(btCandles, btSignals, {
  atrArr: new Array(60).fill(1), probs: new Array(60).fill(0.5),
  fromIdx: 0, toIdx: 59,
});
check("backtest entry at next open", bt.trades.length === 1 && bt.trades[0].entryIndex === 11);
check("backtest time-stop exit", bt.trades.length === 1 && bt.trades[0].reason === "time-stop");
const btMetrics = strategyMetrics(bt.trades, bt.equityCurve, { startCapital: 10000, evaluatedCandles: 60 });
check("strategy metrics selectivity", Math.abs(btMetrics.selectivityPct - (1 / 60) * 100) < 1e-9);

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail > 0 ? 1 : 0);
