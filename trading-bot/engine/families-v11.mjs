// v11 NON-ICT family engine: nine independent 1h/4h signal families on
// spot XAUUSD (mean-reversion, range, momentum, volatility-compression),
// built to supply the trade frequency the ICT streams cannot (v10
// ceiling ~55/yr). Every builder is causal: the decision uses only
// candles up to and including the decision candle's close, entries fill
// at the next candle open, barriers are SL-first intrabar (events-v8
// bracketSpread / partialSpread), spread 0.30 USD/oz round trip charged
// as netR = grossR - spread/risk, min-risk guard 0.3*ATR14(decision).
// Time stops: 24 bars on 1h, 12 bars on 4h (48h).
//
// Signal shape matches stack-v10 signals so families can stack with the
// ICT streams: { stream, id, candId, side, decisionTime, entryTime,
// entryIdx, exitTime, exitIdx, labelEndTime, p, pRank, o: {r, grossR,
// risk, win, targetHit, reason, entryTime, exitTime, entryIdx, exitIdx} }
// plus v11 extras { tfMs, configId, targetR }.
//
// Stack helpers here extend stack-v10 to mixed stream sets: stack-v10's
// rankOf() returns -1 for unknown streams (which would wrongly give
// families priority over S1), and its dedupe compares 1h entryIdx
// values (meaningless across 1h/4h). dedupeSignalsV11 therefore takes
// an explicit priority order and treats entries as colliding when they
// are same-direction across streams and either within 2 hours in time
// or (both 1h) within 2 candles by index — identical to v10 for 1h
// pairs absent weekend gaps, and well-defined for 4h family signals.
//
// Paper trading only. Not financial advice.

import { bracketSpread, partialSpread, statsV8, SPREAD_PRIMARY } from "./events-v8.mjs";
import { ema, rsi, atr, adx, sma } from "./indicators.mjs";

export const TF_1H = 3600000;
export const TF_4H = 14400000;
export const WARMUP_BARS = 300;
const DAY_MS = 86400000;

export function timeStopFor(tfMs) { return tfMs === TF_4H ? 12 : 24; }

// ---------- indicator bundle (all causal, aligned to candles) ----------
function rollingPercentile(arr, win = 500) {
  const out = new Array(arr.length).fill(0.5);
  for (let i = 0; i < arr.length; i++) {
    const v = arr[i];
    if (v === null || v === undefined) { out[i] = 0.5; continue; }
    let below = 0, tot = 0;
    for (let k = Math.max(0, i - win); k < i; k++) {
      if (arr[k] === null || arr[k] === undefined) continue;
      tot++; if (arr[k] < v) below++;
    }
    out[i] = tot ? below / tot : 0.5;
  }
  return out;
}

export function buildBundle(candles, tfMs) {
  const n = candles.length;
  const closes = candles.map((c) => c.close);
  const atr14 = atr(candles, 14);
  // Bollinger(20): mid + population sd (bands = mid +- k*sd per config)
  const bbMid = sma(closes, 20);
  const bbSd = new Array(n).fill(null);
  for (let i = 19; i < n; i++) {
    const m = bbMid[i];
    let s = 0;
    for (let j = i - 19; j <= i; j++) s += (closes[j] - m) ** 2;
    bbSd[i] = Math.sqrt(s / 20);
  }
  // Daily VWAP (UTC day reset; typical price x volume, causal incl. bar i)
  const vwap = new Array(n).fill(null);
  const dayCount = new Array(n).fill(0);
  {
    let curDay = null, pv = 0, vv = 0, tpSum = 0, cnt = 0;
    for (let i = 0; i < n; i++) {
      const c = candles[i];
      const d0 = Math.floor(c.openTime / DAY_MS) * DAY_MS;
      if (d0 !== curDay) { curDay = d0; pv = 0; vv = 0; tpSum = 0; cnt = 0; }
      const tp = (c.high + c.low + c.close) / 3;
      const vol = c.volume > 0 ? c.volume : 0;
      pv += tp * vol; vv += vol; tpSum += tp; cnt++;
      vwap[i] = vv > 0 ? pv / vv : tpSum / cnt;
      dayCount[i] = cnt;
    }
  }
  // Week open (Monday 00:00 UTC week; first candle of the week)
  const weekOpen = new Array(n).fill(null);
  {
    let curWeek = null, wo = null;
    for (let i = 0; i < n; i++) {
      const t = candles[i].openTime;
      const d0 = Math.floor(t / DAY_MS) * DAY_MS;
      const dow = (Math.floor(t / DAY_MS) + 4) % 7; // 0=Sun .. 6=Sat (1970-01-01 = Thu)
      const wk = d0 - ((dow + 6) % 7) * DAY_MS;
      if (wk !== curWeek) { curWeek = wk; wo = candles[i].open; }
      weekOpen[i] = wo;
    }
  }
  // Asian range per UTC day from candles opening 00:00-06:59 UTC only
  // (complete before any London decision bar, hence causal there).
  const asianByDay = new Map();
  for (const c of candles) {
    const d0 = Math.floor(c.openTime / DAY_MS) * DAY_MS;
    const hour = Math.floor((c.openTime - d0) / 3600000);
    if (hour >= 7) continue;
    const cur = asianByDay.get(d0) || { hi: -Infinity, lo: Infinity, count: 0 };
    cur.hi = Math.max(cur.hi, c.high); cur.lo = Math.min(cur.lo, c.low); cur.count++;
    asianByDay.set(d0, cur);
  }
  const adx14 = adx(candles, 14);
  return {
    tfMs, closes, atr14,
    ema12: ema(closes, 12), ema20: ema(closes, 20), ema21: ema(closes, 21),
    ema26: ema(closes, 26), ema50: ema(closes, 50), ema200: ema(closes, 200),
    rsi2: rsi(closes, 2), rsi14: rsi(closes, 14),
    bbMid, bbSd, vwap, dayCount, weekOpen, asianByDay,
    adx: adx14.adx, plusDI: adx14.plusDI, minusDI: adx14.minusDI,
    atrPct500: rollingPercentile(atr14, 500),
    donchianCache: new Map(),
  };
}

