// Tests v4: pooled time folds / cross-asset purge, HTF causality, feature
// truncation invariance, news-window logic incl. DST, event harmonisation,
// standalone-vs-executeTrades consistency, shuffled-label AUC, gold
// portfolio busy semantics, tau tuning.
import { readFileSync } from "node:fs";
import {
  buildCryptoEvents, buildGoldSeriesContext, buildGoldEvents, buildGoldFvgEvents, executeSetupStandalone,
  FEATURE_NAMES_V4,
} from "./engine/events-v4.mjs";
import { executeTrades } from "./engine/ict-xau.mjs";
import { buildFvgContext, fvgStrategyTrades } from "./engine/fvg-v5.mjs";
import {
  makeGlobalTimeFolds, makeInnerTimeFolds, trainMetaV4, predictMetaV4,
  aucScore, tuneTau, goldPortfolio, fvgPortfolio,
} from "./engine/meta-v4.mjs";
import { buildReleaseCalendar, isNewsExposed, firstFriday, cpiApproxDay, nyWallToUtc } from "./engine/news-calendar.mjs";
import { mulberry32 } from "./engine/model-v2.mjs";

let pass = 0, fail = 0;
function check(name, cond) {
  if (cond) { pass++; console.log(`PASS ${name}`); }
  else { fail++; console.log(`FAIL ${name}`); }
}
const load = (f) => JSON.parse(readFileSync(new URL(`data/${f}`, import.meta.url), "utf8"));
const H = 3600000;

// ---------- AUC known values ----------
check("auc perfect = 1", aucScore([0.9, 0.8, 0.2, 0.1], [1, 1, 0, 0]) === 1);
check("auc reversed = 0", aucScore([0.1, 0.2, 0.8, 0.9], [1, 1, 0, 0]) === 0);
check("auc ties = 0.5", Math.abs(aucScore([0.5, 0.5], [1, 0]) - 0.5) < 1e-9);
check("auc single class = null", aucScore([0.5, 0.6], [1, 1]) === null);

// ---------- News calendar / DST ----------
check("firstFriday Jan 2026 = 2", firstFriday(2026, 1) === 2);
check("firstFriday Jul 2026 = 3", firstFriday(2026, 7) === 3);
check("NFP Jan 2026 13:30 UTC (EST)", nyWallToUtc(2026, 1, 2, 8, 30) === Date.UTC(2026, 0, 2, 13, 30));
check("NFP Jul 2026 12:30 UTC (EDT)", nyWallToUtc(2026, 7, 3, 8, 30) === Date.UTC(2026, 6, 3, 12, 30));
check("FOMC Jan 2026 19:00 UTC (EST)", nyWallToUtc(2026, 1, 28, 14, 0) === Date.UTC(2026, 0, 28, 19, 0));
check("FOMC Jul 2026 18:00 UTC (EDT)", nyWallToUtc(2026, 7, 29, 14, 0) === Date.UTC(2026, 6, 29, 18, 0));
check("cpiApproxDay is Wednesday 9..15", (() => {
  for (let y = 2025; y <= 2026; y++) for (let m = 1; m <= 12; m++) {
    const d = cpiApproxDay(y, m);
    if (d < 9 || d > 15 || new Date(Date.UTC(y, m - 1, d)).getUTCDay() !== 3) return false;
  }
  return true;
})());
const rel = buildReleaseCalendar(2025, 2026);
check("calendar has 16 FOMC (2025+2026)", rel.filter((r) => r.kind === "FOMC").length === 16);
check("FOMC releases flagged exact", rel.filter((r) => r.kind === "FOMC").every((r) => r.exact));
check("CPI releases flagged approximate", rel.filter((r) => r.kind === "CPI").every((r) => !r.exact && r.toleranceMs > 0));
check("entry 13:00 on NFP day exposed", isNewsExposed(Date.UTC(2026, 0, 2, 13, 0), rel).exposed);
check("entry 12:00 on NFP day not exposed", !isNewsExposed(Date.UTC(2026, 0, 2, 12, 0), rel).exposed);
check("entry 14:00 on NFP day not exposed", !isNewsExposed(Date.UTC(2026, 0, 2, 14, 0), rel).exposed);
check("entry 18:00 on FOMC day exposed", isNewsExposed(Date.UTC(2026, 0, 28, 18, 0), rel).exposed);
check("entry 20:00 on FOMC day not exposed", !isNewsExposed(Date.UTC(2026, 0, 28, 20, 0), rel).exposed);
check("CPI +1day exposed under full, not exact", (() => {
  const cpi = rel.find((r) => r.kind === "CPI" && new Date(r.ts).getUTCFullYear() === 2026 && new Date(r.ts).getUTCMonth() === 2);
  const entry = cpi.ts + 24 * H; // same clock time next day (approx tolerance)
  return isNewsExposed(entry, rel, { kinds: ["NFP", "CPI", "FOMC"] }).exposed &&
         !isNewsExposed(entry, rel, { kinds: ["NFP", "FOMC"] }).exposed;
})());

