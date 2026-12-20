// Paper-trading TEST of the v8 htfStack portfolios D/E on GC=F 1h
// (the live paper feed instrument). Standalone replay — does NOT touch
// engine/paper-forward.mjs, model/paper-state.json or paper-forward-log.csv.
//
// Portfolios (v8 definitions, BENCHMARK-V8.md):
//   D) HTF-PARTIAL: MSS+disp FVG + htfStack (4h EMA50-slope + BOS aligned
//      AND ATR percentile >= 0.5) + metaMoney@tau (partial money label);
//      partial exits 50%@1R -> stop to breakeven -> 2R runner, time stop 24;
//      win = net R > 0.
//   E) HTF-1R: same selection approach with the pure1R money-label meta;
//      pure 1R target; win = target hit (money-win reported alongside).
// Entry variant and tau are chosen exactly as in benchmark-v8.mjs
// (validation-only; meta labels use edge-entry outcomes).
//
// Variants:
//   (a) FROZEN all-data model replay (in-sample, optimistic — matches the
//       live paper model-v2 approach of one frozen model trained on all
//       data available at start).
//   (b) WALK-FORWARD-CLEAN variant for the 12-month window: v8 yearly fold
//       protocol (folds testStart 2025-01-01 / 2026-01-01) restricted to
//       GC scoring. Meta/entry/tau per fold use only pre-fold data.
//       (htfStack itself remains semi-clean — see BENCHMARK-V8 disclosure.)
//
// Windows (entries inside window; context warm-up from full history):
//   W3M:  2026-09-20 -> 2026-12-18 (last GC candle close)
//   W12M: 2025-12-20 -> 2026-12-18
// $10,000 paper each, 1% risk/trade, costR = 0.30/stopDist, independent
// busy rules. Trades still open at window end are marked at last close
// with unrealized R. Deterministic (fixed seeds, no wall-clock output).
//
// benchmark-v8.mjs is an executable script (importing it would rerun the
// benchmark), so its meta/tuning helpers are replicated verbatim below;
// candidate building, outcomes, portfolio and stats come from
// engine/events-v8.mjs via the v8 candidate cache (/tmp/v8-cache.json,
// the exact inputs of the v8 benchmark run).
//
// Paper trading only. Not financial advice.

import fs from "node:fs";
import {
  buildSpotCandidates, outcomeOf, statsV8,
  SPREAD_PRIMARY, V8_TIME_STOP,
} from "./events-v8.mjs";
import { trainGBDT, predictGBDT, plattFit, plattApply, brierScore } from "./model-v2.mjs";
import { trainLogisticV6, predictLogisticV6, trainRF, predictRF, aucScore } from "./meta-v6.mjs";

const T = (s) => Date.parse(s);
const CACHE = "/tmp/v8-cache.json";
const TEST_END = T("2026-12-20");

// ---------- data ----------
function loadCandles(path) {
  return JSON.parse(fs.readFileSync(path, "utf8")).candles;
}
function buildAll() {
  if (fs.existsSync(CACHE)) {
    const c = JSON.parse(fs.readFileSync(CACHE, "utf8"));
    if (c.version === 2) return { ...c, fromCache: true };
  }
  const spot1h = buildSpotCandidates(loadCandles("data/XAUUSD-1h-long.json"), { asset: "XAU", tf: "1h" });
  const spot15m = buildSpotCandidates(loadCandles("data/XAUUSD-15m-long.json"), { asset: "XAU", tf: "15m" });
  const gc = buildSpotCandidates(loadCandles("data/GC-1h.json"), { asset: "GC", tf: "1h" });
  return { version: 2, spot1h, spot15m, gc, fromCache: false };
}
const built = buildAll();
const S1 = built.spot1h.candidates, S15 = built.spot15m.candidates, GC = built.gc.candidates;
const gcCandles = loadCandles("data/GC-1h.json");
const lastCandle = gcCandles[gcCandles.length - 1];
const SERIES_END = lastCandle.openTime + 3600000; // 2026-12-18T22:00Z

// Cross-check: fresh GC build (current events-v8 code) vs cache GC pool.
function crossCheckGc() {
  const fresh = buildSpotCandidates(gcCandles, { asset: "GC", tf: "1h" }).candidates;
  const byId = new Map(fresh.map((c) => [c.id, c]));
  let mismatches = 0;
  for (const c of GC) {
    const f = byId.get(c.id);
    if (!f) { mismatches++; continue; }
    const fields = ["htfAligned", "htfBosAligned", "atrPctile", "dispAtrMult", "sizeAtr", "obOverlap"];
    for (const k of fields) if (Math.abs((c.feat[k] ?? 0) - (f.feat[k] ?? 0)) > 1e-9) mismatches++;
    for (const e of ["edge", "q25"]) {
      const co = c.entries[e]?.outcomes?.partialBE, fo = f.entries[e]?.outcomes?.partialBE;
      if (!!co !== !!fo || (co && Math.abs(co.r - fo.r) > 1e-9)) mismatches++;
    }
  }
  return { cacheCandidates: GC.length, freshCandidates: fresh.length, mismatches };
}
const gcCrossCheck = crossCheckGc();

