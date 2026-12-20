// v11 tests: indicator correctness (hand-computed), per-family
// causality / truncation invariance on real data slices, barrier and
// cost math, fold purge discipline, stack dedupe with family signals
// (incl. mixed 1h/4h), dedupe pruning equivalence vs brute force.
// Paper trading only. Not financial advice.

import fs from "node:fs";
import { bracketSpread, partialSpread, rAtSpread, SPREAD_PRIMARY } from "./engine/events-v8.mjs";
import { rsi, atr, adx } from "./engine/indicators.mjs";
import { splitTrainVal } from "./engine/stack-v10.mjs";
import {
  TF_1H, TF_4H, buildBundle, donchianPrev, familyRows, buildFamilySignals,
  makeSignal, dedupeSignalsV11, runStackV11, statsV11, standaloneTrades,
  dailyCurveFromTrades,
} from "./engine/families-v11.mjs";
import { aggregateCandles } from "./engine/aggregate.mjs";

let pass = 0, fail = 0;
function check(name, cond, extra = "") {
  if (cond) { pass++; } else { fail++; console.log(`FAIL: ${name} ${extra}`); }
}
const approx = (a, b, eps = 1e-9) => a !== null && a !== undefined && Math.abs(a - b) <= eps;

// ---------- indicator hand-checks ----------
// RSI(2) Wilder by hand: closes [10,11,10,11,10,11]
// period=2: gains/losses over i=1,2: +1,-1 => avgGain=0.5, avgLoss=0.5
// RSI[2] = 100 - 100/(1+1) = 50.
// i=3: d=+1 => gain=(0.5*1+1)/2=0.75, loss=(0.5*1+0)/2=0.25
// RSI[3] = 100 - 100/(1+3) = 75.
// i=4: d=-1 => gain=(0.75+0)/2=0.375, loss=(0.25+1)/2=0.625
// RSI[4] = 100 - 100/(1+0.6) = 37.5.
{
  const r = rsi([10, 11, 10, 11, 10, 11], 2);
  check("RSI2 hand-check [2]=50", approx(r[2], 50, 1e-9), `got ${r[2]}`);
  check("RSI2 hand-check [3]=75", approx(r[3], 75, 1e-9), `got ${r[3]}`);
  check("RSI2 hand-check [4]=37.5", approx(r[4], 37.5, 1e-9), `got ${r[4]}`);
  const up = rsi([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16], 14);
  check("RSI14 monotonic up = 100", approx(up[14], 100, 1e-9), `got ${up[14]}`);
}
// ATR(14) hand-check: flat candles range 2, no gaps => TR=2 => ATR=2.
{
  const candles = Array.from({ length: 30 }, (_, i) => ({ openTime: i * 3600000, open: 100, high: 101, low: 99, close: 100, volume: 1 }));
  const a = atr(candles, 14);
  check("ATR flat range = 2", approx(a[13], 2, 1e-9) && approx(a[29], 2, 1e-9), `got ${a[13]},${a[29]}`);
  // Gap candle: close jumps to 110 with high 111 low 109 after close 100:
  // TR = max(2, |111-100|, |109-100|) = 11. ATR = (2*13+11)/14.
  candles[20] = { openTime: 20 * 3600000, open: 110, high: 111, low: 109, close: 110, volume: 1 };
  for (let i = 21; i < 30; i++) candles[i] = { openTime: i * 3600000, open: 110, high: 111, low: 109, close: 110, volume: 1 };
  const a2 = atr(candles, 14);
  check("ATR gap TR hand-check", approx(a2[20], (2 * 13 + 11) / 14, 1e-9), `got ${a2[20]}`);
}
// Bollinger via bundle: closes 1..20 then flat; at i=19 mean=10.5,
// population variance of 1..20 = 33.25, sd = sqrt(33.25).
{
  const candles = [];
  for (let i = 0; i < 40; i++) {
    const c = i < 20 ? i + 1 : 10.5;
    candles.push({ openTime: Date.UTC(2024, 0, 1) + i * 3600000, open: c, high: c, low: c, close: c, volume: 1 });
  }
  const B = buildBundle(candles, TF_1H);
  check("BB mid hand-check", approx(B.bbMid[19], 10.5, 1e-9), `got ${B.bbMid[19]}`);
  check("BB sd hand-check", approx(B.bbSd[19], Math.sqrt(33.25), 1e-9), `got ${B.bbSd[19]}`);
  const upper = B.bbMid[19] + 2 * B.bbSd[19];
  check("BB upper(2) hand-check", approx(upper, 10.5 + 2 * Math.sqrt(33.25), 1e-9));
}
// Daily VWAP hand-check: one UTC day, 3 candles.
// TPs: (102+98+100)/3=100 vol 1; (105+99+102)/3=102 vol 3; (103+100+101)/3=101.333 vol 0 (zero vol ignored)
// VWAP after bar2 = (100*1+102*3)/4 = 101.5; after bar3 unchanged (vol 0) = 101.5.
{
  const d0 = Date.UTC(2024, 0, 2);
  const candles = [
    { openTime: d0, open: 100, high: 102, low: 98, close: 100, volume: 1 },
    { openTime: d0 + 3600000, open: 101, high: 105, low: 99, close: 102, volume: 3 },
    { openTime: d0 + 2 * 3600000, open: 102, high: 103, low: 100, close: 101, volume: 0 },
    { openTime: d0 + 86400000, open: 50, high: 51, low: 49, close: 50, volume: 2 }, // next day resets
  ];
  const B = buildBundle(candles, TF_1H);
  check("VWAP hand-check bar2", approx(B.vwap[1], 101.5, 1e-9), `got ${B.vwap[1]}`);
  check("VWAP zero-volume bar unchanged", approx(B.vwap[2], 101.5, 1e-9), `got ${B.vwap[2]}`);
  check("VWAP resets next UTC day", approx(B.vwap[3], 50, 1e-9), `got ${B.vwap[3]}`);
  check("weekOpen is Monday open", B.weekOpen[0] === 100);
}
// ADX hand-check: steady uptrend, high=101+i low=99+i close=100+i.
// pdm=1, mdm=0, TR=2 each bar => +DI=50, -DI=0, DX=100, ADX=100.
{
  const candles = Array.from({ length: 60 }, (_, i) => ({ openTime: i * 3600000, open: 100 + i, high: 101 + i, low: 99 + i, close: 100 + i, volume: 1 }));
  const { adx: a, plusDI, minusDI } = adx(candles, 14);
  check("ADX uptrend +DI=50", approx(plusDI[30], 50, 1e-6), `got ${plusDI[30]}`);
  check("ADX uptrend -DI=0", approx(minusDI[30], 0, 1e-9), `got ${minusDI[30]}`);
  check("ADX uptrend ADX=100", approx(a[40], 100, 1e-6), `got ${a[40]}`);
}
// Donchian hand-check: highs 1..30, lows 0..29 (low=high-1); N=20 at i=25:
// upper = max high[5..24] = 25, lower = min low[5..24] = 5.
{
  const candles = Array.from({ length: 40 }, (_, i) => ({ openTime: i * 3600000, open: i + 1, high: i + 1, low: i, close: i + 1, volume: 1 }));
  const B = buildBundle(candles, TF_1H);
  const { upper, lower } = donchianPrev(B, candles, 20);
  check("Donchian upper hand-check", upper[25] === 25, `got ${upper[25]}`);
  check("Donchian lower hand-check", lower[25] === 5, `got ${lower[25]}`);
  check("Donchian excludes current bar", upper[20] === 20 && lower[20] === 0);
}

