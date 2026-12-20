# Trading Pipeline v10 — FREQUENCY-STACKED 1h portfolio: eight 1h streams, one account, vs the 150–200 trades/year target

> Paper trading only. Education/research tooling, **not financial advice**.
> Past backtest performance does not predict future results. No real orders
> were placed; no exchange/broker account is connected; no API keys are used.
> No profit is promised or implied by any number below.

Generated: 2026-12-20 (model/benchmark-v10-results.json carries the run timestamp)

## Benchmark definition

- **Question (Siddarth, 2026-12-20: 150–200 trades per year, most trades
  winning):** v9 proved no 15m scalping config clears PF > 1.0, so
  frequency must come from stacking independent **1h** families (where
  the edge lives) into one combined portfolio. Can a stack of the
  proven 1h streams reach 150–200 trades/year with most trades
  winning and PF > 1.2?
- **Arena:** spot XAUUSD 1h (Dukascopy, 47,131 candles, 2019-01-01 →
  2026-12-18) primary; GC=F transfer check at the end. Spread
  **0.30 USD/oz round trip** (net R = gross R − spread/stopDist;
  sensitivity 0.20 / 0.50). Entry fills next candle open; barriers on
  raw prices, SL-first within a candle. One account, $10,000, 1%
  risk/trade, equity compounded in exit-time order.
- **Streams (predeclared, v4/v6/v8 recipes):**
  - **S1** htfStack + metaMoney PARTIAL (50% @1R → breakeven → 2R runner)
  - **S2** htfStack + metaMoney pure 1R
  - **S3** htfStack pure 2R
  - **S4** Champion-1R (MSS+disp + pooled meta @tau, v4.1 recipe)
  - **S5** Greedy pure2R filtersOnly (v8 best product)
  - **S6** ICT-2022 A-chain CE+OB 1.5R (FVG study; small-n, flagged)
  - **S7** OB-retest killzone 2R (ICT-XAU strategy C)
  - **S8** Unfiltered MSS+disp pure 1R base (frequency filler)
- **Win definition:** net R > 0 after spread (money win — the only
  definition spanning mixed exit geometries). Target-hit rates are
  reported per stream where the geometry defines them.
- **Portfolio mechanics (fixed before evaluation):** dedupe —
  same-direction entries within 2 candles across streams (or the same
  underlying candidate in several streams) collapse to one trade
  attributed to the highest-priority stream; priority modes `fixed`
  (S1>S2>…>S8) and `prob` (highest pooled target-2R meta
  probability). Concurrency variants: **(a)** max 1 open trade total;
  **(b)** max 2 concurrent with per-stream busy rules; **(c)**
  independent streams with a 2% concurrent-risk cap. Busy semantics
  match v8 (a trade occupies [entryTime, exitTime]).
- **Protocol:** v8's 6 expanding yearly folds (test 2021…2026), purge
  by label end, 70/30 fit/validation split. **All choices on
  validation only:** entry variant, meta taus (win + expectancy
  objectives), greedy pure2R stack, a per-fold **stream quality gate**
  (standalone validation expectancy > 0 with ≥5 trades, else the
  stream is excluded that fold), and the stack itself (subset ×
  concurrency × priority × per-stream tau variant; subsets must
  include a proven PF carrier S1/S3/S5 — predeclared from v8
  evidence). Selection uses robust criteria (Wilson lower-bound win,
  shrinkage expectancy expR·n/(n+50), PF margin above the 1.2 gate,
  parsimony tie-breaks) to limit winner's curse over ~10k validation
  configs. Test folds scored once per fold with frozen choices.
- **Frontier picks (per fold, validation-selected):** *quality* (max
  Wilson-LB win s.t. PF ≥ 1.2), *balanced* (max frequency s.t.
  PF ≥ 1.3, win ≥ 45%, shrinkage expR > 0.03 — the headline,
  closest-to-band-at-quality product), *maxfreq* (max frequency s.t.
  PF ≥ 1.15). Fallback rungs are recorded per fold in the JSON.
- **Paper gate (from the brief):** portfolio F spec is written if a
  stack clears **PF > 1.2 in the 150–200/yr band with ≥ 100 test
  trades**. A quality-only candidate gate (PF > 1.2, ≥ 100 trades at
  achievable frequency) is also recorded.

## Headline verdicts

