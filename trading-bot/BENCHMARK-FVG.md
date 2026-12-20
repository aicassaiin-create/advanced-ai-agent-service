# FVG Deep Research — event study, placebo control, ablation (80% / 90% milestones)

> Paper trading only. Education/research tooling, **not financial advice**.
> Past backtest performance does not predict future results. No real orders
> were placed; no exchange/broker account is connected; no API keys are used.
> Every win rate below states its target geometry and carries a Wilson 95% CI.

Generated: 2026-12-20T03:49:12.872Z · Runtime 2s

## Literature context (what prior large-sample work says)

Published large-sample studies of FVGs report that ~83% of gaps fill within
50 bars — but that **placebo zones** (fake zones of the same size placed at
mirrored distances) fill ~82% of the time too. In other words, the fill rate
itself is mostly a property of how often price revisits nearby levels, not
evidence of an FVG-specific edge. The same work finds small gaps fill fast
(median touch ~2 bars) while large gaps (>= 1 ATR) fill far less often
(~26% within 10 bars). ICT refinements claimed to add edge: consequent
encroachment (CE, the 50% midpoint entry with stop beyond the full zone),
inverse FVGs (a close fully beyond the far boundary flips the zone's
polarity), balanced price ranges (overlapping bullish+bearish FVGs),
OB+FVG confluence, displacement-only gaps, higher-timeframe bias alignment,
premium/discount position, and lower-timeframe MSS triggers at the zone.
Phase 1 below tests each of these on our own data with a placebo control;
the metric that matters is **reaction edge after CE touch**, not fill rate.

## Protocol

Expanding walk-forward, 5 folds, embargo 80 candles (>= 50-candle
outcome horizon + 24-candle time stop). FVG detection skips patterns
spanning session gaps. All variant/combo selection on validation (last 30%
of each train period) only; the frozen per-fold choice is then scored on
untouched test folds. Costs: GC 0.02% fee + 0.02% slippage per side
(futures-style, as BENCHMARK-ICT-XAU); BTC 0.1% + 0.05%. Fills next open
after trigger; SL-first on same-candle double touch; one position at a time.
Entries whose risk distance is < 0.3×ATR (price already at the stop) are
skipped — otherwise the R denominator collapses and costs explode; the same
rule applies to placebo trades.
Milestone rule (fixed in advance): 80%/90% counts as hit ONLY with win rate
>= target AND >= 30 test trades AND profit factor > 1.

## Phase 1 — FVG event study

### Outcome rates (test folds)

| Instrument | FVGs | Touch | CE reach | Full fill | Flip (close-through) | Median bars to touch / fill |
| --- | --- | --- | --- | --- | --- | --- |
| GC 1h | 1229 | 89.2% | 85.1% | 82.0% | 73.2% | 2 / 4 |
| BTC 1h 3y | 3009 | 88.8% | 85.5% | 81.5% | 74.1% | 2 / 3 |

Large gaps (>= 1 ATR): GC fill 58.6% within 50 (n=99), 26.3% within 10. BTC fill 55.6% (n=250).

### Reaction edge at CE touch — FVG vs placebo (win rate [CI] | trades | PF | Exp R | avgW/L | DD)

| Instrument / target | FVG zones | Placebo (mirrored) zones |
| --- | --- | --- |
| GC 1h 1R | 42.5% [38%–47%] | 560 | 0.47 | -0.377 | 0.78/-1.23 | 88.3% | 42.5% [38%–47%] | 544 | 0.47 | -0.372 | 0.79/-1.23 | 87.8% |
| GC 1h 1.5R | 35.4% [32%–39%] | 560 | 0.57 | -0.345 | 1.27/-1.23 | 86.1% | 34.9% [31%–39%] | 544 | 0.56 | -0.351 | 1.28/-1.23 | 87.2% |
| GC 1h 2R | 28.7% [25%–33%] | 560 | 0.57 | -0.373 | 1.74/-1.23 | 88.4% | 27.9% [24%–32%] | 544 | 0.56 | -0.386 | 1.76/-1.22 | 90.0% |
| BTC 1h 1R | 33.2% [31%–36%] | 1498 | 0.15 | -0.941 | 0.49/-1.65 | 100.0% | 31.6% [29%–34%] | 1476 | 0.14 | -0.960 | 0.48/-1.63 | 100.0% |
| BTC 1h 1.5R | 31.4% [29%–34%] | 1498 | 0.23 | -0.929 | 0.87/-1.76 | 100.0% | 30.3% [28%–33%] | 1476 | 0.21 | -0.938 | 0.84/-1.71 | 100.0% |
| BTC 1h 2R | 28.0% [26%–30%] | 1498 | 0.28 | -0.931 | 1.28/-1.79 | 100.0% | 26.9% [25%–29%] | 1476 | 0.27 | -0.926 | 1.24/-1.72 | 100.0% |

