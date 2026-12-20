// Trading pipeline v5: MORE TRAINING DATA for the gold MSS+displacement
// FVG meta-labeler. Same strategy geometry, same scored test protocol as
// v4.1 (GC 1h goldFVG candidates, global time folds 2025-07-01 ->
// 2026-12-20, labelEnd purge, tau on inner-OOF goldFVG subset, Platt on
// OOF). Variants differ ONLY in the training pool:
//   (i)   v4.1 pooled reproduction (V5 vectors; plus a V4-sliced exact
//         reproduction gate vs published 68.8%/32/PF1.75/+0.255R/AUC0.519)
//   (ii)  +longGold   pooled + long-gold FVG events (training only)
//   (iii) +15m        pooled + 15m FVG events (GC/PAXG/XAU 15m, training only)
//   (iv)  +PAXG       pooled + PAXG/XAUT 1h FVG events (training only)
//   (v)   ALL         pooled + long + 15m + PAXG
//   (+)   goldOnly+ALL-gold-data (secondary), goldOnly v4.1 (reference)
// Scored set is always exactly v4.1's GC 1h goldFVG test candidates.
// Milestones 80%/90%: win >= target AND >= 30 trades AND PF > 1,
// selection-clean @tau configs only. Paper trading only. Not financial
// advice. No orders, no keys, no profit promises.
import { readFileSync, writeFileSync, readdirSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  buildCryptoEvents, buildGoldSeriesContext, buildGoldEvents, buildGoldFvgEvents, tuneGoldParams,
  GOLD_COST_PER_SIDE,
} from "./engine/events-v4.mjs";
import { mulberry32 } from "./engine/model-v2.mjs";
import {
  FEATURE_NAMES_V5, V4_LEN, buildGoldFvgEventsV5, buildFvgEventsForSeries,
  build15mSeriesContext, htfBias15mFrom1h, aggregate15mTo1h, extendToV5,
  PAXG_COSTS, PAXG_COST_PER_SIDE, FVG15_TIME_STOP, FVG15_MAX_AGE, FVG15_MAX_GAP_MS,
  hashFile, cachedJson,
} from "./engine/events-v5.mjs";
import { GC_COSTS } from "./engine/fvg-v5.mjs";
import {
  makeGlobalTimeFolds, trainMetaV4, predictMetaV4, tuneTau, aucScore,
  fvgPortfolio, precisionCoverage, portfolioMetrics, candidateStats, wilsonCI,
} from "./engine/meta-v4.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const dataDir = join(here, "data");
const t0 = Date.now();
const log = (s) => console.log(`${s} (${((Date.now() - t0) / 1000).toFixed(0)}s)`);

const TEST_START0 = Date.UTC(2025, 6, 1);
const TEST_END = Date.UTC(2026, 11, 20);
const PUBLISHED_V41 = { winRate: 0.688, trades: 32, profitFactor: 1.75, expectancyR: 0.255, auc: 0.519 };

// ---------- data discovery (auto-detect; runs with pre-existing data too) ----------
const V4_FILES = new Set(["GC-1h.json", "BTC-USD-1h-3y.json", "ETH-USD-1h-3y.json", "BTC-USD-1h-real.json", "BTCUSDT-1h.json"]);
function loadJsonFile(f) { return JSON.parse(readFileSync(join(dataDir, f), "utf8")); }
function inferIntervalMs(candles) {
  if (!candles || candles.length < 2) return null;
  const diffs = [];
  for (let i = 1; i < Math.min(candles.length, 200); i++) diffs.push(candles[i].openTime - candles[i - 1].openTime);
  diffs.sort((a, b) => a - b);
  return diffs[Math.floor(diffs.length / 2)];
}
function classifySeries(file, json) {
  const symbol = String(json.symbol || file).toUpperCase();
  const label = String(json.label || "").toUpperCase();
  const ms = inferIntervalMs(json.candles);
  const tf = json.interval === "15m" || ms === 900000 ? "15m" : json.interval === "1h" || ms === 3600000 ? "1h" : null;
  let asset = null;
  if (symbol.includes("PAXG")) asset = "PAXG";
  else if (symbol.includes("XAUT")) asset = "XAUT";
  else if (symbol.includes("GC") || label.includes("COMEX")) asset = "GC";
  else if (symbol.includes("XAU")) asset = "XAU";
  return { file, symbol: json.symbol || file, label: json.label || "", interval: json.interval || (tf === "15m" ? "15m" : "1h"), tf, asset, candles: json.candles, candleCount: json.candles?.length || 0, firstCandle: json.candles?.[0] ? new Date(json.candles[0].openTime).toISOString() : null, lastCandle: json.candles?.length ? new Date(json.candles[json.candles.length - 1].openTime).toISOString() : null, source: json.source || "", hash: hashFile(join(dataDir, file)) };
}

const gcJson = loadJsonFile("GC-1h.json");
const GC = gcJson.candles;
const gcHash = hashFile(join(dataDir, "GC-1h.json"));
const gcFirstTime = GC[0].openTime;

const discovered = [];
for (const f of readdirSync(dataDir).filter((x) => x.endsWith(".json")).sort()) {
  if (V4_FILES.has(f)) continue;
  try {
    const s = classifySeries(f, loadJsonFile(f));
    if (s.asset && s.tf && s.candleCount > 100) discovered.push(s);
  } catch { /* ignore unreadable */ }
}
// Long-gold candidates: 1h GC/XAU series other than GC-1h.json (longest wins).
const longCandidates = discovered.filter((s) => s.tf === "1h" && (s.asset === "GC" || s.asset === "XAU")).sort((a, b) => b.candleCount - a.candleCount);
const longSeries = longCandidates[0] || null;
// Tokenized-gold 1h: one file per asset (longest history wins; others unused duplicates).
const paxg1h = discovered.filter((s) => s.tf === "1h" && s.asset === "PAXG").sort((a, b) => b.candleCount - a.candleCount)[0] || null;
const xaut1h = discovered.filter((s) => s.tf === "1h" && s.asset === "XAUT").sort((a, b) => b.candleCount - a.candleCount)[0] || null;
// 15m series: one per asset (longest wins).
const m15ByAsset = {};
for (const s of discovered.filter((x) => x.tf === "15m").sort((a, b) => b.candleCount - a.candleCount)) {
  if (!m15ByAsset[s.asset]) m15ByAsset[s.asset] = s;
}
const m15Series = Object.values(m15ByAsset);

const dataInventory = [
  { file: "GC-1h.json", role: "scored gold (v4.1)", present: true, symbol: gcJson.symbol, interval: "1h", candles: GC.length, first: gcJson.firstCandle, last: gcJson.lastCandle, hash: gcHash },
  { file: "BTC-USD-1h-3y.json", role: "crypto training (v4)", present: existsSync(join(dataDir, "BTC-USD-1h-3y.json")) },
  { file: "ETH-USD-1h-3y.json", role: "crypto training (v4)", present: existsSync(join(dataDir, "ETH-USD-1h-3y.json")) },
  { file: "XAUUSD-1h-long.json", role: "long gold (training only)", present: !!longSeries, foundAs: longSeries?.file || null, symbol: longSeries?.symbol || null, candles: longSeries?.candleCount || 0, first: longSeries?.firstCandle || null, last: longSeries?.lastCandle || null, instrument: longSeries ? (longSeries.asset === "GC" ? "GC (COMEX futures, extended)" : "XAU (non-GC gold instrument)") : null },
  { file: "PAXG 1h", role: "tokenized gold (training only)", present: !!paxg1h, foundAs: paxg1h?.file || null, symbol: paxg1h?.symbol || null, candles: paxg1h?.candleCount || 0, first: paxg1h?.firstCandle || null, last: paxg1h?.lastCandle || null },
  { file: "XAUT 1h", role: "tokenized gold (training only)", present: !!xaut1h, foundAs: xaut1h?.file || null, symbol: xaut1h?.symbol || null, candles: xaut1h?.candleCount || 0, first: xaut1h?.firstCandle || null, last: xaut1h?.lastCandle || null },
  ...["GC", "PAXG", "XAU", "XAUT"].map((a) => ({ file: `${a} 15m`, role: "15m FVG (training only)", present: !!m15ByAsset[a], foundAs: m15ByAsset[a]?.file || null, symbol: m15ByAsset[a]?.symbol || null, candles: m15ByAsset[a]?.candleCount || 0, first: m15ByAsset[a]?.firstCandle || null, last: m15ByAsset[a]?.lastCandle || null })),
];
log(`Data: long=${longSeries ? longSeries.file : "MISSING"} paxg1h=${paxg1h ? paxg1h.file : "MISSING"} xaut1h=${xaut1h ? xaut1h.file : "MISSING"} 15m=[${m15Series.map((s) => s.file).join(", ") || "none"}]`);

// ---------- event builds (cached by file hash) ----------
function buildCryptoCached(asset, file) {
  const h = hashFile(join(dataDir, file));
  const { events, stats } = cachedJson(`crypto-${asset}-${h}`, () => {
    const r = buildCryptoEvents(asset, loadJsonFile(file).candles);
    return { events: r.events, stats: r.stats };
  });
  return { events: events.map((e) => extendToV5(e, { family: "crypto", seriesTag: `${asset}-1h-3y` })), stats };
}
const cryptoBtc = buildCryptoCached("BTC", "BTC-USD-1h-3y.json");
const cryptoEth = buildCryptoCached("ETH", "ETH-USD-1h-3y.json");
const cryptoEvents = [...cryptoBtc.events, ...cryptoEth.events];
log(`Crypto events: ${cryptoEvents.length}`);

const gcCtx4 = buildGoldSeriesContext(GC);
const gcTestCandles = GC.filter((c) => c.openTime >= TEST_START0 && c.openTime < TEST_END).length;

const goldFvgBuild = cachedJson(`fvg-GC-1h-${gcHash}-v5r3`, () => buildGoldFvgEventsV5(GC, gcCtx4));
const goldFvgEventsAll = goldFvgBuild.events;
log(`Gold FVG (scored family) events: ${goldFvgEventsAll.length} filled of ${goldFvgBuild.accounting.mssDispFvgs}`);

// Long-gold training additions.
let longEventsAll = [], longAdditions = [], longAccounting = null;
if (longSeries) {
  const isGC = longSeries.asset === "GC";
  const build = cachedJson(`fvg-long-${longSeries.hash}-v5r3`, () => {
    const ctx = buildGoldSeriesContext(longSeries.candles);
    return buildFvgEventsForSeries(longSeries.candles, ctx, {
      asset: isGC ? "GC" : "XAU", tf: "1h", source: isGC ? "goldFVG" : "xauFVG",
      costs: GC_COSTS, costPerSideTotal: GOLD_COST_PER_SIDE,
      family: "long", seriesTag: longSeries.file, trainingOnly: true, scoredFamily: false,
    });
  });
  longEventsAll = build.events; longAccounting = build.accounting;
  // GC-extended long file: only pre-GC-1h history is a genuine addition
  // (overlap events duplicate v4.1's; test-window GC events ARE the scored
  // set and must not be double-counted). Non-GC instrument: all events are
  // training-only additions (purge governs fold admissibility).
  longAdditions = isGC ? longEventsAll.filter((e) => e.decisionTime < gcFirstTime) : longEventsAll;
  log(`Long gold (${longSeries.file}, ${isGC ? "GC" : "XAU"}): ${longEventsAll.length} events built, ${longAdditions.length} training additions`);
}

// PAXG / XAUT 1h training additions (tokenized-gold venue costs).
function buildToken1h(series, asset, source) {
  if (!series) return { events: [], accounting: null };
  const build = cachedJson(`fvg-${asset}-1h-${series.hash}-v5r3`, () => {
    const ctx = buildGoldSeriesContext(series.candles);
    return buildFvgEventsForSeries(series.candles, ctx, {
      asset, tf: "1h", source, costs: PAXG_COSTS, costPerSideTotal: PAXG_COST_PER_SIDE,
      family: "paxg", seriesTag: series.file, trainingOnly: true, scoredFamily: false,
    });
  });
  log(`${asset} 1h (${series.file}): ${build.events.length} events (label win rate ${build.events.length ? (build.events.filter((e) => e.outcome.label === 1).length / build.events.length * 100).toFixed(1) : "—"}%)`);
  return build;
}
const paxgBuild = buildToken1h(paxg1h, "PAXG", "paxgFVG");
const xautBuild = buildToken1h(xaut1h, "XAUT", "xauFVG");
const paxgAdditions = [...paxgBuild.events, ...xautBuild.events];

// Sensitivity (vi): token-gold training events labelled at GC costs
// (0.04%/side) to match the scored label meaning. Same candidates/geometry;
// outcomes and costRapprox recomputed at GC costs. Arena evaluation of
// PAXG candidates always uses own-cost outcomes (real trading costs).
function buildToken1hGcCosts(series, asset, source) {
  if (!series) return { events: [], accounting: null };
  return cachedJson(`fvg-${asset}-1h-gccost-${series.hash}-v5r3`, () => {
    const ctx = buildGoldSeriesContext(series.candles);
    return buildFvgEventsForSeries(series.candles, ctx, {
      asset, tf: "1h", source, costs: GC_COSTS, costPerSideTotal: GOLD_COST_PER_SIDE,
      family: "paxg", seriesTag: series.file, trainingOnly: true, scoredFamily: false,
    });
  });
}
const paxgGcBuild = buildToken1hGcCosts(paxg1h, "PAXG", "paxgFVG");
const xautGcBuild = buildToken1hGcCosts(xaut1h, "XAUT", "xauFVG");
const paxgGcAdditions = [...paxgGcBuild.events, ...xautGcBuild.events];
function labelFlips(ownEvents, gcEvents) {
  const gcById = new Map(gcEvents.map((e) => [e.id, e]));
  let flips1R = 0, flips2R = 0, compared = 0;
  for (const e of ownEvents) {
    const g = gcById.get(e.id);
    if (!g) continue;
    compared++;
    if (g.outcome.label !== e.outcome.label) flips1R++;
    if (g.outcome2R.label !== e.outcome2R.label) flips2R++;
  }
  return { compared, flips1R, flips2R };
}
const paxgLabelFlips = labelFlips(paxgBuild.events, paxgGcBuild.events);
const xautLabelFlips = labelFlips(xautBuild.events, xautGcBuild.events);
const tokenBaseStats = {
  paxgOwnCosts: paxgBuild.events.length ? candidateStats(paxgBuild.events) : null,
  paxgGcCosts: paxgGcBuild.events.length ? candidateStats(paxgGcBuild.events) : null,
  paxgOwnCosts2R: paxgBuild.events.length ? candidateStats(paxgBuild.events.map((e) => ({ ...e, outcome: e.outcome2R }))) : null,
  paxgGcCosts2R: paxgGcBuild.events.length ? candidateStats(paxgGcBuild.events.map((e) => ({ ...e, outcome: e.outcome2R }))) : null,
};
log(`PAXG label flips own->GC costs: 1R ${paxgLabelFlips.flips1R}/${paxgLabelFlips.compared}, 2R ${paxgLabelFlips.flips2R}/${paxgLabelFlips.compared}`);

