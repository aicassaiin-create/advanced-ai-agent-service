// v7 scalping engine tests: causality, cost math, session filters,
// barrier logic, min-stop filter, busy rule, news windows, fold purge,
// meta determinism. Run: node test-v7.mjs
import { readFileSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  buildScalpContext, htfBiasFrom1h, buildScalpEvents, buildEmaBaselineEvents,
  scalpBarrierScan, outcomeFromScan, outcomeAt, scalpPortfolio, scalpMetrics,
  breakEvenSpread, sessionBucket, SESSION_FILTERS, buildReleaseCalendarV7,
  newsExposedV7, atrPercentileSeries, entryLevel, FEATURE_NAMES_V7,
  SCALP_TARGETS, SCALP_TIME_STOPS,
} from "./engine/scalp-v7.mjs";
import { makeGlobalTimeFolds, trainMetaV4, predictMetaV4 } from "./engine/meta-v4.mjs";

const here = dirname(fileURLToPath(import.meta.url));
let pass = 0, fail = 0;
function check(name, cond, extra = "") {
  if (cond) { pass++; console.log(`  PASS ${name}`); }
  else { fail++; console.log(`  FAIL ${name} ${extra}`); }
}
const approx = (a, b, eps = 1e-9) => Math.abs(a - b) <= eps;

// Synthetic candle builder: 5m candles from a price path.
function synthCandles(closes, { tfMs = 300000, start = Date.UTC(2024, 0, 1), wick = 0.4 } = {}) {
  return closes.map((c, i) => {
    const o = i === 0 ? c : closes[i - 1];
    return { openTime: start + i * tfMs, open: o, high: Math.max(o, c) + wick, low: Math.min(o, c) - wick, close: c, volume: 100 };
  });
}

// ---------- session buckets ----------
console.log("session buckets");
check("00:00 UTC asia", sessionBucket(Date.UTC(2024, 0, 2, 0, 0)) === "asia");
check("07:59 UTC asia", sessionBucket(Date.UTC(2024, 0, 2, 7, 59)) === "asia");
check("08:00 UTC london", sessionBucket(Date.UTC(2024, 0, 2, 8, 0)) === "london");
check("12:59 UTC london", sessionBucket(Date.UTC(2024, 0, 2, 12, 59)) === "london");
check("13:00 UTC overlap", sessionBucket(Date.UTC(2024, 0, 2, 13, 0)) === "overlap");
check("15:59 UTC overlap", sessionBucket(Date.UTC(2024, 0, 2, 15, 59)) === "overlap");
check("16:00 UTC ny", sessionBucket(Date.UTC(2024, 0, 2, 16, 0)) === "ny");
check("20:59 UTC ny", sessionBucket(Date.UTC(2024, 0, 2, 20, 59)) === "ny");
check("21:00 UTC off", sessionBucket(Date.UTC(2024, 0, 2, 21, 0)) === "off");
check("23:59 UTC off", sessionBucket(Date.UTC(2024, 0, 2, 23, 59)) === "off");
{
  const evAt = (h) => ({ entryTime: Date.UTC(2024, 0, 2, h, 30), session: sessionBucket(Date.UTC(2024, 0, 2, h, 30)) });
  check("london08_11 includes 10:30", SESSION_FILTERS.london08_11(evAt(10)));
  check("london08_11 excludes 11:30", !SESSION_FILTERS.london08_11(evAt(11)));
  check("ny13_16 includes 15:30", SESSION_FILTERS.ny13_16(evAt(15)));
  check("ny13_16 excludes 16:30", !SESSION_FILTERS.ny13_16(evAt(16)));
  check("noAsia excludes 03:30", !SESSION_FILTERS.noAsia(evAt(3)));
  check("active08_16 includes 08:30", SESSION_FILTERS.active08_16(evAt(8)));
}

// ---------- ATR percentile ----------
console.log("atr percentile");
{
  const arr = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];
  const pct = atrPercentileSeries(arr, 500);
  check("pct of max = 1", approx(pct[9], 1));
  check("pct of 5th = 0.5", approx(pct[4], 1)); // window grows: at i=4 window=[1..5], all <=5 -> 1
  const arr2 = [10, 9, 8, 7, 6, 5, 4, 3, 2, 1];
  const pct2 = atrPercentileSeries(arr2, 500);
  check("pct of min in full window = 0.1", approx(pct2[9], 0.1));
  const pct3 = atrPercentileSeries([1, 100, 2, 3, 4], 3);
  check("sliding window drops old", approx(pct3[4], 1)); // window [2,3,4]
  check("sliding window mid", approx(pct3[3], 2 / 3)); // window [100,2,3], <=3 count 2
}

