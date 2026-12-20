// Meta upgrades for the v6 "80% hunt": random forest, own logistic
// regression, isotonic (PAVA) calibration, validation-only hyperparameter
// + model-kind selection by inner-OOF AUC, greedy forward filter
// selection on validation candidates, and the test precision frontier
// (descriptive).
//
// Selection discipline: every choice made here (hyperparameters, model
// kind, calibration method, tau, filter stack, entry variant) is derived
// from train-period / inner-OOF data only. Test candidates are scored
// once with the frozen choices.
//
// Paper trading only. Not financial advice.

import { trainGBDT, predictGBDT, mulberry32, fitScaler, applyScaler, plattFit, plattApply, classWeights } from "./model-v2.mjs";
import { makeInnerTimeFolds, aucScore } from "./meta-v4.mjs";
import { portfolioV6, statsV6, candidateOutcome } from "./events-v6.mjs";

export { aucScore };

// ---------- logistic regression (standardized features, L2) ----------
export function trainLogisticV6(X, y, { epochs = 200, lr = 0.15, l2 = 0.002, sampleWeights = null } = {}) {
  const scaler = fitScaler(X);
  const Xs = applyScaler(scaler, X).map((r) => [1, ...r]);
  const d = Xs[0].length;
  const w = new Array(d).fill(0);
  const sw = sampleWeights || new Array(X.length).fill(1);
  const wSum = sw.reduce((s, v) => s + v, 0) || 1;
  for (let ep = 0; ep < epochs; ep++) {
    const grad = new Array(d).fill(0);
    for (let i = 0; i < Xs.length; i++) {
      let z = 0;
      for (let j = 0; j < d; j++) z += w[j] * Xs[i][j];
      const p = 1 / (1 + Math.exp(-z));
      const err = (p - y[i]) * sw[i];
      for (let j = 0; j < d; j++) grad[j] += err * Xs[i][j];
    }
    for (let j = 0; j < d; j++) w[j] -= lr * (grad[j] / wSum + (j === 0 ? 0 : l2 * w[j]));
  }
  return { w, scaler };
}

export function predictLogisticV6(model, X) {
  const Xs = applyScaler(model.scaler, X).map((r) => [1, ...r]);
  return Xs.map((row) => {
    let z = 0;
    for (let j = 0; j < model.w.length; j++) z += model.w[j] * row[j];
    return 1 / (1 + Math.exp(-z));
  });
}

// ---------- random forest (binned features, bootstrap, Gini) ----------
function binEdges(X, d, bins = 16) {
  const edges = [];
  for (let f = 0; f < d; f++) {
    const vals = X.map((r) => r[f]).sort((a, b) => a - b);
    const e = [];
    for (let b = 1; b < bins; b++) e.push(vals[Math.floor((b / bins) * vals.length)]);
    edges.push(e);
  }
  return edges;
}
function binOf(edges, v) {
  let lo = 0, hi = edges.length;
  while (lo < hi) { const mid = (lo + hi) >> 1; if (v <= edges[mid]) hi = mid; else lo = mid + 1; }
  return lo;
}

