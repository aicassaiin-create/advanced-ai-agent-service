// v10 FREQUENCY-STACKED portfolio engine: independent 1h signal streams
// (v4/v6/v8 recipes) combined into ONE account with dedupe, stream
// priority and concurrency caps, targeting Siddarth's 150-200
// trades/year band with most trades winning.
//
// Streams (all spot XAUUSD 1h primary arena, spread 0.30 USD/oz):
//   S1 htfStack+metaMoney PARTIAL (50%@1R -> BE -> 2R runner)
//   S2 htfStack+metaMoney pure 1R
//   S3 htfStack pure 2R
//   S4 Champion-1R (MSS+disp + pooled meta @tau, v4.1 recipe)
//   S5 Greedy pure2R filtersOnly (v8 best product)
//   S6 ICT-2022 A-chain CE+OB 1.5R (FVG study; small-n, flagged)
//   S7 OB-retest killzone 2R (ICT-XAU strategy C)
//   S8 Unfiltered MSS+disp pure 1R base (frequency filler)
//
// Meta helpers, filters, tau tuning and greedy stack selection are
// copied from benchmark-v8.mjs (same protocol: expanding yearly folds,
// purge by label end, 70/30 fit/validation split, Platt on validation,
// validation-only choices) so v10 stream components are identical to
// the v8 configs they stack.
//
// Portfolio mechanics (fixed before evaluation):
//   - Dedupe: same-direction entries within 2 candles across streams
//     (or the same underlying candidate in several streams) collapse to
//     ONE trade, attributed to the highest-priority stream in the
//     cluster. Priority modes: "fixed" (S1>S2>...>S8) or "prob"
//     (highest pooled target-2R meta probability; nulls last).
//   - Concurrency (a) max 1 open trade total; (b) max 2 concurrent
//     with per-stream busy rules; (c) independent streams (own busy
//     only) with portfolio risk cap 2% concurrent (1% risk/trade, so
//     at most 2 concurrent under uniform sizing — (b) and (c) then
//     coincide numerically; both implemented faithfully).
//   - Busy semantics match v8: a trade occupies [entryTime, exitTime];
//     a new entry at time t is blocked while an open trade has
//     exitTime >= t (v8: entryTime <= busyUntil skips).
//   - Win = net R > 0 after spread (money win; the only definition
//     that spans mixed exit geometries). Target-hit reported per
//     stream where the geometry defines it.
//   - Equity compounds in exit-time order (realized P&L order).
//
// Paper trading only. Not financial advice.

import { buildFvgContext, entryTouchIdx } from "./fvg-v5.mjs";
import { prepare, generateSetups } from "./ict-xau.mjs";
import {
  bracketSpread, outcomeOf, statsV8, htfStackPass,
  SPREAD_PRIMARY, V8_TIME_STOP,
} from "./events-v8.mjs";
import { trainGBDT, predictGBDT, plattFit, plattApply, brierScore } from "./model-v2.mjs";
import { trainLogisticV6, predictLogisticV6, trainRF, predictRF, aucScore } from "./meta-v6.mjs";

export const STREAM_RANK = ["S1", "S2", "S3", "S4", "S5", "S6", "S7", "S8"];
export const STREAM_INFO = {
  S1: { name: "htfStack+metaMoney PARTIAL", exit: "partialBE", meta: "mP", htf: true },
  S2: { name: "htfStack+metaMoney 1R", exit: "pure1R", meta: "m1R", htf: true },
  S3: { name: "htfStack pure 2R", exit: "pure2R", meta: null, htf: true },
  S4: { name: "Champion-1R (pooled meta @tau)", exit: "pure1R", meta: "m1R", htf: false },
  S5: { name: "Greedy pure2R filtersOnly", exit: "pure2R", meta: null, htf: false },
  S6: { name: "ICT-2022 A-chain CE+OB 1.5R", exit: "pure15R", meta: null, htf: false },
  S7: { name: "OB-retest killzone 2R", exit: "pure2R", meta: null, htf: false },
  S8: { name: "Unfiltered MSS+disp 1R base", exit: "pure1R", meta: null, htf: false },
};
export const META_STREAMS = ["S1", "S2", "S4"];
export const CANDLE_MS_1H = 3600000;
export const DEDUPE_CANDLES = 2;

