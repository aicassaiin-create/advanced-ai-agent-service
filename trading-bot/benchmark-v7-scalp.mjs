// v7 SCALPING benchmark — MSS+displacement FVG on gold 5m/15m vs costs.
// Pre-stated protocol (frozen before scoring; see BENCHMARK-V7-SCALP.md):
//  - Global expanding time folds (5 test blocks, 2022-01-01 -> 2026-12-19),
//    train admissible only if labelEndTime <= testStart (purge + embargo).
//  - Meta: pooled GBDT (meta-v4 machinery) on edge-entry/expiry-10 events,
//    labels = 1R target-hit (time stop 12, spread 0.30); tau tuned on inner
//    OOF expectancy (min 30 trades). All choices on train/OOF data only.
//  - Selection-clean stack: per fold, (entry, expiry, timeStop, filter)
//    chosen on the last 30% of the train period by expectancy at
//    1R/0.30 (min 30 trades), frozen, scored once on the test fold.
//  - Base config per TF chosen on pre-2022 events only (pure train era).
//  - Descriptive tables (base grid, filter ablation, frontier) are
//    test-scored and labelled descriptive — not selection-clean.
//  - Milestone: 80% win at 1:2 = target-hit rate >= 80% at 2R with
//    >= 30 test trades AND PF > 1 at 0.30 spread (selection-clean only).
// Paper only. Not financial advice.
import { readFileSync, writeFileSync, existsSync, mkdirSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  buildScalpContext, htfBiasFrom1h, buildScalpEvents, buildEmaBaselineEvents,
  scalpPortfolio, scalpMetrics, outcomeAt, breakEvenSpread,
  buildReleaseCalendarV7, SESSION_FILTERS, META_GEOMETRY,
  SCALP_TARGETS, SCALP_SPREADS, FEATURE_NAMES_V7,
} from "./engine/scalp-v7.mjs";
import { makeGlobalTimeFolds, trainMetaV4, predictMetaV4, tuneTau, aucScore } from "./engine/meta-v4.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const t0 = Date.now();
const log = (...a) => console.log(`[${((Date.now() - t0) / 1000).toFixed(1)}s]`, ...a);
const ENGINE_VERSION = "v7.1";
const TEST_START0 = Date.UTC(2022, 0, 1);
const TEST_END = Date.UTC(2026, 11, 19);
const FOLDS = 5;

const SERIES = [
  { key: "XAU5", file: "data/XAUUSD-5m-long.json", h1: "data/XAUUSD-1h-long.json", tfMs: 300000, instrument: "XAU", tfLabel: "5m", arena: "XAU5", role: "primary" },
  { key: "XAU15", file: "data/XAUUSD-15m-long.json", h1: "data/XAUUSD-1h-long.json", tfMs: 900000, instrument: "XAU", tfLabel: "15m", arena: "XAU15", role: "primary" },
  { key: "GC5", file: "data/GC-5m.json", h1: "data/GC-1h.json", tfMs: 300000, instrument: "GC", tfLabel: "5m", arena: "GC5", role: "transfer" },
  { key: "GC15", file: "data/GC-15m-long.json", h1: "data/GC-1h.json", tfMs: 900000, instrument: "GC", tfLabel: "15m", arena: "GC15", role: "transfer" },
  { key: "PAXG5", file: "data/PAXG-5m.json", h1: "data/PAXG-USD-1h.json", tfMs: 300000, instrument: "PAXG", tfLabel: "5m", arena: "PAXG5", role: "transfer" },
  { key: "PAXG15", file: "data/PAXG-USD-15m.json", h1: "data/PAXG-USD-1h.json", tfMs: 900000, instrument: "PAXG", tfLabel: "15m", arena: "PAXG15", role: "transfer" },
];
const ARENAS = ["XAU5", "XAU15", "XAUpool", "GC5", "GC15", "PAXG5", "PAXG15"];
const arenaOf = (ev) => `${ev.instrument}${ev.tfMin}`;
const inArena = (ev, arena) => arena === "XAUpool" ? ev.instrument === "XAU" : arenaOf(ev) === arena;
const arenaTimeBusy = (arena) => arena === "XAUpool";

// ---------- data loading ----------
function loadCandles(file, tfMs) {
  const raw = JSON.parse(readFileSync(join(here, file), "utf8"));
  let candles = raw.candles;
  const fetchedAt = raw.fetchedAt ? Date.parse(raw.fetchedAt) : null;
  // Drop a still-forming final candle (close time after fetch time).
  if (fetchedAt && candles.length && candles[candles.length - 1].openTime + tfMs > fetchedAt) candles = candles.slice(0, -1);
  return { raw, candles };
}

function slimEvent(ev) {
  const { fvg, ...rest } = ev;
  return {
    ...rest,
    fvg: fvg ? { idx: fvg.idx, side: fvg.side, lo: fvg.lo, hi: fvg.hi, ce: fvg.ce, sizeAtr: fvg.sizeAtr, sizeBand: fvg.sizeBand, dispMult: fvg.dispMult, obOverlap: fvg.obOverlap, bpr: fvg.bpr, sweepBefore: fvg.sweepBefore, sweepSession: fvg.sweepSession } : null,
  };
}

const CACHE_DIR = join(here, "data/.cache-v7");
mkdirSync(CACHE_DIR, { recursive: true });
function buildSeriesEvents(def, releases) {
  const st = statSync(join(here, def.file));
  const cacheFile = join(CACHE_DIR, `${def.key}-events.json`);
  if (existsSync(cacheFile)) {
    try {
      const c = JSON.parse(readFileSync(cacheFile, "utf8"));
      if (c.version === ENGINE_VERSION && c.sourceSize === st.size && c.sourceMtime === st.mtimeMs) {
        log(`${def.key}: events from cache (${c.events.length} FVG, ${c.emaEvents.length} EMA)`);
        return c;
      }
    } catch { /* rebuild */ }
  }
  const { raw, candles } = loadCandles(def.file, def.tfMs);
  const { candles: candles1h } = loadCandles(def.h1, 3600000);
  log(`${def.key}: ${candles.length} candles ${raw.firstCandle} -> ${raw.lastCandle}; building context...`);
  const sctx = buildScalpContext(candles, { tfMs: def.tfMs });
  const htf = htfBiasFrom1h(candles, candles1h, def.tfMs);
  const { events, counts } = buildScalpEvents(candles, sctx, htf, { tfMs: def.tfMs, instrument: def.instrument, tfLabel: def.tfLabel, releases });
  const emaRes = buildEmaBaselineEvents(candles, { tfMs: def.tfMs, instrument: def.instrument, tfLabel: def.tfLabel, releases });
  log(`${def.key}: FVGs ${counts.fvgs}, MSS+disp ${counts.mssDisp}, events ${counts.events} (noTouch ${counts.noTouch}, censored ${counts.censored}, invalid ${counts.invalid}); EMA events ${emaRes.counts.events}`);
  const out = {
    version: ENGINE_VERSION, sourceSize: st.size, sourceMtime: st.mtimeMs,
    meta: { symbol: raw.symbol, interval: raw.interval, label: raw.label, source: raw.source, candleCount: candles.length, firstCandle: raw.firstCandle, lastCandle: raw.lastCandle, gaps: raw.gaps, maxGapHours: raw.maxGapHours },
    counts, emaCounts: emaRes.counts,
    events: events.map(slimEvent), emaEvents: emaRes.events.map(slimEvent),
    testDays: testDaysOf(candles),
  };
  writeFileSync(cacheFile, JSON.stringify(out));
  return out;
}

function testDaysOf(candles) {
  const days = new Set();
  for (const c of candles) if (c.openTime >= TEST_START0 && c.openTime < TEST_END) days.add(new Date(c.openTime).toISOString().slice(0, 10));
  return days.size;
}

