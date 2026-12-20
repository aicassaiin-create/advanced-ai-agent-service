// ICT concepts adapted for GOLD (XAUUSD via GC=F futures / PAXG).
// Self-contained (engine/ict.mjs did not exist when this was written).
// All detectors are causal: a structure formed at candle i uses only
// candles <= i; swings are usable only after their confirmation candle.
// Sessions: UTC windows + NY-local windows computed DST-aware via Intl
// (America/New_York). Convention: NY AM killzone = 07:00-10:00 NY local
// (11:00-14:00 UTC in EDT, 12:00-15:00 UTC in EST); Silver Bullet =
// 10:00-11:00 NY local. London killzone 07:00-10:00 UTC, Asian range
// 00:00-07:00 UTC, London close 15:00-17:00 UTC.

import { atr } from "./indicators.mjs";

// ---------- time / sessions ----------
const nyFmt = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/New_York", hourCycle: "h23",
  year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit",
});
const _nyCache = new Map();
export function nyLocal(ts) {
  const key = Math.floor(ts / 3600000);
  if (_nyCache.has(key)) return _nyCache.get(key);
  const parts = {};
  for (const p of nyFmt.formatToParts(new Date(ts))) parts[p.type] = p.value;
  const out = { hour: +parts.hour % 24, minute: +parts.minute, date: `${parts.year}-${parts.month}-${parts.day}` };
  _nyCache.set(key, out);
  return out;
}
export function nyOffsetHours(ts) {
  // offset = NY local time minus UTC, in hours (-4 EDT, -5 EST)
  const utcH = new Date(ts).getUTCHours();
  let d = nyLocal(ts).hour - utcH;
  if (d > 12) d -= 24; if (d < -12) d += 24;
  return d;
}
export function sessionsAt(ts) {
  const d = new Date(ts);
  const uh = d.getUTCHours() + d.getUTCMinutes() / 60;
  const ny = nyLocal(ts);
  const nh = ny.hour + ny.minute / 60;
  const asian = uh >= 0 && uh < 7;
  const londonKZ = uh >= 7 && uh < 10;
  const nyAM = nh >= 7 && nh < 10;
  const londonClose = uh >= 15 && uh < 17;
  const silverBullet = nh >= 10 && nh < 11;
  const silverBulletLondon = uh >= 8 && uh < 9; // 08:00-09:00 UTC variant
  return {
    utcHour: uh, nyHour: nh, asian, londonKZ, nyAM, londonClose,
    silverBullet, silverBulletLondon,
    killzone: londonKZ || nyAM || londonClose,
  };
}

// Per-UTC-date session ranges, exposed causally (only after window ends).
export function sessionRanges(candles) {
  const byDate = new Map();
  const dateOf = (ts) => new Date(ts).toISOString().slice(0, 10);
  for (const c of candles) {
    const dt = dateOf(c.openTime);
    if (!byDate.has(dt)) byDate.set(dt, { asianH: -Infinity, asianL: Infinity, dayH: -Infinity, dayL: Infinity, londonH: -Infinity, londonL: Infinity, hasAsian: false, hasLondon: false });
    const s = byDate.get(dt);
    const uh = new Date(c.openTime).getUTCHours();
    s.dayH = Math.max(s.dayH, c.high); s.dayL = Math.min(s.dayL, c.low);
    if (uh < 7) { s.asianH = Math.max(s.asianH, c.high); s.asianL = Math.min(s.asianL, c.low); s.hasAsian = true; }
    if (uh >= 7 && uh < 10) { s.londonH = Math.max(s.londonH, c.high); s.londonL = Math.min(s.londonL, c.low); s.hasLondon = true; }
  }
  const dates = [...byDate.keys()].sort();
  const prevDate = (dt) => { const i = dates.indexOf(dt); return i > 0 ? dates[i - 1] : null; };
  return candles.map((c) => {
    const dt = dateOf(c.openTime);
    const uh = new Date(c.openTime).getUTCHours();
    const pd = prevDate(dt);
    const today = byDate.get(dt), prev = pd ? byDate.get(pd) : null;
    const asianSrc = uh >= 7 ? today : prev;
    const londonSrc = uh >= 10 ? today : prev;
    return {
      asianHigh: asianSrc?.hasAsian ? asianSrc.asianH : null,
      asianLow: asianSrc?.hasAsian ? asianSrc.asianL : null,
      londonHigh: londonSrc?.hasLondon ? londonSrc.londonH : null,
      londonLow: londonSrc?.hasLondon ? londonSrc.londonL : null,
      priorDayHigh: prev ? prev.dayH : null,
      priorDayLow: prev ? prev.dayL : null,
    };
  });
}

