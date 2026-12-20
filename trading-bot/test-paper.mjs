// Tests: forward paper trading engine (paper-forward.mjs).
// Causality (features from truncated series == full series), idempotency,
// partial-exit accounting incl. costs, busy rule, model persistence,
// no-backfill (signals at/before paper start ignored).
import { readFileSync } from "node:fs";
import {
  PAPER_CONFIG, PORTFOLIOS, HTF_PORTFOLIOS, STACK_F_NAME, STACK_F_MAX_CONCURRENT,
  H1_NAME, H1_PORTFOLIO,
  createState, ensureHtfPortfolios, ensureStackF, ensureHtfH1, portfolioStart,
  processNewCandles, stepTrade, candidateFeatures, depthTouchIdx, predictPaperProb,
  predictPaperProbV2, portfolioStats, statusReport, trainStackF, s5PassesFilters,
} from "./engine/paper-forward.mjs";
import { filterByIdV10, DEDUPE_CANDLES } from "./engine/stack-v10.mjs";
import { buildGoldSeriesContext, buildGoldFvgEvents, FEATURE_NAMES_V4 } from "./engine/events-v4.mjs";
import { buildFvgContext } from "./engine/fvg-v5.mjs";
import { predictMetaV4 } from "./engine/meta-v4.mjs";
import { buildSpotCandidates, buildLiveCandidatesV8, htfStackPass, FEATURE_NAMES_V8 } from "./engine/events-v8.mjs";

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

// ---------- HTF portfolios (v8 htfStack family, model v2) ----------
const modelV2 = JSON.parse(readFileSync(new URL("model/paper-meta-model-v2.json", import.meta.url), "utf8"));

// model v2 persistence + structure
check("model v2: kind/version + both labels", modelV2.kind === "paper-meta-v2" && modelV2.version === 2 && modelV2.models?.mP && modelV2.models?.m1R);
check("model v2: 42 v8 features", modelV2.meta.featureNames.length === 42 && FEATURE_NAMES_V8.length === 42);
for (const [label, m] of Object.entries(modelV2.models)) {
  check(`model v2 ${label}: tau + platt + ensemble present`, Number.isFinite(m.tau) && m.platt && m.model.gbdt.trees.length > 0 && m.model.rf && m.model.logi);
  check(`model v2 ${label}: validation AUC recorded`, Number.isFinite(m.valAuc) && Number.isFinite(m.valGcAuc));
}
{
  const gcCands = buildSpotCandidates(GC, { asset: "GC", tf: "1h" }).candidates;
  const ev = gcCands[gcCands.length - 1];
  const p1 = predictPaperProbV2(modelV2, "mP", ev.x);
  const rt = JSON.parse(JSON.stringify(modelV2));
  const p2 = predictPaperProbV2(rt, "mP", ev.x);
  check("model v2 JSON round-trip predicts identically", p1 !== null && Math.abs(p1 - p2) < 1e-12);
  check("model v2 prediction in [0,1]", p1 >= 0 && p1 <= 1);
  check("model v2 labels mP/m1R trained (fit>0)", modelV2.models.mP.fitCount > 0 && modelV2.models.m1R.fitCount > 0);
}

// htfStack filter correctness (synthetic feature objects)
check("htfStack: all aligned + atrPctile 0.5 passes", htfStackPass({ htfAligned: 1, htfBosAligned: 1, atrPctile: 0.5 }));
check("htfStack: atrPctile 0.499 fails", !htfStackPass({ htfAligned: 1, htfBosAligned: 1, atrPctile: 0.499 }));
check("htfStack: EMA misaligned fails", !htfStackPass({ htfAligned: 0, htfBosAligned: 1, atrPctile: 0.9 }));
check("htfStack: BOS misaligned fails", !htfStackPass({ htfAligned: 1, htfBosAligned: 0, atrPctile: 0.9 }));
check("htfStack: null feat fails", !htfStackPass(null));

// live v8 features == training-candidate features (no drift), incl.
// candidates near the series end that buildSpotCandidates drops.
{
  const train = buildSpotCandidates(GC, { asset: "GC", tf: "1h" }).candidates;
  const live = buildLiveCandidatesV8(GC, { asset: "GC", tf: "1h" });
  const liveByKey = new Map(live.filter((l) => l.x).map((l) => [l.key, l]));
  let compared = 0, ok = true;
  for (const tc of train) {
    const key = `${GC[tc.formIdx].openTime}:${tc.side}`;
    const lc = liveByKey.get(key);
    if (!lc) { ok = false; console.log(`  [info] live candidate missing for ${key}`); break; }
    compared++;
    if (JSON.stringify(lc.x) !== JSON.stringify(tc.x)) { ok = false; console.log(`  [info] live/train feature mismatch ${key}`); break; }
    if (lc.feat.htfAligned !== tc.feat.htfAligned || lc.feat.htfBosAligned !== tc.feat.htfBosAligned || Math.abs(lc.feat.atrPctile - tc.feat.atrPctile) > 1e-12) { ok = false; break; }
    if (tc.entries.edge && Math.abs(lc.stop - tc.entries.edge.stop) > 1e-9) { ok = false; break; }
  }
  check(`live v8 features identical to training candidates (${compared})`, ok && compared > 30);
  check("live builder returns no-touch candidates for expiry logging", live.some((l) => l.edgeTouchIdx === null));
  // causality: features at touch from truncated series == full series
  let tOk = true, tCount = 0;
  for (const lc of live) {
    if (!lc.x || lc.edgeTouchIdx < startIdx) continue;
    const truncLive = buildLiveCandidatesV8(GC.slice(0, lc.edgeTouchIdx + 1), { asset: "GC", tf: "1h" });
    const tl = truncLive.find((l) => l.key === lc.key);
    if (!tl || !tl.x || JSON.stringify(tl.x) !== JSON.stringify(lc.x)) { tOk = false; console.log(`  [info] live truncation mismatch ${lc.key}`); break; }
    tCount++;
    if (tCount >= 3) break;
  }
  check(`live v8 causality: truncated features identical (${tCount})`, tOk && tCount > 0);
}

