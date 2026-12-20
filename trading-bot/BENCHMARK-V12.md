# Trading Pipeline v12 — Push the 76.7% S1 config to 80%+ (honest walk-forward)

> Paper trading only. Education/research tooling, **not financial advice**.
> Past backtest performance does not predict future results. No real orders
> were placed; no exchange/broker account is connected; no API keys are used.
> No profit is promised or implied by any number below.

Generated: 2026-12-20 (model/benchmark-v12-results.json carries the run timestamp)

## Question

Siddarth asked to work on the 76.7% config ("See the 77 won" → "Work on this"): spot XAUUSD 1h, htfStack (4h EMA50-slope + BOS aligned AND ATR percentile ≥ 0.5) + pooled metaMoney@tau, partial exits (50% @1R → breakeven → 2R runner) — v8 S1: **76.7% money-win (23W/7L of 30), PF 2.95, +0.477R**. Can selection-clean improvements reach **80% money-win at ≥30 test trades with PF > 1**?

## Verdict

- **80% NOT hit selection-clean.** Per-fold validation-selected variant: **71.1% [55–83], 38 trades, PF 2.87, +0.532R**. Greedy combined: 64.3%, 42tr, PF 1.93. Combo-selected: 72.2%, 18tr. No fixed predeclared variant reaches 80% at ≥30 trades either (max 71.9% at ≥30).
- **Best improved config (H1): 76.5% [60–88], 34 trades, PF 3.43, +0.598R, DD 2.0%** — same win rate as S1 but PF +16% and expectancy +25% vs baseline, PF > 1 in every test year. H1 = S1 selection (htfStack + v8 per-fold tau) with edge entry in all folds and exit geometry 40% @1R → BE → 3R runner. Semi-clean (geometry informed by the baseline-selection analysis); forward paper (portfolio H spec) is the clean test.
- Closest to 80: H2 (H1 with 10-candle entry expiry): **78.6%, 28 trades, PF 3.77** — above 78% but below the 30-trade floor.
- **Why exits cannot flip the losers:** all 7 S1 losers are full stops that never reached +0.8R (max favourable excursion ≤ 0.6R where measurable; 3 stopped on the entry candle). Every exit variant flips **0** baseline trades. The 80% gap is a selection problem (remove 2 losers or convert 1), and validation slices (8–14 htfStack trades/fold) are too small to select loser filters reliably — per-fold validation never chose a loser filter for H1 (H5).

## Baseline reproduction (verification gate)

Regenerated under the exact v8 protocol (6 yearly purged folds, pooled mP meta, validation entry/tau): **30 trades, 23 money-wins (76.7%), PF 2.95, +0.4771R, avgWin +0.942R, avgLoss -1.051R** — bit-identical to BENCHMARK-V8.md (verified: true). Generalized simulator reproduces every v8 trade R exactly (simMatchesV8 on all 30).

### The 30 S1 trades (the "77 won" per 100 = 23 of these 30)