// Donchian channel of the N bars BEFORE bar i: {upper[i], lower[i]}.
export function donchianPrev(bundle, candles, period) {
  if (bundle.donchianCache.has(period)) return bundle.donchianCache.get(period);
  const n = candles.length;
  const upper = new Array(n).fill(null), lower = new Array(n).fill(null);
  for (let i = period; i < n; i++) {
    let hi = -Infinity, lo = Infinity;
    for (let j = i - period; j < i; j++) {
      if (candles[j].high > hi) hi = candles[j].high;
      if (candles[j].low < lo) lo = candles[j].low;
    }
    upper[i] = hi; lower[i] = lo;
  }
  const out = { upper, lower };
  bundle.donchianCache.set(period, out);
  return out;
}

// ---------- generic signal maker ----------
// targetSpec: {kind:"R", r} | {kind:"partial"} | {kind:"price", price}
// stopSpec: {kind:"price", price} | {kind:"atrMult", mult} (entry-based)
export function makeSignal(candles, bundle, { stream, familyId, configId, decisionIdx, side, stopSpec, targetSpec, maxRiskAtr = null }) {
  const n = candles.length;
  const tfMs = bundle.tfMs;
  const timeStop = timeStopFor(tfMs);
  const entryIdx = decisionIdx + 1;
  if (decisionIdx < 0 || entryIdx + timeStop >= n) return null;
  const atrD = bundle.atr14[decisionIdx];
  if (atrD === null || atrD === undefined || !(atrD > 0)) return null;
  const entry = candles[entryIdx].open;
  const stopPrice = stopSpec.kind === "atrMult" ? entry - side * stopSpec.mult * atrD : stopSpec.price;
  if (side === 1 ? entry <= stopPrice : entry >= stopPrice) return null;
  const risk = Math.abs(entry - stopPrice);
  if (!(risk > 0) || risk < 0.3 * atrD) return null; // min-risk guard
  if (maxRiskAtr !== null && risk > maxRiskAtr * atrD) return null;
  let t = null, targetR = null;
  if (targetSpec.kind === "partial") {
    t = partialSpread(candles, { entryIdx, side, stopPrice, timeStop, spread: SPREAD_PRIMARY, minRisk: 0.3 * atrD });
    targetR = 2;
  } else {
    if (targetSpec.kind === "price") {
      targetR = (side * (targetSpec.price - entry)) / risk;
      if (!(targetR > 0)) return null;
    } else targetR = targetSpec.r;
    t = bracketSpread(candles, { entryIdx, side, stopPrice, targetR, timeStop, spread: SPREAD_PRIMARY, minRisk: 0.3 * atrD });
  }
  if (!t) return null;
  const entryTime = candles[entryIdx].openTime;
  const exitTime = candles[t.exitIdx].openTime;
  return {
    stream, id: `${stream}:${configId}:${decisionIdx}:${side}`,
    candId: `${stream}-${decisionIdx}-${side}`, side,
    decisionTime: candles[decisionIdx].openTime,
    entryTime, entryIdx, exitTime, exitIdx: t.exitIdx,
    labelEndTime: candles[entryIdx + timeStop].openTime + tfMs,
    p: null, pRank: null, tfMs, configId, familyId, targetR,
    o: { r: t.r, grossR: t.grossR, risk: t.risk, win: t.r > 0, targetHit: t.targetHit, reason: t.reason, entryTime, exitTime, entryIdx, exitIdx: t.exitIdx },
  };
}

function dedupeByEntry(signals) {
  const seen = new Set();
  const out = [];
  for (const s of signals) {
    const k = `${s.entryIdx}:${s.side}`;
    if (seen.has(k)) continue;
    seen.add(k); out.push(s);
  }
  return out;
}

