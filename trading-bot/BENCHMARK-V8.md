# Trading Pipeline v8 — SPOT-ARENA: MSS/displacement FVG scored directly on spot XAUUSD (honest walk-forward)

> Paper trading only. Education/research tooling, **not financial advice**.
> Past backtest performance does not predict future results. No real orders
> were placed; no exchange/broker account is connected; no API keys are used.
> No profit is promised or implied by any number below.

Generated: 2026-12-20 (model/benchmark-v8-results.json carries the run timestamp)

## Benchmark definition

- **Question:** v5 showed more training data does not lift GC ranking (AUC@2R 0.43–0.45 on 37 GC test candidates, where 80%@2R is arithmetically infeasible: 15 winners / 46 candidates). v8 scores **spot XAUUSD directly** (Dukascopy 1h, 47,131 candles, 2019-01-01 → 2026-12-18) as the primary traded arena. The spot test pool (2021→2026) holds **191 filled candidates with 70 winners at 2R** — 80% at ≥30 trades is arithmetically possible here (oracle 100%), so the milestone can honestly be won or lost on ranking quality.
- **Costs:** spot CFD-style spread, **0.30 USD/oz round trip** primary (netR = grossR − spread/stopDist; sensitivity 0.20 / 0.50). Entry at entry-candle open; barriers on raw prices, SL-first within a candle.
- **Geometry (frozen from FVG study / v4–v6):** MSS+displacement FVG (dispK 1.5, size ≥ 0.1 ATR), decision at first edge touch, entries edge / q25 (25% penetration) filling next open, stop beyond far zone edge + 0.1·ATR, min-risk 0.3·ATR, targets 1R / 1.5R / 2R, partial-exit (50% @1R → breakeven → 2R runner), time stop 24 bars (1h: 24h; 15m: 6h). Entry expiry 20 bars (1h) / 80 bars (15m).
- **Win definitions:** pure kR win = target hit before stop (money win = net R > 0 reported alongside); partialBE win = net R > 0 (separate track, never blended into pure verdicts).
- **Milestones:** 80% / 90% win with **≥30 test trades AND PF > 1**, judged per exit track (@2R, @1R, partial money-win).
- **Protocol:** 6 expanding yearly folds (test 2021, 2022, 2023, 2024, 2025, 2026→2026-12-20), purge by label end (train labelEnd ≤ testStart), train split 70/30 fit/validation by time. **All choices on validation only:** entry variant, meta tau (win and expectancy objectives), session-conditioned taus, greedy filter stack (forward selection, ≥25 validation trades), Platt recalibration per fold. Test folds scored once per fold with frozen choices. One position at a time (time-based busy rule), 1% risk/trade.
- **Meta:** ensemble (GBDT v4-baseline hyperparams + logistic + RF-200, averaged, Platt on validation). Two label families reported side by side: **target-hit labels** and **cost-aware money labels** (P(net R > 0 after spread), from v7). Two training pools: pooled (spot 1h + spot 15m + GC events) primary; spot-1h-only secondary. Meta labels use edge-entry outcomes; portfolios execute at the validation-chosen entry.
- **v7 findings folded in:** money-label meta (primary variant), session features + session-conditioned tau variant, min-stop filter (stopDist ≥ 3× spread = 0.90 USD), per-fold Platt recalibration with calibration-stability reporting.

## Pools

| Series | Candles | MSS+disp FVGs | Candidates | Edge-filled | Test candidates (2021→2026) | Test winners @2R |
| --- | --- | --- | --- | --- | --- | --- |
| Spot XAUUSD 1h (primary) | 47,131 | 388 | 293 | 254 | 191 | 70 (36.6%) |
| Spot XAUUSD 15m (secondary) | 188,432 | 1,346 | 1,207 | 1,042 | ~903 | base 27.1% |
| GC=F 1h (transfer) | 10,965 | 67 | 57 | 48 | 43 (≥2025-07) | 15/37 filled (40.5%) |

Fold train sizes (spot / pooled): 63/329, 99/524, 134/681, 163/840, 197/1,009, 223/1,178. Test 1h candidates per fold: 43 / 39 / 33 / 40 / 35 / 32.

**Oracle bounds (spot 1h test, edge entry):** pure2R 70 winners/191 → max win rate 100% @30, 100% @50, 70% @100. pure1R 96/191 → 100% @50, 96% @100. partial 100/191 → 100% @100. Arithmetic is not the barrier in the spot arena; ranking is.

