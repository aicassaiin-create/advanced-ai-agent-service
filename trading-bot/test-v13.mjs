// v13 tests: feature causality (truncation), GBT determinism,
// no-leakage (raw models depend on fit slice only), tau selection
// audit, CDF-rank ensemble properties, AUC-needed sanity, and
// S1/H1 baseline reproduction from the v13 results file.
// Paper trading only. Not financial advice.
import fs from "node:fs";
import { buildSpotCandidates, FEATURE_NAMES_V8 } from "./engine/events-v8.mjs";
import {
  attachV13, trainFamily13, trainGBT13, predictGBT13, predictLogistic13,
  tuneTauV13, rankCdfFit, rankCdfApply, aucNeededBinormal,
  FEATURE_NAMES_V13_NEW, GBT13_GRID,
} from "./engine/meta-v13.mjs";

let pass = 0, fail = 0;
const ok = (cond, name) => { if (cond) { pass++; } else { fail++; console.log("FAIL:", name); } };
const near = (a, b, eps = 1e-9) => Math.abs(a - b) <= eps;

// ---------- feature shape ----------
const candlesAll = JSON.parse(fs.readFileSync("data/XAUUSD-1h-long.json", "utf8")).candles;
{
  const slice = candlesAll.slice(0, 12000);
  const built = buildSpotCandidates(slice, { asset: "XAU", tf: "1h" });
  attachV13(built.candidates, slice, { tf: "1h" });
  ok(built.candidates.length > 20, "slice builds candidates");
  const c0 = built.candidates[0];
  ok(c0.x13.length === FEATURE_NAMES_V8.length + FEATURE_NAMES_V13_NEW.length, "x13 = x8 + new features");
  ok(c0.x13.every(Number.isFinite), "x13 all finite");
  ok(FEATURE_NAMES_V13_NEW.length === 35, "35 new v13 features documented");
}

// ---------- causality: truncation invariance ----------
{
  const sliceA = candlesAll.slice(0, 10000);
  const sliceB = candlesAll.slice(0, 14000);
  const a = buildSpotCandidates(sliceA, { asset: "XAU", tf: "1h" });
  const b = buildSpotCandidates(sliceB, { asset: "XAU", tf: "1h" });
  attachV13(a.candidates, sliceA, { tf: "1h" });
  attachV13(b.candidates, sliceB, { tf: "1h" });
  const bById = new Map(b.candidates.map((c) => [c.id, c]));
  let compared = 0, mismatches = 0;
  for (const ca of a.candidates) {
    if (ca.formIdx >= 9000) continue;
    const cb = bById.get(ca.id);
    if (!cb) continue;
    compared++;
    for (let j = 0; j < ca.x13.length; j++) {
      if (!near(ca.x13[j], cb.x13[j], 1e-9)) { mismatches++; break; }
    }
  }
  ok(compared >= 10, `truncation compares >=10 candidates (got ${compared})`);
  ok(mismatches === 0, "x13 identical under truncation (causal features)");
}

// ---------- GBT determinism + size caps ----------
{
  const rng = (s) => () => { s = (s * 1103515245 + 12345) % 2147483648; return s / 2147483648; };
  const r = rng(7);
  const X = [], y = [];
  for (let i = 0; i < 200; i++) {
    const row = Array.from({ length: 20 }, () => r() * 2 - 1);
    X.push(row);
    y.push(row[0] + row[1] > 0 ? 1 : 0);
  }
  const m1 = trainGBT13(X, y, { cfg: GBT13_GRID[1], seed: 42 });
  const m2 = trainGBT13(X, y, { cfg: GBT13_GRID[1], seed: 42 });
  const p1 = predictGBT13(m1, X), p2 = predictGBT13(m2, X);
  ok(p1.every((p, i) => near(p, p2[i], 1e-12)), "GBT deterministic for fixed seed");
  ok(m1.trees.length <= 50, "GBT trees <= 50");
  const depthOf = (n) => (!n || n.value !== undefined ? 0 : 1 + Math.max(depthOf(n.left), depthOf(n.right)));
  ok(Math.max(...m1.trees.map(depthOf)) <= 3, "GBT depth <= 3");
  ok(p1.every((p) => p >= 0 && p <= 1), "GBT probs in [0,1]");
}

// ---------- no leakage: raw models ignore validation labels ----------
{
  const rng = (s) => () => { s = (s * 1103515245 + 12345) % 2147483648; return s / 2147483648; };
  const r = rng(11);
  const mkRows = (n) => Array.from({ length: n }, () => {
    const x = Array.from({ length: 12 }, () => r() * 2 - 1);
    return { x, y: x[0] > 0 ? 1 : 0 };
  });
  const fit = mkRows(160), val = mkRows(60);
  const valPermuted = val.map((row, i) => ({ x: row.x, y: val[(i + 17) % val.length].y }));
  const mA = trainFamily13(fit, val, { kind: "ens", seed: 42 });
  const mB = trainFamily13(fit, valPermuted, { kind: "ens", seed: 42 });
  const Xtest = mkRows(10).map((r2) => r2.x);
  const rawA = predictGBT13(mA.gbt, Xtest), rawB = predictGBT13(mB.gbt, Xtest);
  ok(rawA.every((p, i) => near(p, rawB[i], 1e-12)), "raw GBT unchanged when validation labels permuted (fit-only)");
  const logA = predictLogistic13(mA.logi, Xtest), logB = predictLogistic13(mB.logi, Xtest);
  ok(logA.every((p, i) => near(p, logB[i], 1e-12)), "raw logistic unchanged when validation labels permuted (fit-only)");
  const ens = mA.predict(Xtest);
  ok(ens.every((p) => p >= 0 && p <= 1), "ensemble calibrated probs in [0,1]");
  ok(mA.gbtCfg && mA.gbtCfg.trees <= 50 && mA.gbtCfg.maxDepth <= 3, "ensemble GBT hyper within caps");
}

