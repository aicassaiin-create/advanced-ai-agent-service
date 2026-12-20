# Trading Pipeline v6 — the 80% hunt at 1:2 (gold MSS/displacement FVG, honest walk-forward)

> Paper trading only. Education/research tooling, **not financial advice**.
> Past backtest performance does not predict future results. No real orders
> were placed; no exchange/broker account is connected; no API keys are used.
> No profit is promised or implied by any number below.

Generated: 2026-12-20T04:22:07.542Z

## Benchmark definition

- **Question (Siddarth, 2026-12-20):** reach **80% win rate at 1:2 risk:reward** on gold MSS+displacement FVG trades. v4.1 frontier at 1R was 68.8% (32 trades, PF 1.75); at 2R the base rate is lower, so this is a harder target than the 1R milestone.
- **Success test (fixed before running):** 80% counts as hit ONLY if the **target-hit rate** (2R target reached before stop) is >= 80% with **>= 30 test trades AND profit factor > 1**, on a selection-clean stack (every choice — meta hyperparameters, model kind, calibration, tau, filter stack, entry variant — made on train-period / inner-OOF data only).
- **Win definitions:** pure2R win = target hit before stop (time exits with net R > 0 are money wins, reported separately, never counted as target wins). Partial-exit structures (partialBE, trail) use win = net R > 0 and are reported in their own table — they cannot satisfy the 2R verdict.
- **Geometry (frozen):** MSS+displacement FVG (dispK 1.5, size >= 0.1 ATR, FVG-study parameters), stop beyond far zone edge + 0.1·ATR(touch), min-risk 0.3·ATR, target 2R, time stop 24h (48h sensitivity), entry next open after depth touch, SL-first, costs 0.04%/side. Candidate pool expansion vs v4 is limited to the pre-stated expiry variants (edge touch within 40 candles; the expiry-20 subset = v4 pool is reported alongside).
- **Levers tested:** (1) room-to-target selection (2R target before nearest opposing pool/swing/HTF swing); (2) HTF bias confluence (4h BOS trend, 4h EMA50 slope, daily slope, premium/discount); (3) exit structures (pure 2R, 50% partial at 1R + BE runner, structure trail after 1R); (4) entry refinement (edge / 25% / CE depth × 10/20/40 expiry); (5) regime filters (ATR percentile, ADX, session, day-of-week, vol expansion); (6) ICT confluence (breaker block, mitigation, OB quality score, judas swing); (7) meta upgrades (GBDT hyperparameter search, random forest, GBDT+logistic+RF ensemble, Platt vs isotonic calibration, win-rate tau); (8) greedy forward filter selection on validation only, then one test evaluation per fold.
- **Train feedback:** feedback.jsonl absent — no Train feedback entries; sample weights not applied.
- **Protocols:** B (primary) test 2025-04-01 → 2026-12-20; A (v4 window) test 2025-07-01 → 2026-12-20. Five expanding folds each, purge by label end (max label horizon 89h incl. expiry-40 + 48h sensitivity), one position at a time, 1% risk/trade. `data/XAUUSD-1h-long.json` was absent at scoring time, so long-history protocols C/D did not run; GC=F 1h is the scored series.

## Protocol B — GC=F 1h (COMEX futures proxy), test from 2025-04-01

Candidate accounting: 67 MSS+disp FVGs >= 0.1 ATR → 59 candidates (edge touch <= 40; 7 never touched, 1 incomplete window, 0 dropped features); expiry-20 (v4-pool) subset: 48. Test candidates: 56.

**Oracle bound (perfect ranking, edge-20 pure2R):** 15 target wins exist among 46 filled test candidates → max target-hit rate at >=30 trades = 50.0%, at >=20 = 75.0%, at >=50 = n/a. (edge-40: 15 wins / 47 candidates → >=30 bound 50.0%.) No ranking or filter can beat these bounds — they cap what selection can achieve on this pool.

### Selection-clean stacks (pure 2R, aggregated test folds)

