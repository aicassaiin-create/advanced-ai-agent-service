# Trading Bot Lab — Results

> Paper trading only. Education/research tooling, not financial advice.
> Past backtest performance does not predict future results.

## v2 benchmark (real data, strategy-based) — see BENCHMARK.md

Pipeline v2 (35 causal features, gradient-boosted trees + logistic ensemble,
Platt calibration, purged walk-forward with 24-candle embargo, all tuning on
validation only) was benchmarked on **real** Coinbase BTC-USD hourly data
(9,000 candles, 2025-12-10 → 2026-12-20). Headline honest numbers:

- Model: overall directional accuracy **47.5%**, selective accuracy **46.4%**
  at 64% coverage (majority baseline 50.7%). The 93% model target was **not** hit.
- Strategies (win rate on taken trades): Confluence **38.0%** (79 trades,
  selectivity 1.50%, PF 0.43), Breakout Momentum **44.0%** (25 trades, PF 0.56),
  Mean Reversion **16.7%** (12 trades), model-only baseline **36.4%** (505 trades).
  The 93% strategy win-rate target was **not** hit on real data; closest is
  Breakout Momentum. All strategies lost money after costs on this data;
  buy-and-hold over the same test spans was -40.87%.
- Synthetic sanity run: model selective 90.6%, Confluence win rate 91.4%
  (35 trades) — pipeline validation only, **not** market evidence.

Full per-fold tables, confidence intervals, methodology and verdict:
[BENCHMARK.md](BENCHMARK.md). Run it yourself: `node data/fetch-real.mjs && node benchmark.mjs`.

## v1 results (synthetic data, for history)

- **Data:** BTCUSDT 1h, 1000 candles, synthetic=true (SYNTHETIC fallback — Binance public API returned HTTP 451 from this network; metrics below demonstrate the pipeline, not real market behaviour)
- **Walk-forward:** trained on first 70% (700 candles), tested on last 30% (300 candles)
- **Model:** logistic regression on 7 features (RSI, MACD hist, EMA cross, Bollinger position, ATR%, volume z-score, momentum)
- **Label:** price rises >= 1% within 12 candles
- **Train accuracy:** 86.2% | **Test accuracy:** 86.3% | Majority-class baseline: 66.6%
- **Test confusion:** TP 167, FP 16, TN 92, FN 25

## Test-segment backtest (unseen data, fees 0.1% + slippage 0.05% included)

| Metric | Value |
| --- | --- |
| Start capital (paper) | 10000 USDT |
| Final equity | 10285.45 USDT |
| Total return | 2.85% |
| Buy & hold (same segment) | 27.89% |
| Trades | 24 |
| Win rate | 95.8% |
| Profit factor | 189.38 |
| Max drawdown | 0.1% |
| Sharpe (approx, annualised) | 35.41 |
| Kill-switch triggered | false |

## Train-segment backtest (seen data — for overfitting comparison)

| Metric | Value |
| --- | --- |
| Total return | 3.5% |
| Trades | 30 |
| Win rate | 96.7% |
| Max drawdown | 0.14% |

## Honest caveats

- This run used SYNTHETIC data because the Binance public API was unreachable (HTTP 451) from this machine. Synthetic regimes are learnable by construction, so accuracies here are inflated versus real markets. Re-run `node data/fetch-klines.mjs` on a network where the API responds, then retrain.
- Test accuracy above baseline does not mean profitable trading: fees, slippage, and false positives (FP 16) eat returns.
- The risk manager caps position size at 20% of paper capital, stops at 2x ATR, takes profit at 3x ATR, max 5 trades/day, kill-switch at 15% drawdown.
- No real orders were placed. This lab never connects to an exchange account.

## How to train it your way

1. Fetch fresh data: `node data/fetch-klines.mjs ETHUSDT 4h 1000`
2. Review paper trades in `logs/paper.jsonl`; add approvals/rejections to `feedback.jsonl` as `{"timestamp":"<ISO>","symbol":"BTCUSDT","decision":"approve","note":"why"}`
3. Retrain: `node train.mjs` — approved patterns get 2x weight, rejected get 0.25x.
4. Re-run: `node run-backtest.mjs && node paper-trade.mjs`
