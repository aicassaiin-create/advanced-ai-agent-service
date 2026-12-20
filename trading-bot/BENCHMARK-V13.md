# Trading Pipeline v13 — Ranking-skill upgrade: hunt 86% money-win (honest walk-forward)

> Paper trading only. Education/research tooling, **not financial advice**.
> Past backtest performance does not predict future results. No real orders
> were placed; no exchange/broker account is connected; no API keys are used.
> No profit is promised or implied by any number below.

Generated: 2026-12-20 (model/benchmark-v13-results.json carries the run timestamp)

## Question

Siddarth picked "Launch v13 — hunt 86%". Baseline S1 (spot htfStack +
metaMoney partial 50%@1R → BE → 2R): **76.7% money-win, 30 trades, PF 2.95**.
H1 (40%@1R → BE → 3R): **76.5%, 34 trades, PF 3.43**. 86% = 26 wins of 30
(flip 3 of S1's 7 losers). v12 diagnosed the gap as ranking skill: meta p did
not separate losers (median 0.506 vs 0.510); ranking AUC ~0.575 vs ~0.71
needed for 80%, ~0.75+ for 86%. Can loser-pattern features + stronger small
models + wider/cross-asset training pools lift ranking enough for **80% or
86% money-win at ≥30 test trades with PF > 1, selection-clean**?

## Verdict

- **86% NOT hit. 80% NOT hit selection-clean** — on the per-fold
  validation-selected track or on any fixed predeclared family, under S1
  exits or H1 exits.
- **Closest selection-clean point at ≥30 trades: F-rf13 (random forest
  depth 4, pooled training, v13 features): 70.0% [52–83], 30 trades
  (21W/9L), PF 2.49, +0.456R (S1 exits); 70.0%, PF 2.87, +0.569R (H1
  exits).** Best win rate at any count: F-ens13-spot 78.9% (15W/4L, 19
  trades, PF 3.25) — below the 30-trade floor, and its test AUC (0.540)
  says the win rate is tau luck, not ranking skill.
- **Ranking improved only modestly.** Test AUC on the htfStack pool
  (money-win label, pooled folds): v8 baseline **0.625** → best v13
  **0.653** (F-ens13-expw, expectancy-weighted ensemble). Binormal AUC
  required at this pool's base rate (71.4%) and selection fraction
  (30 of 42 candidates): **0.724 for 80%, 0.850 for 86%**. Even a
  test-peeked tau (descriptive frontier, not selection-clean) maxes at
  **80.0%** (F-ens13-xasset / F-ens13-expw at 30–35 trades) — with the
  current scores and pool, 86% is unreachable even with hindsight tau.
- **The binding constraint is pool arithmetic, not model class.** The
  htfStack test pool holds only **42 candidates (30 money-wins, 12
  losses)** across six test years. 86% at 30 trades means keeping 26 of
  30 winners while rejecting 8 of 12 losers — near-oracle ranking.
  No portfolio I spec is written (80% gate not cleared).

## Baseline reproduction (verification gate)

- S1 regenerated under the exact v8 protocol: **30 trades, 23 money-wins
  (76.7%), PF 2.946, +0.4771R** — verified identical to BENCHMARK-V8/V12.
- H1 regenerated (v8 selection, edge entry, 40%@1R → BE → 3R):
  **34 trades, 26 money-wins (76.5%), PF 3.433, +0.5981R** — verified
  against BENCHMARK-V12.
- v8 baseline ranking on the same test pool: AUC **0.625** (htfStack
  subset, money-win label), 0.531 (all spot candidates). (v8's reported
  0.575 was a target-hit-label AUC on a different pool; the like-for-like
  money-win number is 0.625.)

## What changed in v13

### Features (35 new, all causal at the edge-touch candle)

Existing v8 features (42) plus loser-pattern features from the v12
analysis. Definitions in `engine/meta-v13.mjs` (`FEATURE_DOCS_V13`);
causality proven by truncation test in `test-v13.mjs`.

| Feature | Definition |
| --- | --- |
| touchLagRawN | candles MSS candle → edge touch, /20 (losers touched later: 7 vs 3) |
| volExpMss | ATR(touch)/ATR(MSS candle) (losers 1.52 vs 1.09) |
| htfSlopeBpsAlignedN / AbsN | 4h EMA50 slope bps signed to side / absolute (losers weaker) |
| wickRejection / closePosFav / touchBodyFav | touch-candle rejection wick, close position, body — side-favourable transforms |
| mssBodyRange / mssClosePosFav | MSS candle conviction (body/range, close position) |
| consecDispN / dispCount5N | consecutive / recent same-side displacement candles (exhaustion) |
| retraceAtrN / zoneCloseDepth | retracement from formation close; touch-close penetration into zone |
| volZTouchN / volZMssN / volTouchVsMssN | volume z-scores (trailing 100) at touch and MSS; volume ratio |
| dayRoomFavN / dayPosFav / priorDayPosFav | room to UTC-day extreme; position in current/prior day range |
| sweepDepthAtrN / sweepAgeN / sweepDistEntryN | pre-formation sweep penetration (ATR), age, distance to entry |
| rsiFav / emaSlope5N | RSI14 momentum-aligned; EMA21 5-candle slope (ATR units) |
| distRoundN | distance to nearest round level (50 gold-like / 1000 BTC-scale) in ATR |
| dowTueThu / hourSin / hourCos | calendar features at touch (UTC) |
| ceDepthXvolExp / slopeXtrend / ceDepthXwick | loser-pattern interaction terms |
| roomMinRN | min(roomPoolR, roomSwingR)/3 |
| riskVsZoneN | stop distance / zone width |
| priorFvgCountN / candRecencyN | same-side FVG crowding (24 candles); candles since previous candidate |

Univariate validation AUCs of the new features are weak (strongest:
roomMinRN 0.398 inverse, volTouchVsMssN 0.427, volZTouchN 0.430,
ceDepthXwick 0.567, sweepDistEntryN 0.565, wickRejection 0.560 — all
near 0.5). GBT split usage (pre-2026 refit) ranks htfSlopeBpsAbsN first,
then costRapprox, hourCos, dispRangeAtr, distRoundN, dayRoomFavN — the
loser-pattern features are used, but none carries strong solo signal.

### Models (small, deterministic, pure JS)

- **Logistic** (standardized, L2, class-weighted) — baseline parity.
- **GBT**: ≤50 trees, depth ≤3, lr + L2 (lambda 2–3); hyper chosen per
  fold by validation AUC from a 3-config grid.
- **Random forest**: depth 4, 200 trees.
- **Ensemble**: logistic + GBT averaged in validation-fitted empirical-CDF
  rank space, then Platt-calibrated on validation. (CDF mapping is
  per-candidate causal given the frozen validation CDF.)
- Labels: money-win under S1 partial exits (edge entry); one family uses
  expectancy weights w = clip(0.5+|r|, 0.5, 2.5). Class weights always on.
- No leakage: scalers, bin edges, CDFs and Platt are fitted on
  fit/validation slices only (test-v13 proves raw models are unchanged
  when validation labels are permuted).

### Training pools (test is always spot htfStack)

| Pool | Training candidates | Notes |
| --- | --- | --- |
| P3 pooled | spot 1h (293) + spot 15m (1,207) + GC (57) | v8 pooled recipe |
| P4 cross-asset | P3 + PAXG (215) + BTC (136) + ETH (165) | training only; BTC/ETH history starts Dec 2023, PAXG Aug 2020 |
| P2 spot-wide | spot 1h MSS+disp (293) | train wider, test htfStack (v5 lesson retested) |
| P1 htf-only | spot htfStack (61) | too small: insufficient fit data in 2021–2024 folds |

### Selection protocol (predeclared)

6 yearly purged folds (2021–2026), embargo by label end. Per fold: train
on the 70% fit slice, calibrate/select on the 30% validation slice.
Tau rule: maximise validation money-win subject to validation trades ≥8
and PF > 1.2 on validation htfStack rows; fallback PF > 1, then 60%
coverage quantile. v13 families use edge entry; S1-exit and H1-exit
evaluations share the same scores/tau. Nine predeclared families
(pool × model × features × weighting) are each scored once on test; a
"selected" track additionally picks the family per fold by spot
validation AUC. Milestones: 80% / 86% money-win at ≥30 trades, PF > 1.

## Results

### Family table (walk-forward test, selection-clean)

| Family | S1 exits: win [CI], trades, PF, expR | H1 exits: PF, expR | Test AUC htf / all | Mean val AUC |
| --- | --- | --- | --- | --- |
| v8 baseline (S1) | 76.7% [59–88], 30, PF 2.95, +0.477R | PF 3.43, +0.598R (34tr) | 0.625 / 0.531 | — |
| F-rf13 | **70.0% [52–83], 30, PF 2.49, +0.456R** | PF 2.87, +0.569R | 0.603 / 0.581 | 0.617 |
| F-ens13-expw | 72.4% [54–85], 29, PF 2.71, +0.474R | PF 3.03, +0.564R | **0.653** / 0.595 | 0.567 |
| F-logi13 | 72.4% [54–85], 29, PF 2.74, +0.482R | PF 2.85, +0.513R | 0.642 / 0.569 | 0.567 |
| F-ens13-xasset | 70.4% [52–84], 27, PF 2.44, +0.436R | PF 2.69, +0.510R | 0.639 / **0.619** | 0.528 |
| F-ens13-spot | 78.9% [57–91], 19, PF 3.25, +0.471R | PF 3.59, +0.541R | 0.540 / 0.503 | 0.580 |
| F-ens13 | 67.9% [49–82], 28, PF 2.19, +0.387R | PF 2.41, +0.459R | 0.599 / 0.591 | 0.469 |
| F-gbt13 | 71.4% [53–85], 28, PF 2.65, +0.475R | PF 3.17, +0.624R | 0.592 / 0.577 | 0.551 |
| F-ens8 (ablation) | 65.4% [46–81], 26, PF 1.71, +0.249R | PF 1.81, +0.284R | 0.649 / 0.495 | 0.516 |
| F-ens13-htf | 55.6% [27–81], 9, PF 1.83, +0.372R | PF 2.08, +0.486R | 0.357 / 0.496 | 0.487 |
| Selected track | 73.9% [54–87], 23, PF 3.01, +0.523R | PF 3.25, +0.584R | 0.568 / 0.587 | — |

H1 exits raise PF/expectancy at identical win rates in every family
(geometry effect from v12: losers never reach the partial trigger, so
win/loss identity is exit-invariant here).

### Reading the table

- **Feature upgrade:** F-ens13 vs F-ens8 — all-pool AUC 0.591 vs 0.495
  (features help general ranking) but htf-subset AUC 0.599 vs 0.649
  (n=42, noise-dominated). Test expectancy improved (PF 2.19 vs 1.71).
  The upgrade is real but small and does not concentrate in the
  htfStack subset where the milestone lives.
- **Cross-asset (P4)** gives the best all-pool AUC (0.619) and a solid
  htf AUC (0.639) — the wider-pool lesson from v5 holds directionally
  with better features, but the gain over P3 is within noise at n=42.
- **Expectancy weighting** gives the best htf AUC (0.653) and PF > 1 in
  every test year (2022: 1.05 on 5 trades … 2026: 7.41 on 6).
- **htf-only training fails** (AUC 0.357): 61 lifetime candidates cannot
  train a ranker; folds 2021–2024 had <30 fit rows.
- **Per-fold family switching hurts** (selected AUC 0.568 < best fixed
  0.653): validation AUCs on ~20–60 spot candidates are winner's-curse
  bait. Fixed families are the honest headline.
- **Tau selection is the weak link.** Validation htfStack slices hold
  ~8–14 trades; the predeclared rule fell back to the 60% quantile in
  2021/2023 for every family and chose tau = 0.05 (take-all) in
  2022/2026. The descriptive (test-peeked) frontier reaches 80.0% at
  30–35 trades for F-ens13-xasset/F-ens13-expw — ranking signal exists,
  but validation slices this small cannot locate the tau that finds it.
- **Calibration is poor on the htf subset:** Platt is fitted on pool
  validation (base rate ~0.5), so htf probabilities compress into
  0.40–0.56 against a 0.714 base rate; Brier 0.244–0.256 vs 0.204 for
  a constant base-rate forecast. Ranking (AUC) is the usable output;
  the probabilities should not be read literally.

### Selected-track tau frontier (clean offsets)

| Tau offset | Money-win | Trades | PF | Exp (R) |
| --- | ---: | ---: | ---: | ---: |
| -0.15 | 73.2% | 41 | 2.80 | +0.436 |
| -0.05 | 74.4% | 39 | 3.05 | +0.466 |
| 0.00 | 73.9% | 23 | 3.01 | +0.523 |
| +0.05 | 71.4% | 14 | 1.99 | +0.348 |

### Per-fold stability (S1 exits)

| Family | 2021 | 2022 | 2023 | 2024 | 2025 | 2026 |
| --- | --- | --- | --- | --- | --- | --- |
| F-rf13 | 67% (3) | 60% (5) | 100% (2) | 78% (9) | 40% (5) | 83% (6) |
| F-ens13-expw | 100% (1) | 60% (5) | 75% (4) | 78% (9) | 50% (4) | 83% (6) |
| Selected | 100% (2) | 60% (5) | 100% (1) | 78% (9) | 67% (3) | 67% (3) |

Per-fold counts of 1–9 trades: stability claims would be noise. The
selected track excluded 4 of S1's 7 losers (p below tau) but also
dropped winners, netting 23 trades at 73.9%.

### AUC needed vs achieved

htfStack test pool: 42 candidates, money-win base rate 71.4% (30W/12L).
Selecting 30 trades = 71.4% selection fraction. Binormal requirement:
**AUC 0.724 for 80%, 0.850 for 86%**. Achieved: 0.625 (v8) → 0.653
(best v13). The gap to 86% is ~0.20 AUC — roughly the distance from
"weak ranking" to "near-oracle". More model capacity on the same
features will not close it; the pool must change (more candidates per
test year so the selection fraction falls, or a primary with a higher
base rate), or the milestone must be measured over a longer forward
window.

## Honest caveats

- **htfStack semi-clean inheritance** (v8/v12): the stack itself was
  added post-hoc in v8. All v13 numbers inherit that; forward paper
  (portfolios D/F/H) remains the clean test of the stack.
- **Tiny test pool:** 42 htfStack candidates; AUC standard error at this
  size is ~±0.08, so family AUC differences of 0.03–0.05 are not
  significant. CIs on win rates span ~30 points.
- Cross-asset labels use the same 0.30 USD/oz spread convention inside
  the candidate builder; for BTC/ETH the spread is negligible relative
  to risk, so their money-win labels are slightly optimistic as
  training signal. They never enter the test pool.
- v13 families use edge entry throughout (H1-style); the S1 baseline
  uses its own fold entry (edge/q25). Comparisons of win rate therefore
  mix a small entry difference; AUC comparisons are entry-independent
  (same label definition).
- Costs: flat 0.30 USD/oz spread, Dukascopy CFD mids, SL-first
  intrabar, entry next open — same conventions as v8/v12.

## Next lever

1. **Accept the frontier as the product:** ~70–77% money-win at PF ~3
   (H1 geometry) is what this pool supports; paper portfolio H already
   forward-tests it. 86% at ≥30 trades is arithmetically out of reach
   on a 42-candidate pool without AUC ≈ 0.85.
2. **If 86% stays the target, change the pool, not the model:** relax
  htfStack (e.g. comboOnly) to multiply candidates so 30 trades is a
  selective top slice instead of 71% of the pool; or score the milestone
  over a longer forward window as paper data accumulates. A rank-based
  top-k selection (predeclared k per fold) would also remove the
  fragile prob-tau step that failed on 8–14-trade validation slices.
3. **Ranking data:** the v13 features help the general pool (AUC
   0.495 → 0.591). Forward paper trades from portfolios A–H will add
   genuinely out-of-sample labelled candidates over time — the cleanest
   way to grow ranking training data.

Reproduce: `node benchmark-v13.mjs`. Tests: `node test-v13.mjs`
(30 checks; full suite 891 checks green). Machine-readable:
model/benchmark-v13-results.json. Paper files untouched (hash-verified).
