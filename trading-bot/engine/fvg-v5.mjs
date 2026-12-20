// FVG deep-research engine (v5).
//
// Phase 1: enumerate every fair value gap, measure outcomes (touch / CE /
// fill / inverse-flip) and — the metric that matters — REACTION EDGE: bracket
// trades taken at first consequent-encroachment (CE, 50% midpoint) touch,
// conditional on FVG features, with a mirrored-zone PLACEBO control.
// Phase 2: strategy ablation around the gold ICT-A base (add/remove filters,
// entry depth, target geometry, IFVG, meta-filter).
//
// All detection is causal: an FVG formed at candle i uses candles i-2..i;
// swings/OBs/HTF bias use only information confirmed by candle i. Session
// gaps (market closures) break the 3-candle pattern: an FVG is skipped when
// any consecutive pair inside the pattern spans > maxGapMs.
//
// Paper trading only. Not financial advice.

import { atr, ema } from "./indicators.mjs";
import { prepare, sessionsAt } from "./ict-xau.mjs";
import { aggregateCandles } from "./aggregate.mjs";

export const GC_COSTS = { fee: 0.0002, slip: 0.0002 }; // per side, futures-style (BENCHMARK-ICT-XAU)
export const BTC_COSTS = { fee: 0.001, slip: 0.0005 }; // per side (BENCHMARK-ICT)

// ---------- FVG detection ----------
// Bullish (long) FVG at candle i: low[i] > high[i-2]; zone [high[i-2], low[i]].
// Bearish (short) FVG: high[i] < low[i-2]; zone [high[i], low[i-2]].
// CE (consequent encroachment) = zone midpoint.
export function detectFVG(candles, i, atrArr, minAtrMult = 0, maxGapMs = 2 * 3600_000) {
  if (i < 2) return null;
  if (candles[i].openTime - candles[i - 1].openTime > maxGapMs) return null; // session-gap skip
  if (candles[i - 1].openTime - candles[i - 2].openTime > maxGapMs) return null;
  const a = atrArr[i] || candles[i].close * 0.002;
  const c1 = candles[i - 2], c3 = candles[i];
  if (c3.low > c1.high && c3.low - c1.high >= minAtrMult * a) {
    const lo = c1.high, hi = c3.low;
    return { idx: i, side: 1, lo, hi, ce: (lo + hi) / 2, sizeAtr: (hi - lo) / a };
  }
  if (c3.high < c1.low && c1.low - c3.high >= minAtrMult * a) {
    const lo = c3.high, hi = c1.low;
    return { idx: i, side: -1, lo, hi, ce: (lo + hi) / 2, sizeAtr: (hi - lo) / a };
  }
  return null;
}

// Placebo zone: mirror the FVG zone across the formation close, same size,
// opposite side of price. Reaction trades on placebo zones use the mirrored
// (opposite) direction — if FVGs carry real information, FVG reaction edge
// should beat placebo reaction edge under identical mechanics.
export function placeboZone(fvg, formationClose) {
  const lo = 2 * formationClose - fvg.hi;
  const hi = 2 * formationClose - fvg.lo;
  return { idx: fvg.idx, side: -fvg.side, lo, hi, ce: (lo + hi) / 2, sizeAtr: fvg.sizeAtr, placebo: true };
}

// ---------- outcomes ----------
// First touch (price enters zone), first CE reach, first full fill (trades
// through far edge), first inverse flip (CLOSE fully beyond far edge — a
// wick through does NOT flip). Scans candles idx+1 .. idx+horizon.
export function fvgOutcomes(candles, zone, horizon = 50) {
  const { idx, side, lo, hi, ce } = zone;
  let touch = null, ceReach = null, fill = null, flip = null;
  const end = Math.min(candles.length - 1, idx + horizon);
  for (let j = idx + 1; j <= end; j++) {
    const c = candles[j];
    if (side === 1) {
      if (touch === null && c.low <= hi) touch = j;
      if (ceReach === null && c.low <= ce) ceReach = j;
      if (fill === null && c.low <= lo) fill = j;
      if (flip === null && c.close < lo) flip = j;
    } else {
      if (touch === null && c.high >= lo) touch = j;
      if (ceReach === null && c.high >= ce) ceReach = j;
      if (fill === null && c.high >= hi) fill = j;
      if (flip === null && c.close > hi) flip = j;
    }
    if (touch !== null && ceReach !== null && fill !== null && flip !== null) break;
  }
  return { touch, ceReach, fill, flip };
}

