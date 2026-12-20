# Last-12-Months Replay — gold paper portfolios (2025-12-20 → 2026-12-18)

> ## ⚠️ READ THIS FIRST — in-sample replay, NOT forward evidence
> The frozen meta model used here (`model/paper-meta-model.json`, trained 2026-12-20) was trained on data that **includes this replay window**. Replay results are therefore **optimistic / in-sample** and must not be read as proof the strategy works going forward. The real forward test is the live paper run started **2026-12-20 09:57 IST** (`PAPER-TRADING.md`), which only trades signals after that timestamp. Paper only — no real orders, no profit promise, not financial advice.

## Window

- Replay window: **2025-12-21T23:00:00.000Z → 2026-12-18T22:00:00.000Z**; **5620 hourly GC=F candles** in window (10965 in full series; context warm-up from Jan 2025).
- Same rules as the last-week replay: touch candle must be inside the window, $10,000 paper each, 1% risk/trade, costR = 0.30/stopDist, frozen model, live paper state/log untouched.

## Summary (in-sample replay)

| Portfolio | Signals | Took | Closed | Wins | Win rate | PF | Exp (R) | Sum R | Equity (realized) | Equity (marked) | Lab OOS benchmark |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---|
| CHAMPION-1R | 39 | 22 | 22 | 17 | 77.3% | 3.3178 | 0.5311 | 11.6847 | $11227.4 | $11227.4 | 68.8% win, 32 trades, PF 1.75, +0.255R (BENCHMARK-V4, purged walk-forward test folds) |
| PARTIAL-12 | 39 | 24 | 24 | 18 | 75.0% | 3.0786 | 0.5258 | 12.6201 | $11328.22 | $11328.22 | 63.2% money-win, 38 trades, PF 1.24, +0.100R (BENCHMARK-V6 protocol B, descriptive unfiltered q25-10 + partialBE) |
| PURE-2R | 39 | 22 | 22 | 10 | 45.5% | 1.6866 | 0.3672 | 8.0789 | $10814 | $10814 | 40.9% target-hit, 22 trades, PF 1.17, +0.111R (BENCHMARK-V6 protocol B, pooled meta @tau) |

## Honest comparison: walk-forward out-of-sample numbers

The replay above is in-sample. The selection-clean evidence for comparable configurations is the purged walk-forward testing in BENCHMARK-V4/V6:

| Portfolio | Replay (in-sample, this doc) | Walk-forward OOS (selection-clean) | Protocol differences |
|---|---|---|---|
| CHAMPION-1R | 77.3% win, 22 trades, PF 3.3178 | 68.8% [51–82], 32 trades, PF 1.75, +0.255R (V4) | V4: purged time folds, tau tuned on validation folds only, model retrained per fold on past data only; replay: single frozen model trained on ALL data incl. this window → replay is optimistic |
| PARTIAL-12 | 75.0% money-win, 24 trades, PF 3.0786 | 63.2% money-win, 38 trades, PF 1.24, +0.100R (V6 protocol B) | V6 number is a descriptive unfiltered grid result on test candidates (no meta filter either side — closest match); V6 protocol B test window starts 2025-04-01, replay window 2025-12-20→2026-12-18; cost models differ slightly (lab per-side cost in R vs paper 0.30/stopDist) |
| PURE-2R | 45.5% win, 22 trades, PF 1.6866 | 40.9% [23–61], 22 trades, PF 1.17, +0.111R (V6 protocol B) | Same fold/tau differences as CHAMPION-1R; V6 meta was retrained per fold, replay uses the frozen all-data model |

Where replay and OOS disagree, trust the OOS column. The live forward paper run (started 2026-12-20) is the next tier of evidence after OOS.

## Monthly equity path (by exit month)