// 15m training additions.
function companion1hFor(series15) {
  if (series15.asset === "GC") return { candles: GC, tag: "GC-1h.json" };
  if (series15.asset === "PAXG" && paxg1h) return { candles: paxg1h.candles, tag: paxg1h.file };
  if (series15.asset === "XAUT" && xaut1h) return { candles: xaut1h.candles, tag: xaut1h.file };
  if (series15.asset === "XAU" && longSeries && longSeries.asset === "XAU") return { candles: longSeries.candles, tag: longSeries.file };
  return { candles: aggregate15mTo1h(series15.candles), tag: "aggregated from 15m" };
}
const m15Builds = {};
const m15Additions = [];
for (const s of m15Series) {
  const comp = companion1hFor(s);
  const isToken = s.asset === "PAXG" || s.asset === "XAUT";
  const source = s.asset === "PAXG" ? "paxgFVG" : s.asset === "XAUT" ? "xauFVG" : s.asset === "XAU" ? "xauFVG" : "goldFVG15m";
  const build = cachedJson(`fvg-${s.asset}-15m-${s.hash}-v5r3`, () => {
    const ctx = build15mSeriesContext(s.candles, comp.candles);
    const bias = htfBias15mFrom1h(s.candles, comp.candles);
    return buildFvgEventsForSeries(s.candles, ctx, {
      asset: s.asset, tf: "15m", source,
      costs: isToken ? PAXG_COSTS : GC_COSTS, costPerSideTotal: isToken ? PAXG_COST_PER_SIDE : GOLD_COST_PER_SIDE,
      timeStop: FVG15_TIME_STOP, maxAge: FVG15_MAX_AGE, barMs: 900000, maxGapMs: FVG15_MAX_GAP_MS,
      family: "m15", seriesTag: s.file, trainingOnly: true, scoredFamily: false, htfBiasOverride: bias,
    });
  });
  m15Builds[s.file] = { accounting: build.accounting, events: build.events.length, companion1h: comp.tag };
  m15Additions.push(...build.events);
  log(`15m ${s.file} (${s.asset}, 1h companion ${comp.tag}): ${build.events.length} events`);
}
const m15GoldAdditions = m15Additions.filter((e) => e.asset === "GC" || e.asset === "XAU");
// 15m cost-drag diagnostics: at 15m ATR scale, token-venue costs (0.15%/side)
// can exceed the 1R target itself; quantify label rates + mean TP drag.
const m15Stats = {};
for (const s of m15Series) {
  const evs = m15Additions.filter((e) => e.seriesTag === s.file);
  if (!evs.length) continue;
  const tp1 = evs.filter((e) => e.outcome.exitReason === "tp");
  m15Stats[s.file] = {
    events: evs.length,
    labelWinRate1R: evs.filter((e) => e.outcome.label === 1).length / evs.length,
    labelWinRate2R: evs.filter((e) => e.outcome2R.label === 1).length / evs.length,
    expectancy1R: evs.reduce((x, e) => x + e.outcome.rNet, 0) / evs.length,
    expectancy2R: evs.reduce((x, e) => x + e.outcome2R.rNet, 0) / evs.length,
    meanTpDrag1R: tp1.length ? tp1.reduce((x, e) => x + (1 - e.outcome.rNet), 0) / tp1.length : null,
    tpLabelLossShare: tp1.length ? tp1.filter((e) => e.outcome.label === 0).length / tp1.length : null,
  };
  log(`15m stats ${s.file}: n=${evs.length} win1R=${(m15Stats[s.file].labelWinRate1R * 100).toFixed(1)}% win2R=${(m15Stats[s.file].labelWinRate2R * 100).toFixed(1)}% exp1R=${m15Stats[s.file].expectancy1R.toFixed(3)}R meanTpDrag=${m15Stats[s.file].meanTpDrag1R?.toFixed(2)}R`);
}

const ADDITIONS = { long: longAdditions, m15: m15Additions, paxg: paxgAdditions, m15gold: m15GoldAdditions, paxgGc: paxgGcAdditions };
const additionAvailable = { long: !!longSeries, m15: m15Series.length > 0, paxg: paxgAdditions.length > 0 || !!paxg1h || !!xaut1h, paxgGc: !!paxg1h || !!xaut1h };

// ---------- variants ----------
const VARIANTS = [
  { name: "reproV4", label: "v4.1 reproduction (V4-sliced vectors, exact gate)", additions: [], sliceV4: true, gate: true },
  { name: "v41", label: "(i) v4.1 pooled (V5 vectors)", additions: [] },
  { name: "plusLong", label: "(ii) +longGold", additions: ["long"] },
  { name: "plus15m", label: "(iii) +15m", additions: ["m15"] },
  { name: "plusPAXG", label: "(iv) +PAXG", additions: ["paxg"] },
  { name: "ALL", label: "(v) ALL (long + 15m + PAXG) — PRIMARY (predeclared)", additions: ["long", "m15", "paxg"], primary: true },
  { name: "ALLgcPaxg", label: "(vi) ALL, PAXG labels at GC costs (sensitivity)", additions: ["long", "m15", "paxgGc"] },
  { name: "goldOnlyALL", label: "goldOnly + ALL gold data (secondary)", additions: ["long", "m15gold", "paxg"], goldOnly: true },
  { name: "goldOnlyV41", label: "goldOnly v4.1 (reference)", additions: [], goldOnly: true },
];
for (const v of VARIANTS) {
  v.available = v.additions.every((a) => additionAvailable[a] || (v.name === "ALL" || v.name === "goldOnlyALL" || v.name === "ALLgcPaxg"));
  if ((v.name === "ALL" || v.name === "goldOnlyALL" || v.name === "ALLgcPaxg")) v.available = true;
  v.missingAdditions = v.additions.filter((a) => !additionAvailable[a]);
  if (v.name === "plusLong" && !longSeries) v.available = false;
  if (v.name === "plus15m" && !m15Series.length) v.available = false;
  if (v.name === "plusPAXG" && !paxg1h && !xaut1h) v.available = false;
}
const PRIMARY_VARIANT = "ALL"; // predeclared: (v) ALL combined, 2R-trained pooled meta @tau

const foldBounds = makeGlobalTimeFolds([], { testStart0: TEST_START0, testEnd: TEST_END, folds: 5 })
  .map((f) => ({ fold: f.fold, testStart: f.testStart, testEnd: f.testEnd }));

function tuneCached(strategy, testStart) {
  return cachedJson(`tune-${strategy}-${testStart}-${gcHash}`, () => {
    const r = tuneGoldParams(GC, testStart, strategy);
    return { p: r.p, valTrades: r.val.trades };
  });
}
function goldEventsCached(pA, pC) {
  const key = `goldAC-${gcHash}-${pA.dispK}-${pA.fvgMinAtr}-${pA.fractalN}-${pC.dispK}-${pC.fvgMinAtr}-${pC.fractalN}`;
  const r = cachedJson(key, () => buildGoldEvents(GC, gcCtx4, { A: { p: pA }, C: { p: pC } }));
  return { events: r.events.map((e) => extendToV5(e, { family: e.source === "goldA" ? "goldA" : "goldC", seriesTag: "GC-1h" })), accounting: r.accounting };
}

const sliceEvents = (evs, slice) => (slice ? evs.map((e) => ({ ...e, x: e.x.slice(0, V4_LEN) })) : evs);
const FAMILIES = ["crypto", "goldA", "goldC", "goldFVG", "long", "m15", "paxg"];
const countByFamily = (evs) => Object.fromEntries(FAMILIES.map((f) => [f, evs.filter((e) => e.family === f).length]));

const scoredByVariant = {}; // name -> [{ev, p, fold, tauFvg}] (1R-trained)
const scoredByVariant2R = {}; // name -> [{ev, p, fold, tauFvg}] (2R-trained, headline)
const variantFolds = {}; // name -> per-fold reports
const allMetas = {}; // ALL fold metas (1R) for transfer check
const allMetas2R = {}; // ALL fold metas (2R) for transfer check
const metasByVariant = {}; // variant -> fold -> {meta, tauFvg} (1R-trained; arena/paired scoring)
const metasByVariant2R = {}; // variant -> fold -> {meta, tauFvg} (2R-trained)
// 2R training view: FVG-family events carry 2R labels/outcomes; crypto and
// gold A/C keep their native-geometry labels (pools identical, as v4 mixed
// 1R FVG labels with 1.5R crypto and 2R gold labels).
const swap2R = (evs) => evs.map((e) => (e.outcome2R ? { ...e, outcome: e.outcome2R } : e));
const scoredEventsAll = [];
const foldGoldParams = [];

for (const fb of foldBounds) {
  const pA = tuneCached("A", fb.testStart);
  const pC = tuneCached("C", fb.testStart);
  foldGoldParams.push({ fold: fb.fold, paramsA: pA.p, paramsC: pC.p });
  const { events: goldAC } = goldEventsCached(pA.p, pC.p);
  const basePool = [...goldAC, ...goldFvgEventsAll, ...cryptoEvents];
  const baseFold = makeGlobalTimeFolds(basePool, { testStart0: TEST_START0, testEnd: TEST_END, folds: 5 })[fb.fold];
  const scoredTest = baseFold.testEvents.filter((e) => e.scoredFamily).map((e) => ({ ...e, fold: fb.fold }));
  scoredEventsAll.push(...scoredTest);

  for (const v of VARIANTS) {
    if (!v.available) continue;
    const adds = v.additions.flatMap((a) => ADDITIONS[a]);
    const pool = v.goldOnly ? [...goldAC, ...goldFvgEventsAll, ...adds] : [...basePool, ...adds];
    const fold = makeGlobalTimeFolds(pool, { testStart0: TEST_START0, testEnd: TEST_END, folds: 5 })[fb.fold];
    const train = fold.trainEvents;
    // Leakage guard (asserted, every family/variant/fold): no training
    // event may have a label window ending after the fold test start.
    for (const e of train) {
      if (!(e.labelEndTime <= fb.testStart && e.decisionTime < fb.testStart)) {
        throw new Error(`PURGE VIOLATION variant=${v.name} fold=${fb.fold} event=${e.id} labelEnd=${e.labelEndTime} testStart=${fb.testStart}`);
      }
    }
    const meta = trainMetaV4(sliceEvents(train, v.sliceV4));
    const tauFvg = tuneTau(meta.oof.filter((o) => o.ev.source === "goldFVG"), { minTrades: 8 });
    const probs = predictMetaV4(meta, sliceEvents(scoredTest, v.sliceV4));
    if (!scoredByVariant[v.name]) { scoredByVariant[v.name] = []; scoredByVariant2R[v.name] = []; variantFolds[v.name] = []; }
    scoredTest.forEach((ev, i) => scoredByVariant[v.name].push({ ev, p: probs[i], fold: fb.fold, tauFvg: tauFvg.tau }));
    if (v.name === "ALL") allMetas[fb.fold] = { meta, tauFvg };
    // Headline 2R training: same pool, FVG-family labels at 2R; tau tuned
    // on the inner-OOF goldFVG subset using 2R outcomes (minTrades 8).
    const meta2R = trainMetaV4(sliceEvents(swap2R(train), v.sliceV4));
    const tauFvg2R = tuneTau(meta2R.oof.filter((o) => o.ev.source === "goldFVG"), { minTrades: 8 });
    const probs2R = predictMetaV4(meta2R, sliceEvents(scoredTest, v.sliceV4));
    scoredTest.forEach((ev, i) => scoredByVariant2R[v.name].push({ ev, p: probs2R[i], fold: fb.fold, tauFvg: tauFvg2R.tau }));
    if (v.name === "ALL") allMetas2R[fb.fold] = { meta: meta2R, tauFvg: tauFvg2R };
    if (!metasByVariant[v.name]) { metasByVariant[v.name] = {}; metasByVariant2R[v.name] = {}; }
    metasByVariant[v.name][fb.fold] = { meta, tauFvg };
    metasByVariant2R[v.name][fb.fold] = { meta: meta2R, tauFvg: tauFvg2R };
    variantFolds[v.name].push({
      fold: fb.fold, testStart: new Date(fb.testStart).toISOString(), testEnd: new Date(fb.testEnd).toISOString(),
      trainEvents: meta.trainCount, trainByFamily: countByFamily(train),
      maxTrainLabelEnd: train.length ? Math.max(...train.map((e) => e.labelEndTime)) : null,
      oofAuc: meta.oofAuc, oofGoldFvgN: meta.oof.filter((o) => o.ev.source === "goldFVG").length,
      tauFvg, scoredTest: scoredTest.length,
      foldAuc: aucScore(probs, scoredTest.map((e) => e.outcome.label)),
      oofAuc2R: meta2R.oofAuc, tauFvg2R,
      foldAuc2R: aucScore(probs2R, scoredTest.map((e) => e.outcome2R.label)),
    });
  }
  log(`Fold ${fb.fold} done: scored=${scoredTest.length}`);
}

const scoredIds = scoredEventsAll.map((e) => e.id);
log(`Scored candidates: ${scoredEventsAll.length} (unique ids ${new Set(scoredIds).size})`);

// Candidate-ID equality vs v4.1 (asserted): regenerate with the v4 builder.
{
  const v4Ids = buildGoldFvgEvents(GC, gcCtx4).events
    .filter((e) => e.decisionTime >= TEST_START0 && e.decisionTime < TEST_END)
    .map((e) => e.id).sort();
  const v5Ids = [...scoredIds].sort();
  const equal = v4Ids.length === v5Ids.length && v4Ids.every((id, i) => id === v5Ids[i]);
  if (!equal) throw new Error(`SCORED ID MISMATCH vs v4.1: v4=${v4Ids.length} v5=${v5Ids.length}`);
  log(`Scored candidate IDs == v4.1's ${v4Ids.length}: PASS`);
}

// Scored-set win inventory (used by power/oracle arithmetic below).
const N = scoredEventsAll.length;
const W = scoredEventsAll.filter((e) => e.outcome.rNet > 0).length;
const W2R = scoredEventsAll.filter((e) => e.outcome2R.rNet > 0).length;

// ---------- shared helpers (defined before use) ----------
const fvgMetrics = (events, takeFn, outcomeKey = null) => {
  const evs = outcomeKey ? events.map((e) => ({ ...e, outcome: e[outcomeKey], exitIdx: e[outcomeKey].exitIdx })) : events;
  return portfolioMetrics(fvgPortfolio(evs, takeFn), { evaluatedCandles: gcTestCandles, candidates: events.length });
};
const milestoneOf = (configs, target) => {
  const hit = configs.filter((c) => c.winRate >= target && c.trades >= 30 && c.profitFactor > 1);
  const eligible = configs.filter((c) => c.trades >= 30 && c.profitFactor > 1).sort((a, b) => b.winRate - a.winRate);
  return { target, hit: hit.map((h) => h.name), closest: eligible[0] || null };
};
const frontierOf = (configs) => ({
  maxPrecisionPFge1: configs.filter((c) => c.trades >= 30 && c.profitFactor >= 1).sort((a, b) => b.winRate - a.winRate)[0] || null,
  maxPFwinGe80: configs.filter((c) => c.trades >= 30 && c.winRate >= 0.8).sort((a, b) => b.profitFactor - a.profitFactor)[0] || null,
  maxExpectancy: configs.filter((c) => c.trades >= 30).sort((a, b) => b.expectancyR - a.expectancyR)[0] || null,
});
function normCdf(x) { // Phi(x) via Abramowitz-Stegun erf approximation (7.1.26)
  const z = Math.abs(x) / Math.SQRT2;
  const tt = 1 / (1 + 0.3275911 * z);
  const erf = 1 - (((((1.061405429 * tt - 1.453152027) * tt) + 1.421413741) * tt - 0.284496736) * tt + 0.254829592) * tt * Math.exp(-z * z);
  return x >= 0 ? 0.5 * (1 + erf) : 0.5 * (1 - erf);
}