function buildRfTree(binsByFeature, y, w, idx, depth, params, rng) {
  let wSum = 0, wySum = 0;
  for (const i of idx) { wSum += w[i]; wySum += w[i] * y[i]; }
  const p = wSum > 0 ? wySum / wSum : 0;
  if (depth >= params.maxDepth || idx.length < 2 * params.minLeaf || p === 0 || p === 1) return { value: p };
  const d = binsByFeature.length;
  const feats = [];
  const mtry = Math.max(1, Math.floor(Math.sqrt(d)));
  const seen = new Set();
  while (feats.length < mtry) {
    const f = Math.floor(rng() * d);
    if (!seen.has(f)) { seen.add(f); feats.push(f); }
  }
  let best = null;
  const parentImp = 2 * p * (1 - p) * wSum;
  for (const f of feats) {
    const bins = binsByFeature[f];
    const nBins = 17;
    const wB = new Float64Array(nBins), wyB = new Float64Array(nBins);
    for (const i of idx) { wB[bins[i]] += w[i]; wyB[bins[i]] += w[i] * y[i]; }
    let wL = 0, wyL = 0;
    for (let b = 0; b < nBins - 1; b++) {
      wL += wB[b]; wyL += wyB[b];
      const wR = wSum - wL, wyR = wySum - wyL;
      if (wL <= 0 || wR <= 0) continue;
      const pL = wyL / wL, pR = wyR / wR;
      const imp = 2 * pL * (1 - pL) * wL + 2 * pR * (1 - pR) * wR;
      const gain = parentImp - imp;
      if (!best || gain > best.gain) best = { feature: f, bin: b, gain };
    }
  }
  if (!best || best.gain <= 1e-9) return { value: p };
  const left = [], right = [];
  for (const i of idx) (binsByFeature[best.feature][i] <= best.bin ? left : right).push(i);
  if (left.length < params.minLeaf || right.length < params.minLeaf) return { value: p };
  return {
    feature: best.feature, bin: best.bin,
    left: buildRfTree(binsByFeature, y, w, left, depth + 1, params, rng),
    right: buildRfTree(binsByFeature, y, w, right, depth + 1, params, rng),
  };
}

export function trainRF(X, y, { trees = 200, maxDepth = 6, minLeaf = 5, sampleWeights = null, seed = 42 } = {}) {
  const n = X.length, d = X[0].length;
  const rng = mulberry32(seed);
  const w = sampleWeights || new Array(n).fill(1);
  const edges = binEdges(X, d);
  const binsByFeature = [];
  for (let f = 0; f < d; f++) {
    const arr = new Uint8Array(n);
    for (let i = 0; i < n; i++) arr[i] = binOf(edges[f], X[i][f]);
    binsByFeature.push(arr);
  }
  const modelTrees = [];
  for (let t = 0; t < trees; t++) {
    const idx = [];
    for (let i = 0; i < n; i++) idx.push(Math.floor(rng() * n)); // bootstrap
    modelTrees.push(buildRfTree(binsByFeature, y, w, idx, 0, { maxDepth, minLeaf }, rng));
  }
  return { trees: modelTrees, edges };
}

export function predictRF(model, X) {
  const d = model.edges.length;
  return X.map((row) => {
    const bins = model.edges.map((e, f) => binOf(e, row[f]));
    let s = 0;
    for (const t of model.trees) {
      let cur = t;
      while (cur.value === undefined) cur = bins[cur.feature] <= cur.bin ? cur.left : cur.right;
      s += cur.value;
    }
    return s / model.trees.length;
  });
}

// ---------- isotonic calibration (PAVA) ----------
export function isotonicFit(probs, y) {
  const pairs = probs.map((p, i) => ({ p, y: y[i] })).sort((a, b) => a.p - b.p);
  const blocks = [];
  for (const { p, y: yy } of pairs) {
    blocks.push({ pMax: p, sum: yy, count: 1 });
    while (blocks.length >= 2) {
      const b2 = blocks[blocks.length - 1], b1 = blocks[blocks.length - 2];
      if (b1.sum / b1.count <= b2.sum / b2.count) break;
      blocks.splice(blocks.length - 2, 2, { pMax: b2.pMax, sum: b1.sum + b2.sum, count: b1.count + b2.count });
    }
  }
  return blocks.map((b) => ({ pMax: b.pMax, value: b.sum / b.count }));
}

export function isotonicApply(blocks, probs) {
  return probs.map((p) => {
    for (const b of blocks) if (p <= b.pMax) return b.value;
    return blocks.length ? blocks[blocks.length - 1].value : p;
  });
}

function brier(probs, y) {
  if (!probs.length) return Infinity;
  return probs.reduce((s, p, i) => s + (p - y[i]) ** 2, 0) / probs.length;
}