// ---------- round numbers ----------
export function roundLevels(price, step = 10) {
  const base = Math.floor(price / step) * step;
  return [base - step, base, base + step, base + 2 * step];
}
export function isRoundLevel(level, step = 10) {
  return Math.abs(level / step - Math.round(level / step)) < 1e-9;
}
export function nearestRoundAbove(price, step = 10) { return Math.ceil((price + 1e-9) / step) * step; }
export function nearestRoundBelow(price, step = 10) { return Math.floor((price - 1e-9) / step) * step; }

// ---------- swings (fractal, causal) ----------
export function fractalSwings(candles, n = 2) {
  const swings = [];
  for (let i = n; i < candles.length - n; i++) {
    let isH = true, isL = true;
    for (let k = 1; k <= n; k++) {
      if (!(candles[i].high > candles[i - k].high && candles[i].high > candles[i + k].high)) isH = false;
      if (!(candles[i].low < candles[i - k].low && candles[i].low < candles[i + k].low)) isL = false;
    }
    if (isH) swings.push({ idx: i, type: "high", price: candles[i].high, confirmedAt: i + n });
    if (isL) swings.push({ idx: i, type: "low", price: candles[i].low, confirmedAt: i + n });
  }
  return swings;
}

// ---------- prepare context: ATR, BOS/MSS, FVG, OB, sweeps ----------
export function prepare(candles, { dispK = 1.5, fvgMinAtr = 0.1, fractalN = 2 } = {}) {
  const n = candles.length;
  const atrArr = atr(candles, 14);
  const swings = fractalSwings(candles, fractalN);
  const ranges = sessionRanges(candles);
  const sess = candles.map((c) => sessionsAt(c.openTime));

  // FVGs: formed at candle i (uses i-2..i). Bullish: low[i] > high[i-2].
  const fvgs = [];
  const fvgAt = new Map();
  for (let i = 2; i < n; i++) {
    const a = atrArr[i] || candles[i].close * 0.002;
    if (candles[i].low > candles[i - 2].high && candles[i].low - candles[i - 2].high >= fvgMinAtr * a) {
      const f = { idx: i, side: "long", lo: candles[i - 2].high, hi: candles[i].low };
      fvgs.push(f); fvgAt.set(i, f);
    } else if (candles[i].high < candles[i - 2].low && candles[i - 2].low - candles[i].high >= fvgMinAtr * a) {
      const f = { idx: i, side: "short", lo: candles[i].high, hi: candles[i - 2].low };
      fvgs.push(f); fvgAt.set(i, f);
    }
  }

  const isDisp = (i, side) => {
    const a = atrArr[i]; if (!a) return false;
    const body = candles[i].close - candles[i].open;
    return side === "long" ? body >= dispK * a : -body >= dispK * a;
  };

  // BOS/MSS scan with causal swing availability.
  const bosEvents = [];
  let lastSH = null, lastSL = null, trend = null; // trend = last BOS side
  let sPtr = 0;
  const sortedSwings = [...swings].sort((a, b) => a.confirmedAt - b.confirmedAt);
  const brokenSH = new Set(), brokenSL = new Set();
  for (let i = 0; i < n; i++) {
    while (sPtr < sortedSwings.length && sortedSwings[sPtr].confirmedAt <= i) {
      const s = sortedSwings[sPtr++];
      if (s.type === "high") lastSH = s; else lastSL = s;
    }
    const c = candles[i];
    if (lastSH && !brokenSH.has(lastSH.idx) && c.close > lastSH.price) {
      brokenSH.add(lastSH.idx);
      const mss = trend === "short";
      bosEvents.push({ idx: i, side: "long", mss, displacement: isDisp(i, "long"), brokenSwing: lastSH, legStart: lastSL });
      trend = "long";
    } else if (lastSL && !brokenSL.has(lastSL.idx) && c.close < lastSL.price) {
      brokenSL.add(lastSL.idx);
      const mss = trend === "long";
      bosEvents.push({ idx: i, side: "short", mss, displacement: isDisp(i, "short"), brokenSwing: lastSL, legStart: lastSH });
      trend = "short";
    }
  }

  // Order block for a BOS: last opposite candle within 12 before BOS idx.
  function orderBlock(bos) {
    for (let j = bos.idx - 1; j >= Math.max(0, bos.idx - 12); j--) {
      const c = candles[j];
      if (bos.side === "long" && c.close < c.open) return { idx: j, lo: c.low, hi: c.high };
      if (bos.side === "short" && c.close > c.open) return { idx: j, lo: c.low, hi: c.high };
    }
    return null;
  }

  // recent confirmed swings (last 60 candles) via binary search on confirmedAt
  const swingsByType = { high: swings.filter((s) => s.type === "high"), low: swings.filter((s) => s.type === "low") };
  function recentSwingsAt(i, type) {
    const arr = swingsByType[type];
    let lo = 0, hi = arr.length;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (arr[mid].confirmedAt <= i) lo = mid + 1; else hi = mid; }
    const out = [];
    for (let j = lo - 1; j >= 0 && i - arr[j].idx <= 60; j--) out.push(arr[j]);
    return out;
  }

  // Liquidity pools known at candle i (session/prior-day/round/equal swings).
  function poolsAt(i) {
    const pools = [];
    const r = ranges[i], c = candles[i];
    if (r.priorDayHigh != null) pools.push({ level: r.priorDayHigh, kind: "priorDayHigh", side: "high" });
    if (r.priorDayLow != null) pools.push({ level: r.priorDayLow, kind: "priorDayLow", side: "low" });
    if (r.asianHigh != null) pools.push({ level: r.asianHigh, kind: "asianHigh", side: "high" });
    if (r.asianLow != null) pools.push({ level: r.asianLow, kind: "asianLow", side: "low" });
    if (r.londonHigh != null) pools.push({ level: r.londonHigh, kind: "londonHigh", side: "high" });
    if (r.londonLow != null) pools.push({ level: r.londonLow, kind: "londonLow", side: "low" });
    const a = atrArr[i] || c.close * 0.002;
    pools.push({ level: nearestRoundAbove(c.close, 10), kind: "round10", side: "high", round: true });
    pools.push({ level: nearestRoundBelow(c.close, 10), kind: "round10", side: "low", round: true });
    pools.push({ level: nearestRoundAbove(c.close, 50), kind: "round50", side: "high", round: true });
    pools.push({ level: nearestRoundBelow(c.close, 50), kind: "round50", side: "low", round: true });
    // equal highs/lows: two confirmed swing highs within 0.1*ATR, recent
    const recentH = recentSwingsAt(i, "high");
    for (let x = 0; x < recentH.length; x++) for (let y = x + 1; y < recentH.length; y++) {
      if (Math.abs(recentH[x].price - recentH[y].price) <= 0.1 * a) {
        pools.push({ level: Math.max(recentH[x].price, recentH[y].price), kind: "equalHighs", side: "high" });
        x = recentH.length; break;
      }
    }
    const recentL = recentSwingsAt(i, "low");
    for (let x = 0; x < recentL.length; x++) for (let y = x + 1; y < recentL.length; y++) {
      if (Math.abs(recentL[x].price - recentL[y].price) <= 0.1 * a) {
        pools.push({ level: Math.min(recentL[x].price, recentL[y].price), kind: "equalLows", side: "low" });
        x = recentL.length; break;
      }
    }
    return pools;
  }

  // Sweep events: wick beyond pool level, close back inside.
  const sweeps = [];
  for (let i = 20; i < n; i++) {
    const c = candles[i];
    for (const p of poolsAt(i)) {
      if (p.side === "high" && c.high > p.level && c.close < p.level) {
        sweeps.push({ idx: i, side: "short", pool: p, extreme: c.high }); // swept highs -> bearish reversal candidate
      } else if (p.side === "low" && c.low < p.level && c.close > p.level) {
        sweeps.push({ idx: i, side: "long", pool: p, extreme: c.low });
      }
    }
  }

  return { candles, atrArr, swings, ranges, sess, fvgs, fvgAt, bosEvents, sweeps, orderBlock, poolsAt, params: { dispK, fvgMinAtr, fractalN } };
}