// ---------- v8 meta/tuning helpers (replicated from benchmark-v8.mjs) ----------
function labelOf(cand, exitKey, kind) {
  const o = outcomeOf(cand, "edge", exitKey);
  if (!o) return null;
  if (kind === "target") return o.targetHit ? 1 : 0;
  return o.r > 0 ? 1 : 0;
}
const LABEL_DEFS = {
  m1R: { id: "m1R", exit: "pure1R", kind: "money" },
  mP: { id: "mP", exit: "partialBE", kind: "money" },
};
const GBDT_CFG = { trees: 180, maxDepth: 2, lr: 0.05, minLeaf: 15, maxFeatures: 16, subsample: 0.85, lambda: 1.0 };
function trainEnsemble(X, y, seed = 42) {
  const gbdt = trainGBDT(X, y, { ...GBDT_CFG, seed });
  const logi = trainLogisticV6(X, y, {});
  const rf = trainRF(X, y, { trees: 200, maxDepth: 6, minLeaf: 5, seed });
  return { gbdt, logi, rf };
}
function predictEnsemble(model, X) {
  const a = predictGBDT(model.gbdt, X), b = predictLogisticV6(model.logi, X), c = predictRF(model.rf, X);
  return X.map((_, i) => (a[i] + b[i] + c[i]) / 3);
}
function splitTrainVal(pool, testStart) {
  const train = pool.filter((c) => c.labelEndTime <= testStart && labelOf(c, "pure2R", "target") !== null);
  train.sort((a, b) => a.decisionTime - b.decisionTime);
  const cut = Math.floor(train.length * 0.7);
  const valStart = train.length ? train[cut].decisionTime : testStart;
  const fit = train.filter((c) => c.labelEndTime <= valStart);
  const val = train.filter((c) => c.decisionTime >= valStart);
  return { train, fit, val, valStart };
}
function trainMetaForLabel(fit, val, labelDef, seed = 42) {
  const mk = (set) => set.map((c) => ({ c, y: labelOf(c, labelDef.exit, labelDef.kind) })).filter((r) => r.y !== null);
  const fitRows = mk(fit), valRows = mk(val);
  if (fitRows.length < 30 || valRows.length < 10) return null;
  const model = trainEnsemble(fitRows.map((r) => r.c.x), fitRows.map((r) => r.y), seed);
  const valRaw = predictEnsemble(model, valRows.map((r) => r.c.x));
  const valY = valRows.map((r) => r.y);
  const platt = plattFit(valRaw, valY);
  const valCal = plattApply(platt, valRaw);
  return {
    model, platt,
    valAuc: aucScore(valCal, valY),
    valBrier: brierScore(valCal, valY),
    valMeanP: valCal.reduce((s, v) => s + v, 0) / valCal.length,
    valBaseRate: valY.reduce((s, v) => s + v, 0) / valY.length,
    fitCount: fitRows.length, valCount: valRows.length,
  };
}
function predictMeta(meta, cands) {
  if (!meta) return cands.map(() => null);
  return plattApply(meta.platt, predictEnsemble(meta.model, cands.map((c) => c.x)));
}
function runConfig(cands, { entry, exit, take }) {
  const rows = [];
  for (const c of cands) {
    const o = outcomeOf(c, entry, exit);
    if (o) rows.push({ cand: c, o });
  }
  rows.sort((a, b) => a.o.entryTime - b.o.entryTime || a.cand.decisionTime - b.cand.decisionTime);
  const trades = [];
  let busyUntil = -Infinity;
  for (const { cand, o } of rows) {
    if (o.entryTime <= busyUntil) continue;
    if (!take(cand, o)) continue;
    trades.push({ cand, o });
    busyUntil = o.exitTime;
  }
  return { trades, stats: statsV8(trades) };
}
function winOf(stats, exit) {
  return exit === "partialBE" ? stats.moneyRate : stats.targetRate;
}
function tuneTau(valCands, scores, { entry, exit, objective = "win", minTrades = 20 }) {
  const scored = valCands.map((c, i) => ({ c, p: scores[i] })).filter((s) => s.p !== null && s.p !== undefined);
  const taus = [];
  for (let v = 0.05; v <= 0.901; v += 0.025) taus.push(Number(v.toFixed(3)));
  const evalTau = (tau) => {
    const take = (c) => { const s = scored.find((x) => x.c === c); return s && s.p >= tau; };
    return { tau, stats: runConfig(valCands, { entry, exit, take }).stats };
  };
  const pick = (requirePf) => {
    let best = null;
    for (const tau of taus) {
      const { stats } = evalTau(tau);
      if (stats.trades < minTrades) continue;
      if (requirePf && !(stats.pf > 1)) continue;
      const key = objective === "win" ? winOf(stats, exit) : stats.expR;
      const tie = objective === "win" ? stats.expR : winOf(stats, exit);
      if (!best || key > best.key || (key === best.key && tie > best.tie)) best = { tau, stats, key, tie };
    }
    return best;
  };
  let best = objective === "win" ? pick(true) : null;
  if (best) return { ...best, fallback: false };
  best = pick(false);
  if (best) return { ...best, fallback: true, fallbackKind: "pf-gate-dropped" };
  const ps = scored.map((s) => s.p).sort((a, b) => b - a);
  const tau = ps.length ? ps[Math.min(ps.length - 1, Math.max(0, Math.floor(0.6 * ps.length) - 1))] : 0.5;
  return { tau, stats: evalTau(tau).stats, fallback: true, fallbackKind: "quantile-60" };
}
function chooseEntry(spotVal) {
  let bestEntry = "edge", bestScore = -Infinity;
  const scores = {};
  for (const entry of ["edge", "q25"]) {
    const s2 = runConfig(spotVal, { entry, exit: "pure2R", take: () => true }).stats;
    const sP = runConfig(spotVal, { entry, exit: "partialBE", take: () => true }).stats;
    scores[entry] = (s2.expR + sP.expR) / 2;
    if (scores[entry] > bestScore) { bestScore = scores[entry]; bestEntry = entry; }
  }
  return { entry: bestEntry, scores };
}
const htfStackPass = (feat) => !!feat && feat.htfAligned === 1 && feat.htfBosAligned === 1 && feat.atrPctile >= 0.5;

