# Trading Pipeline v4 — Pooled Meta-Labeling, Gold ICT-A + MSS/Displacement FVG Primary (honest walk-forward)

> Paper trading only. Education/research tooling, **not financial advice**.
> Past backtest performance does not predict future results. No real orders
> were placed; no exchange/broker account is connected; no API keys are used.

Generated: 2026-12-20T03:56:50.992Z

## Benchmark definition

- **Target:** win rate >= 93% on **trades actually taken** by a selective strategy (not every candle). Win = net R > 0 after costs. Judged with profit factor, expectancy (R), max drawdown, trade count, Wilson 95% CI.
- **Success test (fixed before running):** 93% counts as hit ONLY if win rate >= 93% with >= 30 test trades AND profit factor > 1 on untouched test folds.
- **Primary targets:** gold ICT-A (2022 Model) candidates and gold MSS+displacement FVG candidates on GC=F 1h. Unfiltered ICT-XAU baseline: 54.2% win, 24 trades, PF 2.05, +0.343R (see reproduction below). FVG-study baseline (MSS+disp, edge, 1R): 67.7% win, 31 trades, PF 1.67, +0.235R. The 80% milestone (win >= 80% with >= 30 trades and PF > 1) is judged on the FVG family in its section below; the 93% success test applies across all configs.
- **Geometries fixed before evaluation (no win-rate gaming):** gold ICT-A/C — stop beyond sweep extreme + 0.1·ATR (C: beyond OB edge), target 2R, time stop 24h, entry on zone touch → next open, costs 0.04%/side; gold MSS+displacement FVG (primary family, below) — edge entry, stop beyond far zone edge + 0.1·ATR, target **1R** primary (1.5R reported as sensitivity), time stop 24h, min-risk 0.3·ATR, costs 0.04%/side; crypto — stop 1.5·ATR (1R), target 2.25·ATR (1.5R), time barrier 72 (1h) / 18 (4h), entry next open, costs 0.1% fee + 0.05% slippage/side. SL assumed first on same-candle double touch.
- **Method:** candidate events (gold ICT-A/C setups that filled; gold MSS+displacement FVG retraces that filled; v3 crypto primaries) are labelled by their standalone barrier outcome (money-win). A meta-labeler (GBDT+logistic, Platt-calibrated) predicts P(win) from side-aligned causal features + event context + higher-timeframe/daily context. Gold decision point = zone-touch candle (features use candles <= touch). Variants: **goldOnly** (train on gold A+C+FVG events), **pooled** (train on all assets/timeframes), **pooledX3** (pooled, gold events weighted ×3), plus per-asset/timeframe **assetOnly** models as the controlled pooling comparison. Trade iff p >= tau, tau tuned per fold on inner-OOF (gold-A subset for A trades, gold-FVG subset for FVG trades, crypto subset for crypto). Precision-coverage at top 5/10/20/40% also reported (descriptive).
- **FVG family (from BENCHMARK-FVG.md):** placebo-controlled FVG research found the unconditional FVG reaction edge equals placebo, but MSS+displacement FVGs carry a real conditional edge (Δ+1.02R vs placebo); best selection-clean config there: MSS+disp FVG edge entry 1R = 67.7% win [50–81%], 31 trades, PF 1.67, +0.235R (1.5R: 58.1%, PF 1.77, +0.344R); FVG-only meta-filter AUC was 0.512. v4 adds these candidates as a primary event family with Phase-1 features (displacement multiple, FVG size/ATR band, OB overlap, CE depth at touch, pool kind) and tests whether pooled meta training lifts MSS+disp precision toward the 80% milestone (>= 30 trades, PF > 1). IFVG candidates are excluded (FVG study: -0.50R). FVG generation parameters are the FVG study's frozen ones (dispK 1.5, size >= 0.1 ATR, edge entry within 20 candles) — not re-tuned here.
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

Gold A test candidates: 31 (label win rate 45.2%, expectancy 0.291R before portfolio overlap filter). Gold C: 32. Gold MSS+disp FVG test candidates: 37 (label win rate 62.2% at 1R, expectancy 0.124R before portfolio overlap filter; full-series accounting: 67 MSS+disp FVGs >= 0.1 ATR, 48 filled, 9 never touched edge within 20 candles, 10 invalid/incomplete; 25 test FVG events share their formation candle with a test ICT-A event). Crypto test candidates: BTC-1h 650 (base 39.4%), BTC-4h 245 (base 37.6%), ETH-1h 664 (base 36.6%), ETH-4h 244 (base 38.9%).

