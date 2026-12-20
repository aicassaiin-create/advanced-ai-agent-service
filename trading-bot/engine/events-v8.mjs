// v8 SPOT-ARENA event layer: MSS+displacement FVG candidates scored
// directly on spot XAUUSD (Dukascopy 1h 2019-2026 + 15m), with GC=F 1h
// built identically for the pooled-training / transfer checks.
//
// Costs are SPREAD-based (spot CFD style): round-trip spread in USD/oz
// (primary 0.30; sensitivity 0.20 / 0.50). Entry fills at the entry
// candle open; R is measured against the entry-to-stop distance;
// net R = gross R - spread / risk. Barriers use raw prices, SL-first
// within a candle (conservative, same convention as fvg-v5 bracketTrade).
// Partial-exit: 50% at +1R, stop -> breakeven (entry price), runner to
// +2R; the round-trip spread is charged once on the full position.
//
// Candidate family frozen from the FVG study / v4-v6: buildFvgContext
// (dispK 1.5, MSS-linked displacement), size >= 0.1 ATR. Decision point =
// first edge touch (features causal at the touch candle); entries edge
// and q25 (25% penetration) fill next open after their depth touch.
// Stop: beyond far zone edge + 0.1*ATR(touch); min-risk 0.3*ATR.
// Time stop: 24 bars (1h: 24h; 15m: 6h, per v8 brief).
// Entry expiry: 20 bars (1h) / 80 bars (15m) = 20h both.
//
// Win definitions (fixed before evaluation):
//  - pure kR: WIN = kR target hit before stop (target-hit). Money win
//    (net R > 0) reported alongside, never substituted.
//  - partialBE: WIN = net R > 0 (own definition, separate track).
//
// Paper trading only. Not financial advice.

import { buildFvgContext, entryTouchIdx } from "./fvg-v5.mjs";
import { prepare, sessionsAt } from "./ict-xau.mjs";
import { aggregateCandles } from "./aggregate.mjs";
import { computeRoomFeatures } from "./events-v6.mjs";
import { ema, atr as atrSeries } from "./indicators.mjs";
import { buildReleaseCalendar, isNewsExposed } from "./news-calendar.mjs";

const clip = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

export const SPREAD_PRIMARY = 0.30;
export const SPREAD_SENS = [0.20, 0.50];
export const V8_TIME_STOP = 24;
export const V8_ENTRIES = ["edge", "q25"];
export const V8_EXITS = ["pure1R", "pure15R", "pure2R", "partialBE"];

export const FEATURE_NAMES_V8 = [
  "side", "dispAtrMult", "dispRangeAtr", "sizeAtr",
  "size_lt025", "size_025_05", "size_05_1", "size_gt1",
  "obOverlap", "bpr", "htfAligned", "htfBosAligned", "dailyAligned",
  "chainDisc", "inDiscount", "sweepBefore", "sweepSession",
  "touchLagNorm", "ceDepth", "reachedCE",
  "atrPctile", "volExp", "trendStrength", "distEma21Atr", "ret24Side", "rangePosFavour",
  "roomPoolR", "roomPoolNone", "roomSwingR", "roomHtfR", "hasRoom2",
  "stopDistAtr", "costRapprox",
  "sessAsian", "sessLondonKZ", "sessNyAM", "sessKillzone", "newsExposed",
  "poolSession", "poolEqual",
  "tf15m", "assetGC",
];

// ---------- spread-cost trade simulators ----------
function initTrade(candles, entryIdx, side, stopPrice, minRisk) {
  if (entryIdx < 0 || entryIdx >= candles.length) return null;
  const entry = candles[entryIdx].open;
  if (side === 1 ? entry <= stopPrice : entry >= stopPrice) return null;
  const risk = Math.abs(entry - stopPrice);
  if (!(risk > 0) || risk < minRisk) return null;
  return { entry, risk };
}

