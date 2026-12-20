# Trading Pipeline v11 — NON-ICT edge hunt: nine independent 1h/4h families vs the frequency ceiling, stacked with R6

> Paper trading only. Education/research tooling, **not financial advice**.
> Past backtest performance does not predict future results. No real orders
> were placed; no exchange/broker account is connected; no API keys are used.
> No profit is promised or implied by any number below.

Generated: 2026-12-20 (model/benchmark-v11-results.json carries the run timestamp)

## Benchmark definition

- **Question:** v10 proved the ICT streams cap at ~55 trades/year (candidate supply, not concurrency) and R6 {S1,S5} delivers 142 trades / 23.8yr / PF 1.40. Siddarth wants 150–200 trades/year with most trades winning. Can independent **non-ICT** 1h/4h families on spot gold supply the missing frequency, and does stacking them with R6 reach 100+/yr or 150–200/yr at PF > 1.2?
- **Arena/protocol (v8/v10):** spot XAUUSD 1h (Dukascopy, 47,131 candles, 2019-01-01 → 2026-12-18) primary; 4h by UTC aggregation (complete buckets only). Spread **0.30 USD/oz round trip** (net R = gross R − spread/stopDist; sensitivity 0.20 / 0.50 with selection frozen). Entry fills next candle open after the decision candle close; barriers SL-first intrabar; time stop 24 bars (1h) / 12 bars (4h = 48h); min-risk guard 0.3·ATR14. Six expanding yearly folds (test 2021…2026), purge by label end, 70/30 fit/validation split per fold (validation window inherited from the v8/v10 spot-candidate split, so ICT and family choices share one purged window). **All parameter/target choices on validation only;** test scored once per fold with frozen choices.
- **Family gate (predeclared):** each family gets ONE validation-chosen config per fold — argmax validation shrinkage expectancy (expR·n/(n+50)) among configs with ≥30 validation trades **and** validation PF ≥ 1.1. No passing config ⇒ family inactive that fold (gate decisions recorded per fold in the JSON). For stacking, eligibility is looser (≥30 validation trades and validation expectancy > 0); a family active only under the looser gate is flagged *stack-only*.
- **Stack mechanics:** R6 {S1,S5} with v10 mechanics — concurrency (b) (max 2 concurrent + per-stream busy), fixed priority S1>S5>families (families ordered by validation expectancy), dedupe of same-direction cross-stream entries within 2 candles (1h index) or 2 hours (mixed 1h/4h). ICT components replicate v10 prepareFold (entry choice, pooled money-label meta mP, S1 win-objective tau, greedy pure2R stack).
- **Win definition:** net R > 0 after spread (money win). Target-hit reported where the geometry defines it. PF = gross winning R / gross losing R. Return/DD at 1% risk/trade, exit-order compounding.

## Headline verdicts

- **R6 replication:** 142 trades, 23.8/yr, 48.6% win [41–57], PF 1.40, +0.207R, DD 11.1% — matches v10 exactly (142 / PF 1.40 / +0.207R / DD 11.1%).
- **Combined best stack (validation-selected subset of R6 + eligible families, v10-style robust ladder: PF margin ≥1.3/1.25 rungs, shrinkage expectancy, parsimony):** 1357 trades, **227.5/yr**, 40.7% win [38–43], PF 0.90, -0.062R, DD 72.8%, -61.1% at 1% risk.
- **100+ trades/year: REACHED in frequency** by the combined stack (227.5/yr at PF 0.90 — frequency is no longer the constraint; holding PF > 1.2 at that frequency is).
- **150–200 trades/year at PF > 1.2: NOT reached** (combined: 227.5/yr at PF 0.90).
- **Frequency supply ceiling with non-ICT families:** the descriptive supply-ceiling stack (R6 + every family at its best-expectancy validation config, regardless of gate) reaches 966.5/yr at PF 0.95 / 37.6% win — raw supply can fill the band, but quality at that frequency is the binding constraint.
- **Win% at the max-frequency PF ≥ 1.2 stack:** the validation-selected max-frequency pick (max validation freq s.t. validation PF ≥ 1.2) scores **38.7% win at 384.7/yr, test PF 0.96** (2295 trades) — validation PF ≥ 1.2 does not survive to test at maximal frequency. On the descriptive test frontier, the fastest stack still holding test PF ≥ 1.2 is R6+VOL1 at 56.2/yr, 42.4% win, PF 1.23.
- **Max PF stack at ≥100/yr (test frontier, descriptive):** R6+WK1 — PF 1.18 at 109.8/yr, 41.5% win, 655 trades. Even the test-mined greedy frontier (hindsight subset choice) holds PF ≥ 1.2 only up to 48/yr — no stack of these streams, selected with hindsight, clears PF 1.2 at 100+/yr.
- **Paper portfolio G gate (combined PF > 1.2 at ≥100/yr): NOT cleared**.

## Families (predeclared grids)

