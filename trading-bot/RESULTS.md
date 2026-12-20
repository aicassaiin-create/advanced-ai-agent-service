# Trading Bot Lab — Results

> Paper trading only. Education/research tooling, not financial advice.
> Past backtest performance does not predict future results.

Paper-to-live gates (what must be true before any real funds):
[LIVE-READINESS.md](LIVE-READINESS.md).

## v13 — Ranking-skill upgrade: hunt 86% (2026-12-20)

**86% NOT hit; 80% NOT hit selection-clean.** Loser-pattern features
(35 new: CE depth/vol-expansion/touch-lag/HTF-slope, wick rejection,
volume z, sweep depth, day-range position, interactions), small
deterministic models (logistic, GBT ≤50 trees depth ≤3, RF depth 4,
CDF-rank ensemble), wider + cross-asset training pools. Ranking AUC
(htfStack money-win): v8 **0.625** → best v13 **0.653**
(F-ens13-expw); binormal requirement at this pool (42 test candidates,
71.4% base rate, 30-trade selection = 71% of pool): **0.724 for 80%,
0.850 for 86%**. Closest selection-clean at ≥30 trades: F-rf13
**70.0%, 30 trades, PF 2.49 (S1) / 2.87 (H1)**. Even test-peeked tau
maxes at 80.0% — the pool is too small for 86% without near-oracle
ranking. Features help the general pool (AUC 0.495 → 0.591 ens8→ens13)
but not significantly the 42-candidate htf subset. S1/H1 baselines
reproduced verified. No portfolio I spec. Full report:
[BENCHMARK-V13.md](BENCHMARK-V13.md).

## v11 — Non-ICT edge hunt: nine 1h/4h families stacked with R6 (2026-12-20)