// ---------- meta helpers (copied from benchmark-v8.mjs) ----------
export function labelOf(cand, exitKey, kind) {
  const o = outcomeOf(cand, "edge", exitKey);
  if (!o) return null;
  if (kind === "target") return o.targetHit ? 1 : 0;
  return o.r > 0 ? 1 : 0;
}
export const LABEL_DEFS_V10 = [
  { id: "t2R", exit: "pure2R", kind: "target" },
  { id: "m2R", exit: "pure2R", kind: "money" },
  { id: "t1R", exit: "pure1R", kind: "target" },
  { id: "m1R", exit: "pure1R", kind: "money" },
  { id: "mP", exit: "partialBE", kind: "money" },
];

const GBDT_CFG = { trees: 180, maxDepth: 2, lr: 0.05, minLeaf: 15, maxFeatures: 16, subsample: 0.85, lambda: 1.0 };
export function trainEnsemble(X, y, seed = 42) {
  const gbdt = trainGBDT(X, y, { ...GBDT_CFG, seed });
  const logi = trainLogisticV6(X, y, {});
  const rf = trainRF(X, y, { trees: 200, maxDepth: 6, minLeaf: 5, seed });
  return { gbdt, logi, rf };
}
export function predictEnsemble(model, X) {
  const a = predictGBDT(model.gbdt, X), b = predictLogisticV6(model.logi, X), c = predictRF(model.rf, X);
  return X.map((_, i) => (a[i] + b[i] + c[i]) / 3);
}
function predictParts(model, X) {
  return { gbdt: predictGBDT(model.gbdt, X), logi: predictLogisticV6(model.logi, X), rf: predictRF(model.rf, X) };
}

export function splitTrainVal(pool, testStart) {
  const train = pool.filter((c) => c.labelEndTime <= testStart && labelOf(c, "pure2R", "target") !== null);
  train.sort((a, b) => a.decisionTime - b.decisionTime);
  const cut = Math.floor(train.length * 0.7);
  const valStart = train.length ? train[cut].decisionTime : testStart;
  const fit = train.filter((c) => c.labelEndTime <= valStart);
  const val = train.filter((c) => c.decisionTime >= valStart);
  return { train, fit, val, valStart };
}

export function trainMetaForLabel(fit, val, labelDef, seed = 42) {
  const mk = (set) => set.map((c) => ({ c, y: labelOf(c, labelDef.exit, labelDef.kind) })).filter((r) => r.y !== null);
  const fitRows = mk(fit), valRows = mk(val);
  if (fitRows.length < 30 || valRows.length < 10) return null;
  const X = fitRows.map((r) => r.c.x), y = fitRows.map((r) => r.y);
  const model = trainEnsemble(X, y, seed);
  const valRaw = predictEnsemble(model, valRows.map((r) => r.c.x));
  const valY = valRows.map((r) => r.y);
  const platt = plattFit(valRaw, valY);
  const valCal = plattApply(platt, valRaw);
  const parts = predictParts(model, valRows.map((r) => r.c.x));
  return {
    model, platt,
    valAuc: aucScore(valCal, valY),
    valAucParts: { gbdt: aucScore(parts.gbdt, valY), logi: aucScore(parts.logi, valY), rf: aucScore(parts.rf, valY) },
    valBrier: brierScore(valCal, valY),
    valMeanP: valCal.reduce((s, v) => s + v, 0) / valCal.length,
    valBaseRate: valY.reduce((s, v) => s + v, 0) / valY.length,
    fitCount: fitRows.length, valCount: valRows.length,
  };
}
export function predictMeta(meta, cands) {
  if (!meta) return cands.map(() => null);
  return plattApply(meta.platt, predictEnsemble(meta.model, cands.map((c) => c.x)));
}

