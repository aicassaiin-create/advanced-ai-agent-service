// Scalping research engine v7 — MSS+displacement FVG on gold 5m/15m.
//
// Pre-stated geometry (frozen before scoring; see BENCHMARK-V7-SCALP.md):
//  - Events: MSS+displacement FVG (dispK 1.5, size >= 0.1 ATR of the TF),
//    entries edge / q25 (25% depth), expiry 6 / 10 candles, stop beyond the
//    far zone edge + 0.1*ATR(touch), min-risk 0.3*ATR(touch) (lab rule),
//    targets 0.75 / 1 / 1.5 / 2 R, time stops 8 / 12 / 24 candles.
//  - Entry fills at the open of the candle after the depth touch (lab
//    convention, mid prices). SL-first on same-candle double touch.
//  - Costs: netR = grossR - spread/stopDist, spread in {0.20, 0.30, 0.50}
//    USD/oz round trip. Min-stop filter variants: stopDist >= k*spread.
//  - decisionTime = touch-candle close; labelEnd = close of entry+24
//    (max outcome horizon) — folds purge on labelEnd <= testStart.
//  - Meta geometry (labels + tau): 1R target, time stop 12, spread 0.30.
//  - EMA baseline: 5m EMA(9/21) pullback continuation, ATR stop, fixed
//    parameters, same cost model.
//
// All detection is causal. Paper trading only. Not financial advice.

import { atr, ema } from "./indicators.mjs";
import { prepare, nearestRoundAbove, nearestRoundBelow } from "./ict-xau.mjs";
import { detectFVG, wilsonCI } from "./fvg-v5.mjs";
import { nyWallToUtc, firstFriday, cpiApproxDay } from "./news-calendar.mjs";

export { wilsonCI };

export const SCALP_TARGETS = [0.75, 1, 1.5, 2];
export const SCALP_TIME_STOPS = [8, 12, 24];
export const SCALP_SPREADS = [0.2, 0.3, 0.5];
export const SCALP_MAX_TS = 24;
export const META_GEOMETRY = { targetR: 1, timeStop: 12, spread: 0.3 };
export const DISP_K = 1.5;

// ---------- sessions (UTC buckets, entry-candle open) ----------
// asia 00-08, london 08-13, overlap 13-16, ny 16-21, off 21-24.
export function sessionBucket(ts) {
  const h = new Date(ts).getUTCHours();
  if (h < 8) return "asia";
  if (h < 13) return "london";
  if (h < 16) return "overlap";
  if (h < 21) return "ny";
  return "off";
}
export const SESSION_FILTERS = {
  all: () => true,
  london08_11: (ev) => { const h = new Date(ev.entryTime).getUTCHours(); return h >= 8 && h < 11; },
  ny13_16: (ev) => { const h = new Date(ev.entryTime).getUTCHours(); return h >= 13 && h < 16; },
  active08_16: (ev) => { const h = new Date(ev.entryTime).getUTCHours(); return h >= 8 && h < 16; },
  noAsia: (ev) => ev.session !== "asia",
  asiaOnly: (ev) => ev.session === "asia",
};

// ---------- news calendar (FOMC exact 2019-2026) ----------
// FOMC statement days (second meeting day; statement 14:00 NY).
// 2019-2020: federalreserve.gov/monetarypolicy/fomchistorical2019.htm and
// fomchistorical2020.htm (fetched 2026-12-20). 2020 includes the
// unscheduled Mar 3 and Mar 15 meetings (Mar 17-18 was cancelled);
// unscheduled statement times are approximated as 14:00 NY (train-only era).
// 2021-2024: federalreserve.gov/monetarypolicy/fomccalendars.htm (fetched
// 2026-12-20). 2025-2026: same source via engine/news-calendar.mjs.
// NFP: rule-based first Friday 08:30 NY (BLS rule; rare exceptions exist).
// CPI: rule-based approximate (Wed closest to 12th) with +/-1d tolerance.
export const FOMC_DAYS_V7 = {
  2019: [[1, 30], [3, 20], [5, 1], [6, 19], [7, 31], [9, 18], [10, 30], [12, 11]],
  2020: [[1, 29], [3, 3], [3, 15], [4, 29], [6, 10], [7, 29], [9, 16], [11, 5], [12, 16]],
  2021: [[1, 27], [3, 17], [4, 28], [6, 16], [7, 28], [9, 22], [11, 3], [12, 15]],
  2022: [[1, 26], [3, 16], [5, 4], [6, 15], [7, 27], [9, 21], [11, 2], [12, 14]],
  2023: [[2, 1], [3, 22], [5, 3], [6, 14], [7, 26], [9, 20], [11, 1], [12, 13]],
  2024: [[1, 31], [3, 20], [5, 1], [6, 12], [7, 31], [9, 18], [11, 7], [12, 18]],
  2025: [[1, 29], [3, 19], [5, 7], [6, 18], [7, 30], [9, 17], [10, 29], [12, 10]],
  2026: [[1, 28], [3, 18], [4, 29], [6, 17], [7, 29], [9, 16], [10, 28], [12, 9]],
};

