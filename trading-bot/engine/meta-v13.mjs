// v13 ranking-skill upgrade: loser-pattern features + small deterministic
// models (logistic / GBT depth<=3 trees<=50 / RF depth<=4 / CDF-rank
// ensemble) for the htfStack+metaMoney partial config (S1 76.7%).
//
// All v13 features are causal at the edge-touch candle (the decision
// point; entry fills next open, same convention as v8 features).
// Model fitting uses train-period data only: scalers, GBT bin edges,
// Platt calibration and ensemble CDFs are fitted on fit/validation
// slices, never on test candidates or test labels.
//
// Paper trading only. Not financial advice.

import { buildFvgContext } from "./fvg-v5.mjs";
import { aggregateCandles } from "./aggregate.mjs";
import { ema, rsi } from "./indicators.mjs";
import { trainGBDT, predictGBDT, plattFit, plattApply, classWeights } from "./model-v2.mjs";
import { trainLogisticV6, predictLogisticV6, trainRF, predictRF, aucScore } from "./meta-v6.mjs";
import { statsV8 } from "./events-v8.mjs";
import { portfolioRows } from "./s1-v12.mjs";

export { aucScore, plattFit, plattApply };

const clip = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const fin = (v, d = 0) => (Number.isFinite(v) ? v : d);

// ---------- v13 feature definitions ----------
export const FEATURE_DOCS_V13 = [
  ["touchLagRawN", "candles from MSS candle (formIdx-1) to edge touch, /20 clipped — loser pattern: losers touched later (median 7 vs 3)"],
  ["volExpMss", "ATR(touch)/ATR(MSS candle) clipped 0-3 — loser pattern: losers expanded more (1.52 vs 1.09)"],
  ["htfSlopeBpsAlignedN", "4h EMA50 slope (bps over 3 buckets) signed to trade side, /50 clipped — loser pattern: weaker aligned slope in losers"],
  ["htfSlopeBpsAbsN", "absolute 4h EMA50 slope strength /50 clipped"],
  ["wickRejection", "touch-candle rejection wick fraction in trade direction (long: lower wick share of range)"],
  ["closePosFav", "touch-candle close position favourable to side (long: close near candle high)"],
  ["touchBodyFav", "touch-candle body signed to side / range"],
  ["mssBodyRange", "MSS candle body/range signed to side (displacement conviction)"],
  ["mssClosePosFav", "MSS candle close position favourable to side"],
  ["consecDispN", "consecutive same-side displacement candles ending at MSS candle, /3 clipped (momentum exhaustion)"],
  ["dispCount5N", "same-side displacement candles in prior 5, /5"],
  ["retraceAtrN", "retracement from formation close to touch close in ATR, side-signed (deeper retrace = larger)"],
  ["zoneCloseDepth", "touch close penetration into FVG zone (0=edge, 1=far edge), clipped -1..2"],
  ["volZTouchN", "volume z-score at touch vs trailing 100 prior candles, /2 clipped"],
  ["volZMssN", "volume z-score at MSS candle vs trailing 100 prior candles, /2 clipped"],
  ["volTouchVsMssN", "touch volume / MSS volume, /2 clipped"],
  ["dayRoomFavN", "room from touch close to current UTC-day extreme in trade direction, ATR units /3 clipped"],
  ["dayPosFav", "touch close position in current UTC-day range, favourable-transformed (long: near day low = 1)"],
  ["priorDayPosFav", "touch close position in prior UTC-day range, favourable-transformed"],
  ["sweepDepthAtrN", "pre-formation sweep penetration beyond pool level in ATR (0 when no sweep), clipped 0..3"],
  ["sweepAgeN", "candles from sweep to formation /14 clipped (1 when no sweep)"],
  ["sweepDistEntryN", "distance entry level to sweep extreme in ATR /3 clipped (0 when no sweep)"],
  ["rsiFav", "RSI14 at touch, momentum-aligned transform ((RSI-50)/50 for longs, mirrored for shorts)"],
  ["emaSlope5N", "EMA21 slope over 5 candles signed to side, ATR units clipped"],
  ["distRoundN", "distance from touch close to nearest round level (50 gold-like, 1000 BTC-scale) in ATR clipped"],
  ["dowTueThu", "1 when touch is Tue-Thu UTC"],
  ["hourSin", "sin of UTC time-of-day at touch"],
  ["hourCos", "cos of UTC time-of-day at touch"],
  ["ceDepthXvolExp", "interaction: CE depth x volExpMss (logistic-friendly loser-pattern product)"],
  ["slopeXtrend", "interaction: aligned HTF slope x trendStrength"],
  ["ceDepthXwick", "interaction: CE depth x wick rejection"],
  ["roomMinRN", "min(roomPoolR, roomSwingR) /3 clipped — room to nearest opposing structure"],
  ["riskVsZoneN", "stop distance / zone width clipped (entry geometry)"],
  ["priorFvgCountN", "same-side MSS+disp FVGs formed in prior 24 candles, /2.5 clipped (crowding)"],
  ["candRecencyN", "candles since previous candidate decision on this asset, /25 clipped"],
];
export const FEATURE_NAMES_V13_NEW = FEATURE_DOCS_V13.map(([n]) => n);