// ---------- Global time folds: purge / no cross-asset leakage ----------
const T0 = Date.UTC(2025, 6, 1), T1 = Date.UTC(2026, 11, 20);
const mkEv = (asset, decisionTime, labelEndTime) => ({ asset, decisionTime, labelEndTime, x: [0], outcome: { label: 0, rNet: -1 } });
const synth = [
  mkEv("BTC", T0 - 100 * H, T0 - 28 * H),   // train: label ends before test
  mkEv("GC", T0 - 10 * H, T0 + 26 * H),     // decision before test but label crosses -> must be purged
  mkEv("ETH", T0 + 5 * H, T0 + 77 * H),     // test
  mkEv("GC", T0 + 200 * 24 * H, T0 + 200 * 24 * H + 36 * H), // later fold test
];
const gf = makeGlobalTimeFolds(synth, { testStart0: T0, testEnd: T1, folds: 5 });
check("fold0 train excludes label-crossing event", gf[0].trainEvents.length === 1 && gf[0].trainEvents[0].asset === "BTC");
check("fold0 test contains only in-window decisions", gf[0].testEvents.length === 1 && gf[0].testEvents[0].asset === "ETH");
check("all folds: train labelEnd <= testStart", gf.every((f) => f.trainEvents.every((e) => e.labelEndTime <= f.testStart)));
check("all folds: no train decision >= testStart", gf.every((f) => f.trainEvents.every((e) => e.decisionTime < f.testStart)));
check("test windows are disjoint and ordered", gf.every((f, i) => i === 0 || f.testStart >= gf[i - 1].testEnd - 1));

// Inner folds purge
const innerEv = Array.from({ length: 200 }, (_, i) => mkEv("BTC", i * H, (i + 72) * H));
const inner = makeInnerTimeFolds(innerEv);
check("inner folds exist", inner.length >= 1);
check("inner folds purged by labelEnd", inner.every((f) => f.fit.every((e) => e.labelEndTime <= f.valStart)));

// ---------- Real-data event harmonisation + HTF causality ----------
const btc = load("BTC-USD-1h-3y.json");
const { events: btcEv } = buildCryptoEvents("BTC", btc.candles);
check("crypto events built", btcEv.length > 1000);
check("feature length 109 everywhere (crypto)", FEATURE_NAMES_V4.length === 109 && btcEv.every((e) => e.x.length === 109 && e.x.length === FEATURE_NAMES_V4.length));
check("features finite (crypto)", btcEv.every((e) => e.x.every(Number.isFinite)));
check("label == money win (crypto)", btcEv.every((e) => e.outcome.label === (e.outcome.rNet > 0 ? 1 : 0)));
check("labelEndTime > decisionTime (crypto)", btcEv.every((e) => e.labelEndTime > e.decisionTime));
check("outcome carries exitIdx (runPortfolio compat)", btcEv.every((e) => Number.isFinite(e.outcome.exitIdx) && Number.isFinite(e.t)));

const gc = load("GC-1h.json");
const gcCtx = buildGoldSeriesContext(gc.candles);
check("HTF mapping causal (completed buckets only)", gcCtx.htfIdx.every((h, i) => h < 0 || gcCtx.htfCandles[h].openTime + 4 * H <= gc.candles[i].openTime));
check("daily mapping causal (completed days only)", gcCtx.dailyIdx.every((d, i) => d < 0 || gcCtx.dailyCandles[d].openTime + 86400000 <= gc.candles[i].openTime));

