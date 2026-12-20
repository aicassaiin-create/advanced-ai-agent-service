// Fetch REAL public market data (no API key needed) for the v2 benchmark.
// Sources tried in order: Kraken public OHLC, then Coinbase public candles.
// Binance public API returns HTTP 451 from some networks, so it is not used here.
// Saves data/BTC-USD-1h-real.json labelled with source + fetch date, synthetic=false.
// If every real source fails, falls back to the existing synthetic file and says so loudly.
// Usage: node data/fetch-real.mjs [targetCandles]

import { writeFileSync, readFileSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const TARGET = Number(process.argv[2] || 4000);
const HOUR = 3600_000;

async function fetchJson(url) {
  const r = await fetch(url, { headers: { "User-Agent": "Mozilla/5.0 (trading-bot-lab research)" } });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return r.json();
}

function dedupeSort(candles) {
  const map = new Map();
  for (const c of candles) map.set(c.openTime, c);
  return [...map.values()].sort((a, b) => a.openTime - b.openTime);
}

// Kraken OHLC returns max 720 candles per call; paginate forward with `since`.
async function fetchKraken(target) {
  const out = [];
  let since = Math.floor(Date.now() / 1000) - target * 3600 - 720 * 3600;
  for (let page = 0; page < 12; page++) {
    const url = `https://api.kraken.com/0/public/OHLC?pair=XBTUSD&interval=60&since=${since}`;
    const j = await fetchJson(url);
    if (j.error && j.error.length) throw new Error(`Kraken: ${j.error.join(",")}`);
    const rows = j.result.XXBTZUSD || j.result.XBTUSD;
    if (!rows || rows.length === 0) break;
    for (const r of rows) {
      out.push({
        openTime: Number(r[0]) * 1000,
        open: Number(r[1]), high: Number(r[2]), low: Number(r[3]),
        close: Number(r[4]), volume: Number(r[6]),
      });
    }
    const last = Number(rows[rows.length - 1][0]);
    if (last <= since) break;
    since = last;
    if (out.length >= target + 720) break;
    await new Promise((res) => setTimeout(res, 1100)); // Kraken public rate limit ~1 req/s
  }
  return dedupeSort(out).slice(-target);
}

// Coinbase public candles: max 300 per call, page backwards with start/end.
async function fetchCoinbase(target) {
  const out = [];
  let end = Date.now();
  for (let page = 0; page < 40; page++) {
    const start = end - 300 * HOUR;
    const url = `https://api.exchange.coinbase.com/products/BTC-USD/candles?granularity=3600&start=${new Date(start).toISOString()}&end=${new Date(end).toISOString()}`;
    const rows = await fetchJson(url);
    if (!Array.isArray(rows) || rows.length === 0) break;
    for (const r of rows) {
      // Coinbase row: [timeSec, low, high, open, close, volume]
      out.push({
        openTime: Number(r[0]) * 1000,
        open: Number(r[3]), high: Number(r[2]), low: Number(r[1]),
        close: Number(r[4]), volume: Number(r[5]),
      });
    }
    end = start;
    if (out.length >= target) break;
    await new Promise((res) => setTimeout(res, 350));
  }
  return dedupeSort(out).slice(-target);
}

function sanity(candles) {
  if (candles.length < 500) throw new Error(`only ${candles.length} candles`);
  for (let i = 1; i < candles.length; i++) {
    if (!(candles[i].close > 0) || !(candles[i].high >= candles[i].low)) throw new Error("bad candle values");
  }
  // Hourly continuity: allow small gaps but report the largest.
  let maxGapH = 0;
  for (let i = 1; i < candles.length; i++) {
    maxGapH = Math.max(maxGapH, (candles[i].openTime - candles[i - 1].openTime) / HOUR);
  }
  return maxGapH;
}

// Coinbase first: it pages backwards for depth. Kraken OHLC only serves the
// most recent ~720 candles, so it is the fallback for shorter history.
const sources = [
  ["coinbase-public-candles", fetchCoinbase],
  ["kraken-public-ohlc", fetchKraken],
];

let saved = false;
for (const [name, fn] of sources) {
  try {
    console.log(`Trying ${name} ...`);
    const candles = await fn(TARGET);
    const maxGapH = sanity(candles);
    const payload = {
      symbol: "BTC-USD",
      interval: "1h",
      source: name,
      fetchedAt: new Date().toISOString(),
      synthetic: false,
      candleCount: candles.length,
      firstCandle: new Date(candles[0].openTime).toISOString(),
      lastCandle: new Date(candles[candles.length - 1].openTime).toISOString(),
      maxGapHours: maxGapH,
      candles,
    };
    const outPath = join(here, "BTC-USD-1h-real.json");
    writeFileSync(outPath, JSON.stringify(payload));
    console.log(`REAL data saved: ${candles.length} candles from ${name}, ${payload.firstCandle} -> ${payload.lastCandle}, max gap ${maxGapH}h`);
    console.log(`Saved to ${outPath}`);
    saved = true;
    break;
  } catch (e) {
    console.log(`${name} failed: ${e.message}`);
  }
}

if (!saved) {
  const synthPath = join(here, "BTCUSDT-1h.json");
  if (existsSync(synthPath)) {
    const d = JSON.parse(readFileSync(synthPath, "utf8"));
    console.log(`WARNING: all real sources failed. Existing dataset synthetic=${d.synthetic} remains; benchmark will run on SYNTHETIC data and must be labelled as such (not market evidence).`);
  } else {
    console.log("WARNING: all real sources failed and no fallback dataset exists. Run node data/fetch-klines.mjs first.");
  }
  process.exit(2);
}