| Fold | Test window | Gold A params (tuned) | Train events | Gold A test cands | Pooled OOF AUC | GoldOnly OOF AUC | Pooled tau (gold A) |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 0 | 2025-07-01 → 2025-10-16 | A: k=1.2, fvg=0.1, n=2; C: k=1.2, fvg=0.1, n=2 | 1888 (51 gold, 13 A) | 7 | 0.556 | 0.850 | 0.45 |
| 1 | 2025-10-16 → 2026-01-31 | A: k=1.5, fvg=0.1, n=2; C: k=1.5, fvg=0.1, n=3 | 2265 (51 gold, 14 A) | 9 | 0.559 | 0.567 | 0.375 |
| 2 | 2026-01-31 → 2026-05-19 | A: k=1.5, fvg=0.1, n=2; C: k=1.5, fvg=0.1, n=3 | 2633 (71 gold, 22 A) | 4 | 0.575 | 0.590 | 0.3 |
| 3 | 2026-05-19 → 2026-09-03 | A: k=1.5, fvg=0.1, n=2; C: k=2, fvg=0.1, n=3 | 3012 (67 gold, 27 A) | 8 | 0.558 | 0.631 | 0.3 |
| 4 | 2026-09-03 → 2026-12-20 | A: k=1.5, fvg=0.1, n=2; C: k=2, fvg=0.1, n=2 | 3393 (93 gold, 35 A) | 3 | 0.550 | 0.517 | 0.3 |

(* = tau fallback 0.5, insufficient OOF trades to tune. Gold train counts vary by fold because ICT parameters are re-tuned per fold. GoldOnly OOF AUCs rest on very few OOF events in early folds — read as unstable.)

Per-fold gold A stability (win% / PF / expR (trades)):

| Fold | A cands | Unfiltered | Pooled @tau | GoldOnly @tau |
| --- | --- | --- | --- | --- |
| 0 | 7 | 29% / 0.28 / -0.548 (7) | 0% / 0.00 / -1.061 (1) | 33% / 0.01 / -0.620 (3) |
| 1 | 9 | 67% / 3.44 / 0.903 (9) | 50% / 1.72 / 0.393 (2) | 100% / inf / 1.955 (1) |
| 2 | 4 | 50% / 5.87 / 0.798 (4) | 50% / 5.87 / 0.798 (4) | 50% / 26.47 / 0.933 (2) |
| 3 | 8 | 38% / 1.47 / 0.227 (8) | 38% / 1.47 / 0.227 (8) | 33% / 1.39 / 0.181 (3) |
| 4 | 3 | 33% / 0.88 / -0.087 (3) | 33% / 0.88 / -0.087 (3) | 50% / 1.81 / 0.422 (2) |

## Gold ICT-A results (primary)

| Config | Win rate (95% CI) | Trades | Sel. % candles | Sel. % cands | PF | Exp (R) | AvgWin/AvgLoss (R) | Return (1% risk) | Max DD |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| A unfiltered | 45.2% [29–62] | 31 | 0.37% | 100.0% | 1.59 | 0.291 | 1.74 / -0.90 | 9.12% | 5.29% |
| A + goldOnly meta @tau | 45.5% [21–72] | 11 | 0.13% | 35.5% | 1.76 | 0.304 | 1.55 / -0.73 | 3.31% | 1.87% |
| A + goldOnly meta @tau + news-exact | 45.5% [21–72] | 11 | 0.13% | 35.5% | 1.76 | 0.304 | 1.55 / -0.73 | 3.31% | 1.87% |
| A + goldOnly meta @tau + news-full | 45.5% [21–72] | 11 | 0.13% | 35.5% | 1.76 | 0.304 | 1.55 / -0.73 | 3.31% | 1.87% |
| A + pooled meta @tau | 38.9% [20–61] | 18 | 0.22% | 58.1% | 1.51 | 0.248 | 1.89 / -0.80 | 4.39% | 3.24% |
| A + pooled meta @tau + news-exact | 38.9% [20–61] | 18 | 0.22% | 58.1% | 1.51 | 0.248 | 1.89 / -0.80 | 4.39% | 3.24% |
| A + pooled meta @tau + news-full | 41.2% [22–64] | 17 | 0.20% | 54.8% | 1.72 | 0.327 | 1.89 / -0.77 | 5.55% | 2.16% |
| A + pooledX3 meta @tau | 48.1% [31–66] | 27 | 0.32% | 87.1% | 1.88 | 0.389 | 1.73 / -0.85 | 10.77% | 3.24% |
| A + pooledX3 meta @tau + news-exact | 48.1% [31–66] | 27 | 0.32% | 87.1% | 1.88 | 0.389 | 1.73 / -0.85 | 10.77% | 3.24% |
| A + pooledX3 meta @tau + news-full | 48.0% [30–67] | 25 | 0.30% | 80.6% | 1.90 | 0.389 | 1.72 / -0.84 | 9.94% | 4.21% |
| A unfiltered + news-exact | 45.2% [29–62] | 31 | 0.37% | 100.0% | 1.59 | 0.291 | 1.74 / -0.90 | 9.12% | 5.29% |
| A unfiltered + news-full | 44.8% [28–63] | 29 | 0.35% | 93.5% | 1.58 | 0.285 | 1.73 / -0.89 | 8.31% | 5.63% |

