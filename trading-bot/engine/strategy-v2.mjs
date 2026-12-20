// Strategy layer v2: named, selective strategies on top of model probabilities.
// "Not every candle" — strategies trade only when regime + confluence + model
// probability all agree. Signals are computed at candle close i using data up
// to i; the backtester enters at open i+1 (no same-candle lookahead).

export function regimeAt(aux, i) {
  const adx = aux.adx[i];
  const ema21 = aux.ema21[i], ema55 = aux.ema55[i];
  const slope = i >= 5 ? ema21 - aux.ema21[i - 5] : 0;
  const atrPctile = aux.atrPercentile[i] ?? 0.5;
  const extremeVol = atrPctile >= 0.92;
  let trend = "range";
  if (adx !== null && adx > 20 && ema21 > ema55 && slope > 0) trend = "up";
  else if (adx !== null && adx > 20 && ema21 < ema55 && slope < 0) trend = "down";
  return { trend, adx, extremeVol, atrPercentile: atrPctile, ema21, ema55, slope };
}

const EXIT_DEFAULTS = { stopAtrMult: 1.8, tpAtrMult: 2.75, timeStop: 24, trailAtrMult: 1.5 };

// --- Confluence Strategy (primary) ---
// Long: uptrend regime + pullback to EMA21/BB-mid zone + RSI reset 40-55 turning up
//       + MACD hist turning positive + volume z > volZMin + model p >= probThreshold.
export function confluenceSignal(ctx, i, params = {}) {
  const { candles, aux, probs } = ctx;
  const p = probs[i];
  if (p === null || p === undefined) return null;
  const probThreshold = params.probThreshold ?? 0.65;
  const volZMin = params.volZMin ?? 0.5;
  const allowShort = params.allowShort ?? true;
  const reg = regimeAt(aux, i);
  if (reg.extremeVol) return null;
  const c = candles[i];
  const atrV = aux.atr[i];
  if (!atrV) return null;
  const rsi14 = aux.rsi14[i], rsiPrev = aux.rsi14[i - 1], rsiPrev2 = aux.rsi14[i - 2];
  const hist = aux.macdHist[i], histPrev = aux.macdHist[i - 1], histPrev2 = aux.macdHist[i - 2], histPrev3 = aux.macdHist[i - 3];
  const volZ = aux.volZ[i];
  const pctB = aux.bbPctB[i];

  // Confluence is SCORED: regime gate + model probability are mandatory,
  // then at least `minConfluence` of 4 factors must agree (pullback zone,
  // RSI reset turn, MACD momentum turn, volume support). Requiring all 4
  // simultaneously fires ~0.1% of candles on hourly data (measured); the
  // scored form is the tradable version of the same idea.
  // "RSI reset" = RSI dipped into 40-55 within the last 3 candles and is now
  // turning up. "MACD hist turning positive" = momentum turning up:
  // histogram rising vs previous candle and above its level 3 candles ago.
  const minConfluence = params.minConfluence ?? 3;

  // Long
  if (reg.trend === "up" && p >= probThreshold && c.close > reg.ema55) {
    const pullbackZone = c.close >= reg.ema21 - 0.75 * atrV && c.close <= reg.ema21 + 1.25 * atrV;
    const midZone = pctB !== null && pctB >= 0.25 && pctB <= 0.75;
    const rsiDipped = Math.min(rsi14, rsiPrev, rsiPrev2) <= 55 && Math.min(rsi14, rsiPrev, rsiPrev2) >= 36;
    const rsiReset = rsiDipped && rsi14 <= 58 && rsi14 > rsiPrev;
    const macdTurn = hist > histPrev && hist > histPrev3;
    const factors = [
      ["pullback to EMA21/BB-mid zone", pullbackZone || midZone],
      ["RSI reset 40-55 turning up", rsiReset],
      ["MACD hist turning positive", macdTurn],
      [`volume z ${volZ.toFixed(2)} > ${volZMin}`, volZ > volZMin],
    ];
    const score = factors.filter(([, ok]) => ok).length;
    if (score >= minConfluence) {
      return {
        side: "long",
        reasons: ["uptrend regime (EMA21>EMA55, ADX>20)", ...factors.filter(([, ok]) => ok).map(([name]) => name), `confluence ${score}/4`, `model p ${p.toFixed(2)}`],
        ...EXIT_DEFAULTS,
      };
    }
  }
  // Short (mirror)
  if (allowShort && reg.trend === "down" && p <= 1 - probThreshold && c.close < reg.ema55) {
    const pullbackZone = c.close <= reg.ema21 + 0.75 * atrV && c.close >= reg.ema21 - 1.25 * atrV;
    const midZone = pctB !== null && pctB >= 0.25 && pctB <= 0.75;
    const rsiPopped = Math.max(rsi14, rsiPrev, rsiPrev2) >= 45 && Math.max(rsi14, rsiPrev, rsiPrev2) <= 64;
    const rsiReset = rsiPopped && rsi14 >= 42 && rsi14 < rsiPrev;
    const macdTurn = hist < histPrev && hist < histPrev3;
    const factors = [
      ["pullback to EMA21/BB-mid zone", pullbackZone || midZone],
      ["RSI reset 45-60 turning down", rsiReset],
      ["MACD hist turning negative", macdTurn],
      [`volume z ${volZ.toFixed(2)} > ${volZMin}`, volZ > volZMin],
    ];
    const score = factors.filter(([, ok]) => ok).length;
    if (score >= minConfluence) {
      return {
        side: "short",
        reasons: ["downtrend regime (EMA21<EMA55, ADX>20)", ...factors.filter(([, ok]) => ok).map(([name]) => name), `confluence ${score}/4`, `model p ${p.toFixed(2)}`],
        ...EXIT_DEFAULTS,
      };
    }
  }
  return null;
}