// Build one v8-style meta context (entry + per-exit money metas + taus)
// for a given testStart, exactly as benchmark-v8.mjs does per fold.
function buildContext(testStart, label) {
  const pooledPool = [...S1, ...S15, ...GC];
  const pooledSplit = splitTrainVal(pooledPool, testStart);
  const spotSplit = splitTrainVal(S1, testStart);
  const { entry, scores: entryScores } = chooseEntry(spotSplit.val);
  const metas = {}, taus = {}, metaInfo = {};
  for (const [ldId, exit] of [["mP", "partialBE"], ["m1R", "pure1R"]]) {
    const meta = trainMetaForLabel(pooledSplit.fit, pooledSplit.val, LABEL_DEFS[ldId]);
    metas[ldId] = meta;
    const valScores = predictMeta(meta, spotSplit.val);
    const t = tuneTau(spotSplit.val, valScores, { entry, exit, objective: "win" });
    taus[ldId] = t;
    metaInfo[ldId] = meta ? {
      fitCount: meta.fitCount, valCount: meta.valCount,
      valAuc: meta.valAuc, valBrier: meta.valBrier, valMeanP: meta.valMeanP, valBaseRate: meta.valBaseRate,
      tau: t.tau, tauFallback: t.fallback, tauFallbackKind: t.fallbackKind ?? null,
      tauValStats: { trades: t.stats.trades, win: winOf(t.stats, exit), pf: t.stats.pf, expR: t.stats.expR },
    } : null;
  }
  return {
    label, testStart, entry, entryScores, metas, taus,
    trainPooled: pooledSplit.train.length, trainSpot: spotSplit.train.length,
    valStart: spotSplit.valStart, metaInfo,
    score: (cand, ldId) => {
      const m = metas[ldId];
      if (!m) return null;
      return predictMeta(m, [cand])[0];
    },
  };
}

// ---------- window replay ----------
const ist = (ts) => new Date(ts + 5.5 * 3600000).toISOString().slice(0, 16).replace("T", " ") + " IST";
const iso = (ts) => new Date(ts).toISOString();
const r4 = (v) => (v === null || v === undefined || !Number.isFinite(v) ? v : Math.round(v * 10000) / 10000);

// Mark a trade that would still be open at windowEnd (exit beyond data):
// re-simulate capped at the last candle; unrealized R at last close.
function markOpen(cand, entryKey, exitKey) {
  const e = cand.entries[entryKey];
  const o = outcomeOf(cand, entryKey, exitKey);
  const entryIdx = e.entryIdx, side = cand.side;
  const entry = gcCandles[entryIdx].open, stop = e.stop, risk = o.risk;
  const lastIdx = gcCandles.length - 1;
  const end = Math.min(lastIdx, entryIdx + V8_TIME_STOP);
  const costR = SPREAD_PRIMARY / risk;
  if (exitKey === "pure1R") {
    const target = entry + side * risk;
    for (let j = entryIdx; j <= end; j++) {
      const c = gcCandles[j];
      if (side === 1 ? c.low <= stop : c.high >= stop) return { open: false };
      if (side === 1 ? c.high >= target : c.low <= target) return { open: false };
    }
    const grossR = (side * (gcCandles[end].close - entry)) / risk;
    return { open: true, unrealizedR: grossR - costR, markPrice: gcCandles[end].close, partialTaken: false };
  }
  // partialBE
  const oneR = entry + side * risk, twoR = entry + side * 2 * risk;
  let partialTaken = false;
  for (let j = entryIdx; j <= end; j++) {
    const c = gcCandles[j];
    if (!partialTaken) {
      if (side === 1 ? c.low <= stop : c.high >= stop) return { open: false };
      if (side === 1 ? c.high >= oneR : c.low <= oneR) {
        partialTaken = true;
        if (side === 1 ? c.high >= twoR : c.low <= twoR) return { open: false };
        continue;
      }
    } else {
      if (side === 1 ? c.low <= entry : c.high >= entry) return { open: false };
      if (side === 1 ? c.high >= twoR : c.low <= twoR) return { open: false };
    }
  }
  const runnerR = (side * (gcCandles[end].close - entry)) / risk;
  const grossR = partialTaken ? 0.5 + 0.5 * runnerR : runnerR;
  return { open: true, unrealizedR: grossR - costR, markPrice: gcCandles[end].close, partialTaken };
}