## Gold A precision–coverage (descriptive, test-ranked)

Pooled meta:
| Coverage | Candidates | Label precision | Money precision | Trades | Win rate | PF | Exp (R) |
| --- | --- | --- | --- | --- | --- | --- | --- |
| top 5% | 2 | 50.0% | 50.0% | 2 | 50.0% | 1.81 | 0.428 |
| top 10% | 4 | 50.0% | 50.0% | 4 | 50.0% | 3.02 | 0.646 |
| top 20% | 7 | 28.6% | 28.6% | 7 | 28.6% | 0.97 | -0.017 |
| top 40% | 13 | 38.5% | 38.5% | 13 | 38.5% | 1.36 | 0.196 |

GoldOnly meta:
| Coverage | Candidates | Label precision | Money precision | Trades | Win rate | PF | Exp (R) |
| --- | --- | --- | --- | --- | --- | --- | --- |
| top 5% | 2 | 50.0% | 50.0% | 2 | 50.0% | 2.37 | 0.566 |
| top 10% | 4 | 50.0% | 50.0% | 4 | 50.0% | 2.82 | 0.628 |
| top 20% | 7 | 42.9% | 42.9% | 7 | 42.9% | 2.51 | 0.497 |
| top 40% | 13 | 46.2% | 46.2% | 13 | 46.2% | 1.77 | 0.325 |

## Gold ICT-C results (secondary)

| Config | Win rate (95% CI) | Trades | Sel. % candles | Sel. % cands | PF | Exp (R) | AvgWin/AvgLoss (R) | Return (1% risk) | Max DD |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| C unfiltered | 37.5% [23–55] | 32 | 0.38% | 100.0% | 0.73 | -0.228 | 1.61 / -1.33 | -7.36% | 10.74% |
| C + pooled meta @tau | 38.1% [21–59] | 21 | 0.25% | 65.6% | 0.86 | -0.104 | 1.62 / -1.17 | -2.36% | 6.22% |
| C + goldOnly meta @tau | 42.9% [21–67] | 14 | 0.17% | 43.8% | 1.13 | 0.083 | 1.67 / -1.10 | 1.04% | 4.15% |

## Gold MSS+displacement FVG results (primary family)

MSS+displacement FVG retraces, edge entry, zone stop, 1R primary geometry
(1.5R rows are a sensitivity: same candidates, outcomes recomputed at 1.5R;
the meta-filter rows apply the 1R-trained probabilities). FVG-study reference
(its own folds): edge 1R 67.7% [50–81%], 31 trades, PF 1.67, +0.235R; edge
1.5R 58.1%, PF 1.77, +0.344R. v4 numbers use v4 global time folds and
complete-window labels, so counts differ.

