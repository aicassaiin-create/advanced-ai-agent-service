// Historical replay of the three forward-paper portfolios over a fixed
// window (last trading week / last 12 months), reusing the exact live
// paper code paths (paper-forward.mjs createState + processNewCandles)
// with a historical start timestamp. Deterministic; does NOT touch the
// live paper state/log files.
//
// HONESTY: the frozen meta model (model/paper-meta-model.json) was
// trained on data that INCLUDES these replay windows, so replay results
// are in-sample and optimistic. They are NOT forward evidence. The real
// forward test is the live paper run started 2026-12-20.
//
// CLI: node engine/replay-week.mjs   (writes LAST-WEEK-REPLAY.md,
// model/last-week-replay.json, LAST-YEAR-REPLAY.md,
// model/last-year-replay.json)

import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  createState, processNewCandles, mergeCandles, portfolioStats,
  depthTouchIdx, candidateId, PAPER_CONFIG, PORTFOLIOS, isoUtc, istString,
} from "./paper-forward.mjs";
import { buildFvgContext } from "./fvg-v5.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..");
const HOUR = 3600000;
const loadJson = (p) => JSON.parse(readFileSync(p, "utf8"));
const round = (v, d = 4) => (v === null || v === undefined || !Number.isFinite(v) ? v : Number(v.toFixed(d)));
const pct = (v, d = 1) => (v === null || v === undefined ? "n/a" : `${(v * 100).toFixed(d)}%`);

function loadSeries() {
  const base = loadJson(join(root, "data", "GC-1h.json")).candles;
  const cache = loadJson(join(root, "data", "paper-gc-1h.json")).candles || [];
  return mergeCandles(base, cache);
}

// Enumerate eligible MSS+disp candidates and classify each against the
// replay window for a complete signal accounting (processNewCandles only
// logs no-touch expiries for candidates formed after the window start).
function enumerateCandidates(candles, startTs) {
  const fctx = buildFvgContext(candles, { dispK: PAPER_CONFIG.dispK });
  const eligible = fctx.fvgs.filter((f) => f.mssLinked && f.displacement && f.sizeAtr >= PAPER_CONFIG.minSizeAtr);
  return eligible.map((f) => ({
    f,
    id: candidateId(candles, f),
    formedTs: candles[f.idx].openTime,
    edgeTouch: depthTouchIdx(candles, f, "edge", PAPER_CONFIG.edgeMaxAge),
    q25Touch: depthTouchIdx(candles, f, "q25", PAPER_CONFIG.q25MaxAge),
  }));
}

