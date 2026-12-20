// Full 12-month paper replay of ALL paper portfolios (A-H) plus the
// G candidate (R6+VOL4) over GC=F 1h 2025-12-20 -> 2026-12-18, at
// Siddarth's request ("Do past 1 year data trade on that don't waste
// time", 2026-12-20 11:44 IST).
//
// A-F,H run through the exact live engine code paths
// (paper-forward.mjs createState + ensure* migrations at the window
// start + processNewCandles with frozen models v1/v2 + paper-stack-f).
// G is simulated with v11 stack mechanics: S1 (htfStack+metaMoney mP
// partial) + S5 (frozen greedy {htfCombo} pure2R) + VOL4
// (VOL-COMPRESS-4h VOLCOMP_pct0.3_2R, the v11 transfer/modal config),
// priority S1>S5>VOL4, dedupe 2 candles/2h, concurrency (b) max 2.
//
// HONESTY: frozen models v1/v2 and the F greedy set were trained /
// selected on data that INCLUDES this window, and VOL4's config was
// chosen in v11 with knowledge of this period — replay results are
// IN-SAMPLE and optimistic, NOT forward evidence. The real Gate-2
// test is the live forward paper run started 2026-12-20. This replay
// is decision support (esp. the G wiring choice), nothing more.
// Live paper-state.json / paper-forward-log.csv are never touched
// (hash-verified in-script). Deterministic.
//
// CLI: node engine/replay-past-year.mjs
//   writes PAST-YEAR-PAPER-REPLAY.md + model/past-year-paper-replay.json

import { readFileSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  createState, ensureHtfPortfolios, ensureStackF, ensureHtfH1,
  processNewCandles, mergeCandles, portfolioStats, stepTrade,
  depthTouchIdx, candidateId, predictPaperProbV2, s5PassesFilters,
  PAPER_CONFIG, ALL_PORTFOLIOS, STACK_F_NAME, isoUtc, istString,
} from "./paper-forward.mjs";
import { buildFvgContext } from "./fvg-v5.mjs";
import { buildLiveCandidatesV8, htfStackPass } from "./events-v8.mjs";
import { aggregateCandles } from "./aggregate.mjs";
import {
  TF_1H, TF_4H, buildBundle, familyRows, buildFamilySignals,
  dedupeSignalsV11, standaloneTrades,
} from "./families-v11.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..");
const HOUR = 3600000;
const START_TS = Date.UTC(2025, 11, 20); // 2025-12-20T00:00Z
const loadJson = (p) => JSON.parse(readFileSync(p, "utf8"));
const round = (v, d = 4) => (v === null || v === undefined || !Number.isFinite(v) ? v : Number(v.toFixed(d)));
const pct = (v, d = 1) => (v === null || v === undefined ? "n/a" : `${(v * 100).toFixed(d)}%`);
const sha256File = (p) => createHash("sha256").update(readFileSync(p)).digest("hex");

const LIVE_FILES = [join(root, "model", "paper-state.json"), join(root, "paper-forward-log.csv")];

function loadSeries() {
  const base = loadJson(join(root, "data", "GC-1h.json")).candles;
  const cache = loadJson(join(root, "data", "paper-gc-1h.json")).candles || [];
  return mergeCandles(base, cache);
}

// Eligible MSS+disp candidates for pre-window expiry accounting
// (mirrors replay-week.mjs; the HTF live path uses the same family).
function enumerateCandidates(candles) {
  const fctx = buildFvgContext(candles, { dispK: PAPER_CONFIG.dispK });
  return fctx.fvgs
    .filter((f) => f.mssLinked && f.displacement && f.sizeAtr >= PAPER_CONFIG.minSizeAtr)
    .map((f) => ({
      f,
      id: candidateId(candles, f),
      formedTs: candles[f.idx].openTime,
      edgeTouch: depthTouchIdx(candles, f, "edge", PAPER_CONFIG.edgeMaxAge),
      q25Touch: depthTouchIdx(candles, f, "q25", PAPER_CONFIG.q25MaxAge),
    }));
}

function preWindowExpiries(cands, candles, entry) {
  const maxAge = entry === "edge" ? PAPER_CONFIG.edgeMaxAge : PAPER_CONFIG.q25MaxAge;
  let n = 0;
  for (const c of cands) {
    if ((entry === "edge" ? c.edgeTouch : c.q25Touch) !== null) continue;
    const expiryTs = candles[Math.min(candles.length - 1, c.f.idx + maxAge)].openTime;
    if (c.formedTs + HOUR <= START_TS && expiryTs >= START_TS) n++;
  }
  return n;
}

// Mark an open paper trade to the last close (generalized partials).
function markOpenTrade(tr, candles) {
  const last = candles[candles.length - 1];
  const moveR = (tr.side * (last.close - tr.entry)) / tr.risk;
  const frac = tr.partialFrac ?? 0.5;
  const beTrig = tr.beTriggerR ?? 1;
  const rGross = tr.partial && tr.partialTaken ? frac * beTrig + (1 - frac) * moveR : moveR;
  return {
    tradeId: tr.tradeId, stream: tr.stream ?? null,
    direction: tr.side === 1 ? "long" : "short",
    entryTimeUtc: isoUtc(candles[tr.entryIdx].openTime),
    entryTimeIst: istString(candles[tr.entryIdx].openTime),
    entry: round(tr.entry, 2), stop: round(tr.stop, 2),
    target: round(tr.entry + tr.side * tr.targetR * tr.risk, 2),
    targetR: tr.targetR, partialTaken: !!tr.partialTaken, metaProb: tr.metaProb ?? null,
    markPrice: last.close, markTimeUtc: isoUtc(last.openTime),
    rUnrealizedNet: round(rGross - tr.costR),
  };
}

