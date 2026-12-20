// Mechanical ICT (Inner Circle Trader) concept detectors.
// Every definition is CAUSAL: a detector output timestamped at index i uses
// only candles[0..i]. Swing points are fractal (n candles each side) and
// become usable only after the confirmation candle (swingIndex + n) closes.
//
// Concepts: swing structure (BOS / MSS-CHoCH), liquidity pools + sweeps,
// displacement, fair value gaps, order blocks, premium/discount dealing
// range, OTE zones, killzones. See BENCHMARK-ICT.md for the exact rules
// and honest caveats (this tests a mechanical translation of ICT, not
// discretionary trading).

import { atr, ema } from "./indicators.mjs";

export const KILLZONES = {
  // UTC hour ranges [start, end). BTC trades 24/7; these are the classic
  // ICT session windows mapped to UTC. Silver Bullet uses a FIXED
  // 13:00-14:00 UTC window year-round (approx. 10:00-11:00 New York EST;
  // during EDT it is 09:00-10:00 NY — DST is approximated, stated openly).
  london: [7, 10],
  newYorkAM: [12, 15],
  silverBullet: [13, 14],
  asian: [0, 7],
};

export function utcHour(candle) {
  return new Date(candle.openTime).getUTCHours();
}

export function inKillzone(candle, name) {
  const [a, b] = KILLZONES[name];
  const h = utcHour(candle);
  return h >= a && h < b;
}

export function inAnyKillzone(candle, names = ["london", "newYorkAM"]) {
  return names.some((n) => inKillzone(candle, n));
}

// Fractal swings: swing high at i iff high[i] is strictly greater than the
// n highs on each side (mirror for lows). confirmedAt = i + n (the close of
// that candle is the first moment the swing is knowable).
export function computeSwings(candles, n = 2) {
  const swings = [];
  for (let i = n; i < candles.length - n; i++) {
    let isHigh = true, isLow = true;
    for (let j = i - n; j <= i + n; j++) {
      if (j === i) continue;
      if (candles[j].high >= candles[i].high) isHigh = false;
      if (candles[j].low <= candles[i].low) isLow = false;
    }
    if (isHigh) swings.push({ index: i, type: "high", price: candles[i].high, confirmedAt: i + n });
    if (isLow) swings.push({ index: i, type: "low", price: candles[i].low, confirmedAt: i + n });
  }
  return swings;
}

// 3-candle fair value gap confirmed at candle i (the third candle):
// bullish: high[i-2] < low[i]; bearish: low[i-2] > high[i].
export function fvgAt(candles, i, atrArr, minAtrMult = 0.1) {
  if (i < 2) return null;
  const a = atrArr[i];
  if (a === null || a === undefined) return null;
  const c1 = candles[i - 2], c3 = candles[i];
  if (c1.high < c3.low && c3.low - c1.high >= minAtrMult * a) {
    return { index: i, midIndex: i - 1, dir: "bull", low: c1.high, high: c3.low };
  }
  if (c1.low > c3.high && c1.low - c3.high >= minAtrMult * a) {
    return { index: i, midIndex: i - 1, dir: "bear", low: c3.high, high: c1.low };
  }
  return null;
}

// Asian session range (00:00-07:00 UTC) and previous-day high/low per
// candle index. asianHigh[i] is the range of i's own UTC day using only
// candles before i within 00:00-07:00 (null until at least one such candle
// exists and i is past 00:00). prevDayHigh[i] uses the full previous UTC
// day (fully known).
export function sessionLevels(candles) {
  const n = candles.length;
  const asianHigh = new Array(n).fill(null);
  const asianLow = new Array(n).fill(null);
  const prevDayHigh = new Array(n).fill(null);
  const prevDayLow = new Array(n).fill(null);
  let curDay = null, dayHigh = -Infinity, dayLow = Infinity;
  let aHigh = -Infinity, aLow = Infinity, aCount = 0;
  let pHigh = null, pLow = null;
  for (let i = 0; i < n; i++) {
    const d = new Date(candles[i].openTime);
    const day = d.toISOString().slice(0, 10);
    if (day !== curDay) {
      if (curDay !== null) { pHigh = dayHigh; pLow = dayLow; }
      curDay = day; dayHigh = -Infinity; dayLow = Infinity;
      aHigh = -Infinity; aLow = Infinity; aCount = 0;
    }
    prevDayHigh[i] = pHigh; prevDayLow[i] = pLow;
    if (aCount > 0) { asianHigh[i] = aHigh; asianLow[i] = aLow; }
    dayHigh = Math.max(dayHigh, candles[i].high);
    dayLow = Math.min(dayLow, candles[i].low);
    if (d.getUTCHours() < 7) {
      aHigh = Math.max(aHigh, candles[i].high);
      aLow = Math.min(aLow, candles[i].low);
      aCount++;
    }
  }
  return { asianHigh, asianLow, prevDayHigh, prevDayLow };
}