| Family | TF | Grid | Configs |
| --- | --- | --- | ---: |
| MR-RSI (RSI extreme fade) | 1h | RSI(2) fade (long <lo, short >hi; pairs 5/95, 10/90, 15/85) and RSI(14) 30/70 variant; entry-based ATR stop (0.75/1.0/1.5 x ATR14); optional EMA200-side trend filter; targets 1R/1.5R/2R/partialBE. | 96 |
| MR-RSI (RSI extreme fade) | 4h | RSI(2) fade (long <lo, short >hi; pairs 5/95, 10/90, 15/85) and RSI(14) 30/70 variant; entry-based ATR stop (0.75/1.0/1.5 x ATR14); optional EMA200-side trend filter; targets 1R/1.5R/2R/partialBE. | 96 |
| MR-BB (Bollinger band fade) | 1h | Close beyond Bollinger(20,k) band (k 1.8/2.0/2.2) fades toward the mean; stop beyond the band extreme (candle extreme past the band) + 0.1/0.25 ATR; targets mid-band (R multiple recorded), 1R/1.5R/2R/partialBE. | 30 |
| MR-BB (Bollinger band fade) | 4h | Close beyond Bollinger(20,k) band (k 1.8/2.0/2.2) fades toward the mean; stop beyond the band extreme (candle extreme past the band) + 0.1/0.25 ATR; targets mid-band (R multiple recorded), 1R/1.5R/2R/partialBE. | 30 |
| MR-VWAP (Daily VWAP deviation reversion) | 1h | |close - daily VWAP| >= k*ATR (k 1.5/2/2.5, VWAP resets 00:00 UTC, causal) fades toward VWAP; stop 1 ATR beyond the decision candle extreme; targets VWAP (R recorded), 1R/1.5R/partialBE. | 12 |
| RANGE-DONCHIAN (Donchian breakout-retest) | 1h | Fresh close beyond Donchian(N) channel of prior N bars (N 20/30/55); entry after a retest of the channel edge within 12 bars that closes back beyond the edge; stop beyond retest extreme + 0.1 ATR. | 12 |
| RANGE-ASIAN (Asian range London breakout-retest) | 1h | Asian range 00:00-07:00 UTC high/low (>=5 asian candles); first London (07-12 UTC) breakout per side per day (close or wick variant); retest entry within 6/12 bars; stop beyond range edge + 0.1 ATR. | 16 |
| MOM-EMA (EMA pullback continuation) | 1h | Trend = fast EMA vs slow EMA plus fast-EMA 5-bar slope (pairs 20/50, 12/26); pullback bar dips into the fast-EMA zone (within 0.25 ATR, close held), continuation bar closes beyond the pullback extreme and the fast EMA; stop beyond pullback extreme + 0.1 ATR. | 8 |
| MOM-EMA (EMA pullback continuation) | 4h | Trend = fast EMA vs slow EMA plus fast-EMA 5-bar slope (pairs 20/50, 12/26); pullback bar dips into the fast-EMA zone (within 0.25 ATR, close held), continuation bar closes beyond the pullback extreme and the fast EMA; stop beyond pullback extreme + 0.1 ATR. | 8 |
| MOM-ADX (ADX breakout) | 1h | ADX(14) > 20/25/30 with +DI/-DI direction; fresh close beyond the prior 20-bar high/low in the ADX direction; entry-based ATR stop (1.0/1.5/2.0 x ATR14). | 36 |
| MOM-WEEKLY (Weekly-open bias EMA21 pullback) | 1h | Bias side = price vs week open (Mon 00:00 UTC); EMA21 pullback-continuation in the bias direction (same two-bar rule as MOM-EMA); optional confirmation candle (close vs its open in bias direction); stop beyond pullback extreme + 0.1 ATR. | 8 |
| VOL-COMPRESS (Volatility-compression breakout) | 1h | Compression = NR7 or inside-bar chain >=2 (mother-bar range) with ATR14 percentile (trailing 500) < 0.2/0.3/0.4; first close beyond the compression range within 6 bars enters; stop beyond the opposite range edge + 0.1 ATR; skip when risk > 2 ATR. | 12 |
| VOL-COMPRESS (Volatility-compression breakout) | 4h | Compression = NR7 or inside-bar chain >=2 (mother-bar range) with ATR14 percentile (trailing 500) < 0.2/0.3/0.4; first close beyond the compression range within 6 bars enters; stop beyond the opposite range edge + 0.1 ATR; skip when risk > 2 ATR. | 12 |

All families: decision at the decision candle close (indicators causal), entry next open, stop as specified, min-risk 0.3·ATR14, targets 1R/1.5R/2R/partialBE (50% @1R → breakeven → 2R) plus family price targets (BB mid-band, VWAP) whose R multiples are recorded per signal. Warmup 300 bars.

## Per-family results (test 2021→2026 pooled, validation-chosen configs)

| Family | Active folds | Cand/yr | Trades | /yr | Win (money) | Target-hit | PF | Exp (R) | Sum R | DD |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| MR-RSI-1h | 3/6 | 600.6 | 406 | 68.1 | 36.2% [32–41] | 28.1% | 0.97 | -0.020 | -8.1 | 33.0% |
| MR-RSI-4h | 5/6 | 156.6 | 361 | 60.5 | 37.1% [32–42] | 29.9% | 0.84 | -0.101 | -36.4 | 35.6% |
| MR-BB-1h | 0/6 | 473.0 | 0 | 0.0 | — | — | — | — | — | — |
| MR-BB-4h | 1/6 | 135.4 | 115 | 19.3 | 19.1% [13–27] | 15.7% | 0.73 | -0.231 | -26.6 | 26.2% |
| MR-VWAP-1h | 0/6 | 724.6 | 0 | 0.0 | — | — | — | — | — | — |
| RANGE-DONCHIAN-1h | 0/6 | 158.4 | 0 | 0.0 | — | — | — | — | — | — |
| RANGE-ASIAN-1h | 1/6 | 52.6 | 32 | 5.4 | 25.0% [13–42] | 25.0% | 0.64 | -0.280 | -9.0 | 9.5% |
| MOM-EMA-1h | 1/6 | 515.6 | 295 | 49.4 | 37.6% [32–43] | 25.8% | 1.00 | -0.000 | -0.0 | 31.0% |
| MOM-EMA-4h | 4/6 | 130.9 | 302 | 50.6 | 43.7% [38–49] | 27.8% | 1.00 | +0.002 | +0.6 | 22.3% |
| MOM-ADX-1h | 3/6 | 273.9 | 374 | 62.7 | 36.1% [31–41] | 29.1% | 1.00 | +0.000 | +0.1 | 22.6% |
| MOM-WEEKLY-1h | 1/6 | 591.5 | 243 | 40.7 | 38.7% [33–45] | 28.4% | 1.11 | +0.064 | +15.5 | 19.9% |
| VOL-COMPRESS-1h | 0/6 | 249.4 | 0 | 0.0 | — | — | — | — | — | — |
| VOL-COMPRESS-4h | 2/6 | 61.7 | 50 | 8.4 | 34.0% [22–48] | 28.0% | 0.89 | -0.075 | -3.7 | 14.6% |