export function bracketSpread(candles, { entryIdx, side, stopPrice, targetR, timeStop = V8_TIME_STOP, spread = SPREAD_PRIMARY, minRisk = 0 }) {
  const s = initTrade(candles, entryIdx, side, stopPrice, minRisk);
  if (!s) return null;
  const { entry, risk } = s;
  const target = entry + side * targetR * risk;
  const end = Math.min(candles.length - 1, entryIdx + timeStop);
  let exitPrice = candles[end].close, exitIdx = end, reason = "time";
  for (let j = entryIdx; j <= end; j++) {
    const c = candles[j];
    const hitStop = side === 1 ? c.low <= stopPrice : c.high >= stopPrice;
    if (hitStop) { exitPrice = stopPrice; exitIdx = j; reason = "stop"; break; }
    const hitTarget = side === 1 ? c.high >= target : c.low <= target;
    if (hitTarget) { exitPrice = target; exitIdx = j; reason = "target"; break; }
  }
  const grossR = (side * (exitPrice - entry)) / risk;
  const r = grossR - spread / risk;
  return { entryIdx, exitIdx, side, entry, stopPrice, target, exit: exitPrice, risk, grossR, r, win: r > 0, targetHit: reason === "target", reason };
}

// 50% at +1R -> stop to breakeven (entry) -> runner to +2R.
export function partialSpread(candles, { entryIdx, side, stopPrice, timeStop = V8_TIME_STOP, spread = SPREAD_PRIMARY, minRisk = 0 }) {
  const s = initTrade(candles, entryIdx, side, stopPrice, minRisk);
  if (!s) return null;
  const { entry, risk } = s;
  const oneR = entry + side * risk, twoR = entry + side * 2 * risk;
  const end = Math.min(candles.length - 1, entryIdx + timeStop);
  let partialTaken = false, grossR = 0, exitIdx = end, reason = "time", exitPrice = candles[end].close;
  for (let j = entryIdx; j <= end; j++) {
    const c = candles[j];
    if (!partialTaken) {
      const hitStop = side === 1 ? c.low <= stopPrice : c.high >= stopPrice;
      if (hitStop) { grossR = -1; exitIdx = j; exitPrice = stopPrice; reason = "stop"; break; }
      const hitOne = side === 1 ? c.high >= oneR : c.low <= oneR;
      if (hitOne) {
        partialTaken = true;
        grossR += 0.5;
        const hitTwo = side === 1 ? c.high >= twoR : c.low <= twoR;
        if (hitTwo) { grossR += 1.0; exitIdx = j; exitPrice = twoR; reason = "target"; break; }
        continue; // BE stop effective next candle
      }
    } else {
      const hitBe = side === 1 ? c.low <= entry : c.high >= entry;
      if (hitBe) { grossR += 0; exitIdx = j; exitPrice = entry; reason = "be-stop"; break; }
      const hitTwo = side === 1 ? c.high >= twoR : c.low <= twoR;
      if (hitTwo) { grossR += 1.0; exitIdx = j; exitPrice = twoR; reason = "target"; break; }
    }
    if (j === end) { grossR += 0.5 * ((side * (c.close - entry)) / risk); exitIdx = j; exitPrice = c.close; reason = "time"; }
  }
  if (!partialTaken && reason === "time") grossR = (side * (exitPrice - entry)) / risk;
  const r = grossR - spread / risk;
  return { entryIdx, exitIdx, side, entry, stopPrice, target: twoR, exit: exitPrice, risk, grossR, r, win: r > 0, targetHit: reason === "target", reason, partialTaken };
}

// Recompute net R at another spread (barriers unchanged).
export function rAtSpread(outcome, spread) {
  return outcome.grossR - spread / outcome.risk;
}

// ---------- helpers ----------
function depthLevel(f, depth) {
  if (depth === "edge") return f.side === 1 ? f.hi : f.lo;
  return f.side === 1 ? f.hi - 0.25 * (f.hi - f.lo) : f.lo + 0.25 * (f.hi - f.lo); // q25
}
function depthTouchIdx(candles, f, depth, maxAge) {
  const level = depthLevel(f, depth);
  const end = Math.min(candles.length - 1, f.idx + maxAge);
  for (let j = f.idx + 1; j <= end; j++) {
    const c = candles[j];
    if (f.side === 1 ? c.low <= level : c.high >= level) return j;
  }
  return null;
}

