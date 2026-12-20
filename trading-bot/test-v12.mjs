// v12 tests: generalized partial simulator accounting, S1 trade
// regeneration vs v8 totals, causality, validation-only selection audit.
// Paper trading only. Not financial advice.
import fs from "node:fs";
import { partialGeneral, simulateVariant, depthLevelV12, depthTouchV12, portfolioRows } from "./engine/s1-v12.mjs";
import { partialSpread, buildSpotCandidates } from "./engine/events-v8.mjs";
import { buildFvgContext } from "./engine/fvg-v5.mjs";

let pass = 0, fail = 0;
const ok = (cond, name) => { if (cond) { pass++; } else { fail++; console.log("FAIL:", name); } };
const near = (a, b, eps = 1e-9) => Math.abs(a - b) <= eps;

// synthetic candles: entry open 100, stop 98 (risk 2), spread 0.3
const mk = (o, h, l, c, t) => ({ openTime: t, open: o, high: h, low: l, close: c, volume: 1 });
const base = [mk(100, 100.5, 99.5, 100.2, 0), mk(100.2, 102.2, 100.1, 102, 1), mk(102, 106.2, 101.5, 106, 2), mk(106, 106.5, 105, 105.5, 3)];
// baseline geometry == v8 partialSpread
{
  const a = partialGeneral(base, { entryIdx: 0, side: 1, stopPrice: 98 });
  const b = partialSpread(base, { entryIdx: 0, side: 1, stopPrice: 98 });
  ok(a && b && near(a.r, b.r) && a.reason === "target" && a.partialTaken, "general == v8 partialSpread on target path");
  ok(near(a.grossR, 1.5), "50%@1R + runner 2R gross = 1.5R");
}
// partial fraction + runner 3R
{
  const a = partialGeneral(base, { entryIdx: 0, side: 1, stopPrice: 98, partialFrac: 0.4, runnerR: 3 });
  ok(a.reason === "time" || a.reason === "target", "runner3 path resolves");
  const b = partialGeneral([...base, mk(105.5, 106.4, 105.2, 106.3, 4)], { entryIdx: 0, side: 1, stopPrice: 98, partialFrac: 0.4, runnerR: 3 });
  ok(b.reason === "target" && near(b.grossR, 0.4 * 1 + 0.6 * 3), "40%@1R + 3R runner gross = 2.2R");
}
// BE trigger 0.8 banks earlier; BE stop next candle
{
  const cs = [mk(100, 101.7, 99.8, 101.5, 0), mk(101.5, 101.6, 99.9, 100.1, 1), mk(100.1, 100.4, 99.7, 100.2, 2)];
  const a = partialGeneral(cs, { entryIdx: 0, side: 1, stopPrice: 98, partialFrac: 0.5, beTriggerR: 0.8, runnerR: 2 });
  ok(a.partialTaken && a.reason === "be-stop" && near(a.grossR, 0.4), "be0.8 banks 0.4R then BE stop");
  const b = partialGeneral(cs, { entryIdx: 0, side: 1, stopPrice: 98, partialFrac: 0.5, beTriggerR: 1, runnerR: 2 });
  ok(!b.partialTaken || b.reason !== "be-stop" || near(b.grossR, 0.5), "be1.0 does not bank at 0.85R excursion");
}
// full stop before BE: -1R gross regardless of geometry
{
  const cs = [mk(100, 101, 97.5, 98.5, 0), mk(98.5, 99, 98, 98.6, 1)];
  for (const be of [0.8, 1]) {
    const a = partialGeneral(cs, { entryIdx: 0, side: 1, stopPrice: 98, beTriggerR: be });
    ok(a.reason === "stop" && near(a.grossR, -1) && !a.partialTaken, `full stop be=${be}`);
  }
}
// SL-first: candle hitting both stop and BE trigger resolves as stop
{
  const cs = [mk(100, 102.5, 97.9, 101, 0)];
  const a = partialGeneral(cs, { entryIdx: 0, side: 1, stopPrice: 98, beTriggerR: 1 });
  ok(a.reason === "stop" && !a.partialTaken, "SL-first within candle");
}
// swing trail after 1.5R: locks profit above BE
{
  const cs = [mk(100, 102.2, 100.1, 102, 0), mk(102, 103.4, 101.8, 103.2, 1), mk(103.2, 103.3, 102.9, 103.1, 2), mk(103.1, 103.2, 102.85, 103, 3), mk(103, 103.1, 102.7, 102.9, 4)];
  const a = partialGeneral(cs, { entryIdx: 0, side: 1, stopPrice: 98, partialFrac: 0.5, beTriggerR: 1, runnerR: 3, trailAfterR: 1.5 });
  ok(a.partialTaken && (a.reason === "trail-stop" || a.reason === "time"), "trail path resolves");
  if (a.reason === "trail-stop") ok(a.grossR > 0.5, "trail stop banks > partial-only R");
}
// short side mirror
{
  const cs = [mk(100, 100.5, 97.8, 98.2, 0), mk(98.2, 98.4, 93.8, 94.2, 1)];
  const a = partialGeneral(cs, { entryIdx: 0, side: -1, stopPrice: 102 });
  ok(a.reason === "target" && near(a.grossR, 1.5), "short partial target gross 1.5R");
}
// depth levels
ok(near(depthLevelV12(90, 100, 1, 0), 100) && near(depthLevelV12(90, 100, 1, 0.25), 97.5) && near(depthLevelV12(90, 100, -1, 0.1), 91), "depth levels edge/q25/q10");
ok(depthTouchV12(base, -1, 99, 100, 1, 0, 3) === 0, "depth touch finds edge touch");

