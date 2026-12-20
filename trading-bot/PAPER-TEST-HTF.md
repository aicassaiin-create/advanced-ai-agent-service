# Paper-Trading Test — v8 htfStack portfolios D/E on GC=F (2026-12-20)

> ## ⚠️ READ THIS FIRST — what this test can and cannot prove
> - **htfStack is semi-clean:** its components (4h EMA50-slope + BOS alignment, ATR percentile ≥ 0.5) were predeclared from v6 evidence, but adding the stack as a headline config was post-hoc after v8 run 1 (BENCHMARK-V8 disclosure). Treat every htfStack number — here and in v8 — as a hypothesis for forward paper trading, not selection-clean proof.
> - **Frozen replay (a) is in-sample:** the frozen metaMoney models were trained on data that **includes both replay windows**, so those numbers are optimistic. They mirror the live paper model-v2 approach (one frozen model trained on all data available at start).
> - **Walk-forward variant (b)** retrains meta/entry/tau per v8 yearly fold on pre-fold data only and scores GC in the 12-month window — selection-clean for meta/entry/tau, but the htfStack semi-clean caveat and the FVG-family selection overlap (2025–2026 GC window informed the FVG study) remain.
> - The real forward test is the live paper run started **2026-12-20 09:57 IST**; portfolios D/E join it as forward evidence accumulates. This standalone test did **not** modify `engine/paper-forward.mjs`, `model/paper-state.json` or `paper-forward-log.csv`.
> - Paper only — no real orders, no profit promise, not financial advice. Past performance does not predict future results.

## Setup

