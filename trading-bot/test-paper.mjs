// Tests: forward paper trading engine (paper-forward.mjs).
// Causality (features from truncated series == full series), idempotency,
// partial-exit accounting incl. costs, busy rule, model persistence,
// no-backfill (signals at/before paper start ignored).
import { readFileSync } from "node:fs";
import {
  PAPER_CONFIG, PORTFOLIOS, createState, processNewCandles, stepTrade,
  candidateFeatures, depthTouchIdx, predictPaperProb, portfolioStats,
} from "./engine/paper-forward.mjs";
import { buildGoldSeriesContext, buildGoldFvgEvents, FEATURE_NAMES_V4 } from "./engine/events-v4.mjs";
import { buildFvgContext } from "./engine/fvg-v5.mjs";
import { predictMetaV4 } from "./engine/meta-v4.mjs";

let pass = 0, fail = 0;
function check(name, cond) {
  if (cond) { pass++; console.log(`PASS ${name}`); }
  else { fail++; console.log(`FAIL ${name}`); }
}
const load = (f) => JSON.parse(readFileSync(new URL(`data/${f}`, import.meta.url), "utf8"));
const H = 3600000;
const GC = load("GC-1h.json").candles;
const modelObj = JSON.parse(readFileSync(new URL("model/paper-meta-model.json", import.meta.url), "utf8"));

// ---------- model persistence ----------
check("model file has tau + platt + trees", Number.isFinite(modelObj.tauFvg) && modelObj.platt && modelObj.model?.gbdt?.trees?.length > 0);
check("model feature count = 109", modelObj.meta.featureNames.length === 109 && FEATURE_NAMES_V4.length === 109);
{
  const ctx4 = buildGoldSeriesContext(GC);
  const { events } = buildGoldFvgEvents(GC, ctx4);
  const ev = events[events.length - 1];
  const p1 = predictPaperProb(modelObj, ev.x);
  const roundTripped = JSON.parse(JSON.stringify(modelObj));
  const p2 = predictMetaV4({ model: roundTripped.model, platt: roundTripped.platt }, [{ x: ev.x }])[0];
  check("model JSON round-trip predicts identically", p1 !== null && Math.abs(p1 - p2) < 1e-12);
  check("prediction in [0,1]", p1 >= 0 && p1 <= 1);
}

// ---------- partial-exit accounting (unit, synthetic candles) ----------
{
  const mkTrade = () => ({
    side: 1, entry: 100, stop: 90, risk: 10, targetR: 2, partial: true,
    partialTaken: false, partialR: 0, entryIdx: 0, timeStopEndIdx: 24, costR: 0.3 / 10,
  });
  const c = (o, h, l, cl) => ({ openTime: 0, open: o, high: h, low: l, close: cl, volume: 0 });
  // 1R partial then BE stop -> gross +0.5R
  let tr = mkTrade();
  let r = stepTrade(tr, c(100, 105, 95, 102), 1);
  check("partial: no trigger on quiet candle", !r.closed && !tr.partialTaken);
  r = stepTrade(tr, c(102, 111, 99, 110), 2);
  check("partial: +1R banks 50%, stays open", !r.closed && r.partialFilled && tr.partialTaken && tr.partialR === 0.5);
  r = stepTrade(tr, c(105, 108, 99.5, 101), 3);
  check("partial: BE stop closes at +0.5R gross", r.closed && r.reason === "be-stop" && Math.abs(r.rGross - 0.5) < 1e-9);
  check("partial: net R subtracts costR", Math.abs((r.rGross - tr.costR) - 0.47) < 1e-9);
  // runner to 2R -> gross +1.5R
  tr = mkTrade();
  stepTrade(tr, c(102, 111, 99, 110), 1);
  r = stepTrade(tr, c(115, 121, 112, 120), 2);
  check("partial: runner to 2R = +1.5R gross", r.closed && r.reason === "target" && Math.abs(r.rGross - 1.5) < 1e-9 && r.targetHit);
  // stop first (same candle crosses both) -> -1R
  tr = mkTrade();
  r = stepTrade(tr, c(100, 115, 85, 95), 1);
  check("partial: SL-first on double-touch candle", r.closed && r.reason === "stop" && r.rGross === -1);
  // time exit after partial -> 0.5 + 0.5 * (close-entry)/risk
  tr = mkTrade();
  stepTrade(tr, c(102, 111, 99, 110), 1);
  r = stepTrade(tr, c(106, 108, 102, 104), 24);
  check("partial: time exit blends banked + runner mark", r.closed && r.reason === "time" && Math.abs(r.rGross - 0.7) < 1e-9);
  // pure 1R / 2R brackets
  const pure = (targetR) => ({ side: -1, entry: 100, stop: 110, risk: 10, targetR, partial: false, entryIdx: 0, timeStopEndIdx: 24, costR: 0.03 });
  r = stepTrade(pure(1), c(100, 101, 89, 92), 1);
  check("pure 1R short: target = +1R", r.closed && r.rGross === 1 && r.targetHit);
  r = stepTrade(pure(2), c(100, 101, 89, 92), 1);
  check("pure 2R short: 1R level does not close", !r.closed);
}