| # | Entry (IST) | Dir | Entry | Stop | 1R | 2R | Partial | Exit | R net | W/L | meta p | ATR% | Disp | FVG/ATR | CE | Sess |
| --- | --- | --- | ---: | ---: | ---: | ---: | --- | --- | ---: | --- | ---: | ---: | ---: | ---: | ---: | --- |
| 1 | 18/02/2021 22:30 | short | 1776.68 | 1782.59 | 1770.78 | 1764.88 | yes | target | +1.449 | W | 0.558 | 0.83 | 1.76 | 0.39 | 0.31 | other |
| 2 | 05/03/2021 20:30 | short | 1694.59 | 1715.16 | 1674.02 | 1653.45 | no | time | +0.696 | W | 0.561 | 0.87 | 1.82 | 1.22 | 0.34 | NY |
| 3 | 20/05/2021 00:30 | long | 1863.28 | 1857.67 | 1868.90 | 1874.51 | yes | target | +1.447 | W | 0.557 | 1 | 3.03 | 0.93 | 0.27 | other |
| 4 | 18/06/2021 20:30 | short | 1777.95 | 1791.40 | 1764.50 | 1751.04 | yes | be-stop | +0.478 | W | 0.558 | 0.96 | 2.47 | 1.69 | 0.15 | other |
| 5 | 22/06/2021 16:30 | short | 1784.88 | 1788.12 | 1781.64 | 1778.40 | yes | target | +1.407 | W | 0.558 | 0.66 | 1.55 | 0.67 | 0.6 | other |
| 6 | 08/07/2021 20:30 | long | 1801.64 | 1799.21 | 1804.07 | 1806.50 | no | stop | -1.123 | L | 0.557 | 0.88 | 2.21 | 1.15 | 0.67 | other |
| 7 | 24/09/2021 21:30 | short | 1752.68 | 1754.20 | 1751.17 | 1749.65 | yes | target | +1.302 | W | 0.559 | 0.9 | 1.59 | 0.51 | 1.15 | other |
| 8 | 28/09/2021 14:30 | short | 1742.99 | 1747.91 | 1738.07 | 1733.15 | yes | target | +1.439 | W | 0.556 | 0.7 | 2.04 | 0.7 | 0.04 | London |
| 9 | 05/10/2021 08:30 | long | 1762.01 | 1754.72 | 1769.31 | 1776.60 | no | stop | -1.041 | L | 0.559 | 0.72 | 2.59 | 1.38 | 0.13 | Asia |
| 10 | 04/11/2021 05:30 | short | 1777.31 | 1783.17 | 1771.46 | 1765.61 | yes | be-stop | +0.449 | W | 0.557 | 0.92 | 2.44 | 1.27 | 0.03 | other |
| 11 | 01/12/2021 11:30 | short | 1790.72 | 1794.42 | 1787.01 | 1783.30 | yes | target | +1.419 | W | 0.558 | 0.94 | 2.74 | 1.29 | 1.1 | Asia |
| 12 | 20/01/2022 22:30 | long | 1841.82 | 1840.20 | 1843.43 | 1845.05 | yes | be-stop | +0.314 | W | 0.6 | 0.9 | 1.67 | 0.36 | 1.5 | other |
| 13 | 14/02/2022 10:30 | long | 1851.90 | 1840.46 | 1863.35 | 1874.79 | yes | target | +1.474 | W | 0.602 | 0.96 | 3.09 | 1.83 | 0 | Asia |
| 14 | 13/06/2022 14:30 | long | 1853.40 | 1843.16 | 1863.64 | 1873.88 | no | stop | -1.029 | L | 0.507 | 0.9 | 3.07 | 1.5 | 0.16 | London |
| 15 | 01/08/2022 18:30 | long | 1769.48 | 1766.77 | 1772.19 | 1774.89 | yes | be-stop | +0.389 | W | 0.51 | 0.62 | 1.69 | 0.83 | 1.38 | NY |
| 16 | 26/05/2023 13:30 | short | 1956.28 | 1960.54 | 1952.01 | 1947.74 | yes | target | +1.430 | W | 0.507 | 0.51 | 3.35 | 1.02 | 0.55 | London |
| 17 | 27/07/2023 03:30 | long | 1971.99 | 1970.09 | 1973.89 | 1975.78 | yes | be-stop | +0.342 | W | 0.506 | 0.88 | 1.82 | 0.3 | 0.18 | other |
| 18 | 06/09/2023 22:30 | short | 1920.07 | 1921.54 | 1918.60 | 1917.13 | yes | target | +1.296 | W | 0.507 | 0.84 | 2.88 | 0.85 | 0.69 | other |
| 19 | 30/10/2023 12:30 | long | 1995.68 | 1983.40 | 2007.97 | 2020.25 | no | time | +0.084 | W | 0.507 | 0.63 | 2.52 | 2.11 | 0.07 | Asia |
| 20 | 04/12/2023 19:30 | long | 2057.76 | 2052.27 | 2063.24 | 2068.73 | no | stop | -1.055 | L | 0.506 | 0.97 | 1.67 | 0.68 | 0.34 | NY |
| 21 | 24/01/2024 23:30 | short | 2019.33 | 2023.80 | 2014.86 | 2010.39 | yes | be-stop | +0.433 | W | 0.456 | 0.74 | 2 | 1.49 | 0.51 | other |
| 22 | 01/03/2024 14:30 | long | 2039.88 | 2030.38 | 2049.39 | 2058.90 | yes | target | +1.468 | W | 0.428 | 0.7 | 4.75 | 4.12 | 0.14 | other |
| 23 | 08/04/2024 04:30 | long | 2307.72 | 2302.70 | 2312.73 | 2317.74 | yes | be-stop | +0.440 | W | 0.445 | 1 | 1.83 | 1.17 | 0.97 | other |
| 24 | 20/08/2024 21:30 | long | 2508.55 | 2505.12 | 2511.98 | 2515.41 | no | stop | -1.087 | L | 0.459 | 0.7 | 2.13 | 1.41 | 1 | other |
| 25 | 25/10/2024 22:30 | long | 2739.30 | 2731.58 | 2747.01 | 2754.72 | yes | be-stop | +0.461 | W | 0.449 | 0.52 | 1.68 | 0.7 | 0.58 | other |
| 26 | 16/05/2025 19:30 | short | 3180.90 | 3205.60 | 3156.20 | 3131.50 | no | stop | -1.012 | L | 0.435 | 0.77 | 2.11 | 1.49 | 0.11 | NY |
| 27 | 26/08/2025 13:30 | long | 3376.92 | 3363.58 | 3390.27 | 3403.62 | yes | be-stop | +0.477 | W | 0.436 | 0.57 | 3.65 | 0.89 | 0.25 | Asia |
| 28 | 18/06/2026 06:30 | short | 4308.45 | 4358.02 | 4258.88 | 4209.31 | yes | target | +1.494 | W | 0.465 | 0.9 | 4.15 | 2.26 | 0.33 | Asia |
| 29 | 17/09/2026 07:30 | short | 4300.29 | 4344.23 | 4256.35 | 4212.42 | no | stop | -1.007 | L | 0.472 | 0.95 | 4.18 | 2.12 | 0.1 | Asia |
| 30 | 09/11/2026 13:30 | long | 4086.57 | 4071.54 | 4101.61 | 4116.64 | yes | target | +1.480 | W | 0.457 | 0.9 | 2.47 | 1.28 | 0.58 | London |

