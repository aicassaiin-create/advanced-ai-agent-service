// Tests for gold ICT module. Run: node test-ict-xau.mjs
import { parseYahooChart, gapStats } from "./data/fetch-xau.mjs";
import {
  sessionsAt, nyOffsetHours, sessionRanges, roundLevels, isRoundLevel,
  nearestRoundAbove, nearestRoundBelow, fractalSwings, prepare,
  generateSetups, executeTrades, aggregate4h,
} from "./engine/ict-xau.mjs";
import { makeWalkForwardFolds } from "./engine/folds.mjs";

let pass = 0, fail = 0;
const ok = (name, cond) => { if (cond) { pass++; } else { fail++; console.log(`FAIL: ${name}`); } };
const H = 3600000;
const mk = (i, o, h, l, c, v = 100) => ({ openTime: Date.UTC(2025, 0, 6) + i * H, open: o, high: h, low: l, close: c, volume: v });

// 1. Yahoo parse + null drop
{
  const json = { chart: { result: [{ timestamp: [1000, 4600, 8200], indicators: { quote: [{ open: [10, null, 12], high: [11, 12, 13], low: [9, 10, 11], close: [10.5, 11, 12.5], volume: [5, 6, 7] }] } }] } };
  const { candles, droppedNulls } = parseYahooChart(json);
  ok("yahoo parse count", candles.length === 2);
  ok("yahoo null dropped", droppedNulls === 1);
  ok("yahoo ms timestamps", candles[0].openTime === 1000000);
  ok("yahoo empty safe", parseYahooChart({}).candles.length === 0);
}

// 2. gap stats (no forward-fill assumption)
{
  const cs = [mk(0, 1, 1, 1, 1), mk(1, 1, 1, 1, 1), mk(10, 1, 1, 1, 1)];
  const g = gapStats(cs, H);
  ok("gap counted", g.gaps === 1 && g.maxGapHours === 9);
}

// 3. DST-aware NY offset + sessions
{
  const winter = Date.UTC(2025, 0, 15, 14, 0); // EST: NY 09:00
  const summer = Date.UTC(2025, 6, 15, 14, 0); // EDT: NY 10:00
  ok("EST offset -5", nyOffsetHours(winter) === -5);
  ok("EDT offset -4", nyOffsetHours(summer) === -4);
  ok("winter 14UTC = NY AM KZ", sessionsAt(winter).nyAM === true);
  ok("summer 14UTC = Silver Bullet", sessionsAt(summer).silverBullet === true);
  ok("summer 14UTC not NY AM", sessionsAt(summer).nyAM === false);
  // DST boundary: 2025-03-09 spring forward 02:00 local -> 07:00 UTC
  ok("pre-springforward EST", nyOffsetHours(Date.UTC(2025, 2, 9, 6, 0)) === -5);
  ok("post-springforward EDT", nyOffsetHours(Date.UTC(2025, 2, 9, 8, 0)) === -4);
  // 2025-11-02 fall back
  ok("pre-fallback EDT", nyOffsetHours(Date.UTC(2025, 10, 2, 5, 0)) === -4);
  ok("post-fallback EST", nyOffsetHours(Date.UTC(2025, 10, 2, 8, 0)) === -5);
  ok("asian window", sessionsAt(Date.UTC(2025, 0, 15, 3, 0)).asian === true);
  ok("london KZ window", sessionsAt(Date.UTC(2025, 0, 15, 8, 0)).londonKZ === true);
  ok("london close window", sessionsAt(Date.UTC(2025, 0, 15, 16, 0)).londonClose === true);
  ok("SB london variant", sessionsAt(Date.UTC(2025, 0, 15, 8, 30)).silverBulletLondon === true);
}

// 4. session ranges causal: Asian range exposed only after 07:00
{
  const cs = [];
  for (let d = 0; d < 2; d++) for (let h = 0; h < 24; h++) cs.push({ openTime: Date.UTC(2025, 0, 6 + d, h), open: 100, high: h < 7 ? 105 : 110, low: 95, close: 100, volume: 1 });
  const r = sessionRanges(cs);
  const at6 = r[6], at8 = r[8], day2at3 = r[24 + 3];
  ok("asian not exposed at 06:00 day1", at6.asianHigh === null);
  ok("asian exposed at 08:00", at8.asianHigh === 105);
  ok("prior day high on day2", day2at3.priorDayHigh === 110);
  ok("day2 03:00 asian = day1 asian", day2at3.asianHigh === 105);
}