// 4h bias: EMA50 slope on 4h closes (UTC-aligned buckets), using the last
// COMPLETED 4h bar before candle i. Returns +1 (up), -1 (down), 0 (flat/na).
export function bias4h(candles) {
  const bucketMs = 4 * 3600 * 1000;
  const buckets = [];
  const bucketOf = new Array(candles.length);
  for (let i = 0; i < candles.length; i++) {
    const b = Math.floor(candles[i].openTime / bucketMs);
    bucketOf[i] = b;
    if (buckets.length === 0 || buckets[buckets.length - 1].b !== b) {
      buckets.push({ b, close: candles[i].close, lastIdx: i });
    } else {
      buckets[buckets.length - 1].close = candles[i].close;
      buckets[buckets.length - 1].lastIdx = i;
    }
  }
  const closes4h = buckets.map((x) => x.close);
  const ema50 = ema(closes4h, 50);
  const bias = new Array(candles.length).fill(0);
  let ptr = 0;
  for (let i = 0; i < candles.length; i++) {
    while (ptr + 1 < buckets.length && buckets[ptr + 1].b <= bucketOf[i]) ptr++;
    // last completed bucket = ptr-1 if current bucket is ptr and not finished;
    // a bucket completes when a later bucket starts.
    const completed = buckets[ptr].b === bucketOf[i] ? ptr - 1 : ptr;
    if (completed >= 1 && ema50[completed] !== null && ema50[completed - 1] !== null) {
      const slope = ema50[completed] - ema50[completed - 1];
      bias[i] = slope > 0 ? 1 : slope < 0 ? -1 : 0;
    }
  }
  return bias;
}

