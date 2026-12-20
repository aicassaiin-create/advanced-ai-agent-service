// Tests v5: generalized FVG builder == v4 builder on GC; 2R geometry
// invariants (target prices, label==sign(rNet), barrier nesting, exitIdx
// monotonicity, labelEndIdx); 15m truncation invariance; purge/leakage
// across variants and arenas; scored-ID equality vs v4.1; feature-vector
// integrity; v4.1 reproduction gate (1R) + audit 2R reference;
// shuffled-label AUC sanity; PAXG GC-cost label sensitivity sanity.
import { readFileSync, readdirSync, existsSync } from "node:fs";
import { join } from "node:path";
import {
  buildCryptoEvents, buildGoldSeriesContext, buildGoldEvents, buildGoldFvgEvents,
  tuneGoldParams, FEATURE_NAMES_V4, GOLD_COST_PER_SIDE,
} from "./engine/events-v4.mjs";
import {
  FEATURE_NAMES_V5, V4_LEN, buildGoldFvgEventsV5, buildFvgEventsForSeries,
  build15mSeriesContext, htfBias15mFrom1h, aggregate15mTo1h, extendToV5,
  PAXG_COSTS, PAXG_COST_PER_SIDE, FVG15_TIME_STOP, FVG15_MAX_AGE, FVG15_MAX_GAP_MS,
  hashFile, cachedJson,
} from "./engine/events-v5.mjs";
import { GC_COSTS } from "./engine/fvg-v5.mjs";
import {
  makeGlobalTimeFolds, trainMetaV4, predictMetaV4, tuneTau, aucScore, fvgPortfolio, portfolioMetrics,
} from "./engine/meta-v4.mjs";
import { mulberry32 } from "./engine/model-v2.mjs";

let pass = 0, fail = 0;
function check(name, cond) {
  if (cond) { pass++; console.log(`PASS ${name}`); }
  else { fail++; console.log(`FAIL ${name}`); }
}
const dataDir = new URL("data/", import.meta.url).pathname;
const load = (f) => JSON.parse(readFileSync(join(dataDir, f), "utf8"));
const H = 3600000;
const TEST_START0 = Date.UTC(2025, 6, 1), TEST_END = Date.UTC(2026, 11, 20);

const gc = load("GC-1h.json");
const GC = gc.candles;
const gcHash = hashFile(join(dataDir, "GC-1h.json"));
const gcCtx = buildGoldSeriesContext(GC);

// ---------- (a) generalized builder == v4 builder on GC ----------
const v4 = buildGoldFvgEvents(GC, gcCtx);
const v5 = buildGoldFvgEventsV5(GC, gcCtx);
check("GC FVG event counts equal", v4.events.length === v5.events.length && v5.events.length > 20);
check("GC FVG accounting equal", JSON.stringify(v4.accounting) === JSON.stringify(v5.accounting));
{
  const m4 = new Map(v4.events.map((e) => [e.id, e]));
  let ok = true;
  for (const e of v5.events) {
    const o = m4.get(e.id);
    if (!o) { ok = false; break; }
    if (o.outcome.label !== e.outcome.label || Math.abs(o.outcome.rNet - e.outcome.rNet) > 1e-9) { ok = false; break; }
    if (o.outcome15.label !== e.outcome15.label || Math.abs(o.outcome15.rNet - e.outcome15.rNet) > 1e-9) { ok = false; break; }
    if (JSON.stringify(o.x) !== JSON.stringify(e.x.slice(0, V4_LEN))) { ok = false; break; }
    if (o.decisionTime !== e.decisionTime || o.entryIdx !== e.entryIdx || o.exitIdx !== e.exitIdx || o.labelEndTime !== e.labelEndTime) { ok = false; break; }
  }
  check("generalized builder == v4 builder on GC (ids/labels/rNet/x-prefix)", ok);
}
check("FEATURE_NAMES_V5 = V4 + 7 appended", FEATURE_NAMES_V5.length === V4_LEN + 7 && FEATURE_NAMES_V4.every((n, i) => FEATURE_NAMES_V5[i] === n));

