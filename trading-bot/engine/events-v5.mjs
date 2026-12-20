// Event dataset v5: MORE TRAINING DATA for the gold MSS+displacement FVG
// meta-labeler, same strategy geometry and same scored test protocol as v4.
//
// v5 extends v4 event building WITHOUT changing v4 semantics:
//  - FEATURE_NAMES_V5 = FEATURE_NAMES_V4 + appended one-hots identifying the
//    new training-only families (PAXG / XAUT / XAU-long instruments, 15m
//    timeframe, new FVG sources). `trainingOnly` is metadata, NOT a feature
//    (the one-hots already identify the source; a trainOnly feature would
//    let the model learn "training-only = ?" with no scored counterpart).
//  - buildFvgEventsForSeries generalises v4 buildGoldFvgEvents to any
//    gold-like series (GC 1h, XAU long 1h, PAXG/XAUT 1h, 15m series) with
//    the FROZEN FVG-study parameters (dispK 1.5, size >= 0.1 ATR, edge
//    entry, stop beyond far zone edge + 0.1*ATR, min-risk 0.3*ATR). Every
//    event stores 1R (v4 primary), 1.5R and 2R outcomes from the same
//    entry/stop (target = entry +/- k*risk); v5's headline milestone
//    geometry is 2R (1:2 risk:reward). On GC 1h the 1R outcomes reproduce
//    v4 buildGoldFvgEvents event-for-event (asserted in test-v5.mjs).
//  - v4 crypto + gold A/C builders are imported unchanged from events-v4.mjs;
//    their events are extended to V5-length vectors by appending the new
//    one-hot block (all-zero for v4 families), so every v5 event vector
//    aligns. The first FEATURE_NAMES_V4.length entries of every v5 vector
//    are exactly the v4 vector.
//  - Scored family is unchanged: GC 1h goldFVG events from data/GC-1h.json
//    (ids GC-1h-goldFVG-{idx}-{side}). Long-gold / PAXG / XAUT / 15m events
//    are training-only additions (trainingOnly=true, scoredFamily=false)
//    and can never enter the scored set.
//
// 15m scaling: timeStop 96 bars (24h), maxAge 80 bars (20h), session-gap
// skip maxGapMs 30min in FVG detection, labelEnd = formation +
// (maxAge+1+timeStop) bars. 15m context: base features from the 15m series;
// HTF block from the last completed 1h candle (buildSeriesContext with
// htf = companion 1h series, htfMs = 3600000); daily block from UTC daily
// candles aggregated on the 1h series; the FVG Phase-1 HTF-alignment flag
// uses the 4h EMA50-slope bias computed on the 1h series (the same 4h bias
// definition as the 1h FVG family). Candle-count windows inside
// buildFvgContext (sweep lookback, OB window, BPR window) and the base
// features (ret24 etc.) keep their candle-count meaning on 15m — a
// documented timeframe-semantics difference, not a re-tuned parameter.
//
// Costs: GC/XAU futures-style 0.02% fee + 0.02% slippage/side (GC_COSTS);
// PAXG/XAUT tokenized-gold venue costs 0.1% fee + 0.05% slippage/side
// (Coinbase-style, as the FVG study's PAXG rows). Labels use these costs.
//
// Paper trading only. Not financial advice.

import { createHash } from "node:crypto";
import { readFileSync, writeFileSync, mkdirSync, existsSync } from "node:fs";
import {
  buildSeriesContext, aggregateDailyUtc, FEATURE_NAMES_V4, GOLD_COST_PER_SIDE, FVG_TARGET_R,
} from "./events-v4.mjs";
import { buildFvgContext, entryTouchIdx, bracketTrade, GC_COSTS, BTC_COSTS } from "./fvg-v5.mjs";
import { sessionsAt } from "./ict-xau.mjs";
import { aggregateCandles } from "./aggregate.mjs";
import { ema } from "./indicators.mjs";

export const APPENDED_FEATURES_V5 = [
  "asset_PAXG", "asset_XAUT", "asset_XAU", "tf_15m",
  "src_goldFVG15m", "src_paxgFVG", "src_xauFVG",
];
export const FEATURE_NAMES_V5 = [...FEATURE_NAMES_V4, ...APPENDED_FEATURES_V5];
export const V4_LEN = FEATURE_NAMES_V4.length;