// ---------- CDF rank mapping ----------
{
  const cdf = rankCdfFit([0.1, 0.4, 0.35, 0.9, 0.2]);
  const out = rankCdfApply(cdf, [0.05, 0.3, 0.95]);
  ok(out[0] === 0 && out[2] === 1, "CDF endpoints 0/1");
  ok(out[0] <= out[1] && out[1] <= out[2], "CDF monotone");
  ok(out.every((v) => v >= 0 && v <= 1), "CDF in [0,1]");
}

// ---------- tau selection audit ----------
{
  const mkRow = (i, p, r) => ({
    cand: { id: `c${i}` }, p,
    o: { entryTime: i * 100, exitTime: i * 100 + 50, r, targetHit: r > 1, win: r > 0 },
  });
  // 10 high-p winners (r=+1), 10 low-p losers (r=-1): tau 0.6 area wins all
  const rows = [];
  for (let i = 0; i < 10; i++) rows.push(mkRow(i, 0.9, 1));
  for (let i = 10; i < 20; i++) rows.push(mkRow(i, 0.1, -1));
  const t1 = tuneTauV13(rows, { minTrades: 8 });
  ok(!t1.fallback && t1.stats.moneyRate === 1 && t1.stats.trades === 10, "tau rule picks PF>1.2 max-win tau");
  // PF between 1 and 1.2 only: losers ranked above winners, so any tau
  // that includes the 9 winners also includes the 8 losers (PF 9/8=1.125)
  const rows2 = [];
  for (let i = 0; i < 9; i++) rows2.push(mkRow(i, 0.85, 1));
  for (let i = 9; i < 17; i++) rows2.push(mkRow(i, 0.9, -1));
  for (let i = 17; i < 25; i++) rows2.push(mkRow(i, 0.1, -1));
  const t2 = tuneTauV13(rows2, { minTrades: 8 });
  ok(t2.fallback && t2.fallbackKind === "pf12-gate-dropped", "tau fallback drops PF1.2 gate when needed");
  // all losers: quantile fallback
  const rows3 = Array.from({ length: 12 }, (_, i) => mkRow(i, 0.3 + i * 0.05, -1));
  const t3 = tuneTauV13(rows3, { minTrades: 8 });
  ok(t3.fallback && t3.fallbackKind === "quantile-60", "tau fallback quantile-60 when no PF>1 tau");
}

// ---------- AUC-needed sanity ----------
{
  const a80 = aucNeededBinormal(0.714, 0.714, 0.8);
  const a86 = aucNeededBinormal(0.714, 0.714, 0.86);
  ok(a86.auc > a80.auc, "86% needs higher AUC than 80%");
  ok(a86.auc > 0.8 && a86.auc < 0.92, `86% AUC needed in (0.8,0.92) got ${a86.auc.toFixed(3)}`);
  ok(Math.abs(a86.precision - 0.86) < 0.01, "binormal precision matches target");
  const easy = aucNeededBinormal(0.5, 0.1, 0.8);
  ok(easy.auc < a80.auc, "selective fraction lowers AUC needed");
}

// ---------- baseline reproduction ----------
{
  const res = JSON.parse(fs.readFileSync("model/benchmark-v13-results.json", "utf8"));
  ok(res.baseline.verified === true, "S1 baseline reproduced (30tr/23W/PF2.946)");
  ok(res.h1Baseline.verified === true, "H1 baseline reproduced (34tr/26W/PF3.43)");
  ok(res.baseline.stats.trades === 30 && res.baseline.stats.moneyWins === 23, "S1 counts exact");
  ok(res.h1Baseline.stats.trades === 34 && res.h1Baseline.stats.moneyWins === 26, "H1 counts exact");
  ok(res.milestones && Array.isArray(res.milestones.hit80) && Array.isArray(res.milestones.hit86), "milestone verdicts present");
  // selection audit: every family's folds record tau + fallback kind
  let auditOk = true;
  for (const fam of Object.values(res.familyResults)) {
    for (const f of fam.folds) {
      if (!f.insufficient && (f.tau === null || f.tau === undefined)) auditOk = false;
    }
  }
  ok(auditOk, "every sufficient fold records its validation-chosen tau");
}

console.log(`test-v13: ${pass} pass, ${fail} fail`);
process.exit(fail ? 1 : 0);