function runReplay(candles, modelObj, startTs, label) {
  const state = createState(startTs, modelObj.version);
  const { rows, summary } = processNewCandles(state, candles, modelObj);
  const last = candles[candles.length - 1];
  const weekCandles = candles.filter((c) => c.openTime >= startTs);
  const cands = enumerateCandidates(candles, startTs);

  // Entry-row lookup for target prices / planned geometry.
  const entryRows = new Map();
  for (const r of rows) if (r.decision === "taken" && String(r.notes).startsWith("ENTRY")) entryRows.set(r.trade_id, r);

  const portfolios = {};
  for (const [name, pf] of Object.entries(state.portfolios)) {
    const cfg = PORTFOLIOS[name];
    const touchOf = (c) => (cfg.entry === "edge" ? c.edgeTouch : c.q25Touch);
    const maxAge = cfg.entry === "edge" ? PAPER_CONFIG.edgeMaxAge : PAPER_CONFIG.q25MaxAge;

    // Signal accounting from state.seen + candidate enumeration.
    const seen = Object.entries(state.seen).filter(([k]) => k.startsWith(`${name}:`));
    const skipCounts = {};
    let took = 0;
    for (const [, v] of seen) {
      if (v === "taken") took++;
      else skipCounts[v.replace("skipped:", "")] = (skipCounts[v.replace("skipped:", "")] || 0) + 1;
    }
    // Candidates formed before the window, never touched, expiring inside it.
    let preWindowExpiries = 0;
    for (const c of cands) {
      if (touchOf(c) !== null) continue;
      const expiryTs = candles[Math.min(candles.length - 1, c.f.idx + maxAge)].openTime;
      if (c.formedTs + HOUR <= startTs && expiryTs >= startTs) preWindowExpiries++;
    }
    const signalsSeen = seen.length;

    const trades = pf.closedTrades.map((t) => {
      const er = entryRows.get(t.tradeId) || {};
      return {
        tradeId: t.tradeId, portfolio: name,
        direction: t.side === 1 ? "long" : "short",
        entryTimeUtc: t.entryTime, entryTimeIst: istString(candles[t.entryIdx].openTime),
        exitTimeUtc: t.exitTime, exitTimeIst: istString(candles[t.exitIdx].openTime),
        entry: t.entry, stop: t.stop,
        target: er.take_profit !== undefined && er.take_profit !== "" ? Number(er.take_profit) : round(t.entry + t.side * t.targetR * Math.abs(t.entry - t.stop), 2),
        exit: t.exit, exitReason: t.reason, targetHit: t.targetHit,
        partialTaken: t.partialTaken, metaProb: t.metaProb,
        rGross: t.rGross, costR: t.costR, rNet: t.rNet, resultUsd: t.resultUsd,
        equityAfter: t.equityAfter,
      };
    });

    // Open trade at window end: mark to last close.
    let open = null;
    if (pf.openTrade) {
      const tr = pf.openTrade;
      const moveR = (tr.side * (last.close - tr.entry)) / tr.risk;
      const rUnrealGross = tr.partial && tr.partialTaken ? 0.5 + 0.5 * moveR : moveR;
      const rUnrealNet = rUnrealGross - tr.costR;
      open = {
        tradeId: tr.tradeId, portfolio: name,
        direction: tr.side === 1 ? "long" : "short",
        entryTimeUtc: isoUtc(candles[tr.entryIdx].openTime),
        entryTimeIst: istString(candles[tr.entryIdx].openTime),
        entry: round(tr.entry, 2), stop: round(tr.stop, 2),
        target: round(tr.entry + tr.side * tr.targetR * tr.risk, 2),
        partialTaken: !!tr.partialTaken, metaProb: tr.metaProb,
        markPrice: last.close, markTimeUtc: isoUtc(last.openTime),
        rUnrealizedNet: round(rUnrealNet),
        markedEquity: round(pf.equity * (1 + PAPER_CONFIG.riskFrac * rUnrealNet), 2),
      };
    }
    const pending = pf.pendingEntry ? {
      tradeId: pf.pendingEntry.tradeId,
      direction: pf.pendingEntry.side === 1 ? "long" : "short",
      note: "signal taken on the final candle; entry fill would be the next candle (outside window) — not counted as a trade",
    } : null;

    const stats = portfolioStats(pf);
    const sumR = round(trades.reduce((s, t) => s + t.rNet, 0));
    portfolios[name] = {
      config: cfg,
      signals: { seen: signalsSeen, took, skipped: skipCounts, preWindowFormationsExpiredUntouched: preWindowExpiries },
      trades,
      openTrade: open,
      pendingEntry: pending,
      stats: {
        closedTrades: stats.trades, wins: stats.wins, winRate: stats.winRate,
        targetHitRate: stats.targetHitRate, profitFactor: stats.profitFactor === Infinity ? "inf (no losses)" : stats.profitFactor,
        expectancyR: stats.expectancyR, sumR, maxDrawdownPct: stats.maxDrawdownPct,
        equityRealized: stats.equity, returnPctRealized: stats.returnPct,
        equityMarked: open ? open.markedEquity : stats.equity,
      },
    };
  }

  return {
    label,
    window: {
      startUtc: isoUtc(startTs),
      firstCandleUtc: isoUtc(weekCandles[0].openTime),
      lastCandleUtc: isoUtc(last.openTime),
      lastCandleCloseUtc: isoUtc(last.openTime + HOUR),
      candleCount: weekCandles.length,
      totalSeriesCandles: candles.length,
    },
    engineSummary: summary,
    portfolios,
    equityCurve: state.equityCurve,
  };
}

