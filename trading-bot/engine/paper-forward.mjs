// Forward paper trading for the gold MSS+displacement FVG bot.
//
// Paper only: no broker, no keys, no real orders. This engine runs the
// FROZEN v4.1 pooled meta model forward on live GC=F 1h candles (Yahoo,
// same source as data/GC-1h.json) and tracks three virtual portfolios:
//
//   CHAMPION-1R  edge entry, zone stop +0.1 ATR, 1R target, pooled meta
//                @tau filter (v4.1 champion: 68.8% / PF 1.75 backtest).
//   PARTIAL-12   q25-depth entry (<=10 candles), 50% exit at +1R, stop
//                to breakeven, runner to 2R, time stop 24 (v6 structure;
//                unfiltered, as in the v6 descriptive grid).
//   PURE-2R      edge entry, 2R target, pooled meta @tau filter.
//
// Added 2026-12-20 (v8 htfStack family, BENCHMARK-V8.md; semi-clean
// config — forward paper is its confirmation test):
//
//   HTF-PARTIAL  edge entry, htfStack filter (4h EMA50-slope + BOS
//                aligned AND ATR percentile >= 0.5) + metaMoney (mP)
//                @tau filter (frozen model v2), partial exits (50% at
//                +1R -> breakeven -> 2R runner, time stop 24);
//                win = net R > 0. v8 spot: 76.7% money-win, 30
//                trades, PF 2.95, +0.477R.
//   HTF-1R       same selection, pure 1R target; metaMoney (m1R).
//                v8 spot: 67.7%, 31 trades, PF 2.43, +0.385R.
//
// D/E run on the same live GC=F 1h feed as A/B/C (v8 GC transfer was
// directionally consistent: htfStack 60.0%@2R / 80.0%@1R / 80.0%
// partial money-win on 10 trades; spot Dukascopy has no live feed in
// this setup). D/E start at their addition timestamp with $10,000
// each; A/B/C state, equity and log history are untouched by the
// addition (additive schema migration, verified by hash).
//
// Added 2026-12-20 (v10 frequency stack R6 {S1,S5}, BENCHMARK-V10.md;
// spec in PAPER-TRADING.md):
//
//   STACK-F      ONE combined $10,000 account running two streams:
//                S1 = HTF-PARTIAL stream (htfStack + metaMoney mP
//                @tau model v2, partial exits) and S5 = greedy
//                pure2R filtersOnly stream (v8 greedy filter set,
//                recomputed selection-clean at F start and frozen in
//                model/paper-stack-f.json; pure 2R, no meta).
//                Mechanics (v10): dedupe same-direction entries
//                within 2 candles across streams -> one trade
//                attributed to S1 (fixed priority S1>S5);
//                concurrency (b): max 2 open trades, per-stream
//                busy. v10 spot reference: 48.6% win, PF 1.40,
//                +0.207R, 142 trades, 23.8/yr (semi-clean subset;
//                selection-clean estimate PF 1.23); GC expectation
//                ~12 trades/year — a quality portfolio, not a
//                frequency solution (150-200/yr is infeasible at 1h
//                with these families, v10). F starts at its wiring
//                timestamp; A-E untouched (additive migration,
//                hash-verified).
//
// Added 2026-12-20 (v12 H1 improved geometry, BENCHMARK-V12.md;
// spec in PAPER-TRADING.md):
//
//   HTF-H1       S1 selection (htfStack + metaMoney mP @tau model
//                v2, edge entry) with H1 exits: bank 40% at +1R,
//                stop to breakeven, runner (60%) to +3R, time stop
//                24; win = net R > 0. v12 spot: 76.5% money-win,
//                34 trades, PF 3.43, +0.598R (semi-clean geometry;
//                forward paper is the confirmation test). H starts
//                at its wiring timestamp; A-F untouched (additive
//                migration, hash-verified).
//
// Each portfolio: $10,000 paper equity, 1% risk/trade (compounding),
// one open trade at a time (lab fvgPortfolio busy semantics). Costs:
// round-trip spread equivalent of 0.30 USD/oz, converted to R at entry
// as costR = 0.30 / stopDist and subtracted from gross R at close
// (stated assumption; see PAPER-TRADING.md).
//
// Forward integrity:
//  - Only CLOSED candles are processed (openTime + 1h <= now).
//  - Paper trades only from signals whose touch candle closes AFTER the
//    recorded paper start timestamp; entry fills at the next candle
//    open. Nothing is backfilled.
//  - Decisions use causal features at the touch candle (same code paths
//    as v4.1: buildGoldSeriesContext + buildFvgContext + assembleX).
//  - The meta model is trained once on data with labelEnd <= start and
//    frozen in model/paper-meta-model.json. Retrain only at a monthly
//    review, versioned (see PAPER-TRADING.md).
//  - Idempotent: state.lastProcessedOpenTime ensures each candle is
//    processed once; re-running with no new candles changes nothing.
//
// CLI:
//   node engine/paper-forward.mjs run     fetch + process + JSON summary
//   node engine/paper-forward.mjs status  portfolios / open trades / stats
//   node engine/paper-forward.mjs train   (re)train frozen model (--force
//                                         archives the previous version)

import { readFileSync, writeFileSync, existsSync, appendFileSync, copyFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  buildGoldSeriesContext, buildGoldEvents, buildGoldFvgEvents, buildCryptoEvents,
  tuneGoldParams, assembleX, fvgGoldBlock, fvgPhase1Block,
  GOLD_COST_PER_SIDE, FEATURE_NAMES_V4,
} from "./events-v4.mjs";
import { trainMetaV4, predictMetaV4, tuneTau, aucScore, makeInnerTimeFolds } from "./meta-v4.mjs";
import { buildFvgContext, entryTouchIdx } from "./fvg-v5.mjs";
import {
  buildSpotCandidates, buildLiveCandidatesV8, htfStackPass,
  portfolioV8, statsV8, outcomeOf, FEATURE_NAMES_V8,
} from "./events-v8.mjs";
import { trainGBDT, predictGBDT, plattFit, plattApply, brierScore } from "./model-v2.mjs";
import { trainLogisticV6, predictLogisticV6, trainRF, predictRF } from "./meta-v6.mjs";
import { greedyFilters, filterByIdV10, splitTrainVal, DEDUPE_CANDLES } from "./stack-v10.mjs";
import { parseYahooChart } from "../data/fetch-xau.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..");
const HOUR = 3600000;

export const PAPER_CONFIG = {
  spreadUsd: 0.3,          // round-trip spread equivalent, USD/oz (assumption)
  riskFrac: 0.01,          // 1% risk per trade
  startEquity: 10000,
  timeStop: 24,            // candles
  edgeMaxAge: 20,          // FVG edge-entry window (v4.1)
  q25MaxAge: 10,           // q25 entry window (v6 q25-10)
  minRiskAtr: 0.3,         // min stop distance in ATR (lab guard)
  stopBufAtr: 0.1,         // stop beyond far zone edge + 0.1 ATR
  dispK: 1.5,
  minSizeAtr: 0.1,
};

export const PORTFOLIOS = {
  "CHAMPION-1R": { entry: "edge", targetR: 1, metaFilter: true, partial: false, model: "v1" },
  "PARTIAL-12": { entry: "q25", targetR: 2, metaFilter: false, partial: true, model: "v1" },
  "PURE-2R": { entry: "edge", targetR: 2, metaFilter: true, partial: false, model: "v1" },
};

// v8 htfStack family (added 2026-12-20). Selection: htfStack filter +
// metaMoney @tau (frozen model v2; mP = partialBE money label,
// m1R = pure1R money label, as in BENCHMARK-V8.md). Edge entry (the
// v8 GC transfer check used edge entry).
export const HTF_PORTFOLIOS = {
  "HTF-PARTIAL": { entry: "edge", targetR: 2, metaFilter: true, partial: true, model: "v2", metaLabel: "mP", htfStack: true },
  "HTF-1R": { entry: "edge", targetR: 1, metaFilter: true, partial: false, model: "v2", metaLabel: "m1R", htfStack: true },
};
// Portfolio H (v12 H1): S1 selection with improved exit geometry —
// bank 40% at +1R, stop to breakeven, runner (60%) to +3R (v12
// partialGeneral semantics: SL-first, BE effective the candle after
// the trigger, runner may fill on the trigger candle).
export const H1_NAME = "HTF-H1";
export const H1_PORTFOLIO = { entry: "edge", targetR: 3, metaFilter: true, partial: true, partialFrac: 0.4, beTriggerR: 1, runnerR: 3, model: "v2", metaLabel: "mP", htfStack: true };
export const ALL_PORTFOLIOS = { ...PORTFOLIOS, ...HTF_PORTFOLIOS, [H1_NAME]: H1_PORTFOLIO };
// Portfolios decided through the v8 live-candidate HTF path.
export const HTF_DECISION_NAMES = [...Object.keys(HTF_PORTFOLIOS), H1_NAME];

// Portfolio F (v10 R6 {S1,S5}): one account, two streams. S1 reuses
// the HTF-PARTIAL selection/exits (model v2 mP); S5 is the greedy
// pure2R filtersOnly stream (filter set frozen in
// model/paper-stack-f.json). Concurrency (b): max 2 open trades with
// per-stream busy; dedupe same-direction entries within
// DEDUPE_CANDLES (2) across streams, attributed to S1.
export const STACK_F_NAME = "STACK-F";
export const STACK_F_STREAMS = {
  S1: { entry: "edge", targetR: 2, partial: true, metaLabel: "mP", htfStack: true },
  S5: { entry: "edge", targetR: 2, partial: false, metaLabel: null, htfStack: false },
};
export const STACK_F_MAX_CONCURRENT = 2;

// Backtest references for Gate-2 comparison (win rate / PF). HTF refs
// are the v8 spot numbers (semi-clean; forward paper is the test).
export const BACKTEST_REFS = {
  "CHAMPION-1R": { winRate: 0.688, pf: 1.75, trades: 32, source: "v4.1 GC walk-forward" },
  "PARTIAL-12": { winRate: 0.632, pf: 1.24, trades: 38, source: "v6 GC (descriptive)" },
  "PURE-2R": { winRate: 0.409, pf: 1.17, trades: 22, source: "v6 GC pooled meta" },
  "HTF-PARTIAL": { winRate: 0.767, pf: 2.95, trades: 30, source: "v8 spot htfStack+metaMoney (semi-clean)" },
  "HTF-1R": { winRate: 0.677, pf: 2.43, trades: 31, source: "v8 spot htfStack+metaMoney (semi-clean)" },
  "STACK-F": { winRate: 0.486, pf: 1.40, trades: 142, source: "v10 spot R6 {S1,S5} fixed stack (semi-clean subset; selection-clean PF 1.23)" },
  "HTF-H1": { winRate: 0.765, pf: 3.43, trades: 34, source: "v12 spot H1 40%@1R->BE->3R runner (semi-clean geometry; selection-clean track 71.1%/PF 2.87)" },
};

export const CSV_COLUMNS = [
  "trade_id", "mode", "signal_time_utc", "signal_time_ist", "instrument", "timeframe",
  "setup_type", "direction", "meta_prob", "tau_threshold", "decision", "skip_reason",
  "entry_planned", "entry_simulated_or_actual", "stop_loss", "take_profit", "target_R",
  "spread_at_signal_usd", "slippage_est_usd", "position_size_lots", "risk_pct", "risk_usd",
  "exit_time_utc", "exit_price", "exit_reason", "result_R", "result_usd",
  "news_blackout_check", "rules_followed", "notes",
];