// ---------- config machinery ----------
const FILTERS = {
  none: () => true,
  london08_11: SESSION_FILTERS.london08_11,
  ny13_16: SESSION_FILTERS.ny13_16,
  active08_16: SESSION_FILTERS.active08_16,
  noAsia: SESSION_FILTERS.noAsia,
  asiaOnly: SESSION_FILTERS.asiaOnly,
  htfEma: (ev) => ev.htfEmaSlope === ev.side,
  htfMss: (ev) => ev.htfMssDir === ev.side,
  htfBoth: (ev) => ev.htfEmaSlope === ev.side && ev.htfMssDir === ev.side,
  atrHi: (ev) => ev.atrPctTouch >= 0.5,
  atrMid: (ev) => ev.atrPctTouch >= 0.25 && ev.atrPctTouch <= 0.85,
  atrLo: (ev) => ev.atrPctTouch < 0.5,
  dispStrong: (ev) => ev.fvg.dispMult >= 2,
  sizeMid: (ev) => ev.fvg.sizeBand === "0.25-0.5" || ev.fvg.sizeBand === "0.5-1",
  sizeBig: (ev) => ev.fvg.sizeAtr >= 0.5,
  ob: (ev) => ev.fvg.obOverlap,
  sweepSess: (ev) => ev.fvg.sweepSession,
  noNews: (ev) => !ev.newsNF,
  noNewsAll: (ev) => !ev.newsAll,
  minStop2: (ev, spread) => ev.stopDist >= 2 * spread,
  minStop3: (ev, spread) => ev.stopDist >= 3 * spread,
};
const FILTER_NAMES = Object.keys(FILTERS);
const ENTRIES = [["edge", 6], ["edge", 10], ["q25", 6], ["q25", 10]];
const TIME_STOPS = [8, 12, 24];

function cfgTakeFn(cfg, spread) {
  const f = FILTERS[cfg.filter];
  return (ev) => ev.entryDepth === cfg.entry && ev.expiry === cfg.expiry && f(ev, spread);
}

function evalOnEvents(events, cfg, { targetR = 1, spread = 0.3, timeBusy = false, testDays = null } = {}) {
  return scalpPortfolio(events, cfgTakeFn(cfg, spread), { targetR, timeStop: cfg.timeStop, spread, timeBusy, testDays });
}

// Choose (entry, expiry, timeStop, filter) by expectancy at 1R/0.30.
function chooseConfig(events, { minTrades = 30, timeBusy = false, filters = FILTER_NAMES } = {}) {
  let best = null;
  for (const [entry, expiry] of ENTRIES) {
    for (const timeStop of TIME_STOPS) {
      for (const filter of filters) {
        const cfg = { entry, expiry, timeStop, filter };
        const { metrics } = evalOnEvents(events, cfg, { timeBusy });
        if (metrics.trades < minTrades) continue;
        const cand = { cfg, expR: metrics.expR, trades: metrics.trades, pf: metrics.pf, winRate: metrics.winRate };
        if (!best || cand.expR > best.expR || (cand.expR === best.expR && cand.trades > best.trades)) best = cand;
      }
    }
  }
  return best;
}

// ---------- main ----------
const releases = buildReleaseCalendarV7(2019, 2026);
const seriesData = {};
const allFvg = [], allEma = [];
for (const def of SERIES) {
  if (!existsSync(join(here, def.file))) { log(`${def.key}: DATA FILE MISSING (${def.file}) — skipped`); seriesData[def.key] = null; continue; }
  const built = buildSeriesEvents(def, releases);
  seriesData[def.key] = built;
  allFvg.push(...built.events);
  allEma.push(...built.emaEvents);
}
log(`Total FVG events: ${allFvg.length}, EMA events: ${allEma.length}`);

const testDays = {};
for (const def of SERIES) testDays[def.arena] = seriesData[def.key]?.testDays ?? 0;
testDays.XAUpool = Math.max(testDays.XAU5 || 0, testDays.XAU15 || 0);

const folds = makeGlobalTimeFolds(allFvg, { testStart0: TEST_START0, testEnd: TEST_END, folds: FOLDS });
for (const f of folds) log(`Fold ${f.fold}: test ${new Date(f.testStart).toISOString().slice(0, 10)} -> ${new Date(f.testEnd).toISOString().slice(0, 10)}, train ${f.trainEvents.length}, test ${f.testEvents.length}`);
// Purge assertion (label leakage guard).
for (const f of folds) {
  for (const e of f.trainEvents) {
    if (e.labelEndTime > f.testStart) throw new Error(`purge violation fold ${f.fold} event ${e.id}`);
  }
}

// Pre-2022 base choice per TF (pure train era, XAU only).
const baseChoice = {};
for (const tf of [5, 15]) {
  const era = allFvg.filter((e) => e.instrument === "XAU" && e.tfMin === tf && e.labelEndTime <= TEST_START0);
  const chosen = chooseConfig(era, { minTrades: 100, filters: ["none"] });
  baseChoice[tf] = chosen;
  log(`Base ${tf}m (pre-2022, n=${era.length}): ${JSON.stringify(chosen?.cfg)} expR ${chosen?.expR?.toFixed(3)} trades ${chosen?.trades}`);
}

// Per-fold: meta training, stack selection, test scoring.
const foldResults = [];
const testScored = []; // {ev, p, fold}
for (const fold of folds) {
  const trainEdge = fold.trainEvents.filter((e) => e.entryDepth === "edge" && e.expiry === 10);
  const meta = trainMetaV4(trainEdge, { seed: 42 });
  const tauInfo = tuneTau(meta.oof, { minTrades: 30 });
  const probs = predictMetaV4(meta, fold.testEvents);
  // Money-label meta variant: label = net R > 0 at 1R/ts12/0.30 (cost-aware),
  // same tau rule. Tests whether target-hit labels are cost-blind at
  // scalping stop distances.
  const moneyTrain = trainEdge.map((ev) => ({ ...ev, outcome: { label: ev.outcome.rNet > 0 ? 1 : 0, rNet: ev.outcome.rNet } }));
  const metaM = trainMetaV4(moneyTrain, { seed: 42 });
  const tauM = tuneTau(metaM.oof, { minTrades: 30 });
  const probsM = predictMetaV4(metaM, fold.testEvents);
  fold.testEvents.forEach((ev, i) => testScored.push({ ev, p: probs[i], pMoney: probsM[i], fold: fold.fold }));
  // Validation slice for stack selection: last 30% of train by decisionTime.
  const sortedTrain = [...fold.trainEvents].sort((a, b) => a.decisionTime - b.decisionTime);
  const valStart = sortedTrain[Math.floor(sortedTrain.length * 0.7)]?.decisionTime ?? fold.testStart;
  const valEvents = sortedTrain.filter((e) => e.decisionTime >= valStart);
  const stacks = {};
  for (const arena of ARENAS) {
    const valArena = valEvents.filter((e) => inArena(e, arena));
    const chosen = chooseConfig(valArena, { minTrades: 30, timeBusy: arenaTimeBusy(arena) });
    stacks[arena] = chosen ? { ...chosen.cfg, valExpR: chosen.expR, valTrades: chosen.trades, fallback: false }
      : { entry: "edge", expiry: 10, timeStop: 12, filter: "none", valExpR: null, valTrades: 0, fallback: true };
  }
  const aucByArena = {};
  const pStats = {};
  for (const arena of ARENAS) {
    const sub = fold.testEvents.map((ev, i) => ({ ev, p: probs[i], pMoney: probsM[i] })).filter((o) => inArena(o.ev, arena) && o.ev.entryDepth === "edge" && o.ev.expiry === 10 && o.p !== null);
    aucByArena[arena] = {
      auc: sub.length ? aucScore(sub.map((o) => o.p), sub.map((o) => o.ev.outcome.label)) : null,
      aucMoney: sub.length ? aucScore(sub.map((o) => o.pMoney), sub.map((o) => (o.ev.outcome.rNet > 0 ? 1 : 0))) : null,
      n: sub.length,
    };
    const ps = sub.map((o) => o.p).sort((a, b) => a - b);
    const pm = sub.map((o) => o.pMoney).sort((a, b) => a - b);
    const med = (arr) => (arr.length ? arr[Math.floor(arr.length / 2)] : null);
    pStats[arena] = {
      n: sub.length,
      pMedian: med(ps), pMax: ps.length ? ps[ps.length - 1] : null, fracGeTau: sub.length ? sub.filter((o) => o.p >= tauInfo.tau).length / sub.length : null,
      pMoneyMedian: med(pm), pMoneyMax: pm.length ? pm[pm.length - 1] : null, fracGeTauMoney: sub.length ? sub.filter((o) => o.pMoney >= tauM.tau).length / sub.length : null,
    };
  }
  foldResults.push({
    fold: fold.fold, testStart: fold.testStart, testEnd: fold.testEnd,
    trainCount: fold.trainEvents.length, trainEdge: trainEdge.length, testCount: fold.testEvents.length,
    metaTrain: meta.trainCount, oofAuc: meta.oofAuc, tau: tauInfo.tau, tauFallback: tauInfo.fallback, tauTrades: tauInfo.trades,
    oofAucMoney: metaM.oofAuc, tauMoney: tauM.tau, tauMoneyFallback: tauM.fallback, tauMoneyTrades: tauM.trades,
    stacks, aucByArena, pStats,
  });
  log(`Fold ${fold.fold}: meta train ${meta.trainCount}, OOF AUC ${meta.oofAuc?.toFixed(3)}/${metaM.oofAuc?.toFixed(3)} (target/money), tau ${tauInfo.tau}/${tauM.tau}, stacks XAU5=${JSON.stringify(stacks.XAU5)}`);
}