// ---------- filters (copied from benchmark-v8.mjs FILTERS_V8) ----------
const stopDistUsd = (c) => c.entries.edge?.outcomes?.pure1R?.risk ?? null;
export const FILTERS_V10 = [
  { id: "htfEma", name: "4h EMA50-slope aligned", fn: (c) => c.feat.htfAligned === 1 },
  { id: "htfCombo", name: "HTF EMA + BOS aligned", fn: (c) => c.feat.htfAligned === 1 && c.feat.htfBosAligned === 1 },
  { id: "dailyAlign", name: "Daily EMA50-slope aligned", fn: (c) => c.feat.dailyAligned === 1 },
  { id: "atrHi", name: "ATR percentile >= 0.5", fn: (c) => c.feat.atrPctile >= 0.5 },
  { id: "disp2", name: "Displacement >= 2 ATR", fn: (c) => c.feat.dispAtrMult >= 2 },
  { id: "sizeMid", name: "FVG size 0.25-1 ATR", fn: (c) => c.feat.sizeAtr >= 0.25 && c.feat.sizeAtr <= 1 },
  { id: "sizeBig", name: "FVG size >= 0.5 ATR", fn: (c) => c.feat.sizeAtr >= 0.5 },
  { id: "ob", name: "Order-block overlap", fn: (c) => c.feat.obOverlap === 1 },
  { id: "sweepSess", name: "Session-pool sweep before", fn: (c) => c.feat.sweepSession === 1 },
  { id: "chainDisc", name: "ICT-A chain discount", fn: (c) => c.feat.chainDisc === 1 },
  { id: "roomPool2", name: "Pool room >= 2R", fn: (c) => c.feat.roomPoolR >= 2 },
  { id: "roomSwing2", name: "Swing room >= 2R", fn: (c) => c.feat.roomSwingR >= 2 },
  { id: "sessLN", name: "London KZ or NY AM touch", fn: (c) => c.feat.sessLondon === 1 || c.feat.sessNy === 1 },
  { id: "sessNoAsia", name: "Touch outside Asian session", fn: (c) => c.feat.sessAsian === 0 },
  { id: "volExp", name: "Vol expansion >= 1.1", fn: (c) => c.feat.volExp >= 1.1 },
  { id: "newsFree", name: "No CPI/NFP/FOMC +-30m at entry", fn: (c) => c.feat.newsExposed === 0 },
  { id: "minStop3x", name: "Stop distance >= 3x spread (0.90 USD)", fn: (c) => { const s = stopDistUsd(c); return s !== null && s >= 3 * SPREAD_PRIMARY; } },
  { id: "ceDepth", name: "Touch reached CE depth", fn: (c) => c.feat.reachedCE === 1 },
  { id: "trendStr", name: "Trend strength aligned > 0", fn: (c) => c.feat.trendStrength > 0 },
];
export const filterByIdV10 = Object.fromEntries(FILTERS_V10.map((f) => [f.id, f]));

// ---------- single-stream portfolio (v8 portfolioV8 equivalent, local) ----------
export function portfolioSingle(candidates, takeFn, entryKey, exitKey, { spread = SPREAD_PRIMARY } = {}) {
  const rows = [];
  for (const c of candidates) {
    const o = outcomeOf(c, entryKey, exitKey, spread);
    if (o) rows.push({ cand: c, o });
  }
  rows.sort((a, b) => a.o.entryTime - b.o.entryTime || a.cand.decisionTime - b.cand.decisionTime);
  const trades = [];
  let busyUntil = -Infinity;
  for (const { cand, o } of rows) {
    if (o.entryTime <= busyUntil) continue;
    if (!takeFn(cand, o)) continue;
    trades.push({ cand, o });
    busyUntil = o.exitTime;
  }
  return trades;
}
function winOf(stats, exit) {
  return exit === "partialBE" ? stats.moneyRate : stats.targetRate;
}
function runConfig(cands, { entry, exit, take }) {
  const trades = portfolioSingle(cands, take, entry, exit);
  return { trades, stats: statsV8(trades) };
}