## Milestone verdicts

- **80% @2R: NOT hit.** Closest eligible (≥30 trades, PF > 1): **htfStack** (4h EMA50-slope + BOS aligned AND ATR percentile ≥ 0.5) — **48.6% target-hit [33–64], 35 trades, PF 2.21, +0.526R, DD 4.1%** — 31.4 points short. Closest at ≥50 trades: metaTarget@tauWin 40.1% / 142tr / PF 1.36.
- **90% @2R: NOT hit** (same closest config).
- **80% @1R: NOT hit.** Closest eligible: **htfStack+metaMoney — 67.7% [50–81], 31 trades, PF 2.43, +0.385R** — 12.3 points short.
- **90% @1R: NOT hit.**
- **Partial-exit track (money-win): 80% NOT hit.** Closest eligible: **htfStack+metaMoney — 76.7% money-win, 30 trades, PF 2.95, +0.477R, DD 1.6%** — 3.3 points short, at exactly 30 trades (small-n; see caveats).
- **Best product (max expectancy, PF ≥ 1.3, ≥50 trades): pure2R filtersOnly** (greedy validation stacks) — **+0.212R, PF 1.38, 136 trades, 38.2% target-hit, DD 9.8%**. Highest-expectancy config overall is the small-n htfStack family (above).

## Headline configs (spot 1h test 2021→2026, spread 0.30)

### Pure 2R (target-hit win)

| Config | Target-hit (95% CI) | Money-win | Trades | PF | Exp (R) | Max DD | Trades/mo |
| --- | --- | --- | --- | --- | --- | --- | --- |
| unfiltered edge | 37.2% [31–44] | 42.0% | 188 | 1.28 | +0.164 | 17.3% | 2.6 |
| unfiltered q25 | 38.6% [31–46] | 43.4% | 166 | 1.34 | +0.199 | 16.4% | 2.3 |
| metaMoney @tauWin (pooled) | 36.5% [29–44] | 41.0% | 156 | 1.23 | +0.136 | 18.0% | 2.2 |
| metaTarget @tauWin (pooled) | 40.1% [32–48] | 43.0% | 142 | 1.36 | +0.211 | 17.2% | 2.0 |
| metaMoney session-tau | 36.5% | 41.0% | 156 | 1.23 | +0.136 | 18.0% | 2.2 |
| filtersOnly (greedy) | 38.2% [30–47] | 44.1% | 136 | 1.38 | +0.212 | 9.8% | 1.9 |
| filters+metaMoney | 36.8% | 42.1% | 114 | 1.28 | +0.164 | 11.5% | 1.6 |
| minStop3x only | 38.0% | 43.0% | 179 | 1.32 | +0.185 | 16.4% | 2.5 |
| **htfStack** | **48.6% [33–64]** | 57.1% | 35 | **2.21** | **+0.526** | 4.1% | 0.5 |
| htfStack+metaTarget | 56.5% [37–74] | 60.9% | 23 (<30) | 2.81 | +0.702 | 4.3% | 0.3 |

### Pure 1R (target-hit win)

| Config | Target-hit (95% CI) | Trades | PF | Exp (R) | Max DD |
| --- | --- | --- | --- | --- | --- |
| unfiltered edge | 50.0% [43–57] | 188 | 0.98 | −0.012 | 23.6% |
| metaMoney @tauWin | 52.3% | 130 | 1.07 | +0.033 | 18.0% |
| filtersOnly | 55.5% [47–64] | 128 | 1.24 | +0.102 | 9.8% |
| filters+metaMoney | 57.0% | 93 | 1.30 | +0.126 | 9.3% |
| htfStack | 63.9% [48–78] | 36 | 1.92 | +0.296 | 3.3% |
| **htfStack+metaMoney** | **67.7% [50–81]** | 31 | **2.43** | **+0.385** | 2.1% |

### Partial-exit (money-win = net R > 0)

| Config | Money-win | Trades | PF | Exp (R) | Max DD |
| --- | --- | --- | --- | --- | --- |
| unfiltered edge | 52.1% | 188 | 1.11 | +0.052 | 22.2% |
| filtersOnly | 57.8% | 128 | 1.33 | +0.140 | 9.1% |
| metaMoney session-tau | 54.9% | 133 | 1.16 | +0.076 | 18.3% |
| htfStack | 71.4% | 35 | 2.26 | +0.377 | 3.2% |
| **htfStack+metaMoney** | **76.7%** | 30 | **2.95** | **+0.477** | 1.6% |