// HTF historical run: selection invariants + accounting
const htfState = createState(startTs, modelObj.version);
ensureHtfPortfolios(htfState, startTs);
const hr = processNewCandles(htfState, GC, modelObj, modelV2);
const htfRows = hr.rows.filter((r) => r.setup_type.includes("HTF-"));
check("HTF historical run produced signals", htfRows.length > 0);
check("HTF rows carry meta_prob + tau", htfRows.filter((r) => r.decision !== "skipped" || r.skip_reason !== "no-touch-expiry (no edge touch within 20 candles)").every((r) => r.meta_prob !== "" && r.tau_threshold !== ""));
{
  const live = buildLiveCandidatesV8(GC, { asset: "GC", tf: "1h" });
  const liveByTrade = new Map(live.map((l) => [`PAPER-X-${GC[l.formIdx].openTime}-${l.side === 1 ? "long" : "short"}`, l]));
  const liveFor = (tradeId) => liveByTrade.get(tradeId.replace(/PAPER-HTF-(PARTIAL|1R)-/, "PAPER-X-"));
  let selOk = true, htfSkipOk = true, metaSkipOk = true;
  for (const r of htfRows) {
    const lc = liveFor(r.trade_id);
    if (!lc || !lc.feat) continue;
    const isEntry = r.decision === "taken" && r.entry_simulated_or_actual !== "";
    if (isEntry && !htfStackPass(lc.feat)) selOk = false;
    if (r.skip_reason.startsWith("htf-stack") && htfStackPass(lc.feat)) htfSkipOk = false;
    if (r.skip_reason.startsWith("metaMoney<tau") && !(Number(r.meta_prob) < Number(r.tau_threshold))) metaSkipOk = false;
  }
  check("HTF entries all pass htfStack", selOk);
  check("HTF htf-stack skips really fail the stack", htfSkipOk);
  check("HTF metaMoney skips really below tau", metaSkipOk);
  for (const name of Object.keys(HTF_PORTFOLIOS)) {
    const pf = htfState.portfolios[name];
    const s = portfolioStats(pf);
    console.log(`  [info] ${name}: trades=${s.trades} winRate=${s.winRate} PF=${s.profitFactor} expR=${s.expectancyR} equity=${s.equity}`);
    check(`${name} rNet = rGross - costR`, pf.closedTrades.every((t) => Math.abs(t.rNet - (t.rGross - t.costR)) < 0.001));
    check(`${name} equity consistent`, Math.abs(pf.equity - (s.trades ? pf.closedTrades[pf.closedTrades.length - 1].equityAfter : 10000)) < 0.01);
    check(`${name} metaProb >= tau on taken trades`, pf.closedTrades.every((t) => t.metaProb >= modelV2.models[HTF_PORTFOLIOS[name].metaLabel].tau - 1e-9));
  }
  const hp = htfState.portfolios["HTF-PARTIAL"];
  check("HTF-PARTIAL target exits gross +1.5R", hp.closedTrades.filter((t) => t.reason === "target").every((t) => Math.abs(t.rGross - 1.5) < 0.001 && t.partialTaken));
  check("HTF-PARTIAL be-stop exits gross +0.5R", hp.closedTrades.filter((t) => t.reason === "be-stop").every((t) => Math.abs(t.rGross - 0.5) < 0.001));
  const h1 = htfState.portfolios["HTF-1R"];
  check("HTF-1R target exits gross +1R", h1.closedTrades.filter((t) => t.reason === "target").every((t) => Math.abs(t.rGross - 1) < 0.001 && t.targetHit));
}
// HTF longer window: D/E entry/exit paths exercised with real trades
{
  const longStart = GC[6000].openTime + H;
  const st = createState(longStart, modelObj.version);
  ensureHtfPortfolios(st, longStart);
  const rr = processNewCandles(st, GC, modelObj, modelV2);
  const entries = rr.rows.filter((r) => r.setup_type.includes("HTF-") && r.decision === "taken" && r.entry_simulated_or_actual !== "");
  check("HTF long window: entries taken", entries.length > 0);
  let closedTotal = 0;
  for (const name of Object.keys(HTF_PORTFOLIOS)) {
    const pf = st.portfolios[name];
    closedTotal += pf.closedTrades.length;
    const s = portfolioStats(pf);
    console.log(`  [info] long ${name}: trades=${s.trades} winRate=${s.winRate} PF=${s.profitFactor} expR=${s.expectancyR} equity=${s.equity} open=${!!pf.openTrade}`);
    check(`long ${name} accounting rNet=rGross-costR`, pf.closedTrades.every((t) => Math.abs(t.rNet - (t.rGross - t.costR)) < 0.001));
    check(`long ${name} trades entered after HTF start`, pf.closedTrades.every((t) => Date.parse(t.entryTime) + H > longStart));
  }
  check("HTF long window: closed trades exist", closedTotal > 0);
  const hp = st.portfolios["HTF-PARTIAL"];
  check("long HTF-PARTIAL: partial exits gross in {0.5,1.5} or time-blend", hp.closedTrades.filter((t) => t.partialTaken).every((t) => t.reason === "time" || Math.abs(t.rGross - 0.5) < 0.001 || Math.abs(t.rGross - 1.5) < 0.001));
  check("long HTF-PARTIAL: stop exits gross -1", hp.closedTrades.filter((t) => t.reason === "stop").every((t) => Math.abs(t.rGross + 1) < 0.001));
  const h1 = st.portfolios["HTF-1R"];
  check("long HTF-1R: target exits gross +1, stop exits -1", h1.closedTrades.every((t) => t.reason === "time" || Math.abs(Math.abs(t.rGross) - 1) < 0.001));
}

