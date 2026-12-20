// Meta-labeler v3 + portfolio evaluation in R units.
//
// The meta model is trained ONLY on primary candidate events and predicts
// P(triple-barrier win). Features are the 35 causal v2 features made
// side-aligned (directional features multiplied by event side, wicks and
// close position mirrored for shorts) plus event-context features. All
// features at event time t use candles[0..t] only.
//
// Protocol per outer fold: inner expanding folds over train events produce
// out-of-fold (OOF) probabilities with the same purge/embargo rule
// (labelEndIdx < validation start). Platt calibration and the trade
// threshold tau are fitted on OOF only. Tau maximises expectancy (mean net
// R) subject to >=15 validation trades. Test events are scored once.
//
// Portfolio: taken candidates are executed sequentially, one position at a
// time (a candidate whose entry would overlap an open trade is skipped).
// Equity compounds at fixed 1% risk per trade: equity *= (1 + 0.01 * Rnet).
// Win = Rnet > 0 (money win after costs).

import { trainEnsemble, predictEnsemble, plattFit, plattApply } from "./model-v2.mjs";
import { PRIMARY_NAMES } from "./primary-v3.mjs";
import { BARRIER } from "./triple-barrier.mjs";

// Indices into FEATURE_NAMES_V2 that flip sign with trade side.
const DIRECTIONAL = new Set([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 16, 20, 27, 28, 30, 31, 32, 33, 34]);

export const META_CONTEXT_NAMES = [
  "side", "primary_trend-breakout", "primary_pullback", "primary_mean-reversion", "primary_vol-breakout",
  "stopDistPct", "costRapprox", "distEma21Atr", "distBbMidAtr", "donchianExtAtr",
  "trendAligned", "adxTrendFlag", "squeezeFlag",
];

export function buildMetaFeatures(events, candles, features, aux, donchian) {
  const X = [];
  for (const ev of events) {
    const t = ev.t, side = ev.side;
    const base = features[t];
    if (!base) { X.push(null); continue; }
    const row = base.map((v, j) => (DIRECTIONAL.has(j) ? v * side : v));
    // Mirror wicks + close position so "favourable" means the same for shorts.
    const upperWick = base[22], lowerWick = base[23], closePos = base[24];
    row[22] = side > 0 ? lowerWick : upperWick; // favourable rejection wick
    row[23] = side > 0 ? upperWick : lowerWick; // adverse wick
    row[24] = side > 0 ? closePos : 1 - closePos;

    const atrV = aux.atr[t];
    const close = candles[t].close;
    const stopDist = BARRIER.stopAtrMult * atrV;
    const costRapprox = (2 * (BARRIER.feePerSide + BARRIER.slippagePerSide) * close) / stopDist;
    const donExt = side > 0
      ? (close - donchian.hi[t]) / atrV
      : (donchian.lo[t] - close) / atrV;
    let squeeze = 0;
    for (let k = 0; k < 5 && t - k >= 0; k++) {
      if (aux.bbBwPercentile[t - k] !== null && aux.bbBwPercentile[t - k] < 0.2) squeeze = 1;
    }
    const ctx = [
      side,
      ...PRIMARY_NAMES.map((p) => (ev.primary === p ? 1 : 0)),
      (stopDist / close) * 100,
      costRapprox,
      (side * (close - aux.ema21[t])) / atrV,
      (side * (close - aux.bbMid[t])) / atrV,
      donExt,
      ((aux.ema21[t] > aux.ema55[t]) === (side > 0)) ? 1 : 0,
      aux.adx[t] > 20 ? 1 : 0,
      squeeze,
    ];
    const full = [...row, ...ctx];
    X.push(full.every(Number.isFinite) ? full : null);
  }
  return X;
}