// Retest scanner shared by Donchian / Asian: after a breakout bar b in
// direction `side` beyond `edge`, find the first bar j in (b+1..b+W)
// that touches the edge and closes back beyond it (retest holds).
// A touch-bar closing through the edge aborts the setup (failed break).
function findRetest(candles, b, side, edge, window) {
  const end = Math.min(candles.length - 2, b + window);
  for (let j = b + 1; j <= end; j++) {
    const c = candles[j];
    if (side === 1) {
      if (c.low <= edge) return c.close >= edge ? j : -1;
    } else {
      if (c.high >= edge) return c.close <= edge ? j : -1;
    }
  }
  return -1;
}

// ---------- family builders ----------
function buildRsi(candles, B, cfg) {
  const signals = [];
  let triggers = 0;
  const rsiArr = cfg.params.period === 2 ? B.rsi2 : B.rsi14;
  for (let i = WARMUP_BARS; i < candles.length; i++) {
    const v = rsiArr[i];
    if (v === null) continue;
    let side = 0;
    if (v < cfg.params.lo) side = 1;
    else if (v > cfg.params.hi) side = -1;
    if (!side) continue;
    if (cfg.params.trendFilter) {
      if (side === 1 && !(candles[i].close > B.ema200[i])) continue;
      if (side === -1 && !(candles[i].close < B.ema200[i])) continue;
    }
    triggers++;
    const s = makeSignal(candles, B, {
      stream: cfg.stream, familyId: "MR-RSI", configId: cfg.configId, decisionIdx: i, side,
      stopSpec: { kind: "atrMult", mult: cfg.params.atrMult }, targetSpec: cfg.target,
    });
    if (s) signals.push(s);
  }
  return { signals, accounting: { triggers, signals: signals.length } };
}

function buildBb(candles, B, cfg) {
  const signals = [];
  let triggers = 0;
  const { k, buf } = cfg.params;
  for (let i = WARMUP_BARS; i < candles.length; i++) {
    if (B.bbMid[i] === null || B.bbSd[i] === null || B.atr14[i] === null) continue;
    const upper = B.bbMid[i] + k * B.bbSd[i];
    const lower = B.bbMid[i] - k * B.bbSd[i];
    const c = candles[i];
    let side = 0, stopPrice = null;
    if (c.close > upper) { side = -1; stopPrice = Math.max(c.high, upper) + buf * B.atr14[i]; }
    else if (c.close < lower) { side = 1; stopPrice = Math.min(c.low, lower) - buf * B.atr14[i]; }
    if (!side) continue;
    triggers++;
    const targetSpec = cfg.target.kind === "mid" ? { kind: "price", price: B.bbMid[i] } : cfg.target;
    const s = makeSignal(candles, B, {
      stream: cfg.stream, familyId: "MR-BB", configId: cfg.configId, decisionIdx: i, side,
      stopSpec: { kind: "price", price: stopPrice }, targetSpec,
    });
    if (s) signals.push(s);
  }
  return { signals, accounting: { triggers, signals: signals.length } };
}

function buildVwap(candles, B, cfg) {
  const signals = [];
  let triggers = 0;
  const { k } = cfg.params;
  for (let i = WARMUP_BARS; i < candles.length; i++) {
    if (B.vwap[i] === null || B.atr14[i] === null) continue;
    const dev = candles[i].close - B.vwap[i];
    let side = 0, stopPrice = null;
    if (dev >= k * B.atr14[i]) { side = -1; stopPrice = candles[i].high + 1.0 * B.atr14[i]; }
    else if (dev <= -k * B.atr14[i]) { side = 1; stopPrice = candles[i].low - 1.0 * B.atr14[i]; }
    if (!side) continue;
    triggers++;
    const targetSpec = cfg.target.kind === "vwap" ? { kind: "price", price: B.vwap[i] } : cfg.target;
    const s = makeSignal(candles, B, {
      stream: cfg.stream, familyId: "MR-VWAP", configId: cfg.configId, decisionIdx: i, side,
      stopSpec: { kind: "price", price: stopPrice }, targetSpec,
    });
    if (s) signals.push(s);
  }
  return { signals, accounting: { triggers, signals: signals.length } };
}

function buildDonchian(candles, B, cfg) {
  const signals = [];
  let triggers = 0;
  const { upper, lower } = donchianPrev(B, candles, cfg.params.period);
  for (let i = WARMUP_BARS; i < candles.length; i++) {
    if (upper[i] === null) continue;
    let side = 0, edge = null;
    if (candles[i].close > upper[i] && candles[i - 1].close <= upper[i]) { side = 1; edge = upper[i]; }
    else if (candles[i].close < lower[i] && candles[i - 1].close >= lower[i]) { side = -1; edge = lower[i]; }
    if (!side) continue;
    triggers++;
    const j = findRetest(candles, i, side, edge, 12);
    if (j < 0) continue;
    const atrJ = B.atr14[j];
    if (atrJ === null) continue;
    const stopPrice = side === 1 ? candles[j].low - 0.1 * atrJ : candles[j].high + 0.1 * atrJ;
    const s = makeSignal(candles, B, {
      stream: cfg.stream, familyId: "RANGE-DONCHIAN", configId: cfg.configId, decisionIdx: j, side,
      stopSpec: { kind: "price", price: stopPrice }, targetSpec: cfg.target,
    });
    if (s) signals.push(s);
  }
  const dd = dedupeByEntry(signals);
  return { signals: dd, accounting: { triggers, signals: dd.length } };
}

