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

## v2: strategy-based pipeline + 93% benchmark

v2 upgrades the lab from "predict every candle" to **selective strategy
trading**: a gradient-boosted-tree + logistic ensemble (35 causal features,
Platt-calibrated) feeds named strategies that trade only when regime,
confluence and model probability agree:

- **Confluence** — trending regime (EMA21/55 + ADX>20, flat in chop/extreme
  vol), pullback zone, RSI reset turn, MACD momentum turn, volume support
  (scored, tuned minimum), ATR exits with trailing after +1R.
- **Breakout Momentum** — Bollinger squeeze + volume breakout.
- **Mean Reversion** — BB extremes + RSI turn in range regime.
- **Model-only baseline** — every-candle signals, for comparison.

The 93% benchmark (strategy win rate on taken trades; model selective
accuracy at >=20% coverage) is evaluated walk-forward on **real** Coinbase
BTC-USD hourly data with purged splits, 24-candle embargo, and all tuning
on validation folds only. **Honest result: 93% was not hit on real data**
(best strategy: Breakout Momentum 44.0% win rate, 25 trades; model selective
accuracy 46.4%). Full tables, confidence intervals and verdict in
[BENCHMARK.md](BENCHMARK.md).

```bash
node data/fetch-real.mjs   # real public data (Coinbase, Kraken fallback; no key)
node benchmark.mjs         # walk-forward benchmark -> BENCHMARK.md
node train-v2.mjs          # final v2 model -> model/model-v2.json
```

## v3: primary signals + triple-barrier meta-labeling

v3 restructures the pipeline the way professional quant research does it:
**primary signals propose, a meta-model disposes.** Four sparse rule-based
primaries (trend breakout, pullback continuation, mean reversion,
volatility breakout; long+short) emit candidate events. Each candidate is
labelled by a **triple barrier** fixed before evaluation (stop 1.5×ATR =
1R, target 2.25×ATR = 1.5R, time barrier 18×4h / 72×1h candles, stop
assumed first on both-touch, costs in R). A meta-labeler (the v2 GBDT
ensemble) trains **only on candidates** to predict P(win); trades are
taken only above a calibrated threshold tuned on inner out-of-fold
validation. Evaluation is purged walk-forward (5 folds, embargo = time
barrier) on ~3 years of real Coinbase BTC-USD + ETH-USD data, 4h primary
and 1h for continuity, with precision–coverage curves at top 5/10/20/40%.

**Honest result: 93% was not hit** (success test: >=93% win rate with
>=30 test trades and PF>1). Closest: ETH-USD 1h pooled meta top-5% at
52.6% win rate over 38 trades, PF 1.17. Meta filtering improves on the
unfiltered primaries (e.g. BTC 4h PF 0.74 → 0.93, drawdown 35% → 16%) but
meta ranking skill is weak out-of-sample (test AUC 0.51–0.53), and
candidates start ~9 precision points below break-even. Full tables and
the "what would have to be true" analysis in
[BENCHMARK-V3.md](BENCHMARK-V3.md).

```bash
node data/fetch-v3.mjs     # ~3y BTC-USD + ETH-USD 1h (Coinbase public, no key)
node benchmark-v3.mjs      # walk-forward v3 benchmark -> BENCHMARK-V3.md
```

## How training works (v1)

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
| `data/fetch-real.mjs` | Real public data (Coinbase/Kraken, no key) |
| `engine/indicators.mjs` | SMA, EMA, RSI, MACD, Bollinger, ATR, ADX, VWAP-lite |
| `engine/strategy.mjs` | v1 features, logistic regression, signals, risk manager |
| `engine/features.mjs` | v2 causal features (35) + labels |
| `engine/model-v2.mjs` | Gradient boosting + logistic ensemble, Platt calibration |
| `engine/folds.mjs` | Purged walk-forward folds with embargo |
| `engine/strategy-v2.mjs` | Confluence / Breakout / Mean-Reversion strategies |
| `engine/backtest-v2.mjs` | Strategy backtester (next-open fills, trailing, time-stop) |
| `engine/backtest.mjs` | v1 event-driven backtester (fees + slippage) |
| `benchmark.mjs` | Walk-forward 93% benchmark -> `BENCHMARK.md` |
| `data/fetch-v3.mjs` | ~3y BTC/ETH 1h real data (Coinbase public, no key) |
| `engine/aggregate.mjs` | 1h -> 4h candle aggregation (complete buckets only) |
| `engine/triple-barrier.mjs` | Fixed-barrier labeling (1.5R/1R, SL-first, costs in R) |
| `engine/primary-v3.mjs` | Sparse primary candidate generators (4, long+short) |
| `engine/meta-v3.mjs` | Meta-labeler (events-only GBDT, Platt, tau) + R portfolio metrics |
| `benchmark-v3.mjs` | v3 walk-forward benchmark -> `BENCHMARK-V3.md` |
| `train.mjs` / `train-v2.mjs` | Training CLIs with human-feedback weighting |
| `run-backtest.mjs` | v1 walk-forward run + `RESULTS.md` |
| `paper-trade.mjs` | Paper trading loop with decision logging |
| `test.mjs` | Unit tests (62) |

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
