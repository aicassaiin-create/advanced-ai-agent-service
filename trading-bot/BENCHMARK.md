# Trading Pipeline v2 — 93% Benchmark (honest walk-forward)

> Paper trading only. Education/research tooling, **not financial advice**.
> Past backtest performance does not predict future results. No real orders
> were placed; no exchange account is connected; no API keys are used.

Generated: 2026-12-20T03:32:20.148Z

## Benchmark definition

- **Primary (strategy) target:** win rate >= 93% on **taken trades only**.
  Strategies are selective by design (regime gate + confluence + model
  probability); they do not trade every candle. Reported with selectivity %
  (trades / test candles), profit factor, expectancy per trade, max
  drawdown, and a Wilson 95% confidence interval for win rate.
- **Model target:** selective directional accuracy >= 93% on high-confidence
  signals (|p-0.5| >= delta) with coverage >= 20%, plus overall directional
  accuracy. Delta tuned on validation (inner OOF) only.
- **Protocol:** expanding walk-forward, 5 folds; purged splits with embargo
  = max label horizon (24 candles); features causal; scaler fitted on
  train only; hyperparameters, label horizon, Platt calibration, selective
  delta and strategy thresholds tuned only on inner out-of-fold predictions
  inside each train period. Test folds are untouched until scoring.
- **Labels:** directional — 1 if close rises over the next H candles, with
  H selected per fold on validation from {6, 12, 24}.
- **Costs:** 0.1% fee per side + 0.05% slippage; entries fill at next open;
  stop assumed before take-profit when both touch in one candle.

## Data

- **Real (primary):** BTC-USD 1h, 9000 candles from coinbase-public-candles, fetched 2026-12-20T03:24:53.610Z; range 2025-12-10T04:00:00.000Z → 2026-12-20T03:00:00.000Z; max gap 1h. Public data, no key.
- **Synthetic (sanity only):** BTCUSDT 1h, 1000 candles, synthetic=true. Synthetic numbers demonstrate the pipeline only and are **not market evidence**.

## Model results — REAL data

| Fold | Test range | Chosen model | Overall acc | Selective acc | Coverage | Majority baseline | Buy & hold |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 0 | 2026-05-14 → 2026-06-26 | gbdt-d2-t300-lr03-reg (h=24) | 45.5% | 44.6% | 60% | 55.9% | -24.76% |
| 1 | 2026-06-26 → 2026-08-09 | gbdt-d3-t200-lr05-reg (h=24) | 49.4% | 44.4% | 15% | 57.5% | 9.23% |
| 2 | 2026-08-09 → 2026-09-22 | gbdt-d2-t300-lr03-reg (h=12) | 52.7% | 55.7% | 43% | 54.8% | 31.90% |
| 3 | 2026-09-22 → 2026-11-05 | gbdt-d2-t240-lr05 (h=12) | 49.5% | 49.5% | 100% | 50.5% | -6.60% |
| 4 | 2026-11-05 → 2026-12-19 | gbdt-d2-t240-lr05 (h=12) | 40.6% | 40.6% | 100% | 59.4% | -41.60% |

**Aggregate (all test folds, 5260 samples):**
- Overall directional accuracy: **47.5%** (majority baseline 50.7%)
- Selective accuracy: **46.4%** at 64% coverage (3343 selected)
- Precision/recall (up class): 48.2% / 84.9%; (down class): 43.4% / 11.2%
- Confusion: TP 2201, FP 2367, TN 300, FN 392
- Brier score: 0.2538 (0.25 = coin flip)

## Strategy results — REAL data (primary benchmark)

| Strategy | Win rate (95% CI) | Trades | Selectivity | Profit factor | Expectancy/trade (USDT) | Return | Max DD |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Confluence | 38.0% [28%–49%] | 79 | 1.50% | 0.43 | -8.38 | -6.58% | 7.48% |
| Breakout Momentum | 44.0% [27%–63%] | 25 | 0.48% | 0.56 | -5.54 | -1.38% | 1.77% |
| Mean Reversion | 16.7% [5%–45%] | 12 | 0.23% | 0.06 | -15.42 | -1.85% | 1.85% |
| Model-only baseline | 36.4% [32%–41%] | 505 | 9.60% | 0.43 | -7.49 | -37.81% | 39.01% |
| Buy & hold (same test spans) | — | — | — | — | — | -40.87% | — |

Per-fold win rate (trades):

| Strategy | Fold 0 | Fold 1 | Fold 2 | Fold 3 | Fold 4 |
| --- | --- | --- | --- | --- | --- |
| Confluence | 50% (22) | 43% (7) | 38% (8) | 31% (26) | 31% (16) |
| Breakout Momentum | 17% (6) | 43% (7) | 83% (6) | 50% (4) | 0% (2) |
| Mean Reversion | 0% (1) | 50% (2) | 25% (4) | 0% (3) | 0% (2) |
| Model-only baseline | 35% (102) | 37% (91) | 36% (84) | 37% (115) | 36% (113) |