// HTF idempotency
{
  const snap = JSON.stringify(htfState);
  const hr2 = processNewCandles(htfState, GC, modelObj, modelV2);
  check("HTF idempotent re-run", hr2.summary.processedCandles === 0 && hr2.rows.length === 0 && JSON.stringify(htfState) === snap);
}

// A/B/C regression: HTF presence must not change A/B/C outcomes
{
  const abcRows = (rs) => rs.filter((r) => !r.setup_type.includes("HTF-"));
  check("A/B/C rows identical with HTF present", JSON.stringify(abcRows(hr.rows)) === JSON.stringify(rows));
  for (const name of Object.keys(PORTFOLIOS)) {
    check(`A/B/C regression ${name}: closed trades identical`, JSON.stringify(htfState.portfolios[name].closedTrades) === JSON.stringify(state.portfolios[name].closedTrades));
    check(`A/B/C regression ${name}: equity identical`, htfState.portfolios[name].equity === state.portfolios[name].equity);
  }
  // v1-shaped state (no HTF portfolios, no portfolioStarts) replays identically
  const v1State = createState(startTs, modelObj.version);
  delete v1State.portfolioStarts; v1State.version = 1;
  const vr = processNewCandles(v1State, GC, modelObj);
  check("v1-shaped state: A/B/C rows identical", JSON.stringify(vr.rows) === JSON.stringify(rows));
}

// HTF no-backfill: later HTF start gates D/E only
{
  const lateTs = GC[startIdx + 300].openTime + H;
  const st = createState(startTs, modelObj.version);
  ensureHtfPortfolios(st, lateTs);
  check("ensureHtfPortfolios idempotent", ensureHtfPortfolios(st, lateTs + 999 * H) === false && portfolioStart(st, "HTF-1R") === lateTs);
  const rr = processNewCandles(st, GC, modelObj, modelV2);
  const lateHtfRows = rr.rows.filter((r) => r.setup_type.includes("HTF-"));
  check("HTF no-backfill: no HTF row at/before HTF start", lateHtfRows.every((r) => Date.parse(r.signal_time_utc) + H > lateTs));
  check("HTF no-backfill: HTF trades entered after HTF start", Object.keys(HTF_PORTFOLIOS).every((n) => st.portfolios[n].closedTrades.every((t) => Date.parse(t.entryTime) + H > lateTs)));
  check("HTF late start: A/B/C unaffected", JSON.stringify(st.portfolios["CHAMPION-1R"].closedTrades) === JSON.stringify(state.portfolios["CHAMPION-1R"].closedTrades));
}

// status Gate-2 progress for all five portfolios
{
  const rep = statusReport(htfState, GC, modelV2);
  check("status shows 5 portfolios", Object.keys(rep.portfolios).length === 5);
  check("status gate2 present per portfolio", Object.values(rep.portfolios).every((p) => p.gate2 && p.gate2.tradesNeeded === 30 && p.gate2.pfCriterion === ">1.2" && p.gate2.backtestRef));
  check("status modelV2 taus surfaced", rep.modelV2?.labels?.mP?.tau === modelV2.models.mP.tau && rep.modelV2?.labels?.m1R?.tau === modelV2.models.m1R.tau);
}

// ---------- STACK-F (v10 R6 {S1,S5} combined account) ----------
const SPOT = load("XAUUSD-1h-long.json").candles;
const stackF = trainStackF({ spotCandles: SPOT, gcCandles: GC, nowTs: startTs });
check("stackF: kind/version + S1/S5 streams", stackF.kind === "paper-stack-f" && stackF.version === 1 && stackF.streams.S1 && stackF.streams.S5);
check("stackF: S5 filters are valid v10 filter ids", stackF.s5Greedy.filters.every((id) => filterByIdV10[id]));
check("stackF: greedy trace starts at empty set", stackF.s5Greedy.trace[0].filters.length === 0);
check("stackF: provenance pool restricted to labelEnd<=start", stackF.provenance.poolCandidates > 0 && stackF.provenance.valCandidates > 0 && Date.parse(stackF.provenance.valStartIso) <= startTs);
{
  const stackF2 = trainStackF({ spotCandles: SPOT, gcCandles: GC, nowTs: startTs });
  check("stackF: greedy recompute deterministic", JSON.stringify(stackF2.s5Greedy.filters) === JSON.stringify(stackF.s5Greedy.filters));
  const stackFRt = JSON.parse(JSON.stringify(stackF));
  check("stackF: JSON round-trip keeps filters", JSON.stringify(stackFRt.s5Greedy.filters) === JSON.stringify(stackF.s5Greedy.filters));
  console.log(`  [info] S5 greedy filters @test-start: [${stackF.s5Greedy.filters.join(",")}] val=${JSON.stringify(stackF.s5Greedy.valStats)} gcVal=${JSON.stringify(stackF.s5Greedy.gcValStats)}`);
}
// S5 filter evaluation correctness on real live candidates
{
  const live = buildLiveCandidatesV8(GC, { asset: "GC", tf: "1h" }).filter((l) => l.feat);
  let ok = true, checked = 0;
  for (const lc of live) {
    const { pass, failed } = s5PassesFilters(stackF, lc, GC, lc.edgeTouchIdx);
    const riskApprox = Math.abs(GC[lc.edgeTouchIdx].close - lc.stop);
    const pseudo = { feat: lc.feat, entries: { edge: { outcomes: { pure1R: { risk: riskApprox } } } } };
    const expectFailed = stackF.s5Greedy.filters.filter((id) => !filterByIdV10[id].fn(pseudo));
    if (pass !== (expectFailed.length === 0) || JSON.stringify(failed) !== JSON.stringify(expectFailed)) { ok = false; break; }
    checked++;
  }
  check(`S5 filter evaluation matches FILTERS_V10 on live candidates (${checked})`, ok && checked > 30);
  check("S5 filter: dropped features never pass", s5PassesFilters(stackF, { feat: null, stop: null }, GC, 10).pass === false);
}

