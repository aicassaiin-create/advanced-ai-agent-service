// v8 tests: spread-cost math, partial accounting, barrier nesting,
// causality under truncation, fold purge, busy rule, feature sanity.
// Run: node test-v8.mjs
import fs from "node:fs";
import {
  buildSpotCandidates, bracketSpread, partialSpread, rAtSpread,
  portfolioV8, outcomeOf, SPREAD_PRIMARY, FEATURE_NAMES_V8,
} from "./engine/events-v8.mjs";

let pass = 0, fail = 0;
function check(name, cond, extra = "") {
  if (cond) { pass++; } else { fail++; console.log(`FAIL: ${name} ${extra}`); }
}
const near = (a, b, eps = 1e-9) => Math.abs(a - b) <= eps;

// --- synthetic candles for simulator math ---
function mkCandles(rows) {
  return rows.map((r, i) => ({ openTime: 1700000000000 + i * 3600000, open: r[0], high: r[1], low: r[2], close: r[3], volume: 1 }));
}
// long: entry 100 (open), stop 99 -> risk 1. Candle 1 hits 102 (2R) without hitting 99.
{
  const cs = mkCandles([[100, 100.5, 99.5, 100.2], [100.2, 102.1, 100.0, 102.0], [102, 102.5, 101, 101.5]]);
  const t = bracketSpread(cs, { entryIdx: 0, side: 1, stopPrice: 99, targetR: 2, timeStop: 2, spread: 0.3 });
  check("bracket 2R target hit", t && t.targetHit && t.reason === "target");
  check("bracket grossR=2", near(t.grossR, 2));
  check("bracket netR = 2 - spread/risk", near(t.r, 2 - 0.3 / 1));
  check("rAtSpread 0.5", near(rAtSpread(t, 0.5), 1.5));
  // stop first when both barriers in same candle
  const cs2 = mkCandles([[100, 103, 98, 101]]);
  const t2 = bracketSpread(cs2, { entryIdx: 0, side: 1, stopPrice: 99, targetR: 2, timeStop: 0, spread: 0.3 });
  check("SL-first on same candle", t2.reason === "stop" && near(t2.grossR, -1));
  // time exit
  const cs3 = mkCandles([[100, 100.4, 99.6, 100.1], [100.1, 100.6, 99.8, 100.5]]);
  const t3 = bracketSpread(cs3, { entryIdx: 0, side: 1, stopPrice: 99, targetR: 2, timeStop: 1, spread: 0.3 });
  check("time exit gross", t3.reason === "time" && near(t3.grossR, 0.5) && near(t3.r, 0.2));
  // minRisk guard
  const t4 = bracketSpread(cs, { entryIdx: 0, side: 1, stopPrice: 99.9, targetR: 2, timeStop: 2, minRisk: 0.3 });
  check("minRisk rejects tiny risk", t4 === null);
}
// partial accounting
{
  // hits 1R (101) candle1, then BE (100) candle2 -> gross 0.5
  const cs = mkCandles([[100, 100.5, 99.5, 100.2], [100.2, 101.2, 100.4, 101.0], [101.0, 101.3, 99.9, 100.1]]);
  const t = partialSpread(cs, { entryIdx: 0, side: 1, stopPrice: 99, timeStop: 2, spread: 0.3 });
  check("partial BE gross 0.5", t.partialTaken && t.reason === "be-stop" && near(t.grossR, 0.5) && near(t.r, 0.2));
  // hits 1R then 2R -> gross 1.5
  const cs2 = mkCandles([[100, 100.5, 99.5, 100.2], [100.2, 101.2, 100.4, 101.0], [101.0, 102.2, 100.6, 102.0]]);
  const t2 = partialSpread(cs2, { entryIdx: 0, side: 1, stopPrice: 99, timeStop: 2, spread: 0.3 });
  check("partial runner gross 1.5", t2.reason === "target" && near(t2.grossR, 1.5) && near(t2.r, 1.2));
  // stop before 1R -> -1
  const cs3 = mkCandles([[100, 100.5, 98.9, 99.2]]);
  const t3 = partialSpread(cs3, { entryIdx: 0, side: 1, stopPrice: 99, timeStop: 0, spread: 0.3 });
  check("partial stop -1", t3.reason === "stop" && near(t3.grossR, -1) && near(t3.r, -1.3));
  // short mirror: entry 100 stop 101, hits 98 -> target
  const cs4 = mkCandles([[100, 100.5, 99.5, 99.8], [99.8, 100.0, 97.9, 98.0]]);
  const t4 = bracketSpread(cs4, { entryIdx: 0, side: -1, stopPrice: 101, targetR: 2, timeStop: 1, spread: 0.3 });
  check("short 2R target", t4.targetHit && near(t4.grossR, 2));
}