- Instrument: **GC=F 1h** (live paper feed instrument), 10965 candles 2025-01-19T23:00:00.000Z → 2026-12-18T21:00:00.000Z.
- Candidates: v8 MSS+displacement FVG pool (cache: /tmp/v8-cache.json (v8 benchmark inputs); pools spot1h 293 / spot15m 1207 / GC 57). Fresh-build cross-check vs cache GC: 0 field mismatches across 57 candidates.
- Selection: htfStack filter + metaMoney@tau (money labels, pooled spot1h+spot15m+GC training, GBDT+logistic+RF ensemble, per-context Platt — v8 recipe). D uses the partialBE money label (mP), E the pure1R money label (m1R), matching v8's htfStack+metaMoney configs. Entry variant chosen on spot validation per context (v8 protocol); meta labels use edge-entry outcomes.
- Frozen context: entry **edge**, pooled train 1344 events (fit/val per meta below), taus mP 0.525 / m1R 0.05 (validation AUC mP 0.528 / m1R 0.510).
- Walk-forward contexts: fold-2025 entry **q25**, taus mP 0.425 / m1R 0.425; fold-2026 entry **q25**, taus mP 0.45 / m1R 0.425. GC candidates in Dec 2025 are scored by fold-2025, 2026 candidates by fold-2026; busy rule runs continuously across the fold boundary. (These entry/tau choices exactly reproduce BENCHMARK-V8's fold choices.)
- Tau-tuning fallbacks (v8 protocol, disclosed): frozen m1R tau 0.05 used the pf-gate-dropped fallback (no validation tau reached PF>1 at ≥20 trades — the 1R money meta barely filters in the frozen context); fold m1R taus likewise. mP taus were picked cleanly.
- Signal counts here (30 in 12m) are lower than the A/B/C replays' 39 because v8 candidates require an edge touch at build time; the paper-forward replays also count FVGs that expire without a touch as signals. Trade-level comparison should use took/closed counts.
- Entry variant follows the v8 validation protocol per context (frozen: edge; WF folds: q25). Live paper model v2 (parallel workstream, as of this test) fixes entry **edge** with taus mP 0.05 / m1R 0.05: its entry matches this test's frozen context, but its mP tau is far below the frozen replay's mP tau (0.525), so live HTF-PARTIAL will accept more signals than the frozen replay took — judge live D/E against the walk-forward variant's selection discipline, not the frozen trade list.
- Money rules: $10,000 paper each, 1% risk/trade, costR = 0.30/stopDist, independent busy rules (one open trade per portfolio), entries only inside the window, trades open at window end marked at last close with unrealized R.

## (a) Frozen replay — last 3 months

- Window: **2026-09-20T00:00:00.000Z → 2026-12-18T22:00:00.000Z**; **1466 hourly GC=F candles** in window (full series 10965, warm-up from Jan 2025).
- Frozen all-data model (in-sample).
- Signals (MSS+disp FVG edge touches in window): **5**.

| Portfolio | Signals | Took | Closed | Open | Wins | Win rate | Target-hit / Money-win | PF | Exp (R) | Sum R | Equity (realized) | Equity (marked) | Max DD |
|---|---:|---:|---:|---:|---:|---:|---|---:|---:|---:|---:|---:|---:|
| HTF-PARTIAL | 5 | 1 | 1 | 0 | 1 | 100.0% (money-win) | 100.0% / 100.0% | ∞ (no losses) | 1.480 | 1.48 | $10147.95 | $10147.95 | 0.00% |
| HTF-1R | 5 | 1 | 1 | 0 | 1 | 100.0% (target-hit) | 100.0% / 100.0% | ∞ (no losses) | 0.980 | 0.98 | $10097.95 | $10097.95 | 0.00% |

### HTF-PARTIAL (partial 50%@1R → BE → 2R runner; win = net R > 0)

- Skipped: no-fill/invalid-entry: 0, entry-outside-window: 0, htfStack-fail: 4, meta<tau: 0, busy: 0
- Wins 1/1 closed (100.0%, 95% CI 20.6%–100.0%); PF ∞ (no losses); expectancy 1.480R; avg win 1.480R / avg loss 0.000R; max DD 0.00% (marked 0.00%).
- Equity: $10,000 → **$10147.95** realized (1.48%).

| Entry (IST) | Dir | Entry | Stop | Risk $ | Exit (IST) | Exit reason | Net R | Meta p vs tau |
|---|---|---:|---:|---:|---|---|---:|---|
| 2026-11-09 13:30 IST | long | 4094.90 | 4080.29 | 14.61 | 2026-11-09 17:30 IST | target | 1.4795 | 0.535 ≥ 0.525 |

### HTF-1R (pure 1R; win = target hit)

- Skipped: no-fill/invalid-entry: 0, entry-outside-window: 0, htfStack-fail: 4, meta<tau: 0, busy: 0
- Wins 1/1 closed (100.0%, 95% CI 20.6%–100.0%); PF ∞ (no losses); expectancy 0.980R; avg win 0.980R / avg loss 0.000R; max DD 0.00% (marked 0.00%).
- Equity: $10,000 → **$10097.95** realized (0.98%).

| Entry (IST) | Dir | Entry | Stop | Risk $ | Exit (IST) | Exit reason | Net R | Meta p vs tau |
|---|---|---:|---:|---:|---|---|---:|---|
| 2026-11-09 13:30 IST | long | 4094.90 | 4080.29 | 14.61 | 2026-11-09 15:30 IST | target | 0.9795 | 0.534 ≥ 0.05 |


## (a) Frozen replay — last 12 months

- Window: **2025-12-20T00:00:00.000Z → 2026-12-18T22:00:00.000Z**; **5620 hourly GC=F candles** in window (full series 10965, warm-up from Jan 2025).
- Frozen all-data model (in-sample).
- Signals (MSS+disp FVG edge touches in window): **30**.

| Portfolio | Signals | Took | Closed | Open | Wins | Win rate | Target-hit / Money-win | PF | Exp (R) | Sum R | Equity (realized) | Equity (marked) | Max DD |
|---|---:|---:|---:|---:|---:|---:|---|---:|---:|---:|---:|---:|---:|
| HTF-PARTIAL | 30 | 7 | 7 | 0 | 6 | 85.7% (money-win) | 71.4% / 85.7% | 7.89 | 0.991 | 6.94 | $10711.59 | $10711.59 | 1.01% |
| HTF-1R | 30 | 7 | 7 | 0 | 6 | 85.7% (target-hit) | 85.7% / 85.7% | 5.90 | 0.705 | 4.94 | $10502.31 | $10502.31 | 1.01% |

### HTF-PARTIAL (partial 50%@1R → BE → 2R runner; win = net R > 0)

- Skipped: no-fill/invalid-entry: 2, entry-outside-window: 0, htfStack-fail: 21, meta<tau: 0, busy: 0
- Wins 6/7 closed (85.7%, 95% CI 48.7%–97.4%); PF 7.89; expectancy 0.991R; avg win 1.324R / avg loss -1.007R; max DD 1.01% (marked 1.01%).
- Equity: $10,000 → **$10711.59** realized (7.12%).

| Entry (IST) | Dir | Entry | Stop | Risk $ | Exit (IST) | Exit reason | Net R | Meta p vs tau |
|---|---|---:|---:|---:|---|---|---:|---|
| 2026-01-28 05:30 IST | long | 5169.30 | 5095.28 | 74.02 | 2026-01-28 13:30 IST | target | 1.4959 | 0.544 ≥ 0.525 |
| 2026-03-09 07:30 IST | short | 5076.40 | 5117.50 | 41.10 | 2026-03-09 10:30 IST | stop | -1.0073 | 0.535 ≥ 0.525 |
| 2026-05-27 18:30 IST | short | 4468.80 | 4520.14 | 51.34 | 2026-05-28 18:30 IST | be-stop | 0.4942 | 0.533 ≥ 0.525 |
| 2026-06-18 06:30 IST | short | 4329.50 | 4378.43 | 48.93 | 2026-06-19 00:30 IST | target | 1.4939 | 0.525 ≥ 0.525 |
| 2026-08-20 22:30 IST | long | 4566.70 | 4542.33 | 24.37 | 2026-08-21 11:30 IST | target | 1.4877 | 0.540 ≥ 0.525 |
| 2026-09-01 16:30 IST | short | 4427.20 | 4462.51 | 35.31 | 2026-09-02 06:30 IST | target | 1.4915 | 0.537 ≥ 0.525 |
| 2026-11-09 13:30 IST | long | 4094.90 | 4080.29 | 14.61 | 2026-11-09 17:30 IST | target | 1.4795 | 0.535 ≥ 0.525 |

### HTF-1R (pure 1R; win = target hit)

- Skipped: no-fill/invalid-entry: 2, entry-outside-window: 0, htfStack-fail: 21, meta<tau: 0, busy: 0
- Wins 6/7 closed (85.7%, 95% CI 48.7%–97.4%); PF 5.90; expectancy 0.705R; avg win 0.991R / avg loss -1.007R; max DD 1.01% (marked 1.01%).
- Equity: $10,000 → **$10502.31** realized (5.02%).

| Entry (IST) | Dir | Entry | Stop | Risk $ | Exit (IST) | Exit reason | Net R | Meta p vs tau |
|---|---|---:|---:|---:|---|---|---:|---|
| 2026-01-28 05:30 IST | long | 5169.30 | 5095.28 | 74.02 | 2026-01-28 09:30 IST | target | 0.9959 | 0.536 ≥ 0.05 |
| 2026-03-09 07:30 IST | short | 5076.40 | 5117.50 | 41.10 | 2026-03-09 10:30 IST | stop | -1.0073 | 0.535 ≥ 0.05 |
| 2026-05-27 18:30 IST | short | 4468.80 | 4520.14 | 51.34 | 2026-05-28 08:30 IST | target | 0.9942 | 0.534 ≥ 0.05 |
| 2026-06-18 06:30 IST | short | 4329.50 | 4378.43 | 48.93 | 2026-06-18 14:30 IST | target | 0.9939 | 0.533 ≥ 0.05 |
| 2026-08-20 22:30 IST | long | 4566.70 | 4542.33 | 24.37 | 2026-08-21 06:30 IST | target | 0.9877 | 0.535 ≥ 0.05 |
| 2026-09-01 16:30 IST | short | 4427.20 | 4462.51 | 35.31 | 2026-09-01 18:30 IST | target | 0.9915 | 0.535 ≥ 0.05 |
| 2026-11-09 13:30 IST | long | 4094.90 | 4080.29 | 14.61 | 2026-11-09 15:30 IST | target | 0.9795 | 0.534 ≥ 0.05 |


## (b) Walk-forward-clean — last 12 months

- Window: **2025-12-20T00:00:00.000Z → 2026-12-18T22:00:00.000Z**; **5620 hourly GC=F candles** in window (full series 10965, warm-up from Jan 2025).
- v8 yearly folds restricted to GC scoring (meta/entry/tau pre-fold only; htfStack semi-clean caveat remains).
- Signals (MSS+disp FVG edge touches in window): **30**.

| Portfolio | Signals | Took | Closed | Open | Wins | Win rate | Target-hit / Money-win | PF | Exp (R) | Sum R | Equity (realized) | Equity (marked) | Max DD |
|---|---:|---:|---:|---:|---:|---:|---|---:|---:|---:|---:|---:|---:|
| HTF-PARTIAL | 30 | 3 | 3 | 0 | 3 | 100.0% (money-win) | 66.7% / 100.0% | ∞ (no losses) | 1.156 | 3.47 | $10350.45 | $10350.45 | 0.00% |
| HTF-1R | 30 | 5 | 5 | 0 | 4 | 80.0% (target-hit) | 80.0% / 80.0% | 3.89 | 0.588 | 2.94 | $10295.98 | $10295.98 | 1.02% |

### HTF-PARTIAL (partial 50%@1R → BE → 2R runner; win = net R > 0)

- Skipped: no-fill/invalid-entry: 4, entry-outside-window: 0, htfStack-fail: 21, meta<tau: 2, busy: 0
- Wins 3/3 closed (100.0%, 95% CI 43.9%–100.0%); PF ∞ (no losses); expectancy 1.156R; avg win 1.156R / avg loss 0.000R; max DD 0.00% (marked 0.00%).
- Equity: $10,000 → **$10350.45** realized (3.50%).

| Entry (IST) | Dir | Entry | Stop | Risk $ | Exit (IST) | Exit reason | Net R | Meta p vs tau |
|---|---|---:|---:|---:|---|---|---:|---|
| 2026-05-27 18:30 IST | short | 4468.80 | 4520.14 | 51.34 | 2026-05-28 18:30 IST | be-stop | 0.4942 | 0.456 ≥ 0.45 |
| 2026-06-18 06:30 IST | short | 4329.50 | 4378.43 | 48.93 | 2026-06-19 00:30 IST | target | 1.4939 | 0.465 ≥ 0.45 |
| 2026-11-09 13:30 IST | long | 4094.90 | 4080.29 | 14.61 | 2026-11-09 17:30 IST | target | 1.4795 | 0.454 ≥ 0.45 |

### HTF-1R (pure 1R; win = target hit)

- Skipped: no-fill/invalid-entry: 4, entry-outside-window: 0, htfStack-fail: 21, meta<tau: 0, busy: 0
- Wins 4/5 closed (80.0%, 95% CI 37.5%–96.4%); PF 3.89; expectancy 0.588R; avg win 0.990R / avg loss -1.018R; max DD 1.02% (marked 1.02%).
- Equity: $10,000 → **$10295.98** realized (2.96%).

| Entry (IST) | Dir | Entry | Stop | Risk $ | Exit (IST) | Exit reason | Net R | Meta p vs tau |
|---|---|---:|---:|---:|---|---|---:|---|
| 2026-03-09 08:30 IST | short | 5101.30 | 5117.53 | 16.23 | 2026-03-09 10:30 IST | stop | -1.0185 | 0.446 ≥ 0.425 |
| 2026-05-27 18:30 IST | short | 4468.80 | 4520.14 | 51.34 | 2026-05-28 08:30 IST | target | 0.9942 | 0.462 ≥ 0.425 |
| 2026-06-18 06:30 IST | short | 4329.50 | 4378.43 | 48.93 | 2026-06-18 14:30 IST | target | 0.9939 | 0.470 ≥ 0.425 |
| 2026-09-01 17:30 IST | short | 4422.80 | 4462.47 | 39.67 | 2026-09-01 18:30 IST | target | 0.9924 | 0.442 ≥ 0.425 |
| 2026-11-09 13:30 IST | long | 4094.90 | 4080.29 | 14.61 | 2026-11-09 15:30 IST | target | 0.9795 | 0.455 ≥ 0.425 |


## Comparison vs v8 spot numbers and A/B/C

| Portfolio | This test: frozen 3m | This test: frozen 12m | This test: walk-forward 12m | v8 spot test 2021–2026 (reference) |
|---|---|---|---|---|
| HTF-PARTIAL | 100.0% / 1tr / PF ∞ (no losses) | 85.7% / 7tr / PF 7.89 | 100.0% / 3tr / PF ∞ (no losses) | 76.7% / 30tr / PF 2.95 |
| HTF-1R | 100.0% / 1tr / PF ∞ (no losses) | 85.7% / 7tr / PF 5.90 | 80.0% / 5tr / PF 3.89 | 67.7% / 31tr / PF 2.43 |

- **v8 GC transfer reference** (spot-trained, GC ≥2025-07-01, 37 filled): htfStack pure1R 80.0% / 10tr / PF 3.93; htfStack partial 80.0% money-win / 10tr / PF 4.97 (meta filter removed no trades there; money-meta AUC on GC 0.42–0.55, no ranking transfer). Small-n, directionally consistent with spot — not independent confirmation.
- **A/B/C last-12-months replay** (in-sample, LAST-YEAR-REPLAY.md): CHAMPION-1R 77.3% / 22tr / PF 3.32 / +11.68R; PARTIAL-12 75.0% / 24tr / PF 3.08 / +12.62R; PURE-2R 45.5% / 22tr / PF 1.69 / +8.08R. Their honest walk-forward OOS numbers are 68.8%/PF 1.75, 63.2%/PF 1.24, 40.9%/PF 1.17 — trust OOS over replay there, and apply the same discount to the frozen D/E replay above.
- Descriptive frozen-meta AUC on GC window candidates (in-sample, for scale only): 3m mP 0.333 / m1R 0.333; 12m mP 0.538 / m1R 0.485.
- **Trade-frequency reality:** htfStack on GC is selective to a fault — 7 trades in 12 months (frozen) and 3–5 (walk-forward). Win rates here rest on 1–7 trades (CIs span 40+ points) and cannot satisfy the ≥30-trade milestone rule on GC alone; the spot arena's 30–35 trades over 6 years is the scale at which the 76.7%/67.7% figures were measured. Forward paper D/E evidence will accumulate slowly (~0.5 trades/month at this rate).

## Method & reproducibility

- Script: `engine/paper-test-htf.mjs` (deterministic; fixed seeds; no wall-clock values in outputs). Candidates/outcomes/stats via `engine/events-v8.mjs`; meta ensemble via `engine/model-v2.mjs` + `engine/meta-v6.mjs` with v8 hyperparameters; tau/entry tuning replicated from `benchmark-v8.mjs` (executable-only script).
- Accounting: signals = GC candidates with edge-touch decision time in window; skips classified no-fill/invalid-entry → entry-outside-window → htfStack-fail → meta<tau → busy; equity = 10000·Π(1+0.01·rNet) over closed trades in entry order (= exit order under the busy rule); marked equity adds the open trade's unrealized R at 1% risk.
- Machine-readable results: `model/paper-test-htf.json` (full trade lists, contexts, references).