export function buildReleaseCalendarV7(fromYear = 2019, toYear = 2026) {
  const out = [];
  for (let y = fromYear; y <= toYear; y++) {
    for (let m = 1; m <= 12; m++) {
      out.push({ kind: "NFP", ts: nyWallToUtc(y, m, firstFriday(y, m), 8, 30), exact: false, toleranceMs: 0 });
      out.push({ kind: "CPI", ts: nyWallToUtc(y, m, cpiApproxDay(y, m), 8, 30), exact: false, toleranceMs: 24 * 3600000 });
    }
    for (const [m, d] of FOMC_DAYS_V7[y] || []) {
      out.push({ kind: "FOMC", ts: nyWallToUtc(y, m, d, 14, 0), exact: true, toleranceMs: 0 });
    }
  }
  return out.sort((a, b) => a.ts - b.ts);
}

// Entry candle [openTime, openTime+candleMs) overlaps [release-w, release+w)?
export function newsExposedV7(entryOpenTime, releases, { candleMs, kinds, windowMs = 15 * 60000 }) {
  const start = entryOpenTime, end = entryOpenTime + candleMs;
  // releases sorted by ts; binary search first with ts + window + tol > start
  let lo = 0, hi = releases.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (releases[mid].ts + windowMs + (releases[mid].toleranceMs || 0) <= start) lo = mid + 1; else hi = mid;
  }
  for (let i = lo; i < releases.length; i++) {
    const r = releases[i];
    if (r.ts - windowMs - (r.toleranceMs || 0) >= end) break;
    if (kinds.includes(r.kind)) return true;
  }
  return false;
}

// ---------- ATR percentile (trailing window, causal, BIT-based) ----------
export function atrPercentileSeries(atrArr, window = 500) {
  const n = atrArr.length;
  const vals = [...new Set(atrArr.filter((v) => v != null && v > 0))].sort((a, b) => a - b);
  const rankOf = new Map(vals.map((v, i) => [v, i + 1])); // BIT is 1-based
  const bit = new Int32Array(vals.length + 2);
  const add = (i, d) => { for (; i < bit.length; i += i & -i) bit[i] += d; };
  const sum = (i) => { let s = 0; for (; i > 0; i -= i & -i) s += bit[i]; return s; };
  const out = new Array(n).fill(0.5);
  let count = 0;
  for (let i = 0; i < n; i++) {
    const v = atrArr[i];
    if (v != null && v > 0) { add(rankOf.get(v), 1); count++; }
    if (i - window >= 0) {
      const old = atrArr[i - window];
      if (old != null && old > 0) { add(rankOf.get(old), -1); count--; }
    }
    if (v != null && v > 0 && count > 0) out[i] = sum(rankOf.get(v)) / count; // P(window <= v)
  }
  return out;
}