const round = (v, d = 4) => (v === null || v === undefined || !Number.isFinite(v) ? v : Number(v.toFixed(d)));
export const isoUtc = (ms) => new Date(ms).toISOString();
export function istString(ms) {
  const d = new Date(ms + 5.5 * HOUR);
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getUTCFullYear()}-${p(d.getUTCMonth() + 1)}-${p(d.getUTCDate())} ${p(d.getUTCHours())}:${p(d.getUTCMinutes())} IST`;
}

// ---------- candidate helpers (mirror v6 depth logic) ----------
export function depthLevel(f, depth) {
  if (depth === "edge") return f.side === 1 ? f.hi : f.lo;
  if (depth === "ce") return f.ce;
  // q25: 25% penetration into the zone from the near edge
  return f.side === 1 ? f.hi - 0.25 * (f.hi - f.lo) : f.lo + 0.25 * (f.hi - f.lo);
}

export function depthTouchIdx(candles, f, depth, maxAge) {
  if (depth === "edge") return entryTouchIdx(candles, f, "edge", maxAge);
  const level = depthLevel(f, depth);
  const end = Math.min(candles.length - 1, f.idx + maxAge);
  for (let j = f.idx + 1; j <= end; j++) {
    const c = candles[j];
    if (f.side === 1 ? c.low <= level : c.high >= level) return j;
  }
  return null;
}

export const candidateId = (candles, f) => `${candles[f.idx].openTime}:${f.side}`;
export const tradeIdFor = (portfolio, candles, f) =>
  `PAPER-${portfolio}-${candles[f.idx].openTime}-${f.side === 1 ? "long" : "short"}`;

// Causal feature vector for a live candidate at its touch candle — the
// exact assembly buildGoldFvgEvents uses for training events.
export function candidateFeatures(candles, ctx4, fctx, f, touch) {
  const aTouch = fctx.atrArr[touch] || f.atr;
  const stop = f.side === 1 ? f.lo - PAPER_CONFIG.stopBufAtr * aTouch : f.hi + PAPER_CONFIG.stopBufAtr * aTouch;
  const goldCtx = fvgGoldBlock(ctx4, fctx, f, touch, stop);
  const fvgCtx = fvgPhase1Block(ctx4, fctx, f, touch, stop);
  const x = assembleX(ctx4, touch, f.side, {
    asset: "GC", tf: "1h", source: "goldFVG",
    stopDist: Math.abs(candles[touch].close - stop),
    costPerSideTotal: GOLD_COST_PER_SIDE, goldCtx, fvgCtx,
  });
  return { x, stop, atrTouch: aTouch };
}

// ---------- frozen model training (v4.1 pooled recipe) ----------
export function trainPaperModel({ gcCandles, btcCandles, ethCandles, startTs }) {
  const ctx4 = buildGoldSeriesContext(gcCandles);
  const pA = tuneGoldParams(gcCandles, startTs, "A");
  const pC = tuneGoldParams(gcCandles, startTs, "C");
  const gold = buildGoldEvents(gcCandles, ctx4, { A: pA, C: pC }).events;
  const fvg = buildGoldFvgEvents(gcCandles, ctx4).events;
  const crypto = [
    ...buildCryptoEvents("BTC", btcCandles).events,
    ...buildCryptoEvents("ETH", ethCandles).events,
  ];
  // Train only on events whose label window ended at/before paper start:
  // no post-start outcome can leak into the frozen model.
  const pool = [...gold, ...fvg, ...crypto].filter((e) => e.x && e.labelEndTime <= startTs);
  const meta = trainMetaV4(pool, { seed: 42 });
  const tauFvg = tuneTau(meta.oof.filter((o) => o.ev.source === "goldFVG"), { minTrades: 8 });
  const tauGoldA = tuneTau(meta.oof.filter((o) => o.ev.source === "goldA"), { minTrades: 8 });
  // AUC on the last inner validation fold (from the OOF stream).
  const inner = makeInnerTimeFolds(pool);
  let lastFoldAuc = null, lastFoldFvgAuc = null;
  if (inner.length) {
    const lastValIds = new Set(inner[inner.length - 1].val.map((e) => e.id));
    const lastOof = meta.oof.filter((o) => lastValIds.has(o.ev.id));
    lastFoldAuc = aucScore(lastOof.map((o) => o.p), lastOof.map((o) => o.y));
    const lastFvg = lastOof.filter((o) => o.ev.source === "goldFVG");
    lastFoldFvgAuc = aucScore(lastFvg.map((o) => o.p), lastFvg.map((o) => o.y));
  }
  const counts = {};
  for (const e of pool) counts[e.source] = (counts[e.source] || 0) + 1;
  return {
    kind: "paper-meta-v1",
    version: 1,
    trainedAt: isoUtc(Date.now()),
    paperStartTs: startTs,
    paperStartIso: isoUtc(startTs),
    tauFvg: tauFvg.tau,
    tauFvgDetail: tauFvg,
    tauGoldA: tauGoldA.tau,
    platt: meta.platt,
    model: meta.model,
    meta: {
      recipe: "v4.1 pooled (gold A/C tuned pre-start + goldFVG + BTC/ETH crypto), GBDT+logistic, Platt on inner OOF, seed 42",
      trainEvents: pool.length,
      countsBySource: counts,
      oofAuc: round(meta.oofAuc, 4),
      lastFoldAuc: round(lastFoldAuc, 4),
      lastFoldFvgAuc: round(lastFoldFvgAuc, 4),
      innerFolds: meta.innerFolds,
      paramsA: pA.p, paramsC: pC.p,
      dataRange: {
        gcFirst: isoUtc(gcCandles[0].openTime), gcLast: isoUtc(gcCandles[gcCandles.length - 1].openTime),
        btcLast: isoUtc(btcCandles[btcCandles.length - 1].openTime),
        ethLast: isoUtc(ethCandles[ethCandles.length - 1].openTime),
      },
      featureNames: FEATURE_NAMES_V4,
    },
  };
}

export function predictPaperProb(modelObj, x) {
  const probs = predictMetaV4({ model: modelObj.model, platt: modelObj.platt }, [{ x }]);
  return probs[0];
}

// ---------- frozen metaMoney model v2 (v8 recipe, HTF portfolios) ----------
// Money labels: P(net R > 0 after 0.30 USD/oz spread) on edge-entry
// outcomes — mP for the partialBE exit (HTF-PARTIAL), m1R for pure1R
// (HTF-1R), exactly the v8 label definitions. Ensemble: GBDT (v4
// baseline hyperparams) + logistic + RF-200 averaged, Platt on the
// validation split. Pool: spot XAUUSD 1h + GC=F 1h candidates (v8
// features incl. HTF bias + ATR percentile); train split 70/30 by
// time with label-end purge, as in v8. Tau: v8 tuneTau (win
// objective, >= 20 validation trades, PF > 1 gate with disclosed
// fallbacks) on the TRADED arena's validation candidates at edge
// entry, without the htfStack filter — v8 tuned tau on spot
// validation because spot was its traded arena; the forward engine
// trades GC=F live, so tau is tuned on GC validation candidates.
// The stack is applied on top at decision time, as in v8's
// htfStack+metaMoney config. (v8's benchmark pool
// also included spot 15m training events; the forward v2 pool is
// spot 1h + GC per the addition spec — the 15m arena cleared no
// config at PF > 1 in v8 and has no live feed here.)
const V8_GBDT_CFG = { trees: 180, maxDepth: 2, lr: 0.05, minLeaf: 15, maxFeatures: 16, subsample: 0.85, lambda: 1.0 };
const V2_LABELS = [
  { id: "mP", exit: "partialBE", portfolio: "HTF-PARTIAL" },
  { id: "m1R", exit: "pure1R", portfolio: "HTF-1R" },
];

function trainEnsembleV8(X, y, seed = 42) {
  return {
    gbdt: trainGBDT(X, y, { ...V8_GBDT_CFG, seed }),
    logi: trainLogisticV6(X, y, {}),
    rf: trainRF(X, y, { trees: 200, maxDepth: 6, minLeaf: 5, seed }),
  };
}
function predictEnsembleV8(model, X) {
  const a = predictGBDT(model.gbdt, X), b = predictLogisticV6(model.logi, X), c = predictRF(model.rf, X);
  return X.map((_, i) => (a[i] + b[i] + c[i]) / 3);
}
function moneyLabelV8(cand, exit) {
  const o = outcomeOf(cand, "edge", exit);
  return o ? (o.r > 0 ? 1 : 0) : null;
}
// v8 tuneTau (win objective) on validation candidates, edge entry.
export function tuneTauV8(valCands, scores, { exit, minTrades = 20 } = {}) {
  const scored = valCands.map((c, i) => ({ c, p: scores[i] })).filter((s) => s.p !== null && s.p !== undefined);
  const scoreOf = new Map(scored.map((s) => [s.c, s.p]));
  const winOf = (st) => (exit === "partialBE" ? st.moneyRate : st.targetRate);
  const evalTau = (tau) => statsV8(portfolioV8(valCands, (c) => (scoreOf.get(c) ?? -1) >= tau, "edge", exit).trades);
  const pick = (requirePf) => {
    let best = null;
    for (let v = 0.05; v <= 0.901; v += 0.025) {
      const tau = Number(v.toFixed(3));
      const st = evalTau(tau);
      if (st.trades < minTrades) continue;
      if (requirePf && !(st.pf > 1)) continue;
      const key = winOf(st);
      if (!best || key > best.key || (key === best.key && st.expR > best.tie)) best = { tau, key, tie: st.expR, stats: st };
    }
    return best;
  };
  let best = pick(true);
  if (best) return { tau: best.tau, fallback: false, valStats: best.stats };
  best = pick(false);
  if (best) return { tau: best.tau, fallback: true, fallbackKind: "pf-gate-dropped", valStats: best.stats };
  const ps = scored.map((s) => s.p).sort((a, b) => b - a);
  const tau = ps.length ? ps[Math.min(ps.length - 1, Math.max(0, Math.floor(0.6 * ps.length) - 1))] : 0.5;
  return { tau, fallback: true, fallbackKind: "quantile-60", valStats: evalTau(tau) };
}

export function trainPaperModelV2({ spotCandles, gcCandles, nowTs }) {
  const spot = buildSpotCandidates(spotCandles, { asset: "XAU", tf: "1h" }).candidates;
  const gc = buildSpotCandidates(gcCandles, { asset: "GC", tf: "1h" }).candidates;
  const poolAll = [...spot, ...gc].filter((c) => c.labelEndTime <= nowTs && moneyLabelV8(c, "pure2R") !== null);
  poolAll.sort((a, b) => a.decisionTime - b.decisionTime);
  const cut = Math.floor(poolAll.length * 0.7);
  const valStart = poolAll.length ? poolAll[cut].decisionTime : nowTs;
  const fit = poolAll.filter((c) => c.labelEndTime <= valStart);
  const val = poolAll.filter((c) => c.decisionTime >= valStart);
  const valSpot = val.filter((c) => c.asset === "XAU");
  const valGc = val.filter((c) => c.asset === "GC");
  const models = {};
  for (const ld of V2_LABELS) {
    const mk = (set) => set.map((c) => ({ c, y: moneyLabelV8(c, ld.exit) })).filter((r) => r.y !== null);
    const fitRows = mk(fit), valRows = mk(val);
    const model = trainEnsembleV8(fitRows.map((r) => r.c.x), fitRows.map((r) => r.y), 42);
    const valRaw = predictEnsembleV8(model, valRows.map((r) => r.c.x));
    const valY = valRows.map((r) => r.y);
    const platt = plattFit(valRaw, valY);
    const valCal = plattApply(platt, valRaw);
    const parts = {
      gbdt: predictGBDT(model.gbdt, valRows.map((r) => r.c.x)),
      logi: predictLogisticV6(model.logi, valRows.map((r) => r.c.x)),
      rf: predictRF(model.rf, valRows.map((r) => r.c.x)),
    };
    const spotScores = plattApply(platt, predictEnsembleV8(model, valSpot.map((c) => c.x)));
    const gcScores = plattApply(platt, predictEnsembleV8(model, valGc.map((c) => c.x)));
    const tauDetail = tuneTauV8(valGc, gcScores, { exit: ld.exit });
    const spotRows = valSpot.map((c, i) => ({ p: spotScores[i], y: moneyLabelV8(c, ld.exit) })).filter((r) => r.y !== null);
    const gcRows = valGc.map((c, i) => ({ p: gcScores[i], y: moneyLabelV8(c, ld.exit) })).filter((r) => r.y !== null);
    models[ld.id] = {
      exit: ld.exit, portfolio: ld.portfolio,
      model, platt,
      tau: tauDetail.tau,
      tauDetail: {
        fallback: tauDetail.fallback, fallbackKind: tauDetail.fallbackKind || null,
        valTrades: tauDetail.valStats.trades, valWinRate: round(ld.exit === "partialBE" ? tauDetail.valStats.moneyRate : tauDetail.valStats.targetRate),
        valPf: round(tauDetail.valStats.pf), valExpR: round(tauDetail.valStats.expR),
        tunedOn: "GC validation candidates (traded arena), edge entry, win objective, min 20 trades, PF>1 gate (v8 tuneTau)",
      },
      valAuc: round(aucScore(valCal, valY), 4),
      valAucParts: { gbdt: round(aucScore(parts.gbdt, valY), 4), logi: round(aucScore(parts.logi, valY), 4), rf: round(aucScore(parts.rf, valY), 4) },
      valSpotAuc: round(aucScore(spotRows.map((r) => r.p), spotRows.map((r) => r.y)), 4),
      valGcAuc: round(aucScore(gcRows.map((r) => r.p), gcRows.map((r) => r.y)), 4),
      valBrier: round(brierScore(valCal, valY), 4),
      valBaseRate: round(valY.reduce((s, v) => s + v, 0) / valY.length, 4),
      fitCount: fitRows.length, valCount: valRows.length,
    };
  }
  const counts = {};
  for (const c of poolAll) counts[c.asset] = (counts[c.asset] || 0) + 1;
  return {
    kind: "paper-meta-v2",
    version: 2,
    trainedAt: isoUtc(Date.now()),
    paperStartTs: nowTs,
    paperStartIso: isoUtc(nowTs),
    models,
    meta: {
      recipe: "v8 metaMoney: GBDT(v4-baseline)+logistic+RF200 ensemble, Platt on validation, money labels (net R>0 after 0.30 spread, edge entry), pooled spot XAUUSD 1h + GC=F 1h candidates, 70/30 time split with label-end purge, seed 42; tau per label tuned on GC validation (traded arena; v8 tuneTau, win objective)",
      entry: "edge",
      htfStack: "htfAligned (4h EMA50 slope == side) AND htfBosAligned (4h BOS trend == side) AND atrPctile (trailing 500) >= 0.5 — applied at decision time on top of metaMoney @tau",
      trainCandidates: poolAll.length,
      countsByAsset: counts,
      fitCandidates: fit.length, valCandidates: val.length, valSpotCandidates: valSpot.length, valGcCandidates: valGc.length,
      valStartIso: isoUtc(valStart),
      featureNames: FEATURE_NAMES_V8,
      dataRange: {
        spotFirst: isoUtc(spotCandles[0].openTime), spotLast: isoUtc(spotCandles[spotCandles.length - 1].openTime),
        gcFirst: isoUtc(gcCandles[0].openTime), gcLast: isoUtc(gcCandles[gcCandles.length - 1].openTime),
      },
      gcTransferBasis: "v8 GC transfer check (window >=2025-07-01, 37 filled): htfStack 60.0%@2R / 80.0%@1R / 80.0% partial money-win on 10 trades — directional consistency, small-n; live feed is GC=F because spot Dukascopy has no live feed in this setup",
    },
  };
}

export function predictPaperProbV2(modelV2, labelId, x) {
  const m = modelV2?.models?.[labelId];
  if (!m) return null;
  return plattApply(m.platt, predictEnsembleV8(m.model, [x]))[0];
}

// ---------- portfolio F stack config (v10 R6 {S1,S5}) ----------
// S5's greedy filter set is recomputed selection-clean at F wiring
// time with the exact v8/v10 greedy rule (stack-v10 greedyFilters:
// forward selection on validation candidates, win objective for
// pure2R = target-hit rate, PF>1 gate via the improvement rule,
// min 25 trades, max 4 filters). Pool: spot XAUUSD 1h candidates
// with labelEnd <= F start (the v8/v10 greedy arena), split 70/30 by
// time with label-end purge (splitTrainVal); greedy runs on the
// validation split only. Entry is fixed to "edge" per the F spec
// (S5 shares S1's candidate/touch/entry/stop live); v10's per-fold
// entry choice picked q25 in folds 3-5 — that fold-varying entry is
// NOT replicated live (disclosed deviation; D/E live wiring also
// uses edge). GC validation stats for the chosen set are recorded
// descriptively (traded-arena transfer check, not a selection input).
export function trainStackF({ spotCandles, gcCandles, nowTs }) {
  const spot = buildSpotCandidates(spotCandles, { asset: "XAU", tf: "1h" }).candidates;
  const gc = buildSpotCandidates(gcCandles, { asset: "GC", tf: "1h" }).candidates;
  const pool = spot.filter((c) => c.labelEndTime <= nowTs);
  const split = splitTrainVal(pool, nowTs);
  const greedy = greedyFilters(split.val, { entry: "edge", exit: "pure2R" });
  const passes = (c) => greedy.filters.every((id) => filterByIdV10[id].fn(c));
  const gcVal = gc.filter((c) => c.decisionTime >= split.valStart && c.labelEndTime <= nowTs);
  const gcStats = statsV8(portfolioV8(gcVal, passes, "edge", "pure2R").trades);
  const gcBaseStats = statsV8(portfolioV8(gcVal, () => true, "edge", "pure2R").trades);
  const cleanStats = (st) => ({
    trades: st.trades, targetRate: round(st.targetRate), moneyRate: round(st.moneyRate),
    pf: st.pf === Infinity ? "Infinity" : round(st.pf), expR: round(st.expR), maxDD: round(st.maxDD, 2),
  });
  return {
    kind: "paper-stack-f",
    version: 1,
    trainedAt: isoUtc(Date.now()),
    fStartTs: nowTs,
    fStartIso: isoUtc(nowTs),
    streams: {
      S1: { selection: "htfStack + metaMoney mP @tau (frozen model v2)", exit: "partialBE (50%@1R -> BE -> 2R runner)", entry: "edge" },
      S5: { selection: "greedy pure2R filtersOnly (no meta)", exit: "pure2R", entry: "edge", filters: greedy.filters },
    },
    mechanics: {
      concurrency: "b (max 2 open, per-stream busy)",
      priority: "fixed S1>S5",
      dedupe: `same-direction entries within ${DEDUPE_CANDLES} candles across streams collapse to one trade attributed to S1 (v10 semantics; forward rule: applied at decision time against pending/open/recent entries — filled trades are never retro-cancelled, a pending S5 entry in the window is cancelled in favour of S1)`,
      riskFrac: PAPER_CONFIG.riskFrac,
      spreadUsd: PAPER_CONFIG.spreadUsd,
    },
    s5Greedy: {
      filters: greedy.filters,
      trace: greedy.trace.map((t) => ({ filters: t.filters, win: round(t.win), trades: t.trades, pf: t.pf === Infinity ? "Infinity" : round(t.pf), expR: round(t.expR) })),
      valStats: cleanStats(greedy.stats),
      gcValStats: cleanStats(gcStats),
      gcValBaseStats: cleanStats(gcBaseStats),
    },
    provenance: {
      recipe: "v8/v10 greedyFilters (stack-v10.mjs) on spot XAUUSD 1h validation candidates, entry=edge (F spec), exit=pure2R, minTrades=25, maxFilters=4; pool restricted to labelEnd <= F start; 70/30 time split with label-end purge (splitTrainVal)",
      poolCandidates: pool.length,
      fitCandidates: split.fit.length,
      valCandidates: split.val.length,
      valStartIso: isoUtc(split.valStart),
      gcValCandidates: gcVal.length,
      entryNote: "entry fixed to edge per PAPER-TRADING.md F spec (S5 shares S1 touch/entry/stop); v10 per-fold entry choice picked q25 in folds 3-5 and is not replicated live (disclosed)",
      v10LatestFoldFilters: ["sweepSess", "sessNoAsia", "newsFree"],
      backtestRef: "v10 R6 {S1,S5}: 48.6% win, PF 1.40, +0.207R, 142 trades, 23.8/yr spot (semi-clean subset; selection-clean PF 1.23); GC transfer 18 trades PF 1.89; GC frequency expectation ~12/yr",
      dataRange: {
        spotFirst: isoUtc(spotCandles[0].openTime), spotLast: isoUtc(spotCandles[spotCandles.length - 1].openTime),
        gcFirst: isoUtc(gcCandles[0].openTime), gcLast: isoUtc(gcCandles[gcCandles.length - 1].openTime),
      },
    },
  };
}

// Live S5 filter evaluation for a v8 live candidate. FILTERS_V10
// functions read c.feat.* plus (minStop3x only) the edge outcome's
// risk; live outcomes are unknown, so risk is approximated by
// |close(touch) - stop| (the training-time risk uses the next
// candle's open; the approximation only matters if minStop3x is in
// the frozen set, and is disclosed in PAPER-TRADING.md).
export function s5PassesFilters(stackFObj, lc, candles, touchIdx) {
  const filters = stackFObj?.s5Greedy?.filters || [];
  if (!lc.feat) return { pass: false, failed: ["features-dropped"] };
  const riskApprox = lc.stop !== null && lc.stop !== undefined ? Math.abs(candles[touchIdx].close - lc.stop) : null;
  const pseudo = { feat: lc.feat, entries: { edge: { outcomes: { pure1R: { risk: riskApprox } } } } };
  const failed = filters.filter((id) => !filterByIdV10[id].fn(pseudo));
  return { pass: failed.length === 0, failed };
}

// ---------- state ----------
export function createState(startTs, modelVersion = 1) {
  const portfolios = {};
  for (const name of Object.keys(PORTFOLIOS)) {
    portfolios[name] = {
      equity: PAPER_CONFIG.startEquity,
      openTrade: null,
      pendingEntry: null,
      closedTrades: [],
    };
  }
  return {
    version: 2,
    startTs,
    startIso: isoUtc(startTs),
    modelVersion,
    portfolioStarts: Object.fromEntries(Object.keys(PORTFOLIOS).map((n) => [n, startTs])),
    lastProcessedOpenTime: null,
    seen: {}, // `${portfolio}:${candidateId}` -> decision string
    portfolios,
    equityCurve: [{ ts: startTs, iso: isoUtc(startTs), ...Object.fromEntries(Object.keys(PORTFOLIOS).map((n) => [n, PAPER_CONFIG.startEquity])) }],
  };
}

// Per-portfolio forward start: A/B/C use the original paper start;
// HTF portfolios use their addition timestamp. Trades only come from
// signals whose touch candle closes after the portfolio's own start.
export function portfolioStart(state, name) {
  return state.portfolioStarts?.[name] ?? state.startTs;
}

// Additive migration: add HTF-PARTIAL / HTF-1R to an existing state
// without touching A/B/C portfolio sections, the equity curve history
// or seen decisions. Idempotent; returns true when portfolios added.
export function ensureHtfPortfolios(state, nowTs) {
  if (!state.portfolioStarts) {
    state.portfolioStarts = Object.fromEntries(Object.keys(state.portfolios).map((k) => [k, state.startTs]));
  }
  let added = false;
  for (const name of Object.keys(HTF_PORTFOLIOS)) {
    if (!state.portfolios[name]) {
      state.portfolios[name] = {
        equity: PAPER_CONFIG.startEquity,
        openTrade: null,
        pendingEntry: null,
        closedTrades: [],
      };
      state.portfolioStarts[name] = nowTs;
      added = true;
    }
  }
  if (added) {
    state.version = 2;
    state.htfAddedTs = nowTs;
    state.htfAddedIso = isoUtc(nowTs);
    state.modelV2Version = 2;
  }
  return added;
}

// Additive migration: add STACK-F (v10 R6 {S1,S5} combined account)
// without touching A-E portfolio sections, the equity curve history
// or seen decisions. F carries openTrades/pendingEntries arrays
// (concurrency (b)) plus recentEntries for the 2-candle dedupe
// window; openTrade/pendingEntry stay null so the A-E code paths
// skip it. Idempotent; returns true when F was added.
export function ensureStackF(state, nowTs) {
  if (!state.portfolioStarts) {
    state.portfolioStarts = Object.fromEntries(Object.keys(state.portfolios).map((k) => [k, state.startTs]));
  }
  if (state.portfolios[STACK_F_NAME]) return false;
  state.portfolios[STACK_F_NAME] = {
    equity: PAPER_CONFIG.startEquity,
    openTrade: null,
    pendingEntry: null,
    openTrades: [],
    pendingEntries: [],
    recentEntries: [],
    closedTrades: [],
  };
  state.portfolioStarts[STACK_F_NAME] = nowTs;
  state.stackFAddedTs = nowTs;
  state.stackFAddedIso = isoUtc(nowTs);
  state.stackFVersion = 1;
  return true;
}

// Additive migration: add HTF-H1 (v12 H1 improved geometry) without
// touching A-F portfolio sections, the equity curve history or seen
// decisions. H uses the standard single-position shape and the v8
// HTF decision path (htfStack + metaMoney mP, model v2). Idempotent;
// returns true when H was added.
export function ensureHtfH1(state, nowTs) {
  if (!state.portfolioStarts) {
    state.portfolioStarts = Object.fromEntries(Object.keys(state.portfolios).map((k) => [k, state.startTs]));
  }
  if (state.portfolios[H1_NAME]) return false;
  state.portfolios[H1_NAME] = {
    equity: PAPER_CONFIG.startEquity,
    openTrade: null,
    pendingEntry: null,
    closedTrades: [],
  };
  state.portfolioStarts[H1_NAME] = nowTs;
  state.hAddedTs = nowTs;
  state.hAddedIso = isoUtc(nowTs);
  state.hVersion = 1;
  return true;
}

// ---------- trade stepping (one candle; mirrors bracketTrade/partialBeTrade) ----------
// trade: {side, entry, stop, risk, targetR, partial, partialTaken, partialR,
//         entryIdx, timeStopEndIdx, costR, ...}
// Returns {closed, rGross, exitPrice, reason, partialFilled} — adverse
// barrier first within a candle (SL-first), BE stop applies from the
// candle after the +1R partial trigger (no intrabar peek).
export function stepTrade(trade, candle, idx) {
  const { side, entry, stop, risk } = trade;
  const oneR = entry + side * risk;
  const twoR = entry + side * 2 * risk;
  const target = entry + side * trade.targetR * risk;
  const hitStop = side === 1 ? candle.low <= stop : candle.high >= stop;
  const hitTarget = side === 1 ? candle.high >= target : candle.low <= target;
  const timeOut = idx >= trade.timeStopEndIdx;

  if (!trade.partial) {
    if (hitStop) return { closed: true, rGross: -1, exitPrice: stop, reason: "stop", targetHit: false };
    if (hitTarget) return { closed: true, rGross: trade.targetR, exitPrice: target, reason: "target", targetHit: true };
    if (timeOut) return { closed: true, rGross: (side * (candle.close - entry)) / risk, exitPrice: candle.close, reason: "time", targetHit: false };
    return { closed: false };
  }

  // Partial exits (v12 partialGeneral semantics): bank partialFrac
  // at +beTriggerR, stop -> breakeven (effective next candle),
  // runner (1 - partialFrac) to +runnerR. Defaults reproduce the
  // lab 50%@1R -> BE -> 2R structure exactly (PARTIAL-12,
  // HTF-PARTIAL, STACK-F S1); HTF-H1 uses 40%@1R -> BE -> 3R.
  const frac = trade.partialFrac ?? 0.5;
  const beTrig = trade.beTriggerR ?? 1;
  const runnerR = trade.runnerR ?? trade.targetR;
  const trigPrice = entry + side * beTrig * risk;
  const runnerPrice = entry + side * runnerR * risk;
  const bankedR = frac * beTrig;
  const runnerHitR = bankedR + (1 - frac) * runnerR;
  const closeR = (side * (candle.close - entry)) / risk;
  if (!trade.partialTaken) {
    if (hitStop) return { closed: true, rGross: -1, exitPrice: stop, reason: "stop", targetHit: false };
    const hitTrig = side === 1 ? candle.high >= trigPrice : candle.low <= trigPrice;
    if (hitTrig) {
      trade.partialTaken = true;
      trade.partialR = bankedR;
      trade.partialIdx = idx;
      const hitRunner = side === 1 ? candle.high >= runnerPrice : candle.low <= runnerPrice;
      if (hitRunner) return { closed: true, rGross: runnerHitR, exitPrice: runnerPrice, reason: "target", targetHit: true, partialFilled: true };
      if (timeOut) return { closed: true, rGross: bankedR + (1 - frac) * closeR, exitPrice: candle.close, reason: "time", targetHit: false, partialFilled: true };
      return { closed: false, partialFilled: true };
    }
    if (timeOut) return { closed: true, rGross: closeR, exitPrice: candle.close, reason: "time", targetHit: false };
    return { closed: false };
  }
  const hitBe = side === 1 ? candle.low <= entry : candle.high >= entry;
  if (hitBe) return { closed: true, rGross: bankedR, exitPrice: entry, reason: "be-stop", targetHit: false };
  const hitRunner = side === 1 ? candle.high >= runnerPrice : candle.low <= runnerPrice;
  if (hitRunner) return { closed: true, rGross: runnerHitR, exitPrice: runnerPrice, reason: "target", targetHit: true };
  if (timeOut) return { closed: true, rGross: bankedR + (1 - frac) * closeR, exitPrice: candle.close, reason: "time", targetHit: false };
  return { closed: false };
}

// ---------- CSV rows ----------
function baseRow(portfolio, candles, f, touch, extra = {}) {
  const cfg = ALL_PORTFOLIOS[portfolio];
  const signalMs = candles[touch].openTime;
  return {
    trade_id: tradeIdFor(portfolio, candles, f),
    mode: "paper",
    signal_time_utc: isoUtc(signalMs),
    signal_time_ist: istString(signalMs),
    instrument: "GC=F",
    timeframe: "1h",
    setup_type: `MSS+disp FVG [${portfolio}]`,
    direction: f.side === 1 ? "long" : "short",
    meta_prob: "",
    tau_threshold: "",
    decision: "",
    skip_reason: "",
    entry_planned: round(depthLevel(f, cfg.entry), 2),
    entry_simulated_or_actual: "",
    stop_loss: "",
    take_profit: "",
    target_R: cfg.targetR,
    spread_at_signal_usd: PAPER_CONFIG.spreadUsd,
    slippage_est_usd: 0,
    position_size_lots: "",
    risk_pct: PAPER_CONFIG.riskFrac * 100,
    risk_usd: "",
    exit_time_utc: "",
    exit_price: "",
    exit_reason: "",
    result_R: "",
    result_usd: "",
    news_blackout_check: "not-checked (paper engine; v4 found no news-exclusion effect)",
    rules_followed: "yes",
    notes: "",
    ...extra,
  };
}

// STACK-F log row base: per-stream setup naming so F rows are
// distinguishable from the standalone D portfolio's rows.
function baseRowF(stream, candles, f, touch, extra = {}) {
  const cfg = STACK_F_STREAMS[stream];
  const signalMs = candles[touch].openTime;
  return {
    trade_id: `PAPER-STACK-F-${stream}-${candles[f.idx].openTime}-${f.side === 1 ? "long" : "short"}`,
    mode: "paper",
    signal_time_utc: isoUtc(signalMs),
    signal_time_ist: istString(signalMs),
    instrument: "GC=F",
    timeframe: "1h",
    setup_type: `MSS+disp FVG [STACK-F/${stream}]`,
    direction: f.side === 1 ? "long" : "short",
    meta_prob: "",
    tau_threshold: "",
    decision: "",
    skip_reason: "",
    entry_planned: round(depthLevel(f, cfg.entry), 2),
    entry_simulated_or_actual: "",
    stop_loss: "",
    take_profit: "",
    target_R: cfg.targetR,
    spread_at_signal_usd: PAPER_CONFIG.spreadUsd,
    slippage_est_usd: 0,
    position_size_lots: "",
    risk_pct: PAPER_CONFIG.riskFrac * 100,
    risk_usd: "",
    exit_time_utc: "",
    exit_price: "",
    exit_reason: "",
    result_R: "",
    result_usd: "",
    news_blackout_check: "not-checked (paper engine; v4 found no news-exclusion effect)",
    rules_followed: "yes",
    notes: "",
    ...extra,
  };
}

export function rowToCsv(row) {
  return CSV_COLUMNS.map((c) => {
    const v = row[c] === null || row[c] === undefined ? "" : String(row[c]);
    return /[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v;
  }).join(",");
}

// ---------- core processing ----------
export function processNewCandles(state, candles, modelObj, modelV2Obj = null, stackFObj = null) {
  const rows = [];
  const summary = { processedCandles: 0, newSignals: 0, entries: 0, exits: 0, skips: {} };
  const htfNames = HTF_DECISION_NAMES.filter((n) => state.portfolios[n]);
  if (htfNames.length && !modelV2Obj) summary.modelV2Missing = true;
  const fPf = state.portfolios[STACK_F_NAME] || null;
  const fActive = !!fPf && !!stackFObj && !!modelV2Obj;
  if (fPf && !fActive) summary.stackFMissing = true;
  if (fActive) {
    fPf.openTrades = fPf.openTrades || [];
    fPf.pendingEntries = fPf.pendingEntries || [];
    fPf.recentEntries = fPf.recentEntries || [];
  }
  const noteSkip = (reason) => { summary.skips[reason] = (summary.skips[reason] || 0) + 1; };
  const n = candles.length;
  if (!n) return { state, rows, summary };

  const ctx4 = buildGoldSeriesContext(candles);
  const fctx = buildFvgContext(candles, { dispK: PAPER_CONFIG.dispK });
  const eligible = fctx.fvgs.filter((f) => f.mssLinked && f.displacement && f.sizeAtr >= PAPER_CONFIG.minSizeAtr);

  // Precompute touches per candidate.
  const cand = eligible.map((f) => ({
    f,
    id: candidateId(candles, f),
    edgeTouch: depthTouchIdx(candles, f, "edge", PAPER_CONFIG.edgeMaxAge),
    q25Touch: depthTouchIdx(candles, f, "q25", PAPER_CONFIG.q25MaxAge),
  }));
  const byEdgeTouch = new Map(), byQ25Touch = new Map(), byEdgeExpiry = new Map(), byQ25Expiry = new Map();
  for (const c of cand) {
    if (c.edgeTouch !== null) { if (!byEdgeTouch.has(c.edgeTouch)) byEdgeTouch.set(c.edgeTouch, []); byEdgeTouch.get(c.edgeTouch).push(c); }
    else { const e = c.f.idx + PAPER_CONFIG.edgeMaxAge; if (!byEdgeExpiry.has(e)) byEdgeExpiry.set(e, []); byEdgeExpiry.get(e).push(c); }
    if (c.q25Touch !== null) { if (!byQ25Touch.has(c.q25Touch)) byQ25Touch.set(c.q25Touch, []); byQ25Touch.get(c.q25Touch).push(c); }
    else { const e = c.f.idx + PAPER_CONFIG.q25MaxAge; if (!byQ25Expiry.has(e)) byQ25Expiry.set(e, []); byQ25Expiry.get(e).push(c); }
  }

  // v8 live candidates for HTF portfolios and STACK-F (edge-touch decisions).
  const liveByTouch = new Map(), liveByExpiry = new Map();
  if ((htfNames.length || fActive) && modelV2Obj) {
    for (const lc of buildLiveCandidatesV8(candles, { asset: "GC", tf: "1h" })) {
      if (lc.edgeTouchIdx !== null) {
        if (!liveByTouch.has(lc.edgeTouchIdx)) liveByTouch.set(lc.edgeTouchIdx, []);
        liveByTouch.get(lc.edgeTouchIdx).push(lc);
      } else {
        if (!liveByExpiry.has(lc.expiryIdx)) liveByExpiry.set(lc.expiryIdx, []);
        liveByExpiry.get(lc.expiryIdx).push(lc);
      }
    }
  }

  const tau = modelObj.tauFvg;
  const closeTrade = (pName, pf, res, idx) => {
    const tr = pf.openTrade;
    const rNet = res.rGross - tr.costR;
    const resultUsd = rNet * tr.riskUsd;
    pf.equity *= 1 + PAPER_CONFIG.riskFrac * rNet;
    const closed = {
      tradeId: tr.tradeId, portfolio: pName, side: tr.side,
      entryIdx: tr.entryIdx, exitIdx: idx,
      entryTime: isoUtc(candles[tr.entryIdx].openTime), exitTime: isoUtc(candles[idx].openTime),
      entry: round(tr.entry, 2), exit: round(res.exitPrice, 2), stop: round(tr.stop, 2),
      targetR: tr.targetR, rGross: round(res.rGross), costR: round(tr.costR), rNet: round(rNet),
      resultUsd: round(resultUsd, 2), reason: res.reason, targetHit: !!res.targetHit,
      partialTaken: !!tr.partialTaken, metaProb: tr.metaProb, equityAfter: round(pf.equity, 2),
    };
    pf.closedTrades.push(closed);
    pf.openTrade = null;
    summary.exits++;
    state.equityCurve.push({
      ts: candles[idx].openTime, iso: isoUtc(candles[idx].openTime),
      ...Object.fromEntries(Object.keys(state.portfolios).map((k) => [k, round(state.portfolios[k].equity, 2)])),
    });
    rows.push({
      ...tr.logBase,
      decision: "taken",
      exit_time_utc: isoUtc(candles[idx].openTime),
      exit_price: round(res.exitPrice, 2),
      exit_reason: res.reason,
      result_R: round(rNet),
      result_usd: round(resultUsd, 2),
      notes: `EXIT rGross=${round(res.rGross)} costR=${round(tr.costR)} (spread $${PAPER_CONFIG.spreadUsd}/stopDist)${tr.partialTaken ? ` partial ${Math.round((tr.partialFrac ?? 0.5) * 100)}%@${tr.beTriggerR ?? 1}R taken` : ""}`,
    });
  };

  // STACK-F close: same accounting as closeTrade, but the trade is
  // removed from the F openTrades array and the closed record carries
  // its stream attribution.
  const closeFTrade = (tr, res, idx) => {
    const rNet = res.rGross - tr.costR;
    const resultUsd = rNet * tr.riskUsd;
    fPf.equity *= 1 + PAPER_CONFIG.riskFrac * rNet;
    fPf.closedTrades.push({
      tradeId: tr.tradeId, portfolio: STACK_F_NAME, stream: tr.stream, candId: tr.candId, side: tr.side,
      entryIdx: tr.entryIdx, exitIdx: idx,
      entryTime: isoUtc(candles[tr.entryIdx].openTime), exitTime: isoUtc(candles[idx].openTime),
      entry: round(tr.entry, 2), exit: round(res.exitPrice, 2), stop: round(tr.stop, 2),
      targetR: tr.targetR, rGross: round(res.rGross), costR: round(tr.costR), rNet: round(rNet),
      resultUsd: round(resultUsd, 2), reason: res.reason, targetHit: !!res.targetHit,
      partialTaken: !!tr.partialTaken, metaProb: tr.metaProb, equityAfter: round(fPf.equity, 2),
    });
    fPf.openTrades = fPf.openTrades.filter((t) => t !== tr);
    summary.exits++;
    state.equityCurve.push({
      ts: candles[idx].openTime, iso: isoUtc(candles[idx].openTime),
      ...Object.fromEntries(Object.keys(state.portfolios).map((k) => [k, round(state.portfolios[k].equity, 2)])),
    });
    rows.push({
      ...tr.logBase,
      decision: "taken",
      exit_time_utc: isoUtc(candles[idx].openTime),
      exit_price: round(res.exitPrice, 2),
      exit_reason: res.reason,
      result_R: round(rNet),
      result_usd: round(resultUsd, 2),
      notes: `EXIT stream=${tr.stream} rGross=${round(res.rGross)} costR=${round(tr.costR)} (spread $${PAPER_CONFIG.spreadUsd}/stopDist)${tr.partialTaken ? " partial 50%@1R taken" : ""}`,
    });
  };

  for (let i = 0; i < n; i++) {
    const c = candles[i];
    if (state.lastProcessedOpenTime !== null && c.openTime <= state.lastProcessedOpenTime) continue;
    const candleClose = c.openTime + HOUR;
    summary.processedCandles++;

    // 1) Advance open trades with this candle.
    for (const [pName, pf] of Object.entries(state.portfolios)) {
      if (!pf.openTrade || i < pf.openTrade.entryIdx) continue;
      const res = stepTrade(pf.openTrade, c, i);
      if (res.closed) closeTrade(pName, pf, res, i);
    }
    // 1F) Advance STACK-F open trades (entry order).
    if (fActive) {
      for (const tr of [...fPf.openTrades]) {
        if (i < tr.entryIdx) continue;
        const res = stepTrade(tr, c, i);
        if (res.closed) closeFTrade(tr, res, i);
      }
    }

    // 2) Fill pending entries scheduled for this candle.
    for (const [pName, pf] of Object.entries(state.portfolios)) {
      const pend = pf.pendingEntry;
      if (!pend || pend.entryIdx !== i) continue;
      pf.pendingEntry = null;
      const entry = c.open;
      const risk = Math.abs(entry - pend.stop);
      const invalid = (pend.side === 1 ? entry <= pend.stop : entry >= pend.stop) || !(risk > 0) || risk < PAPER_CONFIG.minRiskAtr * pend.atrTouch;
      if (invalid) {
        state.seen[`${pName}:${pend.candId}`] = "skipped:invalid-entry";
        noteSkip("invalid-entry");
        rows.push({ ...pend.logBase, decision: "skipped", skip_reason: "invalid-entry (entry beyond stop or risk < 0.3 ATR)", notes: `fill check at ${isoUtc(c.openTime)} open=${entry}` });
        continue;
      }
      const costR = PAPER_CONFIG.spreadUsd / risk;
      const riskUsd = pf.equity * PAPER_CONFIG.riskFrac;
      const target = entry + pend.side * pend.targetR * risk;
      const logBase = {
        ...pend.logBase,
        entry_simulated_or_actual: round(entry, 2),
        stop_loss: round(pend.stop, 2),
        take_profit: round(target, 2),
        position_size_lots: round(riskUsd / risk / 100, 4),
        risk_usd: round(riskUsd, 2),
      };
      pf.openTrade = {
        tradeId: pend.tradeId, candId: pend.candId, side: pend.side,
        entry, stop: pend.stop, risk, costR, riskUsd,
        targetR: pend.targetR, partial: ALL_PORTFOLIOS[pName].partial,
        partialFrac: ALL_PORTFOLIOS[pName].partialFrac ?? 0.5,
        beTriggerR: ALL_PORTFOLIOS[pName].beTriggerR ?? 1,
        runnerR: ALL_PORTFOLIOS[pName].runnerR ?? pend.targetR,
        partialTaken: false, partialR: 0, partialIdx: null,
        entryIdx: i, timeStopEndIdx: i + PAPER_CONFIG.timeStop,
        metaProb: pend.metaProb, logBase,
      };
      summary.entries++;
      rows.push({ ...logBase, decision: "taken", notes: `ENTRY fill at candle open; stopDist=${round(risk, 2)} costR=${round(costR)}` });
      const res = stepTrade(pf.openTrade, c, i);
      if (res.closed) closeTrade(pName, pf, res, i);
    }

    // 2F) Fill STACK-F pending entries scheduled for this candle
    // (S1 before S5). Concurrency was enforced at decision time
    // counting pendings; exits in step 1F can only free slots.
    if (fActive) {
      const due = fPf.pendingEntries.filter((p) => p.entryIdx === i)
        .sort((a, b) => (a.stream === b.stream ? 0 : a.stream === "S1" ? -1 : 1));
      for (const pend of due) {
        fPf.pendingEntries = fPf.pendingEntries.filter((p) => p !== pend);
        const entry = c.open;
        const risk = Math.abs(entry - pend.stop);
        const invalid = (pend.side === 1 ? entry <= pend.stop : entry >= pend.stop) || !(risk > 0) || risk < PAPER_CONFIG.minRiskAtr * pend.atrTouch;
        if (invalid) {
          state.seen[`${STACK_F_NAME}:${pend.stream}:${pend.candId}`] = "skipped:invalid-entry";
          noteSkip("invalid-entry");
          rows.push({ ...pend.logBase, decision: "skipped", skip_reason: "invalid-entry (entry beyond stop or risk < 0.3 ATR)", notes: `fill check at ${isoUtc(c.openTime)} open=${entry}` });
          continue;
        }
        const costR = PAPER_CONFIG.spreadUsd / risk;
        const riskUsd = fPf.equity * PAPER_CONFIG.riskFrac;
        const target = entry + pend.side * pend.targetR * risk;
        const logBase = {
          ...pend.logBase,
          entry_simulated_or_actual: round(entry, 2),
          stop_loss: round(pend.stop, 2),
          take_profit: round(target, 2),
          position_size_lots: round(riskUsd / risk / 100, 4),
          risk_usd: round(riskUsd, 2),
        };
        const tr = {
          tradeId: pend.tradeId, candId: pend.candId, stream: pend.stream, side: pend.side,
          entry, stop: pend.stop, risk, costR, riskUsd,
          targetR: pend.targetR, partial: STACK_F_STREAMS[pend.stream].partial,
          partialTaken: false, partialR: 0, partialIdx: null,
          entryIdx: i, timeStopEndIdx: i + PAPER_CONFIG.timeStop,
          metaProb: pend.metaProb, logBase,
        };
        fPf.openTrades.push(tr);
        fPf.recentEntries.push({ entryIdx: i, side: pend.side, stream: pend.stream, candId: pend.candId });
        summary.entries++;
        rows.push({ ...logBase, decision: "taken", notes: `ENTRY stream=${pend.stream} fill at candle open; stopDist=${round(risk, 2)} costR=${round(costR)}` });
        const res = stepTrade(tr, c, i);
        if (res.closed) closeFTrade(tr, res, i);
      }
    }

    // 3) New decisions: touches on this candle (touch must close after
    // the portfolio's own forward start).
    if (candleClose > state.startTs) {
      const decide = (pName, cnd, touch) => {
        if (candleClose <= portfolioStart(state, pName)) return;
        const key = `${pName}:${cnd.id}`;
        if (state.seen[key]) return;
        const pf = state.portfolios[pName];
        const cfg = ALL_PORTFOLIOS[pName];
        const { x, stop, atrTouch } = candidateFeatures(candles, ctx4, fctx, cnd.f, touch);
        const logBase = baseRow(pName, candles, cnd.f, touch, { stop_loss: round(stop, 2) });
        summary.newSignals++;
        if (!x) {
          state.seen[key] = "skipped:features-dropped"; noteSkip("features-dropped");
          rows.push({ ...logBase, decision: "skipped", skip_reason: "features-dropped" });
          return;
        }
        let p = null;
        if (cfg.metaFilter) {
          p = predictPaperProb(modelObj, x);
          logBase.meta_prob = round(p);
          logBase.tau_threshold = tau;
          if (p === null || p < tau) {
            state.seen[key] = "skipped:meta<tau"; noteSkip("meta<tau");
            rows.push({ ...logBase, decision: "skipped", skip_reason: `meta_prob ${p === null ? "null" : round(p)} < tau ${tau}` });
            return;
          }
        } else {
          logBase.notes = "unfiltered (v6 q25-10 + partialBE descriptive config)";
        }
        if (pf.openTrade || pf.pendingEntry) {
          state.seen[key] = "skipped:busy"; noteSkip("busy");
          rows.push({ ...logBase, decision: "skipped", skip_reason: "busy (one open trade at a time)" });
          return;
        }
        state.seen[key] = "taken";
        pf.pendingEntry = {
          candId: cnd.id, tradeId: logBase.trade_id, side: cnd.f.side,
          entryIdx: touch + 1, stop, atrTouch, targetR: cfg.targetR,
          metaProb: p === null ? null : round(p), logBase,
        };
      };
      for (const cnd of byEdgeTouch.get(i) || []) { decide("CHAMPION-1R", cnd, i); decide("PURE-2R", cnd, i); }
      for (const cnd of byQ25Touch.get(i) || []) decide("PARTIAL-12", cnd, i);

      // HTF decisions (v8 live candidates, edge touch).
      const decideHtf = (pName, lc, touch) => {
        if (candleClose <= portfolioStart(state, pName)) return;
        const key = `${pName}:${lc.key}`;
        if (state.seen[key]) return;
        const pf = state.portfolios[pName];
        const cfg = ALL_PORTFOLIOS[pName];
        const logBase = baseRow(pName, candles, lc.f, touch, { stop_loss: lc.stop !== null ? round(lc.stop, 2) : "" });
        summary.newSignals++;
        if (!lc.x || !lc.feat) {
          state.seen[key] = "skipped:features-dropped"; noteSkip("features-dropped");
          rows.push({ ...logBase, decision: "skipped", skip_reason: "features-dropped" });
          return;
        }
        const tauV2 = modelV2Obj.models[cfg.metaLabel].tau;
        const p = predictPaperProbV2(modelV2Obj, cfg.metaLabel, lc.x);
        logBase.meta_prob = p === null ? "" : round(p);
        logBase.tau_threshold = tauV2;
        const htfNote = `htfStack: htfAligned=${lc.feat.htfAligned} htfBosAligned=${lc.feat.htfBosAligned} atrPctile=${round(lc.feat.atrPctile, 3)}; metaMoney(${cfg.metaLabel}) p=${p === null ? "null" : round(p)} tau=${tauV2}`;
        if (!htfStackPass(lc.feat)) {
          state.seen[key] = "skipped:htf-stack"; noteSkip("htf-stack");
          rows.push({ ...logBase, decision: "skipped", skip_reason: `htf-stack (need htfAligned=1, htfBosAligned=1, atrPctile>=0.5)`, notes: htfNote });
          return;
        }
        if (p === null || p < tauV2) {
          state.seen[key] = "skipped:metaMoney<tau"; noteSkip("metaMoney<tau");
          rows.push({ ...logBase, decision: "skipped", skip_reason: `metaMoney_prob ${p === null ? "null" : round(p)} < tau ${tauV2}`, notes: htfNote });
          return;
        }
        if (pf.openTrade || pf.pendingEntry) {
          state.seen[key] = "skipped:busy"; noteSkip("busy");
          rows.push({ ...logBase, decision: "skipped", skip_reason: "busy (one open trade at a time)", notes: htfNote });
          return;
        }
        state.seen[key] = "taken";
        logBase.notes = htfNote;
        pf.pendingEntry = {
          candId: lc.key, tradeId: logBase.trade_id, side: lc.side,
          entryIdx: touch + 1, stop: lc.stop, atrTouch: lc.atrTouch, targetR: cfg.targetR,
          metaProb: round(p), logBase,
        };
      };
      for (const lc of liveByTouch.get(i) || []) for (const pName of htfNames) decideHtf(pName, lc, i);

      // STACK-F decisions (v10 R6 mechanics in forward form: dedupe
      // evaluated at decision time against pending/open/recent
      // entries; S1 processed first; a pending S5 entry inside the
      // dedupe window is cancelled in favour of S1, filled trades
      // are never retro-cancelled).
      if (fActive && candleClose > portfolioStart(state, STACK_F_NAME)) {
        const newEntryIdx = i + 1;
        fPf.recentEntries = fPf.recentEntries.filter((e) => newEntryIdx - e.entryIdx <= DEDUPE_CANDLES);
        const tauS1 = modelV2Obj.models.mP.tau;
        const crossStreamHits = (side, stream) => {
          const hits = [];
          for (const e of fPf.recentEntries) {
            if (e.side === side && e.stream !== stream && Math.abs(newEntryIdx - e.entryIdx) <= DEDUPE_CANDLES) hits.push({ ...e, filled: true });
          }
          for (const p of fPf.pendingEntries) {
            if (p.side === side && p.stream !== stream && Math.abs(newEntryIdx - p.entryIdx) <= DEDUPE_CANDLES) hits.push({ entryIdx: p.entryIdx, side: p.side, stream: p.stream, candId: p.candId, filled: false, pend: p });
          }
          return hits;
        };
        const decideF = (stream, lc, touch) => {
          const key = `${STACK_F_NAME}:${stream}:${lc.key}`;
          if (state.seen[key]) return;
          const cfg = STACK_F_STREAMS[stream];
          const logBase = baseRowF(stream, candles, lc.f, touch, { stop_loss: lc.stop !== null ? round(lc.stop, 2) : "" });
          summary.newSignals++;
          if (!lc.x || !lc.feat) {
            state.seen[key] = "skipped:features-dropped"; noteSkip("features-dropped");
            rows.push({ ...logBase, decision: "skipped", skip_reason: "features-dropped" });
            return;
          }
          let metaProb = null;
          if (stream === "S1") {
            const p = predictPaperProbV2(modelV2Obj, "mP", lc.x);
            logBase.meta_prob = p === null ? "" : round(p);
            logBase.tau_threshold = tauS1;
            const note = `S1 htfStack: htfAligned=${lc.feat.htfAligned} htfBosAligned=${lc.feat.htfBosAligned} atrPctile=${round(lc.feat.atrPctile, 3)}; metaMoney(mP) p=${p === null ? "null" : round(p)} tau=${tauS1}`;
            if (!htfStackPass(lc.feat)) {
              state.seen[key] = "skipped:htf-stack"; noteSkip("htf-stack");
              rows.push({ ...logBase, decision: "skipped", skip_reason: "htf-stack (need htfAligned=1, htfBosAligned=1, atrPctile>=0.5)", notes: note });
              return;
            }
            if (p === null || p < tauS1) {
              state.seen[key] = "skipped:metaMoney<tau"; noteSkip("metaMoney<tau");
              rows.push({ ...logBase, decision: "skipped", skip_reason: `metaMoney_prob ${p === null ? "null" : round(p)} < tau ${tauS1}`, notes: note });
              return;
            }
            metaProb = round(p);
            logBase.notes = note;
          } else {
            const { pass, failed } = s5PassesFilters(stackFObj, lc, candles, touch);
            logBase.notes = `S5 greedy filters [${stackFObj.s5Greedy.filters.join(",") || "none"}]`;
            if (!pass) {
              state.seen[key] = "skipped:s5-filter"; noteSkip("s5-filter");
              rows.push({ ...logBase, decision: "skipped", skip_reason: `s5-filter (failed: ${failed.join(",")})` });
              return;
            }
          }
          // Dedupe: same-direction cross-stream entry within 2 candles.
          const hits = crossStreamHits(lc.side, stream);
          if (hits.length) {
            if (stream === "S1") {
              const pendingHit = hits.find((h) => !h.filled);
              const filledHit = hits.find((h) => h.filled);
              if (pendingHit && !filledHit) {
                fPf.pendingEntries = fPf.pendingEntries.filter((p) => p !== pendingHit.pend);
                state.seen[`${STACK_F_NAME}:S5:${pendingHit.candId}`] = "skipped:dedupe-s1";
                noteSkip("dedupe-s1");
                rows.push({ ...pendingHit.pend.logBase, decision: "skipped", skip_reason: "dedupe-s1 (same-direction entry within 2 candles attributed to S1)", notes: `pending S5 entry cancelled in favour of S1 signal at ${isoUtc(candles[touch].openTime)}` });
              } else {
                state.seen[key] = "skipped:dedupe"; noteSkip("dedupe");
                rows.push({ ...logBase, decision: "skipped", skip_reason: "dedupe (filled cross-stream entry within 2 candles; filled trades are never retro-cancelled)" });
                return;
              }
            } else {
              state.seen[key] = "skipped:dedupe-s1"; noteSkip("dedupe-s1");
              rows.push({ ...logBase, decision: "skipped", skip_reason: "dedupe-s1 (same-direction entry within 2 candles attributed to S1)" });
              return;
            }
          }
          // Concurrency (b): max 2 open (open + pending), per-stream busy.
          const streamBusy = fPf.openTrades.some((t) => t.stream === stream) || fPf.pendingEntries.some((p) => p.stream === stream);
          if (streamBusy) {
            state.seen[key] = "skipped:stream-busy"; noteSkip("stream-busy");
            rows.push({ ...logBase, decision: "skipped", skip_reason: `stream-busy (${stream} already has an open/pending trade)` });
            return;
          }
          if (fPf.openTrades.length + fPf.pendingEntries.length >= STACK_F_MAX_CONCURRENT) {
            state.seen[key] = "skipped:concurrency-cap"; noteSkip("concurrency-cap");
            rows.push({ ...logBase, decision: "skipped", skip_reason: `concurrency-cap (max ${STACK_F_MAX_CONCURRENT} concurrent)` });
            return;
          }
          state.seen[key] = "taken";
          fPf.pendingEntries.push({
            candId: lc.key, tradeId: logBase.trade_id, stream, side: lc.side,
            entryIdx: newEntryIdx, stop: lc.stop, atrTouch: lc.atrTouch, targetR: cfg.targetR,
            metaProb, logBase,
          });
        };
        for (const lc of liveByTouch.get(i) || []) { decideF("S1", lc, i); decideF("S5", lc, i); }
      }

      // 4) No-touch expiries for candidates formed after the
      // portfolio's forward start.
      const expire = (pName, cnd, maxAge) => {
        const key = `${pName}:${cnd.id}`;
        if (state.seen[key]) return;
        if (candles[cnd.f.idx].openTime + HOUR <= portfolioStart(state, pName)) return; // formed pre-start: not a forward signal
        state.seen[key] = "skipped:no-touch-expiry"; noteSkip("no-touch-expiry");
        rows.push({ ...baseRow(pName, candles, cnd.f, cnd.f.idx), decision: "skipped", skip_reason: `no-touch-expiry (no ${ALL_PORTFOLIOS[pName].entry} touch within ${maxAge} candles)` });
      };
      for (const cnd of byEdgeExpiry.get(i) || []) { expire("CHAMPION-1R", cnd, PAPER_CONFIG.edgeMaxAge); expire("PURE-2R", cnd, PAPER_CONFIG.edgeMaxAge); }
      for (const cnd of byQ25Expiry.get(i) || []) expire("PARTIAL-12", cnd, PAPER_CONFIG.q25MaxAge);
      for (const lc of liveByExpiry.get(i) || []) {
        for (const pName of htfNames) {
          const key = `${pName}:${lc.key}`;
          if (state.seen[key]) continue;
          if (candles[lc.formIdx].openTime + HOUR <= portfolioStart(state, pName)) continue;
          state.seen[key] = "skipped:no-touch-expiry"; noteSkip("no-touch-expiry");
          rows.push({ ...baseRow(pName, candles, lc.f, lc.formIdx), decision: "skipped", skip_reason: `no-touch-expiry (no edge touch within ${PAPER_CONFIG.edgeMaxAge} candles)` });
        }
        if (fActive) {
          for (const stream of ["S1", "S5"]) {
            const key = `${STACK_F_NAME}:${stream}:${lc.key}`;
            if (state.seen[key]) continue;
            if (candles[lc.formIdx].openTime + HOUR <= portfolioStart(state, STACK_F_NAME)) continue;
            state.seen[key] = "skipped:no-touch-expiry"; noteSkip("no-touch-expiry");
            rows.push({ ...baseRowF(stream, candles, lc.f, lc.formIdx), decision: "skipped", skip_reason: `no-touch-expiry (no edge touch within ${PAPER_CONFIG.edgeMaxAge} candles)` });
          }
        }
      }
    }

    state.lastProcessedOpenTime = c.openTime;
  }
  return { state, rows, summary };
}

// ---------- stats ----------
export function portfolioStats(pf) {
  const trades = pf.closedTrades;
  const wins = trades.filter((t) => t.rNet > 0);
  const grossWin = wins.reduce((s, t) => s + t.rNet, 0);
  const grossLoss = trades.filter((t) => t.rNet <= 0).reduce((s, t) => s + t.rNet, 0);
  let peak = PAPER_CONFIG.startEquity, maxDD = 0, eq = PAPER_CONFIG.startEquity;
  for (const t of trades) { eq = t.equityAfter; peak = Math.max(peak, eq); maxDD = Math.max(maxDD, (peak - eq) / peak); }
  return {
    equity: round(pf.equity, 2),
    returnPct: round(((pf.equity / PAPER_CONFIG.startEquity) - 1) * 100, 2),
    trades: trades.length,
    wins: wins.length,
    winRate: trades.length ? round(wins.length / trades.length) : null,
    targetHitRate: trades.length ? round(trades.filter((t) => t.targetHit).length / trades.length) : null,
    profitFactor: grossLoss < 0 ? round(grossWin / Math.abs(grossLoss)) : (trades.length ? Infinity : null),
    expectancyR: trades.length ? round(trades.reduce((s, t) => s + t.rNet, 0) / trades.length) : null,
    maxDrawdownPct: round(maxDD * 100, 2),
    openTrade: pf.openTrade ? { tradeId: pf.openTrade.tradeId, side: pf.openTrade.side, entry: round(pf.openTrade.entry, 2), stop: round(pf.openTrade.stop, 2), targetR: pf.openTrade.targetR, partialTaken: pf.openTrade.partialTaken, entryTime: null } : null,
    pendingEntry: pf.pendingEntry ? { tradeId: pf.pendingEntry.tradeId, entryIdx: pf.pendingEntry.entryIdx } : null,
    // STACK-F (combined account): multiple concurrent trades.
    ...(pf.openTrades ? {
      openTrades: pf.openTrades.map((t) => ({ tradeId: t.tradeId, stream: t.stream, side: t.side, entry: round(t.entry, 2), stop: round(t.stop, 2), targetR: t.targetR, partialTaken: t.partialTaken, entryIdx: t.entryIdx })),
      pendingEntries: (pf.pendingEntries || []).map((p) => ({ tradeId: p.tradeId, stream: p.stream, entryIdx: p.entryIdx })),
      perStream: Object.fromEntries(["S1", "S5"].map((stream) => {
        const sub = trades.filter((t) => t.stream === stream);
        const subWins = sub.filter((t) => t.rNet > 0);
        const gw = subWins.reduce((s, t) => s + t.rNet, 0);
        const gl = sub.filter((t) => t.rNet <= 0).reduce((s, t) => s + t.rNet, 0);
        return [stream, {
          trades: sub.length, wins: subWins.length,
          winRate: sub.length ? round(subWins.length / sub.length) : null,
          profitFactor: gl < 0 ? round(gw / Math.abs(gl)) : (sub.length ? Infinity : null),
          sumR: round(sub.reduce((s, t) => s + t.rNet, 0)),
        }];
      })),
    } : {}),
  };
}

export function statusReport(state, candles, modelV2Obj = null, stackFObj = null) {
  const portfolios = {};
  for (const [name, pf] of Object.entries(state.portfolios)) {
    const s = portfolioStats(pf);
    if (pf.openTrade) s.openTrade.entryTime = isoUtc(candles[pf.openTrade.entryIdx].openTime);
    if (s.openTrades) for (const ot of s.openTrades) ot.entryTime = isoUtc(candles[ot.entryIdx].openTime);
    const ref = BACKTEST_REFS[name] || null;
    s.startIso = isoUtc(portfolioStart(state, name));
    s.gate2 = {
      tradesNeeded: 30,
      tradesSoFar: s.trades,
      pfCriterion: ">1.2",
      pf: s.profitFactor,
      winRate: s.winRate,
      backtestRef: ref,
      // Gate 2 also needs 4-6 weeks, win within backtest CI, DD within
      // 1.5x and >=90% process compliance (LIVE-READINESS.md); this
      // flag covers only the countable trades+PF part.
      tradesAndPfPass: s.trades >= 30 && typeof s.profitFactor === "number" && s.profitFactor > 1.2,
    };
    if (name === STACK_F_NAME) {
      s.frequencyNote = "v10 GC expectation ~12 trades/year (spot 23.8/yr); the 30-trade Gate-2 minimum takes ~2.5 years on GC alone — F is a quality portfolio, not a frequency solution (150-200/yr infeasible at 1h with these families)";
      if (stackFObj) s.s5Filters = stackFObj.s5Greedy.filters;
    }
    if (name === H1_NAME) {
      s.frequencyNote = "v12 spot expectation ~5.7 trades/year (GC similar order); the 30-trade Gate-2 minimum takes ~5+ years — H is a quality portfolio, not a frequency solution";
      s.exitGeometry = "40% @+1R -> breakeven -> 60% runner to +3R, time stop 24 (v12 H1)";
    }
    portfolios[name] = s;
  }
  const out = {
    paperStart: state.startIso,
    modelVersion: state.modelVersion,
    lastProcessedCandle: state.lastProcessedOpenTime ? isoUtc(state.lastProcessedOpenTime) : null,
    lastCandleInSeries: candles.length ? isoUtc(candles[candles.length - 1].openTime) : null,
    portfolios,
    equityCurve: state.equityCurve,
  };
  if (state.htfAddedIso) out.htfAdded = state.htfAddedIso;
  if (state.stackFAddedIso) out.stackFAdded = state.stackFAddedIso;
  if (state.hAddedIso) out.hAdded = state.hAddedIso;
  if (stackFObj) {
    out.stackF = {
      version: stackFObj.version, trainedAt: stackFObj.trainedAt,
      s5Filters: stackFObj.s5Greedy.filters,
      s5ValStats: stackFObj.s5Greedy.valStats,
      mechanics: stackFObj.mechanics,
    };
  }
  if (modelV2Obj) {
    out.modelV2 = {
      version: modelV2Obj.version, trainedAt: modelV2Obj.trainedAt,
      labels: Object.fromEntries(Object.entries(modelV2Obj.models).map(([k, m]) => [k, { portfolio: m.portfolio, exit: m.exit, tau: m.tau, valAuc: m.valAuc, valSpotAuc: m.valSpotAuc, valGcAuc: m.valGcAuc, tauFallback: m.tauDetail.fallback }])),
    };
  }
  return out;
}

// ---------- IO: data fetch + merge ----------
const PATHS = {
  baseGc: join(root, "data", "GC-1h.json"),
  btc: join(root, "data", "BTC-USD-1h-3y.json"),
  eth: join(root, "data", "ETH-USD-1h-3y.json"),
  paperCache: join(root, "data", "paper-gc-1h.json"),
  spot1h: join(root, "data", "XAUUSD-1h-long.json"),
  model: join(root, "model", "paper-meta-model.json"),
  modelV2: join(root, "model", "paper-meta-model-v2.json"),
  stackF: join(root, "model", "paper-stack-f.json"),
  state: join(root, "model", "paper-state.json"),
  log: join(root, "paper-forward-log.csv"),
};

const loadJson = (p) => JSON.parse(readFileSync(p, "utf8"));

export function mergeCandles(base, extra) {
  const m = new Map();
  for (const c of base) m.set(c.openTime, c);
  for (const c of extra) m.set(c.openTime, c); // fresher fetch wins on overlap
  return [...m.values()].sort((a, b) => a.openTime - b.openTime);
}

export async function fetchRecentGc(nowMs, sinceMs) {
  const p1 = Math.floor(sinceMs / 1000), p2 = Math.floor(nowMs / 1000);
  const url = `https://query1.finance.yahoo.com/v8/finance/chart/GC=F?interval=1h&period1=${p1}&period2=${p2}&includePrePost=false`;
  const r = await fetch(url, { headers: { "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36", Accept: "application/json" } });
  if (!r.ok) throw new Error(`Yahoo GC=F HTTP ${r.status}`);
  const { candles } = parseYahooChart(await r.json());
  // Closed candles only.
  return candles.filter((c) => c.openTime + HOUR <= nowMs);
}

