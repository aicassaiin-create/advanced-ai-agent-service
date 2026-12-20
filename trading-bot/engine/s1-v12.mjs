// v12 S1-improvement engine: generalized partial-exit simulator + entry
// recomputation for the v8 htfStack+metaMoney partial config (76.7%).
// Generalizes events-v8 partialSpread (50%@1R -> BE -> 2R runner):
//   - partialFrac: fraction banked at the BE trigger (0.4/0.5/0.6)
//   - beTriggerR: R level that banks the partial and arms breakeven
//   - runnerR: runner target in R
//   - trailAfterR: once favourable excursion reaches this R, a swing
//     trailing stop (min low / max high of last 3 candles, only moves
//     favourably, effective next candle) replaces the breakeven stop.
// Barriers: SL-first within a candle, BE/trail stops effective the
// candle after they arm (same convention as v8 partialSpread).
// Costs: spread 0.30 USD/oz round trip charged once on full position.
// Paper trading only. Not financial advice.

import { SPREAD_PRIMARY, V8_TIME_STOP } from "./events-v8.mjs";

export function partialGeneral(candles, {
  entryIdx, side, stopPrice,
  partialFrac = 0.5, beTriggerR = 1, runnerR = 2, trailAfterR = null,
  timeStop = V8_TIME_STOP, spread = SPREAD_PRIMARY, minRisk = 0,
} = {}) {
  if (entryIdx < 0 || entryIdx >= candles.length) return null;
  const entry = candles[entryIdx].open;
  if (side === 1 ? entry <= stopPrice : entry >= stopPrice) return null;
  const risk = Math.abs(entry - stopPrice);
  if (!(risk > 0) || risk < minRisk) return null;
  const bePrice = entry + side * beTriggerR * risk;
  const runnerPrice = entry + side * runnerR * risk;
  const end = Math.min(candles.length - 1, entryIdx + timeStop);
  let partialTaken = false, partialIdx = null;
  let grossR = 0, exitIdx = end, reason = "time", exitPrice = candles[end].close;
  let activeStop = stopPrice; // stop effective for current candle (phase 2: BE/trail)
  let maxFavR = -Infinity, trailArmed = false;
  for (let j = entryIdx; j <= end; j++) {
    const c = candles[j];
    const favR = side === 1 ? (c.high - entry) / risk : (entry - c.low) / risk;
    if (!partialTaken) {
      const hitStop = side === 1 ? c.low <= stopPrice : c.high >= stopPrice;
      if (hitStop) { grossR = -1; exitIdx = j; exitPrice = stopPrice; reason = "stop"; break; }
      maxFavR = Math.max(maxFavR, favR);
      const hitBe = side === 1 ? c.high >= bePrice : c.low <= bePrice;
      if (hitBe) {
        partialTaken = true; partialIdx = j;
        grossR += partialFrac * beTriggerR;
        activeStop = entry;
        const hitRunner = side === 1 ? c.high >= runnerPrice : c.low <= runnerPrice;
        if (hitRunner) { grossR += (1 - partialFrac) * runnerR; exitIdx = j; exitPrice = runnerPrice; reason = "target"; break; }
        if (trailAfterR !== null && maxFavR >= trailAfterR) trailArmed = true;
        continue; // BE stop effective next candle
      }
    } else {
      const hitStop = side === 1 ? c.low <= activeStop : c.high >= activeStop;
      if (hitStop) {
        grossR += (1 - partialFrac) * ((side * (activeStop - entry)) / risk);
        exitIdx = j; exitPrice = activeStop;
        reason = trailArmed && activeStop !== entry ? "trail-stop" : "be-stop";
        break;
      }
      maxFavR = Math.max(maxFavR, favR);
      const hitRunner = side === 1 ? c.high >= runnerPrice : c.low <= runnerPrice;
      if (hitRunner) { grossR += (1 - partialFrac) * runnerR; exitIdx = j; exitPrice = runnerPrice; reason = "target"; break; }
      if (trailAfterR !== null && maxFavR >= trailAfterR) {
        trailArmed = true;
        // swing trail from last 3 candles incl. current; effective next candle
        let swing = side === 1 ? Infinity : -Infinity;
        for (let k = Math.max(entryIdx, j - 2); k <= j; k++) {
          swing = side === 1 ? Math.min(swing, candles[k].low) : Math.max(swing, candles[k].high);
        }
        activeStop = side === 1 ? Math.max(activeStop, swing) : Math.min(activeStop, swing);
      }
    }
    if (j === end) {
      grossR = partialTaken
        ? grossR + (1 - partialFrac) * ((side * (c.close - entry)) / risk)
        : (side * (c.close - entry)) / risk;
      exitIdx = j; exitPrice = c.close; reason = "time";
    }
  }
  const r = grossR - spread / risk;
  return {
    entryIdx, exitIdx, side, entry, stopPrice, target: runnerPrice, bePrice,
    exit: exitPrice, risk, grossR, r, win: r > 0,
    targetHit: reason === "target", reason, partialTaken, partialIdx,
    timeToPartial: partialIdx !== null ? partialIdx - entryIdx : null,
    maxFavR: maxFavR === -Infinity ? null : maxFavR,
    entryTime: candles[entryIdx].openTime, exitTime: candles[exitIdx].openTime,
  };
}

