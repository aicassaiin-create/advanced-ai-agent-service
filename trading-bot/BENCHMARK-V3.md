# Trading Pipeline v3 — 93% Benchmark (meta-labeling, honest walk-forward)

> Paper trading only. Education/research tooling, **not financial advice**.
> Past backtest performance does not predict future results. No real orders
> were placed; no exchange account is connected; no API keys are used.

Generated: 2026-12-20T03:42:04.554Z

## Benchmark definition

- **Target:** win rate >= 93% on **trades actually taken** by a selective strategy (not every candle). Win = net R > 0 after costs. Judged together with profit factor, expectancy per trade (R), max drawdown, trade count, and Wilson 95% CI.
- **Success test (fixed before running):** 93% counts as hit ONLY if win rate >= 93% with >= 30 test trades AND profit factor > 1 on untouched test folds.
- **Barriers fixed before evaluation:** stop = 1.5×ATR(14) (1R), take-profit = 2.25×ATR (1.5R), time barrier 18 candles (4h) / 72 (1h). Entry at next candle open. If stop and target touch in one candle, stop is assumed first. Costs 0.1% fee/side + 0.05% slippage/side, converted to R. Win rate is never gamed by shrinking the target vs the stop.
- **Method:** rule-based primary signals emit sparse candidates (long+short); a meta-labeler (GBDT+logistic ensemble) trained ONLY on candidates predicts P(barrier win). Trade iff calibrated p >= tau, tau tuned per fold on inner out-of-fold validation to maximise expectancy subject to >= 15 validation trades. Precision-coverage at top 5/10/20/40% of candidates also reported.
- **Protocol:** expanding walk-forward, 5 folds per asset/timeframe; purged splits with embargo = time barrier (train labels must end before test starts); causal features only; scalers/Platt/tau fitted on train/inner-OOF only; test folds untouched until scoring. Portfolio: one position at a time, fixed 1% risk per trade for return/drawdown.

## Data

- **BTC-USD 1h (real):** 26298 candles from coinbase-public-candles, fetched 2026-12-20T03:40:16.093Z; range 2023-12-20T09:00:00.000Z → 2026-12-20T02:00:00.000Z; max gap 1h, 0 non-1h gaps. Public data, no key. 4h series aggregated in code (complete UTC-aligned buckets only).
- **ETH-USD 1h (real):** 26298 candles from coinbase-public-candles, fetched 2026-12-20T03:41:07.338Z; range 2023-12-20T09:00:00.000Z → 2026-12-20T02:00:00.000Z; max gap 1h, 0 non-1h gaps. Public data, no key. 4h series aggregated in code (complete UTC-aligned buckets only).
- Primary evaluation timeframe: **4h**. 1h runs included for continuity with v2.

## BTC-USD 4h (6573 candles, 3808 test candles)

Candidates (test folds pooled): 296 events; barrier-label win rate 39.2%, money win rate 39.2%, TP 33.8% / stop 54.7% / time 11.5%, avg cost 0.176R per trade. Buy & hold over test spans: -47.80%.
Meta ranking skill: test AUC 0.521 (0.5 = no ranking skill), inner-OOF AUC 0.557. AUC near 0.5 means the meta model cannot separate winners from losers out-of-sample, so coverage filtering cannot lift precision much.

