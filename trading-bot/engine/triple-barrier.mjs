// Triple-barrier labeling (v3). Barriers are FIXED before any evaluation:
//   stop distance  = 1.5 * ATR(14) at the event candle t   (= 1R)
//   take-profit    = 2.25 * ATR                            (= 1.5R)
//   time barrier   = 18 candles on 4h, 72 on 1h
// Entry fills at the NEXT candle open (t+1). The holding window is the
// `timeBarrier` candles t+1 .. t+timeBarrier. Intrabar rule: if stop and
// take-profit are both touched in one candle, the STOP is assumed first
// (conservative). Time-barrier exit fills at the close of candle
// t+timeBarrier; its label is the sign of the net-of-costs return.
// Costs: 0.1% fee/side + 0.05% slippage/side, converted into R units via
// costR = roundTripCostFraction * entryPrice / stopDistance.
// Win = TP touched before SL (label 1). SL first = label 0.

export const BARRIER = {
  stopAtrMult: 1.5,
  tpAtrMult: 2.25, // 1.5R target vs 1R stop
  timeBarrier4h: 18,
  timeBarrier1h: 72,
  feePerSide: 0.001,
  slippagePerSide: 0.0005,
};

export function timeBarrierFor(timeframe) {
  return timeframe === "4h" ? BARRIER.timeBarrier4h : BARRIER.timeBarrier1h;
}

// Outcome for one candidate event. `event` = { t, side } with side +1/-1.
// Returns null when the label window runs past the data (incomplete label).
export function tripleBarrierOutcome(candles, atrArr, event, { timeBarrier } = {}) {
  const { t, side } = event;
  const atrV = atrArr[t];
  if (atrV === null || atrV === undefined || !(atrV > 0)) return null;
  if (t + 1 >= candles.length || t + timeBarrier >= candles.length) return null;

  const entry = candles[t + 1].open;
  const stopDist = BARRIER.stopAtrMult * atrV;
  const tpDist = BARRIER.tpAtrMult * atrV;
  const stopPrice = entry - side * stopDist;
  const tpPrice = entry + side * tpDist;
  const roundTripCostFrac = 2 * (BARRIER.feePerSide + BARRIER.slippagePerSide);
  const costR = (roundTripCostFrac * entry) / stopDist;

  let exitIdx = t + timeBarrier;
  let exitPrice = candles[exitIdx].close;
  let exitReason = "time";
  let rGross = (side * (exitPrice - entry)) / stopDist;

  for (let j = t + 1; j <= t + timeBarrier; j++) {
    const c = candles[j];
    const hitStop = side > 0 ? c.low <= stopPrice : c.high >= stopPrice;
    const hitTp = side > 0 ? c.high >= tpPrice : c.low <= tpPrice;
    if (hitStop) { // SL first when both touch in the same candle
      exitIdx = j; exitPrice = stopPrice; exitReason = "stop"; rGross = -1;
      break;
    }
    if (hitTp) {
      exitIdx = j; exitPrice = tpPrice; exitReason = "tp"; rGross = BARRIER.tpAtrMult / BARRIER.stopAtrMult;
      break;
    }
  }

  const rNet = rGross - costR;
  const label = exitReason === "tp" ? 1 : exitReason === "stop" ? 0 : (rNet > 0 ? 1 : 0);
  return {
    entryIdx: t + 1,
    entryPrice: entry,
    exitIdx,
    exitPrice,
    exitReason,
    stopDist,
    costR,
    rGross,
    rNet,
    label,
    // Last candle index this label reads (for purge/embargo).
    labelEndIdx: t + timeBarrier,
  };
}

// Attach outcomes to events; drops events with incomplete label windows.
export function labelEvents(candles, atrArr, events, opts) {
  const out = [];
  for (const ev of events) {
    const outcome = tripleBarrierOutcome(candles, atrArr, ev, opts);
    if (outcome) out.push({ ...ev, outcome });
  }
  return out;
}

// Break-even win probability for a fixed reward:risk of `rr` (gross, before
// costs and time exits): p*rr = (1-p)*1  =>  p = 1/(1+rr). At 1.5R -> 40%.
export function breakevenPrecision(rr = 1.5) {
  return 1 / (1 + rr);
}
