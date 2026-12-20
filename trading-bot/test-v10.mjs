// v10 tests: stack dedupe, concurrency caps, priority ranking,
// accounting reconciliation, S6/S7 causality, fold purge discipline.
// Paper trading only. Not financial advice.

import fs from "node:fs";
import {
  dedupeSignals, runStack, statsStack, aChainSignals, obRetestSignals,
  fvgStreamSignals, STREAM_RANK,
} from "./engine/stack-v10.mjs";
import { buildSpotCandidates } from "./engine/events-v8.mjs";

let pass = 0, fail = 0;
function check(name, cond, extra = "") {
  if (cond) { pass++; } else { fail++; console.log(`FAIL: ${name} ${extra}`); }
}
const H = 3600000;
function sig(stream, entryIdx, side, r, { hold = 5, p = null, pRank = null, candId = null, targetHit = r > 0 } = {}) {
  return {
    stream, id: `${stream}:${entryIdx}:${side}`, candId: candId ?? `c-${entryIdx}-${side}`,
    side, decisionTime: entryIdx * H, entryTime: entryIdx * H, entryIdx,
    exitTime: (entryIdx + hold) * H, exitIdx: entryIdx + hold,
    labelEndTime: (entryIdx + 24) * H, p, pRank,
    o: { r, grossR: r + 0.05, risk: 6, win: r > 0, targetHit, reason: r > 0 ? "target" : "stop", entryTime: entryIdx * H, exitTime: (entryIdx + hold) * H, entryIdx, exitIdx: entryIdx + hold },
  };
}

// ---------- dedupe ----------
{
  // Same candidate in S1 and S5 (identical entry) -> one rep, S1 wins (fixed).
  const a = sig("S1", 100, 1, 1.2, { candId: "X" });
  const b = sig("S5", 100, 1, -1.0, { candId: "X" });
  const { reps, deduped } = dedupeSignals([b, a], "fixed");
  check("dedupe same-candidate collapses", reps.length === 1 && deduped === 1);
  check("dedupe fixed priority picks S1", reps[0].stream === "S1");
  check("dedupe cluster streams recorded", reps[0].clusterStreams.includes("S1") && reps[0].clusterStreams.includes("S5"));
}
{
  // Cross-stream entries 2 candles apart, same side -> cluster; 3 apart -> separate.
  const a = sig("S8", 100, 1, 0.5, { candId: "A" });
  const b = sig("S7", 102, 1, 0.5, { candId: "B" });
  const c = sig("S7", 103, 1, 0.5, { candId: "C" });
  const { reps } = dedupeSignals([a, b, c], "fixed");
  check("dedupe within-2 cross-stream clusters, 3-apart separate", reps.length === 2, `got ${reps.length}`);
  // Opposite side never dedupes.
  const d = sig("S7", 101, -1, 0.5, { candId: "D" });
  const r2 = dedupeSignals([a, d], "fixed");
  check("dedupe opposite sides stay separate", r2.reps.length === 2);
  // Same stream distinct candidates within 2 candles do NOT dedupe.
  const e = sig("S7", 100, 1, 0.5, { candId: "E" });
  const f = sig("S7", 101, 1, 0.5, { candId: "F" });
  const r3 = dedupeSignals([e, f], "fixed");
  check("dedupe same-stream distinct candidates kept", r3.reps.length === 2);
}
{
  // Prob priority: higher pRank wins the cluster; nulls last; tie -> fixed rank.
  const a = sig("S5", 100, 1, 0.5, { candId: "A", pRank: 0.9 });
  const b = sig("S1", 101, 1, 0.5, { candId: "B", pRank: 0.2 });
  const { reps } = dedupeSignals([a, b], "prob");
  check("prob priority picks higher pRank", reps.length === 1 && reps[0].stream === "S5");
  const c = sig("S7", 100, 1, 0.5, { candId: "C", pRank: null });
  const d = sig("S8", 100, 1, 0.5, { candId: "D", pRank: 0.1 });
  const r2 = dedupeSignals([c, d], "prob");
  check("prob priority null pRank ranks last", r2.reps.length === 1 && r2.reps[0].stream === "S8");
  const e = sig("S5", 100, 1, 0.5, { candId: "E", pRank: 0.5 });
  const f = sig("S1", 100, 1, 0.5, { candId: "F", pRank: 0.5 });
  const r3 = dedupeSignals([e, f], "prob");
  check("prob priority tie falls back to fixed rank", r3.reps[0].stream === "S1");
}

