// Pooled event dataset v4: harmonised candidate events from gold ICT-A/C
// (GC=F 1h, primary) and v3 crypto primaries (BTC/ETH 1h+4h), with
// side-aligned causal features + event context + higher-timeframe context.
//
// Decision-time convention (features use only candles <= decision candle):
//  - Crypto: decision at event candle t; entry fills at t+1 open (as v3).
//  - Gold: decision at the zone-touch candle; entry fills at next open
//    (same fill model as BENCHMARK-ICT-XAU). Eligibility/busy semantics for
//    portfolios mirror ict-xau executeTrades (skip if signalIdx <= busyUntil).
// Labels are harmonised as money-win (net R > 0 after costs). For crypto
// triple-barrier labels this coincides with the v3 barrier label (TP-first
// always nets > 0 at these costs; time exits are labelled by net sign).
// Gold geometry fixed: stop beyond sweep extreme + 0.1*ATR (C: beyond OB
// edge), target 2R, time stop 24h, costs 0.04%/side (as ICT-XAU).
// Crypto geometry fixed: stop 1.5*ATR (1R), target 2.25*ATR (1.5R),
// time barrier 72 (1h) / 18 (4h), costs 0.1% fee + 0.05% slippage/side.

import { buildFeaturesV2 } from "./features.mjs";
import { generatePrimaryEvents } from "./primary-v3.mjs";
import { labelEvents, timeBarrierFor, BARRIER } from "./triple-barrier.mjs";
import { aggregateCandles } from "./aggregate.mjs";
import { prepare, generateSetups, executeTrades, tradeMetrics, aggregate4h, sessionsAt } from "./ict-xau.mjs";
import { makeInnerFolds } from "./folds.mjs";
import { ema, adx, atr } from "./indicators.mjs";
import { buildFvgContext, entryTouchIdx, bracketTrade, GC_COSTS } from "./fvg-v5.mjs";

// Feature indices that flip sign with trade side (same set as meta-v3).
const DIRECTIONAL = new Set([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 16, 20, 27, 28, 30, 31, 32, 33, 34]);

export const GOLD_COST_PER_SIDE = 0.0004; // 0.02% fee + 0.02% slippage (ICT-XAU)
export const GOLD_ENTRY_WINDOW = 12;
export const GOLD_TIME_STOP = 24;

export const FEATURE_NAMES_V4 = [
  // 35 base features are prefixed base_ (names from FEATURE_NAMES_V2 order)
  ...Array.from({ length: 35 }, (_, i) => `base_${i}`),
  // generic context (all events)
  "side", "stopDistPct", "costRapprox", "distEma21Atr", "distBbMidAtr", "donchianExtAtr",
  "trendAligned", "adxTrendFlag", "squeezeFlag",
  // asset / timeframe / source one-hots
  "asset_GC", "asset_BTC", "asset_ETH", "tf_1h", "tf_4h",
  "src_goldA", "src_goldC", "src_goldFVG", "src_trend-breakout", "src_pullback", "src_mean-reversion", "src_vol-breakout",
  // gold ICT context (0 for crypto; asset_GC flags presence)
  "g_poolSession", "g_poolEqual", "g_poolRound10", "g_poolRound50", "g_roundPool",
  "g_dispAtrMult", "g_zoneSizeAtr", "g_sweepLag", "g_touchLag", "g_sweepDepthAtr",
  "g_premDiscFavour", "g_oppLiqDistR", "g_hasOppLiq", "g_stopDistAtr", "g_distToZoneAtr",
  "g_killzone", "g_silverBullet", "g_asian", "g_londonKZ", "g_nyAM", "g_londonClose",
  "g_targetR",
  // higher-timeframe / daily context (all events)
  "htf_ema50SlopeSide", "htf_adx", "htf_distEma50Atr", "htf_atrPercentile", "htf_trendAligned",
  "d_rangePosFavour", "d_ema200SlopeSide", "d_emaAvail", "d_priorRangeAtr", "d_distOppPriorAtr",
  // FVG Phase-1 context (goldFVG family; 0 elsewhere, src_goldFVG flags presence)
  "f_dispAtrMult", "f_sizeAtr", "f_size_lt025", "f_size_025_05", "f_size_05_1", "f_size_gt1",
  "f_obOverlap", "f_ceDepth", "f_reachedCE", "f_poolSession", "f_poolRound",
  "f_sweepBefore", "f_sweepSession", "f_bpr", "f_htfAligned", "f_inDiscount", "f_chainDisc",
  "f_sessKillzone", "f_sessAsian", "f_touchLag", "f_stopDistAtr",
];