// ---------- bracket trade simulator ----------
// Entry fills at open[entryIdx] with slippage against the trader; fees are
// charged per side on notional and converted into R. Stop assumed first
// when stop and target touch in the same candle (conservative). R is the
// entry-to-stop distance on the slipped entry price.
export function bracketTrade(candles, { entryIdx, side, stopPrice, targetR = null, targetPrice = null, timeStop = 24, costs = GC_COSTS, minRisk = 0 }) {
  if (entryIdx < 0 || entryIdx >= candles.length) return null;
  const rawEntry = candles[entryIdx].open;
  const entry = side === 1 ? rawEntry * (1 + costs.slip) : rawEntry * (1 - costs.slip);
  if (side === 1 ? entry <= stopPrice : entry >= stopPrice) return null; // entry already beyond stop: no trade
  const risk = Math.abs(entry - stopPrice);
  if (!(risk > 0) || risk < minRisk) return null; // minRisk guards tiny-R cost explosion
  const target = targetPrice !== null ? targetPrice : entry + side * targetR * risk;
  const end = Math.min(candles.length - 1, entryIdx + timeStop);
  let exitPrice = null, exitIdx = end, reason = "time";
  for (let j = entryIdx; j <= end; j++) {
    const c = candles[j];
    const hitStop = side === 1 ? c.low <= stopPrice : c.high >= stopPrice;
    const hitTarget = side === 1 ? c.high >= target : c.low <= target;
    if (hitStop) { exitPrice = stopPrice; exitIdx = j; reason = "stop"; break; } // SL-first
    if (hitTarget) { exitPrice = target; exitIdx = j; reason = "target"; break; }
    if (j === end) { exitPrice = c.close; exitIdx = j; }
  }
  const exit = side === 1 ? exitPrice * (1 - costs.slip) : exitPrice * (1 + costs.slip);
  const fees = costs.fee * (entry + exit);
  const r = (side * (exit - entry) - fees) / risk;
  return { entryIdx, exitIdx, side, entry, stopPrice, target, exit, r, win: r > 0, reason };
}

// Reaction trade at first CE touch: enter next open after the CE-touch
// candle, stop beyond the far zone edge + 0.1*ATR.
export function ceReactionTrade(candles, zone, atrArr, { targetR = 1.5, timeStop = 24, horizon = 50, costs = GC_COSTS } = {}) {
  const out = fvgOutcomes(candles, zone, horizon);
  if (out.ceReach === null) return null;
  const entryIdx = out.ceReach + 1;
  if (entryIdx + timeStop >= candles.length) return null; // censored: needs full outcome window
  const a = atrArr[out.ceReach] || candles[out.ceReach].close * 0.002;
  const stopPrice = zone.side === 1 ? zone.lo - 0.1 * a : zone.hi + 0.1 * a;
  const t = bracketTrade(candles, { entryIdx, side: zone.side, stopPrice, targetR, timeStop, costs, minRisk: 0.3 * a });
  if (!t) return null;
  return { ...t, formIdx: zone.idx, ceIdx: out.ceReach, zone };
}

// ---------- context: features per FVG ----------
function htfBiasSeries(candles) {
  // 4h EMA50 slope (+1/-1/0), mapped causally: value at 1h candle i uses
  // only 4h buckets that closed at or before candle i's open.
  const h4 = aggregateCandles(candles, 4);
  const closes = h4.map((c) => c.close);
  const e = ema(closes, 50);
  const slope = h4.map((c, k) => {
    if (k < 3 || e[k] == null || e[k - 3] == null) return 0;
    return Math.sign(e[k] - e[k - 3]);
  });
  const out = new Array(candles.length).fill(0);
  let p = 0;
  for (let i = 0; i < candles.length; i++) {
    while (p + 1 < h4.length && h4[p + 1].openTime + 4 * 3600_000 <= candles[i].openTime) p++;
    out[i] = h4.length && h4[p].openTime + 4 * 3600_000 <= candles[i].openTime ? slope[p] : 0;
  }
  return out;
}