Candidates/yr counts raw signals of the per-fold selected config (headline config where active, else the stack config, else the best-expectancy config) with entry in the test window, before busy rules. Headline trades count only folds where the PF ≥ 1.1 gate passed.

Gate-relaxed view (per-fold stack config where the expR > 0 gate passed, else the best-expectancy config — descriptive for families/folds that never became stack-eligible):

| Family | Stack-eligible folds | Trades | /yr | Win | PF | Exp (R) |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| MR-RSI-1h | 5/6 | 1283 | 215.1 | 36.5% | 0.87 | -0.087 |
| MR-RSI-4h | 6/6 | 452 | 75.8 | 37.4% | 0.92 | -0.049 |
| MR-BB-1h | 0/6 | 2331 | 390.7 | 26.3% | 0.84 | -0.127 |
| MR-BB-4h | 1/6 | 628 | 105.3 | 31.1% | 0.74 | -0.184 |
| MR-VWAP-1h | 1/6 | 1582 | 265.2 | 42.4% | 0.89 | -0.065 |
| RANGE-DONCHIAN-1h | 2/6 | 811 | 135.9 | 38.6% | 0.78 | -0.140 |
| RANGE-ASIAN-1h | 2/6 | 314 | 52.6 | 33.8% | 0.76 | -0.171 |
| MOM-EMA-1h | 3/6 | 1546 | 259.1 | 41.3% | 1.00 | +0.002 |
| MOM-EMA-4h | 5/6 | 467 | 78.3 | 45.0% | 1.05 | +0.025 |
| MOM-ADX-1h | 5/6 | 770 | 129.1 | 38.1% | 0.99 | -0.009 |
| MOM-WEEKLY-1h | 2/6 | 1679 | 281.4 | 41.0% | 0.97 | -0.014 |
| VOL-COMPRESS-1h | 1/6 | 1097 | 183.9 | 39.8% | 0.90 | -0.067 |
| VOL-COMPRESS-4h | 4/6 | 291 | 48.8 | 43.0% | 1.10 | +0.060 |

**Family verdicts:** no non-ICT family holds a PF > 1.1 edge on test at scale. MR-BB-1h, MR-VWAP-1h, RANGE-DONCHIAN-1h, VOL-COMPRESS-1h never cleared the validation PF ≥ 1.1 gate in any fold. The strongest test PF among families with ≥100 headline trades is MOM-WEEKLY-1h at PF 1.11 (243 trades, 38.7% win). Breakeven-at-scale families (PF ≈ 1.0 over ≥200 trades): MOM-EMA-1h (PF 1.00, 295tr); MOM-EMA-4h (PF 1.00, 302tr); MOM-ADX-1h (PF 1.00, 374tr) — real frequency, no net edge after spread. Validation PFs of 1.1–1.6 for the chosen configs repeatedly collapsed to 0.8–1.0 on test (see per-fold tables): with 30–120 validation trades behind many chosen configs and 8–96 configs per grid, winner's curse plus gold regime shifts (fade families winning in choppy validation windows, losing in trending test years) erase the apparent edge. The families are genuinely independent of the ICT streams (next section) — independence without edge adds frequency, not profit.

### MR-RSI-1h — RSI extreme fade

Chosen configs by fold: f0:stack-only RSI2_5-95_atr0.75_tf1_1.5R; f1:inactive; f2:RSI2_5-95_atr1.5_tf0_2R; f3:stack-only RSI2_5-95_atr1.5_tf1_1.5R; f4:RSI14_30-70_atr1_tf1_2R; f5:RSI14_30-70_atr1_tf1_2R.

| Year | Trades | Win | PF | Exp (R) | Sum R |
| --- | ---: | ---: | ---: | ---: | ---: |
| 2021 | 0 | — | — | — | — |
| 2022 | 0 | — | — | — | — |
| 2023 | 373 | 35.7% | 0.94 | -0.041 | -15.4 |
| 2024 | 0 | — | — | — | — |
| 2025 | 18 | 44.4% | 1.44 | +0.251 | +4.5 |
| 2026 | 15 | 40.0% | 1.31 | +0.186 | +2.8 |

Spread sensitivity (headline trades, selection frozen at 0.30): PF 0.99 @0.20 / 0.97 @0.30 / 0.92 @0.50; exp -0.050R @0.50; win 36.2% @0.50.

### MR-RSI-4h — RSI extreme fade

Chosen configs by fold: f0:RSI2_15-85_atr1_tf1_1R; f1:RSI14_30-70_atr0.75_tf0_2R; f2:RSI2_5-95_atr1.5_tf1_2R; f3:RSI2_15-85_atr1.5_tf1_2R; f4:stack-only RSI14_30-70_atr1_tf0_2R; f5:RSI14_30-70_atr1_tf0_2R.

| Year | Trades | Win | PF | Exp (R) | Sum R |
| --- | ---: | ---: | ---: | ---: | ---: |
| 2021 | 101 | 37.6% | 0.57 | -0.279 | -28.2 |
| 2022 | 72 | 33.3% | 0.95 | -0.037 | -2.7 |
| 2023 | 30 | 50.0% | 1.54 | +0.260 | +7.8 |
| 2024 | 83 | 41.0% | 0.97 | -0.014 | -1.1 |
| 2025 | 0 | — | — | — | — |
| 2026 | 75 | 30.7% | 0.77 | -0.163 | -12.2 |

Spread sensitivity (headline trades, selection frozen at 0.30): PF 0.85 @0.20 / 0.84 @0.30 / 0.82 @0.50; exp -0.116R @0.50; win 36.8% @0.50.

### MR-BB-1h — Bollinger band fade

Chosen configs by fold: f0:inactive; f1:inactive; f2:inactive; f3:inactive; f4:inactive; f5:inactive.
Mean R multiple of price targets (mid-band/VWAP) among test candidates of price-target configs: 4.64R.