// ---------- per-asset causal context ----------
export function buildV13Context(candles, { tf = "1h" } = {}) {
  const is15 = tf === "15m";
  const candleMs = is15 ? 900000 : 3600000;
  const fctx = buildFvgContext(candles, { dispK: 1.5, maxGapMs: is15 ? 30 * 60000 : 2 * 3600000 });
  const atrArr = fctx.atrArr;
  const fvgByKey = new Map();
  for (const f of fctx.fvgs) fvgByKey.set(`${f.idx}:${f.side}`, f);
  const sweepByKey = new Map();
  for (const s of fctx.ctx.sweeps) {
    const k = `${s.idx}:${s.side}`;
    if (!sweepByKey.has(k)) sweepByKey.set(k, s);
  }
  const closes = candles.map((c) => c.close);
  const ema21 = ema(closes, 21);
  const rsi14 = rsi(closes, 14);
  // 4h EMA50 slope in bps (causal: last completed 4h bucket)
  const factor = Math.round((4 * 3600000) / candleMs);
  const bucketMs = factor * candleMs;
  const h4 = aggregateCandles(candles, factor, candleMs);
  const e50 = ema(h4.map((c) => c.close), 50);
  const slope = h4.map((c, k) => (k < 3 || e50[k] == null || e50[k - 3] == null || !(c.close > 0) ? 0 : ((e50[k] - e50[k - 3]) / c.close) * 10000));
  const slopeBpsArr = new Array(candles.length).fill(0);
  let p = -1;
  for (let i = 0; i < candles.length; i++) {
    while (p + 1 < h4.length && h4[p + 1].openTime + bucketMs <= candles[i].openTime) p++;
    slopeBpsArr[i] = p >= 0 ? slope[p] : 0;
  }
  // trailing volume z-score (prior 100 candles, excl. current)
  const volZ = new Array(candles.length).fill(0);
  const volMeanPrior = new Array(candles.length).fill(0);
  let s1 = 0, s2 = 0;
  for (let i = 0; i < candles.length; i++) {
    if (i >= 20) {
      const nWin = Math.min(100, i);
      const mean = s1 / nWin;
      const varr = Math.max(0, s2 / nWin - mean * mean);
      const sd = Math.sqrt(varr) || 1;
      volZ[i] = (candles[i].volume - mean) / sd;
      volMeanPrior[i] = mean;
    }
    s1 += candles[i].volume; s2 += candles[i].volume * candles[i].volume;
    if (i >= 100) { s1 -= candles[i - 100].volume; s2 -= candles[i - 100].volume * candles[i - 100].volume; }
  }
  // UTC day aggregates (current day so far incl. i; prior completed day)
  const dayMs = 86400000;
  const curDayHi = new Array(candles.length).fill(null);
  const curDayLo = new Array(candles.length).fill(null);
  const priorDayHi = new Array(candles.length).fill(null);
  const priorDayLo = new Array(candles.length).fill(null);
  let curDay = null, hi = -Infinity, lo = Infinity, pHi = null, pLo = null;
  for (let i = 0; i < candles.length; i++) {
    const d0 = Math.floor(candles[i].openTime / dayMs);
    if (curDay === null || d0 !== curDay) {
      if (curDay !== null) { pHi = hi; pLo = lo; }
      curDay = d0; hi = -Infinity; lo = Infinity;
    }
    hi = Math.max(hi, candles[i].high); lo = Math.min(lo, candles[i].low);
    curDayHi[i] = hi; curDayLo[i] = lo; priorDayHi[i] = pHi; priorDayLo[i] = pLo;
  }
  // same-side MSS+disp FVG formation indices (crowding feature)
  const dispFvgIdx = { "1": [], "-1": [] };
  for (const f of fctx.fvgs) {
    if (f.mssLinked && f.displacement && f.sizeAtr >= 0.1) dispFvgIdx[String(f.side)].push(f.idx);
  }
  return { atrArr, fvgByKey, sweepByKey, ema21, rsi14, slopeBpsArr, volZ, volMeanPrior, curDayHi, curDayLo, priorDayHi, priorDayLo, dispFvgIdx, candleMs };
}