| Config | Target-hit rate (95% CI) | Money win rate | Trades | PF | Exp (R) | AvgWin/AvgLoss (R) | Return (1% risk) | Max DD |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| base (chosen entry) | 27.0% [15%–43%] | 32.4% | 37 | 0.67 | -0.247 | 1.56 / -1.12 | -9.0% | 12.6% |
| base (edge-20, v4 pool) | 32.6% [21%–47%] | 37.0% | 46 | 0.88 | -0.083 | 1.66 / -1.11 | -4.1% | 9.9% |
| meta @tau-exp | 40.9% [23%–61%] | 40.9% | 22 | 1.17 | 0.111 | 1.84 / -1.09 | 2.2% | 6.6% |
| meta @tau-win | 40.9% [23%–61%] | 40.9% | 22 | 1.17 | 0.111 | 1.84 / -1.09 | 2.2% | 6.6% |
| filtersA (win-greedy) | 19.2% [9%–38%] | 26.9% | 26 | 0.46 | -0.437 | 1.38 / -1.11 | -10.9% | 12.6% |
| filtersA + meta @tau-win | 22.2% [6%–55%] | 22.2% | 9 | 0.50 | -0.407 | 1.81 / -1.04 | -3.7% | 5.9% |
| filtersB + meta @tau-exp | 22.2% [6%–55%] | 22.2% | 9 | 0.50 | -0.407 | 1.81 / -1.04 | -3.7% | 5.9% |
| final stack @edge-20 | 30.0% [11%–60%] | 30.0% | 10 | 0.77 | -0.161 | 1.84 / -1.02 | -1.7% | 5.9% |

**80%@2R (protocol B): NOT hit.** No config reached >= 30 trades with PF > 1. Closest at >= 30 trades regardless of PF: **base (edge-20, v4 pool)** 32.6% (46 trades, PF 0.88, -0.083R). Closest with PF > 1 at >= 20 trades: **meta @tau-exp** 40.9% (22 trades, PF 1.17).

### Exit structures under the final selection (own win definitions)

| Exit | Win def | Win rate (95% CI) | Target-hit rate | Trades | PF | Exp (R) | AvgWin/AvgLoss | Max DD |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| pure 2R | target-first | 22.2% [6%–55%] | 22.2% | 9 | 0.50 | -0.407 | 1.81 / -1.04 | 5.9% |
| partialBE | net R > 0 | 55.6% [27%–81%] | 22.2% | 9 | 0.88 | -0.061 | 0.77 / -1.10 | 2.4% |
| trail | net R > 0 | 22.2% [6%–55%] | 22.2% | 9 | 0.78 | -0.116 | 1.81 / -0.67 | 3.4% |
| pure2R_ts48 | target-first | 22.2% [6%–55%] | 22.2% | 9 | 0.47 | -0.450 | 1.81 / -1.10 | 6.3% |
| pure1R | target-first (1R ref) | 55.6% [27%–81%] | 55.6% | 9 | 0.99 | -0.005 | 0.87 / -1.10 | 2.1% |
| pure15R | target-first (1.5R ref) | 22.2% [6%–55%] | 22.2% | 9 | 0.36 | -0.518 | 1.31 / -1.04 | 5.9% |

### Precision frontier (descriptive, test-ranked by pooled meta p; edge-20 pure2R)

| Selection | >=50 trades | >=30 trades | >=20 trades |
| --- | --- | --- | --- |
| meta only | — | — | — |
| filtersA + meta | — | — | — |

Frontier empty at >= 20 trades: no meta threshold reaches PF > 1 at that coverage on the edge-20 execution — the ranking lift is too weak to restore profitability at scale on this pool (the >= 30-trade PF > 1 cell is empty for the same reason).

### Per-fold detail

| Fold | Test window | Train (FVG/AC/crypto) | Test cands | Meta (kind, calib) | OOF AUC | Test AUC pooled/goldOnly/fvgOnly/x3 | Entry | GreedyA filters | tau-winA |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 0 | 2025-04-01 → 2025-08-04 | 2/17/1531 | 13 | rf, isotonic | 0.562 | 0.400/1.000/—/0.500 | edge-20* | (none) | 0.375 |
| 1 | 2025-08-04 → 2025-12-08 | 13/38/1956 | 11 | ensV4-grid4, isotonic | 0.579 | 0.750/0.500/—/0.500 | ce-40 | sweepSess | 0.225* |
| 2 | 2025-12-08 → 2026-04-12 | 19/65/2390 | 12 | ensV4-grid0, isotonic | 0.605 | 0.479/0.604/0.333/0.333 | q25-10 | atrHi | 0.175* |
| 3 | 2026-04-12 → 2026-08-16 | 29/37/2815 | 10 | ensV4-grid5, isotonic | 0.594 | 0.607/0.857/0.857/0.607 | q25-10 | atrHi, sessNoAsia | 0.05 |
| 4 | 2026-08-16 → 2026-12-20 | 37/47/3250 | 10 | ensV4-grid7, isotonic | 0.562 | 0.625/0.542/0.542/0.646 | ce-10 | volExp, adxTrend | 0.05 |

