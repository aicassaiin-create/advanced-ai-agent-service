# Trading Bot Lab — Results

> Paper trading only. Education/research tooling, not financial advice.
> Past backtest performance does not predict future results.

Paper-to-live gates (what must be true before any real funds):
[LIVE-READINESS.md](LIVE-READINESS.md).

## v4 benchmark (pooled meta-labeling; gold ICT-A + MSS/displacement FVG primary) — see BENCHMARK-V4.md

Pipeline v4 pools candidate events across assets/timeframes (gold ICT-A/C
and gold MSS+displacement FVG retraces on GC=F 1h + v3 crypto primaries
on BTC/ETH 1h+4h) under global time folds purged by label end time, and
asks whether pooling lifts the gold meta filters. The FVG family (from
the placebo-controlled FVG study, BENCHMARK-FVG.md: MSS+displacement is
the real conditional edge, Δ+1.02R vs placebo; IFVG excluded) is a
primary event family with Phase-1 features; its 1R geometry is primary,
1.5R a sensitivity. Gold ICT parameters are re-tuned per fold on train
inner folds only; FVG parameters are the FVG study's frozen ones. The
ICT-XAU A-noKZ baseline reproduces exactly (24 trades, 54.2%, PF 2.05,
+0.343R). Headline honest numbers (v4 folds):

- **93% target: NOT hit. 80% milestone: NOT hit.** Closest honest
  config (>= 30 trades): **gold MSS+disp FVG + pooled meta @tau (1R)** —
  68.8% win [51–82] over 32 trades, PF 1.75, +0.255R/trade — 11.3 points
  short of 80% (FVG study's closest was 67.7%, 12.3 short). Best
  expectancy >= 30 trades: FVG + pooled @tau at 1.5R outcomes —
  +0.334R (59.4%, PF 1.77, 32 trades).
- **Pooling is the lever for FVG ranking; gold-only ranking fails.**
  FVG unfiltered: 62.2% [46–76], 37 trades, PF 1.30, +0.124R. Pooled
  meta lifts precision to 68.8% at >= 30 trades with PF > 1 (test AUC
  0.519, n=37). GoldOnly meta *hurts* FVG: 52.4%, 21 trades, PF 0.92,
  -0.042R (AUC 0.432 — anti-ranking on 37 candidates). PooledX3: 66.7%,
  30 trades, PF 1.61, +0.219R (AUC 0.450). Ranking skill remains weak
  in absolute terms — the lift comes from dropping a handful of
  candidates, and top-20% descriptive precision is 75% on only
  8 candidates.
- **Gold ICT-A:** unfiltered 45.2% [29–62], 31 trades, PF 1.59,
  +0.291R. With FVG events in the training pools: pooledX3 @tau 48.1%,
  27 trades, PF 1.88, +0.389R; pooled @tau 38.9%, 18 trades, PF 1.51,
  +0.248R; goldOnly @tau 45.5%, 11 trades, PF 1.76, +0.304R. Test AUC
  on A stays weak/noisy (goldOnly 0.525, pooled 0.416, pooledX3 0.429;
  n=31) — expectancy lifts at these counts are within fold noise.
- **Crypto pooling:** pooled AUC beats per-asset models on all four
  asset/TF combos (e.g. ETH-4h 0.601 vs 0.533), and pooled top-5%
  expectancy beats assetOnly top-5% on 3 of 4 combos — but every
  crypto config with >= 30 trades remains negative-expectancy after
  costs.
- **News exclusion (CPI/NFP/FOMC ±30 min):** near-zero effect on gold A —
  exact-calendar (NFP+FOMC) exclusion removes 0 of 31 trades; adding
  approximate CPI removes 2 (which averaged +0.384R). Gold A entries
  rarely land in release windows at 1h resolution.
- At gold A's observed win/loss sizes (avg win 1.74R / avg loss -0.90R),
  empirical break-even precision is 34.1%; a true 93% win rate would
  imply PF ≈ 25.7. At FVG 1R sizes (avg win 0.87R / avg loss -1.10R),
  empirical break-even is 55.9%; a true 80% implies PF ≈ 3.2. The gap
  to both milestones remains large.

Full tables (variants, coverage curves, AUC comparison, per-fold
stability, news diagnostics): [BENCHMARK-V4.md](BENCHMARK-V4.md).
Run it yourself: `node benchmark-v4.mjs` (data already in `data/`).

## v3 benchmark (real data, meta-labeling) — see BENCHMARK-V3.md

Pipeline v3 (rule-based primary signals + triple-barrier labels at fixed
1.5R target / 1R stop + GBDT meta-labeler trained only on candidates,
purged walk-forward with time-barrier embargo, all tuning on inner OOF)
was benchmarked on **real** Coinbase BTC-USD and ETH-USD data, ~3 years
of hourly candles (26,298 per asset, 2023-12-20 → 2026-12-20), primary
evaluation on 4h with 1h for continuity. Headline honest numbers
(win rate on taken trades, PF, expectancy in R):

- **93% target: NOT hit** under the pre-stated success test (win rate
  >= 93% with >= 30 test trades and PF > 1). Closest honest config:
  ETH-USD 1h pooled meta top-5% coverage — **52.6%** win rate
  [37%–68%] over 38 trades, PF 1.17, +0.098R/trade.
- BTC-USD 4h: pooled unfiltered 40.6% (217 trades, PF 0.74, -0.171R) →
  pooled meta @tau 45.8% (83 trades, PF 0.93, -0.045R). Meta improves
  selectivity and drawdown (35.4% → 15.6%) but stays below break-even.
- ETH-USD 4h: pooled unfiltered 39.9% (218, PF 0.82) → meta @tau 40.6%
  (64, PF 0.85). BTC-USD 1h: 39.6% (632, PF 0.54) → meta 41.2%
  (289, PF 0.57); 1h costs average 0.25–0.38R/trade and dominate.
- Meta ranking skill is weak out-of-sample (test AUC 0.51–0.53 across
  combos vs 0.5 = none). Unfiltered candidates start at ~39% precision
  vs a 48% empirical break-even at these barriers, so the meta filter
  must add ~9 points just to reach zero expectancy; the best observed
  lift (ETH 1h top-5%) reaches ~49% label precision. The gap to 93%
  remains large at every coverage.

Full per-asset/timeframe/strategy tables, precision–coverage curves,
per-fold stability, and the "what would have to be true" analysis:
[BENCHMARK-V3.md](BENCHMARK-V3.md). Run it yourself:
`node data/fetch-v3.mjs && node benchmark-v3.mjs`.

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
