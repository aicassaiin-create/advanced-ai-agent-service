// v9 DEDICATED 15-MINUTE SCALPING engine — five event families on spot
// XAUUSD 15m (Dukascopy 2019-2026), spread-cost accounting throughout.
//
// Pre-stated geometry (frozen before scoring; see BENCHMARK-V9-SCALP15.md):
//  Families (all causal; decision at decision-candle close, entry fills
//  next candle open at mid, SL-first on same-candle double touch):
//   F1 MSS+displacement FVG: depths edge/q25/CE x expiry 6/10 candles,
//      stop beyond far zone edge + 0.1*ATR(touch), min-risk 0.3*ATR.
//   F2 ICT 2022 on 15m: liquidity sweep (session/PDH-PDL/round/equal
//      pools, genuine grabs only) -> displacement MSS -> FVG at i+1,
//      premium/discount gate, stop beyond sweep extreme + 0.1*ATR,
//      depths edge/q25/CE, expiry 12.
//   F3 Silver Bullet: F1 candidates whose ENTRY candle opens inside
//      10:00-11:00 ET or 14:00-15:00 ET (DST-aware, America/New_York).
//   F4 Sweep+MSS immediate: genuine sweep within 16 candles before a
//      displacement MSS; market entry next open; stop beyond the sweep
//      extreme + 0.1*ATR. No FVG requirement (frequency family).
//   F5 Opening-range breakout-retest: London range 08:00-08:30 UTC and
//      NY range 13:30-14:00 UTC (2 candles each); first close outside
//      the range breaks; first boundary touch within 8 candles decides
//      (close holds outside -> entry next open, stop beyond the retest
//      extreme + 0.1*ATR; close back inside -> setup dead).
//  Exits: pure targets 0.5/0.75/1/1.5/2R x time stops 4/6/8/12/16
//  candles (1-4h); partials 50%@0.75R->BE->1.5R and 50%@1R->BE->2R
//  (BE effective the candle after the partial fill; BE checked before
//  the final target on the same candle — conservative).
//  Costs: netR = grossR - spread/stopDist; spread 0.30 primary
//  (0.20/0.50 sensitivity). labelEnd = entry+16 close (max horizon).
//  Win definitions: money win = net R > 0; target-hit = final target
//  barrier reached (pure: the kR target; partial: the runner target).
//
// Paper trading only. Not financial advice.

import { atr, ema } from "./indicators.mjs";
import { prepare, nyLocal, nearestRoundAbove, nearestRoundBelow } from "./ict-xau.mjs";
import { wilsonCI } from "./fvg-v5.mjs";
import { buildScalpContext, buildReleaseCalendarV7, newsExposedV7, atrPercentileSeries, htfBiasFrom1h } from "./scalp-v7.mjs";
import { aggregateCandles } from "./aggregate.mjs";

export { wilsonCI };

export const TF15_MS = 900000;
export const TARGETS_V9 = [0.5, 0.75, 1, 1.5, 2];
export const TIME_STOPS_V9 = [4, 6, 8, 12, 16];
export const MAX_TS_V9 = 16;
export const SPREADS_V9 = [0.2, 0.3, 0.5];
export const PARTIALS_V9 = [
  { id: "P075", triggerR: 0.75, finalR: 1.5 },
  { id: "P1", triggerR: 1, finalR: 2 },
];
export const EXIT_KEYS_V9 = [
  ...TARGETS_V9.flatMap((t) => TIME_STOPS_V9.map((ts) => `${t}R|${ts}`)),
  ...PARTIALS_V9.flatMap((p) => TIME_STOPS_V9.map((ts) => `${p.id}|${ts}`)),
];

// ---------- sessions (task buckets, entry-candle open, UTC) ----------
export function sessionV9(ts) {
  const h = new Date(ts).getUTCHours();
  if (h < 7) return "asia";
  if (h < 12) return "london";
  if (h < 16) return "nyam";
  if (h < 21) return "nypm";
  return "off";
}

// Silver Bullet windows in ET (DST-aware): 10:00-11:00 and 14:00-15:00.
export function silverBulletWindow(ts) {
  const ny = nyLocal(ts);
  const mins = ny.hour * 60 + ny.minute;
  if (mins >= 600 && mins < 660) return "AM";
  if (mins >= 840 && mins < 900) return "PM";
  return null;
}