function donchian(candles, period = 20) {
  const n = candles.length;
  const hi = new Array(n).fill(null), lo = new Array(n).fill(null);
  for (let t = period; t < n; t++) {
    let h = -Infinity, l = Infinity;
    for (let j = t - period; j < t; j++) {
      if (candles[j].high > h) h = candles[j].high;
      if (candles[j].low < l) l = candles[j].low;
    }
    hi[t] = h; lo[t] = l;
  }
  return { hi, lo };
}

function percentileRank(window, value) {
  if (!window.length) return 0.5;
  let below = 0;
  for (const v of window) if (v <= value) below++;
  return below / window.length;
}

// Indicator bundle for an HTF/daily series.
function htfIndicators(candles) {
  const closes = candles.map((c) => c.close);
  const ema50 = ema(closes, 50);
  const ema200 = ema(closes, 200);
  const adxRes = adx(candles, 14);
  const atrArr = atr(candles, 14);
  const atrPct = atrArr.map((a, i) => (a === null ? null : (a / closes[i]) * 100));
  const atrPercentile = new Array(candles.length).fill(null);
  for (let i = 0; i < candles.length; i++) {
    if (atrPct[i] === null) continue;
    const w = [];
    for (let j = Math.max(0, i - 199); j <= i; j++) if (atrPct[j] !== null) w.push(atrPct[j]);
    atrPercentile[i] = percentileRank(w, atrPct[i]);
  }
  return { ema50, ema200, adx: adxRes.adx, atr: atrArr, atrPercentile, closes };
}

// For each base candle, index of last HTF candle fully completed before the
// base candle opens (htf.openTime + htfMs <= base.openTime). -1 if none.
function completedHtfIndex(baseCandles, htfCandles, htfMs) {
  const out = new Array(baseCandles.length).fill(-1);
  let j = -1;
  for (let i = 0; i < baseCandles.length; i++) {
    while (j + 1 < htfCandles.length && htfCandles[j + 1].openTime + htfMs <= baseCandles[i].openTime) j++;
    out[i] = j;
  }
  return out;
}

// Daily aggregation by UTC date (used for GC; crypto uses aggregateCandles 24).
export function aggregateDailyUtc(candles, minCandles = 8) {
  const byDate = new Map();
  for (const c of candles) {
    const dt = new Date(c.openTime).toISOString().slice(0, 10);
    if (!byDate.has(dt)) byDate.set(dt, []);
    byDate.get(dt).push(c);
  }
  const out = [];
  for (const [dt, cs] of [...byDate.entries()].sort((a, b) => (a[0] < b[0] ? -1 : 1))) {
    if (cs.length < minCandles) continue;
    out.push({
      openTime: Date.parse(`${dt}T00:00:00.000Z`),
      open: cs[0].open, close: cs[cs.length - 1].close,
      high: Math.max(...cs.map((c) => c.high)), low: Math.min(...cs.map((c) => c.low)),
      volume: cs.reduce((s, c) => s + c.volume, 0),
    });
  }
  return out;
}

// Full per-series context: base features + HTF/daily aligned arrays.
export function buildSeriesContext(candles, { htfCandles, htfMs, dailyCandles }) {
  const { features, aux } = buildFeaturesV2(candles);
  const don = donchian(candles, 20);
  const htfInd = htfIndicators(htfCandles);
  const htfIdx = completedHtfIndex(candles, htfCandles, htfMs);
  const dailyInd = htfIndicators(dailyCandles);
  const dailyIdx = completedHtfIndex(candles, dailyCandles, 86400000);
  return { candles, features, aux, donchian: don, htfCandles, htfInd, htfIdx, dailyCandles, dailyInd, dailyIdx };
}

const clip = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

// HTF + daily feature block at base index i (side-aligned where directional).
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

// Side-aligned base-35 + generic context at decision index i.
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