function rollingPercentile(arr, i, win = 500) {
  const v = arr[i];
  if (v === null || v === undefined) return 0.5;
  let below = 0, tot = 0;
  for (let k = Math.max(0, i - win); k < i; k++) {
    if (arr[k] === null || arr[k] === undefined) continue;
    tot++; if (arr[k] < v) below++;
  }
  return tot ? below / tot : 0.5;
}

function htfBosTrendAt(htfCtx, htfCandles, decisionTime, htfMs) {
  let trend = 0;
  for (const b of htfCtx.bosEvents) {
    const c = htfCandles[b.idx];
    if (!c || c.openTime + htfMs > decisionTime) break;
    trend = b.side === "long" ? 1 : -1;
  }
  return trend;
}

// Daily EMA50 slope sign mapped causally (last completed UTC day).
// Days are grouped by UTC calendar day directly (spot gold has a daily
// break, so strict 24-candle aggregation would emit almost no days);
// a day needs >= 50% of its expected candles to count.
function dailySlopeSeries(candles, candleMs) {
  const dayMs = 86400000;
  const expected = dayMs / candleMs;
  const days = [];
  let cur = null;
  for (const c of candles) {
    const d0 = Math.floor(c.openTime / dayMs) * dayMs;
    if (!cur || cur.dayStart !== d0) { cur = { dayStart: d0, close: c.close, count: 0 }; days.push(cur); }
    cur.close = c.close; cur.count++;
  }
  const usable = days.filter((d) => d.count >= expected * 0.5);
  const closes = usable.map((d) => d.close);
  const e = ema(closes, 50);
  const slope = usable.map((d, k) => (k < 3 || e[k] == null || e[k - 3] == null ? 0 : Math.sign(e[k] - e[k - 3])));
  const out = new Array(candles.length).fill(0);
  let p = -1;
  for (let i = 0; i < candles.length; i++) {
    while (p + 1 < usable.length && usable[p + 1].dayStart + dayMs <= candles[i].openTime) p++;
    out[i] = p >= 0 ? slope[p] : 0;
  }
  return out;
}

// 4h EMA50 slope sign mapped causally (last completed 4h bucket).
function htfEmaSlopeSeries(candles, candleMs) {
  const factor = Math.round((4 * 3600000) / candleMs);
  const h4 = aggregateCandles(candles, factor, candleMs);
  const closes = h4.map((c) => c.close);
  const e = ema(closes, 50);
  const slope = h4.map((c, k) => (k < 3 || e[k] == null || e[k - 3] == null ? 0 : Math.sign(e[k] - e[k - 3])));
  const out = new Array(candles.length).fill(0);
  let p = -1;
  const bucketMs = factor * candleMs;
  for (let i = 0; i < candles.length; i++) {
    while (p + 1 < h4.length && h4[p + 1].openTime + bucketMs <= candles[i].openTime) p++;
    out[i] = p >= 0 ? slope[p] : 0;
  }
  return { slope: out, h4 };
}

const RELEASES = buildReleaseCalendar(2019, 2026);

// htfStack filter (v8): 4h EMA50-slope aligned AND 4h BOS aligned AND
// ATR percentile (trailing 500) >= 0.5. Components predeclared from v6;
// the stack config itself is semi-clean (see BENCHMARK-V8.md disclosure).
export function htfStackPass(feat) {
  return !!feat && feat.htfAligned === 1 && feat.htfBosAligned === 1 && feat.atrPctile >= 0.5;
}

