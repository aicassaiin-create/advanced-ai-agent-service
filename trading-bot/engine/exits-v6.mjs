// Exit-structure simulators for the v6 "80% hunt" (1:2 family).
//
// Structures (all pre-stated, fixed before evaluation):
//  - pure2R:      handled by fvg-v5 bracketTrade (targetR = 2). Win =
//                 target hit before stop (reason === "target").
//  - partialBE:   50% exits at +1R; stop then moves to breakeven (slipped
//                 entry price); runner targets +2R. Win = net R > 0.
//  - trail:       once +1R is reached, stop trails the last confirmed
//                 fractal swing (n=2) ∓ 0.1·ATR, floored at breakeven,
//                 ratchet-only; +2R caps the trade. Win = net R > 0.
//
// Intrabar conservatism (same convention as bracketTrade): within one
// candle the adverse barrier is assumed first. Before the +1R trigger the
// original stop beats both +1R and +2R. After the trigger, the moved stop
// (BE / trail) beats +2R. Trail updates computed from a candle take
// effect from the NEXT candle (swing confirmation uses that candle's
// close, so using it intrabar would peek).
//
// Cost accounting matches bracketTrade: entry fills at open with slippage
// against the trader; each exit leg fills at its barrier price with
// slippage against the trader; fees charged per side on notional (entry
// fee on full notional, exit fees pro-rata per leg). R is measured
// against the entry-to-stop distance on the slipped entry price.
//
// Paper trading only. Not financial advice.

import { GC_COSTS } from "./fvg-v5.mjs";

function slippedEntry(candles, entryIdx, side, costs) {
  const raw = candles[entryIdx].open;
  return side === 1 ? raw * (1 + costs.slip) : raw * (1 - costs.slip);
}

function slippedExit(price, side, costs) {
  return side === 1 ? price * (1 - costs.slip) : price * (1 + costs.slip);
}

// Shared setup validation. Returns { entry, risk, oneR, twoR } or null.
function initTrade(candles, { entryIdx, side, stopPrice, costs, minRisk }) {
  if (entryIdx < 0 || entryIdx >= candles.length) return null;
  const entry = slippedEntry(candles, entryIdx, side, costs);
  if (side === 1 ? entry <= stopPrice : entry >= stopPrice) return null;
  const risk = Math.abs(entry - stopPrice);
  if (!(risk > 0) || risk < minRisk) return null;
  return { entry, risk, oneR: entry + side * risk, twoR: entry + side * 2 * risk };
}

function legR(side, entry, exitPrice, frac, risk, costs) {
  const exit = slippedExit(exitPrice, side, costs);
  const fees = costs.fee * entry * frac + costs.fee * exit * frac;
  return (side * (exit - entry) * frac - fees) / risk;
}

// Partial exit: 50% at +1R, stop -> breakeven, runner to +2R.
export function partialBeTrade(candles, { entryIdx, side, stopPrice, timeStop = 24, costs = GC_COSTS, minRisk = 0 }) {
  const s = initTrade(candles, { entryIdx, side, stopPrice, costs, minRisk });
  if (!s) return null;
  const { entry, risk, oneR, twoR } = s;
  const end = Math.min(candles.length - 1, entryIdx + timeStop);
  let partialTaken = false;
  let r = 0;
  let exitIdx = end;
  let reason = "time";
  let exitPrice = candles[end].close;

  for (let j = entryIdx; j <= end; j++) {
    const c = candles[j];
    if (!partialTaken) {
      const hitStop = side === 1 ? c.low <= stopPrice : c.high >= stopPrice;
      if (hitStop) {
        r = legR(side, entry, stopPrice, 1, risk, costs);
        exitIdx = j; exitPrice = stopPrice; reason = "stop";
        return finish({ entryIdx, exitIdx, side, entry, stopPrice, target: twoR, exit: slippedExit(exitPrice, side, costs), r, reason, partialTaken });
      }
      const hitOne = side === 1 ? c.high >= oneR : c.low <= oneR;
      if (hitOne) {
        partialTaken = true;
        r += legR(side, entry, oneR, 0.5, risk, costs);
        // Same candle may also reach 2R (stop already ruled out above).
        const hitTwo = side === 1 ? c.high >= twoR : c.low <= twoR;
        if (hitTwo) {
          r += legR(side, entry, twoR, 0.5, risk, costs);
          exitIdx = j; exitPrice = twoR; reason = "target";
          return finish({ entryIdx, exitIdx, side, entry, stopPrice, target: twoR, exit: slippedExit(exitPrice, side, costs), r, reason, partialTaken });
        }
        continue; // BE stop applies from the next candle (no intrabar peek at the trigger candle's adverse extreme beyond the trigger)
      }
    } else {
      const beStop = entry;
      const hitBe = side === 1 ? c.low <= beStop : c.high >= beStop;
      if (hitBe) {
        r += legR(side, entry, beStop, 0.5, risk, costs);
        exitIdx = j; exitPrice = beStop; reason = "be-stop";
        return finish({ entryIdx, exitIdx, side, entry, stopPrice, target: twoR, exit: slippedExit(exitPrice, side, costs), r, reason, partialTaken });
      }
      const hitTwo = side === 1 ? c.high >= twoR : c.low <= twoR;
      if (hitTwo) {
        r += legR(side, entry, twoR, 0.5, risk, costs);
        exitIdx = j; exitPrice = twoR; reason = "target";
        return finish({ entryIdx, exitIdx, side, entry, stopPrice, target: twoR, exit: slippedExit(exitPrice, side, costs), r, reason, partialTaken });
      }
    }
    if (j === end) {
      exitIdx = j; exitPrice = c.close; reason = "time";
      r += legR(side, entry, exitPrice, partialTaken ? 0.5 : 1, risk, costs);
    }
  }
  return finish({ entryIdx, exitIdx, side, entry, stopPrice, target: twoR, exit: slippedExit(exitPrice, side, costs), r, reason, partialTaken });
}