// ---------- multi-seed headline (primary variant, 2R) ----------
const SEEDS = [42, 7, 123, 2024, 555];
const primarySeedRuns = [];
for (const seed of SEEDS) {
  const sc = [];
  for (const fb of foldBounds) {
    const pA = tuneCached("A", fb.testStart), pC = tuneCached("C", fb.testStart);
    const { events: goldAC } = goldEventsCached(pA.p, pC.p);
    const pool = [...goldAC, ...goldFvgEventsAll, ...cryptoEvents, ...longAdditions, ...m15Additions, ...paxgAdditions];
    const train = makeGlobalTimeFolds(pool, { testStart0: TEST_START0, testEnd: TEST_END, folds: 5 })[fb.fold].trainEvents;
    const meta = trainMetaV4(swap2R(train), { seed });
    const tau = tuneTau(meta.oof.filter((o) => o.ev.source === "goldFVG"), { minTrades: 8 });
    const test = scoredEventsAll.filter((e) => e.fold === fb.fold);
    const probs = predictMetaV4(meta, test);
    test.forEach((ev, i) => sc.push({ ev, p: probs[i], fold: fb.fold, tauFvg: tau.tau }));
  }
  const pMap = new Map(sc.map((s) => [s.ev.id + "@" + s.fold, s]));
  const atTau = fvgMetrics(scoredEventsAll, (ev) => { const s = pMap.get(ev.id + "@" + ev.fold); return !!s && s.p !== null && s.p >= s.tauFvg; }, "outcome2R");
  primarySeedRuns.push({ seed, auc2R: aucScore(sc.map((s) => s.p), sc.map((s) => s.ev.outcome2R.label)), atTau, scored: sc });
  log(`Primary seed ${seed}: AUC2R=${primarySeedRuns[primarySeedRuns.length - 1].auc2R?.toFixed(3)} @tau WR=${(atTau.winRate * 100).toFixed(1)}% tr=${atTau.trades} PF=${atTau.profitFactor.toFixed(2)} exp=${atTau.expectancyR.toFixed(3)}R`);
}
const meanSd = (xs) => { const m = xs.reduce((s, x) => s + x, 0) / xs.length; return { mean: m, sd: Math.sqrt(xs.reduce((s, x) => s + (x - m) ** 2, 0) / Math.max(1, xs.length - 1)) }; };
const primaryMultiSeed = {
  seeds: SEEDS,
  auc2R: meanSd(primarySeedRuns.map((r) => r.auc2R)),
  winRate: meanSd(primarySeedRuns.map((r) => r.atTau.winRate)),
  trades: meanSd(primarySeedRuns.map((r) => r.atTau.trades)),
  profitFactor: meanSd(primarySeedRuns.map((r) => r.atTau.profitFactor)),
  expectancyR: meanSd(primarySeedRuns.map((r) => r.atTau.expectancyR)),
  perSeed: primarySeedRuns.map(({ seed, auc2R, atTau }) => ({ seed, auc2R, atTau })),
};

// ---------- extended milestone arena: GC + PAXG (+XAUT) test candidates ----------
// PAXG/XAUT test-window candidates are scored ONLY here (transfer scoring),
// by each variant's fold model; purge guarantees they never trained their
// own fold. GC+PAXG are correlated (same underlying): pooled arena CIs use
// fold-block cluster bootstrap; never read pooled n as independent.
const tokenTestCandidates = paxgAdditions.filter((e) => e.decisionTime >= TEST_START0 && e.decisionTime < TEST_END);
function timeBusyPortfolio(events, takeFn, outcomeKey = "outcome2R") {
  const evs = events.map((e) => ({ ...e, outcome: e[outcomeKey], exitIdx: e[outcomeKey].exitIdx, exitTime: e[outcomeKey].exitTime }));
  const sorted = [...evs].sort((a, b) => a.entryTime - b.entryTime || a.decisionTime - b.decisionTime);
  const trades = [];
  let busyUntilTime = -Infinity;
  for (const ev of sorted) {
    if (ev.entryTime <= busyUntilTime) continue;
    if (!takeFn(ev)) continue;
    trades.push(ev);
    busyUntilTime = ev.exitTime;
  }
  let equity = 1, peak = 1, maxDD = 0;
  for (const tr of trades) { equity *= 1 + 0.01 * tr.outcome.rNet; peak = Math.max(peak, equity); if (peak > 0) maxDD = Math.max(maxDD, (peak - equity) / peak); }
  return { trades, finalEquity: equity, maxDrawdown: maxDD };
}
function arenaScoreVariant(variantName, metasByFold, outcomeKey) {
  const gcScored = (outcomeKey === "outcome2R" ? scoredByVariant2R : scoredByVariant)[variantName];
  const tokenScored = [];
  for (const fb of foldBounds) {
    const evs = tokenTestCandidates.filter((e) => e.decisionTime >= fb.testStart && e.decisionTime < fb.testEnd).map((e) => ({ ...e, fold: fb.fold }));
    const m = metasByFold[fb.fold];
    if (!m || !evs.length) continue;
    const probs = predictMetaV4(m.meta, evs);
    evs.forEach((ev, i) => tokenScored.push({ ev, p: probs[i], fold: fb.fold, tauFvg: m.tauFvg.tau }));
  }
  const labelOf = (s) => s.ev[outcomeKey].label;
  const aucGc = aucScore(gcScored.map((s) => s.p), gcScored.map(labelOf));
  const aucToken = tokenScored.length ? aucScore(tokenScored.map((s) => s.p), tokenScored.map(labelOf)) : null;
  const pooled = [...gcScored, ...tokenScored];
  const aucPooled = aucScore(pooled.map((s) => s.p), pooled.map(labelOf));
  const takeOf = (sc) => { const mp = new Map(sc.map((s) => [s.ev.id + "@" + s.fold, s])); return (ev) => { const s = mp.get(ev.id + "@" + ev.fold); return !!s && s.p !== null && s.p >= s.tauFvg; }; };
  const gcEvents = gcScored.map((s) => s.ev);
  const tokenEvents = tokenScored.map((s) => s.ev);
  const gcAtTau = fvgMetrics(gcEvents, takeOf(gcScored), outcomeKey);
  const tokenAtTau = tokenEvents.length ? portfolioMetrics(timeBusyPortfolio(tokenEvents, takeOf(tokenScored), outcomeKey), { candidates: tokenEvents.length }) : null;
  const tokenUnfiltered = tokenEvents.length ? portfolioMetrics(timeBusyPortfolio(tokenEvents, () => true, outcomeKey), { candidates: tokenEvents.length }) : null;
  const pooledAtTau = portfolioMetrics(timeBusyPortfolio(pooled.map((s) => s.ev), takeOf(pooled), outcomeKey), { candidates: pooled.length });
  const pooledUnfiltered = portfolioMetrics(timeBusyPortfolio(pooled.map((s) => s.ev), () => true, outcomeKey), { candidates: pooled.length });
  return { gcScored, tokenScored, pooled, aucGc, aucToken, aucPooled, gcAtTau, tokenAtTau, tokenUnfiltered, pooledAtTau, pooledUnfiltered, tokenCandidates: tokenEvents.length };
}
const arena2R = {};
for (const v of VARIANTS) {
  if (!v.available || v.name === "reproV4") continue;
  arena2R[v.name] = arenaScoreVariant(v.name, metasByVariant2R[v.name], "outcome2R");
  log(`Arena2R ${v.name}: tokenCands=${arena2R[v.name].tokenCandidates} AUC gc=${arena2R[v.name].aucGc?.toFixed(3)} token=${arena2R[v.name].aucToken?.toFixed(3)} pooled=${arena2R[v.name].aucPooled?.toFixed(3)} | pooled@tau WR=${(arena2R[v.name].pooledAtTau.winRate * 100).toFixed(1)}% tr=${arena2R[v.name].pooledAtTau.trades} PF=${arena2R[v.name].pooledAtTau.profitFactor.toFixed(2)} exp=${arena2R[v.name].pooledAtTau.expectancyR.toFixed(3)}R`);
}
const arena1Rprimary = arenaScoreVariant(PRIMARY_VARIANT, metasByVariant[PRIMARY_VARIANT], "outcome");
// Arena oracle bounds (candidate-level; busy rule can only reduce taken wins).
const arenaWins2R = [...scoredEventsAll, ...tokenTestCandidates].filter((e) => e.outcome2R.rNet > 0).length;
const arenaN = scoredEventsAll.length + tokenTestCandidates.length;
const arenaOracle = {
  candidates: arenaN, gcCandidates: scoredEventsAll.length, tokenCandidates: tokenTestCandidates.length,
  wins2R: arenaWins2R, tokenWins2R: tokenTestCandidates.filter((e) => e.outcome2R.rNet > 0).length,
  maxWinRateAt30: Math.min(1, arenaWins2R / 30), winsNeededFor80At30: 24,
  basePrecision2R: arenaN ? arenaWins2R / arenaN : 0,
};
// Fold-block cluster bootstrap for the primary variant's pooled arena (2R).
function clusterBootstrapArena(arena, { B = 1000, seed = 99 } = {}) {
  const rng = mulberry32(seed);
  const blocks = foldBounds.map((fb) => arena.pooled.filter((s) => s.fold === fb.fold));
  const stats = { auc: [], selWinRate: [], selPF: [], portWinRate: [], portPF: [] };
  for (let b = 0; b < B; b++) {
    const sample = [];
    for (let k = 0; k < blocks.length; k++) sample.push(...blocks[Math.floor(rng() * blocks.length)]);
    const auc = aucScore(sample.map((s) => s.p), sample.map((s) => s.ev.outcome2R.label));
    if (auc !== null) stats.auc.push(auc);
    const sel = sample.filter((s) => s.p !== null && s.p >= s.tauFvg);
    if (sel.length) {
      stats.selWinRate.push(sel.filter((s) => s.ev.outcome2R.rNet > 0).length / sel.length);
      const gw = sel.filter((s) => s.ev.outcome2R.rNet > 0).reduce((s2, s) => s2 + s.ev.outcome2R.rNet, 0);
      const gl = -sel.filter((s) => s.ev.outcome2R.rNet <= 0).reduce((s2, s) => s2 + s.ev.outcome2R.rNet, 0);
      stats.selPF.push(gl > 0 ? gw / gl : Infinity);
    }
    const seen = new Set(); const uniq = [];
    for (const s of sample) { const k = s.ev.id + "@" + s.fold; if (!seen.has(k)) { seen.add(k); uniq.push(s); } }
    const mp = new Map(uniq.map((s) => [s.ev.id + "@" + s.fold, s]));
    const pm = portfolioMetrics(timeBusyPortfolio(uniq.map((s) => s.ev), (ev) => { const s = mp.get(ev.id + "@" + ev.fold); return !!s && s.p !== null && s.p >= s.tauFvg; }, "outcome2R"), { candidates: uniq.length });
    if (pm.trades) { stats.portWinRate.push(pm.winRate); stats.portPF.push(pm.profitFactor); }
  }
  const ci = (xs) => { const s = [...xs].sort((a, b) => a - b); return s.length ? [s[Math.floor(0.025 * s.length)], s[Math.min(s.length - 1, Math.floor(0.975 * s.length))]] : [null, null]; };
  return { B, blocks: blocks.length, aucCI: ci(stats.auc), selWinRateCI: ci(stats.selWinRate), selPFCI: ci(stats.selPF), portWinRateCI: ci(stats.portWinRate), portPFCI: ci(stats.portPF) };
}
const arenaBootstrap = arena2R[PRIMARY_VARIANT] ? clusterBootstrapArena(arena2R[PRIMARY_VARIANT]) : null;
// Arena milestones (2R, pooled arena @tau configs; GC-only labelled infeasible).
const arenaConfigs2R = VARIANTS.filter((v) => v.available && v.name !== "reproV4").map((v) => ({ name: `${v.label} arena @tau (2R)`, variant: v.name, ...arena2R[v.name].pooledAtTau }));
const arenaM80 = milestoneOf(arenaConfigs2R, 0.8), arenaM90 = milestoneOf(arenaConfigs2R, 0.9);
const arenaFrontier = frontierOf(arenaConfigs2R);

// ---------- paired AUC comparison v5 primary vs v4.1 (identical GC candidates) ----------
function pairedAucBootstrap(scA, scB, labelKey, { B = 2000, seed = 7 } = {}) {
  const rng = mulberry32(seed);
  const n = scA.length;
  const y = scA.map((s) => s.ev[labelKey].label);
  const pA = scA.map((s) => s.p), pB = scB.map((s) => s.p);
  const aucA = aucScore(pA, y), aucB = aucScore(pB, y);
  const diffs = [];
  for (let b = 0; b < B; b++) {
    const idx = Array.from({ length: n }, () => Math.floor(rng() * n));
    const yy = idx.map((i) => y[i]);
    if (yy.every((v) => v === yy[0])) continue;
    const d = aucScore(idx.map((i) => pA[i]), yy) - aucScore(idx.map((i) => pB[i]), yy);
    if (d !== null && Number.isFinite(d)) diffs.push(d);
  }
  diffs.sort((a, b) => a - b);
  return {
    aucA, aucB, diff: aucA - aucB,
    ci95: [diffs[Math.floor(0.025 * diffs.length)], diffs[Math.min(diffs.length - 1, Math.floor(0.975 * diffs.length))]],
    pDiffGt0: diffs.filter((d) => d > 0).length / diffs.length, B: diffs.length, n,
  };
}
const paired1R = pairedAucBootstrap(scoredByVariant[PRIMARY_VARIANT], scoredByVariant.reproV4, "outcome");
const paired2R = pairedAucBootstrap(scoredByVariant2R[PRIMARY_VARIANT], scoredByVariant2R.reproV4, "outcome2R");
// Hanley-McNeil SE + power arithmetic (audit-consistent approximations).
function hmSe(auc, n1, n0) {
  const q1 = auc / (2 - auc), q2 = (2 * auc * auc) / (1 + auc);
  return Math.sqrt((auc * (1 - auc) + (n1 - 1) * (q1 - auc * auc) + (n0 - 1) * (q2 - auc * auc)) / (n1 * n0));
}
const powerNote = (() => {
  const n1 = W2R, n0 = N - W2R;
  const se = hmSe(0.6, n1, n0);
  const seReq = 0.08 / (1.96 + 0.8416);
  const nReq = Math.round(N * (se / seReq) ** 2);
  const seDiffPaired = se * Math.sqrt(2 * (1 - 0.6)); // paired scores, rho~0.6 assumed
  const power = normCdf(0.08 / seDiffPaired - 1.96);
  return { seAucAtN37: se, nNeeded80Power: nReq, powerAtN37: power };
})();

// ---------- per-variant evaluation on the scored set ----------
const unfiltered = fvgMetrics(scoredEventsAll, () => true);
const unfiltered15 = fvgMetrics(scoredEventsAll, () => true, "outcome15");
const unfiltered2R = fvgMetrics(scoredEventsAll, () => true, "outcome2R");
const candStats = candidateStats(scoredEventsAll);
const candStats2R = candidateStats(scoredEventsAll.map((e) => ({ ...e, outcome: e.outcome2R })));