Exit mix: 12 runner targets, 9 breakeven stops (all money-wins via the banked partial), 2 time exits (both wins), 7 full stops (all losses). Machine-readable: model/s1-trades.json.

## Loser analysis

**Test trades (descriptive only, n=7 losers — never used for selection):** all 7 losers are full stops with the partial never taken; median max favourable excursion 0.575R (winners 2.13R); meta p does not separate (win median 0.510 vs loss 0.506). Descriptive gaps: CE depth (win median 0.34 vs loss 0.16), vol expansion (1.09 vs 1.52), touch lag (3 vs 7 candles), trend strength (1.25 vs 0.81), HTF slope strength (15.4 vs 12.4 bps). 4 of 7 losers have dailyAligned = 0.

**Pre-2021 derivation (the only data used to predeclare filters):** 14 htfStack candidates (5W/9L). Winner-vs-loser medians agree in direction with the test descriptives on CE depth (0.36 vs 0.13), vol expansion (0.80 vs 1.14), HTF slope (14.4 vs 5.9 bps) and room-to-swing. Predeclared filters use midpoints of the pre-2021 medians (see results JSON `predeclare`).

## Improvement grid (validation-selected)

Variant families predeclared: exits (partial fraction 0.4/0.5/0.6 × BE trigger 0.8/1R × runner 2/2.5/3R × swing-trail after 1.5R), entries (depth 0/0.10/0.25 × expiry 10/20), stacks (atr06, +daily, slope-strong, comboOnly, emaAtr), predeclared loser filters, tau offsets, and stack×filter×tau combos. Per fold: tau tuned on validation (stack-restricted, ≥8 trades), variant chosen by validation money-win rate; test scored once.

| Selection track | Money-win (95% CI) | Trades | PF | Exp (R) | DD | Trades/yr |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| S1 baseline (v8) | 76.7% [59–88] | 30 | 2.95 | +0.477 | 1.6% | 5.0 |
| v12 validation-selected | 71.1% [55–83] | 38 | 2.87 | +0.532 | 4.3% | 6.4 |
| v12 greedy combined | 64.3% [49–77] | 42 | 1.93 | +0.334 | 3.9% | 7.0 |
| v12 combo-selected | 72.2% [49–88] | 18 | 2.49 | +0.378 | 1.8% | 3.0 |
| H1 improved geometry | 76.5% [60–88] | 34 | 3.43 | +0.598 | 2.0% | 5.7 |
| H2 (expiry 10) | 78.6% [60–90] | 28 | 3.77 | +0.621 | 2.0% | 4.7 |

Per-fold validation picks were mostly stack relaxations (comboOnly/emaAtr) and edge-expiry-10 — validation prefers more trades at similar win rate, which dilutes the test win rate toward ~71% while raising expectancy. Validation never selected a loser filter for H1 (H5 = H1 in every fold): at 8–14 validation trades, filter effects are indistinguishable from noise.

### Baseline-selection geometry (same v8-selected candidates, geometry only varies)