const ASSETS = ["GC", "BTC", "ETH"];
const SOURCES = ["goldA", "goldC", "goldFVG", "trend-breakout", "pullback", "mean-reversion", "vol-breakout"];
function oneHots(asset, tf, source) {
  return [
    ...ASSETS.map((a) => (asset === a ? 1 : 0)),
    tf === "1h" ? 1 : 0, tf === "4h" ? 1 : 0,
    ...SOURCES.map((s) => (source === s ? 1 : 0)),
  ];
}

const GOLD_CTX_LEN = 22;
const FVG_CTX_LEN = 21;
const zeros = (n) => new Array(n).fill(0);

export function assembleX(ctx, i, side, { asset, tf, source, stopDist, costPerSideTotal, goldCtx = null, fvgCtx = null }) {
  const bc = baseAndContext(ctx, i, side, { stopDist, costPerSideTotal });
  if (!bc) return null;
  const x = [...bc.row, ...bc.generic, ...oneHots(asset, tf, source), ...(goldCtx || zeros(GOLD_CTX_LEN)), ...htfBlock(ctx, i, side), ...(fvgCtx || zeros(FVG_CTX_LEN))];
  return x.every(Number.isFinite) ? x : null;
}

// ---------- crypto events (v3 generators + triple-barrier labels) ----------
export function buildCryptoEvents(asset, candles1h) {
  const daily = aggregateCandles(candles1h, 24);
  const candles4 = aggregateCandles(candles1h, 4);
  const series = [
    { tf: "1h", candles: candles1h, htf: candles4, htfMs: 4 * 3600000, cooldown: 24 },
    { tf: "4h", candles: candles4, htf: daily, htfMs: 86400000, cooldown: 6 },
  ];
  const events = [];
  const stats = {};
  for (const s of series) {
    const ctx = buildSeriesContext(s.candles, { htfCandles: s.htf, htfMs: s.htfMs, dailyCandles: daily });
    const { events: raw } = generatePrimaryEvents(s.candles, ctx.aux, ctx.features, { cooldown: s.cooldown });
    const labeled = labelEvents(s.candles, ctx.aux.atr, raw, { timeBarrier: timeBarrierFor(s.tf) });
    const tfMs = s.tf === "4h" ? 4 * 3600000 : 3600000;
    let kept = 0;
    for (const ev of labeled) {
      const stopDist = BARRIER.stopAtrMult * ctx.aux.atr[ev.t];
      const x = assembleX(ctx, ev.t, ev.side, {
        asset, tf: s.tf, source: ev.primary, stopDist,
        costPerSideTotal: BARRIER.feePerSide + BARRIER.slippagePerSide,
      });
      if (!x) continue;
      kept++;
      events.push({
        id: `${asset}-${s.tf}-${ev.primary}-${ev.t}-${ev.side}`,
        asset, tf: s.tf, source: ev.primary, side: ev.side,
        t: ev.t, // alias for meta-v3 runPortfolio compatibility
        decisionIdx: ev.t, signalIdx: ev.t,
        decisionTime: s.candles[ev.t].openTime,
        entryIdx: ev.outcome.entryIdx, entryTime: s.candles[ev.outcome.entryIdx].openTime,
        exitIdx: ev.outcome.exitIdx, exitTime: s.candles[ev.outcome.exitIdx].openTime,
        labelEndTime: s.candles[ev.outcome.labelEndIdx].openTime + tfMs,
        outcome: {
          label: ev.outcome.rNet > 0 ? 1 : 0,
          rNet: ev.outcome.rNet, rGross: ev.outcome.rGross, costR: ev.outcome.costR,
          exitReason: ev.outcome.exitReason,
          entryIdx: ev.outcome.entryIdx, exitIdx: ev.outcome.exitIdx,
        },
        x,
      });
    }
    stats[`${asset}-${s.tf}`] = { candles: s.candles.length, rawEvents: raw.length, labeled: labeled.length, kept };
  }
  return { events, stats };
}

