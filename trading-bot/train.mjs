// Training CLI. Labels candles by future return, trains logistic regression,
// saves weights + report. Human feedback (feedback.jsonl) adjusts sample weights.
// Usage: node train.mjs [dataFile]

import { readFileSync, writeFileSync, existsSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { buildFeatures, labelCandles, trainLogistic, accuracy, confusion, FEATURE_NAMES } from "./engine/strategy.mjs";
import { walkForwardSplit } from "./engine/backtest.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const dataFile = process.argv[2] || join(here, "data", "BTCUSDT-1h.json");

const data = JSON.parse(readFileSync(dataFile, "utf8"));
const candles = data.candles;
console.log(`Data: ${data.symbol} ${data.interval}, ${candles.length} candles, synthetic=${data.synthetic}`);

const { train, test, cut } = walkForwardSplit(candles, 0.7);
const featuresAll = buildFeatures(candles);
const labelsAll = labelCandles(candles, 12, 0.01);

function dataset(range) {
  const X = [], y = [], idx = [];
  for (const i of range) {
    if (featuresAll[i]) { X.push(featuresAll[i]); y.push(labelsAll[i]); idx.push(i); }
  }
  return { X, y, idx };
}
const trainIdx = Array.from({ length: cut }, (_, i) => i);
const testIdx = Array.from({ length: candles.length - cut }, (_, i) => i + cut);
const tr = dataset(trainIdx);
const te = dataset(testIdx);

// Human feedback: entries {timestamp, symbol, decision: approve|reject, note}.
// Approved patterns near a timestamp get higher sample weight; rejected get lower
// weight and flipped influence via reduced weight (conservative approach).
const sampleWeights = tr.X.map(() => 1);
let feedbackCount = 0;
const fbPath = join(here, "feedback.jsonl");
if (existsSync(fbPath)) {
  const lines = readFileSync(fbPath, "utf8").split("\n").filter(Boolean);
  for (const line of lines) {
    try {
      const fb = JSON.parse(line);
      feedbackCount++;
      const t = new Date(fb.timestamp).getTime();
      // Find nearest training sample within 24h of the feedback timestamp.
      let best = -1, bestDiff = Infinity;
      tr.idx.forEach((ci, k) => {
        const diff = Math.abs(candles[ci].openTime - t);
        if (diff < bestDiff) { bestDiff = diff; best = k; }
      });
      if (best >= 0 && bestDiff <= 24 * 3600_000) {
        if (fb.decision === "approve") sampleWeights[best] *= 2;
        else if (fb.decision === "reject") sampleWeights[best] *= 0.25;
      }
    } catch { /* skip malformed line */ }
  }
}
console.log(`Human feedback entries applied: ${feedbackCount}`);

const weights = trainLogistic(tr.X, tr.y, { epochs: 400, lr: 0.15, l2: 0.001, sampleWeights });
const report = {
  trainedAt: new Date().toISOString(),
  symbol: data.symbol, interval: data.interval, syntheticData: data.synthetic,
  trainSamples: tr.X.length, testSamples: te.X.length,
  trainAccuracy: Number(accuracy(weights, tr.X, tr.y).toFixed(4)),
  testAccuracy: Number(accuracy(weights, te.X, te.y).toFixed(4)),
  trainConfusion: confusion(weights, tr.X, tr.y),
  testConfusion: confusion(weights, te.X, te.y),
  positiveRateTrain: Number((tr.y.reduce((s, v) => s + v, 0) / tr.y.length).toFixed(4)),
  feedbackEntries: feedbackCount,
  features: FEATURE_NAMES,
  weights: weights.map((w) => Number(w.toFixed(6))),
};

mkdirSync(join(here, "model"), { recursive: true });
writeFileSync(join(here, "model", "weights.json"), JSON.stringify(report, null, 2));
console.log(`Train accuracy: ${(report.trainAccuracy * 100).toFixed(1)}% | Test accuracy: ${(report.testAccuracy * 100).toFixed(1)}%`);
console.log(`Baseline (always predict majority): ${(Math.max(report.positiveRateTrain, 1 - report.positiveRateTrain) * 100).toFixed(1)}%`);
console.log("Weights saved to model/weights.json");