// ---------- setup generation ----------
export function generateSetups(ctx, strategy, { killzoneFilter = true, targetMode = "2R", sweepLookback = 12 } = {}) {
  const { candles, atrArr, bosEvents, fvgAt, fvgs, sweeps, sess, orderBlock, poolsAt } = ctx;
  const setups = [];
  const sweepByIdxSide = (side, from, to, kinds = null) =>
    sweeps.filter((s) => s.side === side && s.idx >= from && s.idx <= to && (!kinds || kinds.includes(s.pool.kind)));
  // Anchor to the last genuine liquidity grab before the MSS. Sweeps printed
  // by displacement candles themselves (the leg's own wick crossing a round
  // level) are excluded — they are not pre-reversal grabs.
  const isDispCandle = (idx, side) => {
    const a = atrArr[idx]; if (!a) return false;
    const body = candles[idx].close - candles[idx].open;
    return side === "long" ? body >= ctx.params.dispK * a : -body >= ctx.params.dispK * a;
  };
  const anchorSweep = (arr, side) => {
    const genuine = arr.filter((s) => !isDispCandle(s.idx, side));
    const use = genuine.length ? genuine : arr;
    return use[use.length - 1];
  };

  for (const bos of bosEvents) {
    if (!bos.displacement) continue;
    const i = bos.idx, side = bos.side;
    const a = atrArr[i] || candles[i].close * 0.002;
    const inKZ = sess[i].killzone;
    if (strategy !== "B" && killzoneFilter && !inKZ) continue;

    if (strategy === "A" || strategy === "B") {
      if (!bos.mss) continue;
      // FVG confirmed at i+1 (displacement candle is the middle candle)
      const fvg = fvgAt.get(i + 1);
      if (!fvg || fvg.side !== side) continue;
      const signalIdx = i + 1;
      if (strategy === "B") {
        if (!(sess[signalIdx].silverBullet || sess[i].silverBullet)) continue;
        const sw = sweepByIdxSide(side, i - 18, i, ["asianHigh", "asianLow", "londonHigh", "londonLow"]);
        if (!sw.length) continue;
        const s = anchorSweep(sw, side);
        setups.push(mkSetup(ctx, { strategy, side, signalIdx, zone: [fvg.lo, fvg.hi], stopExtreme: s.extreme, sweep: s, targetMode, killzone: inKZ, sb: true }));
      } else {
        const sw = sweepByIdxSide(side, i - sweepLookback, i);
        if (!sw.length) continue;
        const s = anchorSweep(sw, side);
        // premium/discount: dealing range sweep extreme -> displacement extreme
        const legHi = Math.max(...candles.slice(s.idx, signalIdx + 1).map((c) => c.high));
        const legLo = Math.min(...candles.slice(s.idx, signalIdx + 1).map((c) => c.low));
        const mid = (legHi + legLo) / 2, zoneMid = (fvg.lo + fvg.hi) / 2;
        if (side === "long" && !(zoneMid < mid)) continue;
        if (side === "short" && !(zoneMid > mid)) continue;
        setups.push(mkSetup(ctx, { strategy, side, signalIdx, zone: [fvg.lo, fvg.hi], stopExtreme: s.extreme, sweep: s, targetMode, killzone: inKZ }));
      }
    } else if (strategy === "C") {
      const ob = orderBlock(bos);
      if (!ob) continue;
      const signalIdx = i;
      const stopExtreme = side === "long" ? ob.lo : ob.hi;
      setups.push(mkSetup(ctx, { strategy, side, signalIdx, zone: [ob.lo, ob.hi], stopExtreme, sweep: null, targetMode, killzone: inKZ }));
    } else if (strategy === "D") {
      // dealing range: legStart swing -> BOS extreme
      const leg = candles.slice(Math.max(0, i - 15), i + 1);
      const legHi = Math.max(...leg.map((c) => c.high));
      const legLo = Math.min(...leg.map((c) => c.low));
      const range = legHi - legLo;
      if (range <= 0) continue;
      let oteLo, oteHi;
      if (side === "long") { oteLo = legHi - 0.79 * range; oteHi = legHi - 0.62 * range; }
      else { oteLo = legLo + 0.62 * range; oteHi = legLo + 0.79 * range; }
      // require overlap with FVG (formed in leg) or OB
      const fvg = fvgs.find((f) => f.side === side && f.idx >= i - 15 && f.idx <= i + 1 && f.hi >= oteLo && f.lo <= oteHi);
      const ob = orderBlock(bos);
      const obOverlap = ob && ob.hi >= oteLo && ob.lo <= oteHi;
      if (!fvg && !obOverlap) continue;
      const zone = fvg ? [Math.max(fvg.lo, oteLo), Math.min(fvg.hi, oteHi)] : [Math.max(ob.lo, oteLo), Math.min(ob.hi, oteHi)];
      if (zone[1] <= zone[0]) continue;
      const stopExtreme = side === "long" ? legLo : legHi;
      setups.push(mkSetup(ctx, { strategy, side, signalIdx: Math.max(i, fvg ? fvg.idx : i), zone, stopExtreme, sweep: null, targetMode, killzone: inKZ }));
    }
  }
  // dedupe same signal+side
  const seen = new Set();
  return setups.filter((s) => { const k = `${s.signalIdx}:${s.side}`; if (seen.has(k)) return false; seen.add(k); return true; });
}