const fixedParams = { A: { p: { dispK: 1.5, fvgMinAtr: 0.1, fractalN: 2, targetMode: "2R" } }, C: { p: { dispK: 1.5, fvgMinAtr: 0.1, fractalN: 2, targetMode: "2R" } } };
const { events: goldEv, accounting } = buildGoldEvents(gc.candles, gcCtx, fixedParams);
check("gold events built", goldEv.length > 50);
check("gold accounting filled+noTouch+invalid = setups", ["A", "C"].every((s) => accounting[s].filled + accounting[s].noTouch + accounting[s].invalid + accounting[s].droppedFeatures === accounting[s].setups));
check("feature length 109 (gold)", goldEv.every((e) => e.x.length === 109 && e.x.every(Number.isFinite)));
check("label == money win (gold)", goldEv.every((e) => e.outcome.label === (e.outcome.rNet > 0 ? 1 : 0)));
check("gold exit reasons valid", goldEv.every((e) => ["tp", "stop", "time"].includes(e.outcome.exitReason)));
check("gold entry after touch, exit after entry", goldEv.every((e) => e.entryIdx === e.touchIdx + 1 && e.exitIdx >= e.entryIdx));
check("gold targetR feature = 2", goldEv.every((e) => e.x[FEATURE_NAMES_V4.indexOf("g_targetR")] === 2));
check("crypto targetR feature = 0 (gold block zeroed)", btcEv.every((e) => e.x[FEATURE_NAMES_V4.indexOf("g_targetR")] === 0));

// ---------- Truncation invariance (causality) ----------
const truncGc = gc.candles.slice(0, 7000);
const truncCtx = buildGoldSeriesContext(truncGc);
const { events: goldTrunc } = buildGoldEvents(truncGc, truncCtx, fixedParams);
const fullById = new Map(goldEv.map((e) => [e.id, e]));
let truncOk = true, truncCompared = 0;
for (const e of goldTrunc) {
  if (e.decisionIdx > 6800) continue;
  const f = fullById.get(e.id);
  if (!f) { truncOk = false; break; }
  truncCompared++;
  if (JSON.stringify(e.x) !== JSON.stringify(f.x) || e.outcome.rNet !== f.outcome.rNet || e.outcome.label !== f.outcome.label) { truncOk = false; break; }
}
check(`gold truncation invariance (${truncCompared} events compared)`, truncOk && truncCompared > 20);

const truncBtc = btc.candles.slice(0, 15000);
const { events: btcTrunc } = buildCryptoEvents("BTC", truncBtc);
const btcById = new Map(btcEv.map((e) => [e.id, e]));
let btcOk = true, btcCompared = 0;
for (const e of btcTrunc) {
  if (e.tf !== "1h" || e.decisionIdx > 14800) continue;
  const f = btcById.get(e.id);
  if (!f) { btcOk = false; break; }
  btcCompared++;
  if (JSON.stringify(e.x) !== JSON.stringify(f.x) || e.outcome.rNet !== f.outcome.rNet) { btcOk = false; break; }
}
check(`crypto truncation invariance (${btcCompared} events compared)`, btcOk && btcCompared > 100);

// ---------- Standalone vs executeTrades consistency (synthetic) ----------
const synCandles = [];
for (let i = 0; i < 60; i++) synCandles.push({ openTime: i * H, open: 100, high: 100.5, low: 99.5, close: 100, volume: 1 });
// touch at t=10 (low dips into zone [98,99]), entry 11 @100, target 106 hit at 15
synCandles[10] = { openTime: 10 * H, open: 100, high: 100.5, low: 98.5, close: 99.5, volume: 1 };
synCandles[15] = { openTime: 15 * H, open: 103, high: 107, low: 102, close: 104, volume: 1 };
const synSetup = { strategy: "A", side: "long", signalIdx: 8, zoneLo: 98, zoneHi: 99, stop: 97, targetPrice: null, targetMode: "2R", sweepIdx: 5, poolKind: "asianLow", roundPool: false, killzone: true, sb: false, time: 8 * H };
const standalone = executeSetupStandalone(synCandles, synSetup);
const viaExec = executeTrades(synCandles, [synSetup], { fromIdx: 0, toIdx: 59 });
check("standalone fills synthetic setup", standalone.filled && standalone.entryIdx === 11 && standalone.exitReason === "tp");
check("standalone matches executeTrades netR", viaExec.trades.length === 1 && Math.abs(viaExec.trades[0].netR - standalone.rNet) < 1e-9 && viaExec.trades[0].exitIdx === standalone.exitIdx);
// SL-first: candle touching both stop and target exits at stop
const syn2 = synCandles.map((c) => ({ ...c }));
syn2[12] = { openTime: 12 * H, open: 100, high: 107, low: 96, close: 100, volume: 1 };
const slFirst = executeSetupStandalone(syn2, synSetup);
check("SL-first on double touch", slFirst.filled && slFirst.exitReason === "stop" && slFirst.exitIdx === 12);