function countInWindow(sortedIdx, lo, hi) {
  let n = 0;
  for (const v of sortedIdx) { if (v >= lo && v < hi) n++; else if (v >= hi) break; }
  return n;
}

// Compute v13 features for one v8 candidate. Returns {feat13, xNew}.
export function v13Features(candles, C, cand) {
  const t = cand.edgeTouchIdx, fIdx = cand.formIdx, side = cand.side;
  const aT = C.atrArr[t] || cand.feat.atrTouch || candles[t].close * 0.002;
  const aMss = C.atrArr[Math.max(0, fIdx - 1)] || aT;
  const c = candles[t], mss = candles[Math.max(0, fIdx - 1)], form = candles[fIdx];
  const fvg = C.fvgByKey.get(`${fIdx}:${side}`) || null;
  const zoneLo = cand.fvgMeta.zoneLo, zoneHi = cand.fvgMeta.zoneHi;
  const zoneW = Math.max(zoneHi - zoneLo, 1e-9);
  const rangeT = Math.max(c.high - c.low, 1e-9);
  const rangeM = Math.max(mss.high - mss.low, 1e-9);

  const touchLagRaw = t - (fIdx - 1);
  const volExpMss = clip(aT / aMss, 0, 3);
  const slopeBpsAligned = side * (C.slopeBpsArr[t] || 0);
  const wickRejection = side > 0 ? (Math.min(c.open, c.close) - c.low) / rangeT : (c.high - Math.max(c.open, c.close)) / rangeT;
  const closePosFav = side > 0 ? (c.close - c.low) / rangeT : (c.high - c.close) / rangeT;
  const touchBodyFav = (side * (c.close - c.open)) / rangeT;
  const mssBodyRange = (side * (mss.close - mss.open)) / rangeM;
  const mssClosePosFav = side > 0 ? (mss.close - mss.low) / rangeM : (mss.high - mss.close) / rangeM;
  let consecDisp = 0;
  for (let k = fIdx - 1; k >= Math.max(0, fIdx - 6); k--) {
    const a = C.atrArr[k] || aT;
    if (side * (candles[k].close - candles[k].open) >= 1.5 * a) consecDisp++; else break;
  }
  let dispCount5 = 0;
  for (let k = Math.max(0, fIdx - 5); k <= fIdx - 1; k++) {
    const a = C.atrArr[k] || aT;
    if (side * (candles[k].close - candles[k].open) >= 1.5 * a) dispCount5++;
  }
  const retraceAtr = (side * (form.close - c.close)) / aT;
  const zoneCloseDepth = side > 0 ? (zoneHi - c.close) / zoneW : (c.close - zoneLo) / zoneW;
  const dayHi = C.curDayHi[t], dayLo = C.curDayLo[t];
  const dayRoomFav = dayHi !== null ? (side > 0 ? (dayHi - c.close) / aT : (c.close - dayLo) / aT) : 0;
  const dayPos = dayHi !== null && dayHi > dayLo ? (c.close - dayLo) / (dayHi - dayLo) : 0.5;
  const dayPosFav = side > 0 ? 1 - dayPos : dayPos;
  const pdHi = C.priorDayHi[t], pdLo = C.priorDayLo[t];
  const pdPos = pdHi !== null && pdHi > pdLo ? clip((c.close - pdLo) / (pdHi - pdLo), -0.5, 1.5) : 0.5;
  const priorDayPosFav = side > 0 ? 1 - pdPos : pdPos;
  let sweepDepthAtr = 0, sweepAge = 1, sweepDistEntry = 0;
  if (fvg && fvg.sweepIdx !== null && fvg.sweepIdx !== undefined) {
    const sw = C.sweepByKey.get(`${fvg.sweepIdx}:${side > 0 ? "long" : "short"}`);
    if (sw) sweepDepthAtr = Math.abs(sw.extreme - sw.pool.level) / (C.atrArr[sw.idx] || aT);
    sweepAge = clip((fIdx - fvg.sweepIdx) / 14, 0, 1);
    const entryLevel = side > 0 ? zoneHi : zoneLo;
    if (fvg.sweepExtreme !== null && fvg.sweepExtreme !== undefined) sweepDistEntry = Math.abs(entryLevel - fvg.sweepExtreme) / aT;
  }
  const rsiT = C.rsi14[t];
  const rsiFav = rsiT !== null && rsiT !== undefined && Number.isFinite(rsiT) ? clip(side > 0 ? (rsiT - 50) / 50 : (50 - rsiT) / 50, -1, 1) : 0;
  const emaSlope5 = C.ema21[t] != null && t >= 5 && C.ema21[t - 5] != null ? clip((side * (C.ema21[t] - C.ema21[t - 5])) / aT, -3, 3) : 0;
  const roundStep = c.close >= 10000 ? 1000 : 50;
  const distRound = Math.abs(c.close - Math.round(c.close / roundStep) * roundStep) / aT;
  const d = new Date(c.openTime);
  const dow = d.getUTCDay();
  const hourFrac = (d.getUTCHours() + d.getUTCMinutes() / 60) / 24;
  const stopDist = Math.abs((cand.entries.edge ? cand.entries.edge.stop : (side > 0 ? zoneLo : zoneHi)) - c.close);
  const priorFvgCount = countInWindow(C.dispFvgIdx[String(side)] || [], fIdx - 24, fIdx);

  const feat13 = {
    touchLagRaw, volExpMss, htfSlopeBpsAligned: slopeBpsAligned,
    wickRejection, closePosFav, touchBodyFav, mssBodyRange, mssClosePosFav,
    consecDisp, dispCount5, retraceAtr, zoneCloseDepth,
    volZTouch: C.volZ[t] || 0, volZMss: C.volZ[Math.max(0, fIdx - 1)] || 0,
    dayRoomFav, dayPosFav, priorDayPosFav,
    sweepDepthAtr, sweepAge, sweepDistEntry, rsiFav, emaSlope5, distRound,
    dow, priorFvgCount,
    ceDepth: cand.feat.ceDepth, roomSwingR: cand.feat.roomSwingR, roomPoolR: cand.feat.roomPoolR,
  };
  const xNew = [
    clip(touchLagRaw / 20, 0, 1.5),
    volExpMss,
    clip(slopeBpsAligned / 50, -2, 2),
    clip(Math.abs(slopeBpsAligned) / 50, 0, 2),
    clip(wickRejection, 0, 1),
    clip(closePosFav, 0, 1),
    clip(touchBodyFav, -1, 1),
    clip(mssBodyRange, -1, 1),
    clip(mssClosePosFav, 0, 1),
    clip(consecDisp / 3, 0, 2),
    clip(dispCount5 / 5, 0, 1),
    clip(retraceAtr, -1, 2),
    clip(zoneCloseDepth, -1, 2),
    clip((C.volZ[t] || 0) / 2, -2, 2),
    clip((C.volZ[Math.max(0, fIdx - 1)] || 0) / 2, -2, 2),
    clip((c.volume + 1e-9) / (mss.volume + 1e-9) / 2, 0, 2),
    clip(dayRoomFav / 3, 0, 2),
    clip(dayPosFav, -0.5, 1.5),
    clip(priorDayPosFav, -0.5, 1.5),
    clip(sweepDepthAtr, 0, 3),
    sweepAge,
    clip(sweepDistEntry / 3, 0, 2),
    rsiFav,
    emaSlope5,
    clip(distRound, 0, 3),
    dow >= 2 && dow <= 4 ? 1 : 0,
    Math.sin(2 * Math.PI * hourFrac),
    Math.cos(2 * Math.PI * hourFrac),
    clip(cand.feat.ceDepth * volExpMss, 0, 4),
    clip(clip(slopeBpsAligned / 50, -2, 2) * cand.feat.trendStrength, -4, 4),
    clip(cand.feat.ceDepth * wickRejection, 0, 1.5),
    clip(Math.min(cand.feat.roomPoolR, cand.feat.roomSwingR) / 3, -1, 3),
    clip(stopDist / zoneW, 0, 6),
    clip(priorFvgCount / 2.5, 0, 2),
    0, // candRecencyN filled by attachV13 (needs candidate sequence)
  ].map((v) => fin(v, 0));
  return { feat13, xNew };
}