// ---------- discovery (mirror benchmark) ----------
function inferMs(candles) {
  const d = [];
  for (let i = 1; i < Math.min(candles.length, 200); i++) d.push(candles[i].openTime - candles[i - 1].openTime);
  d.sort((a, b) => a - b);
  return d[Math.floor(d.length / 2)];
}
const V4_FILES = new Set(["GC-1h.json", "BTC-USD-1h-3y.json", "ETH-USD-1h-3y.json", "BTC-USD-1h-real.json", "BTCUSDT-1h.json"]);
const discovered = [];
for (const f of readdirSync(dataDir).filter((x) => x.endsWith(".json")).sort()) {
  if (V4_FILES.has(f)) continue;
  const j = load(f);
  if (!j.candles || j.candles.length <= 100) continue;
  const sym = String(j.symbol || f).toUpperCase(), lab = String(j.label || "").toUpperCase();
  const ms = inferMs(j.candles);
  // Mirror benchmark-v5 classifySeries exactly: unknown intervals (e.g. 5m
  // series added by later workstreams) are skipped, never defaulted to 1h.
  const tf = j.interval === "15m" || ms === 900000 ? "15m" : j.interval === "1h" || ms === 3600000 ? "1h" : null;
  if (!tf) continue;
  let asset = null;
  if (sym.includes("PAXG")) asset = "PAXG"; else if (sym.includes("XAUT")) asset = "XAUT";
  else if (sym.includes("GC") || lab.includes("COMEX")) asset = "GC"; else if (sym.includes("XAU")) asset = "XAU";
  if (asset) discovered.push({ file: f, asset, tf, candles: j.candles, hash: hashFile(join(dataDir, f)) });
}
const pick = (asset, tf) => discovered.filter((s) => s.asset === asset && s.tf === tf).sort((a, b) => b.candles.length - a.candles.length)[0] || null;
const paxg1h = pick("PAXG", "1h"), xaut1h = pick("XAUT", "1h");
const longSeries = discovered.filter((s) => s.tf === "1h" && (s.asset === "GC" || s.asset === "XAU")).sort((a, b) => b.candles.length - a.candles.length)[0] || null;
const gc15 = pick("GC", "15m"), paxg15 = pick("PAXG", "15m");

// ---------- builds for all families ----------
function buildToken(series, asset, source, costs, costPerSideTotal, tag) {
  if (!series) return { events: [], accounting: null };
  return cachedJson(`fvg-${asset}-1h-${tag}-${series.hash}-v5r3`, () => {
    const ctx = buildGoldSeriesContext(series.candles);
    return buildFvgEventsForSeries(series.candles, ctx, { asset, tf: "1h", source, costs, costPerSideTotal, family: "paxg", seriesTag: series.file, trainingOnly: true, scoredFamily: false });
  });
}
const paxgOwn = buildToken(paxg1h, "PAXG", "paxgFVG", PAXG_COSTS, PAXG_COST_PER_SIDE, "");
const paxgGc = buildToken(paxg1h, "PAXG", "paxgFVG", GC_COSTS, GOLD_COST_PER_SIDE, "gccost-");
const xautOwn = buildToken(xaut1h, "XAUT", "xauFVG", PAXG_COSTS, PAXG_COST_PER_SIDE, "");
let longBuild = { events: [] };
if (longSeries) {
  const isGC = longSeries.asset === "GC";
  longBuild = cachedJson(`fvg-long-${longSeries.hash}-v5r3`, () => {
    const ctx = buildGoldSeriesContext(longSeries.candles);
    return buildFvgEventsForSeries(longSeries.candles, ctx, { asset: isGC ? "GC" : "XAU", tf: "1h", source: isGC ? "goldFVG" : "xauFVG", costs: GC_COSTS, costPerSideTotal: GOLD_COST_PER_SIDE, family: "long", seriesTag: longSeries.file, trainingOnly: true, scoredFamily: false });
  });
}
function build15(series, companion) {
  if (!series) return { events: [] };
  const isToken = series.asset === "PAXG" || series.asset === "XAUT";
  const source = series.asset === "PAXG" ? "paxgFVG" : series.asset === "GC" ? "goldFVG15m" : "xauFVG";
  return cachedJson(`fvg-${series.asset}-15m-${series.hash}-v5r3`, () => {
    const ctx = build15mSeriesContext(series.candles, companion);
    const bias = htfBias15mFrom1h(series.candles, companion);
    return buildFvgEventsForSeries(series.candles, ctx, {
      asset: series.asset, tf: "15m", source, costs: isToken ? PAXG_COSTS : GC_COSTS,
      costPerSideTotal: isToken ? PAXG_COST_PER_SIDE : GOLD_COST_PER_SIDE,
      timeStop: FVG15_TIME_STOP, maxAge: FVG15_MAX_AGE, barMs: 900000, maxGapMs: FVG15_MAX_GAP_MS,
      family: "m15", seriesTag: series.file, trainingOnly: true, scoredFamily: false, htfBiasOverride: bias,
    });
  });
}
const gc15Build = build15(gc15, GC);
const paxg15Build = build15(paxg15, paxg1h ? paxg1h.candles : (paxg15 ? aggregate15mTo1h(paxg15.candles) : []));