| Year | Trades | Win | PF | Exp (R) | Sum R |
| --- | ---: | ---: | ---: | ---: | ---: |
| 2021 | 0 | — | — | — | — |
| 2022 | 0 | — | — | — | — |
| 2023 | 0 | — | — | — | — |
| 2024 | 0 | — | — | — | — |
| 2025 | 0 | — | — | — | — |
| 2026 | 0 | — | — | — | — |

Spread sensitivity (headline trades, selection frozen at 0.30): PF — @0.20 / — @0.30 / — @0.50; exp 0.000R @0.50; win 0.0% @0.50.

### MR-BB-4h — Bollinger band fade

Chosen configs by fold: f0:inactive; f1:BB20_k1.8_buf0.1_mid; f2:inactive; f3:inactive; f4:inactive; f5:inactive.
Mean R multiple of price targets (mid-band/VWAP) among test candidates of price-target configs: 4.68R.

| Year | Trades | Win | PF | Exp (R) | Sum R |
| --- | ---: | ---: | ---: | ---: | ---: |
| 2021 | 0 | — | — | — | — |
| 2022 | 115 | 19.1% | 0.73 | -0.231 | -26.6 |
| 2023 | 0 | — | — | — | — |
| 2024 | 0 | — | — | — | — |
| 2025 | 0 | — | — | — | — |
| 2026 | 0 | — | — | — | — |

Spread sensitivity (headline trades, selection frozen at 0.30): PF 0.74 @0.20 / 0.73 @0.30 / 0.69 @0.50; exp -0.270R @0.50; win 19.1% @0.50.

### MR-VWAP-1h — Daily VWAP deviation reversion

Chosen configs by fold: f0:inactive; f1:inactive; f2:stack-only VWAP_k2_1R; f3:inactive; f4:inactive; f5:inactive.
Mean R multiple of price targets (mid-band/VWAP) among test candidates of price-target configs: 2.25R.

| Year | Trades | Win | PF | Exp (R) | Sum R |
| --- | ---: | ---: | ---: | ---: | ---: |
| 2021 | 0 | — | — | — | — |
| 2022 | 0 | — | — | — | — |
| 2023 | 0 | — | — | — | — |
| 2024 | 0 | — | — | — | — |
| 2025 | 0 | — | — | — | — |
| 2026 | 0 | — | — | — | — |

Spread sensitivity (headline trades, selection frozen at 0.30): PF — @0.20 / — @0.30 / — @0.50; exp 0.000R @0.50; win 0.0% @0.50.

### RANGE-DONCHIAN-1h — Donchian breakout-retest

Chosen configs by fold: f0:stack-only DON55_retest12_2R; f1:stack-only DON55_retest12_1R; f2:inactive; f3:inactive; f4:inactive; f5:inactive.

| Year | Trades | Win | PF | Exp (R) | Sum R |
| --- | ---: | ---: | ---: | ---: | ---: |
| 2021 | 0 | — | — | — | — |
| 2022 | 0 | — | — | — | — |
| 2023 | 0 | — | — | — | — |
| 2024 | 0 | — | — | — | — |
| 2025 | 0 | — | — | — | — |
| 2026 | 0 | — | — | — | — |

Spread sensitivity (headline trades, selection frozen at 0.30): PF — @0.20 / — @0.30 / — @0.50; exp 0.000R @0.50; win 0.0% @0.50.

### RANGE-ASIAN-1h — Asian range London breakout-retest

Chosen configs by fold: f0:inactive; f1:stack-only ASIA_wick_retest6_2R; f2:inactive; f3:inactive; f4:inactive; f5:ASIA_close_retest6_2R.

| Year | Trades | Win | PF | Exp (R) | Sum R |
| --- | ---: | ---: | ---: | ---: | ---: |
| 2021 | 0 | — | — | — | — |
| 2022 | 0 | — | — | — | — |
| 2023 | 0 | — | — | — | — |
| 2024 | 0 | — | — | — | — |
| 2025 | 0 | — | — | — | — |
| 2026 | 32 | 25.0% | 0.64 | -0.280 | -9.0 |

Spread sensitivity (headline trades, selection frozen at 0.30): PF 0.65 @0.20 / 0.64 @0.30 / 0.62 @0.50; exp -0.300R @0.50; win 25.0% @0.50.

### MOM-EMA-1h — EMA pullback continuation

Chosen configs by fold: f0:inactive; f1:inactive; f2:inactive; f3:stack-only EMA20-50_pullback_2R; f4:stack-only EMA12-26_pullback_2R; f5:EMA12-26_pullback_2R.

| Year | Trades | Win | PF | Exp (R) | Sum R |
| --- | ---: | ---: | ---: | ---: | ---: |
| 2021 | 0 | — | — | — | — |
| 2022 | 0 | — | — | — | — |
| 2023 | 0 | — | — | — | — |
| 2024 | 0 | — | — | — | — |
| 2025 | 0 | — | — | — | — |
| 2026 | 295 | 37.6% | 1.00 | -0.000 | -0.0 |

Spread sensitivity (headline trades, selection frozen at 0.30): PF 1.01 @0.20 / 1.00 @0.30 / 0.99 @0.50; exp -0.008R @0.50; win 37.6% @0.50.

### MOM-EMA-4h — EMA pullback continuation

Chosen configs by fold: f0:EMA20-50_pullback_1R; f1:EMA20-50_pullback_2R; f2:EMA12-26_pullback_1.5R; f3:inactive; f4:stack-only EMA12-26_pullback_2R; f5:EMA12-26_pullback_2R.

| Year | Trades | Win | PF | Exp (R) | Sum R |
| --- | ---: | ---: | ---: | ---: | ---: |
| 2021 | 69 | 52.2% | 1.03 | +0.014 | +0.9 |
| 2022 | 60 | 40.0% | 0.94 | -0.031 | -1.9 |
| 2023 | 93 | 40.9% | 0.89 | -0.059 | -5.4 |
| 2024 | 0 | — | — | — | — |
| 2025 | 0 | — | — | — | — |
| 2026 | 80 | 42.5% | 1.16 | +0.087 | +6.9 |