// F historical run (long window so S1/S5 both trade)
const fLongStart = GC[6000].openTime + H;
const stackFLong = trainStackF({ spotCandles: SPOT, gcCandles: GC, nowTs: fLongStart });
const fState = createState(fLongStart, modelObj.version);
ensureHtfPortfolios(fState, fLongStart);
check("ensureStackF adds F once", ensureStackF(fState, fLongStart) === true && ensureStackF(fState, fLongStart + 999 * H) === false && portfolioStart(fState, STACK_F_NAME) === fLongStart);
const fr = processNewCandles(fState, GC, modelObj, modelV2, stackFLong);
const fRows = fr.rows.filter((r) => r.setup_type.includes("STACK-F"));
const fPf = fState.portfolios[STACK_F_NAME];
const fStats = portfolioStats(fPf);
console.log(`  [info] STACK-F long: trades=${fStats.trades} winRate=${fStats.winRate} PF=${fStats.profitFactor} expR=${fStats.expectancyR} equity=${fStats.equity} perStream=${JSON.stringify(fStats.perStream)} skips=${JSON.stringify(fr.summary.skips)}`);
check("F historical run produced stream signals", fRows.length > 0);
check("F produced closed trades", fPf.closedTrades.length > 0);
check("F accounting rNet=rGross-costR", fPf.closedTrades.every((t) => Math.abs(t.rNet - (t.rGross - t.costR)) < 0.001));
check("F equity consistent", Math.abs(fPf.equity - fPf.closedTrades[fPf.closedTrades.length - 1].equityAfter) < 0.01);
check("F trades entered after F start", fPf.closedTrades.every((t) => Date.parse(t.entryTime) + H > fLongStart));
check("F S1 target exits gross +1.5R, be-stop +0.5R, stop -1R", fPf.closedTrades.filter((t) => t.stream === "S1").every((t) => t.reason === "time" || Math.abs(t.rGross - (t.reason === "target" ? 1.5 : t.reason === "be-stop" ? 0.5 : -1)) < 0.001));
check("F S5 target exits gross +2R, stop -1R", fPf.closedTrades.filter((t) => t.stream === "S5").every((t) => t.reason === "time" || Math.abs(Math.abs(t.rGross) - (t.reason === "target" ? 2 : 1)) < 0.001));
check("F S1 taken trades pass meta tau", fPf.closedTrades.filter((t) => t.stream === "S1").every((t) => t.metaProb >= modelV2.models.mP.tau - 1e-9));
{
  // Selection invariants from rows + live candidates
  const live = buildLiveCandidatesV8(GC, { asset: "GC", tf: "1h" });
  const liveByForm = new Map(live.map((l) => [`${GC[l.formIdx].openTime}-${l.side === 1 ? "long" : "short"}`, l]));
  const liveForF = (tradeId) => liveByForm.get(tradeId.replace(/PAPER-STACK-F-S[15]-/, ""));
  let s1SelOk = true, s5SelOk = true, s5SkipOk = true;
  for (const r of fRows) {
    const lc = liveForF(r.trade_id);
    if (!lc || !lc.feat) continue;
    const isEntry = r.decision === "taken" && r.entry_simulated_or_actual !== "";
    if (isEntry && r.setup_type.includes("/S1]") && !htfStackPass(lc.feat)) s1SelOk = false;
    if (isEntry && r.setup_type.includes("/S5]") && !s5PassesFilters(stackFLong, lc, GC, lc.edgeTouchIdx).pass) s5SelOk = false;
    if (r.skip_reason.startsWith("s5-filter") && s5PassesFilters(stackFLong, lc, GC, lc.edgeTouchIdx).pass) s5SkipOk = false;
  }
  check("F S1 entries all pass htfStack", s1SelOk);
  check("F S5 entries all pass greedy filters", s5SelOk);
  check("F s5-filter skips really fail filters", s5SkipOk);
  // Dedupe invariant: no cross-stream same-direction entries within
  // DEDUPE_CANDLES; no candidate entered by both streams.
  const entries = [...fPf.closedTrades, ...fPf.openTrades].map((t) => ({ stream: t.stream, side: t.side, entryIdx: t.entryIdx, exitIdx: t.exitIdx ?? Infinity, candId: t.candId }));
  let dedupeOk = true;
  for (const a of entries) for (const b of entries) {
    if (a === b || a.stream === b.stream || a.side !== b.side) continue;
    if (Math.abs(a.entryIdx - b.entryIdx) <= DEDUPE_CANDLES) dedupeOk = false;
  }
  check("F dedupe: no cross-stream same-direction entries within 2 candles", dedupeOk);
  const candStreams = new Map();
  for (const e of entries) { if (!candStreams.has(e.candId)) candStreams.set(e.candId, new Set()); candStreams.get(e.candId).add(e.stream); }
  check("F dedupe: no candidate entered by both streams", [...candStreams.values()].every((s) => s.size === 1));
  // Concurrency invariant (decision-time semantics): at each entry,
  // trades active at its decision (entryIdx<e, exitIdx>=e) plus
  // same-candle earlier entries <= cap-1; same-stream active == 0.
  const sorted = [...entries].sort((x, y) => x.entryIdx - y.entryIdx || (x.stream === "S1" ? -1 : 1));
  let concOk = true, streamOk = true;
  sorted.forEach((e, k) => {
    const active = sorted.slice(0, k).filter((o) => o.exitIdx >= e.entryIdx);
    if (active.length >= STACK_F_MAX_CONCURRENT) concOk = false;
    if (active.some((o) => o.stream === e.stream)) streamOk = false;
  });
  check("F concurrency cap (max 2) respected at every entry", concOk);
  check("F per-stream busy respected at every entry", streamOk);
}
// F idempotency
{
  const snap = JSON.stringify(fState);
  const fr2 = processNewCandles(fState, GC, modelObj, modelV2, stackFLong);
  check("F idempotent re-run", fr2.summary.processedCandles === 0 && fr2.rows.length === 0 && JSON.stringify(fState) === snap);
}
// A-E regression with F present (same start as HTF run)
{
  const st = createState(startTs, modelObj.version);
  ensureHtfPortfolios(st, startTs);
  ensureStackF(st, startTs);
  const rr = processNewCandles(st, GC, modelObj, modelV2, stackF);
  const aeRows = rr.rows.filter((r) => !r.setup_type.includes("STACK-F"));
  check("A-E rows identical with F present", JSON.stringify(aeRows) === JSON.stringify(hr.rows));
  for (const name of [...Object.keys(PORTFOLIOS), ...Object.keys(HTF_PORTFOLIOS)]) {
    check(`A-E regression ${name}: closed trades identical with F`, JSON.stringify(st.portfolios[name].closedTrades) === JSON.stringify(htfState.portfolios[name].closedTrades));
    check(`A-E regression ${name}: equity identical with F`, st.portfolios[name].equity === htfState.portfolios[name].equity);
  }
  const aeSeen = (s) => Object.fromEntries(Object.entries(s.seen).filter(([k]) => !k.startsWith("STACK-F:")));
  check("A-E seen decisions identical with F", JSON.stringify(aeSeen(st)) === JSON.stringify(aeSeen(htfState)));
}
// F no-backfill: late F start gates F only
{
  const lateTs = GC[9000].openTime + H;
  const st = createState(startTs, modelObj.version);
  ensureHtfPortfolios(st, startTs);
  ensureStackF(st, lateTs);
  const rr = processNewCandles(st, GC, modelObj, modelV2, stackF);
  const lateFRows = rr.rows.filter((r) => r.setup_type.includes("STACK-F"));
  check("F no-backfill: no F row at/before F start", lateFRows.every((r) => Date.parse(r.signal_time_utc) + H > lateTs));
  check("F no-backfill: F trades entered after F start", st.portfolios[STACK_F_NAME].closedTrades.every((t) => Date.parse(t.entryTime) + H > lateTs));
  check("F late start: A-E unaffected", JSON.stringify(st.portfolios["HTF-PARTIAL"].closedTrades) === JSON.stringify(htfState.portfolios["HTF-PARTIAL"].closedTrades));
}
// F dedupe/concurrency unit scenarios on a real S1-passing candidate
{
  const live = buildLiveCandidatesV8(GC, { asset: "GC", tf: "1h" });
  const tauS1 = modelV2.models.mP.tau;
  const target = live.find((l) => l.x && l.edgeTouchIdx !== null && l.edgeTouchIdx > 6000 && htfStackPass(l.feat) && predictPaperProbV2(modelV2, "mP", l.x) >= tauS1);
  check("F unit precondition: an S1-passing candidate exists", !!target);
  if (target) {
    const touch = target.edgeTouchIdx;
    const mkState = () => {
      const st = createState(GC[6000].openTime + H, modelObj.version);
      ensureHtfPortfolios(st, GC[6000].openTime + H);
      ensureStackF(st, GC[6000].openTime + H);
      st.lastProcessedOpenTime = GC[touch - 1].openTime;
      return st;
    };
    const dummyTrade = (stream, entryIdx, side) => ({
      tradeId: `DUMMY-${stream}`, candId: "dummy", stream, side,
      entry: GC[entryIdx].close, stop: GC[entryIdx].close - side * 500, risk: 500, costR: 0.0006, riskUsd: 100,
      targetR: 2, partial: stream === "S1", partialTaken: false, partialR: 0,
      entryIdx, timeStopEndIdx: entryIdx + 24, metaProb: null, logBase: { trade_id: `DUMMY-${stream}` },
    });
    const fTradeId = (stream) => `PAPER-STACK-F-${stream}-${GC[target.formIdx].openTime}-${target.side === 1 ? "long" : "short"}`;
    // (1) pending S5 in window -> cancelled, S1 taken (priority)
    {
      const st = mkState();
      st.portfolios[STACK_F_NAME].pendingEntries.push({
        candId: "other-cand", tradeId: "PAPER-STACK-F-S5-other", stream: "S5", side: target.side,
        entryIdx: touch + 1, stop: target.stop, atrTouch: target.atrTouch, targetR: 2, metaProb: null,
        logBase: { trade_id: "PAPER-STACK-F-S5-other", setup_type: "MSS+disp FVG [STACK-F/S5]" },
      });
      st.seen[`${STACK_F_NAME}:S5:other-cand`] = "taken";
      const rr = processNewCandles(st, GC.slice(0, touch + 2), modelObj, modelV2, stackFLong);
      const cancelRow = rr.rows.find((r) => r.trade_id === "PAPER-STACK-F-S5-other" && r.decision === "skipped");
      check("F priority: pending S5 cancelled for S1 (dedupe-s1)", !!cancelRow && cancelRow.skip_reason.includes("dedupe-s1"));
      check("F priority: S1 entered after cancelling S5 pending", st.portfolios[STACK_F_NAME].openTrades.some((t) => t.tradeId === fTradeId("S1")) || st.portfolios[STACK_F_NAME].closedTrades.some((t) => t.tradeId === fTradeId("S1")));
    }
    // (2) filled S5 entry within window -> S1 deduped (never retro-cancel)
    {
      const st = mkState();
      st.portfolios[STACK_F_NAME].openTrades.push(dummyTrade("S5", touch - 1, target.side));
      st.portfolios[STACK_F_NAME].recentEntries.push({ entryIdx: touch - 1, side: target.side, stream: "S5", candId: "dummy" });
      const rr = processNewCandles(st, GC.slice(0, touch + 2), modelObj, modelV2, stackFLong);
      const skipRow = rr.rows.find((r) => r.trade_id === fTradeId("S1") && r.decision === "skipped");
      check("F dedupe: S1 skipped vs filled S5 entry in window", !!skipRow && skipRow.skip_reason.startsWith("dedupe"));
      check("F dedupe: filled S5 trade untouched", st.portfolios[STACK_F_NAME].openTrades.some((t) => t.tradeId === "DUMMY-S5") || st.portfolios[STACK_F_NAME].closedTrades.some((t) => t.tradeId === "DUMMY-S5"));
    }
    // (3) stream-busy: S1 already open -> S1 skipped stream-busy
    {
      const st = mkState();
      st.portfolios[STACK_F_NAME].openTrades.push(dummyTrade("S1", touch - 5, -target.side));
      const rr = processNewCandles(st, GC.slice(0, touch + 2), modelObj, modelV2, stackFLong);
      const skipRow = rr.rows.find((r) => r.trade_id === fTradeId("S1") && r.decision === "skipped");
      check("F stream-busy: S1 skipped while S1 trade open", !!skipRow && skipRow.skip_reason.includes("stream-busy"));
    }
    // (4) concurrency cap: S5 open (opposite side, outside dedupe) + S1 open opposite... use S5 open + another S5? per-stream busy would fire first for S5; for S1 cap needs 2 open from... only 2 streams: cap binds when S1 busy is false but 2 open — impossible with per-stream busy unless one stream holds 2 (never). Cap is thus defensive; verify cap logic via S5: S1 open + S5 open (both opposite side to target? target is S1 decision; S1 busy fires). Instead verify: with S5 open (opposite side) S1 is taken (cap not reached at 1 open).
    {
      const st = mkState();
      st.portfolios[STACK_F_NAME].openTrades.push(dummyTrade("S5", touch - 5, -target.side));
      const rr = processNewCandles(st, GC.slice(0, touch + 2), modelObj, modelV2, stackFLong);
      check("F concurrency: S1 taken alongside 1 open S5 trade (2 concurrent allowed)", st.portfolios[STACK_F_NAME].openTrades.some((t) => t.tradeId === fTradeId("S1")) || st.portfolios[STACK_F_NAME].closedTrades.some((t) => t.tradeId === fTradeId("S1")));
      check("F concurrency: never more than 2 open", st.portfolios[STACK_F_NAME].openTrades.length <= STACK_F_MAX_CONCURRENT);
    }
  }
}
// status: 6 portfolios + F gate2/frequency/filters
{
  const rep = statusReport(fState, GC, modelV2, stackFLong);
  check("status shows 6 portfolios", Object.keys(rep.portfolios).length === 6);
  const f = rep.portfolios[STACK_F_NAME];
  check("status F gate2 + backtest ref", f.gate2 && f.gate2.backtestRef?.pf === 1.40 && f.gate2.tradesNeeded === 30);
  check("status F frequency caveat present", typeof f.frequencyNote === "string" && f.frequencyNote.includes("12 trades/year"));
  check("status F s5 filters surfaced", JSON.stringify(f.s5Filters) === JSON.stringify(stackFLong.s5Greedy.filters));
  check("status F per-stream stats present", f.perStream && f.perStream.S1 && f.perStream.S5);
  check("status stackF block present", rep.stackF?.s5Filters !== undefined && rep.stackFAdded === fState.stackFAddedIso);
}