function loadSeries() {
  const base = loadJson(PATHS.baseGc).candles;
  let cache = [];
  if (existsSync(PATHS.paperCache)) cache = loadJson(PATHS.paperCache).candles || [];
  return { base, cache, merged: mergeCandles(base, cache) };
}

function saveCache(cacheCandles) {
  const out = {
    symbol: "GC=F", interval: "1h", label: "COMEX gold futures (XAUUSD proxy) — forward paper cache",
    source: "yahoo-finance", fetchedAt: isoUtc(Date.now()), synthetic: false,
    candleCount: cacheCandles.length,
    firstCandle: cacheCandles.length ? isoUtc(cacheCandles[0].openTime) : null,
    lastCandle: cacheCandles.length ? isoUtc(cacheCandles[cacheCandles.length - 1].openTime) : null,
    candles: cacheCandles,
  };
  writeFileSync(PATHS.paperCache, JSON.stringify(out));
}

function ensureModel(startTs, merged) {
  if (existsSync(PATHS.model)) return loadJson(PATHS.model);
  const modelObj = trainPaperModel({
    gcCandles: merged,
    btcCandles: loadJson(PATHS.btc).candles,
    ethCandles: loadJson(PATHS.eth).candles,
    startTs,
  });
  writeFileSync(PATHS.model, JSON.stringify(modelObj, null, 1));
  return modelObj;
}

