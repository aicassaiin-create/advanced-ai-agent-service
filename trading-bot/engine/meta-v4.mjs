// Pooled meta-labeling v4: global TIME folds across assets/timeframes.
//
// Protocol: expanding walk-forward over global time. Test blocks are fixed
// timestamp windows shared by every asset. A train event is admissible only
// if its label window ends at or before the test block starts
// (labelEndTime <= testStart), which purges label leakage across assets and
// enforces an embargo of at least the max label horizon (72h: crypto 1h
// time barrier 72 candles; 4h 18x4h=72h; gold <=37h) between the last
// train decision and the test start. Inner OOF folds (for Platt + tau) use
// the same rule inside the train period. Test events are scored once.
//
// Variants share this machinery; they differ only in which train events the
// meta model sees (gold-only / pooled / pooled with gold oversampled) and
// per-event sample weights.

import { trainEnsemble, predictEnsemble, plattFit, plattApply } from "./model-v2.mjs";
import { runPortfolio, portfolioMetrics, wilsonCI, candidateStats } from "./meta-v3.mjs";

export { runPortfolio, portfolioMetrics, wilsonCI, candidateStats };

export const META_GBDT_V4 = { trees: 180, maxDepth: 2, lr: 0.05, minLeaf: 15, maxFeatures: 16, subsample: 0.85, lambda: 1.0 };

// Global time folds. testStart0/testEnd in ms; folds equal-duration blocks.
export function makeGlobalTimeFolds(events, { testStart0, testEnd, folds = 5 } = {}) {
  const span = testEnd - testStart0;
  const block = span / folds;
  const out = [];
  for (let f = 0; f < folds; f++) {
    const testStart = testStart0 + f * block;
    const testStop = f === folds - 1 ? testEnd : testStart0 + (f + 1) * block;
    const trainEvents = events.filter((e) => e.labelEndTime <= testStart && e.decisionTime < testStart);
    const testEvents = events.filter((e) => e.decisionTime >= testStart && e.decisionTime < testStop);
    out.push({ fold: f, testStart, testEnd: testStop, trainEvents, testEvents });
  }
  return out;
}

// Inner expanding folds over train events, split by event-time quantiles,
// purged by labelEndTime <= validation start.
export function makeInnerTimeFolds(trainEvents, { blocks = 3, initialFrac = 0.4, minFit = 30 } = {}) {
  const sorted = [...trainEvents].sort((a, b) => a.decisionTime - b.decisionTime);
  const n = sorted.length;
  const initial = Math.max(10, Math.floor(n * initialFrac));
  const block = Math.max(1, Math.floor((n - initial) / blocks));
  const out = [];
  for (let b = 0; b < blocks; b++) {
    const startPos = initial + b * block;
    const endPos = b === blocks - 1 ? n : startPos + block;
    const val = sorted.slice(startPos, endPos);
    if (!val.length) continue;
    const valStart = val[0].decisionTime;
    const fit = sorted.slice(0, startPos).filter((e) => e.labelEndTime <= valStart);
    if (fit.length >= minFit) out.push({ fit, val, valStart });
  }
  return out;
}

// Rank AUC (Mann-Whitney with tie-averaged ranks). 0.5 = no ranking skill.
export function aucScore(probs, y) {
  const pairs = probs.map((p, i) => ({ p, y: y[i] })).filter((o) => o.p !== null && o.p !== undefined);
  const nPos = pairs.filter((o) => o.y === 1).length;
  const nNeg = pairs.length - nPos;
  if (nPos === 0 || nNeg === 0) return null;
  const sorted = [...pairs].sort((a, b) => a.p - b.p);
  const ranks = new Array(sorted.length);
  for (let i = 0; i < sorted.length;) {
    let j = i;
    while (j + 1 < sorted.length && sorted[j + 1].p === sorted[i].p) j++;
    const avgRank = (i + j) / 2 + 1; // 1-based average rank
    for (let k = i; k <= j; k++) ranks[k] = avgRank;
    i = j + 1;
  }
  let rankSumPos = 0;
  sorted.forEach((o, i) => { if (o.y === 1) rankSumPos += ranks[i]; });
  return (rankSumPos - (nPos * (nPos + 1)) / 2) / (nPos * nNeg);
}

// Train meta model on events (each with .x, .outcome.label, .outcome.rNet).
// weights: optional Map event->weight or function(event)->weight.
// Returns { model, platt, oof: [{ev, p, y}], oofAuc, trainCount, innerFolds }.
// With too little data the Platt layer falls back to identity and oof is [].
export function trainMetaV4(events, { seed = 42, weightOf = null } = {}) {
  const usable = events.filter((e) => e.x);
  const wOf = (ev) => (weightOf ? weightOf(ev) : 1);
  if (usable.length < 15) {
    return { model: null, platt: { a: 0, b: 1 }, oof: [], oofAuc: null, trainCount: usable.length, innerFolds: 0, insufficient: true };
  }
  const innerFolds = makeInnerTimeFolds(usable);
  const oofRaw = [];
  for (const { fit, val } of innerFolds) {
    const model = trainEnsemble(fit.map((e) => e.x), fit.map((e) => e.outcome.label), {
      gbdt: META_GBDT_V4, seed, sampleWeights: fit.map(wOf),
    });
    const probs = predictEnsemble(model, val.map((e) => e.x));
    val.forEach((ev, i) => oofRaw.push({ ev, pRaw: probs[i], y: ev.outcome.label }));
  }
  let platt = { a: 0, b: 1 };
  if (oofRaw.length >= 30) platt = plattFit(oofRaw.map((o) => o.pRaw), oofRaw.map((o) => o.y));
  const oof = oofRaw.map((o) => ({ ev: o.ev, y: o.y, p: plattApply(platt, [o.pRaw])[0] }));
  const oofAuc = oof.length ? aucScore(oof.map((o) => o.p), oof.map((o) => o.y)) : null;
  const model = trainEnsemble(usable.map((e) => e.x), usable.map((e) => e.outcome.label), {
    gbdt: META_GBDT_V4, seed, sampleWeights: usable.map(wOf),
  });
  return { model, platt, oof, oofAuc, trainCount: usable.length, innerFolds: innerFolds.length, insufficient: false };
}