function buildAsian(candles, B, cfg) {
  const signals = [];
  let triggers = 0;
  const { breakType, retestWindow } = cfg.params;
  const usedDaySide = new Set();
  for (let i = WARMUP_BARS; i < candles.length; i++) {
    const c = candles[i];
    const d0 = Math.floor(c.openTime / DAY_MS) * DAY_MS;
    const hour = Math.floor((c.openTime - d0) / 3600000);
    if (hour < 7 || hour >= 12) continue; // London breakout window 07-12 UTC
    const asian = B.asianByDay.get(d0);
    if (!asian || asian.count < 5) continue;
    let side = 0, edge = null;
    const longBreak = breakType === "close" ? c.close > asian.hi : c.high > asian.hi;
    const shortBreak = breakType === "close" ? c.close < asian.lo : c.low < asian.lo;
    if (longBreak) { side = 1; edge = asian.hi; }
    else if (shortBreak) { side = -1; edge = asian.lo; }
    if (!side) continue;
    const key = `${d0}:${side}`;
    if (usedDaySide.has(key)) continue;
    usedDaySide.add(key);
    triggers++;
    const j = findRetest(candles, i, side, edge, retestWindow);
    if (j < 0) continue;
    const atrJ = B.atr14[j];
    if (atrJ === null) continue;
    const stopPrice = side === 1 ? edge - 0.1 * atrJ : edge + 0.1 * atrJ;
    const s = makeSignal(candles, B, {
      stream: cfg.stream, familyId: "RANGE-ASIAN", configId: cfg.configId, decisionIdx: j, side,
      stopSpec: { kind: "price", price: stopPrice }, targetSpec: cfg.target,
    });
    if (s) signals.push(s);
  }
  const dd = dedupeByEntry(signals);
  return { signals: dd, accounting: { triggers, signals: dd.length } };
}

// Two-bar pullback-continuation shared by MOM-EMA and MOM-WEEKLY:
// bar p=i-1 dips into the EMA zone (within 0.25 ATR, closes held),
// bar i closes beyond p's extreme in the trend/bias direction.
function pullbackContinuation(candles, B, i, side, emaArr) {
  const p = i - 1;
  if (p < 1 || B.atr14[p] === null || emaArr[p] === null || emaArr[i] === null) return null;
  const atrP = B.atr14[p];
  const cp = candles[p], ci = candles[i];
  if (side === 1) {
    if (!(cp.low <= emaArr[p] + 0.25 * atrP && cp.close >= emaArr[p] - 0.25 * atrP)) return null;
    if (!(ci.close > cp.high && ci.close > emaArr[i])) return null;
    return Math.min(cp.low, ci.low);
  }
  if (!(cp.high >= emaArr[p] - 0.25 * atrP && cp.close <= emaArr[p] + 0.25 * atrP)) return null;
  if (!(ci.close < cp.low && ci.close < emaArr[i])) return null;
  return Math.max(cp.high, ci.high);
}

function buildEma(candles, B, cfg) {
  const signals = [];
  let triggers = 0;
  const fast = cfg.params.pair[0] === 20 ? B.ema20 : B.ema12;
  const slow = cfg.params.pair[0] === 20 ? B.ema50 : B.ema26;
  for (let i = WARMUP_BARS; i < candles.length; i++) {
    if (fast[i] === null || slow[i] === null || fast[i - 5] === null || B.atr14[i] === null) continue;
    let side = 0;
    if (fast[i] > slow[i] && fast[i] > fast[i - 5]) side = 1;
    else if (fast[i] < slow[i] && fast[i] < fast[i - 5]) side = -1;
    if (!side) continue;
    const extreme = pullbackContinuation(candles, B, i, side, fast);
    if (extreme === null) continue;
    triggers++;
    const stopPrice = side === 1 ? extreme - 0.1 * B.atr14[i] : extreme + 0.1 * B.atr14[i];
    const s = makeSignal(candles, B, {
      stream: cfg.stream, familyId: "MOM-EMA", configId: cfg.configId, decisionIdx: i, side,
      stopSpec: { kind: "price", price: stopPrice }, targetSpec: cfg.target,
    });
    if (s) signals.push(s);
  }
  return { signals, accounting: { triggers, signals: signals.length } };
}

function buildAdx(candles, B, cfg) {
  const signals = [];
  let triggers = 0;
  const { upper, lower } = donchianPrev(B, candles, 20);
  for (let i = WARMUP_BARS; i < candles.length; i++) {
    if (B.adx[i] === null || B.adx[i] <= cfg.params.thr || upper[i] === null) continue;
    let side = 0;
    if (B.plusDI[i] > B.minusDI[i] && candles[i].close > upper[i] && candles[i - 1].close <= upper[i]) side = 1;
    else if (B.minusDI[i] > B.plusDI[i] && candles[i].close < lower[i] && candles[i - 1].close >= lower[i]) side = -1;
    if (!side) continue;
    triggers++;
    const s = makeSignal(candles, B, {
      stream: cfg.stream, familyId: "MOM-ADX", configId: cfg.configId, decisionIdx: i, side,
      stopSpec: { kind: "atrMult", mult: cfg.params.atrMult }, targetSpec: cfg.target,
    });
    if (s) signals.push(s);
  }
  return { signals, accounting: { triggers, signals: signals.length } };
}

