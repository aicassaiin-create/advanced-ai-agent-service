# Trading Pipeline v4 — Pooled Meta-Labeling, Gold ICT-A Primary (honest walk-forward)

> Paper trading only. Education/research tooling, **not financial advice**.
> Past backtest performance does not predict future results. No real orders
> were placed; no exchange/broker account is connected; no API keys are used.

Generated: 2026-12-20T03:51:19.298Z

## Benchmark definition

- **Target:** win rate >= 93% on **trades actually taken** by a selective strategy (not every candle). Win = net R > 0 after costs. Judged with profit factor, expectancy (R), max drawdown, trade count, Wilson 95% CI.
- **Success test (fixed before running):** 93% counts as hit ONLY if win rate >= 93% with >= 30 test trades AND profit factor > 1 on untouched test folds.
- **Primary target:** gold ICT-A (2022 Model) candidates on GC=F 1h. Unfiltered ICT-XAU baseline: 54.2% win, 24 trades, PF 2.05, +0.343R (see reproduction below).
- **Geometries fixed before evaluation (no win-rate gaming):** gold — stop beyond sweep extreme + 0.1·ATR (C: beyond OB edge), target 2R, time stop 24h, entry on zone touch → next open, costs 0.04%/side; crypto — stop 1.5·ATR (1R), target 2.25·ATR (1.5R), time barrier 72 (1h) / 18 (4h), entry next open, costs 0.1% fee + 0.05% slippage/side. SL assumed first on same-candle double touch.
- **Method:** candidate events (gold ICT-A/C setups that filled; v3 crypto primaries) are labelled by their standalone barrier outcome (money-win). A meta-labeler (GBDT+logistic, Platt-calibrated) predicts P(win) from side-aligned causal features + event context + higher-timeframe/daily context. Gold decision point = zone-touch candle (features use candles <= touch). Variants: **goldOnly** (train on gold A+C events), **pooled** (train on all assets/timeframes), **pooledX3** (pooled, gold events weighted ×3), plus per-asset/timeframe **assetOnly** models as the controlled pooling comparison. Trade iff p >= tau, tau tuned per fold on inner-OOF (gold-A subset for gold, crypto subset for crypto). Precision-coverage at top 5/10/20/40% also reported (descriptive).
- **Protocol:** global expanding time folds (5 test blocks 2025-07-01 → 2026-12-20), shared across assets. Train events admissible only if labelEndTime <= testStart (purge; embargo >= 72h max label horizon). Gold ICT parameters (displacement k, FVG min, fractal n) tuned per fold on gold train inner folds only; target fixed 2R. Test folds untouched until scoring. Portfolios: one position at a time, 1% risk/trade.
- **News test:** gold entries whose entry candle overlaps ±30 min around CPI/NFP/FOMC releases are excluded. FOMC dates are real (federalreserve.gov, fetched 2026-12-20); NFP uses the first-Friday rule (near-exact); CPI uses an approximate Wednesday-closest-to-12th rule with ±1 day tolerance (BLS/FRED calendars unreachable from this VM: 403/timeouts). "news-exact" = NFP+FOMC only; "news-full" adds CPI-approx.

## Data

- **GC=F 1h (gold primary, COMEX futures proxy for XAUUSD):** 10965 candles, 2025-01-19T23:00:00.000Z → 2026-12-18T21:00:00.000Z (Yahoo Finance). Session gaps preserved; never forward-filled.
- **BTC-USD 1h / ETH-USD 1h (real):** 26298 / 26298 candles, 2023-12-20T09:00:00.000Z → 2026-12-20T02:00:00.000Z (Coinbase public). 4h aggregated in code (complete UTC buckets).
- Buy & hold over v4 test spans: GC 19.9%, BTC-1h -56.1%, ETH-1h -37.1%.
- Test candles: GC 8367.

## Pipeline validation (ICT-XAU reproduction)

