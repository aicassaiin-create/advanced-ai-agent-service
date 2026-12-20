// v6 "80% hunt" event layer: MSS+displacement FVG candidates on gold 1h
// with an entry-depth x expiry x exit-structure outcome grid at the 1:2
// (2R) geometry, plus 2R-labelled pooled training events (crypto primaries
// and gold ICT-A/C) sharing one feature space.
//
// Candidate family is FROZEN from the FVG study / v4 (buildFvgContext
// dispK 1.5, size >= 0.1 ATR, MSS-linked displacement). The only pool
// expansion vs v4 is the pre-stated entry-expiry variant: a candidate
// exists when the zone EDGE is first touched within 40 candles of
// formation (v4 used 20). The expiry-20 subset is reported separately for
// v4 comparability. Decision point = edge-touch candle (features use
// candles <= touch; entry fills next open). Entry variants (depth edge /
// 25% / CE x expiry 10/20/40) are execution choices evaluated under a
// selection made at the decision point.
//
// Win definitions (fixed before evaluation):
//  - pure2R (primary): WIN = 2R target hit before stop. Time exits with
//    net R > 0 are money wins but NOT target wins; both rates reported.
//  - partialBE / trail: WIN = net R > 0 (their own definition, reported
//    separately, never blended with pure2R).
// Stop: beyond far zone edge + 0.1*ATR(touch); min-risk 0.3*ATR; time
// stop 24 candles (48 = sensitivity). Costs GC 0.04%/side (GC_COSTS).
//
// Paper trading only. Not financial advice.

import { buildFvgContext, entryTouchIdx, bracketTrade, GC_COSTS } from "./fvg-v5.mjs";
import { prepare, sessionsAt } from "./ict-xau.mjs";
import { aggregateCandles } from "./aggregate.mjs";
import {
  buildSeriesContext, buildGoldSeriesContext, buildGoldEvents, tuneGoldParams,
  aggregateDailyUtc, GOLD_COST_PER_SIDE,
} from "./events-v4.mjs";
import { generatePrimaryEvents } from "./primary-v3.mjs";
import { partialBeTrade, trailTrade } from "./exits-v6.mjs";

const clip = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const DIRECTIONAL = new Set([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 16, 20, 27, 28, 30, 31, 32, 33, 34]);

export const V6_MAX_EXPIRY = 40;
export const V6_TIME_STOP = 24;
export const V6_TIME_STOP_SENS = 48;
export const V6_DEPTHS = ["edge", "q25", "ce"];
export const V6_EXPIRIES = [10, 20, 40];
export const V6_PRIMARY_ENTRY = "edge-20"; // v4-comparable execution

export const FEATURE_NAMES_V6 = [
  ...Array.from({ length: 35 }, (_, i) => `base_${i}`),
  "side", "stopDistPct", "costRapprox", "distEma21Atr", "distBbMidAtr", "donchianExtAtr",
  "trendAligned", "adxTrendFlag", "squeezeFlag",
  "asset_GC", "asset_BTC", "asset_ETH", "tf_1h", "tf_4h",
  "src_goldFVG", "src_goldA", "src_goldC", "src_trend-breakout", "src_pullback", "src_mean-reversion", "src_vol-breakout",
  "htf_ema50SlopeSide", "htf_adx", "htf_distEma50Atr", "htf_atrPercentile", "htf_trendAligned",
  "d_rangePosFavour", "d_ema200SlopeSide", "d_emaAvail", "d_priorRangeAtr", "d_distOppPriorAtr",
  // gold / room-to-target block (0 for crypto)
  "roomPoolR", "roomPoolNone", "roomSwingR", "roomHtfR", "roomPriorDayR", "roomCeR", "hasRoom2",
  "dispAtrMult", "zoneSizeAtr", "sweepLag", "touchLag", "sweepDepthAtr", "premDiscFavour", "stopDistAtr",
  "poolSession", "poolEqual", "poolRound", "sessKillzone", "sessAsian", "sessLondonKZ", "sessNyAM",
  // FVG confluence block (0 for non-FVG)
  "f_sizeAtr", "f_size_lt025", "f_size_025_05", "f_size_05_1", "f_size_gt1",
  "f_obOverlap", "f_obScore", "f_breaker", "f_mitigation", "f_ceDepth", "f_reachedCE",
  "f_bpr", "f_htfAligned", "f_htfBosAligned", "f_chainDisc", "f_judas", "f_volExp", "f_dispRangeAtr",
  // regime block (all events)
  "atrPctile", "adxVal", "dow0", "dow1", "dow2", "dow3", "dow4", "dow5", "dow6",
  "t_sessAsian", "t_sessLondon", "t_sessNy",
];
const GOLD_BLOCK_LEN = 21;
const FVG_BLOCK_LEN = 18;
const zeros = (n) => new Array(n).fill(0);