// ---------- gold ICT events ----------
// Standalone execution of one setup; mirrors ict-xau executeTrades semantics
// (zone touch -> next-open fill, SL-first, time stop, costs) but requires a
// complete outcome window (no truncated labels).
export function executeSetupStandalone(candles, s, { entryWindow = GOLD_ENTRY_WINDOW, timeStop = GOLD_TIME_STOP, costPerSide = GOLD_COST_PER_SIDE } = {}) {
  const n = candles.length;
  const side = s.side === "long" ? 1 : -1;
  let touchIdx = -1, entryIdx = -1;
  for (let t = s.signalIdx + 1; t <= Math.min(n - 2, s.signalIdx + entryWindow); t++) {
    const c = candles[t];
    const touched = side > 0 ? c.low <= s.zoneHi : c.high >= s.zoneLo;
    if (touched) { touchIdx = t; entryIdx = t + 1; break; }
  }
  if (touchIdx < 0) return { filled: false, reason: "no-touch" };
  if (entryIdx + timeStop >= n) return { filled: false, reason: "incomplete-window" };
  const entry = candles[entryIdx].open;
  const risk = Math.abs(entry - s.stop);
  if (risk <= 0) return { filled: false, reason: "bad-risk" };
  if (side > 0 && entry <= s.stop) return { filled: false, reason: "entry-through-stop" };
  if (side < 0 && entry >= s.stop) return { filled: false, reason: "entry-through-stop" };
  const target = s.targetPrice != null ? s.targetPrice : (side > 0 ? entry + 2 * risk : entry - 2 * risk);
  if (side > 0 && target <= entry) return { filled: false, reason: "bad-target" };
  if (side < 0 && target >= entry) return { filled: false, reason: "bad-target" };

  let exitIdx = entryIdx + timeStop, exitPrice = candles[exitIdx].close, reason = "time";
  for (let t = entryIdx; t <= entryIdx + timeStop; t++) {
    const c = candles[t];
    if (side > 0) {
      if (c.low <= s.stop) { exitIdx = t; exitPrice = s.stop; reason = "stop"; break; }
      if (c.high >= target) { exitIdx = t; exitPrice = target; reason = "tp"; break; }
    } else {
      if (c.high >= s.stop) { exitIdx = t; exitPrice = s.stop; reason = "stop"; break; }
      if (c.low <= target) { exitIdx = t; exitPrice = target; reason = "tp"; break; }
    }
    exitIdx = t; exitPrice = c.close;
  }
  const rGross = (side > 0 ? exitPrice - entry : entry - exitPrice) / risk;
  const costR = (costPerSide * entry + costPerSide * exitPrice) / risk;
  const rNet = rGross - costR;
  const labelEndIdx = Math.min(n - 1, s.signalIdx + entryWindow + 1 + timeStop);
  return {
    filled: true, touchIdx, entryIdx, exitIdx, entry, exitPrice, target, risk,
    rGross, costR, rNet, exitReason: reason, label: rNet > 0 ? 1 : 0,
    labelEndIdx,
  };
}

// ICT parameter tuning on gold train-period inner folds only (mirrors
// benchmark-ict-xau: Wilson-LB + PF + expectancy score, >=8 val trades).
const GOLD_GRID = [];
for (const dispK of [1.2, 1.5, 2.0]) for (const fvgMinAtr of [0.1, 0.25]) for (const fractalN of [2, 3])
  GOLD_GRID.push({ dispK, fvgMinAtr, fractalN, targetMode: "2R" });

const _ctxCache = new Map();
export function goldCtx(candles, p) {
  const k = `${p.dispK}|${p.fvgMinAtr}|${p.fractalN}`;
  if (!_ctxCache.has(k)) _ctxCache.set(k, prepare(candles, p));
  return _ctxCache.get(k);
}

function tuneScore(m) {
  if (m.trades < 8) return -10 + m.trades * 0.05;
  return m.ci95[0] * 2 + Math.min(m.profitFactor, 3) / 3 + m.expectancyR;
}

export function tuneGoldParams(candles, testStartTime, strategy) {
  const trainIdx = [];
  for (let i = 0; i < candles.length; i++) if (candles[i].openTime < testStartTime) trainIdx.push(i);
  const inner = makeInnerFolds(trainIdx, { blocks: 3, horizon: GOLD_TIME_STOP });
  let best = null;
  for (const p of GOLD_GRID) {
    const ctx = goldCtx(candles, p);
    const setups = generateSetups(ctx, strategy, { killzoneFilter: false, targetMode: "2R" });
    const valTrades = [];
    for (const inn of inner) {
      const r = executeTrades(candles, setups, { fromIdx: inn.valIdx[0], toIdx: inn.valIdx[inn.valIdx.length - 1], entryWindow: GOLD_ENTRY_WINDOW, timeStop: GOLD_TIME_STOP, costPerSide: GOLD_COST_PER_SIDE });
      valTrades.push(...r.trades);
    }
    const m = tradeMetrics(valTrades, trainIdx.length);
    const s = tuneScore(m);
    if (!best || s > best.s) best = { p, s, val: m };
  }
  return best;
}