// ---------- model kinds ----------
export const GBDT_GRID_V6 = [
  { trees: 160, maxDepth: 2, lr: 0.03, minLeaf: 10, maxFeatures: 16, subsample: 0.85, lambda: 1.0 },
  { trees: 160, maxDepth: 2, lr: 0.06, minLeaf: 10, maxFeatures: 16, subsample: 0.85, lambda: 1.0 },
  { trees: 160, maxDepth: 2, lr: 0.03, minLeaf: 20, maxFeatures: 16, subsample: 0.85, lambda: 1.0 },
  { trees: 160, maxDepth: 2, lr: 0.06, minLeaf: 20, maxFeatures: 16, subsample: 0.85, lambda: 1.0 },
  { trees: 160, maxDepth: 3, lr: 0.03, minLeaf: 10, maxFeatures: 16, subsample: 0.85, lambda: 1.0 },
  { trees: 160, maxDepth: 3, lr: 0.06, minLeaf: 10, maxFeatures: 16, subsample: 0.85, lambda: 1.0 },
  { trees: 160, maxDepth: 3, lr: 0.03, minLeaf: 20, maxFeatures: 16, subsample: 0.85, lambda: 1.0 },
  { trees: 160, maxDepth: 3, lr: 0.06, minLeaf: 20, maxFeatures: 16, subsample: 0.85, lambda: 1.0 },
];
export const GBDT_V4_BASELINE = { trees: 180, maxDepth: 2, lr: 0.05, minLeaf: 15, maxFeatures: 16, subsample: 0.85, lambda: 1.0 };

function trainKind(kind, X, y, { gbdt, seed = 42, sampleWeights = null } = {}) {
  const cw = classWeights(y);
  const w = cw.map((c, i) => c * (sampleWeights ? sampleWeights[i] : 1));
  if (kind === "rf") return { kind, rf: trainRF(X, y, { seed, sampleWeights: w }) };
  if (kind === "gbdt") return { kind, gbdt: trainGBDT(X, y, { ...gbdt, seed, sampleWeights: w }) };
  if (kind === "ens3") {
    return {
      kind,
      gbdt: trainGBDT(X, y, { ...gbdt, seed, sampleWeights: w }),
      logistic: trainLogisticV6(X, y, { sampleWeights: w }),
      rf: trainRF(X, y, { seed: seed + 7, sampleWeights: w }),
    };
  }
  // ensV4: GBDT + logistic blend 0.7/0.3 (v4 recipe)
  return {
    kind,
    gbdt: trainGBDT(X, y, { ...gbdt, seed, sampleWeights: w }),
    logistic: trainLogisticV6(X, y, { sampleWeights: w }),
  };
}

function predictKind(model, X) {
  if (model.kind === "rf") return predictRF(model.rf, X);
  const pG = predictGBDT(model.gbdt, X);
  if (model.kind === "gbdt") return pG;
  const pL = predictLogisticV6(model.logistic, X);
  if (model.kind === "ensV4") return pG.map((p, i) => 0.7 * p + 0.3 * pL[i]);
  const pR = predictRF(model.rf, X);
  return pG.map((p, i) => (p + pL[i] + pR[i]) / 3);
}

// Inner-OOF evaluation of one (kind, gbdt) config. Returns {auc, oof:[{ev,pRaw,y}]}.
function oofForConfig(events, kind, gbdt, { seed = 42, weightOf = null } = {}) {
  const inner = makeInnerTimeFolds(events);
  const oof = [];
  for (const { fit, val } of inner) {
    const m = trainKind(kind, fit.map((e) => e.x), fit.map((e) => e.outcome.label), {
      gbdt, seed, sampleWeights: weightOf ? fit.map(weightOf) : null,
    });
    const probs = predictKind(m, val.map((e) => e.x));
    val.forEach((ev, i) => oof.push({ ev, pRaw: probs[i], y: ev.outcome.label }));
  }
  const auc = oof.length ? aucScore(oof.map((o) => o.pRaw), oof.map((o) => o.y)) : null;
  return { auc, oof, innerFolds: inner.length };
}

