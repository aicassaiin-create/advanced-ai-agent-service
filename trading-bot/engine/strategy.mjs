// Trainable strategy: feature extraction + logistic regression (from scratch)
// + signal rules + risk manager. Paper trading only; no exchange code here.

import { ema, rsi, macd, bollinger, atr } from "./indicators.mjs";

export const FEATURE_NAMES = [
  "bias", "rsiNorm", "macdHistNorm", "emaCrossDist", "bbPosition",
  "atrPct", "volumeZ", "momentum12",
];

export function buildFeatures(candles) {
  const closes = candles.map((c) => c.close);
  const vols = candles.map((c) => c.volume);
  const r = rsi(closes, 14);
  const m = macd(closes);
  const e12 = ema(closes, 12);
  const e26 = ema(closes, 26);
  const bb = bollinger(closes, 20, 2);
  const a = atr(candles, 14);
  const features = [];
  for (let i = 0; i < candles.length; i++) {
    if (r[i] === null || bb.upper[i] === null || a[i] === null || i < 26) {
      features.push(null);
      continue;
    }
    const volWindow = vols.slice(Math.max(0, i - 49), i + 1);
    const vMean = volWindow.reduce((s, v) => s + v, 0) / volWindow.length;
    const vSd = Math.sqrt(volWindow.reduce((s, v) => s + (v - vMean) ** 2, 0) / volWindow.length) || 1;
    const bbRange = (bb.upper[i] - bb.lower[i]) || 1;
    features.push([
      1,
      (r[i] - 50) / 50,
      Math.tanh(m.hist[i] / (closes[i] * 0.001 + 1e-9)),
      (e12[i] - e26[i]) / closes[i] * 100,
      (closes[i] - bb.lower[i]) / bbRange * 2 - 1,
      (a[i] / closes[i]) * 100,
      Math.max(-3, Math.min(3, (vols[i] - vMean) / vSd)),
      i >= 12 ? (closes[i] / closes[i - 12] - 1) * 100 : 0,
    ]);
  }
  return features;
}

export function sigmoid(z) { return 1 / (1 + Math.exp(-z)); }

export function predictProb(weights, x) {
  let z = 0;
  for (let j = 0; j < weights.length; j++) z += weights[j] * x[j];
  return sigmoid(z);
}

// Logistic regression via gradient descent with L2 regularisation and sample weights.
export function trainLogistic(X, y, { epochs = 300, lr = 0.1, l2 = 0.001, sampleWeights = null } = {}) {
  const d = X[0].length;
  const w = new Array(d).fill(0);
  const sw = sampleWeights || X.map(() => 1);
  const totalW = sw.reduce((s, v) => s + v, 0) || 1;
  for (let e = 0; e < epochs; e++) {
    const grad = new Array(d).fill(0);
    for (let i = 0; i < X.length; i++) {
      const p = predictProb(w, X[i]);
      const err = (p - y[i]) * sw[i];
      for (let j = 0; j < d; j++) grad[j] += err * X[i][j];
    }
    for (let j = 0; j < d; j++) {
      grad[j] = grad[j] / totalW + (j === 0 ? 0 : l2 * w[j]);
      w[j] -= lr * grad[j];
    }
  }
  return w;
}

export function accuracy(weights, X, y) {
  if (X.length === 0) return 0;
  let ok = 0;
  for (let i = 0; i < X.length; i++) if ((predictProb(weights, X[i]) >= 0.5 ? 1 : 0) === y[i]) ok++;
  return ok / X.length;
}

export function confusion(weights, X, y) {
  let tp = 0, fp = 0, tn = 0, fn = 0;
  for (let i = 0; i < X.length; i++) {
    const pred = predictProb(weights, X[i]) >= 0.5 ? 1 : 0;
    if (pred === 1 && y[i] === 1) tp++;
    else if (pred === 1) fp++;
    else if (y[i] === 1) fn++;
    else tn++;
  }
  return { tp, fp, tn, fn };
}

// Label: 1 if price rises >= threshold within horizon candles, else 0.
export function labelCandles(candles, horizon = 12, threshold = 0.01) {
  return candles.map((c, i) => {
    const end = Math.min(candles.length - 1, i + horizon);
    if (end <= i) return 0;
    let maxClose = -Infinity;
    for (let j = i + 1; j <= end; j++) maxClose = Math.max(maxClose, candles[j].close);
    return maxClose / c.close - 1 >= threshold ? 1 : 0;
  });
}

export const DEFAULT_RISK = {
  maxPositionPct: 0.2,      // max 20% of paper capital per position
  stopAtrMult: 2,           // stop-loss at 2 x ATR
  takeProfitAtrMult: 3,     // take-profit at 3 x ATR
  maxDrawdownPct: 0.15,     // kill-switch at 15% drawdown from peak equity
  maxTradesPerDay: 5,
  buyThreshold: 0.6,
  sellThreshold: 0.4,
};

export class RiskManager {
  constructor(config = DEFAULT_RISK, startCapital = 10000) {
    this.cfg = { ...DEFAULT_RISK, ...config };
    this.peakEquity = startCapital;
    this.tradesToday = 0;
    this.currentDay = null;
    this.killed = false;
  }
  check({ equity, day, positionValue }) {
    if (day !== this.currentDay) { this.currentDay = day; this.tradesToday = 0; }
    if (equity > this.peakEquity) this.peakEquity = equity;
    const dd = this.peakEquity > 0 ? (this.peakEquity - equity) / this.peakEquity : 0;
    if (dd >= this.cfg.maxDrawdownPct) this.killed = true;
    if (this.killed) return { allowed: false, reason: `kill-switch: drawdown ${(dd * 100).toFixed(1)}% >= ${(this.cfg.maxDrawdownPct * 100)}%` };
    if (this.tradesToday >= this.cfg.maxTradesPerDay) return { allowed: false, reason: "max trades/day reached" };
    if (positionValue > equity * this.cfg.maxPositionPct) return { allowed: false, reason: "position size exceeds max % of capital" };
    return { allowed: true, reason: "ok" };
  }
  recordTrade() { this.tradesToday++; }
  positionSize(equity) { return equity * this.cfg.maxPositionPct; }
  stops(entryPrice, atrValue) {
    return {
      stopLoss: entryPrice - this.cfg.stopAtrMult * atrValue,
      takeProfit: entryPrice + this.cfg.takeProfitAtrMult * atrValue,
    };
  }
}

export function signalFromProb(prob, cfg = DEFAULT_RISK) {
  if (prob >= cfg.buyThreshold) return "buy";
  if (prob <= cfg.sellThreshold) return "sell";
  return "hold";
}