// Gold ICT context block at touch time (causal; decision = touch candle).
function goldContextBlock(ctx4, ictCtx, setup, outcome) {
  const candles = ctx4.candles;
  const side = setup.side === "long" ? 1 : -1;
  const touch = outcome.touchIdx;
  const atrT = ctx4.aux.atr[touch] || candles[touch].close * 0.002;
  const close = candles[touch].close;
  const zoneMid = (setup.zoneLo + setup.zoneHi) / 2;
  const riskEst = Math.abs(close - setup.stop) || atrT;

  const kind = setup.poolKind || "";
  const poolSession = ["priorDayHigh", "priorDayLow", "asianHigh", "asianLow", "londonHigh", "londonLow"].includes(kind) ? 1 : 0;
  const poolEqual = kind === "equalHighs" || kind === "equalLows" ? 1 : 0;
  const poolRound10 = kind === "round10" ? 1 : 0;
  const poolRound50 = kind === "round50" ? 1 : 0;

  const bosIdx = setup.strategy === "A" ? setup.signalIdx - 1 : setup.signalIdx;
  const bosCandle = candles[Math.max(0, bosIdx)];
  const atrBos = ctx4.aux.atr[Math.max(0, bosIdx)] || atrT;
  const dispAtrMult = clip((side * (bosCandle.close - bosCandle.open)) / atrBos, -3, 5);

  const zoneSizeAtr = clip((setup.zoneHi - setup.zoneLo) / atrT, 0, 3);
  const sweepLag = setup.sweepIdx !== null && setup.sweepIdx !== undefined ? setup.signalIdx - setup.sweepIdx : 0;
  const touchLag = touch - setup.signalIdx;

  // Sweep depth: |sweep extreme - pool level| / ATR. Extreme recovered from
  // stop (stop = extreme -/+ 0.1*ATR at signal); pool level from ctx sweeps.
  let sweepDepthAtr = 0;
  if (setup.sweepIdx !== null && setup.sweepIdx !== undefined) {
    const aSig = ictCtx.atrArr[setup.signalIdx] || atrT;
    const extreme = side > 0 ? setup.stop + 0.1 * aSig : setup.stop - 0.1 * aSig;
    const match = ictCtx.sweeps.find((s) => s.idx === setup.sweepIdx && s.side === setup.side && s.pool.kind === kind);
    if (match) sweepDepthAtr = clip(Math.abs(extreme - match.pool.level) / atrT, 0, 4);
  }

  // Premium/discount favour of the zone inside its dealing range.
  let legHi, legLo;
  if (setup.strategy === "A" && setup.sweepIdx !== null && setup.sweepIdx !== undefined) {
    const seg = candles.slice(setup.sweepIdx, setup.signalIdx + 1);
    legHi = Math.max(...seg.map((c) => c.high));
    legLo = Math.min(...seg.map((c) => c.low));
  } else {
    const seg = candles.slice(Math.max(0, setup.signalIdx - 59), setup.signalIdx + 1);
    legHi = Math.max(...seg.map((c) => c.high));
    legLo = Math.min(...seg.map((c) => c.low));
  }
  const pos = legHi > legLo ? clip((zoneMid - legLo) / (legHi - legLo), 0, 1) : 0.5;
  const premDiscFavour = side > 0 ? 1 - pos : pos;

  // Distance to opposing liquidity (nearest pool beyond the zone), in R.
  const pools = ictCtx.poolsAt(touch).filter((p) => (side > 0 ? p.side === "high" && p.level > zoneMid : p.side === "low" && p.level < zoneMid));
  let oppLiqDistR = 6, hasOppLiq = 0;
  if (pools.length) {
    const lvl = side > 0 ? Math.min(...pools.map((p) => p.level)) : Math.max(...pools.map((p) => p.level));
    oppLiqDistR = clip(Math.abs(lvl - close) / riskEst, 0, 6);
    hasOppLiq = 1;
  }

  const sess = sessionsAt(candles[touch].openTime);
  return [
    poolSession, poolEqual, poolRound10, poolRound50, setup.roundPool ? 1 : 0,
    dispAtrMult, zoneSizeAtr, sweepLag, touchLag, sweepDepthAtr,
    premDiscFavour, oppLiqDistR, hasOppLiq,
    clip(riskEst / atrT, 0, 6),
    clip((side * (close - zoneMid)) / atrT, -4, 4),
    sess.killzone ? 1 : 0, sess.silverBullet ? 1 : 0, sess.asian ? 1 : 0,
    sess.londonKZ ? 1 : 0, sess.nyAM ? 1 : 0, sess.londonClose ? 1 : 0,
    2, // targetR (gold fixed 2R)
  ];
}