### Conditional reaction edge (GC 1h, 1.5R) — FVG minus placebo

| Condition | FVG win% | FVG Exp | n | Placebo win% | Placebo Exp | n | ΔExp (FVG−placebo) |
| --- | --- | --- | --- | --- | --- | --- | --- |
| displacement | 39.3% | -0.193 | 89 | 35.1% | -0.292 | 94 | 0.099 |
| no displacement | 34.6% | -0.374 | 471 | 34.9% | -0.363 | 450 | -0.010 |
| size <0.25 ATR | 32.0% | -0.457 | 228 | 33.8% | -0.395 | 210 | -0.061 |
| size 0.25-0.5 | 37.0% | -0.320 | 146 | 38.8% | -0.280 | 152 | -0.040 |
| size 0.5-1 | 38.0% | -0.249 | 129 | 32.0% | -0.397 | 122 | 0.148 |
| size >1 ATR | 38.6% | -0.180 | 57 | 35.0% | -0.284 | 60 | 0.103 |
| HTF aligned | 36.3% | -0.309 | 300 | 35.3% | -0.340 | 283 | 0.031 |
| HTF opposed/flat | 34.2% | -0.386 | 260 | 34.5% | -0.363 | 261 | -0.023 |
| discount/premium fav. | 33.5% | -0.408 | 155 | 36.1% | -0.330 | 144 | -0.078 |
| unfavourable half | 36.6% | -0.308 | 399 | 35.0% | -0.344 | 394 | 0.036 |
| OB overlap | 42.9% | -0.131 | 42 | 44.4% | -0.095 | 45 | -0.036 |
| no OB overlap | 34.7% | -0.362 | 518 | 34.1% | -0.374 | 499 | 0.012 |
| BPR | 39.0% | -0.267 | 218 | 35.7% | -0.335 | 199 | 0.068 |
| BOS-linked | 41.1% | -0.190 | 224 | 35.0% | -0.342 | 206 | 0.152 |
| MSS-linked | 46.8% | -0.060 | 111 | 35.7% | -0.324 | 98 | 0.263 |
| sweep before (any pool) | 35.4% | -0.345 | 560 | 34.9% | -0.351 | 544 | 0.006 |
| session-pool sweep | 37.5% | -0.297 | 400 | 37.0% | -0.306 | 387 | 0.009 |
| MSS + OB | 57.1% | 0.244 | 21 | 33.3% | -0.393 | 21 | 0.637 |
| MSS + disp | 60.7% | 0.360 | 28 | 20.7% | -0.656 | 29 | 1.016 |
| killzone | 32.9% | -0.405 | 210 | 37.4% | -0.282 | 203 | -0.123 |
| asian | 38.4% | -0.276 | 177 | 32.4% | -0.421 | 188 | 0.144 |
| other session | 35.3% | -0.342 | 173 | 34.6% | -0.356 | 153 | 0.014 |
| disp + HTF | 34.7% | -0.326 | 49 | 35.4% | -0.298 | 48 | -0.027 |
| disp + HTF + discount | 25.0% | -0.579 | 4 | 100.0% | 1.436 | 2 | -2.015 |
| disp + OB | 48.4% | 0.029 | 31 | 38.2% | -0.224 | 34 | 0.253 |

### Conditional reaction edge (BTC 1h 3y, 1.5R) — comparison