const cryptoBtc = cachedJson(`crypto-BTC-${hashFile(join(dataDir, "BTC-USD-1h-3y.json"))}`, () => buildCryptoEvents("BTC", load("BTC-USD-1h-3y.json").candles));
const cryptoEth = cachedJson(`crypto-ETH-${hashFile(join(dataDir, "ETH-USD-1h-3y.json"))}`, () => buildCryptoEvents("ETH", load("ETH-USD-1h-3y.json").candles));
const cryptoEvents = [...cryptoBtc.events, ...cryptoEth.events].map((e) => extendToV5(e, { family: "crypto", seriesTag: `${e.asset}-1h-3y` }));
const fixedParams = { A: { p: { dispK: 1.5, fvgMinAtr: 0.1, fractalN: 2, targetMode: "2R" } }, C: { p: { dispK: 1.5, fvgMinAtr: 0.1, fractalN: 2, targetMode: "2R" } } };
const goldAC = buildGoldEvents(GC, gcCtx, fixedParams).events.map((e) => extendToV5(e, { family: e.source === "goldA" ? "goldA" : "goldC", seriesTag: "GC-1h" }));
const goldFvgEvents = v5.events;
const longAdditions = longSeries && longSeries.asset === "GC" ? longBuild.events.filter((e) => e.decisionTime < GC[0].openTime) : longBuild.events;
const m15Additions = [...gc15Build.events, ...paxg15Build.events];
const paxgAdditions = [...paxgOwn.events, ...xautOwn.events];

const allFamilies = [
  ["GC FVG (scored)", goldFvgEvents, GC], ["PAXG", paxgOwn.events, paxg1h?.candles], ["PAXG-GCcost", paxgGc.events, paxg1h?.candles],
  ["XAUT", xautOwn.events, xaut1h?.candles], ["long", longBuild.events, longSeries?.candles],
  ["GC15", gc15Build.events, gc15?.candles], ["PAXG15", paxg15Build.events, paxg15?.candles],
];

