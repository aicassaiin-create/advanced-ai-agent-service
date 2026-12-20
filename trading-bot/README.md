# Trading Bot Lab — Trainable Paper-Trading Bot

A **trainable** trading research lab: a logistic-regression model learns from
labelled candles and from *your* approve/reject feedback, trades only with
paper money, and is backtested walk-forward so overfitting is visible.

> ⚠️ **Risk warning.** This is education/research tooling, **not financial
> advice** and not a money-making promise. Trading crypto is high-risk; most
> retail traders lose money. Nothing here guarantees profit. Paper results —
> especially on synthetic data — do not predict real-market results. Never
> trade money you cannot afford to lose. Consider professional advice before
> any real trading.

## Paper-first philosophy

- **Paper trading only by default.** There is no live order-placement code
  path enabled anywhere in this lab. The bot never connects to an exchange
  account.
- Public market data only: `data/fetch-klines.mjs` calls Binance's *public*
  klines endpoint, which needs **no API key**. If the network blocks it, a
  clearly-labelled synthetic dataset is generated instead.
- **No API keys in files, ever.** If you ever choose to go live (see roadmap
  below), keys live only in environment variables on *your own machine* —
  never in this repo, never in chat.

## How training works

1. **Features** per candle: RSI, MACD histogram, EMA-cross distance,
   Bollinger position, ATR %, volume z-score, 12-candle momentum.
2. **Labels:** 1 if price rises ≥ 1% within the next 12 candles, else 0.
3. **Model:** logistic regression implemented from scratch (gradient descent,
   L2 regularisation) → probability of a favourable move.
4. **Signals:** buy ≥ 0.60, sell ≤ 0.40, else hold.
5. **Risk manager:** max 20% of paper capital per position, stop-loss 2×ATR,
   take-profit 3×ATR, max 5 trades/day, kill-switch at 15% drawdown.
6. **Walk-forward honesty:** train on the first 70% of candles, test on the
   last 30% the model never saw. Compare train vs test accuracy in
   `RESULTS.md` — a big gap means overfitting.
7. **Train it your way (human feedback):** review `logs/paper.jsonl`, then
   add lines to `feedback.jsonl`:
   `{"timestamp":"2026-02-07T12:00:00Z","symbol":"BTCUSDT","decision":"approve","note":"clean breakout"}`
   Approved patterns get 2× weight on retrain; rejected get 0.25×.

## Run it

```bash
cd trading-bot
node test.mjs                     # 14 unit tests
node data/fetch-klines.mjs        # BTCUSDT 1h, 1000 candles (public data or synthetic fallback)
node train.mjs                    # train + save model/weights.json
node run-backtest.mjs             # walk-forward backtest -> RESULTS.md
node paper-trade.mjs              # paper session -> logs/paper.jsonl
```

Try other markets: `node data/fetch-klines.mjs ETHUSDT 4h 1000` then
`node train.mjs data/ETHUSDT-4h.json`.

## Files

| Path | What |
| --- | --- |
| `data/fetch-klines.mjs` | Public klines fetch + synthetic fallback |
| `engine/indicators.mjs` | SMA, EMA, RSI, MACD, Bollinger, ATR, VWAP-lite |
| `engine/strategy.mjs` | Features, logistic regression, signals, risk manager |
| `engine/backtest.mjs` | Event-driven backtester (fees + slippage) |
| `train.mjs` | Training CLI with human-feedback weighting |
| `run-backtest.mjs` | Walk-forward run + `RESULTS.md` |
| `paper-trade.mjs` | Paper trading loop with decision logging |
| `test.mjs` | Unit tests |

## Roadmap to live (only if you ever choose it)

Live trading is **not** included and stays off unless all of these are true:

1. Weeks of paper trading with stable, understood behaviour.
2. Your own exchange API keys, created by you, stored only as environment
   variables on your own device — with withdrawal permission **disabled** and
   IP restrictions on.
3. An explicit enable flag in your own fork, plus hard risk caps (daily loss
   limit, max position, kill-switch) enforced before any order.
4. Tiny size first; treat the first live month as paid education.

This lab deliberately ships without live order code. Adding it is your
decision, on your machine, with your keys — and the risk warnings above
apply in full.
