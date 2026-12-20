# Forward Paper Trading — Gold MSS/Displacement FVG Bot

> Paper trading only. Education/research tooling, **not financial advice**.
> No broker is connected, no API keys are used, no real orders are placed.
> Past backtest performance does not predict future results.

Started: **2026-12-20T04:27:26Z** (09:57 IST), at Siddarth's request
("Try with paper trading also"). This is Gate 2 of
[LIVE-READINESS.md](LIVE-READINESS.md): the frozen champion config
running forward on live data, with every signal logged before its
outcome is known.

## How it works

`engine/paper-forward.mjs` runs hourly (or on demand):

1. **Fetch** — latest GC=F 1h candles from Yahoo (same source as
   `data/GC-1h.json`), appended to `data/paper-gc-1h.json` (deduped by
   timestamp). Only **closed** candles (`openTime + 1h <= now`) are
   processed; the in-progress candle is never used.
2. **Decide** — for each new candle, MSS+displacement FVG candidates
   (dispK 1.5, size >= 0.1 ATR, the frozen FVG-study parameters) whose
   entry-depth touch lands on that candle are scored with causal
   features at the touch candle (same code paths as v4.1:
   `buildGoldSeriesContext` + `buildFvgContext` + `assembleX`) and the
   frozen pooled meta model. HTF portfolios decide at the edge touch
   with v8 causal features (`buildLiveCandidatesV8`, identical to the
   v8 training-candidate features), the htfStack filter and the
   frozen metaMoney model v2. Entry fills at the **next candle open**.
