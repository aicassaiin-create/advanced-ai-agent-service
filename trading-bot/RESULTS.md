# Trading Bot Lab — Results

> Paper trading only. Education/research tooling, not financial advice.
> Past backtest performance does not predict future results.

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