// Full meta training with validation-only selection:
//  - GBDT hyperparams: best inner-OOF AUC over GBDT_GRID_V6 (ensV4 kind)
//  - model kind: best OOF AUC among {ensV4(bestGbdt), ensV4(v4baseline), rf, ens3(bestGbdt)}
//  - calibration: Platt vs isotonic by OOF Brier (identity if OOF < 30)
// Returns { model, calibrate, oof (calibrated), oofAuc, selection }.
export function trainMetaV6(events, { seed = 42, weightOf = null } = {}) {
  const usable = events.filter((e) => e.x && e.outcome);
  if (usable.length < 15) return { model: null, insufficient: true, trainCount: usable.length, oof: [], selection: null };
  const gridResults = GBDT_GRID_V6.map((g, gi) => {
    const r = oofForConfig(usable, "ensV4", g, { seed, weightOf });
    return { gi, gbdt: g, auc: r.auc, oof: r.oof };
  });
  gridResults.sort((a, b) => (b.auc ?? -1) - (a.auc ?? -1));
  const bestGrid = gridResults[0];
  const candidates = [
    { kind: "ensV4", gbdt: bestGrid.gbdt, auc: bestGrid.auc, oof: bestGrid.oof, tag: `ensV4-grid${bestGrid.gi}` },
    { kind: "rf", gbdt: null, ...oofForConfig(usable, "rf", null, { seed, weightOf }), tag: "rf" },
    { kind: "ens3", gbdt: bestGrid.gbdt, ...oofForConfig(usable, "ens3", bestGrid.gbdt, { seed, weightOf }), tag: "ens3" },
  ];
  const base = oofForConfig(usable, "ensV4", GBDT_V4_BASELINE, { seed, weightOf });
  candidates.push({ kind: "ensV4", gbdt: GBDT_V4_BASELINE, auc: base.auc, oof: base.oof, tag: "ensV4-v4baseline" });
  candidates.sort((a, b) => (b.auc ?? -1) - (a.auc ?? -1));
  const best = candidates[0];

  // calibration choice on OOF
  let calibrate = (ps) => ps;
  let calibKind = "identity";
  const oofY = best.oof.map((o) => o.y);
  const oofP = best.oof.map((o) => o.pRaw);
  if (best.oof.length >= 30) {
    const platt = plattFit(oofP, oofY);
    const iso = isotonicFit(oofP, oofY);
    const bPlatt = brier(plattApply(platt, oofP), oofY);
    const bIso = brier(isotonicApply(iso, oofP), oofY);
    if (bIso < bPlatt) { calibrate = (ps) => isotonicApply(iso, ps); calibKind = "isotonic"; }
    else { calibrate = (ps) => plattApply(platt, ps); calibKind = "platt"; }
  }
  const oof = best.oof.map((o) => ({ ev: o.ev, y: o.y, p: calibrate([o.pRaw])[0] }));
  const model = trainKind(best.kind, usable.map((e) => e.x), usable.map((e) => e.outcome.label), {
    gbdt: best.gbdt, seed, sampleWeights: weightOf ? usable.map(weightOf) : null,
  });
  return {
    model, calibrate, oof,
    oofAuc: oof.length ? aucScore(oof.map((o) => o.p), oof.map((o) => o.y)) : null,
    trainCount: usable.length,
    selection: {
      kind: best.kind, tag: best.tag, gbdt: best.gbdt, calibKind,
      oofAucRaw: best.auc,
      gridAucs: gridResults.map((g) => ({ gi: g.gi, auc: g.auc })),
      kindAucs: candidates.map((c) => ({ tag: c.tag, auc: c.auc })),
    },
    insufficient: false,
  };
}

export function predictMetaV6(meta, events) {
  if (!meta || !meta.model) return events.map(() => null);
  const raw = predictKind(meta.model, events.map((e) => e.x));
  return meta.calibrate(raw);
}