export const PAXG_COSTS = BTC_COSTS; // { fee: 0.001, slip: 0.0005 } per side
export const PAXG_COST_PER_SIDE = PAXG_COSTS.fee + PAXG_COSTS.slip; // 0.0015

export const FVG15_TIME_STOP = 96; // 24h in 15m bars
export const FVG15_MAX_AGE = 80; // 20h in 15m bars
export const FVG15_MAX_GAP_MS = 30 * 60000;

// ---------- feature assembly (mirrors events-v4 internals exactly) ----------
// These helpers replicate the v4 assembleX pipeline so the generalized
// builder emits v4-identical prefixes on GC 1h. test-v5.mjs asserts the
// equality event-for-event; do not "improve" them without re-checking.
const DIRECTIONAL = new Set([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 16, 20, 27, 28, 30, 31, 32, 33, 34]);
const clip = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const GOLD_CTX_LEN = 22;
const FVG_CTX_LEN = 21;
const zeros = (n) => new Array(n).fill(0);

function htfBlock(ctx, i, side) {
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

function baseAndContext(ctx, i, side, { stopDist, costPerSideTotal }) {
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

const ASSETS_V4 = ["GC", "BTC", "ETH"];
const SOURCES_V4 = ["goldA", "goldC", "goldFVG", "trend-breakout", "pullback", "mean-reversion", "vol-breakout"];
function oneHotsV4(asset, tf, source) {
  return [
    ...ASSETS_V4.map((a) => (asset === a ? 1 : 0)),
    tf === "1h" ? 1 : 0, tf === "4h" ? 1 : 0,
    ...SOURCES_V4.map((s) => (source === s ? 1 : 0)),
  ];
}

// Appended v5 one-hot block (asset_PAXG, asset_XAUT, asset_XAU, tf_15m,
// src_goldFVG15m, src_paxgFVG, src_xauFVG).
export function appendedBlockV5(asset, tf, source) {
  return [
    asset === "PAXG" ? 1 : 0,
    asset === "XAUT" ? 1 : 0,
    asset === "XAU" ? 1 : 0,
    tf === "15m" ? 1 : 0,
    source === "goldFVG15m" ? 1 : 0,
    source === "paxgFVG" ? 1 : 0,
    source === "xauFVG" ? 1 : 0,
  ];
}

function assembleXv4Prefix(ctx, i, side, { asset, tf, source, stopDist, costPerSideTotal, goldCtx = null, fvgCtx = null }) {
  const bc = baseAndContext(ctx, i, side, { stopDist, costPerSideTotal });
  if (!bc) return null;
  const x = [...bc.row, ...bc.generic, ...oneHotsV4(asset, tf, source), ...(goldCtx || zeros(GOLD_CTX_LEN)), ...htfBlock(ctx, i, side), ...(fvgCtx || zeros(FVG_CTX_LEN))];
  return x.every(Number.isFinite) ? x : null;
}

function assembleXV5(ctx, i, side, opts) {
  const prefix = assembleXv4Prefix(ctx, i, side, opts);
  if (!prefix) return null;
  return [...prefix, ...appendedBlockV5(opts.asset, opts.tf, opts.source)];
}

// Extend a v4-built event (crypto / gold A/C) to a V5-length vector and tag
// its family. The v4 prefix is untouched.
export function extendToV5(ev, { family, seriesTag }) {
  return {
    ...ev,
    x: [...ev.x, ...appendedBlockV5(ev.asset, ev.tf, ev.source)],
    family, seriesTag,
    trainingOnly: false, scoredFamily: false,
  };
}

// ---------- FVG context blocks (mirror events-v4 fvgGoldBlock/fvgPhase1Block) ----------
function fvgGoldBlock(ctx4, fctx, f, touch, stop) {
  const candles = ctx4.candles;
  const side = f.side;
  const atrT = ctx4.aux.atr[touch] || candles[touch].close * 0.002;
  const close = candles[touch].close;
  const zoneMid = f.ce;
  const riskEst = Math.abs(close - stop) || atrT;

  const kind = f.sweepPoolKind || "";
  const poolSession = ["priorDayHigh", "priorDayLow", "asianHigh", "asianLow", "londonHigh", "londonLow"].includes(kind) ? 1 : 0;
  const poolEqual = kind === "equalHighs" || kind === "equalLows" ? 1 : 0;
  const poolRound10 = kind === "round10" ? 1 : 0;
  const poolRound50 = kind === "round50" ? 1 : 0;

  const mid = candles[f.idx - 1];
  const atrMid = fctx.atrArr[f.idx - 1] || atrT;
  const dispAtrMult = clip((side * (mid.close - mid.open)) / atrMid, -3, 5);
  const zoneSizeAtr = clip((f.hi - f.lo) / atrT, 0, 3);
  const sweepLag = f.sweepIdx !== null && f.sweepIdx !== undefined ? f.idx - f.sweepIdx : 0;
  const touchLag = touch - f.idx;

  let sweepDepthAtr = 0;
  if (f.sweepIdx !== null && f.sweepIdx !== undefined && f.sweepExtreme !== null) {
    const match = fctx.ctx.sweeps.find((s) => s.idx === f.sweepIdx && (s.side === "long" ? 1 : -1) === side && s.pool.kind === kind);
    if (match) sweepDepthAtr = clip(Math.abs(f.sweepExtreme - match.pool.level) / atrT, 0, 4);
  }

  const premDiscFavour = f.inDiscount === true ? 1 : f.inDiscount === false ? 0 : 0.5;

  const pools = fctx.ctx.poolsAt(touch).filter((p) => (side > 0 ? p.side === "high" && p.level > zoneMid : p.side === "low" && p.level < zoneMid));
  let oppLiqDistR = 6, hasOppLiq = 0;
  if (pools.length) {
    const lvl = side > 0 ? Math.min(...pools.map((p) => p.level)) : Math.max(...pools.map((p) => p.level));
    oppLiqDistR = clip(Math.abs(lvl - close) / riskEst, 0, 6);
    hasOppLiq = 1;
  }

  const sess = sessionsAt(candles[touch].openTime);
  return [
    poolSession, poolEqual, poolRound10, poolRound50, (poolRound10 || poolRound50) ? 1 : 0,
    dispAtrMult, zoneSizeAtr, sweepLag, touchLag, sweepDepthAtr,
    premDiscFavour, oppLiqDistR, hasOppLiq,
    clip(riskEst / atrT, 0, 6),
    clip((side * (close - zoneMid)) / atrT, -4, 4),
    sess.killzone ? 1 : 0, sess.silverBullet ? 1 : 0, sess.asian ? 1 : 0,
    sess.londonKZ ? 1 : 0, sess.nyAM ? 1 : 0, sess.londonClose ? 1 : 0,
    FVG_TARGET_R, // targetR (FVG family fixed 1R)
  ];
}

function fvgPhase1Block(ctx4, fctx, f, touch, stop) {
  const candles = ctx4.candles;
  const side = f.side;
  const atrT = ctx4.aux.atr[touch] || candles[touch].close * 0.002;
  const close = candles[touch].close;
  const mid = candles[f.idx - 1];
  const atrMid = fctx.atrArr[f.idx - 1] || atrT;
  const dispAtrMult = clip((side * (mid.close - mid.open)) / atrMid, -3, 5);
  const zoneSize = f.hi - f.lo;
  const penetration = side > 0 ? f.hi - candles[touch].low : candles[touch].high - f.lo;
  const ceDepth = zoneSize > 0 ? clip(penetration / zoneSize, 0, 1.5) : 0;
  const kind = f.sweepPoolKind || "";
  return [
    dispAtrMult,
    clip(f.sizeAtr, 0, 3),
    f.sizeBand === "<0.25" ? 1 : 0,
    f.sizeBand === "0.25-0.5" ? 1 : 0,
    f.sizeBand === "0.5-1" ? 1 : 0,
    f.sizeBand === ">1" ? 1 : 0,
    f.obOverlap ? 1 : 0,
    ceDepth,
    ceDepth >= 0.5 ? 1 : 0,
    f.sweepSession ? 1 : 0,
    (kind === "round10" || kind === "round50") ? 1 : 0,
    f.sweepBefore ? 1 : 0,
    f.sweepSession ? 1 : 0,
    f.bpr ? 1 : 0,
    f.htfAligned ? 1 : 0,
    f.inDiscount === true ? 1 : f.inDiscount === false ? 0 : 0.5,
    f.chainDiscount === true ? 1 : f.chainDiscount === false ? -1 : 0,
    f.session === "killzone" ? 1 : 0,
    f.session === "asian" ? 1 : 0,
    touch - f.idx,
    clip(Math.abs(close - stop) / atrT, 0, 6),
  ];
}

// ---------- generalized MSS+displacement FVG event builder ----------
// Frozen geometry (FVG study): MSS+displacement FVGs (dispK 1.5), size
// >= 0.1 ATR, edge entry within maxAge bars, stop beyond far zone edge
// + 0.1*ATR at touch, min-risk 0.3*ATR, 1R primary + 1.5R stored,
// complete outcome window required. IFVG excluded.
// ctx must be a buildSeriesContext over `candles` (1h gold-like series:
// buildGoldSeriesContext; 15m: build15mSeriesContext).
// htfBiasOverride: optional per-candle 4h-bias sign array (15m series:
// computed on the companion 1h series); replaces buildFvgContext's internal
// candle-count 4x aggregation so f_htfAligned keeps its 4h meaning.
export function buildFvgEventsForSeries(candles, ctx, {
  asset, tf, source, costs, costPerSideTotal,
  timeStop = 24, maxAge = 20, barMs = 3600000, maxGapMs = 2 * 3600000,
  family, seriesTag, trainingOnly = true, scoredFamily = false,
  htfBiasOverride = null,
} = {}) {
  const n = candles.length;
  const fctx = buildFvgContext(candles, { dispK: 1.5, maxGapMs });
  if (htfBiasOverride) {
    for (const f of fctx.fvgs) {
      f.htfBias = htfBiasOverride[f.idx] ?? 0;
      f.htfAligned = f.htfBias === f.side;
    }
  }
  const events = [];
  const acc = { mssDispFvgs: 0, filled: 0, noTouch: 0, invalid: 0, droppedFeatures: 0 };
  const toOutcome = (t) => {
    const risk = Math.abs(t.entry - t.stopPrice);
    const rGross = (t.side * (t.exit - t.entry)) / risk;
    return {
      label: t.win ? 1 : 0, rNet: t.r, rGross, costR: rGross - t.r,
      exitReason: t.reason === "target" ? "tp" : t.reason, entryIdx: t.entryIdx, exitIdx: t.exitIdx,
      exitTime: candles[t.exitIdx].openTime,
    };
  };
  for (const f of fctx.fvgs) {
    if (!(f.mssLinked && f.displacement)) continue;
    if (f.sizeAtr < 0.1) continue;
    acc.mssDispFvgs++;
    const touch = entryTouchIdx(candles, f, "edge", maxAge);
    if (touch === null) { acc.noTouch++; continue; }
    const entryIdx = touch + 1;
    if (entryIdx + timeStop >= n) { acc.invalid++; continue; }
    const aTouch = fctx.atrArr[touch] || f.atr;
    const stop = f.side === 1 ? f.lo - 0.1 * aTouch : f.hi + 0.1 * aTouch;
    const t1 = bracketTrade(candles, { entryIdx, side: f.side, stopPrice: stop, targetR: FVG_TARGET_R, timeStop, costs, minRisk: 0.3 * aTouch });
    if (!t1) { acc.invalid++; continue; }
    const t15 = bracketTrade(candles, { entryIdx, side: f.side, stopPrice: stop, targetR: 1.5, timeStop, costs, minRisk: 0.3 * aTouch });
    const t2 = bracketTrade(candles, { entryIdx, side: f.side, stopPrice: stop, targetR: 2, timeStop, costs, minRisk: 0.3 * aTouch });
    const goldCtxBlock = fvgGoldBlock(ctx, fctx, f, touch, stop);
    const fvgCtxBlock = fvgPhase1Block(ctx, fctx, f, touch, stop);
    const x = assembleXV5(ctx, touch, f.side, {
      asset, tf, source,
      stopDist: Math.abs(candles[touch].close - stop),
      costPerSideTotal, goldCtx: goldCtxBlock, fvgCtx: fvgCtxBlock,
    });
    if (!x) { acc.droppedFeatures++; continue; }
    acc.filled++;
    const labelEndIdx = Math.min(n - 1, f.idx + maxAge + 1 + timeStop);
    events.push({
      id: `${asset}-${tf}-${source}-${f.idx}-${f.side}`,
      asset, tf, source, side: f.side,
      t: touch,
      decisionIdx: touch, signalIdx: f.idx, touchIdx: touch,
      decisionTime: candles[touch].openTime,
      entryIdx, entryTime: candles[entryIdx].openTime,
      exitIdx: t1.exitIdx, exitTime: candles[t1.exitIdx].openTime,
      labelEndTime: candles[labelEndIdx].openTime + barMs,
      outcome: toOutcome(t1),
      outcome15: t15 ? toOutcome(t15) : toOutcome(t1),
      outcome2R: t2 ? toOutcome(t2) : toOutcome(t1),
      // Bracket geometry (slipped entry; target_k = entry + side*k*risk).
      geom: {
        entry: t1.entry, stopPrice: stop, risk: Math.abs(t1.entry - stop),
        target1R: t1.target, target15R: t15 ? t15.target : null, target2R: t2 ? t2.target : null,
      },
      fvgMeta: { mssLinked: f.mssLinked, displacement: f.displacement, sizeAtr: f.sizeAtr, formIdx: f.idx, sweepPoolKind: f.sweepPoolKind, obOverlap: f.obOverlap, zoneLo: f.lo, zoneHi: f.hi, stop },
      family, seriesTag, trainingOnly, scoredFamily,
      x,
    });
  }
  events.sort((a, b) => a.decisionTime - b.decisionTime);
  return { events, accounting: acc };
}

// Scored-family builder: GC 1h goldFVG via the generalized builder.
// Must equal v4 buildGoldFvgEvents event-for-event (test-v5 asserts).
export function buildGoldFvgEventsV5(candles, ctx) {
  return buildFvgEventsForSeries(candles, ctx, {
    asset: "GC", tf: "1h", source: "goldFVG",
    costs: GC_COSTS, costPerSideTotal: GOLD_COST_PER_SIDE,
    timeStop: 24, maxAge: 20, barMs: 3600000, maxGapMs: 2 * 3600000,
    family: "goldFVG", seriesTag: "GC-1h", trainingOnly: false, scoredFamily: true,
  });
}

// ---------- 15m context ----------
// Base features on the 15m series; HTF block from the last completed 1h
// candle; daily block from UTC daily candles of the 1h series.
export function build15mSeriesContext(candles15m, candles1h) {
  return buildSeriesContext(candles15m, {
    htfCandles: candles1h, htfMs: 3600000,
    dailyCandles: aggregateDailyUtc(candles1h),
  });
}

// 4h EMA50-slope bias sign per 15m candle, computed on the companion 1h
// series (4h buckets of 1h candles), mapped causally (last completed 4h
// bucket before the 15m candle opens). Mirrors fvg-v5 htfBiasSeries.
export function htfBias15mFrom1h(candles15m, candles1h) {
  const h4 = aggregateCandles(candles1h, 4);
  const closes = h4.map((c) => c.close);
  const e = ema(closes, 50);
  const slope = h4.map((c, k) => {
    if (k < 3 || e[k] == null || e[k - 3] == null) return 0;
    return Math.sign(e[k] - e[k - 3]);
  });
  const out = new Array(candles15m.length).fill(0);
  let p = 0;
  for (let i = 0; i < candles15m.length; i++) {
    while (p + 1 < h4.length && h4[p + 1].openTime + 4 * 3600000 <= candles15m[i].openTime) p++;
    out[i] = h4.length && h4[p].openTime + 4 * 3600000 <= candles15m[i].openTime ? slope[p] : 0;
  }
  return out;
}

// Aggregate a 15m series into UTC 1h buckets (companion fallback when no
// 1h file exists for the instrument). Complete buckets only.
export function aggregate15mTo1h(candles15m) {
  return aggregateCandles(candles15m, 4, 900000);
}

// ---------- build cache (/tmp, keyed by content hash) ----------
export function hashFile(path) {
  return createHash("sha256").update(readFileSync(path)).digest("hex").slice(0, 16);
}
export function cachedJson(key, fn) {
  const dir = "/tmp/v5-cache";
  mkdirSync(dir, { recursive: true });
  const p = `${dir}/${key}.json`;
  if (existsSync(p)) {
    try { return JSON.parse(readFileSync(p, "utf8")); } catch { /* rebuild */ }
  }
  const v = fn();
  writeFileSync(p, JSON.stringify(v));
  return v;
}
