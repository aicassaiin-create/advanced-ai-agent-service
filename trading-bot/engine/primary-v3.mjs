// Primary signals v3: rule-based CANDIDATE generators (not trades).
// Four sparse, long/short-symmetric event generators. Every condition uses
// only candles[0..t] (causal). Candidates are later filtered by the
// meta-labeler; unfiltered they also serve as the take-all baseline.
//
//   (a) trend-breakout   Donchian-20 breakout + EMA50 slope + ADX>20
//   (b) pullback         EMA21/55 regime, pullback to EMA21, RSI reset turn
//   (c) mean-reversion   ADX<20 range, Bollinger %B extreme + RSI turn back
//   (d) vol-breakout     Bollinger squeeze + close beyond band + vol z>1.5
//
// A per-(primary,side) cooldown suppresses near-duplicate firings.

import { ema } from "./indicators.mjs";

export const PRIMARY_NAMES = ["trend-breakout", "pullback", "mean-reversion", "vol-breakout"];

function donchian(candles, period = 20) {
  // Prior-window extremes (excludes current candle): high/low of [t-period, t-1].
  const n = candles.length;
  const hi = new Array(n).fill(null), lo = new Array(n).fill(null);
  for (let t = period; t < n; t++) {
    let h = -Infinity, l = Infinity;
    for (let j = t - period; j < t; j++) {
      if (candles[j].high > h) h = candles[j].high;
      if (candles[j].low < l) l = candles[j].low;
    }
    hi[t] = h; lo[t] = l;
  }
  return { hi, lo };
}

export function generatePrimaryEvents(candles, aux, features, { cooldown = 6 } = {}) {
  const n = candles.length;
  const closes = aux.closes;
  const ema50 = ema(closes, 50);
  const don = donchian(candles, 20);
  const events = [];
  const lastFired = new Map(); // "primary:side" -> t

  const fire = (t, side, primary) => {
    const key = `${primary}:${side}`;
    const last = lastFired.get(key);
    if (last !== undefined && t - last <= cooldown) return;
    lastFired.set(key, t);
    events.push({ t, side, primary });
  };

  for (let t = 0; t < n; t++) {
    if (!features[t]) continue; // warmup / invalid feature row
    const c = candles[t];
    const adxV = aux.adx[t];
    const rsiV = aux.rsi14[t];
    if (adxV === null || rsiV === null || don.hi[t] === null) continue;

    const ema50Slope = ema50[t] - ema50[Math.max(0, t - 5)];
    const ema21Slope = aux.ema21[t] - aux.ema21[Math.max(0, t - 5)];

    // (a) Trend breakout
    if (adxV > 20) {
      if (c.close > don.hi[t] && ema50Slope > 0) fire(t, 1, "trend-breakout");
      if (c.close < don.lo[t] && ema50Slope < 0) fire(t, -1, "trend-breakout");
    }

    // (b) Pullback continuation
    if (t >= 3) {
      const rsiPrev = aux.rsi14[t - 1];
      // Long: uptrend regime, touched EMA21 zone within 3 candles, back above it,
      // RSI reset (dipped <=52 within 3) now turning up.
      const touchedLong = [0, 1, 2].some((k) => candles[t - k].low <= aux.ema21[t - k] * 1.002);
      const rsiResetLong = [0, 1, 2].some((k) => aux.rsi14[t - k] !== null && aux.rsi14[t - k] <= 52);
      if (aux.ema21[t] > aux.ema55[t] && ema21Slope > 0 && touchedLong &&
          c.close > aux.ema21[t] && rsiResetLong && rsiV > rsiPrev && rsiV >= 45 && rsiV <= 68) {
        fire(t, 1, "pullback");
      }
      const touchedShort = [0, 1, 2].some((k) => candles[t - k].high >= aux.ema21[t - k] * 0.998);
      const rsiResetShort = [0, 1, 2].some((k) => aux.rsi14[t - k] !== null && aux.rsi14[t - k] >= 48);
      if (aux.ema21[t] < aux.ema55[t] && ema21Slope < 0 && touchedShort &&
          c.close < aux.ema21[t] && rsiResetShort && rsiV < rsiPrev && rsiV <= 55 && rsiV >= 32) {
        fire(t, -1, "pullback");
      }
    }

    // (c) Mean reversion in range regime
    if (adxV < 20 && t >= 1 && aux.bbPctB[t] !== null && aux.bbPctB[t - 1] !== null) {
      const rsiPrev = aux.rsi14[t - 1];
      if (aux.bbPctB[t - 1] <= 0.05 && rsiPrev !== null && rsiPrev < 32 &&
          rsiV > rsiPrev && c.close > candles[t - 1].close) {
        fire(t, 1, "mean-reversion");
      }
      if (aux.bbPctB[t - 1] >= 0.95 && rsiPrev !== null && rsiPrev > 68 &&
          rsiV < rsiPrev && c.close < candles[t - 1].close) {
        fire(t, -1, "mean-reversion");
      }
    }

    // (d) Volatility breakout after squeeze
    if (aux.bbBwPercentile[t] !== null && aux.volZ[t] !== null && aux.volZ[t] > 1.5) {
      let squeezed = false;
      for (let k = 0; k < 5 && t - k >= 0; k++) {
        if (aux.bbBwPercentile[t - k] !== null && aux.bbBwPercentile[t - k] < 0.2) squeezed = true;
      }
      if (squeezed) {
        if (aux.bbUpper[t] !== null && c.close > aux.bbUpper[t]) fire(t, 1, "vol-breakout");
        if (aux.bbLower[t] !== null && c.close < aux.bbLower[t]) fire(t, -1, "vol-breakout");
      }
    }
  }

  events.sort((a, b) => a.t - b.t || a.primary.localeCompare(b.primary));
  return { events, donchian: don, ema50 };
}