// Tau tuned for the 80% hunt: maximise OOF target-hit rate subject to
// >= minTrades and PF > 1 (PF from OOF rNet). Falls back to expectancy
// tau when no tau satisfies the constraints.
export function tuneTauWin(oofSubset, { minTrades = 8 } = {}) {
  let best = null;
  for (let v = 0.2; v <= 0.901; v += 0.025) {
    const tau = Number(v.toFixed(3));
    const taken = oofSubset.filter((o) => o.p >= tau);
    if (taken.length < minTrades) continue;
    const wins = taken.filter((o) => o.ev.outcome.label === 1).length;
    const gw = taken.filter((o) => o.ev.outcome.rNet > 0).reduce((s, o) => s + o.ev.outcome.rNet, 0);
    const gl = -taken.filter((o) => o.ev.outcome.rNet < 0).reduce((s, o) => s + o.ev.outcome.rNet, 0);
    const pf = gl > 0 ? gw / gl : (gw > 0 ? Infinity : 0);
    if (!(pf > 1)) continue;
    const cand = { tau, trades: taken.length, targetRate: wins / taken.length, pf, expectancyR: taken.reduce((s, o) => s + o.ev.outcome.rNet, 0) / taken.length };
    if (!best || cand.targetRate > best.targetRate ||
        (cand.targetRate === best.targetRate && cand.expectancyR > best.expectancyR)) best = cand;
  }
  if (best) return { ...best, fallback: false };
  return { tau: 0.5, trades: 0, targetRate: null, pf: null, expectancyR: null, fallback: true };
}

// Tau tuners with coverage fallback. Calibrated probabilities at a ~35%
// base rate sit mostly below 0.5, so a fixed 0.5 fallback would gate
// almost every test candidate out. Fallback chain (validation-only):
//  1. maximise objective s.t. trades>=minTrades (win: also PF>1 first pass)
//  2. maximise objective s.t. trades>=minTrades (PF gate dropped)
//  3. OOF quantile tau at 60% coverage of the tuning subset.
// Subset: FVG OOF when it has >= minTrades entries, else pooled OOF.
function tauStats(subset, tau) {
  const taken = subset.filter((o) => o.p >= tau);
  const wins = taken.filter((o) => o.ev.outcome.label === 1).length;
  const gw = taken.filter((o) => o.ev.outcome.rNet > 0).reduce((s, o) => s + o.ev.outcome.rNet, 0);
  const gl = -taken.filter((o) => o.ev.outcome.rNet < 0).reduce((s, o) => s + o.ev.outcome.rNet, 0);
  return {
    tau, trades: taken.length,
    targetRate: taken.length ? wins / taken.length : null,
    pf: gl > 0 ? gw / gl : (gw > 0 ? Infinity : 0),
    expectancyR: taken.length ? taken.reduce((s, o) => s + o.ev.outcome.rNet, 0) / taken.length : null,
  };
}
function quantileTau(subset, coverage = 0.6) {
  if (!subset.length) return 0.5;
  const ps = subset.map((o) => o.p).sort((a, b) => b - a);
  const k = Math.max(1, Math.floor(coverage * ps.length));
  return ps[Math.min(k - 1, ps.length - 1)];
}
function tuneTauGeneric(oofFvg, oofAll, { minTrades = 8, objective }) {
  const subset = oofFvg.length >= minTrades ? oofFvg : oofAll;
  const subsetUsed = oofFvg.length >= minTrades ? "fvg" : "pooled";
  const taus = [];
  for (let v = 0.05; v <= 0.901; v += 0.025) taus.push(Number(v.toFixed(3)));
  const pick = (requirePf) => {
    let best = null;
    for (const tau of taus) {
      const st = tauStats(subset, tau);
      if (st.trades < minTrades) continue;
      if (requirePf && !(st.pf > 1)) continue;
      const key = objective === "win" ? st.targetRate : st.expectancyR;
      const tie = objective === "win" ? st.expectancyR : st.targetRate;
      if (!best || key > best.key || (key === best.key && tie > best.tie)) best = { ...st, key, tie };
    }
    return best;
  };
  let best = objective === "win" ? pick(true) : null;
  if (best) return { ...best, fallback: false, subsetUsed };
  best = pick(false);
  if (best) return { ...best, fallback: true, subsetUsed, fallbackKind: "pf-gate-dropped" };
  const tau = quantileTau(subset, 0.6);
  return { ...tauStats(subset, tau), fallback: true, subsetUsed, fallbackKind: "quantile-60" };
}
export function tuneTauWinV6(oofFvg, oofAll, opts = {}) {
  return tuneTauGeneric(oofFvg, oofAll, { ...opts, objective: "win" });
}
export function tuneTauExpV6(oofFvg, oofAll, opts = {}) {
  return tuneTauGeneric(oofFvg, oofAll, { ...opts, objective: "exp" });
}