### 15m secondary arena (edge entry)

| Config | Target-hit @2R | Money-win | Trades | PF | Exp (R) |
| --- | --- | --- | --- | --- | --- |
| 15m unfiltered | 28.7% | 38.0% | 764 | 0.93 | −0.048 |
| 15m minStop3x | 28.9% | 38.5% | 741 | 0.96 | −0.026 |
| 15m metaMoney @tauWin | 27.5% | 37.1% | 676 | 0.89 | −0.071 |
| 15m htfStack | 22.9% | 40.5% | 153 | 0.91 | −0.053 |

The 15m FVG family at a 6h time stop does not clear spread costs in any configuration (all PF < 1). The 1h reaction edge does not transfer down to 15m at this geometry — consistent with v7's scalping result that the edge mostly evaporates at lower timeframes (v7's surviving 15m form used different scalp geometry).

## Meta ranking (AUC, spot 1h test folds)

| Label / pool | Weighted mean AUC | Per-fold AUCs (2021→2026) |
| --- | --- | --- |
| pooled target-2R | **0.575** | 0.71 / 0.60 / 0.69 / 0.48 / 0.59 / 0.57 |
| pooled money-2R | 0.462 | 0.49 / 0.47 / 0.52 / 0.38 / 0.46 / 0.52 |
| spot-only target-2R | 0.440 | 0.52 / 0.51 / 0.30 / 0.32 / 0.59 / 0.45 |
| spot-only money-2R | 0.555 | 0.56 / 0.55 / 0.38 / 0.76 / 0.50 / 0.56 |
| pooled target-1R | 0.476 | — |
| pooled money-partial | 0.457 | — |

**Money-label inversion vs v7 (honest negative result):** on 5m/15m scalping, money labels fixed cost-blind selection because spread/risk was large (~0.19–0.29R). On spot 1h the median stop distance is $7.25, so spread/risk ≈ **0.041R** — money labels then differ from target labels mostly by time-exit noise, and pooled money-AUC (0.462) trails target-AUC (0.575). Money-label meta@tauWin adds nothing at 2R (36.5% vs 38.0% unfiltered-chosen); target-label meta is the better 2R ranker here. Pooling (15m+GC training events) lifts target-2R AUC from 0.440 (spot-only) to 0.575 — pooling is again the lever, as in v4.1, but absolute ranking skill remains modest.

**Session-conditioned tau:** no measurable effect at 1h (identical trades to global tau in most folds; validation session buckets are too small to tune separate taus — most fell back to the global tau). Session remains a meta feature; the v7 session effect was a scalping-TF phenomenon.

**Min-stop filter (≥3× spread = $0.90):** vacuous at 1h (0.0% of spot 1h candidates have stops < $0.90; p10 stop = $2.54) and near-vacuous at 15m (5.6% excluded; PF 0.93 → 0.96). The v7 min-stop lever binds only at 5m scalping scales.

**Calibration stability (per-fold Platt on validation):** no v7-style probability collapse. Mean calibrated probability stays 0.24–0.31 (target-2R) across folds, but test base rates drift (0.24–0.49), so Brier worsens in high-base-rate folds (2021: 0.249, 2022: 0.272, 2026: 0.274 vs 2023: 0.176). Recalibration anchors probabilities to the validation regime; base-rate drift between validation and test years is the residual calibration error.

## Precision frontier (descriptive, test-ranked; edge entry)

| Ranker | ≥30 trades | ≥50 trades | ≥100 trades |
| --- | --- | --- | --- |
| target-meta @2R | 47.4% / 38tr / PF 1.60 / +0.341R | 40.4% / 57tr / PF 1.24 | 39.8% / 133tr / PF 1.28 |
| money-meta @2R | 37.2% / 188tr / PF 1.28 | same | same |
| money-meta partial | 53.3% / 30tr / PF 0.98 | 52.2% / 184tr / PF 1.10 | same |

## Levers (descriptive single-filter ablation on test, edge entry, pure2R; base 37.2% / 188tr / PF 1.28 / +0.164R)