function ensureModelV2(nowTs, merged) {
  if (existsSync(PATHS.modelV2)) return loadJson(PATHS.modelV2);
  const modelV2 = trainPaperModelV2({
    spotCandles: loadJson(PATHS.spot1h).candles,
    gcCandles: merged,
    nowTs,
  });
  writeFileSync(PATHS.modelV2, JSON.stringify(modelV2));
  return modelV2;
}

function ensureStackFModel(nowTs, merged) {
  if (existsSync(PATHS.stackF)) return loadJson(PATHS.stackF);
  const stackF = trainStackF({
    spotCandles: loadJson(PATHS.spot1h).candles,
    gcCandles: merged,
    nowTs,
  });
  writeFileSync(PATHS.stackF, JSON.stringify(stackF, null, 1));
  return stackF;
}

function appendRows(rows) {
  if (!existsSync(PATHS.log)) writeFileSync(PATHS.log, CSV_COLUMNS.join(",") + "\n");
  if (rows.length) appendFileSync(PATHS.log, rows.map(rowToCsv).join("\n") + "\n");
}

async function cmdRun() {
  const now = Date.now();
  const { base, cache } = loadSeries();
  let fetched = [], fetchError = null;
  const since = (cache.length ? cache[cache.length - 1].openTime : base[base.length - 1].openTime) - 2 * 86400000;
  try {
    fetched = await fetchRecentGc(now, since);
  } catch (e) { fetchError = e.message; }
  const newCache = mergeCandles(cache, fetched);
  const newCandles = newCache.length - cache.length;
  saveCache(newCache);
  const merged = mergeCandles(base, newCache);

  let state;
  if (existsSync(PATHS.state)) state = loadJson(PATHS.state);
  else state = createState(now, 1);
  const modelObj = ensureModel(state.startTs, merged);
  state.modelVersion = modelObj.version;
  const htfAddedNow = ensureHtfPortfolios(state, now);
  const modelV2Obj = ensureModelV2(state.htfAddedTs ?? now, merged);
  state.modelV2Version = modelV2Obj.version;
  const stackFAddedNow = ensureStackF(state, now);
  const stackFObj = ensureStackFModel(state.stackFAddedTs ?? now, merged);
  state.stackFVersion = stackFObj.version;
  const hAddedNow = ensureHtfH1(state, now);

  const { rows, summary } = processNewCandles(state, merged, modelObj, modelV2Obj, stackFObj);
  appendRows(rows);
  writeFileSync(PATHS.state, JSON.stringify(state, null, 1));

  const out = {
    ranAt: isoUtc(now),
    paperStart: state.startIso,
    htfAddedNow,
    htfStart: state.htfAddedIso || null,
    modelV2: Object.fromEntries(Object.entries(modelV2Obj.models).map(([k, m]) => [k, { tau: m.tau, valAuc: m.valAuc }])),
    stackFAddedNow,
    stackFStart: state.stackFAddedIso || null,
    stackFS5Filters: stackFObj.s5Greedy.filters,
    hAddedNow,
    hStart: state.hAddedIso || null,
    fetch: { newCandles, totalCandles: merged.length, lastCandle: isoUtc(merged[merged.length - 1].openTime), error: fetchError },
    processedCandles: summary.processedCandles,
    newSignals: summary.newSignals,
    entries: summary.entries,
    exits: summary.exits,
    skips: summary.skips,
    logRowsAppended: rows.length,
    equity: Object.fromEntries(Object.entries(state.portfolios).map(([k, pf]) => [k, round(pf.equity, 2)])),
    openTrades: Object.fromEntries(Object.entries(state.portfolios).map(([k, pf]) => [k, pf.openTrades ? pf.openTrades.map((t) => t.tradeId) : (pf.openTrade ? pf.openTrade.tradeId : null)])),
    pendingEntries: Object.fromEntries(Object.entries(state.portfolios).map(([k, pf]) => [k, pf.pendingEntries ? pf.pendingEntries.map((p) => p.tradeId) : (pf.pendingEntry ? pf.pendingEntry.tradeId : null)])),
  };
  console.log(JSON.stringify(out, null, 1));
}