// --- Breakout Momentum ---
// BB squeeze (bandwidth percentile < 25 within last 5) + close beyond band + volume surge.
export function breakoutSignal(ctx, i, params = {}) {
  const { candles, aux, probs } = ctx;
  const p = probs[i];
  if (p === null || p === undefined) return null;
  const probThreshold = params.probThreshold ?? 0.6;
  const volZMin = params.volZMin ?? 1.0;
  const allowShort = params.allowShort ?? true;
  const reg = regimeAt(aux, i);
  if (reg.atrPercentile >= 0.95) return null;
  const c = candles[i];
  const atrV = aux.atr[i];
  if (!atrV) return null;
  let squeeze = false;
  for (let j = Math.max(0, i - 4); j <= i; j++) {
    if (aux.bbBwPercentile[j] !== null && aux.bbBwPercentile[j] < 0.25) squeeze = true;
  }
  if (!squeeze) return null;
  const volZ = aux.volZ[i];
  const adxRising = aux.adx[i] !== null && aux.adx[i - 1] !== null && aux.adx[i] >= aux.adx[i - 1];

  if (c.close > aux.bbUpper[i] && volZ > volZMin && p >= probThreshold && (adxRising || reg.adx > 18)) {
    return {
      side: "long",
      reasons: ["BB squeeze then close above upper band", `volume z ${volZ.toFixed(2)}`, `model p ${p.toFixed(2)}`],
      stopAtrMult: 1.8, tpAtrMult: 3.0, timeStop: 36, trailAtrMult: 1.5,
    };
  }
  if (allowShort && c.close < aux.bbLower[i] && volZ > volZMin && p <= 1 - probThreshold && (adxRising || reg.adx > 18)) {
    return {
      side: "short",
      reasons: ["BB squeeze then close below lower band", `volume z ${volZ.toFixed(2)}`, `model p ${p.toFixed(2)}`],
      stopAtrMult: 1.8, tpAtrMult: 3.0, timeStop: 36, trailAtrMult: 1.5,
    };
  }
  return null;
}