- **150–200 trades/year: INFEASIBLE at 1h with these families.** The
  measured frequency ceiling — all 8 streams, meta filters off,
  widest concurrency — is **54.6 trades/year** (47.6–60.0/yr by test
  year). The constraint is candidate supply, not concurrency: spot
  MSS+disp candidates arrive at ~32/year (191 test candidates over
  6 years, median entry spacing 201 hours, only 3 consecutive
  temporal overlaps), S7 adds ~27/yr of mostly non-overlapping
  entries, S6 ~9/yr. Dedupe removes a further 52–121 signals per
  fold-year. No quality filter can raise frequency above the
  ceiling; every filter lowers it. The ~100/yr and ~300/yr reference
  bands are likewise infeasible (ceiling 54.6/yr).
- **Best selection-clean stack (balanced pick): 142 trades,
  23.8/yr, 48.6% win [41–57], PF 1.23, +0.120R, DD 14.9%,
  +17.2% at 1% risk.** Per-fold subsets varied ({S1,S6},
  {S1,S4,S5}, {S1,S5,S6,S8}, {S5,S8}, {S3,S5}, {S3,S5,S6}); S1 and
  S5 carry the profit (S1: 20 trades, 80% win, PF 3.63, +11.2R;
  S3: 8 trades, PF 2.64, +5.0R; S5 supplies frequency at ~breakeven:
  74 trades, PF 1.04, +2.0R).
- **Best fixed stack (predeclared subset, fold-tuned components):
  {S1,S5} — 142 trades, 23.8/yr, 48.6% win, PF 1.40, +0.207R,
  DD 11.1%, +32.5%.** The subset was chosen from v8 standalone
  evidence before v10 test scoring (semi-clean, like htfStack
  itself); per-fold subset selection cost ~0.17 PF versus the fixed
  stack (selection variance on 0.7–2.3y validation windows).
- **"Most trades winning" (>50% win):** achievable at ≤30/yr only
  with PF ≤ 1.14 ({S4,S5,S8}: 52.0% win, 30.0/yr, PF 1.14) or at
  ~5/yr with high PF (S1 standalone: 76.7% win, PF 2.95). At
  PF ≥ 1.2 the win rate caps at 48.6% for ≥20/yr stacks. **80% win
  in-band: not hit** (no in-band config exists); closest to 80
  anywhere remains S1 standalone at 76.7% (30 trades, 5.0/yr).
- **Paper gate: NOT cleared as stated** (in-band condition
  infeasible). The quality-only candidate gate **is** cleared by
  both the balanced pick (PF 1.23, 142 trades) and the fixed {S1,S5}
  stack (PF 1.40, 142 trades) — a portfolio F spec is written in
  PAPER-TRADING.md with the frequency shortfall stated prominently
  for the parent's decision.
- **S7 (OB-retest KZ) fails on spot:** standalone 29.4% win,
  PF 0.61, −0.295R over 160 trades (its GC result, PF 1.32 on 23
  trades, did not generalize). The validation stream gate excluded
  S7 in **every** fold using validation data alone — the gate works.
  S6 (A-chain CE+OB) transfers modestly: 48.1% win, PF 1.25,
  +0.128R, 54 trades (vs 76.9%/13tr on GC — the GC number was
  small-sample optimism; spot says ~48%).

## Frequency ceiling (the arithmetic)

| Test year | Signals (all streams) | Deduped away | Ceiling trades | Ceiling /yr | Validation ceiling /yr |
| --- | ---: | ---: | ---: | ---: | ---: |
| 2021 | 182 | 121 | 60 | 60.0 | 44.5 |
| 2022 | 154 | 92 | 59 | 59.0 | 68.7 |
| 2023 | 136 | 77 | 59 | 59.0 | 61.1 |
| 2024 | 139 | 85 | 53 | 52.9 | 54.3 |
| 2025 | 101 | 52 | 49 | 49.0 | 57.4 |
| 2026 | 115 | 69 | 46 | 47.6 | 49.6 |
| **Total / mean** | **827** | **496** | **326** | **54.6** | — |

Ceiling config: all 8 streams, meta taus = 0, concurrency (c).
Distinct-candidate supply is the binding constraint: 191 spot
MSS+disp test candidates over 5.97 years (32/yr) + S7's 207 signals
over 8 years (~26/yr standalone trades) + S6's 69 (~9/yr), minus
dedupe collisions (S1–S5/S8 share the same underlying candidates).
Concurrency caps almost never bind after dedupe (see ablation):
candidate entry spacing (median 201h) dwarfs the ≤24h holding
period, so variants (a)/(b)/(c) produce identical trades on the
tested stacks.