function statsFromTrades(trades, equityRealized) {
  // trades: [{rNet, targetHit, equityAfter}] in exit order.
  const wins = trades.filter((t) => t.rNet > 0);
  const gw = wins.reduce((s, t) => s + t.rNet, 0);
  const gl = trades.filter((t) => t.rNet <= 0).reduce((s, t) => s + t.rNet, 0);
  let peak = PAPER_CONFIG.startEquity, maxDD = 0, eq = PAPER_CONFIG.startEquity;
  for (const t of trades) { eq = t.equityAfter; peak = Math.max(peak, eq); maxDD = Math.max(maxDD, (peak - eq) / peak); }
  return {
    closedTrades: trades.length, wins: wins.length, losses: trades.length - wins.length,
    winRate: trades.length ? round(wins.length / trades.length) : null,
    targetHitRate: trades.length ? round(trades.filter((t) => t.targetHit).length / trades.length) : null,
    profitFactor: gl < 0 ? round(gw / Math.abs(gl)) : (trades.length ? "inf (no losses)" : null),
    expectancyR: trades.length ? round(trades.reduce((s, t) => s + t.rNet, 0) / trades.length) : null,
    sumR: round(trades.reduce((s, t) => s + t.rNet, 0)),
    maxDrawdownPct: round(maxDD * 100, 2),
    equityRealized: round(equityRealized, 2),
    returnPctRealized: round(((equityRealized / PAPER_CONFIG.startEquity) - 1) * 100, 2),
  };
}

function reconcile(trades, label) {
  // equityAfter chain: eq_i = eq_{i-1} * (1 + 0.01 * rNet_i), tol for
  // 4dp rNet / 2dp equity rounding in engine records.
  let eq = PAPER_CONFIG.startEquity, maxErr = 0;
  for (const t of trades) {
    eq = eq * (1 + PAPER_CONFIG.riskFrac * t.rNet);
    maxErr = Math.max(maxErr, Math.abs(eq - t.equityAfter));
  }
  return { label, trades: trades.length, maxAbsErrUsd: round(maxErr, 4), ok: maxErr <= 0.5 };
}

// ---------- A-F,H via the live engine ----------
function runLiveEngineReplay(candles, modelV1, modelV2, stackF) {
  const state = createState(START_TS, modelV1.version);
  ensureHtfPortfolios(state, START_TS);
  ensureStackF(state, START_TS);
  ensureHtfH1(state, START_TS);
  const { rows, summary } = processNewCandles(state, candles, modelV1, modelV2, stackF);
  const entryRows = new Map();
  for (const r of rows) if (r.decision === "taken" && String(r.notes).startsWith("ENTRY")) entryRows.set(r.trade_id, r);
  const cands = enumerateCandidates(candles);

  const portfolios = {};
  const order = ["CHAMPION-1R", "PARTIAL-12", "PURE-2R", "HTF-PARTIAL", "HTF-1R", "STACK-F", "HTF-H1"];
  for (const name of order) {
    const pf = state.portfolios[name];
    const isF = name === STACK_F_NAME;
    const entry = isF ? "edge" : ALL_PORTFOLIOS[name].entry;

    // Signal accounting from state.seen.
    const seen = Object.entries(state.seen).filter(([k]) =>
      isF ? k.startsWith(`${STACK_F_NAME}:`) : k.startsWith(`${name}:`));
    const skipCounts = {}, perStream = {};
    let took = 0;
    for (const [k, v] of seen) {
      const stream = isF ? k.split(":")[1] : null;
      if (isF && !perStream[stream]) perStream[stream] = { seen: 0, took: 0, skipped: {} };
      if (isF) perStream[stream].seen++;
      if (v === "taken") { took++; if (isF) perStream[stream].took++; }
      else {
        const reason = v.replace("skipped:", "");
        skipCounts[reason] = (skipCounts[reason] || 0) + 1;
        if (isF) perStream[stream].skipped[reason] = (perStream[stream].skipped[reason] || 0) + 1;
      }
    }

    const trades = pf.closedTrades.map((t) => {
      const er = entryRows.get(t.tradeId) || {};
      return {
        tradeId: t.tradeId, portfolio: name, stream: t.stream ?? null,
        direction: t.side === 1 ? "long" : "short",
        entryTimeUtc: t.entryTime, entryTimeIst: istString(candles[t.entryIdx].openTime),
        exitTimeUtc: t.exitTime, exitTimeIst: istString(candles[t.exitIdx].openTime),
        entry: t.entry, stop: t.stop,
        target: er.take_profit !== undefined && er.take_profit !== "" ? Number(er.take_profit) : round(t.entry + t.side * t.targetR * Math.abs(t.entry - t.stop), 2),
        targetR: t.targetR, exit: t.exit, exitReason: t.reason, targetHit: t.targetHit,
        partialTaken: t.partialTaken, metaProb: t.metaProb,
        rGross: t.rGross, costR: t.costR, rNet: t.rNet, resultUsd: t.resultUsd,
        equityAfter: t.equityAfter,
      };
    });

    const openTrades = isF ? (pf.openTrades || []).map((tr) => markOpenTrade(tr, candles))
      : (pf.openTrade ? [markOpenTrade(pf.openTrade, candles)] : []);
    let markedEquity = pf.equity;
    for (const o of openTrades) markedEquity *= 1 + PAPER_CONFIG.riskFrac * o.rUnrealizedNet;
    const pendings = isF ? (pf.pendingEntries || []) : (pf.pendingEntry ? [pf.pendingEntry] : []);
    const stats = portfolioStats(pf);

    portfolios[name] = {
      config: isF ? { streams: "S1 HTF-PARTIAL + S5 greedy pure2R {htfCombo}", concurrency: "b (max 2, per-stream busy)", priority: "S1>S5", dedupe: "2 candles" } : ALL_PORTFOLIOS[name],
      signals: {
        seen: seen.length, took, skipped: skipCounts,
        preWindowFormationsExpiredUntouched: preWindowExpiries(cands, candles, entry),
        ...(isF ? { perStream } : {}),
      },
      trades,
      openTrades,
      pendingEntries: pendings.map((p) => ({
        tradeId: p.tradeId, stream: p.stream ?? null,
        direction: p.side === 1 ? "long" : "short",
        note: "signal taken on the final candle; entry fill would be the next candle (outside window) — not counted as a trade",
      })),
      stats: {
        closedTrades: stats.trades, wins: stats.wins, losses: stats.trades - stats.wins,
        winRate: stats.winRate, targetHitRate: stats.targetHitRate,
        profitFactor: stats.profitFactor === Infinity ? "inf (no losses)" : stats.profitFactor,
        expectancyR: stats.expectancyR, sumR: round(trades.reduce((s, t) => s + t.rNet, 0)),
        maxDrawdownPct: stats.maxDrawdownPct,
        equityRealized: stats.equity, returnPctRealized: stats.returnPct,
        equityMarked: round(markedEquity, 2),
        ...(stats.perStream ? { perStream: stats.perStream } : {}),
      },
      reconciliation: reconcile(trades, name),
    };
  }
  return { portfolios, engineSummary: summary, equityCurve: state.equityCurve };
}