| Config | Win rate (95% CI) | Trades | Sel. % candles | Sel. % cands | PF | Exp (R) | AvgWin/AvgLoss (R) | Return (1% risk) | Max DD |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| trend-breakout (unfiltered) | 37.4% [29%–46%] | 123 | 3.23% | 93.9% | 0.68 | -0.218 | 1.22 / -1.08 | -24.20% | 26.18% |
| trend-breakout (meta) | 42.9% [30%–57%] | 49 | 1.29% | 37.4% | 0.91 | -0.051 | 1.26 / -1.03 | -2.79% | 7.47% |
| pullback (unfiltered) | 42.7% [33%–53%] | 96 | 2.52% | 84.2% | 0.76 | -0.154 | 1.16 / -1.13 | -14.31% | 18.07% |
| pullback (meta) | 46.9% [31%–64%] | 32 | 0.84% | 28.1% | 0.85 | -0.094 | 1.16 / -1.20 | -3.20% | 9.59% |
| mean-reversion (unfiltered) | 33.3% [10%–70%] | 6 | 0.16% | 100.0% | 0.55 | -0.361 | 1.30 / -1.19 | -2.18% | 3.58% |
| mean-reversion (meta) | 25.0% [5%–70%] | 4 | 0.11% | 66.7% | 0.37 | -0.573 | 1.33 / -1.21 | -2.30% | 3.58% |
| vol-breakout (unfiltered) | 43.2% [30%–58%] | 44 | 1.16% | 97.8% | 0.78 | -0.143 | 1.18 / -1.15 | -6.41% | 11.71% |
| vol-breakout (meta) | 52.6% [32%–73%] | 19 | 0.50% | 42.2% | 1.09 | 0.050 | 1.17 / -1.20 | 0.82% | 3.52% |
| Pooled primaries (unfiltered) | 40.6% [34%–47%] | 217 | 5.70% | 73.3% | 0.74 | -0.171 | 1.20 / -1.10 | -31.95% | 35.35% |
| Pooled meta @tau | 45.8% [36%–56%] | 83 | 2.18% | 28.0% | 0.93 | -0.045 | 1.22 / -1.12 | -4.23% | 15.57% |
| Pooled meta top 5% | 41.7% [19%–68%] | 12 | 0.32% | 4.1% | 0.87 | -0.080 | 1.30 / -1.07 | -1.05% | 4.88% |
| Pooled meta top 10% | 30.4% [16%–51%] | 23 | 0.60% | 7.8% | 0.53 | -0.353 | 1.29 / -1.07 | -7.94% | 10.54% |
| Pooled meta top 20% | 39.5% [26%–54%] | 43 | 1.13% | 14.5% | 0.74 | -0.173 | 1.25 / -1.10 | -7.44% | 12.36% |
| Pooled meta top 40% | 41.7% [32%–52%] | 84 | 2.21% | 28.4% | 0.84 | -0.095 | 1.23 / -1.04 | -8.17% | 16.82% |
| Model-only (v2-style) | 40.8% [33%–49%] | 147 | 3.86% | 15.1% | 0.69 | -0.205 | 1.12 / -1.12 | -26.72% | 29.30% |

Precision–coverage (pooled candidates ranked by meta probability):

| Coverage | Candidates | Label precision | Trades (non-overlap) | Win rate | PF | Exp (R) |
| --- | --- | --- | --- | --- | --- | --- |
| top 5% | 15 | 40.0% | 12 | 41.7% | 0.87 | -0.080 |
| top 10% | 30 | 36.7% | 23 | 30.4% | 0.53 | -0.353 |
| top 20% | 60 | 40.0% | 43 | 39.5% | 0.74 | -0.173 |
| top 40% | 119 | 42.0% | 84 | 41.7% | 0.84 | -0.095 |

Per-fold pooled-meta stability:

| Fold | Test range | Train events | Test events | tau | Trades | Win rate | PF | Exp (R) |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 0 | 2025-03-22 → 2025-07-27 | 193 | 67 | 0.5 | 39 | 41.0% | 0.76 | -0.158 |
| 1 | 2025-07-27 → 2025-11-30 | 259 | 62 | 0.475 | 16 | 43.8% | 0.91 | -0.055 |
| 2 | 2025-12-01 → 2026-04-06 | 324 | 61 | 0.475 | 1 | 0.0% | 0.00 | -1.167 |
| 3 | 2026-04-06 → 2026-08-11 | 384 | 57 | 0.425 | 0 | 0.0% | 0.00 | 0.000 |
| 4 | 2026-08-11 → 2026-12-16 | 441 | 49 | 0.375 | 27 | 55.6% | 1.34 | 0.166 |

## ETH-USD 4h (6573 candles, 3808 test candles)

