// v6 tests: exit-structure barrier logic, room-feature correctness,
// candidate causality (truncation invariance), fold purge / no-leakage,
// entry-variant nesting, RF/isotonic sanity, win-definition separation.
//
// Run: node test-v6.mjs

import fs from "node:fs";
import { partialBeTrade, trailTrade } from "./engine/exits-v6.mjs";
import {
  buildFvgCandidatesV6, buildCryptoEventsV6, computeRoomFeatures, statsV6,
} from "./engine/events-v6.mjs";
import { buildGoldSeriesContext } from "./engine/events-v4.mjs";
import { makeGlobalTimeFolds } from "./engine/meta-v4.mjs";
import { trainRF, predictRF, isotonicFit, isotonicApply, greedyFilters, FILTERS_V6, aucScore } from "./engine/meta-v6.mjs";

let pass = 0, fail = 0;
const failures = [];
function ok(cond, name) {
  if (cond) pass++;
  else { fail++; failures.push(name); console.log(`FAIL: ${name}`); }
}
function approx(a, b, eps = 1e-9) { return Math.abs(a - b) <= eps; }

const H = 3600000;
function mkCandles(specs, t0 = Date.UTC(2025, 0, 1)) {
  return specs.map((s, i) => ({
    openTime: t0 + i * H,
    open: s.o, high: s.h, low: s.l, close: s.c, volume: 1,
  }));
}
const ZERO = { fee: 0, slip: 0 };

// ---------- partialBE barrier logic ----------
{
  // A: 1R then 2R -> +1.5R
  const cs = mkCandles([
    { o: 100, h: 100.4, l: 99.6, c: 100.2 },
    { o: 100.2, h: 101.5, l: 100.1, c: 101.2 },
    { o: 101.2, h: 102.5, l: 100.8, c: 102.2 },
    { o: 102.2, h: 102.4, l: 101.9, c: 102.1 },
  ]);
  const t = partialBeTrade(cs, { entryIdx: 0, side: 1, stopPrice: 99, timeStop: 3, costs: ZERO });
  ok(t && approx(t.r, 1.5) && t.reason === "target" && t.partialTaken, "partialBE A: 1R->2R = +1.5R");

  // B: 1R then BE stop -> +0.5R
  const csB = mkCandles([
    { o: 100, h: 100.4, l: 99.6, c: 100.2 },
    { o: 100.2, h: 101.5, l: 100.1, c: 101.2 },
    { o: 101.2, h: 101.4, l: 99.9, c: 100.3 },
    { o: 100.3, h: 100.6, l: 100.0, c: 100.4 },
  ]);
  const tB = partialBeTrade(csB, { entryIdx: 0, side: 1, stopPrice: 99, timeStop: 3, costs: ZERO });
  ok(tB && approx(tB.r, 0.5) && tB.reason === "be-stop", "partialBE B: 1R->BE = +0.5R");

  // C: stop and 1R same candle -> stop first, full -1R, no partial
  const csC = mkCandles([
    { o: 100, h: 101.5, l: 98.9, c: 100.5 },
    { o: 100.5, h: 101.0, l: 100.0, c: 100.8 },
  ]);
  const tC = partialBeTrade(csC, { entryIdx: 0, side: 1, stopPrice: 99, timeStop: 1, costs: ZERO });
  ok(tC && approx(tC.r, -1) && tC.reason === "stop" && !tC.partialTaken, "partialBE C: SL-first same candle");

  // D: 1R and 2R same candle (stop untouched) -> +1.5R
  const csD = mkCandles([
    { o: 100, h: 102.5, l: 99.5, c: 102.2 },
    { o: 102.2, h: 102.4, l: 101.9, c: 102.1 },
  ]);
  const tD = partialBeTrade(csD, { entryIdx: 0, side: 1, stopPrice: 99, timeStop: 1, costs: ZERO });
  ok(tD && approx(tD.r, 1.5) && tD.reason === "target", "partialBE D: 1R+2R same candle");

  // E: time exit, no partial -> r from close
  const csE = mkCandles([
    { o: 100, h: 100.4, l: 99.6, c: 100.2 },
    { o: 100.2, h: 100.6, l: 99.8, c: 100.4 },
    { o: 100.4, h: 100.5, l: 100.1, c: 100.4 },
  ]);
  const tE = partialBeTrade(csE, { entryIdx: 0, side: 1, stopPrice: 99, timeStop: 2, costs: ZERO });
  ok(tE && approx(tE.r, 0.4) && tE.reason === "time" && tE.win && !tE.targetHit, "partialBE E: time exit money win, not target win");

  // F: short mirror
  const csF = mkCandles([
    { o: 100, h: 100.4, l: 99.6, c: 99.8 },
    { o: 99.8, h: 99.9, l: 98.5, c: 98.8 },
    { o: 98.8, h: 99.2, l: 97.5, c: 97.8 },
  ]);
  const tF = partialBeTrade(csF, { entryIdx: 0, side: -1, stopPrice: 101, timeStop: 2, costs: ZERO });
  ok(tF && approx(tF.r, 1.5) && tF.reason === "target", "partialBE F: short 1R->2R");

  // G: with real costs, r strictly below zero-cost r
  const tG = partialBeTrade(cs, { entryIdx: 0, side: 1, stopPrice: 99, timeStop: 3, costs: { fee: 0.0002, slip: 0.0002 } });
  ok(tG && tG.r < 1.5 && tG.r > 1.3, "partialBE G: costs reduce R");
}

