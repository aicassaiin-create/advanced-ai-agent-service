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
- **Forward paper trading is live** (Gate 2, since 2026-12-20):
  `engine/paper-forward.mjs` runs the frozen v4.1 pooled meta model on
  live GC=F 1h candles across three paper portfolios (CHAMPION-1R,
  PARTIAL-12, PURE-2R). The model in `model/paper-meta-model.json` is
  frozen during the forward run — retrain **only at a monthly review**,
  versioned (`train --force` archives the previous version); a retrain
  restarts the forward-evidence clock. See
  [PAPER-TRADING.md](PAPER-TRADING.md).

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

## v4: pooled meta-labeling, gold ICT-A + MSS/displacement FVG primary

v4 pools candidate events across assets and timeframes under **global time
folds** (purged by label end time, >=72h embargo): gold ICT-A/C setups
(GC=F 1h, the XAUUSD proxy from [BENCHMARK-ICT-XAU.md](BENCHMARK-ICT-XAU.md)),
gold MSS+displacement FVG retraces (primary family from the
placebo-controlled [BENCHMARK-FVG.md](BENCHMARK-FVG.md); IFVG excluded),
plus the v3 crypto primaries (BTC/ETH 1h+4h). Features add ICT event
context (pool kind, displacement size, sweep depth, premium/discount,
distance to opposing liquidity, session flags), FVG Phase-1 context
(displacement multiple, size/ATR band, OB overlap, CE depth, pool kind)
and higher-timeframe/daily context (4h trend, prior-day range position,
daily EMA200 slope). Meta variants compared: gold-only, pooled, pooled
with gold ×3, and per-asset models as the controlled pooling test. A
news-exclusion test drops gold entries within ±30 min of CPI/NFP/FOMC
releases (FOMC dates real from federalreserve.gov; CPI/NFP rule-based
and labelled approximate).

**Honest result: 93% was not hit; the 80% milestone was not hit either.**
The closest >=30-trade config is now gold MSS+disp FVG + pooled meta
@tau at 1R (68.8% win, 32 trades, PF 1.75, +0.255R) — pooled training
lifts FVG precision from 62.2% unfiltered (test AUC 0.519 pooled vs
0.432 gold-only; gold-only ranking fails on 37 candidates). Gold ICT-A
unfiltered: 45.2% win, 31 trades, PF 1.59, +0.291R; pooledX3 @tau
48.1%, PF 1.88, +0.389R (27 trades; A ranking AUCs stay weak/noisy at
n=31). Pooling helps crypto ranking (pooled AUC beats per-asset models
on all four BTC/ETH combos), though crypto stays negative-expectancy
after costs. News exclusion is a near-no-op for gold A (0–2 of 31 trades
affected). Full tables in [BENCHMARK-V4.md](BENCHMARK-V4.md).

```bash
node benchmark-v4.mjs      # pooled walk-forward v4 benchmark -> BENCHMARK-V4.md
node test-v4.mjs           # v4 tests (folds, causality, news calendar, AUC)
```

## v6: the 80% hunt at 1:2 (gold MSS/displacement FVG)

v6 tests whether **80% win rate at 1:2 risk:reward** (pure 2R
target-hit definition, >= 30 test trades, PF > 1, selection-clean) is
reachable on gold MSS+displacement FVG trades. Levers, all selected on
validation data only: room-to-target (2R target before the nearest
opposing session pool / 1h swing / 4h swing), HTF bias confluence (4h
BOS trend, 4h EMA50 slope, premium/discount), exit structures (pure 2R;
50% partial at 1R + breakeven runner; structure trail after 1R —
partial structures reported under their own net-R>0 win definition),
entry depth/expiry (edge/25%/CE × 10/20/40), regime filters (ATR
percentile, ADX, session, day-of-week, vol expansion), ICT confluence
(breaker block, mitigation, OB quality score, judas swing), meta
upgrades (GBDT hyperparameter search, random forest, GBDT+logistic+RF
ensemble, Platt vs isotonic calibration), and greedy forward filter
selection. Meta training pools gold FVG + gold ICT-A/C + crypto
primaries relabelled at 2R.

**Honest result: 80%@2R was not hit — it is arithmetically unreachable
on the current GC pool.** Only 15 target wins exist among 46 filled
test candidates (protocol B), capping even oracle ranking at 50.0% for
>= 30 trades. Closest selection-clean config >= 30 trades: base
edge-20, 32.6% target-hit, PF 0.88. Pooled meta @tau lifts to 40.9%
(PF 1.17) on 22 trades; validation-greedy filter stacks overfit and
hurt on test. Strongest descriptive levers: HTF EMA50-slope alignment
and ATR-percentile >= 0.5. Best money structure (descriptive):
q25-10 entry + partial/BE exit (63.2% money-win, PF 1.24). Candidate
pool expansion (long XAUUSD history) is the prerequisite next lever;
protocols C/D run automatically once `data/XAUUSD-1h-long.json` exists.
Full tables in [BENCHMARK-V6.md](BENCHMARK-V6.md); v5 (training-data
expansion) in [BENCHMARK-V5.md](BENCHMARK-V5.md).

```bash
node benchmark-v6.mjs      # 80%@2R hunt -> BENCHMARK-V6.md
node test-v6.mjs           # v6 tests (exit barriers, room features, causality, purge)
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
| `engine/ict.mjs` / `engine/ict-strategies.mjs` | ICT detectors + mechanical strategies (BTC comparison) |
| `engine/ict-xau.mjs` | ICT adapted for gold: sessions, pools, setups A–D, execution |
| `data/fetch-xau.mjs` | Gold data (Yahoo GC=F + Coinbase PAXG, no key) |
| `engine/events-v4.mjs` | Pooled v4 event dataset (gold ICT + MSS/disp FVG + crypto primaries, HTF context) |
| `engine/meta-v4.mjs` | Global time folds, pooled meta training, AUC, gold/FVG portfolios |
| `engine/news-calendar.mjs` | CPI/NFP/FOMC release calendar (FOMC real; CPI/NFP rule-based) |
| `benchmark-v4.mjs` | v4 pooled walk-forward benchmark -> `BENCHMARK-V4.md` |
| `test-v4.mjs` | v4 tests (73): folds, causality, news DST, FVG family, shuffled-label AUC |
| `engine/exits-v6.mjs` | v6 exit structures: 50% partial at 1R + BE runner, structure trail after 1R |
| `engine/events-v6.mjs` | v6 candidates: MSS/disp FVG entry×exit outcome grid, room-to-target features, 2R pooled events |
| `engine/meta-v6.mjs` | v6 meta: random forest, isotonic calibration, hyperparameter search, greedy filters, frontier |
| `benchmark-v6.mjs` | v6 80%@2R hunt -> `BENCHMARK-V6.md` |
| `test-v6.mjs` | v6 tests (39): exit barriers, room features, truncation causality, fold purge |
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