// ---------- markdown helpers ----------
function tradeTable(trades) {
  if (!trades.length) return "_No closed trades in this window._\n";
  const lines = [
    "| Entry (IST) | Dir | Entry | Stop | Target | Exit (IST) | Exit reason | R (net) | Meta p |",
    "|---|---|---:|---:|---:|---|---|---:|---:|",
  ];
  for (const t of trades) {
    lines.push(`| ${t.entryTimeIst} | ${t.direction} | ${t.entry} | ${t.stop} | ${t.target} | ${t.exitTimeIst} | ${t.exitReason}${t.partialTaken ? " (partial 50%@1R taken)" : ""} | ${t.rNet} | ${t.metaProb ?? "—"} |`);
  }
  return lines.join("\n") + "\n";
}

function portfolioSection(name, p, bench) {
  const s = p.stats;
  const sk = Object.entries(p.signals.skipped).map(([k, v]) => `${k}: ${v}`).join(", ") || "none";
  let md = `### ${name}\n\n`;
  md += `- Signals seen (decisions in window): **${p.signals.seen}** · took: **${p.signals.took}** · skipped: ${sk}`;
  if (p.signals.preWindowFormationsExpiredUntouched) md += ` · plus ${p.signals.preWindowFormationsExpiredUntouched} pre-window formation(s) expiring untouched inside the window (not counted as window signals)`;
  md += `\n- Closed trades: **${s.closedTrades}** · wins (net R>0): **${s.wins}** · win rate: **${pct(s.winRate)}** · target-hit rate: ${pct(s.targetHitRate)} · PF: **${s.profitFactor}** · expectancy: **${s.expectancyR}R** · sum: **${s.sumR}R** · max DD: ${s.maxDrawdownPct}%\n`;
  md += `- Equity: $10,000 → **$${s.equityRealized}** realized (${s.returnPctRealized}%)`;
  if (p.openTrade) md += ` · marked incl. open trade: **$${s.equityMarked}**`;
  md += `\n- Lab benchmark (walk-forward OOS): ${bench}\n\n`;
  md += tradeTable(p.trades);
  if (p.openTrade) {
    const o = p.openTrade;
    md += `\n**Open at window end:** ${o.direction} from ${o.entryTimeIst}, entry ${o.entry}, stop ${o.stop}, target ${o.target}${o.partialTaken ? ", partial 50%@1R already banked" : ""} — marked at last close ${o.markPrice} (${o.markTimeUtc}): unrealized **${o.rUnrealizedNet}R** net of costs. Not counted in win rate/PF above.\n`;
  }
  if (p.pendingEntry) md += `\n**Pending at window end:** ${p.pendingEntry.direction} signal on the final candle — entry fill falls outside the window; not counted as a trade.\n`;
  return md + "\n";
}

const BENCH = {
  "CHAMPION-1R": "68.8% win, 32 trades, PF 1.75, +0.255R (BENCHMARK-V4, purged walk-forward test folds)",
  "PARTIAL-12": "63.2% money-win, 38 trades, PF 1.24, +0.100R (BENCHMARK-V6 protocol B, descriptive unfiltered q25-10 + partialBE)",
  "PURE-2R": "40.9% target-hit, 22 trades, PF 1.17, +0.111R (BENCHMARK-V6 protocol B, pooled meta @tau)",
};

const HONESTY = `> ## ⚠️ READ THIS FIRST — in-sample replay, NOT forward evidence
> The frozen meta model used here (\`model/paper-meta-model.json\`, trained 2026-12-20) was trained on data that **includes this replay window**. Replay results are therefore **optimistic / in-sample** and must not be read as proof the strategy works going forward. The real forward test is the live paper run started **2026-12-20 09:57 IST** (\`PAPER-TRADING.md\`), which only trades signals after that timestamp. Paper only — no real orders, no profit promise, not financial advice.
`;

