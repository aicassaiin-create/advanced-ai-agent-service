// ICT strategy setup generators + explicit-price trade simulator.
//
// Fill model (stated, conservative): a setup's trigger candle k is the
// candle whose range first trades into the entry zone (or completes the
// trigger). The fill is the OPEN of candle k+1 with slippage — we never
// assume an intrabar fill at the zone price. Stops are structural prices
// (beyond sweep extreme / OB edge / leg swing) plus a 0.1*ATR buffer.
// Targets: fixed 2R or the opposing liquidity pool. Exits are checked
// intrabar with stop-first when both barriers touch in one candle.
// Time stop: close of entry candle + 48. Costs: 0.1% fee per side +
// 0.05% slippage. Position: 20% of paper capital, one position at a time,
// max 5 entries/day, 15% drawdown kill-switch (same conventions as v2).

import { inKillzone, inAnyKillzone, oteZone, sessionLevels, bias4h } from "./ict.mjs";

export const STOP_BUFFER_ATR = 0.1;
export const TIME_STOP = 48;
export const MAX_RISK_ATR = 4; // skip setups whose structural stop is absurdly far

function atrAt(det, i) {
  return det.atrArr[i] ?? null;
}

// Nearest unswept opposing pool beyond entry reference price, as of index i.
function opposingPool(det, side, refPrice, i) {
  let best = null;
  for (const p of det.pools) {
    if (p.confirmedAt >= i) continue;
    if (p.sweptAt !== null && p.sweptAt <= i) continue;
    if (p.brokenAt !== null && p.brokenAt <= i) continue;
    if (side === "long" && p.side === "buy" && p.level > refPrice) {
      if (!best || p.level < best.level) best = p;
    }
    if (side === "short" && p.side === "sell" && p.level < refPrice) {
      if (!best || p.level > best.level) best = p;
    }
  }
  return best ? best.level : null;
}

function makeSetup(strategy, signalIndex, side, stopPrice, det, targetMode, meta = {}) {
  const ref = meta.refPrice;
  let targetPrice = null;
  if (targetMode === "pool" && ref !== undefined) {
    targetPrice = opposingPool(det, side, ref, signalIndex);
  }
  return { strategy, signalIndex, side, stopPrice, targetMode, targetPrice, meta };
}

// --- A. ICT 2022 Model -------------------------------------------------
// sweep -> MSS with displacement leaving FVG -> retrace into FVG (discount
// for longs / premium for shorts) within 20 candles -> stop beyond sweep.
export function setups2022(candles, det, { targetMode = "2R", killzoneOnly = false } = {}) {
  const setups = [];
  const usedSweeps = new Set();
  for (const ev of det.events) {
    if (ev.kind !== "MSS" || !ev.displacement) continue;
    const side = ev.dir === "up" ? "long" : "short";
    const sweepSide = ev.dir === "up" ? "sell" : "buy";
    // most recent matching sweep within 10 candles before the MSS
    let sweep = null;
    for (const s of det.sweeps) {
      if (s.side === sweepSide && s.index < ev.index && ev.index - s.index <= 10) sweep = s;
    }
    if (!sweep || usedSweeps.has(sweep.index + sweep.side)) continue;
    const fvg = det.fvgs.find((g) => g.midIndex === ev.index && g.displacement &&
      ((side === "long" && g.dir === "bull") || (side === "short" && g.dir === "bear")));
    if (!fvg) continue;
    // discount/premium: FVG midpoint vs the dealing-range equilibrium in
    // force AT THE SWEEP (the range price was trading in when liquidity was
    // taken). Using the post-MSS range would put every displacement FVG in
    // premium by construction, which is not what the ICT rule means.
    const eq = det.eqAt[sweep.index];
    const mid = (fvg.low + fvg.high) / 2;
    if (eq !== null) {
      if (side === "long" && mid >= eq) continue;
      if (side === "short" && mid <= eq) continue;
    }
    // retrace into FVG within 20 candles; FVG must not be closed through
    let trigger = null;
    for (let k = fvg.index + 1; k <= Math.min(candles.length - 2, fvg.index + 20); k++) {
      const c = candles[k];
      if (side === "long") {
        if (c.close < fvg.low) break; // FVG failed
        if (c.low <= fvg.high) { trigger = k; break; }
      } else {
        if (c.close > fvg.high) break;
        if (c.high >= fvg.low) { trigger = k; break; }
      }
    }
    if (trigger === null) continue;
    if (killzoneOnly && !inAnyKillzone(candles[trigger])) continue;
    const a = atrAt(det, sweep.index);
    if (a === null) continue;
    const stopPrice = side === "long" ? sweep.extreme - STOP_BUFFER_ATR * a : sweep.extreme + STOP_BUFFER_ATR * a;
    usedSweeps.add(sweep.index + sweep.side);
    setups.push(makeSetup(killzoneOnly ? "ICT2022+KZ" : "ICT2022", trigger, side, stopPrice, det, targetMode,
      { refPrice: candles[trigger].close, sweepIndex: sweep.index, mssIndex: ev.index, fvgId: fvg.id }));
  }
  return setups;
}