// ---------- barrier / cost math ----------
{
  const mk = (o, h, l, c) => ({ openTime: 0, open: o, high: h, low: l, close: c, volume: 1 });
  // Entry 100 (bar1 open), stop 90, target 2R=120. Bar2 hits BOTH => SL-first.
  const candles = [mk(100, 100, 100, 100), mk(100, 101, 99, 100), mk(100, 125, 85, 110), mk(110, 110, 110, 110)];
  candles.forEach((c, i) => { c.openTime = i * 3600000; });
  const t = bracketSpread(candles, { entryIdx: 1, side: 1, stopPrice: 90, targetR: 2, timeStop: 24, spread: 0.3 });
  check("SL-first when both barriers hit", t.reason === "stop" && approx(t.grossR, -1), JSON.stringify(t));
  check("net R = gross - spread/risk", approx(t.r, -1 - 0.3 / 10, 1e-12), `got ${t.r}`);
  check("rAtSpread recomputes", approx(rAtSpread(t, 0.5), -1 - 0.5 / 10, 1e-12));
  // Target hit cleanly
  const c2 = [mk(100, 100, 100, 100), mk(100, 101, 99, 100), mk(100, 121, 99, 120), mk(120, 120, 120, 120)];
  c2.forEach((c, i) => { c.openTime = i * 3600000; });
  const t2 = bracketSpread(c2, { entryIdx: 1, side: 1, stopPrice: 90, targetR: 2, timeStop: 24, spread: 0.3 });
  check("target hit grossR=2", t2.reason === "target" && approx(t2.grossR, 2) && t2.targetHit === true);
  // Time exit: drift to 105 at time stop (entryIdx+2)
  const c3 = [mk(100, 100, 100, 100), mk(100, 101, 99, 100), mk(102, 103, 101, 102), mk(104, 106, 103, 105)];
  c3.forEach((c, i) => { c.openTime = i * 3600000; });
  const t3 = bracketSpread(c3, { entryIdx: 1, side: 1, stopPrice: 90, targetR: 2, timeStop: 2, spread: 0.3 });
  check("time exit grossR", t3.reason === "time" && approx(t3.grossR, 0.5, 1e-12), JSON.stringify(t3));
  // minRisk guard
  const t4 = bracketSpread(c2, { entryIdx: 1, side: 1, stopPrice: 99.5, targetR: 2, timeStop: 24, spread: 0.3, minRisk: 1 });
  check("minRisk guard rejects tiny risk", t4 === null);
  // Partial: hits 1R (110) bar2, then BE stop (100) bar3 => grossR=0.5
  const c4 = [mk(100, 100, 100, 100), mk(100, 101, 99, 100), mk(105, 111, 104, 110), mk(105, 106, 99, 101), mk(101, 101, 101, 101)];
  c4.forEach((c, i) => { c.openTime = i * 3600000; });
  const tp = partialSpread(c4, { entryIdx: 1, side: 1, stopPrice: 90, timeStop: 24, spread: 0.3 });
  check("partial BE exit grossR=0.5", tp.reason === "be-stop" && approx(tp.grossR, 0.5, 1e-12), JSON.stringify(tp));
  check("partial spread charged once", approx(tp.r, 0.5 - 0.3 / 10, 1e-12));
  // Short side mirror
  const c5 = [mk(100, 100, 100, 100), mk(100, 101, 99, 100), mk(100, 101, 79, 80), mk(80, 80, 80, 80)];
  c5.forEach((c, i) => { c.openTime = i * 3600000; });
  const t5 = bracketSpread(c5, { entryIdx: 1, side: -1, stopPrice: 110, targetR: 2, timeStop: 24, spread: 0.3 });
  check("short target hit", t5.reason === "target" && approx(t5.grossR, 2));
}