Re-running the BENCHMARK-ICT-XAU protocol for GC1h-A-noKZ (candle-index folds, per-fold grid tuning incl. oppLiq variant) reproduces: **24 trades, 54.2% win, PF 2.05, expectancy 0.343R** (published: 24 trades, 54.2%, PF 2.05, +0.343R). v4 numbers below differ from that row because v4 uses global time folds, fixed 2R target, and complete-window labels — filtered vs unfiltered comparisons inside v4 are on identical folds.

## Event inventory (test folds pooled)

Gold A test candidates: 31 (label win rate 45.2%, expectancy 0.291R before portfolio overlap filter). Gold C: 32. Crypto test candidates: BTC-1h 650 (base 39.4%), BTC-4h 245 (base 37.6%), ETH-1h 664 (base 36.6%), ETH-4h 244 (base 38.9%).

| Fold | Test window | Gold A params (tuned) | Train events | Gold A test cands | Pooled OOF AUC | GoldOnly OOF AUC | Pooled tau (gold A) |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 0 | 2025-07-01 → 2025-10-16 | A: k=1.2, fvg=0.1, n=2; C: k=1.2, fvg=0.1, n=2 | 1877 (40 gold, 13 A) | 7 | 0.557 | 0.917 | 0.3 |
| 1 | 2025-10-16 → 2026-01-31 | A: k=1.5, fvg=0.1, n=2; C: k=1.5, fvg=0.1, n=3 | 2248 (34 gold, 14 A) | 9 | 0.563 | — | 0.375 |
| 2 | 2026-01-31 → 2026-05-19 | A: k=1.5, fvg=0.1, n=2; C: k=1.5, fvg=0.1, n=3 | 2609 (47 gold, 22 A) | 4 | 0.576 | 0.533 | 0.3 |
| 3 | 2026-05-19 → 2026-09-03 | A: k=1.5, fvg=0.1, n=2; C: k=2, fvg=0.1, n=3 | 2982 (37 gold, 27 A) | 8 | 0.567 | — | 0.3 |
| 4 | 2026-09-03 → 2026-12-20 | A: k=1.5, fvg=0.1, n=2; C: k=2, fvg=0.1, n=2 | 3351 (51 gold, 35 A) | 3 | 0.552 | 0.607 | 0.4 |

(* = tau fallback 0.5, insufficient OOF trades to tune. Gold train counts vary by fold because ICT parameters are re-tuned per fold. GoldOnly OOF AUCs rest on very few OOF events in early folds — read as unstable.)

Per-fold gold A stability (win% / PF / expR (trades)):

| Fold | A cands | Unfiltered | Pooled @tau | GoldOnly @tau |
| --- | --- | --- | --- | --- |
| 0 | 7 | 29% / 0.28 / -0.548 (7) | 29% / 0.28 / -0.548 (7) | 33% / 0.01 / -0.620 (3) |
| 1 | 9 | 67% / 3.44 / 0.903 (9) | 0% / 0.00 / -1.089 (1) | 100% / inf / 1.968 (2) |
| 2 | 4 | 50% / 5.87 / 0.798 (4) | 50% / 5.87 / 0.798 (4) | 67% / 52.49 / 1.258 (3) |
| 3 | 8 | 38% / 1.47 / 0.227 (8) | 38% / 1.47 / 0.227 (8) | 0% / 0.00 / -0.700 (2) |
| 4 | 3 | 33% / 0.88 / -0.087 (3) | 0% / 0.00 / -1.106 (1) | 33% / 0.88 / -0.087 (3) |

## Gold ICT-A results (primary)