// ---------- scalping context (efficient FVG context) ----------
export function buildScalpContext(candles, { tfMs, dispK = DISP_K } = {}) {
  const ctx = prepare(candles, { dispK, fvgMinAtr: 0, fractalN: 2 });
  const atrArr = ctx.atrArr;
  const atrPct = atrPercentileSeries(atrArr, 500);
  const maxGapMs = 2 * tfMs;

  const bosByIdx = new Map();
  for (const b of ctx.bosEvents) bosByIdx.set(b.idx, b);

  // Order blocks from displacement BOS events (sorted by idx).
  const obs = [];
  for (const bos of ctx.bosEvents) {
    if (!bos.displacement) continue;
    const ob = ctx.orderBlock(bos);
    if (ob) obs.push({ idx: bos.idx, side: bos.side === "long" ? 1 : -1, lo: ob.lo, hi: ob.hi });
  }
  // Sweeps sorted by idx (prepare pushes in candle order).
  const sweeps = ctx.sweeps;
  const sweepIdxArr = sweeps.map((s) => s.idx);
  function sweepRange(from, to) {
    let lo = 0, hi = sweepIdxArr.length;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (sweepIdxArr[mid] < from) lo = mid + 1; else hi = mid; }
    const out = [];
    for (let i = lo; i < sweeps.length && sweeps[i].idx <= to; i++) out.push(sweeps[i]);
    return out;
  }

  const fvgs = [];
  for (let i = 2; i < candles.length; i++) {
    const f = detectFVG(candles, i, atrArr, 0, maxGapMs);
    if (!f) continue;
    const a = atrArr[i] || candles[i].close * 0.002;
    const mid = candles[i - 1];
    const midBody = (mid.close - mid.open) * f.side;
    const dispMult = midBody / a;
    const displacement = midBody >= dispK * a;
    const bosHere = bosByIdx.get(i) || bosByIdx.get(i - 1);
    const bosLinked = !!bosHere && (bosHere.side === "long" ? 1 : -1) === f.side;
    const mssLinked = bosLinked && !!bosHere.mss;
    // OB overlap: displacement-BOS order blocks within prior 30 candles.
    let obOverlap = false;
    for (let k = obs.length - 1; k >= 0 && obs[k].idx >= i - 30; k--) {
      const o = obs[k];
      if (o.side === f.side && o.idx <= i && o.lo <= f.hi && f.lo <= o.hi) { obOverlap = true; break; }
    }
    // BPR: opposite FVG overlap within prior 24 candles.
    let bpr = false;
    for (let k = fvgs.length - 1; k >= 0 && fvgs[k].idx >= i - 24; k--) {
      const o = fvgs[k];
      if (o.side !== f.side && o.lo <= f.hi && f.lo <= o.hi) { bpr = true; break; }
    }
    // Sweep before formation in [i-14, i-2], same side, excluding the
    // displacement candle's own sweep (mirrors buildFvgContext).
    let sweepBefore = false, sweepSession = false;
    for (const s of sweepRange(i - 14, i - 2)) {
      if ((s.side === "long" ? 1 : -1) !== f.side) continue;
      const sa = atrArr[s.idx] || a;
      const sBody = (candles[s.idx].close - candles[s.idx].open) * f.side;
      if (sBody >= dispK * sa) continue;
      sweepBefore = true;
      if (!s.pool.round) sweepSession = true;
    }
    fvgs.push({
      ...f, displacement, dispMult, bosLinked, mssLinked, obOverlap, bpr,
      sweepBefore, sweepSession, atr: a, atrPct: atrPct[i],
      sizeBand: f.sizeAtr < 0.25 ? "<0.25" : f.sizeAtr < 0.5 ? "0.25-0.5" : f.sizeAtr <= 1 ? "0.5-1" : ">1",
    });
  }
  return { ctx, atrArr, atrPct, fvgs, obs };
}