export function buildFvgContext(candles, { minAtrMult = 0, dispK = 1.5, maxGapMs = 2 * 3600_000 } = {}) {
  const ctx = prepare(candles, { dispK, fvgMinAtr: 0, fractalN: 2 });
  const atrArr = ctx.atrArr;
  const htf = htfBiasSeries(candles);

  // Order-block zones from displacement BOS events.
  const obs = [];
  for (const bos of ctx.bosEvents) {
    if (!bos.displacement) continue;
    const ob = ctx.orderBlock(bos);
    if (ob) obs.push({ idx: bos.idx, side: bos.side === "long" ? 1 : -1, lo: ob.lo, hi: ob.hi });
  }
  const bosByIdx = new Map();
  for (const b of ctx.bosEvents) bosByIdx.set(b.idx, b);

  // Confirmed swing high/low in force at i (for dealing-range position).
  const sortedSwings = [...ctx.swings].sort((a, b) => a.confirmedAt - b.confirmedAt);
  function dealingRangeAt(i) {
    let sh = null, sl = null;
    for (const s of sortedSwings) {
      if (s.confirmedAt > i) break;
      if (s.type === "high") sh = s.price; else sl = s.price;
    }
    return sh !== null && sl !== null && sh > sl ? { sh, sl, eq: (sh + sl) / 2 } : null;
  }

  const fvgs = [];
  for (let i = 2; i < candles.length; i++) {
    const f = detectFVG(candles, i, atrArr, minAtrMult, maxGapMs);
    if (!f) continue;
    const a = atrArr[i] || candles[i].close * 0.002;
    const mid = candles[i - 1];
    const midBody = (mid.close - mid.open) * f.side;
    const displacement = midBody >= dispK * a;
    const bosHere = bosByIdx.get(i) || bosByIdx.get(i - 1);
    const bosLinked = !!bosHere && (bosHere.side === "long" ? 1 : -1) === f.side;
    const mssLinked = bosLinked && !!bosHere.mss;
    const sess = sessionsAt(candles[i].openTime);
    const session = sess.killzone ? "killzone" : (sess.asian ? "asian" : "other");
    const dr = dealingRangeAt(i);
    const inDiscount = dr ? (f.side === 1 ? f.ce < dr.eq : f.ce > dr.eq) : null; // favourable half for the trade direction
    const obOverlap = obs.some((o) => o.side === f.side && o.idx <= i && i - o.idx <= 30 && o.lo <= f.hi && f.lo <= o.hi);
    // BPR: an opposite FVG formed in the prior 24 candles overlaps this zone.
    let bpr = false;
    for (let k = fvgs.length - 1; k >= 0 && fvgs[k].idx >= i - 24; k--) {
      const o = fvgs[k];
      if (o.side !== f.side && o.lo <= f.hi && f.lo <= o.hi) { bpr = true; break; }
    }
    // Sweep before formation (ICT-A chain): latest genuine same-side sweep in
    // [i-14, i-2]. Sweeps printed by displacement candles themselves (the
    // leg's own wick crossing a round level) are excluded, matching
    // ict-xau's anchorSweep; the sweep must precede the MSS candle (i-1).
    let sweep = null, sweepSession = null;
    for (const s of ctx.sweeps) {
      if (s.idx >= i - 1) break;
      if (s.idx < i - 14 || (s.side === "long" ? 1 : -1) !== f.side) continue;
      const sa = atrArr[s.idx] || a;
      const sBody = (candles[s.idx].close - candles[s.idx].open) * f.side;
      if (sBody >= dispK * sa) continue; // displacement candle's own sweep: not a pre-reversal grab
      sweep = s;
      if (!s.pool.round) sweepSession = s; // session/prior-day/equal pools only (round $10 sweeps are near-ubiquitous)
    }
    // ICT-A dealing-range discount: range = sweep extreme -> displacement
    // extreme (leg high/low from sweep candle to formation candle); the FVG
    // midpoint must sit in the favourable half.
    let chainDiscount = null;
    if (sweep) {
      let legHi = -Infinity, legLo = Infinity;
      for (let k = sweep.idx; k <= i; k++) { legHi = Math.max(legHi, candles[k].high); legLo = Math.min(legLo, candles[k].low); }
      const mid = (legHi + legLo) / 2;
      chainDiscount = f.side === 1 ? f.ce < mid : f.ce > mid;
    }
    fvgs.push({
      ...f,
      displacement, bosLinked, mssLinked,
      session, killzone: !!sess.killzone,
      htfBias: htf[i], htfAligned: htf[i] === f.side,
      inDiscount, obOverlap, bpr,
      sweepBefore: !!sweep, sweepExtreme: sweep ? sweep.extreme : null, sweepIdx: sweep ? sweep.idx : null,
      sweepSession: !!sweepSession, sweepPoolKind: sweep ? sweep.pool.kind : null,
      chainDiscount,
      atr: a,
      sizeBand: f.sizeAtr < 0.25 ? "<0.25" : f.sizeAtr < 0.5 ? "0.25-0.5" : f.sizeAtr <= 1 ? "0.5-1" : ">1",
    });
  }
  return { ctx, atrArr, fvgs, obs, htf };
}

