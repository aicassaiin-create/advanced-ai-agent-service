// Tests: indicator known-values, logistic learning, risk manager guards.
import { sma, ema, rsi, bollinger, atr } from "./engine/indicators.mjs";
import { trainLogistic, accuracy, RiskManager, sigmoid } from "./engine/strategy.mjs";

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

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail > 0 ? 1 : 0);