// Build gold A+C events for one fold's tuned params. Returns filled events
// (standalone outcomes) plus setup accounting.
export function buildGoldEvents(candles, ctx4, paramsByStrategy) {
  const events = [];
  const accounting = {};
  for (const strategy of ["A", "C"]) {
    const p = paramsByStrategy[strategy].p;
    const ictCtx = goldCtx(candles, p);
    const setups = generateSetups(ictCtx, strategy, { killzoneFilter: false, targetMode: "2R" });
    const acc = { setups: setups.length, filled: 0, noTouch: 0, invalid: 0, droppedFeatures: 0 };
    for (const s of setups) {
      const out = executeSetupStandalone(candles, s);
      if (!out.filled) {
        if (out.reason === "no-touch") acc.noTouch++; else acc.invalid++;
        continue;
      }
      const side = s.side === "long" ? 1 : -1;
      const goldCtxBlock = goldContextBlock(ctx4, ictCtx, s, out);
      const x = assembleX(ctx4, out.touchIdx, side, {
        asset: "GC", tf: "1h", source: strategy === "A" ? "goldA" : "goldC",
        stopDist: Math.abs(candles[out.touchIdx].close - s.stop),
        costPerSideTotal: GOLD_COST_PER_SIDE, goldCtx: goldCtxBlock,
      });
      if (!x) { acc.droppedFeatures++; continue; }
      acc.filled++;
      events.push({
        id: `GC-1h-gold${strategy}-${s.signalIdx}-${side}`,
        asset: "GC", tf: "1h", source: strategy === "A" ? "goldA" : "goldC", side,
        t: out.touchIdx, // alias for meta-v3 runPortfolio compatibility
        decisionIdx: out.touchIdx, signalIdx: s.signalIdx, touchIdx: out.touchIdx,
        decisionTime: candles[out.touchIdx].openTime,
        entryIdx: out.entryIdx, entryTime: candles[out.entryIdx].openTime,
        exitIdx: out.exitIdx, exitTime: candles[out.exitIdx].openTime,
        labelEndTime: candles[out.labelEndIdx].openTime + 3600000,
        outcome: { label: out.label, rNet: out.rNet, rGross: out.rGross, costR: out.costR, exitReason: out.exitReason, entryIdx: out.entryIdx, exitIdx: out.exitIdx },
        setup: s, x,
      });
    }
    accounting[strategy] = acc;
  }
  events.sort((a, b) => a.decisionTime - b.decisionTime);
  return { events, accounting };
}

export function buildGoldSeriesContext(candles) {
  const htf = aggregate4h(candles);
  const daily = aggregateDailyUtc(candles);
  return buildSeriesContext(candles, { htfCandles: htf, htfMs: 4 * 3600000, dailyCandles: daily });
}

// ---------- gold MSS+displacement FVG events (FVG deep-research family) ----------
// Generation logic and parameters are pre-registered from BENCHMARK-FVG.md
// (engine/fvg-v5.mjs): FVGs with MSS-linked displacement (dispK 1.5), size
// >= 0.1 ATR, edge entry within 20 candles, stop beyond far zone edge
// + 0.1*ATR, min-risk 0.3*ATR, time stop 24, GC futures-style costs.
// Primary geometry 1R (the FVG study's win-rate-favourable, still
// positive-expectancy geometry); 1.5R outcomes stored for sensitivity.
// IFVG candidates are excluded (FVG study: -0.50R). Parameters are FIXED
// (not tuned per fold) — they were frozen by the FVG study's protocol.
export const FVG_TARGET_R = 1;
export const FVG_MAX_AGE = 20;
export const FVG_TIME_STOP = 24;

