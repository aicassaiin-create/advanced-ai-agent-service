// test-v9.mjs — v9 15m scalping engine tests.
// Covers: session + Silver Bullet DST windows, cost math + break-even spread,
// pure barrier SL-first + nesting, partial accounting (BE next candle),
// busy rule (entry on candle after exit allowed), fold purge predicate,
// ORB range/break/retest on synthetic candles, feature schema (62, finite),
// causality (truncation invariance on real data).
import { readFileSync } from "node:fs";
import {
  TF15_MS, EXIT_KEYS_V9, FEATURE_NAMES_V9, sessionV9, silverBulletWindow,
  buildContext15, scan15, buildOutcomes15, outcomeAt15, buildF1, buildORB,
  portfolio15, breakEvenSpread15,
} from "./engine/scalp15-v9.mjs";

let pass = 0, fail = 0;
function t(name, cond) {
  if (cond) { pass++; console.log(`ok ${name}`); }
  else { fail++; console.log(`FAIL ${name}`); }
}
const U = (y, mo, d, h, mi = 0) => Date.UTC(y, mo - 1, d, h, mi);
const near = (a, b, eps = 1e-9) => Math.abs(a - b) <= eps;

// ---------- sessions ----------
t("session asia 00:00", sessionV9(U(2024, 6, 3, 0)) === "asia");
t("session asia 06:45", sessionV9(U(2024, 6, 3, 6, 45)) === "asia");
t("session london 07:00", sessionV9(U(2024, 6, 3, 7)) === "london");
t("session london 11:45", sessionV9(U(2024, 6, 3, 11, 45)) === "london");
t("session nyam 12:00", sessionV9(U(2024, 6, 3, 12)) === "nyam");
t("session nyam 15:45", sessionV9(U(2024, 6, 3, 15, 45)) === "nyam");
t("session nypm 16:00", sessionV9(U(2024, 6, 3, 16)) === "nypm");
t("session nypm 20:45", sessionV9(U(2024, 6, 3, 20, 45)) === "nypm");
t("session off 21:00", sessionV9(U(2024, 6, 3, 21)) === "off");

// ---------- Silver Bullet DST windows ----------
// EST (winter): ET = UTC-5 -> 10:00 ET = 15:00 UTC; 14:00 ET = 19:00 UTC.
t("SB AM winter 15:30Z = 10:30 EST", silverBulletWindow(U(2024, 1, 15, 15, 30)) === "AM");
t("SB AM winter 14:30Z = 09:30 EST no", silverBulletWindow(U(2024, 1, 15, 14, 30)) === null);
t("SB PM winter 19:30Z = 14:30 EST", silverBulletWindow(U(2024, 1, 15, 19, 30)) === "PM");
t("SB PM winter 20:00Z = 15:00 EST end-exclusive", silverBulletWindow(U(2024, 1, 15, 20)) === null);
// EDT (summer): ET = UTC-4 -> 10:00 ET = 14:00 UTC; 14:00 ET = 18:00 UTC.
t("SB AM summer 14:30Z = 10:30 EDT", silverBulletWindow(U(2024, 7, 15, 14, 30)) === "AM");
t("SB AM summer 15:30Z = 11:30 EDT no", silverBulletWindow(U(2024, 7, 15, 15, 30)) === null);
t("SB PM summer 18:30Z = 14:30 EDT", silverBulletWindow(U(2024, 7, 15, 18, 30)) === "PM");
t("SB AM start inclusive 14:00Z summer", silverBulletWindow(U(2024, 7, 15, 14)) === "AM");
t("SB AM end exclusive 15:00Z summer", silverBulletWindow(U(2024, 7, 15, 15)) === null);