function buildWeekly(candles, B, cfg) {
  const signals = [];
  let triggers = 0;
  for (let i = WARMUP_BARS; i < candles.length; i++) {
    if (B.weekOpen[i] === null || B.atr14[i] === null) continue;
    const close = candles[i].close;
    if (close === B.weekOpen[i]) continue;
    const side = close > B.weekOpen[i] ? 1 : -1;
    if (cfg.params.confirm) {
      if (side === 1 && !(close > candles[i].open)) continue;
      if (side === -1 && !(close < candles[i].open)) continue;
    }
    const extreme = pullbackContinuation(candles, B, i, side, B.ema21);
    if (extreme === null) continue;
    triggers++;
    const stopPrice = side === 1 ? extreme - 0.1 * B.atr14[i] : extreme + 0.1 * B.atr14[i];
    const s = makeSignal(candles, B, {
      stream: cfg.stream, familyId: "MOM-WEEKLY", configId: cfg.configId, decisionIdx: i, side,
      stopSpec: { kind: "price", price: stopPrice }, targetSpec: cfg.target,
    });
    if (s) signals.push(s);
  }
  return { signals, accounting: { triggers, signals: signals.length } };
}

function buildVolCompress(candles, B, cfg) {
  const signals = [];
  let triggers = 0;
  const n = candles.length;
  const range = candles.map((c) => c.high - c.low);
  const isInside = (j) => j >= 1 && candles[j].high <= candles[j - 1].high && candles[j].low >= candles[j - 1].low;
  for (let i = WARMUP_BARS; i < n; i++) {
    if (B.atrPct500[i] >= cfg.params.pct) continue;
    let rangeHi = null, rangeLo = null;
    // NR7: narrowest range of the last 7 bars (incl. current)
    let nr7 = i >= 6;
    if (nr7) for (let j = i - 6; j < i; j++) if (range[j] <= range[i]) { nr7 = false; break; }
    if (nr7) { rangeHi = candles[i].high; rangeLo = candles[i].low; }
    // Inside-bar chain >= 2 ending at i: range = mother bar range
    if (isInside(i) && isInside(i - 1)) {
      let start = i - 1;
      while (start - 1 >= 1 && isInside(start - 1)) start--;
      const mother = start - 1;
      if (mother >= 0) {
        if (rangeHi === null) { rangeHi = candles[mother].high; rangeLo = candles[mother].low; }
        else { rangeHi = Math.max(rangeHi, candles[mother].high); rangeLo = Math.min(rangeLo, candles[mother].low); }
      }
    }
    if (rangeHi === null) continue;
    triggers++;
    // Breakout: first close beyond the compression range within 6 bars
    let j = -1, side = 0;
    for (let b = i + 1; b <= Math.min(n - 2, i + 6); b++) {
      if (candles[b].close > rangeHi) { j = b; side = 1; break; }
      if (candles[b].close < rangeLo) { j = b; side = -1; break; }
    }
    if (j < 0) continue;
    const atrJ = B.atr14[j];
    if (atrJ === null) continue;
    const stopPrice = side === 1 ? rangeLo - 0.1 * atrJ : rangeHi + 0.1 * atrJ;
    const s = makeSignal(candles, B, {
      stream: cfg.stream, familyId: "VOL-COMPRESS", configId: cfg.configId, decisionIdx: j, side,
      stopSpec: { kind: "price", price: stopPrice }, targetSpec: cfg.target, maxRiskAtr: 2,
    });
    if (s) signals.push(s);
  }
  const dd = dedupeByEntry(signals);
  return { signals: dd, accounting: { triggers, signals: dd.length } };
}

// ---------- family definitions & grids (predeclared) ----------
const T_R = (r) => ({ kind: "R", r });
const TARGETS_STD = [T_R(1), T_R(1.5), T_R(2), { kind: "partial" }];
const targetLabel = (t) => (t.kind === "R" ? `${t.r}R` : t.kind === "partial" ? "partialBE" : t.kind);