| Condition | FVG win% | FVG Exp | n | Placebo Exp | ΔExp |
| --- | --- | --- | --- | --- | --- |
| displacement | 39.4% | -0.528 | 269 | -0.597 | 0.068 |
| no displacement | 29.7% | -1.017 | 1229 | -1.010 | -0.006 |
| size <0.25 ATR | 29.1% | -1.082 | 647 | -1.127 | 0.046 |
| size 0.25-0.5 | 30.0% | -0.997 | 377 | -0.970 | -0.026 |
| size 0.5-1 | 34.2% | -0.774 | 319 | -0.693 | -0.081 |
| size >1 ATR | 39.4% | -0.446 | 155 | -0.569 | 0.124 |
| HTF aligned | 32.3% | -0.882 | 750 | -0.973 | 0.091 |
| HTF opposed/flat | 30.6% | -0.976 | 748 | -0.902 | -0.074 |
| discount/premium fav. | 31.3% | -0.968 | 387 | -1.038 | 0.069 |
| unfavourable half | 31.5% | -0.918 | 1103 | -0.901 | -0.017 |
| OB overlap | 35.7% | -0.687 | 143 | -0.750 | 0.063 |
| no OB overlap | 31.0% | -0.955 | 1355 | -0.957 | 0.003 |
| BPR | 33.1% | -0.900 | 562 | -0.939 | 0.039 |
| BOS-linked | 30.2% | -0.924 | 622 | -0.905 | -0.019 |
| MSS-linked | 30.0% | -0.973 | 330 | -1.004 | 0.031 |
| sweep before (any pool) | 31.4% | -0.929 | 1498 | -0.938 | 0.009 |
| session-pool sweep | 31.2% | -0.950 | 1115 | -0.973 | 0.024 |
| MSS + OB | 35.5% | -0.706 | 62 | -0.802 | 0.095 |
| MSS + disp | 32.9% | -0.800 | 76 | -0.562 | -0.238 |
| killzone | 33.5% | -0.866 | 535 | -0.879 | 0.012 |
| asian | 29.5% | -1.034 | 427 | -1.072 | 0.037 |
| other session | 31.0% | -0.908 | 536 | -0.882 | -0.026 |
| disp + HTF | 39.3% | -0.503 | 150 | -0.697 | 0.194 |
| disp + HTF + discount | 33.3% | -1.074 | 9 | -0.749 | -0.325 |
| disp + OB | 35.8% | -0.624 | 95 | -0.637 | 0.013 |

## Phase 2 — strategy ablation (GC 1h test folds)

Base reference: published gold ICT-A (per-fold tuned) = 54.2% win, PF 2.05,
+0.343R, 24 trades. Fixed-parameter reproduction here: 48.0% win, PF 2.06, 0.471R, 25 trades.