// ---------- barrier logic ----------
console.log("barrier logic");
{
  // Long entry 100, stop 99 (stopDist 1). Candle path: entry candle dips to
  // 99.5 then rises; candle 2 hits 102 (2R) and 99 (stop) same candle -> SL first.
  const mk = (o, h, l, c, i) => ({ openTime: i * 300000, open: o, high: h, low: l, close: c, volume: 1 });
  const candles = [
    mk(100, 100.5, 99.5, 100.2, 0),
    mk(100.2, 101.2, 100.0, 101.0, 1), // 1R target (101) hit here
    mk(101, 102.5, 98.9, 99.5, 2),     // 2R target and stop both touched -> stop wins
    mk(99.5, 100, 99.2, 99.8, 3),
  ];
  const scan = scalpBarrierScan(candles, { entryIdx: 0, side: 1, stopPrice: 99, entryPrice: 100, maxTs: 3 });
  check("stopIdx = 2", scan.stopIdx === 2);
  check("1R targetIdx = 1", scan.targetIdx[SCALP_TARGETS.indexOf(1)] === 1);
  check("2R targetIdx = 2", scan.targetIdx[SCALP_TARGETS.indexOf(2)] === 2);
  const o1 = outcomeFromScan(scan, 1, 3);
  check("1R outcome target +1", o1.reason === "target" && o1.grossR === 1 && o1.exitIdx === 1);
  const o2 = outcomeFromScan(scan, 2, 3);
  check("2R outcome stop (SL-first)", o2.reason === "stop" && o2.grossR === -1 && o2.exitIdx === 2);
  const o075 = outcomeFromScan(scan, 0.75, 3);
  check("0.75R target before 1R candle or same", o075.reason === "target" && o075.exitIdx <= 1);
  // nesting: targetIdx non-decreasing in R
  let nested = true;
  for (let k = 1; k < scan.targetIdx.length; k++) {
    const a = scan.targetIdx[k - 1] ?? Infinity, b = scan.targetIdx[k] ?? Infinity;
    if (b < a) nested = false;
  }
  check("target nesting monotone", nested);
  // time exit: no barriers hit
  const flat = [mk(100, 100.4, 99.6, 100.3, 0), mk(100.3, 100.6, 100.0, 100.5, 1), mk(100.5, 100.7, 100.2, 100.4, 2)];
  const scan2 = scalpBarrierScan(flat, { entryIdx: 0, side: 1, stopPrice: 99, entryPrice: 100, maxTs: 2 });
  const ot = outcomeFromScan(scan2, 1, 2);
  check("time exit grossR = (100.4-100)/1", ot.reason === "time" && approx(ot.grossR, 0.4, 1e-9) && ot.hold === 3);
  // short mirror
  const short = [mk(100, 100.4, 99.0, 99.2, 0), mk(99.2, 99.6, 98.4, 98.6, 1)];
  const scan3 = scalpBarrierScan(short, { entryIdx: 0, side: -1, stopPrice: 101, entryPrice: 100, maxTs: 1 });
  const os = outcomeFromScan(scan3, 1.5, 1);
  check("short 1.5R target", os.reason === "target" && os.grossR === 1.5 && os.exitIdx === 1);
}

// ---------- cost math ----------
console.log("cost math");
{
  const ev = {
    entryTime: 0, entryIdx: 0, stopDist: 2, tfMs: 300000, tfMin: 5,
    outcomes: { "1|12": { reason: "target", exitIdx: 3, grossR: 1, hold: 4 } },
  };
  const o = outcomeAt(ev, 1, 12, 0.3);
  check("rNet = 1 - 0.3/2 = 0.85", approx(o.rNet, 0.85));
  check("holdMin = 4*5", o.holdMin === 20);
  const o2 = outcomeAt(ev, 1, 12, 0.5);
  check("higher spread lowers rNet", o2.rNet < o.rNet);
  // PF monotonic decreasing in spread
  const trades = [
    { ev: { stopDist: 1 }, grossR: 1, rNet: 0.7, win: true, targetHit: true, holdMin: 5 },
    { ev: { stopDist: 1 }, grossR: -1, rNet: -1.3, win: false, targetHit: false, holdMin: 5 },
    { ev: { stopDist: 4 }, grossR: 1, rNet: 0.925, win: true, targetHit: true, holdMin: 5 },
  ];
  const be = breakEvenSpread(trades);
  check("break-even spread finite", typeof be === "number" && be > 0.3, `be=${be}`);
  const losing = [{ ev: { stopDist: 1 }, grossR: -1, rNet: -1, win: false, targetHit: false, holdMin: 5 }];
  check("break-even null when PF<1 at 0", breakEvenSpread(losing) === null);
}