// Attach x13 (= v8 x + v13 new) and feat13 to every candidate.
export function attachV13(candidates, candles, { tf = "1h" } = {}) {
  const C = buildV13Context(candles, { tf });
  const sorted = [...candidates].sort((a, b) => a.decisionTime - b.decisionTime);
  let prevTouch = null;
  const recency = new Map();
  for (const cand of sorted) {
    recency.set(cand, prevTouch === null ? 50 : Math.min(50, cand.edgeTouchIdx - prevTouch));
    prevTouch = cand.edgeTouchIdx;
  }
  for (const cand of candidates) {
    const { feat13, xNew } = v13Features(candles, C, cand);
    xNew[xNew.length - 1] = clip((recency.get(cand) ?? 50) / 25, 0, 2);
    feat13.candRecency = recency.get(cand) ?? 50;
    cand.feat13 = feat13;
    cand.x13 = [...cand.x, ...xNew];
  }
  return C;
}

// ---------- small deterministic models ----------
export const GBT13_GRID = [
  { trees: 40, maxDepth: 2, lr: 0.08, minLeaf: 10, lambda: 2.0, maxFeatures: 24, subsample: 0.85 },
  { trees: 50, maxDepth: 3, lr: 0.05, minLeaf: 15, lambda: 2.0, maxFeatures: 24, subsample: 0.85 },
  { trees: 30, maxDepth: 2, lr: 0.10, minLeaf: 20, lambda: 3.0, maxFeatures: 24, subsample: 0.90 },
];