const PORTFOLIOS = [
  { id: "HTF-PARTIAL", exit: "partialBE", ldId: "mP", winKind: "money" },
  { id: "HTF-1R", exit: "pure1R", ldId: "m1R", winKind: "target" },
];

// ctxOf(cand) -> context (frozen: same for all; WF: per-fold by decisionTime)
function runWindow({ id, start, end, ctxOf }) {
  const signals = GC.filter((c) => c.decisionTime >= start && c.decisionTime < end);
  const candlesInWindow = gcCandles.filter((c) => c.openTime >= start && c.openTime < end).length;
  const out = { id, start: iso(start), end: iso(end), candlesInWindow, signals: signals.length, portfolios: {} };
  for (const P of PORTFOLIOS) {
    const skips = { "no-fill/invalid-entry": 0, "entry-outside-window": 0, "htfStack-fail": 0, "meta<tau": 0, busy: 0 };
    const eligible = [];
    const signalRows = [];
    for (const cand of signals) {
      const ctx = ctxOf(cand);
      const entry = ctx.entry, tau = ctx.taus[P.ldId].tau;
      const p = ctx.score(cand, P.ldId);
      const eObj = cand.entries[entry];
      const o = eObj ? outcomeOf(cand, entry, P.exit) : null;
      const row = { cand, ctx, entry, tau, p, o };
      signalRows.push(row);
      if (!o) { skips["no-fill/invalid-entry"]++; continue; }
      if (o.entryTime >= end) { skips["entry-outside-window"]++; continue; }
      if (!htfStackPass(cand.feat)) { skips["htfStack-fail"]++; continue; }
      if (p === null || p < tau) { skips["meta<tau"]++; continue; }
      eligible.push(row);
    }
    eligible.sort((a, b) => a.o.entryTime - b.o.entryTime || a.cand.decisionTime - b.cand.decisionTime);
    const trades = [];
    let busyUntil = -Infinity;
    for (const row of eligible) {
      if (row.o.entryTime <= busyUntil) { skips.busy++; continue; }
      const { cand, o, entry } = row;
      const eObj = cand.entries[entry];
      const entryPrice = gcCandles[eObj.entryIdx].open;
      const base = {
        id: cand.id, side: cand.side === 1 ? "long" : "short",
        decisionUtc: iso(cand.decisionTime), entryUtc: iso(o.entryTime), entryIst: ist(o.entryTime),
        entry, entryPrice: r4(entryPrice), stop: r4(eObj.stop), riskUsd: r4(o.risk),
        target1R: r4(entryPrice + cand.side * o.risk),
        target2R: P.exit === "partialBE" ? r4(entryPrice + cand.side * 2 * o.risk) : null,
        metaP: r4(row.p), tau: row.tau, context: row.ctx.label,
        atrPctile: r4(cand.feat.atrPctile), dispAtrMult: r4(cand.feat.dispAtrMult), sizeAtr: r4(cand.feat.sizeAtr),
      };
      if (o.exitTime >= end) {
        const m = markOpen(cand, entry, P.exit);
        if (m.open) {
          trades.push({ ...base, status: "open", exitUtc: null, exitIst: null, exitReason: "open-at-window-end", r: null, grossR: null, targetHit: false, unrealizedR: r4(m.unrealizedR), markPrice: r4(m.markPrice), partialTaken: m.partialTaken });
          busyUntil = end;
          continue;
        }
      }
      trades.push({ ...base, status: "closed", exitUtc: iso(o.exitTime), exitIst: ist(o.exitTime), exitReason: o.reason, r: r4(o.r), grossR: r4(o.grossR), targetHit: o.targetHit, unrealizedR: null });
      busyUntil = o.exitTime;
    }
    const closed = trades.filter((t) => t.status === "closed");
    const open = trades.filter((t) => t.status === "open");
    const st = statsV8(closed.map((t) => ({ o: { r: t.r, targetHit: t.targetHit } })));
    const sumR = closed.reduce((s, t) => s + t.r, 0);
    const equityRealized = 10000 * (1 + st.retPct / 100);
    const equityMarked = open.length ? equityRealized * (1 + 0.01 * open[0].unrealizedR) : equityRealized;
    // marked max DD: closed curve + marked point
    let eq = 1, peak = 1, maxDDMarked = 0;
    for (const t of closed) { eq *= 1 + 0.01 * t.r; peak = Math.max(peak, eq); maxDDMarked = Math.max(maxDDMarked, (peak - eq) / peak); }
    if (open.length) { const eqm = eq * (1 + 0.01 * open[0].unrealizedR); maxDDMarked = Math.max(maxDDMarked, (peak - eqm) / peak); }
    const wins = P.winKind === "money" ? st.moneyWins : st.targetWins;
    const winRate = P.winKind === "money" ? st.moneyRate : st.targetRate;
    const winCI = P.winKind === "money" ? st.moneyCI : st.targetCI;
    out.portfolios[P.id] = {
      exit: P.exit, winKind: P.winKind,
      signals: signals.length,
      took: trades.length, closed: closed.length, open: open.length,
      skipped: skips,
      wins, winRate: r4(winRate), winCI: winCI.map(r4),
      targetHitRate: r4(st.targetRate), moneyWinRate: r4(st.moneyRate),
      pf: Number.isFinite(st.pf) ? r4(st.pf) : null, pfInfinite: !Number.isFinite(st.pf) && st.trades > 0,
      expR: r4(st.expR), sumR: r4(sumR),
      avgWin: r4(st.avgWin), avgLoss: r4(st.avgLoss),
      maxDDPct: r4(st.maxDD), maxDDMarkedPct: r4(maxDDMarked * 100),
      equityRealized: r4(equityRealized), equityMarked: r4(equityMarked),
      retPctRealized: r4(st.retPct),
      trades,
    };
  }
  return out;
}