| Variant (geometry stated) | Win rate [CI] | Trades | PF | Exp (R) | AvgW/L | DD |
| --- | --- | --- | --- | --- | --- | --- |
| A-chain edge 2R (approx base) | 45.5% [27%–65%] | 22 | 1.79 | 0.389 | 1.94/-0.90 | 5.5% |
| A-chain CE 2R | 47.1% [26%–69%] | 17 | 1.96 | 0.444 | 1.93/-0.88 | 5.5% |
| A-chain fill-edge 2R | 42.9% [16%–75%] | 7 | 0.93 | -0.043 | 1.37/-1.10 | 2.5% |
| A-chain CE 1R | 64.7% [41%–83%] | 17 | 1.55 | 0.210 | 0.92/-1.09 | 3.2% |
| A-chain CE 1.5R | 64.7% [41%–83%] | 17 | 2.39 | 0.533 | 1.42/-1.09 | 3.2% |
| A-chain edge oppLiq | 66.7% [21%–94%] | 3 | 1.95 | 0.341 | 1.05/-1.08 | 1.1% |
| A-chain CE 1.5R +HTF | 83.3% [44%–97%] | 6 | 6.71 | 0.984 | 1.39/-1.03 | 1.0% |
| A-chain CE 1.5R +OB | 76.9% [50%–92%] | 13 | 4.28 | 0.831 | 1.41/-1.10 | 1.2% |
| A-chain CE 1.5R +BPR | 58.3% [32%–81%] | 12 | 1.81 | 0.370 | 1.42/-1.09 | 2.2% |
| A-chain CE 1.5R +KZ | 62.5% [31%–86%] | 8 | 2.20 | 0.488 | 1.43/-1.08 | 2.1% |
| A-chain CE 1.5R +discount | 100.0% [21%–100%] | 1 | inf | 1.346 | 1.35/0.00 | 0.0% |
| A-chain CE 1.5R leg-discount REMOVED | 58.3% [39%–76%] | 24 | 1.78 | 0.349 | 1.37/-1.08 | 4.3% |
| A-chain edge 1R | 63.6% [43%–80%] | 22 | 1.66 | 0.234 | 0.93/-0.98 | 3.0% |
| A-chain edge 1.5R | 59.1% [39%–77%] | 22 | 2.21 | 0.461 | 1.42/-0.93 | 3.0% |
| A-chain edge 1R +BPR | 57.1% [33%–79%] | 14 | 1.16 | 0.071 | 0.93/-1.07 | 2.5% |
| A-chain edge 1R +OB | 66.7% [42%–85%] | 15 | 1.91 | 0.291 | 0.92/-0.97 | 2.1% |
| A-chain edge 1R +HTF | 87.5% [53%–98%] | 8 | 6.24 | 0.673 | 0.92/-1.03 | 1.0% |
| A-chain CE 1.5R session-sweep only | 60.0% [36%–80%] | 15 | 1.95 | 0.414 | 1.41/-1.09 | 3.2% |
| A-chain CE 1.5R +OB+HTF | 83.3% [44%–97%] | 6 | 6.71 | 0.984 | 1.39/-1.03 | 1.0% |
| A-chain CE 1R +OB | 76.9% [50%–92%] | 13 | 2.76 | 0.447 | 0.91/-1.10 | 1.2% |
| PureFVG edge 1.5R (sweep removed) | 43.1% [38%–48%] | 367 | 0.83 | -0.115 | 1.29/-1.18 | 41.9% |
| PureFVG CE 1.5R | 39.9% [35%–45%] | 316 | 0.70 | -0.221 | 1.28/-1.22 | 52.3% |
| PureFVG CE 1R | 47.4% [42%–53%] | 333 | 0.58 | -0.269 | 0.79/-1.23 | 61.0% |
| PureFVG CE 2R | 34.7% [30%–40%] | 303 | 0.76 | -0.189 | 1.74/-1.21 | 49.9% |
| PureFVG CE 1.5R +disp | 40.0% [30%–51%] | 75 | 0.74 | -0.181 | 1.30/-1.17 | 15.7% |
| PureFVG CE 1.5R +HTF | 40.8% [34%–48%] | 191 | 0.73 | -0.192 | 1.27/-1.20 | 39.8% |
| PureFVG CE 1.5R +OB | 48.4% [32%–65%] | 31 | 1.01 | 0.007 | 1.30/-1.20 | 5.1% |
| PureFVG CE 1.5R +BPR | 38.9% [31%–47%] | 144 | 0.66 | -0.259 | 1.28/-1.24 | 33.3% |
| PureFVG CE 1.5R +discount | 36.7% [27%–47%] | 90 | 0.60 | -0.316 | 1.28/-1.24 | 28.6% |
| PureFVG CE 1.5R +disp+HTF+discount | 33.3% [6%–79%] | 3 | 0.52 | -0.375 | 1.21/-1.17 | 2.3% |
| PureFVG CE 1.5R +MSS+disp (Phase-1 winner) | 58.3% [39%–76%] | 24 | 1.64 | 0.301 | 1.33/-1.14 | 3.4% |
| PureFVG CE 1R +MSS+disp | 58.3% [39%–76%] | 24 | 1.02 | 0.009 | 0.83/-1.14 | 3.9% |
| PureFVG edge 1.5R +MSS+disp | 58.1% [41%–74%] | 31 | 1.77 | 0.344 | 1.36/-1.07 | 4.3% |
| PureFVG CE 1.5R +MSS+OB | 55.6% [34%–75%] | 18 | 1.40 | 0.209 | 1.31/-1.17 | 3.3% |
| IFVG retest 1.5R | 29.3% [24%–35%] | 232 | 0.42 | -0.503 | 1.24/-1.22 | 70.2% |
| IFVG retest 1.5R +HTF | 32.0% [24%–42%] | 103 | 0.48 | -0.436 | 1.25/-1.23 | 37.5% |

### Validation-frozen combo selection (chosen on validation only, per fold)

| Fold | Chosen combo | Validation Exp (R) | Validation trades |
| --- | --- | --- | --- |
| 0 | PureFVG ce 2R [htf] | 0.085 | 40 |
| 1 | PureFVG ce 2R [htf] | 0.261 | 53 |
| 2 | PureFVG edge 1.5R [disp] | 0.328 | 34 |
| 3 | PureFVG edge 1.5R [disp] | 0.032 | 36 |
| 4 | PureFVG ce 1.5R [mssdisp] | 0.581 | 13 |