function dayTable(result, candles) {
  const days = [];
  const start = Date.parse(result.window.firstCandleUtc);
  const end = Date.parse(result.window.lastCandleUtc);
  for (let d = start; d <= end; d += 86400000) days.push(new Date(d).toISOString().slice(0, 10));
  const lines = ["| Day (UTC) | " + Object.keys(result.portfolios).map((n) => `${n}: entries / exits / realized R`).join(" | ") + " |",
    "|---|" + Object.keys(result.portfolios).map(() => "---").join("|") + "|"];
  for (const day of days) {
    const cells = Object.values(result.portfolios).map((p) => {
      const ent = p.trades.filter((t) => t.entryTimeUtc.startsWith(day)).length + (p.openTrade && p.openTrade.entryTimeUtc.startsWith(day) ? 1 : 0);
      const ex = p.trades.filter((t) => t.exitTimeUtc.startsWith(day));
      const r = round(ex.reduce((s, t) => s + t.rNet, 0), 3);
      return `${ent} / ${ex.length} / ${r}R`;
    });
    lines.push(`| ${day} | ${cells.join(" | ")} |`);
  }
  return lines.join("\n") + "\n\n_Entry/exit days are UTC candle days (IST = UTC+5:30; trade tables above show IST times)._\n";
}

function monthTable(result) {
  const months = [...new Set(Object.values(result.portfolios).flatMap((p) => p.trades.map((t) => t.exitTimeUtc.slice(0, 7))))].sort();
  const lines = ["| Exit month (UTC) | " + Object.keys(result.portfolios).map((n) => `${n}: trades / wins / sum R / equity`).join(" | ") + " |",
    "|---|" + Object.keys(result.portfolios).map(() => "---").join("|") + "|"];
  for (const m of months) {
    const cells = Object.values(result.portfolios).map((p) => {
      const ts = p.trades.filter((t) => t.exitTimeUtc.startsWith(m));
      if (!ts.length) return "0 / 0 / 0R / —";
      const wins = ts.filter((t) => t.rNet > 0).length;
      const sumR = round(ts.reduce((s, t) => s + t.rNet, 0), 3);
      return `${ts.length} / ${wins} / ${sumR}R / $${ts[ts.length - 1].equityAfter}`;
    });
    lines.push(`| ${m} | ${cells.join(" | ")} |`);
  }
  return lines.join("\n") + "\n";
}

function summaryTable(result) {
  const lines = ["| Portfolio | Signals | Took | Closed | Wins | Win rate | PF | Exp (R) | Sum R | Equity (realized) | Equity (marked) | Lab OOS benchmark |",
    "|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---|"];
  for (const [name, p] of Object.entries(result.portfolios)) {
    const s = p.stats;
    lines.push(`| ${name} | ${p.signals.seen} | ${p.signals.took} | ${s.closedTrades} | ${s.wins} | ${pct(s.winRate)} | ${s.profitFactor} | ${s.expectancyR} | ${s.sumR} | $${s.equityRealized} | $${s.equityMarked} | ${BENCH[name]} |`);
  }
  return lines.join("\n") + "\n";
}