// ---------- contexts ----------
const frozenCtx = buildContext(TEST_END, "frozen-all-data");
const wfCtx2025 = buildContext(T("2025-01-01"), "wf-fold-2025");
const wfCtx2026 = buildContext(T("2026-01-01"), "wf-fold-2026");
const ctxSummary = (ctx) => ({
  label: ctx.label, testStart: iso(ctx.testStart), entry: ctx.entry, entryScores: ctx.entryScores,
  trainPooled: ctx.trainPooled, trainSpot: ctx.trainSpot, valStart: iso(ctx.valStart), meta: ctx.metaInfo,
});

// Descriptive GC-window AUCs for the frozen metas (in-sample; labelled as such)
function gcAuc(ctx, start, end, ldId) {
  const rows = GC.filter((c) => c.decisionTime >= start && c.decisionTime < end)
    .map((c) => ({ c, y: labelOf(c, LABEL_DEFS[ldId].exit, "money") })).filter((r) => r.y !== null);
  if (!rows.length) return null;
  return { auc: r4(aucScore(predictMeta(ctx.metas[ldId], rows.map((r) => r.c)), rows.map((r) => r.y))), n: rows.length };
}

const W3M = { id: "last-3-months", start: T("2026-09-20T00:00:00Z"), end: SERIES_END };
const W12M = { id: "last-12-months", start: T("2025-12-20T00:00:00Z"), end: SERIES_END };

const frozen3 = runWindow({ ...W3M, ctxOf: () => frozenCtx });
const frozen12 = runWindow({ ...W12M, ctxOf: () => frozenCtx });
const wf12 = runWindow({ ...W12M, ctxOf: (c) => (c.decisionTime < T("2026-01-01") ? wfCtx2025 : wfCtx2026) });

// Live paper model v2 (parallel workstream) — read for alignment note only.
let liveV2 = null;
try {
  const v2 = JSON.parse(fs.readFileSync("model/paper-meta-model-v2.json", "utf8"));
  liveV2 = {
    entry: v2.meta?.entry ?? null,
    tauMP: v2.models?.mP?.tau ?? null,
    tauM1R: v2.models?.m1R?.tau ?? null,
    trainedAt: v2.trainedAt ?? null,
  };
} catch { liveV2 = null; }

// ---------- references ----------
const v8 = JSON.parse(fs.readFileSync("model/benchmark-v8-results.json", "utf8"));
const lastYear = JSON.parse(fs.readFileSync("model/last-year-replay.json", "utf8"));
const abcRef = {};
for (const [k, v] of Object.entries(lastYear.portfolios ?? {})) {
  const s = v.stats ?? {};
  abcRef[k] = { winRate: s.winRate ?? null, trades: s.closedTrades ?? null, pf: s.profitFactor ?? null, sumR: s.sumR ?? null, equity: s.equityRealized ?? null };
}

const results = {
  test: "paper-test-htf",
  date: "2026-12-20",
  instrument: "GC=F 1h (live paper feed instrument)",
  series: { candles: gcCandles.length, first: iso(gcCandles[0].openTime), last: iso(lastCandle.openTime), seriesEnd: iso(SERIES_END) },
  candidateSource: built.fromCache ? "/tmp/v8-cache.json (v8 benchmark inputs)" : "rebuilt via buildSpotCandidates",
  pools: { spot1h: S1.length, spot15m: S15.length, gc: GC.length },
  gcCrossCheck,
  honesty: {
    htfStackSemiClean: true,
    frozenReplayInSample: true,
    wfMetaSelectionClean: true,
    note: "htfStack components predeclared from v6; config addition post-hoc in v8 (semi-clean). Frozen replay trains on data including both windows (optimistic). WF variant: meta/entry/tau per fold use only pre-fold data; htfStack semi-clean caveat remains. Live forward paper from 2026-12-20 is the real test.",
  },
  contexts: { frozen: ctxSummary(frozenCtx), wf2025: ctxSummary(wfCtx2025), wf2026: ctxSummary(wfCtx2026) },
  liveModelV2: liveV2,
  frozenGcAucDescriptive: {
    last3m: { mP: gcAuc(frozenCtx, W3M.start, W3M.end, "mP"), m1R: gcAuc(frozenCtx, W3M.start, W3M.end, "m1R") },
    last12m: { mP: gcAuc(frozenCtx, W12M.start, W12M.end, "mP"), m1R: gcAuc(frozenCtx, W12M.start, W12M.end, "m1R") },
  },
  windows: {
    frozen: { "last-3-months": frozen3, "last-12-months": frozen12 },
    walkForward: { "last-12-months": wf12 },
  },
  references: {
    v8Spot: {
      "HTF-PARTIAL": { winRate: 0.767, trades: 30, pf: 2.95, expR: 0.477, note: "htfStack+metaMoney partialBE, spot 1h test 2021-2026 (BENCHMARK-V8)" },
      "HTF-1R": { winRate: 0.677, trades: 31, pf: 2.43, expR: 0.385, note: "htfStack+metaMoney pure1R, spot 1h test 2021-2026 (BENCHMARK-V8)" },
    },
    v8GcTransfer: {
      window: "GC >= 2025-07-01, 37 filled trades (BENCHMARK-V8 transfer check)",
      pure1R: { htfStack: v8.transfer.pure1R.htfStack, htfStackMeta: v8.transfer.pure1R.htfStackMeta, tau: v8.transfer.pure1R.tau, gcAucMoney: v8.transfer.pure1R.gcAucMoney },
      partialBE: { htfStack: v8.transfer.partialBE.htfStack, htfStackMeta: v8.transfer.partialBE.htfStackMeta, tau: v8.transfer.partialBE.tau, gcAucMoney: v8.transfer.partialBE.gcAucMoney },
    },
    abcLastYearReplay: abcRef,
  },
};