// ---------- trail barrier logic ----------
{
  const atrArr = [1, 1, 1, 1, 1, 1];
  const swings = [
    { idx: 0, type: "low", price: 100.6, confirmedAt: 2 },
    { idx: 2, type: "low", price: 101.2, confirmedAt: 4 },
  ];
  const cs = mkCandles([
    { o: 100, h: 100.4, l: 99.6, c: 100.2 },
    { o: 100.2, h: 101.3, l: 100.1, c: 101.1 }, // activates (1R=101); trail from swings confirmed<=1: none -> BE 100
    { o: 101.1, h: 101.6, l: 100.7, c: 101.4 }, // trail updates: swing 100.6-0.1=100.5
    { o: 101.4, h: 101.9, l: 100.4, c: 101.0 }, // low 100.4 <= 100.5 -> trail-stop +0.5R
    { o: 101.0, h: 101.2, l: 100.8, c: 101.1 },
    { o: 101.1, h: 101.3, l: 100.9, c: 101.2 },
  ]);
  const t = trailTrade(cs, swings, atrArr, { entryIdx: 0, side: 1, stopPrice: 99, timeStop: 5, costs: ZERO });
  ok(t && approx(t.r, 0.5) && t.reason === "trail-stop", "trail A: swing trail exit +0.5R");

  // ratchet up: higher swing low later raises stop; lower swing never lowers it
  const swings2 = [
    { idx: 0, type: "low", price: 100.6, confirmedAt: 1 },
    { idx: 2, type: "low", price: 101.2, confirmedAt: 3 },
    { idx: 3, type: "low", price: 100.1, confirmedAt: 4 },
  ];
  const cs2 = mkCandles([
    { o: 100, h: 101.3, l: 99.6, c: 101.1 }, // activate; trail=100.5 (swing confirmed<=0? confirmedAt1>0 -> BE 100; effective next candle: at j=1 trailAt(1)=100.5)
    { o: 101.1, h: 101.5, l: 100.8, c: 101.3 }, // stop 100.5 survives; trail stays 100.5
    { o: 101.3, h: 101.8, l: 101.0, c: 101.6 }, // survives; trailAt(2)=100.5
    { o: 101.6, h: 101.9, l: 101.3, c: 101.7 }, // trailAt(3): swing 101.2-0.1=101.1 -> stop 101.1
    { o: 101.7, h: 101.8, l: 101.05, c: 101.4 }, // low<=101.1 -> exit 101.1 -> +1.1R (later low swing 100.1 must not lower stop before this)
    { o: 101.4, h: 101.6, l: 101.2, c: 101.5 },
  ]);
  const t2 = trailTrade(cs2, swings2, atrArr, { entryIdx: 0, side: 1, stopPrice: 99, timeStop: 5, costs: ZERO });
  ok(t2 && approx(t2.r, 1.1) && t2.reason === "trail-stop", "trail B: ratchet up to 101.1");

  // stop before activation
  const cs3 = mkCandles([
    { o: 100, h: 100.5, l: 98.8, c: 99.2 },
    { o: 99.2, h: 99.6, l: 99.0, c: 99.4 },
  ]);
  const t3 = trailTrade(cs3, swings, atrArr, { entryIdx: 0, side: 1, stopPrice: 99, timeStop: 1, costs: ZERO });
  ok(t3 && approx(t3.r, -1) && t3.reason === "stop", "trail C: pre-activation stop");

  // regression: a PRE-ENTRY swing low far above the 2R target must not set
  // the trail (it would fabricate a fill at a price never traded post-entry)
  const preSwings = [{ idx: -5, type: "low", price: 130, confirmedAt: -3 }];
  const cs4 = mkCandles([
    { o: 100, h: 101.3, l: 99.6, c: 101.1 }, // activates at 1R
    { o: 101.1, h: 101.4, l: 100.2, c: 101.0 }, // dips to BE zone -> exit ~0R, never +30R
    { o: 101.0, h: 101.2, l: 100.5, c: 101.1 },
  ]);
  const t4 = trailTrade(cs4, preSwings, atrArr, { entryIdx: 0, side: 1, stopPrice: 99, timeStop: 2, costs: ZERO });
  ok(t4 && t4.r <= 2.0001 && t4.r > -0.01, `trail D: pre-entry swing cannot fabricate R (got ${t4?.r})`);

  // regression: trail exit R can never exceed the 2R cap
  const postSwings = [{ idx: 1, type: "low", price: 101.9, confirmedAt: 2 }];
  const cs5 = mkCandles([
    { o: 100, h: 101.3, l: 99.6, c: 101.1 },
    { o: 101.1, h: 102.0, l: 101.9, c: 101.95 },
    { o: 101.95, h: 102.05, l: 101.85, c: 102.0 },
    { o: 102.0, h: 102.1, l: 101.9, c: 102.05 },
  ]);
  const t5 = trailTrade(cs5, postSwings, atrArr, { entryIdx: 0, side: 1, stopPrice: 99, timeStop: 3, costs: ZERO });
  ok(t5 && t5.r <= 2.0001, `trail E: R capped at 2R (got ${t5?.r})`);
}

