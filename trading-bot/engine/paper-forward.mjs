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
  "CHAMPION-1R": { entry: "edge", targetR: 1, metaFilter: true, partial: false },
  "PARTIAL-12": { entry: "q25", targetR: 2, metaFilter: false, partial: true },
  "PURE-2R": { entry: "edge", targetR: 2, metaFilter: true, partial: false },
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
    version: 1,
    startTs,
    startIso: isoUtc(startTs),
    modelVersion,
    lastProcessedOpenTime: null,
    seen: {}, // `${portfolio}:${candidateId}` -> decision string
    portfolios,
    equityCurve: [{ ts: startTs, iso: isoUtc(startTs), ...Object.fromEntries(Object.keys(PORTFOLIOS).map((n) => [n, PAPER_CONFIG.startEquity])) }],
  };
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

  // PARTIAL-12: 50% at +1R, stop -> breakeven, runner to +2R.
  if (!trade.partialTaken) {
    if (hitStop) return { closed: true, rGross: -1, exitPrice: stop, reason: "stop", targetHit: false };
    const hitOne = side === 1 ? candle.high >= oneR : candle.low <= oneR;
    if (hitOne) {
      trade.partialTaken = true;
      trade.partialR = 0.5;
      trade.partialIdx = idx;
      const hitTwo = side === 1 ? candle.high >= twoR : candle.low <= twoR;
      if (hitTwo) return { closed: true, rGross: 1.5, exitPrice: twoR, reason: "target", targetHit: true, partialFilled: true };
      if (timeOut) return { closed: true, rGross: 0.5 + 0.5 * ((side * (candle.close - entry)) / risk), exitPrice: candle.close, reason: "time", targetHit: false, partialFilled: true };
      return { closed: false, partialFilled: true };
    }
    if (timeOut) return { closed: true, rGross: (side * (candle.close - entry)) / risk, exitPrice: candle.close, reason: "time", targetHit: false };
    return { closed: false };
  }
  const hitBe = side === 1 ? candle.low <= entry : candle.high >= entry;
  if (hitBe) return { closed: true, rGross: 0.5, exitPrice: entry, reason: "be-stop", targetHit: false };
  const hitTwo = side === 1 ? candle.high >= twoR : candle.low <= twoR;
  if (hitTwo) return { closed: true, rGross: 1.5, exitPrice: twoR, reason: "target", targetHit: true };
  if (timeOut) return { closed: true, rGross: 0.5 + 0.5 * ((side * (candle.close - entry)) / risk), exitPrice: candle.close, reason: "time", targetHit: false };
  return { closed: false };
}

