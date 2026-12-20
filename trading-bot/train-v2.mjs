// Train v2 final model on REAL data with the benchmark-chosen hyperparameters.
// Calibration via inner out-of-fold Platt scaling. Human feedback (feedback.jsonl)
// adjusts sample weights (approve 2x, reject 0.25x) as in v1.
// Usage: node train-v2.mjs [dataFile]

import { readFileSync, writeFileSync, existsSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { buildFeaturesV2, labelDirectional, HORIZON, FEATURE_NAMES_V2 } from "./engine/features.mjs";
import { makeInnerFolds } from "./engine/folds.mjs";
import {
  trainEnsemble, predictEnsemble, plattFit, plattApply,
  accuracyFromProbs, tuneDelta, selectiveMetrics,
} from "./engine/model-v2.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const dataFile = process.argv[2] || join(here, "data", "BTC-USD-1h-real.json");
const data = JSON.parse(readFileSync(dataFile, "utf8"));
const candles = data.candles;
console.log(`Data: ${data.symbol} ${data.interval}, ${candles.length} candles, source=${data.source || "legacy"}, synthetic=${data.synthetic}`);

const { features } = buildFeaturesV2(candles);
// Horizon: majority choice from the walk-forward benchmark if available.
let horizon = HORIZON;
const benchEarlyPath = join(here, "model", "benchmark-results.json");
if (existsSync(benchEarlyPath)) {
  try {
    const b = JSON.parse(readFileSync(benchEarlyPath, "utf8"));
    const counts = {};
    for (const f of b.real.folds) counts[f.chosenHorizon] = (counts[f.chosenHorizon] || 0) + 1;
    const top = Object.entries(counts).sort((a, b2) => b2[1] - a[1])[0];
    if (top) horizon = Number(top[0]);
  } catch { /* keep default */ }
}
const labels = labelDirectional(candles, horizon);
const sampleIdx = [];
for (let i = 0; i < candles.length; i++) if (features[i] && labels[i] !== null) sampleIdx.push(i);
const Xof = (idxs) => idxs.map((i) => features[i]);
const yof = (idxs) => idxs.map((i) => labels[i]);

// Hyperparameters: from benchmark if available, else sensible default.
let gbdtParams = { maxDepth: 3, trees: 200, lr: 0.05 };
let chosenName = "default gbdt-d3-t200-lr05";
const benchPath = join(here, "model", "benchmark-results.json");
if (existsSync(benchPath)) {
  try {
    const bench = JSON.parse(readFileSync(benchPath, "utf8"));
    const counts = {};
    for (const f of bench.real.folds) counts[f.chosenCandidate] = (counts[f.chosenCandidate] || 0) + 1;
    const top = Object.entries(counts).sort((a, b) => b[1] - a[1])[0];
    const map = {
      "gbdt-d3-t200-lr05": { maxDepth: 3, trees: 200, lr: 0.05 },
      "gbdt-d3-t120-lr10": { maxDepth: 3, trees: 120, lr: 0.1 },
      "gbdt-d4-t160-lr05": { maxDepth: 4, trees: 160, lr: 0.05 },
      "gbdt-d4-t100-lr10": { maxDepth: 4, trees: 100, lr: 0.1 },
      "gbdt-d2-t240-lr05": { maxDepth: 2, trees: 240, lr: 0.05 },
      "gbdt-d3-t300-lr03": { maxDepth: 3, trees: 300, lr: 0.03 },
      "gbdt-d4-t240-lr03": { maxDepth: 4, trees: 240, lr: 0.03 },
      "gbdt-d3-t200-lr05-reg": { maxDepth: 3, trees: 200, lr: 0.05, minLeaf: 40, lambda: 3 },
      "gbdt-d2-t300-lr03-reg": { maxDepth: 2, trees: 300, lr: 0.03, minLeaf: 40, lambda: 3 },
    };
    if (top && map[top[0]]) { gbdtParams = map[top[0]]; chosenName = `${top[0]} (benchmark majority)`; }
  } catch { /* keep default */ }
}
console.log(`Model: ensemble GBDT+logistic, ${chosenName}`);

// Human feedback weights
const feedbackWeights = new Map();
let feedbackCount = 0;
const fbPath = join(here, "feedback.jsonl");
if (existsSync(fbPath)) {
  for (const line of readFileSync(fbPath, "utf8").split("\n").filter(Boolean)) {
    try {
      const fb = JSON.parse(line);
      feedbackCount++;
      const t = new Date(fb.timestamp).getTime();
      let best = -1, bestDiff = Infinity;
      for (const ci of sampleIdx) {
        const diff = Math.abs(candles[ci].openTime - t);
        if (diff < bestDiff) { bestDiff = diff; best = ci; }
      }
      if (best >= 0 && bestDiff <= 24 * 3600_000) {
        feedbackWeights.set(best, (feedbackWeights.get(best) || 1) * (fb.decision === "approve" ? 2 : 0.25));
      }
    } catch { /* skip malformed */ }
  }
}
console.log(`Human feedback entries applied: ${feedbackCount}`);
const weightsFor = (idxs) => idxs.map((i) => feedbackWeights.get(i) || 1);

// Inner OOF for calibration + honest OOF metrics
const innerFolds = makeInnerFolds(sampleIdx, { blocks: 3, horizon });
const oofProbs = [], oofY = [];
for (const inner of innerFolds) {
  const m = trainEnsemble(Xof(inner.fitIdx), yof(inner.fitIdx), { gbdt: gbdtParams, sampleWeights: weightsFor(inner.fitIdx), seed: 3000 });
  oofProbs.push(...predictEnsemble(m, Xof(inner.valIdx)));
  oofY.push(...yof(inner.valIdx));
}
const platt = plattFit(oofProbs, oofY);
const oofCal = plattApply(platt, oofProbs);
const oofDelta = tuneDelta(oofCal, oofY, { minCoverage: 0.2 });
const oofSel = selectiveMetrics(oofCal, oofY, oofDelta.delta);
console.log(`OOF overall ${(accuracyFromProbs(oofCal, oofY) * 100).toFixed(1)}% | selective ${(oofSel.selectiveAccuracy * 100).toFixed(1)}% at ${(oofSel.coverage * 100).toFixed(0)}% coverage (delta ${oofDelta.delta})`);

// Final model on all samples
const finalModel = trainEnsemble(Xof(sampleIdx), yof(sampleIdx), { gbdt: gbdtParams, sampleWeights: weightsFor(sampleIdx), seed: 4000 });

mkdirSync(join(here, "model"), { recursive: true });
const out = {
  trainedAt: new Date().toISOString(),
  symbol: data.symbol, interval: data.interval,
  source: data.source || null, syntheticData: data.synthetic,
  samples: sampleIdx.length,
  horizon,
  features: FEATURE_NAMES_V2,
  gbdtParams, chosenName,
  gbdtWeight: finalModel.gbdtWeight,
  scaler: finalModel.scaler,
  logisticWeights: finalModel.logisticWeights,
  gbdt: finalModel.gbdt,
  platt,
  oof: {
    overallAccuracy: Number(accuracyFromProbs(oofCal, oofY).toFixed(4)),
    selectiveAccuracy: Number(oofSel.selectiveAccuracy.toFixed(4)),
    selectiveCoverage: Number(oofSel.coverage.toFixed(4)),
    delta: oofDelta.delta,
  },
  feedbackEntries: feedbackCount,
  note: "Paper/research model. Probabilities require Platt calibration (platt.a/platt.b on logit). Not financial advice.",
};
writeFileSync(join(here, "model", "model-v2.json"), JSON.stringify(out));
console.log("Saved model/model-v2.json");