// ---------- HTF bias from companion 1h series ----------
// emaSlope: sign of EMA50 slope over 3 completed 1h candles.
// mssDir: side of last 1h BOS (trend state), known at its candle close.
// Both mapped causally to TF candles by close time.
export function htfBiasFrom1h(candlesTf, candles1h, tfMs) {
  const H = 3600000;
  const closes = candles1h.map((c) => c.close);
  const e = ema(closes, 50);
  const slopeAt = candles1h.map((c, k) => {
    if (k < 3 || e[k] == null || e[k - 3] == null) return 0;
    return Math.sign(e[k] - e[k - 3]);
  });
  const ctx1h = prepare(candles1h, { dispK: DISP_K, fvgMinAtr: 0.1, fractalN: 2 });
  const bos = ctx1h.bosEvents.map((b) => ({ t: candles1h[b.idx].openTime + H, side: b.side === "long" ? 1 : -1, mss: !!b.mss }));
  const closeTimes = candles1h.map((c) => c.openTime + H);
  const emaSlope = new Array(candlesTf.length).fill(0);
  const mssDir = new Array(candlesTf.length).fill(0);
  let p1 = -1, pB = -1;
  for (let i = 0; i < candlesTf.length; i++) {
    const ct = candlesTf[i].openTime + tfMs;
    while (p1 + 1 < closeTimes.length && closeTimes[p1 + 1] <= ct) p1++;
    if (p1 >= 0) emaSlope[i] = slopeAt[p1];
    while (pB + 1 < bos.length && bos[pB + 1].t <= ct) pB++;
    if (pB >= 0) mssDir[i] = bos[pB].side;
  }
  return { emaSlope, mssDir };
}

// ---------- barrier outcomes (nested targets, one scan) ----------
export function scalpBarrierScan(candles, { entryIdx, side, stopPrice, entryPrice, maxTs = SCALP_MAX_TS }) {
  const stopDist = Math.abs(entryPrice - stopPrice);
  const targets = SCALP_TARGETS.map((k) => entryPrice + side * k * stopDist);
  let stopIdx = null;
  const targetIdx = SCALP_TARGETS.map(() => null);
  const closes = [];
  const end = Math.min(candles.length - 1, entryIdx + maxTs);
  for (let j = entryIdx; j <= end; j++) {
    const c = candles[j];
    closes.push(c.close);
    if (stopIdx === null && (side === 1 ? c.low <= stopPrice : c.high >= stopPrice)) stopIdx = j;
    for (let k = 0; k < targets.length; k++) {
      if (targetIdx[k] === null && (side === 1 ? c.high >= targets[k] : c.low <= targets[k])) targetIdx[k] = j;
    }
  }
  return { stopDist, stopIdx, targetIdx, closes, entryIdx, side, entryPrice };
}

export function outcomeFromScan(scan, targetR, timeStop) {
  const k = SCALP_TARGETS.indexOf(targetR);
  if (k < 0) throw new Error(`unknown targetR ${targetR}`);
  const end = scan.entryIdx + timeStop;
  const tIdx = scan.targetIdx[k];
  if (scan.stopIdx !== null && scan.stopIdx <= end && (tIdx === null || scan.stopIdx <= tIdx)) {
    return { reason: "stop", exitIdx: scan.stopIdx, grossR: -1, hold: scan.stopIdx - scan.entryIdx + 1 };
  }
  if (tIdx !== null && tIdx <= end) {
    return { reason: "target", exitIdx: tIdx, grossR: targetR, hold: tIdx - scan.entryIdx + 1 };
  }
  const close = scan.closes[timeStop];
  return { reason: "time", exitIdx: end, grossR: scan.side * (close - scan.entryPrice) / scan.stopDist, hold: timeStop + 1 };
}

export function outcomeAt(ev, targetR, timeStop, spread) {
  const o = ev.outcomes[`${targetR}|${timeStop}`];
  const rNet = o.grossR - spread / ev.stopDist;
  return { ...o, rNet, win: rNet > 0, targetHit: o.reason === "target", holdMin: o.hold * ev.tfMin };
}

function buildOutcomes(scan) {
  const outcomes = {};
  for (const t of SCALP_TARGETS) for (const ts of SCALP_TIME_STOPS) outcomes[`${t}|${ts}`] = outcomeFromScan(scan, t, ts);
  return outcomes;
}