function configsRsi(stream) {
  const out = [];
  const pairs = [[5, 95], [10, 90], [15, 85]];
  for (const [lo, hi] of pairs) for (const atrMult of [0.75, 1.0, 1.5]) for (const trendFilter of [false, true]) for (const target of TARGETS_STD) {
    out.push({ stream, configId: `RSI2_${lo}-${hi}_atr${atrMult}_tf${trendFilter ? 1 : 0}_${targetLabel(target)}`, params: { period: 2, lo, hi, atrMult, trendFilter }, target });
  }
  for (const atrMult of [0.75, 1.0, 1.5]) for (const trendFilter of [false, true]) for (const target of TARGETS_STD) {
    out.push({ stream, configId: `RSI14_30-70_atr${atrMult}_tf${trendFilter ? 1 : 0}_${targetLabel(target)}`, params: { period: 14, lo: 30, hi: 70, atrMult, trendFilter }, target });
  }
  return out;
}
function configsBb(stream) {
  const out = [];
  const targets = [{ kind: "mid" }, T_R(1), T_R(1.5), T_R(2), { kind: "partial" }];
  for (const k of [1.8, 2.0, 2.2]) for (const buf of [0.1, 0.25]) for (const target of targets) {
    out.push({ stream, configId: `BB20_k${k}_buf${buf}_${targetLabel(target)}`, params: { k, buf }, target });
  }
  return out;
}
function configsVwap(stream) {
  const out = [];
  const targets = [{ kind: "vwap" }, T_R(1), T_R(1.5), { kind: "partial" }];
  for (const k of [1.5, 2.0, 2.5]) for (const target of targets) {
    out.push({ stream, configId: `VWAP_k${k}_${targetLabel(target)}`, params: { k }, target });
  }
  return out;
}
function configsDonchian(stream) {
  const out = [];
  for (const period of [20, 30, 55]) for (const target of TARGETS_STD) {
    out.push({ stream, configId: `DON${period}_retest12_${targetLabel(target)}`, params: { period }, target });
  }
  return out;
}
function configsAsian(stream) {
  const out = [];
  for (const breakType of ["close", "wick"]) for (const retestWindow of [6, 12]) for (const target of TARGETS_STD) {
    out.push({ stream, configId: `ASIA_${breakType}_retest${retestWindow}_${targetLabel(target)}`, params: { breakType, retestWindow }, target });
  }
  return out;
}
function configsEma(stream) {
  const out = [];
  for (const pair of [[20, 50], [12, 26]]) for (const target of TARGETS_STD) {
    out.push({ stream, configId: `EMA${pair[0]}-${pair[1]}_pullback_${targetLabel(target)}`, params: { pair }, target });
  }
  return out;
}
function configsAdx(stream) {
  const out = [];
  for (const thr of [20, 25, 30]) for (const atrMult of [1.0, 1.5, 2.0]) for (const target of TARGETS_STD) {
    out.push({ stream, configId: `ADX14_thr${thr}_atr${atrMult}_${targetLabel(target)}`, params: { thr, atrMult }, target });
  }
  return out;
}
function configsWeekly(stream) {
  const out = [];
  for (const confirm of [false, true]) for (const target of TARGETS_STD) {
    out.push({ stream, configId: `WEEKLY_ema21_confirm${confirm ? 1 : 0}_${targetLabel(target)}`, params: { confirm }, target });
  }
  return out;
}
function configsVol(stream) {
  const out = [];
  for (const pct of [0.2, 0.3, 0.4]) for (const target of TARGETS_STD) {
    out.push({ stream, configId: `VOLCOMP_pct${pct}_${targetLabel(target)}`, params: { pct }, target });
  }
  return out;
}