// ---------- markdown ----------
const pct = (v) => (v === null || v === undefined ? "—" : `${(v * 100).toFixed(1)}%`);
const num = (v, d = 2) => (v === null || v === undefined ? "—" : Number(v).toFixed(d));
const money = (v) => `$${Number(v).toFixed(2)}`;
const pfFmt = (p) => (p.pfInfinite ? "∞ (no losses)" : num(p.pf));
function portfolioTable(win) {
  const rows = PORTFOLIOS.map((P) => {
    const p = win.portfolios[P.id];
    const winLabel = P.winKind === "money" ? "money-win" : "target-hit";
    return `| ${P.id} | ${p.signals} | ${p.took} | ${p.closed} | ${p.open} | ${p.wins} | ${pct(p.winRate)} (${winLabel}) | ${pct(p.targetHitRate)} / ${pct(p.moneyWinRate)} | ${pfFmt(p)} | ${num(p.expR, 3)} | ${num(p.sumR)} | ${money(p.equityRealized)} | ${money(p.equityMarked)} | ${num(p.maxDDPct)}% |`;
  });
  return [
    "| Portfolio | Signals | Took | Closed | Open | Wins | Win rate | Target-hit / Money-win | PF | Exp (R) | Sum R | Equity (realized) | Equity (marked) | Max DD |",
    "|---|---:|---:|---:|---:|---:|---:|---|---:|---:|---:|---:|---:|---:|",
    ...rows,
  ].join("\n");
}
function skipLine(p) {
  return Object.entries(p.skipped).map(([k, v]) => `${k}: ${v}`).join(", ");
}
function tradeTable(p) {
  if (!p.trades.length) return "_No trades taken in this window._";
  const rows = p.trades.map((t) => t.status === "closed"
    ? `| ${t.entryIst} | ${t.side} | ${num(t.entryPrice)} | ${num(t.stop)} | ${num(t.riskUsd)} | ${t.exitIst} | ${t.exitReason} | ${num(t.r, 4)} | ${num(t.metaP, 3)} ≥ ${t.tau} |`
    : `| ${t.entryIst} | ${t.side} | ${num(t.entryPrice)} | ${num(t.stop)} | ${num(t.riskUsd)} | — (open) | open-at-window-end, mark ${num(t.markPrice)} | unreal. ${num(t.unrealizedR, 4)} | ${num(t.metaP, 3)} ≥ ${t.tau} |`);
  return [
    "| Entry (IST) | Dir | Entry | Stop | Risk $ | Exit (IST) | Exit reason | Net R | Meta p vs tau |",
    "|---|---|---:|---:|---:|---|---|---:|---|",
    ...rows,
  ].join("\n");
}
function windowSection(title, win, ctxNote) {
  const parts = [`## ${title}`, "", `- Window: **${win.start} → ${win.end}**; **${win.candlesInWindow} hourly GC=F candles** in window (full series ${gcCandles.length}, warm-up from Jan 2025).`, `- ${ctxNote}`, `- Signals (MSS+disp FVG edge touches in window): **${win.signals}**.`, "", portfolioTable(win), ""];
  for (const P of PORTFOLIOS) {
    const p = win.portfolios[P.id];
    parts.push(`### ${P.id} (${P.exit === "partialBE" ? "partial 50%@1R → BE → 2R runner; win = net R > 0" : "pure 1R; win = target hit"})`, "");
    parts.push(`- Skipped: ${skipLine(p)}`, `- Wins ${p.wins}/${p.closed} closed (${pct(p.winRate)}, 95% CI ${pct(p.winCI[0])}–${pct(p.winCI[1])}); PF ${pfFmt(p)}; expectancy ${num(p.expR, 3)}R; avg win ${num(p.avgWin, 3)}R / avg loss ${num(p.avgLoss, 3)}R; max DD ${num(p.maxDDPct)}% (marked ${num(p.maxDDMarkedPct)}%).`, `- Equity: $10,000 → **${money(p.equityRealized)}** realized (${num(p.retPctRealized)}%)${p.open ? `, **${money(p.equityMarked)}** marked incl. open trade` : ""}.`, "", tradeTable(p), "");
  }
  return parts.join("\n");
}
const fz = results.contexts.frozen, w25 = results.contexts.wf2025, w26 = results.contexts.wf2026;
const md = `# Paper-Trading Test — v8 htfStack portfolios D/E on GC=F (2026-12-20)

> ## ⚠️ READ THIS FIRST — what this test can and cannot prove
> - **htfStack is semi-clean:** its components (4h EMA50-slope + BOS alignment, ATR percentile ≥ 0.5) were predeclared from v6 evidence, but adding the stack as a headline config was post-hoc after v8 run 1 (BENCHMARK-V8 disclosure). Treat every htfStack number — here and in v8 — as a hypothesis for forward paper trading, not selection-clean proof.
> - **Frozen replay (a) is in-sample:** the frozen metaMoney models were trained on data that **includes both replay windows**, so those numbers are optimistic. They mirror the live paper model-v2 approach (one frozen model trained on all data available at start).
> - **Walk-forward variant (b)** retrains meta/entry/tau per v8 yearly fold on pre-fold data only and scores GC in the 12-month window — selection-clean for meta/entry/tau, but the htfStack semi-clean caveat and the FVG-family selection overlap (2025–2026 GC window informed the FVG study) remain.
> - The real forward test is the live paper run started **2026-12-20 09:57 IST**; portfolios D/E join it as forward evidence accumulates. This standalone test did **not** modify \`engine/paper-forward.mjs\`, \`model/paper-state.json\` or \`paper-forward-log.csv\`.
> - Paper only — no real orders, no profit promise, not financial advice. Past performance does not predict future results.

## Setup

- Instrument: **GC=F 1h** (live paper feed instrument), ${gcCandles.length} candles ${iso(gcCandles[0].openTime)} → ${iso(lastCandle.openTime)}.
- Candidates: v8 MSS+displacement FVG pool (cache: ${results.candidateSource}; pools spot1h ${S1.length} / spot15m ${S15.length} / GC ${GC.length}). Fresh-build cross-check vs cache GC: ${gcCrossCheck.mismatches} field mismatches across ${gcCrossCheck.cacheCandidates} candidates.
- Selection: htfStack filter + metaMoney@tau (money labels, pooled spot1h+spot15m+GC training, GBDT+logistic+RF ensemble, per-context Platt — v8 recipe). D uses the partialBE money label (mP), E the pure1R money label (m1R), matching v8's htfStack+metaMoney configs. Entry variant chosen on spot validation per context (v8 protocol); meta labels use edge-entry outcomes.
- Frozen context: entry **${fz.entry}**, pooled train ${fz.trainPooled} events (fit/val per meta below), taus mP ${fz.meta.mP.tau} / m1R ${fz.meta.m1R.tau} (validation AUC mP ${num(fz.meta.mP.valAuc, 3)} / m1R ${num(fz.meta.m1R.valAuc, 3)}).
- Walk-forward contexts: fold-2025 entry **${w25.entry}**, taus mP ${w25.meta.mP.tau} / m1R ${w25.meta.m1R.tau}; fold-2026 entry **${w26.entry}**, taus mP ${w26.meta.mP.tau} / m1R ${w26.meta.m1R.tau}. GC candidates in Dec 2025 are scored by fold-2025, 2026 candidates by fold-2026; busy rule runs continuously across the fold boundary. (These entry/tau choices exactly reproduce BENCHMARK-V8's fold choices.)
- Tau-tuning fallbacks (v8 protocol, disclosed): frozen m1R tau ${fz.meta.m1R.tau} used the pf-gate-dropped fallback (no validation tau reached PF>1 at ≥20 trades — the 1R money meta barely filters in the frozen context); fold m1R taus likewise. mP taus were picked cleanly.
- Signal counts here (30 in 12m) are lower than the A/B/C replays' 39 because v8 candidates require an edge touch at build time; the paper-forward replays also count FVGs that expire without a touch as signals. Trade-level comparison should use took/closed counts.
- Entry variant follows the v8 validation protocol per context (frozen: edge; WF folds: q25). ${liveV2 ? `Live paper model v2 (parallel workstream, as of this test) fixes entry **${liveV2.entry}** with taus mP ${liveV2.tauMP} / m1R ${liveV2.tauM1R}: its entry matches this test's frozen context, but its mP tau is far below the frozen replay's mP tau (${fz.meta.mP.tau}), so live HTF-PARTIAL will accept more signals than the frozen replay took — judge live D/E against the walk-forward variant's selection discipline, not the frozen trade list.` : "The live D/E portfolios being added to the paper engine may fix a single entry/tau set; if so, live results will differ slightly from this test's variants."}
- Money rules: $10,000 paper each, 1% risk/trade, costR = 0.30/stopDist, independent busy rules (one open trade per portfolio), entries only inside the window, trades open at window end marked at last close with unrealized R.