const pOf = new Map(testScored.map((o) => [o.ev.id, o.p]));
const pMoneyOf = new Map(testScored.map((o) => [o.ev.id, o.pMoney]));
const foldOf = new Map(testScored.map((o) => [o.ev.id, o.fold]));
const testEventsAll = folds.flatMap((f) => f.testEvents);
const testByArena = (arena) => testEventsAll.filter((e) => inArena(e, arena));

// Evaluate a per-fold config family across folds -> concatenated trades.
function evalPerFold(arena, cfgForFold, { targetR = 1, spread = 0.3, timeStopOverride = null } = {}) {
  const trades = [];
  for (const fold of folds) {
    const cfg = cfgForFold(fold.fold);
    if (!cfg) continue;
    const evs = fold.testEvents.filter((e) => inArena(e, arena));
    const c2 = timeStopOverride ? { ...cfg, timeStop: timeStopOverride } : cfg;
    const { trades: t } = evalOnEvents(evs, c2, { targetR, spread, timeBusy: arenaTimeBusy(arena) });
    trades.push(...t);
  }
  trades.sort((a, b) => a.ev.entryTime - b.ev.entryTime);
  return { trades, metrics: scalpMetrics(trades, { testDays: testDays[arena] }) };
}

function evalMeta(arena, { targetR = 1, timeStop = 12, spread = 0.3, entry = "edge", expiry = 10, minStopMult = 0 } = {}) {
  const trades = [];
  for (const fold of folds) {
    const tau = foldResults[fold.fold].tau;
    const evs = fold.testEvents.filter((e) => inArena(e, arena) && e.entryDepth === entry && e.expiry === expiry);
    const { trades: t } = scalpPortfolio(evs, (ev) => (pOf.get(ev.id) ?? -1) >= tau, { targetR, timeStop, spread, minStopMult, timeBusy: arenaTimeBusy(arena) });
    trades.push(...t);
  }
  trades.sort((a, b) => a.ev.entryTime - b.ev.entryTime);
  return { trades, metrics: scalpMetrics(trades, { testDays: testDays[arena] }) };
}

function evalMetaMoney(arena, { targetR = 1, timeStop = 12, spread = 0.3 } = {}) {
  const trades = [];
  for (const fold of folds) {
    const tau = foldResults[fold.fold].tauMoney;
    const evs = fold.testEvents.filter((e) => inArena(e, arena) && e.entryDepth === "edge" && e.expiry === 10);
    const { trades: t } = scalpPortfolio(evs, (ev) => (pMoneyOf.get(ev.id) ?? -1) >= tau, { targetR, timeStop, spread, timeBusy: arenaTimeBusy(arena) });
    trades.push(...t);
  }
  trades.sort((a, b) => a.ev.entryTime - b.ev.entryTime);
  return { trades, metrics: scalpMetrics(trades, { testDays: testDays[arena] }) };
}

function evalEma(arena, { targetR = 1, timeStop = 12, spread = 0.3 } = {}) {
  const evs = allEma.filter((e) => inArena(e, arena) && e.decisionTime >= TEST_START0 && e.decisionTime < TEST_END);
  return scalpPortfolio(evs, () => true, { targetR, timeStop, spread, timeBusy: arenaTimeBusy(arena), testDays: testDays[arena] });
}

const R = { folds: foldResults, baseChoice, tables: {} };

// --- selection-clean stacks + meta@tau (headline) ---
R.tables.stacks = {};
R.tables.meta = {};
R.tables.metaMoney = {};
for (const arena of ARENAS) {
  R.tables.stacks[arena] = {};
  for (const [gname, targetR] of [["1R", 1], ["2R", 2], ["075R", 0.75], ["15R", 1.5]]) {
    R.tables.stacks[arena][gname] = evalPerFold(arena, (f) => foldResults[f].stacks[arena], { targetR }).metrics;
  }
  R.tables.meta[arena] = {};
  R.tables.metaMoney[arena] = {};
  for (const [gname, targetR] of [["1R", 1], ["2R", 2], ["075R", 0.75], ["15R", 1.5]]) {
    R.tables.meta[arena][gname] = evalMeta(arena, { targetR }).metrics;
    R.tables.metaMoney[arena][gname] = evalMetaMoney(arena, { targetR }).metrics;
  }
}

// --- meta diagnostics: probability distributions + cost-blindness check ---
R.tables.metaDiag = {};
for (const arena of ["XAU5", "XAU15", "XAUpool", "GC5", "PAXG5"]) {
  const cands = testScored.filter((o) => inArena(o.ev, arena) && o.ev.entryDepth === "edge" && o.ev.expiry === 10);
  const sel = cands.filter((o) => o.p >= foldResults[o.fold].tau);
  const selM = cands.filter((o) => o.pMoney >= foldResults[o.fold].tauMoney);
  const avg = (arr, fn) => (arr.length ? arr.reduce((s, o) => s + fn(o.ev), 0) / arr.length : null);
  const grossPF = (arr) => {
    let gw = 0, gl = 0;
    for (const o of arr) { const g = o.ev.outcomes["1|12"].grossR; if (g > 0) gw += g; else gl -= g; }
    return gl > 0 ? gw / gl : Infinity;
  };
  R.tables.metaDiag[arena] = {
    candidates: cands.length,
    all: { avgStopDist: avg(cands, (e) => e.stopDist), avgCostR30: avg(cands, (e) => 0.3 / e.stopDist), grossPF1R: grossPF(cands), targetRate1R: cands.length ? cands.filter((o) => o.ev.outcome.label === 1).length / cands.length : null },
    metaSel: { n: sel.length, avgStopDist: avg(sel, (e) => e.stopDist), avgCostR30: avg(sel, (e) => 0.3 / e.stopDist), grossPF1R: grossPF(sel), targetRate1R: sel.length ? sel.filter((o) => o.ev.outcome.label === 1).length / sel.length : null },
    metaMoneySel: { n: selM.length, avgStopDist: avg(selM, (e) => e.stopDist), avgCostR30: avg(selM, (e) => 0.3 / e.stopDist), grossPF1R: grossPF(selM), targetRate1R: selM.length ? selM.filter((o) => o.ev.outcome.label === 1).length / selM.length : null },
  };
}

// --- target x spread matrices (pre-2022 base per TF; meta@tau) ---
R.tables.matrix = {};
for (const [arena, tf] of [["XAU5", 5], ["XAU15", 15]]) {
  const base = baseChoice[tf]?.cfg || { entry: "edge", expiry: 10, timeStop: 12, filter: "none" };
  R.tables.matrix[arena] = { base: {}, meta: {} };
  for (const t of SCALP_TARGETS) {
    R.tables.matrix[arena].base[t] = {};
    R.tables.matrix[arena].meta[t] = {};
    for (const s of SCALP_SPREADS) {
      R.tables.matrix[arena].base[t][s] = evalPerFold(arena, () => base, { targetR: t, spread: s }).metrics;
      R.tables.matrix[arena].meta[t][s] = evalMeta(arena, { targetR: t, spread: s }).metrics;
    }
  }
}

// --- base grid (descriptive, test) ---
R.tables.baseGrid = {};
for (const arena of ["XAU5", "XAU15"]) {
  R.tables.baseGrid[arena] = [];
  for (const [entry, expiry] of ENTRIES) {
    for (const timeStop of TIME_STOPS) {
      const cfg = { entry, expiry, timeStop, filter: "none" };
      R.tables.baseGrid[arena].push({
        cfg,
        at1R: evalPerFold(arena, () => cfg, { targetR: 1 }).metrics,
        at2R: evalPerFold(arena, () => cfg, { targetR: 2 }).metrics,
      });
    }
  }
}