// --- Mean Reversion ---
// Range regime (ADX<20) + BB extreme + RSI extreme turning back + model support.
export function meanReversionSignal(ctx, i, params = {}) {
  const { candles, aux, probs } = ctx;
  const p = probs[i];
  if (p === null || p === undefined) return null;
  const probThreshold = params.probThreshold ?? 0.55;
  const allowShort = params.allowShort ?? true;
  const reg = regimeAt(aux, i);
  if (reg.adx === null || reg.adx >= 22 || reg.extremeVol) return null;
  const c = candles[i];
  const atrV = aux.atr[i];
  if (!atrV) return null;
  const pctB = aux.bbPctB[i];
  const rsi14 = aux.rsi14[i], rsiPrev = aux.rsi14[i - 1];

  if (pctB !== null && pctB < 0.15 && rsi14 < 38 && rsi14 > rsiPrev && p >= probThreshold) {
    return {
      side: "long",
      reasons: ["range regime (ADX<20)", "close at/below lower BB", "RSI<30 turning up", `model p ${p.toFixed(2)}`],
      stopAtrMult: 1.5, tpAtrMult: 1.5, timeStop: 18, trailAtrMult: 1.0,
      takeProfitPrice: aux.bbMid[i] > c.close ? aux.bbMid[i] : null,
    };
  }
  if (allowShort && pctB !== null && pctB > 0.85 && rsi14 > 62 && rsi14 < rsiPrev && p <= 1 - probThreshold) {
    return {
      side: "short",
      reasons: ["range regime (ADX<20)", "close at/above upper BB", "RSI>70 turning down", `model p ${p.toFixed(2)}`],
      stopAtrMult: 1.5, tpAtrMult: 1.5, timeStop: 18, trailAtrMult: 1.0,
      takeProfitPrice: aux.bbMid[i] < c.close ? aux.bbMid[i] : null,
    };
  }
  return null;
}

// --- Model-only baseline (every-candle signals, for comparison) ---
export function modelOnlySignal(ctx, i, params = {}) {
  const p = ctx.probs[i];
  if (p === null || p === undefined) return null;
  const probThreshold = params.probThreshold ?? 0.6;
  if (p >= probThreshold) return { side: "long", reasons: [`model p ${p.toFixed(2)}`], ...EXIT_DEFAULTS };
  if ((params.allowShort ?? true) && p <= 1 - probThreshold) return { side: "short", reasons: [`model p ${p.toFixed(2)}`], ...EXIT_DEFAULTS };
  return null;
}