Spread sensitivity (headline trades, selection frozen at 0.30): PF 1.02 @0.20 / 1.00 @0.30 / 0.98 @0.50; exp -0.012R @0.50; win 43.7% @0.50.

### MOM-ADX-1h — ADX breakout

Chosen configs by fold: f0:ADX14_thr25_atr2_2R; f1:stack-only ADX14_thr30_atr1.5_2R; f2:inactive; f3:stack-only ADX14_thr30_atr1.5_1.5R; f4:ADX14_thr30_atr1.5_2R; f5:ADX14_thr30_atr1.5_2R.

| Year | Trades | Win | PF | Exp (R) | Sum R |
| --- | ---: | ---: | ---: | ---: | ---: |
| 2021 | 134 | 36.6% | 0.88 | -0.070 | -9.4 |
| 2022 | 0 | — | — | — | — |
| 2023 | 0 | — | — | — | — |
| 2024 | 0 | — | — | — | — |
| 2025 | 124 | 38.7% | 1.15 | +0.095 | +11.8 |
| 2026 | 116 | 32.8% | 0.97 | -0.019 | -2.2 |

Spread sensitivity (headline trades, selection frozen at 0.30): PF 1.01 @0.20 / 1.00 @0.30 / 0.98 @0.50; exp -0.014R @0.50; win 36.1% @0.50.

### MOM-WEEKLY-1h — Weekly-open bias EMA21 pullback

Chosen configs by fold: f0:inactive; f1:inactive; f2:inactive; f3:inactive; f4:stack-only WEEKLY_ema21_confirm0_2R; f5:WEEKLY_ema21_confirm0_2R.

| Year | Trades | Win | PF | Exp (R) | Sum R |
| --- | ---: | ---: | ---: | ---: | ---: |
| 2021 | 0 | — | — | — | — |
| 2022 | 0 | — | — | — | — |
| 2023 | 0 | — | — | — | — |
| 2024 | 0 | — | — | — | — |
| 2025 | 0 | — | — | — | — |
| 2026 | 243 | 38.7% | 1.11 | +0.064 | +15.5 |

Spread sensitivity (headline trades, selection frozen at 0.30): PF 1.12 @0.20 / 1.11 @0.30 / 1.10 @0.50; exp 0.056R @0.50; win 38.7% @0.50.

### VOL-COMPRESS-1h — Volatility-compression breakout

Chosen configs by fold: f0:inactive; f1:inactive; f2:inactive; f3:inactive; f4:inactive; f5:stack-only VOLCOMP_pct0.4_2R.

| Year | Trades | Win | PF | Exp (R) | Sum R |
| --- | ---: | ---: | ---: | ---: | ---: |
| 2021 | 0 | — | — | — | — |
| 2022 | 0 | — | — | — | — |
| 2023 | 0 | — | — | — | — |
| 2024 | 0 | — | — | — | — |
| 2025 | 0 | — | — | — | — |
| 2026 | 0 | — | — | — | — |

Spread sensitivity (headline trades, selection frozen at 0.30): PF — @0.20 / — @0.30 / — @0.50; exp 0.000R @0.50; win 0.0% @0.50.

### VOL-COMPRESS-4h — Volatility-compression breakout

Chosen configs by fold: f0:inactive; f1:inactive; f2:stack-only VOLCOMP_pct0.4_2R; f3:VOLCOMP_pct0.3_2R; f4:VOLCOMP_pct0.3_2R; f5:stack-only VOLCOMP_pct0.3_1.5R.

| Year | Trades | Win | PF | Exp (R) | Sum R |
| --- | ---: | ---: | ---: | ---: | ---: |
| 2021 | 0 | — | — | — | — |
| 2022 | 0 | — | — | — | — |
| 2023 | 0 | — | — | — | — |
| 2024 | 26 | 23.1% | 0.58 | -0.336 | -8.7 |
| 2025 | 24 | 45.8% | 1.40 | +0.208 | +5.0 |
| 2026 | 0 | — | — | — | — |

Spread sensitivity (headline trades, selection frozen at 0.30): PF 0.90 @0.20 / 0.89 @0.30 / 0.86 @0.50; exp -0.094R @0.50; win 34.0% @0.50.

## Independence vs ICT R6

Overlap = share of family signals (per-fold stack config) landing same-direction within ±2 candles / ±2 hours of an R6-eligible signal (S1 tau-passed or S5) — the dedupe collision rate. Daily correlation = Pearson correlation of daily returns between the family's gate-relaxed standalone equity curve and the R6 stack curve (all calendar days 2021→2026; sparsity deflates these values, as in v10 — active-day correlation in the JSON restricts to days either curve moved).

| Family | Family signals | Overlap vs R6 | Daily corr vs R6 | Active-day corr |
| --- | ---: | ---: | ---: | ---: |
| MR-RSI-1h | 3583 | 1.3% (46) | -0.01 | -0.01 |
| MR-RSI-4h | 934 | 0.1% (1) | -0.02 | -0.02 |
| MR-BB-1h | 2822 | 0.1% (3) | -0.06 | -0.06 |
| MR-BB-4h | 808 | 0.0% (0) | -0.03 | -0.03 |
| MR-VWAP-1h | 4323 | 0.3% (15) | -0.09 | -0.09 |
| RANGE-DONCHIAN-1h | 945 | 1.9% (18) | 0.01 | 0.01 |
| RANGE-ASIAN-1h | 314 | 2.2% (7) | 0.01 | 0.02 |
| MOM-EMA-1h | 3076 | 1.1% (33) | 0.04 | 0.04 |
| MOM-EMA-4h | 781 | 1.5% (12) | 0.02 | 0.02 |
| MOM-ADX-1h | 1634 | 1.2% (20) | 0.03 | 0.03 |
| MOM-WEEKLY-1h | 3529 | 1.4% (48) | 0.01 | 0.01 |
| VOL-COMPRESS-1h | 1488 | 0.4% (6) | -0.01 | -0.01 |
| VOL-COMPRESS-4h | 368 | 3.0% (11) | 0.00 | 0.00 |