3. **Track** — open paper trades are stepped candle by candle
   (stop/target/time barriers, SL-first on double-touch, breakeven
   stop applies from the candle after the +1R partial trigger — the
   lab's conservative intrabar convention).
4. **Log** — every signal (taken or skipped, with reason) and every
   exit is appended to `paper-forward-log.csv` (columns of
   `paper-forward-log-template.csv`). State lives in
   `model/paper-state.json`. Re-running with no new candles changes
   nothing (idempotent).

**No backfill:** paper trades only come from signals whose touch
candle closes after the recorded start timestamp. Historical candles
are context for features only.

## The seven portfolios

Each starts at **$10,000 paper equity, 1% risk per trade**
(compounding), one open trade at a time (lab busy rule: a signal
arriving while a trade is open is skipped and logged as `busy`;
STACK-F runs two streams under its own concurrency rule below).
Portfolios A–C started 2026-12-20T04:27:26Z; D–E (the v8 htfStack
family) were added 2026-12-20T05:03:28Z, F (v10 R6 stack) at
2026-12-20T05:39:59Z and H (v12 H1 geometry) at
2026-12-20T05:47:34Z, each with its own $10,000 and forward start —
earlier portfolios' state, equity and log history were not
disturbed by any addition (additive migrations, verified by hash).

| Portfolio | Entry | Exit | Filter | Backtest reference |
| --- | --- | --- | --- | --- |
| **CHAMPION-1R** | FVG edge (<= 20 candles) | 1R target, zone stop +0.1 ATR, time stop 24 | pooled meta p >= tau (model v1) | v4.1: 68.8% win, 32 trades, PF 1.75, +0.255R |
| **PARTIAL-12** | q25 depth (<= 10 candles) | 50% at +1R, stop -> breakeven, runner to 2R, time stop 24 | none (v6 descriptive config) | v6: 63.2% money-win, 38 trades, PF 1.24 |
| **PURE-2R** | FVG edge (<= 20 candles) | 2R target, zone stop +0.1 ATR, time stop 24 | pooled meta p >= tau (model v1) | v6: 40.9% target-hit, 22 trades, PF 1.17 |
| **HTF-PARTIAL** | FVG edge (<= 20 candles) | 50% at +1R, stop -> breakeven, runner to 2R, time stop 24 | htfStack + metaMoney (mP) p >= tau (model v2) | v8 spot: 76.7% money-win, 30 trades, PF 2.95, +0.477R (semi-clean) |
| **HTF-1R** | FVG edge (<= 20 candles) | 1R target, zone stop +0.1 ATR, time stop 24 | htfStack + metaMoney (m1R) p >= tau (model v2) | v8 spot: 67.7% win, 31 trades, PF 2.43, +0.385R (semi-clean) |
| **STACK-F** | FVG edge (<= 20 candles), streams S1+S5 | S1 partial (as HTF-PARTIAL); S5 pure 2R | S1: htfStack + metaMoney (mP); S5: greedy filters {htfCombo} | v10 spot R6: 48.6% win, 142 trades, PF 1.40, +0.207R (semi-clean subset) |
| **HTF-H1** | FVG edge (<= 20 candles) | 40% at +1R, stop -> breakeven, runner (60%) to 3R, time stop 24 | htfStack + metaMoney (mP) p >= tau (model v2) | v12 spot H1: 76.5% money-win, 34 trades, PF 3.43, +0.598R (semi-clean geometry) |

**htfStack** (v8): 4h EMA50-slope aligned with the trade side AND
4h BOS trend aligned AND ATR percentile (trailing 500) >= 0.5,
evaluated causally at the edge-touch candle.

Win definitions stay separate, as in the lab: CHAMPION-1R / PURE-2R
/ HTF-1R wins are net R > 0 after costs (PURE-2R also tracks the
stricter target-hit rate); PARTIAL-12's and HTF-PARTIAL's win is
net R > 0 after the partial structure. They are never blended.

### HTF portfolios: why they exist, and their disclosure

v8 ([BENCHMARK-V8.md](BENCHMARK-V8.md)) found htfStack+metaMoney
the closest configs to the 80% milestone on spot XAUUSD
(76.7% partial money-win; 67.7% @1R) — but the stack is
**semi-clean**: its components were predeclared from v6, yet the
decision to headline the combined config followed v8 run 1's
descriptive ablation on spot test data. Per BENCHMARK-V8.md, those
numbers are hypotheses until forward paper confirms them. D/E are
that confirmation test, running under Gate 2 with the same
pre-stated pass criteria as A–C.

D/E trade the **live GC=F 1h feed** (same as A–C), not spot:
Dukascopy spot has no live feed in this setup. The transfer basis
is v8's GC check (window >= 2025-07-01, 37 filled trades):
htfStack scored 60.0% @2R / 80.0% @1R / 80.0% partial money-win on
10 GC trades — directionally consistent with spot, small-n, not
independent confirmation. Forward results on GC are therefore the
evidence that matters for D/E; the v8 spot numbers are the
reference, not a promise.

### Portfolio F — frequency-stacked {S1,S5} (WIRED, live since 2026-12-20T05:39:59Z)

v10 ([BENCHMARK-V10.md](BENCHMARK-V10.md)) tested stacking eight 1h
streams into one account against Siddarth's 150–200 trades/year
target. **The band is infeasible at 1h**: the all-streams ceiling is
54.6 trades/year (candidate supply binds, not concurrency). The
brief's paper gate (PF > 1.2 in-band, >= 100 trades) is therefore
**not cleared as stated**. The quality-only candidate gate
(PF > 1.2, >= 100 trades at achievable frequency) is cleared by the
fixed stack {S1,S5} (142 test trades, PF 1.40, +0.207R, DD 11.1%,
23.8/yr on spot) and by the per-fold selection-clean balanced pick
(PF 1.23). On the parent's decision F was wired into the live
paper engine on 2026-12-20 (start 2026-12-20T05:39:59Z, 11:09 IST)
as **STACK-F**: one $10,000 account, trades only from signals whose
touch candle closes after the F start; A–E state, equity and log
history were not disturbed (additive migration, hash-verified:
A–E portfolio sections, seen decisions, equity curve and log file
byte-identical across the wiring runs).

**Frequency expectation (read before wiring):** ~24 trades/year on
spot, ~12/year on the GC live feed (v10 GC transfer: 18 trades,
PF 1.89, 1.47y window — small-n). Gate 2's 30-trade minimum would
take ~2.5 years on GC alone. F is a quality portfolio, not a
frequency solution.

**Streams (exact rules):**

- **S1 — HTF-PARTIAL** (same as portfolio D): MSS+displacement FVG
  candidate (dispK 1.5, size >= 0.1 ATR) whose FVG edge touch lands
  on the current closed candle (touch window <= 20 candles); enter
  next candle open; stop = FVG zone far edge + 0.1 ATR; exits: 50%
  at +1R, stop to breakeven (from the candle after the trigger),
  runner to 2R; time stop 24 candles; SL-first intrabar. Filter:
  htfStack (4h EMA50-slope aligned AND 4h BOS aligned AND ATR
  percentile trailing-500 >= 0.5, causal at touch) AND metaMoney mP
  p >= tau (model v2 recipe, tau 0.55 as frozen for D/E).
- **S5 — Greedy pure2R filtersOnly**: same candidate/touch/entry/
  stop as S1; exit: pure 2R target, time stop 24, SL-first. Filter:
  the v8/v10 greedy filter subset, **recomputed selection-clean at
  F wiring time** and frozen in `model/paper-stack-f.json` (pool:
  spot XAUUSD 1h candidates with labelEnd <= F start, 293
  candidates; 70/30 time split with label-end purge; greedy forward
  selection on the 77 validation candidates, entry=edge,
  exit=pure2R, min 25 trades, max 4 filters). **Frozen set:
  {htfCombo}** (4h EMA50-slope + BOS aligned; validation: 26
  trades, 46.2% target-hit, PF 1.84, +0.434R; GC validation
  transfer: 16 trades, PF 1.82 vs unfiltered PF 1.11). No meta
  filter. Entry is fixed to edge per this spec (S5 shares S1's
  touch/entry/stop live); v10's per-fold entry choice picked q25
  in folds 3–5 and is not replicated live (disclosed in the frozen
  config's provenance). Live filter evaluation uses the v8 causal
  features at the edge touch; the minStop3x filter (not in the
  frozen set) would approximate risk by |close(touch) − stop|.

**Portfolio mechanics:** one $10,000 paper account, 1% risk/trade;
dedupe (same-direction entries within 2 candles across S1/S5, or the
same candidate in both, collapse to one trade attributed to S1);
concurrency (b) — max 2 open, per-stream busy (a trade occupies
[entryTime, exitTime]); fixed priority S1 > S5 (v10 ablation:
concurrency/priority variants are trade-identical at 1h — caps
almost never bind after dedupe; (b) is chosen for symmetry with the
spec and headroom if supply grows). Forward form of dedupe: applied
at decision time against pending/open/recent entries — a pending
S5 entry inside the window is cancelled in favour of S1 (logged
`dedupe-s1`); filled trades are never retro-cancelled (an S1 signal
arriving after an S5 fill inside the window is itself deduped).
Every F signal is logged per stream (`setup_type` =
`MSS+disp FVG [STACK-F/S1|S5]`) with skip reasons `htf-stack`,
`metaMoney<tau`, `s5-filter`, `dedupe-s1`, `dedupe`, `stream-busy`,
`concurrency-cap`, `invalid-entry`, `no-touch-expiry`,
`features-dropped`. `status` reports F with per-stream stats,
Gate-2 progress and the frequency caveat.

**Feed:** live GC=F 1h via the existing paper-forward fetch
(`data/paper-gc-1h.json`), closed candles only, entry next open —
identical plumbing to A–E. Costs: `costR = 0.30 / stopDist` as for
A–E.

**Retrain protocol:** monthly review only (existing policy);
retraining refits metas/taus/greedy on data with labelEnd <=
retrain date, versioned, and restarts F's evidence clock
(`node engine/paper-forward.mjs train-stack-f --force` archives the
previous frozen config). Stream set {S1,S5} is fixed by this spec;
changing it creates a new portfolio version, not a retrain.

**Backtest references (spot, test 2021→2026):** {S1,S5} 48.6% win
[41–57], PF 1.40, +0.207R, DD 11.1%, 142 trades. Semi-clean
disclosure: the {S1,S5} subset was chosen from v8 standalone
evidence before v10 test scoring; the fully selection-clean
per-fold estimate is PF 1.23. GC transfer PF 1.89 (18 trades).
Gate 2 pass conditions are the same pre-stated ones below (win
within CI, PF > 1.2, DD within 1.5x of 11.1%, >= 90% compliance)
with the 30-trade minimum understood to take ~2.5 years on GC.

### Portfolio H — S1 improved geometry (WIRED, live since 2026-12-20T05:47:34Z)

v12 ([BENCHMARK-V12.md](BENCHMARK-V12.md)) pushed the S1 config
(htfStack+metaMoney partial, 76.7%/30tr/PF 2.95) toward 80%.
**80% was not hit selection-clean** (validation-selected track:
71.1%/38tr/PF 2.87; all 7 S1 losers are full stops that never
reached +0.8R, so no exit tweak flips them). The best improved
config, **H1**, materially improves PF/expectancy at >= 30 trades.
H was wired into the live paper engine on 2026-12-20 (start
2026-12-20T05:47:34Z, 11:17 IST) as **HTF-H1**: $10,000, trades
only from signals whose touch candle closes after the H start;
A–F state, equity and log history were not disturbed (additive
migration, hash-verified: A–F portfolio sections, seen decisions,
equity curve and log file byte-identical across the wiring runs;
second run idempotent). The engine's partial-exit stepper was
generalized to (partialFrac, beTriggerR, runnerR) with defaults
(0.5, 1, targetR) reproducing the A–F 50%@1R→BE→2R accounting
exactly (regression-tested byte-identical); H uses (0.4, 1, 3)
per the v12 `partialGeneral` semantics (SL-first, BE effective
the candle after the trigger, runner may fill on the trigger
candle). `status` reports H with Gate-2 progress, the frequency
caveat and its exit geometry; log rows carry setup_type
`MSS+disp FVG [HTF-H1]`, target_R 3.

**Exact rules (H1):**

- Candidate: MSS+displacement FVG (dispK 1.5, size >= 0.1 ATR) on
  1h candles; decision at first edge touch (touch window <= 20
  candles); **enter next candle open (edge entry in all regimes)**;
  stop = FVG zone far edge + 0.1 ATR(touch); min-risk 0.3 ATR;
  SL-first intrabar; time stop 24 candles.
- Filter: htfStack (4h EMA50-slope aligned AND 4h BOS aligned AND
  ATR percentile trailing-500 >= 0.5, causal at touch) AND
  metaMoney mP p >= tau. Meta: pooled money-label ensemble
  (GBDT+logistic+RF, Platt on validation; v8 recipe / model v2
  family). Tau: tuned on validation by the v8 rule (max money-win
  s.t. >= 20 validation trades and PF > 1, fallbacks disclosed)
  on data with labelEnd <= H start, then frozen; monthly retrain
  protocol as for D/E/F (versioned, restarts the evidence clock).
- Exits: **bank 40% at +1R**, stop to breakeven (entry price)
  effective the candle after the trigger, **runner (60%) to +3R**;
  time stop 24 candles (remainder at close). Win = net R > 0 after
  the 0.30 USD/oz round-trip spread charged once.
- Account: $10,000 paper, 1% risk/trade, one position at a time
  (busy rule on [entryTime, exitTime]), trades only from signals
  whose touch candle closes after the H start timestamp. Log every
  signal (taken/skipped with reason) in the standard log columns
  with setup_type `MSS+disp FVG [HTF-H1]`.

**Feed:** live GC=F 1h via the existing paper-forward fetch
(closed candles only), identical plumbing to A–F. Costs:
`costR = 0.30 / stopDist`.

**Backtest references (spot, test 2021→2026):** H1 **76.5% win
[59–88], 34 trades, PF 3.43, +0.598R, DD 2.0%** vs S1 76.7%/30tr/
PF 2.95/+0.477R; PF > 1 in all six test years (2021 PF 5.68 …
2025 PF 1.43). H2 (10-candle entry expiry): 78.6%/28tr/PF 3.77 —
below the 30-trade floor, not the spec. **Semi-clean disclosure:**
H1's exit geometry (40%/3R) and fixed edge entry were informed by
v12's baseline-selection analysis on test data, and htfStack
itself is semi-clean from v8; treat the backtest as a hypothesis.
The fully selection-clean v12 estimate for the S1 family is the
validation-selected track (71.1%/PF 2.87/+0.532R).

**Frequency expectation:** ~5.7 trades/year on spot, fewer on GC;
Gate 2's 30-trade minimum takes ~5+ years. H is a quality
portfolio (like D/F), not a frequency solution. Gate 2 pass
conditions: the pre-stated ones below (win within CI, PF > 1.2,
DD within 1.5x of 2.0%, >= 90% compliance).

## Costs (stated assumption)

Round-trip spread equivalent of **0.30 USD/oz**. At entry,
`costR = 0.30 / stopDist` is computed and subtracted from gross R at
close (`rNet = rGross - costR`). This is an assumption, not a measured
live spread: real XAUUSD spreads widen at news and session opens.
Gate 4 (execution readiness) replaces this with measured spreads
before any live decision. Minimum-risk guard: entries with stop
distance < 0.3 ATR are skipped (`invalid-entry`), as in the lab.

## Frozen model

`model/paper-meta-model.json` (v1), trained 2026-12-20 with the v4.1
pooled recipe: gold ICT-A/C (parameters tuned on pre-start data only)
+ gold MSS+disp FVG + BTC/ETH crypto primaries, GBDT+logistic
ensemble, Platt calibration on inner OOF, seed 42. Training used only
events whose label window ended at/before paper start
(**3,757 events**: goldA 43, goldC 16, goldFVG 48, crypto 3,650;
GC 2025-01-19 -> 2026-12-18).

- **tau (FVG) = 0.40** (OOF-tuned: 15 trades, +0.013R, 60% win)
- OOF AUC 0.538 · last validation fold AUC 0.507 (FVG subset 0.558)

Ranking skill is weak (AUC ~0.51–0.56) — the forward run measures
whether even this modest edge survives live conditions; it does not
assume it will.

**Retrain policy:** the model is frozen during the forward run. It may
be retrained **only at a monthly review**, versioned
(`node engine/paper-forward.mjs train --force` archives the previous
version as `paper-meta-model-v<N>.json`). A retrain restarts the
forward-evidence clock for the new version: stats are reported per
model version, never pooled across versions to manufacture a pass.

## Frozen model v2 (HTF portfolios)

`model/paper-meta-model-v2.json`, trained 2026-12-20 with the v8
metaMoney recipe: money labels (P(net R > 0 after the 0.30 USD/oz
spread), edge-entry outcomes) — **mP** (partialBE exit) for
HTF-PARTIAL and **m1R** (pure1R exit) for HTF-1R — GBDT (v4-baseline
hyperparams) + logistic + RF-200 ensemble averaged, Platt
calibration on the validation split, seed 42. Pool: spot XAUUSD 1h
+ GC=F 1h MSS+disp candidates with v8 features (42, incl. HTF bias
and ATR percentile); 70/30 time split with label-end purge; only
candidates whose label window ended at/before the HTF start
(2026-12-20T05:03:28Z) were used (**302 candidates**: 254 spot, 48
GC; fit 210, validation 92). Tau per label uses v8's tuneTau (win
objective, >= 20 validation trades, PF > 1 gate) on the **GC
validation** candidates — the traded arena, mirroring v8 tuning tau
on its spot arena — with the htfStack filter applied on top at
decision time, as in v8. (v8's benchmark pool also included spot
15m training events; the forward pool is spot 1h + GC — the 15m
arena cleared no config at PF > 1 in v8.)

- **tau (mP) = 0.55** (GC validation: 33 trades, 60.6% money-win, PF 1.64)
- **tau (m1R) = 0.55** (GC validation: 33 trades, 60.6% win, PF 1.48)
- Validation AUC: pooled 0.531 · GC subset 0.631 · spot subset 0.458
- Note: the mP and m1R money labels agree on all 302 pool
  candidates (at these stop distances, partialBE and pure1R money
  wins coincide), so the two label models are near-identical; they
  are kept separate to mirror the v8 label definitions.

Ranking skill remains modest — D/E forward stats, not the
validation AUC, decide whether the htfStack family clears Gate 2.
Model v2 retrains follow the same monthly-review policy
(`node engine/paper-forward.mjs train-v2 --force`).

## Commands

```bash
node engine/paper-forward.mjs run     # fetch + process new candles, JSON summary
node engine/paper-forward.mjs status  # portfolios, open trades, stats, equity curve
node engine/paper-forward.mjs train   # frozen-model info / retrain (--force, monthly review only)
node engine/paper-forward.mjs train-v2 # metaMoney model v2 info / retrain (--force, monthly review only)
node engine/paper-forward.mjs train-stack-f # STACK-F frozen config info / retrain (--force, monthly review only)
node test-paper.mjs                   # engine tests (causality, idempotency, accounting, busy, no-backfill)
```

Scheduler (hourly): run `node engine/paper-forward.mjs run` from the
`trading-bot/` directory once per hour (a few minutes after the hour,
so the just-closed 1h candle is available). Gold futures are closed
on weekends; weekend runs simply find no new candles.

## How to read the stats

`status` reports per portfolio: equity, return %, closed trades, win
rate, target-hit rate, profit factor, expectancy (R), max drawdown,
open/pending trades, the equity curve, and **Gate-2 progress**
(trades so far vs the >= 30 requirement, PF vs the > 1.2 criterion,
and the portfolio's backtest reference). Early numbers mean little:
at ~2 filled MSS+disp setups/month on 1h gold, the first month may
produce only a handful of trades; HTF portfolios trade rarer still
(v8 spot htfStack ran ~0.5 trades/month). Judge nothing before 30
trades.

Log rows: one row per signal at decision time (`decision=taken` rows
are written when the entry candle fills, with `signal_time_utc` = the
touch candle), skipped signals carry `skip_reason`
(`meta<tau`, `metaMoney<tau`, `htf-stack`, `busy`, `invalid-entry`,
`no-touch-expiry`, `features-dropped`), and each closed trade gets a
second row with the same `trade_id` and the exit fields filled
(`notes` starts with `EXIT`). The `setup_type` column names the
portfolio (`MSS+disp FVG [HTF-PARTIAL]` etc.); HTF rows record the
stack components and metaMoney probability in `notes`. The log is
append-only; past rows are never edited.

## Weekly review checklist (Gate 2)

From [LIVE-READINESS.md](LIVE-READINESS.md) — 30 minutes, same day
each week:

- [ ] All signals from the week logged? Any gaps — why? (Check the
      hourly runs actually happened.)
- [ ] Win rate / PF / expectancy so far vs backtest CI — inside?
      (CHAMPION-1R reference: 68.8% [51–82], PF 1.75. HTF-PARTIAL:
      76.7% money-win, PF 2.95 — semi-clean v8 spot reference;
      HTF-1R: 67.7%, PF 2.43.)
- [ ] Drawdown so far vs backtest max DD (2.1% for CHAMPION-1R) —
      inside 1.5x?
- [ ] Skipped-signal mix sane (meta<tau / busy / no-touch)? Any
      process failures (missed runs, fetch errors)?
- [ ] Market regime change (range vs trend, volatility shift)?
- [ ] Decision: continue / pause-and-review / fail Gate 2. Write it
      down with the date.

**Gate 2 pass conditions (pre-stated):** >= 4–6 weeks **and** >= 30
fresh paper trades, win rate within the backtest CI, PF > 1.2 after
costs, max drawdown within 1.5x the backtest range, >= 90% process
compliance. Failing Gate 2 means no live trading and a return to
Gate 1 with the forward data as new evidence. Passing Gate 2 still
does not authorise real funds by itself — Gates 3–5 (risk rules,
platform/legality, go-live protocol) come next, in order.

## Honest caveats

- GC=F futures proxy != spot XAUUSD (basis, rolls, halts); fills are
  simulated at candle opens with a fixed spread assumption.
- Barrier fills assume intrabar achievability (SL-first convention);
  gaps through stops are modelled only as far as candle extremes show.
- The news blackout is **not** applied by the engine (v4 found no
  exclusion effect; the log records `not-checked`). Gate 3's news
  rule applies at the live stage, not retroactively to paper stats.
- One macro regime (~23 months of gold) trained the model; forward
  results in a different regime may differ — that is what this run
  measures.