// ---------- features ----------
export const FEATURE_NAMES_V7 = [
  "sideLong", "sizeAtr", "sb_lt025", "sb_025_05", "sb_05_1", "sb_gt1",
  "dispMult", "db_15_2", "db_2_3", "db_ge3",
  "atrPct", "ap_lt25", "ap_25_50", "ap_50_75", "ap_ge75",
  "stopDistAtr", "logStopDist", "touchLag", "ceReached", "ceDepthFrac",
  "obOverlap", "bpr", "sweepBefore", "sweepSession",
  "htfEmaAligned", "htfMssAligned", "htfEmaSlopeSide",
  "sess_asia", "sess_london", "sess_overlap", "sess_ny", "sess_off",
  "hourSin", "hourCos", "dowSin", "dowCos", "newsNF",
  "rangeAtrTouch", "bodyAtrTouch", "volRatio", "ret3Atr", "roomRoundAtr",
  "tf5m", "instXAU", "instGC", "instPAXG", "entryQ25", "expiry6", "logPrice",
];

function median(arr) {
  if (!arr.length) return 0;
  const s = [...arr].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)];
}

function assembleX(ev) {
  const d = new Date(ev.entryTime);
  const hour = d.getUTCHours() + d.getUTCMinutes() / 60;
  const dow = d.getUTCDay();
  const x = {
    sideLong: ev.side === 1 ? 1 : 0,
    sizeAtr: ev.fvg.sizeAtr,
    sb_lt025: ev.fvg.sizeBand === "<0.25" ? 1 : 0,
    sb_025_05: ev.fvg.sizeBand === "0.25-0.5" ? 1 : 0,
    sb_05_1: ev.fvg.sizeBand === "0.5-1" ? 1 : 0,
    sb_gt1: ev.fvg.sizeBand === ">1" ? 1 : 0,
    dispMult: ev.fvg.dispMult,
    db_15_2: ev.fvg.dispMult < 2 ? 1 : 0,
    db_2_3: ev.fvg.dispMult >= 2 && ev.fvg.dispMult < 3 ? 1 : 0,
    db_ge3: ev.fvg.dispMult >= 3 ? 1 : 0,
    atrPct: ev.atrPctTouch,
    ap_lt25: ev.atrPctTouch < 0.25 ? 1 : 0,
    ap_25_50: ev.atrPctTouch >= 0.25 && ev.atrPctTouch < 0.5 ? 1 : 0,
    ap_50_75: ev.atrPctTouch >= 0.5 && ev.atrPctTouch < 0.75 ? 1 : 0,
    ap_ge75: ev.atrPctTouch >= 0.75 ? 1 : 0,
    stopDistAtr: ev.stopDist / ev.atrTouch,
    logStopDist: Math.log(ev.stopDist),
    touchLag: ev.touchIdx - ev.fvg.idx,
    ceReached: ev.ceReached ? 1 : 0,
    ceDepthFrac: ev.ceDepthFrac,
    obOverlap: ev.fvg.obOverlap ? 1 : 0,
    bpr: ev.fvg.bpr ? 1 : 0,
    sweepBefore: ev.fvg.sweepBefore ? 1 : 0,
    sweepSession: ev.fvg.sweepSession ? 1 : 0,
    htfEmaAligned: ev.htfEmaSlope === ev.side ? 1 : 0,
    htfMssAligned: ev.htfMssDir === ev.side ? 1 : 0,
    htfEmaSlopeSide: ev.htfEmaSlope * ev.side,
    sess_asia: ev.session === "asia" ? 1 : 0,
    sess_london: ev.session === "london" ? 1 : 0,
    sess_overlap: ev.session === "overlap" ? 1 : 0,
    sess_ny: ev.session === "ny" ? 1 : 0,
    sess_off: ev.session === "off" ? 1 : 0,
    hourSin: Math.sin((2 * Math.PI * hour) / 24),
    hourCos: Math.cos((2 * Math.PI * hour) / 24),
    dowSin: Math.sin((2 * Math.PI * dow) / 7),
    dowCos: Math.cos((2 * Math.PI * dow) / 7),
    newsNF: ev.newsNF ? 1 : 0,
    rangeAtrTouch: ev.rangeAtrTouch,
    bodyAtrTouch: ev.bodyAtrTouch,
    volRatio: ev.volRatio,
    ret3Atr: ev.ret3Atr,
    roomRoundAtr: ev.roomRoundAtr,
    tf5m: ev.tfMin === 5 ? 1 : 0,
    instXAU: ev.instrument === "XAU" ? 1 : 0,
    instGC: ev.instrument === "GC" ? 1 : 0,
    instPAXG: ev.instrument === "PAXG" ? 1 : 0,
    entryQ25: ev.entryDepth === "q25" ? 1 : 0,
    expiry6: ev.expiry === 6 ? 1 : 0,
    logPrice: Math.log(ev.entryPrice),
  };
  return FEATURE_NAMES_V7.map((n) => x[n]);
}