// ---------- CSV rows ----------
function baseRow(portfolio, candles, f, touch, extra = {}) {
  const cfg = PORTFOLIOS[portfolio];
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

export function rowToCsv(row) {
  return CSV_COLUMNS.map((c) => {
    const v = row[c] === null || row[c] === undefined ? "" : String(row[c]);
    return /[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v;
  }).join(",");
}

// ---------- core processing ----------
export function processNewCandles(state, candles, modelObj) {
  const rows = [];
  const summary = { processedCandles: 0, newSignals: 0, entries: 0, exits: 0, skips: {} };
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
      ...Object.fromEntries(Object.keys(PORTFOLIOS).map((k) => [k, round(state.portfolios[k].equity, 2)])),
    });
    rows.push({
      ...tr.logBase,
      decision: "taken",
      exit_time_utc: isoUtc(candles[idx].openTime),
      exit_price: round(res.exitPrice, 2),
      exit_reason: res.reason,
      result_R: round(rNet),
      result_usd: round(resultUsd, 2),
      notes: `EXIT rGross=${round(res.rGross)} costR=${round(tr.costR)} (spread $${PAPER_CONFIG.spreadUsd}/stopDist)${tr.partialTaken ? " partial 50%@1R taken" : ""}`,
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
        targetR: pend.targetR, partial: PORTFOLIOS[pName].partial,
        partialTaken: false, partialR: 0, partialIdx: null,
        entryIdx: i, timeStopEndIdx: i + PAPER_CONFIG.timeStop,
        metaProb: pend.metaProb, logBase,
      };
      summary.entries++;
      rows.push({ ...logBase, decision: "taken", notes: `ENTRY fill at candle open; stopDist=${round(risk, 2)} costR=${round(costR)}` });
      const res = stepTrade(pf.openTrade, c, i);
      if (res.closed) closeTrade(pName, pf, res, i);
    }

    // 3) New decisions: touches on this candle (touch must close after start).
    if (candleClose > state.startTs) {
      const decide = (pName, cnd, touch) => {
        const key = `${pName}:${cnd.id}`;
        if (state.seen[key]) return;
        const pf = state.portfolios[pName];
        const cfg = PORTFOLIOS[pName];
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

      // 4) No-touch expiries for candidates formed after paper start.
      const expire = (pName, cnd, maxAge) => {
        const key = `${pName}:${cnd.id}`;
        if (state.seen[key]) return;
        if (candles[cnd.f.idx].openTime + HOUR <= state.startTs) return; // formed pre-start: not a forward signal
        state.seen[key] = "skipped:no-touch-expiry"; noteSkip("no-touch-expiry");
        rows.push({ ...baseRow(pName, candles, cnd.f, cnd.f.idx), decision: "skipped", skip_reason: `no-touch-expiry (no ${PORTFOLIOS[pName].entry} touch within ${maxAge} candles)` });
      };
      for (const cnd of byEdgeExpiry.get(i) || []) { expire("CHAMPION-1R", cnd, PAPER_CONFIG.edgeMaxAge); expire("PURE-2R", cnd, PAPER_CONFIG.edgeMaxAge); }
      for (const cnd of byQ25Expiry.get(i) || []) expire("PARTIAL-12", cnd, PAPER_CONFIG.q25MaxAge);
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
  };
}

export function statusReport(state, candles) {
  const portfolios = {};
  for (const [name, pf] of Object.entries(state.portfolios)) {
    const s = portfolioStats(pf);
    if (pf.openTrade) s.openTrade.entryTime = isoUtc(candles[pf.openTrade.entryIdx].openTime);
    portfolios[name] = s;
  }
  return {
    paperStart: state.startIso,
    modelVersion: state.modelVersion,
    lastProcessedCandle: state.lastProcessedOpenTime ? isoUtc(state.lastProcessedOpenTime) : null,
    lastCandleInSeries: candles.length ? isoUtc(candles[candles.length - 1].openTime) : null,
    portfolios,
    equityCurve: state.equityCurve,
  };
}

// ---------- IO: data fetch + merge ----------
const PATHS = {
  baseGc: join(root, "data", "GC-1h.json"),
  btc: join(root, "data", "BTC-USD-1h-3y.json"),
  eth: join(root, "data", "ETH-USD-1h-3y.json"),
  paperCache: join(root, "data", "paper-gc-1h.json"),
  model: join(root, "model", "paper-meta-model.json"),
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

  const { rows, summary } = processNewCandles(state, merged, modelObj);
  appendRows(rows);
  writeFileSync(PATHS.state, JSON.stringify(state, null, 1));

  const out = {
    ranAt: isoUtc(now),
    paperStart: state.startIso,
    fetch: { newCandles, totalCandles: merged.length, lastCandle: isoUtc(merged[merged.length - 1].openTime), error: fetchError },
    processedCandles: summary.processedCandles,
    newSignals: summary.newSignals,
    entries: summary.entries,
    exits: summary.exits,
    skips: summary.skips,
    logRowsAppended: rows.length,
    equity: Object.fromEntries(Object.entries(state.portfolios).map(([k, pf]) => [k, round(pf.equity, 2)])),
    openTrades: Object.fromEntries(Object.entries(state.portfolios).map(([k, pf]) => [k, pf.openTrade ? pf.openTrade.tradeId : null])),
    pendingEntries: Object.fromEntries(Object.entries(state.portfolios).map(([k, pf]) => [k, pf.pendingEntry ? pf.pendingEntry.tradeId : null])),
  };
  console.log(JSON.stringify(out, null, 1));
}

function cmdStatus() {
  if (!existsSync(PATHS.state)) { console.log(JSON.stringify({ error: "paper trading not started; run: node engine/paper-forward.mjs run" })); return; }
  const state = loadJson(PATHS.state);
  const { merged } = loadSeries();
  console.log(JSON.stringify(statusReport(state, merged), null, 1));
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
  else { console.error(`unknown command: ${cmd} (use run|status|train)`); process.exit(1); }
}