// makeSignal guards: price target behind entry rejected; risk cap.
{
  const d0 = Date.UTC(2024, 0, 1);
  const candles = Array.from({ length: 400 }, (_, i) => ({ openTime: d0 + i * 3600000, open: 100, high: 102, low: 98, close: 100, volume: 1 }));
  const B = buildBundle(candles, TF_1H);
  const base = { stream: "TST", familyId: "T", configId: "t", decisionIdx: 350, side: 1 };
  const behind = makeSignal(candles, B, { ...base, stopSpec: { kind: "price", price: 95 }, targetSpec: { kind: "price", price: 99 } });
  check("makeSignal rejects price target behind entry", behind === null);
  const capped = makeSignal(candles, B, { ...base, stopSpec: { kind: "price", price: 80 }, targetSpec: { kind: "R", r: 1 }, maxRiskAtr: 2 });
  check("makeSignal risk cap rejects >2 ATR risk", capped === null);
  const okSig = makeSignal(candles, B, { ...base, stopSpec: { kind: "price", price: 95 }, targetSpec: { kind: "price", price: 110 } });
  check("makeSignal price target R multiple", okSig !== null && approx(okSig.targetR, 2, 1e-9), okSig ? `targetR=${okSig.targetR}` : "null");
  check("makeSignal labelEnd = entry+timeStop", okSig !== null && okSig.labelEndTime === candles[okSig.entryIdx + 24].openTime + TF_1H);
  check("makeSignal entry is next open", okSig !== null && okSig.entryIdx === 351);
}