// ---------- 2R geometry invariants (every FVG family) ----------
for (const [name, evs, candles] of allFamilies) {
  if (!evs.length) { console.log(`SKIP ${name} invariants (no events)`); continue; }
  const isToken = name.startsWith("PAXG") && !name.includes("GCcost") || name === "XAUT";
  let geomOk = true, labelSignOk = true, tpOk = true, exitMonoOk = true, labelMonoBad = 0, labelMonoExplained = 0, labelEndOk = true;
  const barMs = evs[0].tf === "15m" ? 900000 : H;
  const horizon = evs[0].tf === "15m" ? FVG15_MAX_AGE + 1 + FVG15_TIME_STOP : 45;
  for (const e of evs) {
    const g = e.geom;
    if (!g) { geomOk = false; break; }
    const tol = 1e-9 * Math.max(1, g.risk);
    if (Math.abs(g.target2R - (g.entry + e.side * 2 * g.risk)) > tol) geomOk = false;
    if (Math.abs(g.target1R - (g.entry + e.side * 1 * g.risk)) > tol) geomOk = false;
    if (Math.abs(g.target15R - (g.entry + e.side * 1.5 * g.risk)) > tol) geomOk = false;
    if (Math.abs(g.risk - Math.abs(g.entry - g.stopPrice)) > tol) geomOk = false;
    for (const o of [e.outcome, e.outcome15, e.outcome2R]) if (o.label !== (o.rNet > 0 ? 1 : 0)) labelSignOk = false;
    if (e.outcome2R.exitReason === "tp" && e.outcome15.exitReason !== "tp") tpOk = false;
    if (e.outcome15.exitReason === "tp" && e.outcome.exitReason !== "tp") tpOk = false;
    if (!(e.outcome.exitIdx <= e.outcome15.exitIdx && e.outcome15.exitIdx <= e.outcome2R.exitIdx)) exitMonoOk = false;
    if (!(e.outcome2R.label <= e.outcome15.label && e.outcome15.label <= e.outcome.label)) {
      labelMonoBad++;
      // Structural explanation: a larger-geometry win with a smaller-geometry
      // loss requires the smaller target to have been REACHED (exitReason tp)
      // with total cost drag (slippage + fees, = k - rNet at TP) >= k.
      // Stop/time exits at the smaller geometry would contradict barrier
      // nesting (asserted separately) or imply identical rNet.
      const drag = (o, k) => k - o.rNet;
      const explained = (e.outcome15.label < e.outcome2R.label && e.outcome15.exitReason === "tp" && drag(e.outcome15, 1.5) >= 1.5) ||
        (e.outcome.label < e.outcome15.label && e.outcome.exitReason === "tp" && drag(e.outcome, 1) >= 1) ||
        (e.outcome.label < e.outcome2R.label && e.outcome.exitReason === "tp" && drag(e.outcome, 1) >= 1);
      if (explained) labelMonoExplained++;
    }
    if (candles) {
      const expected = candles[Math.min(candles.length - 1, e.signalIdx + horizon)].openTime + barMs;
      if (e.labelEndTime !== expected) labelEndOk = false;
    }
  }
  check(`${name}: 2R target = entry ± 2*risk (all geometries)`, geomOk);
  check(`${name}: label == (rNet>0) at 1R/1.5R/2R`, labelSignOk);
  check(`${name}: barrier nesting 2R TP => 1.5R TP => 1R TP`, tpOk);
  check(`${name}: exitIdx non-decreasing in R`, exitMonoOk);
  check(`${name}: labelEndIdx = formation+${horizon}`, labelEndOk);
  if (isToken) check(`${name}: label monotonicity violations only cost-explained (${labelMonoBad} violations, ${labelMonoExplained} explained)`, labelMonoBad === labelMonoExplained);
  else check(`${name}: label monotonicity 2R<=1.5R<=1R exact`, labelMonoBad === 0);
}

// ---------- (d) feature integrity ----------
const everyEvent = [...cryptoEvents, ...goldAC, ...goldFvgEvents, ...longAdditions, ...m15Additions, ...paxgAdditions, ...paxgGc.events];
check("(d) all x length == FEATURE_NAMES_V5.length", everyEvent.every((e) => e.x.length === FEATURE_NAMES_V5.length));
check("(d) all x finite", everyEvent.every((e) => e.x.every(Number.isFinite)));
check("(d) v4 prefix length 109 on extended events", cryptoEvents.every((e) => e.x.slice(0, V4_LEN).length === 109));
check("appended one-hots: PAXG events", paxgOwn.events.every((e) => e.x[FEATURE_NAMES_V5.indexOf("asset_PAXG")] === 1 && e.x[FEATURE_NAMES_V5.indexOf("src_paxgFVG")] === 1 && e.x[FEATURE_NAMES_V5.indexOf("tf_15m")] === 0));
check("appended one-hots: 15m events", m15Additions.every((e) => e.x[FEATURE_NAMES_V5.indexOf("tf_15m")] === 1));
check("appended one-hots: GC scored events all zero", goldFvgEvents.every((e) => e.x.slice(V4_LEN).every((v) => v === 0)));