// --- B. Order Block Retest ---------------------------------------------
// displacement BOS creates OB -> first retest of OB zone in trend direction.
export function setupsOB(candles, det, { targetMode = "2R", killzoneOnly = false } = {}) {
  const setups = [];
  for (const ob of det.obs) {
    if (ob.breakKind !== "BOS") continue;
    const side = ob.dir === "bull" ? "long" : "short";
    let trigger = null;
    for (let k = ob.createdAt + 1; k <= Math.min(candles.length - 2, ob.createdAt + 30); k++) {
      const c = candles[k];
      if (side === "long" && c.close < ob.low) break; // invalidated
      if (side === "short" && c.close > ob.high) break;
      const intersects = c.low <= ob.high && c.high >= ob.low;
      if (intersects) { trigger = k; break; }
    }
    if (trigger === null) continue;
    if (killzoneOnly && !inAnyKillzone(candles[trigger])) continue;
    const a = atrAt(det, trigger);
    if (a === null) continue;
    const stopPrice = side === "long" ? ob.low - STOP_BUFFER_ATR * a : ob.high + STOP_BUFFER_ATR * a;
    setups.push(makeSetup(killzoneOnly ? "OBRetest+KZ" : "OBRetest", trigger, side, stopPrice, det, targetMode,
      { refPrice: candles[trigger].close, obId: ob.id }));
  }
  return setups;
}

// --- C. Silver Bullet ---------------------------------------------------
// SB window (13:00-14:00 UTC) only. Sweep of Asian-range or prior-day
// high/low -> MSS with displacement FVG in 4h-bias direction -> FVG entry
// trigger inside the SB window.
export function setupsSilverBullet(candles, det, { targetMode = "2R" } = {}) {
  const setups = [];
  const sess = sessionLevels(candles);
  const bias = bias4h(candles);
  const usedDays = new Set();
  for (const ev of det.events) {
    if (ev.kind !== "MSS" || !ev.displacement) continue;
    const side = ev.dir === "up" ? "long" : "short";
    const fvg = det.fvgs.find((g) => g.midIndex === ev.index && g.displacement &&
      ((side === "long" && g.dir === "bull") || (side === "short" && g.dir === "bear")));
    if (!fvg) continue;
    // session sweep before the MSS (same UTC day, Asian or prior-day level)
    let sweep = null;
    for (let s = Math.max(0, ev.index - 24); s < ev.index; s++) {
      const c = candles[s];
      const dayS = new Date(c.openTime).toISOString().slice(0, 10);
      const dayE = new Date(candles[ev.index].openTime).toISOString().slice(0, 10);
      if (dayS !== dayE) continue;
      if (side === "long") {
        const lvlA = sess.asianLow[s], lvlP = sess.prevDayLow[s];
        if ((lvlA !== null && c.low < lvlA && c.close > lvlA) || (lvlP !== null && c.low < lvlP && c.close > lvlP)) {
          sweep = { index: s, extreme: c.low };
        }
      } else {
        const lvlA = sess.asianHigh[s], lvlP = sess.prevDayHigh[s];
        if ((lvlA !== null && c.high > lvlA && c.close < lvlA) || (lvlP !== null && c.high > lvlP && c.close < lvlP)) {
          sweep = { index: s, extreme: c.high };
        }
      }
    }
    if (!sweep) continue;
    // entry trigger: retrace into FVG during SB window, bias aligned
    let trigger = null;
    for (let k = fvg.index + 1; k <= Math.min(candles.length - 2, fvg.index + 20); k++) {
      const c = candles[k];
      if (side === "long" && c.close < fvg.low) break;
      if (side === "short" && c.close > fvg.high) break;
      if (!inKillzone(c, "silverBullet")) continue;
      if (side === "long" && bias[k] !== 1) continue;
      if (side === "short" && bias[k] !== -1) continue;
      if (side === "long" && c.low <= fvg.high) { trigger = k; break; }
      if (side === "short" && c.high >= fvg.low) { trigger = k; break; }
    }
    if (trigger === null) continue;
    const dayKey = new Date(candles[trigger].openTime).toISOString().slice(0, 10) + side;
    if (usedDays.has(dayKey)) continue;
    usedDays.add(dayKey);
    const a = atrAt(det, sweep.index);
    if (a === null) continue;
    const stopPrice = side === "long" ? sweep.extreme - STOP_BUFFER_ATR * a : sweep.extreme + STOP_BUFFER_ATR * a;
    setups.push(makeSetup("SilverBullet", trigger, side, stopPrice, det, targetMode,
      { refPrice: candles[trigger].close, sweepIndex: sweep.index, mssIndex: ev.index, fvgId: fvg.id }));
  }
  return setups;
}