// ---------- HTF helpers ----------
function emaSlopeMapped(candles, bucketMs, tfMs = TF15_MS) {
  // EMA50 slope sign of last completed bucket, mapped to each candle by close time.
  const factor = Math.round(bucketMs / tfMs);
  const agg = factor > 1 ? aggregateCandles(candles, factor, tfMs) : candles;
  const closes = agg.map((c) => c.close);
  const e = ema(closes, 50);
  const slope = agg.map((c, k) => (k < 3 || e[k] == null || e[k - 3] == null ? 0 : Math.sign(e[k] - e[k - 3])));
  const out = new Array(candles.length).fill(0);
  let p = -1;
  for (let i = 0; i < candles.length; i++) {
    const ct = candles[i].openTime + tfMs;
    while (p + 1 < agg.length && agg[p + 1].openTime + bucketMs <= ct) p++;
    out[i] = p >= 0 ? slope[p] : 0;
  }
  return { slope: out, agg };
}

function bosTrendMapped(candles, bucketMs, tfMs = TF15_MS) {
  const factor = Math.round(bucketMs / tfMs);
  const agg = factor > 1 ? aggregateCandles(candles, factor, tfMs) : candles;
  const ctx = prepare(agg, { dispK: 1.5, fvgMinAtr: 0.1, fractalN: 2 });
  const bos = ctx.bosEvents.map((b) => ({ t: agg[b.idx].openTime + bucketMs, side: b.side === "long" ? 1 : -1 }));
  const out = new Array(candles.length).fill(0);
  let p = -1;
  for (let i = 0; i < candles.length; i++) {
    const ct = candles[i].openTime + tfMs;
    while (p + 1 < bos.length && bos[p + 1].t <= ct) p++;
    out[i] = p >= 0 ? bos[p].side : 0;
  }
  return out;
}

function dailySlope15(candles, tfMs = TF15_MS) {
  const dayMs = 86400000;
  const days = [];
  let cur = null;
  for (const c of candles) {
    const d0 = Math.floor(c.openTime / dayMs) * dayMs;
    if (!cur || cur.dayStart !== d0) { cur = { dayStart: d0, close: c.close, count: 0 }; days.push(cur); }
    cur.close = c.close; cur.count++;
  }
  const usable = days.filter((d) => d.count >= (dayMs / tfMs) * 0.5);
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

// ---------- context ----------
export function buildContext15(candles, candles1h, tfMs = TF15_MS) {
  const sctx = buildScalpContext(candles, { tfMs });
  const h1 = tfMs < 3600000
    ? htfBiasFrom1h(candles, candles1h, tfMs)
    : { emaSlope: emaSlopeMapped(candles, 3600000, tfMs).slope, mssDir: bosTrendMapped(candles, 3600000, tfMs) };
  const h4Ema = emaSlopeMapped(candles, 4 * 3600000, tfMs).slope;
  const h4Bos = bosTrendMapped(candles, 4 * 3600000, tfMs);
  const daily = dailySlope15(candles, tfMs);
  const releases = buildReleaseCalendarV7(2019, 2026);
  // sweep binary-search helper (ctx.sweeps sorted by idx)
  const sweeps = sctx.ctx.sweeps;
  const sweepIdxArr = sweeps.map((s) => s.idx);
  function sweepsIn(from, to, sideStr) {
    let lo = 0, hi = sweepIdxArr.length;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (sweepIdxArr[mid] < from) lo = mid + 1; else hi = mid; }
    const out = [];
    for (let i = lo; i < sweeps.length && sweeps[i].idx <= to; i++) if (sweeps[i].side === sideStr) out.push(sweeps[i]);
    return out;
  }
  return {
    tfMs,
    sctx, ctx: sctx.ctx, atrArr: sctx.atrArr, atrPct: sctx.atrPct,
    h1Ema: h1.emaSlope, h1Bos: h1.mssDir, h4Ema, h4Bos, daily, releases, sweepsIn,
  };
}

// ---------- outcomes ----------
export function scan15(candles, { entryIdx, side, stopPrice, entryPrice }) {
  const stopDist = Math.abs(entryPrice - stopPrice);
  const highs = [], lows = [], closes = [];
  const end = Math.min(candles.length - 1, entryIdx + MAX_TS_V9);
  for (let j = entryIdx; j <= end; j++) {
    highs.push(candles[j].high); lows.push(candles[j].low); closes.push(candles[j].close);
  }
  return { entryIdx, side, entryPrice, stopPrice, stopDist, highs, lows, closes };
}

function pureOutcome(scan, targetR, timeStop) {
  const { entryIdx, side, entryPrice, stopPrice, stopDist, highs, lows, closes } = scan;
  const target = entryPrice + side * targetR * stopDist;
  for (let k = 0; k <= timeStop; k++) {
    const hitStop = side === 1 ? lows[k] <= stopPrice : highs[k] >= stopPrice;
    if (hitStop) return { reason: "stop", exitIdx: entryIdx + k, grossR: -1, hold: k + 1, targetHit: false };
    const hitT = side === 1 ? highs[k] >= target : lows[k] <= target;
    if (hitT) return { reason: "target", exitIdx: entryIdx + k, grossR: targetR, hold: k + 1, targetHit: true };
  }
  const grossR = (side * (closes[timeStop] - entryPrice)) / stopDist;
  return { reason: "time", exitIdx: entryIdx + timeStop, grossR, hold: timeStop + 1, targetHit: false };
}