// ---------- historical forward run: no-backfill + idempotency ----------
const startIdx = 10000;
const startTs = GC[startIdx].openTime + H; // paper start = close of candle 10000
const state = createState(startTs, modelObj.version);
const r1 = processNewCandles(state, GC, modelObj);
const rows = r1.rows;
check("historical run processed post-start candles", r1.summary.processedCandles === GC.length);
check("no log row has signal at/before start", rows.every((r) => Date.parse(r.signal_time_utc) + H > startTs));
const entryRows = rows.filter((r) => r.decision === "taken" && r.entry_simulated_or_actual !== "");
check("every entry candle closes after start", entryRows.every((r) => Date.parse(r.signal_time_utc) + 2 * H > startTs));
const totalClosed = Object.values(state.portfolios).reduce((s, pf) => s + pf.closedTrades.length, 0);
check("historical window produced paper activity (signals > 0)", r1.summary.newSignals > 0);
console.log(`  [info] historical window: signals=${r1.summary.newSignals} entries=${r1.summary.entries} exits=${r1.summary.exits} closed=${totalClosed} skips=${JSON.stringify(r1.summary.skips)}`);
for (const [name, pf] of Object.entries(state.portfolios)) {
  const s = portfolioStats(pf);
  console.log(`  [info] ${name}: trades=${s.trades} winRate=${s.winRate} PF=${s.profitFactor} expR=${s.expectancyR} equity=${s.equity}`);
  check(`${name} equity consistent with closed trades`, Math.abs(pf.equity - (s.trades ? pf.closedTrades[pf.closedTrades.length - 1].equityAfter : 10000)) < 0.01);
  check(`${name} closed trades all entered after start`, pf.closedTrades.every((t) => Date.parse(t.entryTime) + H > startTs));
  check(`${name} rNet = rGross - costR`, pf.closedTrades.every((t) => Math.abs(t.rNet - (t.rGross - t.costR)) < 0.001));
}
// Idempotency: second run over the same series changes nothing.
const stateSnapshot = JSON.stringify(state);
const r2 = processNewCandles(state, GC, modelObj);
check("idempotent re-run: 0 processed, 0 rows", r2.summary.processedCandles === 0 && r2.rows.length === 0);
check("idempotent re-run: state unchanged", JSON.stringify(state) === stateSnapshot);