// ---------- greedy filter selection (validation only) ----------
export const FILTERS_V6 = [
  { name: "room2", desc: "room to nearest opposing pool >= 2R", test: (f) => f.roomPoolR >= 2 },
  { name: "room25", desc: "room to nearest opposing pool >= 2.5R", test: (f) => f.roomPoolR >= 2.5 },
  { name: "roomSwing2", desc: "room to nearest opposing 1h swing >= 2R", test: (f) => f.roomSwingR >= 2 },
  { name: "roomAll2", desc: "min(pool, swing) room >= 2R", test: (f) => Math.min(f.roomPoolR, f.roomSwingR) >= 2 },
  { name: "roomHtf2", desc: "room to nearest opposing 4h swing >= 2R", test: (f) => f.roomHtfR >= 2 },
  { name: "htfBos", desc: "4h BOS trend aligned", test: (f) => f.htfBosAligned === 1 },
  { name: "htfEma", desc: "4h EMA50 slope aligned", test: (f) => f.htfAligned === 1 },
  { name: "htfCombo", desc: "4h BOS trend + EMA50 slope aligned", test: (f) => f.htfBosAligned === 1 && f.htfAligned === 1 },
  { name: "discount", desc: "zone in favourable half of dealing range", test: (f) => f.inDiscount === 1 },
  { name: "chainDisc", desc: "ICT-A leg discount", test: (f) => f.chainDiscount === 1 },
  { name: "sweepSess", desc: "session-pool sweep before formation", test: (f) => f.sweepSession === 1 },
  { name: "ob", desc: "order-block overlap", test: (f) => f.obOverlap === 1 },
  { name: "obQ", desc: "OB quality score >= 1", test: (f) => f.obScore >= 1 },
  { name: "breaker", desc: "breaker-block overlap", test: (f) => f.breaker === 1 },
  { name: "mitigation", desc: "mitigated OB overlap", test: (f) => f.mitigation === 1 },
  { name: "judas", desc: "judas swing (Asian sweep into London)", test: (f) => f.judas === 1 },
  { name: "atrMid", desc: "ATR percentile in [0.25, 0.85]", test: (f) => f.atrPctile >= 0.25 && f.atrPctile <= 0.85 },
  { name: "atrHi", desc: "ATR percentile >= 0.5", test: (f) => f.atrPctile >= 0.5 },
  { name: "adxTrend", desc: "ADX >= 20", test: (f) => f.adx >= 20 },
  { name: "adxRange", desc: "ADX < 25", test: (f) => f.adx < 25 },
  { name: "sessLN", desc: "touch in London KZ or NY AM", test: (f) => f.sessLondon === 1 || f.sessNy === 1 },
  { name: "sessNoAsia", desc: "touch outside Asian session", test: (f) => f.sessAsian === 0 },
  { name: "volExp", desc: "volatility expansion >= 1.15", test: (f) => f.volExp >= 1.15 },
  { name: "sizeMid", desc: "FVG size 0.25-1 ATR", test: (f) => f.sizeAtr >= 0.25 && f.sizeAtr <= 1 },
  { name: "dispStrong", desc: "displacement >= 2 ATR", test: (f) => f.dispAtrMult >= 2 },
  { name: "touchFast", desc: "edge touch within 5 candles", test: (f) => f.touchLag <= 5 },
  { name: "dowMid", desc: "touch Tue-Thu (UTC)", test: (f) => f.dow >= 2 && f.dow <= 4 },
  { name: "ceDepth", desc: "touch candle reached CE", test: (f) => f.reachedCE === 1 },
];

function valStats(cands, filterNames, entryKey, exitKey) {
  const defs = FILTERS_V6.filter((d) => filterNames.includes(d.name));
  const { trades } = portfolioV6(cands, (c) => defs.every((d) => d.test(c.feat)), entryKey, exitKey);
  return statsV6(trades);
}