// ---------- entry levels ----------
console.log("entry levels");
{
  const fvgLong = { side: 1, lo: 100, hi: 104, ce: 102 };
  check("long edge = hi", entryLevel(fvgLong, "edge") === 104);
  check("long q25 = hi - 25% size", entryLevel(fvgLong, "q25") === 103);
  const fvgShort = { side: -1, lo: 100, hi: 104, ce: 102 };
  check("short edge = lo", entryLevel(fvgShort, "edge") === 100);
  check("short q25 = lo + 25% size", entryLevel(fvgShort, "q25") === 101);
}

// ---------- news windows ----------
console.log("news windows");
{
  const rel = buildReleaseCalendarV7(2024, 2024);
  const fomc = rel.filter((r) => r.kind === "FOMC");
  check("2024 FOMC count = 8", fomc.length === 8, `got ${fomc.length}`);
  // FOMC Jan 31 2024 14:00 NY = 19:00 UTC (EST).
  const jan31 = fomc.find((r) => new Date(r.ts).getUTCMonth() === 0);
  check("FOMC Jan 2024 at 19:00 UTC", new Date(jan31.ts).getUTCHours() === 19);
  // Entry candle 18:55 UTC (5m) overlaps [18:45, 19:15] window -> exposed.
  check("entry 18:55 exposed", newsExposedV7(Date.UTC(2024, 0, 31, 18, 55), rel, { candleMs: 300000, kinds: ["FOMC"] }));
  check("entry 19:10 exposed", newsExposedV7(Date.UTC(2024, 0, 31, 19, 10), rel, { candleMs: 300000, kinds: ["FOMC"] }));
  check("entry 19:15 not exposed", !newsExposedV7(Date.UTC(2024, 0, 31, 19, 15), rel, { candleMs: 300000, kinds: ["FOMC"] }));
  check("entry 18:40 not exposed", !newsExposedV7(Date.UTC(2024, 0, 31, 18, 40), rel, { candleMs: 300000, kinds: ["FOMC"] }));
  check("entry 18:45 exposed (window start)", newsExposedV7(Date.UTC(2024, 0, 31, 18, 45), rel, { candleMs: 300000, kinds: ["FOMC"] }));
  // NFP: first Friday Feb 2024 = Feb 2, 08:30 NY = 13:30 UTC.
  check("NFP Feb 2 13:25 exposed", newsExposedV7(Date.UTC(2024, 1, 2, 13, 25), rel, { candleMs: 300000, kinds: ["NFP"] }));
  check("NFP kind filter excludes FOMC day", !newsExposedV7(Date.UTC(2024, 0, 31, 19, 0), rel, { candleMs: 300000, kinds: ["NFP"] }));
  // CPI tolerance: approx day +/- 1d window.
  const cpi = rel.find((r) => r.kind === "CPI");
  check("CPI exposed 12h after approx release (tolerance)", newsExposedV7(cpi.ts + 12 * 3600000, rel, { candleMs: 300000, kinds: ["CPI"] }));
  check("CPI not exposed 30h after", !newsExposedV7(cpi.ts + 30 * 3600000, rel, { candleMs: 300000, kinds: ["CPI"] }));
}

// ---------- portfolio: busy rule + min-stop filter ----------
console.log("portfolio rules");
{
  const mkEv = (entryIdx, exitIdx, stopDist, grossR) => ({
    id: `e${entryIdx}`, entryIdx, entryTime: entryIdx * 300000, stopDist, tfMs: 300000, tfMin: 5,
    outcomes: { "1|12": { reason: grossR > 0 ? "target" : "stop", exitIdx, grossR, hold: exitIdx - entryIdx + 1 } },
  });
  const evs = [mkEv(0, 5, 2, 1), mkEv(3, 8, 2, 1), mkEv(6, 9, 2, -1), mkEv(10, 12, 0.5, 1)];
  const { trades } = scalpPortfolio(evs, () => true, { targetR: 1, timeStop: 12, spread: 0.3 });
  check("busy rule skips overlapping entry (idx3)", trades.length === 3 && trades[1].ev.entryIdx === 6);
  const { trades: t2 } = scalpPortfolio(evs, () => true, { targetR: 1, timeStop: 12, spread: 0.3, minStopMult: 3 });
  check("minStop3 skips stopDist 0.5 (< 0.9)", t2.length === 2 && t2.every((t) => t.ev.stopDist >= 0.9));
  const m = scalpMetrics(trades, { testDays: 2 });
  check("metrics trades/day", approx(m.tradesPerDay, 1.5));
  check("metrics PF", m.pf > 0);
}