function partialOutcome(scan, partial, timeStop) {
  const { entryIdx, side, entryPrice, stopPrice, stopDist, highs, lows, closes } = scan;
  const trig = entryPrice + side * partial.triggerR * stopDist;
  const fin = entryPrice + side * partial.finalR * stopDist;
  let taken = false, grossR = 0;
  for (let k = 0; k <= timeStop; k++) {
    if (!taken) {
      const hitStop = side === 1 ? lows[k] <= stopPrice : highs[k] >= stopPrice;
      if (hitStop) return { reason: "stop", exitIdx: entryIdx + k, grossR: -1, hold: k + 1, targetHit: false, partialTaken: false };
      const hitTrig = side === 1 ? highs[k] >= trig : lows[k] <= trig;
      if (hitTrig) {
        taken = true; grossR += 0.5 * partial.triggerR;
        const hitFin = side === 1 ? highs[k] >= fin : lows[k] <= fin;
        if (hitFin) return { reason: "target", exitIdx: entryIdx + k, grossR: grossR + 0.5 * partial.finalR, hold: k + 1, targetHit: true, partialTaken: true };
        continue; // BE stop effective next candle
      }
    } else {
      const hitBe = side === 1 ? lows[k] <= entryPrice : highs[k] >= entryPrice;
      if (hitBe) return { reason: "be-stop", exitIdx: entryIdx + k, grossR, hold: k + 1, targetHit: false, partialTaken: true };
      const hitFin = side === 1 ? highs[k] >= fin : lows[k] <= fin;
      if (hitFin) return { reason: "target", exitIdx: entryIdx + k, grossR: grossR + 0.5 * partial.finalR, hold: k + 1, targetHit: true, partialTaken: true };
    }
  }
  const closeR = (side * (closes[timeStop] - entryPrice)) / stopDist;
  grossR = taken ? grossR + 0.5 * closeR : closeR;
  return { reason: "time", exitIdx: entryIdx + timeStop, grossR, hold: timeStop + 1, targetHit: false, partialTaken: taken };
}

export function buildOutcomes15(scan) {
  const out = {};
  for (const t of TARGETS_V9) for (const ts of TIME_STOPS_V9) out[`${t}R|${ts}`] = pureOutcome(scan, t, ts);
  for (const p of PARTIALS_V9) for (const ts of TIME_STOPS_V9) out[`${p.id}|${ts}`] = partialOutcome(scan, p, ts);
  return out;
}

export function outcomeAt15(ev, exitKey, spread = 0.3) {
  const o = ev.outcomes[exitKey];
  if (!o) return null;
  const rNet = o.grossR - spread / ev.stopDist;
  const tfMs = ev.tfMs ?? TF15_MS;
  return { ...o, exitKey, rNet, win: rNet > 0, holdMin: o.hold * (tfMs / 60000), exitTime: ev.entryTime + (o.exitIdx - ev.entryIdx + 1) * tfMs };
}

// ---------- features ----------
export const FEATURE_NAMES_V9 = [
  "sideLong", "famF1", "famICT", "famSweep", "famORB", "entryQ25", "entryCE", "expiry6",
  "sizeAtr", "sb_lt025", "sb_025_05", "sb_05_1", "sb_gt1",
  "dispMult", "db_15_2", "db_2_3", "db_ge3",
  "atrPct", "ap_lt25", "ap_25_50", "ap_50_75", "ap_ge75",
  "stopDistAtr", "logStopDist", "costR30", "touchLag", "ceReached", "ceDepthFrac",
  "obOverlap", "bpr", "sweepBefore", "sweepSession", "poolRound", "sweepDepthAtr",
  "htf1EmaAligned", "htf1BosAligned", "htf4EmaAligned", "htf4BosAligned", "htfAllAligned", "dailyAligned",
  "sess_asia", "sess_london", "sess_nyam", "sess_nypm", "sess_off", "sbAM", "sbPM",
  "hourSin", "hourCos", "dowSin", "dowCos", "newsNF", "newsAll",
  "rangeAtrDec", "bodyAtrDec", "ret4Atr", "volExp", "roomRoundAtr", "rangeWidthAtr", "breakStrengthAtr",
  "tf15", "logPrice",
];