// ---------- room features ----------
{
  const candles = mkCandles(Array.from({ length: 10 }, () => ({ o: 100, h: 101, l: 99, c: 100 })));
  const ictCtx = {
    candles,
    poolsAt: () => [
      { level: 104, side: "high", kind: "priorDayHigh" },
      { level: 110, side: "high", kind: "round50" },
      { level: 96, side: "low", kind: "priorDayLow" },
    ],
    swings: [
      { type: "high", price: 103, confirmedAt: 2 },
      { type: "high", price: 120, confirmedAt: 50 },
      { type: "low", price: 95, confirmedAt: 1 },
    ],
    ranges: candles.map(() => ({ priorDayHigh: 106, priorDayLow: 94 })),
  };
  const htfCandles = [{ openTime: candles[0].openTime - 4 * H, open: 100, high: 101, low: 99, close: 100, volume: 1 }];
  const htfCtx = { swings: [{ type: "high", price: 105, confirmedAt: 0 }] };
  const room = computeRoomFeatures(ictCtx, htfCtx, htfCandles, 5, 1, 100, 99.5, 99);
  ok(approx(room.roomPoolR, 4) && room.roomPoolNone === 0, "room: pool room = 4R");
  ok(approx(room.roomSwingR, 3), "room: swing room uses confirmed swing only (3R, not 20R)");
  ok(approx(room.roomHtfR, 5), "room: HTF swing room = 5R");
  ok(approx(room.roomPriorDayR, 6), "room: prior-day room = 6R");
  ok(approx(room.roomCeR, 8), "room: CE room clipped at 8");
  ok(room.hasRoom2 === 1, "room: hasRoom2 set");
  const roomNone = computeRoomFeatures({ ...ictCtx, poolsAt: () => [{ level: 96, side: "low", kind: "x" }] }, htfCtx, htfCandles, 5, 1, 100, 99.5, 99);
  ok(roomNone.roomPoolR === 8 && roomNone.roomPoolNone === 1, "room: no opposing pool -> 8R + none flag");
  // round-number pools are excluded from pool room (a $10 grid level is
  // almost always within 2R and would make the filter vacuous)
  const roomRound = computeRoomFeatures({
    ...ictCtx,
    poolsAt: () => [
      { level: 101, side: "high", kind: "round10", round: true },
      { level: 107, side: "high", kind: "asianHigh" },
    ],
  }, htfCtx, htfCandles, 5, 1, 100, 99.5, 99);
  ok(approx(roomRound.roomPoolR, 7), "room: round pools excluded (7R to session pool, not 1R to round10)");
  const roomShort = computeRoomFeatures(ictCtx, htfCtx, htfCandles, 5, -1, 100, 100.5, 101);
  ok(approx(roomShort.roomPoolR, 4), "room: short pool room = 4R");
}