// Inner expanding folds over events (sorted by t), purged by label window.
export function makeEventInnerFolds(events, { blocks = 3, initialFrac = 0.4 } = {}) {
  const sorted = [...events].sort((a, b) => a.t - b.t);
  const n = sorted.length;
  const initial = Math.max(10, Math.floor(n * initialFrac));
  const block = Math.max(1, Math.floor((n - initial) / blocks));
  const out = [];
  for (let b = 0; b < blocks; b++) {
    const startPos = initial + b * block;
    const endPos = b === blocks - 1 ? n : startPos + block;
    const val = sorted.slice(startPos, endPos);
    if (val.length === 0) continue;
    const valStartT = val[0].t;
    const fit = sorted.slice(0, startPos).filter((ev) => ev.outcome.labelEndIdx < valStartT);
    if (fit.length >= 30) out.push({ fit, val });
  }
  return out;
}

const META_GBDT = { trees: 180, maxDepth: 2, lr: 0.05, minLeaf: 15, maxFeatures: 16, subsample: 0.85, lambda: 1.0 };

// events: labeled events (with .outcome). X aligned with events.
// Returns { model, platt, tau, tauInfo, oof } where oof = [{ev, p}] calibrated.
export function trainMeta(events, X, { seed = 42 } = {}) {
  const usable = [];
  events.forEach((ev, i) => { if (X[i]) usable.push({ ev, x: X[i], y: ev.outcome.label }); });
  const byEv = new Map(usable.map((u) => [u.ev, u]));

  const innerFolds = makeEventInnerFolds(usable.map((u) => u.ev));
  const oofRaw = [];
  for (const { fit, val } of innerFolds) {
    const fitU = fit.map((ev) => byEv.get(ev));
    const valU = val.map((ev) => byEv.get(ev));
    const model = trainEnsemble(fitU.map((u) => u.x), fitU.map((u) => u.y), { gbdt: META_GBDT, seed });
    const probs = predictEnsemble(model, valU.map((u) => u.x));
    valU.forEach((u, i) => oofRaw.push({ ev: u.ev, pRaw: probs[i], y: u.y }));
  }

  let platt = { a: 0, b: 1 };
  if (oofRaw.length >= 30) {
    platt = plattFit(oofRaw.map((o) => o.pRaw), oofRaw.map((o) => o.y));
  }
  const oof = oofRaw.map((o) => ({ ev: o.ev, y: o.y, p: plattApply(platt, [o.pRaw])[0] }));

  // Tau: maximise OOF expectancy subject to >=15 taken trades.
  const taus = [];
  for (let v = 0.3; v <= 0.851; v += 0.025) taus.push(Number(v.toFixed(3)));
  let best = null;
  for (const tau of taus) {
    const taken = oof.filter((o) => o.p >= tau);
    if (taken.length < 15) continue;
    const exp = taken.reduce((s, o) => s + o.ev.outcome.rNet, 0) / taken.length;
    const wins = taken.filter((o) => o.ev.outcome.rNet > 0).length;
    const cand = { tau, trades: taken.length, expectancyR: exp, winRate: wins / taken.length };
    if (best === null || cand.expectancyR > best.expectancyR ||
        (cand.expectancyR === best.expectancyR && cand.trades > best.trades)) best = cand;
  }
  const tauInfo = best || { tau: 0.5, trades: oof.filter((o) => o.p >= 0.5).length, expectancyR: null, fallback: true };

  const model = trainEnsemble(usable.map((u) => u.x), usable.map((u) => u.y), { gbdt: META_GBDT, seed });
  return { model, platt, tau: tauInfo.tau, tauInfo, oof, trainEvents: usable.length };
}

export function predictMeta(meta, X) {
  const idx = X.map((x, i) => (x ? i : -1)).filter((i) => i >= 0);
  const raw = predictEnsemble(meta.model, idx.map((i) => X[i]));
  const cal = plattApply(meta.platt, raw);
  const out = new Array(X.length).fill(null);
  idx.forEach((rowIdx, k) => { out[rowIdx] = cal[k]; });
  return out;
}

// Top-frac selection by probability (ties: earlier event first).
export function selectByCoverage(scoredEvents, frac) {
  const sorted = [...scoredEvents].sort((a, b) => (b.p - a.p) || (a.t - b.t));
  const k = Math.max(0, Math.ceil(frac * sorted.length));
  return sorted.slice(0, k);
}