## Stack results

### R6 + one family at a time (validation-gated eligibility per fold)

| Stack | Trades | /yr | Win | PF | Exp (R) | Sum R | DD | Δfreq vs R6 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| R6 {S1,S5} | 142 | 23.8 | 48.6% [41–57] | 1.40 | +0.207 | +29.4 | 11.1% | — |
| R6+RSI1 | 884 | 148.2 | 38.1% [35–41] | 0.92 | -0.049 | -43.1 | 49.6% | +124.4/yr |
| R6+RSI4 | 594 | 99.6 | 40.2% [36–44] | 1.02 | +0.014 | +8.2 | 22.4% | +75.8/yr |
| R6+BB1 | 142 | 23.8 | 48.6% [41–57] | 1.40 | +0.207 | +29.4 | 11.1% | +0.0/yr |
| R6+BB4 | 257 | 43.1 | 35.4% [30–41] | 1.02 | +0.011 | +2.8 | 19.3% | +19.3/yr |
| R6+VWAP1 | 386 | 64.7 | 46.4% [41–51] | 0.97 | -0.015 | -5.7 | 38.2% | +40.9/yr |
| R6+DON1 | 345 | 57.8 | 43.5% [38–49] | 0.94 | -0.037 | -12.6 | 22.3% | +34.0/yr |
| R6+ASIA1 | 244 | 40.9 | 38.5% [33–45] | 0.96 | -0.029 | -7.0 | 24.3% | +17.1/yr |
| R6+EMA1 | 967 | 162.1 | 40.2% [37–43] | 1.11 | +0.065 | +63.0 | 29.9% | +138.3/yr |
| R6+EMA4 | 520 | 87.2 | 45.2% [41–49] | 1.15 | +0.076 | +39.8 | 22.2% | +63.4/yr |
| R6+ADX1 | 728 | 122.0 | 39.6% [36–43] | 1.05 | +0.031 | +22.7 | 17.3% | +98.2/yr |
| R6+WK1 | 655 | 109.8 | 41.5% [38–45] | 1.18 | +0.099 | +64.9 | 19.1% | +86.0/yr |
| R6+VOL1 | 335 | 56.2 | 42.4% [37–48] | 1.23 | +0.136 | +45.5 | 18.1% | +32.4/yr |
| R6+VOL4 | 285 | 47.8 | 44.9% [39–51] | 1.29 | +0.161 | +45.8 | 18.6% | +24.0/yr |

### Combined stacks

| Stack | Trades | /yr | Win | PF | Exp (R) | DD | Return (1% risk) |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| R6+ALL-ELIGIBLE (every validation-eligible family) | 3178 | 532.7 | 38.4% [37–40] | 0.95 | -0.029 | 77.7% | -69.9% |
| SUPPLY-CEILING (best-expectancy configs, ungated, descriptive) | 5766 | 966.5 | 37.6% [36–39] | 0.95 | -0.034 | 93.4% | -92.1% |
| **COMBINED (validation-selected subset, robust ladder)** | **1357** | **227.5** | **40.7% [38–43]** | **0.90** | **-0.062** | **72.8%** | **-61.1%** |
| MAXFREQ-PF12 (validation pick: max freq s.t. val PF ≥ 1.2) | 2295 | 384.7 | 38.7% [37–41] | 0.96 | -0.026 | 73.6% | -54.3% |
| MAXPF100 (validation pick: max PF s.t. val freq ≥100/yr) | 1051 | 176.2 | 41.7% [39–45] | 1.02 | +0.010 | 35.2% | +2.2% |

Combined per-fold picks (validation → test):

| Fold (test year) | Eligible families | Chosen subset | Val freq | Val PF | Test trades | Test PF | Test win |
| --- | --- | --- | ---: | ---: | ---: | ---: | ---: |
| 0 (2021) | RSI1, RSI4, DON1, EMA4, ADX1 | RSI4, DON1, EMA4, ADX1 | 335.9/yr | 1.26 | 346 | 0.87 | 41.9% |
| 1 (2022) | RSI4, BB4, DON1, ASIA1, EMA4, ADX1 | RSI4, DON1, EMA4, ADX1 | 267.5/yr | 1.30 | 308 | 0.87 | 37.7% |
| 2 (2023) | RSI1, RSI4, VWAP1, EMA4, VOL4 | RSI4, VWAP1 | 277.4/yr | 1.31 | 281 | 0.79 | 44.1% |
| 3 (2024) | RSI1, RSI4, EMA1, ADX1, VOL4 | RSI1, RSI4, VOL4 | 236.2/yr | 1.38 | 258 | 0.87 | 39.1% |
| 4 (2025) | RSI1, RSI4, EMA1, EMA4, ADX1, WK1, VOL4 | ADX1 | 120.3/yr | 1.38 | 135 | 1.11 | 38.5% |
| 5 (2026) | RSI1, RSI4, ASIA1, EMA1, EMA4, ADX1, WK1, VOL1, VOL4 | RSI1 | 34.9/yr | 1.40 | 29 | 1.76 | 48.3% |

Combined per-stream contribution (attributed after dedupe):

| Stream | Trades | Win | PF | Sum R |
| --- | ---: | ---: | ---: | ---: |
| ADX1 | 342 | 36.3% | 0.93 | -15.3 |
| DON1 | 85 | 36.5% | 0.57 | -25.6 |
| EMA4 | 125 | 46.4% | 0.97 | -2.0 |
| RSI1 | 144 | 38.9% | 0.87 | -11.6 |
| RSI4 | 272 | 40.1% | 0.90 | -17.0 |
| S1 | 28 | 78.6% | 3.20 | +13.9 |
| S5 | 110 | 40.9% | 1.22 | +14.3 |
| VOL4 | 24 | 29.2% | 0.78 | -3.9 |
| VWAP1 | 227 | 44.1% | 0.72 | -37.2 |