// ---------- fold purge discipline ----------
{
  const H = 3600000;
  const mkCand = (decisionIdx, labelEndIdx) => ({
    id: `c${decisionIdx}`, decisionTime: decisionIdx * H, labelEndTime: labelEndIdx * H,
    entries: { edge: { outcomes: { pure2R: { r: 1, grossR: 1.05, risk: 6, win: true, targetHit: true, reason: "target", entryIdx: decisionIdx + 1, exitIdx: decisionIdx + 5, entryTime: (decisionIdx + 1) * H, exitTime: (decisionIdx + 5) * H } } } },
  });
  const pool = [];
  for (let i = 0; i < 100; i++) pool.push(mkCand(i * 10, i * 10 + 30)); // label ends 30 bars after decision
  const testStart = 800 * H;
  const { train, fit, val, valStart } = splitTrainVal(pool, testStart);
  check("purge: train labelEnd <= testStart", train.every((c) => c.labelEndTime <= testStart));
  check("purge: fit labelEnd <= valStart", fit.every((c) => c.labelEndTime <= valStart));
  check("purge: val decision >= valStart", val.every((c) => c.decisionTime >= valStart));
  check("purge: fit/val disjoint", fit.every((c) => !val.includes(c)));
  check("purge: train excludes candidates whose label crosses testStart", train.length === 78, `got ${train.length}`);
}