| Config | Win rate (95% CI) | Trades | Sel. % candles | Sel. % cands | PF | Exp (R) | AvgWin/AvgLoss (R) | Return (1% risk) | Max DD |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| A unfiltered | 45.2% [29–62] | 31 | 0.37% | 100.0% | 1.59 | 0.291 | 1.74 / -0.90 | 9.12% | 5.29% |
| A + goldOnly meta @tau | 46.2% [23–71] | 13 | 0.16% | 41.9% | 1.76 | 0.322 | 1.61 / -0.79 | 4.15% | 3.50% |
| A + goldOnly meta @tau + news-exact | 46.2% [23–71] | 13 | 0.16% | 41.9% | 1.76 | 0.322 | 1.61 / -0.79 | 4.15% | 3.50% |
| A + goldOnly meta @tau + news-full | 46.2% [23–71] | 13 | 0.16% | 41.9% | 1.76 | 0.322 | 1.61 / -0.79 | 4.15% | 3.50% |
| A + pooled meta @tau | 33.3% [17–55] | 21 | 0.25% | 67.7% | 0.91 | -0.049 | 1.57 / -0.86 | -1.18% | 5.87% |
| A + pooled meta @tau + news-exact | 33.3% [17–55] | 21 | 0.25% | 67.7% | 0.91 | -0.049 | 1.57 / -0.86 | -1.18% | 5.87% |
| A + pooled meta @tau + news-full | 35.0% [18–57] | 20 | 0.24% | 64.5% | 1.01 | 0.004 | 1.57 / -0.84 | -0.08% | 5.87% |
| A + pooledX3 meta @tau | 36.4% [20–57] | 22 | 0.26% | 71.0% | 1.08 | 0.041 | 1.61 / -0.85 | 0.73% | 4.84% |
| A + pooledX3 meta @tau + news-exact | 36.4% [20–57] | 22 | 0.26% | 71.0% | 1.08 | 0.041 | 1.61 / -0.85 | 0.73% | 4.84% |
| A + pooledX3 meta @tau + news-full | 38.1% [21–59] | 21 | 0.25% | 67.7% | 1.18 | 0.095 | 1.61 / -0.84 | 1.85% | 4.84% |
| A unfiltered + news-exact | 45.2% [29–62] | 31 | 0.37% | 100.0% | 1.59 | 0.291 | 1.74 / -0.90 | 9.12% | 5.29% |
| A unfiltered + news-full | 44.8% [28–63] | 29 | 0.35% | 93.5% | 1.58 | 0.285 | 1.73 / -0.89 | 8.31% | 5.63% |

## Gold A precision–coverage (descriptive, test-ranked)

Pooled meta:
| Coverage | Candidates | Label precision | Money precision | Trades | Win rate | PF | Exp (R) |
| --- | --- | --- | --- | --- | --- | --- | --- |
| top 5% | 2 | 0.0% | 0.0% | 2 | 0.0% | 0.00 | -0.810 |
| top 10% | 4 | 50.0% | 50.0% | 4 | 50.0% | 2.11 | 0.450 |
| top 20% | 7 | 57.1% | 57.1% | 7 | 57.1% | 2.89 | 0.666 |
| top 40% | 13 | 38.5% | 38.5% | 13 | 38.5% | 1.29 | 0.154 |

GoldOnly meta:
| Coverage | Candidates | Label precision | Money precision | Trades | Win rate | PF | Exp (R) |
| --- | --- | --- | --- | --- | --- | --- | --- |
| top 5% | 2 | 50.0% | 50.0% | 2 | 50.0% | 3.50 | 0.698 |
| top 10% | 4 | 50.0% | 50.0% | 4 | 50.0% | 2.77 | 0.613 |
| top 20% | 7 | 42.9% | 42.9% | 7 | 42.9% | 2.32 | 0.469 |
| top 40% | 13 | 46.2% | 46.2% | 13 | 46.2% | 1.76 | 0.322 |

## Gold ICT-C results (secondary)

| Config | Win rate (95% CI) | Trades | Sel. % candles | Sel. % cands | PF | Exp (R) | AvgWin/AvgLoss (R) | Return (1% risk) | Max DD |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| C unfiltered | 37.5% [23–55] | 32 | 0.38% | 100.0% | 0.73 | -0.228 | 1.61 / -1.33 | -7.36% | 10.74% |
| C + pooled meta @tau | 38.5% [22–57] | 26 | 0.31% | 81.3% | 0.72 | -0.234 | 1.56 / -1.35 | -6.18% | 8.74% |
| C + goldOnly meta @tau | 35.7% [16–61] | 14 | 0.17% | 43.8% | 0.87 | -0.096 | 1.75 / -1.12 | -1.47% | 5.25% |