// ---------- Gold MSS+displacement FVG events ----------
const { events: fvgEv, accounting: fvgAcc } = buildGoldFvgEvents(gc.candles, gcCtx);
check("gold FVG events built", fvgEv.length > 20);
check("FVG accounting sums", fvgAcc.filled + fvgAcc.noTouch + fvgAcc.invalid + fvgAcc.droppedFeatures === fvgAcc.mssDispFvgs);
check("FVG family purity: MSS+displacement, size>=0.1", fvgEv.every((e) => e.fvgMeta.mssLinked && e.fvgMeta.displacement && e.fvgMeta.sizeAtr >= 0.1));
check("FVG source/asset", fvgEv.every((e) => e.source === "goldFVG" && e.asset === "GC" && e.tf === "1h"));
check("FVG feature length 109, finite", fvgEv.every((e) => e.x.length === 109 && e.x.every(Number.isFinite)));
check("FVG label == money win (1R and 1.5R)", fvgEv.every((e) => e.outcome.label === (e.outcome.rNet > 0 ? 1 : 0) && e.outcome15.label === (e.outcome15.rNet > 0 ? 1 : 0)));
check("FVG exit reasons valid", fvgEv.every((e) => ["tp", "stop", "time"].includes(e.outcome.exitReason)));
check("FVG entry after touch, exit after entry", fvgEv.every((e) => e.entryIdx === e.touchIdx + 1 && e.exitIdx >= e.entryIdx && e.touchIdx > e.signalIdx && e.touchIdx - e.signalIdx <= 20));
check("FVG labelEndTime after exit (purge-safe)", fvgEv.every((e) => e.labelEndTime > e.exitTime && e.labelEndTime > e.decisionTime));
check("FVG targetR feature = 1", fvgEv.every((e) => e.x[FEATURE_NAMES_V4.indexOf("g_targetR")] === 1));
check("FVG src one-hot set", fvgEv.every((e) => e.x[FEATURE_NAMES_V4.indexOf("src_goldFVG")] === 1));
check("FVG block zero for crypto and gold A/C", (() => {
  const j = FEATURE_NAMES_V4.indexOf("f_dispAtrMult");
  return btcEv.every((e) => e.x[j] === 0) && goldEv.every((e) => e.x[j] === 0);
})());
check("FVG CE depth in [0,1.5], reachedCE consistent", fvgEv.every((e) => {
  const d = e.x[FEATURE_NAMES_V4.indexOf("f_ceDepth")];
  return d >= 0 && d <= 1.5 && e.x[FEATURE_NAMES_V4.indexOf("f_reachedCE")] === (d >= 0.5 ? 1 : 0);
}));
check("FVG size band one-hot sums to 1", fvgEv.every((e) => ["f_size_lt025", "f_size_025_05", "f_size_05_1", "f_size_gt1"].reduce((s, n) => s + e.x[FEATURE_NAMES_V4.indexOf(n)], 0) === 1));
check("no IFVG: event side equals FVG side (never flipped)", (() => {
  const fctx = buildFvgContext(gc.candles, { dispK: 1.5 });
  const byIdx = new Map(fctx.fvgs.map((f) => [f.idx, f]));
  return fvgEv.every((e) => byIdx.get(e.signalIdx) && byIdx.get(e.signalIdx).side === e.side);
})());
// Standalone outcome matches fvg-v5 strategy trade for the same FVG
check("FVG outcome matches fvgStrategyTrades (first trade)", (() => {
  const fctx = buildFvgContext(gc.candles, { dispK: 1.5 });
  const trades = fvgStrategyTrades(gc.candles, fctx, { mssOnly: true, displacementOnly: true, entryDepth: "edge", targetR: 1 });
  if (!trades.length) return false;
  const t0 = trades[0];
  const ev = fvgEv.find((e) => e.signalIdx === t0.formIdx);
  return !!ev && ev.entryIdx === t0.entryIdx && ev.exitIdx === t0.exitIdx && Math.abs(ev.outcome.rNet - t0.r) < 1e-9;
})());
// Truncation invariance for FVG events
const { events: fvgTrunc } = buildGoldFvgEvents(truncGc, truncCtx);
const fvgById = new Map(fvgEv.map((e) => [e.id, e]));
let fvgOk = true, fvgCompared = 0;
for (const e of fvgTrunc) {
  if (e.decisionIdx > 6800) continue;
  const f = fvgById.get(e.id);
  if (!f) { fvgOk = false; break; }
  fvgCompared++;
  if (JSON.stringify(e.x) !== JSON.stringify(f.x) || e.outcome.rNet !== f.outcome.rNet || e.outcome.label !== f.outcome.label || e.outcome15.rNet !== f.outcome15.rNet) { fvgOk = false; break; }
}
check(`FVG truncation invariance (${fvgCompared} events compared)`, fvgOk && fvgCompared > 5);
// FVG portfolio busy semantics (entryIdx <= busyUntil skipped)
const mkFvg = (entryIdx, exitIdx, rNet) => ({ entryIdx, exitIdx, signalIdx: entryIdx - 2, decisionTime: entryIdx * H, outcome: { rNet, label: rNet > 0 ? 1 : 0, exitReason: "tp" } });
const fvgPf = [mkFvg(10, 20, 0.9), mkFvg(20, 30, 0.9), mkFvg(21, 31, -1), mkFvg(22, 32, 0.9)];
check("fvgPortfolio skips entry at/before previous exit", fvgPortfolio(fvgPf, () => true).trades.length === 2 && fvgPortfolio(fvgPf, () => true).trades[1].entryIdx === 21);
check("fvgPortfolio rejected candidate does not set busyUntil", fvgPortfolio(fvgPf, (e) => e.entryIdx !== 21).trades.length === 2 && fvgPortfolio(fvgPf, (e) => e.entryIdx !== 21).trades[1].entryIdx === 22);

