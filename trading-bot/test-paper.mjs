// Tests: forward paper trading engine (paper-forward.mjs).
// Causality (features from truncated series == full series), idempotency,
// partial-exit accounting incl. costs, busy rule, model persistence,
// no-backfill (signals at/before paper start ignored).
import { readFileSync } from "node:fs";
import {
  PAPER_CONFIG, PORTFOLIOS, HTF_PORTFOLIOS, createState, ensureHtfPortfolios, portfolioStart,
  processNewCandles, stepTrade, candidateFeatures, depthTouchIdx, predictPaperProb,
  predictPaperProbV2, portfolioStats, statusReport,
} from "./engine/paper-forward.mjs";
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

console.log(`\ntest-paper: ${pass} pass, ${fail} fail`);
process.exit(fail ? 1 : 0);
