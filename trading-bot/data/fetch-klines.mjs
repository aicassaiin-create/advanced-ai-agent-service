// Fetch PUBLIC Binance klines (no API key needed for public market data).
// Falls back to a clearly-labelled synthetic dataset if the network is blocked.
// Usage: node data/fetch-klines.mjs [SYMBOL] [INTERVAL] [LIMIT]

import { writeFileSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const symbol = process.argv[2] || "BTCUSDT";
const interval = process.argv[3] || "1h";
const limit = Number(process.argv[4] || 1000);

function syntheticCandles(n = 1000, seed = 42) {
  // Seeded random walk with regime shifts. SYNTHETIC — not market data.
  let s = seed;
  const rand = () => { s = (s * 1103515245 + 12345) % 2147483648; return s / 2147483648; };
  const candles = [];
  let price = 60000;
  const start = Date.UTC(2026, 0, 1);
  for (let i = 0; i < n; i++) {
    const regime = Math.sin(i / 120) * 0.0015;
    const drift = regime + (rand() - 0.5) * 0.004;
    const open = price;
    const close = open * (1 + drift);
    const high = Math.max(open, close) * (1 + rand() * 0.0015);
    const low = Math.min(open, close) * (1 - rand() * 0.0015);
    const volume = 100 + rand() * 900 + Math.abs(drift) * 50000;
    candles.push({ openTime: start + i * 3600_000, open, high, low, close, volume });
    price = close;
  }
  return candles;
}

async function main() {
  mkdirSync(here, { recursive: true });
  const out = join(here, `${symbol}-${interval}.json`);
  try {
    const url = `https://api.binance.com/api/v3/klines?symbol=${symbol}&interval=${interval}&limit=${limit}`;
    const res = await fetch(url, { signal: AbortSignal.timeout(20000) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const raw = await res.json();
    const candles = raw.map((k) => ({
      openTime: k[0], open: Number(k[1]), high: Number(k[2]),
      low: Number(k[3]), close: Number(k[4]), volume: Number(k[5]),
    }));
    writeFileSync(out, JSON.stringify({ symbol, interval, synthetic: false, source: "Binance public API", fetchedAt: new Date().toISOString(), candles }, null, 2));
    console.log(`Fetched ${candles.length} real candles for ${symbol} ${interval} -> ${out}`);
  } catch (err) {
    console.warn(`Public API fetch failed (${err.message}). Generating SYNTHETIC fallback dataset (seeded random walk, NOT real market data).`);
    const candles = syntheticCandles(limit);
    writeFileSync(out, JSON.stringify({ symbol, interval, synthetic: true, source: "synthetic fallback (network unavailable)", fetchedAt: new Date().toISOString(), candles }, null, 2));
    console.log(`Wrote ${candles.length} SYNTHETIC candles -> ${out}`);
  }
}

main();
