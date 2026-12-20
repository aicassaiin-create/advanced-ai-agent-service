# Last-Week Replay — gold paper portfolios (Mon 2026-12-14 → Fri 2026-12-18)

> ## ⚠️ READ THIS FIRST — in-sample replay, NOT forward evidence
> The frozen meta model used here (`model/paper-meta-model.json`, trained 2026-12-20) was trained on data that **includes this replay window**. Replay results are therefore **optimistic / in-sample** and must not be read as proof the strategy works going forward. The real forward test is the live paper run started **2026-12-20 09:57 IST** (`PAPER-TRADING.md`), which only trades signals after that timestamp. Paper only — no real orders, no profit promise, not financial advice.

## Window

- Replay window: **2026-12-14T00:00:00.000Z → 2026-12-18T22:00:00.000Z** (last candle opens 2026-12-18T21:00:00.000Z); **115 hourly GC=F candles** in window (10965 in full series for context warm-up).
- Entries count only when the signal touch candle is inside the window; setups may form before Monday. Trades still open at Friday close are marked at the last close and excluded from win rate/PF.
- Portfolios: $10,000 paper each, 1% risk/trade compounding, costR = 0.30/stopDist, one open trade at a time per portfolio. Same code paths as the live forward engine (`engine/paper-forward.mjs`) with a historical start; live paper state/log untouched.

## Summary

| Portfolio | Signals | Took | Closed | Wins | Win rate | PF | Exp (R) | Sum R | Equity (realized) | Equity (marked) | Lab OOS benchmark |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---|
| CHAMPION-1R | 1 | 1 | 1 | 0 | 0.0% | 0 | -1.0168 | -1.0168 | $9898.32 | $9898.32 | 68.8% win, 32 trades, PF 1.75, +0.255R (BENCHMARK-V4, purged walk-forward test folds) |
| PARTIAL-12 | 1 | 1 | 1 | 0 | 0.0% | 0 | -1.0168 | -1.0168 | $9898.32 | $9898.32 | 63.2% money-win, 38 trades, PF 1.24, +0.100R (BENCHMARK-V6 protocol B, descriptive unfiltered q25-10 + partialBE) |
| PURE-2R | 1 | 1 | 1 | 0 | 0.0% | 0 | -1.0168 | -1.0168 | $9898.32 | $9898.32 | 40.9% target-hit, 22 trades, PF 1.17, +0.111R (BENCHMARK-V6 protocol B, pooled meta @tau) |

Small-sample warning: one week holds very few setups (lab rate ≈ 2 MSS+disp candidates/month after filtering), so a 0-, 1- or 2-trade week says almost nothing about the true win rate — compare with the lab OOS benchmarks only as context, not as a verdict.

## Day by day

| Day (UTC) | CHAMPION-1R: entries / exits / realized R | PARTIAL-12: entries / exits / realized R | PURE-2R: entries / exits / realized R |
|---|---|---|---|
| 2026-12-14 | 0 / 0 / 0R | 0 / 0 / 0R | 0 / 0 / 0R |
| 2026-12-15 | 0 / 0 / 0R | 0 / 0 / 0R | 0 / 0 / 0R |
| 2026-12-16 | 0 / 0 / 0R | 0 / 0 / 0R | 0 / 0 / 0R |
| 2026-12-17 | 1 / 0 / 0R | 1 / 0 / 0R | 1 / 0 / 0R |
| 2026-12-18 | 0 / 1 / -1.017R | 0 / 1 / -1.017R | 0 / 1 / -1.017R |

_Entry/exit days are UTC candle days (IST = UTC+5:30; trade tables above show IST times)._

## Portfolios in detail

### CHAMPION-1R

- Signals seen (decisions in window): **1** · took: **1** · skipped: none
- Closed trades: **1** · wins (net R>0): **0** · win rate: **0.0%** · target-hit rate: 0.0% · PF: **0** · expectancy: **-1.0168R** · sum: **-1.0168R** · max DD: 1.02%
- Equity: $10,000 → **$9898.32** realized (-1.02%)
- Lab benchmark (walk-forward OOS): 68.8% win, 32 trades, PF 1.75, +0.255R (BENCHMARK-V4, purged walk-forward test folds)

| Entry (IST) | Dir | Entry | Stop | Target | Exit (IST) | Exit reason | R (net) | Meta p |
|---|---|---:|---:|---:|---|---|---:|---:|
| 2026-12-18 04:30 IST | long | 3716.4 | 3698.56 | 3734.24 | 2026-12-18 07:30 IST | stop | -1.0168 | 0.4295 |

### PARTIAL-12

- Signals seen (decisions in window): **1** · took: **1** · skipped: none
- Closed trades: **1** · wins (net R>0): **0** · win rate: **0.0%** · target-hit rate: 0.0% · PF: **0** · expectancy: **-1.0168R** · sum: **-1.0168R** · max DD: 1.02%
- Equity: $10,000 → **$9898.32** realized (-1.02%)
- Lab benchmark (walk-forward OOS): 63.2% money-win, 38 trades, PF 1.24, +0.100R (BENCHMARK-V6 protocol B, descriptive unfiltered q25-10 + partialBE)

| Entry (IST) | Dir | Entry | Stop | Target | Exit (IST) | Exit reason | R (net) | Meta p |
|---|---|---:|---:|---:|---|---|---:|---:|
| 2026-12-18 04:30 IST | long | 3716.4 | 3698.56 | 3752.08 | 2026-12-18 07:30 IST | stop | -1.0168 | — |

### PURE-2R

- Signals seen (decisions in window): **1** · took: **1** · skipped: none
- Closed trades: **1** · wins (net R>0): **0** · win rate: **0.0%** · target-hit rate: 0.0% · PF: **0** · expectancy: **-1.0168R** · sum: **-1.0168R** · max DD: 1.02%
- Equity: $10,000 → **$9898.32** realized (-1.02%)
- Lab benchmark (walk-forward OOS): 40.9% target-hit, 22 trades, PF 1.17, +0.111R (BENCHMARK-V6 protocol B, pooled meta @tau)

| Entry (IST) | Dir | Entry | Stop | Target | Exit (IST) | Exit reason | R (net) | Meta p |
|---|---|---:|---:|---:|---|---|---:|---:|
| 2026-12-18 04:30 IST | long | 3716.4 | 3698.56 | 3752.08 | 2026-12-18 07:30 IST | stop | -1.0168 | 0.4295 |

## Method

Replay = `createState(2026-12-14T00:00Z)` + `processNewCandles` over the full GC=F 1h series (context warm-up from Jan 2025), frozen model `model/paper-meta-model.json` (tauFvg = 0.40). Deterministic; re-running reproduces `model/last-week-replay.json` byte-for-byte. Engine summary: {"processedCandles":10965,"newSignals":3,"entries":3,"exits":3,"skips":{}}.