// ---------- win-definition separation ----------
{
  const trades = [
    { cand: {}, o: { r: 2.0, win: true, targetHit: true } },
    { cand: {}, o: { r: 0.4, win: true, targetHit: false } }, // time exit money win
    { cand: {}, o: { r: -1.0, win: false, targetHit: false } },
  ];
  const st = statsV6(trades);
  ok(approx(st.targetRate, 1 / 3) && approx(st.moneyRate, 2 / 3), "stats: target rate excludes time-exit money wins");
  ok(approx(st.pf, 2.4) && approx(st.expR, 1.4 / 3), "stats: PF/exp on net R");
}

// ---------- RF + isotonic ----------
{
  const X = [], y = [];
  for (let i = 0; i < 200; i++) {
    const a = i % 2;
    X.push([a * 2 + (i % 7) * 0.01, (i % 13) * 0.1, 1]);
    y.push(a);
  }
  const m1 = trainRF(X, y, { trees: 60, seed: 7 });
  const m2 = trainRF(X, y, { trees: 60, seed: 7 });
  const p1 = predictRF(m1, X), p2 = predictRF(m2, X);
  ok(p1.every((p, i) => p === p2[i]), "RF: deterministic for fixed seed");
  ok(p1.every((p) => p >= 0 && p <= 1), "RF: probs in [0,1]");
  ok(aucScore(p1, y) > 0.95, "RF: separates toy data");

  const iso = isotonicFit([0.1, 0.2, 0.3, 0.4, 0.9], [0, 0, 1, 0, 1]);
  const applied = isotonicApply(iso, [0.05, 0.15, 0.25, 0.35, 0.5, 0.95]);
  ok(applied.every((v, i) => i === 0 || v >= applied[i - 1]), "isotonic: monotone output");
  const isoPerfect = isotonicFit([0.1, 0.2, 0.8, 0.9], [0, 0, 1, 1]);
  ok(approx(isotonicApply(isoPerfect, [0.15])[0], 0) && approx(isotonicApply(isoPerfect, [0.85])[0], 1), "isotonic: perfect fit blocks");
}

// ---------- GC candidates: causality, nesting, purge ----------
const load = (p) => JSON.parse(fs.readFileSync(new URL(p, import.meta.url), "utf8")).candles;
const GC = load("./data/GC-1h.json");
const ctxFull = buildGoldSeriesContext(GC);
const full = buildFvgCandidatesV6(GC, ctxFull);
ok(full.candidates.length > 30, `GC candidates built (${full.candidates.length})`);