// Structure trail after +1R. `swings` = fractal swings [{idx, type, price,
// confirmedAt}] (ict-xau fractalSwings output). Trail level for a long =
// max(breakeven, last confirmed swing-low price - 0.1*ATR at that candle);
// mirrored for shorts. Ratchet-only. Only swings FORMED at or after the
// entry candle count (a trailing stop trails structure built during the
// trade; pre-entry swings can sit beyond the 2R target and would fabricate
// fills at prices never traded). The trail level is also capped at the 2R
// target, where the target exit takes precedence in reality.
export function trailTrade(candles, swings, atrArr, { entryIdx, side, stopPrice, timeStop = 24, costs = GC_COSTS, minRisk = 0, trailBufAtr = 0.1 }) {
  const s = initTrade(candles, { entryIdx, side, stopPrice, costs, minRisk });
  if (!s) return null;
  const { entry, risk, oneR, twoR } = s;
  const end = Math.min(candles.length - 1, entryIdx + timeStop);
  const wantType = side === 1 ? "low" : "high";
  const relSwings = swings
    .filter((w) => w.type === wantType && w.idx >= entryIdx)
    .sort((a, b) => a.confirmedAt - b.confirmedAt);

  // Trail level computable at candle j (uses swings confirmed <= j).
  function trailAt(j) {
    let lvl = entry; // breakeven floor
    for (const w of relSwings) {
      if (w.confirmedAt > j) break;
      const a = atrArr[j] || entry * 0.002;
      const cand = side === 1 ? w.price - trailBufAtr * a : w.price + trailBufAtr * a;
      lvl = side === 1 ? Math.max(lvl, cand) : Math.min(lvl, cand);
    }
    return side === 1 ? Math.min(lvl, twoR) : Math.max(lvl, twoR);
  }

  let activated = false;
  let activeStop = stopPrice;
  let exitIdx = end, exitPrice = candles[end].close, reason = "time";

  for (let j = entryIdx; j <= end; j++) {
    const c = candles[j];
    const hitStop = side === 1 ? c.low <= activeStop : c.high >= activeStop;
    if (hitStop) {
      exitIdx = j; exitPrice = activeStop; reason = activated ? "trail-stop" : "stop";
      break;
    }
    const hitTwo = side === 1 ? c.high >= twoR : c.low <= twoR;
    if (hitTwo) {
      exitIdx = j; exitPrice = twoR; reason = "target";
      break;
    }
    if (!activated) {
      const hitOne = side === 1 ? c.high >= oneR : c.low <= oneR;
      if (hitOne) {
        activated = true;
        activeStop = trailAt(j); // effective next candle (loop checks stop at top)
      }
    } else {
      const cand = trailAt(j);
      activeStop = side === 1 ? Math.max(activeStop, cand) : Math.min(activeStop, cand);
    }
    if (j === end) { exitIdx = j; exitPrice = c.close; reason = "time"; }
  }
  const r = legR(side, entry, exitPrice, 1, risk, costs);
  return finish({ entryIdx, exitIdx, side, entry, stopPrice, target: twoR, exit: slippedExit(exitPrice, side, costs), r, reason, partialTaken: activated });
}

function finish(t) {
  return { ...t, win: t.r > 0, targetHit: t.reason === "target" };
}