// Main causal detection pass.
// Returns structure events, sweeps, FVGs, order blocks, pools, and per-index
// context arrays (trend, dealing-range equilibrium, last swings).
export function detectICT(candles, {
  swingN = 2,
  dispMult = 1.5,
  fvgMinAtr = 0.1,
  fvgMaxAge = 50,
  equalTolAtr = 0.1,
} = {}) {
  const n = candles.length;
  const atrArr = atr(candles, 14);
  const swings = computeSwings(candles, swingN);
  const swingsByConfirm = new Map();
  for (const s of swings) {
    if (!swingsByConfirm.has(s.confirmedAt)) swingsByConfirm.set(s.confirmedAt, []);
    swingsByConfirm.get(s.confirmedAt).push(s);
  }

  const events = [];   // structure breaks {index, kind, dir, swingPrice, swingIndex, displacement, legLow, legHigh}
  const sweeps = [];   // {index, side:'buy'|'sell' (liquidity taken), level, extreme, equal, poolSwingIndex}
  const fvgs = [];     // {id, index, midIndex, dir, low, high, displacement, touchedAt, filledAt, expired}
  const obs = [];      // {id, index, createdAt, dir, low, high, breakIndex, breakKind, invalidatedAt, touchedAt}
  const pools = [];    // {side:'buy'|'sell', level, swingIndex, confirmedAt, count, equal, sweptAt, brokenAt}

  const trendAt = new Array(n).fill(null);
  const eqAt = new Array(n).fill(null);
  const rangeHighAt = new Array(n).fill(null);
  const rangeLowAt = new Array(n).fill(null);
  const lastSwingHighAt = new Array(n).fill(null);
  const lastSwingLowAt = new Array(n).fill(null);

  let trend = null; // 'up' | 'down' | null
  let activeHigh = null; // most recent confirmed, unbroken swing high
  let activeLow = null;
  let latestHigh = null; // most recent confirmed swing high (broken or not)
  let latestLow = null;
  const activeFvgs = [];
  const activeObs = [];

  for (let i = 0; i < n; i++) {
    const c = candles[i];
    const a = atrArr[i];

    // --- FVG creation (confirmed at close of candle i) ---
    const f = fvgAt(candles, i, atrArr, fvgMinAtr);
    if (f) {
      const ev = events.find((e) => e.index === f.midIndex &&
        ((f.dir === "bull" && e.dir === "up") || (f.dir === "bear" && e.dir === "down")));
      const fvg = {
        id: fvgs.length, ...f,
        displacement: !!(ev && ev.displacement),
        breakIndex: ev ? ev.index : null,
        touchedAt: null, filledAt: null, expired: false,
      };
      fvgs.push(fvg);
      activeFvgs.push(fvg);
    }

    // --- FVG fill / touch tracking (candles after creation) ---
    for (let k = activeFvgs.length - 1; k >= 0; k--) {
      const g = activeFvgs[k];
      if (g.index >= i) continue;
      if (i - g.index > fvgMaxAge) { g.expired = true; activeFvgs.splice(k, 1); continue; }
      if (g.dir === "bull") {
        if (g.touchedAt === null && c.low <= g.high) g.touchedAt = i;
        if (c.low <= g.low) { g.filledAt = i; activeFvgs.splice(k, 1); }
      } else {
        if (g.touchedAt === null && c.high >= g.low) g.touchedAt = i;
        if (c.high >= g.high) { g.filledAt = i; activeFvgs.splice(k, 1); }
      }
    }

    // --- OB touch / invalidation tracking ---
    for (let k = activeObs.length - 1; k >= 0; k--) {
      const ob = activeObs[k];
      if (ob.createdAt >= i) continue;
      const intersects = c.low <= ob.high && c.high >= ob.low;
      if (ob.touchedAt === null && intersects) ob.touchedAt = i;
      if (ob.dir === "bull" && c.close < ob.low) { ob.invalidatedAt = i; activeObs.splice(k, 1); }
      else if (ob.dir === "bear" && c.close > ob.high) { ob.invalidatedAt = i; activeObs.splice(k, 1); }
    }

    // --- Liquidity sweeps (pools confirmed strictly before candle i) ---
    if (a !== null) {
      for (const p of pools) {
        if (p.sweptAt !== null || p.brokenAt !== null) continue;
        if (p.confirmedAt >= i) continue;
        if (p.side === "buy") {
          if (c.high > p.level && c.close < p.level) {
            p.sweptAt = i;
            sweeps.push({ index: i, side: "buy", level: p.level, extreme: c.high, equal: p.equal, poolSwingIndex: p.swingIndex });
          } else if (c.close > p.level) {
            p.brokenAt = i;
          }
        } else {
          if (c.low < p.level && c.close > p.level) {
            p.sweptAt = i;
            sweeps.push({ index: i, side: "sell", level: p.level, extreme: c.low, equal: p.equal, poolSwingIndex: p.swingIndex });
          } else if (c.close < p.level) {
            p.brokenAt = i;
          }
        }
      }
    }

    // --- Structure breaks (close beyond active swing) ---
    let broke = null;
    if (activeHigh && c.close > activeHigh.price) {
      broke = { dir: "up", swing: activeHigh };
    } else if (activeLow && c.close < activeLow.price) {
      broke = { dir: "down", swing: activeLow };
    }
    if (broke) {
      const dir = broke.dir;
      const kind = (trend !== null && ((trend === "down" && dir === "up") || (trend === "up" && dir === "down")))
        ? "MSS" : "BOS";
      const body = Math.abs(c.close - c.open);
      const displacement = a !== null && body >= dispMult * a;
      const ev = {
        index: i, kind, dir,
        swingPrice: broke.swing.price, swingIndex: broke.swing.index,
        displacement,
        legLow: dir === "up" ? (latestLow ? latestLow.price : c.low) : null,
        legHigh: dir === "down" ? (latestHigh ? latestHigh.price : c.high) : null,
        extreme: dir === "up" ? c.high : c.low,
      };
      events.push(ev);
      trend = dir;
      if (dir === "up") activeHigh = null; else activeLow = null;

      // Order block: last opposite candle before a DISPLACEMENT break.
      // Zone = full high-low range of that candle (stated variant).
      if (displacement) {
        for (let j = i - 1; j >= Math.max(0, i - 6); j--) {
          const oc = candles[j];
          const isOpp = dir === "up" ? oc.close < oc.open : oc.close > oc.open;
          if (isOpp) {
            const ob = {
              id: obs.length, index: j, createdAt: i,
              dir: dir === "up" ? "bull" : "bear",
              low: oc.low, high: oc.high,
              breakIndex: i, breakKind: kind,
              invalidatedAt: null, touchedAt: null,
            };
            obs.push(ob);
            activeObs.push(ob);
            break;
          }
        }
      }
    }

    // --- Confirm swings whose confirmation candle just closed ---
    const confirmed = swingsByConfirm.get(i) || [];
    for (const s of confirmed) {
      if (s.type === "high") {
        latestHigh = s;
        if (!activeHigh || s.index > activeHigh.index) activeHigh = s;
        // liquidity pool (buy-side): merge equal highs within tolerance
        const tol = a !== null ? equalTolAtr * a : 0;
        const existing = pools.find((p) => p.side === "buy" && p.sweptAt === null && p.brokenAt === null &&
          Math.abs(p.level - s.price) <= tol);
        if (existing) {
          existing.level = Math.max(existing.level, s.price);
          existing.count++; existing.equal = true;
          existing.swingIndex = s.index; existing.confirmedAt = s.confirmedAt;
        } else {
          pools.push({ side: "buy", level: s.price, swingIndex: s.index, confirmedAt: s.confirmedAt, count: 1, equal: false, sweptAt: null, brokenAt: null });
        }
      } else {
        latestLow = s;
        if (!activeLow || s.index > activeLow.index) activeLow = s;
        const tol = a !== null ? equalTolAtr * a : 0;
        const existing = pools.find((p) => p.side === "sell" && p.sweptAt === null && p.brokenAt === null &&
          Math.abs(p.level - s.price) <= tol);
        if (existing) {
          existing.level = Math.min(existing.level, s.price);
          existing.count++; existing.equal = true;
          existing.swingIndex = s.index; existing.confirmedAt = s.confirmedAt;
        } else {
          pools.push({ side: "sell", level: s.price, swingIndex: s.index, confirmedAt: s.confirmedAt, count: 1, equal: false, sweptAt: null, brokenAt: null });
        }
      }
    }

    trendAt[i] = trend;
    lastSwingHighAt[i] = latestHigh;
    lastSwingLowAt[i] = latestLow;
    if (latestHigh && latestLow) {
      rangeHighAt[i] = latestHigh.price;
      rangeLowAt[i] = latestLow.price;
      eqAt[i] = (latestHigh.price + latestLow.price) / 2;
    }
  }

  return {
    atrArr, swings, events, sweeps, fvgs, obs, pools,
    trendAt, eqAt, rangeHighAt, rangeLowAt, lastSwingHighAt, lastSwingLowAt,
    params: { swingN, dispMult, fvgMinAtr, fvgMaxAge, equalTolAtr },
  };
}

// OTE zone for a displacement leg. Long: retracement 62-79% down from legHigh.
export function oteZone(legLow, legHigh, dir) {
  const range = legHigh - legLow;
  if (range <= 0) return null;
  if (dir === "up") return { low: legHigh - 0.79 * range, high: legHigh - 0.62 * range };
  return { low: legLow + 0.62 * range, high: legLow + 0.79 * range };
}