const variantResults = {};
for (const v of VARIANTS) {
  if (!v.available) { variantResults[v.name] = { available: false, missingAdditions: v.missingAdditions }; continue; }
  const sc = scoredByVariant[v.name];
  const pMap = new Map(sc.map((s) => [s.ev.id + "@" + s.fold, s]));
  const takeTau = (ev) => { const s = pMap.get(ev.id + "@" + ev.fold); return !!s && s.p !== null && s.p >= s.tauFvg; };
  const atTau = fvgMetrics(scoredEventsAll, takeTau);
  const atTau15 = fvgMetrics(scoredEventsAll, takeTau, "outcome15");
  const auc = aucScore(sc.map((s) => s.p), sc.map((s) => s.ev.outcome.label));
  const covRows = precisionCoverage(sc.filter((s) => s.p !== null)).map((row) => ({
    frac: row.frac, candidates: row.candidates, labelPrecision: row.labelPrecision, moneyPrecision: row.moneyPrecision,
    metrics: fvgMetrics(scoredEventsAll, (ev) => row.selected.some((e) => e.id === ev.id && e.fold === ev.fold)),
  }));
  const tauSelected = sc.filter((s) => s.p !== null && s.p >= s.tauFvg).length;
  // Headline 2R evaluation (2R-trained probs, 2R tau, 2R outcomes).
  const sc2 = scoredByVariant2R[v.name];
  const pMap2 = new Map(sc2.map((s) => [s.ev.id + "@" + s.fold, s]));
  const takeTau2R = (ev) => { const s = pMap2.get(ev.id + "@" + ev.fold); return !!s && s.p !== null && s.p >= s.tauFvg; };
  const atTau2R = fvgMetrics(scoredEventsAll, takeTau2R, "outcome2R");
  const auc2R = aucScore(sc2.map((s) => s.p), sc2.map((s) => s.ev.outcome2R.label));
  const sc2Swapped = sc2.map((s) => ({ ...s, ev: { ...s.ev, outcome: s.ev.outcome2R } }));
  const covRows2R = precisionCoverage(sc2Swapped.filter((s) => s.p !== null)).map((row) => ({
    frac: row.frac, candidates: row.candidates, labelPrecision: row.labelPrecision, moneyPrecision: row.moneyPrecision,
    metrics: fvgMetrics(scoredEventsAll, (ev) => row.selected.some((e) => e.id === ev.id && e.fold === ev.fold), "outcome2R"),
  }));
  const tauSelected2R = sc2.filter((s) => s.p !== null && s.p >= s.tauFvg).length;
  // Sensitivity: 1R-trained probs + 1R tau selection, 2R outcomes (v4-style transfer).
  const transfer1Rto2R = fvgMetrics(scoredEventsAll, takeTau, "outcome2R");
  variantResults[v.name] = {
    available: true, label: v.label, additions: v.additions, missingAdditions: v.missingAdditions,
    auc, atTau, atTau15, coverage: covRows,
    auc2R, atTau2R, coverage2R: covRows2R, transfer1Rto2R,
    tauCoverage: scoredEventsAll.length ? tauSelected / scoredEventsAll.length : 0,
    tauMoneyPrecision: tauSelected ? sc.filter((s) => s.p !== null && s.p >= s.tauFvg && s.ev.outcome.rNet > 0).length / tauSelected : 0,
    tauCoverage2R: scoredEventsAll.length ? tauSelected2R / scoredEventsAll.length : 0,
    tauMoneyPrecision2R: tauSelected2R ? sc2.filter((s) => s.p !== null && s.p >= s.tauFvg && s.ev.outcome2R.rNet > 0).length / tauSelected2R : 0,
    folds: variantFolds[v.name],
    trainByFamilyFold4: variantFolds[v.name][4]?.trainByFamily || null,
    trainByFamilyAvg: Object.fromEntries(FAMILIES.map((f) => [f, variantFolds[v.name].reduce((s, r) => s + r.trainByFamily[f], 0) / variantFolds[v.name].length])),
  };
  log(`${v.name}: 2R AUC=${auc2R?.toFixed(3)} @tau WR=${(atTau2R.winRate * 100).toFixed(1)}% tr=${atTau2R.trades} PF=${atTau2R.profitFactor.toFixed(2)} exp=${atTau2R.expectancyR.toFixed(3)}R | 1R AUC=${auc?.toFixed(3)} @tau WR=${(atTau.winRate * 100).toFixed(1)}% tr=${atTau.trades} PF=${atTau.profitFactor.toFixed(2)}`);
}

// Reproduction gate vs published v4.1 (V4-sliced vectors).
const repro = variantResults.reproV4;
const reproCheck = {
  published: PUBLISHED_V41,
  observed: { winRate: repro.atTau.winRate, trades: repro.atTau.trades, profitFactor: repro.atTau.profitFactor, expectancyR: repro.atTau.expectancyR, auc: repro.auc },
  pass: Math.abs(repro.atTau.winRate * 100 - 68.8) <= 0.2 && repro.atTau.trades === 32 &&
    Math.abs(repro.atTau.profitFactor - 1.75) <= 0.02 && Math.abs(repro.auc - 0.519) <= 0.01,
};

// ---------- milestones / frontier / oracle bound ----------
// Headline milestone geometry: 2R (1:2 risk:reward), 2R-trained @tau configs.
const cleanConfigs2R = VARIANTS.filter((v) => v.available && v.name !== "reproV4").map((v) => ({ name: `${v.label} @tau (2R)`, variant: v.name, ...variantResults[v.name].atTau2R }));
// Sensitivity geometries: 1R-trained @tau at 1R (v4.1 comparability) and 1.5R outcomes.
const cleanConfigs = VARIANTS.filter((v) => v.available && v.name !== "reproV4").map((v) => ({ name: `${v.label} @tau (1R)`, variant: v.name, ...variantResults[v.name].atTau }));
const cleanConfigs15 = VARIANTS.filter((v) => v.available && v.name !== "reproV4").map((v) => ({ name: `${v.label} @tau (1.5R outcomes)`, variant: v.name, ...variantResults[v.name].atTau15 }));
const m80 = milestoneOf(cleanConfigs2R, 0.8), m90 = milestoneOf(cleanConfigs2R, 0.9); // headline (2R)
const m80_1R = milestoneOf(cleanConfigs, 0.8), m90_1R = milestoneOf(cleanConfigs, 0.9); // sensitivity
const m80_15 = milestoneOf(cleanConfigs15, 0.8);
const frontier = frontierOf(cleanConfigs2R); // headline (2R)
const frontier1R = frontierOf(cleanConfigs);
// Oracle (perfect-ranking) bound on this scored set: taken trades are a
// subset of candidates, so wins(taken) <= total candidate wins W. With
// >=30 trades, win rate <= W/30 regardless of ranking skill.
const oracleBound = {
  candidates: N, candidateWins: W, basePrecision: N ? W / N : 0,
  maxWinRateAt30Trades: W / 30,
  winsNeededFor80At30: Math.ceil(0.8 * 30),
  winsNeededFor90At30: Math.ceil(0.9 * 30),
  basePrecisionNeededFor80PerfectRanking: Math.ceil(0.8 * 30) / N,
};
// Oracle PF at 30 trades: all W wins + (30-W) smallest losses.
{
  const wins = scoredEventsAll.filter((e) => e.outcome.rNet > 0).map((e) => e.outcome.rNet);
  const losses = scoredEventsAll.filter((e) => e.outcome.rNet <= 0).map((e) => e.outcome.rNet).sort((a, b) => b - a); // closest to 0 first
  const k = Math.max(0, 30 - W);
  const gw = wins.reduce((s, r) => s + r, 0), gl = -losses.slice(0, k).reduce((s, r) => s + r, 0);
  oracleBound.oraclePFat30 = gl > 0 ? gw / gl : Infinity;
  oracleBound.oracleExpRat30 = (gw - gl) / 30;
}
// Oracle bound at 2R (headline geometry): 2R wins are a subset of 1R wins
// (nested barriers), so the 2R ceiling is lower still.
const oracleBound2R = {
  candidates: N, candidateWins: W2R, basePrecision: N ? W2R / N : 0,
  maxWinRateAt30Trades: W2R / 30,
  winsNeededFor80At30: Math.ceil(0.8 * 30),
  winsNeededFor90At30: Math.ceil(0.9 * 30),
  basePrecisionNeededFor80PerfectRanking: Math.ceil(0.8 * 30) / N,
};
{
  const wins = scoredEventsAll.filter((e) => e.outcome2R.rNet > 0).map((e) => e.outcome2R.rNet);
  const losses = scoredEventsAll.filter((e) => e.outcome2R.rNet <= 0).map((e) => e.outcome2R.rNet).sort((a, b) => b - a);
  const k = Math.max(0, 30 - W2R);
  const gw = wins.reduce((s, r) => s + r, 0), gl = -losses.slice(0, k).reduce((s, r) => s + r, 0);
  oracleBound2R.oraclePFat30 = gl > 0 ? gw / gl : Infinity;
  oracleBound2R.oracleExpRat30 = (gw - gl) / 30;
}

// ---------- what would have to be true (precision-coverage slope + binormal) ----------
function binormalPrecision(cov, pi, d) {
  // threshold t solving cov = pi*(1-Phi(t-d)) + (1-pi)*(1-Phi(t))
  let lo = -6, hi = 6 + d;
  for (let i = 0; i < 80; i++) {
    const t = (lo + hi) / 2;
    const c = pi * (1 - normCdf(t - d)) + (1 - pi) * (1 - normCdf(t));
    if (c > cov) lo = t; else hi = t;
  }
  const t = (lo + hi) / 2;
  return pi * (1 - normCdf(t - d)) / cov;
}
function binormalDForPrecision(cov, pi, targetPrec) {
  if (binormalPrecision(cov, pi, 12) < targetPrec) return null; // unreachable even at d->inf
  let lo = 0, hi = 12;
  for (let i = 0; i < 60; i++) { const d = (lo + hi) / 2; if (binormalPrecision(cov, pi, d) < targetPrec) lo = d; else hi = d; }
  return (lo + hi) / 2;
}
const cov30 = 30 / N;
const pi = oracleBound.basePrecision;
// Observed tail slope (40% -> 100% coverage) for v41 and ALL.
function tailSlope(vr) {
  const p40 = vr.coverage.find((r) => r.frac === 0.4)?.moneyPrecision ?? pi;
  return { p40, slope: (pi - p40) / 0.6, precAtCov30: p40 + ((pi - p40) / 0.6) * (cov30 - 0.4) };
}
const slopeV41 = tailSlope(variantResults.v41);
const slopeALL = variantResults.ALL.available ? tailSlope(variantResults.ALL) : null;
// Binormal translation: dPrecision/dAUC at observed AUC (ALL), shortfall at cov30.
const aucALL = variantResults.ALL.auc ?? 0.5;
const dObs = Math.SQRT2 * (aucALL <= 0.5 ? 0 : (() => { let lo = 0, hi = 6; for (let i = 0; i < 60; i++) { const m = (lo + hi) / 2; if (normCdf(m) < aucALL) lo = m; else hi = m; } return (lo + hi) / 2; })());
const binPrecAtObs = binormalPrecision(cov30, pi, dObs);
const binPrecAtD = (d) => binormalPrecision(cov30, pi, d);
const dPrecDd = (binPrecAtD(dObs + 0.05) - binPrecAtD(Math.max(0, dObs - 0.05))) / (dObs + 0.05 - Math.max(0, dObs - 0.05));
const dAucDd = (normCdf((dObs + 0.05) / Math.SQRT2) - normCdf(Math.max(0, dObs - 0.05) / Math.SQRT2)) / (dObs + 0.05 - Math.max(0, dObs - 0.05));
const shortfall = 0.8 - (slopeALL ? slopeALL.precAtCov30 : slopeV41.precAtCov30);
const aucNeededSlope = dPrecDd > 1e-9 && dAucDd > 1e-9 ? aucALL + (shortfall / dPrecDd) * dAucDd : null;
const binormalScenarios = [37, 50, 74, 100, 150].map((nCand) => {
  const cov = 30 / nCand;
  const d = binormalDForPrecision(cov, pi, 0.8);
  return { candidates: nCand, coverageFor30: cov, aucNeeded: d === null ? null : normCdf(d / Math.SQRT2), maxPrecision: Math.min(1, pi / cov) };
});
const piNeededAtAuc = [0.6, 0.7, 0.8, 0.9].map((a) => {
  let lo = pi, hi = 0.99, found = null;
  // find d for AUC a
  let dlo = 0, dhi = 6; for (let i = 0; i < 60; i++) { const m = (dlo + dhi) / 2; if (normCdf(m / Math.SQRT2) < a) dlo = m; else dhi = m; }
  const d = (dlo + dhi) / 2;
  for (let i = 0; i < 60; i++) { const m = (lo + hi) / 2; if (binormalPrecision(cov30, m, d) < 0.8) lo = m; else hi = m; }
  found = binormalPrecision(cov30, hi, d) >= 0.8 ? hi : null;
  return { auc: a, basePrecisionNeeded: found };
});
const whatTrue = {
  candidates: N, wins: W, basePrecision: pi, coverageFor30Trades: cov30,
  oracleMaxWinRateAt30: oracleBound.maxWinRateAt30Trades,
  slopeV41, slopeALL, shortfallAtCov30: shortfall,
  aucALL, binormalPrecisionAtObsAuc: binPrecAtObs, aucNeededViaSlope: aucNeededSlope,
  binormalScenarios, piNeededAtAuc,
  avgWinR: unfiltered.avgWinR, avgLossR: unfiltered.avgLossR,
  empiricalBreakevenPrecision: Math.abs(unfiltered.avgLossR) / (unfiltered.avgWinR + Math.abs(unfiltered.avgLossR)),
};
// "What would have to be true" at 2R (headline geometry).
const pi2R = oracleBound2R.basePrecision;
const avgWin2R = unfiltered2R.avgWinR, avgLoss2R = Math.abs(unfiltered2R.avgLossR);
const impliedPF2R = (p) => (p * avgWin2R) / Math.max(1e-9, (1 - p) * avgLoss2R);
const precisionForPF2R = (pf) => (pf * avgLoss2R) / (avgWin2R + pf * avgLoss2R);
function tailSlope2R(vr) {
  const p40 = vr.coverage2R.find((r) => r.frac === 0.4)?.moneyPrecision ?? pi2R;
  return { p40, slope: (pi2R - p40) / 0.6, precAtCov30: p40 + ((pi2R - p40) / 0.6) * (cov30 - 0.4) };
}
const slope2R_v41 = tailSlope2R(variantResults.v41);
const slope2R_ALL = variantResults.ALL.available ? tailSlope2R(variantResults.ALL) : null;
const binormalScenarios2R = [37, 50, 74, 100, 150, 200].map((nCand) => {
  const cov = 30 / nCand;
  const d = binormalDForPrecision(cov, pi2R, 0.8);
  return { candidates: nCand, coverageFor30: cov, aucNeeded: d === null ? null : normCdf(d / Math.SQRT2), maxPrecision: Math.min(1, pi2R / cov) };
});
const whatTrue2R = {
  candidates: N, wins: W2R, basePrecision: pi2R, coverageFor30Trades: cov30,
  grossBreakevenPrecision: 1 / 3,
  avgWinR: avgWin2R, avgLossR: -avgLoss2R,
  empiricalBreakevenPrecision: avgLoss2R / (avgWin2R + avgLoss2R),
  impliedPFat80ObservedSizes: impliedPF2R(0.8), impliedPFat80Gross: 8,
  precisionForPF2: precisionForPF2R(2), precisionForPF15: precisionForPF2R(1.5),
  expectancyAt80ObservedSizes: 0.8 * avgWin2R - 0.2 * avgLoss2R,
  oracleMaxWinRateAt30: oracleBound2R.maxWinRateAt30Trades,
  slopeV41: slope2R_v41, slopeALL: slope2R_ALL,
  shortfallAtCov30: 0.8 - (slope2R_ALL ? slope2R_ALL.precAtCov30 : slope2R_v41.precAtCov30),
  maxPrecisionAtCov30PerfectRanking: Math.min(1, pi2R / cov30),
  binormalScenarios: binormalScenarios2R,
};