function mkSetup(ctx, { strategy, side, signalIdx, zone, stopExtreme, sweep, targetMode, killzone, sb = false }) {
  const { candles, atrArr, poolsAt } = ctx;
  const a = atrArr[signalIdx] || candles[signalIdx].close * 0.002;
  const stop = side === "long" ? stopExtreme - 0.1 * a : stopExtreme + 0.1 * a;
  let targetPrice = null;
  if (targetMode === "oppLiq") {
    const pools = poolsAt(signalIdx).filter((p) => (side === "long" ? p.side === "high" && p.level > zone[1] : p.side === "low" && p.level < zone[0]));
    if (pools.length) targetPrice = side === "long" ? Math.min(...pools.map((p) => p.level)) : Math.max(...pools.map((p) => p.level));
  }
  return {
    strategy, side, signalIdx, zoneLo: zone[0], zoneHi: zone[1], stop, targetPrice, targetMode,
    sweepIdx: sweep ? sweep.idx : null, poolKind: sweep ? sweep.pool.kind : null,
    roundPool: sweep ? !!sweep.pool.round : false, killzone, sb,
    time: candles[signalIdx].openTime,
  };
}

// ---------- execution (R-multiple accounting, SL-first) ----------
export function executeTrades(candles, setups, {
  fromIdx = 0, toIdx = candles.length - 1,
  costPerSide = 0.0004, // 0.02% fee + 0.02% slippage
  entryWindow = 12, timeStop = 24, riskPctPerTrade = 0.01,
} = {}) {
  const trades = [];
  let busyUntil = -1;
  let equity = 1, peak = 1, maxDD = 0;
  const sorted = [...setups].sort((x, y) => x.signalIdx - y.signalIdx);
  for (const s of sorted) {
    if (s.signalIdx < fromIdx || s.signalIdx > toIdx) continue;
    if (s.signalIdx <= busyUntil) continue;
    // zone touch within entry window -> fill next open
    let entryIdx = -1;
    for (let t = s.signalIdx + 1; t <= Math.min(toIdx - 1, s.signalIdx + entryWindow); t++) {
      const c = candles[t];
      const touched = s.side === "long" ? c.low <= s.zoneHi : c.high >= s.zoneLo;
      if (touched) { entryIdx = t + 1; break; }
    }
    if (entryIdx < 0 || entryIdx > toIdx) continue;
    const entry = candles[entryIdx].open;
    const risk = Math.abs(entry - s.stop);
    if (risk <= 0) continue;
    if (s.side === "long" && entry <= s.stop) continue;
    if (s.side === "short" && entry >= s.stop) continue;
    const target = s.targetPrice != null ? s.targetPrice : (s.side === "long" ? entry + 2 * risk : entry - 2 * risk);
    if (s.side === "long" && target <= entry) continue;
    if (s.side === "short" && target >= entry) continue;
    let exitIdx = Math.min(toIdx, entryIdx + timeStop), exitPrice = candles[exitIdx].close, reason = "time-stop";
    for (let t = entryIdx; t <= Math.min(toIdx, entryIdx + timeStop); t++) {
      const c = candles[t];
      if (s.side === "long") {
        if (c.low <= s.stop) { exitIdx = t; exitPrice = s.stop; reason = "stop"; break; }
        if (c.high >= target) { exitIdx = t; exitPrice = target; reason = "target"; break; }
      } else {
        if (c.high >= s.stop) { exitIdx = t; exitPrice = s.stop; reason = "stop"; break; }
        if (c.low <= target) { exitIdx = t; exitPrice = target; reason = "target"; break; }
      }
      exitIdx = t; exitPrice = c.close;
    }
    const grossR = (s.side === "long" ? exitPrice - entry : entry - exitPrice) / risk;
    const costR = (costPerSide * entry + costPerSide * exitPrice) / risk;
    const netR = grossR - costR;
    equity *= (1 + riskPctPerTrade * netR);
    peak = Math.max(peak, equity);
    maxDD = Math.max(maxDD, (peak - equity) / peak);
    trades.push({
      ...s, entryIdx, exitIdx, entry, exit: exitPrice, target, risk, grossR, netR, reason,
      entryTime: candles[entryIdx].openTime, exitTime: candles[exitIdx].openTime,
      entryUtcHour: new Date(candles[entryIdx].openTime).getUTCHours(),
    });
    busyUntil = exitIdx;
  }
  return { trades, finalEquityMult: equity, maxDrawdownPct: maxDD * 100 };
}