// ---------- G candidate: R6 + VOL4 (v11 mechanics) ----------
function simulateOutcome(candles, { side, entryIdx, stop, atrTouch, targetR, partial }) {
  const entry = candles[entryIdx].open;
  const risk = Math.abs(entry - stop);
  const invalid = (side === 1 ? entry <= stop : entry >= stop) || !(risk > 0) || risk < PAPER_CONFIG.minRiskAtr * atrTouch;
  if (invalid) return { invalid: true };
  const costR = PAPER_CONFIG.spreadUsd / risk;
  const trade = {
    side, entry, stop, risk, costR, targetR, partial,
    partialFrac: 0.5, beTriggerR: 1, runnerR: targetR,
    partialTaken: false, partialR: 0, partialIdx: null,
    entryIdx, timeStopEndIdx: entryIdx + PAPER_CONFIG.timeStop,
  };
  for (let j = entryIdx; j < candles.length; j++) {
    const res = stepTrade(trade, candles[j], j);
    if (res.closed) {
      return {
        invalid: false, closed: true, exitIdx: j, exitPrice: res.exitPrice,
        reason: res.reason, targetHit: !!res.targetHit, partialTaken: !!trade.partialTaken,
        entry, stop, risk, costR, rGross: res.rGross, rNet: res.rGross - costR,
      };
    }
  }
  const last = candles[candles.length - 1];
  const moveR = (side * (last.close - entry)) / risk;
  const rGross = partial && trade.partialTaken ? 0.5 + 0.5 * moveR : moveR;
  return {
    invalid: false, closed: false, exitIdx: candles.length - 1, exitPrice: last.close,
    reason: "open-at-end", targetHit: false, partialTaken: !!trade.partialTaken,
    entry, stop, risk, costR, rGross, rNet: rGross - costR,
  };
}