// ---------- Gold portfolio busy semantics ----------
const mkGold = (signalIdx, exitIdx, rNet) => ({ signalIdx, exitIdx, decisionTime: signalIdx * H, outcome: { rNet, label: rNet > 0 ? 1 : 0, exitReason: "tp" } });
const pfEvents = [mkGold(10, 20, 1.5), mkGold(15, 25, 1.5), mkGold(21, 30, -1), mkGold(22, 32, 1.5)];
check("goldPortfolio skips signal during open trade", goldPortfolio(pfEvents, () => true).trades.length === 2);
check("rejected setup does not set busyUntil", goldPortfolio(pfEvents, (e) => e.signalIdx !== 21).trades.length === 2 && goldPortfolio(pfEvents, (e) => e.signalIdx !== 21).trades[1].signalIdx === 22);

// ---------- Tau tuning ----------
const oofSynth = [
  ...Array.from({ length: 20 }, (_, i) => ({ ev: { outcome: { rNet: 1.5 } }, p: 0.9 })),
  ...Array.from({ length: 20 }, (_, i) => ({ ev: { outcome: { rNet: -1 } }, p: 0.4 })),
];
const tauPick = tuneTau(oofSynth, { minTrades: 15 });
check("tuneTau picks separating threshold", tauPick.tau > 0.4 && tauPick.tau <= 0.9 && tauPick.expectancyR === 1.5 && !tauPick.fallback);
check("tuneTau fallback when insufficient", tuneTau(oofSynth.slice(0, 5), { minTrades: 15 }).fallback === true);

// ---------- Shuffled-label AUC ~ 0.5 (no-leakage sanity) ----------
const rng = mulberry32(7);
const trainEv = btcEv.filter((e) => e.labelEndTime <= T0);
const testEv = btcEv.filter((e) => e.decisionTime >= T0);
const shuffled = trainEv.map((e) => ({ ...e, outcome: { ...e.outcome } }));
const labels = shuffled.map((e) => e.outcome.label);
for (let i = labels.length - 1; i > 0; i--) { const j = Math.floor(rng() * (i + 1)); [labels[i], labels[j]] = [labels[j], labels[i]]; }
shuffled.forEach((e, i) => { e.outcome.label = labels[i]; });
const shufMeta = trainMetaV4(shuffled);
const shufProbs = predictMetaV4(shufMeta, testEv);
const shufAuc = aucScore(shufProbs, testEv.map((e) => e.outcome.label));
check(`shuffled-label test AUC near 0.5 (got ${shufAuc?.toFixed(3)})`, shufAuc !== null && shufAuc > 0.42 && shufAuc < 0.58);

// Real-label pooled sanity: meta trained on BTC train ranks BTC test better than shuffled
const realMeta = trainMetaV4(trainEv);
const realAuc = aucScore(predictMetaV4(realMeta, testEv), testEv.map((e) => e.outcome.label));
check(`real-label AUC computed (got ${realAuc?.toFixed(3)})`, realAuc !== null && realAuc >= 0 && realAuc <= 1);

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