{
  const T = 6000;
  const trunc = GC.slice(0, T);
  const ctxTrunc = buildGoldSeriesContext(trunc);
  const part = buildFvgCandidatesV6(trunc, ctxTrunc);
  const byKey = new Map(part.candidates.map((c) => [`${c.formIdx}|${c.side}`, c]));
  let compared = 0, mismatches = 0;
  for (const c of full.candidates) {
    if (c.formIdx + 89 >= T) continue;
    const p = byKey.get(`${c.formIdx}|${c.side}`);
    if (!p) { mismatches++; continue; }
    compared++;
    const featSame = JSON.stringify(c.feat) === JSON.stringify(p.feat);
    const xSame = c.x.length === p.x.length && c.x.every((v, i) => approx(v, p.x[i], 1e-9));
    const outSame = JSON.stringify(c.entries["edge-20"]?.outcomes?.pure2R ?? null) === JSON.stringify(p.entries["edge-20"]?.outcomes?.pure2R ?? null);
    if (!featSame || !xSame || !outSame) mismatches++;
  }
  ok(compared >= 10 && mismatches === 0, `causality: truncation invariance over ${compared} candidates (mismatches=${mismatches})`);
}

{
  let nestingOk = true, depthOk = true;
  for (const c of full.candidates) {
    const e10 = c.entries["edge-10"], e20 = c.entries["edge-20"], e40 = c.entries["edge-40"];
    if (e10 && (!e20 || e20.touchIdx !== e10.touchIdx)) nestingOk = false;
    if (e20 && (!e40 || e40.touchIdx !== e20.touchIdx)) nestingOk = false;
    const ce = c.entries["ce-40"], q = c.entries["q25-40"];
    if (ce && e40 && ce.touchIdx < e40.touchIdx) depthOk = false;
    if (q && e40 && q.touchIdx < e40.touchIdx) depthOk = false;
    if (ce && q && ce.touchIdx < q.touchIdx) depthOk = false;
  }
  ok(nestingOk, "entry nesting: expiry 10 subset of 20 subset of 40 (same touch)");
  ok(depthOk, "entry depth order: edge <= q25 <= CE touch");
}

{
  const pool = full.candidates.filter((c) => c.outcome);
  const folds = makeGlobalTimeFolds(pool, { testStart0: Date.UTC(2025, 3, 1), testEnd: Date.UTC(2026, 11, 20), folds: 5 });
  let purgeOk = true;
  for (const f of folds) {
    for (const e of f.trainEvents) {
      if (!(e.labelEndTime <= f.testStart && e.decisionTime < f.testStart)) purgeOk = false;
    }
    for (const e of f.testEvents) {
      if (!(e.decisionTime >= f.testStart && e.decisionTime < f.testEnd)) purgeOk = false;
    }
  }
  ok(purgeOk, "folds: train labelEnd <= testStart, test decisions inside window");

  // greedy selection sees only train-period candidates (fold 0 construction)
  const f0 = folds[0];
  const valCands = f0.trainEvents.filter((e) => e.source === "goldFVG");
  ok(valCands.every((e) => e.decisionTime < f0.testStart), "greedy validation set is train-period only");
  const g = greedyFilters(valCands.map((e) => full.candidates.find((c) => c.id === e.id)), { objective: "win", minTrades: 5 });
  ok(g.filters.every((n) => FILTERS_V6.some((d) => d.name === n)), "greedy: selected filters are from the pre-stated set");
}

// ---------- crypto 2R events sanity ----------
{
  const BTC = load("./data/BTC-USD-1h-3y.json");
  const { events } = buildCryptoEventsV6("BTC", BTC);
  ok(events.length > 500, `crypto 2R events built (${events.length})`);
  ok(events.every((e) => (e.outcome.label === 0 || e.outcome.label === 1) && Number.isFinite(e.outcome.rNet) && e.labelEndTime > e.decisionTime), "crypto events: labels/R/labelEnd sane");
  ok(events.every((e) => e.x.length === full.candidates[0].x.length), "crypto events: feature width matches FVG candidates");
  const winRate = events.reduce((s, e) => s + e.outcome.label, 0) / events.length;
  ok(winRate > 0.2 && winRate < 0.6, `crypto 2R target-hit base rate plausible (${winRate.toFixed(3)})`);
}

console.log(`\ntest-v6: ${pass} passed, ${fail} failed`);
if (fail) { console.log("failures:", failures); process.exit(1); }