// ---------- cost math ----------
{
  const ev = {
    entryTime: U(2024, 6, 3, 12), entryIdx: 10, entryPrice: 100, stopPrice: 99, stopDist: 1,
    outcomes: { "1R|8": { grossR: 1, targetHit: true, exitIdx: 12, hold: 3 } },
  };
  const o = outcomeAt15(ev, "1R|8", 0.3);
  t("rNet = grossR - spread/stopDist", near(o.rNet, 0.7));
  const o2 = outcomeAt15({ ...ev, stopDist: 3 }, "1R|8", 0.3);
  t("rNet scales with stopDist", near(o2.rNet, 0.9));
  t("exitTime = exit candle close", o.exitTime === ev.entryTime + 3 * TF15_MS);
  t("holdMin 45", o.holdMin === 45);
  const mkT = (grossR, stopDist = 1) => ({ grossR, ev: { stopDist } });
  t("break-even spread 0.25", near(breakEvenSpread15([mkT(1.5), mkT(-1)]), 0.25, 1e-3));
  t("break-even null when gross PF <= 1", breakEvenSpread15([mkT(1), mkT(-1)]) === null);
  t("exit keys count 35", EXIT_KEYS_V9.length === 35);
}

// ---------- barriers: SL-first + nesting ----------
function mkCandles(specs, t0 = U(2024, 6, 3, 12)) {
  return specs.map(([open, high, low, close], i) => ({ openTime: t0 + i * TF15_MS, open, high, low, close }));
}
{
  // long entry 100, stop 99 (risk 1). Candle 1 touches both 102 (2R) and 99 (SL).
  const cs = mkCandles([[100, 100.5, 99.5, 100.2], [100.2, 102.5, 98.9, 101]]);
  const out = buildOutcomes15(scan15(cs, { entryIdx: 0, side: 1, stopPrice: 99, entryPrice: 100 }));
  t("SL-first when both barriers touched", out["2R|8"].targetHit === false && out["2R|8"].grossR === -1);
  const cs2 = mkCandles([[100, 100.4, 99.6, 100.1], [100.1, 101.2, 100, 101], [101, 102.3, 100.8, 102]]);
  const out2 = buildOutcomes15(scan15(cs2, { entryIdx: 0, side: 1, stopPrice: 99, entryPrice: 100 }));
  t("2R hit", out2["2R|8"].targetHit === true && out2["2R|8"].grossR === 2);
  t("nesting 2R=>1R", out2["1R|8"].targetHit === true);
  t("1R hit before 2R", out2["1R|8"].exitIdx <= out2["2R|8"].exitIdx);
  // time stop 4: exits at close of entry+4 candle
  const cs3 = mkCandles([[100, 100.3, 99.7, 100.1], [100.1, 100.4, 99.8, 100.2], [100.2, 100.5, 99.9, 100.3], [100.3, 100.6, 100.0, 100.4], [100.4, 100.7, 100.1, 100.5]]);
  const out3 = buildOutcomes15(scan15(cs3, { entryIdx: 0, side: 1, stopPrice: 99, entryPrice: 100 }));
  t("time stop 4 exits at close R", near(out3["2R|4"].grossR, 0.5) && out3["2R|4"].targetHit === false && out3["2R|4"].exitIdx === 4);
}

