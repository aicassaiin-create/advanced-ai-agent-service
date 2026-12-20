// v5 gold data acquisition: longest possible gold hourly history + 15m series.
// Paper/research only, public data, no API keys.
//
// Sources:
//  1. Dukascopy XAUUSD spot CFD feed (datafeed.dukascopy.com, HTTP only —
//     HTTPS returns empty reply/timeout from this network). Per-day
//     ASK/BID candles_min_1 .bi5 files (LZMA, 24-byte records:
//     [secOffset int32BE, open, close, low, high int32BE /1000, vol float32BE]).
//     Mid = (ask+bid)/2 per minute, aggregated to 1h and 15m.
//     Decoded via `xz -dc --format=lzma` (child_process).
//  2. Binance Vision PAXGUSDT 1h + 15m (data-api.binance.vision, paginate).
//  3. OKX XAUT-USDT 1H history-candles (paginate with after=).
//  4. Coinbase PAXG-USD 15m (granularity=900) back to listing (2025-05-01),
//     plus PAXG-USD 1h refresh (overwrite only if strictly longer).
//  5. Yahoo GC=F 15m refresh (overwrite only if longer); XAUUSD=X 1h probe.
//
// Schema matches existing data/*.json exactly. Caching: a source is skipped
// if its output file exists and looks complete (lastCandle within 3 days of
// now) unless --force. Dukascopy per-day decoded minutes are cached under
// data/.cache-v5/ so reruns resume instead of re-downloading.
// Rate limiting: global <=5 req/s. Validation: monotonic timestamps, OHLC
// sanity, no NaNs; cross-check vs GC-1h (close correlation, median |%diff|).
//
// Usage: node data/fetch-v5.mjs [--force] [--only=dukascopy,binance,okx,coinbase,yahoo]

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { spawn } from "node:child_process";

const here = dirname(fileURLToPath(import.meta.url));
const CACHE_DIR = join(here, ".cache-v5");
const FORCE = process.argv.includes("--force");
const onlyArg = process.argv.find((a) => a.startsWith("--only="));
const ONLY = onlyArg ? onlyArg.slice(7).split(",") : null;
const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36";
const HOUR = 3600_000, MIN15 = 900_000;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------- global rate limiter (<=5 req/s) ----------
let lastReqAt = 0;
let rateChain = Promise.resolve();
function rateLimit() {
  rateChain = rateChain.then(async () => {
    const wait = Math.max(0, lastReqAt + 210 - Date.now());
    if (wait) await sleep(wait);
    lastReqAt = Date.now();
  });
  return rateChain;
}

async function fetchRetry(url, { binary = false, tries = 3, headers = {} } = {}) {
  let lastErr = null;
  for (let a = 0; a < tries; a++) {
    try {
      await rateLimit();
      const r = await fetch(url, { headers: { "User-Agent": UA, ...headers } });
      if (r.status === 404) return { status: 404, body: null };
      if (r.status === 429 || r.status >= 500) throw new Error(`HTTP ${r.status}`);
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const body = binary ? Buffer.from(await r.arrayBuffer()) : await r.json();
      return { status: r.status, body };
    } catch (e) {
      lastErr = e;
      await sleep(700 * (a + 1) * (a + 1));
    }
  }
  throw lastErr;
}

// ---------- schema helpers ----------
export function gapStats(candles, stepMs) {
  let gaps = 0, maxGapMs = 0, gapHoursTotal = 0;
  for (let i = 1; i < candles.length; i++) {
    const d = candles[i].openTime - candles[i - 1].openTime;
    if (d > stepMs * 1.5) { gaps++; gapHoursTotal += d / 3600000 - stepMs / 3600000; }
    if (d > maxGapMs) maxGapMs = d;
  }
  return { gaps, maxGapHours: +(maxGapMs / 3600000).toFixed(2), gapHoursTotal: +gapHoursTotal.toFixed(1) };
}