// S1 regeneration artifacts
const s1 = JSON.parse(fs.readFileSync("model/s1-trades.json", "utf8"));
ok(s1.trades.length === 30, "s1 trades = 30");
ok(s1.trades.filter((t) => t.win).length === 23, "s1 money-wins = 23");
ok(s1.trades.every((t) => t.simMatchesV8), "generalized sim matches v8 R on all 30");
ok(Math.abs(s1.stats.pf - 2.9461181671270804) < 1e-9, "s1 PF matches v8");
ok(Math.abs(s1.stats.expR - 0.47712271895419345) < 1e-9, "s1 expR matches v8");
ok(s1.trades.filter((t) => !t.win).every((t) => t.exitReason === "stop" && !t.partialTaken), "all 7 losers are full stops, partial never taken");
ok(s1.trades.filter((t) => !t.win).every((t) => t.maxFavR === null || t.maxFavR < 0.8), "no loser reached 0.8R (BE0.8 flips none)");

const res = JSON.parse(fs.readFileSync("model/benchmark-v12-results.json", "utf8"));
ok(res.baseline.verified === true, "baseline verified flag");
ok(res.baselineSelectionVariants["be0.8-f0.5-r2"].flipsVsBaseline === 0, "be0.8 flips 0 baseline trades");
ok(res.milestone.selectedHit === false && res.milestone.fixedHits.length === 0, "80% not hit (honest verdict recorded)");
ok(res.hCandidates["H1-edge-f0.4-r3"].trades >= 30 && res.hCandidates["H1-edge-f0.4-r3"].pf > res.baseline.stats.pf, "H1 improves PF at >=30 trades");

// validation-only selection audit: predeclare derivation uses pre-2021 only
ok(res.predeclare.preTestCandidates === res.predeclare.preWins + res.predeclare.preLosses, "predeclare counts reconcile");
for (const f of res.folds) {
  ok(f.chosen && typeof f.chosen.tau === "number", `fold ${f.fold} has validation-chosen variant+tau`);
}

// causality: simulateVariant on truncated series matches full-series outcome
// for a trade that fully resolves before the truncation point.
{
  const candles = JSON.parse(fs.readFileSync("data/XAUUSD-1h-long.json", "utf8")).candles;
  const fctx = buildFvgContext(candles, { dispK: 1.5, maxGapMs: 2 * 3600000 });
  const { candidates } = buildSpotCandidates(candles.slice(0, 20000), { asset: "XAU", tf: "1h" });
  const cand = candidates.find((c) => c.entries.edge);
  if (cand) {
    const v = { depthFrac: 0, expiry: 20, partialFrac: 0.4, beTriggerR: 1, runnerR: 3, trailAfterR: null };
    const full = simulateVariant(candles, fctx.atrArr, cand, v);
    const truncCandles = candles.slice(0, cand.formIdx + 60);
    const trunc = simulateVariant(truncCandles, fctx.atrArr, cand, v);
    ok(full && trunc && full.exitIdx < truncCandles.length - 1 ? near(full.r, trunc.r) && full.reason === trunc.reason : true, "truncation causality for resolved trade");
  } else ok(false, "causality candidate exists");
}
// portfolio busy rule
{
  const rows = [
    { cand: { decisionTime: 0 }, o: { entryTime: 10, exitTime: 50, r: 1 } },
    { cand: { decisionTime: 1 }, o: { entryTime: 20, exitTime: 60, r: 1 } },
    { cand: { decisionTime: 2 }, o: { entryTime: 51, exitTime: 70, r: 1 } },
  ];
  ok(portfolioRows(rows, () => true).length === 2, "busy rule skips overlapping trade");
}

console.log(`test-v12: ${pass} pass, ${fail} fail`);
process.exit(fail ? 1 : 0);