Candidates (test folds pooled): 287 events; barrier-label win rate 39.4%, money win rate 39.4%, TP 35.5% / stop 54.4% / time 10.1%, avg cost 0.118R per trade. Buy & hold over test spans: -31.51%.
Meta ranking skill: test AUC 0.522 (0.5 = no ranking skill), inner-OOF AUC 0.614. AUC near 0.5 means the meta model cannot separate winners from losers out-of-sample, so coverage filtering cannot lift precision much.

| Config | Win rate (95% CI) | Trades | Sel. % candles | Sel. % cands | PF | Exp (R) | AvgWin/AvgLoss (R) | Return (1% risk) | Max DD |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| trend-breakout (unfiltered) | 39.1% [31%–48%] | 110 | 2.89% | 96.5% | 0.81 | -0.125 | 1.34 / -1.07 | -13.55% | 21.80% |
| trend-breakout (meta) | 34.8% [23%–49%] | 46 | 1.21% | 40.4% | 0.69 | -0.219 | 1.38 / -1.07 | -9.89% | 14.67% |
| pullback (unfiltered) | 40.2% [31%–50%] | 97 | 2.55% | 82.2% | 0.83 | -0.105 | 1.25 / -1.02 | -10.28% | 12.31% |
| pullback (meta) | 58.3% [32%–81%] | 12 | 0.32% | 10.2% | 1.51 | 0.249 | 1.26 / -1.16 | 2.94% | 4.63% |
| mean-reversion (unfiltered) | 66.7% [35%–88%] | 9 | 0.24% | 100.0% | 1.97 | 0.363 | 1.11 / -1.12 | 3.26% | 1.18% |
| mean-reversion (meta) | 50.0% [10%–91%] | 2 | 0.05% | 22.2% | 1.32 | 0.172 | 1.43 / -1.09 | 0.33% | 1.09% |
| vol-breakout (unfiltered) | 39.1% [26%–54%] | 46 | 1.21% | 100.0% | 0.86 | -0.089 | 1.34 / -1.00 | -4.30% | 12.06% |
| vol-breakout (meta) | 30.0% [14%–52%] | 20 | 0.53% | 43.5% | 0.54 | -0.351 | 1.37 / -1.09 | -6.91% | 10.88% |
| Pooled primaries (unfiltered) | 39.9% [34%–47%] | 218 | 5.72% | 76.0% | 0.82 | -0.111 | 1.28 / -1.04 | -22.59% | 29.74% |
| Pooled meta @tau | 40.6% [30%–53%] | 64 | 1.68% | 22.3% | 0.85 | -0.100 | 1.35 / -1.09 | -6.67% | 14.75% |
| Pooled meta top 5% | 10.0% [2%–40%] | 10 | 0.26% | 3.5% | 0.15 | -0.780 | 1.38 / -1.02 | -7.56% | 7.56% |
| Pooled meta top 10% | 36.4% [20%–57%] | 22 | 0.58% | 7.7% | 0.73 | -0.180 | 1.37 / -1.06 | -4.04% | 5.30% |
| Pooled meta top 20% | 44.4% [31%–59%] | 45 | 1.18% | 15.7% | 1.03 | 0.020 | 1.37 / -1.06 | 0.55% | 6.64% |
| Pooled meta top 40% | 40.0% [31%–50%] | 90 | 2.36% | 31.4% | 0.81 | -0.128 | 1.34 / -1.10 | -11.47% | 20.79% |
| Model-only (v2-style) | 43.8% [23%–67%] | 16 | 0.42% | 22.5% | 0.70 | -0.174 | 0.92 / -1.02 | -2.84% | 7.14% |

Precision–coverage (pooled candidates ranked by meta probability):

| Coverage | Candidates | Label precision | Trades (non-overlap) | Win rate | PF | Exp (R) |
| --- | --- | --- | --- | --- | --- | --- |
| top 5% | 15 | 6.7% | 10 | 10.0% | 0.15 | -0.780 |
| top 10% | 29 | 31.0% | 22 | 36.4% | 0.73 | -0.180 |
| top 20% | 58 | 43.1% | 45 | 44.4% | 1.03 | 0.020 |
| top 40% | 115 | 41.7% | 90 | 40.0% | 0.81 | -0.128 |