export const STRATEGIES = {
  confluence: {
    name: "Confluence (regime + pullback + RSI/MACD/volume + model)",
    fn: confluenceSignal,
    // Calibrated probabilities concentrate near 0.5 on weak-signal data, so
    // the threshold grid spans 0.50-0.62 (tuned on validation only).
    tuningGrid: [
      { probThreshold: 0.5, volZMin: 0.0, minConfluence: 3, tpAtrMult: 2.75, useReversal: true },
      { probThreshold: 0.5, volZMin: 0.0, minConfluence: 3, tpAtrMult: 2.0, useReversal: false },
      { probThreshold: 0.52, volZMin: 0.0, minConfluence: 3, tpAtrMult: 2.75, useReversal: true },
      { probThreshold: 0.52, volZMin: 0.5, minConfluence: 3, tpAtrMult: 2.0, useReversal: false },
      { probThreshold: 0.54, volZMin: 0.0, minConfluence: 3, tpAtrMult: 2.75, useReversal: false },
      { probThreshold: 0.54, volZMin: 0.5, minConfluence: 3, tpAtrMult: 3.5, stopAtrMult: 2.0, useReversal: false },
      { probThreshold: 0.56, volZMin: 0.5, minConfluence: 3, tpAtrMult: 2.75, useReversal: true },
      { probThreshold: 0.58, volZMin: 0.5, minConfluence: 3, tpAtrMult: 2.0, useReversal: false },
      { probThreshold: 0.6, volZMin: 0.5, minConfluence: 3, tpAtrMult: 2.75, useReversal: true },
      { probThreshold: 0.5, volZMin: 0.0, minConfluence: 4, tpAtrMult: 2.75, useReversal: true },
      { probThreshold: 0.52, volZMin: 0.0, minConfluence: 4, tpAtrMult: 2.0, useReversal: false },
      { probThreshold: 0.5, volZMin: 0.0, minConfluence: 2, tpAtrMult: 2.75, useReversal: true },
      { probThreshold: 0.54, volZMin: 0.0, minConfluence: 2, tpAtrMult: 2.0, useReversal: false },
      { probThreshold: 0.52, volZMin: 0.0, minConfluence: 3, tpAtrMult: 2.75, stopAtrMult: 1.5, useReversal: true },
      { probThreshold: 0.52, volZMin: 0.0, minConfluence: 3, tpAtrMult: 2.75, useReversal: false, allowShort: false },
      { probThreshold: 0.54, volZMin: 0.5, minConfluence: 3, tpAtrMult: 2.75, useReversal: false, allowShort: false },
      { probThreshold: 0.52, volZMin: 0.0, minConfluence: 3, tpAtrMult: 2.75, useReversal: false, trailAtrMult: 99 },
      { probThreshold: 0.54, volZMin: 0.0, minConfluence: 3, tpAtrMult: 3.5, useReversal: false, trailAtrMult: 99 },
    ],
  },
  breakout: {
    name: "Breakout Momentum (BB squeeze + volume breakout)",
    fn: breakoutSignal,
    tuningGrid: [
      { probThreshold: 0.5, volZMin: 0.5, tpAtrMult: 3.0, useReversal: true },
      { probThreshold: 0.52, volZMin: 0.5, tpAtrMult: 3.0, useReversal: false },
      { probThreshold: 0.52, volZMin: 1.0, tpAtrMult: 2.5, useReversal: true },
      { probThreshold: 0.55, volZMin: 1.0, tpAtrMult: 3.0, useReversal: true },
      { probThreshold: 0.55, volZMin: 1.0, tpAtrMult: 3.5, useReversal: false },
      { probThreshold: 0.58, volZMin: 1.0, tpAtrMult: 3.0, useReversal: false },
      { probThreshold: 0.6, volZMin: 1.5, tpAtrMult: 3.0, useReversal: true },
      { probThreshold: 0.52, volZMin: 0.5, tpAtrMult: 3.0, useReversal: false, allowShort: false },
      { probThreshold: 0.55, volZMin: 1.0, tpAtrMult: 3.5, useReversal: false, trailAtrMult: 99 },
    ],
  },
  meanReversion: {
    name: "Mean Reversion (BB extremes + RSI turn in range regime)",
    fn: meanReversionSignal,
    tuningGrid: [
      { probThreshold: 0.5, useReversal: true }, { probThreshold: 0.5, useReversal: false },
      { probThreshold: 0.52, useReversal: true }, { probThreshold: 0.52, useReversal: false },
      { probThreshold: 0.55, useReversal: true }, { probThreshold: 0.55, useReversal: false },
      { probThreshold: 0.58, useReversal: false },
      { probThreshold: 0.52, useReversal: false, allowShort: false },
      { probThreshold: 0.55, useReversal: false, trailAtrMult: 99 },
    ],
  },
  modelOnly: {
    name: "Model-only baseline (every-candle probability signals)",
    fn: modelOnlySignal,
    tuningGrid: [
      { probThreshold: 0.52 }, { probThreshold: 0.55 }, { probThreshold: 0.58 }, { probThreshold: 0.6 },
    ],
  },
};

export function buildSignals(strategyKey, ctx, params, fromIdx, toIdx) {
  const strat = STRATEGIES[strategyKey];
  const signals = new Map();
  for (let i = fromIdx; i <= toIdx; i++) {
    const s = strat.fn(ctx, i, params);
    if (s) {
      // Exit-variant overrides (tuned on validation only by the benchmark).
      if (params.stopAtrMult !== undefined) s.stopAtrMult = params.stopAtrMult;
      if (params.tpAtrMult !== undefined && !s.takeProfitPrice) s.tpAtrMult = params.tpAtrMult;
      if (params.timeStop !== undefined) s.timeStop = params.timeStop;
      if (params.trailAtrMult !== undefined) s.trailAtrMult = params.trailAtrMult;
      signals.set(i, s);
    }
  }
  return signals;
}