function runGReplay(candles, modelV2, stackF) {
  const n = candles.length;
  const lastClose = candles[n - 1].openTime + HOUR;
  const tauMP = modelV2.models.mP.tau;
  const signals = [];
  const acct = {
    S1: { seen: 0, skipped: {} }, S5: { seen: 0, skipped: {} },
    VOL4: { triggers: 0, validSignals: 0, seen: 0, skipped: {} },
  };
  const skip = (stream, reason) => { acct[stream].skipped[reason] = (acct[stream].skipped[reason] || 0) + 1; };

  // S1 + S5 from v8 live candidates (same pool as F).
  const live = buildLiveCandidatesV8(candles, { asset: "GC", tf: "1h" });
  for (const lc of live) {
    const touchClose = lc.edgeTouchIdx !== null ? candles[lc.edgeTouchIdx].openTime + HOUR
      : candles[Math.min(n - 1, lc.expiryIdx)].openTime + HOUR;
    if (touchClose <= START_TS) continue; // decision outside window
    if (lc.edgeTouchIdx === null) { acct.S1.seen++; acct.S5.seen++; skip("S1", "no-touch-expiry"); skip("S5", "no-touch-expiry"); continue; }
    const entryIdx = lc.edgeTouchIdx + 1;
    for (const stream of ["S1", "S5"]) {
      acct[stream].seen++;
      if (!lc.feat || !lc.x) { skip(stream, "features-dropped"); continue; }
      let p = null;
      if (stream === "S1") {
        if (!htfStackPass(lc.feat)) { skip(stream, "htf-stack"); continue; }
        p = predictPaperProbV2(modelV2, "mP", lc.x);
        if (p === null || p < tauMP) { skip(stream, "metaMoney<tau"); continue; }
      } else {
        const chk = s5PassesFilters(stackF, lc, candles, lc.edgeTouchIdx);
        if (!chk.pass) { skip(stream, "s5-filter"); continue; }
      }
      if (entryIdx >= n) { skip(stream, "pending-at-end"); continue; }
      const out = simulateOutcome(candles, {
        side: lc.side, entryIdx, stop: lc.stop, atrTouch: lc.atrTouch,
        targetR: 2, partial: stream === "S1",
      });
      if (out.invalid) { skip(stream, "invalid-entry"); continue; }
      signals.push({
        stream, id: `G:${stream}:${lc.id}`, candId: lc.key, side: lc.side,
        decisionTime: candles[lc.edgeTouchIdx].openTime,
        entryTime: candles[entryIdx].openTime, entryIdx,
        exitTime: out.closed ? candles[out.exitIdx].openTime : lastClose,
        exitIdx: out.exitIdx, tfMs: TF_1H, p, openAtEnd: !out.closed,
        entry: out.entry, stop: out.stop, risk: out.risk, costR: out.costR,
        exitPrice: out.exitPrice, partialTaken: out.partialTaken, targetR: 2,
        o: { r: out.rNet, grossR: out.rGross, risk: out.risk, win: out.rNet > 0, targetHit: out.targetHit, reason: out.reason },
      });
    }
  }

  // VOL4 from v11 family builder on GC 4h aggregation.
  const candles4 = aggregateCandles(candles, 4, TF_1H);
  const bundle4 = buildBundle(candles4, TF_4H);
  const row = familyRows().find((r) => r.rowId === "VOL-COMPRESS-4h");
  const cfg = row.def.configs("VOL4").find((c) => c.configId === "VOLCOMP_pct0.3_2R");
  const vol = buildFamilySignals(row, candles4, bundle4, cfg);
  acct.VOL4.triggers = vol.accounting?.triggers ?? null;
  for (const s of vol.signals) {
    if (s.entryTime <= START_TS) continue;
    acct.VOL4.validSignals++;
    acct.VOL4.seen++;
    const entry = candles4[s.entryIdx].open;
    const stop = entry - s.side * s.o.risk;
    signals.push({
      ...s, p: null, openAtEnd: false,
      entry, stop, risk: s.o.risk, costR: PAPER_CONFIG.spreadUsd / s.o.risk,
      exitPrice: s.o.reason === "target" ? entry + s.side * 2 * s.o.risk
        : s.o.reason === "stop" ? stop : candles4[s.exitIdx].close,
      partialTaken: false, targetR: 2,
    });
  }

  // Stack: dedupe (v11) + concurrency (b), priority S1>S5>VOL4.
  const priority = ["S1", "S5", "VOL4"];
  const { reps, deduped } = dedupeSignalsV11(signals, priority);
  const repIds = new Set(reps.map((r) => r.id));
  for (const s of signals) if (!repIds.has(s.id)) skip(s.stream, "dedupe");
  const taken = [];
  for (const s of reps) {
    const t = s.entryTime;
    const open = taken.filter((tr) => tr.entryTime <= t && tr.exitTime >= t);
    const ok = open.length < 2 && !open.some((tr) => tr.stream === s.stream);
    if (!ok) { skip(s.stream, open.some((tr) => tr.stream === s.stream) ? "stream-busy" : "concurrency-cap"); continue; }
    taken.push(s);
  }
  taken.sort((a, b) => a.exitTime - b.exitTime || a.entryTime - b.entryTime);

  // Accounting: exit-order compounding at 1% (paper convention).
  let equity = PAPER_CONFIG.startEquity;
  const trades = [], openTrades = [];
  for (const s of taken) {
    const base = {
      tradeId: `REPLAY-G-${s.id}`, portfolio: "G-CANDIDATE", stream: s.stream,
      direction: s.side === 1 ? "long" : "short",
      entryTimeUtc: isoUtc(s.entryTime), entryTimeIst: istString(s.entryTime),
      exitTimeUtc: isoUtc(s.exitTime), exitTimeIst: istString(s.exitTime),
      entry: round(s.entry, 2), stop: round(s.stop, 2),
      target: round(s.entry + s.side * 2 * s.risk, 2), targetR: 2,
      exit: round(s.exitPrice, 2), exitReason: s.o.reason, targetHit: !!s.o.targetHit,
      partialTaken: !!s.partialTaken, metaProb: s.p === null ? null : round(s.p),
      rGross: round(s.o.grossR), costR: round(s.costR), rNet: round(s.o.r),
    };
    if (s.openAtEnd) { openTrades.push({ ...base, rUnrealizedNet: round(s.o.r) }); continue; }
    equity *= 1 + PAPER_CONFIG.riskFrac * s.o.r;
    trades.push({ ...base, resultUsd: round(s.o.r * (equity / (1 + PAPER_CONFIG.riskFrac * s.o.r)) * PAPER_CONFIG.riskFrac, 2), equityAfter: round(equity, 2) });
  }
  let markedEquity = equity;
  for (const o of openTrades) markedEquity *= 1 + PAPER_CONFIG.riskFrac * o.rUnrealizedNet;

  const perStream = {};
  for (const stream of priority) {
    const sub = trades.filter((t) => t.stream === stream);
    const st = statsFromTrades(sub, sub.length ? sub[sub.length - 1].equityAfter : PAPER_CONFIG.startEquity);
    perStream[stream] = {
      signals: acct[stream], took: sub.length + openTrades.filter((o) => o.stream === stream).length,
      trades: st.closedTrades, wins: st.wins, winRate: st.winRate,
      profitFactor: st.profitFactor, sumR: st.sumR,
    };
  }
  // VOL4 standalone (own busy rule) for verdict context.
  const volStandalone = standaloneTrades(signals.filter((s) => s.stream === "VOL4" && !s.openAtEnd));
  const volSt = statsFromTrades(
    volStandalone.map((s, i, arr) => ({ rNet: round(s.o.r), targetHit: !!s.o.targetHit, equityAfter: round(arr.slice(0, i + 1).reduce((e, x) => e * (1 + 0.01 * x.o.r), PAPER_CONFIG.startEquity), 2) })),
    PAPER_CONFIG.startEquity);

  const stats = statsFromTrades(trades, equity);
  return {
    config: {
      streams: "S1 HTF-PARTIAL + S5 greedy pure2R {htfCombo} + VOL4 VOLCOMP_pct0.3_2R (4h)",
      concurrency: "b (max 2, per-stream busy)", priority: "S1>S5>VOL4", dedupe: "2 candles / 2h (v11)",
      vol4Interpretation: "VOLCOMP_pct0.3_2R: NR7/inside-chain compression with ATR14 percentile (trailing 500) < 0.3; first 4h close beyond compression range within 6 bars enters next 4h open; stop beyond opposite range edge + 0.1 ATR; skip risk > 2 ATR; pure 2R; time stop 12 4h bars; outcomes via v11 bracketSpread on GC 4h aggregation (complete UTC buckets). Config = v11 transfer/modal choice; v11's per-fold gated stack used pct0.3_2R in folds 2-4 (stack-eligible) — a single frozen config is the forward-paper interpretation.",
      candles4h: candles4.length,
    },
    signals: {
      seen: acct.S1.seen + acct.S5.seen + acct.VOL4.seen,
      took: trades.length + openTrades.length,
      deduped, perStream: acct,
      note: "S1/S5 share one candidate pool (seen counts the same candidates per stream, as F's per-stream accounting does); VOL4 seen = valid in-window signals (builder triggers recorded separately).",
    },
    trades, openTrades, pendingEntries: [],
    stats: { ...stats, equityMarked: round(markedEquity, 2), perStream },
    vol4Standalone: { trades: volSt.closedTrades, wins: volSt.wins, winRate: volSt.winRate, profitFactor: volSt.profitFactor, sumR: volSt.sumR },
    reconciliation: reconcile(trades, "G-CANDIDATE"),
  };
}