export const FAMILY_DEFS = [
  { familyId: "MR-RSI", name: "RSI extreme fade", stream1h: "RSI1", stream4h: "RSI4", tfs: [TF_1H, TF_4H], configs: configsRsi, build: buildRsi,
    spec: "RSI(2) fade (long <lo, short >hi; pairs 5/95, 10/90, 15/85) and RSI(14) 30/70 variant; entry-based ATR stop (0.75/1.0/1.5 x ATR14); optional EMA200-side trend filter; targets 1R/1.5R/2R/partialBE." },
  { familyId: "MR-BB", name: "Bollinger band fade", stream1h: "BB1", stream4h: "BB4", tfs: [TF_1H, TF_4H], configs: configsBb, build: buildBb,
    spec: "Close beyond Bollinger(20,k) band (k 1.8/2.0/2.2) fades toward the mean; stop beyond the band extreme (candle extreme past the band) + 0.1/0.25 ATR; targets mid-band (R multiple recorded), 1R/1.5R/2R/partialBE." },
  { familyId: "MR-VWAP", name: "Daily VWAP deviation reversion", stream1h: "VWAP1", stream4h: null, tfs: [TF_1H], configs: configsVwap, build: buildVwap,
    spec: "|close - daily VWAP| >= k*ATR (k 1.5/2/2.5, VWAP resets 00:00 UTC, causal) fades toward VWAP; stop 1 ATR beyond the decision candle extreme; targets VWAP (R recorded), 1R/1.5R/partialBE." },
  { familyId: "RANGE-DONCHIAN", name: "Donchian breakout-retest", stream1h: "DON1", stream4h: null, tfs: [TF_1H], configs: configsDonchian, build: buildDonchian,
    spec: "Fresh close beyond Donchian(N) channel of prior N bars (N 20/30/55); entry after a retest of the channel edge within 12 bars that closes back beyond the edge; stop beyond retest extreme + 0.1 ATR." },
  { familyId: "RANGE-ASIAN", name: "Asian range London breakout-retest", stream1h: "ASIA1", stream4h: null, tfs: [TF_1H], configs: configsAsian, build: buildAsian,
    spec: "Asian range 00:00-07:00 UTC high/low (>=5 asian candles); first London (07-12 UTC) breakout per side per day (close or wick variant); retest entry within 6/12 bars; stop beyond range edge + 0.1 ATR." },
  { familyId: "MOM-EMA", name: "EMA pullback continuation", stream1h: "EMA1", stream4h: "EMA4", tfs: [TF_1H, TF_4H], configs: configsEma, build: buildEma,
    spec: "Trend = fast EMA vs slow EMA plus fast-EMA 5-bar slope (pairs 20/50, 12/26); pullback bar dips into the fast-EMA zone (within 0.25 ATR, close held), continuation bar closes beyond the pullback extreme and the fast EMA; stop beyond pullback extreme + 0.1 ATR." },
  { familyId: "MOM-ADX", name: "ADX breakout", stream1h: "ADX1", stream4h: null, tfs: [TF_1H], configs: configsAdx, build: buildAdx,
    spec: "ADX(14) > 20/25/30 with +DI/-DI direction; fresh close beyond the prior 20-bar high/low in the ADX direction; entry-based ATR stop (1.0/1.5/2.0 x ATR14)." },
  { familyId: "MOM-WEEKLY", name: "Weekly-open bias EMA21 pullback", stream1h: "WK1", stream4h: null, tfs: [TF_1H], configs: configsWeekly, build: buildWeekly,
    spec: "Bias side = price vs week open (Mon 00:00 UTC); EMA21 pullback-continuation in the bias direction (same two-bar rule as MOM-EMA); optional confirmation candle (close vs its open in bias direction); stop beyond pullback extreme + 0.1 ATR." },
  { familyId: "VOL-COMPRESS", name: "Volatility-compression breakout", stream1h: "VOL1", stream4h: "VOL4", tfs: [TF_1H, TF_4H], configs: configsVol, build: buildVolCompress,
    spec: "Compression = NR7 or inside-bar chain >=2 (mother-bar range) with ATR14 percentile (trailing 500) < 0.2/0.3/0.4; first close beyond the compression range within 6 bars enters; stop beyond the opposite range edge + 0.1 ATR; skip when risk > 2 ATR." },
];

// One row per (family, timeframe): {rowId, familyId, name, stream, tfMs, def}
export function familyRows() {
  const rows = [];
  for (const def of FAMILY_DEFS) {
    for (const tfMs of def.tfs) {
      const stream = tfMs === TF_1H ? def.stream1h : def.stream4h;
      rows.push({ rowId: `${def.familyId}-${tfMs === TF_1H ? "1h" : "4h"}`, familyId: def.familyId, name: def.name, stream, tfMs, def });
    }
  }
  return rows;
}

export function buildFamilySignals(row, candles, bundle, config) {
  return row.def.build(candles, bundle, config);
}

// ---------- v11 stack engine (mixed streams, explicit priority) ----------
export function dedupeSignalsV11(signals, priorityOrder) {
  const rankOf = (s) => {
    const i = priorityOrder.indexOf(s.stream);
    return i === -1 ? priorityOrder.length + 100 : i;
  };
  const sorted = [...signals].sort((a, b) => a.entryTime - b.entryTime || rankOf(a) - rankOf(b));
  const clusters = [];
  // Search window pruning (semantics-preserving): signals arrive in
  // entryTime order, so a cluster whose anchor is >2h old can only
  // match via the 1h index rule, and only while future 1h entryIdx
  // values stay within 2 of its anchorIdx. Clusters failing both for
  // every future signal are skipped via searchStart.
  let searchStart = 0;
  let last1hIdx = -Infinity;
  for (const s of sorted) {
    if ((s.tfMs ?? TF_1H) === TF_1H) last1hIdx = Math.max(last1hIdx, s.entryIdx);
    while (searchStart < clusters.length) {
      const cl = clusters[searchStart];
      const timeDead = cl.anchorTime < s.entryTime - 2 * TF_1H;
      const idxDead = cl.anchorTfMs !== TF_1H || cl.anchorIdx < last1hIdx - 2;
      if (timeDead && idxDead) searchStart++;
      else break;
    }
    let joined = null;
    for (let ci = searchStart; ci < clusters.length; ci++) {
      const cl = clusters[ci];
      if (cl.side !== s.side) continue;
      const timeClose = Math.abs(s.entryTime - cl.anchorTime) <= 2 * TF_1H;
      const idxClose = (s.tfMs ?? TF_1H) === TF_1H && cl.anchorTfMs === TF_1H && Math.abs(s.entryIdx - cl.anchorIdx) <= 2;
      if (!timeClose && !idxClose) continue;
      const crossStream = cl.members.some((m) => m.stream !== s.stream);
      const sameCand = s.candId !== null && s.candId !== undefined && cl.members.some((m) => m.candId === s.candId);
      if (crossStream || sameCand) { joined = cl; break; }
    }
    if (joined) joined.members.push(s);
    else clusters.push({ side: s.side, anchorTime: s.entryTime, anchorIdx: s.entryIdx, anchorTfMs: s.tfMs ?? TF_1H, members: [s] });
  }
  const reps = [];
  let deduped = 0;
  for (const cl of clusters) {
    deduped += cl.members.length - 1;
    const rep = [...cl.members].sort((a, b) => (rankOf(a) - rankOf(b)) || (a.entryTime - b.entryTime))[0];
    reps.push({ ...rep, clusterSize: cl.members.length, clusterStreams: [...new Set(cl.members.map((m) => m.stream))] });
  }
  reps.sort((a, b) => a.entryTime - b.entryTime || rankOf(a) - rankOf(b));
  return { reps, deduped };
}