Combined per-year stability:

| Year | Trades | Win | PF | Exp (R) | Sum R | DD |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| 2021 | 346 | 41.9% | 0.87 | -0.074 | -25.7 | 30.4% |
| 2022 | 308 | 37.7% | 0.87 | -0.082 | -25.2 | 31.7% |
| 2023 | 281 | 44.1% | 0.79 | -0.118 | -33.3 | 33.7% |
| 2024 | 258 | 39.1% | 0.87 | -0.082 | -21.1 | 29.4% |
| 2025 | 135 | 38.5% | 1.11 | +0.068 | +9.2 | 12.6% |
| 2026 | 29 | 48.3% | 1.76 | +0.399 | +11.6 | 4.0% |

Combined spread sensitivity (selection frozen at 0.30): PF 0.92 @0.20 / 0.90 @0.30 / 0.86 @0.50.

### Frequency/quality frontier (test, descriptive across evaluated stacks)

| Stack | /yr | Win | PF | Exp (R) | Trades |
| --- | ---: | ---: | ---: | ---: | ---: |
| R6 {S1,S5} | 23.8 | 48.6% | 1.40 | +0.207 | 142 |
| R6+BB1 | 23.8 | 48.6% | 1.40 | +0.207 | 142 |
| R6+ASIA1 | 40.9 | 38.5% | 0.96 | -0.029 | 244 |
| R6+BB4 | 43.1 | 35.4% | 1.02 | +0.011 | 257 |
| R6+VOL4 | 47.8 | 44.9% | 1.29 | +0.161 | 285 |
| GREEDY-TEST R6+{VOL4} (mined) | 47.8 | 44.9% | 1.29 | +0.161 | 285 |
| R6+VOL1 | 56.2 | 42.4% | 1.23 | +0.136 | 335 |
| R6+DON1 | 57.8 | 43.5% | 0.94 | -0.037 | 345 |
| R6+VWAP1 | 64.7 | 46.4% | 0.97 | -0.015 | 386 |
| GREEDY-TEST R6+{VOL4,VOL1} (mined) | 79.3 | 41.6% | 1.20 | +0.116 | 473 |
| R6+EMA4 | 87.2 | 45.2% | 1.15 | +0.076 | 520 |
| R6+RSI4 | 99.6 | 40.2% | 1.02 | +0.014 | 594 |
| R6+WK1 | 109.8 | 41.5% | 1.18 | +0.099 | 655 |
| R6+ADX1 | 122.0 | 39.6% | 1.05 | +0.031 | 728 |
| R6+RSI1 | 148.2 | 38.1% | 0.92 | -0.049 | 884 |
| R6+EMA1 | 162.1 | 40.2% | 1.11 | +0.065 | 967 |
| MAXPF100 (validation-selected) | 176.2 | 41.7% | 1.02 | +0.010 | 1051 |
| GREEDY-TEST R6+{VOL4,VOL1,EMA1} (mined) | 202.0 | 40.0% | 1.11 | +0.067 | 1205 |
| COMBINED (validation-selected, robust ladder) | 227.5 | 40.7% | 0.90 | -0.062 | 1357 |
| GREEDY-TEST R6+{VOL4,VOL1,EMA1,EMA4} (mined) | 246.7 | 40.8% | 1.09 | +0.049 | 1472 |
| GREEDY-TEST R6+{VOL4,VOL1,EMA1,EMA4,BB4} (mined) | 265.3 | 39.2% | 1.05 | +0.029 | 1583 |
| GREEDY-TEST R6+{VOL4,VOL1,EMA1,EMA4,BB4,RSI4} (mined) | 317.8 | 39.3% | 1.02 | +0.014 | 1896 |
| GREEDY-TEST R6+{VOL4,VOL1,EMA1,EMA4,BB4,RSI4,WK1} (mined) | 345.0 | 38.9% | 1.01 | +0.003 | 2058 |
| MAXFREQ-PF12 (validation-selected) | 384.7 | 38.7% | 0.96 | -0.026 | 2295 |
| GREEDY-TEST R6+{VOL4,VOL1,EMA1,EMA4,BB4,RSI4,WK1,RSI1} (mined) | 440.2 | 38.6% | 0.98 | -0.010 | 2626 |
| GREEDY-TEST R6+{VOL4,VOL1,EMA1,EMA4,BB4,RSI4,WK1,RSI1,VWAP1} (mined) | 445.2 | 39.3% | 0.99 | -0.003 | 2656 |
| GREEDY-TEST R6+{VOL4,VOL1,EMA1,EMA4,BB4,RSI4,WK1,RSI1,VWAP1,ADX1} (mined) | 511.9 | 38.7% | 0.98 | -0.013 | 3054 |
| GREEDY-TEST R6+{VOL4,VOL1,EMA1,EMA4,BB4,RSI4,WK1,RSI1,VWAP1,ADX1,DON1} (mined) | 524.8 | 38.7% | 0.97 | -0.020 | 3131 |
| R6+ALL-ELIGIBLE | 532.7 | 38.4% | 0.95 | -0.029 | 3178 |
| GREEDY-TEST R6+{VOL4,VOL1,EMA1,EMA4,BB4,RSI4,WK1,RSI1,VWAP1,ADX1,DON1,ASIA1} (mined) | 532.7 | 38.4% | 0.95 | -0.029 | 3178 |
| SUPPLY-CEILING (best-exp configs) | 966.5 | 37.6% | 0.95 | -0.034 | 5766 |

GREEDY-TEST rows are **mined on the test set** (greedy PF-maximising subset path scored on test): they bound what in-sample subset choice could achieve and are **not** selection-clean evidence or a tradable product. They answer "does any stack of these streams hold PF > 1.2 at ≥100/yr even with hindsight?" — see the verdicts.