// 5. round numbers
{
  ok("round levels step10", roundLevels(3613).includes(3610) && roundLevels(3613).includes(3620));
  ok("isRound 3600", isRoundLevel(3600) === true);
  ok("isRound 3605 false", isRoundLevel(3605) === false);
  ok("nearest above", nearestRoundAbove(3600) === 3610 && nearestRoundAbove(3603) === 3610);
  ok("nearest below", nearestRoundBelow(3600) === 3590 && nearestRoundBelow(3603) === 3600);
  ok("round50", nearestRoundAbove(3620, 50) === 3650);
}

// 6. fractal swings causal confirmation
{
  const cs = [mk(0, 10, 11, 9, 10), mk(1, 10, 12, 9, 10), mk(2, 10, 15, 9, 10), mk(3, 10, 12, 9, 10), mk(4, 10, 11, 9, 10)];
  const sw = fractalSwings(cs, 2);
  ok("swing high found", sw.length === 1 && sw[0].idx === 2 && sw[0].price === 15);
  ok("swing confirmed at +n", sw[0].confirmedAt === 4);
}

// 7. sweep vs BOS distinction + FVG causality via future truncation
{
  // Build a series: range, sweep of low, displacement up through swing high -> MSS + FVG
  const cs = [];
  let p = 100;
  for (let i = 0; i < 40; i++) { cs.push(mk(i, p, p + 0.4, p - 0.4, p + (i % 2 ? 0.1 : -0.1))); }
  // swing high at 42 (price 103), confirmed 44
  cs.push(mk(40, 100, 100.5, 99.5, 100)); cs.push(mk(41, 100, 101, 99.5, 100.5));
  cs.push(mk(42, 100.5, 103, 100, 101)); cs.push(mk(43, 101, 101.5, 100.2, 100.5)); cs.push(mk(44, 100.5, 101, 99.8, 100));
  // swing low at 44 (99.8) confirmed 46; candle 46 closes below -> short BOS (trend=short)
  cs.push(mk(45, 100, 100.4, 100.1, 100.2)); cs.push(mk(46, 100.2, 100.6, 100.3, 100.4));
  // candle 47 closes below swing low 99.8 -> short BOS (trend=short)
  cs.push(mk(47, 100.2, 100.3, 99.0, 99.4));
  // sweep of prior-day low 99.6: wick to 99.2, close back above at 99.8
  cs.push(mk(48, 99.4, 99.9, 99.2, 99.8));
  // displacement up through swing high 103 -> MSS long at 50
  cs.push(mk(49, 99.8, 102, 99.7, 101.8)); cs.push(mk(50, 101.8, 104.5, 101.5, 104.2));
  cs.push(mk(51, 104.2, 108, 103.8, 106)); // FVG: low51=103.8 > high49=102
  for (let i = 51; i < 80; i++) cs.push(mk(i, 104.8, 105.2, 104.4, 104.9));
  const ctx = prepare(cs, { dispK: 1.2, fvgMinAtr: 0.1, fractalN: 2 });
  const bosUp = ctx.bosEvents.find((b) => b.side === "long" && b.idx >= 48);
  ok("BOS up detected", !!bosUp);
  ok("BOS is MSS (trend was short)", bosUp?.mss === true);
  ok("BOS displacement", bosUp?.displacement === true);
  const fvg = ctx.fvgs.find((f) => f.side === "long" && f.idx === 51);
  ok("bullish FVG at 51", !!fvg && fvg.lo === 102 && fvg.hi === 103.8);
  // truncation invariance: structures up to idx 50 identical when future removed
  const ctxT = prepare(cs.slice(0, 52), { dispK: 1.2, fvgMinAtr: 0.1, fractalN: 2 });
  ok("FVG truncation-invariant", ctxT.fvgs.some((f) => f.idx === 51 && f.lo === 102));
  ok("BOS truncation-invariant", ctxT.bosEvents.some((b) => b.idx === bosUp.idx && b.mss === true));
  const swBefore = ctx.sweeps.filter((s) => s.idx <= 51).length;
  const swBeforeT = ctxT.sweeps.filter((s) => s.idx <= 51).length;
  ok("sweeps truncation-invariant", swBefore === swBeforeT);
  // a BOS candle is not itself a sweep of the broken swing (close beyond, not back inside)
  ok("BOS candle not sweep of broken high", !ctx.sweeps.some((s) => s.idx === bosUp.idx && s.pool.level === 103));
}