Per-fold pooled-meta stability:

| Fold | Test range | Train events | Test events | tau | Trades | Win rate | PF | Exp (R) |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 0 | 2025-03-22 → 2025-07-27 | 189 | 55 | 0.425 | 0 | 0.0% | 0.00 | 0.000 |
| 1 | 2025-07-27 → 2025-11-30 | 245 | 55 | 0.425 | 10 | 70.0% | 2.67 | 0.560 |
| 2 | 2025-12-01 → 2026-04-06 | 301 | 60 | 0.5 | 9 | 44.4% | 0.98 | -0.013 |
| 3 | 2026-04-06 → 2026-08-11 | 360 | 59 | 0.45 | 23 | 30.4% | 0.55 | -0.339 |
| 4 | 2026-08-11 → 2026-12-16 | 418 | 58 | 0.45 | 22 | 36.4% | 0.73 | -0.187 |

## BTC-USD 1h (26298 candles, 15610 test candles)

Candidates (test folds pooled): 789 events; barrier-label win rate 39.7%, money win rate 39.7%, TP 39.7% / stop 59.9% / time 0.4%, avg cost 0.378R per trade. Buy & hold over test spans: -49.94%.
Meta ranking skill: test AUC 0.509 (0.5 = no ranking skill), inner-OOF AUC 0.548. AUC near 0.5 means the meta model cannot separate winners from losers out-of-sample, so coverage filtering cannot lift precision much.

| Config | Win rate (95% CI) | Trades | Sel. % candles | Sel. % cands | PF | Exp (R) | AvgWin/AvgLoss (R) | Return (1% risk) | Max DD |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| trend-breakout (unfiltered) | 40.8% [36%–46%] | 336 | 2.15% | 98.8% | 0.58 | -0.342 | 1.14 / -1.36 | -69.18% | 70.92% |
| trend-breakout (meta) | 43.0% [35%–51%] | 151 | 0.97% | 44.4% | 0.63 | -0.295 | 1.15 / -1.38 | -36.72% | 40.29% |
| pullback (unfiltered) | 39.5% [34%–45%] | 294 | 1.88% | 94.8% | 0.53 | -0.390 | 1.11 / -1.37 | -69.00% | 72.44% |
| pullback (meta) | 41.9% [34%–51%] | 129 | 0.83% | 41.6% | 0.57 | -0.348 | 1.10 / -1.39 | -36.85% | 43.85% |
| mean-reversion (unfiltered) | 38.2% [24%–55%] | 34 | 0.22% | 100.0% | 0.48 | -0.457 | 1.08 / -1.41 | -14.64% | 16.71% |
| mean-reversion (meta) | 38.1% [21%–59%] | 21 | 0.13% | 61.8% | 0.44 | -0.499 | 1.03 / -1.44 | -10.12% | 12.30% |
| vol-breakout (unfiltered) | 38.1% [29%–48%] | 105 | 0.67% | 100.0% | 0.52 | -0.402 | 1.12 / -1.34 | -35.00% | 35.88% |
| vol-breakout (meta) | 30.4% [19%–45%] | 46 | 0.29% | 43.8% | 0.37 | -0.594 | 1.15 / -1.36 | -24.22% | 25.26% |
| Pooled primaries (unfiltered) | 39.6% [36%–43%] | 632 | 4.05% | 80.1% | 0.54 | -0.373 | 1.13 / -1.36 | -91.03% | 92.06% |
| Pooled meta @tau | 41.2% [36%–47%] | 289 | 1.85% | 36.6% | 0.57 | -0.348 | 1.12 / -1.38 | -64.26% | 68.36% |
| Pooled meta top 5% | 50.0% [34%–66%] | 34 | 0.22% | 4.3% | 0.78 | -0.152 | 1.09 / -1.39 | -5.30% | 8.22% |
| Pooled meta top 10% | 50.0% [39%–61%] | 70 | 0.45% | 8.9% | 0.80 | -0.142 | 1.10 / -1.38 | -9.95% | 16.86% |
| Pooled meta top 20% | 42.6% [35%–51%] | 136 | 0.87% | 17.2% | 0.59 | -0.325 | 1.11 / -1.40 | -36.46% | 39.39% |
| Pooled meta top 40% | 38.8% [33%–45%] | 273 | 1.75% | 34.6% | 0.52 | -0.404 | 1.12 / -1.37 | -67.53% | 67.53% |
| Model-only (v2-style) | 41.3% [38%–45%] | 680 | 4.36% | 10.5% | 0.61 | -0.304 | 1.16 / -1.33 | -87.99% | 88.12% |