## AUC comparison (test folds pooled; 0.5 = no ranking skill)

| Variant | Gold A | Gold all | Crypto all | BTC-1h | BTC-4h | ETH-1h | ETH-4h |
| --- | --- | --- | --- | --- | --- | --- | --- |
| goldOnly | 0.571 (n=31) | 0.536 (n=63) | 0.494 (n=1803) | 0.487 (n=650) | 0.511 (n=245) | 0.491 (n=664) | 0.513 (n=244) |
| pooled | 0.483 (n=31) | 0.474 (n=63) | 0.546 (n=1803) | 0.531 (n=650) | 0.533 (n=245) | 0.547 (n=664) | 0.592 (n=244) |
| pooledX3 | 0.479 (n=31) | 0.489 (n=63) | 0.548 (n=1803) | 0.526 (n=650) | 0.539 (n=245) | 0.553 (n=664) | 0.599 (n=244) |
| assetOnly (per asset/tf) | — | — | — | 0.516 (n=650) | 0.525 (n=245) | 0.512 (n=664) | 0.518 (n=244) |

v3 published test AUCs (different folds, per-asset models): BTC-4h 0.521, ETH-4h 0.522, BTC-1h 0.509, ETH-1h 0.531.

## Crypto pooling test (win% / PF / expR (trades))

| Asset-TF | Unfiltered | assetOnly @tau | pooled @tau | pooled top5% | assetOnly top5% |
| --- | --- | --- | --- | --- | --- |
| BTC-1h | 39.2% / 0.54 / -0.379 (515) | 41.1% / 0.58 / -0.338 (129) | 22.2% / 0.24 / -0.765 (9) | 36.7% / 0.47 / -0.438 (30) | 38.7% / 0.50 / -0.418 (31) |
| BTC-4h | 40.1% / 0.71 / -0.191 (182) | 44.4% / 0.85 / -0.090 (81) | 75.0% / 7.66 / 0.700 (4) | 53.8% / 1.27 / 0.136 (13) | 41.7% / 0.85 / -0.097 (12) |
| ETH-1h | 39.4% / 0.64 / -0.269 (533) | 32.3% / 0.50 / -0.405 (31) | 20.0% / 0.27 / -0.692 (5) | 37.9% / 0.63 / -0.287 (29) | 33.3% / 0.53 / -0.387 (30) |
| ETH-4h | 39.7% / 0.80 / -0.126 (184) | 36.4% / 0.72 / -0.198 (22) | 100.0% / inf / 1.396 (1) | 36.4% / 0.81 / -0.118 (11) | 36.4% / 0.69 / -0.231 (11) |

## News-exclusion diagnostics (unfiltered gold A trades)

- **exact (NFP+FOMC):** excluded 0 trades (expectancy —), kept 31 (expectancy 0.291R).
- **full (+CPI approx):** excluded 2 trades (expectancy 0.384R), kept 29 (expectancy 0.285R).

## What would have to be true for 93% (gold A geometry)

- Gold A fixed geometry is 2R target vs 1R stop: gross break-even precision = **33.3%**. Using observed unfiltered gold A win/loss sizes (avg win 1.74R, avg loss -0.90R, net of costs incl. time exits), empirical break-even precision is **34.1%**; precision needed for PF=2 at those sizes is 50.9%.
- A true 93% win rate at observed sizes implies PF ≈ 25.7 and expectancy ≈ 1.55R/trade.
- Observed pooled-meta precision on gold A (test-ranked): top 5% → money precision 0.0% (implied PF 0.00, 2 cands); top 10% → money precision 50.0% (implied PF 1.93, 4 cands); top 20% → money precision 57.1% (implied PF 2.57, 7 cands); top 40% → money precision 38.5% (implied PF 1.21, 13 cands). Unfiltered base money precision: 45.2%.
- Sample-size honesty: Wilson 95% lower bounds at 93%: n=30 → [79%–98%], n=100 → [86%–97%], n=300 → [90%–95%].