// --- feature assembly (mirrors events-v4 baseAndContext/htfBlock logic) ---
function baseAndContextV6(ctx, i, side, { stopDist, costPerSideTotal }) {
  const base = ctx.features[i];
  if (!base) return null;
  const row = base.map((v, j) => (DIRECTIONAL.has(j) ? v * side : v));
  const upperWick = base[22], lowerWick = base[23], closePos = base[24];
  row[22] = side > 0 ? lowerWick : upperWick;
  row[23] = side > 0 ? upperWick : lowerWick;
  row[24] = side > 0 ? closePos : 1 - closePos;
  const atrV = ctx.aux.atr[i];
  const close = ctx.candles[i].close;
  const costRapprox = stopDist > 0 ? (2 * costPerSideTotal * close) / stopDist : 0;
  const donExt = ctx.donchian.hi[i] === null ? 0
    : side > 0 ? (close - ctx.donchian.hi[i]) / atrV : (ctx.donchian.lo[i] - close) / atrV;
  let squeeze = 0;
  for (let k = 0; k < 5 && i - k >= 0; k++) {
    if (ctx.aux.bbBwPercentile[i - k] !== null && ctx.aux.bbBwPercentile[i - k] < 0.2) squeeze = 1;
  }
  const generic = [
    side,
    stopDist > 0 ? (stopDist / close) * 100 : 0,
    costRapprox,
    (side * (close - ctx.aux.ema21[i])) / atrV,
    (side * (close - ctx.aux.bbMid[i])) / atrV,
    clip(donExt, -6, 6),
    ((ctx.aux.ema21[i] > ctx.aux.ema55[i]) === (side > 0)) ? 1 : 0,
    ctx.aux.adx[i] > 20 ? 1 : 0,
    squeeze,
  ];
  return { row, generic };
}

function htfBlockV6(ctx, i, side) {
  const close = ctx.candles[i].close;
  const atr1 = ctx.aux.atr[i] || close * 0.002;
  const h = ctx.htfIdx[i];
  let hSlope = 0, hAdx = 0, hDist = 0, hPct = 0.5, hAligned = 0;
  if (h >= 5 && ctx.htfInd.ema50[h] !== null && ctx.htfInd.atr[h]) {
    const slope = ctx.htfInd.ema50[h] - ctx.htfInd.ema50[h - 5];
    hSlope = clip((slope / ctx.htfInd.atr[h]) * side, -3, 3);
    hDist = clip((side * (close - ctx.htfInd.ema50[h])) / ctx.htfInd.atr[h], -6, 6);
    hAligned = (slope > 0) === (side > 0) ? 1 : 0;
    hAdx = (ctx.htfInd.adx[h] || 0) / 100;
    hPct = ctx.htfInd.atrPercentile[h] ?? 0.5;
  }
  const d = ctx.dailyIdx[i];
  let dPosFav = 0.5, dSlopeSide = 0, dAvail = 0, dRangeAtr = 0, dDistOpp = 0;
  if (d >= 0) {
    const dc = ctx.dailyCandles[d];
    const range = dc.high - dc.low;
    if (range > 0) {
      const pos = clip((close - dc.low) / range, -0.5, 1.5);
      dPosFav = side > 0 ? 1 - pos : pos;
      dRangeAtr = clip(range / atr1, 0, 30);
      dDistOpp = clip((side > 0 ? dc.high - close : close - dc.low) / atr1, -3, 12);
    }
    if (d >= 205 && ctx.dailyInd.ema200[d] !== null && ctx.dailyInd.ema200[d - 5] !== null) {
      const slope = ctx.dailyInd.ema200[d] - ctx.dailyInd.ema200[d - 5];
      dSlopeSide = (slope > 0 ? 1 : slope < 0 ? -1 : 0) * side;
      dAvail = 1;
    }
  }
  return [hSlope, hAdx, hDist, hPct, hAligned, dPosFav, dSlopeSide, dAvail, dRangeAtr, dDistOpp];
}