| Exit month (UTC) | CHAMPION-1R: trades / wins / sum R / equity | PARTIAL-12: trades / wins / sum R / equity | PURE-2R: trades / wins / sum R / equity |
|---|---|---|---|
| 2025-12 | 2 / 2 / 1.966R / $10197.53 | 2 / 2 / 2.958R / $10297.95 | 2 / 2 / 3.966R / $10400.5 |
| 2026-01 | 3 / 3 / 2.962R / $10502.52 | 2 / 2 / 2.966R / $10605.61 | 3 / 3 / 5.962R / $11032.93 |
| 2026-02 | 1 / 0 / -1.007R / $10396.74 | 1 / 0 / -1.007R / $10498.79 | 1 / 0 / -1.007R / $10921.8 |
| 2026-03 | 3 / 2 / 0.96R / $10495.45 | 3 / 2 / 0.949R / $10597 | 3 / 1 / -0.04R / $10914.13 |
| 2026-05 | 1 / 1 / 0.994R / $10599.79 | 2 / 2 / 1.978R / $10807.34 | 1 / 0 / -0.612R / $10847.37 |
| 2026-06 | 2 / 2 / 1.983R / $10811 | 2 / 2 / 1.983R / $11022.41 | 1 / 1 / 1.994R / $11063.66 |
| 2026-07 | 1 / 0 / -1.005R / $10702.3 | 2 / 1 / -0.514R / $10965.18 | 2 / 0 / -2.017R / $10841.67 |
| 2026-08 | 5 / 5 / 4.887R / $11235.65 | 4 / 4 / 2.899R / $11286.17 | 5 / 2 / 0.887R / $10932.33 |
| 2026-09 | 2 / 1 / -0.016R / $11232.72 | 2 / 1 / -0.514R / $11227.62 | 2 / 0 / -2.016R / $10713.03 |
| 2026-11 | 1 / 1 / 0.98R / $11342.74 | 1 / 1 / 1.48R / $11393.73 | 1 / 1 / 1.98R / $10925.09 |
| 2026-12 | 1 / 0 / -1.017R / $11227.4 | 3 / 1 / -0.555R / $11328.22 | 1 / 0 / -1.017R / $10814 |

## Portfolios in detail

Full per-trade list: `model/last-year-replay.json`. Monthly summary above; trades per portfolio below are summarized (count, best/worst) to keep this readable.

### CHAMPION-1R

- Signals seen: **39** · took: **22** · skipped: invalid-entry: 1, no-touch-expiry: 8, meta<tau: 8
- Closed: **22** · wins: **17** (77.3%) · target-hit: 77.3% · PF **3.3178** · expectancy **0.5311R** · sum **11.6847R** · max DD 1.03%
- Equity: $10,000 → **$11227.4** realized (12.27%)
- Best trade: 2026-01-29 23:30 IST short, 0.9982R (target). Worst: 2026-12-18 04:30 IST long, -1.0168R (stop).

### PARTIAL-12

- Signals seen: **39** · took: **24** · skipped: invalid-entry: 2, no-touch-expiry: 13
- Closed: **24** · wins: **18** (75.0%) · target-hit: 41.7% · PF **3.0786** · expectancy **0.5258R** · sum **12.6201R** · max DD 2.02%
- Equity: $10,000 → **$11328.22** realized (13.28%)
- Best trade: 2026-01-29 23:30 IST short, 1.4982R (target). Worst: 2026-03-09 08:30 IST short, -1.0185R (stop).

### PURE-2R

- Signals seen: **39** · took: **22** · skipped: invalid-entry: 1, no-touch-expiry: 8, meta<tau: 8
- Closed: **22** · wins: **10** (45.5%) · target-hit: 45.5% · PF **1.6866** · expectancy **0.3672R** · sum **8.0789R** · max DD 5.63%
- Equity: $10,000 → **$10814** realized (8.14%)
- Best trade: 2026-01-29 23:30 IST short, 1.9982R (target). Worst: 2026-08-17 08:30 IST long, -1.0302R (stop).

## Method

Replay = `createState(2025-12-20T00:00Z)` + `processNewCandles` over the full GC=F 1h series, frozen model `model/paper-meta-model.json` (tauFvg = 0.40). Deterministic. Engine summary: {"processedCandles":10965,"newSignals":88,"entries":68,"exits":68,"skips":{"invalid-entry":4,"no-touch-expiry":29,"meta<tau":16}}.