## Standalone streams (test 2021→2026, fold-tuned taus, own busy rule)

| Stream | Trades | /yr | Win (money) | Target-hit | PF | Exp (R) | Sum R | DD |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| S1 htfStack+metaMoney PARTIAL | 30 | 5.0 | 76.7% | 40.0% | 2.95 | +0.477 | +14.3 | 1.6% |
| S2 htfStack+metaMoney 1R | 31 | 5.2 | 74.2% | 67.7% | 2.43 | +0.385 | +12.0 | 2.1% |
| S3 htfStack pure 2R | 35 | 5.9 | 57.1% | 48.6% | 2.21 | +0.526 | +18.4 | 4.1% |
| S4 Champion-1R pooled meta | 130 | 21.8 | 54.6% | 52.3% | 1.07 | +0.033 | +4.3 | 18.0% |
| S5 Greedy pure2R filtersOnly | 136 | 22.8 | 44.1% | 38.2% | 1.38 | +0.212 | +28.8 | 9.8% |
| S6 A-chain CE+OB 1.5R | 54 | 9.1 | 48.1% | 40.7% | 1.25 | +0.128 | +6.9 | 10.0% |
| S7 OB-retest KZ 2R | 160 | 26.8 | 29.4% | 21.3% | 0.61 | −0.295 | −47.1 | 43.0% |
| S8 Unfiltered MSS+disp 1R | 180 | 30.2 | 52.8% | 50.6% | 1.00 | −0.002 | −0.4 | 23.7% |

S1–S3 replicate v8 exactly (76.7%/2.95, 67.7% target-hit @1R,
48.6% @2R) — engine replication check passed. S5 replicates v8's
filtersOnly (136 trades, PF 1.38). S4 on spot (PF 1.07) is far
weaker than its GC v4.1 form (68.8%/PF 1.75): the pooled-meta 1R
edge is GC-window-specific. S6 accounting: 143 chain FVGs → 69
signals (70 no CE touch within 12, 4 invalid). S7 accounting: 508
setups → 207 signals (281 no zone touch, 20 invalid).

## Frontier picks (validation-selected per fold)

| Pick | Trades | /yr | Win [95% CI] | PF | Exp (R) | DD | Return (1% risk) |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| quality | 133 | 22.3 | 50.4% [42–59] | 1.06 | +0.032 | 16.8% | +3.5% |
| **balanced (headline)** | **142** | **23.8** | **48.6% [41–57]** | **1.23** | **+0.120** | **14.9%** | **+17.2%** |
| maxfreq | 142 | 23.8 | 47.9% [40–56] | 1.20 | +0.103 | 18.0% | +14.5% |

Balanced per-stream contribution (attributed after dedupe):

| Stream | Trades | Win | PF | Sum R | Role |
| --- | ---: | ---: | ---: | ---: | --- |
| S1 | 20 | 80.0% | 3.63 | +11.2 | profit core |
| S3 | 8 | 62.5% | 2.64 | +5.0 | profit core |
| S5 | 74 | 37.8% | 1.04 | +2.0 | frequency filler (~breakeven in-stack) |
| S4 | 14 | 57.1% | 1.19 | +1.2 | marginal |
| S6 | 15 | 46.7% | 0.93 | −0.6 | noise |
| S8 | 11 | 45.5% | 0.72 | −1.8 | drag in-stack |

Balanced per-year stability (regime-dependent: 3 strong years, 3 weak):

| Year | Trades | Win | PF | Exp (R) | Sum R | DD | Return |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 2021 | 17 | 64.7% | 1.88 | +0.331 | +5.6 | 2.2% | +5.7% |
| 2022 | 34 | 58.8% | 1.84 | +0.343 | +11.6 | 4.0% | +12.0% |
| 2023 | 31 | 35.5% | 0.62 | −0.248 | −7.7 | 8.4% | −7.6% |
| 2024 | 29 | 41.4% | 0.95 | −0.031 | −0.9 | 9.8% | −1.1% |
| 2025 | 12 | 33.3% | 0.52 | −0.331 | −4.0 | 6.1% | −4.0% |
| 2026 | 19 | 57.9% | 2.51 | +0.645 | +12.2 | 4.1% | +12.8% |