Mean per-fold test AUC (candidate-weighted; raw probabilities are not pooled across folds because each fold's model/calibration differs): pooled 0.563 (n=46), goldOnly 0.710, fvgOnly 0.562, pooledX3 0.509. Per-fold AUCs on ~10 candidates are coarse (one rank swap ≈ 0.01-0.03); read deltas under ~0.05 as noise.

(* = fallback: insufficient validation data. GreedyA validation traces: fold 0: [base] 0%/2tr; fold 1: [base] 8%/13tr → [sweepSess] 8%/12tr; fold 2: [base] 16%/19tr → [atrHi] 23%/13tr; fold 3: [base] 31%/29tr → [atrHi] 37%/19tr → [atrHi+sessNoAsia] 38%/13tr; fold 4: [base] 30%/37tr → [volExp] 43%/14tr → [volExp+adxTrend] 46%/13tr.)

### Single-filter ablation (descriptive on test, edge-20 pure2R; base = 32.6% / 46 trades / PF 0.88 / -0.083R)

| Filter | Target-hit rate (95% CI) | Trades | PF | Exp (R) | Δ target-rate vs base |
| --- | --- | --- | --- | --- | --- |
| roomAll2 — min(pool, swing) room >= 2R | 100.0% [21%–100%] | 1 | Infinity | 1.958 | +67.4 pts |
| discount — zone in favourable half of dealing range | 100.0% [21%–100%] | 1 | Infinity | 1.708 | +67.4 pts |
| roomSwing2 — room to nearest opposing 1h swing >= 2R | 50.0% [9%–91%] | 2 | 1.66 | 0.388 | +17.4 pts |
| htfCombo — 4h BOS trend + EMA50 slope aligned | 46.2% [23%–71%] | 13 | 1.81 | 0.394 | +13.5 pts |
| htfEma — 4h EMA50 slope aligned | 42.1% [23%–64%] | 19 | 1.40 | 0.224 | +9.5 pts |
| atrHi — ATR percentile >= 0.5 | 40.0% [25%–58%] | 30 | 1.33 | 0.190 | +7.4 pts |
| volExp — volatility expansion >= 1.15 | 40.0% [20%–64%] | 15 | 1.60 | 0.290 | +7.4 pts |
| htfBos — 4h BOS trend aligned | 38.1% [21%–59%] | 21 | 1.18 | 0.112 | +5.5 pts |
| adxRange — ADX < 25 | 37.5% [21%–57%] | 24 | 1.08 | 0.050 | +4.9 pts |
| roomHtf2 — room to nearest opposing 4h swing >= 2R | 36.4% [15%–65%] | 11 | 0.94 | -0.042 | +3.8 pts |
| ceDepth — touch candle reached CE | 36.4% [15%–65%] | 11 | 1.05 | 0.031 | +3.8 pts |
| chainDisc — ICT-A leg discount | 35.5% [21%–53%] | 31 | 1.06 | 0.038 | +2.9 pts |
| sizeMid — FVG size 0.25-1 ATR | 34.8% [19%–55%] | 23 | 0.92 | -0.057 | +2.2 pts |
| sessNoAsia — touch outside Asian session | 34.5% [20%–53%] | 29 | 0.97 | -0.019 | +1.9 pts |
| adxTrend — ADX >= 20 | 34.2% [21%–50%] | 38 | 0.96 | -0.029 | +1.6 pts |
| room25 — room to nearest opposing pool >= 2.5R | 33.3% [12%–65%] | 9 | 1.04 | 0.026 | +0.7 pts |
| sweepSess — session-pool sweep before formation | 32.5% [20%–48%] | 40 | 0.89 | -0.075 | -0.1 pts |
| room2 — room to nearest opposing pool >= 2R | 30.8% [13%–58%] | 13 | 0.85 | -0.102 | -1.8 pts |
| touchFast — edge touch within 5 candles | 29.7% [17%–46%] | 37 | 0.79 | -0.152 | -2.9 pts |
| ob — order-block overlap | 28.6% [15%–47%] | 28 | 0.77 | -0.161 | -4.0 pts |
| dispStrong — displacement >= 2 ATR | 28.0% [14%–48%] | 25 | 0.80 | -0.136 | -4.6 pts |
| sessLN — touch in London KZ or NY AM | 27.3% [10%–57%] | 11 | 0.78 | -0.143 | -5.3 pts |
| dowMid — touch Tue-Thu (UTC) | 26.5% [15%–43%] | 34 | 0.68 | -0.236 | -6.1 pts |
| obQ — OB quality score >= 1 | 25.9% [13%–45%] | 27 | 0.68 | -0.234 | -6.7 pts |
| atrMid — ATR percentile in [0.25, 0.85] | 22.7% [10%–43%] | 22 | 0.51 | -0.415 | -9.9 pts |
| breaker — breaker-block overlap | 0.0% [0%–32%] | 8 | 0.00 | -1.042 | -32.6 pts |
| mitigation — mitigated OB overlap | 0.0% [0%–100%] | 0 | 0.00 | 0.000 | -32.6 pts |
| judas — judas swing (Asian sweep into London) | 0.0% [0%–79%] | 1 | 0.00 | -0.664 | -32.6 pts |

### Entry x exit grid (descriptive on test, unfiltered)

| Entry | Exit | Win rate (own def) | Target-hit rate | Trades | PF | Exp (R) |
| --- | --- | --- | --- | --- | --- | --- |
| edge-10 | pure2R | 34.9% | 34.9% | 43 | 0.99 | -0.008 |
| edge-10 | partialBE | 60.5% | 30.2% | 43 | 1.21 | 0.091 |
| edge-10 | trail | 32.6% | 30.2% | 43 | 1.20 | 0.095 |
| edge-20 | pure2R | 32.6% | 32.6% | 46 | 0.88 | -0.083 |
| edge-20 | partialBE | 56.5% | 28.3% | 46 | 1.02 | 0.009 |
| edge-20 | trail | 30.4% | 28.3% | 46 | 1.03 | 0.014 |
| edge-40 | pure2R | 31.9% | 31.9% | 47 | 0.89 | -0.073 |
| edge-40 | partialBE | 57.4% | 27.7% | 47 | 1.04 | 0.017 |
| edge-40 | trail | 31.9% | 27.7% | 47 | 1.04 | 0.021 |
| q25-10 | pure2R | 36.8% | 36.8% | 38 | 1.07 | 0.044 |
| q25-10 | partialBE | 63.2% | 28.9% | 38 | 1.24 | 0.100 |
| q25-10 | trail | 31.6% | 28.9% | 38 | 1.17 | 0.080 |
| q25-20 | pure2R | 32.6% | 32.6% | 43 | 0.86 | -0.097 |
| q25-20 | partialBE | 55.8% | 25.6% | 43 | 0.91 | -0.048 |
| q25-20 | trail | 27.9% | 25.6% | 43 | 0.88 | -0.065 |
| q25-40 | pure2R | 31.8% | 31.8% | 44 | 0.83 | -0.125 |
| q25-40 | partialBE | 54.5% | 25.0% | 44 | 0.85 | -0.077 |
| q25-40 | trail | 27.3% | 25.0% | 44 | 0.83 | -0.094 |
| ce-10 | pure2R | 34.5% | 34.5% | 29 | 0.96 | -0.028 |
| ce-10 | partialBE | 55.2% | 27.6% | 29 | 0.91 | -0.046 |
| ce-10 | trail | 31.0% | 27.6% | 29 | 0.93 | -0.037 |
| ce-20 | pure2R | 27.8% | 27.8% | 36 | 0.67 | -0.259 |
| ce-20 | partialBE | 47.2% | 22.2% | 36 | 0.62 | -0.231 |
| ce-20 | trail | 25.0% | 22.2% | 36 | 0.64 | -0.238 |
| ce-40 | pure2R | 26.3% | 26.3% | 38 | 0.62 | -0.307 |
| ce-40 | partialBE | 44.7% | 21.1% | 38 | 0.56 | -0.281 |
| ce-40 | trail | 23.7% | 21.1% | 38 | 0.58 | -0.288 |

## Protocol A — GC=F 1h (COMEX futures proxy), test from 2025-07-01

Candidate accounting: 67 MSS+disp FVGs >= 0.1 ATR → 59 candidates (edge touch <= 40; 7 never touched, 1 incomplete window, 0 dropped features); expiry-20 (v4-pool) subset: 48. Test candidates: 45.

**Oracle bound (perfect ranking, edge-20 pure2R):** 14 target wins exist among 37 filled test candidates → max target-hit rate at >=30 trades = 46.7%, at >=20 = 70.0%, at >=50 = n/a. (edge-40: 14 wins / 38 candidates → >=30 bound 46.7%.) No ranking or filter can beat these bounds — they cap what selection can achieve on this pool.

### Selection-clean stacks (pure 2R, aggregated test folds)

| Config | Target-hit rate (95% CI) | Money win rate | Trades | PF | Exp (R) | AvgWin/AvgLoss (R) | Return (1% risk) | Max DD |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| base (chosen entry) | 38.7% [24%–56%] | 41.9% | 31 | 1.12 | 0.080 | 1.72 / -1.10 | 2.2% | 6.6% |
| base (edge-20, v4 pool) | 37.8% [24%–54%] | 40.5% | 37 | 1.09 | 0.057 | 1.75 / -1.09 | 1.8% | 6.8% |
| meta @tau-exp | 29.2% [15%–49%] | 33.3% | 24 | 0.75 | -0.182 | 1.64 / -1.09 | -4.5% | 7.6% |
| meta @tau-win | 38.7% [24%–56%] | 41.9% | 31 | 1.12 | 0.080 | 1.72 / -1.10 | 2.2% | 6.6% |
| filtersA (win-greedy) | 25.0% [11%–47%] | 30.0% | 20 | 0.63 | -0.282 | 1.60 / -1.09 | -5.6% | 6.4% |
| filtersA + meta @tau-win | 25.0% [11%–47%] | 30.0% | 20 | 0.63 | -0.282 | 1.60 / -1.09 | -5.6% | 6.4% |
| filtersB + meta @tau-exp | 17.6% [6%–41%] | 23.5% | 17 | 0.41 | -0.486 | 1.44 / -1.08 | -8.0% | 8.0% |
| final stack @edge-20 | 31.8% [16%–53%] | 36.4% | 22 | 0.89 | -0.075 | 1.68 / -1.08 | -1.8% | 6.0% |

**80%@2R (protocol A): NOT hit.** Closest eligible config (>= 30 trades, PF > 1): **base (chosen entry)** at 38.7% [24%–56%] over 31 trades, PF 1.12, 0.080R — 41.3 points short. Closest at >= 30 trades regardless of PF: **base (chosen entry)** 38.7% (31 trades, PF 1.12, 0.080R). Closest with PF > 1 at >= 20 trades: **base (chosen entry)** 38.7% (31 trades, PF 1.12).

### Exit structures under the final selection (own win definitions)

| Exit | Win def | Win rate (95% CI) | Target-hit rate | Trades | PF | Exp (R) | AvgWin/AvgLoss | Max DD |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| pure 2R | target-first | 25.0% [11%–47%] | 25.0% | 20 | 0.63 | -0.282 | 1.60 / -1.09 | 6.4% |
| partialBE | net R > 0 | 50.0% [30%–70%] | 20.0% | 20 | 0.72 | -0.155 | 0.80 / -1.11 | 3.2% |
| trail | net R > 0 | 25.0% [11%–47%] | 20.0% | 20 | 0.67 | -0.196 | 1.56 / -0.78 | 4.8% |
| pure2R_ts48 | target-first | 25.0% [11%–47%] | 25.0% | 20 | 0.69 | -0.240 | 1.81 / -1.12 | 6.8% |
| pure1R | target-first (1R ref) | 50.0% [30%–70%] | 50.0% | 20 | 0.80 | -0.109 | 0.90 / -1.11 | 3.4% |
| pure15R | target-first (1.5R ref) | 30.0% [15%–52%] | 30.0% | 20 | 0.60 | -0.282 | 1.20 / -1.08 | 5.6% |

### Precision frontier (descriptive, test-ranked by pooled meta p; edge-20 pure2R)

| Selection | >=50 trades | >=30 trades | >=20 trades |
| --- | --- | --- | --- |
| meta only | — | 37.8% (37 tr, PF 1.09, tau 0.11) | 37.8% (37 tr, PF 1.09, tau 0.11) |
| filtersA + meta | — | — | — |

### Per-fold detail

| Fold | Test window | Train (FVG/AC/crypto) | Test cands | Meta (kind, calib) | OOF AUC | Test AUC pooled/goldOnly/fvgOnly/x3 | Entry | GreedyA filters | tau-winA |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 0 | 2025-07-01 → 2025-10-16 | 11/40/1837 | 10 | ensV4-grid4, isotonic | 0.575 | 0.400/0.200/—/0.500 | edge-20* | (none) | 0.05* |
| 1 | 2025-10-16 → 2026-01-31 | 17/34/2214 | 10 | ensV4-grid0, isotonic | 0.590 | 0.750/0.750/0.750/0.583 | q25-10 | sessNoAsia | 0.05* |
| 2 | 2026-01-31 → 2026-05-19 | 23/47/2562 | 6 | ens3, isotonic | 0.596 | 0.750/0.500/0.833/0.667 | q25-10 | adxRange | 0.05* |
| 3 | 2026-05-19 → 2026-09-03 | 30/37/2945 | 13 | ens3, isotonic | 0.578 | 0.672/0.531/0.563/0.625 | q25-10 | atrHi, sessNoAsia | 0.05 |
| 4 | 2026-09-03 → 2026-12-20 | 41/51/3300 | 6 | ensV4-grid1, isotonic | 0.564 | 0.900/1.000/1.000/0.900 | ce-10 | volExp, adxTrend | 0.05 |

Mean per-fold test AUC (candidate-weighted; raw probabilities are not pooled across folds because each fold's model/calibration differs): pooled 0.670 (n=37), goldOnly 0.565, fvgOnly 0.738, pooledX3 0.630. Per-fold AUCs on ~10 candidates are coarse (one rank swap ≈ 0.01-0.03); read deltas under ~0.05 as noise.

(* = fallback: insufficient validation data. GreedyA validation traces: fold 0: [base] 9%/11tr; fold 1: [base] 12%/17tr → [sessNoAsia] 15%/13tr; fold 2: [base] 26%/23tr → [adxRange] 33%/12tr; fold 3: [base] 33%/30tr → [atrHi] 40%/20tr → [atrHi+sessNoAsia] 43%/14tr; fold 4: [base] 32%/41tr → [volExp] 43%/14tr → [volExp+adxTrend] 46%/13tr.)

### Single-filter ablation (descriptive on test, edge-20 pure2R; base = 37.8% / 37 trades / PF 1.09 / 0.057R)

| Filter | Target-hit rate (95% CI) | Trades | PF | Exp (R) | Δ target-rate vs base |
| --- | --- | --- | --- | --- | --- |
| roomSwing2 — room to nearest opposing 1h swing >= 2R | 100.0% [21%–100%] | 1 | Infinity | 1.958 | +62.2 pts |
| roomAll2 — min(pool, swing) room >= 2R | 100.0% [21%–100%] | 1 | Infinity | 1.958 | +62.2 pts |
| discount — zone in favourable half of dealing range | 100.0% [21%–100%] | 1 | Infinity | 1.708 | +62.2 pts |
| htfCombo — 4h BOS trend + EMA50 slope aligned | 60.0% [31%–83%] | 10 | 4.09 | 0.861 | +22.2 pts |
| htfEma — 4h EMA50 slope aligned | 53.3% [30%–75%] | 15 | 2.44 | 0.588 | +15.5 pts |
| roomHtf2 — room to nearest opposing 4h swing >= 2R | 50.0% [22%–78%] | 8 | 1.62 | 0.356 | +12.2 pts |
| adxRange — ADX < 25 | 47.1% [26%–69%] | 17 | 1.74 | 0.371 | +9.2 pts |
| volExp — volatility expansion >= 1.15 | 46.2% [23%–71%] | 13 | 1.88 | 0.411 | +8.3 pts |
| atrHi — ATR percentile >= 0.5 | 44.0% [27%–63%] | 25 | 1.51 | 0.284 | +6.2 pts |
| htfBos — 4h BOS trend aligned | 43.8% [23%–67%] | 16 | 1.62 | 0.318 | +5.9 pts |
| sizeMid — FVG size 0.25-1 ATR | 43.8% [23%–67%] | 16 | 1.23 | 0.152 | +5.9 pts |
| ceDepth — touch candle reached CE | 42.9% [16%–75%] | 7 | 1.13 | 0.090 | +5.0 pts |
| sessNoAsia — touch outside Asian session | 40.9% [23%–61%] | 22 | 1.22 | 0.140 | +3.1 pts |
| chainDisc — ICT-A leg discount | 40.7% [25%–59%] | 27 | 1.26 | 0.156 | +2.9 pts |
| adxTrend — ADX >= 20 | 39.4% [25%–56%] | 33 | 1.15 | 0.098 | +1.6 pts |
| room25 — room to nearest opposing pool >= 2.5R | 37.5% [14%–69%] | 8 | 1.00 | -0.002 | -0.3 pts |
| sweepSess — session-pool sweep before formation | 37.5% [23%–55%] | 32 | 1.09 | 0.058 | -0.3 pts |
| room2 — room to nearest opposing pool >= 2R | 36.4% [15%–65%] | 11 | 0.93 | -0.047 | -1.5 pts |
| dispStrong — displacement >= 2 ATR | 35.0% [18%–57%] | 20 | 1.06 | 0.039 | -2.8 pts |
| touchFast — edge touch within 5 candles | 34.5% [20%–53%] | 29 | 0.96 | -0.028 | -3.4 pts |
| ob — order-block overlap | 33.3% [17%–55%] | 21 | 0.93 | -0.047 | -4.5 pts |
| dowMid — touch Tue-Thu (UTC) | 31.0% [17%–49%] | 29 | 0.83 | -0.124 | -6.8 pts |
| obQ — OB quality score >= 1 | 30.0% [15%–52%] | 20 | 0.80 | -0.141 | -7.8 pts |
| sessLN — touch in London KZ or NY AM | 25.0% [7%–59%] | 8 | 0.58 | -0.324 | -12.8 pts |
| atrMid — ATR percentile in [0.25, 0.85] | 23.5% [10%–47%] | 17 | 0.55 | -0.371 | -14.3 pts |
| breaker — breaker-block overlap | 0.0% [0%–39%] | 6 | 0.00 | -1.000 | -37.8 pts |
| mitigation — mitigated OB overlap | 0.0% [0%–100%] | 0 | 0.00 | 0.000 | -37.8 pts |
| judas — judas swing (Asian sweep into London) | 0.0% [0%–79%] | 1 | 0.00 | -0.664 | -37.8 pts |

### Entry x exit grid (descriptive on test, unfiltered)

| Entry | Exit | Win rate (own def) | Target-hit rate | Trades | PF | Exp (R) |
| --- | --- | --- | --- | --- | --- | --- |
| edge-10 | pure2R | 41.2% | 41.2% | 34 | 1.27 | 0.165 |
| edge-10 | partialBE | 67.6% | 38.2% | 34 | 1.81 | 0.283 |
| edge-10 | trail | 41.2% | 38.2% | 34 | 1.85 | 0.333 |
| edge-20 | pure2R | 37.8% | 37.8% | 37 | 1.09 | 0.057 |
| edge-20 | partialBE | 62.2% | 35.1% | 37 | 1.40 | 0.167 |
| edge-20 | trail | 37.8% | 35.1% | 37 | 1.47 | 0.212 |
| edge-40 | pure2R | 36.8% | 36.8% | 38 | 1.10 | 0.066 |
| edge-40 | partialBE | 63.2% | 34.2% | 38 | 1.43 | 0.172 |
| edge-40 | trail | 39.5% | 34.2% | 38 | 1.49 | 0.216 |
| q25-10 | pure2R | 43.3% | 43.3% | 30 | 1.38 | 0.220 |
| q25-10 | partialBE | 73.3% | 36.7% | 30 | 2.13 | 0.334 |
| q25-10 | trail | 40.0% | 36.7% | 30 | 1.99 | 0.343 |
| q25-20 | pure2R | 38.2% | 38.2% | 34 | 1.08 | 0.055 |
| q25-20 | partialBE | 64.7% | 32.4% | 34 | 1.39 | 0.155 |
| q25-20 | trail | 35.3% | 32.4% | 34 | 1.37 | 0.163 |
| q25-40 | pure2R | 37.1% | 37.1% | 35 | 1.02 | 0.016 |
| q25-40 | partialBE | 62.9% | 31.4% | 35 | 1.27 | 0.113 |
| q25-40 | trail | 34.3% | 31.4% | 35 | 1.26 | 0.121 |
| ce-10 | pure2R | 39.1% | 39.1% | 23 | 1.11 | 0.074 |
| ce-10 | partialBE | 60.9% | 34.8% | 23 | 1.25 | 0.109 |
| ce-10 | trail | 39.1% | 34.8% | 23 | 1.33 | 0.164 |
| ce-20 | pure2R | 32.1% | 32.1% | 28 | 0.79 | -0.154 |
| ce-20 | partialBE | 53.6% | 28.6% | 28 | 0.87 | -0.072 |
| ce-20 | trail | 32.1% | 28.6% | 28 | 0.92 | -0.045 |
| ce-40 | pure2R | 30.0% | 30.0% | 30 | 0.71 | -0.223 |
| ce-40 | partialBE | 50.0% | 26.7% | 30 | 0.75 | -0.146 |
| ce-40 | trail | 30.0% | 26.7% | 30 | 0.81 | -0.121 |

## What would have to be true for 80% at 2R

- Gross break-even target-hit rate at 2R is **33.3%**. At protocol-B base win/loss sizes (avg money win 1.66R, avg loss -1.11R, incl. time exits), empirical break-even money-win rate is **39.9%**. A true 80% target-hit rate with 2R wins / 1R losses implies PF ≈ 8 and expectancy ≈ +1.4R/trade before time-exit dilution — an extraordinary edge that no feature set here approaches.
- Pool arithmetic (protocol B): 15 target wins exist in the filled test pool; 80% at 30 trades needs 24 wins. The pool does NOT hold enough wins at this geometry — 80% at >=30 trades is arithmetically unreachable on this pool regardless of ranking; candidate-pool expansion (more years of gold, lower-timeframe families) is a prerequisite, not an optimisation.
- Ranking reality: pooled meta mean per-fold test AUC is 0.563 (protocol B; fvgOnly 0.562 on far fewer training events — read as noise at these counts); AUC in the 0.52-0.60 range supports precision lifts of a few points at high coverage, not the 47-point lift from the 32.6% base target-hit rate that 80% requires. Sustained AUC ≳ 0.75 at 80% coverage would be needed — far beyond every model family tested (GBDT, logistic, RF, ensembles).

## Verdict vs the 80%@2R target

**80% at 1:2: NOT hit** under the pre-stated success test (protocol B primary). No stack satisfied >= 30 trades with PF > 1; closest at >= 30 trades: **base (edge-20, v4 pool)** — 32.6% target-hit [21%–47%], 46 trades, PF 0.88, -0.083R/trade.
No >= 30-trade stack had positive expectancy on protocol B; least negative: **base (edge-20, v4 pool)** at -0.083R (target-hit 32.6%, PF 0.88, 46 trades). At 2R the MSS+disp family on this window does not clear its own costs unfiltered — selection must first restore PF > 1 before win-rate milestones are meaningful.
Partial-exit structures (own win def = net R > 0): under the final selection partialBE 55.6% money-win [27%–81%], 9 trades, PF 0.88, -0.061R; trail 22.2% money-win, PF 0.78, -0.116R. Best descriptive partial structure (unfiltered, >= 30 trades): **q25-10 + partialBE** — 63.2% money-win, 38 trades, PF 1.24, 0.100R (protocol A: q25-10 + partialBE 73.3% money-win, PF 2.13, +0.334R over 30 trades). Partial structures raise the money-win rate mechanically (banking +1R halves) — that is a different metric from the 2R target-hit rate and is not blended into the verdict; as a money structure (not a win-rate milestone) q25-10 + partialBE is the most promising configuration this run found, subject to the same small-sample caveats.

## Methodology notes

- Candidates: MSS+displacement FVGs from engine/fvg-v5.mjs buildFvgContext (dispK 1.5, size >= 0.1 ATR); decision at first edge touch (<= 40 candles); features causal at the touch candle (room features use pools/swings known at touch; 4h structures use only completed 4h candles). Entry variants fill next open after their depth touch; stop uses ATR at that variant's touch candle.
- Room-to-target: distance from the entry level to the nearest opposing liquidity pool / confirmed 1h swing / confirmed 4h swing / prior-day extreme, in R units of the zone-stop risk. Pool room excludes round-number ($10/$50 grid) pools — a $10 level is almost always within 2R and would make the filter vacuous; session/prior-day/equal pools are the meaningful draw-on-liquidity levels. 'No opposing level' codes as 8R (roomPoolNone flags it).
- Breaker block: opposite-side OB overlapped by the FVG that price closed through in the trade direction before formation. Mitigation: same-side OB overlapped, previously touched but not closed through. OB quality score: displacement multiple of the OB's BOS candle (scaled) + freshness/mitigation bonuses. Judas swing: Asian-pool sweep before a London-killzone formation.
- Meta: pooled training over gold FVG + gold ICT-A/C (per-fold tuned params, 2R TP-first labels) + crypto primaries relabelled at 2R (stop 1.5·ATR, target 3·ATR). GBDT hyperparameters and model kind (GBDT+logistic / RF / 3-way ensemble) selected by inner-OOF AUC; Platt vs isotonic by OOF Brier; tau-win maximises OOF target-hit rate s.t. >= 8 trades and PF > 1. GoldOnly/fvgOnly/pooledX3 variants reuse the pooled selection (disclosed) for AUC comparison.
- Greedy filter selection: forward selection on train-period FVG candidates only (validation), objective A = target-hit rate s.t. >= 12 trades; objective B = expectancy s.t. >= 12 trades; max 4 filters (PF > 1 is judged at the verdict, not used as a greedy gate). Tau fallbacks are coverage-based (OOF quantile at 60% coverage) rather than a fixed 0.5, since calibrated probabilities at a ~35% base rate sit mostly below 0.5. Entry variant chosen on validation by pure2R expectancy (>= 12 fills). Test folds scored once per fold with frozen choices; descriptive ablations/frontiers are labelled as such and were not used for selection.
- Trail exit: after +1R, stop trails the last confirmed fractal swing formed at/after entry (∓0.1·ATR, breakeven floor, ratchet-only, capped at the 2R target); pre-entry swings never set the trail (they can sit beyond the target and would fabricate fills).
- Portfolios: one position at a time (entryIdx <= previous exitIdx skips), 1% risk/trade, closed-trade equity. Shorts paper-simulated. Barrier fills assume intrabar achievability, adverse barrier first.

## Honest caveats

- GC=F futures proxy ≠ spot XAUUSD; ~23 months of gold is one macro regime. Candidate counts are small (tens); filtered subsets are smaller — CIs are wide, per-fold selections unstable, and any >=80% reading on <30 trades would be noise (none is claimed).
- The expiry-40 pool expansion and protocol-B earlier test start are pre-stated protocol choices, disclosed here; protocol A (v4 window/pool) is reported for comparability. Descriptive test ablations (single-filter, entry×exit grid, frontier) describe this sample; they were not used to select the headline stacks.
- Room-to-target uses pools known at the touch candle; pools can be swept intrabar before the 2R target in ways the barrier model does not capture. Backtest fills assume next-open execution with fixed slippage; real spreads around news exceed assumptions.
- 80% was treated as a target to test honestly, not a number to manufacture: geometries and win definitions fixed before evaluation, all tuning on validation only, oracle bounds reported so the arithmetic ceiling is visible.

Reproduce: `node benchmark-v6.mjs`. Machine-readable results: `model/benchmark-v6-results.json`.
