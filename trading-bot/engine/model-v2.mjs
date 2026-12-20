// Model v2: gradient-boosted decision trees (from scratch, histogram splits)
// ensembled with logistic regression, Platt probability calibration.
// Dependency-free. Paper/research tooling only.

import { trainLogistic, predictProb, sigmoid } from "./strategy.mjs";

export function mulberry32(seed = 42) {
  let a = seed >>> 0;
  return function () {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ---------- Scaler (fitted on train only) ----------
export function fitScaler(X) {
  const d = X[0].length;
  const mean = new Array(d).fill(0), std = new Array(d).fill(0);
  for (const row of X) for (let j = 0; j < d; j++) mean[j] += row[j];
  for (let j = 0; j < d; j++) mean[j] /= X.length;
  for (const row of X) for (let j = 0; j < d; j++) std[j] += (row[j] - mean[j]) ** 2;
  for (let j = 0; j < d; j++) std[j] = Math.sqrt(std[j] / X.length) || 1;
  return { mean, std };
}
export function applyScaler(scaler, X) {
  return X.map((row) => row.map((v, j) => (v - scaler.mean[j]) / scaler.std[j]));
}

// ---------- Gradient boosting (log-loss, Newton leaf values) ----------
const NBINS = 16;

function binEdgesFor(X, d) {
  const edges = [];
  const n = X.length;
  for (let f = 0; f < d; f++) {
    const col = X.map((r) => r[f]).sort((a, b) => a - b);
    const e = [];
    for (let b = 1; b < NBINS; b++) {
      const v = col[Math.min(n - 1, Math.floor((b / NBINS) * n))];
      if (e.length === 0 || v > e[e.length - 1]) e.push(v);
    }
    edges.push(e);
  }
  return edges;
}
function binOf(edgesF, v) {
  let lo = 0, hi = edgesF.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (v <= edgesF[mid]) hi = mid; else lo = mid + 1;
  }
  return lo; // 0..edgesF.length
}

function buildTree(binsByFeature, edges, g, h, idx, depth, params, rng) {
  const { maxDepth, minLeaf, lambda, maxFeatures } = params;
  let G = 0, H = 0;
  for (const i of idx) { G += g[i]; H += h[i]; }
  const leafValue = -G / (H + lambda);
  if (depth >= maxDepth || idx.length < 2 * minLeaf) return { value: leafValue };

  const d = binsByFeature.length;
  // Feature subsample per node
  const feats = [];
  const all = Array.from({ length: d }, (_, f) => f);
  for (let k = 0; k < Math.min(maxFeatures, d); k++) {
    const j = k + Math.floor(rng() * (d - k));
    [all[k], all[j]] = [all[j], all[k]];
    feats.push(all[k]);
  }

  const parentScore = (G * G) / (H + lambda);
  let best = null;
  for (const f of feats) {
    const nb = edges[f].length + 1;
    const gB = new Float64Array(nb), hB = new Float64Array(nb), cB = new Float64Array(nb);
    const bins = binsByFeature[f];
    for (const i of idx) {
      const b = bins[i];
      gB[b] += g[i]; hB[b] += h[i]; cB[b] += 1;
    }
    let gL = 0, hL = 0, cL = 0;
    for (let b = 0; b < nb - 1; b++) {
      gL += gB[b]; hL += hB[b]; cL += cB[b];
      const cR = idx.length - cL;
      if (cL < minLeaf || cR < minLeaf) continue;
      const gR = G - gL, hR = H - hL;
      const gain = (gL * gL) / (hL + lambda) + (gR * gR) / (hR + lambda) - parentScore;
      if (gain > 0 && (best === null || gain > best.gain)) {
        best = { gain, feature: f, bin: b, threshold: edges[f][b] };
      }
    }
  }
  if (best === null) return { value: leafValue };

  const left = [], right = [];
  const bins = binsByFeature[best.feature];
  for (const i of idx) (bins[i] <= best.bin ? left : right).push(i);
  if (left.length < minLeaf || right.length < minLeaf) return { value: leafValue };
  return {
    feature: best.feature,
    threshold: best.threshold,
    left: buildTree(binsByFeature, edges, g, h, left, depth + 1, params, rng),
    right: buildTree(binsByFeature, edges, g, h, right, depth + 1, params, rng),
  };
}

function treePredict(node, row) {
  let cur = node;
  while (cur.value === undefined) {
    cur = row[cur.feature] <= cur.threshold ? cur.left : cur.right;
  }
  return cur.value;
}

export function trainGBDT(X, y, {
  trees = 160, maxDepth = 3, lr = 0.06, subsample = 0.8,
  maxFeatures = 14, minLeaf = 20, lambda = 1.0, sampleWeights = null, seed = 42,
} = {}) {
  const n = X.length, d = X[0].length;
  const rng = mulberry32(seed);
  const w = sampleWeights || new Array(n).fill(1);
  const edges = binEdgesFor(X, d);
  const binsByFeature = [];
  for (let f = 0; f < d; f++) {
    const arr = new Uint8Array(n);
    for (let i = 0; i < n; i++) arr[i] = binOf(edges[f], X[i][f]);
    binsByFeature.push(arr);
  }
  let wSum = 0, wySum = 0;
  for (let i = 0; i < n; i++) { wSum += w[i]; wySum += w[i] * y[i]; }
  const p0 = Math.min(0.99, Math.max(0.01, wySum / (wSum || 1)));
  const init = Math.log(p0 / (1 - p0));
  const F = new Float64Array(n).fill(init);
  const g = new Float64Array(n), h = new Float64Array(n);
  const modelTrees = [];
  const allIdx = Array.from({ length: n }, (_, i) => i);

  for (let t = 0; t < trees; t++) {
    for (let i = 0; i < n; i++) {
      const p = sigmoid(F[i]);
      g[i] = (p - y[i]) * w[i];
      h[i] = Math.max(1e-6, p * (1 - p)) * w[i];
    }
    let idx = allIdx;
    if (subsample < 1) {
      idx = [];
      for (let i = 0; i < n; i++) if (rng() < subsample) idx.push(i);
      if (idx.length < 2 * minLeaf) idx = allIdx;
    }
    const tree = buildTree(binsByFeature, edges, g, h, idx, 0, { maxDepth, minLeaf, lambda, maxFeatures }, rng);
    modelTrees.push(tree);
    for (let i = 0; i < n; i++) F[i] += lr * treePredict(tree, X[i]);
  }
  return { init, lr, trees: modelTrees };
}

export function predictGBDT(model, X) {
  return X.map((row) => {
    let f = model.init;
    for (const t of model.trees) f += model.lr * treePredict(t, row);
    return sigmoid(f);
  });
}

// ---------- Ensemble: GBDT + logistic regression ----------
export function classWeights(y) {
  const n = y.length;
  const nPos = y.reduce((s, v) => s + v, 0);
  const nNeg = n - nPos;
  const wPos = nPos > 0 ? n / (2 * nPos) : 1;
  const wNeg = nNeg > 0 ? n / (2 * nNeg) : 1;
  return y.map((v) => (v === 1 ? wPos : wNeg));
}

export function trainEnsemble(X, y, { gbdt = {}, gbdtWeight = 0.7, sampleWeights = null, seed = 42 } = {}) {
  const cw = classWeights(y);
  const w = cw.map((c, i) => c * (sampleWeights ? sampleWeights[i] : 1));
  const scaler = fitScaler(X);
  const Xs = applyScaler(scaler, X).map((r) => [1, ...r]);
  const logW = trainLogistic(Xs, y, { epochs: 160, lr: 0.2, l2: 0.002, sampleWeights: w });
  const gb = trainGBDT(X, y, { sampleWeights: w, seed, ...gbdt });
  return { gbdt: gb, logisticWeights: logW, scaler, gbdtWeight };
}

export function predictEnsemble(model, X) {
  const pG = predictGBDT(model.gbdt, X);
  const Xs = applyScaler(model.scaler, X).map((r) => [1, ...r]);
  const gw = model.gbdtWeight;
  return X.map((_, i) => gw * pG[i] + (1 - gw) * predictProb(model.logisticWeights, Xs[i]));
}

// ---------- Platt calibration ----------
export function plattFit(probs, y) {
  const X = probs.map((p) => {
    const pc = Math.min(0.999, Math.max(0.001, p));
    return [1, Math.log(pc / (1 - pc))];
  });
  const w = trainLogistic(X, y, { epochs: 300, lr: 0.1, l2: 0.0001 });
  return { a: w[0], b: w[1] };
}
export function plattApply(platt, probs) {
  return probs.map((p) => {
    const pc = Math.min(0.999, Math.max(0.001, p));
    return sigmoid(platt.a + platt.b * Math.log(pc / (1 - pc)));
  });
}

// ---------- Metrics ----------
export function accuracyFromProbs(probs, y) {
  if (probs.length === 0) return 0;
  let ok = 0;
  for (let i = 0; i < probs.length; i++) if ((probs[i] >= 0.5 ? 1 : 0) === y[i]) ok++;
  return ok / probs.length;
}

export function confusionFromProbs(probs, y) {
  let tp = 0, fp = 0, tn = 0, fn = 0;
  for (let i = 0; i < probs.length; i++) {
    const pred = probs[i] >= 0.5 ? 1 : 0;
    if (pred === 1 && y[i] === 1) tp++;
    else if (pred === 1) fp++;
    else if (y[i] === 1) fn++;
    else tn++;
  }
  return { tp, fp, tn, fn };
}

export function precisionRecall(conf) {
  const { tp, fp, tn, fn } = conf;
  return {
    precisionPos: tp + fp > 0 ? tp / (tp + fp) : 0,
    recallPos: tp + fn > 0 ? tp / (tp + fn) : 0,
    precisionNeg: tn + fn > 0 ? tn / (tn + fn) : 0,
    recallNeg: tn + fp > 0 ? tn / (tn + fp) : 0,
  };
}

// Selective accuracy: only samples with |p-0.5| >= delta count.
export function selectiveMetrics(probs, y, delta) {
  let sel = 0, ok = 0;
  for (let i = 0; i < probs.length; i++) {
    if (Math.abs(probs[i] - 0.5) >= delta) {
      sel++;
      if ((probs[i] >= 0.5 ? 1 : 0) === y[i]) ok++;
    }
  }
  return {
    delta,
    coverage: probs.length ? sel / probs.length : 0,
    selectiveAccuracy: sel > 0 ? ok / sel : 0,
    selected: sel,
  };
}

export function tuneDelta(probs, y, { minCoverage = 0.2 } = {}) {
  const deltas = [0.02, 0.05, 0.08, 0.1, 0.13, 0.16, 0.2, 0.25, 0.3, 0.35, 0.4, 0.45];
  let best = null;
  for (const d of deltas) {
    const m = selectiveMetrics(probs, y, d);
    if (m.coverage < minCoverage) continue;
    if (best === null || m.selectiveAccuracy > best.selectiveAccuracy ||
        (m.selectiveAccuracy === best.selectiveAccuracy && m.coverage > best.coverage)) {
      best = m;
    }
  }
  if (best === null) {
    // No delta reaches min coverage; return the widest-coverage option.
    best = selectiveMetrics(probs, y, 0.02);
  }
  return best;
}

export function brierScore(probs, y) {
  if (probs.length === 0) return 0;
  let s = 0;
  for (let i = 0; i < probs.length; i++) s += (probs[i] - y[i]) ** 2;
  return s / probs.length;
}