// ---------- FVG scalping events ----------
export function entryLevel(fvg, depth) {
  const size = fvg.hi - fvg.lo;
  if (depth === "edge") return fvg.side === 1 ? fvg.hi : fvg.lo;
  if (depth === "q25") return fvg.side === 1 ? fvg.hi - 0.25 * size : fvg.lo + 0.25 * size;
  throw new Error(`unknown depth ${depth}`);
}

export function buildScalpEvents(candles, sctx, htf, { tfMs, instrument, tfLabel, releases, minSizeAtr = 0.1 } = {}) {
  const tfMin = tfMs / 60000;
  const { atrArr, atrPct, fvgs } = sctx;
  const n = candles.length;
  const events = [];
  const counts = { fvgs: fvgs.length, mssDisp: 0, noTouch: 0, censored: 0, invalid: 0, events: 0 };
  for (const f of fvgs) {
    if (!f.mssLinked || !f.displacement || f.sizeAtr < minSizeAtr) continue;
    counts.mssDisp++;
    for (const depth of ["edge", "q25"]) {
      const level = entryLevel(f, depth);
      for (const expiry of [6, 10]) {
        let touch = null;
        const end = Math.min(n - 1, f.idx + expiry);
        for (let j = f.idx + 1; j <= end; j++) {
          const c = candles[j];
          if (f.side === 1 ? c.low <= level : c.high >= level) { touch = j; break; }
        }
        if (touch === null) { counts.noTouch++; continue; }
        const entryIdx = touch + 1;
        if (entryIdx + SCALP_MAX_TS >= n) { counts.censored++; continue; }
        const aT = atrArr[touch] || f.atr;
        const stopPrice = f.side === 1 ? f.lo - 0.1 * aT : f.hi + 0.1 * aT;
        const entryPrice = candles[entryIdx].open;
        const stopDist = Math.abs(entryPrice - stopPrice);
        if (!(stopDist > 0) || stopDist < 0.3 * aT || (f.side === 1 ? entryPrice <= stopPrice : entryPrice >= stopPrice)) {
          counts.invalid++; continue;
        }
        const scan = scalpBarrierScan(candles, { entryIdx, side: f.side, stopPrice, entryPrice });
        const outcomes = buildOutcomes(scan);
        const tc = candles[touch];
        const size = f.hi - f.lo;
        const ceDepthFrac = f.side === 1 ? (f.hi - tc.low) / size : (tc.high - f.lo) / size;
        const volWindow = [];
        for (let k = Math.max(0, touch - 50); k < touch; k++) volWindow.push(candles[k].volume);
        const medVol = median(volWindow);
        const ev = {
          id: `${instrument}-${tfLabel}-${f.idx}-${f.side}-${depth}-${expiry}`,
          instrument, tfLabel, tfMin, tfMs,
          side: f.side, entryDepth: depth, expiry,
          signalIdx: f.idx, touchIdx: touch, entryIdx,
          entryTime: candles[entryIdx].openTime,
          decisionTime: candles[touch].openTime + tfMs,
          labelEndTime: candles[entryIdx + SCALP_MAX_TS].openTime + tfMs,
          entryPrice, stopPrice, stopDist, atrTouch: aT, atrPctTouch: atrPct[touch],
          session: sessionBucket(candles[entryIdx].openTime),
          htfEmaSlope: htf.emaSlope[touch], htfMssDir: htf.mssDir[touch],
          newsNF: newsExposedV7(candles[entryIdx].openTime, releases, { candleMs: tfMs, kinds: ["NFP", "FOMC"] }),
          newsAll: newsExposedV7(candles[entryIdx].openTime, releases, { candleMs: tfMs, kinds: ["NFP", "FOMC", "CPI"] }),
          ceReached: f.side === 1 ? tc.low <= f.ce : tc.high >= f.ce,
          ceDepthFrac: Math.min(Math.max(ceDepthFrac, 0), 1.5),
          rangeAtrTouch: (tc.high - tc.low) / aT,
          bodyAtrTouch: ((tc.close - tc.open) * f.side) / aT,
          volRatio: medVol > 0 ? tc.volume / medVol : 1,
          ret3Atr: touch >= 3 ? ((tc.close - candles[touch - 3].close) * f.side) / aT : 0,
          roomRoundAtr: (f.side === 1 ? nearestRoundAbove(entryPrice, 10) - entryPrice : entryPrice - nearestRoundBelow(entryPrice, 10)) / aT,
          fvg: f, outcomes,
          exitIdx: outcomes[`${META_GEOMETRY.targetR}|${META_GEOMETRY.timeStop}`].exitIdx,
        };
        const mo = outcomeAt(ev, META_GEOMETRY.targetR, META_GEOMETRY.timeStop, META_GEOMETRY.spread);
        ev.outcome = { label: mo.reason === "target" ? 1 : 0, rNet: mo.rNet };
        ev.x = assembleX(ev);
        events.push(ev);
        counts.events++;
      }
    }
  }
  return { events, counts };
}