function dedupe(candles) {
  const m = new Map();
  for (const c of candles) m.set(c.openTime, c);
  return [...m.values()].sort((a, b) => a.openTime - b.openTime);
}

function validate(candles, name) {
  let bad = 0;
  for (let i = 0; i < candles.length; i++) {
    const c = candles[i];
    if (![c.open, c.high, c.low, c.close, c.volume].every(Number.isFinite)) bad++;
    else if (!(c.high >= Math.max(c.open, c.close) - 1e-9 && c.low <= Math.min(c.open, c.close) + 1e-9 && c.close > 0)) bad++;
    if (i > 0 && c.openTime <= candles[i - 1].openTime) bad++;
  }
  if (bad) console.log(`  WARNING ${name}: ${bad} sanity violations`);
  return bad;
}

function save(file, meta, candles, stepMs, droppedNulls = 0) {
  candles = dedupe(candles);
  validate(candles, file);
  // Canonical key order matching existing data/*.json exactly.
  const out = {
    symbol: meta.symbol,
    interval: meta.interval,
    label: meta.label,
    source: meta.source,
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
  console.log(`${file}: ${candles.length} candles ${out.firstCandle} -> ${out.lastCandle} (gaps ${out.gaps}, maxGap ${out.maxGapHours}h)`);
  return out;
}

function isComplete(file) {
  if (FORCE) return false;
  const p = join(here, file);
  if (!existsSync(p)) return false;
  try {
    const j = JSON.parse(readFileSync(p, "utf8"));
    if (!j.candleCount || !j.lastCandle) return false;
    const schema = ["symbol", "interval", "label", "source", "fetchedAt", "synthetic", "candleCount", "firstCandle", "lastCandle", "droppedNullCandles", "gaps", "maxGapHours", "gapHoursTotal", "candles"];
    if (JSON.stringify(Object.keys(j)) !== JSON.stringify(schema)) return false;
    return Date.now() - Date.parse(j.lastCandle) < 3 * 86400000;
  } catch { return false; }
}

function existingCount(file) {
  try { return JSON.parse(readFileSync(join(here, file), "utf8")).candleCount || 0; } catch { return 0; }
}

function dropForming(candles, stepMs) {
  const now = Date.now();
  return candles.filter((c) => c.openTime + stepMs <= now);
}

// ---------- cross-check vs GC-1h ----------
function crossCheck(candles, name) {
  let gc;
  try { gc = JSON.parse(readFileSync(join(here, "GC-1h.json"), "utf8")).candles; }
  catch { console.log(`  cross-check ${name}: GC-1h.json missing, skipped`); return null; }
  const gcMap = new Map(gc.map((c) => [c.openTime, c.close]));
  const xs = [], ys = [], diffs = [];
  for (const c of candles) {
    const g = gcMap.get(c.openTime);
    if (g != null && c.close > 0) { xs.push(c.close); ys.push(g); diffs.push(Math.abs(c.close - g) / g * 100); }
  }
  if (xs.length < 50) { console.log(`  cross-check ${name}: only ${xs.length} overlapping hours vs GC`); return null; }
  const mx = xs.reduce((a, b) => a + b, 0) / xs.length, my = ys.reduce((a, b) => a + b, 0) / ys.length;
  let num = 0, dx = 0, dy = 0;
  for (let i = 0; i < xs.length; i++) { num += (xs[i] - mx) * (ys[i] - my); dx += (xs[i] - mx) ** 2; dy += (ys[i] - my) ** 2; }
  const corr = num / Math.sqrt(dx * dy);
  diffs.sort((a, b) => a - b);
  const med = diffs[Math.floor(diffs.length / 2)];
  console.log(`  cross-check ${name} vs GC-1h: overlap ${xs.length}h, close corr ${corr.toFixed(5)}, median |diff| ${med.toFixed(3)}%`);
  return { overlap: xs.length, corr, medianAbsPctDiff: med };
}

// ---------- 1. Dukascopy ----------
function xzDecompress(buf) {
  return new Promise((resolve, reject) => {
    const p = spawn("xz", ["-dc", "--format=lzma"]);
    const chunks = [];
    p.stdout.on("data", (d) => chunks.push(d));
    p.on("error", reject);
    p.on("close", (code) => code === 0 ? resolve(Buffer.concat(chunks)) : reject(new Error(`xz exit ${code}`)));
    p.stdin.end(buf);
  });
}

// Decode one day of ASK or BID minute candles -> Map(secOffset -> {o,c,l,h,v})
async function dukascopyDaySide(y, m0, d, side) {
  const mm = String(m0).padStart(2, "0"), dd = String(d).padStart(2, "0");
  const url = `http://datafeed.dukascopy.com/datafeed/XAUUSD/${y}/${mm}/${dd}/${side}_candles_min_1.bi5`;
  const { status, body } = await fetchRetry(url, { binary: true, headers: { Referer: "https://www.dukascopy.com/", Accept: "*/*" } });
  if (status === 404 || !body || body.length === 0) return null;
  const raw = await xzDecompress(body);
  const map = new Map();
  for (let o = 0; o + 24 <= raw.length; o += 24) {
    const sec = raw.readInt32BE(o);
    const open = raw.readInt32BE(o + 4) / 1000, close = raw.readInt32BE(o + 8) / 1000;
    const low = raw.readInt32BE(o + 12) / 1000, high = raw.readInt32BE(o + 16) / 1000;
    const vol = raw.readFloatBE(o + 20);
    if (open > 0 && close > 0) map.set(sec, { open, close, low, high, vol });
  }
  return map;
}

function dukascopyCacheFile(y, m0, d) {
  return join(CACHE_DIR, `xauusd-min-${y}-${String(m0).padStart(2, "0")}-${String(d).padStart(2, "0")}.json`);
}

async function dukascopyDayMinutes(y, m0, d) {
  const cacheFile = dukascopyCacheFile(y, m0, d);
  const now = new Date();
  const isToday = y === now.getUTCFullYear() && m0 === now.getUTCMonth() && d === now.getUTCDate();
  if (!FORCE && !isToday && existsSync(cacheFile)) {
    try { return JSON.parse(readFileSync(cacheFile, "utf8")); } catch { /* refetch */ }
  }
  const [ask, bid] = await Promise.all([dukascopyDaySide(y, m0, d, "ASK"), dukascopyDaySide(y, m0, d, "BID")]);
  const dayStart = Date.UTC(y, m0, d);
  const minutes = [];
  if (ask && bid) {
    for (const [sec, a] of ask) {
      const b = bid.get(sec);
      if (!b) continue;
      const vol = (a.vol || 0) + (b.vol || 0);
      if (!(vol > 0)) continue; // market-closed / flat padding minutes
      minutes.push({
        openTime: dayStart + sec * 1000,
        open: (a.open + b.open) / 2, high: (a.high + b.high) / 2,
        low: (a.low + b.low) / 2, close: (a.close + b.close) / 2, volume: vol,
      });
    }
    minutes.sort((x, z) => x.openTime - z.openTime);
  }
  writeFileSync(cacheFile, JSON.stringify(minutes));
  return minutes;
}

function aggregate(minutes, stepMs) {
  const buckets = new Map();
  for (const m of minutes) {
    const t = Math.floor(m.openTime / stepMs) * stepMs;
    let b = buckets.get(t);
    if (!b) { b = { openTime: t, open: m.open, high: m.high, low: m.low, close: m.close, volume: 0 }; buckets.set(t, b); }
    b.high = Math.max(b.high, m.high); b.low = Math.min(b.low, m.low);
    b.close = m.close; b.volume += m.volume;
  }
  return [...buckets.values()].sort((a, b) => a.openTime - b.openTime);
}

async function fetchDukascopy() {
  mkdirSync(CACHE_DIR, { recursive: true });
  const start = Date.UTC(2019, 0, 1);
  const today = new Date(); today.setUTCHours(0, 0, 0, 0);
  const days = [];
  for (let t = start; t <= today.getTime(); t += 86400000) days.push(new Date(t));
  const missingDays = days.filter((dt) => !existsSync(dukascopyCacheFile(dt.getUTCFullYear(), dt.getUTCMonth(), dt.getUTCDate())));
  if (!FORCE && isComplete("XAUUSD-1h-long.json") && isComplete("XAUUSD-15m-long.json") && missingDays.length === 0) {
    console.log("Dukascopy: outputs complete and day cache full, skipping (use --force to refetch)");
    return { ok: true, skipped: true };
  }
  console.log(`Dukascopy: ${days.length} days (2019-01-01 -> ${today.toISOString().slice(0, 10)}), ${missingDays.length} days to download, ASK+BID minute candles`);
  let done = 0, empty = 0;
  let failedDays = [];
  const queue = [...days];
  async function worker() {
    while (queue.length) {
      const dt = queue.shift();
      try {
        const mins = await dukascopyDayMinutes(dt.getUTCFullYear(), dt.getUTCMonth(), dt.getUTCDate());
        if (!mins.length) empty++;
      } catch (e) { failedDays.push(dt); if (failedDays.length <= 5) console.log(`  dukascopy ${dt.toISOString().slice(0, 10)} failed: ${e.message}`); }
      if (++done % 200 === 0) console.log(`  dukascopy: ${done}/${days.length} days (empty ${empty}, failed ${failedDays.length})`);
    }
  }
  await Promise.all([worker(), worker(), worker(), worker()]);
  // Retry rounds for transient failures (e.g. HTTP 503), sequential + slower.
  for (let round = 1; round <= 2 && failedDays.length; round++) {
    console.log(`  dukascopy retry round ${round}: ${failedDays.length} days`);
    const retry = failedDays; failedDays = [];
    for (const dt of retry) {
      try { await dukascopyDayMinutes(dt.getUTCFullYear(), dt.getUTCMonth(), dt.getUTCDate()); }
      catch (e) { failedDays.push(dt); console.log(`  dukascopy retry ${dt.toISOString().slice(0, 10)} failed: ${e.message}`); }
      await sleep(1000);
    }
  }
  const failed = failedDays.length;
  // Rebuild minute series from the day cache (consistent across reruns).
  const allMinutes = [];
  for (const dt of days) {
    try { allMinutes.push(...JSON.parse(readFileSync(dukascopyCacheFile(dt.getUTCFullYear(), dt.getUTCMonth(), dt.getUTCDate()), "utf8"))); }
    catch { /* failed day: no cache file, gap stays visible in gap stats */ }
  }
  allMinutes.sort((a, b) => a.openTime - b.openTime);
  console.log(`Dukascopy: ${allMinutes.length} traded minutes (empty days ${empty}, failed days ${failed})`);
  if (allMinutes.length < 100000) throw new Error(`Dukascopy only ${allMinutes.length} minutes`);
  const meta = { symbol: "XAUUSD", label: "Spot gold XAU/USD (Dukascopy CFD feed, bid/ask mid)", source: "dukascopy-datafeed-min1-mid" };
  const h1 = dropForming(aggregate(allMinutes, HOUR), HOUR);
  save("XAUUSD-1h-long.json", { ...meta, interval: "1h" }, h1, HOUR, 0);
  const m15 = dropForming(aggregate(allMinutes, MIN15), MIN15);
  save("XAUUSD-15m-long.json", { ...meta, interval: "15m" }, m15, MIN15, 0);
  crossCheck(h1, "Dukascopy XAUUSD 1h");
  return { ok: true, minutes: allMinutes.length, h1: h1.length, m15: m15.length, empty, failed };
}

// ---------- 2. Binance Vision PAXGUSDT ----------
async function fetchBinanceInterval(interval, stepMs, file) {
  if (isComplete(file)) { console.log(`Binance ${file}: complete, skipping`); return { ok: true, skipped: true }; }
  const candles = [];
  let startTime = Date.UTC(2020, 7, 1); // probe: first kline 2020-08-28
  let pages = 0;
  while (true) {
    const url = `https://data-api.binance.vision/api/v3/klines?symbol=PAXGUSDT&interval=${interval}&limit=1000&startTime=${startTime}`;
    const { body } = await fetchRetry(url);
    if (!Array.isArray(body) || !body.length) break;
    for (const r of body) candles.push({ openTime: +r[0], open: +r[1], high: +r[2], low: +r[3], close: +r[4], volume: +r[5] });
    pages++;
    const last = +body[body.length - 1][0];
    if (body.length < 1000 || last + stepMs > Date.now()) break;
    startTime = last + stepMs;
    if (pages % 20 === 0) console.log(`  binance ${interval}: ${pages} pages, ${candles.length} candles`);
  }
  const clean = dropForming(dedupe(candles), stepMs);
  save(file, { symbol: "PAXGUSDT", interval, label: "PAX Gold vs USDT (tokenized gold, 24/7)", source: "binance-vision-klines" }, clean, stepMs, 0);
  if (stepMs === HOUR) crossCheck(clean, "Binance PAXGUSDT 1h");
  return { ok: true, candles: clean.length, pages };
}

async function fetchBinance() {
  const a = await fetchBinanceInterval("1h", HOUR, "PAXGUSDT-1h.json");
  const b = await fetchBinanceInterval("15m", MIN15, "PAXGUSDT-15m.json");
  return { ok: true, h1: a, m15: b };
}

// ---------- 3. OKX XAUT-USDT ----------
async function fetchOkx() {
  const file = "XAUT-USDT-1h.json";
  if (isComplete(file)) { console.log("OKX: complete, skipping"); return { ok: true, skipped: true }; }
  const candles = [];
  let after = "";
  let pages = 0;
  while (true) {
    const url = `https://www.okx.com/api/v5/market/history-candles?instId=XAUT-USDT&bar=1H&limit=100${after ? `&after=${after}` : ""}`;
    const { body } = await fetchRetry(url);
    const rows = body?.data || [];
    if (!rows.length) break;
    for (const r of rows) {
      if (r[8] !== "1") continue; // confirmed only
      candles.push({ openTime: +r[0], open: +r[1], high: +r[2], low: +r[3], close: +r[4], volume: +r[5] });
    }
    pages++;
    after = rows[rows.length - 1][0];
    if (pages % 50 === 0) console.log(`  okx: ${pages} pages, ${candles.length} candles, oldest ${new Date(+after).toISOString()}`);
    if (rows.length < 100) break;
  }
  const clean = dropForming(dedupe(candles), HOUR);
  if (clean.length < 1000) throw new Error(`OKX only ${clean.length} candles`);
  save(file, { symbol: "XAUT-USDT", interval: "1h", label: "Tether Gold vs USDT (tokenized gold, 24/7)", source: "okx-history-candles" }, clean, HOUR, 0);
  crossCheck(clean, "OKX XAUT-USDT 1h");
  return { ok: true, candles: clean.length, pages };
}

// ---------- 4. Coinbase PAXG-USD ----------
async function fetchCoinbase(granularity, stepMs, file, floorMs) {
  const candles = [];
  let end = Date.now();
  let pages = 0, emptyStreak = 0;
  while (end > floorMs) {
    const start = end - 300 * stepMs;
    const url = `https://api.exchange.coinbase.com/products/PAXG-USD/candles?granularity=${granularity}&start=${new Date(start).toISOString()}&end=${new Date(end).toISOString()}`;
    const { body } = await fetchRetry(url);
    // Empty windows can occur before listing (e.g. 15m starts 2025-05-08
    // while 1h starts 2025-05-01); skip them, stop after 3 in a row.
    if (!Array.isArray(body) || !body.length) { if (++emptyStreak >= 3) break; end = start; continue; }
    emptyStreak = 0;
    for (const r of body) candles.push({ openTime: +r[0] * 1000, open: +r[3], high: +r[2], low: +r[1], close: +r[4], volume: +r[5] });
    pages++;
    end = start;
    if (pages % 50 === 0) console.log(`  coinbase g=${granularity}: ${pages} pages, ${candles.length} candles`);
  }
  return { candles: dropForming(dedupe(candles), stepMs), pages };
}

async function fetchCoinbaseAll() {
  const listing = Date.UTC(2025, 4, 1); // probed: first PAXG-USD candles 2025-05-01
  let out = {};
  if (!isComplete("PAXG-USD-15m.json")) {
    const { candles, pages } = await fetchCoinbase(900, MIN15, "PAXG-USD-15m.json", listing);
    if (candles.length < 1000) throw new Error(`Coinbase 15m only ${candles.length}`);
    save("PAXG-USD-15m.json", { symbol: "PAXG-USD", interval: "15m", label: "PAX Gold tokenized gold (24/7 cross-check)", source: "coinbase-public-candles" }, candles, MIN15, 0);
    out.m15 = candles.length;
  } else console.log("Coinbase 15m: complete, skipping");
  const prev = existingCount("PAXG-USD-1h.json");
  const { candles: h1 } = await fetchCoinbase(3600, HOUR, "PAXG-USD-1h.json", listing);
  if (h1.length > prev) {
    save("PAXG-USD-1h.json", { symbol: "PAXG-USD", interval: "1h", label: "PAX Gold tokenized gold (24/7 cross-check)", source: "coinbase-public-candles" }, h1, HOUR, 0);
    out.h1 = h1.length;
  } else console.log(`Coinbase 1h: fetched ${h1.length} <= existing ${prev}, kept existing file`);
  crossCheck(h1.length ? h1 : JSON.parse(readFileSync(join(here, "PAXG-USD-1h.json"), "utf8")).candles, "Coinbase PAXG-USD 1h");
  return { ok: true, ...out };
}

// ---------- 5. Yahoo ----------
function parseYahooChart(json) {
  const res = json?.chart?.result?.[0];
  if (!res || !Array.isArray(res.timestamp)) return { candles: [], droppedNulls: 0, error: json?.chart?.error?.description || "no result" };
  const q = res.indicators?.quote?.[0] || {};
  const candles = [];
  let droppedNulls = 0;
  for (let i = 0; i < res.timestamp.length; i++) {
    const o = q.open?.[i], h = q.high?.[i], l = q.low?.[i], c = q.close?.[i];
    if (o == null || h == null || l == null || c == null || !(c > 0)) { droppedNulls++; continue; }
    candles.push({ openTime: res.timestamp[i] * 1000, open: +o, high: +h, low: +l, close: +c, volume: +(q.volume?.[i] ?? 0) || 0 });
  }
  return { candles: dedupe(candles), droppedNulls };
}

async function fetchYahoo() {
  const now = Math.floor(Date.now() / 1000);
  const out = {};
  // GC=F 15m refresh (~60d max)
  try {
    const { body } = await fetchRetry(`https://query1.finance.yahoo.com/v8/finance/chart/GC=F?interval=15m&period1=${now - 59 * 86400}&period2=${now}&includePrePost=false`, { headers: { Accept: "application/json" } });
    const { candles, droppedNulls } = parseYahooChart(body);
    const prev = existingCount("GC-15m.json");
    if (candles.length > prev) {
      save("GC-15m.json", { symbol: "GC=F", interval: "15m", label: "COMEX gold futures (XAUUSD proxy)", source: "yahoo-finance" }, candles, MIN15, droppedNulls);
      out.gc15m = candles.length;
    } else console.log(`Yahoo GC 15m: fetched ${candles.length} <= existing ${prev}, kept existing`);
  } catch (e) { console.log(`Yahoo GC 15m failed: ${e.message}`); out.gc15mError = e.message; }
  // XAUUSD=X 1h probe (730d cap expected; symbol may be delisted)
  try {
    const { body } = await fetchRetry(`https://query1.finance.yahoo.com/v8/finance/chart/XAUUSD%3DX?interval=1h&period1=${now - 700 * 86400}&period2=${now}`, { headers: { Accept: "application/json" } });
    const { candles, droppedNulls, error } = parseYahooChart(body);
    if (candles.length > 1000) {
      save("XAUUSD-Yahoo-1h.json", { symbol: "XAUUSD=X", interval: "1h", label: "Spot gold quote (Yahoo XAUUSD=X)", source: "yahoo-finance" }, candles, HOUR, droppedNulls);
      out.xauusdYahoo = candles.length;
      crossCheck(candles, "Yahoo XAUUSD=X 1h");
    } else {
      console.log(`Yahoo XAUUSD=X: no usable data (${candles.length} candles${error ? ", " + error : ""}), not saved`);
      out.xauusdYahooError = error || `${candles.length} candles`;
    }
  } catch (e) { console.log(`Yahoo XAUUSD=X failed: ${e.message}`); out.xauusdYahooError = e.message; }
  return { ok: true, ...out };
}

// ---------- main ----------
async function main() {
  const results = {};
  const run = async (name, fn) => {
    if (ONLY && !ONLY.includes(name)) return;
    console.log(`\n=== ${name} ===`);
    try { results[name] = await fn(); }
    catch (e) { results[name] = { ok: false, error: e.message }; console.log(`${name} FAILED: ${e.message}`); }
  };
  await run("dukascopy", fetchDukascopy);
  await run("binance", fetchBinance);
  await run("okx", fetchOkx);
  await run("coinbase", fetchCoinbaseAll);
  await run("yahoo", fetchYahoo);

  // Fallback: if Dukascopy failed, XAUUSD-1h-long = longest gold-proxy 1h series.
  if (results.dukascopy && !results.dukascopy.ok) {
    console.log("\nDukascopy failed — falling back to longest gold-proxy 1h series for XAUUSD-1h-long.json");
    const candidates = ["PAXGUSDT-1h.json", "XAUT-USDT-1h.json", "PAXG-USD-1h.json", "GC-1h.json"];
    let best = null;
    for (const f of candidates) {
      try {
        const j = JSON.parse(readFileSync(join(here, f), "utf8"));
        if (!best || j.candleCount > best.j.candleCount) best = { f, j };
      } catch { /* missing */ }
    }
    if (best) {
      const out = { ...best.j, label: `${best.j.label} — PROXY series used as XAUUSD-1h-long (Dukascopy spot unavailable)`, source: `${best.j.source} (proxy fallback, not spot)` };
      writeFileSync(join(here, "XAUUSD-1h-long.json"), JSON.stringify(out));
      console.log(`XAUUSD-1h-long.json <- ${best.f} (${best.j.candleCount} candles, proxy)`);
      results.fallback = best.f;
    }
  }

  console.log("\n=== SUMMARY ===");
  console.log(JSON.stringify(results, null, 2));
  for (const f of ["XAUUSD-1h-long.json", "XAUUSD-15m-long.json", "PAXGUSDT-1h.json", "PAXGUSDT-15m.json", "XAUT-USDT-1h.json", "PAXG-USD-15m.json", "PAXG-USD-1h.json", "GC-15m.json", "XAUUSD-Yahoo-1h.json"]) {
    try {
      const j = JSON.parse(readFileSync(join(here, f), "utf8"));
      console.log(`${f}: ${j.candleCount} candles ${j.firstCandle} -> ${j.lastCandle}`);
    } catch { console.log(`${f}: MISSING`); }
  }
}

if (import.meta.url === `file://${process.argv[1]}`) main().catch((e) => { console.error(e); process.exit(1); });
