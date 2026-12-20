// Candle aggregation: 1h -> 4h (or any whole multiple of the base interval).
// Buckets are aligned to UTC boundaries of the target interval. Only complete
// buckets (exactly `factor` constituent candles, contiguous) are emitted, so
// gaps and partial edge buckets never fabricate a candle.

export function aggregateCandles(candles, factor = 4, baseMs = 3600_000) {
  if (!Number.isInteger(factor) || factor < 1) throw new Error("factor must be a positive integer");
  if (factor === 1) return candles.map((c) => ({ ...c, constituents: 1 }));
  const bucketMs = baseMs * factor;
  const out = [];
  let bucket = null;
  let bucketStart = null;

  const flush = () => {
    if (bucket && bucket.length === factor) {
      // Contiguity check: constituent openTimes must step by baseMs.
      let contiguous = true;
      for (let k = 1; k < bucket.length; k++) {
        if (bucket[k].openTime - bucket[k - 1].openTime !== baseMs) { contiguous = false; break; }
      }
      if (contiguous) {
        out.push({
          openTime: bucketStart,
          open: bucket[0].open,
          high: Math.max(...bucket.map((c) => c.high)),
          low: Math.min(...bucket.map((c) => c.low)),
          close: bucket[bucket.length - 1].close,
          volume: bucket.reduce((s, c) => s + c.volume, 0),
          constituents: factor,
        });
      }
    }
    bucket = null;
    bucketStart = null;
  };

  for (const c of candles) {
    const start = Math.floor(c.openTime / bucketMs) * bucketMs;
    if (bucketStart === null || start !== bucketStart) {
      flush();
      bucketStart = start;
      bucket = [c];
    } else {
      bucket.push(c);
    }
  }
  flush();
  return out;
}