// ---------- Phase 2 candidate generation ----------
// Entry-depth touch: first candle after formation reaching the entry level
// (edge = near zone edge, ce = midpoint, fill = far edge) within maxAge.
export function entryTouchIdx(candles, fvg, depth, maxAge = 20) {
  const level = depth === "edge" ? (fvg.side === 1 ? fvg.hi : fvg.lo)
    : depth === "fill" ? (fvg.side === 1 ? fvg.lo : fvg.hi)
    : fvg.ce;
  const end = Math.min(candles.length - 1, fvg.idx + maxAge);
  for (let j = fvg.idx + 1; j <= end; j++) {
    const c = candles[j];
    if (fvg.side === 1 ? c.low <= level : c.high >= level) return j;
  }
  return null;
}

// Opposing-liquidity target: nearest pool level beyond entry in trade
// direction (from pools known at formation). Returns null when none/too close.
export function opposingTarget(ctx, fvg, entryPrice, minR, risk) {
  const pools = ctx.poolsAt(fvg.idx);
  let best = null;
  for (const p of pools) {
    if (fvg.side === 1 && p.side === "high" && p.level > entryPrice) {
      if (best === null || p.level < best) best = p.level;
    }
    if (fvg.side === -1 && p.side === "low" && p.level < entryPrice) {
      if (best === null || p.level > best) best = p.level;
    }
  }
  if (best === null) return null;
  if (Math.abs(best - entryPrice) < minR * risk) return null;
  return best;
}

// Generic FVG-retrace strategy. cfg toggles implement the ablation grid.
export function fvgStrategyTrades(candles, fctx, cfg = {}) {
  const {
    requireSweepChain = false, // ICT-A chain: genuine sweep + MSS + displacement + leg-discount
    chainDiscountReq = true, // ICT-A dealing-range discount (sweep->displacement leg)
    sweepSessionOnly = false, // require sweep of a session/prior-day/equal pool (not round $10)
    mssOnly = false, // require MSS-linked FVG (displacement structure shift)
    displacementOnly = false,
    htfOnly = false,
    obOnly = false,
    bprOnly = false,
    discountReq = false,
    killzoneOnly = false,
    sizeBands = null, // array of allowed bands
    sessions = null, // array of allowed session labels
    entryDepth = "edge",
    targetR = 2,
    targetMode = "R", // "R" | "oppLiq"
    stopMode = "zone", // "zone" (beyond far edge) | "sweep" (beyond sweep extreme when present)
    maxAge = 20,
    timeStop = 24,
    costs = GC_COSTS,
    minSizeAtr = 0.1,
  } = cfg;
  const { ctx, atrArr, fvgs } = fctx;
  const trades = [];
  let busyUntil = -1;
  for (const f of fvgs) {
    if (f.sizeAtr < minSizeAtr) continue;
    if (requireSweepChain && !(f.sweepBefore && f.mssLinked && f.displacement)) continue;
    if (requireSweepChain && chainDiscountReq && f.chainDiscount !== true) continue;
    if (sweepSessionOnly && !f.sweepSession) continue;
    if (mssOnly && !f.mssLinked) continue;
    if (displacementOnly && !f.displacement) continue;
    if (htfOnly && !f.htfAligned) continue;
    if (obOnly && !f.obOverlap) continue;
    if (bprOnly && !f.bpr) continue;
    if (discountReq && f.inDiscount !== true) continue;
    if (killzoneOnly && !f.killzone) continue;
    if (sizeBands && !sizeBands.includes(f.sizeBand)) continue;
    if (sessions && !sessions.includes(f.session)) continue;
    const touch = entryTouchIdx(candles, f, entryDepth, requireSweepChain ? Math.min(maxAge, 12) : maxAge); // ICT-A entry window is 12 candles
    if (touch === null) continue;
    const entryIdx = touch + 1;
    if (entryIdx <= busyUntil || entryIdx + timeStop >= candles.length) continue;
    const a = atrArr[touch] || f.atr;
    let stopPrice = f.side === 1 ? f.lo - 0.1 * a : f.hi + 0.1 * a;
    if (stopMode === "sweep" && f.sweepExtreme !== null) {
      stopPrice = f.side === 1 ? Math.min(stopPrice, f.sweepExtreme - 0.1 * a) : Math.max(stopPrice, f.sweepExtreme + 0.1 * a);
    }
    const rawEntry = candles[entryIdx].open;
    const risk0 = Math.abs(rawEntry - stopPrice);
    if (!(risk0 > 0)) continue;
    let tPrice = null;
    if (targetMode === "oppLiq") {
      tPrice = opposingTarget(ctx, f, rawEntry, 0.8, risk0);
      if (tPrice === null) continue;
    }
    const t = bracketTrade(candles, { entryIdx, side: f.side, stopPrice, targetR: targetMode === "R" ? targetR : null, targetPrice: tPrice, timeStop, costs, minRisk: 0.3 * a });
    if (!t) continue;
    trades.push({ ...t, formIdx: f.idx, fvg: f });
    busyUntil = t.exitIdx;
  }
  return trades;
}