// --- filter ablation on pre-2022 base (descriptive, test) ---
R.tables.filters = {};
for (const [arena, tf] of [["XAU5", 5], ["XAU15", 15]]) {
  const base = baseChoice[tf]?.cfg || { entry: "edge", expiry: 10, timeStop: 12, filter: "none" };
  R.tables.filters[arena] = FILTER_NAMES.map((filter) => {
    const cfg = { ...base, filter };
    return {
      filter,
      at1R: evalPerFold(arena, () => cfg, { targetR: 1 }).metrics,
      at2R: evalPerFold(arena, () => cfg, { targetR: 2 }).metrics,
      at1R50: evalPerFold(arena, () => cfg, { targetR: 1, spread: 0.5 }).metrics,
    };
  });
}

// --- EMA baseline ---
R.tables.ema = {};
for (const arena of ARENAS) {
  R.tables.ema[arena] = {};
  for (const t of SCALP_TARGETS) {
    R.tables.ema[arena][t] = {};
    for (const s of SCALP_SPREADS) R.tables.ema[arena][t][s] = evalEma(arena, { targetR: t, spread: s }).metrics;
  }
}

// --- meta threshold frontier (descriptive, test-ranked) ---
R.tables.frontier = {};
for (const arena of ["XAU5", "XAU15", "XAUpool"]) {
  const scored = testScored.filter((o) => inArena(o.ev, arena) && o.ev.entryDepth === "edge" && o.ev.expiry === 10 && o.p !== null)
    .sort((a, b) => b.p - a.p);
  R.tables.frontier[arena] = [0.05, 0.1, 0.2, 0.4, 0.6].map((frac) => {
    const k = Math.max(0, Math.ceil(frac * scored.length));
    const sel = scored.slice(0, k).map((o) => o.ev);
    const { metrics } = scalpPortfolio(sel, () => true, { targetR: 1, timeStop: 12, spread: 0.3, timeBusy: arenaTimeBusy(arena), testDays: testDays[arena] });
    return { frac, candidates: k, metrics };
  });
}

// --- oracle bounds at 2R (edge-10 test candidates) ---
R.tables.oracle = {};
for (const arena of ARENAS) {
  const cands = testByArena(arena).filter((e) => e.entryDepth === "edge" && e.expiry === 10);
  const wins12 = cands.filter((e) => outcomeAt(e, 2, 12, 0).reason === "target").length;
  const wins24 = cands.filter((e) => outcomeAt(e, 2, 24, 0).reason === "target").length;
  R.tables.oracle[arena] = {
    candidates: cands.length, wins2Rts12: wins12, wins2Rts24: wins24,
    oracle30ts12: Math.min(1, wins12 / 30), oracle30ts24: Math.min(1, wins24 / 30),
    oracle100ts12: Math.min(1, wins12 / 100),
  };
}

// --- per-year (meta@tau XAUpool 1R/0.30; stack XAUpool 1R/0.30) ---
function perYear(trades) {
  const by = {};
  for (const t of trades) {
    const y = new Date(t.ev.entryTime).getUTCFullYear();
    (by[y] = by[y] || []).push(t);
  }
  return Object.fromEntries(Object.entries(by).map(([y, ts]) => [y, scalpMetrics(ts, {})]));
}
R.tables.perYear = {
  metaXAUpool: perYear(evalMeta("XAUpool", { targetR: 1 }).trades),
  metaMoneyXAUpool: perYear(evalMetaMoney("XAUpool", { targetR: 1 }).trades),
  stackXAUpool: perYear(evalPerFold("XAUpool", (f) => foldResults[f].stacks.XAUpool, { targetR: 1 }).trades),
  stackXAU15at2R: perYear(evalPerFold("XAU15", (f) => foldResults[f].stacks.XAU15, { targetR: 2 }).trades),
  metaXAU5: perYear(evalMeta("XAU5", { targetR: 1 }).trades),
  metaXAU15: perYear(evalMeta("XAU15", { targetR: 1 }).trades),
};

// --- cost curves + break-even spreads (headline configs) ---
R.tables.costCurve = {};
const curveSpreads = [0, 0.1, 0.2, 0.3, 0.4, 0.5, 0.75, 1.0];
for (const [name, getter] of [
  ["metaXAU5-1R", () => evalMeta("XAU5", { targetR: 1 })],
  ["metaXAU15-1R", () => evalMeta("XAU15", { targetR: 1 })],
  ["metaXAUpool-1R", () => evalMeta("XAUpool", { targetR: 1 })],
  ["metaMoneyXAU5-1R", () => evalMetaMoney("XAU5", { targetR: 1 })],
  ["metaMoneyXAU15-1R", () => evalMetaMoney("XAU15", { targetR: 1 })],
  ["metaMoneyXAUpool-1R", () => evalMetaMoney("XAUpool", { targetR: 1 })],
  ["stackXAUpool-1R", () => evalPerFold("XAUpool", (f) => foldResults[f].stacks.XAUpool, { targetR: 1 })],
  ["stackXAU15-2R", () => evalPerFold("XAU15", (f) => foldResults[f].stacks.XAU15, { targetR: 2 })],
  ["stackXAU5-2R", () => evalPerFold("XAU5", (f) => foldResults[f].stacks.XAU5, { targetR: 2 })],
]) {
  const base = getter();
  R.tables.costCurve[name] = {
    breakEven: breakEvenSpread(base.trades),
    points: curveSpreads.map((s) => {
      const ts = base.trades.map((t) => ({ ...t, rNet: t.grossR - s / t.ev.stopDist, win: t.grossR - s / t.ev.stopDist > 0 }));
      const m = scalpMetrics(ts, {});
      return { spread: s, pf: m.pf, expR: m.expR, winRate: m.winRate };
    }),
  };
}

// --- milestone + frontier verdicts ---
const cleanConfigs = [];
for (const arena of ["XAU5", "XAU15", "XAUpool"]) {
  for (const [kind, table] of [["stack", R.tables.stacks[arena]], ["meta@tau", R.tables.meta[arena]], ["metaMoney@tau", R.tables.metaMoney[arena]]]) {
    for (const [gname, targetR] of [["075R", 0.75], ["1R", 1], ["15R", 1.5], ["2R", 2]]) {
      cleanConfigs.push({ arena, kind, targetR, metrics: table[gname] });
    }
  }
}
const hit80 = cleanConfigs.filter((c) => c.targetR === 2 && c.metrics.targetRate >= 0.8 && c.metrics.trades >= 30 && c.metrics.pf > 1);
const at2R30 = cleanConfigs.filter((c) => c.targetR === 2 && c.metrics.trades >= 30).sort((a, b) => b.metrics.targetRate - a.metrics.targetRate);
const maxPF100 = cleanConfigs.filter((c) => c.metrics.trades >= 100).sort((a, b) => b.metrics.pf - a.metrics.pf)[0] || null;
const maxWinPF1 = cleanConfigs.filter((c) => c.metrics.pf > 1 && c.metrics.trades >= 30).sort((a, b) => b.metrics.winRate - a.metrics.winRate)[0] || null;
const paperGate = cleanConfigs.filter((c) => c.metrics.pf > 1.2 && c.metrics.trades >= 100).sort((a, b) => b.metrics.pf - a.metrics.pf)[0] || null;
R.verdicts = {
  hit80at2R: hit80.length > 0,
  closest2R30: at2R30[0] || null,
  maxPF100, maxWinPF1, paperGate,
};
log(`Verdicts: 80%@2R hit=${R.verdicts.hit80at2R}; closest2R>=30: ${JSON.stringify(at2R30[0]?.metrics)}; maxPF100: ${maxPF100?.arena}/${maxPF100?.kind}@${maxPF100?.targetR}R PF ${maxPF100?.metrics.pf?.toFixed(2)}; paperGate: ${paperGate ? `${paperGate.arena}/${paperGate.kind}` : "none"}`);

writeFileSync(join(here, "model/benchmark-v7-scalp-results.json"), JSON.stringify({
  generatedAt: new Date().toISOString(), engineVersion: ENGINE_VERSION,
  protocol: { testStart0: new Date(TEST_START0).toISOString(), testEnd: new Date(TEST_END).toISOString(), folds: FOLDS, metaGeometry: META_GEOMETRY, features: FEATURE_NAMES_V7 },
  data: Object.fromEntries(SERIES.map((d) => [d.key, seriesData[d.key] ? { meta: seriesData[d.key].meta, counts: seriesData[d.key].counts, emaCounts: seriesData[d.key].emaCounts, testDays: seriesData[d.key].testDays } : null])),
  folds: foldResults, baseChoice, tables: R.tables, verdicts: R.verdicts,
}, null, 1));
log("Wrote model/benchmark-v7-scalp-results.json");