| Config | Win rate (95% CI) | Trades | Sel. % candles | Sel. % cands | PF | Exp (R) | AvgWin/AvgLoss (R) | Return (1% risk) | Max DD |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| FVG MSS+disp unfiltered (1R) | 62.2% [46–76] | 37 | 0.44% | 100.0% | 1.30 | 0.124 | 0.87 / -1.10 | 4.51% | 3.05% |
| FVG + goldOnly meta @tau (1R) | 52.4% [32–72] | 21 | 0.25% | 56.8% | 0.92 | -0.042 | 0.89 / -1.07 | -0.99% | 2.57% |
| FVG + pooled meta @tau (1R) | 68.8% [51–82] | 32 | 0.38% | 86.5% | 1.75 | 0.255 | 0.87 / -1.09 | 8.35% | 2.08% |
| FVG + pooledX3 meta @tau (1R) | 66.7% [49–81] | 30 | 0.36% | 81.1% | 1.61 | 0.219 | 0.87 / -1.07 | 6.66% | 2.57% |
| FVG MSS+disp unfiltered (1.5R) | 54.1% [38–69] | 37 | 0.44% | 100.0% | 1.42 | 0.206 | 1.30 / -1.08 | 7.62% | 4.32% |
| FVG + pooled meta @tau (1.5R outcomes) | 59.4% [42–75] | 32 | 0.38% | 86.5% | 1.77 | 0.334 | 1.29 / -1.06 | 11.03% | 4.32% |
| FVG + goldOnly meta @tau (1.5R outcomes) | 42.9% [25–64] | 21 | 0.25% | 56.8% | 0.89 | -0.065 | 1.24 / -1.04 | -1.49% | 3.23% |

### FVG precision–coverage (descriptive, test-ranked; 1R)

Pooled meta:
| Coverage | Candidates | Label precision | Money precision | Trades | Win rate | PF | Exp (R) |
| --- | --- | --- | --- | --- | --- | --- | --- |
| top 5% | 2 | 50.0% | 50.0% | 2 | 50.0% | 0.72 | -0.149 |
| top 10% | 4 | 75.0% | 75.0% | 4 | 75.0% | 2.42 | 0.373 |
| top 20% | 8 | 75.0% | 75.0% | 8 | 75.0% | 2.36 | 0.361 |
| top 40% | 15 | 53.3% | 53.3% | 15 | 53.3% | 0.91 | -0.043 |

GoldOnly meta:
| Coverage | Candidates | Label precision | Money precision | Trades | Win rate | PF | Exp (R) |
| --- | --- | --- | --- | --- | --- | --- | --- |
| top 5% | 2 | 50.0% | 50.0% | 2 | 50.0% | 0.89 | -0.058 |
| top 10% | 4 | 50.0% | 50.0% | 4 | 50.0% | 0.88 | -0.064 |
| top 20% | 8 | 62.5% | 62.5% | 8 | 62.5% | 1.42 | 0.168 |
| top 40% | 15 | 53.3% | 53.3% | 15 | 53.3% | 0.97 | -0.014 |

### 80% milestone check (MSS+disp FVG, selection-clean configs)

**80% milestone: NOT hit.** Closest eligible selection-clean config (>= 30 trades, PF > 1): **FVG + pooled meta @tau (1R)** at 68.8% [51–82] over 32 trades, PF 1.75, expectancy 0.255R — 11.3 points short of 80%. Pooled meta @tau on FVG candidates: 68.8% over 32 trades, PF 1.75 (unfiltered: 62.2% over 37 trades, PF 1.30).

## AUC comparison (test folds pooled; 0.5 = no ranking skill)

| Variant | Gold A | Gold FVG | Gold all | Crypto all | BTC-1h | BTC-4h | ETH-1h | ETH-4h |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| goldOnly | 0.525 (n=31) | 0.432 (n=37) | 0.520 (n=100) | 0.497 (n=1803) | 0.471 (n=650) | 0.534 (n=245) | 0.501 (n=664) | 0.531 (n=244) |
| pooled | 0.416 (n=31) | 0.519 (n=37) | 0.483 (n=100) | 0.546 (n=1803) | 0.526 (n=650) | 0.530 (n=245) | 0.553 (n=664) | 0.601 (n=244) |
| pooledX3 | 0.429 (n=31) | 0.450 (n=37) | 0.467 (n=100) | 0.550 (n=1803) | 0.533 (n=650) | 0.548 (n=245) | 0.546 (n=664) | 0.608 (n=244) |
| assetOnly (per asset/tf) | — | — | — | — | 0.514 (n=650) | 0.522 (n=245) | 0.524 (n=664) | 0.533 (n=244) |