export function tuneTau(valCands, scores, { entry, exit, objective = "win", minTrades = 20 }) {
  const scored = valCands.map((c, i) => ({ c, p: scores[i] })).filter((s) => s.p !== null && s.p !== undefined);
  const scoreMap = new Map(scored.map((s) => [s.c, s.p]));
  const taus = [];
  for (let v = 0.05; v <= 0.901; v += 0.025) taus.push(Number(v.toFixed(3)));
  const evalTau = (tau) => {
    const take = (c) => { const p = scoreMap.get(c); return p !== undefined && p >= tau; };
    const { stats } = runConfig(valCands, { entry, exit, take });
    return { tau, stats };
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

export function greedyFilters(valCands, { entry, exit, minTrades = 25, maxFilters = 4 }) {
  const evalSet = (ids) => {
    const take = (c) => ids.every((id) => filterByIdV10[id].fn(c));
    return runConfig(valCands, { entry, exit, take }).stats;
  };
  let current = [], curStats = evalSet([]);
  const trace = [{ filters: [], win: winOf(curStats, exit), trades: curStats.trades, pf: curStats.pf, expR: curStats.expR }];
  for (let step = 0; step < maxFilters; step++) {
    let bestAdd = null;
    for (const f of FILTERS_V10) {
      if (current.includes(f.id)) continue;
      const st = evalSet([...current, f.id]);
      if (st.trades < minTrades) continue;
      const key = winOf(st, exit);
      const curKey = winOf(curStats, exit);
      const improves = (st.pf > 1 && !(curStats.pf > 1)) || (key > curKey + 0.005 && st.expR >= curStats.expR - 0.02);
      if (!improves) continue;
      if (!bestAdd || key > bestAdd.key || (key === bestAdd.key && st.expR > bestAdd.stats.expR)) bestAdd = { id: f.id, stats: st, key };
    }
    if (!bestAdd) break;
    current = [...current, bestAdd.id];
    curStats = bestAdd.stats;
    trace.push({ filters: [...current], win: winOf(curStats, exit), trades: curStats.trades, pf: curStats.pf, expR: curStats.expR });
  }
  return { filters: current, stats: curStats, trace };
}

// ---------- signal builders ----------
// Signal: { stream, id, candId, side, decisionTime, entryTime, entryIdx,
//   exitTime, exitIdx, labelEndTime, p (meta prob for the stream's own
//   label, or null), pRank (pooled target-2R prob for priority ranking,
//   or null), o: {r, grossR, risk, win, targetHit, reason, entryTime,
//   exitTime, entryIdx, exitIdx} }
function normOutcome(o) {
  return {
    r: o.r, grossR: o.grossR, risk: o.risk, win: o.r > 0, targetHit: o.targetHit,
    reason: o.reason, entryTime: o.entryTime, exitTime: o.exitTime,
    entryIdx: o.entryIdx, exitIdx: o.exitIdx,
  };
}

// FVG-family streams S1-S5, S8 from v8 candidates.
// scores: { mP: Map(cand->p), m1R: Map, t2R: Map } (pooled metas).
// greedyIds: per-fold greedy filter ids for pure2R (S5).
export function fvgStreamSignals(candidates, { entry, scores, greedyIds }) {
  const out = [];
  const passesGreedy = (c) => greedyIds.every((id) => filterByIdV10[id].fn(c));
  for (const c of candidates) {
    const htf = htfStackPass(c.feat);
    const pRank = scores.t2R?.get(c) ?? null;
    const mk = (stream, exitKey, p) => {
      const o = outcomeOf(c, entry, exitKey);
      if (!o) return;
      out.push({
        stream, id: `${stream}:${c.id}`, candId: c.id, side: c.side,
        decisionTime: c.decisionTime, entryTime: o.entryTime, entryIdx: o.entryIdx,
        exitTime: o.exitTime, exitIdx: o.exitIdx, labelEndTime: c.labelEndTime,
        p, pRank, o: normOutcome(o),
      });
    };
    if (htf) {
      mk("S1", "partialBE", scores.mP?.get(c) ?? null);
      mk("S2", "pure1R", scores.m1R?.get(c) ?? null);
      mk("S3", "pure2R", null);
    }
    mk("S4", "pure1R", scores.m1R?.get(c) ?? null);
    if (passesGreedy(c)) mk("S5", "pure2R", null);
    mk("S8", "pure1R", null);
  }
  return out;
}

// S6: ICT-2022 A-chain CE+OB 1.5R (FVG study recipe: sweep chain +
// MSS + displacement + leg-discount, OB overlap, CE entry within 12,
// stop beyond sweep extreme, 1.5R target, time stop 24). Costs use
// the v8 spread model (0.30 USD/oz) for arena consistency; the
// original study used GC futures costs (0.04%/side) on GC.
export function aChainSignals(candles, { asset = "XAU", spread = SPREAD_PRIMARY } = {}) {
  const fctx = buildFvgContext(candles, { dispK: 1.5, maxGapMs: 2 * 3600000 });
  const { atrArr, fvgs } = fctx;
  const out = [];
  const acc = { chainFvgs: 0, noTouch: 0, invalid: 0, signals: 0 };
  for (const f of fvgs) {
    if (f.sizeAtr < 0.1) continue;
    if (!(f.sweepBefore && f.mssLinked && f.displacement)) continue;
    if (f.chainDiscount !== true) continue;
    if (!f.obOverlap) continue;
    acc.chainFvgs++;
    const touch = entryTouchIdx(candles, f, "ce", 12);
    if (touch === null) { acc.noTouch++; continue; }
    const entryIdx = touch + 1;
    if (entryIdx + V8_TIME_STOP >= candles.length) { acc.invalid++; continue; }
    const a = atrArr[touch] || f.atr;
    let stopPrice = f.side === 1 ? f.lo - 0.1 * a : f.hi + 0.1 * a;
    if (f.sweepExtreme !== null && f.sweepExtreme !== undefined) {
      stopPrice = f.side === 1 ? Math.min(stopPrice, f.sweepExtreme - 0.1 * a) : Math.max(stopPrice, f.sweepExtreme + 0.1 * a);
    }
    const t = bracketSpread(candles, { entryIdx, side: f.side, stopPrice, targetR: 1.5, timeStop: V8_TIME_STOP, spread, minRisk: 0.3 * a });
    if (!t) { acc.invalid++; continue; }
    const labelEndIdx = Math.min(candles.length - 1, entryIdx + V8_TIME_STOP);
    out.push({
      stream: "S6", id: `S6:${asset}-ACH-${f.idx}-${f.side}`, candId: `${asset}-1h-FVG8-${f.idx}-${f.side}`,
      side: f.side, decisionTime: candles[touch].openTime,
      entryTime: candles[entryIdx].openTime, entryIdx,
      exitTime: candles[t.exitIdx].openTime, exitIdx: t.exitIdx,
      labelEndTime: candles[labelEndIdx].openTime + CANDLE_MS_1H,
      p: null, pRank: null,
      o: normOutcome({ ...t, entryTime: candles[entryIdx].openTime, exitTime: candles[t.exitIdx].openTime }),
    });
    acc.signals++;
  }
  out.sort((x, y) => x.entryTime - y.entryTime);
  return { signals: out, accounting: acc };
}

// S7: OB-retest killzone 2R (ICT-XAU strategy C: displacement BOS,
// order-block zone, killzone filter on, zone touch within 12 -> next
// open, stop beyond OB edge + 0.1 ATR, 2R target, time stop 24).
// Execution mirrors ict-xau executeTrades; costs use the v8 spread
// model instead of the original 0.04%/side.
export function obRetestSignals(candles, { asset = "XAU", spread = SPREAD_PRIMARY } = {}) {
  const ctx = prepare(candles, { dispK: 1.5, fvgMinAtr: 0.1, fractalN: 2 });
  const setups = generateSetups(ctx, "C", { killzoneFilter: true, targetMode: "2R" });
  const out = [];
  const acc = { setups: setups.length, noTouch: 0, invalid: 0, signals: 0 };
  for (const s of setups) {
    const side = s.side === "long" ? 1 : -1;
    let entryIdx = -1;
    for (let t = s.signalIdx + 1; t <= Math.min(candles.length - 2, s.signalIdx + 12); t++) {
      const c = candles[t];
      const touched = side === 1 ? c.low <= s.zoneHi : c.high >= s.zoneLo;
      if (touched) { entryIdx = t + 1; break; }
    }
    if (entryIdx < 0 || entryIdx + V8_TIME_STOP >= candles.length) { acc.noTouch++; continue; }
    const t = bracketSpread(candles, { entryIdx, side, stopPrice: s.stop, targetR: 2, timeStop: V8_TIME_STOP, spread, minRisk: 0 });
    if (!t) { acc.invalid++; continue; }
    const labelEndIdx = Math.min(candles.length - 1, entryIdx + V8_TIME_STOP);
    out.push({
      stream: "S7", id: `S7:${asset}-OB-${s.signalIdx}-${side}`, candId: null,
      side, decisionTime: candles[s.signalIdx].openTime,
      entryTime: candles[entryIdx].openTime, entryIdx,
      exitTime: candles[t.exitIdx].openTime, exitIdx: t.exitIdx,
      labelEndTime: candles[labelEndIdx].openTime + CANDLE_MS_1H,
      p: null, pRank: null,
      o: normOutcome({ ...t, entryTime: candles[entryIdx].openTime, exitTime: candles[t.exitIdx].openTime }),
    });
    acc.signals++;
  }
  out.sort((x, y) => x.entryTime - y.entryTime);
  return { signals: out, accounting: acc };
}

// ---------- stack engine ----------
const rankOf = (s) => STREAM_RANK.indexOf(s.stream);

// Dedupe: cluster same-direction entries within DEDUPE_CANDLES of the
// cluster anchor when they come from different streams or share a
// candidate; each cluster contributes one representative chosen by
// priority mode. Same-stream distinct candidates never dedupe.
export function dedupeSignals(signals, priority = "fixed") {
  const sorted = [...signals].sort((a, b) => a.entryTime - b.entryTime || rankOf(a) - rankOf(b));
  const clusters = [];
  for (const s of sorted) {
    let joined = null;
    for (const cl of clusters) {
      if (cl.side !== s.side) continue;
      if (Math.abs(s.entryIdx - cl.anchorIdx) > DEDUPE_CANDLES) continue;
      const crossStream = cl.members.some((m) => m.stream !== s.stream);
      const sameCand = s.candId !== null && cl.members.some((m) => m.candId === s.candId);
      if (crossStream || sameCand) { joined = cl; break; }
    }
    if (joined) joined.members.push(s);
    else clusters.push({ side: s.side, anchorIdx: s.entryIdx, members: [s] });
  }
  const reps = [];
  let deduped = 0;
  for (const cl of clusters) {
    deduped += cl.members.length - 1;
    let rep;
    if (priority === "prob") {
      rep = [...cl.members].sort((a, b) => ((b.pRank ?? -1) - (a.pRank ?? -1)) || (rankOf(a) - rankOf(b)) || (a.entryTime - b.entryTime))[0];
    } else {
      rep = [...cl.members].sort((a, b) => (rankOf(a) - rankOf(b)) || (a.entryTime - b.entryTime))[0];
    }
    reps.push({ ...rep, clusterSize: cl.members.length, clusterStreams: [...new Set(cl.members.map((m) => m.stream))] });
  }
  reps.sort((a, b) => a.entryTime - b.entryTime || rankOf(a) - rankOf(b));
  return { reps, deduped };
}

function isOpenAt(trade, t) {
  return trade.entryTime <= t && trade.exitTime >= t;
}

// Run one stack configuration over a signal list.
// config: { streams: [ids], taus: {S1,S2,S4}, concurrency: "a"|"b"|"c",
//           priority: "fixed"|"prob", riskFrac: 0.01, riskCap: 0.02 }
export function runStack(signals, config) {
  const { streams, taus = {}, concurrency = "b", priority = "fixed", riskFrac = 0.01, riskCap = 0.02 } = config;
  const streamSet = new Set(streams);
  const eligible = signals.filter((s) => {
    if (!streamSet.has(s.stream)) return false;
    if (META_STREAMS.includes(s.stream)) {
      const tau = taus[s.stream];
      if (tau === undefined || tau === null) return false;
      return s.p !== null && s.p >= tau;
    }
    return true;
  });
  const { reps, deduped } = dedupeSignals(eligible, priority);
  const trades = [];
  let skippedConcurrency = 0;
  for (const s of reps) {
    const t = s.entryTime;
    const open = trades.filter((tr) => isOpenAt(tr, t));
    let ok = false;
    if (concurrency === "a") {
      ok = open.length === 0;
    } else if (concurrency === "b") {
      ok = open.length < 2 && !open.some((tr) => tr.stream === s.stream);
    } else { // "c": own busy + risk cap
      const openRisk = open.reduce((sum, tr) => sum + tr.riskFrac, 0);
      ok = !open.some((tr) => tr.stream === s.stream) && openRisk + riskFrac <= riskCap + 1e-12;
    }
    if (!ok) { skippedConcurrency++; continue; }
    trades.push({ ...s, riskFrac });
  }
  trades.sort((a, b) => a.exitTime - b.exitTime || a.entryTime - b.entryTime);
  return { trades, deduped, skippedConcurrency, eligible: eligible.length };
}

// Portfolio stats: statsV8 shape (win = money win; targetHit blended
// only as a descriptive field) + frequency + per-stream breakdown.
export function statsStack(trades, { years = null } = {}) {
  const shaped = trades.map((t) => ({ o: t.o }));
  const st = statsV8(shaped);
  const perStream = {};
  for (const id of STREAM_RANK) {
    const sub = trades.filter((t) => t.stream === id);
    if (!sub.length) continue;
    const s = statsV8(sub.map((t) => ({ o: t.o })));
    perStream[id] = {
      trades: s.trades, moneyWins: s.moneyWins, moneyRate: s.moneyRate,
      targetRate: s.targetRate, pf: s.pf, expR: s.expR,
      sumR: sub.reduce((sum, t) => sum + t.o.r, 0),
    };
  }
  return {
    ...st,
    winRate: st.moneyRate, winCI: st.moneyCI,
    sumR: trades.reduce((sum, t) => sum + t.o.r, 0),
    tradesPerYear: years ? st.trades / years : null,
    perStream,
  };
}

// Standalone per-stream equity curves on a daily grid (own busy rule,
// 1% risk) for correlation analysis. Returns {days, curves}.
export function streamEquityCurves(signalsByStream, { startMs, endMs }) {
  const dayMs = 86400000;
  const days = [];
  for (let d = Math.floor(startMs / dayMs) * dayMs; d <= endMs; d += dayMs) days.push(d);
  const curves = {};
  for (const [stream, sigs] of Object.entries(signalsByStream)) {
    const sorted = [...sigs].sort((a, b) => a.entryTime - b.entryTime);
    const trades = [];
    let busyUntil = -Infinity;
    for (const s of sorted) {
      if (s.entryTime <= busyUntil) continue;
      trades.push(s);
      busyUntil = s.exitTime;
    }
    trades.sort((a, b) => a.exitTime - b.exitTime);
    const curve = [];
    let eq = 1, ti = 0;
    for (const d of days) {
      while (ti < trades.length && trades[ti].exitTime < d + dayMs) { eq *= 1 + 0.01 * trades[ti].o.r; ti++; }
      curve.push(eq);
    }
    curves[stream] = curve;
  }
  return { days, curves };
}

export function pearson(xs, ys) {
  const n = Math.min(xs.length, ys.length);
  if (n < 3) return null;
  const mx = xs.slice(0, n).reduce((s, v) => s + v, 0) / n;
  const my = ys.slice(0, n).reduce((s, v) => s + v, 0) / n;
  let num = 0, dx = 0, dy = 0;
  for (let i = 0; i < n; i++) { num += (xs[i] - mx) * (ys[i] - my); dx += (xs[i] - mx) ** 2; dy += (ys[i] - my) ** 2; }
  if (dx === 0 || dy === 0) return null;
  return num / Math.sqrt(dx * dy);
}

// Daily-return correlation between stream equity curves.
export function curveCorrelations(curves) {
  const ids = Object.keys(curves);
  const rets = {};
  for (const id of ids) {
    const c = curves[id];
    rets[id] = c.slice(1).map((v, i) => v / c[i] - 1);
  }
  const out = {};
  for (const a of ids) {
    out[a] = {};
    for (const b of ids) out[a][b] = a === b ? 1 : pearson(rets[a], rets[b]);
  }
  return out;
}