// ---------- secondary transfer check (descriptive only) ----------
let transfer = { available: false, note: "no long-gold file secured" };
if (longSeries) {
  const isGC = longSeries.asset === "GC";
  const testSpanLong = longEventsAll.filter((e) => e.decisionTime >= TEST_START0 && e.decisionTime < TEST_END);
  const scoredKeys = new Set(scoredEventsAll.map((e) => `${e.decisionTime}:${e.side}`));
  const independent = isGC ? testSpanLong.filter((e) => !scoredKeys.has(`${e.decisionTime}:${e.side}`)) : testSpanLong;
  if (!independent.length) {
    transfer = { available: false, note: isGC ? "long file is GC-extended: its test-window candidates duplicate the scored set (same instrument), so an independent transfer check is degenerate" : "long instrument has no test-window FVG candidates", testSpanCandidates: testSpanLong.length };
  } else {
    const scoredT = [];
    for (const fb of foldBounds) {
      const evs = independent.filter((e) => e.decisionTime >= fb.testStart && e.decisionTime < fb.testEnd).map((e) => ({ ...e, fold: fb.fold }));
      const m = allMetas2R[fb.fold];
      if (!m || !evs.length) continue;
      const probs = predictMetaV4(m.meta, evs);
      evs.forEach((ev, i) => scoredT.push({ ev, p: probs[i], fold: fb.fold, tauFvg: m.tauFvg.tau }));
    }
    const tMap = new Map(scoredT.map((s) => [s.ev.id + "@" + s.fold, s]));
    const tEvents = scoredT.map((s) => ({ ...s.ev, outcome: s.ev.outcome2R, exitIdx: s.ev.outcome2R.exitIdx }));
    transfer = {
      available: true, instrument: longSeries.symbol, candidates: tEvents.length, geometry: "2R",
      candidateStats: candidateStats(tEvents),
      auc: aucScore(scoredT.map((s) => s.p), scoredT.map((s) => s.ev.outcome2R.label)),
      unfiltered: portfolioMetrics(fvgPortfolio(tEvents, () => true), { candidates: tEvents.length }),
      atTau: portfolioMetrics(fvgPortfolio(tEvents, (ev) => { const s = tMap.get(ev.id + "@" + ev.fold); return !!s && s.p !== null && s.p >= s.tauFvg; }), { candidates: tEvents.length }),
      note: "descriptive only (2R headline geometry); never used for milestone verdicts",
    };
  }
}

// ---------- report ----------
const fmt = (x, d = 1) => (x === Infinity ? "inf" : x === null || x === undefined || Number.isNaN(x) ? "—" : Number(x).toFixed(d));
const mRow = (name, m) => `| ${name} | ${fmt(m.winRate * 100)}% [${fmt(m.winRateCI95[0] * 100, 0)}–${fmt(m.winRateCI95[1] * 100, 0)}] | ${m.trades} | ${fmt(m.selectivityCandidatesPct, 1)}% | ${fmt(m.profitFactor, 2)} | ${fmt(m.expectancyR, 3)} | ${fmt(m.avgWinR, 2)} / ${fmt(m.avgLossR, 2)} | ${fmt(m.totalReturnPct, 2)}% | ${fmt(m.maxDrawdownPct, 2)}% |`;
const mHead = `| Config | Win rate (95% CI) | Trades | Sel. % cands | PF | Exp (R) | AvgWin/AvgLoss (R) | Return (1% risk) | Max DD |\n| --- | --- | --- | --- | --- | --- | --- | --- | --- |`;
const covTable = (rows) => rows.map((r) => `| top ${Math.round(r.frac * 100)}% | ${r.candidates} | ${fmt(r.labelPrecision * 100, 1)}% | ${fmt(r.moneyPrecision * 100, 1)}% | ${r.metrics.trades} | ${fmt(r.metrics.winRate * 100)}% | ${fmt(r.metrics.profitFactor, 2)} | ${fmt(r.metrics.expectancyR, 3)} |`).join("\n");
const famStr = (c) => FAMILIES.map((f) => `${f} ${Math.round(c[f])}`).join(", ");
const primary = variantResults[PRIMARY_VARIANT];
const primaryArena = arena2R[PRIMARY_VARIANT];

const variantRows2R = VARIANTS.filter((v) => v.name !== "reproV4").map((v) => {
  const r = variantResults[v.name];
  if (!r.available) return `| ${v.label} | — | — | — | — | — | — | — | did not run: missing ${v.missingAdditions.join(", ")} |`;
  const f4 = r.trainByFamilyFold4;
  const trainTot = FAMILIES.reduce((s, f) => s + f4[f], 0);
  return `| ${v.label} | ${trainTot} | ${fmt(r.auc2R, 3)} | ${fmt(r.atTau2R.winRate * 100)}% [${fmt(r.atTau2R.winRateCI95[0] * 100, 0)}–${fmt(r.atTau2R.winRateCI95[1] * 100, 0)}] | ${r.atTau2R.trades} | ${fmt(r.atTau2R.profitFactor, 2)} | ${fmt(r.atTau2R.expectancyR, 3)} | ${fmt(r.atTau2R.avgWinR, 2)} / ${fmt(r.atTau2R.avgLossR, 2)} | ${fmt(r.atTau2R.maxDrawdownPct, 2)}% |`;
}).join("\n");
const arenaRows = VARIANTS.filter((v) => v.name !== "reproV4").map((v) => {
  const a = arena2R[v.name];
  if (!a) return `| ${v.label} | — | — | — | — | — | — | did not run |`;
  return `| ${v.label} | ${fmt(a.aucGc, 3)} | ${a.aucToken === null ? "—" : fmt(a.aucToken, 3)} | ${fmt(a.aucPooled, 3)} | ${a.tokenAtTau ? `${fmt(a.tokenAtTau.winRate * 100)}% / ${a.tokenAtTau.trades} / ${fmt(a.tokenAtTau.profitFactor, 2)} / ${fmt(a.tokenAtTau.expectancyR, 3)}R` : "—"} | ${fmt(a.pooledAtTau.winRate * 100)}% [${fmt(a.pooledAtTau.winRateCI95[0] * 100, 0)}–${fmt(a.pooledAtTau.winRateCI95[1] * 100, 0)}] | ${a.pooledAtTau.trades} | ${fmt(a.pooledAtTau.profitFactor, 2)} | ${fmt(a.pooledAtTau.expectancyR, 3)} | ${fmt(a.pooledAtTau.maxDrawdownPct, 2)}% |`;
}).join("\n");
const variantRows1R = VARIANTS.filter((v) => v.name !== "reproV4").map((v) => {
  const r = variantResults[v.name];
  if (!r.available) return `| ${v.label} | — | — | — | — | — | did not run: missing ${v.missingAdditions.join(", ")} |`;
  return `| ${v.label} | ${fmt(r.auc, 3)} | ${fmt(r.atTau.winRate * 100)}% [${fmt(r.atTau.winRateCI95[0] * 100, 0)}–${fmt(r.atTau.winRateCI95[1] * 100, 0)}] | ${r.atTau.trades} | ${fmt(r.atTau.profitFactor, 2)} | ${fmt(r.atTau.expectancyR, 3)} | ${fmt(r.atTau15.winRate * 100)}% / ${fmt(r.atTau15.profitFactor, 2)} / ${fmt(r.atTau15.expectancyR, 3)} (${r.atTau15.trades}) | ${fmt(r.transfer1Rto2R.winRate * 100)}% / ${fmt(r.transfer1Rto2R.profitFactor, 2)} / ${fmt(r.transfer1Rto2R.expectancyR, 3)} (${r.transfer1Rto2R.trades}) |`;
}).join("\n");
const trainEligibleRows = (variantResults[PRIMARY_VARIANT]?.folds || []).map((f) => `| ${f.fold} | ${f.testStart.slice(0, 10)} | ${f.trainEvents} | ${FAMILIES.map((fam) => f.trainByFamily[fam]).join(" | ")} |`).join("\n");
const bestAuc2RVariant = VARIANTS.filter((v) => v.available && v.name !== "reproV4").sort((a, b) => (variantResults[b.name].auc2R ?? 0) - (variantResults[a.name].auc2R ?? 0))[0];
const additionsSummary = [
  `long-gold: ${longSeries ? `${longAdditions.length} additions from ${longSeries.file} (${longEventsAll.length} built)` : "file absent — variant (ii) could not run"}`,
  `15m: ${m15Series.length ? m15Series.map((s) => `${s.file} ${m15Builds[s.file].events} events`).join(", ") : "no 15m files"}`,
  `PAXG/XAUT 1h: ${paxgAdditions.length} events (${paxgBuild.events.length} PAXG + ${xautBuild.events.length} XAUT)`,
].join("; ");
const msd = (o, d = 3, pct = false) => `${fmt(o.mean * (pct ? 100 : 1), d)}${pct ? "%" : ""} ± ${fmt(o.sd * (pct ? 100 : 1), d)}${pct ? "pt" : ""}`;

const md = `# Trading Pipeline v5 — More Training Data for the Gold MSS/Displacement FVG Meta-Labeler, 2R Headline Geometry (honest walk-forward)

> Paper trading only. Education/research tooling, **not financial advice**.
> Past backtest performance does not predict future results. No real orders
> were placed; no exchange/broker account is connected; no API keys are used.
> No profit is promised or implied by any number below.

Generated: ${new Date().toISOString()}

## Benchmark definition

- **Question:** v4.1's frontier (gold MSS+disp FVG + pooled meta @tau, 1R: 68.8% win, 32 trades, PF 1.75, +0.255R; pooled test AUC 0.519 on 37 candidates) is limited by weak meta ranking skill. v5 changes **only the training data**: longer gold history, 15m MSS+disp events (training-only), PAXG/XAUT MSS+disp events (training-only). Strategy geometry, scored GC set, folds, purge, tau rule and calibration are identical to v4.1.
- **Headline milestone geometry: 2R (1:2 risk:reward), user-specified after v4.** The 80%/90% milestones are judged at 2R: win rate >= target AND >= 30 test trades AND PF > 1, selection-clean @tau configs with the meta-labeler trained on 2R labels. 1R/1.5R rows are sensitivity (v4.1 comparability). Coverage rows are descriptive only and excluded from every hit pool.
- **Predeclared primary variant: (v) ALL combined** (pooled + long + 15m + PAXG), 2R-trained pooled meta @tau (tau objective: maximise inner-OOF expectancy, as v4; milestone judged on win rate). All variants are reported; the primary carries the headline verdicts, multi-seed stability, and the paired comparison vs v4.1.
- **Two milestone arenas.** (A) **GC-only arena** (v4.1 comparability): the ${N} GC=F 1h MSS+disp test candidates. At 2R only ${W2R} are winners, so the oracle-max win rate at 30 trades is ${W2R}/30 = **${fmt(oracleBound2R.maxWinRateAt30Trades * 100, 1)}% — the 80%@2R milestone is infeasible by construction in this arena** (at 1R: ${W} winners, oracle ${fmt(oracleBound.maxWinRateAt30Trades * 100, 1)}%, also infeasible). GC-only verdicts are reported for comparability and labelled infeasible. (B) **Extended arena** (where 80% can honestly be won or lost): GC + PAXG${xaut1h ? "/XAUT" : ""} test-window MSS+disp candidates (${arenaN} candidates, ${arenaWins2R} winners at 2R; oracle-max at 30 trades ${fmt(arenaOracle.maxWinRateAt30 * 100, 1)}%). Token-gold candidates are test-scored ONLY in this arena (transfer scoring by each variant's fold model; purge guarantees they never trained their own fold). GC and PAXG track the same underlying and are correlated — pooled arena CIs use fold-block cluster bootstrap and pooled n is never claimed as independent.${longSeries && longSeries.asset !== "GC" ? ` Long-gold (${longSeries.symbol}) test-window candidates form a third (spot-transfer) arena row in the transfer section.` : ""}
- **Geometry (frozen, FVG study):** MSS+displacement FVG (dispK 1.5, size >= 0.1 ATR), edge entry (1h: within 20 bars; 15m: within 80 bars = 20h), stop beyond far zone edge + 0.1·ATR, min-risk 0.3·ATR, targets at 1R / 1.5R / **2R** from the same entry/stop (target = entry ± k·stop-distance), time stop 24h (15m: 96 bars), SL-first. Costs: GC/XAU 0.04%/side; PAXG/XAUT 0.1% fee + 0.05% slippage/side (Coinbase-style, as the FVG study's PAXG rows). Labels use each instrument's own costs (variant (vi) sensitivity: token training labels at GC costs). Barrier nesting is exact (2R TP ⇒ 1.5R TP ⇒ 1R TP; exitIdx non-decreasing in R); net-label monotonicity holds exactly on GC-cost families and can break on token venues only when round-trip cost >= the smaller target (asserted in tests).
- **Features:** FEATURE_NAMES_V5 = v4's 109 + 7 appended one-hots (asset_PAXG, asset_XAUT, asset_XAU, tf_15m, src_goldFVG15m, src_paxgFVG, src_xauFVG). \`trainingOnly\` is metadata, not a feature. 15m events: base features on 15m candles, HTF block from last completed 1h candle, daily block and 4h-bias flag computed on the companion 1h series; 15m labelEnd = formation + (80+1+96) bars in ms.
- **Protocol (identical to v4):** global expanding time folds (5 test blocks 2025-07-01 → 2026-12-20), train admissible only if labelEndTime <= testStart (asserted in code for every family/variant/fold), gold ICT-A/C parameters re-tuned per fold on train inner folds only, meta = GBDT+logistic with Platt on inner OOF, tau tuned on the inner-OOF goldFVG subset (min 8 trades; 2R outcomes for the headline). One position at a time (time-based busy rule across instruments in the pooled arena), 1% risk/trade. Training pools are identical across geometries; only FVG-family labels change (crypto keeps 1.5R-geometry labels per v4 convention; gold A/C labels are already 2R geometry).
- **Candidate-level AUC is the primary ranking comparison** (2R relabelling changes exitIdx, hence the busy-rule taken set; portfolio metrics are secondary). Scored GC candidate IDs are asserted identical to v4.1's ${N}.

## Data secured

| Series | Role | Status | File | Candles | Range |
| --- | --- | --- | --- | --- | --- |
${dataInventory.map((d) => `| ${d.file} | ${d.role} | ${d.present ? "secured" : "**missing**"} | ${d.foundAs || (d.present ? d.file : "—")} | ${d.candles || "—"} | ${d.first ? `${d.first.slice(0, 10)} → ${d.last.slice(0, 10)}` : "—"} |`).join("\n")}

Training additions built: ${additionsSummary}.
${longSeries ? (longSeries.asset === "GC" ? `Long-gold instrument is GC-extended: only events before GC-1h's first candle (${new Date(gcFirstTime).toISOString().slice(0, 10)}) count as additions, so v4.1 events are never double-counted.` : `Long-gold instrument is a non-GC gold series (${longSeries.symbol}): all its FVG events are training-only additions; its test-window events are scored only in the spot-transfer arena row, never in the GC arena.`) : "Long-gold file was absent at run time: variant (ii) could not run and ALL ran without the long-gold addition. Re-run \`node benchmark-v5.mjs\` after the file lands in \`data/\` (builds are hash-cached)."}

Train-eligible counts per family per fold (primary variant (v) ALL; purge labelEndTime <= testStart asserted):

| Fold | Test start | Train total | ${FAMILIES.join(" | ")} |
| --- | --- | --- | ${FAMILIES.map(() => "---").join(" | ")} |
${trainEligibleRows}