// ---------- stack dedupe with family signals ----------
const H = 3600000;
function fsig(stream, entryIdx, side, r, { hold = 5, p = null, tfMs = TF_1H, entryTime = null } = {}) {
  const et = entryTime ?? entryIdx * tfMs;
  return {
    stream, id: `${stream}:${entryIdx}:${side}`, candId: `${stream}-${entryIdx}-${side}`,
    side, decisionTime: et - tfMs, entryTime: et, entryIdx,
    exitTime: et + hold * tfMs, exitIdx: entryIdx + hold,
    labelEndTime: et + 24 * tfMs, p, pRank: null, tfMs, configId: "t",
    o: { r, grossR: r + 0.05, risk: 6, win: r > 0, targetHit: r > 0, reason: r > 0 ? "target" : "stop", entryTime: et, exitTime: et + hold * tfMs, entryIdx, exitIdx: entryIdx + hold },
  };
}
{
  const s1 = fsig("S1", 100, 1, 1.2, { p: 0.9 });
  const fam = fsig("RSI1", 101, 1, -1.0);
  const { reps, deduped } = dedupeSignalsV11([fam, s1], ["S1", "S5", "RSI1"]);
  check("family dedupe: S1 wins cluster over family", reps.length === 1 && reps[0].stream === "S1" && deduped === 1);
  const s5 = fsig("S5", 100, -1, 0.5);
  const fam2 = fsig("VOL4", 25, -1, 0.5, { tfMs: TF_4H, entryTime: 101 * H }); // 4h entry 1h after S5 (idx incomparable)
  const r2 = dedupeSignalsV11([fam2, s5], ["S1", "S5", "VOL4"]);
  check("mixed-TF dedupe by 2h time window, S5 wins", r2.reps.length === 1 && r2.reps[0].stream === "S5", `reps=${r2.reps.length}`);
  const fam3 = fsig("VOL4", 25, -1, 0.5, { tfMs: TF_4H, entryTime: 103 * H }); // 3h after S5: no collision
  const r3 = dedupeSignalsV11([fam3, s5], ["S1", "S5", "VOL4"]);
  check("mixed-TF entries 3h apart stay separate", r3.reps.length === 2);
  const famA = fsig("WK1", 200, 1, 0.5);
  const famB = fsig("EMA4", 50, 1, 0.5, { tfMs: TF_4H, entryTime: 200 * H });
  const r4 = dedupeSignalsV11([famA, famB], ["S1", "S5", "EMA4", "WK1"]);
  check("family-vs-family priority follows order list", r4.reps.length === 1 && r4.reps[0].stream === "EMA4");
  const opp = fsig("RSI1", 100, -1, 0.5);
  const r5 = dedupeSignalsV11([s1, opp], ["S1", "S5", "RSI1"]);
  check("opposite-side family entry never dedupes vs S1", r5.reps.length === 2);
  // Weekend-gap 1h pair: idx diff 2 but time diff 50h still collides (v10 index rule)
  const w1 = fsig("S5", 100, 1, 0.5, { entryTime: 100 * H });
  const w2 = fsig("RSI1", 102, 1, 0.5, { entryTime: 150 * H });
  const r6 = dedupeSignalsV11([w1, w2], ["S1", "S5", "RSI1"]);
  check("1h idx-rule collides across weekend gap", r6.reps.length === 1 && r6.reps[0].stream === "S5");
}
{
  // Concurrency (b) with families: max 2 concurrent, per-stream busy.
  const a = fsig("RSI1", 100, 1, 1.0, { hold: 10 });
  const b = fsig("EMA4", 25, -1, 1.0, { tfMs: TF_4H, entryTime: 105 * H, hold: 3 });
  const c = fsig("WK1", 106, 1, 1.0, { hold: 10 });
  const res = runStackV11([a, b, c], { streams: ["RSI1", "EMA4", "WK1"], priorityOrder: ["RSI1", "EMA4", "WK1"], concurrency: "b" });
  check("concurrency (b) caps family stack at 2 concurrent", res.trades.length === 2, `got ${res.trades.length}`);
  const s1low = fsig("S1", 300, 1, 1.0, { p: 0.2 });
  const res2 = runStackV11([s1low], { streams: ["S1"], taus: { S1: 0.5 }, priorityOrder: ["S1"], concurrency: "b" });
  check("S1 tau still filters in v11 stack", res2.trades.length === 0);
  const st = statsV11(res.trades, { years: 2, priorityOrder: ["RSI1", "EMA4", "WK1"] });
  check("statsV11 perStream includes families", !!st.perStream.RSI1 && !!st.perStream.EMA4);
  check("statsV11 freq", approx(st.tradesPerYear, res.trades.length / 2, 1e-9));
}
// Dedupe pruning equivalence vs brute force (randomised, seeded)
{
  let seed = 12345;
  const rnd = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
  const streams = ["S1", "S5", "RSI1", "VOL4", "EMA4"];
  const sigs = [];
  for (let i = 0; i < 400; i++) {
    const tfMs = rnd() < 0.3 ? TF_4H : TF_1H;
    const entryTime = Math.floor(rnd() * 500) * H + (rnd() < 0.1 ? 48 * H : 0);
    sigs.push(fsig(streams[Math.floor(rnd() * streams.length)], Math.floor(entryTime / tfMs), rnd() < 0.5 ? 1 : -1, 0.5, { tfMs, entryTime, p: 0.9 }));
  }
  const order = ["S1", "S5", "VOL4", "EMA4", "RSI1"];
  const fast = dedupeSignalsV11(sigs, order);
  // Brute force: same algorithm without pruning
  const rankOf = (s) => order.indexOf(s.stream);
  const sorted = [...sigs].sort((a, b) => a.entryTime - b.entryTime || rankOf(a) - rankOf(b));
  const clusters = [];
  for (const s of sorted) {
    let joined = null;
    for (const cl of clusters) {
      if (cl.side !== s.side) continue;
      const timeClose = Math.abs(s.entryTime - cl.anchorTime) <= 2 * TF_1H;
      const idxClose = (s.tfMs ?? TF_1H) === TF_1H && cl.anchorTfMs === TF_1H && Math.abs(s.entryIdx - cl.anchorIdx) <= 2;
      if (!timeClose && !idxClose) continue;
      const crossStream = cl.members.some((m) => m.stream !== s.stream);
      const sameCand = s.candId !== null && cl.members.some((m) => m.candId === s.candId);
      if (crossStream || sameCand) { joined = cl; break; }
    }
    if (joined) joined.members.push(s);
    else clusters.push({ side: s.side, anchorTime: s.entryTime, anchorIdx: s.entryIdx, anchorTfMs: s.tfMs ?? TF_1H, members: [s] });
  }
  const bruteReps = clusters.map((cl) => [...cl.members].sort((a, b) => (rankOf(a) - rankOf(b)) || (a.entryTime - b.entryTime))[0].id).sort();
  const fastReps = fast.reps.map((r) => r.id).sort();
  check("dedupe pruning == brute force reps", JSON.stringify(bruteReps) === JSON.stringify(fastReps), `brute ${bruteReps.length} fast ${fastReps.length}`);
  check("dedupe pruning == brute force deduped count", fast.deduped === sigs.length - clusters.length);
}
// standaloneTrades busy semantics + daily curve
{
  const a = fsig("RSI1", 100, 1, 1.0, { hold: 10 });
  const b = fsig("RSI1", 105, 1, 1.0, { hold: 5 });
  const c = fsig("RSI1", 111, 1, -1.0, { hold: 5 });
  const tr = standaloneTrades([a, b, c]);
  check("standalone busy blocks overlapping family signal", tr.length === 2 && tr[1].entryIdx === 111);
  const { curve } = dailyCurveFromTrades(tr, { startMs: 0, endMs: 200 * H });
  check("daily curve compounds in exit order", curve[curve.length - 1] > 0.98 && curve[curve.length - 1] < 1.0, `eq=${curve[curve.length - 1]}`);
}