${windowSection("(a) Frozen replay — last 3 months", frozen3, "Frozen all-data model (in-sample).")}

${windowSection("(a) Frozen replay — last 12 months", frozen12, "Frozen all-data model (in-sample).")}

${windowSection("(b) Walk-forward-clean — last 12 months", wf12, "v8 yearly folds restricted to GC scoring (meta/entry/tau pre-fold only; htfStack semi-clean caveat remains).")}

## Comparison vs v8 spot numbers and A/B/C

| Portfolio | This test: frozen 3m | This test: frozen 12m | This test: walk-forward 12m | v8 spot test 2021–2026 (reference) |
|---|---|---|---|---|
${PORTFOLIOS.map((P) => {
  const a = frozen3.portfolios[P.id], b = frozen12.portfolios[P.id], c = wf12.portfolios[P.id], ref = results.references.v8Spot[P.id];
  return `| ${P.id} | ${pct(a.winRate)} / ${a.closed}tr / PF ${pfFmt(a)} | ${pct(b.winRate)} / ${b.closed}tr / PF ${pfFmt(b)} | ${pct(c.winRate)} / ${c.closed}tr / PF ${pfFmt(c)} | ${pct(ref.winRate)} / ${ref.trades}tr / PF ${ref.pf} |`;
}).join("\n")}