**Frequency is solved; edge at frequency is not.** Nine non-ICT
families (RSI/BB/VWAP mean-reversion, Donchian/Asian range,
EMA/ADX/weekly momentum, vol-compression; 1h + 4h rows) supply
**4,124 candidates/year** raw — the ICT ceiling (54.6/yr) is gone —
and are genuinely independent of R6 (dedupe overlap 0–3%, daily
correlations −0.09…+0.04). But no family holds PF > 1.1 on test at
scale: BB-1h/VWAP/Donchian/VOL-1h never cleared the validation
PF ≥ 1.1 gate; EMA/ADX families are breakeven (PF ≈ 1.00 over
295–374 trades); RSI fades lose (PF 0.84–0.97). Combined
validation-selected stack (R6 + eligible families, robust ladder):
**1,357 trades, 227.5/yr, 40.7% win, PF 0.90, DD 72.8%** —
validation PFs of 1.26–1.40 collapsed to 0.79–0.87 in 2021–2024
(winner's curse on 30–120-trade validation samples + regime shift).
**100+/yr: reached in frequency only. 150–200/yr at PF > 1.2: NOT
reached** — the fastest test stack holding PF ≥ 1.2 is R6+VOL1 at
56.2/yr (PF 1.23); max PF at ≥100/yr is R6+WK1 PF 1.18 (109.8/yr);
even the test-mined greedy frontier holds PF ≥ 1.2 only to 79/yr.
Best single additions: R6+VOL4 (47.8/yr, PF 1.29), R6+VOL1
(56.2/yr, PF 1.23). GC transfer of the spot-selected stack:
159 trades, 108.1/yr, PF 1.23 (directional, short window). Paper
portfolio G gate (PF > 1.2 at ≥100/yr) **NOT cleared** — no G spec.
R6 replication exact (142 trades, PF 1.40). Full report:
BENCHMARK-V11.md.

## v12 — Push S1 76.7% to 80%+ (2026-12-20)

**80% NOT hit selection-clean.** S1 baseline reproduced bit-identical
(30 trades, 23W/7L, PF 2.95, +0.477R; trade table in
[BENCHMARK-V12.md](BENCHMARK-V12.md) + model/s1-trades.json). All 7
losers are full stops that never reached +0.8R, so exit tweaks flip
**0** trades — the gap is selection, and 8–14-trade validation
slices cannot select loser filters reliably (per-fold validation
never chose one). Validation-selected track: **71.1% / 38tr /
PF 2.87 / +0.532R**. **Best improved config H1** (S1 selection,
edge entry, 40% @1R → BE → 3R runner): **76.5% [59–88], 34tr,
PF 3.43, +0.598R, DD 2.0%** — PF +16%, expectancy +25% vs S1,
PF > 1 in all six test years (semi-clean geometry; forward paper
portfolio H spec written). H2 (10-candle expiry): 78.6%/28tr
(below the 30-trade floor). Tau frontier crosses 80% only at
5–7 trades. Tests: test-v12 33/33; all prior suites green.

## v10 — Frequency-stacked 1h portfolio vs 150–200 trades/year (2026-12-20)

**150–200 trades/year: INFEASIBLE at 1h.** The all-streams frequency
ceiling (8 streams, filters off) is **54.6/yr** — candidate supply,
not concurrency, is the constraint (spot MSS+disp ~32 candidates/yr;
dedupe removes 52–121 signals/yr). Best selection-clean stack
(per-fold validation-selected subsets): **142 trades, 23.8/yr,
48.6% win [41–57], PF 1.23, +0.120R, DD 14.9%**. Best fixed stack
{S1,S5}: **PF 1.40, +0.207R, DD 11.1%** (semi-clean subset). S1/S3
carry profit; S5 supplies frequency at ~breakeven; S7 OB-retest
fails on spot (PF 0.61/160tr — excluded by the validation stream
gate in every fold); S6 A-chain: 48.1%/PF 1.25/54tr (GC 76.9%/13tr
was small-sample optimism). ">50% win at PF>1.2" exists only at
~5/yr (S1 standalone 76.7%/PF 2.95); at ~24/yr win caps at 48.6%.
80% in-band NOT hit (band unreachable). GC transfer of {S1,S5}:
18tr, PF 1.89 (small-n, directional). Paper gate as stated NOT
cleared (band infeasible); quality candidate gate cleared — paper
portfolio F (R6 {S1,S5}) wired live 2026-12-20T05:39:59Z (see
Forward paper trading section). Full report: BENCHMARK-V10.md.

## v9 — Dedicated 15m scalping (2026-12-20)

Paper gate (PF>1.2, >=100 trades) **NOT cleared** on 15m. Closest >=100-trade config: ICT2022|selected-noMeta (PF 0.97). 80%@1:2 NOT hit (closest F1|q25-10|2R|16|money@tauExp: 28.7% target-hit, 446 trades). Frequency band 150-200/yr: no in-band config clears PF>1.0; band-targeted combined FRONTIER175|combined win 38.6%, PF 0.82, 193/yr; highest win in band SWEEP|mkt|P075|8 53.3% win, PF 0.91. Full report: BENCHMARK-V9-SCALP15.md.

## v8 benchmark (SPOT-ARENA: MSS/displacement FVG scored on spot XAUUSD 2019–2026) — see BENCHMARK-V8.md

Spot XAUUSD (Dukascopy 1h) scored directly as the primary arena:
191 test candidates (2021→2026), 70 winners @2R — 80% is
arithmetically possible here (oracle 100% @30 trades), unlike the GC
arena. Spread costs 0.30 USD/oz round trip (sensitivity 0.20/0.50),
6 yearly purged folds, validation-only tuning, money-label + target-
label meta, session taus, min-stop filter, per-fold recalibration.

- **80% @2R: NOT hit.** Closest eligible: htfStack (4h EMA50-slope +
  BOS aligned, ATR pct ≥ 0.5) — 48.6% target-hit [33–64], 35 trades,
  PF 2.21, +0.526R. **80% @1R: NOT hit** (closest 67.7%, 31tr,
  PF 2.43). **Partial track: 76.7% money-win, 30tr, PF 2.95** —
  closest to 80 anywhere, small-n. 90% not hit on any track.
  Binormal AUC needed for 80%@2R at 30 trades: 0.811; observed best
  0.575 (pooled target-label meta).
- **Best product (PF ≥ 1.3, ≥50 trades): pure2R greedy filtersOnly**
  — +0.212R, PF 1.38, 136 trades, DD 9.8% (fully selection-clean).
  Unfiltered spot base @2R: 37.2% / 188tr / PF 1.28 / +0.164R —
  the spot family clears costs unfiltered, unlike GC @2R.
- **htfStack disclosure:** components predeclared from v6 + brief,
  but the config was added after run 1's descriptive ablation
  confirmed the HTF lift on spot test data — semi-clean; needs
  forward-paper confirmation. Greedy validation stacks never picked
  HTF filters (validation ≥25-trade floor vs ~35% keep rate).
- **Money-label inversion vs v7:** at 1h, spread/risk ≈ 0.041R, so
  money labels ≈ target labels + time-exit noise; pooled money-AUC
  0.462 trails target-AUC 0.575. Pooling lifts target-2R AUC
  0.440 → 0.575. Session taus: no effect at 1h. Min-stop ≥3×spread:
  vacuous at 1h (0% excluded). Calibration: no collapse; base-rate
  drift is the residual error.
- **15m arena fails:** all configs PF < 1 at 6h time stop.
  **GC transfer:** htfStack 60.0% @2R / 10tr / PF 4.61 (directional,
  small-n).

## Forward paper trading — LIVE since 2026-12-20 (Gate 2)

The frozen v4.1 pooled meta model (tau 0.40, OOF AUC 0.538) is running
forward on live GC=F 1h candles in three $10,000 paper portfolios
(1% risk/trade): **CHAMPION-1R** (edge entry, 1R, meta-filtered),
**PARTIAL-12** (q25 entry, 50%@1R + breakeven runner to 2R), and
**PURE-2R** (edge entry, 2R, meta-filtered). Paper start:
2026-12-20T04:27:26Z; no trades backfilled. Costs: 0.30 USD/oz
round-trip spread equivalent (`costR = spread / stopDist`). Live
stats: `node engine/paper-forward.mjs status`; signal/trade log:
[paper-forward-log.csv](paper-forward-log.csv). Full description,
weekly review checklist and retrain policy (monthly review only,
versioned): [PAPER-TRADING.md](PAPER-TRADING.md). Gate 2 needs
>= 30 fresh trades and PF > 1.2 before it can pass — early numbers
are not evidence.

**HTF portfolios added 2026-12-20T05:03:28Z** (v8 htfStack family,
the semi-clean closest-to-80 configs): **HTF-PARTIAL** (htfStack +
metaMoney mP, partial exits; v8 spot 76.7% money-win / 30tr /
PF 2.95) and **HTF-1R** (htfStack + metaMoney m1R, pure 1R; v8 spot
67.7% / 31tr / PF 2.43), each $10,000 from its own start, trading
the same live GC=F feed (v8 GC transfer: htfStack 60.0%@2R /
80.0%@1R / 80.0% partial on 10 trades — directional, small-n).
Frozen metaMoney model v2 (v8 recipe: money labels, pooled spot 1h
+ GC, ensemble + Platt; tau 0.55 both labels tuned on GC validation,
validation AUC 0.531 pooled / 0.631 GC subset). A–C state/log
untouched by the addition (hash-verified). D/E are the forward
confirmation test for the semi-clean htfStack numbers under the
same Gate-2 criteria (>= 30 trades, PF > 1.2).

**STACK-F added 2026-12-20T05:39:59Z** (v10 R6 {S1,S5} combined
account): S1 HTF-PARTIAL stream + S5 greedy pure2R filtersOnly
stream in one $10,000 account — dedupe same-direction entries
within 2 candles (attributed to S1), concurrency (b) max 2 open
with per-stream busy, fixed priority S1>S5. S5's greedy filter set
was recomputed selection-clean at wiring time (spot validation,
labelEnd <= F start) and frozen in `model/paper-stack-f.json`:
**{htfCombo}** (validation 26tr PF 1.84; GC validation PF 1.82).
Backtest reference: v10 spot 48.6% win, PF 1.40, +0.207R, 142
trades (semi-clean subset; selection-clean PF 1.23); GC frequency
expectation ~12 trades/year, so Gate 2's 30-trade minimum takes
~2.5 years on GC alone — F is a quality portfolio, not a frequency
solution. A–E state/log untouched by the wiring (hash-verified).

**HTF-H1 added 2026-12-20T05:47:34Z** (v12 H1 improved geometry):
S1 selection (htfStack + metaMoney mP @tau, model v2, edge entry)
with exits 40% @+1R -> breakeven -> 60% runner to +3R, time stop
24, win = net R > 0. Backtest reference: v12 spot 76.5% money-win,
34 trades, PF 3.43, +0.598R, DD 2.0% (semi-clean geometry;
selection-clean track 71.1%/PF 2.87; 80% not hit selection-clean).
Frequency expectation ~5.7 trades/year on spot (GC similar order),
so Gate 2's 30-trade minimum takes ~5+ years — H is a quality
portfolio. A–F state/log untouched by the wiring (hash-verified);
the generalized partial-exit stepper defaults reproduce A–F
50%@1R→BE→2R accounting exactly (regression-tested).

## v7 benchmark (SCALPING: MSS/displacement FVG on gold 5m/15m vs costs) — see BENCHMARK-V7-SCALP.md

Siddarth asked for scalping (2026-12-20). v7 tests the proven
MSS+displacement FVG family on 5m/15m (Dukascopy XAUUSD 2019→2026
primary; GC=F ~60d and PAXG transfer), entries edge/q25, targets
0.75–2R, time stops 8/12/24, spread costs 0.20/0.30/0.50 USD/oz
charged per trade (netR = grossR − spread/stopDist), purged
walk-forward folds (test 2022→2026), pooled GBDT meta + a cost-aware
money-label variant, per-fold selection-clean filter stacks, and an
EMA(9/21) pullback scalping baseline. Headline honest numbers
(0.30 spread unless stated):

- **80% at 1:2 (scalping): NOT hit.** Closest selection-clean 2R
  config: XAU15 stack — 35.0% target-hit [28–42], 42.9% money-win,
  177 trades, PF 1.15, +0.092R. Arithmetic is not the barrier
  (oracle @30 trades = 100%); precision is — 80% needs money-ranking
  AUC ≈ 0.85+, observed 0.50–0.64.
- **5m scalping does not survive costs; 15m barely does, in 2R
  form.** Unfiltered base gross PF 0.95 (5m) / 0.96 (15m) at 1R
  (1.00 / 1.14 at 2R) —
  the 1h reaction edge mostly evaporates at scalping TFs, and the
  average 0.30-spread drag (0.19R/trade on 5m, 0.09R on 15m) exceeds
  the gross expectancy. Best selection-clean PF with >= 100 trades:
  XAU15 stack @2R, PF 1.15 — but regime-dependent (per-year PF 1.29 /
  0.63 / 0.79 / 0.97 / 2.43). Paper gate (PF > 1.2, >= 100 trades):
  **not cleared** — no scalping paper portfolio added.
- **Meta ranking is cost-blind with target-hit labels.** Test AUCs
  0.50–0.64 yet meta@tau trails the unfiltered base everywhere:
  selected 5m trades average $1.73 stop distance (costR 0.287) vs
  $3.91 (0.193) for the pool — it picks cheap-to-hit small-stop
  trades that spread costs destroy. Cost-aware money labels fix the
  stop selection ($3.41, costR 0.171) and lift XAU15 @2R to PF 1.01,
  but the gross pool PF ≈ 0.94 caps net PF below the stacks.
  Fold-4 calibrated probabilities collapse below tau (meta abstains
  through 2026) — calibration drift as gold left the training range.
- **Session is the strongest scalping lever** (opposite signs by TF):
  stacks re-select NY 13:00–16:00 UTC for 5m in 4/5 folds
  (descriptive PF 1.07 @1R, 1.16 @2R) and Asian session for 15m
  (PF 1.02 @1R, 1.32 @2R). Min-stop filters (stopDist >= 3× spread)
  help monotonically but cannot reach PF 1 alone.
- **Frequency reality:** MSS+disp yields ~0.9 candidates/day on 5m;
  headline configs trade 0.1–0.4/day. The EMA baseline fires
  ~22/day and loses (PF 0.64 @1R/0.30, 34,846 trades) — frequency
  without edge is just faster cost bleed. The honest scalping
  frontier here is a slow 15m intraday strategy (PF ~1.1–1.2 at 2R,
  ~2h holds), not an 80% scalper.

## v6 benchmark (the 80% hunt at 1:2; gold MSS/displacement FVG) — see BENCHMARK-V6.md

v6 asks Siddarth's 2026-12-20 question directly: can a selection-clean
configuration reach **80% win rate at 1:2 risk:reward** (pure 2R
target-hit definition, >= 30 test trades, PF > 1)? Levers tested with
validation-only selection: room-to-target (2R before opposing
pool/swing), HTF bias confluence, exit structures (pure 2R, 50% partial
at 1R + breakeven runner, structure trail), entry depth/expiry
(edge/25%/CE × 10/20/40), regime filters (ATR percentile, ADX,
session, day-of-week, vol expansion), ICT confluence (breaker,
mitigation, OB quality, judas), meta upgrades (GBDT hyperparameter
search, random forest, 3-way ensemble, Platt vs isotonic), and greedy
forward filter selection. Two pre-stated protocols (B: test from
2025-04-01; A: v4 window from 2025-07-01), purged expanding folds.
Headline honest numbers:

- **80%@2R: NOT hit — and arithmetically unreachable on this pool.**
  Protocol B holds only **15 target wins among 46 filled test
  candidates**, so even perfect (oracle) ranking caps the target-hit
  rate at **50.0%** at >= 30 trades (80% needs 24 wins). Candidate-pool
  expansion (long XAUUSD history, lower-timeframe families) is a
  prerequisite for the milestone, not an optimisation. Closest
  selection-clean config >= 30 trades (B): base edge-20 — 32.6%
  target-hit [21–47], 46 trades, PF 0.88, -0.083R. Protocol A closest
  eligible (>= 30, PF > 1): base (chosen entry) 38.7% [24–56], 31
  trades, PF 1.12, +0.080R — 41.3 points short.
- **Meta helps modestly at 2R; greedy filter stacks overfit.** Pooled
  meta @tau (B): 40.9% [23–61], 22 trades, PF 1.17, +0.111R (base
  32.6%/PF 0.88) — the only PF > 1 stack, but under 30 trades.
  Validation-greedy filter stacks *hurt* on test (19.2%/26/PF 0.46):
  filters picked on 13–37 validation candidates do not generalise.
  Mean per-fold test AUC (B): pooled 0.563, goldOnly 0.710, fvgOnly
  0.562 (per-fold n≈10 — noise-level deltas).
- **Top levers by descriptive lift** (test ablation, not
  selection-clean): HTF bias confluence (4h EMA50 slope aligned:
  42.1%/19/PF 1.40 in B, 53.3%/15/PF 2.44 in A; BOS+EMA combo 60.0%/10
  in A), ATR-percentile >= 0.5 (40.0%/30/PF 1.33 — the only single
  filter with >= 30 trades and PF > 1), vol expansion >= 1.15
  (40.0%/15/PF 1.60). Room-to-target points the right way but is
  pool-starved (room >= 2R leaves 1–2 trades — session pools sit
  within 2R of most entries). OB/breaker/judas confluence: no lift.
- **Entry refinement:** q25 depth with 10-candle expiry beats edge and
  CE at 2R (36.8%/38/PF 1.07 in B; 43.3%/30/PF 1.38 in A, descriptive).
  CE entry does *not* help at 2R — deeper retraces select weaker
  setups. Fresher zones (expiry 10) beat stale ones (40).
- **Partial exits (own win def = net R > 0, never blended into the 2R
  verdict):** q25-10 + 50%-at-1R/BE-runner is the best money structure
  found — 63.2% money-win, 38 trades, PF 1.24, +0.100R (B); 73.3%,
  PF 2.13, +0.334R (A) — descriptive, small-sample. Structure trail ≈
  pure 2R expectancy with fewer target hits.
- **Next lever:** pool expansion first (2019+ XAUUSD history was still
  fetching at scoring time; protocols C/D in benchmark-v6.mjs run
  automatically once `data/XAUUSD-1h-long.json` lands), then HTF-bias
  + ATR-regime selection on a pool large enough to validate. Even then,
  80% at 2R needs sustained ranking AUC ≳ 0.75 — far beyond the
  0.52–0.67 observed. The honest near-term frontier at 2R is ~40%
  target-hit with PF ≈ 1.2; the 1R frontier (v4: 68.8%) remains the
  stronger win-rate configuration.

Full tables (stacks, exits, frontier, per-fold selections, ablations,
oracle bounds): [BENCHMARK-V6.md](BENCHMARK-V6.md).
Run it yourself: `node benchmark-v6.mjs`; tests: `node test-v6.mjs`.

## v5 benchmark (more training data for the FVG meta-labeler; 2R headline) — see BENCHMARK-V5.md

**2R milestone verdict first: 80%@2R NOT hit in either arena, and
90%@2R NOT hit.** On the GC-only pool the milestone is infeasible by
construction (37 candidates hold only 15 winners at 2R; oracle-max at
30 trades = 50.0%; at 1R: 23 winners, oracle 76.7%). In the extended
arena (GC + PAXG/XAUT test candidates, 218 candidates, 61 winners at
2R, oracle 100% — arithmetically feasible), no selection-clean @tau
config reached >= 30 trades with PF > 1; the best arena config was
(iii) +15m at 34.6% [25–46] over 78 trades, PF 0.49, -0.488R, and the
predeclared primary (v) ALL pooled 29.7% [21–41]/74tr/PF 0.39/-0.623R.
80% at 2R implies PF ≈ 8 gross (≈6.4 at observed win/loss sizes) —
nothing in v5 is within sight of it.

v5 changed **only the training data** under v4.1's exact protocol
(same folds, purge, tau rule, scored GC candidate set — IDs asserted
identical). Data secured (all real, public, no keys): **Dukascopy spot
XAUUSD 1h 47,131 candles 2019-01→2026-12 (4.3× GC-1h)** + 15m
188,432; Binance PAXGUSDT 1h 55,292 (2020-08→) + 15m 221,154; OKX
XAUT-USDT 1h 38,756; Coinbase PAXG-USD 15m 56,679. (Dukascopy HTTPS
fails from this VM; plain HTTP works — fetcher: `data/fetch-v5.mjs`.)
Training additions built: long-gold 260 events, PAXG/XAUT 1h 463,
15m: PAXGUSDT 1027 + spot XAU 1087 + GC-15m 7 (0 train-eligible under
the purge — the GC-15m file sits inside the final test window).
Headline geometry is 2R (user-specified post-v4); 1R/1.5R are
sensitivity. Honest headline numbers (GC @2R, 2R-trained meta @tau):

- **Reproduction gate: PASS, exact.** v4.1 pooled @tau 1R reproduced
  bit-for-bit (68.8%/32/PF 1.75/+0.255R, AUC 0.519), and the
  2R-trained reference on v4 pools matches the independent audit
  exactly (AUC@2R 0.467, 41.4%/29/PF 1.22/+0.139R). The audit found
  no leakage in v4 (causality, purge, tau/Platt, busy-rule verified).
- **More data did not improve GC ranking.** Primary (v) ALL @2R:
  AUC 0.430 (multi-seed 0.418 ± 0.008), @tau 33.3%/27tr/PF 0.77/
  -0.166R vs v4 pools 0.467 / 41.4%/29/PF 1.22. Per variant:
  (ii) +longGold AUC 0.361, 33.3%/27/PF 0.77; (iii) +15m AUC 0.455,
  39.3%/28/PF 1.01/+0.008R (best 2R variant, still under 30 trades);
  (iv) +PAXG AUC 0.427, 35.0%/20/PF 0.95; (vi) token@GC-costs AUC
  0.455, 33.3%/21/PF 0.75; goldOnly+ALL AUC 0.330. Paired ΔAUC vs
  v4.1 pools: -0.036 at 2R, 95% CI [-0.230, 0.143], P(Δ>0) = 0.34.
  At n=37 power for ΔAUC 0.08 is only ~15% (~425–470 candidates
  needed for 80% power), so the comparison is **uninformative**, not
  proof of harm — but there is no positive signal either. Arena
  pooled AUC@2R (primary) 0.586, fold-block cluster CI [0.524, 0.750].
- **Spot transfer (Dukascopy XAUUSD test window):** AUC@2R 0.439,
  @tau 35.1%/37tr/PF 0.86 — the GC-trained ranking does not transfer
  to spot either.
- **Why pooling plausibly hurt: label economics, not volume.**
  PAXG 1h base is 28.9%/-0.989R at own costs vs GC 62.2%/+0.124R;
  token-15m labels are cost-dominated (16.0% win @1R; at 15m ATR
  scale the 0.15%/side token cost often exceeds the 1R target, so
  those labels are substantially cost artifacts). Long-gold spot
  events are GC-cost labelled but regime-shifted (2019–2024 mostly
  pre-test) and did not help either.
- **1R sensitivity:** closest eligible to 80%@1R was (i) v4.1 pools
  62.2%/37tr/PF 1.30 — still 17.8 points short of an arithmetically
  infeasible target (oracle 76.7%). The v4.1 1R frontier (68.8%)
  remains the strongest win-rate configuration in the lab.
- **What would have to be true:** empirical 2R break-even precision
  is 38.5% (PF 2 needs 55.6%); the extended arena needs binormal
  AUC ≈ 0.86 for 80% precision at the 13.8% coverage that yields 30
  trades (a GC-cost pool of 150–200 candidates would need AUC
  0.78–0.81). Observed AUCs are 0.33–0.59. The next lever is a
  larger **scored** pool on GC-cost instruments (spot XAUUSD scored
  directly, longer GC 15m) plus ranking skill far beyond anything
  observed so far — not more token training volume.

Full tables (variants, arena, frontiers, paired CIs, disclosures
incl. FVG-study selection contamination): [BENCHMARK-V5.md](BENCHMARK-V5.md).
Run it yourself: `node benchmark-v5.mjs`; tests: `node test-v5.mjs`
(72 checks; full regression suites 310/310).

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