Per-fold balanced picks (validation → test): fold 0 {S1,S6} (val
5tr — fallback rung, tiny validation window) test 17tr PF 1.88;
fold 1 {S1,S4,S5} test 34tr PF 1.84; fold 2 {S1,S5,S6,S8} test
31tr PF 0.62; fold 3 {S5,S8} test 29tr PF 0.95; fold 4 {S3,S5}
test 12tr PF 0.52; fold 5 {S3,S5,S6} test 19tr PF 2.51. Validation
PFs (1.39–2.29) systematically overstate test PFs — selection
optimism on short validation windows is the cost of per-fold subset
choice; the fixed-stack references below avoid it.

## Reference stacks (predeclared subsets, fold-tuned components)

| Stack | Trades | /yr | Win [95% CI] | PF | Exp (R) | DD | Return |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| **R6 {S1,S5} b/fixed** | **142** | **23.8** | **48.6% [41–57]** | **1.40** | **+0.207** | **11.1%** | **+32.5%** |
| R3 {S1,S3,S5} b/fixed | 143 | 24.0 | 48.3% [40–56] | 1.38 | +0.199 | 12.0% | +31.2% |
| R5 {S1,S2,S3,S5} b/prob | 143 | 24.0 | 48.3% [40–56] | 1.35 | +0.185 | 12.0% | +28.6% |
| R2 {S1,S5,S8} b/fixed | 179 | 30.0 | 48.0% [41–55] | 1.26 | +0.139 | 18.9% | +26.4% |
| R4 {S4,S5,S8} a/fixed | 179 | 30.0 | 52.0% [45–59] | 1.14 | +0.067 | 19.7% | +11.6% |
| R1 ALL8 b/fixed | 326 | 54.6 | 41.7% [36–47] | 0.84 | −0.100 | 44.3% | −29.5% |

Reference subsets were fixed before v10 test scoring from v8
standalone evidence (semi-clean in the htfStack sense); their taus
and greedy stacks are fold-tuned on validation only. R1 = the
frequency ceiling with quality filters on (taus at win objective):
54.6/yr is what "stack everything" yields, and it loses money
because S7+S8 drag dominates.

## Win-rate vs frequency frontier (test, descriptive)

| Config | /yr | Win | PF | Exp (R) | Trades | DD |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| S1 standalone | 5.0 | 76.7% | 2.95 | +0.477 | 30 | 1.6% |
| S2 standalone | 5.2 | 74.2% | 2.43 | +0.385 | 31 | 2.1% |
| S3 standalone | 5.9 | 57.1% | 2.21 | +0.526 | 35 | 4.1% |
| S6 standalone | 9.1 | 48.1% | 1.25 | +0.128 | 54 | 10.0% |
| S4 standalone | 21.8 | 54.6% | 1.07 | +0.033 | 130 | 18.0% |
| quality pick | 22.3 | 50.4% | 1.06 | +0.032 | 133 | 16.8% |
| S5 standalone | 22.8 | 44.1% | 1.38 | +0.212 | 136 | 9.8% |
| balanced pick | 23.8 | 48.6% | 1.23 | +0.120 | 142 | 14.9% |
| R6 {S1,S5} | 23.8 | 48.6% | 1.40 | +0.207 | 142 | 11.1% |
| R3 {S1,S3,S5} | 24.0 | 48.3% | 1.38 | +0.199 | 143 | 12.0% |
| R2 {S1,S5,S8} | 30.0 | 48.0% | 1.26 | +0.139 | 179 | 18.9% |
| R4 {S4,S5,S8} | 30.0 | 52.0% | 1.14 | +0.067 | 179 | 19.7% |
| S8 standalone | 30.2 | 52.8% | 1.00 | −0.002 | 180 | 23.7% |
| R1 ALL8 (ceiling) | 54.6 | 41.7% | 0.84 | −0.100 | 326 | 44.3% |

The frontier is a hard trade-off: win rate falls monotonically as
frequency rises past ~24/yr, and PF drops below 1.2 beyond ~30/yr.
There is no point on the frontier with >50% win, PF > 1.2, and
>10 trades/year simultaneously.

## Concurrency × priority ablation (test, descriptive)

For {S1,S5}, {S1,S3,S5} and {S1,S4,S5,S8}, all six combinations of
concurrency (a)/(b)/(c) × priority (fixed/prob) produce **identical
trades**. Two structural reasons: (1) dedupe clusters mostly share
one underlying candidate, so prob-priority ties on pRank and falls
back to fixed rank; (2) after dedupe, surviving entries are spaced
days apart (median candidate spacing 201h vs ≤24h holds), so
concurrency caps bind on ~0 trades (balanced pick: 2 concurrency
skips in 142 trades across 6 folds). Priority-by-probability only
matters for cross-candidate clusters (S6/S7 vs FVG streams), which
are rare. **Concurrency and priority are not levers at 1h; candidate
supply is.**