// Entry depth level for an FVG zone: depthFrac 0 = edge, 0.10 = q10,
// 0.25 = q25 (penetration into the zone).
export function depthLevelV12(zoneLo, zoneHi, side, depthFrac) {
  return side === 1 ? zoneHi - depthFrac * (zoneHi - zoneLo) : zoneLo + depthFrac * (zoneHi - zoneLo);
}

export function depthTouchV12(candles, formIdx, zoneLo, zoneHi, side, depthFrac, expiry) {
  const level = depthLevelV12(zoneLo, zoneHi, side, depthFrac);
  const end = Math.min(candles.length - 1, formIdx + expiry);
  for (let j = formIdx + 1; j <= end; j++) {
    const c = candles[j];
    if (side === 1 ? c.low <= level : c.high >= level) return j;
  }
  return null;
}

// Simulate one candidate under a v12 variant. cand needs formIdx, side,
// fvgMeta {zoneLo, zoneHi}. atrArr from buildFvgContext.
export function simulateVariant(candles, atrArr, cand, variant) {
  const { depthFrac = 0, expiry = 20, partialFrac = 0.5, beTriggerR = 1, runnerR = 2, trailAfterR = null, timeStop = V8_TIME_STOP } = variant;
  const { zoneLo, zoneHi } = cand.fvgMeta;
  const touch = depthTouchV12(candles, cand.formIdx, zoneLo, zoneHi, cand.side, depthFrac, expiry);
  if (touch === null) return null;
  const entryIdx = touch + 1;
  if (entryIdx + timeStop >= candles.length) return null;
  const aT = atrArr[touch] || 0;
  if (!(aT > 0)) return null;
  const stopPrice = cand.side === 1 ? zoneLo - 0.1 * aT : zoneHi + 0.1 * aT;
  return partialGeneral(candles, {
    entryIdx, side: cand.side, stopPrice,
    partialFrac, beTriggerR, runnerR, trailAfterR, timeStop,
    spread: SPREAD_PRIMARY, minRisk: 0.3 * aT,
  });
}

// Time-based busy-rule portfolio over precomputed {cand, o} rows.
export function portfolioRows(rows, takeFn) {
  const sorted = [...rows].sort((a, b) => a.o.entryTime - b.o.entryTime || a.cand.decisionTime - b.cand.decisionTime);
  const trades = [];
  let busyUntil = -Infinity;
  for (const row of sorted) {
    if (row.o.entryTime <= busyUntil) continue;
    if (!takeFn(row)) continue;
    trades.push(row);
    busyUntil = row.o.exitTime;
  }
  return trades;
}

export function sessionName(feat) {
  if (!feat) return "other";
  if (feat.sessNy) return "NY";
  if (feat.sessLondon) return "London";
  if (feat.sessAsian) return "Asia";
  return "other";
}

export function istString(ms) {
  return new Date(ms).toLocaleString("en-GB", { timeZone: "Asia/Kolkata", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false }).replace(",", "");
}

export function dowName(ms) {
  return ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"][new Date(ms).getUTCDay()];
}

export function median(xs) {
  const a = xs.filter((v) => v !== null && v !== undefined && Number.isFinite(v)).sort((x, y) => x - y);
  if (!a.length) return null;
  const m = Math.floor(a.length / 2);
  return a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2;
}

export function mean(xs) {
  const a = xs.filter((v) => v !== null && v !== undefined && Number.isFinite(v));
  return a.length ? a.reduce((s, v) => s + v, 0) / a.length : null;
}