function combinedWeights(y, extraWeights) {
  const cw = classWeights(y);
  return cw.map((c, i) => c * (extraWeights ? extraWeights[i] : 1));
}

export function trainLogistic13(X, y, { extraWeights = null } = {}) {
  return trainLogisticV6(X, y, { epochs: 250, lr: 0.15, l2: 0.004, sampleWeights: combinedWeights(y, extraWeights) });
}
export function trainGBT13(X, y, { cfg = GBT13_GRID[0], extraWeights = null, seed = 42 } = {}) {
  return trainGBDT(X, y, { ...cfg, seed, sampleWeights: combinedWeights(y, extraWeights) });
}
export function trainRF13(X, y, { extraWeights = null, seed = 42 } = {}) {
  return trainRF(X, y, { trees: 200, maxDepth: 4, minLeaf: 8, seed, sampleWeights: combinedWeights(y, extraWeights) });
}
export const predictLogistic13 = (m, X) => predictLogisticV6(m, X);
export const predictGBT13 = (m, X) => predictGBDT(m, X);
export const predictRF13 = (m, X) => predictRF(m, X);

// Empirical-CDF rank mapping fitted on validation scores only.
export function rankCdfFit(scores) {
  return [...scores].sort((a, b) => a - b);
}
export function rankCdfApply(cdf, scores) {
  if (!cdf.length) return scores.map(() => 0.5);
  return scores.map((s) => {
    let lo = 0, hi = cdf.length;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (cdf[mid] <= s) lo = mid + 1; else hi = mid; }
    return lo / cdf.length;
  });
}