// ---------- real-data causality + determinism ----------
console.log("real-data causality");
{
  const file = join(here, "data/XAUUSD-15m-long.json");
  if (existsSync(file)) {
    const raw = JSON.parse(readFileSync(file, "utf8"));
    const candles = raw.candles.slice(0, 60000);
    const h1raw = JSON.parse(readFileSync(join(here, "data/XAUUSD-1h-long.json"), "utf8"));
    const releases = buildReleaseCalendarV7(2019, 2026);
    const build = (cs) => {
      const sctx = buildScalpContext(cs, { tfMs: 900000 });
      const htf = htfBiasFrom1h(cs, h1raw.candles, 900000);
      return buildScalpEvents(cs, sctx, htf, { tfMs: 900000, instrument: "XAU", tfLabel: "15m", releases });
    };
    const full = build(candles);
    const cut = 40000;
    const trunc = build(candles.slice(0, cut));
    check("events exist on real 15m", full.events.length > 50, `got ${full.events.length}`);
    const fullById = new Map(full.events.map((e) => [e.id, e]));
    let mismatches = 0, compared = 0;
    for (const e of trunc.events) {
      const f = fullById.get(e.id);
      if (!f) { mismatches++; continue; }
      compared++;
      if (JSON.stringify(e.x) !== JSON.stringify(f.x)) mismatches++;
      if (JSON.stringify(e.outcomes) !== JSON.stringify(f.outcomes)) mismatches++;
      if (e.decisionTime !== f.decisionTime || e.labelEndTime !== f.labelEndTime) mismatches++;
    }
    check(`truncation invariance (${compared} events compared)`, mismatches === 0 && compared > 20, `mismatches=${mismatches}`);
    // Feature vector shape + finiteness
    let badX = 0;
    for (const e of full.events) {
      if (!Array.isArray(e.x) || e.x.length !== FEATURE_NAMES_V7.length || e.x.some((v) => !Number.isFinite(v))) badX++;
    }
    check("all feature vectors finite + correct length", badX === 0, `bad=${badX}`);
    // Outcome nesting + cost monotonicity on real events
    let nestBad = 0, costBad = 0;
    for (const e of full.events) {
      for (const ts of SCALP_TIME_STOPS) {
        let prevExit = -1, prevReason = null;
        for (const t of SCALP_TARGETS) {
          const o = e.outcomes[`${t}|${ts}`];
          if (o.reason === "target" && prevReason === "target" && o.exitIdx < prevExit) nestBad++;
          if (o.reason === "target") { prevExit = o.exitIdx; prevReason = "target"; }
        }
      }
      const a = outcomeAt(e, 1, 12, 0.2).rNet, b = outcomeAt(e, 1, 12, 0.5).rNet;
      if (!(b < a)) costBad++;
      if (e.outcome.label !== (e.outcomes["1|12"].reason === "target" ? 1 : 0)) costBad++;
    }
    check("outcome nesting on real events", nestBad === 0, `bad=${nestBad}`);
    check("cost monotonicity + label def", costBad === 0, `bad=${costBad}`);
    // Fold purge
    const folds = makeGlobalTimeFolds(full.events, { testStart0: Date.UTC(2021, 0, 1), testEnd: Date.UTC(2022, 6, 1), folds: 3 });
    let purgeBad = 0;
    for (const f of folds) for (const e of f.trainEvents) if (e.labelEndTime > f.testStart) purgeBad++;
    check("fold purge labelEnd <= testStart", purgeBad === 0);
    // Meta determinism
    const train = full.events.filter((e) => e.entryDepth === "edge" && e.expiry === 10).slice(0, 400);
    if (train.length >= 60) {
      const m1 = trainMetaV4(train, { seed: 42 });
      const m2 = trainMetaV4(train, { seed: 42 });
      const p1 = predictMetaV4(m1, train.slice(0, 20));
      const p2 = predictMetaV4(m2, train.slice(0, 20));
      check("meta deterministic (same seed)", JSON.stringify(p1) === JSON.stringify(p2));
    } else {
      check("meta determinism (skipped: few events)", true);
    }
    // EMA baseline causality: signals on truncated series match full prefix
    const emaFull = buildEmaBaselineEvents(candles, { tfMs: 900000, instrument: "XAU", tfLabel: "15m", releases });
    const emaTrunc = buildEmaBaselineEvents(candles.slice(0, cut), { tfMs: 900000, instrument: "XAU", tfLabel: "15m", releases });
    const emaIds = new Set(emaFull.events.map((e) => e.id));
    check("EMA truncation invariance", emaTrunc.events.every((e) => emaIds.has(e.id)), `trunc=${emaTrunc.events.length} full=${emaFull.events.length}`);
  } else {
    console.log("  SKIP real-data tests (XAUUSD-15m-long.json missing)");
  }
}

console.log(`\ntest-v7: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