function assembleX9(ev) {
  const d = new Date(ev.entryTime);
  const hour = d.getUTCHours() + d.getUTCMinutes() / 60;
  const dow = d.getUTCDay();
  const f = ev.feat;
  const x = {
    sideLong: ev.side === 1 ? 1 : 0,
    famF1: ev.family === "F1" ? 1 : 0, famICT: ev.family === "ICT2022" ? 1 : 0,
    famSweep: ev.family === "SWEEP" ? 1 : 0, famORB: ev.family === "ORB" ? 1 : 0,
    entryQ25: ev.entryDepth === "q25" ? 1 : 0, entryCE: ev.entryDepth === "ce" ? 1 : 0,
    expiry6: ev.expiry === 6 ? 1 : 0,
    sizeAtr: f.sizeAtr,
    sb_lt025: f.sizeAtr < 0.25 ? 1 : 0, sb_025_05: f.sizeAtr >= 0.25 && f.sizeAtr < 0.5 ? 1 : 0,
    sb_05_1: f.sizeAtr >= 0.5 && f.sizeAtr <= 1 ? 1 : 0, sb_gt1: f.sizeAtr > 1 ? 1 : 0,
    dispMult: f.dispMult, db_15_2: f.dispMult < 2 ? 1 : 0, db_2_3: f.dispMult >= 2 && f.dispMult < 3 ? 1 : 0, db_ge3: f.dispMult >= 3 ? 1 : 0,
    atrPct: f.atrPct, ap_lt25: f.atrPct < 0.25 ? 1 : 0, ap_25_50: f.atrPct >= 0.25 && f.atrPct < 0.5 ? 1 : 0,
    ap_50_75: f.atrPct >= 0.5 && f.atrPct < 0.75 ? 1 : 0, ap_ge75: f.atrPct >= 0.75 ? 1 : 0,
    stopDistAtr: ev.stopDist / f.atrDec, logStopDist: Math.log(ev.stopDist), costR30: 0.3 / ev.stopDist,
    touchLag: f.touchLag, ceReached: f.ceReached ? 1 : 0, ceDepthFrac: f.ceDepthFrac,
    obOverlap: f.obOverlap ? 1 : 0, bpr: f.bpr ? 1 : 0,
    sweepBefore: f.sweepBefore ? 1 : 0, sweepSession: f.sweepSession ? 1 : 0, poolRound: f.poolRound ? 1 : 0,
    sweepDepthAtr: f.sweepDepthAtr,
    htf1EmaAligned: f.htf1EmaAligned, htf1BosAligned: f.htf1BosAligned,
    htf4EmaAligned: f.htf4EmaAligned, htf4BosAligned: f.htf4BosAligned,
    htfAllAligned: f.htfAllAligned, dailyAligned: f.dailyAligned,
    sess_asia: ev.session === "asia" ? 1 : 0, sess_london: ev.session === "london" ? 1 : 0,
    sess_nyam: ev.session === "nyam" ? 1 : 0, sess_nypm: ev.session === "nypm" ? 1 : 0, sess_off: ev.session === "off" ? 1 : 0,
    sbAM: ev.sbWindow === "AM" ? 1 : 0, sbPM: ev.sbWindow === "PM" ? 1 : 0,
    hourSin: Math.sin((2 * Math.PI * hour) / 24), hourCos: Math.cos((2 * Math.PI * hour) / 24),
    dowSin: Math.sin((2 * Math.PI * dow) / 7), dowCos: Math.cos((2 * Math.PI * dow) / 7),
    newsNF: ev.newsNF ? 1 : 0, newsAll: ev.newsAll ? 1 : 0,
    rangeAtrDec: f.rangeAtrDec, bodyAtrDec: f.bodyAtrDec, ret4Atr: f.ret4Atr, volExp: f.volExp,
    roomRoundAtr: f.roomRoundAtr, rangeWidthAtr: f.rangeWidthAtr, breakStrengthAtr: f.breakStrengthAtr,
    tf15: (ev.tfMs ?? TF15_MS) === TF15_MS ? 1 : 0, logPrice: Math.log(ev.entryPrice),
  };
  return FEATURE_NAMES_V9.map((n) => x[n]);
}