// Train one v13 family: fit raw model(s) on fitRows, calibrate on
// valRows (Platt; ensemble CDFs also fitted on valRows raw scores).
// Rows: {x, y, w?}. kind: logi | gbt | rf | ens (logi+gbt CDF-rank avg).
export function trainFamily13(fitRows, valRows, { kind = "ens", extraWeightsOf = null, seed = 42 } = {}) {
  const Xf = fitRows.map((r) => r.x), yf = fitRows.map((r) => r.y);
  const Xv = valRows.map((r) => r.x), yv = valRows.map((r) => r.y);
  const ew = extraWeightsOf ? fitRows.map(extraWeightsOf) : null;
  const out = { kind, gbtCfg: null, valAucs: {} };
  const rawOf = {};
  if (kind === "logi" || kind === "ens") {
    out.logi = trainLogistic13(Xf, yf, { extraWeights: ew });
    rawOf.logi = { fit: predictLogistic13(out.logi, Xf), val: predictLogistic13(out.logi, Xv) };
  }
  if (kind === "gbt" || kind === "ens") {
    let best = null;
    for (const cfg of GBT13_GRID) {
      const m = trainGBT13(Xf, yf, { cfg, extraWeights: ew, seed });
      const pv = predictGBT13(m, Xv);
      const auc = yv.length >= 10 ? aucScore(pv, yv) : null;
      if (!best || (auc ?? -1) > (best.auc ?? -1)) best = { cfg, model: m, auc, val: pv };
    }
    out.gbt = best.model; out.gbtCfg = best.cfg;
    rawOf.gbt = { val: best.val };
    out.valAucs.gbt = best.auc;
  }
  if (kind === "rf") {
    out.rf = trainRF13(Xf, yf, { extraWeights: ew, seed });
    rawOf.rf = { val: predictRF13(out.rf, Xv) };
  }
  const rawVal = (key) => rawOf[key].val;
  if (kind === "ens") {
    out.cdfLogi = rankCdfFit(rawVal("logi"));
    out.cdfGbt = rankCdfFit(rawVal("gbt"));
    const ensVal = Xv.map((_, i) => (rankCdfApply(out.cdfLogi, [rawVal("logi")[i]])[0] + rankCdfApply(out.cdfGbt, [rawVal("gbt")[i]])[0]) / 2);
    out.platt = plattFit(ensVal, yv);
    out.valAucs.ensRaw = yv.length >= 10 ? aucScore(ensVal, yv) : null;
  } else {
    const key = kind === "logi" ? "logi" : kind === "gbt" ? "gbt" : "rf";
    out.platt = plattFit(rawVal(key), yv);
  }
  if (rawOf.logi) out.valAucs.logi = yv.length >= 10 ? aucScore(rawOf.logi.val, yv) : null;
  if (rawOf.rf) out.valAucs.rf = yv.length >= 10 ? aucScore(rawOf.rf.val, yv) : null;
  out.predict = (X) => {
    if (kind === "ens") {
      const pl = predictLogistic13(out.logi, X), pg = predictGBT13(out.gbt, X);
      const rl = rankCdfApply(out.cdfLogi, pl), rg = rankCdfApply(out.cdfGbt, pg);
      return plattApply(out.platt, X.map((_, i) => (rl[i] + rg[i]) / 2));
    }
    const raw = kind === "logi" ? predictLogistic13(out.logi, X) : kind === "gbt" ? predictGBT13(out.gbt, X) : predictRF13(out.rf, X);
    return plattApply(out.platt, raw);
  };
  out.valCalibrated = out.predict(Xv);
  out.valAucCalibrated = yv.length >= 10 ? aucScore(out.valCalibrated, yv) : null;
  return out;
}