function buildWeekMd(result, candles) {
  const w = result.window;
  let md = `# Last-Week Replay — gold paper portfolios (Mon 2026-12-14 → Fri 2026-12-18)\n\n${HONESTY}\n`;
  md += `## Window\n\n- Replay window: **${w.firstCandleUtc} → ${w.lastCandleCloseUtc}** (last candle opens ${w.lastCandleUtc}); **${w.candleCount} hourly GC=F candles** in window (${w.totalSeriesCandles} in full series for context warm-up).\n`;
  md += `- Entries count only when the signal touch candle is inside the window; setups may form before Monday. Trades still open at Friday close are marked at the last close and excluded from win rate/PF.\n`;
  md += `- Portfolios: $10,000 paper each, 1% risk/trade compounding, costR = 0.30/stopDist, one open trade at a time per portfolio. Same code paths as the live forward engine (\`engine/paper-forward.mjs\`) with a historical start; live paper state/log untouched.\n\n`;
  md += `## Summary\n\n${summaryTable(result)}\n`;
  md += `Small-sample warning: one week holds very few setups (lab rate ≈ 2 MSS+disp candidates/month after filtering), so a 0-, 1- or 2-trade week says almost nothing about the true win rate — compare with the lab OOS benchmarks only as context, not as a verdict.\n\n`;
  md += `## Day by day\n\n${dayTable(result, candles)}\n`;
  md += `## Portfolios in detail\n\n`;
  for (const [name, p] of Object.entries(result.portfolios)) md += portfolioSection(name, p, BENCH[name]);
  md += `## Method\n\nReplay = \`createState(2026-12-14T00:00Z)\` + \`processNewCandles\` over the full GC=F 1h series (context warm-up from Jan 2025), frozen model \`model/paper-meta-model.json\` (tauFvg = 0.40). Deterministic; re-running reproduces \`model/last-week-replay.json\` byte-for-byte. Engine summary: ${JSON.stringify(result.engineSummary)}.\n`;
  return md;
}

function buildYearMd(result) {
  const w = result.window;
  let md = `# Last-12-Months Replay — gold paper portfolios (2025-12-20 → 2026-12-18)\n\n${HONESTY}\n`;
  md += `## Window\n\n- Replay window: **${w.firstCandleUtc} → ${w.lastCandleCloseUtc}**; **${w.candleCount} hourly GC=F candles** in window (${w.totalSeriesCandles} in full series; context warm-up from Jan 2025).\n`;
  md += `- Same rules as the last-week replay: touch candle must be inside the window, $10,000 paper each, 1% risk/trade, costR = 0.30/stopDist, frozen model, live paper state/log untouched.\n\n`;
  md += `## Summary (in-sample replay)\n\n${summaryTable(result)}\n`;
  md += `## Honest comparison: walk-forward out-of-sample numbers\n\nThe replay above is in-sample. The selection-clean evidence for comparable configurations is the purged walk-forward testing in BENCHMARK-V4/V6:\n\n`;
  md += `| Portfolio | Replay (in-sample, this doc) | Walk-forward OOS (selection-clean) | Protocol differences |\n|---|---|---|---|\n`;
  md += `| CHAMPION-1R | ${pct(result.portfolios["CHAMPION-1R"].stats.winRate)} win, ${result.portfolios["CHAMPION-1R"].stats.closedTrades} trades, PF ${result.portfolios["CHAMPION-1R"].stats.profitFactor} | 68.8% [51–82], 32 trades, PF 1.75, +0.255R (V4) | V4: purged time folds, tau tuned on validation folds only, model retrained per fold on past data only; replay: single frozen model trained on ALL data incl. this window → replay is optimistic |\n`;
  md += `| PARTIAL-12 | ${pct(result.portfolios["PARTIAL-12"].stats.winRate)} money-win, ${result.portfolios["PARTIAL-12"].stats.closedTrades} trades, PF ${result.portfolios["PARTIAL-12"].stats.profitFactor} | 63.2% money-win, 38 trades, PF 1.24, +0.100R (V6 protocol B) | V6 number is a descriptive unfiltered grid result on test candidates (no meta filter either side — closest match); V6 protocol B test window starts 2025-04-01, replay window 2025-12-20→2026-12-18; cost models differ slightly (lab per-side cost in R vs paper 0.30/stopDist) |\n`;
  md += `| PURE-2R | ${pct(result.portfolios["PURE-2R"].stats.winRate)} win, ${result.portfolios["PURE-2R"].stats.closedTrades} trades, PF ${result.portfolios["PURE-2R"].stats.profitFactor} | 40.9% [23–61], 22 trades, PF 1.17, +0.111R (V6 protocol B) | Same fold/tau differences as CHAMPION-1R; V6 meta was retrained per fold, replay uses the frozen all-data model |\n\n`;
  md += `Where replay and OOS disagree, trust the OOS column. The live forward paper run (started 2026-12-20) is the next tier of evidence after OOS.\n\n`;
  md += `## Monthly equity path (by exit month)\n\n${monthTable(result)}\n`;
  md += `## Portfolios in detail\n\nFull per-trade list: \`model/last-year-replay.json\`. Monthly summary above; trades per portfolio below are summarized (count, best/worst) to keep this readable.\n\n`;
  for (const [name, p] of Object.entries(result.portfolios)) {
    const s = p.stats;
    const sk = Object.entries(p.signals.skipped).map(([k, v]) => `${k}: ${v}`).join(", ") || "none";
    md += `### ${name}\n\n- Signals seen: **${p.signals.seen}** · took: **${p.signals.took}** · skipped: ${sk}${p.signals.preWindowFormationsExpiredUntouched ? ` · pre-window formations expiring untouched: ${p.signals.preWindowFormationsExpiredUntouched}` : ""}\n`;
    md += `- Closed: **${s.closedTrades}** · wins: **${s.wins}** (${pct(s.winRate)}) · target-hit: ${pct(s.targetHitRate)} · PF **${s.profitFactor}** · expectancy **${s.expectancyR}R** · sum **${s.sumR}R** · max DD ${s.maxDrawdownPct}%\n`;
    md += `- Equity: $10,000 → **$${s.equityRealized}** realized (${s.returnPctRealized}%)${p.openTrade ? ` · marked **$${s.equityMarked}**` : ""}\n`;
    if (p.trades.length) {
      const best = [...p.trades].sort((a, b) => b.rNet - a.rNet)[0];
      const worst = [...p.trades].sort((a, b) => a.rNet - b.rNet)[0];
      md += `- Best trade: ${best.entryTimeIst} ${best.direction}, ${best.rNet}R (${best.exitReason}). Worst: ${worst.entryTimeIst} ${worst.direction}, ${worst.rNet}R (${worst.exitReason}).\n`;
    }
    if (p.openTrade) md += `- Open at window end: ${p.openTrade.direction} from ${p.openTrade.entryTimeIst}, unrealized ${p.openTrade.rUnrealizedNet}R (marked, excluded from stats).\n`;
    if (p.pendingEntry) md += `- Pending signal on final candle (fill outside window; not a trade).\n`;
    md += `\n`;
  }
  md += `## Method\n\nReplay = \`createState(2025-12-20T00:00Z)\` + \`processNewCandles\` over the full GC=F 1h series, frozen model \`model/paper-meta-model.json\` (tauFvg = 0.40). Deterministic. Engine summary: ${JSON.stringify(result.engineSummary)}.\n`;
  return md;
}