Strategy definitions:
- **Confluence:** trending regime only (EMA21/55 alignment + slope, ADX>20; flat in range regime or ATR percentile >=92) and model probability above tuned threshold are mandatory; then a confluence score over 4 factors — pullback to EMA21/BB-mid zone, RSI reset (dipped 40-55 within 3 candles, turning up; mirror down), MACD histogram momentum turn, volume z above tuned floor — must reach the tuned minimum (2-4). Exit: ATR stop/target (tuned 1.5-2x / 2-3.5x), trailing after +1R (tuned on/off), 24-candle time stop, optional model-reversal exit.
- **Breakout Momentum:** Bollinger squeeze (bandwidth percentile <25 within 5 candles) + close beyond band + volume surge + model support. Exit: 1.8xATR stop, 3xATR target, 36-candle time stop.
- **Mean Reversion:** range regime (ADX<22), close at BB extreme, RSI extreme turning back, model support; target BB mid / 1.5xATR, stop 1.5xATR, 18-candle time stop.
- **Model-only baseline:** trades every high-probability candle signal (the "every candle" comparison).
- Position size 20% of paper capital per trade, max 5 trades/day, 15% drawdown kill-switch. Shorts are simulated (paper).

## Verdict on the 93% target

**93% strategy win-rate target: NOT hit on real data.** Closest: Breakout Momentum at 44.0% win rate over 25 trades (selectivity 0.48%, 95% CI 27%–63%).

Model selective accuracy on real data: 46.4% at 64% coverage; overall directional accuracy 47.5% vs majority baseline 50.7%.

Why 93% is hard honestly: hourly BTC direction is close to a coin flip after costs; published and practical edges at this horizon are a few percentage points, not 40+. A 93% win rate with 2.5-3R targets would require near-perfect entries, which no causal feature set on public OHLCV honestly delivers. What could plausibly move the number: (1) more data (years, multiple symbols) for stabler estimates, (2) higher timeframe (4h/1d) where trends persist longer, (3) richer inputs (order-book, funding, on-chain) beyond OHLCV, (4) accepting far lower selectivity (a handful of trades can show 93%+ by luck — the CI column exposes that). We report the honest number instead of inflating it.

## Synthetic sanity run (NOT market evidence)

Model: overall 88.7%, selective 90.6% at 90% coverage (baseline 51.5%).

| Strategy | Win rate (95% CI) | Trades | Selectivity | Profit factor | Expectancy/trade (USDT) | Return | Max DD |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Confluence | 91.4% [78%–97%] | 35 | 7.61% | 5.35 | 4.80 | 1.68% | 0.44% |
| Breakout Momentum | 100.0% [44%–100%] | 3 | 0.65% | inf | 11.89 | 0.36% | 0.04% |
| Mean Reversion | 0.0% [0%–0%] | 0 | 0.00% | 0.00 | 0.00 | 0.00% | 0.00% |
| Model-only baseline | 83.1% [72%–90%] | 65 | 14.13% | 6.20 | 7.72 | 5.07% | 0.93% |
| Buy & hold (same test spans) | — | — | — | — | — | -1.99% | — |

Synthetic regimes are learnable by construction; high numbers here validate code paths (training, calibration, strategy plumbing), not trading edge.

## Methodology notes

- Features v2 (35 causal features): multi-horizon log returns, RSI 7/14/21, EMA ratios + slope, MACD hist/line/slope, Bollinger %B/bandwidth/mid-distance, ATR% + ATR percentile (volatility regime), volume z-score, OBV slope, candle body/wick ratios, hour-of-day cyclical, SMA distances, ADX + DI difference, lagged return/RSI/MACD.
- Model: gradient-boosted trees (histogram splits, Newton leaf values, row/feature subsampling) ensembled 70/30 with logistic regression on train-fitted scaler; class-weighted; Platt calibration fitted on inner OOF predictions.
- Hyperparameter grid per fold: gbdt-d3-t200-lr05, gbdt-d3-t120-lr10, gbdt-d4-t160-lr05, gbdt-d4-t100-lr10, gbdt-d2-t240-lr05, gbdt-d3-t300-lr03, gbdt-d4-t240-lr03, gbdt-d3-t200-lr05-reg, gbdt-d2-t300-lr03-reg x horizons {6, 12, 24} — selected by inner-OOF selective accuracy (coverage >= 20%).
- Strategy tuning objective: Wilson lower bound of win rate blended with profit factor; feasible requires >=12 validation trades, PF >= 1, positive expectancy. Exit variants (TP/stop multiples, trailing on/off, model-reversal on/off, long-only) are part of the tuned grid.
- Human-feedback weighting remains supported in train-v2.mjs (approve 2x, reject 0.25x); this benchmark run used no feedback entries.

## Honest caveats

- One symbol (BTC), one venue's public candles, ~12.5 months of hourly data. Results may not generalise across regimes, symbols, or timeframes.
- Backtests assume fills at next open with fixed slippage; real spreads, partial fills, and latency differ. Shorts are simulated without borrow/funding costs.
- Win rate is not profitability: a strategy can win often and still lose money if average loss >> average win. Judge by profit factor, expectancy and drawdown together.
- 93% was treated as a target to test honestly, not a number to manufacture. Thresholds were tuned on validation only; test folds were never used for tuning.