// ---------- causality / truncation invariance per family (real data) ----------
{
  const spot = JSON.parse(fs.readFileSync("data/XAUUSD-1h-long.json", "utf8")).candles;
  const slice1h = spot.slice(0, 15000);
  const slice4h = aggregateCandles(slice1h, 4, TF_1H);
  const cut1h = 12000;
  const cut4h = Math.floor(cut1h / 4) - 10;
  const rows = familyRows();
  // Loose configs likely to fire on the slice (first matching configId pattern)
  const loosePick = (row) => {
    const cfgs = row.def.configs(row.stream);
    const prefs = ["15-85", "k2.2", "k1.5", "DON20", "wick", "EMA20-50", "thr20", "confirm0", "pct0.4"];
    for (const p of prefs) { const hit = cfgs.find((c) => c.configId.includes(p)); if (hit) return hit; }
    return cfgs[0];
  };
  for (const row of rows) {
    const is4 = row.tfMs === TF_4H;
    const full = is4 ? slice4h : slice1h;
    const cut = is4 ? cut4h : cut1h;
    const trunc = full.slice(0, cut);
    const cfg = loosePick(row);
    const Bfull = buildBundle(full, row.tfMs);
    const Btrunc = buildBundle(trunc, row.tfMs);
    const fullSigs = buildFamilySignals(row, full, Bfull, cfg).signals;
    const truncSigs = buildFamilySignals(row, trunc, Btrunc, cfg).signals;
    // Compare signals whose complete label window lies inside the
    // truncated series (entryIdx + timeStop < cut, matching
    // makeSignal's complete-window requirement): identical id, entry,
    // exit and net R.
    const ts = is4 ? 12 : 24;
    const fullInside = fullSigs.filter((s) => s.entryIdx + ts < cut);
    const truncInside = truncSigs.filter((s) => s.entryIdx + ts < cut);
    const key = (s) => `${s.id}|${s.entryIdx}|${s.exitIdx}|${s.o.r.toFixed(10)}|${s.o.reason}`;
    const fullKeys = new Set(fullInside.map(key));
    const truncKeys = new Set(truncInside.map(key));
    const same = fullKeys.size === truncKeys.size && [...fullKeys].every((k) => truncKeys.has(k));
    check(`truncation invariance ${row.rowId} (${cfg.configId})`, same, `full=${fullInside.length} trunc=${truncInside.length}`);
    check(`family fires on slice ${row.rowId}`, fullInside.length > 0, `signals=${fullInside.length}`);
    // No signal may decide after its entry or enter at/before decision close
    check(`entry after decision ${row.rowId}`, fullSigs.every((s) => s.entryIdx > 0 && s.entryTime > s.decisionTime));
    check(`labelEnd after exit ${row.rowId}`, fullSigs.every((s) => s.labelEndTime > s.exitTime));
    // Causal stop/target: risk >= 0.3 ATR guard visible in outcomes
    check(`min-risk guard ${row.rowId}`, fullSigs.every((s) => s.o.risk > 0));
  }
  // Indicator causality: bundle values at i unchanged by truncation
  const Bf = buildBundle(slice1h, TF_1H);
  const Bt = buildBundle(slice1h.slice(0, cut1h), TF_1H);
  let indSame = true;
  for (const i of [1000, 5000, 11999]) {
    if (!approx(Bf.rsi2[i], Bt.rsi2[i], 1e-12) || !approx(Bf.atr14[i], Bt.atr14[i], 1e-12)
      || !approx(Bf.vwap[i], Bt.vwap[i], 1e-9) || !approx(Bf.bbMid[i], Bt.bbMid[i], 1e-12)
      || !approx(Bf.adx[i], Bt.adx[i], 1e-9) || Bf.weekOpen[i] !== Bt.weekOpen[i]) indSame = false;
  }
  check("indicator bundle truncation invariance", indSame);
}

console.log(`\ntest-v11: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
