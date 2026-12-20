// Fetch v7 scalping data (5m/15m gold):
//  1. Dukascopy XAUUSD 5m — aggregated from the v5 min1 day cache
//     (data/.cache-v5, bid/ask mid, 2019-01-01 -> 2026-12-18). No network.
//     Saves data/XAUUSD-5m-long.json (large; reproduced by this script,
//     not pushed to GitHub).
//  2. Yahoo GC=F 5m + 15m — paginated 59d windows (Yahoo caps intraday
//     <1h history at ~60d; we take whatever it returns and state ranges).
//     Saves data/GC-5m.json, data/GC-15m-long.json.
//  3. Coinbase PAXG-USD 5m — paginated backwards (300/call) to exhaustion.
//     Saves data/PAXG-5m.json. (PAXG-USD-15m.json already secured by v5.)
// Candle schema matches the other data files. Nulls dropped, gaps recorded.
import { writeFileSync, readFileSync, readdirSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseYahooChart, gapStats } from "./fetch-xau.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const CACHE_DIR = join(here, ".cache-v5");
const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const MIN5 = 300000, MIN15 = 900000;

function dedupe(candles) {
  const m = new Map();
  for (const c of candles) m.set(c.openTime, c);
  return [...m.values()].sort((a, b) => a.openTime - b.openTime);
}

function save(file, meta, candles, stepMs, droppedNulls) {
  const out = {
    ...meta,
    fetchedAt: new Date().toISOString(),
    synthetic: false,
    candleCount: candles.length,
    firstCandle: candles.length ? new Date(candles[0].openTime).toISOString() : null,
    lastCandle: candles.length ? new Date(candles[candles.length - 1].openTime).toISOString() : null,
    droppedNullCandles: droppedNulls,
    ...gapStats(candles, stepMs),
    candles,
  };
  writeFileSync(join(here, file), JSON.stringify(out));
  console.log(`${file}: ${candles.length} candles ${out.firstCandle} -> ${out.lastCandle} (nulls ${droppedNulls}, gaps ${out.gaps}, maxGap ${out.maxGapHours}h)`);
  return out;
}

// ---------- 1. Dukascopy 5m from min1 cache ----------
function aggregateMinutes(minutes, stepMs) {
  const buckets = new Map();
  for (const m of minutes) {
    const t = Math.floor(m.openTime / stepMs) * stepMs;
    let b = buckets.get(t);
    if (!b) { b = { openTime: t, open: m.open, high: m.high, low: m.low, close: m.close, volume: 0, n: 0 }; buckets.set(t, b); }
    b.high = Math.max(b.high, m.high); b.low = Math.min(b.low, m.low);
    b.close = m.close; b.volume += m.volume; b.n++;
  }
  const out = [...buckets.values()].sort((a, b) => a.openTime - b.openTime);
  // Drop a trailing partial bucket (still forming at cache end).
  if (out.length) {
    const last = out[out.length - 1];
    const lastMin = minutes[minutes.length - 1];
    if (last.openTime + stepMs > lastMin.openTime + 60000) out.pop();
  }
  return out.map(({ n, ...c }) => c);
}

function buildDukascopy5m() {
  if (!existsSync(CACHE_DIR)) throw new Error("data/.cache-v5 missing — run data/fetch-v5.mjs first");
  const files = readdirSync(CACHE_DIR).filter((f) => f.startsWith("xauusd-min-") && f.endsWith(".json")).sort();
  const minutes = [];
  for (const f of files) {
    try { minutes.push(...JSON.parse(readFileSync(join(CACHE_DIR, f), "utf8"))); } catch { /* gap stays visible */ }
  }
  minutes.sort((a, b) => a.openTime - b.openTime);
  console.log(`Dukascopy cache: ${files.length} day files, ${minutes.length} traded minutes`);
  if (minutes.length < 100000) throw new Error(`only ${minutes.length} minutes in cache`);
  const m5 = aggregateMinutes(minutes, MIN5);
  save("XAUUSD-5m-long.json", {
    symbol: "XAUUSD", interval: "5m",
    label: "Spot gold XAU/USD (Dukascopy CFD feed, bid/ask mid)",
    source: "dukascopy-datafeed-min1-mid (v5 cache, aggregated by fetch-v7)",
  }, m5, MIN5, 0);
}