// ---------- HTF-H1 (v12 H1: 40%@1R -> BE -> 3R runner) ----------
// Unit: H exit accounting (40/60 split, 3R runner, BE next candle)
{
  const mkH = () => ({
    side: 1, entry: 100, stop: 90, risk: 10, targetR: 3, partial: true,
    partialFrac: 0.4, beTriggerR: 1, runnerR: 3,
    partialTaken: false, partialR: 0, entryIdx: 0, timeStopEndIdx: 24, costR: 0.3 / 10,
  });
  const c = (o, h, l, cl) => ({ openTime: 0, open: o, high: h, low: l, close: cl, volume: 0 });
  // +1R banks 40% (0.4R), stays open; 2R level does NOT close (runner is 3R)
  let tr = mkH();
  let r = stepTrade(tr, c(102, 111, 99, 110), 1);
  check("H partial: +1R banks 40% (0.4R), stays open", !r.closed && r.partialFilled && tr.partialTaken && Math.abs(tr.partialR - 0.4) < 1e-9);
  r = stepTrade(tr, c(115, 121, 112, 120), 2);
  check("H partial: 2R level does not close (runner 3R)", !r.closed);
  r = stepTrade(tr, c(125, 131, 122, 130), 3);
  check("H partial: runner to 3R = 0.4 + 0.6*3 = +2.2R gross", r.closed && r.reason === "target" && Math.abs(r.rGross - 2.2) < 1e-9 && r.targetHit);
  check("H partial: net R subtracts costR once", Math.abs((r.rGross - tr.costR) - 2.17) < 1e-9);
  // BE stop after partial -> +0.4R gross
  tr = mkH();
  stepTrade(tr, c(102, 111, 99, 110), 1);
  r = stepTrade(tr, c(105, 108, 99.5, 101), 2);
  check("H partial: BE stop closes at +0.4R gross", r.closed && r.reason === "be-stop" && Math.abs(r.rGross - 0.4) < 1e-9);
  // BE does not apply on the trigger candle itself (dip to entry same candle, no runner)
  tr = mkH();
  r = stepTrade(tr, c(102, 111, 99.5, 105), 1);
  check("H partial: BE stop not active on trigger candle", !r.closed && tr.partialTaken);
  // trigger + runner same candle -> +2.2R
  tr = mkH();
  r = stepTrade(tr, c(100, 131, 99, 128), 1);
  check("H partial: trigger+runner same candle = +2.2R", r.closed && r.reason === "target" && Math.abs(r.rGross - 2.2) < 1e-9);
  // stop before partial (SL-first) -> -1R; stop wins over trigger on double-touch
  tr = mkH();
  r = stepTrade(tr, c(100, 115, 85, 95), 1);
  check("H partial: SL-first before partial = -1R", r.closed && r.reason === "stop" && r.rGross === -1);
  // time exit after partial -> 0.4 + 0.6 * (close-entry)/risk
  tr = mkH();
  stepTrade(tr, c(102, 111, 99, 110), 1);
  r = stepTrade(tr, c(106, 108, 102, 104), 24);
  check("H partial: time exit blends 40% banked + 60% mark", r.closed && r.reason === "time" && Math.abs(r.rGross - (0.4 + 0.6 * 0.4)) < 1e-9);
  // time exit before partial -> full mark
  tr = mkH();
  r = stepTrade(tr, c(101, 103, 99, 102), 24);
  check("H partial: time exit pre-partial = full mark", r.closed && r.reason === "time" && Math.abs(r.rGross - 0.2) < 1e-9);
  // short side mirror: runner 3R below
  tr = { ...mkH(), side: -1, stop: 110 };
  stepTrade(tr, c(98, 101, 89, 90), 1);
  r = stepTrade(tr, c(75, 78, 69, 70), 2);
  check("H partial short: runner to 3R = +2.2R", r.closed && r.reason === "target" && Math.abs(r.rGross - 2.2) < 1e-9);
  // defaults unchanged: legacy partial trade (no geometry fields) still 50/2R
  tr = { side: 1, entry: 100, stop: 90, risk: 10, targetR: 2, partial: true, partialTaken: false, partialR: 0, entryIdx: 0, timeStopEndIdx: 24, costR: 0.03 };
  stepTrade(tr, c(102, 111, 99, 110), 1);
  r = stepTrade(tr, c(115, 121, 112, 120), 2);
  check("legacy partial defaults unchanged (+1.5R)", r.closed && Math.abs(r.rGross - 1.5) < 1e-9 && tr.partialR === 0.5);
  check("H config: 40/3R/mP/htfStack", H1_PORTFOLIO.partialFrac === 0.4 && H1_PORTFOLIO.runnerR === 3 && H1_PORTFOLIO.targetR === 3 && H1_PORTFOLIO.metaLabel === "mP" && H1_PORTFOLIO.htfStack === true && H1_PORTFOLIO.entry === "edge");
}
// H historical run (long window): selection invariants + accounting
const hState = createState(fLongStart, modelObj.version);
ensureHtfPortfolios(hState, fLongStart);
ensureStackF(hState, fLongStart);
check("ensureHtfH1 adds H once", ensureHtfH1(hState, fLongStart) === true && ensureHtfH1(hState, fLongStart + 999 * H) === false && portfolioStart(hState, H1_NAME) === fLongStart);
const hrr = processNewCandles(hState, GC, modelObj, modelV2, stackFLong);
const hRows = hrr.rows.filter((r) => r.setup_type === "MSS+disp FVG [HTF-H1]");
const hPf = hState.portfolios[H1_NAME];
const hStats = portfolioStats(hPf);
console.log(`  [info] HTF-H1 long: trades=${hStats.trades} winRate=${hStats.winRate} PF=${hStats.profitFactor} expR=${hStats.expectancyR} equity=${hStats.equity} open=${!!hPf.openTrade}`);
check("H historical run produced signals", hRows.length > 0);
check("H produced closed trades", hPf.closedTrades.length > 0);
check("H accounting rNet=rGross-costR", hPf.closedTrades.every((t) => Math.abs(t.rNet - (t.rGross - t.costR)) < 0.001));
check("H equity consistent", Math.abs(hPf.equity - hPf.closedTrades[hPf.closedTrades.length - 1].equityAfter) < 0.01);
check("H trades entered after H start", hPf.closedTrades.every((t) => Date.parse(t.entryTime) + H > fLongStart));
check("H target exits gross +2.2R", hPf.closedTrades.filter((t) => t.reason === "target").every((t) => Math.abs(t.rGross - 2.2) < 0.001 && t.partialTaken && t.targetHit));
check("H be-stop exits gross +0.4R", hPf.closedTrades.filter((t) => t.reason === "be-stop").every((t) => Math.abs(t.rGross - 0.4) < 0.001));
check("H stop exits gross -1R", hPf.closedTrades.filter((t) => t.reason === "stop").every((t) => Math.abs(t.rGross + 1) < 0.001));
check("H partial exits gross in {0.4,2.2} or time-blend", hPf.closedTrades.filter((t) => t.partialTaken).every((t) => t.reason === "time" || Math.abs(t.rGross - 0.4) < 0.001 || Math.abs(t.rGross - 2.2) < 0.001));
check("H taken trades metaProb >= mP tau", hPf.closedTrades.every((t) => t.metaProb >= modelV2.models.mP.tau - 1e-9));
check("H target_R=3 on entry rows", hRows.filter((r) => r.decision === "taken" && r.entry_simulated_or_actual !== "").every((r) => Number(r.target_R) === 3));
{
  // Selection invariants from rows + live candidates (mirror HTF checks)
  const live = buildLiveCandidatesV8(GC, { asset: "GC", tf: "1h" });
  const liveByForm = new Map(live.map((l) => [`${GC[l.formIdx].openTime}-${l.side === 1 ? "long" : "short"}`, l]));
  const liveFor = (tradeId) => liveByForm.get(tradeId.replace(/^PAPER-HTF-H1-/, ""));
  let selOk = true, htfSkipOk = true, metaSkipOk = true;
  for (const r of hRows) {
    const lc = liveFor(r.trade_id);
    if (!lc || !lc.feat) continue;
    const isEntry = r.decision === "taken" && r.entry_simulated_or_actual !== "";
    if (isEntry && !htfStackPass(lc.feat)) selOk = false;
    if (r.skip_reason.startsWith("htf-stack") && htfStackPass(lc.feat)) htfSkipOk = false;
    if (r.skip_reason.startsWith("metaMoney<tau") && !(Number(r.meta_prob) < Number(r.tau_threshold))) metaSkipOk = false;
  }
  check("H entries all pass htfStack", selOk);
  check("H htf-stack skips really fail the stack", htfSkipOk);
  check("H metaMoney skips really below tau", metaSkipOk);
  // H selection == D selection on shared signals (same stack+tau; busy may differ)
  const dTaken = new Set(hrr.rows.filter((r) => r.setup_type === "MSS+disp FVG [HTF-PARTIAL]" && r.decision === "taken" && r.entry_simulated_or_actual !== "").map((r) => r.signal_time_utc + r.direction));
  const hTaken = new Set(hRows.filter((r) => r.decision === "taken" && r.entry_simulated_or_actual !== "").map((r) => r.signal_time_utc + r.direction));
  check("H/D taken signals overlap (shared S1 selection)", [...hTaken].some((k) => dTaken.has(k)) || hTaken.size === 0);
}
// H idempotency
{
  const snap = JSON.stringify(hState);
  const hr3 = processNewCandles(hState, GC, modelObj, modelV2, stackFLong);
  check("H idempotent re-run", hr3.summary.processedCandles === 0 && hr3.rows.length === 0 && JSON.stringify(hState) === snap);
}
// A-F regression with H present (same starts as F long run)
{
  const afRows = hrr.rows.filter((r) => r.setup_type !== "MSS+disp FVG [HTF-H1]");
  check("A-F rows identical with H present", JSON.stringify(afRows) === JSON.stringify(fr.rows));
  for (const name of [...Object.keys(PORTFOLIOS), ...Object.keys(HTF_PORTFOLIOS), STACK_F_NAME]) {
    check(`A-F regression ${name}: closed trades identical with H`, JSON.stringify(hState.portfolios[name].closedTrades) === JSON.stringify(fState.portfolios[name].closedTrades));
    check(`A-F regression ${name}: equity identical with H`, hState.portfolios[name].equity === fState.portfolios[name].equity);
  }
  const afSeen = (s) => Object.fromEntries(Object.entries(s.seen).filter(([k]) => !k.startsWith(`${H1_NAME}:`)));
  check("A-F seen decisions identical with H", JSON.stringify(afSeen(hState)) === JSON.stringify(afSeen(fState)));
}
// H no-backfill: late H start gates H only
{
  const lateTs = GC[9000].openTime + H;
  const st = createState(startTs, modelObj.version);
  ensureHtfPortfolios(st, startTs);
  ensureStackF(st, startTs);
  ensureHtfH1(st, lateTs);
  check("ensureHtfH1 idempotent (late)", ensureHtfH1(st, lateTs + 999 * H) === false && portfolioStart(st, H1_NAME) === lateTs);
  const rr = processNewCandles(st, GC, modelObj, modelV2, stackF);
  const lateHRows = rr.rows.filter((r) => r.setup_type === "MSS+disp FVG [HTF-H1]");
  check("H no-backfill: no H row at/before H start", lateHRows.every((r) => Date.parse(r.signal_time_utc) + H > lateTs));
  check("H no-backfill: H trades entered after H start", st.portfolios[H1_NAME].closedTrades.every((t) => Date.parse(t.entryTime) + H > lateTs));
  check("H late start: A-F unaffected", JSON.stringify(st.portfolios["HTF-PARTIAL"].closedTrades) === JSON.stringify(htfState.portfolios["HTF-PARTIAL"].closedTrades) && JSON.stringify(st.portfolios[STACK_F_NAME].closedTrades) === JSON.stringify((() => { const s2 = createState(startTs, modelObj.version); ensureHtfPortfolios(s2, startTs); ensureStackF(s2, startTs); processNewCandles(s2, GC, modelObj, modelV2, stackF); return s2.portfolios[STACK_F_NAME].closedTrades; })()));
}
// status: 7 portfolios + H gate2/frequency/geometry
{
  const rep = statusReport(hState, GC, modelV2, stackFLong);
  check("status shows 7 portfolios", Object.keys(rep.portfolios).length === 7);
  const h = rep.portfolios[H1_NAME];
  check("status H gate2 + backtest ref", h.gate2 && h.gate2.backtestRef?.pf === 3.43 && h.gate2.tradesNeeded === 30 && h.gate2.pfCriterion === ">1.2");
  check("status H frequency caveat present", typeof h.frequencyNote === "string" && h.frequencyNote.includes("5.7 trades/year"));
  check("status H exit geometry surfaced", typeof h.exitGeometry === "string" && h.exitGeometry.includes("40%"));
  check("status hAdded surfaced", rep.hAdded === hState.hAddedIso);
}

console.log(`\ntest-paper: ${pass} pass, ${fail} fail`);
process.exit(fail ? 1 : 0);