function main() {
  const candles = loadSeries();
  const modelObj = loadJson(join(root, "model", "paper-meta-model.json"));

  const week = runReplay(candles, modelObj, Date.UTC(2026, 11, 14), "last-week");
  writeFileSync(join(root, "model", "last-week-replay.json"), JSON.stringify(week, null, 1));
  writeFileSync(join(root, "LAST-WEEK-REPLAY.md"), buildWeekMd(week, candles));

  const year = runReplay(candles, modelObj, Date.UTC(2025, 11, 20), "last-12-months");
  writeFileSync(join(root, "model", "last-year-replay.json"), JSON.stringify(year, null, 1));
  writeFileSync(join(root, "LAST-YEAR-REPLAY.md"), buildYearMd(year));

  const brief = (r) => Object.fromEntries(Object.entries(r.portfolios).map(([k, p]) => [k, {
    signals: p.signals, closed: p.stats.closedTrades, wins: p.stats.wins,
    winRate: p.stats.winRate, pf: p.stats.profitFactor, sumR: p.stats.sumR,
    equityRealized: p.stats.equityRealized, equityMarked: p.stats.equityMarked,
    open: !!p.openTrade, pending: !!p.pendingEntry,
  }]));
  console.log(JSON.stringify({ week: { window: week.window, portfolios: brief(week) }, year: { window: year.window, portfolios: brief(year) } }, null, 1));
}

main();