| Filter | Target-hit | Δ vs base | Trades | PF | Exp (R) |
| --- | --- | --- | --- | --- | --- |
| ceDepth (touch reached CE) | 49.2% | +11.9 | 61 | 1.79 | +0.416 |
| htfCombo (4h EMA50 slope + BOS) | 45.7% | +8.5 | 70 | 1.79 | +0.400 |
| htfEma (4h EMA50 slope) | 44.1% | +6.9 | 93 | 1.63 | +0.339 |
| volExp ≥ 1.1 | 42.6% | +5.4 | 68 | 1.64 | +0.337 |
| dailyAlign (daily EMA50 slope) | 42.4% | +5.1 | 85 | 1.53 | +0.294 |
| trendStr > 0 | 40.8% | +3.5 | 103 | 1.56 | +0.293 |
| ob overlap | 40.7% | +3.5 | 113 | 1.48 | +0.264 |
| atrHi (ATR pct ≥ 0.5) | 38.7% | +1.4 | 119 | 1.47 | +0.254 |
| newsFree | 39.3% | +2.1 | 173 | 1.38 | +0.215 |
| roomPool2 | 35.7% | −1.5 | 42 | 1.15 | +0.094 |
| sessLN | 32.7% | −4.6 | 49 | 1.03 | +0.022 |
| minStop3x | 37.2% | 0.0 | 188 | 1.28 | +0.164 |

HTF-bias confluence (4h EMA50 slope, BOS, daily slope) is again the strongest lever family, replicating v6 on 5× the data. Room-to-target again fails to help (pool-room ≥2R hurts). News exclusion (CPI/NFP/FOMC ±30m) adds +2.1 pts — small, and CPI dates are rule-approximate (see caveats).

**Greedy validation stacks** (fully selection-clean) never selected the HTF filters: with ~30–70 validation candidates per fold and a ≥25-trade validation floor, HTF filters (keeping ~35% of candidates) fell below the floor and were rejected; greedy settled on sweepSess / newsFree / sessNoAsia / ob / atrHi combinations. The greedy stacks still halved drawdown (17.3% → 9.8%) and lifted PF to 1.38 at 136 trades. This validation-power limitation is disclosed, not hidden: the htfStack configs below exist because of it.

**htfStack disclosure (read before quoting):** the stack (htfCombo AND atrHi) was fixed from v6's GC evidence and named in the v8 brief as levers to test — but the decision to add it as a headline config was made after v8 run 1's descriptive ablation confirmed the HTF lift on spot test data. It is therefore **semi-clean**: components predeclared, config addition post-hoc. Its numbers (48.6%@2R / 67.7%@1R / 76.7% partial) need forward-paper confirmation before they can be treated as selection-clean evidence. Per-fold stability is mixed: 2021 PF 3.35, 2022 PF 0.45, 2023 PF 5.36, 2024 PF 1.86, 2025 PF 0.03 (3 trades), 2026 PF 7.90 — strong in 4 of 6 years, weak in 2022/2025, on 3–11 trades/year.

## GC transfer check (spot-trained config → GC=F, window ≥2025-07-01, 37 filled trades)

| Exit | GC unfiltered | GC htfStack | GC htfStack+spotMeta |
| --- | --- | --- | --- |
| pure2R | 40.5% / PF 1.43 / +0.244R | 60.0% / 10tr / PF 4.61 / +0.949R | same 10tr |
| pure1R | 62.2% / PF 1.60 / +0.228R | 80.0% / 10tr / PF 3.93 / +0.589R | 6tr / PF 4.90 |
| partial | 62.2% mon / PF 1.85 / +0.326R | 80.0% mon / 10tr / PF 4.97 | 6tr / PF 5.49 |

The spot HTF stack transfers directionally to GC (same underlying), but on 10 trades — consistent with the spot result, not independent confirmation. Spot-trained money-meta AUC on GC candidates: 0.42–0.55 (no ranking transfer).

## Spread sensitivity (selection frozen at 0.30; R recomputed)

| Config | PF @0.20 | PF @0.30 | PF @0.50 | Exp @0.50 |
| --- | --- | --- | --- | --- |
| pure2R unfiltered-chosen | 1.36 | 1.32 | 1.25 | +0.149R |
| pure2R filters+metaMoney | 1.32 | 1.28 | 1.21 | +0.127R |
| pure1R filters+metaMoney | 1.35 | 1.30 | 1.21 | +0.091R |
| partial filters+metaMoney | 1.30 | 1.25 | 1.16 | +0.072R |
| pure2R 15m metaMoney | 1.00 | 0.89 | 0.86 | −0.099R |