// 8. embargo in folds
{
  const idx = Array.from({ length: 1000 }, (_, i) => i);
  const folds = makeWalkForwardFolds(idx, { folds: 5, horizon: 24 });
  ok("5 folds", folds.length === 5);
  ok("embargo respected", folds.every((f) => f.trainIdx.every((i) => i + 24 < f.testStart)));
  ok("expanding train", folds[4].trainIdx.length > folds[0].trainIdx.length);
}

// 9. SL-first + zone-touch fill + costs in R
{
  const cs = [];
  for (let i = 0; i < 60; i++) cs.push(mk(i, 100, 100.5, 99.5, 100));
  cs[10] = mk(10, 100, 100.4, 99.0, 99.8); // touches zone [99,100.2]
  cs[11] = mk(11, 100, 103, 98, 100); // entry candle: touches stop 98.5? low 98 <= stop and high>=target -> SL first
  const setups = [{ strategy: "A", side: "long", signalIdx: 9, zoneLo: 99, zoneHi: 100.2, stop: 98.5, targetPrice: null, killzone: true, time: cs[9].openTime }];
  const r = executeTrades(cs, setups, { costPerSide: 0.0004 });
  ok("trade executed", r.trades.length === 1);
  ok("entry at next open after touch", r.trades[0]?.entryIdx === 11 && r.trades[0]?.entry === 100);
  ok("SL first on double touch", r.trades[0]?.reason === "stop" && r.trades[0]?.exit === 98.5);
  ok("netR = -1 - costs", Math.abs(r.trades[0].netR - (-1 - (0.0004 * 100 + 0.0004 * 98.5) / 1.5)) < 1e-9);
  // no touch -> no trade
  const setups2 = [{ ...setups[0], zoneLo: 90, zoneHi: 91, stop: 89 }];
  ok("no touch no trade", executeTrades(cs, setups2, {}).trades.length === 0);
  // time stop
  const cs2 = cs.map((c, i) => i === 11 ? mk(11, 100, 100.4, 99.6, 100.2) : c);
  const r3 = executeTrades(cs2, setups, { timeStop: 5 });
  ok("time stop exit", r3.trades[0]?.reason === "time-stop" && r3.trades[0]?.exitIdx === 16);
}

// 10. aggregate4h
{
  const cs = Array.from({ length: 12 }, (_, i) => mk(i, 100 + i, 101 + i, 99 + i, 100.5 + i));
  const a4 = aggregate4h(cs);
  ok("4h buckets", a4.length === 3);
  ok("4h OHLC", a4[0].open === 100 && a4[0].high === 104 && a4[0].low === 99 && a4[0].close === 103.5);
}

// 11. setups generated on synthetic ICT sequence (strategy A path)
{
  const cs = [];
  for (let i = 0; i < 40; i++) cs.push(mk(i, 100, 100.4, 99.6, 100 + (i % 2 ? 0.1 : -0.1)));
  cs.push(mk(40, 100, 100.5, 99.5, 100)); cs.push(mk(41, 100, 101, 99.5, 100.5));
  cs.push(mk(42, 100.5, 103, 100, 101)); cs.push(mk(43, 101, 101.5, 100.2, 100.5)); cs.push(mk(44, 100.5, 101, 99.8, 100));
  cs.push(mk(45, 100, 100.4, 100.1, 100.2)); cs.push(mk(46, 100.2, 100.6, 100.3, 100.4));
  cs.push(mk(47, 100.2, 100.3, 99.0, 99.4));
  cs.push(mk(48, 99.4, 99.9, 99.2, 99.8));
  cs.push(mk(49, 99.8, 102, 99.7, 101.8)); cs.push(mk(50, 101.8, 104.5, 101.5, 104.2));
  cs.push(mk(51, 104.2, 108, 103.8, 106));
  for (let i = 51; i < 90; i++) cs.push(mk(i, 104.8, 105.2, 103.9, 104.9));
  const ctx = prepare(cs, { dispK: 1.2, fvgMinAtr: 0.1, fractalN: 2 });
  const su = generateSetups(ctx, "A", { killzoneFilter: false });
  ok("A setups generated", su.length >= 1);
  ok("A setup stop below sweep extreme", su.length === 0 || su[0].stop < 99.2);
}

console.log(`\nICT-XAU tests: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