// ---------- candidate factory ----------
function makeCandidate(candles, C, spec) {
  const { family, variant, side, signalIdx, decisionIdx, entryIdx, stopPrice, entryDepth = "edge", expiry = 0, extra = {} } = spec;
  const n = candles.length;
  if (entryIdx + MAX_TS_V9 >= n) return { censored: true };
  const atrDec = C.atrArr[decisionIdx] || candles[decisionIdx].close * 0.002;
  const entryPrice = candles[entryIdx].open;
  const stopDist = Math.abs(entryPrice - stopPrice);
  if (!(stopDist > 0) || stopDist < 0.3 * atrDec || (side === 1 ? entryPrice <= stopPrice : entryPrice >= stopPrice)) return { invalid: true };
  const scan = scan15(candles, { entryIdx, side, stopPrice, entryPrice });
  const outcomes = buildOutcomes15(scan);
  const dc = candles[decisionIdx];
  const atrBase = C.atrArr[Math.max(0, decisionIdx - 20)] || atrDec;
  const feat = {
    atrDec, atrPct: C.atrPct[decisionIdx],
    sizeAtr: extra.sizeAtr ?? 0, dispMult: extra.dispMult ?? 0,
    touchLag: extra.touchLag ?? (decisionIdx - signalIdx),
    ceReached: !!extra.ceReached, ceDepthFrac: Math.min(Math.max(extra.ceDepthFrac ?? 0, 0), 1.5),
    obOverlap: !!extra.obOverlap, bpr: !!extra.bpr,
    sweepBefore: !!extra.sweepBefore, sweepSession: !!extra.sweepSession, poolRound: !!extra.poolRound,
    sweepDepthAtr: extra.sweepDepthAtr ?? 0,
    rangeWidthAtr: extra.rangeWidthAtr ?? 0, breakStrengthAtr: extra.breakStrengthAtr ?? 0,
    htf1EmaAligned: C.h1Ema[decisionIdx] === side ? 1 : 0,
    htf1BosAligned: C.h1Bos[decisionIdx] === side ? 1 : 0,
    htf4EmaAligned: C.h4Ema[decisionIdx] === side ? 1 : 0,
    htf4BosAligned: C.h4Bos[decisionIdx] === side ? 1 : 0,
    dailyAligned: C.daily[decisionIdx] === side ? 1 : 0,
    rangeAtrDec: (dc.high - dc.low) / atrDec,
    bodyAtrDec: ((dc.close - dc.open) * side) / atrDec,
    ret4Atr: decisionIdx >= 4 ? ((dc.close - candles[decisionIdx - 4].close) * side) / atrDec : 0,
    volExp: Math.min(atrDec / atrBase, 3),
    roomRoundAtr: (side === 1 ? nearestRoundAbove(entryPrice, 10) - entryPrice : entryPrice - nearestRoundBelow(entryPrice, 10)) / atrDec,
    poolKind: extra.poolKind ?? null, sbForm: !!extra.sbForm, orbKind: extra.orbKind ?? null,
  };
  feat.htfAllAligned = feat.htf1EmaAligned && feat.htf1BosAligned && feat.htf4EmaAligned && feat.htf4BosAligned ? 1 : 0;
  const entryTime = candles[entryIdx].openTime;
  const ev = {
    tfMs: C.tfMs ?? TF15_MS,
    id: `${family}-${variant}-${signalIdx}-${side}`,
    family, variant, side, signalIdx, decisionIdx, entryIdx,
    entryDepth, expiry,
    entryTime, decisionTime: candles[decisionIdx].openTime + (C.tfMs ?? TF15_MS),
    labelEndTime: candles[entryIdx + MAX_TS_V9].openTime + (C.tfMs ?? TF15_MS),
    entryPrice, stopPrice, stopDist,
    session: sessionV9(entryTime), sbWindow: silverBulletWindow(entryTime),
    newsNF: newsExposedV7(entryTime, C.releases, { candleMs: C.tfMs ?? TF15_MS, kinds: ["NFP", "FOMC"] }),
    newsAll: newsExposedV7(entryTime, C.releases, { candleMs: C.tfMs ?? TF15_MS, kinds: ["NFP", "FOMC", "CPI"] }),
    feat, outcomes,
  };
  ev.x = assembleX9(ev);
  return { ev };
}

function depthLevel9(lo, hi, side, depth) {
  const size = hi - lo;
  if (depth === "edge") return side === 1 ? hi : lo;
  if (depth === "q25") return side === 1 ? hi - 0.25 * size : lo + 0.25 * size;
  return (lo + hi) / 2; // ce
}
function touchIdx9(candles, fromIdx, level, side, expiry) {
  const end = Math.min(candles.length - 1, fromIdx + expiry);
  for (let j = fromIdx + 1; j <= end; j++) {
    const c = candles[j];
    if (side === 1 ? c.low <= level : c.high >= level) return j;
  }
  return null;
}