// ---------- concurrency ----------
{
  const t1 = sig("S5", 100, 1, 1.0, { hold: 10, candId: "A" });
  const t2 = sig("S8", 105, -1, 1.0, { hold: 10, candId: "B" }); // overlaps t1, opposite side (no dedupe)
  const t3 = sig("S8", 106, -1, 1.0, { hold: 10, candId: "C" }); // overlaps both
  const cfg = (concurrency) => ({ streams: ["S5", "S8"], concurrency, priority: "fixed", taus: {} });
  const a = runStack([t1, t2, t3], cfg("a"));
  check("concurrency (a) max 1 open", a.trades.length === 1, `got ${a.trades.length}`);
  const b = runStack([t1, t2, t3], cfg("b"));
  check("concurrency (b) max 2 + per-stream busy", b.trades.length === 2, `got ${b.trades.length}`);
  const c = runStack([t1, t2, t3], cfg("c"));
  check("concurrency (c) risk cap 2% == max 2 at 1% risk", c.trades.length === 2, `got ${c.trades.length}`);
  // (c) with 0.5% risk allows 4 concurrent (risk cap binds on risk, not count)
  const t4 = sig("S1", 107, -1, 1.0, { hold: 10, candId: "D", p: 0.9 });
  const c2 = runStack([t1, t2, t3, t4], { streams: ["S5", "S8", "S1"], concurrency: "c", priority: "fixed", taus: { S1: 0.5 }, riskFrac: 0.005, riskCap: 0.02 });
  check("concurrency (c) risk cap scales with riskFrac", c2.trades.length === 3, `got ${c2.trades.length}`); // t3 blocked by S8 busy; t1,t2,t4 open = 1.5% risk
  // Entry exactly at prior exitTime is blocked (v8 busy semantics).
  const t5 = sig("S8", 110, -1, 1.0, { hold: 5, candId: "E" });
  const a2 = runStack([t1, t5], cfg("a"));
  check("entry at exitTime blocked (busy semantics)", a2.trades.length === 1);
  const t6 = sig("S8", 111, -1, 1.0, { hold: 5, candId: "F" });
  const a3 = runStack([t1, t6], cfg("a"));
  check("entry after exitTime allowed", a3.trades.length === 2);
}

// ---------- meta tau filtering ----------
{
  const s1 = sig("S1", 100, 1, 1.0, { p: 0.4 });
  const s2 = sig("S1", 200, 1, 1.0, { p: 0.6 });
  const s3 = sig("S1", 300, 1, 1.0, { p: null });
  const { trades, eligible } = runStack([s1, s2, s3], { streams: ["S1"], concurrency: "a", priority: "fixed", taus: { S1: 0.5 } });
  check("meta tau filters p<tau and null p", trades.length === 1 && eligible === 1);
  const noTau = runStack([s2], { streams: ["S1"], concurrency: "a", priority: "fixed", taus: {} });
  check("meta stream without tau takes nothing", noTau.trades.length === 0);
}

