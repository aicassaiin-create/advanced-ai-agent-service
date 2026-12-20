// Fetch ~3 years of REAL 1h candles for BTC-USD and ETH-USD from the
// Coinbase public candles API (no API key). Paginates backwards 300 candles
// per request. Saves data/<SYM>-1h-3y.json with fetch metadata.
// Usage: node data/fetch-v3.mjs [years]

import { writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const YEARS = Number(process.argv[2] || 3);
const HOUR = 3600_000;
const TARGET = Math.floor(YEARS * 365.25 * 24);
const PRODUCTS = ["BTC-USD", "ETH-USD"];

async function fetchJson(url, tries = 4) {
  let lastErr = null;
  for (let a = 0; a < tries; a++) {
    try {
      const r = await fetch(url, { headers: { "User-Agent": "Mozilla/5.0 (trading-bot-lab research)" } });
      if (r.status === 429 || r.status >= 500) throw new Error(`HTTP ${r.status}`);
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      return await r.json();
    } catch (e) {
      lastErr = e;
      await new Promise((res) => setTimeout(res, 800 * (a + 1)));
    }
  }
  throw lastErr;
}

async function fetchCoinbase3y(product, target) {
  const out = [];
  const seen = new Set();
  let end = Date.now();
  const maxPages = Math.ceil(target / 300) + 5;
  for (let page = 0; page < maxPages; page++) {
    const start = end - 300 * HOUR;
    const url = `https://api.exchange.coinbase.com/products/${product}/candles?granularity=3600&start=${new Date(start).toISOString()}&end=${new Date(end).toISOString()}`;
    const rows = await fetchJson(url);
    if (!Array.isArray(rows) || rows.length === 0) break;
    for (const r of rows) {
      // Coinbase row: [timeSec, low, high, open, close, volume]
      const openTime = Number(r[0]) * 1000;
      if (seen.has(openTime)) continue;
      seen.add(openTime);
      out.push({
        openTime,
        open: Number(r[3]), high: Number(r[2]), low: Number(r[1]),
        close: Number(r[4]), volume: Number(r[5]),
      });
    }
    end = start;
    if (page % 10 === 0) console.log(`  ${product}: page ${page}, ${out.length} candles so far`);
    if (out.length >= target) break;
    await new Promise((res) => setTimeout(res, 250));
  }
  out.sort((a, b) => a.openTime - b.openTime);
  // Drop the still-forming current candle (openTime + 1h in the future).
  const now = Date.now();
  const complete = out.filter((c) => c.openTime + HOUR <= now);
  return complete.slice(-target);
}

function sanity(candles) {
  if (candles.length < 5000) throw new Error(`only ${candles.length} candles`);
  let maxGapH = 0, gaps = 0;
  for (let i = 0; i < candles.length; i++) {
    const c = candles[i];
    if (!(c.close > 0) || !(c.high >= c.low) || !(c.high >= c.open) || !(c.low <= c.close)) {
      throw new Error(`bad candle at ${i}`);
    }
    if (i > 0) {
      const gapH = (c.openTime - candles[i - 1].openTime) / HOUR;
      if (gapH !== 1) gaps++;
      maxGapH = Math.max(maxGapH, gapH);
    }
  }
  return { maxGapH, gaps };
}

for (const product of PRODUCTS) {
  console.log(`Fetching ${product} ~${YEARS}y of 1h candles (target ${TARGET}) ...`);
  const candles = await fetchCoinbase3y(product, TARGET);
  const { maxGapH, gaps } = sanity(candles);
  const payload = {
    symbol: product,
    interval: "1h",
    source: "coinbase-public-candles",
    fetchedAt: new Date().toISOString(),
    synthetic: false,
    candleCount: candles.length,
    firstCandle: new Date(candles[0].openTime).toISOString(),
    lastCandle: new Date(candles[candles.length - 1].openTime).toISOString(),
    maxGapHours: maxGapH,
    gapCount: gaps,
    candles,
  };
  const outPath = join(here, `${product}-1h-3y.json`);
  writeFileSync(outPath, JSON.stringify(payload));
  console.log(`REAL data saved: ${product} ${candles.length} candles, ${payload.firstCandle} -> ${payload.lastCandle}, max gap ${maxGapH}h, gaps ${gaps}`);
  console.log(`Saved to ${outPath}`);
}