// Greedy forward selection. objective 'win': maximise targetRate s.t.
// trades>=minTrades (PF is judged at the verdict, not used as a greedy
// gate — gating on PF>1 would freeze selection whenever the validation
// base PF is below 1, hiding win-rate lifts). objective 'exp': maximise
// expectancyR s.t. trades>=minTrades.
export function greedyFilters(valCands, { objective = "win", entryKey = "edge-20", exitKey = "pure2R", minTrades = 12, maxFilters = 4 } = {}) {
  const score = (st) => {
    if (st.trades < minTrades) return null;
    if (objective === "win") return st.targetRate + st.expR * 0.01;
    return st.expR + st.targetRate * 0.01;
  };
  let current = [];
  let currentStats = valStats(valCands, current, entryKey, exitKey);
  let currentScore = score(currentStats);
  const trace = [{ filters: [], stats: currentStats }];
  for (let step = 0; step < maxFilters; step++) {
    let bestAdd = null;
    for (const d of FILTERS_V6) {
      if (current.includes(d.name)) continue;
      const trial = [...current, d.name];
      const st = valStats(valCands, trial, entryKey, exitKey);
      const sc = score(st);
      if (sc === null) continue;
      if (currentScore !== null && sc <= currentScore + 1e-9) continue;
      if (!bestAdd || sc > bestAdd.score) bestAdd = { name: d.name, stats: st, score: sc };
    }
    if (!bestAdd) break;
    current = [...current, bestAdd.name];
    currentStats = bestAdd.stats;
    currentScore = bestAdd.score;
    trace.push({ filters: [...current], stats: currentStats });
  }
  return { filters: current, stats: currentStats, trace };
}

// Entry-variant choice on validation: max expectancy (pure2R) among
// variants with >= minFills fills; tie-break targetRate.
export function chooseEntryVariant(valCands, { minFills = 12 } = {}) {
  const keys = [];
  for (const depth of ["edge", "q25", "ce"]) for (const expiry of [10, 20, 40]) keys.push(`${depth}-${expiry}`);
  let best = null;
  const table = {};
  for (const k of keys) {
    const { trades } = portfolioV6(valCands, () => true, k, "pure2R");
    const st = statsV6(trades);
    table[k] = st;
    if (st.trades < minFills) continue;
    if (!best || st.expR > best.stats.expR || (st.expR === best.stats.expR && st.targetRate > best.stats.targetRate)) {
      best = { entryKey: k, stats: st };
    }
  }
  return { chosen: best ? best.entryKey : "edge-20", table, fallback: !best };
}

// Descriptive test frontier: sweep tau over scored test candidates
// (already filter-selected), report max targetRate at trades>=N with PF>1.
export function precisionFrontier(scored, entryKey, exitKey, thresholds = [50, 30, 20]) {
  const taus = [...new Set(scored.map((s) => s.p))].sort((a, b) => b - a);
  const rows = [];
  for (const tau of taus) {
    const sel = scored.filter((s) => s.p >= tau);
    const { trades } = portfolioV6(sel.map((s) => s.cand), () => true, entryKey, exitKey);
    rows.push({ tau, stats: statsV6(trades) });
  }
  const out = {};
  for (const n of thresholds) {
    const eligible = rows.filter((r) => r.stats.trades >= n && r.stats.pf > 1);
    eligible.sort((a, b) => b.stats.targetRate - a.stats.targetRate || b.stats.expR - a.stats.expR);
    out[n] = eligible.length ? eligible[0] : null;
  }
  return { rows, bestAt: out };
}

// Oracle bound: best achievable targetRate at >=N trades given the
// candidate pool's win inventory (perfect ranking, busy rule ignored —
// an upper bound).
export function oracleBound(cands, entryKey, exitKey, thresholds = [50, 30, 20]) {
  const outs = cands.map((c) => candidateOutcome(c, entryKey, exitKey)).filter(Boolean);
  const wins = outs.filter((o) => o.targetHit).length;
  const out = { candidates: outs.length, targetWinsAvailable: wins };
  for (const n of thresholds) {
    out[n] = outs.length >= n ? Math.min(wins, n) / n : null;
  }
  return out;
}