// ---------- (b) 15m truncation invariance ----------
function truncationCheck(series, companion, fullBuild, label) {
  if (!series || !fullBuild.events.length) { console.log(`SKIP ${label} truncation (no data)`); return; }
  const cut = Math.floor(series.candles.length * 0.6);
  const trunc15 = series.candles.slice(0, cut);
  const T = trunc15[trunc15.length - 1].openTime + 900000;
  const trunc1h = companion.filter((c) => c.openTime < T);
  const ctxT = build15mSeriesContext(trunc15, trunc1h);
  const biasT = htfBias15mFrom1h(trunc15, trunc1h);
  const isToken = series.asset === "PAXG" || series.asset === "XAUT";
  const source = series.asset === "PAXG" ? "paxgFVG" : series.asset === "GC" ? "goldFVG15m" : "xauFVG";
  const truncBuild = buildFvgEventsForSeries(trunc15, ctxT, {
    asset: series.asset, tf: "15m", source, costs: isToken ? PAXG_COSTS : GC_COSTS,
    costPerSideTotal: isToken ? PAXG_COST_PER_SIDE : GOLD_COST_PER_SIDE,
    timeStop: FVG15_TIME_STOP, maxAge: FVG15_MAX_AGE, barMs: 900000, maxGapMs: FVG15_MAX_GAP_MS,
    family: "m15", seriesTag: series.file, trainingOnly: true, scoredFamily: false, htfBiasOverride: biasT,
  });
  const fullById = new Map(fullBuild.events.map((e) => [e.id, e]));
  let ok = true, compared = 0;
  for (const e of truncBuild.events) {
    if (e.labelEndTime > T) continue;
    const f = fullById.get(e.id);
    if (!f) { ok = false; break; }
    compared++;
    if (JSON.stringify(e.x) !== JSON.stringify(f.x) || e.outcome.rNet !== f.outcome.rNet || e.outcome2R.rNet !== f.outcome2R.rNet || e.outcome.label !== f.outcome.label) { ok = false; break; }
  }
  check(`(b) ${label} 15m truncation invariance (${compared} events with labelEnd<=T)`, ok && compared >= 1);
}
truncationCheck(gc15, GC, gc15Build, "GC");
truncationCheck(paxg15, paxg1h ? paxg1h.candles : (paxg15 ? aggregate15mTo1h(paxg15.candles) : []), paxg15Build, "PAXG");

// ---------- (c) leakage / purge / scored-set purity ----------
const foldBounds = makeGlobalTimeFolds([], { testStart0: TEST_START0, testEnd: TEST_END, folds: 5 }).map((f) => ({ fold: f.fold, testStart: f.testStart, testEnd: f.testEnd }));
const basePool = [...goldAC, ...goldFvgEvents, ...cryptoEvents];
const variantPools = {
  v41: basePool,
  plusLong: [...basePool, ...longAdditions],
  plus15m: [...basePool, ...m15Additions],
  plusPAXG: [...basePool, ...paxgAdditions],
  ALL: [...basePool, ...longAdditions, ...m15Additions, ...paxgAdditions],
  ALLgcPaxg: [...basePool, ...longAdditions, ...m15Additions, ...paxgGc.events, ...xautOwn.events],
  goldOnlyALL: [...goldAC, ...goldFvgEvents, ...longAdditions, ...m15Additions.filter((e) => e.asset === "GC" || e.asset === "XAU"), ...paxgAdditions],
};
let purgeOk = true, eligible15 = {};
for (const [name, pool] of Object.entries(variantPools)) {
  const folds = makeGlobalTimeFolds(pool, { testStart0: TEST_START0, testEnd: TEST_END, folds: 5 });
  for (const f of folds) {
    if (!f.trainEvents.every((e) => e.labelEndTime <= f.testStart && e.decisionTime < f.testStart)) purgeOk = false;
  }
  if (name === "ALL") for (const f of folds) eligible15[f.fold] = f.trainEvents.filter((e) => e.family === "m15").length;
}
check("(c) every variant/fold: max train labelEndTime <= testStart", purgeOk);
const scoredTest = [];
for (const fb of foldBounds) {
  const f = makeGlobalTimeFolds(basePool, { testStart0: TEST_START0, testEnd: TEST_END, folds: 5 })[fb.fold];
  scoredTest.push(...f.testEvents.filter((e) => e.scoredFamily));
}
const v4Ids = v4.events.filter((e) => e.decisionTime >= TEST_START0 && e.decisionTime < TEST_END).map((e) => e.id).sort();
check("(c) scored ids == v4.1 ids (37)", scoredTest.length === 37 && JSON.stringify(scoredTest.map((e) => e.id).sort()) === JSON.stringify(v4Ids));
check("(c) scored set: only GC 1h goldFVG, none trainingOnly", scoredTest.every((e) => e.asset === "GC" && e.tf === "1h" && e.source === "goldFVG" && !e.trainingOnly && e.scoredFamily));
check("(c) training-only families never scored", [...longAdditions, ...m15Additions, ...paxgAdditions].every((e) => e.trainingOnly && !e.scoredFamily && !v4Ids.includes(e.id)));
// Arena purge: token test candidates never in their own fold's train set.
{
  const tokenTest = paxgAdditions.filter((e) => e.decisionTime >= TEST_START0 && e.decisionTime < TEST_END);
  let arenaOk = true;
  const folds = makeGlobalTimeFolds(variantPools.ALL, { testStart0: TEST_START0, testEnd: TEST_END, folds: 5 });
  for (const f of folds) {
    const trainIds = new Set(f.trainEvents.map((e) => e.id));
    const foldToken = tokenTest.filter((e) => e.decisionTime >= f.testStart && e.decisionTime < f.testEnd);
    if (foldToken.some((e) => trainIds.has(e.id))) arenaOk = false;
  }
  check("(c) arena token candidates never train their own fold", arenaOk);
  console.log(`INFO arena token candidates: ${tokenTest.length}; 15m train-eligible per fold (ALL): ${JSON.stringify(eligible15)}`);
}
if (gc15 && gc15.candles[0].openTime >= foldBounds[4].testStart) {
  const gc15Eligible = foldBounds.map((fb) => gc15Build.events.filter((e) => e.labelEndTime <= fb.testStart && e.decisionTime < fb.testStart).length);
  check(`(c) GC-15m inside fold-4 window => 0 train-eligible in folds 0-3 (got ${gc15Eligible.join(",")})`, [0, 1, 2, 3].every((f) => gc15Eligible[f] === 0));
  console.log(`INFO GC-15m train-eligible per fold: ${gc15Eligible.join(",")} (all-15m eligible: ${JSON.stringify(eligible15)})`);
}