// ---------- EMA(9/21) pullback baseline (5m, fixed params) ----------
// Long: EMA9>EMA21 at i-1 and i; low[i] <= EMA9[i] (pullback touch);
// close[i] > EMA9[i] and close[i] > close[i-1] (bounce); EMA9[i] > EMA9[i-3].
// Short mirrored. Entry next open; stop = entry -/+ 1.0*ATR14[i].
export function buildEmaBaselineEvents(candles, { tfMs, instrument, tfLabel, releases } = {}) {
  const tfMin = tfMs / 60000;
  const n = candles.length;
  const closes = candles.map((c) => c.close);
  const e9 = ema(closes, 9), e21 = ema(closes, 21);
  const atrArr = atr(candles, 14);
  const events = [];
  const counts = { signals: 0, censored: 0, invalid: 0, events: 0 };
  for (let i = 25; i < n; i++) {
    if (e9[i] == null || e21[i] == null || e9[i - 1] == null || e21[i - 1] == null || e9[i - 3] == null) continue;
    const a = atrArr[i];
    if (!a) continue;
    const c = candles[i];
    let side = 0;
    if (e9[i - 1] > e21[i - 1] && e9[i] > e21[i] && c.low <= e9[i] && c.close > e9[i] && c.close > candles[i - 1].close && e9[i] > e9[i - 3]) side = 1;
    else if (e9[i - 1] < e21[i - 1] && e9[i] < e21[i] && c.high >= e9[i] && c.close < e9[i] && c.close < candles[i - 1].close && e9[i] < e9[i - 3]) side = -1;
    if (!side) continue;
    counts.signals++;
    const entryIdx = i + 1;
    if (entryIdx + SCALP_MAX_TS >= n) { counts.censored++; continue; }
    const entryPrice = candles[entryIdx].open;
    const stopPrice = entryPrice - side * a;
    const stopDist = Math.abs(entryPrice - stopPrice);
    if (!(stopDist > 0)) { counts.invalid++; continue; }
    const scan = scalpBarrierScan(candles, { entryIdx, side, stopPrice, entryPrice });
    const ev = {
      id: `${instrument}-${tfLabel}-EMA-${i}-${side}`,
      instrument, tfLabel, tfMin, tfMs, side, entryDepth: "ema", expiry: 0,
      signalIdx: i, touchIdx: i, entryIdx,
      entryTime: candles[entryIdx].openTime,
      decisionTime: candles[i].openTime + tfMs,
      labelEndTime: candles[entryIdx + SCALP_MAX_TS].openTime + tfMs,
      entryPrice, stopPrice, stopDist, atrTouch: a,
      session: sessionBucket(candles[entryIdx].openTime),
      newsNF: newsExposedV7(candles[entryIdx].openTime, releases, { candleMs: tfMs, kinds: ["NFP", "FOMC"] }),
      newsAll: newsExposedV7(candles[entryIdx].openTime, releases, { candleMs: tfMs, kinds: ["NFP", "FOMC", "CPI"] }),
      outcomes: buildOutcomes(scan),
      exitIdx: 0,
    };
    ev.exitIdx = ev.outcomes[`${META_GEOMETRY.targetR}|${META_GEOMETRY.timeStop}`].exitIdx;
    events.push(ev);
    counts.events++;
  }
  return { events, counts };
}