function regimeBlock(ctx, i) {
  const ts = ctx.candles[i].openTime;
  const dow = new Date(ts).getUTCDay();
  const sess = sessionsAt(ts);
  const dowOH = Array.from({ length: 7 }, (_, k) => (dow === k ? 1 : 0));
  return [
    ctx.aux.atrPercentile[i] ?? 0.5,
    (ctx.aux.adx[i] || 0) / 100,
    ...dowOH,
    sess.asian ? 1 : 0, sess.londonKZ ? 1 : 0, sess.nyAM ? 1 : 0,
  ];
}

const ASSETS = ["GC", "BTC", "ETH"];
const SOURCES = ["goldFVG", "goldA", "goldC", "trend-breakout", "pullback", "mean-reversion", "vol-breakout"];
function assembleV6(ctx, i, side, { asset, tf, source, stopDist, costPerSideTotal, goldBlock = null, fvgBlock = null }) {
  const bc = baseAndContextV6(ctx, i, side, { stopDist, costPerSideTotal });
  if (!bc) return null;
  const x = [
    ...bc.row, ...bc.generic,
    ...ASSETS.map((a) => (asset === a ? 1 : 0)),
    tf === "1h" ? 1 : 0, tf === "4h" ? 1 : 0,
    ...SOURCES.map((s) => (source === s ? 1 : 0)),
    ...htfBlockV6(ctx, i, side),
    ...(goldBlock || zeros(GOLD_BLOCK_LEN)),
    ...(fvgBlock || zeros(FVG_BLOCK_LEN)),
    ...regimeBlock(ctx, i),
  ];
  return x.every(Number.isFinite) ? x : null;
}

// --- room-to-target helpers (all causal at decision candle `at`) ---
function roomFromLevels(levels, side, entryLevel, riskEst) {
  let best = null;
  for (const lvl of levels) {
    if (side > 0 && lvl > entryLevel && (best === null || lvl < best)) best = lvl;
    if (side < 0 && lvl < entryLevel && (best === null || lvl > best)) best = lvl;
  }
  if (best === null || !(riskEst > 0)) return { roomR: 8, none: 1 };
  return { roomR: clip(Math.abs(best - entryLevel) / riskEst, 0, 8), none: 0 };
}

export function computeRoomFeatures(ictCtx, htfCtx, htfCandles, at, side, entryLevel, ceLevel, stop) {
  const candles = ictCtx.candles;
  const riskEst = Math.abs(entryLevel - stop);
  // Room is measured to meaningful liquidity (session / prior-day / equal
  // pools). Round-number pools ($10/$50 grid) are excluded: a $10 level is
  // almost always within 2R, which would make the room filter vacuous
  // (the FVG study likewise found round-level sweeps near-ubiquitous).
  const pools = ictCtx.poolsAt(at)
    .filter((p) => (side > 0 ? p.side === "high" : p.side === "low") && !p.round)
    .map((p) => p.level);
  const poolRoom = roomFromLevels(pools, side, entryLevel, riskEst);
  const ceRoom = roomFromLevels(pools, side, ceLevel, Math.abs(ceLevel - stop));

  const swingLevels = ictCtx.swings
    .filter((s) => s.confirmedAt <= at && (side > 0 ? s.type === "high" : s.type === "low"))
    .map((s) => s.price);
  const swingRoom = roomFromLevels(swingLevels, side, entryLevel, riskEst);

  const decisionTime = candles[at].openTime;
  const htfLevels = htfCtx.swings
    .filter((s) => (side > 0 ? s.type === "high" : s.type === "low")
      && htfCandles[s.confirmedAt] && htfCandles[s.confirmedAt].openTime + 4 * 3600000 <= decisionTime)
    .map((s) => s.price);
  const htfRoom = roomFromLevels(htfLevels, side, entryLevel, riskEst);

  const r = ictCtx.ranges[at];
  const pdLevel = side > 0 ? r.priorDayHigh : r.priorDayLow;
  const pdRoom = pdLevel === null || pdLevel === undefined
    ? { roomR: 8, none: 1 }
    : roomFromLevels([pdLevel], side, entryLevel, riskEst);

  return {
    roomPoolR: poolRoom.roomR, roomPoolNone: poolRoom.none,
    roomSwingR: swingRoom.roomR, roomHtfR: htfRoom.roomR,
    roomPriorDayR: pdRoom.roomR, roomCeR: ceRoom.roomR,
    hasRoom2: poolRoom.roomR >= 2 ? 1 : 0,
  };
}