${m15ByAsset.GC ? `GC-15m-sourced events are train-eligible in folds 0–3 only if longer 15m history exists; the secured GC-15m file (${m15ByAsset.GC.firstCandle.slice(0, 10)} → ${m15ByAsset.GC.lastCandle.slice(0, 10)}) lies inside the final test window, so its admissible count is 0 in every fold under the purge (built events are reported, never trained).` : ""}

## v4.1 reproduction gate (1R, sensitivity geometry)

V4-sliced vectors (first 109 features; appended one-hots are constant-zero on the v4 pool, so slicing removes only GBDT feature-sampling noise) through the v5 pipeline. An independent audit reproduced v4.1 bit-for-bit (68.8%/32/PF 1.7509/+0.2552R, AUC 0.5186).

| Metric | Published v4.1 | v5 reproduction | Tolerance | Verdict |
| --- | --- | --- | --- | --- |
| Win rate @tau | 68.8% | ${fmt(repro.atTau.winRate * 100)}% | ±0.2pt | ${Math.abs(repro.atTau.winRate * 100 - 68.8) <= 0.2 ? "PASS" : "FAIL"} |
| Trades | 32 | ${repro.atTau.trades} | exact | ${repro.atTau.trades === 32 ? "PASS" : "FAIL"} |
| PF | 1.75 | ${fmt(repro.atTau.profitFactor, 2)} | ±0.02 | ${Math.abs(repro.atTau.profitFactor - 1.75) <= 0.02 ? "PASS" : "FAIL"} |
| Expectancy | +0.255R | ${fmt(repro.atTau.expectancyR, 3)}R | — | — |
| Test AUC (GC FVG) | 0.519 | ${fmt(repro.auc, 3)} | ±0.01 | ${Math.abs(repro.auc - 0.519) <= 0.01 ? "PASS" : "FAIL"} |
| 2R-trained reference (audit: AUC@2R 0.467, @tau 41.4%/29/PF 1.22/+0.139R) | — | AUC ${fmt(repro.auc2R, 3)}, ${fmt(repro.atTau2R.winRate * 100)}%/${repro.atTau2R.trades}/PF ${fmt(repro.atTau2R.profitFactor, 2)}/${fmt(repro.atTau2R.expectancyR, 3)}R | near-exact (identical pools) | ${Math.abs(repro.auc2R - 0.467) <= 0.01 && repro.atTau2R.trades === 29 ? "PASS" : "check"} |

**Reproduction: ${reproCheck.pass ? "PASS" : "FAIL"}.** Variant (i) trains on full V5-length vectors (the controlled baseline for variant deltas); its numbers may differ from the gate by feature-sampling noise only. All non-primary variants are single-seed (42); the primary is multi-seed (below).

## Headline: primary variant (v) ALL at 2R

**GC-only arena (infeasible by construction — oracle ${fmt(oracleBound2R.maxWinRateAt30Trades * 100, 1)}%):** AUC@2R ${fmt(primary.auc2R, 3)} (seed 42); multi-seed AUC ${msd(primaryMultiSeed.auc2R)} over seeds {${SEEDS.join(", ")}}. @tau (seed 42): ${fmt(primary.atTau2R.winRate * 100)}% [${fmt(primary.atTau2R.winRateCI95[0] * 100, 0)}–${fmt(primary.atTau2R.winRateCI95[1] * 100, 0)}] over ${primary.atTau2R.trades} trades, PF ${fmt(primary.atTau2R.profitFactor, 2)}, ${fmt(primary.atTau2R.expectancyR, 3)}R, DD ${fmt(primary.atTau2R.maxDrawdownPct, 2)}%. Multi-seed @tau: win ${msd(primaryMultiSeed.winRate, 1, true)}, trades ${msd(primaryMultiSeed.trades, 1)}, PF ${msd(primaryMultiSeed.profitFactor, 2)}, exp ${msd(primaryMultiSeed.expectancyR)}R. Per-seed: ${primaryMultiSeed.perSeed.map((s) => `seed ${s.seed}: AUC ${fmt(s.auc2R, 3)}, ${fmt(s.atTau.winRate * 100)}%/${s.atTau.trades}/PF ${fmt(s.atTau.profitFactor, 2)}/${fmt(s.atTau.expectancyR, 3)}R`).join("; ")}.

**Extended arena (GC+PAXG${xaut1h ? "/XAUT" : ""}, ${arenaN} candidates, ${arenaWins2R} winners at 2R):** pooled AUC@2R ${fmt(primaryArena.aucPooled, 3)} (GC ${fmt(primaryArena.aucGc, 3)}, token ${primaryArena.aucToken === null ? "—" : fmt(primaryArena.aucToken, 3)}). Pooled @tau: ${fmt(primaryArena.pooledAtTau.winRate * 100)}% [${fmt(primaryArena.pooledAtTau.winRateCI95[0] * 100, 0)}–${fmt(primaryArena.pooledAtTau.winRateCI95[1] * 100, 0)}] over ${primaryArena.pooledAtTau.trades} trades, PF ${fmt(primaryArena.pooledAtTau.profitFactor, 2)}, ${fmt(primaryArena.pooledAtTau.expectancyR, 3)}R, DD ${fmt(primaryArena.pooledAtTau.maxDrawdownPct, 2)}%. Fold-block cluster bootstrap (B=${arenaBootstrap?.B}, ${arenaBootstrap?.blocks} fold blocks): AUC 95% CI [${fmt(arenaBootstrap?.aucCI[0], 3)}, ${fmt(arenaBootstrap?.aucCI[1], 3)}], @tau-selected candidate win rate CI [${fmt(arenaBootstrap?.selWinRateCI[0] * 100, 0)}%, ${fmt(arenaBootstrap?.selWinRateCI[1] * 100, 0)}%], selected PF CI [${fmt(arenaBootstrap?.selPFCI[0], 2)}, ${fmt(arenaBootstrap?.selPFCI[1], 2)}], portfolio win rate CI [${fmt(arenaBootstrap?.portWinRateCI[0] * 100, 0)}%, ${fmt(arenaBootstrap?.portWinRateCI[1] * 100, 0)}%]. Per-instrument @tau: GC ${fmt(primaryArena.gcAtTau.winRate * 100)}%/${primaryArena.gcAtTau.trades}/PF ${fmt(primaryArena.gcAtTau.profitFactor, 2)}; token ${primaryArena.tokenAtTau ? `${fmt(primaryArena.tokenAtTau.winRate * 100)}%/${primaryArena.tokenAtTau.trades}/PF ${fmt(primaryArena.tokenAtTau.profitFactor, 2)}/${fmt(primaryArena.tokenAtTau.expectancyR, 3)}R (unfiltered token: ${fmt(primaryArena.tokenUnfiltered.winRate * 100)}%/${primaryArena.tokenUnfiltered.trades}/PF ${fmt(primaryArena.tokenUnfiltered.profitFactor, 2)}/${fmt(primaryArena.tokenUnfiltered.expectancyR, 3)}R)` : "—"}.

## Milestone verdicts

**Extended arena, 2R (headline venue):**
- **80%@2R: ${arenaM80.hit.length ? `HIT by ${arenaM80.hit.join(", ")}` : "NOT hit"}.** ${arenaM80.closest ? `Closest eligible config (>= 30 trades, PF > 1): **${arenaM80.closest.name}** at ${fmt(arenaM80.closest.winRate * 100)}% [${fmt(arenaM80.closest.winRateCI95[0] * 100, 0)}–${fmt(arenaM80.closest.winRateCI95[1] * 100, 0)}] over ${arenaM80.closest.trades} trades, PF ${fmt(arenaM80.closest.profitFactor, 2)}, ${fmt(arenaM80.closest.expectancyR, 3)}R — ${fmt(80 - arenaM80.closest.winRate * 100, 1)} points short. Arena oracle-max at 30 trades is ${fmt(arenaOracle.maxWinRateAt30 * 100, 1)}% (${arenaWins2R} winners in pool), so this verdict is a ranking/precision result, not an arithmetic impossibility.` : `No arena @tau config reached >= 30 trades with PF > 1. Highest arena win rate among >= 30-trade configs (any PF): ${(() => { const c = arenaConfigs2R.filter((x) => x.trades >= 30).sort((a, b) => b.winRate - a.winRate)[0]; return c ? `**${c.name}** ${fmt(c.winRate * 100)}% [${fmt(c.winRateCI95[0] * 100, 0)}–${fmt(c.winRateCI95[1] * 100, 0)}]/${c.trades}tr PF${fmt(c.profitFactor, 2)} ${fmt(c.expectancyR, 3)}R` : "none"; })()}. Arena oracle-max at 30 trades is ${fmt(arenaOracle.maxWinRateAt30 * 100, 1)}% (${arenaWins2R} winners in pool), so the milestone was arithmetically feasible here and failed on ranking/precision and PF, not arithmetic.`}
- **90%@2R: ${arenaM90.hit.length ? `HIT by ${arenaM90.hit.join(", ")}` : "NOT hit"}.** ${arenaM90.closest ? `Closest: ${arenaM90.closest.name} ${fmt(arenaM90.closest.winRate * 100)}%/${arenaM90.closest.trades}tr PF${fmt(arenaM90.closest.profitFactor, 2)}.` : ""}
- Arena frontier @2R: max precision at PF >= 1 (>= 30 trades): ${arenaFrontier.maxPrecisionPFge1 ? `**${arenaFrontier.maxPrecisionPFge1.name}** — ${fmt(arenaFrontier.maxPrecisionPFge1.winRate * 100)}%, PF ${fmt(arenaFrontier.maxPrecisionPFge1.profitFactor, 2)}, ${arenaFrontier.maxPrecisionPFge1.trades} trades` : "none"}; max PF at win >= 80%: ${arenaFrontier.maxPFwinGe80 ? `**${arenaFrontier.maxPFwinGe80.name}** PF ${fmt(arenaFrontier.maxPFwinGe80.profitFactor, 2)}` : "no config reached 80% with >= 30 trades"}; max expectancy: ${arenaFrontier.maxExpectancy ? `**${arenaFrontier.maxExpectancy.name}** ${fmt(arenaFrontier.maxExpectancy.expectancyR, 3)}R` : "none"}.

**GC-only arena (infeasible by construction — oracle ${fmt(oracleBound2R.maxWinRateAt30Trades * 100, 1)}% at 2R, ${fmt(oracleBound.maxWinRateAt30Trades * 100, 1)}% at 1R; reported for v4.1 comparability):**
- **80%@2R: ${m80.hit.length ? `HIT by ${m80.hit.join(", ")}` : "NOT hit (infeasible: pool holds " + W2R + " winners, 24 needed)"}.** ${m80.closest ? `Closest eligible: **${m80.closest.name}** ${fmt(m80.closest.winRate * 100)}% [${fmt(m80.closest.winRateCI95[0] * 100, 0)}–${fmt(m80.closest.winRateCI95[1] * 100, 0)}]/${m80.closest.trades}tr PF${fmt(m80.closest.profitFactor, 2)} ${fmt(m80.closest.expectancyR, 3)}R.` : `No config reached >= 30 trades with PF > 1; highest GC win rate among >= 30-trade configs: ${(() => { const c = cleanConfigs2R.filter((x) => x.trades >= 30).sort((a, b) => b.winRate - a.winRate)[0]; return c ? `**${c.name}** ${fmt(c.winRate * 100)}%/${c.trades}tr PF${fmt(c.profitFactor, 2)}` : "none"; })()}; best PF>1 config (any count): ${(() => { const c = cleanConfigs2R.filter((x) => x.profitFactor > 1).sort((a, b) => b.winRate - a.winRate)[0]; return c ? `**${c.name}** ${fmt(c.winRate * 100)}%/${c.trades}tr PF${fmt(c.profitFactor, 2)} ${fmt(c.expectancyR, 3)}R` : "none"; })()}.`}
- **90%@2R: ${m90.hit.length ? "HIT" : "NOT hit (infeasible)"}.** Sensitivity 1R: 80% ${m80_1R.hit.length ? "HIT" : "NOT hit (infeasible: " + W + " winners, 24 needed)"}${m80_1R.closest ? ` (closest ${m80_1R.closest.name} ${fmt(m80_1R.closest.winRate * 100)}%/${m80_1R.closest.trades}tr PF${fmt(m80_1R.closest.profitFactor, 2)})` : ""}; 1.5R outcomes: 80% ${m80_15.hit.length ? "HIT" : "NOT hit"}.
- GC frontier @2R: max precision at PF >= 1: ${frontier.maxPrecisionPFge1 ? `**${frontier.maxPrecisionPFge1.name}** — ${fmt(frontier.maxPrecisionPFge1.winRate * 100)}%, PF ${fmt(frontier.maxPrecisionPFge1.profitFactor, 2)}, ${frontier.maxPrecisionPFge1.trades} trades` : "none"}; oracle ceiling (30 trades): ${fmt(oracleBound2R.maxWinRateAt30Trades * 100, 1)}% win, PF ${fmt(oracleBound2R.oraclePFat30, 2)}, ${fmt(oracleBound2R.oracleExpRat30, 3)}R.

## Paired comparison vs v4.1 (identical GC candidates; candidate-level AUC primary)

- 1R labels: primary (ALL, 1R-trained) AUC ${fmt(paired1R.aucA, 3)} vs v4.1 (repro) ${fmt(paired1R.aucB, 3)}; paired Δ = ${paired1R.diff >= 0 ? "+" : ""}${fmt(paired1R.diff, 3)}, 95% CI [${fmt(paired1R.ci95[0], 3)}, ${fmt(paired1R.ci95[1], 3)}], P(Δ>0) = ${fmt(paired1R.pDiffGt0, 2)} (paired bootstrap, B=${paired1R.B}, n=${paired1R.n}).
- 2R labels: primary (ALL, 2R-trained) AUC ${fmt(paired2R.aucA, 3)} vs v4.1-pools 2R-trained (repro) ${fmt(paired2R.aucB, 3)}; paired Δ = ${paired2R.diff >= 0 ? "+" : ""}${fmt(paired2R.diff, 3)}, 95% CI [${fmt(paired2R.ci95[0], 3)}, ${fmt(paired2R.ci95[1], 3)}], P(Δ>0) = ${fmt(paired2R.pDiffGt0, 2)}.
- **Power honesty:** at n=${N} the Hanley–McNeil SE of an AUC near 0.60 is ≈${fmt(powerNote.seAucAtN37, 3)}; power to detect AUC 0.60 vs 0.52 (Δ=0.08) is only ≈${fmt(powerNote.powerAtN37 * 100, 0)}% (paired scores, ρ≈0.6 assumed; audit estimate 15–20%), and ≈${powerNote.nNeeded80Power} candidates would be needed for 80% power (audit ≈470). ${paired2R.ci95[0] <= 0 && paired2R.ci95[1] >= 0 ? "The 2R Δ CI includes 0: at this n the AUC comparison is **uninformative**, not evidence of no improvement." : "The 2R Δ CI excludes 0 at this n."} ${paired1R.ci95[0] <= 0 && paired1R.ci95[1] >= 0 ? "Likewise the 1R Δ is uninformative at this n." : ""}

## Extended arena detail (2R; token candidates scored by transfer, own-cost outcomes)

Arena pool: ${arenaN} candidates (${arenaOracle.gcCandidates} GC + ${arenaOracle.tokenCandidates} token), ${arenaWins2R} winners at 2R (GC ${W2R} + token ${arenaOracle.tokenWins2R}), base precision ${fmt(arenaOracle.basePrecision2R * 100, 1)}%. Pooled portfolio uses a time-based one-position rule across instruments (GC/PAXG trades on the same move overlap; pooled trades < sum of per-instrument trades).

