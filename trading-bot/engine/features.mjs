// Features v2: causal (past-only) feature engineering for the v2 pipeline.
// Every feature at index i uses only candles[0..i]. Labels look forward;
// features never do. Returns feature rows plus an `aux` bundle of indicator
// arrays the strategy layer needs for regime/confluence checks.

import { ema, sma, rsi, macd, bollinger, atr, adx } from "./indicators.mjs";

export const HORIZON = 12; // label horizon in candles (also the embargo length)

export const FEATURE_NAMES_V2 = [
  "ret1", "ret3", "ret6", "ret12", "ret24",
  "rsi7", "rsi14", "rsi21",
  "ema9_21", "ema21_55", "ema21Slope",
  "macdHist", "macdHistSlope", "macdLine",
  "bbPctB", "bbBandwidth", "bbMidDist",
  "atrPct", "atrPercentile",
  "volZ", "obvSlope",
  "bodyRatio", "upperWick", "lowerWick", "closePos",
  "hourSin", "hourCos",
  "sma20Dist", "sma50Dist",
  "adxNorm", "diDiff",
  "ret1Lag1", "ret1Lag2", "rsi14Lag1", "macdHistLag1",
];

const WARMUP = 210; // ATR percentile window (200) + indicator warmup

function logRet(closes, i, k) {
  if (i < k) return 0;
  return Math.log(closes[i] / closes[i - k]) * 100;
}

function percentileRank(window, value) {
  if (window.length === 0) return 0.5;
  let below = 0;
  for (const v of window) if (v <= value) below++;
  return below / window.length;
}