// ---------- 2. Yahoo GC=F 5m / 15m ----------
async function fetchYahoo(interval, period1, period2) {
  const url = `https://query1.finance.yahoo.com/v8/finance/chart/GC=F?interval=${interval}&period1=${period1}&period2=${period2}&includePrePost=false`;
  const r = await fetch(url, { headers: { "User-Agent": UA, Accept: "application/json" } });
  if (!r.ok) throw new Error(`Yahoo ${interval} HTTP ${r.status}`);
  return parseYahooChart(await r.json());
}

async function fetchYahooPaged(interval, windows, stepMs, file) {
  const now = Math.floor(Date.now() / 1000);
  let all = [], nulls = 0;
  for (let w = 0; w < windows; w++) {
    const p2 = now - w * 59 * 86400;
    const p1 = p2 - 59 * 86400;
    try {
      const { candles, droppedNulls } = await fetchYahoo(interval, p1, p2);
      all.push(...candles); nulls += droppedNulls;
      console.log(`GC ${interval} window ${w}: +${candles.length}`);
      if (candles.length < 50) break;
    } catch (e) { console.log(`GC ${interval} window ${w} failed: ${e.message}`); break; }
    await sleep(600);
  }
  all = dedupe(all);
  if (all.length < 200) throw new Error(`GC=F ${interval} only ${all.length} candles`);
  save(file, { symbol: "GC=F", interval, label: "COMEX gold futures (XAUUSD proxy)", source: "yahoo-finance" }, all, stepMs, nulls);
}

// ---------- 3. Coinbase PAXG-USD 5m ----------
async function fetchPaxg5m() {
  let all = [];
  let end = Date.now();
  const floor = Date.UTC(2024, 0, 1);
  for (let page = 0; page < 900 && end > floor; page++) {
    const start = end - 300 * MIN5;
    const url = `https://api.exchange.coinbase.com/products/PAXG-USD/candles?granularity=300&start=${new Date(start).toISOString()}&end=${new Date(end).toISOString()}`;
    const r = await fetch(url, { headers: { "User-Agent": UA } });
    if (!r.ok) { console.log(`PAXG 5m page ${page} HTTP ${r.status}`); break; }
    const rows = await r.json();
    if (!Array.isArray(rows) || !rows.length) break;
    for (const row of rows) all.push({ openTime: +row[0] * 1000, open: +row[3], high: +row[2], low: +row[1], close: +row[4], volume: +row[5] });
    end = start;
    if (page % 100 === 99) console.log(`PAXG 5m: ${page + 1} pages, ${all.length} rows, back to ${new Date(end).toISOString()}`);
    await sleep(250);
  }
  all = dedupe(all);
  if (all.length < 1000) throw new Error(`PAXG 5m only ${all.length} candles`);
  save("PAXG-5m.json", { symbol: "PAXG-USD", interval: "5m", label: "PAX Gold tokenized gold (24/7 cross-check)", source: "coinbase-public-candles" }, all, MIN5, 0);
}

async function main() {
  const only = (process.argv.find((a) => a.startsWith("--only=")) || "").slice(7).split(",").filter(Boolean);
  const run = async (name, fn) => {
    if (only.length && !only.includes(name)) return;
    try { await fn(); } catch (e) { console.log(`${name} FAILED: ${e.message}`); }
  };
  await run("dukascopy5m", async () => buildDukascopy5m());
  await run("gc5m", () => fetchYahooPaged("5m", 3, MIN5, "GC-5m.json"));
  await run("gc15m", () => fetchYahooPaged("15m", 8, MIN15, "GC-15m-long.json"));
  await run("paxg5m", fetchPaxg5m);
}

if (import.meta.url === `file://${process.argv[1]}`) main().catch((e) => { console.error(e); process.exit(1); });