| Variant | AUC GC | AUC token | AUC pooled | Token @tau win/tr/PF/exp | Pooled @tau win (95% CI) | Trades | PF | Exp (R) | Max DD |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
${arenaRows}

Primary-variant arena precision–coverage (2R, descriptive): pooled top-5/10/20/40% money precision ${(() => { const sc = [...primaryArena.pooled].sort((a, b) => b.p - a.p); return [0.05, 0.1, 0.2, 0.4].map((f) => { const k = Math.ceil(f * sc.length); const sel = sc.slice(0, k); return `top ${f * 100}%: ${fmt(sel.filter((s) => s.ev.outcome2R.rNet > 0).length / Math.max(1, sel.length) * 100, 1)}% (${k} cands)`; }).join("; "); })()}. Sensitivity (primary, 1R arena): pooled AUC ${fmt(arena1Rprimary.aucPooled, 3)}, pooled @tau ${fmt(arena1Rprimary.pooledAtTau.winRate * 100)}%/${arena1Rprimary.pooledAtTau.trades}/PF ${fmt(arena1Rprimary.pooledAtTau.profitFactor, 2)}/${fmt(arena1Rprimary.pooledAtTau.expectancyR, 3)}R.

## GC-only variant results at 2R (2R-trained meta @tau; scored GC candidates)

Train events = fold-4 admissible train pool. Unfiltered 2R reference: ${fmt(unfiltered2R.winRate * 100)}% [${fmt(unfiltered2R.winRateCI95[0] * 100, 0)}–${fmt(unfiltered2R.winRateCI95[1] * 100, 0)}] over ${unfiltered2R.trades} trades, PF ${fmt(unfiltered2R.profitFactor, 2)}, ${fmt(unfiltered2R.expectancyR, 3)}R, avg win/loss ${fmt(unfiltered2R.avgWinR, 2)} / ${fmt(unfiltered2R.avgLossR, 2)}R, DD ${fmt(unfiltered2R.maxDrawdownPct, 2)}%.

| Variant | Train events (fold 4) | AUC (2R) | Win rate (95% CI) | Trades | PF | Exp (R) | AvgWin/AvgLoss (R) | Max DD |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
${variantRows2R}

### @tau detail (2R, GC-only)

${mHead}
${VARIANTS.filter((v) => v.available && v.name !== "reproV4").map((v) => mRow(`${v.label} @tau (2R)`, variantResults[v.name].atTau2R)).join("\n")}
${mRow("Unfiltered (2R)", unfiltered2R)}

### Precision–coverage at 2R (GC-only, descriptive, test-ranked)

Primary (v) ALL, 2R-trained:
| Coverage | Candidates | Label precision | Money precision | Trades | Win rate | PF | Exp (R) |
| --- | --- | --- | --- | --- | --- | --- | --- |
${covTable(primary.coverage2R)}

(i) v4.1 pooled (V5 vectors), 2R-trained:
| Coverage | Candidates | Label precision | Money precision | Trades | Win rate | PF | Exp (R) |
| --- | --- | --- | --- | --- | --- | --- | --- |
${covTable(variantResults.v41.coverage2R)}

Best-AUC(2R) variant (${bestAuc2RVariant ? bestAuc2RVariant.label : "—"}, AUC ${bestAuc2RVariant ? fmt(variantResults[bestAuc2RVariant.name].auc2R, 3) : "—"}):
| Coverage | Candidates | Label precision | Money precision | Trades | Win rate | PF | Exp (R) |
| --- | --- | --- | --- | --- | --- | --- | --- |
${bestAuc2RVariant ? covTable(variantResults[bestAuc2RVariant.name].coverage2R) : "| — | — | — | — | — | — | — | — |"}

## AUC comparison (GC candidates, n=${N}; 0.5 = no ranking skill)

| Variant | AUC (2R labels) | AUC (1R labels) | @tau 2R win/trades/PF/exp | @tau 1R win/trades/PF/exp |
| --- | --- | --- | --- | --- |
${VARIANTS.filter((v) => v.name !== "reproV4").map((v) => { const r = variantResults[v.name]; return r.available ? `| ${v.label} | ${fmt(r.auc2R, 3)} | ${fmt(r.auc, 3)} | ${fmt(r.atTau2R.winRate * 100)}% / ${r.atTau2R.trades} / ${fmt(r.atTau2R.profitFactor, 2)} / ${fmt(r.atTau2R.expectancyR, 3)}R | ${fmt(r.atTau.winRate * 100)}% / ${r.atTau.trades} / ${fmt(r.atTau.profitFactor, 2)} / ${fmt(r.atTau.expectancyR, 3)}R |` : `| ${v.label} | — | — | did not run | — |`; }).join("\n")}

Primary multi-seed AUC@2R: ${msd(primaryMultiSeed.auc2R)} (seeds {${SEEDS.join(", ")}}); other variants single-seed 42. v4.1 published 1R AUC: 0.519 (pooled), 0.432 (goldOnly). Audit 2R-trained reference on v4 pools: AUC@2R 0.467.

## What would have to be true at 2R (updated)

- Gross break-even precision at 2R is **33.3%**. At observed unfiltered 2R sizes (avg win ${fmt(avgWin2R, 2)}R, avg loss ${fmt(-avgLoss2R, 2)}R, net of costs incl. time exits), empirical break-even precision is **${fmt(whatTrue2R.empiricalBreakevenPrecision * 100, 1)}%**; precision needed for PF = 1.5 is ${fmt(whatTrue2R.precisionForPF15 * 100, 1)}%, for PF = 2 is **${fmt(whatTrue2R.precisionForPF2 * 100, 1)}%**. GC base precision at 2R is ${fmt(pi2R * 100, 1)}% (${W2R}/${N}); extended-arena base precision is ${fmt(arenaOracle.basePrecision2R * 100, 1)}% (${arenaWins2R}/${arenaN}).
- A true 80% win rate at 2R implies PF ≈ 8.0 gross; at observed GC sizes PF ≈ ${fmt(whatTrue2R.impliedPFat80ObservedSizes, 1)} and expectancy ≈ ${fmt(whatTrue2R.expectancyAt80ObservedSizes, 2)}R/trade. That is the size of the claim the milestone makes.
- GC-only: coverage needed for 30 trades is ${fmt(cov30 * 100, 1)}% of ${N}; maximum precision at that coverage under perfect ranking is ${fmt(whatTrue2R.maxPrecisionAtCov30PerfectRanking * 100, 1)}% — **no AUC reaches 80% at 2R on the GC pool**. Observed 2R tail slope (40%→100%): v4.1 ${fmt(slope2R_v41.slope, 2)} (top-40% money precision ${fmt(slope2R_v41.p40 * 100, 1)}%), extrapolated ≈ ${fmt(slope2R_v41.precAtCov30 * 100, 1)}% at ${fmt(cov30 * 100, 0)}% coverage${slope2R_ALL ? `; ALL slope ${fmt(slope2R_ALL.slope, 2)}, extrapolated ≈ ${fmt(slope2R_ALL.precAtCov30 * 100, 1)}%` : ""}; shortfall to 80%: ${fmt(whatTrue2R.shortfallAtCov30 * 100, 1)} points.
- Extended arena: coverage needed for 30 trades is ${fmt(30 / arenaN * 100, 1)}% of ${arenaN}; perfect-ranking ceiling ${fmt(arenaOracle.maxWinRateAt30 * 100, 1)}%. Binormal AUC needed for 80% precision at that coverage (arena base precision ${fmt(arenaOracle.basePrecision2R * 100, 1)}%): ${(() => { const d = binormalDForPrecision(30 / arenaN, arenaOracle.basePrecision2R, 0.8); return d === null ? "unreachable" : fmt(normCdf(d / Math.SQRT2), 2); })()}. GC-only expansion scenarios (binormal, GC base precision): ${binormalScenarios2R.map((s) => `${s.candidates} candidates: AUC needed ${s.aucNeeded === null ? "unreachable" : fmt(s.aucNeeded, 2)}`).join("; ")}.
- At 1R (sensitivity): empirical break-even ${fmt(whatTrue.empiricalBreakevenPrecision * 100, 1)}% at observed sizes; perfect-ranking ceiling ${fmt(Math.min(1, pi / cov30) * 100, 1)}% at ${fmt(cov30 * 100, 0)}% coverage.

## Sensitivity: 1R / 1.5R tables (v4.1 comparability, GC-only)

1R-trained @tau at 1R, 1.5R outcomes under the same selection, and 1R-trained selection applied to 2R outcomes (transfer sensitivity, as v4 did for 1.5R):

| Variant | AUC (1R) | Win rate @tau 1R (95% CI) | Trades | PF | Exp (R) | 1.5R outcomes win/PF/exp (trades) | 1R-trained → 2R outcomes win/PF/exp (trades) |
| --- | --- | --- | --- | --- | --- | --- | --- |
${variantRows1R}
| Unfiltered | — | ${fmt(unfiltered.winRate * 100)}% [${fmt(unfiltered.winRateCI95[0] * 100, 0)}–${fmt(unfiltered.winRateCI95[1] * 100, 0)}] | ${unfiltered.trades} | ${fmt(unfiltered.profitFactor, 2)} | ${fmt(unfiltered.expectancyR, 3)} | ${fmt(unfiltered15.winRate * 100)}% / ${fmt(unfiltered15.profitFactor, 2)} / ${fmt(unfiltered15.expectancyR, 3)} (${unfiltered15.trades}) | ${fmt(unfiltered2R.winRate * 100)}% / ${fmt(unfiltered2R.profitFactor, 2)} / ${fmt(unfiltered2R.expectancyR, 3)} (${unfiltered2R.trades}) |

### Precision–coverage at 1R (GC-only, descriptive)

Primary (v) ALL, 1R-trained:
| Coverage | Candidates | Label precision | Money precision | Trades | Win rate | PF | Exp (R) |
| --- | --- | --- | --- | --- | --- | --- | --- |
${covTable(primary.coverage)}

(i) v4.1 pooled (V5 vectors), 1R-trained:
| Coverage | Candidates | Label precision | Money precision | Trades | Win rate | PF | Exp (R) |
| --- | --- | --- | --- | --- | --- | --- | --- |
${covTable(variantResults.v41.coverage)}

## PAXG label-cost sensitivity (variant vi)

Token-gold training labels at own costs (primary) vs GC costs (vi): PAXG base (1R) own-cost ${tokenBaseStats.paxgOwnCosts ? `${fmt(tokenBaseStats.paxgOwnCosts.labelWinRate * 100, 1)}% / ${fmt(tokenBaseStats.paxgOwnCosts.expectancyR, 3)}R` : "—"} (${paxgBuild.events.length} events) vs GC-cost ${tokenBaseStats.paxgGcCosts ? `${fmt(tokenBaseStats.paxgGcCosts.labelWinRate * 100, 1)}% / ${fmt(tokenBaseStats.paxgGcCosts.expectancyR, 3)}R` : "—"} (${paxgGcBuild.events.length} events; candidate counts differ slightly because slipped-entry validity depends on the slippage assumption); at 2R own-cost ${tokenBaseStats.paxgOwnCosts2R ? `${fmt(tokenBaseStats.paxgOwnCosts2R.labelWinRate * 100, 1)}% / ${fmt(tokenBaseStats.paxgOwnCosts2R.expectancyR, 3)}R` : "—"} vs GC-cost ${tokenBaseStats.paxgGcCosts2R ? `${fmt(tokenBaseStats.paxgGcCosts2R.labelWinRate * 100, 1)}% / ${fmt(tokenBaseStats.paxgGcCosts2R.expectancyR, 3)}R` : "—"}. Label flips own→GC costs: 1R ${paxgLabelFlips.flips1R}/${paxgLabelFlips.compared}, 2R ${paxgLabelFlips.flips2R}/${paxgLabelFlips.compared}${xaut1h ? `; XAUT 1R ${xautLabelFlips.flips1R}/${xautLabelFlips.compared}, 2R ${xautLabelFlips.flips2R}/${xautLabelFlips.compared}` : ""}. GC reference base (1R): ${fmt(pi * 100, 1)}% / ${fmt(unfiltered.expectancyR, 3)}R. Variant (vi) vs (v) on GC @2R: AUC ${fmt(variantResults.ALLgcPaxg?.auc2R, 3)} vs ${fmt(primary.auc2R, 3)}; @tau ${variantResults.ALLgcPaxg ? `${fmt(variantResults.ALLgcPaxg.atTau2R.winRate * 100)}%/${variantResults.ALLgcPaxg.atTau2R.trades}/PF ${fmt(variantResults.ALLgcPaxg.atTau2R.profitFactor, 2)}` : "—"} vs ${fmt(primary.atTau2R.winRate * 100)}%/${primary.atTau2R.trades}/PF ${fmt(primary.atTau2R.profitFactor, 2)}. Arena PAXG outcomes always use own costs (real trading costs).

## Spot-transfer arena row (long-gold instrument, descriptive)

${transfer.available ? `Variant (v) ALL 2R-trained fold models scored the long-gold instrument's (${transfer.instrument}) own test-window FVG candidates at 2R: ${transfer.candidates} candidates, base win rate ${fmt(transfer.candidateStats.labelWinRate * 100, 1)}%, AUC ${fmt(transfer.auc, 3)}, unfiltered ${fmt(transfer.unfiltered.winRate * 100)}% / PF ${fmt(transfer.unfiltered.profitFactor, 2)} / ${fmt(transfer.unfiltered.expectancyR, 3)}R (${transfer.unfiltered.trades} trades), @tau ${fmt(transfer.atTau.winRate * 100)}% / PF ${fmt(transfer.atTau.profitFactor, 2)} / ${fmt(transfer.atTau.expectancyR, 3)}R (${transfer.atTau.trades} trades). Descriptive only — same underlying gold price action, different instrument/costs; never used for milestone verdicts.` : `Not available: ${transfer.note}.`}

## Methodology notes