export function wilsonCI(wins, n, z = 1.96) {
  if (n === 0) return [0, 0];
  const phat = wins / n;
  const denom = 1 + (z * z) / n;
  const centre = (phat + (z * z) / (2 * n)) / denom;
  const half = (z * Math.sqrt((phat * (1 - phat)) / n + (z * z) / (4 * n * n))) / denom;
  return [Math.max(0, centre - half), Math.min(1, centre + half)];
}

// Sequential one-position-at-a-time portfolio over taken candidates.
// riskFrac: equity fraction risked per trade (1R loss = -riskFrac equity).
export function runPortfolio(takenEvents, { riskFrac = 0.01 } = {}) {
  const sorted = [...takenEvents].sort((a, b) => a.t - b.t);
  const trades = [];
  let busyUntil = -Infinity;
  for (const ev of sorted) {
    if (ev.t < busyUntil) continue; // entry would overlap the open trade
    trades.push(ev);
    busyUntil = ev.outcome.exitIdx;
  }
  let equity = 1;
  let peak = 1, maxDD = 0;
  const equityCurve = [{ t: null, equity: 1 }];
  for (const tr of trades) {
    equity *= 1 + riskFrac * tr.outcome.rNet;
    peak = Math.max(peak, equity);
    if (peak > 0) maxDD = Math.max(maxDD, (peak - equity) / peak);
    equityCurve.push({ t: tr.outcome.exitIdx, equity });
  }
  return { trades, equityCurve, finalEquity: equity, maxDrawdown: maxDD };
}

export function portfolioMetrics(portfolio, { evaluatedCandles = 0, candidates = 0 } = {}) {
  const trades = portfolio.trades;
  const n = trades.length;
  const wins = trades.filter((t) => t.outcome.rNet > 0);
  const losses = trades.filter((t) => t.outcome.rNet <= 0);
  const grossWinR = wins.reduce((s, t) => s + t.outcome.rNet, 0);
  const grossLossR = Math.abs(losses.reduce((s, t) => s + t.outcome.rNet, 0));
  const sumR = trades.reduce((s, t) => s + t.outcome.rNet, 0);
  const winRate = n ? wins.length / n : 0;
  const ci = wilsonCI(wins.length, n);
  const avgWinR = wins.length ? grossWinR / wins.length : 0;
  const avgLossR = losses.length ? -grossLossR / losses.length : 0;
  return {
    trades: n,
    wins: wins.length,
    winRate,
    winRateCI95: [Number(ci[0].toFixed(3)), Number(ci[1].toFixed(3))],
    selectivityCandlesPct: evaluatedCandles > 0 ? (n / evaluatedCandles) * 100 : 0,
    selectivityCandidatesPct: candidates > 0 ? (n / candidates) * 100 : 0,
    profitFactor: grossLossR > 0 ? grossWinR / grossLossR : (grossWinR > 0 ? Infinity : 0),
    expectancyR: n ? sumR / n : 0,
    avgWinR,
    avgLossR,
    sumR,
    totalReturnPct: (portfolio.finalEquity - 1) * 100,
    maxDrawdownPct: portfolio.maxDrawdown * 100,
    tpRate: n ? trades.filter((t) => t.outcome.exitReason === "tp").length / n : 0,
  };
}

// Candidate-level stats (no overlap filter): label base rate etc.
export function candidateStats(events) {
  const n = events.length;
  if (n === 0) return { candidates: 0, labelWinRate: 0, moneyWinRate: 0, expectancyR: 0 };
  return {
    candidates: n,
    labelWinRate: events.filter((e) => e.outcome.label === 1).length / n,
    moneyWinRate: events.filter((e) => e.outcome.rNet > 0).length / n,
    expectancyR: events.reduce((s, e) => s + e.outcome.rNet, 0) / n,
    tpRate: events.filter((e) => e.outcome.exitReason === "tp").length / n,
    stopRate: events.filter((e) => e.outcome.exitReason === "stop").length / n,
    timeRate: events.filter((e) => e.outcome.exitReason === "time").length / n,
    avgCostR: events.reduce((s, e) => s + e.outcome.costR, 0) / n,
  };
}
