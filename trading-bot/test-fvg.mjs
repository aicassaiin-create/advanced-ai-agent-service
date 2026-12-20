// FVG v5 tests: detection, session-gap skip, CE, IFVG flip semantics,
// placebo construction, bracket SL-first, causality (truncation invariance),
// fold embargo. Run: node test-fvg.mjs

import { detectFVG, placeboZone, fvgOutcomes, bracketTrade, buildFvgContext, GC_COSTS } from "./engine/fvg-v5.mjs";
import { makeWalkForwardFolds } from "./engine/folds.mjs";
import { atr } from "./engine/indicators.mjs";

let passed = 0, failed = 0;
function check(name, cond) {
  if (cond) { passed++; console.log("PASS", name); }
  else { failed++; console.log("FAIL", name); }
}
const H = 3600_000;
const mk = (t, o, h, l, c) => ({ openTime: t, open: o, high: h, low: l, close: c, volume: 1 });

// --- FVG detection ---
const cs = [
  mk(0, 100, 101, 99, 100),
  mk(H, 100, 105, 100, 104),      // displacement up
  mk(2 * H, 104, 106, 102, 105),  // low 102 > high[0] 101 -> bullish FVG [101,102]
  mk(3 * H, 105, 105.5, 103, 104),
  mk(4 * H, 104, 104.5, 101.5, 102), // CE 101.5 touched
  mk(5 * H, 102, 102.5, 100.5, 101), // fill (low <= 101), no close-through (close 101 not < 101)
  mk(6 * H, 101, 101.2, 99.5, 100),  // close 100 < 101 -> flip
];
const atrArr = atr(cs, 14);
const f = detectFVG(cs, 2, atrArr, 0);
check("bullish FVG detected", f && f.side === 1 && f.lo === 101 && f.hi === 102);
check("CE is midpoint", f && f.ce === 101.5);
check("no FVG when wicks overlap", detectFVG(cs, 3, atrArr, 0) === null);

// --- session-gap skip ---
const gapCs = [mk(0, 100, 101, 99, 100), mk(H, 100, 105, 100, 104), mk(2 * H + 72 * H, 104, 106, 102, 105)];
check("FVG skipped across session gap", detectFVG(gapCs, 2, atr(gapCs, 14), 0) === null);

// --- outcomes: touch/CE/fill/flip; wick-through does not flip ---
const o = fvgOutcomes(cs, f, 50);
check("touch at candle 4", o.touch === 4);
check("CE reach at candle 4", o.ceReach === 4);
check("fill at candle 5", o.fill === 5);
check("flip only on close-through (candle 6, not wick at 5)", o.flip === 6);

// --- placebo construction ---
const pz = placeboZone(f, 105);
check("placebo mirrors across close", pz.lo === 108 && pz.hi === 109 && pz.side === -1 && pz.ce === 108.5);
check("placebo same size", Math.abs((pz.hi - pz.lo) - (f.hi - f.lo)) < 1e-9);

// --- bracket SL-first ---
const bs = [
  mk(0, 100, 100, 100, 100),
  mk(H, 100, 110, 90, 100), // both stop (95) and target (110 at 2R... risk 5 -> target 110) touch
  mk(2 * H, 100, 100, 100, 100),
];
const t = bracketTrade(bs, { entryIdx: 1, side: 1, stopPrice: 95, targetR: 2, timeStop: 2, costs: { fee: 0, slip: 0 } });
check("SL-first on double touch", t && t.reason === "stop" && t.r === -1);
const t2 = bracketTrade(bs, { entryIdx: 1, side: 1, stopPrice: 95, targetR: 1, timeStop: 2, costs: GC_COSTS });
check("costs reduce R below gross", t2 && t2.r < (t2.reason === "stop" ? -1 + 1e-9 : 1));

// --- causality: truncation invariance of FVG features ---
const big = [];
let price = 100;
for (let i = 0; i < 400; i++) {
  const drift = Math.sin(i / 17) * 0.6 + (i % 23 === 0 ? 2.2 : 0) - (i % 29 === 0 ? 2.0 : 0);
  const o2 = price, c2 = price + drift;
  big.push(mk(i * H, o2, Math.max(o2, c2) + 0.4, Math.min(o2, c2) - 0.4, c2));
  price = c2;
}
const full = buildFvgContext(big, { minAtrMult: 0 });
const trunc = buildFvgContext(big.slice(0, 300), { minAtrMult: 0 });
const fullEarly = full.fvgs.filter((x) => x.idx < 290);
const truncEarly = trunc.fvgs.filter((x) => x.idx < 290);
const same = fullEarly.length === truncEarly.length && fullEarly.every((x, k) => {
  const y = truncEarly[k];
  return x.idx === y.idx && x.side === y.side && Math.abs(x.lo - y.lo) < 1e-9 && Math.abs(x.hi - y.hi) < 1e-9
    && x.displacement === y.displacement && x.htfAligned === y.htfAligned && x.sweepBefore === y.sweepBefore;
});
check("FVG features truncation-invariant (causal)", same && fullEarly.length > 0);

// --- fold embargo ---
const folds = makeWalkForwardFolds(big.map((_, i) => i), { folds: 5, horizon: 80, initialTrainFrac: 0.4 });
check("embargo respected in all folds", folds.every((fd) => fd.trainIdx.every((i) => i + 80 < fd.testStart)));
check("5 folds produced", folds.length === 5);

console.log(`\nFVG tests: ${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