// ---------- candidate builder ----------
function v8Bundle(candles, { tf = "1h", maxAge = null, maxGapMs = null } = {}) {
  const is15 = tf === "15m";
  const age = maxAge ?? (is15 ? 80 : 20);
  const gap = maxGapMs ?? (is15 ? 30 * 60000 : 2 * 3600000);
  const candleMs = is15 ? 900000 : 3600000;
  const fctx = buildFvgContext(candles, { dispK: 1.5, maxGapMs: gap });
  const ictCtx = fctx.ctx;
  const atrArr = fctx.atrArr;
  // HTF = 4h for both series (proper baseMs so 15m aggregates correctly)
  const htfFactor = Math.round((4 * 3600000) / candleMs);
  const htfMs = htfFactor * candleMs;
  const htfCandles = aggregateCandles(candles, htfFactor, candleMs);
  const htfCtx = prepare(htfCandles, { dispK: 1.5, fvgMinAtr: 0.1, fractalN: 2 });
  const dailySlope = dailySlopeSeries(candles, candleMs);
  const htfEmaSlope = htfEmaSlopeSeries(candles, candleMs).slope;
  const closes = candles.map((c) => c.close);
  const ema21 = ema(closes, 21), ema55 = ema(closes, 55);
  return { is15, age, gap, candleMs, fctx, ictCtx, atrArr, htfFactor, htfMs, htfCandles, htfCtx, dailySlope, htfEmaSlope, ema21, ema55 };
}