const META_STREAMS_V11 = ["S1", "S2", "S4"];
export function runStackV11(signals, { streams, taus = {}, priorityOrder = streams, concurrency = "b", riskFrac = 0.01, riskCap = 0.02 } = {}) {
  const streamSet = new Set(streams);
  const eligible = signals.filter((s) => {
    if (!streamSet.has(s.stream)) return false;
    if (META_STREAMS_V11.includes(s.stream)) {
      const tau = taus[s.stream];
      if (tau === undefined || tau === null) return false;
      return s.p !== null && s.p >= tau;
    }
    return true;
  });
  const { reps, deduped } = dedupeSignalsV11(eligible, priorityOrder);
  const trades = [];
  let skippedConcurrency = 0;
  for (const s of reps) {
    const t = s.entryTime;
    const open = trades.filter((tr) => tr.entryTime <= t && tr.exitTime >= t);
    let ok = false;
    if (concurrency === "a") ok = open.length === 0;
    else if (concurrency === "b") ok = open.length < 2 && !open.some((tr) => tr.stream === s.stream);
    else {
      const openRisk = open.reduce((sum, tr) => sum + tr.riskFrac, 0);
      ok = !open.some((tr) => tr.stream === s.stream) && openRisk + riskFrac <= riskCap + 1e-12;
    }
    if (!ok) { skippedConcurrency++; continue; }
    trades.push({ ...s, riskFrac });
  }
  trades.sort((a, b) => a.exitTime - b.exitTime || a.entryTime - b.entryTime);
  return { trades, deduped, skippedConcurrency, eligible: eligible.length };
}

export function statsV11(trades, { years = null, priorityOrder = null } = {}) {
  const st = statsV8(trades.map((t) => ({ o: t.o })));
  const streamsPresent = [...new Set(trades.map((t) => t.stream))];
  const ordered = priorityOrder ? streamsPresent.sort((a, b) => priorityOrder.indexOf(a) - priorityOrder.indexOf(b)) : streamsPresent.sort();
  const perStream = {};
  for (const id of ordered) {
    const sub = trades.filter((t) => t.stream === id);
    const s = statsV8(sub.map((t) => ({ o: t.o })));
    perStream[id] = {
      trades: s.trades, moneyWins: s.moneyWins, moneyRate: s.moneyRate,
      targetRate: s.targetRate, pf: s.pf, pfInfinite: !Number.isFinite(s.pf) && s.trades > 0,
      expR: s.expR, sumR: sub.reduce((sum, t) => sum + t.o.r, 0),
    };
  }
  return {
    ...st,
    pfInfinite: !Number.isFinite(st.pf) && st.trades > 0,
    winRate: st.moneyRate, winCI: st.moneyCI,
    sumR: trades.reduce((sum, t) => sum + t.o.r, 0),
    tradesPerYear: years ? st.trades / years : null,
    perStream,
  };
}

// Standalone trades for one stream's signals (own busy rule, v8 semantics).
export function standaloneTrades(signals) {
  const sorted = [...signals].sort((a, b) => a.entryTime - b.entryTime || a.decisionTime - b.decisionTime);
  const trades = [];
  let busyUntil = -Infinity;
  for (const s of sorted) {
    if (s.entryTime <= busyUntil) continue;
    trades.push(s);
    busyUntil = s.exitTime;
  }
  trades.sort((a, b) => a.exitTime - b.exitTime || a.entryTime - b.entryTime);
  return trades;
}

// Daily equity curve from executed trades (compounds in exit order at
// 1% risk, realized on the exit day) — same grid convention as
// stack-v10 streamEquityCurves, but takes trades directly so a
// concurrency-(b) stack curve is not distorted by re-applying a
// single-stream busy rule.
export function dailyCurveFromTrades(trades, { startMs, endMs }) {
  const days = [];
  for (let d = Math.floor(startMs / DAY_MS) * DAY_MS; d <= endMs; d += DAY_MS) days.push(d);
  const sorted = [...trades].sort((a, b) => a.exitTime - b.exitTime || a.entryTime - b.entryTime);
  const curve = [];
  let eq = 1, ti = 0;
  for (const d of days) {
    while (ti < sorted.length && sorted[ti].exitTime < d + DAY_MS) { eq *= 1 + 0.01 * sorted[ti].o.r; ti++; }
    curve.push(eq);
  }
  return { days, curve };
}