Precision–coverage (pooled candidates ranked by meta probability):

| Coverage | Candidates | Label precision | Trades (non-overlap) | Win rate | PF | Exp (R) |
| --- | --- | --- | --- | --- | --- | --- |
| top 5% | 40 | 52.5% | 34 | 50.0% | 0.78 | -0.152 |
| top 10% | 79 | 49.4% | 70 | 50.0% | 0.80 | -0.142 |
| top 20% | 158 | 41.8% | 136 | 42.6% | 0.59 | -0.325 |
| top 40% | 316 | 39.6% | 273 | 38.8% | 0.52 | -0.404 |

Per-fold pooled-meta stability:

| Fold | Test range | Train events | Test events | tau | Trades | Win rate | PF | Exp (R) |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 0 | 2025-03-06 → 2025-07-14 | 520 | 156 | 0.3 | 130 | 40.8% | 0.55 | -0.368 |
| 1 | 2025-07-14 → 2025-11-21 | 676 | 168 | 0.475 | 10 | 40.0% | 0.58 | -0.324 |
| 2 | 2025-11-21 → 2026-03-31 | 841 | 156 | 0.475 | 6 | 66.7% | 1.79 | 0.340 |
| 3 | 2026-03-31 → 2026-08-08 | 998 | 159 | 0.45 | 25 | 32.0% | 0.35 | -0.635 |
| 4 | 2026-08-08 → 2026-12-17 | 1159 | 150 | 0.3 | 118 | 42.4% | 0.62 | -0.301 |

## ETH-USD 1h (26298 candles, 15610 test candles)

Candidates (test folds pooled): 812 events; barrier-label win rate 37.2%, money win rate 37.2%, TP 37.1% / stop 62.4% / time 0.5%, avg cost 0.249R per trade. Buy & hold over test spans: -37.46%.
Meta ranking skill: test AUC 0.531 (0.5 = no ranking skill), inner-OOF AUC 0.580. AUC near 0.5 means the meta model cannot separate winners from losers out-of-sample, so coverage filtering cannot lift precision much.