v3 published test AUCs (different folds, per-asset models): BTC-4h 0.521, ETH-4h 0.522, BTC-1h 0.509, ETH-1h 0.531.

## Crypto pooling test (win% / PF / expR (trades))

| Asset-TF | Unfiltered | assetOnly @tau | pooled @tau | pooled top5% | assetOnly top5% |
| --- | --- | --- | --- | --- | --- |
| BTC-1h | 39.2% / 0.54 / -0.379 (515) | 41.8% / 0.59 / -0.320 (165) | 16.7% / 0.17 / -0.912 (12) | 34.5% / 0.43 / -0.492 (29) | 34.5% / 0.42 / -0.515 (29) |
| BTC-4h | 40.1% / 0.71 / -0.191 (182) | 43.6% / 0.80 / -0.127 (39) | 80.0% / 5.83 / 0.735 (5) | 46.2% / 0.99 / -0.003 (13) | 41.7% / 0.83 / -0.107 (12) |
| ETH-1h | 39.4% / 0.64 / -0.269 (533) | 26.3% / 0.35 / -0.620 (19) | 23.1% / 0.32 / -0.622 (13) | 42.9% / 0.77 / -0.163 (28) | 41.4% / 0.72 / -0.201 (29) |
| ETH-4h | 39.7% / 0.80 / -0.126 (184) | 40.0% / 0.85 / -0.097 (30) | 0.0% / 0.00 / 0.000 (0) | 33.3% / 0.72 / -0.178 (9) | 41.7% / 0.86 / -0.092 (12) |

## News-exclusion diagnostics (unfiltered gold A trades)

- **exact (NFP+FOMC):** excluded 0 trades (expectancy —), kept 31 (expectancy 0.291R).
- **full (+CPI approx):** excluded 2 trades (expectancy 0.384R), kept 29 (expectancy 0.285R).

## What would have to be true for 93% (gold A geometry)

- Gold A fixed geometry is 2R target vs 1R stop: gross break-even precision = **33.3%**. Using observed unfiltered gold A win/loss sizes (avg win 1.74R, avg loss -0.90R, net of costs incl. time exits), empirical break-even precision is **34.1%**; precision needed for PF=2 at those sizes is 50.9%.
- A true 93% win rate at observed sizes implies PF ≈ 25.7 and expectancy ≈ 1.55R/trade.
- Observed pooled-meta precision on gold A (test-ranked): top 5% → money precision 50.0% (implied PF 1.93, 2 cands); top 10% → money precision 50.0% (implied PF 1.93, 4 cands); top 20% → money precision 28.6% (implied PF 0.77, 7 cands); top 40% → money precision 38.5% (implied PF 1.21, 13 cands). Unfiltered base money precision: 45.2%.
- Sample-size honesty: Wilson 95% lower bounds at 93%: n=30 → [79%–98%], n=100 → [86%–97%], n=300 → [90%–95%].

### MSS+displacement FVG at 1R (80% milestone geometry)

- Gross break-even precision at 1R is 50%. Using observed unfiltered FVG win/loss sizes (avg win 0.87R, avg loss -1.10R, net of costs incl. time exits), empirical break-even precision is **55.9%**; precision needed for PF=1.5 at those sizes is 65.5%, for PF=2 is 71.7%.
- A true 80% win rate at observed FVG sizes implies PF ≈ 3.2 and expectancy ≈ 0.47R/trade; a true 93% implies PF ≈ 10.5.
- Observed pooled-meta precision on FVG candidates (test-ranked): top 5% → money precision 50.0% (implied PF 0.79, 2 cands); top 10% → money precision 75.0% (implied PF 2.37, 4 cands); top 20% → money precision 75.0% (implied PF 2.37, 8 cands); top 40% → money precision 53.3% (implied PF 0.90, 15 cands). Unfiltered base money precision: 62.2%. Pooled @tau (selection-clean): 68.8% over 32 trades.

## Verdict vs the 93% target