export function buildFeaturesV2(candles) {
  const n = candles.length;
  const closes = candles.map((c) => c.close);
  const vols = candles.map((c) => c.volume);

  const rsi7 = rsi(closes, 7), rsi14 = rsi(closes, 14), rsi21 = rsi(closes, 21);
  const ema9 = ema(closes, 9), ema21 = ema(closes, 21), ema55 = ema(closes, 55);
  const sma20 = sma(closes, 20), sma50 = sma(closes, 50);
  const m = macd(closes);
  const bb = bollinger(closes, 20, 2);
  const atrArr = atr(candles, 14);
  const adxRes = adx(candles, 14);

  // OBV
  const obv = new Array(n).fill(0);
  for (let i = 1; i < n; i++) {
    obv[i] = obv[i - 1] + (closes[i] > closes[i - 1] ? vols[i] : closes[i] < closes[i - 1] ? -vols[i] : 0);
  }

  const atrPctArr = atrArr.map((a, i) => (a === null ? null : (a / closes[i]) * 100));
  const bbPctB = new Array(n).fill(null);
  const bbBandwidth = new Array(n).fill(null);
  for (let i = 0; i < n; i++) {
    if (bb.upper[i] !== null) {
      const range = bb.upper[i] - bb.lower[i] || 1e-9;
      bbPctB[i] = (closes[i] - bb.lower[i]) / range;
      bbBandwidth[i] = (bb.upper[i] - bb.lower[i]) / (bb.mid[i] || closes[i]);
    }
  }
  const volZ = new Array(n).fill(null);
  for (let i = 0; i < n; i++) {
    const w = vols.slice(Math.max(0, i - 49), i + 1);
    const mean = w.reduce((s, v) => s + v, 0) / w.length;
    const sd = Math.sqrt(w.reduce((s, v) => s + (v - mean) ** 2, 0) / w.length) || 1;
    volZ[i] = Math.max(-4, Math.min(4, (vols[i] - mean) / sd));
  }
  const atrPercentile = new Array(n).fill(null);
  for (let i = 0; i < n; i++) {
    if (atrPctArr[i] === null) continue;
    const w = [];
    for (let j = Math.max(0, i - 199); j <= i; j++) if (atrPctArr[j] !== null) w.push(atrPctArr[j]);
    atrPercentile[i] = percentileRank(w, atrPctArr[i]);
  }
  const bbBwPercentile = new Array(n).fill(null);
  for (let i = 0; i < n; i++) {
    if (bbBandwidth[i] === null) continue;
    const w = [];
    for (let j = Math.max(0, i - 99); j <= i; j++) if (bbBandwidth[j] !== null) w.push(bbBandwidth[j]);
    bbBwPercentile[i] = percentileRank(w, bbBandwidth[i]);
  }

  const macdHistN = m.hist.map((h, i) => Math.tanh(h / (closes[i] * 0.001 + 1e-9)));
  const macdLineN = m.line.map((v, i) => Math.tanh(v / (closes[i] * 0.002 + 1e-9)));

  const features = [];
  for (let i = 0; i < n; i++) {
    if (i < WARMUP || rsi21[i] === null || atrArr[i] === null || adxRes.adx[i] === null || bbPctB[i] === null) {
      features.push(null);
      continue;
    }
    const c = candles[i];
    const range = (c.high - c.low) || 1e-9;
    const body = Math.abs(c.close - c.open) / range;
    const upperWick = (c.high - Math.max(c.open, c.close)) / range;
    const lowerWick = (Math.min(c.open, c.close) - c.low) / range;
    const closePos = (c.close - c.low) / range;
    const hour = new Date(c.openTime).getUTCHours();
    const volSum12 = vols.slice(Math.max(0, i - 11), i + 1).reduce((s, v) => s + v, 0) || 1;
    const obvSlope = (obv[i] - obv[Math.max(0, i - 12)]) / volSum12;

    const row = [
      logRet(closes, i, 1), logRet(closes, i, 3), logRet(closes, i, 6),
      logRet(closes, i, 12), logRet(closes, i, 24),
      (rsi7[i] - 50) / 50, (rsi14[i] - 50) / 50, (rsi21[i] - 50) / 50,
      ((ema9[i] - ema21[i]) / closes[i]) * 100,
      ((ema21[i] - ema55[i]) / closes[i]) * 100,
      ((ema21[i] - ema21[i - 5]) / closes[i]) * 100,
      macdHistN[i],
      macdHistN[i] - macdHistN[i - 1],
      macdLineN[i],
      bbPctB[i] * 2 - 1,
      bbBandwidth[i] * 10,
      ((closes[i] - bb.mid[i]) / closes[i]) * 100,
      atrPctArr[i],
      atrPercentile[i],
      volZ[i],
      Math.max(-2, Math.min(2, obvSlope)),
      body, upperWick, lowerWick, closePos,
      Math.sin((2 * Math.PI * hour) / 24),
      Math.cos((2 * Math.PI * hour) / 24),
      ((closes[i] - sma20[i]) / closes[i]) * 100,
      ((closes[i] - sma50[i]) / closes[i]) * 100,
      adxRes.adx[i] / 100,
      ((adxRes.plusDI[i] || 0) - (adxRes.minusDI[i] || 0)) / 100,
      logRet(closes, i - 1, 1), logRet(closes, i - 2, 1),
      (rsi14[i - 1] - 50) / 50,
      macdHistN[i - 1],
    ];
    features.push(row.every(Number.isFinite) ? row : null);
  }

  const aux = {
    ema9, ema21, ema55, sma20, sma50,
    rsi7, rsi14, rsi21,
    macdHist: m.hist, macdLine: m.line,
    bbUpper: bb.upper, bbLower: bb.lower, bbMid: bb.mid,
    bbPctB, bbBandwidth, bbBwPercentile,
    atr: atrArr, atrPct: atrPctArr, atrPercentile,
    adx: adxRes.adx, plusDI: adxRes.plusDI, minusDI: adxRes.minusDI,
    volZ, closes,
  };
  return { features, featureNames: FEATURE_NAMES_V2, aux };
}

// Directional label: 1 if close rises over the next H candles, else 0.
// Null for the last H candles (no future to label with).
export function labelDirectional(candles, horizon = HORIZON) {
  return candles.map((c, i) => {
    if (i + horizon >= candles.length) return null;
    return candles[i + horizon].close > c.close ? 1 : 0;
  });
}

// Threshold label (v1 style): 1 if price rises >= threshold within horizon.
export function labelThreshold(candles, horizon = HORIZON, threshold = 0.01) {
  return candles.map((c, i) => {
    if (i + horizon >= candles.length) return null;
    let maxClose = -Infinity;
    for (let j = i + 1; j <= i + horizon; j++) maxClose = Math.max(maxClose, candles[j].close);
    return maxClose / c.close - 1 >= threshold ? 1 : 0;
  });
}