// 4h BOS trend in force at decision time (last completed 4h BOS side).
function htfBosTrendAt(htfCtx, htfCandles, decisionTime) {
  let trend = 0;
  for (const b of htfCtx.bosEvents) {
    const c = htfCandles[b.idx];
    if (!c || c.openTime + 4 * 3600000 > decisionTime) break;
    trend = b.side === "long" ? 1 : -1;
  }
  return trend;
}

// --- FVG candidate builder ---
function depthLevel(f, depth) {
  if (depth === "edge") return f.side === 1 ? f.hi : f.lo;
  if (depth === "ce") return f.ce;
  // q25: 25% penetration into the zone from the near edge
  return f.side === 1 ? f.hi - 0.25 * (f.hi - f.lo) : f.lo + 0.25 * (f.hi - f.lo);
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

function simulateEntry(candles, swings, atrArr, f, depth, expiry) {
  const touch = depthTouchIdx(candles, f, depth, expiry);
  if (touch === null) return null;
  const entryIdx = touch + 1;
  if (entryIdx + V6_TIME_STOP >= candles.length) return null; // needs complete 24h window
  const aTouch = atrArr[touch] || f.atr;
  const stop = f.side === 1 ? f.lo - 0.1 * aTouch : f.hi + 0.1 * aTouch;
  const common = { entryIdx, side: f.side, stopPrice: stop, costs: GC_COSTS, minRisk: 0.3 * aTouch };
  const pure2R = bracketTrade(candles, { ...common, targetR: 2, timeStop: V6_TIME_STOP });
  if (!pure2R) return null;
  const norm = (t) => (t ? { r: t.r, win: t.r > 0, targetHit: t.reason === "target", reason: t.reason, entryIdx: t.entryIdx, exitIdx: t.exitIdx } : null);
  const outcomes = {
    pure2R: norm(pure2R),
    pure2R_ts48: entryIdx + V6_TIME_STOP_SENS < candles.length
      ? norm(bracketTrade(candles, { ...common, targetR: 2, timeStop: V6_TIME_STOP_SENS })) : null,
    pure1R: norm(bracketTrade(candles, { ...common, targetR: 1, timeStop: V6_TIME_STOP })),
    pure15R: norm(bracketTrade(candles, { ...common, targetR: 1.5, timeStop: V6_TIME_STOP })),
    partialBE: norm(partialBeTrade(candles, { ...common, timeStop: V6_TIME_STOP })),
    trail: norm(trailTrade(candles, swings, atrArr, { ...common, timeStop: V6_TIME_STOP })),
  };
  return { touchIdx: touch, entryIdx, stop, outcomes };
}

export function buildFvgCandidatesV6(candles, ctx4) {
  const n = candles.length;
  const fctx = buildFvgContext(candles, { dispK: 1.5 });
  const ictCtx = fctx.ctx;
  const htfCandles = aggregateCandles(candles, 4);
  const htfCtx = prepare(htfCandles, { dispK: 1.5, fvgMinAtr: 0.1, fractalN: 2 });
  const candidates = [];
  const acc = { mssDispFvgs: 0, candidates: 0, noEdgeTouch40: 0, incompleteWindow: 0, droppedFeatures: 0, expiry20Subset: 0 };

  for (const f of fctx.fvgs) {
    if (!(f.mssLinked && f.displacement)) continue;
    if (f.sizeAtr < 0.1) continue;
    acc.mssDispFvgs++;
    const edgeTouch = entryTouchIdx(candles, f, "edge", V6_MAX_EXPIRY);
    if (edgeTouch === null) { acc.noEdgeTouch40++; continue; }
    const labelEndIdx = Math.min(n - 1, f.idx + V6_MAX_EXPIRY + 1 + V6_TIME_STOP_SENS);
    if (f.idx + V6_MAX_EXPIRY + 1 + V6_TIME_STOP >= n) { acc.incompleteWindow++; continue; }

    const side = f.side;
    const aTouch = fctx.atrArr[edgeTouch] || f.atr;
    const stopEdge = side === 1 ? f.lo - 0.1 * aTouch : f.hi + 0.1 * aTouch;
    const entryLevel = depthLevel(f, "edge");
    const room = computeRoomFeatures(ictCtx, htfCtx, htfCandles, edgeTouch, side, entryLevel, f.ce, stopEdge);

    // OB confluence extras
    const overlaps = (o) => o.lo <= f.hi && f.lo <= o.hi;
    let obScore = 0, mitigation = 0, breaker = 0;
    for (const o of fctx.obs) {
      if (o.idx > f.idx || f.idx - o.idx > 120 || !overlaps(o)) continue;
      if (o.side === side) {
        const dispMult = clip((side * (candles[o.idx].close - candles[o.idx].open)) / (fctx.atrArr[o.idx] || aTouch), 0, 3);
        let touched = false, closedThrough = false;
        for (let j = o.idx + 1; j < f.idx; j++) {
          const c = candles[j];
          if (c.low <= o.hi && c.high >= o.lo) touched = true;
          if (side === 1 ? c.close < o.lo : c.close > o.hi) closedThrough = true;
        }
        if (touched && !closedThrough) mitigation = 1;
        const score = dispMult / 3 + (touched ? 0 : 0.5) + (closedThrough ? 0 : 0.25);
        if (score > obScore) obScore = score;
      } else {
        // breaker: opposite OB closed through in trade direction before formation
        for (let j = o.idx + 1; j <= f.idx; j++) {
          const c = candles[j];
          if (side === 1 ? c.close > o.hi : c.close < o.lo) { breaker = 1; break; }
        }
      }
    }

    const mid = candles[f.idx - 1];
    const atrMid = fctx.atrArr[f.idx - 1] || aTouch;
    const dispAtrMult = clip((side * (mid.close - mid.open)) / atrMid, -3, 5);
    const dispRangeAtr = clip((mid.high - mid.low) / atrMid, 0, 6);
    const zoneSize = f.hi - f.lo;
    const penetration = side > 0 ? f.hi - candles[edgeTouch].low : candles[edgeTouch].high - f.lo;
    const ceDepth = zoneSize > 0 ? clip(penetration / zoneSize, 0, 1.5) : 0;
    const atrBase = fctx.atrArr[Math.max(0, f.idx - 20)] || aTouch;
    const volExp = clip(aTouch / atrBase, 0, 3);
    const formSess = sessionsAt(candles[f.idx].openTime);
    const touchSess = sessionsAt(candles[edgeTouch].openTime);
    const sweepHour = f.sweepIdx !== null && f.sweepIdx !== undefined ? new Date(candles[f.sweepIdx].openTime).getUTCHours() : -1;
    const judas = (f.sweepSession && (f.sweepPoolKind === "asianHigh" || f.sweepPoolKind === "asianLow")
      && (formSess.londonKZ || (sweepHour >= 6 && sweepHour < 10))) ? 1 : 0;
    const htfTrend = htfBosTrendAt(htfCtx, htfCandles, candles[edgeTouch].openTime);
    const kind = f.sweepPoolKind || "";
    const poolSession = ["priorDayHigh", "priorDayLow", "asianHigh", "asianLow", "londonHigh", "londonLow"].includes(kind) ? 1 : 0;
    const poolEqual = kind === "equalHighs" || kind === "equalLows" ? 1 : 0;
    const poolRound = kind === "round10" || kind === "round50" ? 1 : 0;
    let sweepDepthAtr = 0;
    if (f.sweepIdx !== null && f.sweepIdx !== undefined && f.sweepExtreme !== null) {
      const match = ictCtx.sweeps.find((s) => s.idx === f.sweepIdx && (s.side === "long" ? 1 : -1) === side && s.pool.kind === kind);
      if (match) sweepDepthAtr = clip(Math.abs(f.sweepExtreme - match.pool.level) / aTouch, 0, 4);
    }
    const premDiscFavour = f.inDiscount === true ? 1 : f.inDiscount === false ? 0 : 0.5;

    const feat = {
      ...room,
      dispAtrMult, sizeAtr: f.sizeAtr, sizeBand: f.sizeBand,
      obOverlap: f.obOverlap ? 1 : 0, obScore, breaker, mitigation,
      ceDepth, reachedCE: ceDepth >= 0.5 ? 1 : 0,
      bpr: f.bpr ? 1 : 0, htfAligned: f.htfAligned ? 1 : 0,
      htfBosAligned: htfTrend === side ? 1 : 0, htfBosTrend: htfTrend,
      inDiscount: f.inDiscount === true ? 1 : 0,
      chainDiscount: f.chainDiscount === true ? 1 : 0,
      sweepBefore: f.sweepBefore ? 1 : 0, sweepSession: f.sweepSession ? 1 : 0,
      judas, volExp, dispRangeAtr, sweepDepthAtr,
      touchLag: edgeTouch - f.idx,
      atrPctile: ctx4.aux.atrPercentile[edgeTouch] ?? 0.5,
      adx: ctx4.aux.adx[edgeTouch] || 0,
      dow: new Date(candles[edgeTouch].openTime).getUTCDay(),
      sessAsian: touchSess.asian ? 1 : 0, sessLondon: touchSess.londonKZ ? 1 : 0,
      sessNy: touchSess.nyAM ? 1 : 0, sessKillzone: touchSess.killzone ? 1 : 0,
      formKillzone: formSess.killzone ? 1 : 0,
    };

    const goldBlock = [
      room.roomPoolR, room.roomPoolNone, room.roomSwingR, room.roomHtfR, room.roomPriorDayR, room.roomCeR, room.hasRoom2,
      dispAtrMult, clip(zoneSize / aTouch, 0, 3),
      f.sweepIdx !== null && f.sweepIdx !== undefined ? f.idx - f.sweepIdx : 0,
      feat.touchLag, sweepDepthAtr, premDiscFavour,
      clip(Math.abs(candles[edgeTouch].close - stopEdge) / aTouch, 0, 6),
      poolSession, poolEqual, poolRound,
      touchSess.killzone ? 1 : 0, touchSess.asian ? 1 : 0, touchSess.londonKZ ? 1 : 0, touchSess.nyAM ? 1 : 0,
    ];
    const fvgBlock = [
      clip(f.sizeAtr, 0, 3),
      f.sizeBand === "<0.25" ? 1 : 0, f.sizeBand === "0.25-0.5" ? 1 : 0,
      f.sizeBand === "0.5-1" ? 1 : 0, f.sizeBand === ">1" ? 1 : 0,
      feat.obOverlap, clip(obScore, 0, 2), breaker, mitigation, ceDepth, feat.reachedCE,
      feat.bpr, feat.htfAligned, feat.htfBosAligned,
      f.chainDiscount === true ? 1 : f.chainDiscount === false ? -1 : 0,
      judas, volExp, dispRangeAtr,
    ];
    const x = assembleV6(ctx4, edgeTouch, side, {
      asset: "GC", tf: "1h", source: "goldFVG",
      stopDist: Math.abs(candles[edgeTouch].close - stopEdge),
      costPerSideTotal: GOLD_COST_PER_SIDE, goldBlock, fvgBlock,
    });
    if (!x) { acc.droppedFeatures++; continue; }

    const entries = {};
    for (const depth of V6_DEPTHS) {
      for (const expiry of V6_EXPIRIES) {
        entries[`${depth}-${expiry}`] = simulateEntry(candles, ictCtx.swings, fctx.atrArr, f, depth, expiry);
      }
    }
    const primary = entries[V6_PRIMARY_ENTRY];
    if (primary) acc.expiry20Subset++;

    candidates.push({
      id: `GC-1h-goldFVG6-${f.idx}-${side}`,
      asset: "GC", tf: "1h", source: "goldFVG", side,
      formIdx: f.idx, edgeTouchIdx: edgeTouch,
      decisionTime: candles[edgeTouch].openTime,
      labelEndTime: candles[labelEndIdx].openTime + 3600000,
      entries,
      primaryFilled: !!primary,
      outcome: primary ? { label: primary.outcomes.pure2R.targetHit ? 1 : 0, rNet: primary.outcomes.pure2R.r } : null,
      feat, x,
      fvgMeta: { sizeAtr: f.sizeAtr, zoneLo: f.lo, zoneHi: f.hi, sweepPoolKind: f.sweepPoolKind },
    });
    acc.candidates++;
  }
  candidates.sort((a, b) => a.decisionTime - b.decisionTime);
  return { candidates, accounting: acc, fctx };
}

// --- pooled training events at 2R labels ---
// Gold ICT-A/C: v4 builder with per-fold tuned params; label = TP-first at
// the fixed 2R geometry (exitReason 'tp'). Features rebuilt in v6 space.
export function buildGoldAcEventsV6(candles, ctx4, testStartTime) {
  const paramsA = tuneGoldParams(candles, testStartTime, "A");
  const paramsC = tuneGoldParams(candles, testStartTime, "C");
  const { events } = buildGoldEvents(candles, ctx4, { A: paramsA, C: paramsC });
  const htfCandles = aggregateCandles(candles, 4);
  const htfCtx = prepare(htfCandles, { dispK: 1.5, fvgMinAtr: 0.1, fractalN: 2 });
  const ictCtxByStrategy = {
    A: prepare(candles, paramsA.p),
    C: prepare(candles, paramsC.p),
  };
  const out = [];
  for (const ev of events) {
    const s = ev.setup;
    const side = ev.side;
    const ictCtx = ictCtxByStrategy[s.strategy];
    const entryLevel = side > 0 ? s.zoneHi : s.zoneLo;
    const room = computeRoomFeatures(ictCtx, htfCtx, htfCandles, ev.touchIdx, side, entryLevel, (s.zoneLo + s.zoneHi) / 2, s.stop);
    const aTouch = ctx4.aux.atr[ev.touchIdx] || candles[ev.touchIdx].close * 0.002;
    const bosIdx = s.strategy === "A" ? s.signalIdx - 1 : s.signalIdx;
    const bosCandle = candles[Math.max(0, bosIdx)];
    const dispAtrMult = clip((side * (bosCandle.close - bosCandle.open)) / (ctx4.aux.atr[Math.max(0, bosIdx)] || aTouch), -3, 5);
    const touchSess = sessionsAt(candles[ev.touchIdx].openTime);
    const kind = s.poolKind || "";
    const goldBlock = [
      room.roomPoolR, room.roomPoolNone, room.roomSwingR, room.roomHtfR, room.roomPriorDayR, room.roomCeR, room.hasRoom2,
      dispAtrMult, clip((s.zoneHi - s.zoneLo) / aTouch, 0, 3),
      s.sweepIdx !== null && s.sweepIdx !== undefined ? s.signalIdx - s.sweepIdx : 0,
      ev.touchIdx - s.signalIdx, 0, 0.5,
      clip(Math.abs(candles[ev.touchIdx].close - s.stop) / aTouch, 0, 6),
      ["priorDayHigh", "priorDayLow", "asianHigh", "asianLow", "londonHigh", "londonLow"].includes(kind) ? 1 : 0,
      kind === "equalHighs" || kind === "equalLows" ? 1 : 0,
      kind === "round10" || kind === "round50" ? 1 : 0,
      touchSess.killzone ? 1 : 0, touchSess.asian ? 1 : 0, touchSess.londonKZ ? 1 : 0, touchSess.nyAM ? 1 : 0,
    ];
    const x = assembleV6(ctx4, ev.touchIdx, side, {
      asset: "GC", tf: "1h", source: ev.source,
      stopDist: Math.abs(candles[ev.touchIdx].close - s.stop),
      costPerSideTotal: GOLD_COST_PER_SIDE, goldBlock,
    });
    if (!x) continue;
    out.push({
      id: ev.id, asset: "GC", tf: "1h", source: ev.source, side,
      decisionTime: ev.decisionTime, labelEndTime: ev.labelEndTime,
      outcome: { label: ev.outcome.exitReason === "tp" ? 1 : 0, rNet: ev.outcome.rNet },
      x,
    });
  }
  return { events: out, paramsA: paramsA.p, paramsC: paramsC.p };
}

// Crypto primaries relabelled at 2R: stop 1.5*ATR (=1R), target 3*ATR
// (=2R), time barrier 72 (1h) / 18 (4h), costs 0.1% fee + 0.05% slip/side.
// Label = target hit before stop.
export function buildCryptoEventsV6(asset, candles1h) {
  const daily = aggregateCandles(candles1h, 24);
  const candles4 = aggregateCandles(candles1h, 4);
  const series = [
    { tf: "1h", candles: candles1h, htf: candles4, htfMs: 4 * 3600000, cooldown: 24, timeBarrier: 72 },
    { tf: "4h", candles: candles4, htf: daily, htfMs: 86400000, cooldown: 6, timeBarrier: 18 },
  ];
  const events = [];
  const stats = {};
  for (const s of series) {
    const ctx = buildSeriesContext(s.candles, { htfCandles: s.htf, htfMs: s.htfMs, dailyCandles: daily });
    const { events: raw } = generatePrimaryEvents(s.candles, ctx.aux, ctx.features, { cooldown: s.cooldown });
    const tfMs = s.tf === "4h" ? 4 * 3600000 : 3600000;
    let kept = 0;
    for (const ev of raw) {
      const atrV = ctx.aux.atr[ev.t];
      if (!atrV || ev.t + s.timeBarrier >= s.candles.length) continue;
      const entryIdx = ev.t + 1;
      const rawEntry = s.candles[entryIdx].open;
      const stopPrice = rawEntry - ev.side * 1.5 * atrV;
      const t = bracketTrade(s.candles, {
        entryIdx, side: ev.side, stopPrice, targetR: 2, timeStop: s.timeBarrier,
        costs: { fee: 0.001, slip: 0.0005 }, minRisk: 0,
      });
      if (!t) continue;
      const x = assembleV6(ctx, ev.t, ev.side, {
        asset, tf: s.tf, source: ev.primary, stopDist: 1.5 * atrV, costPerSideTotal: 0.0015,
      });
      if (!x) continue;
      kept++;
      events.push({
        id: `${asset}-${s.tf}-${ev.primary}-${ev.t}-${ev.side}`,
        asset, tf: s.tf, source: ev.primary, side: ev.side,
        decisionTime: s.candles[ev.t].openTime,
        labelEndTime: s.candles[ev.t + s.timeBarrier].openTime + tfMs,
        outcome: { label: t.reason === "target" ? 1 : 0, rNet: t.r },
        x,
      });
    }
    stats[`${asset}-${s.tf}`] = { rawEvents: raw.length, kept };
  }
  return { events, stats };
}

// --- portfolio + stats over candidate variants ---
export function candidateOutcome(cand, entryKey, exitKey) {
  const e = cand.entries[entryKey];
  if (!e) return null;
  const o = e.outcomes[exitKey];
  if (!o) return null;
  return { ...o, entryIdx: e.entryIdx };
}

export function portfolioV6(candidates, takeFn, entryKey, exitKey, { riskFrac = 0.01 } = {}) {
  const rows = [];
  for (const c of candidates) {
    const o = candidateOutcome(c, entryKey, exitKey);
    if (!o) continue;
    rows.push({ cand: c, o });
  }
  rows.sort((a, b) => a.o.entryIdx - b.o.entryIdx || a.cand.decisionTime - b.cand.decisionTime);
  const trades = [];
  let busyUntil = -Infinity;
  for (const { cand, o } of rows) {
    if (o.entryIdx <= busyUntil) continue;
    if (!takeFn(cand, o)) continue;
    trades.push({ cand, o });
    busyUntil = o.exitIdx;
  }
  let equity = 1, peak = 1, maxDD = 0;
  for (const t of trades) {
    equity *= 1 + riskFrac * t.o.r;
    peak = Math.max(peak, equity);
    if (peak > 0) maxDD = Math.max(maxDD, (peak - equity) / peak);
  }
  return { trades, finalEquity: equity, maxDrawdown: maxDD };
}

export function statsV6(trades) {
  // trades: [{cand, o}] with o = {r, win, targetHit}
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
  };
}