// Causal v8 feature vector + named features for one FVG at its edge
// touch. Shared by buildSpotCandidates (training/backtest, requires a
// complete outcome window) and buildLiveCandidatesV8 (forward paper,
// touch may be near the series end). Returns null when features drop.
function v8FeaturesAt(candles, B, f, edgeTouch, asset) {
  const { age, candleMs, ictCtx, atrArr, htfCandles, htfCtx, htfMs, dailySlope, htfEmaSlope, ema21, ema55, is15 } = B;
  {
    const side = f.side;
    const aTouch = atrArr[edgeTouch] || f.atr;
    const stopEdge = side === 1 ? f.lo - 0.1 * aTouch : f.hi + 0.1 * aTouch;
    const entryLevel = depthLevel(f, "edge");
    const room = computeRoomFeatures(ictCtx, htfCtx, htfCandles, edgeTouch, side, entryLevel, f.ce, stopEdge);

    const mid = candles[f.idx - 1];
    const atrMid = atrArr[f.idx - 1] || aTouch;
    const dispAtrMult = clip((side * (mid.close - mid.open)) / atrMid, -3, 5);
    const dispRangeAtr = clip((mid.high - mid.low) / atrMid, 0, 6);
    const zoneSize = f.hi - f.lo;
    const penetration = side > 0 ? f.hi - candles[edgeTouch].low : candles[edgeTouch].high - f.lo;
    const ceDepth = zoneSize > 0 ? clip(penetration / zoneSize, 0, 1.5) : 0;
    const atrBase = atrArr[Math.max(0, f.idx - 20)] || aTouch;
    const volExp = clip(aTouch / atrBase, 0, 3);
    const touchSess = sessionsAt(candles[edgeTouch].openTime);
    const htfTrend = htfBosTrendAt(htfCtx, htfCandles, candles[edgeTouch].openTime, htfMs);
    const dSlope = dailySlope[edgeTouch];
    const htfEmaAligned = htfEmaSlope[edgeTouch] === side ? 1 : 0;
    const kind = f.sweepPoolKind || "";
    const poolSession = ["priorDayHigh", "priorDayLow", "asianHigh", "asianLow", "londonHigh", "londonLow"].includes(kind) ? 1 : 0;
    const poolEqual = kind === "equalHighs" || kind === "equalLows" ? 1 : 0;
    const close = candles[edgeTouch].close;
    const stopDist = Math.abs(close - stopEdge);
    const ret24 = edgeTouch >= 24 ? clip((side * (close - candles[edgeTouch - 24].close)) / aTouch, -6, 6) : 0;
    let lo24 = Infinity, hi24 = -Infinity;
    for (let k = Math.max(0, edgeTouch - 24); k <= edgeTouch; k++) { lo24 = Math.min(lo24, candles[k].low); hi24 = Math.max(hi24, candles[k].high); }
    const pos24 = hi24 > lo24 ? (close - lo24) / (hi24 - lo24) : 0.5;
    const rangePosFavour = side > 0 ? 1 - pos24 : pos24;
    const trendStrength = ema21[edgeTouch] != null && ema55[edgeTouch] != null
      ? clip((side * (ema21[edgeTouch] - ema55[edgeTouch])) / aTouch, -4, 4) : 0;
    const news = isNewsExposed(candles[edgeTouch].openTime, RELEASES, { candleMs }).exposed ? 1 : 0;

    const feat = {
      dispAtrMult, sizeAtr: f.sizeAtr, sizeBand: f.sizeBand,
      obOverlap: f.obOverlap ? 1 : 0, bpr: f.bpr ? 1 : 0,
      htfAligned: htfEmaAligned,
      htfBosAligned: htfTrend === side ? 1 : 0,
      dailyAligned: dSlope === side ? 1 : 0,
      chainDisc: f.chainDiscount === true ? 1 : 0,
      inDiscount: f.inDiscount === true ? 1 : 0,
      sweepBefore: f.sweepBefore ? 1 : 0, sweepSession: f.sweepSession ? 1 : 0,
      touchLag: edgeTouch - f.idx, ceDepth, reachedCE: ceDepth >= 0.5 ? 1 : 0,
      atrPctile: rollingPercentile(atrArr, edgeTouch, 500),
      volExp, trendStrength,
      roomPoolR: room.roomPoolR, roomSwingR: room.roomSwingR, roomHtfR: room.roomHtfR, hasRoom2: room.hasRoom2,
      sessAsian: touchSess.asian ? 1 : 0, sessLondon: touchSess.londonKZ ? 1 : 0,
      sessNy: touchSess.nyAM ? 1 : 0, sessKillzone: touchSess.killzone ? 1 : 0,
      newsExposed: news, poolSession, poolEqual,
    };

    const x = [
      side, dispAtrMult, dispRangeAtr, clip(f.sizeAtr, 0, 3),
      f.sizeBand === "<0.25" ? 1 : 0, f.sizeBand === "0.25-0.5" ? 1 : 0,
      f.sizeBand === "0.5-1" ? 1 : 0, f.sizeBand === ">1" ? 1 : 0,
      feat.obOverlap, feat.bpr, feat.htfAligned, feat.htfBosAligned, feat.dailyAligned,
      f.chainDiscount === true ? 1 : f.chainDiscount === false ? -1 : 0,
      f.inDiscount === true ? 1 : f.inDiscount === false ? -1 : 0,
      feat.sweepBefore, feat.sweepSession,
      clip(feat.touchLag / age, 0, 1), ceDepth, feat.reachedCE,
      feat.atrPctile, volExp, trendStrength,
      ema21[edgeTouch] != null ? clip((side * (close - ema21[edgeTouch])) / aTouch, -6, 6) : 0,
      ret24, rangePosFavour,
      room.roomPoolR, room.roomPoolNone, room.roomSwingR, room.roomHtfR, room.hasRoom2,
      clip(stopDist / aTouch, 0, 6), stopDist > 0 ? SPREAD_PRIMARY / stopDist : 0,
      feat.sessAsian, feat.sessLondon, feat.sessNy, feat.sessKillzone, news,
      poolSession, poolEqual,
      is15 ? 1 : 0, asset === "GC" ? 1 : 0,
    ];
    if (!x.every(Number.isFinite) || x.length !== FEATURE_NAMES_V8.length) return null;
    return { feat, x, stopEdge, atrTouch: aTouch };
  }
}