export function predictMetaV4(meta, events) {
  if (!meta || !meta.model) return events.map(() => null);
  const raw = predictEnsemble(meta.model, events.map((e) => e.x));
  return plattApply(meta.platt, raw);
}

// Tau: maximise OOF expectancy (mean net R of taken) subject to >= minTrades.
// oofSubset: [{ev, p}] already restricted to the population being traded.
export function tuneTau(oofSubset, { minTrades = 15 } = {}) {
  const taus = [];
  for (let v = 0.3; v <= 0.851; v += 0.025) taus.push(Number(v.toFixed(3)));
  let best = null;
  for (const tau of taus) {
    const taken = oofSubset.filter((o) => o.p >= tau);
    if (taken.length < minTrades) continue;
    const exp = taken.reduce((s, o) => s + o.ev.outcome.rNet, 0) / taken.length;
    const wins = taken.filter((o) => o.ev.outcome.rNet > 0).length;
    const cand = { tau, trades: taken.length, expectancyR: exp, winRate: wins / taken.length };
    if (best === null || cand.expectancyR > best.expectancyR ||
        (cand.expectancyR === best.expectancyR && cand.trades > best.trades)) best = cand;
  }
  if (best) return { ...best, fallback: false };
  const atHalf = oofSubset.filter((o) => o.p >= 0.5);
  return { tau: 0.5, trades: atHalf.length, expectancyR: atHalf.length ? atHalf.reduce((s, o) => s + o.ev.outcome.rNet, 0) / atHalf.length : null, winRate: atHalf.length ? atHalf.filter((o) => o.ev.outcome.rNet > 0).length / atHalf.length : null, fallback: true };
}

// Gold portfolio over filled events with a take/skip decision per event.
// Mirrors ict-xau executeTrades busy semantics: setups are considered in
// signal order; a setup whose signalIdx <= busyUntil (last taken trade's
// exit) is skipped; taken trades use their standalone outcome (execution
// does not depend on other trades beyond the busy rule). Equity compounds
// at fixed 1% risk per trade (as ICT-XAU).
export function goldPortfolio(events, takeFn, { riskFrac = 0.01 } = {}) {
  const sorted = [...events].sort((a, b) => a.signalIdx - b.signalIdx || a.decisionTime - b.decisionTime);
  const trades = [];
  let busyUntil = -Infinity;
  for (const ev of sorted) {
    if (ev.signalIdx <= busyUntil) continue;
    if (!takeFn(ev)) continue;
    trades.push(ev);
    busyUntil = ev.exitIdx;
  }
  let equity = 1, peak = 1, maxDD = 0;
  for (const tr of trades) {
    equity *= 1 + riskFrac * tr.outcome.rNet;
    peak = Math.max(peak, equity);
    if (peak > 0) maxDD = Math.max(maxDD, (peak - equity) / peak);
  }
  return { trades, finalEquity: equity, maxDrawdown: maxDD };
}

// FVG-family portfolio: mirrors fvg-v5 fvgStrategyTrades busy rule — a
// candidate is skipped when its entry candle is not after the previous
// trade's exit (entryIdx <= busyUntil). One position at a time, 1% risk.
export function fvgPortfolio(events, takeFn, { riskFrac = 0.01 } = {}) {
  const sorted = [...events].sort((a, b) => a.entryIdx - b.entryIdx || a.signalIdx - b.signalIdx);
  const trades = [];
  let busyUntil = -Infinity;
  for (const ev of sorted) {
    if (ev.entryIdx <= busyUntil) continue;
    if (!takeFn(ev)) continue;
    trades.push(ev);
    busyUntil = ev.exitIdx;
  }
  let equity = 1, peak = 1, maxDD = 0;
  for (const tr of trades) {
    equity *= 1 + riskFrac * tr.outcome.rNet;
    peak = Math.max(peak, equity);
    if (peak > 0) maxDD = Math.max(maxDD, (peak - equity) / peak);
  }
  return { trades, finalEquity: equity, maxDrawdown: maxDD };
}

// Precision-coverage rows for scored events (descriptive, test-ranked as v3).
export function precisionCoverage(scored, fracs = [0.05, 0.1, 0.2, 0.4]) {
  const sorted = [...scored].sort((a, b) => (b.p - a.p) || (a.ev.decisionTime - b.ev.decisionTime));
  return fracs.map((frac) => {
    const k = Math.max(0, Math.ceil(frac * sorted.length));
    const sel = sorted.slice(0, k);
    const labelPrecision = sel.length ? sel.filter((o) => o.ev.outcome.label === 1).length / sel.length : 0;
    const moneyPrecision = sel.length ? sel.filter((o) => o.ev.outcome.rNet > 0).length / sel.length : 0;
    return { frac, candidates: sel.length, labelPrecision, moneyPrecision, selected: sel.map((o) => o.ev) };
  });
}