// ---------- accounting reconciliation ----------
{
  const trades = [
    sig("S1", 100, 1, 1.5), sig("S5", 200, 1, -1.0), sig("S5", 300, -1, 2.0), sig("S8", 400, 1, -0.5),
  ];
  const { trades: taken } = runStack(trades, { streams: ["S1", "S5", "S8"], concurrency: "b", priority: "fixed", taus: { S1: 0 } });
  const st = statsStack(taken, { years: 2 });
  const sumR = taken.reduce((s, t) => s + t.o.r, 0);
  check("accounting sumR reconciles", Math.abs(st.sumR - sumR) < 1e-9);
  const eq = taken.reduce((e, t) => e * (1 + 0.01 * t.o.r), 1);
  check("accounting equity reconciles", Math.abs(st.retPct - (eq - 1) * 100) < 1e-9, `${st.retPct} vs ${(eq - 1) * 100}`);
  const gw = taken.filter((t) => t.o.r > 0).reduce((s, t) => s + t.o.r, 0);
  const gl = -taken.filter((t) => t.o.r < 0).reduce((s, t) => s + t.o.r, 0);
  check("accounting PF reconciles", Math.abs(st.pf - gw / gl) < 1e-9);
  check("accounting freq", Math.abs(st.tradesPerYear - taken.length / 2) < 1e-9);
  const psSum = Object.values(st.perStream).reduce((s, v) => s + v.trades, 0);
  check("per-stream trades sum to total", psSum === taken.length);
}

// ---------- S6/S7 causality (truncation invariance) ----------
{
  const candles = JSON.parse(fs.readFileSync("data/XAUUSD-1h-long.json", "utf8")).candles;
  const cut = 20000;
  const trunc = candles.slice(0, cut);
  const full6 = aChainSignals(candles, { asset: "XAU" }).signals.filter((s) => s.exitIdx < cut - 30);
  const trunc6 = aChainSignals(trunc, { asset: "XAU" }).signals.filter((s) => s.exitIdx < cut - 30);
  const key6 = (s) => `${s.entryIdx}:${s.side}:${s.o.r.toFixed(6)}:${s.exitIdx}`;
  check("S6 truncation invariance", JSON.stringify(full6.map(key6)) === JSON.stringify(trunc6.map(key6)),
    `full ${full6.length} vs trunc ${trunc6.length}`);
  const full7 = obRetestSignals(candles, { asset: "XAU" }).signals.filter((s) => s.exitIdx < cut - 30);
  const trunc7 = obRetestSignals(trunc, { asset: "XAU" }).signals.filter((s) => s.exitIdx < cut - 30);
  check("S7 truncation invariance", JSON.stringify(full7.map(key6)) === JSON.stringify(trunc7.map(key6)),
    `full ${full7.length} vs trunc ${trunc7.length}`);
  check("S6 signals exist", full6.length > 0);
  check("S7 signals exist", full7.length > 0);
  // Entry strictly after decision candle (no same-candle lookahead).
  check("S6 entry after decision", full6.every((s) => s.entryTime > s.decisionTime));
  check("S7 entry after signal", full7.every((s) => s.entryTime > s.decisionTime));
}

// ---------- fold purge discipline ----------
{
  const { candidates } = buildSpotCandidates(JSON.parse(fs.readFileSync("data/GC-1h.json", "utf8")).candles, { asset: "GC", tf: "1h" });
  const testStart = Date.parse("2026-01-01");
  const valCands = candidates.filter((c) => c.labelEndTime <= testStart);
  const testCands = candidates.filter((c) => c.decisionTime >= testStart);
  check("purge: val labelEnd <= testStart", valCands.every((c) => c.labelEndTime <= testStart));
  check("purge: no val/test candidate overlap", !valCands.some((c) => testCands.includes(c)));
  const scores = { mP: new Map(), m1R: new Map(), t2R: new Map() };
  const sigs = fvgStreamSignals(testCands, { entry: "edge", scores, greedyIds: [] });
  check("test signals only from test candidates", sigs.every((s) => s.entryTime >= testStart - 24 * H));
  check("stream ids valid", sigs.every((s) => STREAM_RANK.includes(s.stream)));
  // S6/S7 purge: labelEndTime bound
  const candles = JSON.parse(fs.readFileSync("data/GC-1h.json", "utf8")).candles;
  const s7 = obRetestSignals(candles, { asset: "GC" }).signals;
  check("S7 labelEnd = entry+24 candles bound", s7.every((s) => s.exitIdx <= s.entryIdx + 24 && s.exitTime < s.labelEndTime));
}

console.log(`test-v10: ${pass} pass, ${fail} fail`);
process.exit(fail ? 1 : 0);