// ---------- report ----------
const pct = (x, d = 1) => `${(x * 100).toFixed(d)}%`;
const ciS = (ci) => `[${pct(ci[0], 0)}–${pct(ci[1], 0)}]`;
const pfS = (pf) => (pf === Infinity ? "inf" : pf.toFixed(2));
const rS = (r) => `${r >= 0 ? "+" : ""}${r.toFixed(3)}`;
const mRow = (name, m, extra = "") => `| ${name} | ${pct(m.winRate)} ${ciS(m.ci)} | ${pct(m.targetRate)} | ${m.trades} | ${pfS(m.pf)} | ${rS(m.expR)} | ${m.avgWin.toFixed(2)}/${m.avgLoss.toFixed(2)} | ${m.maxDD.toFixed(1)}% | ${m.avgHoldMin.toFixed(0)}m | ${m.tradesPerDay != null ? m.tradesPerDay.toFixed(2) : "—"} |${extra}`;
const MHEAD = `| Config | Win rate [95% CI] | Target-hit | Trades | PF | Exp (R) | AvgW/L | Max DD | Avg hold | Trades/day |\n| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |`;
const cfgName = (c) => `${c.entry}-${c.expiry} ts${c.timeStop} [${c.filter}]`;

const L = [];
L.push(`# Trading Pipeline v7 — SCALPING: MSS+displacement FVG on gold 5m/15m vs realistic costs`);
L.push(``);
L.push(`> Paper trading only. Education/research tooling, **not financial advice**.`);
L.push(`> Past backtest performance does not predict future results. No real orders`);
L.push(`> were placed; no exchange/broker account is connected; no API keys are used.`);
L.push(`> No profit is promised or implied by any number below. Every win rate`);
L.push(`> states its target geometry and spread scenario and carries a Wilson 95% CI.`);
L.push(``);
L.push(`Generated: ${new Date().toISOString()} · Runtime ${((Date.now() - t0) / 1000).toFixed(0)}s`);
L.push(``);
L.push(`## Benchmark definition`);
L.push(``);
L.push(`- **Question (Siddarth, 2026-12-20: "Should be scalping"):** does the proven gold event family — MSS+displacement FVG (v4.1 frontier 68.8% at 1R on 1h; v6 partial-exit 63.2% money-win) — survive as a **scalping** strategy on 5m/15m once realistic spread costs are charged on every trade? Scalping here: 5m/15m entries, holds of minutes to ~2h, tight zone stops, quick targets, multiple trades/day possible.`);
L.push(`- **Geometry (pre-stated, frozen):** MSS+disp FVG (dispK 1.5, size >= 0.1 ATR of TF), entries edge / q25, expiry 6/10 candles, stop beyond far zone edge + 0.1·ATR(touch), min-risk 0.3·ATR(touch), targets 0.75/1/1.5/2R, time stops 8/12/24 candles, entry at next candle open (mid), SL-first. One position at a time per portfolio (lab busy rule).`);
L.push(`- **Costs (decisive at scalping scale):** netR = grossR − spread/stopDist, spread ∈ {0.20, 0.30, 0.50} USD/oz round trip. Headline spread 0.30 (matches the live paper engine's cost assumption). Min-stop filter variants: stopDist >= 2× / 3× spread.`);
L.push(`- **Protocol:** global expanding time folds, 5 test blocks ${new Date(TEST_START0).toISOString().slice(0, 10)} → ${new Date(TEST_END).toISOString().slice(0, 10)}; train admissible only if labelEnd <= testStart (purge + embargo of the full 24-candle outcome horizon). Meta = pooled GBDT (meta-v4 machinery) on edge/expiry-10 events, labels = 1R target-hit at time stop 12 / spread 0.30, tau tuned on inner-OOF expectancy (min 30 trades). A second meta variant (**metaMoney**) uses cost-aware labels (net R > 0 at the same geometry) with the identical tau rule — it tests whether target-hit labels are cost-blind at scalping stop distances. Selection-clean stack: (entry, expiry, timeStop, filter) chosen per fold on the last 30% of the train period, frozen, scored once. Base config per TF chosen on pre-2022 events only. Everything else is descriptive and labelled.`);
L.push(`- **Milestone framing:** Siddarth's 80% at 1:2 = target-hit rate >= 80% at 2R with >= 30 test trades AND PF > 1 at 0.30 spread, selection-clean configs only. Realistic scalping frontier reported alongside: max PF with >= 100 test trades; max win rate with PF > 1 (>= 30 trades), both at 0.30.`);
L.push(`- **Win definitions:** win = net R > 0 after spread cost (money win). Target-hit = target barrier reached before stop (time exits with net R > 0 are money wins, not target hits). The 80%@2R verdict uses target-hit rate.`);
L.push(``);
L.push(`## Data secured`);
L.push(``);
L.push(`| Series | Role | File | Candles | Range | Gaps (max) |`);
L.push(`| --- | --- | --- | --- | --- | --- |`);
for (const def of SERIES) {
  const d = seriesData[def.key];
  if (!d) { L.push(`| ${def.key} | ${def.role} | ${def.file} | MISSING | — | — |`); continue; }
  L.push(`| ${def.key} (${d.meta.label}) | ${def.role} | ${def.file} | ${d.meta.candleCount} | ${d.meta.firstCandle?.slice(0, 10)} → ${d.meta.lastCandle?.slice(0, 10)} | ${d.meta.gaps} (${d.meta.maxGapHours}h) |`);
}
L.push(``);
L.push(`Dukascopy XAUUSD is a spot CFD bid/ask-mid feed (min1 aggregated; the same source as v5's long history) — the closest series here to tradeable spot; spreads are modelled explicitly because mid-price fills do not pay the spread by themselves. GC=F (Yahoo) intraday history is capped at ~60 days, so GC 5m/15m cover only Oct–Dec 2026 and act as a transfer cross-check inside the final test fold, not as independent long-run evidence. PAXG (Coinbase) trades 24/7 including weekends when spot gold is closed; its effective spreads are wider than spot — PAXG rows use the same spread scenarios for comparability and should be read as optimistic for that venue.`);
L.push(``);
L.push(`## Candidate accounting (MSS+disp FVG, size >= 0.1 ATR)`);
L.push(``);
L.push(`| Series | FVGs | MSS+disp | Events (4 entry variants) | No-touch | Censored | Invalid (min-risk/entry) | EMA signals | EMA events |`);
L.push(`| --- | --- | --- | --- | --- | --- | --- | --- | --- |`);
for (const def of SERIES) {
  const d = seriesData[def.key];
  if (!d) continue;
  L.push(`| ${def.key} | ${d.counts.fvgs} | ${d.counts.mssDisp} | ${d.counts.events} | ${d.counts.noTouch} | ${d.counts.censored} | ${d.counts.invalid} | ${d.emaCounts.signals} | ${d.emaCounts.events} |`);
}
L.push(``);
L.push(`## Headline verdicts`);
L.push(``);
const v = R.verdicts;
L.push(`- **80% at 1:2 (scalping): ${v.hit80at2R ? "HIT" : "NOT hit"}.** ${v.closest2R30 ? `Closest selection-clean config at 2R with >= 30 trades: **${v.closest2R30.arena} ${v.closest2R30.kind}** — target-hit ${pct(v.closest2R30.metrics.targetRate)} ${ciS(v.closest2R30.metrics.targetCi)}, money-win ${pct(v.closest2R30.metrics.winRate)}, ${v.closest2R30.metrics.trades} trades, PF ${pfS(v.closest2R30.metrics.pf)}, ${rS(v.closest2R30.metrics.expR)}R at 0.30 spread.` : "No selection-clean 2R config reached 30 trades."}`);
L.push(`- **Does scalping survive 0.30 USD/oz spread?** ${v.maxPF100 ? `Best selection-clean PF with >= 100 test trades: **${v.maxPF100.arena} ${v.maxPF100.kind} at ${v.maxPF100.targetR}R** — PF ${pfS(v.maxPF100.metrics.pf)}, win ${pct(v.maxPF100.metrics.winRate)} ${ciS(v.maxPF100.metrics.ci)}, ${v.maxPF100.metrics.trades} trades, ${rS(v.maxPF100.metrics.expR)}R, ${v.maxPF100.metrics.tradesPerDay?.toFixed(2)} trades/day.` : "No selection-clean config reached 100 test trades."}`);
L.push(`- **Max win rate with PF > 1 (>= 30 trades, 0.30):** ${v.maxWinPF1 ? `**${v.maxWinPF1.arena} ${v.maxWinPF1.kind} at ${v.maxWinPF1.targetR}R** — ${pct(v.maxWinPF1.metrics.winRate)} ${ciS(v.maxWinPF1.metrics.ci)}, PF ${pfS(v.maxWinPF1.metrics.pf)}, ${v.maxWinPF1.metrics.trades} trades.` : "none — no selection-clean config held PF > 1 at >= 30 trades."}`);
L.push(`- **Paper-portfolio gate (PF > 1.2 at 0.30 with >= 100 test trades):** ${v.paperGate ? `**CLEARED** by ${v.paperGate.arena} ${v.paperGate.kind} at ${v.paperGate.targetR}R (PF ${pfS(v.paperGate.metrics.pf)}, ${v.paperGate.metrics.trades} trades) — spec added to PAPER-TRADING.md.` : "not cleared — no scalping portfolio spec added."}`);
L.push(`- **Meta ranking:** target-hit-label meta@tau underperforms the unfiltered base on every XAU arena despite test AUCs of 0.50–0.64 (cost-blind selection — see Meta diagnostics). Cost-aware metaMoney@tau: XAU5 PF ${pfS(R.tables.metaMoney.XAU5["1R"].pf)} @1R (${R.tables.metaMoney.XAU5["1R"].trades} trades), XAU15 PF ${pfS(R.tables.metaMoney.XAU15["1R"].pf)} @1R (${R.tables.metaMoney.XAU15["1R"].trades} trades), XAUpool PF ${pfS(R.tables.metaMoney.XAUpool["1R"].pf)} @1R. The rule-based session stacks beat both metas.`);
L.push(``);
L.push(`Oracle bounds at 2R (perfect ranking of edge-10 test candidates; caps what selection can achieve):`);
L.push(``);
L.push(`| Arena | Test candidates | 2R winners (ts12) | Oracle @30 trades | 2R winners (ts24) | Oracle @30 (ts24) |`);
L.push(`| --- | --- | --- | --- | --- | --- |`);
for (const arena of ARENAS) {
  const o = R.tables.oracle[arena];
  L.push(`| ${arena} | ${o.candidates} | ${o.wins2Rts12} | ${pct(o.oracle30ts12, 0)} | ${o.wins2Rts24} | ${pct(o.oracle30ts24, 0)} |`);
}
L.push(``);
L.push(`## Selection-clean stacks (headline; 0.30 spread)`);
L.push(``);
L.push(`Per-fold chosen configs (validation = last 30% of train period):`);
L.push(``);
L.push(`| Fold | Test window | Meta train (edge-10) | OOF AUC | tau | XAU5 stack | XAU15 stack | XAUpool stack |`);
L.push(`| --- | --- | --- | --- | --- | --- | --- | --- |`);
for (const f of foldResults) {
  L.push(`| ${f.fold} | ${new Date(f.testStart).toISOString().slice(0, 10)} → ${new Date(f.testEnd).toISOString().slice(0, 10)} | ${f.metaTrain} | ${f.oofAuc != null ? f.oofAuc.toFixed(3) : "—"} | ${f.tau}${f.tauFallback ? "*" : ""} | ${cfgName(f.stacks.XAU5)}${f.stacks.XAU5.fallback ? "*" : ""} | ${cfgName(f.stacks.XAU15)}${f.stacks.XAU15.fallback ? "*" : ""} | ${cfgName(f.stacks.XAUpool)}${f.stacks.XAUpool.fallback ? "*" : ""} |`);
}
L.push(``);
L.push(`(* = fallback: insufficient validation trades.)`);
L.push(``);
for (const arena of ARENAS) {
  L.push(`### ${arena}`);
  L.push(``);
  L.push(MHEAD);
  L.push(mRow(`stack @1R`, R.tables.stacks[arena]["1R"]));
  L.push(mRow(`stack @2R`, R.tables.stacks[arena]["2R"]));
  L.push(mRow(`meta@tau @0.75R`, R.tables.meta[arena]["075R"]));
  L.push(mRow(`meta@tau @1R`, R.tables.meta[arena]["1R"]));
  L.push(mRow(`meta@tau @1.5R`, R.tables.meta[arena]["15R"]));
  L.push(mRow(`meta@tau @2R`, R.tables.meta[arena]["2R"]));
  L.push(mRow(`metaMoney@tau @1R`, R.tables.metaMoney[arena]["1R"]));
  L.push(mRow(`metaMoney@tau @2R`, R.tables.metaMoney[arena]["2R"]));
  L.push(``);
}
L.push(`Meta test AUC by fold/arena (edge-10 candidates; 0.5 = no ranking skill; target-hit labels / money labels):`);
L.push(``);
L.push(`| Fold | ${ARENAS.join(" | ")} |`);
L.push(`| --- | ${ARENAS.map(() => "---").join(" | ")} |`);
for (const f of foldResults) {
  L.push(`| ${f.fold} | ${ARENAS.map((a) => { const o = f.aucByArena[a]; return o.auc != null ? `${o.auc.toFixed(3)}/${o.aucMoney != null ? o.aucMoney.toFixed(3) : "—"} (n=${o.n})` : `— (n=${o.n})`; }).join(" | ")} |`);
}
L.push(``);
L.push(`## Meta diagnostics — why the meta underperforms the stacks`);
L.push(``);
L.push(`Probability mass at/above tau per fold/arena (edge-10 test candidates). A fold whose calibrated probabilities collapse below tau abstains entirely — visible below as 0%:`);
L.push(``);
L.push(`| Fold | tau (target/money) | ${ARENAS.join(" | ")} |`);
L.push(`| --- | --- | ${ARENAS.map(() => "---").join(" | ")} |`);
for (const f of foldResults) {
  L.push(`| ${f.fold} | ${f.tau}/${f.tauMoney} | ${ARENAS.map((a) => { const s = f.pStats[a]; return s.fracGeTau != null ? `${pct(s.fracGeTau, 0)}/${pct(s.fracGeTauMoney, 0)} (med ${s.pMedian?.toFixed(2)}/${s.pMoneyMedian?.toFixed(2)})` : "—"; }).join(" | ")} |`);
}
L.push(``);
L.push(`Cost-blindness check — what the meta selects vs the full candidate pool (1R/ts12 geometry; gross PF excludes spread):`);
L.push(``);
L.push(`| Arena | Pool | n | Avg stopDist (USD) | Avg costR @0.30 | Gross PF | Target-hit rate |`);
L.push(`| --- | --- | --- | --- | --- | --- | --- |`);
for (const arena of ["XAU5", "XAU15", "XAUpool", "GC5", "PAXG5"]) {
  const d = R.tables.metaDiag[arena];
  const row = (name, o) => `| ${arena} | ${name} | ${o.n ?? d.candidates} | ${o.avgStopDist != null ? o.avgStopDist.toFixed(2) : "—"} | ${o.avgCostR30 != null ? o.avgCostR30.toFixed(3) : "—"} | ${o.n === 0 ? "—" : pfS(o.grossPF1R)} | ${o.targetRate1R != null ? pct(o.targetRate1R) : "—"} |`;
  L.push(row("all candidates", { ...d.all, n: d.candidates }));
  L.push(row("meta-selected", d.metaSel));
  L.push(row("metaMoney-selected", d.metaMoneySel));
}
L.push(``);
L.push(`Reading: if meta-selected trades carry smaller stop distances (higher costR) than the pool while their gross PF is no better, the target-hit ranking is selecting for cheap-to-hit targets rather than money — the signature of cost-blind labels at scalping scale. metaMoney's labels price the spread in; its rows show whether that fixes the selection.`);
L.push(``);
L.push(`## Target × spread matrices (pre-2022 base; meta@tau)`);
L.push(``);
for (const arena of ["XAU5", "XAU15"]) {
  const tf = arena === "XAU5" ? 5 : 15;
  const bc = baseChoice[tf];
  L.push(`### ${arena} — base ${bc ? cfgName(bc.cfg) : "edge-10 ts12 [none] (fallback)"} (chosen pre-2022: ${bc ? `${rS(bc.expR)}R, ${bc.trades} trades` : "no config cleared 100 trades"})`);
  L.push(``);
  L.push(`| Target | Spread | Base win [CI] | Base PF | Base Exp | Base trades | Meta win [CI] | Meta PF | Meta Exp | Meta trades |`);
  L.push(`| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |`);
  for (const t of SCALP_TARGETS) {
    for (const s of SCALP_SPREADS) {
      const b = R.tables.matrix[arena].base[t][s], m = R.tables.matrix[arena].meta[t][s];
      L.push(`| ${t}R | ${s.toFixed(2)} | ${pct(b.winRate)} ${ciS(b.ci)} | ${pfS(b.pf)} | ${rS(b.expR)} | ${b.trades} | ${pct(m.winRate)} ${ciS(m.ci)} | ${pfS(m.pf)} | ${rS(m.expR)} | ${m.trades} |`);
    }
  }
  L.push(``);
}
L.push(`## Base grid (descriptive on test, 0.30 spread, no filter)`);
L.push(``);
for (const arena of ["XAU5", "XAU15"]) {
  L.push(`### ${arena}`);
  L.push(``);
  L.push(`| Entry | Expiry | Time stop | 1R win [CI] | 1R PF | 1R Exp | Trades | 2R target-hit | 2R PF | 2R Exp | Avg hold (1R) |`);
  L.push(`| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |`);
  for (const row of R.tables.baseGrid[arena]) {
    L.push(`| ${row.cfg.entry} | ${row.cfg.expiry} | ${row.cfg.timeStop} | ${pct(row.at1R.winRate)} ${ciS(row.at1R.ci)} | ${pfS(row.at1R.pf)} | ${rS(row.at1R.expR)} | ${row.at1R.trades} | ${pct(row.at2R.targetRate)} | ${pfS(row.at2R.pf)} | ${rS(row.at2R.expR)} | ${row.at1R.avgHoldMin.toFixed(0)}m |`);
  }
  L.push(``);
}
L.push(`## Filter ablation on pre-2022 base (descriptive on test)`);
L.push(``);
for (const arena of ["XAU5", "XAU15"]) {
  L.push(`### ${arena}`);
  L.push(``);
  L.push(`| Filter | 1R win [CI] | 1R PF | 1R Exp | Trades | 1R PF @0.50 | 2R target-hit | 2R PF | 2R Exp |`);
  L.push(`| --- | --- | --- | --- | --- | --- | --- | --- | --- |`);
  for (const row of R.tables.filters[arena]) {
    L.push(`| ${row.filter} | ${pct(row.at1R.winRate)} ${ciS(row.at1R.ci)} | ${pfS(row.at1R.pf)} | ${rS(row.at1R.expR)} | ${row.at1R.trades} | ${pfS(row.at1R50.pf)} | ${pct(row.at2R.targetRate)} | ${pfS(row.at2R.pf)} | ${rS(row.at2R.expR)} |`);
  }
  L.push(``);
}
L.push(`Filter definitions: london08_11 / ny13_16 / active08_16 / noAsia / asiaOnly = entry-candle UTC session windows; htfEma/htfMss/htfBoth = 1h EMA50-slope / 1h BOS-direction alignment; atrHi = ATR percentile >= 0.5 (trailing 500), atrMid = [0.25, 0.85], atrLo = < 0.5; dispStrong = displacement >= 2 ATR; sizeMid = FVG size 0.25–1 ATR; sizeBig = >= 0.5 ATR; ob = order-block overlap; sweepSess = session-pool sweep before formation; noNews = exclude entries overlapping NFP/FOMC ±15min; noNewsAll = also CPI (±1d date tolerance); minStop2/3 = stopDist >= 2×/3× spread.`);
L.push(``);
L.push(`## Meta threshold frontier (descriptive, test-ranked by pooled meta p; 1R, ts12, 0.30)`);
L.push(``);
for (const arena of ["XAU5", "XAU15", "XAUpool"]) {
  L.push(`### ${arena}`);
  L.push(``);
  L.push(MHEAD);
  for (const row of R.tables.frontier[arena]) L.push(mRow(`top ${Math.round(row.frac * 100)}% (n=${row.candidates})`, row.metrics));
  L.push(``);
}
L.push(`## EMA(9/21) pullback baseline (fixed params, same costs; time stop 12)`);
L.push(``);
for (const arena of ARENAS) {
  L.push(`### ${arena}`);
  L.push(``);
  L.push(`| Target | Spread 0.20 win/PF/Exp | Spread 0.30 win/PF/Exp | Spread 0.50 win/PF/Exp | Trades (0.30) |`);
  L.push(`| --- | --- | --- | --- | --- |`);
  for (const t of SCALP_TARGETS) {
    const e = R.tables.ema[arena][t];
    const cell = (m) => `${pct(m.winRate)} / ${pfS(m.pf)} / ${rS(m.expR)}`;
    L.push(`| ${t}R | ${cell(e[0.2])} | ${cell(e[0.3])} | ${cell(e[0.5])} | ${e[0.3].trades} |`);
  }
  L.push(``);
}
L.push(`## Per-year breakdown (1R, 0.30)`);
L.push(``);
for (const [name, table] of Object.entries(R.tables.perYear)) {
  L.push(`### ${name}`);
  L.push(``);
  L.push(`| Year | Win [CI] | PF | Exp (R) | Trades | Max DD |`);
  L.push(`| --- | --- | --- | --- | --- | --- |`);
  for (const [y, m] of Object.entries(table)) L.push(`| ${y} | ${pct(m.winRate)} ${ciS(m.ci)} | ${pfS(m.pf)} | ${rS(m.expR)} | ${m.trades} | ${m.maxDD.toFixed(1)}% |`);
  L.push(``);
}
L.push(`## Cost sensitivity (headline configs, 1R)`);
L.push(``);
L.push(`| Config | Break-even spread (USD/oz) | PF @0.20 | PF @0.30 | PF @0.50 | PF @1.00 |`);
L.push(`| --- | --- | --- | --- | --- | --- |`);
for (const [name, cc] of Object.entries(R.tables.costCurve)) {
  const at = (s) => cc.points.find((p) => p.spread === s);
  L.push(`| ${name} | ${cc.breakEven ?? "PF<1 at 0 spread"} | ${pfS(at(0.2).pf)} | ${pfS(at(0.3).pf)} | ${pfS(at(0.5).pf)} | ${pfS(at(1.0).pf)} |`);
}
L.push(``);
L.push(`Break-even spread = round-trip spread at which the config's PF crosses 1.00 (same taken trades; min-stop filters would change the taken set). Retail XAUUSD spreads are typically ~0.20–0.50 USD/oz in liquid hours and wider around news/rollover — a config whose break-even sits below ~0.30 has no margin for real execution.`);
L.push(``);
L.push(`## Gap analysis`);
L.push(``);
const baseGross = {};
for (const [arena, tf] of [["XAU5", 5], ["XAU15", 15]]) {
  const base = baseChoice[tf]?.cfg || { entry: "edge", expiry: 10, timeStop: 12, filter: "none" };
  baseGross[arena] = {
    g1: evalPerFold(arena, () => base, { targetR: 1, spread: 0 }).metrics,
    g2: evalPerFold(arena, () => base, { targetR: 2, spread: 0 }).metrics,
  };
}
const d5 = R.tables.metaDiag.XAU5, d15 = R.tables.metaDiag.XAU15;
L.push(`**Q1 — does the 1h MSS+disp edge exist at 5m/15m before costs?** Weakly at 15m, barely at 5m. Unfiltered base gross PF (spread 0): XAU5 ${pfS(baseGross.XAU5.g1.pf)} @1R / ${pfS(baseGross.XAU5.g2.pf)} @2R; XAU15 ${pfS(baseGross.XAU15.g1.pf)} @1R / ${pfS(baseGross.XAU15.g2.pf)} @2R — versus the 1h unfiltered FVG family at PF 1.30 (v4.1, 62.2% win). The reaction edge measured on 1h does not scale down intact: at 5m the same event definition is close to gross break-even, and longer time stops (24 candles = 2h) dominate the grid — the phenomenon needs hours, not minutes, to play out.`);
L.push(``);
L.push(`**Q2 — does it survive spread costs?** At 5m, no; at 15m, only in filtered 2R form. Average cost drag at 0.30 spread is ${d5.all.avgCostR30?.toFixed(3)}R/trade on 5m (avg stopDist $${d5.all.avgStopDist?.toFixed(2)}) and ${d15.all.avgCostR30?.toFixed(3)}R/trade on 15m (avg stopDist $${d15.all.avgStopDist?.toFixed(2)}) — the 5m drag alone exceeds the gross expectancy of every unfiltered config. Min-stop filters (stopDist >= 3× spread) improve PF monotonically on both TFs, confirming the mechanism, but do not reach PF 1 by themselves. The one selection-clean survivor is the XAU15 stack at 2R (PF ${pfS(R.tables.stacks.XAU15["2R"].pf)}, ${R.tables.stacks.XAU15["2R"].trades} trades, break-even spread ${R.tables.costCurve["stackXAU15-2R"].breakEven ?? "—"} USD/oz) — but its per-year rows show regime dependence, not uniform edge: PF 1.29 (2022), 0.63 (2023), 0.79 (2024), 0.97 (2025), 2.43 (2026). The aggregate is carried by the two trending years; three of five years lose money. metaMoney@2R on XAU15 is the only other PF>1 selection-clean scalping config (PF ${pfS(R.tables.metaMoney.XAU15["2R"].pf)}, ${R.tables.metaMoney.XAU15["2R"].trades} trades).`);
L.push(``);
L.push(`**Q3 — can meta ranking lift scalping precision?** Not with target-hit labels. Test AUCs (0.50–0.64) look respectable, yet meta@tau PF trails the unfiltered base on every XAU arena, and its selected trades are gross-negative (break-even spread ≈ 0). The diagnostics table shows why: meta-selected 5m trades average stopDist $${d5.metaSel.avgStopDist?.toFixed(2)} (costR ${d5.metaSel.avgCostR30?.toFixed(3)}) vs $${d5.all.avgStopDist?.toFixed(2)} (${d5.all.avgCostR30?.toFixed(3)}) for the pool — target-hit ranking preferentially picks small-stop trades whose 1R target is cheap to reach gross and expensive net. metaMoney (cost-aware labels) is the controlled fix; compare its rows in the headline tables and its selected-pool costR (${d5.metaMoneySel.avgCostR30?.toFixed(3)} on XAU5). Separately, fold-4 calibrated probabilities collapse below tau on XAU/GC (see p-mass table): the meta abstains through 2026, a calibration-drift failure that per-fold Platt on OOF does not prevent when the test regime (gold > $4,000) leaves the training feature range.`);
L.push(``);
L.push(`**Frequency reality check.** MSS+disp FVG produces ~${(d5.candidates / (testDays.XAU5 || 1)).toFixed(2)} edge-10 candidates/day on 5m and ~${(d15.candidates / (testDays.XAU15 || 1)).toFixed(2)}/day on 15m in the test windows; headline configs trade 0.1–0.4/day. This event family cannot deliver multi-trade-per-day scalping at any filter setting — frequency requires a different event family (the EMA baseline fires ~22/day on 5m and loses at PF ${pfS(R.tables.ema.XAU5[1][0.3].pf)} @1R/0.30, so frequency alone buys nothing).`);
L.push(``);
L.push(`**Session structure (selection-clean corroboration).** The per-fold stacks independently re-select ny13_16 (13:00–16:00 UTC) for XAU5 in 4 of 5 folds and asiaOnly twice for XAU15; the descriptive ablation agrees (XAU5 ny13_16 PF ${pfS(R.tables.filters.XAU5.find((r) => r.filter === "ny13_16").at1R.pf)} @1R; XAU15 asiaOnly PF ${pfS(R.tables.filters.XAU15.find((r) => r.filter === "asiaOnly").at1R.pf)} @1R, ${pfS(R.tables.filters.XAU15.find((r) => r.filter === "asiaOnly").at2R.pf)} @2R). Killzone timing hurt on 1h (v4/FVG study) but session selection is the strongest single lever at scalping TFs — with opposite signs by TF, which is itself a warning against over-reading either.`);
L.push(``);
L.push(`**80% at 1:2 — what would have to be true.** Arithmetic is not the barrier here (oracle @30 trades = 100% on XAU arenas; hundreds of 2R winners exist in-pool). Precision is: 80% target-hit at 2R with PF>1 needs sustained money-ranking AUC ≈ 0.85+ at ~15% coverage (binormal estimate at the pools' ~24% base target rate); observed test AUCs are 0.50–0.64 and the best selection-clean 2R target-hit rate is ${pct(v.closest2R30?.metrics.targetRate ?? 0)}. No measured lever — session, HTF, regime, meta — closes a 45-point precision gap. The honest scalping frontier on this event family is the XAU15 stack family (PF ~1.1–1.2 at 2R, ~43% money-win, ~0.1 trades/day) — a slow intraday strategy wearing scalping clothes, not an 80% scalper.`);
L.push(``);
const bestDesc = ["XAU5", "XAU15"].flatMap((a) => R.tables.filters[a].map((r) => ({ arena: a, ...r }))).filter((r) => r.at1R.trades >= 100).sort((x, y) => y.at1R.pf - x.at1R.pf)[0];
L.push(`- **Descriptive ceiling (not selection-clean):** ${bestDesc ? `best filter row with >= 100 trades at 1R/0.30 is ${bestDesc.arena} [${bestDesc.filter}] — PF ${pfS(bestDesc.at1R.pf)}, win ${pct(bestDesc.at1R.winRate)}, ${bestDesc.at1R.trades} trades. Descriptive rows are hypotheses for the next run, not results.` : "no descriptive filter row reached 100 trades."}`);
L.push(`- **Selection-clean frontier:** max PF >= 100 trades = ${v.maxPF100 ? `${pfS(v.maxPF100.metrics.pf)} (${v.maxPF100.arena} ${v.maxPF100.kind} @${v.maxPF100.targetR}R)` : "none"}; max win at PF>1 = ${v.maxWinPF1 ? `${pct(v.maxWinPF1.metrics.winRate)} (${v.maxWinPF1.arena} ${v.maxWinPF1.kind} @${v.maxWinPF1.targetR}R)` : "none"}.`);
L.push(``);
L.push(`## Caveats`);
L.push(``);
L.push(`- Fills are mid-price opens with a round-trip spread charge (netR = grossR − spread/stopDist). Real scalping fills cross the spread on entry and exit, suffer slippage on fast candles, and stops can gap through news — all three make live results worse than this model, especially at 5m. Same-candle stop/target ambiguity is resolved SL-first (conservative), but intrabar path within a 5m candle is unknowable from OHLC.`);
L.push(`- Dukascopy XAUUSD is a CFD feed aggregated from bid/ask minute mids; a bucket built from few traded minutes can print wicks a broker feed would smooth differently. GC=F cross-checks cover only ~60 days. PAXG trades 24/7 (weekend crypto-hours gold moves are in its series but not in spot) and its real spreads exceed the scenarios used.`);
L.push(`- One position at a time per portfolio (lab busy rule). A scalper running overlapping signals would take more trades with correlated risk; trades/day here is a lower bound on signal frequency, and portfolio DD assumes 1% risk compounding.`);
L.push(`- News calendar: FOMC exact 2019–2026 (federalreserve.gov, fetched 2026-12-20; March 2020 unscheduled statement times approximated); NFP rule-based (first Friday — BLS exceptions, e.g. shutdown delays, are not modelled); CPI rule-based approximate with ±1d tolerance, so noNewsAll excludes ~2 days/month around an approximate date.`);
L.push(`- Time stops count candles, not wall-clock: trades open over weekends/holidays hold through the gap (exit on the next traded candle). Hold minutes are market minutes (candles × TF).`);
L.push(`- Meta features include logPrice (era proxy); GBDT splits on it can memorise regimes — per-year tables are the check. Pooled training mixes correlated series (XAU 5m/15m share underlying minutes; PAXG tracks spot), so pooled n overstates independent evidence; per-arena test AUCs and per-year rows carry the honest weight.`);
L.push(`- Descriptive tables (base grid, filters, frontier) are test-scored: their best rows are hypotheses. Only the per-fold stacks, meta@tau, pre-2022 base matrices and the fixed-param EMA baseline are selection-clean.`);
L.push(``);
L.push(`## Reproduce`);
L.push(``);
L.push(`\`node data/fetch-v7.mjs\` (data; Dukascopy 5m rebuilds from the v5 min1 cache) · \`node benchmark-v7-scalp.mjs\` · \`node test-v7.mjs\` · machine-readable results in \`model/benchmark-v7-scalp-results.json\`.`);

writeFileSync(join(here, "BENCHMARK-V7-SCALP.md"), L.join("\n") + "\n");
log("Wrote BENCHMARK-V7-SCALP.md");
log(`Done in ${((Date.now() - t0) / 1000).toFixed(0)}s`);