| Config | Win rate (95% CI) | Trades | Sel. % candles | Sel. % cands | PF | Exp (R) | AvgWin/AvgLoss (R) | Return (1% risk) | Max DD |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| trend-breakout (unfiltered) | 38.0% [33%–43%] | 324 | 2.08% | 98.8% | 0.62 | -0.288 | 1.25 / -1.23 | -61.65% | 64.21% |
| trend-breakout (meta) | 43.8% [23%–67%] | 16 | 0.10% | 4.9% | 0.67 | -0.245 | 1.14 / -1.32 | -3.97% | 9.12% |
| pullback (unfiltered) | 35.3% [30%–41%] | 303 | 1.94% | 95.0% | 0.54 | -0.364 | 1.22 / -1.23 | -67.58% | 68.24% |
| pullback (meta) | 66.7% [35%–88%] | 9 | 0.06% | 2.8% | 1.58 | 0.260 | 1.06 / -1.34 | 2.31% | 1.53% |
| mean-reversion (unfiltered) | 38.6% [26%–53%] | 44 | 0.28% | 100.0% | 0.62 | -0.296 | 1.23 / -1.26 | -12.53% | 15.78% |
| mean-reversion (meta) | 0.0% [0%–0%] | 0 | 0.00% | 0.0% | 0.00 | 0.000 | 0.00 / 0.00 | 0.00% | 0.00% |
| vol-breakout (unfiltered) | 40.8% [33%–50%] | 120 | 0.77% | 99.2% | 0.70 | -0.220 | 1.26 / -1.24 | -23.89% | 28.13% |
| vol-breakout (meta) | 30.0% [11%–60%] | 10 | 0.06% | 8.3% | 0.44 | -0.473 | 1.24 / -1.21 | -4.69% | 5.99% |
| Pooled primaries (unfiltered) | 39.0% [35%–43%] | 654 | 4.19% | 80.5% | 0.64 | -0.268 | 1.24 / -1.23 | -83.57% | 84.79% |
| Pooled meta @tau | 50.0% [34%–66%] | 32 | 0.20% | 3.9% | 0.87 | -0.082 | 1.13 / -1.29 | -2.82% | 9.19% |
| Pooled meta top 5% | 52.6% [37%–68%] | 38 | 0.24% | 4.7% | 1.17 | 0.098 | 1.28 / -1.22 | 3.49% | 5.78% |
| Pooled meta top 10% | 45.3% [35%–57%] | 75 | 0.48% | 9.2% | 0.84 | -0.105 | 1.26 / -1.24 | -8.12% | 14.73% |
| Pooled meta top 20% | 38.0% [31%–46%] | 142 | 0.91% | 17.5% | 0.60 | -0.314 | 1.23 / -1.26 | -36.66% | 40.60% |
| Pooled meta top 40% | 39.7% [34%–46%] | 287 | 1.84% | 35.3% | 0.63 | -0.281 | 1.21 / -1.26 | -56.29% | 58.53% |
| Model-only (v2-style) | 37.8% [34%–42%] | 481 | 3.08% | 12.3% | 0.65 | -0.258 | 1.29 / -1.20 | -72.09% | 73.51% |

Precision–coverage (pooled candidates ranked by meta probability):

| Coverage | Candidates | Label precision | Trades (non-overlap) | Win rate | PF | Exp (R) |
| --- | --- | --- | --- | --- | --- | --- |
| top 5% | 41 | 48.8% | 38 | 52.6% | 1.17 | 0.098 |
| top 10% | 82 | 43.9% | 75 | 45.3% | 0.84 | -0.105 |
| top 20% | 163 | 37.4% | 142 | 38.0% | 0.60 | -0.314 |
| top 40% | 325 | 39.4% | 287 | 39.7% | 0.63 | -0.281 |

Per-fold pooled-meta stability:

| Fold | Test range | Train events | Test events | tau | Trades | Win rate | PF | Exp (R) |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 0 | 2025-03-06 → 2025-07-14 | 554 | 166 | 0.525 | 4 | 75.0% | 3.42 | 0.706 |
| 1 | 2025-07-14 → 2025-11-21 | 719 | 161 | 0.525 | 3 | 66.7% | 2.22 | 0.465 |
| 2 | 2025-11-21 → 2026-03-31 | 878 | 154 | 0.5 | 3 | 66.7% | 2.28 | 0.494 |
| 3 | 2026-03-31 → 2026-08-08 | 1032 | 175 | 0.5 | 9 | 44.4% | 0.80 | -0.138 |
| 4 | 2026-08-08 → 2026-12-17 | 1209 | 156 | 0.425 | 13 | 38.5% | 0.36 | -0.544 |

## Verdict on the 93% target

**93% target: NOT hit** under the success test (win rate >= 93% with >= 30 test trades and PF > 1).
Closest honest configuration (>= 30 trades): **ETH-USD 1h — Pooled meta top 5%** at 52.6% win rate [37%–68%] over 38 trades, PF 1.17, expectancy 0.098R/trade.
Best expectancy configuration (>= 30 trades): ETH-USD 1h — Pooled meta top 5% at 0.098R/trade (win rate 52.6%, PF 1.17, 38 trades).
Highest raw win rate overall was 66.7% (ETH-USD 4h — mean-reversion (unfiltered)) but on only 9 trades — small-sample noise, CI [35%–88%]; it does not count toward the target.