// ---------- portfolio ----------
export function scalpPortfolio(events, takeFn, { targetR = 1, timeStop = 12, spread = 0.3, minStopMult = 0, riskFrac = 0.01, timeBusy = false, testDays = null } = {}) {
  const sorted = [...events].sort((a, b) => a.entryTime - b.entryTime || a.entryIdx - b.entryIdx);
  const trades = [];
  let busyUntilIdx = -Infinity, busyUntilTime = -Infinity;
  for (const ev of sorted) {
    if (minStopMult > 0 && ev.stopDist < minStopMult * spread) continue;
    if (timeBusy ? ev.entryTime <= busyUntilTime : ev.entryIdx <= busyUntilIdx) continue;
    if (!takeFn(ev)) continue;
    const o = outcomeAt(ev, targetR, timeStop, spread);
    trades.push({ ev, ...o });
    busyUntilIdx = o.exitIdx;
    busyUntilTime = ev.entryTime + (o.exitIdx - ev.entryIdx + 1) * ev.tfMs;
  }
  return { trades, metrics: scalpMetrics(trades, { riskFrac, testDays }) };
}

export function scalpMetrics(trades, { riskFrac = 0.01, testDays = null } = {}) {
  const n = trades.length;
  const wins = trades.filter((t) => t.win).length;
  const targetHits = trades.filter((t) => t.targetHit).length;
  const grossWin = trades.filter((t) => t.rNet > 0).reduce((s, t) => s + t.rNet, 0);
  const grossLoss = -trades.filter((t) => t.rNet < 0).reduce((s, t) => s + t.rNet, 0);
  let eq = 1, peak = 1, maxDD = 0;
  for (const t of trades) {
    eq = Math.max(eq * (1 + riskFrac * t.rNet), 1e-9);
    if (eq > peak) peak = eq;
    if (peak > 0) maxDD = Math.max(maxDD, (peak - eq) / peak);
  }
  const [lo, hi] = wilsonCI(wins, n);
  const [tlo, thi] = wilsonCI(targetHits, n);
  return {
    trades: n, wins, targetHits,
    winRate: n ? wins / n : 0, ci: [lo, hi],
    targetRate: n ? targetHits / n : 0, targetCi: [tlo, thi],
    pf: grossLoss > 0 ? grossWin / grossLoss : (grossWin > 0 ? Infinity : 0),
    expR: n ? trades.reduce((s, t) => s + t.rNet, 0) / n : 0,
    totalR: trades.reduce((s, t) => s + t.rNet, 0),
    avgWin: wins ? grossWin / wins : 0,
    avgLoss: n - wins ? -grossLoss / (n - wins) : 0,
    maxDD: maxDD * 100, retPct: (eq - 1) * 100,
    avgHoldMin: n ? trades.reduce((s, t) => s + t.holdMin, 0) / n : 0,
    tradesPerDay: testDays ? n / testDays : null,
  };
}

// Spread at which PF crosses 1 (bisection on [0, 5]); null if PF<1 at 0.
export function breakEvenSpread(trades) {
  const pfAt = (s) => {
    let gw = 0, gl = 0;
    for (const t of trades) {
      const r = t.grossR - s / t.ev.stopDist;
      if (r > 0) gw += r; else gl -= r;
    }
    return gl > 0 ? gw / gl : Infinity;
  };
  if (pfAt(0) <= 1) return null;
  if (pfAt(5) > 1) return ">5";
  let lo = 0, hi = 5;
  for (let i = 0; i < 40; i++) {
    const mid = (lo + hi) / 2;
    if (pfAt(mid) > 1) lo = mid; else hi = mid;
  }
  return +(((lo + hi) / 2)).toFixed(3);
}