## Stream equity correlations (daily returns, standalone test curves)

|  | S1 | S2 | S3 | S4 | S5 | S6 | S7 | S8 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| S1 | 1.00 | 0.54 | 0.78 | 0.26 | 0.35 | 0.20 | −0.03 | 0.26 |
| S2 | 0.54 | 1.00 | 0.42 | 0.47 | 0.18 | 0.16 | 0.02 | 0.39 |
| S3 | 0.78 | 1.00 | 0.42 | 0.20 | 0.44 | 0.13 | −0.03 | 0.21 |
| S4 | 0.26 | 0.47 | 0.20 | 1.00 | 0.45 | 0.19 | 0.00 | 0.85 |
| S5 | 0.35 | 0.18 | 0.44 | 1.00 | 0.45 | 0.19 | 0.01 | 0.60 |
| S6 | 0.20 | 0.16 | 0.13 | 0.20 | 0.19 | 1.00 | 0.14 | 0.20 |
| S7 | −0.03 | 0.02 | −0.03 | 0.00 | 0.01 | 0.14 | 1.00 | −0.01 |
| S8 | 0.26 | 0.39 | 0.21 | 0.85 | 0.60 | 0.20 | −0.01 | 1.00 |

Correlations are mechanically inflated for same-candidate streams
(S4–S8 0.85: S4 is a meta-filtered subset of S8's candidates;
S1–S3 0.78: same candidates, different exits) and deflated by
sparsity (most days are flat for every stream). Streams are in the
market simultaneously on 257 of 486 active days (52.9%) — but after
dedupe those overlaps are mostly the same trade counted once, which
is why stacking adds so little frequency: the streams are largely
the same setups wearing different exit rules. S6 is the most
genuinely diversifying stream (correlations 0.13–0.20) because its
CE entries occur hours after the edge entries of the same FVGs.

## GC transfer check (spot-trained components → GC=F ≥ 2025-07-01, 1.47y)

| Stack | Trades | /yr | Win | PF | Exp (R) | DD |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| R6 {S1,S5} | 18 | 12.2 | 55.6% | 1.89 | +0.401 | 5.0% |
| R3 {S1,S3,S5} | 19 | 12.9 | 52.6% | 1.68 | +0.327 | 5.0% |
| R4 {S4,S5,S8} | 34 | 23.1 | 61.8% | 1.56 | +0.218 | 3.0% |
| R2 {S1,S5,S8} | 34 | 23.1 | 52.9% | 1.42 | +0.203 | 5.0% |
| Validation-picked ({S5}) | 16 | 10.9 | 43.8% | 1.59 | +0.321 | 5.6% |
| R1 ALL8 | 60 | 40.8 | 46.7% | 1.09 | +0.046 | 6.9% |

GC standalone streams in the transfer window: S1 5tr 100% win
+1.087R (PF ∞, no losses), S6 14tr 78.6% PF 4.99, S3 7tr PF 5.02,
S8 34tr 64.7% PF 1.77, S7 25tr PF 0.87 (still the weakest). The
stack transfers directionally (R6 PF 1.89 on GC vs 1.40 on spot)
but on 18 trades — consistent, not independent confirmation. GC
frequency is lower (12–23/yr for quality stacks) because the GC
window is short and GC candidate supply is thinner.

## Spread sensitivity (balanced pick, selection frozen at 0.30)

| Spread | PF | Exp (R) | Win |
| --- | ---: | ---: | ---: |
| 0.20 | 1.27 | +0.138 | 48.6% |
| 0.30 | 1.23 | +0.120 | 48.6% |
| 0.50 | 1.15 | +0.082 | 48.6% |

1h stacks are spread-robust (win rate is spread-invariant here
because few trades sit within 0.2 USD of breakeven; expectancy
falls ~0.04R from 0.30 → 0.50).

## What would have to be true for 150–200 trades/year

- Candidate supply would need to roughly **triple**: ~150 distinct
  post-dedupe setups/year at PF > 1.2 quality. The MSS+disp FVG
  family generates ~32/yr on spot 1h; all ICT-family additions
  (S6/S7) bring the ceiling to ~55/yr. No reweighting of these
  streams closes a 3× supply gap.