// ---------- PAXG GC-cost sensitivity sanity ----------
if (paxg1h && paxgOwn.events.length && paxgGc.events.length) {
  const gcById = new Map(paxgGc.events.map((e) => [e.id, e]));
  const common = paxgOwn.events.filter((e) => gcById.has(e.id));
  const meanDiff = common.reduce((s, e) => s + (gcById.get(e.id).outcome.rNet - e.outcome.rNet), 0) / common.length;
  check(`PAXG GC-cost labels: mean rNet lift on common candidates > 0 (${common.length} common, lift ${meanDiff.toFixed(3)}R)`, common.length > 20 && meanDiff > 0);
  check("PAXG GC-cost candidate geometry matches (same formIdx on common)", common.every((e) => gcById.get(e.id).signalIdx === e.signalIdx && gcById.get(e.id).side === e.side));
}

// ---------- (e) v4.1 reproduction gate + audit 2R reference ----------
function tuneCached(strategy, testStart) {
  return cachedJson(`tune-${strategy}-${testStart}-${gcHash}`, () => {
    const r = tuneGoldParams(GC, testStart, strategy);
    return { p: r.p, valTrades: r.val.trades };
  });
}
function goldEventsCached(pA, pC) {
  const key = `goldAC-${gcHash}-${pA.dispK}-${pA.fvgMinAtr}-${pA.fractalN}-${pC.dispK}-${pC.fvgMinAtr}-${pC.fractalN}`;
  const r = cachedJson(key, () => buildGoldEvents(GC, gcCtx, { A: { p: pA }, C: { p: pC } }));
  return r.events.map((e) => extendToV5(e, { family: e.source === "goldA" ? "goldA" : "goldC", seriesTag: "GC-1h" }));
}
const slice = (evs) => evs.map((e) => ({ ...e, x: e.x.slice(0, V4_LEN) }));
const swap2R = (evs) => evs.map((e) => (e.outcome2R ? { ...e, outcome: e.outcome2R } : e));
const reproScored = [], reproScored2R = [], reproTestAll = [];
for (const fb of foldBounds) {
  const goldACf = goldEventsCached(tuneCached("A", fb.testStart).p, tuneCached("C", fb.testStart).p);
  const pool = [...goldACf, ...goldFvgEvents, ...cryptoEvents];
  const fold = makeGlobalTimeFolds(pool, { testStart0: TEST_START0, testEnd: TEST_END, folds: 5 })[fb.fold];
  const test = fold.testEvents.filter((e) => e.scoredFamily).map((e) => ({ ...e, fold: fb.fold }));
  reproTestAll.push(...test);
  const meta = trainMetaV4(slice(fold.trainEvents));
  const tau = tuneTau(meta.oof.filter((o) => o.ev.source === "goldFVG"), { minTrades: 8 });
  const probs = predictMetaV4(meta, slice(test));
  test.forEach((ev, i) => reproScored.push({ ev, p: probs[i], fold: fb.fold, tauFvg: tau.tau }));
  const meta2 = trainMetaV4(slice(swap2R(fold.trainEvents)));
  const tau2 = tuneTau(meta2.oof.filter((o) => o.ev.source === "goldFVG"), { minTrades: 8 });
  const probs2 = predictMetaV4(meta2, slice(test));
  test.forEach((ev, i) => reproScored2R.push({ ev, p: probs2[i], fold: fb.fold, tauFvg: tau2.tau }));
}
function atTauMetrics(scored, outcomeKey = null) {
  const mp = new Map(scored.map((s) => [s.ev.id + "@" + s.fold, s]));
  const evs = outcomeKey ? reproTestAll.map((e) => ({ ...e, outcome: e[outcomeKey], exitIdx: e[outcomeKey].exitIdx })) : reproTestAll;
  return portfolioMetrics(fvgPortfolio(evs, (ev) => { const s = mp.get(ev.id + "@" + ev.fold); return !!s && s.p !== null && s.p >= s.tauFvg; }), { evaluatedCandles: 8367, candidates: reproTestAll.length });
}
const reproM = atTauMetrics(reproScored);
const reproAuc = aucScore(reproScored.map((s) => s.p), reproScored.map((s) => s.ev.outcome.label));
check(`(e) reproduction win 68.8±0.2 (got ${(reproM.winRate * 100).toFixed(1)})`, Math.abs(reproM.winRate * 100 - 68.8) <= 0.2);
check(`(e) reproduction trades == 32 (got ${reproM.trades})`, reproM.trades === 32);
check(`(e) reproduction PF 1.75±0.02 (got ${reproM.profitFactor.toFixed(3)})`, Math.abs(reproM.profitFactor - 1.75) <= 0.02);
check(`(e) reproduction AUC 0.519±0.01 (got ${reproAuc?.toFixed(3)})`, Math.abs(reproAuc - 0.519) <= 0.01);
const reproM2 = atTauMetrics(reproScored2R, "outcome2R");
const reproAuc2 = aucScore(reproScored2R.map((s) => s.p), reproScored2R.map((s) => s.ev.outcome2R.label));
check(`(e) audit 2R reference AUC 0.467±0.01 (got ${reproAuc2?.toFixed(3)})`, Math.abs(reproAuc2 - 0.467) <= 0.01);
check(`(e) audit 2R reference trades == 29 (got ${reproM2.trades})`, reproM2.trades === 29);
check(`(e) audit 2R reference PF 1.22±0.03 (got ${reproM2.profitFactor.toFixed(3)})`, Math.abs(reproM2.profitFactor - 1.22) <= 0.03);
check(`(e) audit 2R reference win 41.4±0.5 (got ${(reproM2.winRate * 100).toFixed(1)})`, Math.abs(reproM2.winRate * 100 - 41.4) <= 0.5);