- Event building: \`engine/events-v5.mjs\` generalises v4's gold FVG builder (\`buildFvgEventsForSeries\`, frozen FVG-study parameters, fvg-v5 \`buildFvgContext\`/\`entryTouchIdx\`/\`bracketTrade\`); on GC 1h its 1R outcomes reproduce v4 \`buildGoldFvgEvents\` event-for-event (ids, labels, rNet, feature prefixes — asserted in \`test-v5.mjs\`). v4 crypto and gold A/C builders are imported unchanged; their vectors gain the 7 appended one-hots (zero for v4 families). Each FVG event stores 1R/1.5R/2R outcomes from one bracket geometry (same slipped entry and stop; target = entry ± k·risk) plus a \`geom\` record; tests assert target prices, label = (rNet > 0) at every geometry, exact barrier nesting (2R TP ⇒ 1.5R TP ⇒ 1R TP), exitIdx non-decreasing in R, labelEndIdx = formation+45 (1h), and label monotonicity (exact on GC-cost families; token-venue exceptions only where round-trip cost >= the smaller target).
- The reproduction gate trains on V4-sliced vectors because the GBDT's per-node feature subsampling draws depend on feature count: 7 constant-zero features would otherwise perturb the v4.1 numbers with pure sampling noise. All v5 variants train on full V5 vectors, so variant deltas vs (i) are controlled.
- Tau is tuned on the inner-OOF **goldFVG** subset only (as v4.1), with 2R outcomes for the headline — the traded population is unchanged even when the pool contains PAXG/15m/long events; the same fold tau is applied to arena token candidates (transfer scoring, selection-clean). Inner OOF folds split the (larger) training pool by event-time quantiles under the same labelEnd purge, so OOF composition shifts with pool size; that is part of the "more data" treatment, disclosed here.
- 2R training swaps only FVG-family labels to 2R; crypto keeps 1.5R-geometry labels (v4 convention, disclosed — moving crypto to 2R would break the v4.1 reproduction) and gold A/C labels are already 2R geometry. Pools are identical across geometries.
- 15m semantics: ATR/features/sweep windows keep candle-count meanings (ret24 = 6h on 15m vs 24h on 1h; sweep lookback 14 bars = 3.5h). Only wall-clock quantities were rescaled (time stop 96, max age 80, gap skip 30min, label horizon formation+(80+1+96) bars). FVG detection skips patterns spanning > 30min gaps on 15m (2h on 1h).
- Long-GC dedupe: if the long file is GC-extended, only pre-GC-1h-history events are additions; if it is a non-GC instrument, all its events are training-only additions and its test-window events are scored only in the spot-transfer row (purge still governs which folds they may train).
- PAXG/XAUT labels use 0.15%/side costs (primary); variant (vi) relabels token training events at GC costs (0.04%/side) including the costRapprox feature. Arena token outcomes always use own costs. The model sees costRapprox and the asset one-hots, so it can discount venue effects — whether it does so usefully is what the AUC deltas measure.
- Multi-seed: primary variant only, seeds {${SEEDS.join(", ")}} (same seed drives GBDT subsampling in inner and final fits); other variants single-seed 42, labelled as such. Paired bootstrap resamples GC candidates (both models scored on identical resamples). Arena CIs resample whole fold blocks (GC+token together) to preserve cross-instrument correlation.

## Disclosures and honest caveats

- **(a) FVG family/geometry selection contamination:** the MSS+disp FVG family and its 1R geometry were selected by the FVG study on overlapping data — 31 of the 37 GC test candidates' formation candles lie inside FVG-study test folds. Reported levels (62.2% unfiltered, 68.8% v4.1) are plausibly optimistic by a few points; variant *deltas* are less affected because all variants share the same candidates.
- **(b) 2R headline geometry is user-specified post-v4** (1:2 risk:reward milestone), adopted before the v5 run was finalised; 1R/1.5R retained as sensitivity with the v4.1 gate intact. 80% at 2R (PF ≈ 8 gross) is a far stronger claim than 80% at 1R (PF ≈ 4 gross) — judge 2R rows by PF/expectancy alongside win rate.
- **(c) GC 4h aggregation** (ict-xau \`aggregate4h\`, used for HTF context) keeps partial buckets with >= 2 candles (488 of 2863 buckets) — kept for v4.1 comparability; it uses no future information, but the HTF close in partial buckets may be stale relative to a complete 4h close.
- **(d) Platt calibration and tau share the inner-OOF pool** (v4 convention): mild within-train optimism in tau selection; test folds remain untouched.
- **(e) PAXG distribution shift:** PAXG MSS+disp base is ${tokenBaseStats.paxgGcCosts ? `${fmt(tokenBaseStats.paxgGcCosts.labelWinRate * 100, 1)}% / ${fmt(tokenBaseStats.paxgGcCosts.expectancyR, 3)}R at GC costs` : "—"}, ${tokenBaseStats.paxgOwnCosts ? `${fmt(tokenBaseStats.paxgOwnCosts.labelWinRate * 100, 1)}% / ${fmt(tokenBaseStats.paxgOwnCosts.expectancyR, 3)}R at own costs` : "—"} (${paxgBuild.events.length} events) vs GC ${fmt(pi * 100, 1)}% / ${fmt(unfiltered.expectancyR, 3)}R. Pooling PAXG is a hypothesis; the GC-only ablation (variant (ii) vs (iv), and (v) vs (vi)) decides whether it helps GC ranking. **15m token cost drag is severe:** ${Object.entries(m15Stats).map(([f, s]) => `${f}: ${s.events} events, win ${fmt(s.labelWinRate1R * 100, 1)}%@1R / ${fmt(s.labelWinRate2R * 100, 1)}%@2R, exp ${fmt(s.expectancy1R, 3)}R@1R, mean TP drag ${fmt(s.meanTpDrag1R, 2)}R (${fmt((s.tpLabelLossShare ?? 0) * 100, 0)}% of 1R target-hits still lose money after costs)`).join("; ")}. At 15m ATR scale the 0.15%/side token cost often exceeds the 1R target, so token-15m labels are substantially cost artifacts — a concrete mechanism by which 15m pooling can inject label noise rather than ranking signal.
- **Inventory bounds:** GC-only 80%@30trades is infeasible at both geometries (ceilings ${fmt(oracleBound.maxWinRateAt30Trades * 100, 1)}% at 1R, ${fmt(oracleBound2R.maxWinRateAt30Trades * 100, 1)}% at 2R). The extended arena removes the arithmetic barrier but adds instrument-transfer assumptions; its pooled n=${arenaN} is NOT ${arenaN} independent observations (GC/PAXG correlation; fold-block CIs reported).
- **Proxy/instrument differences:** GC=F futures ≠ spot XAUUSD (basis, rolls, halts) ≠ PAXG/XAUT tokenized gold (24/7 trading, venue fees/spreads, premium/discount to spot, thinner books, weekend price discovery that GC never sees). The FVG study found the A-chain edge did **not** transfer to PAXG (-0.667R); v5's PAXG additions carry the same transfer risk inside the training pool, and arena PAXG scoring measures it directly.
- **Training-only transfer risk:** one-hots let the model separate families, but GBDT splits on shared features can still import venue-specific patterns (e.g., PAXG weekend behaviour) into GC scoring. AUC deltas, not intentions, are the evidence.
- **15m usable history:** GC-15m is short (${(() => { const g = m15Series.find((s) => s.asset === "GC"); return g ? `${g.file}: ${g.candleCount} candles, ${new Date(g.candles[0].openTime).toISOString().slice(0, 10)} → ${new Date(g.candles[g.candles.length - 1].openTime).toISOString().slice(0, 10)}` : "absent"; })()}) and contributes 0 train-eligible events under the purge; token 15m history is long (${m15Series.filter((s) => s.asset !== "GC").map((s) => `${s.file}: ${s.candleCount} candles`).join(", ") || "none"}) but its labels are cost-dominated (disclosure (e)). Built 15m counts overstate usable GC-relevant training data; train-eligible counts per fold are tabled above.
- **Power:** n=${N} GC candidates gives ~${fmt(powerNote.powerAtN37 * 100, 0)}% power for ΔAUC 0.08; null AUC deltas are uninformative, not evidence of no effect. Win-rate CIs span ~30 points.
- Index-based features treat gappy series as contiguous (v3/v4 convention). Backtest fills assume next-open execution with fixed slippage; barrier fills assume intrabar achievability (SL-first).
- Geometries and milestones were fixed before running; all tuning on inner OOF only. Paper trading only; nothing here is a recommendation to trade.

Reproduce: \`node benchmark-v5.mjs\` (data auto-detected in \`data/\`; event builds cached in \`/tmp/v5-cache\` by file hash). Tests: \`node test-v5.mjs\`. Machine-readable results: \`model/benchmark-v5-results.json\`.
`;

writeFileSync(join(here, "BENCHMARK-V5.md"), md);
writeFileSync(join(here, "model/benchmark-v5-results.json"), JSON.stringify({
  generatedAt: new Date().toISOString(),
  protocol: { testStart0: new Date(TEST_START0).toISOString(), testEnd: new Date(TEST_END).toISOString(), folds: 5, scoredFamily: "GC 1h goldFVG (v4.1 set)", scoredCandidates: N, scoredWins1R: W, scoredWins2R: W2R, headlineGeometry: "2R", primaryVariant: PRIMARY_VARIANT, seeds: SEEDS, featureCount: FEATURE_NAMES_V5.length },
  dataInventory, additionsSummary,
  eventBuilds: {
    goldFvg: goldFvgBuild.accounting, long: longAccounting, longBuilt: longEventsAll.length, longAdditions: longAdditions.length,
    paxg: paxgBuild.accounting, xaut: xautBuild.accounting, m15: m15Builds, m15Stats, crypto: cryptoEvents.length,
    paxgLabelFlips, xautLabelFlips, tokenBaseStats,
  },
  reproduction: { ...reproCheck, repro2R: { auc: repro.auc2R, atTau: repro.atTau2R }, v41FullVectors: { auc: variantResults.v41.auc, atTau: variantResults.v41.atTau, auc2R: variantResults.v41.auc2R, atTau2R: variantResults.v41.atTau2R } },
  unfiltered, unfiltered15, unfiltered2R, candidateStats: candStats, candidateStats2R: candStats2R,
  variants: variantResults,
  primaryMultiSeed,
  arena: {
    oracle: arenaOracle,
    perVariant: Object.fromEntries(Object.entries(arena2R).map(([k, a]) => [k, { aucGc: a.aucGc, aucToken: a.aucToken, aucPooled: a.aucPooled, gcAtTau: a.gcAtTau, tokenAtTau: a.tokenAtTau, tokenUnfiltered: a.tokenUnfiltered, pooledAtTau: a.pooledAtTau, pooledUnfiltered: a.pooledUnfiltered, tokenCandidates: a.tokenCandidates }])),
    primary1R: { aucPooled: arena1Rprimary.aucPooled, pooledAtTau: arena1Rprimary.pooledAtTau },
    bootstrap: arenaBootstrap,
    milestones: { m80: { hit: arenaM80.hit, closest: arenaM80.closest?.name || null }, m90: { hit: arenaM90.hit, closest: arenaM90.closest?.name || null } },
    frontier: { maxPrecisionPFge1: arenaFrontier.maxPrecisionPFge1?.name || null, maxPFwinGe80: arenaFrontier.maxPFwinGe80?.name || null, maxExpectancy: arenaFrontier.maxExpectancy?.name || null },
  },
  milestones: {
    gcOnlyHeadline2R: { feasible: false, oracleMaxWinRateAt30: oracleBound2R.maxWinRateAt30Trades, m80: { hit: m80.hit, closest: m80.closest?.name || null }, m90: { hit: m90.hit, closest: m90.closest?.name || null } },
    sensitivity1R: { m80: { hit: m80_1R.hit, closest: m80_1R.closest?.name || null }, m90: { hit: m90_1R.hit, closest: m90_1R.closest?.name || null } },
    sensitivity15R: { m80: { hit: m80_15.hit, closest: m80_15.closest?.name || null } },
  },
  frontier2R: { maxPrecisionPFge1: frontier.maxPrecisionPFge1?.name || null, maxPFwinGe80: frontier.maxPFwinGe80?.name || null, maxExpectancy: frontier.maxExpectancy?.name || null },
  frontier1R: { maxPrecisionPFge1: frontier1R.maxPrecisionPFge1?.name || null, maxPFwinGe80: frontier1R.maxPFwinGe80?.name || null, maxExpectancy: frontier1R.maxExpectancy?.name || null },
  pairedComparison: { at1R: paired1R, at2R: paired2R, power: powerNote },
  oracleBound, oracleBound2R, whatWouldHaveToBeTrue: whatTrue, whatWouldHaveToBeTrue2R: whatTrue2R, transfer,
  scoredIds,
}, null, 2));

log("BENCHMARK-V5.md written");
console.log("\n=== REPRODUCTION (1R gate) ===");
console.log(`reproV4: WR=${fmt(repro.atTau.winRate * 100)}% trades=${repro.atTau.trades} PF=${fmt(repro.atTau.profitFactor, 2)} exp=${fmt(repro.atTau.expectancyR, 3)}R AUC=${fmt(repro.auc, 3)} -> ${reproCheck.pass ? "PASS" : "FAIL"} | 2R ref: AUC=${fmt(repro.auc2R, 3)} WR=${fmt(repro.atTau2R.winRate * 100)}% tr=${repro.atTau2R.trades} PF=${fmt(repro.atTau2R.profitFactor, 2)} exp=${fmt(repro.atTau2R.expectancyR, 3)}R (audit 0.467/41.4%/29/1.22/+0.139R)`);
console.log("\n=== PRIMARY (v) ALL @2R ===");
console.log(`GC: AUC=${fmt(primary.auc2R, 3)} (multi-seed ${msd(primaryMultiSeed.auc2R)}) @tau WR=${fmt(primary.atTau2R.winRate * 100)}% tr=${primary.atTau2R.trades} PF=${fmt(primary.atTau2R.profitFactor, 2)} exp=${fmt(primary.atTau2R.expectancyR, 3)}R`);
console.log(`Arena pooled: AUC=${fmt(primaryArena.aucPooled, 3)} (gc ${fmt(primaryArena.aucGc, 3)} token ${fmt(primaryArena.aucToken, 3)}) @tau WR=${fmt(primaryArena.pooledAtTau.winRate * 100)}% tr=${primaryArena.pooledAtTau.trades} PF=${fmt(primaryArena.pooledAtTau.profitFactor, 2)} exp=${fmt(primaryArena.pooledAtTau.expectancyR, 3)}R`);
console.log("\n=== VARIANTS @2R (GC) ===");
for (const v of VARIANTS) {
  const r = variantResults[v.name];
  if (!r.available) { console.log(`${v.name}: DID NOT RUN (missing ${v.missingAdditions.join(",")})`); continue; }
  const a = arena2R[v.name];
  console.log(`${v.name}: AUC2R=${fmt(r.auc2R, 3)} WR=${fmt(r.atTau2R.winRate * 100)}% tr=${r.atTau2R.trades} PF=${fmt(r.atTau2R.profitFactor, 2)} exp=${fmt(r.atTau2R.expectancyR, 3)}R${a ? ` | arena pooled WR=${fmt(a.pooledAtTau.winRate * 100)}% tr=${a.pooledAtTau.trades} PF=${fmt(a.pooledAtTau.profitFactor, 2)} exp=${fmt(a.pooledAtTau.expectancyR, 3)}R AUCpool=${fmt(a.aucPooled, 3)}` : " | arena n/a (gate variant)"}`);
}
console.log("\n=== MILESTONES ===");
console.log(`ARENA 80%@2R: ${arenaM80.hit.length ? "HIT " + arenaM80.hit.join(",") : "NOT HIT"} (oracle ${fmt(arenaOracle.maxWinRateAt30 * 100, 1)}%; closest ${arenaM80.closest ? `${arenaM80.closest.name} ${fmt(arenaM80.closest.winRate * 100)}%/${arenaM80.closest.trades}tr PF${fmt(arenaM80.closest.profitFactor, 2)}` : "none"})`);
console.log(`ARENA 90%@2R: ${arenaM90.hit.length ? "HIT " + arenaM90.hit.join(",") : "NOT HIT"}`);
console.log(`GC-only 80%@2R: NOT HIT — infeasible by construction (oracle ${fmt(oracleBound2R.maxWinRateAt30Trades * 100, 1)}%)`);
console.log(`Paired ΔAUC 2R: ${paired2R.diff >= 0 ? "+" : ""}${fmt(paired2R.diff, 3)} CI[${fmt(paired2R.ci95[0], 3)},${fmt(paired2R.ci95[1], 3)}] P=${fmt(paired2R.pDiffGt0, 2)} | 1R: ${paired1R.diff >= 0 ? "+" : ""}${fmt(paired1R.diff, 3)} CI[${fmt(paired1R.ci95[0], 3)},${fmt(paired1R.ci95[1], 3)}]`);
console.log(`Transfer (spot): ${transfer.available ? `AUC2R=${fmt(transfer.auc, 3)} @tau WR=${fmt(transfer.atTau.winRate * 100)}% tr=${transfer.atTau.trades} PF=${fmt(transfer.atTau.profitFactor, 2)}` : transfer.note}`);