export function buildSpotCandidates(candles, { asset = "XAU", tf = "1h", maxAge = null, maxGapMs = null } = {}) {
  const n = candles.length;
  const B = v8Bundle(candles, { tf, maxAge, maxGapMs });
  const { age, candleMs, fctx, atrArr } = B;

  const candidates = [];
  const acc = { mssDispFvgs: 0, candidates: 0, noEdgeTouch: 0, incompleteWindow: 0, droppedFeatures: 0 };

  for (const f of fctx.fvgs) {
    if (!(f.mssLinked && f.displacement)) continue;
    if (f.sizeAtr < 0.1) continue;
    acc.mssDispFvgs++;
    const edgeTouch = entryTouchIdx(candles, f, "edge", age);
    if (edgeTouch === null) { acc.noEdgeTouch++; continue; }
    if (f.idx + age + 1 + V8_TIME_STOP >= n) { acc.incompleteWindow++; continue; }

    const side = f.side;
    const fv = v8FeaturesAt(candles, B, f, edgeTouch, asset);
    if (!fv) { acc.droppedFeatures++; continue; }
    const { feat, x } = fv;

    const entries = {};
    for (const depth of V8_ENTRIES) {
      const touch = depthTouchIdx(candles, f, depth, age);
      if (touch === null) { entries[depth] = null; continue; }
      const entryIdx = touch + 1;
      if (entryIdx + V8_TIME_STOP >= n) { entries[depth] = null; continue; }
      const aT = atrArr[touch] || f.atr;
      const stop = side === 1 ? f.lo - 0.1 * aT : f.hi + 0.1 * aT;
      const common = { entryIdx, side, stopPrice: stop, timeStop: V8_TIME_STOP, spread: SPREAD_PRIMARY, minRisk: 0.3 * aT };
      const norm = (t) => (t ? { r: t.r, grossR: t.grossR, risk: t.risk, win: t.r > 0, targetHit: t.targetHit, reason: t.reason, entryIdx: t.entryIdx, exitIdx: t.exitIdx, entryTime: candles[t.entryIdx].openTime, exitTime: candles[t.exitIdx].openTime } : null);
      const o1 = bracketSpread(candles, { ...common, targetR: 1 });
      if (!o1) { entries[depth] = null; continue; }
      entries[depth] = {
        touchIdx: touch, entryIdx, stop,
        outcomes: {
          pure1R: norm(o1),
          pure15R: norm(bracketSpread(candles, { ...common, targetR: 1.5 })),
          pure2R: norm(bracketSpread(candles, { ...common, targetR: 2 })),
          partialBE: norm(partialSpread(candles, common)),
        },
      };
    }

    const labelEndIdx = Math.min(n - 1, f.idx + age + 1 + V8_TIME_STOP);
    candidates.push({
      id: `${asset}-${tf}-FVG8-${f.idx}-${side}`,
      asset, tf, source: "spotFVG", side,
      formIdx: f.idx, edgeTouchIdx: edgeTouch,
      decisionTime: candles[edgeTouch].openTime,
      labelEndTime: candles[labelEndIdx].openTime + candleMs,
      entries, feat, x,
      fvgMeta: { sizeAtr: f.sizeAtr, zoneLo: f.lo, zoneHi: f.hi, sweepPoolKind: f.sweepPoolKind },
    });
    acc.candidates++;
  }
  candidates.sort((a, b) => a.decisionTime - b.decisionTime);
  return { candidates, accounting: acc };
}