// ---------- (f) shuffled-label AUC ~ 0.5 (pooled) ----------
{
  const rng = mulberry32(7);
  const pool = variantPools.ALL;
  const trainEv = pool.filter((e) => e.labelEndTime <= TEST_START0 && e.decisionTime < TEST_START0);
  const testEv = pool.filter((e) => e.decisionTime >= TEST_START0 && e.decisionTime < TEST_END);
  const shuffled = trainEv.map((e) => ({ ...e, outcome: { ...e.outcome } }));
  const labels = shuffled.map((e) => e.outcome.label);
  for (let i = labels.length - 1; i > 0; i--) { const j = Math.floor(rng() * (i + 1)); [labels[i], labels[j]] = [labels[j], labels[i]]; }
  shuffled.forEach((e, i) => { e.outcome.label = labels[i]; });
  const meta = trainMetaV4(shuffled);
  const probs = predictMetaV4(meta, testEv);
  const auc = aucScore(probs, testEv.map((e) => e.outcome.label));
  check(`(f) shuffled-label pooled AUC near 0.5 (got ${auc?.toFixed(3)}, n=${testEv.length})`, auc !== null && auc > 0.42 && auc < 0.58);
  // Oracle bound arithmetic sanity on scored set.
  const W2 = reproTestAll.filter((e) => e.outcome2R.rNet > 0).length;
  check(`oracle bound: 2R wins ${W2}/37 => max win@30 = ${(W2 / 30 * 100).toFixed(1)}% < 80%`, W2 === 15 && W2 / 30 < 0.8);
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