- A genuinely independent second edge family would be required —
  e.g., a 15m family with PF > 1.2 (v7/v9 found none; best 15m
  PF 1.15 at 0.11–0.40 trades/day), a different instrument family
  with its own edge (v5: token-gold labels are cost-dominated), or
  a non-ICT 1h family (mean-reversion/range families were tested in
  v2 on BTC and failed; untested on spot gold at 1h).
- Alternatively, accepting PF ≈ 1.0–1.15 buys ~30/yr at 52% win
  (R4/S8 territory) — still 5× short of the band. Frequency and
  quality trade off hard: 54.6/yr costs PF 0.84.

## Methodology notes

- Candidates: `engine/events-v8.mjs` (42-feature causal vectors,
  edge/q25 entries, zone stop +0.1 ATR, time stop 24) — identical
  to v8; S1–S5/S8 replicate v8 headline configs exactly. S6 uses
  `buildFvgContext` chain fields (sweep + MSS + displacement +
  leg-discount + OB overlap, CE entry ≤12, sweep-extreme stop,
  1.5R) with the v8 spread cost model (the original FVG study used
  GC futures costs 0.04%/side on GC — disclosed difference). S7
  uses `prepare()` + `generateSetups("C", killzone)` with
  `executeTrades`-equivalent zone-touch execution and spread costs
  (original: 0.04%/side). `prepare()` is causal (swings gated by
  confirmedAt); S6/S7 truncation-invariance is tested.
- Meta: pooled ensemble (GBDT + logistic + RF-200, Platt on
  validation) trained per fold on spot 1h + spot 15m + GC events;
  labels mP (partial money), m1R (1R money), t2R (2R target, ranking
  only). Test AUCs per fold in the JSON (t2R 0.38–0.71).
- Selection: ~10k validation configs per fold (subsets of
  gate-eligible streams containing a carrier × 3 concurrency × 2
  priority × 8 tau variants). Validation windows are 0.70–2.32y
  with 82–272 signals; fold 0's window is too small for subset
  selection (no config reached 30 validation trades; fallback rung
  used, disclosed in JSON).
- Frequency annualisation: validation trades / validation years;
  test trades / 5.97y test span. CIs are Wilson 95%. Return/DD at
  1% risk/trade, exit-order compounding, closed-trade equity.
- Dedupe clusters chain on the anchor entry (±2 candles from the
  first member); same-stream distinct candidates never dedupe.

## Honest caveats

- **The band is infeasible, and this report does not pretend
  otherwise.** The headline product (23.8/yr) is the closest
  quality-respecting point to Siddarth's target, not the target.
- **htfStack remains semi-clean** (v8 disclosure): S1–S3 components
  were predeclared from v6, the stack config added post-hoc in v8.
  Stacks containing S1/S3 inherit that status; forward paper
  evidence (portfolios D/E, live since 2026-12-20) is the clean
  confirmation path. Reference-stack subsets are likewise
  prior-evidence-informed (semi-clean); the balanced pick's subsets
  are fully validation-selected per fold.
- Per-fold subset selection overfits short validation windows
  (validation PFs 1.39–2.29 vs test 0.52–2.51). The fixed {S1,S5}
  stack's PF 1.40 should be read as the upper end of what stacking
  achieves, the balanced pick's 1.23 as the selection-clean
  estimate.
- S6's spot result (48.1%/54tr) supersedes its GC small-sample
  headline (76.9%/13tr) as the honest estimate. S7's spot failure
  (PF 0.61/160tr) supersedes its GC result (PF 1.32/23tr).
- Regime dependence is real: the balanced stack lost money in
  2023–2025 (PF 0.52–0.95) and made it in 2021/2022/2026. A
  3-year forward window could easily land in a weak regime.
- Dukascopy spot is a CFD mid feed; live spreads widen around news
  and rollovers beyond the flat 0.30 assumption. GC transfer uses
  the same spread model for comparability.
- 80% win was treated as a target to test honestly: geometries, win
  definitions, dedupe/concurrency rules and selection objectives
  were fixed before test scoring.

Reproduce: `node benchmark-v10.mjs` (candidate cache `/tmp/v8-cache.json`,
ICT-signal cache `/tmp/v10-cache.json`). Tests: `node test-v10.mjs`
(33/33; all prior suites pass, 603 total). Machine-readable results:
`model/benchmark-v10-results.json`.