// ---------- partial accounting ----------
{
  // P1: 50%@1R -> BE -> 2R. Candle1 hits 1R (101); candle2 dips to 99.9 (BE 100) -> runner 0.
  const cs = mkCandles([[100, 100.5, 99.5, 100.2], [100.2, 101.3, 100.1, 101], [101, 101.2, 99.9, 100.3]]);
  const out = buildOutcomes15(scan15(cs, { entryIdx: 0, side: 1, stopPrice: 99, entryPrice: 100 }));
  t("partial BE runner gross 0.5", near(out["P1|8"].grossR, 0.5) && out["P1|8"].reason === "be-stop");
  // same-candle trigger + final: candle1 reaches 102 -> 0.5*1 + 0.5*2 = 1.5
  const cs2 = mkCandles([[100, 100.5, 99.5, 100.2], [100.2, 102.4, 100.1, 102]]);
  const out2 = buildOutcomes15(scan15(cs2, { entryIdx: 0, side: 1, stopPrice: 99, entryPrice: 100 }));
  t("partial same-candle trigger+final 1.5", near(out2["P1|8"].grossR, 1.5) && out2["P1|8"].targetHit === true);
  // BE not effective on trigger candle: candle1 hits 101 and dips to 99.8 (>SL 99);
  // candle2 hits 102 -> full 1.5 (BE would have stopped runner at 0 on candle1 if wrong).
  const cs3 = mkCandles([[100, 100.5, 99.5, 100.2], [100.2, 101.4, 99.8, 100.6], [100.6, 102.3, 100.4, 102]]);
  const out3 = buildOutcomes15(scan15(cs3, { entryIdx: 0, side: 1, stopPrice: 99, entryPrice: 100 }));
  t("BE effective next candle only", near(out3["P1|8"].grossR, 1.5));
  // SL before trigger: entry candle hits 99 -> full -1
  const cs4 = mkCandles([[100, 100.5, 98.8, 99.2]]);
  const out4 = buildOutcomes15(scan15(cs4, { entryIdx: 0, side: 1, stopPrice: 99, entryPrice: 100 }));
  t("partial SL before trigger -1", near(out4["P1|8"].grossR, -1));
  // P075: 50%@0.75R -> BE -> 1.5R; trigger then final -> 0.5*0.75+0.5*1.5=1.125
  const cs5 = mkCandles([[100, 100.5, 99.5, 100.2], [100.2, 100.9, 100.1, 100.8], [100.8, 101.6, 100.5, 101.5]]);
  const out5 = buildOutcomes15(scan15(cs5, { entryIdx: 0, side: 1, stopPrice: 99, entryPrice: 100 }));
  t("P075 trigger+final 1.125", near(out5["P075|8"].grossR, 1.125));
}

// ---------- busy rule ----------
{
  const t0 = U(2024, 6, 3, 12);
  const mk = (entryOff, exitOff, grossR) => ({
    entryTime: t0 + entryOff * TF15_MS, decisionTime: t0 + entryOff * TF15_MS,
    entryIdx: entryOff, entryPrice: 100, stopPrice: 99, stopDist: 1, side: 1, session: "nyam",
    outcomes: { "1R|8": { grossR, targetHit: grossR > 0, exitIdx: entryOff + exitOff, hold: exitOff + 1 } },
  });
  // ev1 exits at close of entry+1 (exitTime = t0+2tf); ev2 enters t0+1tf (busy);
  // ev3 enters t0+2tf == exitTime (free).
  const { trades, metrics } = portfolio15([mk(0, 1, 1), mk(1, 1, 1), mk(2, 1, -1)], () => true, "1R|8", {});
  t("busy: overlapping entry skipped, entry at exit candle open taken", trades.length === 2 && trades[1].ev.entryTime === t0 + 2 * TF15_MS);
  t("metrics win/target", metrics.trades === 2 && near(metrics.winRate, 0.5) && near(metrics.targetRate, 0.5));
}

// ---------- fold purge predicate ----------
{
  // Benchmark rule: train rows require labelEndTime <= testStart; slices purge
  // with labelEndTime <= next slice start. labelEnd = close of entry+16 candle.
  const testStart = U(2024, 1, 1, 0);
  const mkRow = (i) => ({ entryTime: U(2023, 12, 31, 20) + i * TF15_MS, labelEndTime: U(2023, 12, 31, 20) + (i + 17) * TF15_MS });
  const rows = Array.from({ length: 40 }, (_, i) => mkRow(i));
  const train = rows.filter((r) => r.labelEndTime <= testStart && r.entryTime < testStart);
  t("purge: no train label overlaps test", train.every((r) => r.labelEndTime <= testStart));
  t("purge: boundary row excluded", rows.some((r) => r.entryTime < testStart && r.labelEndTime > testStart && !train.includes(r)));
}