export function tradeMetrics(trades, evaluatedCandles) {
  const n = trades.length;
  const wins = trades.filter((t) => t.netR > 0);
  const grossWin = wins.reduce((s, t) => s + t.netR, 0);
  const grossLoss = Math.abs(trades.filter((t) => t.netR <= 0).reduce((s, t) => s + t.netR, 0));
  const winRate = n ? wins.length / n : 0;
  let ci = [0, 0];
  if (n > 0) {
    const z = 1.96, d = 1 + z * z / n;
    const centre = (winRate + z * z / (2 * n)) / d;
    const half = z * Math.sqrt(winRate * (1 - winRate) / n + z * z / (4 * n * n)) / d;
    ci = [Math.max(0, centre - half), Math.min(1, centre + half)];
  }
  return {
    trades: n, wins: wins.length, winRate, ci95: ci,
    selectivityPct: evaluatedCandles ? (n / evaluatedCandles) * 100 : 0,
    profitFactor: grossLoss > 0 ? grossWin / grossLoss : (grossWin > 0 ? Infinity : 0),
    expectancyR: n ? trades.reduce((s, t) => s + t.netR, 0) / n : 0,
    avgWinR: wins.length ? grossWin / wins.length : 0,
    avgLossR: n - wins.length ? -grossLoss / (n - wins.length) : 0,
    totalR: trades.reduce((s, t) => s + t.netR, 0),
  };
}

// ---------- 4h aggregation (UTC buckets) ----------
export function aggregate4h(candles) {
  const buckets = new Map();
  for (const c of candles) {
    const b = Math.floor(c.openTime / (4 * 3600000)) * 4 * 3600000;
    if (!buckets.has(b)) buckets.set(b, []);
    buckets.get(b).push(c);
  }
  const out = [];
  for (const [b, cs] of [...buckets.entries()].sort((a, b2) => a[0] - b2[0])) {
    if (cs.length < 2) continue;
    out.push({
      openTime: b, open: cs[0].open, close: cs[cs.length - 1].close,
      high: Math.max(...cs.map((c) => c.high)), low: Math.min(...cs.map((c) => c.low)),
      volume: cs.reduce((s, c) => s + c.volume, 0),
    });
  }
  return out;
}
