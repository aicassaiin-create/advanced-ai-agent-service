// Fetch gold data: GC=F (COMEX gold futures, Yahoo) primary + PAXG-USD (Coinbase) cross-check.
// Saves data/GC-1h.json, data/GC-15m.json (recent, if available), data/PAXG-USD-1h.json.
// Candle schema matches data/BTC-USD-1h-real.json: {openTime(ms),open,high,low,close,volume}.
// Null Yahoo candles (market closed) are dropped; session gaps recorded, never forward-filled.
import { writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function parseYahooChart(json) {
  const res = json?.chart?.result?.[0];
  if (!res || !Array.isArray(res.timestamp)) return { candles: [], droppedNulls: 0 };
  const q = res.indicators?.quote?.[0] || {};
  const candles = [];
  let droppedNulls = 0;
  for (let i = 0; i < res.timestamp.length; i++) {
    const o = q.open?.[i], h = q.high?.[i], l = q.low?.[i], c = q.close?.[i];
    if (o == null || h == null || l == null || c == null || !(c > 0)) { droppedNulls++; continue; }
    candles.push({
      openTime: res.timestamp[i] * 1000,
      open: +o, high: +h, low: +l, close: +c,
      volume: +(q.volume?.[i] ?? 0) || 0,
    });
  }
  candles.sort((a, b) => a.openTime - b.openTime);
  return { candles, droppedNulls };
}

export function gapStats(candles, stepMs) {
  let gaps = 0, maxGapMs = 0, gapHoursTotal = 0;
  for (let i = 1; i < candles.length; i++) {
    const d = candles[i].openTime - candles[i - 1].openTime;
    if (d > stepMs * 1.5) { gaps++; gapHoursTotal += d / 3600000 - stepMs / 3600000; }
    if (d > maxGapMs) maxGapMs = d;
  }
  return { gaps, maxGapHours: +(maxGapMs / 3600000).toFixed(2), gapHoursTotal: +gapHoursTotal.toFixed(1) };
}

async function fetchYahoo(interval, period1, period2) {
  const url = `https://query1.finance.yahoo.com/v8/finance/chart/GC=F?interval=${interval}&period1=${period1}&period2=${period2}&includePrePost=false`;
  const r = await fetch(url, { headers: { "User-Agent": UA, Accept: "application/json" } });
  if (!r.ok) throw new Error(`Yahoo ${interval} HTTP ${r.status}`);
  return parseYahooChart(await r.json());
}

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
  console.log(`${file}: ${candles.length} candles ${out.firstCandle} -> ${out.lastCandle} (nulls dropped ${droppedNulls}, gaps ${out.gaps}, maxGap ${out.maxGapHours}h)`);
  return out;
}

async function main() {
  const now = Math.floor(Date.now() / 1000);
  // GC=F 1h: paginate in ~350-day windows back ~3 years (Yahoo 1h intraday typically ~2y).
  let gc = [], nulls = 0;
  for (let w = 0; w < 4; w++) {
    const p2 = now - w * 350 * 86400;
    const p1 = p2 - 350 * 86400;
    try {
      const { candles, droppedNulls } = await fetchYahoo("1h", p1, p2);
      gc.push(...candles); nulls += droppedNulls;
      console.log(`GC 1h window ${w}: +${candles.length}`);
      if (candles.length < 50) break;
    } catch (e) { console.log(`GC 1h window ${w} failed: ${e.message}`); break; }
    await sleep(600);
  }
  gc = dedupe(gc);
  if (gc.length < 1000) throw new Error(`GC=F only ${gc.length} candles`);
  save("GC-1h.json", { symbol: "GC=F", interval: "1h", label: "COMEX gold futures (XAUUSD proxy)", source: "yahoo-finance" }, gc, 3600000, nulls);

  // GC=F 15m recent (~60 days if available).
  try {
    const { candles, droppedNulls } = await fetchYahoo("15m", now - 59 * 86400, now);
    if (candles.length > 200) save("GC-15m.json", { symbol: "GC=F", interval: "15m", label: "COMEX gold futures (XAUUSD proxy)", source: "yahoo-finance" }, dedupe(candles), 900000, droppedNulls);
    else console.log(`GC 15m: only ${candles.length}, skipped`);
  } catch (e) { console.log(`GC 15m failed: ${e.message}`); }

  // PAXG-USD 1h Coinbase, page backwards ~2 years (300/call).
  let paxg = [];
  let end = Date.now();
  const floor = end - 730 * 86400000;
  for (let page = 0; page < 70 && end > floor; page++) {
    const start = end - 300 * 3600000;
    const url = `https://api.exchange.coinbase.com/products/PAXG-USD/candles?granularity=3600&start=${new Date(start).toISOString()}&end=${new Date(end).toISOString()}`;
    const r = await fetch(url, { headers: { "User-Agent": UA } });
    if (!r.ok) { console.log(`PAXG page ${page} HTTP ${r.status}`); break; }
    const rows = await r.json();
    if (!Array.isArray(rows) || !rows.length) break;
    for (const row of rows) paxg.push({ openTime: +row[0] * 1000, open: +row[3], high: +row[2], low: +row[1], close: +row[4], volume: +row[5] });
    end = start;
    await sleep(300);
  }
  paxg = dedupe(paxg);
  if (paxg.length > 500) save("PAXG-USD-1h.json", { symbol: "PAXG-USD", interval: "1h", label: "PAX Gold tokenized gold (24/7 cross-check)", source: "coinbase-public-candles" }, paxg, 3600000, 0);
  else console.log(`PAXG: only ${paxg.length}, skipped`);
}

if (import.meta.url === `file://${process.argv[1]}`) main().catch((e) => { console.error(e); process.exit(1); });