// Live candidates for forward paper trading: same eligible family and
// causal features as buildSpotCandidates, but WITHOUT the complete-
// outcome-window requirement, so a candidate whose edge touch is the
// latest closed candle is decidable now. No-touch candidates are
// returned too (edgeTouchIdx null) so the caller can log expiries.
// Outcomes are never computed here — forward outcomes are unknown.
export function buildLiveCandidatesV8(candles, { asset = "GC", tf = "1h", maxAge = null, maxGapMs = null } = {}) {
  const B = v8Bundle(candles, { tf, maxAge, maxGapMs });
  const { age, fctx } = B;
  const out = [];
  for (const f of fctx.fvgs) {
    if (!(f.mssLinked && f.displacement)) continue;
    if (f.sizeAtr < 0.1) continue;
    const edgeTouch = entryTouchIdx(candles, f, "edge", age);
    const base = {
      id: `${asset}-${tf}-FVG8-${f.idx}-${f.side}`,
      key: `${candles[f.idx].openTime}:${f.side}`,
      asset, tf, side: f.side, formIdx: f.idx, f,
      edgeTouchIdx: edgeTouch, expiryIdx: f.idx + age,
      decisionTime: edgeTouch !== null ? candles[edgeTouch].openTime : null,
    };
    if (edgeTouch === null) { out.push({ ...base, feat: null, x: null, stop: null, atrTouch: null }); continue; }
    const fv = v8FeaturesAt(candles, B, f, edgeTouch, asset);
    if (!fv) { out.push({ ...base, feat: null, x: null, stop: null, atrTouch: null }); continue; }
    out.push({ ...base, feat: fv.feat, x: fv.x, stop: fv.stopEdge, atrTouch: fv.atrTouch });
  }
  out.sort((a, b) => a.formIdx - b.formIdx || a.side - b.side);
  return out;
}

// ---------- portfolio + stats (time-based busy rule; works across TFs) ----------
export function outcomeOf(cand, entryKey, exitKey, spread = SPREAD_PRIMARY) {
  const e = cand.entries[entryKey];
  if (!e) return null;
  const o = e.outcomes[exitKey];
  if (!o) return null;
  const r = spread === SPREAD_PRIMARY ? o.r : rAtSpread(o, spread);
  return { ...o, r, win: r > 0 };
}

export function portfolioV8(candidates, takeFn, entryKey, exitKey, { riskFrac = 0.01, spread = SPREAD_PRIMARY } = {}) {
  const rows = [];
  for (const c of candidates) {
    const o = outcomeOf(c, entryKey, exitKey, spread);
    if (o) rows.push({ cand: c, o });
  }
  rows.sort((a, b) => a.o.entryTime - b.o.entryTime || a.cand.decisionTime - b.cand.decisionTime);
  const trades = [];
  let busyUntil = -Infinity;
  for (const { cand, o } of rows) {
    if (o.entryTime <= busyUntil) continue;
    if (!takeFn(cand, o)) continue;
    trades.push({ cand, o });
    busyUntil = o.exitTime;
  }
  return { trades };
}

export function statsV8(trades, { months = null } = {}) {
  const n = trades.length;
  const targetWins = trades.filter((t) => t.o.targetHit).length;
  const moneyWins = trades.filter((t) => t.o.r > 0).length;
  const grossWin = trades.filter((t) => t.o.r > 0).reduce((s, t) => s + t.o.r, 0);
  const grossLoss = -trades.filter((t) => t.o.r < 0).reduce((s, t) => s + t.o.r, 0);
  let eq = 1, peak = 1, maxDD = 0;
  for (const t of trades) {
    eq *= 1 + 0.01 * t.o.r;
    peak = Math.max(peak, eq);
    if (peak > 0) maxDD = Math.max(maxDD, (peak - eq) / peak);
  }
  const wilson = (w) => {
    if (!n) return [0, 1];
    const z = 1.96, p = w / n, d = 1 + (z * z) / n;
    const centre = (p + (z * z) / (2 * n)) / d;
    const half = (z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n))) / d;
    return [Math.max(0, centre - half), Math.min(1, centre + half)];
  };
  return {
    trades: n,
    targetWins, targetRate: n ? targetWins / n : 0, targetCI: wilson(targetWins),
    moneyWins, moneyRate: n ? moneyWins / n : 0, moneyCI: wilson(moneyWins),
    pf: grossLoss > 0 ? grossWin / grossLoss : (grossWin > 0 ? Infinity : 0),
    expR: n ? trades.reduce((s, t) => s + t.o.r, 0) / n : 0,
    avgWin: moneyWins ? grossWin / moneyWins : 0,
    avgLoss: n - moneyWins ? -grossLoss / (n - moneyWins) : 0,
    maxDD: maxDD * 100, retPct: (eq - 1) * 100,
    tradesPerMonth: months ? n / months : null,
  };
}