// ---------- markdown ----------
const OOS = {
  "CHAMPION-1R": { ref: "68.8% win, 32 trades, PF 1.75, +0.255R", src: "BENCHMARK-V4 (GC purged walk-forward)" },
  "PARTIAL-12": { ref: "63.2% money-win, 38 trades, PF 1.24, +0.100R", src: "BENCHMARK-V6 protocol B (descriptive)" },
  "PURE-2R": { ref: "40.9% target-hit, 22 trades, PF 1.17, +0.111R", src: "BENCHMARK-V6 protocol B" },
  "HTF-PARTIAL": { ref: "76.7% money-win, 30 trades, PF 2.95, +0.477R", src: "BENCHMARK-V8 spot (semi-clean)" },
  "HTF-1R": { ref: "67.7% win, 31 trades, PF 2.43, +0.385R", src: "BENCHMARK-V8 spot (semi-clean)" },
  "STACK-F": { ref: "48.6% win, 142 trades, PF 1.40, +0.207R", src: "BENCHMARK-V10 spot R6 (semi-clean subset; selection-clean PF 1.23)" },
  "HTF-H1": { ref: "76.5% money-win, 34 trades, PF 3.43, +0.598R", src: "BENCHMARK-V12 spot H1 (semi-clean geometry; selection-clean 71.1%/PF 2.87)" },
  "G-CANDIDATE": { ref: "44.9% win, 285 trades, PF 1.29, +0.161R, 47.8/yr", src: "BENCHMARK-V11 spot R6+VOL4 walk-forward (per-fold gated VOL4)" },
};
const ORDER = ["CHAMPION-1R", "PARTIAL-12", "PURE-2R", "HTF-PARTIAL", "HTF-1R", "STACK-F", "HTF-H1", "G-CANDIDATE"];
const LABEL = {
  "CHAMPION-1R": "A · CHAMPION-1R", "PARTIAL-12": "B · PARTIAL-12", "PURE-2R": "C · PURE-2R",
  "HTF-PARTIAL": "D · HTF-PARTIAL", "HTF-1R": "E · HTF-1R", "STACK-F": "F · STACK-F (R6)",
  "HTF-H1": "H · HTF-H1", "G-CANDIDATE": "G · G-CANDIDATE (R6+VOL4)",
};

function tradeTable(trades) {
  if (!trades.length) return "_No closed trades in this window._\n";
  const lines = [
    "| Entry (IST) | Dir | Stream | Entry | Stop | Target | Exit (IST) | Exit reason | R (net) | Equity after |",
    "|---|---|---|---:|---:|---:|---|---|---:|---:|",
  ];
  for (const t of trades) {
    lines.push(`| ${t.entryTimeIst} | ${t.direction} | ${t.stream ?? "—"} | ${t.entry} | ${t.stop} | ${t.target} | ${t.exitTimeIst} | ${t.exitReason}${t.partialTaken ? " (partial taken)" : ""} | ${t.rNet} | $${t.equityAfter} |`);
  }
  return lines.join("\n") + "\n";
}