## GC transfer check (spot-trained components → GC=F ≥ 2025-07-01, 1.47y)

Spot validation (window 2023-06-19 → 2025-07-01) selected subset {RSI1, EMA4} (max val freq s.t. PF>=1.3, win>=45%, shrinkExp>0.03, trades>=50); ICT entry q25, S1 tau 0.425, greedy [sessNoAsia, sweepSess, newsFree]. Family configs were selected on spot validation and applied unchanged to GC candles (indicators recomputed causally on GC).

| GC stack | Trades | /yr | Win | PF | Exp (R) | DD |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| R6 {S1,S5} on GC | 18 | 12.2 | 55.6% | 1.89 | +0.401 | 5.0% |
| Combined stack on GC | 159 | 108.1 | 52.2% | 1.23 | +0.102 | 7.1% |

GC standalone families in the chosen subset: RSI1 20tr PF 1.33; EMA4 122tr PF 1.09. GC history in this repo starts 2025-01-20, so the transfer window is short and family warmup consumes part of the pre-cutoff GC history; treat as directional only.

## What the frequency arithmetic says

- Raw candidate supply across the 13 family rows (validation-chosen configs): **4124 candidates/year** before busy rules, dedupe and concurrency. The ICT ceiling was 54.6/yr; non-ICT families multiply raw supply several-fold, so candidate supply is no longer the binding constraint — **edge quality at frequency is**.
- After gates, dedupe and concurrency (b), the combined stack trades 227.5/yr at PF 0.90; the ungated supply ceiling trades 966.5/yr at PF 0.95. The gap between those two points is the price of quality: every gate that protects PF removes frequency.
- "Most trades winning" (>50% win) does not hold for the combined stack (40.7%); R6 alone wins 48.6%. Win rate and frequency trade off through target geometry: 1R/partial exits win more often but cap PF; 2R exits carry PF at lower win rates.

## Methodology notes

- Indicators: Wilder RSI/ADX and ATR from engine/indicators.mjs; Bollinger uses SMA20 ± k·(population sd); daily VWAP resets 00:00 UTC using typical price × Dukascopy volume (equal-weight fallback if volume is zero); ATR percentile is the rank of ATR14 within the trailing 500 bars; Donchian channels use the N bars strictly before the breakout bar; Asian range uses candles opening 00:00–06:59 UTC (complete before any London decision); week open is the first candle open of the Monday-start UTC week. All builders are truncation-invariant (test-v11.mjs).
- Validation windows: fold valStart comes from splitTrainVal on spot 1h candidates (70/30 by candidate count, as v8/v10); family validation signals satisfy entryTime ≥ valStart and labelEndTime ≤ testStart (purge by label end). Test signals satisfy testStart ≤ entryTime < testEnd.
- Selection multiplicity: 376 family configs plus subset search per fold were evaluated on validation only. Validation windows are 0.70–2.32 years; dense families have far more validation trades than the ICT streams did, which improves selection power, but winner's curse across ~376 configs remains — shrinkage expectancy and PF gates are the guardrails, and per-fold chosen configs are recorded in the JSON for audit.
- Dedupe across timeframes: stack-v10 compares 1h entry indices; v11 treats same-direction cross-stream entries as colliding when within 2 candles by 1h index **or** within 2 hours in time, so 4h family entries dedupe against 1h ICT entries on a time basis. For pure-1h stacks this matches v10 except across weekend gaps (time-close pairs with index distance >2 also collide).
- ICT replication trains only the mP (partial money-label) pooled meta: R6 {S1,S5} under fixed priority needs S1's mP scores/tau and S5's greedy stack; t2R ranking probabilities and m1R scores do not enter R6 trades.
- 2026 is a partial year (to 2026-12-20); pooled frequencies annualise over 5.97 years. CIs are Wilson 95%.

## Honest caveats

- **Selection-clean does not mean true.** Every family config and stack subset was chosen on validation, but validation windows are short and gold regimes shift; v10 showed validation PFs systematically overstate test PFs for subset selection. Read the combined stack's test PF as an estimate with regime risk, not a promise.
- **htfStack remains semi-clean** (v8 disclosure): S1's components were predeclared from v6, the stack config added post-hoc in v8. Any stack containing S1 inherits that status; forward paper evidence (portfolios D/E/F) is the clean confirmation path.
- Mean-reversion fades (RSI/BB/VWAP) systematically sell strength and buy weakness in a metal that trends hard in crisis years; their per-year tables show the regime dependence directly. A forward window landing in a strong trend regime can invert a fade family's backtest edge.
- Dukascopy spot is a CFD mid feed with small fractional volume; VWAP here is a tick-volume proxy, not exchange volume. Live spreads widen around news and rollovers beyond the flat 0.30 assumption — the 0.50 sensitivity column is the stress view. GC transfer uses the same spread model for comparability, not futures commission.
- 4h families share the 1h arena's price path (aggregation), so 1h/4h rows of the same family are correlated streams, not independent evidence; dedupe and concurrency limit double-counting in stacks but cannot create independence that is not there.
- Barriers are evaluated on candle extremes with SL-first ordering; intrabar path beyond that convention is unknowable from OHLC. Entries fill at the next open with no slippage beyond the spread charge.
- 80% win was not re-litigated here; this benchmark answers the frequency question (100+/yr, 150–200/yr at PF > 1.2) and reports win rates as measured.

## Paper portfolio G gate

Not cleared: the combined stack trades 227.5/yr at PF 0.90 (gate requires PF > 1.2 at ≥100/yr with ≥100 trades). No G spec is written. The existing forward paper portfolios (A–F) remain the confirmation path for the ICT edge; a G candidate would need a stack that holds PF > 1.2 while tripling R6's frequency, which this hunt did not find.

Reproduce: `node benchmark-v11.mjs` (candidate cache `/tmp/v8-cache.json`, chosen-config cache `/tmp/v11-cache.json`). Tests: `node test-v11.mjs`. Machine-readable results: `model/benchmark-v11-results.json`.