// ---------- busy rule ----------
{
  // Find the first PARTIAL-12 entry in the historical run, then replay with
  // a pre-existing open trade in that portfolio: the same signal must skip.
  const firstEntry = rows.find((r) => r.setup_type.includes("PARTIAL-12") && r.decision === "taken" && r.entry_simulated_or_actual !== "");
  check("busy test precondition: a PARTIAL-12 entry exists", !!firstEntry);
  if (firstEntry) {
    const touchMs = Date.parse(firstEntry.signal_time_utc);
    const st = createState(touchMs - 48 * H, modelObj.version);
    const touchIdx = GC.findIndex((c) => c.openTime === touchMs);
    st.portfolios["PARTIAL-12"].openTrade = {
      tradeId: "DUMMY", candId: "dummy", side: 1, entry: GC[touchIdx - 2].close,
      stop: GC[touchIdx - 2].close - 50, risk: 50, costR: 0.006, riskUsd: 100,
      targetR: 2, partial: true, partialTaken: false, partialR: 0,
      entryIdx: touchIdx - 2, timeStopEndIdx: touchIdx + 22, metaProb: null,
      logBase: { trade_id: "DUMMY" },
    };
    const rr = processNewCandles(st, GC.slice(0, touchIdx + 2), modelObj);
    const busyRow = rr.rows.find((r) => r.trade_id === firstEntry.trade_id && r.decision === "skipped");
    check("busy rule: signal skipped while trade open", !!busyRow && busyRow.skip_reason.includes("busy"));
  }
}

// ---------- causality: features invariant to future candles ----------
{
  const ctx4 = buildGoldSeriesContext(GC);
  const fctx = buildFvgContext(GC, { dispK: PAPER_CONFIG.dispK });
  const eligible = fctx.fvgs.filter((f) => f.mssLinked && f.displacement && f.sizeAtr >= PAPER_CONFIG.minSizeAtr);
  let tested = 0, allMatch = true;
  for (const f of eligible) {
    const touch = depthTouchIdx(GC, f, "edge", PAPER_CONFIG.edgeMaxAge);
    if (touch === null || touch < startIdx) continue;
    const full = candidateFeatures(GC, ctx4, fctx, f, touch);
    const trunc = GC.slice(0, touch + 1);
    const ctx4t = buildGoldSeriesContext(trunc);
    const fctxt = buildFvgContext(trunc, { dispK: PAPER_CONFIG.dispK });
    const ft = fctxt.fvgs.find((g) => g.idx === f.idx && g.side === f.side);
    if (!ft) { allMatch = false; console.log(`  [info] candidate at ${f.idx} missing in truncated context`); break; }
    const part = candidateFeatures(trunc, ctx4t, fctxt, ft, touch);
    const match = full.x && part.x && full.x.length === part.x.length && full.x.every((v, i) => Math.abs(v - part.x[i]) < 1e-9) && Math.abs(full.stop - part.stop) < 1e-9;
    if (!match) { allMatch = false; console.log(`  [info] feature mismatch for candidate formIdx=${f.idx} touch=${touch}`); break; }
    tested++;
    if (tested >= 5) break;
  }
  check(`causality: features identical on truncated series (${tested} candidates)`, allMatch && tested > 0);
  // Decision-level: processing only up to touch+1 yields the same first decision.
  const stA = createState(startTs, modelObj.version);
  const firstTouchIdx = Math.min(...eligible.map((f) => depthTouchIdx(GC, f, "edge", PAPER_CONFIG.edgeMaxAge)).filter((t) => t !== null && t >= startIdx));
  const part = processNewCandles(stA, GC.slice(0, firstTouchIdx + 2), modelObj);
  const fullFirst = rows.filter((r) => Date.parse(r.signal_time_utc) === GC[firstTouchIdx].openTime);
  const partFirst = part.rows.filter((r) => Date.parse(r.signal_time_utc) === GC[firstTouchIdx].openTime);
  check("causality: first post-start decision identical truncated vs full",
    JSON.stringify(partFirst.map((r) => [r.trade_id, r.decision, r.skip_reason])) === JSON.stringify(fullFirst.map((r) => [r.trade_id, r.decision, r.skip_reason])));
}

// ---------- no-backfill: start after all data -> zero activity ----------
{
  const st = createState(GC[GC.length - 1].openTime + 2 * H, modelObj.version);
  const rr = processNewCandles(st, GC, modelObj);
  check("no-backfill: start after data end -> no signals/entries", rr.summary.newSignals === 0 && rr.summary.entries === 0 && rr.rows.length === 0);
  check("no-backfill: equities untouched", Object.values(st.portfolios).every((pf) => pf.equity === 10000 && pf.closedTrades.length === 0));
}

console.log(`\ntest-paper: ${pass} pass, ${fail} fail`);
process.exit(fail ? 1 : 0);