function cmdStatus() {
  if (!existsSync(PATHS.state)) { console.log(JSON.stringify({ error: "paper trading not started; run: node engine/paper-forward.mjs run" })); return; }
  const state = loadJson(PATHS.state);
  const { merged } = loadSeries();
  const modelV2Obj = existsSync(PATHS.modelV2) ? loadJson(PATHS.modelV2) : null;
  const stackFObj = existsSync(PATHS.stackF) ? loadJson(PATHS.stackF) : null;
  console.log(JSON.stringify(statusReport(state, merged, modelV2Obj, stackFObj), null, 1));
}

function cmdTrainV2(force) {
  const now = Date.now();
  const { merged } = loadSeries();
  let startTs = now;
  if (existsSync(PATHS.state)) { const st = loadJson(PATHS.state); startTs = st.htfAddedTs ?? now; }
  if (existsSync(PATHS.modelV2) && !force) {
    const prev = loadJson(PATHS.modelV2);
    console.log(JSON.stringify({ error: `model v2 already frozen at ${prev.trainedAt}; retrain only at monthly review with --force (archives previous version)` }));
    return;
  }
  if (existsSync(PATHS.modelV2)) copyFileSync(PATHS.modelV2, join(root, "model", "paper-meta-model-v2-prev.json"));
  const modelV2 = trainPaperModelV2({ spotCandles: loadJson(PATHS.spot1h).candles, gcCandles: merged, nowTs: startTs });
  writeFileSync(PATHS.modelV2, JSON.stringify(modelV2));
  console.log(JSON.stringify({ trained: true, version: 2, labels: Object.fromEntries(Object.entries(modelV2.models).map(([k, m]) => [k, { tau: m.tau, valAuc: m.valAuc, valSpotAuc: m.valSpotAuc, tauFallback: m.tauDetail.fallback, fit: m.fitCount, val: m.valCount }])), trainCandidates: modelV2.meta.trainCandidates }, null, 1));
}