// --- D. OTE Continuation ------------------------------------------------
// BOS displacement leg -> retrace into 62-79% OTE zone overlapping an
// active FVG or OB -> entry; stop beyond leg swing.
export function setupsOTE(candles, det, { targetMode = "2R", killzoneOnly = false } = {}) {
  const setups = [];
  for (const ev of det.events) {
    if (ev.kind !== "BOS" || !ev.displacement) continue;
    const side = ev.dir === "up" ? "long" : "short";
    const legLow = ev.dir === "up" ? ev.legLow : ev.extreme;
    const legHigh = ev.dir === "up" ? ev.extreme : ev.legHigh;
    if (legLow === null || legHigh === null) continue;
    const ote = oteZone(legLow, legHigh, ev.dir);
    if (!ote) continue;
    // overlapping active FVG or OB (created at/after the break candle -1)
    let overlap = null;
    for (const g of det.fvgs) {
      if (g.index < ev.index || g.index > ev.index + 2) continue;
      if ((side === "long" && g.dir !== "bull") || (side === "short" && g.dir !== "bear")) continue;
      const lo = Math.max(g.low, ote.low), hi = Math.min(g.high, ote.high);
      if (hi > lo) { overlap = { low: lo, high: hi, kind: "FVG", id: g.id }; break; }
    }
    if (!overlap) {
      for (const ob of det.obs) {
        if (ob.breakIndex !== ev.index) continue;
        const lo = Math.max(ob.low, ote.low), hi = Math.min(ob.high, ote.high);
        if (hi > lo) { overlap = { low: lo, high: hi, kind: "OB", id: ob.id }; break; }
      }
    }
    if (!overlap) continue;
    let trigger = null;
    for (let k = ev.index + 1; k <= Math.min(candles.length - 2, ev.index + 30); k++) {
      const c = candles[k];
      if (side === "long" && c.close < legLow) break;
      if (side === "short" && c.close > legHigh) break;
      const intersects = c.low <= overlap.high && c.high >= overlap.low;
      if (intersects) { trigger = k; break; }
    }
    if (trigger === null) continue;
    if (killzoneOnly && !inAnyKillzone(candles[trigger])) continue;
    const a = atrAt(det, trigger);
    if (a === null) continue;
    const stopPrice = side === "long" ? legLow - STOP_BUFFER_ATR * a : legHigh + STOP_BUFFER_ATR * a;
    setups.push(makeSetup(killzoneOnly ? "OTE+KZ" : "OTE", trigger, side, stopPrice, det, targetMode,
      { refPrice: candles[trigger].close, bosIndex: ev.index, overlap: overlap.kind }));
  }
  return setups;
}

export const STRATEGY_GENERATORS = [
  { name: "ICT2022", gen: (c, d, o) => setups2022(c, d, { ...o, killzoneOnly: false }) },
  { name: "ICT2022+KZ", gen: (c, d, o) => setups2022(c, d, { ...o, killzoneOnly: true }) },
  { name: "OBRetest", gen: (c, d, o) => setupsOB(c, d, { ...o, killzoneOnly: false }) },
  { name: "OBRetest+KZ", gen: (c, d, o) => setupsOB(c, d, { ...o, killzoneOnly: true }) },
  { name: "SilverBullet", gen: (c, d, o) => setupsSilverBullet(c, d, o) },
  { name: "OTE", gen: (c, d, o) => setupsOTE(c, d, { ...o, killzoneOnly: false }) },
  { name: "OTE+KZ", gen: (c, d, o) => setupsOTE(c, d, { ...o, killzoneOnly: true }) },
];