1h configs are spread-robust (0.30→0.50 costs ~0.04R/trade); 15m configs are not viable at any tested spread.

## What would have to be true for 80%

- Binormal AUC needed for 80% precision on the spot test pool: **@2R: 0.811 (30 trades), 0.866 (50), unreachable (100)**; @1R: 0.727 / 0.769 / 0.895; partial: 0.714 / 0.754 / 0.873. Observed best AUC: 0.575 (pooled target-2R). The gap to 80%@2R is ~0.24 AUC — no feature set in v1–v8 approaches it.
- Empirical break-even money-win rates at observed sizes: 36.2% (@2R sizes), 52.7% (@1R), 49.6% (partial). A true 80% win rate implies PF ≈ 7.1 (@2R sizes), 3.6 (@1R), 4.1 (partial).
- The spot arena removed the arithmetic barrier (70 winners vs GC's 15) and the frontier moved: best ≥30-trade PF>1 win rates are now 48.6% @2R, 67.7% @1R, 76.7% partial — vs GC-arena bests of 41.4% @2R (29tr) and 68.8% @1R (v4.1, 32tr). Expectancy and PF at scale improved materially (filtersOnly: 136 trades, PF 1.38, DD 9.8%).

## Methodology notes

- Candidates: `engine/events-v8.mjs` (buildFvgContext dispK 1.5; 42-feature causal vector at edge touch: displacement, size bands, OB/BPR, 4h EMA50-slope + BOS bias, daily EMA50 slope, chain discount, sweep context, CE depth, ATR percentile (trailing 500), vol expansion, trend strength, room-to-target (v6 computeRoomFeatures), sessions, news exposure, pool kinds, TF/asset flags). Daily aggregation groups by UTC calendar day (≥50% of expected candles) because spot gold's daily break defeats strict 24-candle aggregation; HTF aggregation passes the correct baseMs for 15m (both bugs caught by tests and fixed before final scoring).
- Meta labels use edge-entry outcomes; entry variant chosen per fold on validation (edge in 2021–2023 folds, q25 in 2024–2026). Tau objectives: win (max win rate s.t. ≥20 validation trades and PF>1, fallbacks disclosed in JSON) and expectancy. Session taus tuned per bucket (asia/london/ny/other) with global fallback.
- News calendar: NFP rule-based (first Friday), CPI rule-approximate (Wed closest to 12th, ±1d tolerance), FOMC exact only 2025–2026 (federalreserve.gov schedule); 2019–2024 FOMC dates are absent, so early-fold news exclusion covers NFP/CPI only — disclosed.
- 15m semantics: features on 15m candles; HTF = 4h; time stop 24 bars (6h) per v8 brief (v5 used 96 bars/24h for training-only 15m events — different purpose).
- CIs are Wilson 95%. Trades/month uses the 71.6-month test span. Return/DD at 1% risk/trade, closed-trade equity.

## Honest caveats

- **htfStack is semi-clean** (see disclosure above): treat its headline numbers as hypotheses for forward paper trading, not as clean backtest evidence. The fully selection-clean frontier is filtersOnly / metaTarget@tauWin.
- The MSS+disp FVG family itself was selected by the FVG study on overlapping gold data (2025–2026 GC window); spot 2019–2024 folds are outside that selection window, 2025–2026 folds overlap it — levels in late folds may be mildly optimistic.
- Dukascopy spot is a CFD feed (bid/ask mid), not a tradable exchange price; real spot/CFD spreads widen around news and rollovers beyond the flat 0.30 assumption. GC=F transfer uses the same spread model for comparability, not futures commission.
- Small-n configs (htfStack family: 23–36 trades) have CIs spanning ~30 points; per-fold counts are 2–11 trades. The partial 76.7% is 23/30 — two trades flip it below 70%.
- Descriptive ablations/frontiers describe this sample and were not used for the selection-clean stacks (except the disclosed htfStack addition).
- 80% was treated as a target to test honestly, not a number to manufacture: geometries, win definitions and the ≥30-trades + PF>1 rule were fixed before evaluation.

Reproduce: `node benchmark-v8.mjs` (candidate cache in `/tmp/v8-cache.json`). Tests: `node test-v8.mjs` (22/22; all prior suites pass). Machine-readable results: `model/benchmark-v8-results.json`. Data files >4MB are not in the repo; reproduce with `node data/fetch-v5.mjs`.