## What would have to be true for 93%

- At a fixed 1.5R target vs 1R stop, break-even precision before costs/time-exits is **40%** (p×1.5 = (1−p)×1). Using the observed BTC 4h pooled avg win 1.20R / avg loss -1.10R (net of costs, incl. time exits), empirical break-even precision is **48.0%**.
- The unfiltered primaries start below break-even: BTC 4h candidate base precision is 39.2% vs the 48.0% empirical break-even, so the meta filter must add ~9 points of precision just to reach zero expectancy — before any progress toward 93%. Meta test AUCs (BTC-USD 4h 0.52, ETH-USD 4h 0.52, BTC-USD 1h 0.51, ETH-USD 1h 0.53) show how much ranking skill was available to do that lifting.
- A true 93% win rate at these barriers implies expectancy ≈ 1.32R/trade gross and PF ≈ 14.4 at the observed win/loss sizes — an edge no public-OHLCV causal system has demonstrated at this horizon.
- Observed meta precision at each coverage (BTC 4h): top 5% → label precision 40.0%, portfolio win 41.7% (12 trades); top 10% → label precision 36.7%, portfolio win 30.4% (23 trades); top 20% → label precision 40.0%, portfolio win 39.5% (43 trades); top 40% → label precision 42.0%, portfolio win 41.7% (84 trades). The gap to 93% is visible at every coverage, including the most selective.
- Sample size honesty: even a genuine 93% observed rate needs trades to mean anything — Wilson 95% lower bounds at 93%: n=30 → [79%–98%], n=100 → [86%–97%], n=300 → [90%–95%], n=1000 → [91%–94%].

## Methodology notes

- Primaries: (a) trend-breakout — Donchian-20 breakout + EMA50 slope agreement + ADX>20; (b) pullback — EMA21/55 regime, pullback touch of EMA21 within 3 candles, RSI reset turn; (c) mean-reversion — ADX<20, Bollinger %B extreme with RSI turning back; (d) vol-breakout — Bollinger bandwidth percentile <20 within 5 candles + close beyond band + volume z>1.5. Per-(primary,side) cooldown 6 candles (4h) / 24 (1h).
- Meta features: 35 causal v2 features side-aligned (directional features × side; wicks/close-position mirrored) + context (primary one-hot, stop distance %, causal cost-in-R estimate, EMA21/BB-mid distances in ATR units, Donchian extension, regime/squeeze flags). Model: GBDT (180 trees, depth 2) + logistic ensemble, Platt on inner OOF.
- Model-only baseline: v2-style directional ensemble (label = direction over the time-barrier horizon), delta tuned on inner OOF at >=20% coverage, same triple-barrier exits/portfolio — included for reference, not as a v3 candidate.
- Returns/drawdown use closed-trade equity at fixed 1% risk per trade (intra-trade mark-to-market drawdown would be deeper). Shorts simulated without borrow/funding costs.

## Honest caveats

- Two symbols, one venue's public candles, ~3 years. Results may not generalise across regimes, symbols, or timeframes; 4h buckets spanning data gaps are dropped, and index-based features treat the remaining series as contiguous.
- Backtests assume next-open fills with fixed slippage; real spreads, partial fills and latency differ. Barrier fills assume the barrier price is achievable intrabar.
- Win rate is not profitability: judge PF, expectancy and drawdown together. A 93% win rate at 1.5R would be extraordinary; treat any near-93% small-sample number as noise until its CI says otherwise.
- 93% was treated as a target to test honestly, not a number to manufacture: barriers were fixed before evaluation, thresholds tuned on validation only, test folds never used for tuning.

Reproduce: `node data/fetch-v3.mjs && node benchmark-v3.mjs`. Machine-readable results: `model/benchmark-v3-results.json`.