// ---------- F1: MSS+displacement FVG ----------
export function buildF1(candles, C) {
  const events = [];
  const counts = { signals: 0, noTouch: 0, censored: 0, invalid: 0, events: 0 };
  for (const f of C.sctx.fvgs) {
    if (!f.mssLinked || !f.displacement || f.sizeAtr < 0.1) continue;
    counts.signals++;
    for (const depth of ["edge", "q25", "ce"]) {
      const level = depthLevel9(f.lo, f.hi, f.side, depth);
      for (const expiry of [6, 10]) {
        const touch = touchIdx9(candles, f.idx, level, f.side, expiry);
        if (touch === null) { counts.noTouch++; continue; }
        const aT = C.atrArr[touch] || f.atr;
        const stopPrice = f.side === 1 ? f.lo - 0.1 * aT : f.hi + 0.1 * aT;
        const tc = candles[touch];
        const size = f.hi - f.lo;
        const r = makeCandidate(candles, C, {
          family: "F1", variant: `${depth}${expiry}`, side: f.side, signalIdx: f.idx, decisionIdx: touch, entryIdx: touch + 1,
          stopPrice, entryDepth: depth, expiry,
          extra: {
            sizeAtr: f.sizeAtr, dispMult: f.dispMult, touchLag: touch - f.idx,
            ceReached: f.side === 1 ? tc.low <= f.ce : tc.high >= f.ce,
            ceDepthFrac: f.side === 1 ? (f.hi - tc.low) / size : (tc.high - f.lo) / size,
            obOverlap: f.obOverlap, bpr: f.bpr, sweepBefore: f.sweepBefore, sweepSession: f.sweepSession,
            sbForm: silverBulletWindow(candles[f.idx].openTime) !== null,
          },
        });
        if (r.censored) { counts.censored++; continue; }
        if (r.invalid) { counts.invalid++; continue; }
        events.push(r.ev); counts.events++;
      }
    }
  }
  return { events, counts };
}

// genuine sweep anchor: last same-side sweep in window that is not itself a displacement candle
function anchorSweep9(candles, C, sideStr, side, from, to) {
  const arr = C.sweepsIn(from, to, sideStr);
  if (!arr.length) return null;
  const genuine = arr.filter((s) => {
    const a = C.atrArr[s.idx]; if (!a) return true;
    const body = (candles[s.idx].close - candles[s.idx].open) * side;
    return body < 1.5 * a;
  });
  const use = genuine.length ? genuine : arr;
  return use[use.length - 1];
}

// ---------- F2: ICT 2022 on 15m ----------
export function buildICT2022(candles, C) {
  const events = [];
  const counts = { signals: 0, noTouch: 0, censored: 0, invalid: 0, events: 0 };
  const { ctx } = C;
  for (const bos of ctx.bosEvents) {
    if (!bos.displacement || !bos.mss) continue;
    const i = bos.idx;
    const side = bos.side === "long" ? 1 : -1;
    const fvg = ctx.fvgAt.get(i + 1);
    if (!fvg || fvg.side !== bos.side) continue;
    const s = anchorSweep9(candles, C, bos.side, side, i - 16, i);
    if (!s) continue;
    const signalIdx = i + 1;
    // premium/discount gate (dealing range: sweep extreme -> signal extreme)
    let legHi = -Infinity, legLo = Infinity;
    for (let k = s.idx; k <= signalIdx; k++) { legHi = Math.max(legHi, candles[k].high); legLo = Math.min(legLo, candles[k].low); }
    const mid = (legHi + legLo) / 2, zoneMid = (fvg.lo + fvg.hi) / 2;
    if (side === 1 && !(zoneMid < mid)) continue;
    if (side === -1 && !(zoneMid > mid)) continue;
    counts.signals++;
    const aS = C.atrArr[signalIdx] || candles[signalIdx].close * 0.002;
    const stopPrice = side === 1 ? s.extreme - 0.1 * aS : s.extreme + 0.1 * aS;
    const midC = candles[i];
    const dispMult = ((midC.close - midC.open) * side) / (C.atrArr[i] || aS);
    const sizeAtr = (fvg.hi - fvg.lo) / aS;
    for (const depth of ["edge", "q25", "ce"]) {
      const level = depthLevel9(fvg.lo, fvg.hi, side, depth);
      const touch = touchIdx9(candles, signalIdx, level, side, 12);
      if (touch === null) { counts.noTouch++; continue; }
      const tc = candles[touch];
      const size = fvg.hi - fvg.lo;
      const r = makeCandidate(candles, C, {
        family: "ICT2022", variant: `${depth}12`, side, signalIdx, decisionIdx: touch, entryIdx: touch + 1,
        stopPrice, entryDepth: depth, expiry: 12,
        extra: {
          sizeAtr, dispMult, touchLag: touch - signalIdx,
          ceReached: side === 1 ? tc.low <= (fvg.lo + fvg.hi) / 2 : tc.high >= (fvg.lo + fvg.hi) / 2,
          ceDepthFrac: side === 1 ? (fvg.hi - tc.low) / size : (tc.high - fvg.lo) / size,
          sweepBefore: true, sweepSession: !s.pool.round, poolRound: !!s.pool.round, poolKind: s.pool.kind,
          sweepDepthAtr: Math.abs(s.extreme - s.pool.level) / aS,
          sbForm: silverBulletWindow(candles[signalIdx].openTime) !== null,
        },
      });
      if (r.censored) { counts.censored++; continue; }
      if (r.invalid) { counts.invalid++; continue; }
      events.push(r.ev); counts.events++;
    }
  }
  return { events, counts };
}