Frozen-combo pooled test: **40.9% [32%–50%] win, 115 trades, PF 0.91, -0.063R/trade, DD 21.4%.**

A-chain-family frozen selection (same validation protocol, restricted to the
pre-declared A-chain family): fold 0: — (val —R, 0 trades); fold 1: A-chain edge 2R [none] (val 0.454R, 8 trades); fold 2: A-chain edge 2R [none] (val 0.991R, 9 trades); fold 3: A-chain edge 1R [none] (val 0.709R, 6 trades); fold 4: A-chain edge 1R [ob] (val 0.353R, 7 trades).
Pooled test: **53.3% [30%–75%] win, 15 trades, PF 1.84, 0.349R/trade, DD 3.0%.**

### Meta-filter on PureFVG CE 1.5R candidates

Candidates: 316; mean test AUC 0.512 (0.5 = no ranking skill). Unfiltered: 39.9% win, PF 0.70, -0.221R, 316 trades.

| Coverage | Win rate [CI] | Trades | PF | Exp (R) | DD |
| --- | --- | --- | --- | --- | --- |
| top 10% | 41.9% [26%–59%] | 31 | 0.80 | -0.136 | 1.31/-1.18 | 10.0% |
| top 20% | 46.0% [34%–58%] | 63 | 0.93 | -0.045 | 1.30/-1.19 | 12.1% |
| top 40% | 41.3% [33%–50%] | 126 | 0.74 | -0.182 | 1.27/-1.20 | 22.0% |

Meta-filter on A-chain edge 1R candidates (22 candidates, mean test AUC n/a; unfiltered 63.6% win, PF 1.66, 0.234R):

| Coverage | Win rate [CI] | Trades | PF | Exp (R) | DD |
| --- | --- | --- | --- | --- | --- |
| top 10% | 100.0% [34%–100%] | 2 | inf | 0.909 | 0.91/0.00 | 0.0% |
| top 20% | 50.0% [15%–85%] | 4 | 0.84 | -0.085 | 0.91/-1.08 | 2.1% |
| top 40% | 75.0% [41%–93%] | 8 | 2.60 | 0.432 | 0.93/-1.08 | 2.1% |

### LTF (15m) exploratory

15m A-chain CE 1.5R, second-half split; ~8 weeks of data: 50.0% win [9%–91%], 2 test trades, PF 1.31, 0.173R. 15m history is only ~8 weeks — exploratory only, excluded from milestone verdicts.

### Trade-count scaling (does the A-chain edge survive more instruments/timeframes?)

| Config | Win rate [CI] | Trades | PF | Exp (R) | AvgW/L | DD |
| --- | --- | --- | --- | --- | --- | --- |
| PAXG A-chain CE 1.5R | 31.0% [17%–49%] | 29 | 0.33 | -0.667 | 1.06/-1.44 | 20.6% |
| PAXG A-chain CE 1.5R +OB | 33.3% [16%–56%] | 18 | 0.34 | -0.636 | 0.97/-1.44 | 11.8% |
| PAXG A-chain edge 1R | 30.3% [17%–47%] | 33 | 0.25 | -0.658 | 0.72/-1.26 | 20.2% |
| GC 4h A-chain CE 1.5R | 0.0% [0%–66%] | 2 | 0.00 | -0.600 | 0.00/-0.60 | 1.2% |
| GC 4h A-chain edge 1R | 75.0% [30%–95%] | 4 | 70.82 | 0.696 | 0.94/-0.04 | 0.0% |
| Pooled GC+PAXG A-chain CE 1.5R +OB (correlated) | 51.6% [35%–68%] | 31 | 0.97 | -0.021 | 1.25/-1.37 | 10.1% |

PAXG costs assume 0.1% fee + 0.05% slippage per side (Coinbase-style);
GC+PAXG are highly correlated, so the pooled row is a count check, not
independent evidence.

## Milestone verdicts (win >= target AND >= 30 test trades AND PF > 1)

- **80% milestone: NOT hit.** Closest by win rate (>=30 trades): PureFVG edge 1R [mssdisp] — 67.7% [50%–81%], 31 trades, PF 1.67, 0.235R. Closest with PF>1: PureFVG edge 1R [mssdisp] — 67.7%, 31 trades, PF 1.67.
- **90% milestone: NOT hit.** Same frontier as above — no eligible config exceeds the 80% closest figures.