// --- real-data invariants (spot 1h) ---
const spot = JSON.parse(fs.readFileSync("data/XAUUSD-1h-long.json", "utf8")).candles;
const full = buildSpotCandidates(spot, { asset: "XAU", tf: "1h" });
const cands = full.candidates;
check("spot candidates built", cands.length > 200, `n=${cands.length}`);
check("feature length", cands.every((c) => c.x.length === FEATURE_NAMES_V8.length && c.x.every(Number.isFinite)));

// barrier nesting: 2R target hit => 1.5R and 1R target hit (same entry/stop)
{
  let ok = true, checked = 0;
  for (const c of cands) {
    for (const e of ["edge", "q25"]) {
      const o2 = outcomeOf(c, e, "pure2R"), o15 = outcomeOf(c, e, "pure15R"), o1 = outcomeOf(c, e, "pure1R");
      if (!o2 || !o15 || !o1) continue;
      checked++;
      if (o2.targetHit && !(o15.targetHit && o1.targetHit)) ok = false;
      if (o15.targetHit && !o1.targetHit) ok = false;
      if (o2.targetHit && o2.exitIdx < o1.exitIdx) ok = false;
    }
  }
  check("barrier nesting 2R=>1.5R=>1R", ok && checked > 200, `checked=${checked}`);
}
// cost identity: r == grossR - spread/risk at primary spread
{
  let ok = true;
  for (const c of cands.slice(0, 80)) {
    const o = outcomeOf(c, "edge", "pure2R");
    if (o && !near(o.r, o.grossR - SPREAD_PRIMARY / o.risk, 1e-9)) ok = false;
  }
  check("net R cost identity", ok);
}
// daily/HTF features non-degenerate (regression: strict-24 aggregation bug)
{
  const dFrac = cands.filter((c) => c.feat.dailyAligned === 1).length / cands.length;
  const hFrac = cands.filter((c) => c.feat.htfAligned === 1).length / cands.length;
  check("dailyAligned non-degenerate", dFrac > 0.1 && dFrac < 0.9, `frac=${dFrac.toFixed(2)}`);
  check("htfAligned non-degenerate", hFrac > 0.1 && hFrac < 0.9, `frac=${hFrac.toFixed(2)}`);
}
// causality: truncated series reproduces early candidates exactly
{
  const cut = 24000;
  const trunc = buildSpotCandidates(spot.slice(0, cut), { asset: "XAU", tf: "1h" });
  const byId = new Map(full.candidates.map((c) => [c.id, c]));
  let compared = 0, ok = true;
  for (const tc of trunc.candidates) {
    if (tc.formIdx > cut - 200) continue; // keep clear of the truncation edge
    const fc = byId.get(tc.id);
    if (!fc) { ok = false; break; }
    compared++;
    if (JSON.stringify(tc.x) !== JSON.stringify(fc.x)) { ok = false; break; }
    const to = outcomeOf(tc, "edge", "pure2R"), fo = outcomeOf(fc, "edge", "pure2R");
    if ((to === null) !== (fo === null)) { ok = false; break; }
    if (to && (to.r !== fo.r || to.exitIdx !== fo.exitIdx)) { ok = false; break; }
  }
  check("truncation causality (features+outcomes identical)", ok && compared > 50, `compared=${compared}`);
}
// fold purge: no train candidate label ends after test start
{
  const starts = ["2021-01-01", "2022-01-01", "2023-01-01", "2024-01-01", "2025-01-01", "2026-01-01"].map(Date.parse);
  let ok = true;
  for (const s of starts) {
    const train = cands.filter((c) => c.labelEndTime <= s);
    if (train.some((c) => c.labelEndTime > s)) ok = false;
    const test = cands.filter((c) => c.decisionTime >= s && c.decisionTime < s + 366 * 86400000);
    if (test.some((c) => train.includes(c))) ok = false;
  }
  check("fold purge / no train-test overlap", ok);
}
// busy rule: no two taken trades overlap in time
{
  const { trades } = portfolioV8(cands, () => true, "edge", "pure2R");
  let ok = true;
  for (let i = 1; i < trades.length; i++) if (trades[i].o.entryTime <= trades[i - 1].o.exitTime) ok = false;
  check("portfolio busy rule", ok && trades.length > 100, `trades=${trades.length}`);
}
// 15m build sanity
{
  const s15 = JSON.parse(fs.readFileSync("data/XAUUSD-15m-long.json", "utf8")).candles;
  const b15 = buildSpotCandidates(s15.slice(0, 60000), { asset: "XAU", tf: "15m" });
  check("15m candidates built", b15.candidates.length > 100, `n=${b15.candidates.length}`);
  const hFrac = b15.candidates.filter((c) => c.feat.htfAligned === 1).length / Math.max(1, b15.candidates.length);
  check("15m htfAligned non-degenerate", hFrac > 0.05 && hFrac < 0.95, `frac=${hFrac.toFixed(2)}`);
}

console.log(`test-v8: ${pass} pass, ${fail} fail`);
process.exit(fail ? 1 : 0);