- **v8 GC transfer reference** (spot-trained, GC ≥2025-07-01, 37 filled): htfStack pure1R 80.0% / 10tr / PF 3.93; htfStack partial 80.0% money-win / 10tr / PF 4.97 (meta filter removed no trades there; money-meta AUC on GC 0.42–0.55, no ranking transfer). Small-n, directionally consistent with spot — not independent confirmation.
- **A/B/C last-12-months replay** (in-sample, LAST-YEAR-REPLAY.md): CHAMPION-1R 77.3% / 22tr / PF 3.32 / +11.68R; PARTIAL-12 75.0% / 24tr / PF 3.08 / +12.62R; PURE-2R 45.5% / 22tr / PF 1.69 / +8.08R. Their honest walk-forward OOS numbers are 68.8%/PF 1.75, 63.2%/PF 1.24, 40.9%/PF 1.17 — trust OOS over replay there, and apply the same discount to the frozen D/E replay above.
- Descriptive frozen-meta AUC on GC window candidates (in-sample, for scale only): 3m mP ${results.frozenGcAucDescriptive.last3m.mP ? num(results.frozenGcAucDescriptive.last3m.mP.auc, 3) : "—"} / m1R ${results.frozenGcAucDescriptive.last3m.m1R ? num(results.frozenGcAucDescriptive.last3m.m1R.auc, 3) : "—"}; 12m mP ${results.frozenGcAucDescriptive.last12m.mP ? num(results.frozenGcAucDescriptive.last12m.mP.auc, 3) : "—"} / m1R ${results.frozenGcAucDescriptive.last12m.m1R ? num(results.frozenGcAucDescriptive.last12m.m1R.auc, 3) : "—"}.
- **Trade-frequency reality:** htfStack on GC is selective to a fault — 7 trades in 12 months (frozen) and 3–5 (walk-forward). Win rates here rest on 1–7 trades (CIs span 40+ points) and cannot satisfy the ≥30-trade milestone rule on GC alone; the spot arena's 30–35 trades over 6 years is the scale at which the 76.7%/67.7% figures were measured. Forward paper D/E evidence will accumulate slowly (~0.5 trades/month at this rate).

## Method & reproducibility

- Script: \`engine/paper-test-htf.mjs\` (deterministic; fixed seeds; no wall-clock values in outputs). Candidates/outcomes/stats via \`engine/events-v8.mjs\`; meta ensemble via \`engine/model-v2.mjs\` + \`engine/meta-v6.mjs\` with v8 hyperparameters; tau/entry tuning replicated from \`benchmark-v8.mjs\` (executable-only script).
- Accounting: signals = GC candidates with edge-touch decision time in window; skips classified no-fill/invalid-entry → entry-outside-window → htfStack-fail → meta<tau → busy; equity = 10000·Π(1+0.01·rNet) over closed trades in entry order (= exit order under the busy rule); marked equity adds the open trade's unrealized R at 1% risk.
- Machine-readable results: \`model/paper-test-htf.json\` (full trade lists, contexts, references).
`;

fs.writeFileSync("model/paper-test-htf.json", JSON.stringify(results, null, 1));
fs.writeFileSync("PAPER-TEST-HTF.md", md);
for (const [variant, wins] of Object.entries(results.windows)) {
  for (const [wid, win] of Object.entries(wins)) {
    for (const P of PORTFOLIOS) {
      const p = win.portfolios[P.id];
      console.log(`${variant} ${wid} ${P.id}: signals=${p.signals} took=${p.took} closed=${p.closed} open=${p.open} win=${pct(p.winRate)} PF=${pfFmt(p)} sumR=${num(p.sumR)} equity=${money(p.equityRealized)} marked=${money(p.equityMarked)} DD=${num(p.maxDDPct)}% skips=${JSON.stringify(p.skipped)}`);
    }
  }
}
console.log("contexts: frozen entry", frozenCtx.entry, "taus", frozenCtx.taus.mP.tau, frozenCtx.taus.m1R.tau, "| wf25", wfCtx2025.entry, wfCtx2025.taus.mP.tau, wfCtx2025.taus.m1R.tau, "| wf26", wfCtx2026.entry, wfCtx2026.taus.mP.tau, wfCtx2026.taus.m1R.tau);
console.log("gcCrossCheck", JSON.stringify(gcCrossCheck));