| Variant | Money-win | Trades | PF | Exp (R) | Flips vs S1 |
| --- | --- | ---: | ---: | ---: | ---: |
| be0.8-f0.5-r2 | 76.7% | 30 | 2.66 | +0.407 | 0 |
| be0.8-f0.4-r2.5 | 76.7% | 30 | 3.24 | +0.548 | 0 |
| be1-f0.4-r3 | 76.7% | 30 | 3.40 | +0.587 | 0 |
| be1-f0.6-r2 | 76.7% | 30 | 2.91 | +0.467 | 0 |
| be1-f0.5-r2-trail1.5 | 76.7% | 30 | 2.83 | +0.448 | 0 |
| be0.8-f0.5-r2-trail1.5 | 76.7% | 30 | 2.54 | +0.378 | 0 |
| entry-d0-x10 | 78.6% | 28 | 3.50 | +0.560 | — |
| entry-d0-x20 | 76.5% | 34 | 3.06 | +0.506 | — |
| entry-d0.1-x10 | 72.0% | 25 | 2.48 | +0.432 | — |
| entry-d0.1-x20 | 71.0% | 31 | 2.34 | +0.406 | — |
| entry-d0.25-x10 | 73.7% | 19 | 2.61 | +0.448 | — |
| entry-d0.25-x20 | 74.1% | 27 | 2.68 | +0.460 | — |

Exit geometry moves PF/expectancy only (0 flips — losers never reach the BE trigger). Banking 40% and running to 3R is the best geometry (PF 3.40 on the S1 selection). Edge entry with 10-candle expiry reaches 78.6% but drops to 28 trades.

### Tau frontier (S1 config, validation tau offsets)

| Tau offset | Money-win | Trades | PF | Exp (R) |
| --- | --- | ---: | ---: | ---: |
| -0.15 | 71.4% | 35 | 2.26 | +0.377 |
| -0.10 | 71.4% | 35 | 2.26 | +0.377 |
| -0.05 | 71.4% | 35 | 2.26 | +0.377 |
| +0.00 | 76.7% | 30 | 2.95 | +0.477 |
| +0.05 | 85.7% | 7 | 4.68 | +0.555 |
| +0.10 | 83.3% | 6 | 4.39 | +0.595 |
| +0.15 | 80.0% | 5 | 2.99 | +0.419 |
| +0.20 | 80.0% | 5 | 2.99 | +0.419 |

Raising tau crosses 80% only at 5–7 trades — the ≥30-trade rule is exactly what blocks the trivial threshold path to 80%.

## H1 stability

| Year | Trades | Money-win | PF | Exp (R) |
| --- | ---: | --- | ---: | ---: |
| 2021 | 11 | 81.8% | 5.68 | +0.920 |
| 2022 | 4 | 75.0% | 2.22 | +0.315 |
| 2023 | 5 | 80.0% | 2.51 | +0.319 |
| 2024 | 7 | 85.7% | 4.06 | +0.476 |
| 2025 | 4 | 50.0% | 1.43 | +0.216 |
| 2026 | 3 | 66.7% | 4.15 | +1.056 |

H1 is PF-positive in all six test years (S1 baseline 2025: PF 0.47 on 2 trades; H1 2025: PF 1.43 on 4). Frequency 5.7 trades/year — Gate 2's 30 trades would take ~5 years on spot, longer on GC; H is a quality portfolio like D/F, not a frequency solution.

## Honest caveats

- **htfStack semi-clean inheritance:** S1's stack was added post-hoc in v8; H1's geometry was informed by the baseline-selection analysis in this run. Both need forward-paper confirmation (portfolio H spec in PAPER-TRADING.md) before being treated as selection-clean evidence. The fully selection-clean v12 headline is the validation-selected track (71.1%/38/PF 2.87).
- Small-n throughout: 30–38 trades, CIs span ~25 points; per-fold counts 2–11. One trade flips S1 by 3.3 points.
- Validation slices hold only 8–14 htfStack trades per fold; variant selection at that size is weak evidence, which is itself a finding: the binding constraint for 80% is ranking/selection power, not exit geometry.
- Costs: flat 0.30 USD/oz spread; Dukascopy CFD mid prices; SL-first intrabar; entry next open. Same conventions as v8.

## Next lever

Forward-paper H1 (portfolio H) alongside D/F: it is the highest-expectancy S1-family config at ≥30 trades and PF-positive every year. For 80% itself, the remaining honest lever is ranking skill on a larger scored pool (v8: AUC 0.575 vs ~0.71 needed for 80% partial at 30 trades) — e.g., target-label meta with CE-depth/slope features emphasized, or accepting the ~71–77% frontier with PF ~3 as the product. Reproduce: `node benchmark-v12.mjs`. Tests: `node test-v12.mjs`. Machine-readable: model/benchmark-v12-results.json, model/s1-trades.json.