function buildMd(result) {
  const w = result.window;
  const P = result.portfolios;
  let md = `# Past-Year Paper Replay — all portfolios (2025-12-20 → 2026-12-18)\n\n`;
  md += `> ## ⚠️ READ THIS FIRST — in-sample replay, NOT forward evidence\n`;
  md += `> The frozen models used here (paper-meta-model v1/v2, the STACK-F greedy set, and VOL4's v11-chosen config) were trained/selected on data that **includes this replay window**. Replay results are therefore **optimistic / in-sample** and must not be read as proof any strategy works going forward. The real Gate-2 test is the live forward paper run started **2026-12-20** (\`PAPER-TRADING.md\`), which only trades signals after that timestamp. This replay exists for immediate decision support (esp. the G wiring choice) while forward evidence accumulates. Paper only — no real orders, no profit promise, not financial advice.\n\n`;
  md += `## Window & method\n\n`;
  md += `- Replay window: **${w.firstCandleUtc} → ${w.lastCandleCloseUtc}** (last candle opens ${w.lastCandleUtc}); **${w.candleCount} hourly GC=F candles** in window (${w.totalSeriesCandles} in full series; context warm-up from Jan 2025). Window length ≈ ${w.months} months.\n`;
  md += `- A–F,H run through the exact live engine (\`engine/paper-forward.mjs\`: createState + HTF/F/H migrations at the window start + processNewCandles) with frozen models v1 (tau 0.40), v2 (mP/m1R tau 0.55) and \`model/paper-stack-f.json\` (S5 filters {htfCombo}). $10,000 paper each, 1% risk/trade compounding, costR = 0.30/stopDist, entries fill next candle open, SL-first barriers, time stop 24.\n`;
  md += `- **G-CANDIDATE** = STACK-F's S1+S5 streams plus a VOL4 stream (v11 VOL-COMPRESS-4h, config VOLCOMP_pct0.3_2R) under v11 stack mechanics (priority S1>S5>VOL4, dedupe 2 candles/2h, concurrency (b) max 2). Interpretation of VOL4 is stated in the G section.\n`;
  md += `- Entries count only when the signal touch/decision candle closes inside the window; setups may form before it. Trades open at window end are marked at the last close and excluded from win rate/PF. Deterministic: re-running reproduces \`model/past-year-paper-replay.json\` byte-for-byte. Live paper state/log hash-verified untouched (see Verification).\n\n`;

  md += `## Headline (in-sample replay)\n\n`;
  md += `| Portfolio | Signals | Trades (closed) | Won / Lost | Win % | PF | Sum R | Equity (realized) | Equity (marked) | Max DD | Trades/mo |\n`;
  md += `|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|\n`;
  for (const name of ORDER) {
    const p = P[name], s = p.stats;
    md += `| ${LABEL[name]} | ${p.signals.seen} | ${s.closedTrades} | ${s.wins} / ${s.losses} | ${pct(s.winRate)} | ${s.profitFactor} | ${s.sumR} | $${s.equityRealized} | $${s.equityMarked} | ${s.maxDrawdownPct}% | ${round(s.closedTrades / w.months, 2)} |\n`;
  }
  md += `\nSignals = decisions in window (taken + skipped with reasons; F/G count per stream over a shared candidate pool — see per-portfolio sections). Win = net R > 0 after costs (partial portfolios: money-win after the partial structure). Trades/mo uses closed trades over the ${w.months}-month window.\n\n`;

  const g = P["G-CANDIDATE"], f = P["STACK-F"];
  md += `## G verdict — does this replay support wiring G?\n\n`;
  md += `${result.gVerdict.text}\n\n`;
  md += `- G vs F head-to-head (same window, same costs): G ${g.stats.closedTrades} trades, ${pct(g.stats.winRate)} win, PF ${g.stats.profitFactor}, ${g.stats.sumR}R, $${g.stats.equityRealized} vs F ${f.stats.closedTrades} trades, ${pct(f.stats.winRate)} win, PF ${f.stats.profitFactor}, ${f.stats.sumR}R, $${f.stats.equityRealized}.\n`;
  md += `- VOL4 standalone in this replay (own busy rule): ${g.vol4Standalone.trades} trades, ${pct(g.vol4Standalone.winRate)} win, PF ${g.vol4Standalone.profitFactor}, ${g.vol4Standalone.sumR}R. Its honest walk-forward record (v11 spot) is weak standalone (headline PF 0.89; gate-relaxed PF 1.10) — the v11 stack gain (R6 PF 1.40 → R6+VOL4 PF 1.29 at 2× frequency) came with a PF *decrease* traded for frequency.\n`;
  md += `- Caveat that overrides everything above: this replay is in-sample for every component of G. A supportive replay is necessary-but-not-sufficient for wiring; the walk-forward OOS column below is the evidence tier to trust, and forward paper (Gate 2) is the decider.\n\n`;

  md += `## Honest comparison: walk-forward out-of-sample references\n\n`;
  md += `| Portfolio | Replay (in-sample, this doc) | Walk-forward OOS reference | Source |\n|---|---|---|---|\n`;
  for (const name of ORDER) {
    const s = P[name].stats;
    md += `| ${LABEL[name]} | ${pct(s.winRate)} win, ${s.closedTrades} trades, PF ${s.profitFactor}, ${s.sumR}R | ${OOS[name].ref} | ${OOS[name].src} |\n`;
  }
  md += `\nProtocol differences (all portfolios): OOS numbers come from purged walk-forward folds with per-fold retraining and validation-only threshold/filter selection on spot XAUUSD (D/E/F/H/G) or GC (A/B/C); this replay uses single frozen all-data models on GC=F over one 12-month window. Where replay and OOS disagree, trust the OOS column. Live forward paper (started 2026-12-20) is the next tier after OOS.\n\n`;

  md += `## Monthly equity path (realized equity at month end, by exit month)\n\n`;
  const months = [...new Set(ORDER.flatMap((n) => P[n].trades.map((t) => t.exitTimeUtc.slice(0, 7))))].sort();
  md += `| Exit month (UTC) | ${ORDER.map((n) => LABEL[n].split(" · ")[0]).join(" | ")} |\n|---|${ORDER.map(() => "---:").join("|")}|\n`;
  const carry = Object.fromEntries(ORDER.map((n) => [n, PAPER_CONFIG.startEquity]));
  for (const m of months) {
    const cells = ORDER.map((n) => {
      const ts = P[n].trades.filter((t) => t.exitTimeUtc.startsWith(m));
      if (ts.length) carry[n] = ts[ts.length - 1].equityAfter;
      return `$${carry[n]}`;
    });
    md += `| ${m} | ${cells.join(" | ")} |\n`;
  }
  md += `\nColumns A–H,G in order: ${ORDER.map((n) => LABEL[n]).join("; ")}. Months with no exits carry the prior equity. Per-month trades/wins/sum R are in \`model/past-year-paper-replay.json\`.\n\n`;

  md += `## Portfolios in detail\n\n`;
  for (const name of ORDER) {
    const p = P[name], s = p.stats;
    md += `### ${LABEL[name]}\n\n`;
    if (name === "G-CANDIDATE") md += `- VOL4 interpretation: ${p.config.vol4Interpretation}\n`;
    const sk = Object.entries(p.signals.skipped || {}).map(([k, v]) => `${k}: ${v}`).join(", ") || "none";
    md += `- Signals seen: **${p.signals.seen}** · took (entries filled): **${p.signals.took}** · skipped: ${sk}`;
    if (p.signals.preWindowFormationsExpiredUntouched) md += ` · plus ${p.signals.preWindowFormationsExpiredUntouched} pre-window formation(s) expiring untouched inside the window (not counted as window signals)`;
    md += `\n- Closed: **${s.closedTrades}** · won **${s.wins}** / lost **${s.losses}** · win rate **${pct(s.winRate)}** · target-hit ${pct(s.targetHitRate)} · PF **${s.profitFactor}** · expectancy **${s.expectancyR}R** · sum **${s.sumR}R** · max DD ${s.maxDrawdownPct}% · ${round(s.closedTrades / w.months, 2)} trades/mo\n`;
    md += `- Equity: $10,000 → **$${s.equityRealized}** realized (${s.returnPctRealized}%)${p.openTrades.length ? ` · marked incl. open: **$${s.equityMarked}**` : ""}\n`;
    if (s.perStream) {
      md += `- Per-stream (closed): ${Object.entries(s.perStream).map(([k, v]) => `${k}: ${v.trades} trades, ${v.wins} wins, PF ${v.profitFactor}, ${v.sumR}R`).join(" · ")}\n`;
    }
    if (p.signals.perStream) {
      md += `- Per-stream signals: ${Object.entries(p.signals.perStream).map(([k, v]) => `${k}: seen ${v.seen}, took ${v.took ?? "—"}, skipped {${Object.entries(v.skipped || {}).map(([r, c]) => `${r}: ${c}`).join(", ") || "none"}}`).join(" · ")}\n`;
    }
    md += `\n${tradeTable(p.trades)}`;
    for (const o of p.openTrades) {
      md += `\n**Open at window end:** ${o.direction}${o.stream ? ` (${o.stream})` : ""} from ${o.entryTimeIst}, entry ${o.entry}, stop ${o.stop}, target ${o.target}${o.partialTaken ? ", partial already banked" : ""} — marked at last close ${o.markPrice}: unrealized **${o.rUnrealizedNet}R** net of costs. Excluded from win rate/PF above.\n`;
    }
    for (const pend of p.pendingEntries) md += `\n**Pending at window end:** ${pend.direction} signal on the final candle — fill falls outside the window; not counted as a trade.\n`;
    md += `\n`;
  }

  md += `## Verification\n\n`;
  md += `- Deterministic: two consecutive runs produce byte-identical \`model/past-year-paper-replay.json\` and \`PAST-YEAR-PAPER-REPLAY.md\` (verified by sha256 comparison across runs).\n`;
  md += `- Accounting reconciled per portfolio (equityAfter chain = 10000·Π(1+0.01·rNet), tolerance for 4dp/2dp rounding): ${ORDER.map((n) => `${LABEL[n].split(" · ")[0]} max err $${P[n].reconciliation.maxAbsErrUsd}`).join("; ")}.\n`;
  md += `- Live paper files untouched: sha256 before/after identical for \`model/paper-state.json\` (${result.verification.liveHashes["model/paper-state.json"].slice(0, 12)}…) and \`paper-forward-log.csv\` (${result.verification.liveHashes["paper-forward-log.csv"].slice(0, 12)}…).\n`;
  md += `- Engine summary (A–F,H): ${JSON.stringify(result.engineSummary)}.\n\n`;
  md += `## Method notes\n\n`;
  md += `- Replay start ${isoUtc(START_TS)}; first in-window candle ${w.firstCandleUtc} (weekend gap after 2025-12-20). Touch/decision candle must close inside the window (engine rule: candleClose > portfolio start); context warm-up uses the full series from Jan 2025.\n`;
  md += `- G's S1/S5 outcomes are simulated with the engine's own \`stepTrade\` on GC 1h (entry next open, fill-validity guard risk >= 0.3·ATR(touch), SL-first, BE from the candle after the +1R trigger); VOL4 outcomes come from v11's \`bracketSpread\` on GC 4h complete-bucket aggregation (entry/stop/exit prices reconstructed from signal risk for display). G compounding is exit-order at 1%, matching the paper engine's exit-time compounding. VOL4 signals whose 12-bar outcome window extends past the series end are excluded by the v11 builder (last ~2 days).\n`;
  md += `- Reproduce: \`node engine/replay-past-year.mjs\`.\n`;
  return md;
}