export function fvgGoldBlock(ctx4, fctx, f, touch, stop) {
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

// Phase-1 FVG features at the touch candle (all causal: formation context
// uses candles <= formation; CE depth uses the touch candle itself, the
// decision point — entry fills next open).
export function fvgPhase1Block(ctx4, fctx, f, touch, stop) {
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

export function buildGoldFvgEvents(candles, ctx4) {
  const n = candles.length;
  const fctx = buildFvgContext(candles, { dispK: 1.5 });
  const events = [];
  const acc = { mssDispFvgs: 0, filled: 0, noTouch: 0, invalid: 0, droppedFeatures: 0 };
  for (const f of fctx.fvgs) {
    if (!(f.mssLinked && f.displacement)) continue;
    if (f.sizeAtr < 0.1) continue;
    acc.mssDispFvgs++;
    const touch = entryTouchIdx(candles, f, "edge", FVG_MAX_AGE);
    if (touch === null) { acc.noTouch++; continue; }
    const entryIdx = touch + 1;
    if (entryIdx + FVG_TIME_STOP >= n) { acc.invalid++; continue; }
    const aTouch = fctx.atrArr[touch] || f.atr;
    const stop = f.side === 1 ? f.lo - 0.1 * aTouch : f.hi + 0.1 * aTouch;
    const t1 = bracketTrade(candles, { entryIdx, side: f.side, stopPrice: stop, targetR: FVG_TARGET_R, timeStop: FVG_TIME_STOP, costs: GC_COSTS, minRisk: 0.3 * aTouch });
    if (!t1) { acc.invalid++; continue; }
    const t15 = bracketTrade(candles, { entryIdx, side: f.side, stopPrice: stop, targetR: 1.5, timeStop: FVG_TIME_STOP, costs: GC_COSTS, minRisk: 0.3 * aTouch });
    const goldCtxBlock = fvgGoldBlock(ctx4, fctx, f, touch, stop);
    const fvgCtxBlock = fvgPhase1Block(ctx4, fctx, f, touch, stop);
    const x = assembleX(ctx4, touch, f.side, {
      asset: "GC", tf: "1h", source: "goldFVG",
      stopDist: Math.abs(candles[touch].close - stop),
      costPerSideTotal: GOLD_COST_PER_SIDE, goldCtx: goldCtxBlock, fvgCtx: fvgCtxBlock,
    });
    if (!x) { acc.droppedFeatures++; continue; }
    acc.filled++;
    const toOutcome = (t) => {
      const risk = Math.abs(t.entry - t.stopPrice);
      const rGross = (t.side * (t.exit - t.entry)) / risk;
      return {
        label: t.win ? 1 : 0, rNet: t.r, rGross, costR: rGross - t.r,
        exitReason: t.reason === "target" ? "tp" : t.reason, entryIdx: t.entryIdx, exitIdx: t.exitIdx,
      };
    };
    const labelEndIdx = Math.min(n - 1, f.idx + FVG_MAX_AGE + 1 + FVG_TIME_STOP);
    events.push({
      id: `GC-1h-goldFVG-${f.idx}-${f.side}`,
      asset: "GC", tf: "1h", source: "goldFVG", side: f.side,
      t: touch,
      decisionIdx: touch, signalIdx: f.idx, touchIdx: touch,
      decisionTime: candles[touch].openTime,
      entryIdx, entryTime: candles[entryIdx].openTime,
      exitIdx: t1.exitIdx, exitTime: candles[t1.exitIdx].openTime,
      labelEndTime: candles[labelEndIdx].openTime + 3600000,
      outcome: toOutcome(t1),
      outcome15: t15 ? toOutcome(t15) : toOutcome(t1),
      fvgMeta: { mssLinked: f.mssLinked, displacement: f.displacement, sizeAtr: f.sizeAtr, formIdx: f.idx, sweepPoolKind: f.sweepPoolKind, obOverlap: f.obOverlap, zoneLo: f.lo, zoneHi: f.hi, stop },
      x,
    });
  }
  events.sort((a, b) => a.decisionTime - b.decisionTime);
  return { events, accounting: acc };
}