## Verdict vs the 93% target

**93% target: NOT hit** under the success test (win rate >= 93% with >= 30 test trades and PF > 1). Closest honest configuration (>= 30 trades): **Gold A unfiltered** at 45.2% [29–62] over 31 trades, PF 1.59, expectancy 0.291R. Best expectancy (>= 30 trades): **Gold A unfiltered** at 0.291R (win 45.2%, PF 1.59, 31 trades). Best gold-A configuration (>= 10 trades): **Gold A + pooledX3 top40%** at 0.382R (win 46.2%, PF 1.84, 13 trades).

## Descriptive feature diagnostics (post-hoc, gold A test events)

Univariate AUC per feature (descriptive only — not used for selection/tuning; small n, read cautiously):
- g_sweepDepthAtr: AUC 0.273
- base_5: AUC 0.294
- base_26: AUC 0.679
- base_14: AUC 0.332
- base_20: AUC 0.668
- side: AUC 0.668
- distBbMidAtr: AUC 0.336
- donchianExtAtr: AUC 0.345
- base_0: AUC 0.361
- g_stopDistAtr: AUC 0.361
- d_priorRangeAtr: AUC 0.361
- htf_ema50SlopeSide: AUC 0.639

## Methodology notes

- Gold candidates: ICT-A/C setups from engine/ict-xau.mjs (fractal swings, displacement, FVG, order blocks, session/round/equal liquidity pools), killzone NOT used as a hard filter (session flags are features; ICT-XAU found noKZ >= KZ). Only setups that touched their zone and have a complete outcome window become events; decision features are taken at the touch candle.
- Gold context features: pool kind flags (session/equal/round10/round50), displacement ATR multiple, zone size ATR, sweep lag, touch lag, sweep depth ATR, premium/discount favour of zone in dealing range, distance to opposing liquidity in R, stop distance ATR, zone distance at touch, session flags (Asian/London KZ/NY AM/London close/Silver Bullet/killzone).
- HTF context: last completed 4h candle (1h events) or daily candle (4h events): EMA50 slope (side-aligned), ADX, distance to EMA50 in HTF ATR, HTF ATR percentile, trend alignment; daily: prior-day range position favour, EMA200 daily slope sign, prior-day range in ATR, distance to opposing prior-day extreme.
- Meta model: GBDT (180 trees, depth 2) + logistic ensemble, Platt on inner OOF; class-weighted; pooledX3 multiplies gold sample weights by 3. Tau is tuned to maximise OOF expectancy (gold-A OOF subset for gold trades, crypto OOF subset for crypto trades); pooled crypto taus landed conservative on test folds (few takes), so the coverage rows are the more stable crypto comparison.
- Crypto events reuse v3 primaries + triple-barrier labels unchanged; v4 folds differ from v3 folds, so crypto comparisons to v3 published numbers are indicative — the assetOnly-vs-pooled comparison inside v4 is the controlled pooling test.
- Returns/drawdown: closed-trade equity at 1% risk/trade. Shorts paper-simulated.

## Honest caveats

- GC=F futures proxy ≠ spot XAUUSD (basis, rolls, halts); PAXG data on disk was not used for v4 events. ~23 months of gold is one macro regime.
- Gold A candidate counts are small (tens); filtered subsets are smaller — CIs are wide and fold-to-fold variance is large. Treat any high win rate on <30 trades as noise.
- CPI release dates are approximate (rule-based, ±1 day tolerance); NFP first-Friday rule has rare exceptions; FOMC dates are exact. News-exclusion effects on a handful of trades cannot be estimated precisely.
- Index-based features treat gappy GC series as contiguous (same convention as ICT-XAU/v3).
- Backtest fills assume next-open execution with fixed slippage; real spreads around news exceed assumptions. Barrier fills assume intrabar achievability (SL-first).
- 93% was treated as a target to test honestly, not a number to manufacture: geometries fixed before evaluation, all tuning on validation only.

Reproduce: `node benchmark-v4.mjs`. Machine-readable results: `model/benchmark-v4-results.json`.