// ---------- F4: Sweep+MSS immediate ----------
export function buildSweepMSS(candles, C) {
  const events = [];
  const counts = { signals: 0, noTouch: 0, censored: 0, invalid: 0, events: 0 };
  for (const bos of C.ctx.bosEvents) {
    if (!bos.displacement || !bos.mss) continue;
    const i = bos.idx;
    const side = bos.side === "long" ? 1 : -1;
    const s = anchorSweep9(candles, C, bos.side, side, i - 16, i);
    if (!s) continue;
    counts.signals++;
    const a = C.atrArr[i] || candles[i].close * 0.002;
    const stopPrice = side === 1 ? s.extreme - 0.1 * a : s.extreme + 0.1 * a;
    const r = makeCandidate(candles, C, {
      family: "SWEEP", variant: "mkt", side, signalIdx: i, decisionIdx: i, entryIdx: i + 1,
      stopPrice, entryDepth: "mkt", expiry: 0,
      extra: {
        sizeAtr: Math.abs(s.extreme - s.pool.level) / a,
        dispMult: ((candles[i].close - candles[i].open) * side) / a,
        touchLag: 0, sweepBefore: true, sweepSession: !s.pool.round, poolRound: !!s.pool.round, poolKind: s.pool.kind,
        sweepDepthAtr: Math.abs(s.extreme - s.pool.level) / a,
        sbForm: silverBulletWindow(candles[i].openTime) !== null,
      },
    });
    if (r.censored) { counts.censored++; continue; }
    if (r.invalid) { counts.invalid++; continue; }
    events.push(r.ev); counts.events++;
  }
  return { events, counts };
}

// ---------- F5: Opening-range breakout-retest ----------
export function buildORB(candles, C) {
  const events = [];
  const counts = { signals: 0, noTouch: 0, censored: 0, invalid: 0, events: 0 };
  const n = candles.length;
  const ranges = [
    { kind: "london", startMin: 8 * 60 },
    { kind: "ny", startMin: 13 * 60 + 30 },
  ];
  // index candles by UTC date -> array of indices
  const byDate = new Map();
  for (let i = 0; i < n; i++) {
    const d = new Date(candles[i].openTime).toISOString().slice(0, 10);
    if (!byDate.has(d)) byDate.set(d, []);
    byDate.get(d).push(i);
  }
  for (const [, idxs] of byDate) {
    for (const rg of ranges) {
      const startTs = Date.UTC(new Date(candles[idxs[0]].openTime).getUTCFullYear(), new Date(candles[idxs[0]].openTime).getUTCMonth(), new Date(candles[idxs[0]].openTime).getUTCDate()) + rg.startMin * 60000;
      const rangeIdx = idxs.filter((i) => candles[i].openTime >= startTs && candles[i].openTime < startTs + 30 * 60000);
      if (rangeIdx.length !== 2) continue;
      if (candles[rangeIdx[1]].openTime - candles[rangeIdx[0]].openTime !== TF15_MS) continue;
      const hi = Math.max(candles[rangeIdx[0]].high, candles[rangeIdx[1]].high);
      const lo = Math.min(candles[rangeIdx[0]].low, candles[rangeIdx[1]].low);
      const rangeEnd = rangeIdx[1];
      // first break within 16 candles after range end
      let breakIdx = -1, side = 0;
      for (let j = rangeEnd + 1; j <= Math.min(n - 1, rangeEnd + 16); j++) {
        if (candles[j].openTime - candles[rangeEnd].openTime > 17 * TF15_MS) break; // gap guard
        if (candles[j].close > hi) { breakIdx = j; side = 1; break; }
        if (candles[j].close < lo) { breakIdx = j; side = -1; break; }
      }
      if (breakIdx < 0) continue;
      counts.signals++;
      // first boundary touch within 8 candles decides
      let decisionIdx = -1;
      for (let k = breakIdx + 1; k <= Math.min(n - 1, breakIdx + 8); k++) {
        const c = candles[k];
        const touched = side === 1 ? c.low <= hi : c.high >= lo;
        if (!touched) continue;
        const holds = side === 1 ? c.close > hi : c.close < lo;
        if (holds) decisionIdx = k;
        break; // first touch decides either way
      }
      if (decisionIdx < 0) { counts.noTouch++; continue; }
      let extreme = side === 1 ? Infinity : -Infinity;
      for (let k = breakIdx; k <= decisionIdx; k++) extreme = side === 1 ? Math.min(extreme, candles[k].low) : Math.max(extreme, candles[k].high);
      const a = C.atrArr[decisionIdx] || candles[decisionIdx].close * 0.002;
      const stopPrice = side === 1 ? extreme - 0.1 * a : extreme + 0.1 * a;
      const r = makeCandidate(candles, C, {
        family: "ORB", variant: rg.kind, side, signalIdx: breakIdx, decisionIdx, entryIdx: decisionIdx + 1,
        stopPrice, entryDepth: "retest", expiry: 8,
        extra: {
          sizeAtr: (hi - lo) / a, rangeWidthAtr: (hi - lo) / a,
          dispMult: ((candles[breakIdx].close - candles[breakIdx].open) * side) / a,
          breakStrengthAtr: Math.abs(candles[breakIdx].close - (side === 1 ? hi : lo)) / a,
          touchLag: decisionIdx - breakIdx, orbKind: rg.kind,
          sbForm: silverBulletWindow(candles[breakIdx].openTime) !== null,
        },
      });
      if (r.censored) { counts.censored++; continue; }
      if (r.invalid) { counts.invalid++; continue; }
      events.push(r.ev); counts.events++;
    }
  }
  return { events, counts };
}