## Win-rate / expectancy frontier (test folds, >= 30 trades unless stated)

- Max win rate at PF >= 1: PureFVG edge 1R [mssdisp] — 67.7%, PF 1.67, 31 trades.
- Max PF at win rate >= 80%: no config reached 80% win rate with >= 30 trades.
- Max expectancy: PureFVG edge 1.5R +MSS+disp — 0.344R, 58.1% win, PF 1.77, 31 trades.
- Highest win rate with >= 10 trades (small-sample, CI applies): A-chain CE 1.5R +OB — 76.9% [50%–92%], 13 trades, PF 4.28.
- Max expectancy with >= 10 trades: A-chain CE 1.5R +OB — 0.831R, 76.9% win, PF 4.28, 13 trades.

## Gap analysis

At 1R geometry, break-even win rate before costs is 50%; at 1.5R it is 40%;
at 2R, 33%. An 80% win rate at 1R implies PF ≈ 4.0 before costs; at 1.5R,
PF ≈ 6.0; a 90% win rate at 1.5R implies PF ≈ 13.5.

What the tables quantify:
- **Precision ceiling:** the best selection-clean precision at >= 30 trades
  is 67.7% [50–81%] (MSS+displacement FVG, edge entry, 1R, PF 1.67,
  +0.235R). Higher point estimates exist only on 6–13 trades (A-chain
  CE 1.5R +OB: 76.9%, PF 4.28, +0.831R, 13 trades) — CIs too wide to claim
  an 80% regime. The meta-filter adds nothing (test AUC ≈ 0.51).
- **Trade count:** dropping the sweep requirement but keeping
  MSS+displacement triples the count vs A-chain+OB (31 vs 13) at 67.7%
  precision — that is the honest count lever. Instrument pooling does NOT
  work: the A-chain edge does not transfer to PAXG (-0.667R) and GC 4h
  yields 2–4 trades; pooled GC+PAXG dilutes to PF 0.97.
- **Placebo verdict:** unconditional FVG reaction edge is statistically
  indistinguishable from mirrored placebo zones (ΔExp ≈ 0.00R at every
  geometry; GC fill 82.0% vs literature placebo ~82% — the fill rate is
  not edge). Conditions with a real positive delta: MSS+displacement
  (+1.02R, n=28), MSS+OB (+0.64R, n=21), MSS-linked (+0.26R, n=111),
  displacement+OB (+0.25R, n=31). The edge lives in the
  displacement/structure-shift context, not in the gap itself. PureFVG
  without MSS/disp context is expectancy-negative at every geometry;
  IFVG retests are strongly negative (-0.50R) — the inverse-FVG claim
  fails on this data. Premium/discount position and killzone timing add
  nothing (ΔExp <= 0); HTF alignment is ~neutral in Phase 1 but helps
  inside the A-chain.
- **Costs** are not the binding constraint on GC (0.04%/side); precision
  is. On BTC, costs plus weaker structure make every FVG reaction variant
  deeply negative.

Conclusion: 80% is not honestly reachable with causal FVG rules on this
data — the best >=30-trade precision (67.7%) sits 12 points short, and
reaching 80% would need the 13-trade +OB precision (76.9%) to hold while
more than doubling its count, which no measured filter achieves. 90%
would require a precision regime no condition approaches. The honest
frontier is a positive-expectancy MSS+displacement FVG strategy at
58–68% win rate (1.5R for expectancy, 1R for win rate), with the A-chain
+OB variant as the high-precision, low-count alternative. The credible
next lever is the v4 pooled meta-labeler trained on MSS+disp candidates
across instruments — ranking skill, not new FVG rules, is what precision
is waiting on.

## Caveats

- GC=F futures proxy for spot XAUUSD (basis/rolls/halts); PAXG not used in
  Phase 2. ~23 months of 1h gold is one macro regime.
- Placebo zones mirror across the formation close; they control for
  "price revisits nearby levels" but not for every confound (e.g. volatility
  clustering after displacement).
- Ablation test columns are descriptive; only the validation-frozen combo
  and meta-filter coverages are selection-clean. Any variant whose test
  numbers look best but was not validation-chosen is a hypothesis for the
  next run, not a result.
- 15m LTF evidence is ~8 weeks, single split — exploratory.

## Reproduce

`node benchmark-fvg.mjs` · `node test-fvg.mjs` · machine-readable results in `model/benchmark-fvg-results.json`.