// ---------- v13 tau rule (predeclared) ----------
// Primary: maximise validation money-win rate subject to val trades>=8
// AND PF>1.2 (busy-rule portfolio on validation htfStack rows).
// Fallback chain: (1) PF>1 & >=8 max win; (2) quantile tau at 60%
// coverage of validation scores. Tie-break: higher expR, then lower tau.
export function tuneTauV13(rows, { minTrades = 8 } = {}) {
  const taus = [];
  for (let v = 0.05; v <= 0.951; v += 0.025) taus.push(Number(v.toFixed(3)));
  const evalTau = (tau) => statsV8(portfolioRows(rows, (r) => r.p !== null && r.p >= tau));
  const pick = (pfGate) => {
    let best = null;
    for (const tau of taus) {
      const st = evalTau(tau);
      if (st.trades < minTrades) continue;
      if (!(st.pf > pfGate)) continue;
      if (!best || st.moneyRate > best.stats.moneyRate ||
        (st.moneyRate === best.stats.moneyRate && st.expR > best.stats.expR) ||
        (st.moneyRate === best.stats.moneyRate && st.expR === best.stats.expR && tau < best.tau)) {
        best = { tau, stats: st };
      }
    }
    return best;
  };
  let best = pick(1.2);
  if (best) return { ...best, fallback: false, fallbackKind: null };
  best = pick(1.0);
  if (best) return { ...best, fallback: true, fallbackKind: "pf12-gate-dropped" };
  const ps = rows.map((r) => r.p).filter((p) => p !== null).sort((a, b) => b - a);
  const tau = ps.length ? ps[Math.min(ps.length - 1, Math.max(0, Math.floor(0.6 * ps.length) - 1))] : 0.5;
  return { tau, stats: evalTau(tau), fallback: true, fallbackKind: "quantile-60" };
}

// ---------- diagnostics ----------
export function brier(probs, y) {
  if (!probs.length) return null;
  return probs.reduce((s, p, i) => s + (p - y[i]) ** 2, 0) / probs.length;
}

export function calibrationBins(probs, y, nBins = 5) {
  const pairs = probs.map((p, i) => ({ p, y: y[i] })).sort((a, b) => a.p - b.p);
  const out = [];
  const per = Math.max(1, Math.floor(pairs.length / nBins));
  for (let b = 0; b < nBins; b++) {
    const slice = pairs.slice(b * per, b === nBins - 1 ? pairs.length : (b + 1) * per);
    if (!slice.length) continue;
    out.push({
      n: slice.length,
      pMean: slice.reduce((s, r) => s + r.p, 0) / slice.length,
      yRate: slice.reduce((s, r) => s + r.y, 0) / slice.length,
    });
  }
  return out;
}