// ---------- portfolio + metrics ----------
export function portfolio15(rows, takeFn, exitKey, { spread = 0.3, riskFrac = 0.01, testDays = null } = {}) {
  const sorted = [...rows].sort((a, b) => a.entryTime - b.entryTime || a.decisionTime - b.decisionTime);
  const trades = [];
  let busyUntil = -Infinity;
  for (const ev of sorted) {
    if (ev.entryTime < busyUntil) continue; // busyUntil = exit candle close; next candle open == busyUntil is free
    if (!takeFn(ev)) continue;
    const o = outcomeAt15(ev, exitKey, spread);
    if (!o) continue;
    trades.push({ ev, ...o });
    busyUntil = o.exitTime;
  }
  return { trades, metrics: metrics15(trades, { riskFrac, testDays }) };
}

export function metrics15(trades, { riskFrac = 0.01, testDays = null } = {}) {
  const n = trades.length;
  const wins = trades.filter((t) => t.win).length;
  const targetHits = trades.filter((t) => t.targetHit).length;
  const grossWin = trades.filter((t) => t.rNet > 0).reduce((s, t) => s + t.rNet, 0);
  const grossLoss = -trades.filter((t) => t.rNet < 0).reduce((s, t) => s + t.rNet, 0);
  let eq = 1, peak = 1, maxDD = 0;
  for (const t of trades) {
    eq = Math.max(eq * (1 + riskFrac * t.rNet), 1e-9);
    if (peak < eq) peak = eq;
    if (peak > 0) maxDD = Math.max(maxDD, (peak - eq) / peak);
  }
  const [lo, hi] = wilsonCI(wins, n);
  const [tlo, thi] = wilsonCI(targetHits, n);
  const pf = grossLoss > 0 ? grossWin / grossLoss : (grossWin > 0 ? Infinity : 0);
  return {
    trades: n, wins, targetHits,
    winRate: n ? wins / n : 0, ci: [lo, hi],
    targetRate: n ? targetHits / n : 0, targetCi: [tlo, thi],
    pf, expR: n ? trades.reduce((s, t) => s + t.rNet, 0) / n : 0,
    totalR: trades.reduce((s, t) => s + t.rNet, 0),
    avgWin: wins ? grossWin / wins : 0,
    avgLoss: n - wins ? -grossLoss / (n - wins) : 0,
    maxDD: maxDD * 100, retPct: (eq - 1) * 100,
    avgHoldMin: n ? trades.reduce((s, t) => s + t.holdMin, 0) / n : 0,
    tradesPerDay: testDays ? n / testDays : null,
  };
}

export function breakEvenSpread15(trades) {
  const pfAt = (s) => {
    let gw = 0, gl = 0;
    for (const t of trades) {
      const r = t.grossR - s / t.ev.stopDist;
      if (r > 0) gw += r; else gl -= r;
    }
    return gl > 0 ? gw / gl : Infinity;
  };
  if (!trades.length || pfAt(0) <= 1) return null;
  if (pfAt(5) > 1) return ">5";
  let lo = 0, hi = 5;
  for (let i = 0; i < 40; i++) {
    const mid = (lo + hi) / 2;
    if (pfAt(mid) > 1) lo = mid; else hi = mid;
  }
  return +(((lo + hi) / 2)).toFixed(3);
}

export function perYear15(trades, testDaysByYear = {}) {
  const byYear = {};
  for (const t of trades) {
    const y = new Date(t.ev.entryTime).getUTCFullYear();
    (byYear[y] ||= []).push(t);
  }
  const out = {};
  for (const [y, ts] of Object.entries(byYear)) out[y] = metrics15(ts, { testDays: testDaysByYear[y] ?? null });
  return out;
}