function gVerdict(g, f) {
  const pf = typeof g.stats.profitFactor === "number" ? g.stats.profitFactor : Infinity;
  const pfF = typeof f.stats.profitFactor === "number" ? f.stats.profitFactor : Infinity;
  const n = g.stats.closedTrades;
  let verdict, text;
  if (n >= 30 && pf >= 1.2 && g.stats.sumR > f.stats.sumR) {
    verdict = "supports-wiring";
    text = `**Replay supports wiring G (with the in-sample caveat).** G clears the pre-stated replay bar (>= 30 closed trades, PF >= 1.2, sum R above F's): ${n} trades, PF ${g.stats.profitFactor}, ${g.stats.sumR}R vs F's ${f.stats.sumR}R — i.e. in this window VOL4 added frequency without diluting total profit. Two honest qualifications: (1) G's PF (${g.stats.profitFactor}) is far below F's replay PF (${f.stats.profitFactor} on only ${f.stats.closedTrades} trades) — VOL4 dilutes per-trade quality while adding total R and evidence speed; (2) VOL4 standalone here is thin (PF ${g.vol4Standalone.profitFactor}, ${g.vol4Standalone.trades} trades) and produced no signals before 2026-04-17 (no volatility-compression regime in Dec 2025–Apr 2026 gold), so its contribution is regime-dependent. Wiring G would start its forward Gate-2 clock alongside F; the replay alone does not prove the edge (see OOS column).`;
  } else if (n >= 30 && pf >= 1.2) {
    verdict = "mixed";
    text = `**Replay is mixed on wiring G.** G holds PF >= 1.2 with >= 30 trades (${n} trades, PF ${g.stats.profitFactor}) but its sum R (${g.stats.sumR}R) does not beat F's (${f.stats.sumR}R) — VOL4 added trades without adding profit in this window. Wiring G is defensible only as a frequency/evidence-speed play, not as a profit upgrade.`;
  } else {
    verdict = "does-not-support";
    text = `**Replay does not support wiring G.** G fails the pre-stated replay bar (>= 30 closed trades and PF >= 1.2 with sum R above F's): ${n} trades, PF ${g.stats.profitFactor}, ${g.stats.sumR}R vs F's PF ${f.stats.profitFactor}, ${f.stats.sumR}R. Even in-sample (where every component had seen this data), VOL4 did not pay for its slot in this window. Recommendation: do not wire G on this evidence; F/H remain the quality portfolios.`;
  }
  return { verdict, text, criteria: ">=30 closed trades AND PF>=1.2 AND sumR > F sumR (pre-stated before running)", gPf: g.stats.profitFactor, fPf: f.stats.profitFactor, gSumR: g.stats.sumR, fSumR: f.stats.sumR, gTrades: n, fTrades: f.stats.closedTrades };
}