// Normal CDF (Abramowitz-Stegun 7.1.26 via erf approximation).
function normCdf(z) {
  const t = 1 / (1 + 0.2316419 * Math.abs(z));
  const d = 0.3989422804014327 * Math.exp(-z * z / 2);
  const p = d * t * (0.31938153 + t * (-0.356563782 + t * (1.781477937 + t * (-1.821255978 + t * 1.330274429))));
  return z >= 0 ? 1 - p : p;
}
function normInv(p) {
  // Acklam's approximation
  const a = [-3.969683028665376e1, 2.209460984245205e2, -2.759285984469534e2, 1.383577518672690e2, -3.066479806614716e1, 2.506628277459239e0];
  const b = [-5.447609879822406e1, 1.615858368580409e2, -1.556989798598866e2, 6.680131188771972e1, -1.328068155288572e1];
  const c = [-7.784894002430293e-3, -3.223964580411365e-1, -2.400758277161838e0, -2.549732539343734e0, 4.374664141464968e0, 2.938163982698783e0];
  const dd = [7.784695709041462e-3, 3.224671290700398e-1, 2.445134137142996e0, 3.754408661907416e0];
  const plow = 0.02425, phigh = 1 - plow;
  let q, r;
  if (p < plow) { q = Math.sqrt(-2 * Math.log(p)); return (((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) / ((((dd[0] * q + dd[1]) * q + dd[2]) * q + dd[3]) * q + 1); }
  if (p > phigh) { q = Math.sqrt(-2 * Math.log(1 - p)); return -(((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) / ((((dd[0] * q + dd[1]) * q + dd[2]) * q + dd[3]) * q + 1); }
  q = p - 0.5; r = q * q;
  return (((((a[0] * r + a[1]) * r + a[2]) * r + a[3]) * r + a[4]) * r + a[5]) * q / (((((b[0] * r + b[1]) * r + b[2]) * r + b[3]) * r + b[4]) * r + 1);
}

// Binormal (equal-variance) AUC required so that selecting the top
// `selFrac` of a pool with win base rate `baseRate` yields expected
// precision `targetPrecision`. Scores: negatives N(0,1), positives
// N(d,1); AUC = Phi(d/sqrt(2)). Busy rule ignored (upper-bound style).
export function aucNeededBinormal(baseRate, selFrac, targetPrecision) {
  const precisionAt = (d) => {
    // threshold t s.t. baseRate*(1-Phi(t-d)) + (1-baseRate)*(1-Phi(t)) = selFrac
    let lo = -4, hi = 6;
    for (let i = 0; i < 80; i++) {
      const t = (lo + hi) / 2;
      const sel = baseRate * (1 - normCdf(t - d)) + (1 - baseRate) * (1 - normCdf(t));
      if (sel > selFrac) lo = t; else hi = t;
    }
    const t = (lo + hi) / 2;
    const tp = baseRate * (1 - normCdf(t - d));
    return tp / selFrac;
  };
  let lo = 0, hi = 4;
  for (let i = 0; i < 60; i++) {
    const d = (lo + hi) / 2;
    if (precisionAt(d) < targetPrecision) lo = d; else hi = d;
  }
  const d = (lo + hi) / 2;
  return { d, auc: normCdf(d / Math.SQRT2), precision: precisionAt(d) };
}

// GBT split-usage importance (count of splits per feature, depth-weighted).
export function gbtFeatureUsage(gbtModel, featureNames) {
  const counts = new Array(featureNames.length).fill(0);
  const walk = (node, depth) => {
    if (!node || node.value !== undefined) return;
    counts[node.feature] += 1 / (depth + 1);
    walk(node.left, depth + 1); walk(node.right, depth + 1);
  };
  for (const t of gbtModel.trees) walk(t, 0);
  return featureNames.map((name, i) => ({ name, usage: +counts[i].toFixed(2) })).sort((a, b) => b.usage - a.usage);
}