function cmdTrainStackF(force) {
  const now = Date.now();
  const { merged } = loadSeries();
  let startTs = now;
  if (existsSync(PATHS.state)) { const st = loadJson(PATHS.state); startTs = st.stackFAddedTs ?? now; }
  if (existsSync(PATHS.stackF) && !force) {
    const prev = loadJson(PATHS.stackF);
    console.log(JSON.stringify({ error: `stack-F config already frozen at ${prev.trainedAt}; retrain only at monthly review with --force (archives previous version)` }));
    return;
  }
  if (existsSync(PATHS.stackF)) copyFileSync(PATHS.stackF, join(root, "model", "paper-stack-f-prev.json"));
  const stackF = trainStackF({ spotCandles: loadJson(PATHS.spot1h).candles, gcCandles: merged, nowTs: startTs });
  writeFileSync(PATHS.stackF, JSON.stringify(stackF, null, 1));
  console.log(JSON.stringify({ trained: true, version: 1, s5Filters: stackF.s5Greedy.filters, valStats: stackF.s5Greedy.valStats, gcValStats: stackF.s5Greedy.gcValStats }, null, 1));
}

function cmdTrain(force) {
  const now = Date.now();
  const { merged } = loadSeries();
  let startTs = now, version = 1;
  if (existsSync(PATHS.state)) startTs = loadJson(PATHS.state).startTs;
  if (existsSync(PATHS.model)) {
    const prev = loadJson(PATHS.model);
    if (!force) { console.log(JSON.stringify({ error: `model v${prev.version} already frozen at ${prev.trainedAt}; retrain only at monthly review with --force (archives previous version)` })); return; }
    copyFileSync(PATHS.model, join(root, "model", `paper-meta-model-v${prev.version}.json`));
    version = prev.version + 1;
  }
  const modelObj = trainPaperModel({
    gcCandles: merged,
    btcCandles: loadJson(PATHS.btc).candles,
    ethCandles: loadJson(PATHS.eth).candles,
    startTs,
  });
  modelObj.version = version;
  writeFileSync(PATHS.model, JSON.stringify(modelObj, null, 1));
  console.log(JSON.stringify({ trained: true, version, tauFvg: modelObj.tauFvg, oofAuc: modelObj.meta.oofAuc, lastFoldAuc: modelObj.meta.lastFoldAuc, lastFoldFvgAuc: modelObj.meta.lastFoldFvgAuc, trainEvents: modelObj.meta.trainEvents }, null, 1));
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const cmd = process.argv[2] || "run";
  if (cmd === "run") cmdRun().catch((e) => { console.error(e); process.exit(1); });
  else if (cmd === "status") cmdStatus();
  else if (cmd === "train") cmdTrain(process.argv.includes("--force"));
  else if (cmd === "train-v2") cmdTrainV2(process.argv.includes("--force"));
  else if (cmd === "train-stack-f") cmdTrainStackF(process.argv.includes("--force"));
  else { console.error(`unknown command: ${cmd} (use run|status|train|train-v2|train-stack-f)`); process.exit(1); }
}