**93% target: NOT hit** under the success test (win rate >= 93% with >= 30 test trades and PF > 1). Closest honest configuration (>= 30 trades): **Gold FVG + pooled meta @tau (1R)** at 68.8% [51–82] over 32 trades, PF 1.75, expectancy 0.255R. Best expectancy (>= 30 trades): **Gold FVG + pooled meta @tau (1.5R outcomes)** at 0.334R (win 59.4%, PF 1.77, 32 trades). Best gold-A configuration (>= 10 trades): **Gold A + pooledX3 meta @tau + news-full** at 0.389R (win 48.0%, PF 1.90, 25 trades).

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
- FVG candidates: MSS+displacement FVGs from engine/fvg-v5.mjs (buildFvgContext, dispK 1.5, size >= 0.1 ATR), edge entry within 20 candles, outcomes via fvg-v5 bracketTrade (slippage in fill prices, fees on notional; total cost 0.04%/side, same as ICT-A accounting). Phase-1 features: displacement ATR multiple, FVG size/ATR + size-band flags, OB overlap, CE depth at the touch candle (penetration into the zone as a fraction of zone size; reached-CE flag), pool-kind flags (session vs round sweep), BPR, HTF alignment, premium/discount favour, chain discount, formation session, touch lag, stop distance. FVG features are 0 for non-FVG events (src_goldFVG one-hot flags presence). The FVG portfolio uses the fvg-v5 busy rule (skip when entry candle is not after the previous exit). 1.5R rows reuse the same candidates with 1.5R outcomes; meta probabilities come from the 1R-trained model (transfer sensitivity, not a separately trained 1.5R model).
- Gold context features: pool kind flags (session/equal/round10/round50), displacement ATR multiple, zone size ATR, sweep lag, touch lag, sweep depth ATR, premium/discount favour of zone in dealing range, distance to opposing liquidity in R, stop distance ATR, zone distance at touch, session flags (Asian/London KZ/NY AM/London close/Silver Bullet/killzone).
- HTF context: last completed 4h candle (1h events) or daily candle (4h events): EMA50 slope (side-aligned), ADX, distance to EMA50 in HTF ATR, HTF ATR percentile, trend alignment; daily: prior-day range position favour, EMA200 daily slope sign, prior-day range in ATR, distance to opposing prior-day extreme.
- Meta model: GBDT (180 trees, depth 2) + logistic ensemble, Platt on inner OOF; class-weighted; pooledX3 multiplies gold sample weights by 3. Tau is tuned to maximise OOF expectancy (gold-A OOF subset for gold trades, crypto OOF subset for crypto trades); pooled crypto taus landed conservative on test folds (few takes), so the coverage rows are the more stable crypto comparison.
- Crypto events reuse v3 primaries + triple-barrier labels unchanged; v4 folds differ from v3 folds, so crypto comparisons to v3 published numbers are indicative — the assetOnly-vs-pooled comparison inside v4 is the controlled pooling test.
- Returns/drawdown: closed-trade equity at 1% risk/trade. Shorts paper-simulated.

## Honest caveats

- GC=F futures proxy ≠ spot XAUUSD (basis, rolls, halts); PAXG data on disk was not used for v4 events. ~23 months of gold is one macro regime.
- Gold A candidate counts are small (tens); filtered subsets are smaller — CIs are wide and fold-to-fold variance is large. Treat any high win rate on <30 trades as noise.
- FVG family: MSS+disp candidates partially overlap ICT-A setups (same formation candle in 25 test cases; A adds a sweep+discount chain and a sweep stop, FVG uses a zone stop at 1R) — the families are reported separately and never traded as one portfolio here, so no double-counting arises in the tables, but pooled training sees some near-duplicate gold events with different geometries.
- The FVG 1R geometry was chosen because the FVG study found it win-rate-favourable with positive expectancy under its own protocol; that is a prior-study-informed choice, disclosed here — the 1.5R sensitivity rows guard against geometry cherry-picking.
- CPI release dates are approximate (rule-based, ±1 day tolerance); NFP first-Friday rule has rare exceptions; FOMC dates are exact. News-exclusion effects on a handful of trades cannot be estimated precisely.
- Index-based features treat gappy GC series as contiguous (same convention as ICT-XAU/v3).
- Backtest fills assume next-open execution with fixed slippage; real spreads around news exceed assumptions. Barrier fills assume intrabar achievability (SL-first).
- 93% was treated as a target to test honestly, not a number to manufacture: geometries fixed before evaluation, all tuning on validation only.

Reproduce: `node benchmark-v4.mjs`. Machine-readable results: `model/benchmark-v4-results.json`.