// --- Simulator -----------------------------------------------------------
export function simulateSetups(candles, det, setups, {
  fromIdx = 0,
  toIdx = candles.length - 1,
  startCapital = 10000,
  feeRate = 0.001,
  slippage = 0.0005,
  positionPct = 0.2,
  maxTradesPerDay = 5,
  maxDrawdownPct = 0.15,
  timeStop = TIME_STOP,
  targetR = 2,
} = {}) {
  const sorted = [...setups]
    .filter((s) => s.signalIndex >= fromIdx && s.signalIndex < toIdx)
    .sort((a, b) => a.signalIndex - b.signalIndex);
  let cash = startCapital;
  let peak = startCapital;
  let killed = false;
  let busyUntil = -1;
  const trades = [];
  const equityCurve = [{ time: candles[fromIdx].openTime, equity: startCapital }];
  const perDay = new Map();

  for (const s of sorted) {
    const entryIndex = s.signalIndex + 1;
    if (entryIndex <= busyUntil || entryIndex > toIdx) continue;
    if (killed) break;
    const day = new Date(candles[entryIndex].openTime).toISOString().slice(0, 10);
    if ((perDay.get(day) || 0) >= maxTradesPerDay) continue;
    const a = det.atrArr[s.signalIndex];
    const entryRaw = candles[entryIndex].open;
    const entry = s.side === "long" ? entryRaw * (1 + slippage) : entryRaw * (1 - slippage);
    const risk = Math.abs(entry - s.stopPrice);
    if (risk <= 0) continue;
    if (a !== null && a !== undefined && risk > MAX_RISK_ATR * a) continue;
    if (s.side === "long" && s.stopPrice >= entry) continue;
    if (s.side === "short" && s.stopPrice <= entry) continue;
    let target;
    if (s.targetMode === "pool" && s.targetPrice !== null && s.targetPrice !== undefined) {
      target = s.targetPrice;
      if (s.side === "long" && target <= entry) target = entry + targetR * risk;
      if (s.side === "short" && target >= entry) target = entry - targetR * risk;
    } else {
      target = s.side === "long" ? entry + targetR * risk : entry - targetR * risk;
    }
    const margin = cash * positionPct;
    if (margin <= 10) continue;
    const qty = margin / entry;
    const entryFee = margin * feeRate;

    let exitIndex = Math.min(entryIndex + timeStop, candles.length - 1);
    let exitRaw = candles[exitIndex].close;
    let reason = "time-stop";
    for (let i = entryIndex; i <= Math.min(entryIndex + timeStop, candles.length - 1); i++) {
      const c = candles[i];
      if (s.side === "long") {
        if (c.low <= s.stopPrice) { exitIndex = i; exitRaw = s.stopPrice; reason = "stop-loss"; break; }
        if (c.high >= target) { exitIndex = i; exitRaw = target; reason = "take-profit"; break; }
      } else {
        if (c.high >= s.stopPrice) { exitIndex = i; exitRaw = s.stopPrice; reason = "stop-loss"; break; }
        if (c.low <= target) { exitIndex = i; exitRaw = target; reason = "take-profit"; break; }
      }
      if (i === entryIndex + timeStop || i === candles.length - 1) {
        exitIndex = i; exitRaw = c.close; reason = "time-stop";
      }
    }
    const exitFill = s.side === "long" ? exitRaw * (1 - slippage) : exitRaw * (1 + slippage);
    const gross = s.side === "long" ? qty * (exitFill - entry) : qty * (entry - exitFill);
    const exitFee = qty * exitFill * feeRate;
    const pnl = gross - entryFee - exitFee;
    const riskAmount = qty * risk;
    cash += pnl;
    perDay.set(day, (perDay.get(day) || 0) + 1);
    trades.push({
      strategy: s.strategy, side: s.side,
      entryIndex, exitIndex,
      entryTime: candles[entryIndex].openTime, exitTime: candles[exitIndex].openTime,
      entryPrice: entry, exitPrice: exitFill, stopPrice: s.stopPrice, targetPrice: target,
      qty, pnl, rMultiple: riskAmount > 0 ? pnl / riskAmount : 0,
      reason, signalIndex: s.signalIndex, meta: s.meta,
    });
    busyUntil = exitIndex;
    equityCurve.push({ time: candles[exitIndex].openTime, equity: cash });
    peak = Math.max(peak, cash);
    if (peak > 0 && (peak - cash) / peak >= maxDrawdownPct) killed = true;
  }
  return { trades, equityCurve, finalEquity: cash, killed };
}

export function rMetrics(trades) {
  const n = trades.length;
  const wins = trades.filter((t) => t.pnl > 0);
  const losses = trades.filter((t) => t.pnl <= 0);
  return {
    expectancyR: n ? trades.reduce((s, t) => s + t.rMultiple, 0) / n : 0,
    avgWinR: wins.length ? wins.reduce((s, t) => s + t.rMultiple, 0) / wins.length : 0,
    avgLossR: losses.length ? losses.reduce((s, t) => s + t.rMultiple, 0) / losses.length : 0,
  };
}