// Inverse-FVG strategy: after a close fully beyond the far edge (flip),
// enter on the first retest of the flipped CE from the other side.
export function ifvgTrades(candles, fctx, { targetR = 1.5, retestWindow = 30, timeStop = 24, costs = GC_COSTS, minSizeAtr = 0.1, htfOnly = false } = {}) {
  const { atrArr, fvgs } = fctx;
  const trades = [];
  let busyUntil = -1;
  for (const f of fvgs) {
    if (f.sizeAtr < minSizeAtr) continue;
    const out = fvgOutcomes(candles, f, 50);
    if (out.flip === null) continue;
    const side = -f.side;
    if (htfOnly && fctx.htf[out.flip] !== side) continue;
    let retest = null;
    const end = Math.min(candles.length - 1, out.flip + retestWindow);
    for (let j = out.flip + 1; j <= end; j++) {
      const c = candles[j];
      if (side === -1 ? c.high >= f.ce : c.low <= f.ce) { retest = j; break; }
    }
    if (retest === null) continue;
    const entryIdx = retest + 1;
    if (entryIdx <= busyUntil || entryIdx + timeStop >= candles.length) continue;
    const a = atrArr[retest] || f.atr;
    const stopPrice = side === -1 ? f.hi + 0.1 * a : f.lo - 0.1 * a;
    const t = bracketTrade(candles, { entryIdx, side, stopPrice, targetR, timeStop, costs, minRisk: 0.3 * a });
    if (!t) continue;
    trades.push({ ...t, formIdx: f.idx, flipIdx: out.flip, fvg: f });
    busyUntil = t.exitIdx;
  }
  return trades;
}

// ---------- metrics ----------
export function wilsonCI(wins, n, z = 1.96) {
  if (n === 0) return [0, 1];
  const p = wins / n;
  const d = 1 + (z * z) / n;
  const centre = (p + (z * z) / (2 * n)) / d;
  const half = (z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n))) / d;
  return [Math.max(0, centre - half), Math.min(1, centre + half)];
}

export function tradeStats(trades, evaluatedCandles = null) {
  const n = trades.length;
  const wins = trades.filter((t) => t.win).length;
  const grossWin = trades.filter((t) => t.r > 0).reduce((s, t) => s + t.r, 0);
  const grossLoss = -trades.filter((t) => t.r < 0).reduce((s, t) => s + t.r, 0);
  let eq = 1, peak = 1, maxDD = 0;
  for (const t of trades) {
    eq = Math.max(eq * (1 + 0.01 * t.r), 1e-6); // floor: overlapping event-study trades can otherwise imply negative equity
    if (eq > peak) peak = eq;
    const dd = (peak - eq) / peak;
    if (dd > maxDD) maxDD = dd;
  }
  const [lo, hi] = wilsonCI(wins, n);
  return {
    trades: n,
    wins,
    winRate: n ? wins / n : 0,
    ci: [lo, hi],
    pf: grossLoss > 0 ? grossWin / grossLoss : (grossWin > 0 ? Infinity : 0),
    expR: n ? trades.reduce((s, t) => s + t.r, 0) / n : 0,
    avgWin: wins ? grossWin / wins : 0,
    avgLoss: n - wins ? -grossLoss / (n - wins) : 0,
    maxDD: maxDD * 100,
    retPct: (eq - 1) * 100,
    selectivity: evaluatedCandles ? (n / evaluatedCandles) * 100 : null,
  };
}