// ---------- ORB synthetic ----------
{
  // One day: flat 100 until 08:00; London range 08:00-08:30 = [100, 105];
  // break candle 08:45 close 106; retest 09:00 low 104.8 (touches 105), close 105.6;
  // entry at 09:15 open 105.7; stop below retest low.
  const t0 = U(2024, 6, 3, 0);
  const cs = [];
  for (let i = 0; i < 96; i++) cs.push({ openTime: t0 + i * TF15_MS, open: 100, high: 100.4, low: 99.6, close: 100 });
  const at = (h, mi) => (h * 60 + mi) / 15;
  const set = (i, open, high, low, close) => { cs[i] = { openTime: t0 + i * TF15_MS, open, high, low, close }; };
  set(at(8, 0), 100, 104, 100, 103);
  set(at(8, 15), 103, 105, 102, 104);
  set(at(8, 30), 104, 104.8, 103.5, 104.5);
  set(at(8, 45), 104.5, 106.5, 104.4, 106);
  set(at(9, 0), 106, 106.2, 104.8, 105.6);
  set(at(9, 15), 105.7, 107, 105.5, 106.8);
  for (let i = at(9, 30); i < at(12, 0); i++) set(i, 106.8, 107.2, 106.4, 106.9);
  const C = buildContext15(cs, [], TF15_MS);
  const rows = buildORB(cs, C).events;
  const london = rows.filter((r) => r.variant === "london" && r.side === 1);
  t("ORB london long row built", london.length === 1);
  if (london.length) {
    t("ORB entry = candle after retest open", near(london[0].entryPrice, 105.7));
    t("ORB stop below retest low", london[0].stopPrice < 104.8);
  }
}

// ---------- feature schema + causality on real data ----------
{
  const all = JSON.parse(readFileSync(new URL("./data/XAUUSD-15m-long.json", import.meta.url), "utf8"));
  const raw = Array.isArray(all) ? all : all.candles;
  const candles = raw.map((c) => ({
    openTime: c.openTime ?? c.t ?? c.time ?? c.timestamp,
    open: c.open ?? c.o, high: c.high ?? c.h, low: c.low ?? c.l, close: c.close ?? c.c,
  }));
  const slice = candles.slice(0, 30000);
  const C = buildContext15(slice, [], TF15_MS);
  const full = buildF1(slice, C).events;
  t("feature length 62", FEATURE_NAMES_V9.length === 62 && full.length > 0 && full.every((r) => r.x.length === 62));
  t("features finite", full.every((r) => r.x.every((x) => Number.isFinite(x))));
  const cut = 20000;
  const C2 = buildContext15(slice.slice(0, cut), [], TF15_MS);
  const trunc = buildF1(slice.slice(0, cut), C2).events;
  const key = (r) => `${r.entryTime}|${r.variant}|${r.side}`;
  const fullMap = new Map(full.map((r) => [key(r), r]));
  let compared = 0, same = 0;
  for (const r of trunc) {
    if (r.entryTime >= slice[cut - 60].openTime) continue; // outcomes need future candles
    const f = fullMap.get(key(r));
    if (!f) continue;
    compared++;
    if (r.x.every((x, i) => near(x, f.x[i], 1e-9)) && near(r.entryPrice, f.entryPrice) && near(r.stopPrice, f.stopPrice)) same++;
  }
  t(`causality: truncated features identical (${same}/${compared})`, compared > 20 && same === compared);
  let oc = 0, os = 0;
  for (const r of trunc) {
    if (r.entryTime >= slice[cut - 60].openTime) continue;
    const f = fullMap.get(key(r));
    if (!f) continue;
    oc++;
    if (near(r.outcomes["2R|16"].grossR, f.outcomes["2R|16"].grossR) && near(r.outcomes["P1|16"].grossR, f.outcomes["P1|16"].grossR)) os++;
  }
  t(`causality: outcomes identical (${os}/${oc})`, oc > 20 && os === oc);
  t("labelEnd = close of entry+16 candle", full.every((r) => r.labelEndTime === slice[r.entryIdx + 16].openTime + TF15_MS));
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