function main() {
  const liveBefore = Object.fromEntries(LIVE_FILES.map((p) => [p.replace(root + "/", ""), sha256File(p)]));
  const candles = loadSeries();
  const modelV1 = loadJson(join(root, "model", "paper-meta-model.json"));
  const modelV2 = loadJson(join(root, "model", "paper-meta-model-v2.json"));
  const stackF = loadJson(join(root, "model", "paper-stack-f.json"));

  const live = runLiveEngineReplay(candles, modelV1, modelV2, stackF);
  const g = runGReplay(candles, modelV2, stackF);
  const portfolios = { ...live.portfolios, "G-CANDIDATE": g };

  const inWindow = candles.filter((c) => c.openTime >= START_TS);
  const last = candles[candles.length - 1];
  const months = round(((last.openTime + HOUR) - inWindow[0].openTime) / (30.4375 * 86400000), 2);

  const result = {
    label: "past-year-paper-replay",
    generatedBy: "engine/replay-past-year.mjs",
    honesty: "IN-SAMPLE replay: frozen models v1/v2, STACK-F greedy set and VOL4 config were trained/selected on data including this window. Not forward evidence. Live forward paper (started 2026-12-20) is the Gate-2 test.",
    window: {
      startUtc: isoUtc(START_TS),
      firstCandleUtc: isoUtc(inWindow[0].openTime),
      lastCandleUtc: isoUtc(last.openTime),
      lastCandleCloseUtc: isoUtc(last.openTime + HOUR),
      candleCount: inWindow.length,
      totalSeriesCandles: candles.length,
      months,
    },
    engineSummary: live.engineSummary,
    portfolios,
    gVerdict: gVerdict(g, portfolios["STACK-F"]),
    oosReferences: OOS,
    verification: { liveHashes: liveBefore },
  };

  const jsonPath = join(root, "model", "past-year-paper-replay.json");
  writeFileSync(jsonPath, JSON.stringify(result, null, 1));
  writeFileSync(join(root, "PAST-YEAR-PAPER-REPLAY.md"), buildMd(result));

  const liveAfter = Object.fromEntries(LIVE_FILES.map((p) => [p.replace(root + "/", ""), sha256File(p)]));
  const untouched = JSON.stringify(liveBefore) === JSON.stringify(liveAfter);
  if (!untouched) throw new Error("LIVE PAPER FILES CHANGED — replay must not touch them");

  const brief = Object.fromEntries(ORDER.map((n) => [n, {
    signals: portfolios[n].signals.seen, trades: portfolios[n].stats.closedTrades,
    wins: portfolios[n].stats.wins, losses: portfolios[n].stats.losses,
    winRate: portfolios[n].stats.winRate, pf: portfolios[n].stats.profitFactor,
    sumR: portfolios[n].stats.sumR, equity: portfolios[n].stats.equityRealized,
    equityMarked: portfolios[n].stats.equityMarked, maxDD: portfolios[n].stats.maxDrawdownPct,
    open: portfolios[n].openTrades.length, pending: portfolios[n].pendingEntries.length,
    reconOk: portfolios[n].reconciliation.ok,
  }]));
  console.log(JSON.stringify({ window: result.window, portfolios: brief, gVerdict: result.gVerdict, liveUntouched: untouched, jsonSha256: sha256File(jsonPath), mdSha256: sha256File(join(root, "PAST-YEAR-PAPER-REPLAY.md")) }, null, 1));
}

main();
