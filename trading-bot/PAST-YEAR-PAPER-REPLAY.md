# Past-Year Paper Replay — all portfolios (2025-12-20 → 2026-12-18)

> ## ⚠️ READ THIS FIRST — in-sample replay, NOT forward evidence
> The frozen models used here (paper-meta-model v1/v2, the STACK-F greedy set, and VOL4's v11-chosen config) were trained/selected on data that **includes this replay window**. Replay results are therefore **optimistic / in-sample** and must not be read as proof any strategy works going forward. The real Gate-2 test is the live forward paper run started **2026-12-20** (`PAPER-TRADING.md`), which only trades signals after that timestamp. This replay exists for immediate decision support (esp. the G wiring choice) while forward evidence accumulates. Paper only — no real orders, no profit promise, not financial advice.

## Window & method

- Replay window: **2025-12-21T23:00:00.000Z → 2026-12-18T22:59:56.000Z** (last candle opens 2026-12-18T21:59:56.000Z); **5621 hourly GC=F candles** in window (10966 in full series; context warm-up from Jan 2025). Window length ≈ 11.89 months.
- A–F,H run through the exact live engine (`engine/paper-forward.mjs`: createState + HTF/F/H migrations at the window start + processNewCandles) with frozen models v1 (tau 0.40), v2 (mP/m1R tau 0.55) and `model/paper-stack-f.json` (S5 filters {htfCombo}). $10,000 paper each, 1% risk/trade compounding, costR = 0.30/stopDist, entries fill next candle open, SL-first barriers, time stop 24.
- **G-CANDIDATE** = STACK-F's S1+S5 streams plus a VOL4 stream (v11 VOL-COMPRESS-4h, config VOLCOMP_pct0.3_2R) under v11 stack mechanics (priority S1>S5>VOL4, dedupe 2 candles/2h, concurrency (b) max 2). Interpretation of VOL4 is stated in the G section.
- Entries count only when the signal touch/decision candle closes inside the window; setups may form before it. Trades open at window end are marked at the last close and excluded from win rate/PF. Deterministic: re-running reproduces `model/past-year-paper-replay.json` byte-for-byte. Live paper state/log hash-verified untouched (see Verification).

## Headline (in-sample replay)

| Portfolio | Signals | Trades (closed) | Won / Lost | Win % | PF | Sum R | Equity (realized) | Equity (marked) | Max DD | Trades/mo |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| A · CHAMPION-1R | 39 | 22 | 17 / 5 | 77.3% | 3.3178 | 11.6847 | $11227.4 | $11227.4 | 1.03% | 1.85 |
| B · PARTIAL-12 | 39 | 24 | 18 / 6 | 75.0% | 3.0786 | 12.6201 | $11328.22 | $11328.22 | 2.02% | 2.02 |
| C · PURE-2R | 39 | 22 | 10 / 12 | 45.5% | 1.6866 | 8.0789 | $10814 | $10814 | 5.63% | 1.85 |
| D · HTF-PARTIAL | 39 | 3 | 2 / 1 | 66.7% | 2.9681 | 1.9825 | $10197.45 | $10197.45 | 1.01% | 0.25 |
| E · HTF-1R | 39 | 3 | 2 / 1 | 66.7% | 1.9754 | 0.9825 | $10097.23 | $10097.23 | 1.01% | 0.25 |
| F · STACK-F (R6) | 78 | 7 | 5 / 2 | 71.4% | 5.5275 | 7.3296 | $10751.07 | $10751.07 | 1.61% | 0.59 |
| H · HTF-H1 | 39 | 3 | 2 / 1 | 66.7% | 4.2219 | 3.2454 | $10324.73 | $10324.73 | 1.01% | 0.25 |
| G · G-CANDIDATE (R6+VOL4) | 154 | 55 | 23 / 32 | 41.8% | 1.3137 | 9.4974 | $10939.51 | $10939.51 | 8.79% | 4.63 |

Signals = decisions in window (taken + skipped with reasons; F/G count per stream over a shared candidate pool — see per-portfolio sections). Win = net R > 0 after costs (partial portfolios: money-win after the partial structure). Trades/mo uses closed trades over the 11.89-month window.

## G verdict — does this replay support wiring G?

**Replay supports wiring G (with the in-sample caveat).** G clears the pre-stated replay bar (>= 30 closed trades, PF >= 1.2, sum R above F's): 55 trades, PF 1.3137, 9.4974R vs F's 7.3296R — i.e. in this window VOL4 added frequency without diluting total profit. Two honest qualifications: (1) G's PF (1.3137) is far below F's replay PF (5.5275 on only 7 trades) — VOL4 dilutes per-trade quality while adding total R and evidence speed; (2) VOL4 standalone here is thin (PF 1.0756, 48 trades) and produced no signals before 2026-04-17 (no volatility-compression regime in Dec 2025–Apr 2026 gold), so its contribution is regime-dependent. Wiring G would start its forward Gate-2 clock alongside F; the replay alone does not prove the edge (see OOS column).

- G vs F head-to-head (same window, same costs): G 55 trades, 41.8% win, PF 1.3137, 9.4974R, $10939.51 vs F 7 trades, 71.4% win, PF 5.5275, 7.3296R, $10751.07.
- VOL4 standalone in this replay (own busy rule): 48 trades, 37.5% win, PF 1.0756, 2.1678R. Its honest walk-forward record (v11 spot) is weak standalone (headline PF 0.89; gate-relaxed PF 1.10) — the v11 stack gain (R6 PF 1.40 → R6+VOL4 PF 1.29 at 2× frequency) came with a PF *decrease* traded for frequency.
- Caveat that overrides everything above: this replay is in-sample for every component of G. A supportive replay is necessary-but-not-sufficient for wiring; the walk-forward OOS column below is the evidence tier to trust, and forward paper (Gate 2) is the decider.

## Honest comparison: walk-forward out-of-sample references

| Portfolio | Replay (in-sample, this doc) | Walk-forward OOS reference | Source |
|---|---|---|---|
| A · CHAMPION-1R | 77.3% win, 22 trades, PF 3.3178, 11.6847R | 68.8% win, 32 trades, PF 1.75, +0.255R | BENCHMARK-V4 (GC purged walk-forward) |
| B · PARTIAL-12 | 75.0% win, 24 trades, PF 3.0786, 12.6201R | 63.2% money-win, 38 trades, PF 1.24, +0.100R | BENCHMARK-V6 protocol B (descriptive) |
| C · PURE-2R | 45.5% win, 22 trades, PF 1.6866, 8.0789R | 40.9% target-hit, 22 trades, PF 1.17, +0.111R | BENCHMARK-V6 protocol B |
| D · HTF-PARTIAL | 66.7% win, 3 trades, PF 2.9681, 1.9825R | 76.7% money-win, 30 trades, PF 2.95, +0.477R | BENCHMARK-V8 spot (semi-clean) |
| E · HTF-1R | 66.7% win, 3 trades, PF 1.9754, 0.9825R | 67.7% win, 31 trades, PF 2.43, +0.385R | BENCHMARK-V8 spot (semi-clean) |
| F · STACK-F (R6) | 71.4% win, 7 trades, PF 5.5275, 7.3296R | 48.6% win, 142 trades, PF 1.40, +0.207R | BENCHMARK-V10 spot R6 (semi-clean subset; selection-clean PF 1.23) |
| H · HTF-H1 | 66.7% win, 3 trades, PF 4.2219, 3.2454R | 76.5% money-win, 34 trades, PF 3.43, +0.598R | BENCHMARK-V12 spot H1 (semi-clean geometry; selection-clean 71.1%/PF 2.87) |
| G · G-CANDIDATE (R6+VOL4) | 41.8% win, 55 trades, PF 1.3137, 9.4974R | 44.9% win, 285 trades, PF 1.29, +0.161R, 47.8/yr | BENCHMARK-V11 spot R6+VOL4 walk-forward (per-fold gated VOL4) |

Protocol differences (all portfolios): OOS numbers come from purged walk-forward folds with per-fold retraining and validation-only threshold/filter selection on spot XAUUSD (D/E/F/H/G) or GC (A/B/C); this replay uses single frozen all-data models on GC=F over one 12-month window. Where replay and OOS disagree, trust the OOS column. Live forward paper (started 2026-12-20) is the next tier after OOS.

## Monthly equity path (realized equity at month end, by exit month)

| Exit month (UTC) | A | B | C | D | E | F | H | G |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| 2025-12 | $10197.53 | $10297.95 | $10400.5 | $10000 | $10000 | $10000 | $10000 | $10000 |
| 2026-01 | $10502.52 | $10605.61 | $11032.93 | $10149.59 | $10099.59 | $10149.59 | $10219.59 | $10149.59 |
| 2026-02 | $10396.74 | $10498.79 | $10921.8 | $10149.59 | $10099.59 | $10149.59 | $10219.59 | $10149.59 |
| 2026-03 | $10495.45 | $10597 | $10914.13 | $10047.36 | $9997.86 | $10047.36 | $10116.65 | $10047.36 |
| 2026-04 | $10495.45 | $10597 | $10914.13 | $10047.36 | $9997.86 | $10047.36 | $10116.65 | $10452.98 |
| 2026-05 | $10599.79 | $10807.34 | $10847.37 | $10047.36 | $9997.86 | $9985.91 | $10116.65 | $10585.12 |
| 2026-06 | $10811 | $11022.41 | $11063.66 | $10197.45 | $10097.23 | $10135.08 | $10324.73 | $10741.37 |
| 2026-07 | $10702.3 | $10965.18 | $10841.67 | $10197.45 | $10097.23 | $10135.08 | $10324.73 | $10882.76 |
| 2026-08 | $11235.65 | $11286.17 | $10932.33 | $10197.45 | $10097.23 | $10336.54 | $10324.73 | $10314.96 |
| 2026-09 | $11232.72 | $11227.62 | $10713.03 | $10197.45 | $10097.23 | $10542.39 | $10324.73 | $10149.41 |
| 2026-10 | $11232.72 | $11227.62 | $10713.03 | $10197.45 | $10097.23 | $10542.39 | $10324.73 | $10417.14 |
| 2026-11 | $11342.74 | $11393.73 | $10925.09 | $10197.45 | $10097.23 | $10751.07 | $10324.73 | $10939.51 |
| 2026-12 | $11227.4 | $11328.22 | $10814 | $10197.45 | $10097.23 | $10751.07 | $10324.73 | $10939.51 |

Columns A–H,G in order: A · CHAMPION-1R; B · PARTIAL-12; C · PURE-2R; D · HTF-PARTIAL; E · HTF-1R; F · STACK-F (R6); H · HTF-H1; G · G-CANDIDATE (R6+VOL4). Months with no exits carry the prior equity. Per-month trades/wins/sum R are in `model/past-year-paper-replay.json`.

## Portfolios in detail

### A · CHAMPION-1R

- Signals seen: **39** · took (entries filled): **22** · skipped: invalid-entry: 1, no-touch-expiry: 8, meta<tau: 8
- Closed: **22** · won **17** / lost **5** · win rate **77.3%** · target-hit 77.3% · PF **3.3178** · expectancy **0.5311R** · sum **11.6847R** · max DD 1.03% · 1.85 trades/mo
- Equity: $10,000 → **$11227.4** realized (12.27%)

| Entry (IST) | Dir | Stream | Entry | Stop | Target | Exit (IST) | Exit reason | R (net) | Equity after |
|---|---|---|---:|---:|---:|---|---|---:|---:|
| 2025-12-24 20:00 IST | short | — | 4516.1 | 4536.63 | 4495.57 | 2025-12-24 20:00 IST | target | 0.9854 | $10098.54 |
| 2025-12-29 08:30 IST | short | — | 4536.5 | 4551.7 | 4521.3 | 2025-12-29 11:30 IST | target | 0.9803 | $10197.53 |
| 2026-01-07 09:30 IST | short | — | 4485.6 | 4494.81 | 4476.39 | 2026-01-07 09:30 IST | target | 0.9674 | $10296.18 |
| 2026-01-28 05:30 IST | long | — | 5169.3 | 5095.28 | 5243.32 | 2026-01-28 09:30 IST | target | 0.9959 | $10398.73 |
| 2026-01-29 23:30 IST | short | — | 5364 | 5527.44 | 5200.56 | 2026-01-30 07:30 IST | target | 0.9982 | $10502.52 |
| 2026-02-26 05:30 IST | short | — | 5179.1 | 5220.45 | 5137.75 | 2026-02-26 10:30 IST | stop | -1.0073 | $10396.74 |
| 2026-03-03 06:30 IST | short | — | 5364.9 | 5399.98 | 5329.82 | 2026-03-03 10:30 IST | target | 0.9914 | $10499.82 |
| 2026-03-09 07:30 IST | short | — | 5076.4 | 5117.5 | 5035.3 | 2026-03-09 10:30 IST | stop | -1.0073 | $10394.05 |
| 2026-03-31 09:30 IST | long | — | 4585.9 | 4573.63 | 4598.17 | 2026-03-31 10:30 IST | target | 0.9756 | $10495.45 |
| 2026-05-27 18:30 IST | short | — | 4468.8 | 4520.14 | 4417.46 | 2026-05-28 08:30 IST | target | 0.9942 | $10599.79 |
| 2026-06-18 06:30 IST | short | — | 4329.5 | 4378.43 | 4280.57 | 2026-06-18 14:30 IST | target | 0.9939 | $10705.14 |
| 2026-06-30 14:30 IST | long | — | 4029 | 4002.12 | 4055.88 | 2026-06-30 19:30 IST | target | 0.9888 | $10811 |
| 2026-07-08 17:30 IST | short | — | 4072.2 | 4127.56 | 4016.84 | 2026-07-09 17:30 IST | stop | -1.0054 | $10702.3 |
| 2026-08-06 23:30 IST | short | — | 4306 | 4321.09 | 4290.91 | 2026-08-07 05:30 IST | target | 0.9801 | $10807.2 |
| 2026-08-11 17:30 IST | short | — | 4446.2 | 4465.09 | 4427.31 | 2026-08-11 23:30 IST | target | 0.9841 | $10913.55 |
| 2026-08-17 08:30 IST | long | — | 4450.2 | 4440.27 | 4460.13 | 2026-08-17 11:30 IST | target | 0.9698 | $11019.39 |
| 2026-08-20 22:30 IST | long | — | 4566.7 | 4542.33 | 4591.07 | 2026-08-21 06:30 IST | target | 0.9877 | $11128.23 |
| 2026-08-28 17:30 IST | long | — | 4645.6 | 4636.95 | 4654.25 | 2026-08-28 17:30 IST | target | 0.9653 | $11235.65 |
| 2026-09-17 06:30 IST | short | — | 4318.4 | 4385.9 | 4250.9 | 2026-09-17 16:30 IST | stop | -1.0044 | $11122.79 |
| 2026-09-30 07:30 IST | long | — | 4205.4 | 4179.78 | 4231.02 | 2026-09-30 12:30 IST | target | 0.9883 | $11232.72 |
| 2026-11-09 13:30 IST | long | — | 4094.9 | 4080.29 | 4109.51 | 2026-11-09 15:30 IST | target | 0.9795 | $11342.74 |
| 2026-12-18 04:30 IST | long | — | 3716.4 | 3698.56 | 3734.24 | 2026-12-18 07:30 IST | stop | -1.0168 | $11227.4 |

### B · PARTIAL-12

- Signals seen: **39** · took (entries filled): **24** · skipped: invalid-entry: 2, no-touch-expiry: 13
- Closed: **24** · won **18** / lost **6** · win rate **75.0%** · target-hit 41.7% · PF **3.0786** · expectancy **0.5258R** · sum **12.6201R** · max DD 2.02% · 2.02 trades/mo
- Equity: $10,000 → **$11328.22** realized (13.28%)

| Entry (IST) | Dir | Stream | Entry | Stop | Target | Exit (IST) | Exit reason | R (net) | Equity after |
|---|---|---|---:|---:|---:|---|---|---:|---:|
| 2025-12-24 20:00 IST | short | — | 4516.1 | 4536.63 | 4475.05 | 2025-12-24 21:00 IST | target (partial taken) | 1.4854 | $10148.54 |
| 2025-12-29 09:30 IST | short | — | 4540.8 | 4551.62 | 4519.15 | 2025-12-29 11:30 IST | target (partial taken) | 1.4723 | $10297.95 |
| 2026-01-07 09:30 IST | short | — | 4485.6 | 4494.81 | 4467.19 | 2026-01-07 10:30 IST | target (partial taken) | 1.4674 | $10449.07 |
| 2026-01-29 23:30 IST | short | — | 5364 | 5527.44 | 5037.12 | 2026-01-30 14:30 IST | target (partial taken) | 1.4982 | $10605.61 |
| 2026-02-26 05:30 IST | short | — | 5179.1 | 5220.45 | 5096.39 | 2026-02-26 10:30 IST | stop | -1.0073 | $10498.79 |
| 2026-03-03 06:30 IST | short | — | 5364.9 | 5399.98 | 5294.75 | 2026-03-03 11:30 IST | target (partial taken) | 1.4914 | $10655.37 |
| 2026-03-09 08:30 IST | short | — | 5101.3 | 5117.53 | 5068.84 | 2026-03-09 10:30 IST | stop | -1.0185 | $10546.85 |
| 2026-03-31 09:30 IST | long | — | 4585.9 | 4573.63 | 4610.44 | 2026-03-31 11:30 IST | be-stop (partial taken) | 0.4756 | $10597 |
| 2026-05-11 22:30 IST | long | — | 4726 | 4707.91 | 4762.18 | 2026-05-12 03:30 IST | target (partial taken) | 1.4834 | $10754.2 |
| 2026-05-27 18:30 IST | short | — | 4468.8 | 4520.14 | 4366.12 | 2026-05-28 18:30 IST | be-stop (partial taken) | 0.4942 | $10807.34 |
| 2026-06-18 06:30 IST | short | — | 4329.5 | 4378.43 | 4231.65 | 2026-06-19 00:30 IST | target (partial taken) | 1.4939 | $10968.79 |
| 2026-06-30 14:30 IST | long | — | 4029 | 4002.12 | 4082.77 | 2026-07-01 01:30 IST | be-stop (partial taken) | 0.4888 | $11022.41 |
| 2026-07-01 22:30 IST | long | — | 4085.2 | 4045.48 | 4164.64 | 2026-07-02 01:30 IST | stop | -1.0076 | $10911.35 |
| 2026-07-08 18:30 IST | short | — | 4082.5 | 4127.61 | 3992.28 | 2026-07-08 22:30 IST | be-stop (partial taken) | 0.4933 | $10965.18 |
| 2026-08-06 23:30 IST | short | — | 4306 | 4321.09 | 4275.81 | 2026-08-07 06:30 IST | be-stop (partial taken) | 0.4801 | $11017.83 |
| 2026-08-11 17:30 IST | short | — | 4446.2 | 4465.09 | 4408.42 | 2026-08-12 06:30 IST | be-stop (partial taken) | 0.4841 | $11071.17 |
| 2026-08-17 08:30 IST | long | — | 4450.2 | 4440.27 | 4470.05 | 2026-08-17 13:30 IST | be-stop (partial taken) | 0.4698 | $11123.18 |
| 2026-08-28 17:30 IST | long | — | 4645.6 | 4636.95 | 4662.89 | 2026-08-28 18:30 IST | target (partial taken) | 1.4653 | $11286.17 |
| 2026-09-01 17:30 IST | short | — | 4422.8 | 4462.47 | 4343.45 | 2026-09-01 19:30 IST | be-stop (partial taken) | 0.4924 | $11341.75 |
| 2026-09-17 07:30 IST | short | — | 4338.2 | 4385.99 | 4242.62 | 2026-09-17 16:30 IST | stop | -1.0063 | $11227.62 |
| 2026-11-09 13:30 IST | long | — | 4094.9 | 4080.29 | 4124.12 | 2026-11-09 17:30 IST | target (partial taken) | 1.4795 | $11393.73 |
| 2026-12-02 01:30 IST | short | — | 3641.8 | 3654.44 | 3616.52 | 2026-12-02 05:30 IST | target (partial taken) | 1.4763 | $11561.93 |
| 2026-12-04 19:30 IST | short | — | 3733.5 | 3753.71 | 3693.07 | 2026-12-04 19:30 IST | stop | -1.0148 | $11444.59 |
| 2026-12-18 04:30 IST | long | — | 3716.4 | 3698.56 | 3752.08 | 2026-12-18 07:30 IST | stop | -1.0168 | $11328.22 |

### C · PURE-2R

- Signals seen: **39** · took (entries filled): **22** · skipped: invalid-entry: 1, no-touch-expiry: 8, meta<tau: 8
- Closed: **22** · won **10** / lost **12** · win rate **45.5%** · target-hit 45.5% · PF **1.6866** · expectancy **0.3672R** · sum **8.0789R** · max DD 5.63% · 1.85 trades/mo
- Equity: $10,000 → **$10814** realized (8.14%)

| Entry (IST) | Dir | Stream | Entry | Stop | Target | Exit (IST) | Exit reason | R (net) | Equity after |
|---|---|---|---:|---:|---:|---|---|---:|---:|
| 2025-12-24 20:00 IST | short | — | 4516.1 | 4536.63 | 4475.05 | 2025-12-24 21:00 IST | target | 1.9854 | $10198.54 |
| 2025-12-29 08:30 IST | short | — | 4536.5 | 4551.7 | 4506.1 | 2025-12-29 11:30 IST | target | 1.9803 | $10400.5 |
| 2026-01-07 09:30 IST | short | — | 4485.6 | 4494.81 | 4467.19 | 2026-01-07 10:30 IST | target | 1.9674 | $10605.12 |
| 2026-01-28 05:30 IST | long | — | 5169.3 | 5095.28 | 5317.33 | 2026-01-28 13:30 IST | target | 1.9959 | $10816.79 |
| 2026-01-29 23:30 IST | short | — | 5364 | 5527.44 | 5037.12 | 2026-01-30 14:30 IST | target | 1.9982 | $11032.93 |
| 2026-02-26 05:30 IST | short | — | 5179.1 | 5220.45 | 5096.39 | 2026-02-26 10:30 IST | stop | -1.0073 | $10921.8 |
| 2026-03-03 06:30 IST | short | — | 5364.9 | 5399.98 | 5294.75 | 2026-03-03 11:30 IST | target | 1.9914 | $11139.3 |
| 2026-03-09 07:30 IST | short | — | 5076.4 | 5117.5 | 4994.2 | 2026-03-09 10:30 IST | stop | -1.0073 | $11027.09 |
| 2026-03-31 09:30 IST | long | — | 4585.9 | 4573.63 | 4610.44 | 2026-03-31 12:30 IST | stop | -1.0244 | $10914.13 |
| 2026-05-27 18:30 IST | short | — | 4468.8 | 4520.14 | 4366.12 | 2026-05-28 19:30 IST | time | -0.6116 | $10847.37 |
| 2026-06-18 06:30 IST | short | — | 4329.5 | 4378.43 | 4231.65 | 2026-06-19 00:30 IST | target | 1.9939 | $11063.66 |
| 2026-06-30 14:30 IST | long | — | 4029 | 4002.12 | 4082.77 | 2026-07-01 06:30 IST | stop | -1.0112 | $10951.78 |
| 2026-07-08 17:30 IST | short | — | 4072.2 | 4127.56 | 3961.47 | 2026-07-09 17:30 IST | stop | -1.0054 | $10841.67 |
| 2026-08-06 23:30 IST | short | — | 4306 | 4321.09 | 4275.81 | 2026-08-07 08:30 IST | stop | -1.0199 | $10731.1 |
| 2026-08-11 17:30 IST | short | — | 4446.2 | 4465.09 | 4408.42 | 2026-08-12 07:30 IST | stop | -1.0159 | $10622.09 |
| 2026-08-17 08:30 IST | long | — | 4450.2 | 4440.27 | 4470.05 | 2026-08-17 17:30 IST | stop | -1.0302 | $10512.66 |
| 2026-08-20 22:30 IST | long | — | 4566.7 | 4542.33 | 4615.45 | 2026-08-21 11:30 IST | target | 1.9877 | $10721.61 |
| 2026-08-28 17:30 IST | long | — | 4645.6 | 4636.95 | 4662.89 | 2026-08-28 18:30 IST | target | 1.9653 | $10932.33 |
| 2026-09-17 06:30 IST | short | — | 4318.4 | 4385.9 | 4183.4 | 2026-09-17 16:30 IST | stop | -1.0044 | $10822.52 |
| 2026-09-30 07:30 IST | long | — | 4205.4 | 4179.78 | 4256.64 | 2026-09-30 22:30 IST | stop | -1.0117 | $10713.03 |
| 2026-11-09 13:30 IST | long | — | 4094.9 | 4080.29 | 4124.12 | 2026-11-09 17:30 IST | target | 1.9795 | $10925.09 |
| 2026-12-18 04:30 IST | long | — | 3716.4 | 3698.56 | 3752.08 | 2026-12-18 07:30 IST | stop | -1.0168 | $10814 |

### D · HTF-PARTIAL

- Signals seen: **39** · took (entries filled): **3** · skipped: htf-stack: 24, no-touch-expiry: 8, metaMoney<tau: 4
- Closed: **3** · won **2** / lost **1** · win rate **66.7%** · target-hit 66.7% · PF **2.9681** · expectancy **0.6608R** · sum **1.9825R** · max DD 1.01% · 0.25 trades/mo
- Equity: $10,000 → **$10197.45** realized (1.97%)

| Entry (IST) | Dir | Stream | Entry | Stop | Target | Exit (IST) | Exit reason | R (net) | Equity after |
|---|---|---|---:|---:|---:|---|---|---:|---:|
| 2026-01-28 05:30 IST | long | — | 5169.3 | 5095.28 | 5317.33 | 2026-01-28 13:30 IST | target (partial taken) | 1.4959 | $10149.59 |
| 2026-03-09 07:30 IST | short | — | 5076.4 | 5117.5 | 4994.2 | 2026-03-09 10:30 IST | stop | -1.0073 | $10047.36 |
| 2026-06-18 06:30 IST | short | — | 4329.5 | 4378.43 | 4231.65 | 2026-06-19 00:30 IST | target (partial taken) | 1.4939 | $10197.45 |

### E · HTF-1R

- Signals seen: **39** · took (entries filled): **3** · skipped: htf-stack: 24, no-touch-expiry: 8, metaMoney<tau: 4
- Closed: **3** · won **2** / lost **1** · win rate **66.7%** · target-hit 66.7% · PF **1.9754** · expectancy **0.3275R** · sum **0.9825R** · max DD 1.01% · 0.25 trades/mo
- Equity: $10,000 → **$10097.23** realized (0.97%)

| Entry (IST) | Dir | Stream | Entry | Stop | Target | Exit (IST) | Exit reason | R (net) | Equity after |
|---|---|---|---:|---:|---:|---|---|---:|---:|
| 2026-01-28 05:30 IST | long | — | 5169.3 | 5095.28 | 5243.32 | 2026-01-28 09:30 IST | target | 0.9959 | $10099.59 |
| 2026-03-09 07:30 IST | short | — | 5076.4 | 5117.5 | 5035.3 | 2026-03-09 10:30 IST | stop | -1.0073 | $9997.86 |
| 2026-06-18 06:30 IST | short | — | 4329.5 | 4378.43 | 4280.57 | 2026-06-18 14:30 IST | target | 0.9939 | $10097.23 |

### F · STACK-F (R6)

- Signals seen: **78** · took (entries filled): **7** · skipped: htf-stack: 24, s5-filter: 24, dedupe-s1: 3, no-touch-expiry: 16, metaMoney<tau: 4
- Closed: **7** · won **5** / lost **2** · win rate **71.4%** · target-hit 71.4% · PF **5.5275** · expectancy **1.0471R** · sum **7.3296R** · max DD 1.61% · 0.59 trades/mo
- Equity: $10,000 → **$10751.07** realized (7.51%)
- Per-stream (closed): S1: 3 trades, 2 wins, PF 2.9681, 1.9825R · S5: 4 trades, 3 wins, PF 9.7428, 5.3471R
- Per-stream signals: S1: seen 39, took 3, skipped {htf-stack: 24, no-touch-expiry: 8, metaMoney<tau: 4} · S5: seen 39, took 4, skipped {s5-filter: 24, dedupe-s1: 3, no-touch-expiry: 8}

| Entry (IST) | Dir | Stream | Entry | Stop | Target | Exit (IST) | Exit reason | R (net) | Equity after |
|---|---|---|---:|---:|---:|---|---|---:|---:|
| 2026-01-28 05:30 IST | long | S1 | 5169.3 | 5095.28 | 5317.33 | 2026-01-28 13:30 IST | target (partial taken) | 1.4959 | $10149.59 |
| 2026-03-09 07:30 IST | short | S1 | 5076.4 | 5117.5 | 4994.2 | 2026-03-09 10:30 IST | stop | -1.0073 | $10047.36 |
| 2026-05-27 18:30 IST | short | S5 | 4468.8 | 4520.14 | 4366.12 | 2026-05-28 19:30 IST | time | -0.6116 | $9985.91 |
| 2026-06-18 06:30 IST | short | S1 | 4329.5 | 4378.43 | 4231.65 | 2026-06-19 00:30 IST | target (partial taken) | 1.4939 | $10135.08 |
| 2026-08-20 22:30 IST | long | S5 | 4566.7 | 4542.33 | 4615.45 | 2026-08-21 11:30 IST | target | 1.9877 | $10336.54 |
| 2026-09-01 16:30 IST | short | S5 | 4427.2 | 4462.51 | 4356.58 | 2026-09-02 06:30 IST | target | 1.9915 | $10542.39 |
| 2026-11-09 13:30 IST | long | S5 | 4094.9 | 4080.29 | 4124.12 | 2026-11-09 17:30 IST | target | 1.9795 | $10751.07 |

### H · HTF-H1

- Signals seen: **39** · took (entries filled): **3** · skipped: htf-stack: 24, no-touch-expiry: 8, metaMoney<tau: 4
- Closed: **3** · won **2** / lost **1** · win rate **66.7%** · target-hit 33.3% · PF **4.2219** · expectancy **1.0818R** · sum **3.2454R** · max DD 1.01% · 0.25 trades/mo
- Equity: $10,000 → **$10324.73** realized (3.25%)

| Entry (IST) | Dir | Stream | Entry | Stop | Target | Exit (IST) | Exit reason | R (net) | Equity after |
|---|---|---|---:|---:|---:|---|---|---:|---:|
| 2026-01-28 05:30 IST | long | — | 5169.3 | 5095.28 | 5391.35 | 2026-01-29 01:30 IST | target (partial taken) | 2.1959 | $10219.59 |
| 2026-03-09 07:30 IST | short | — | 5076.4 | 5117.5 | 4953.09 | 2026-03-09 10:30 IST | stop | -1.0073 | $10116.65 |
| 2026-06-18 06:30 IST | short | — | 4329.5 | 4378.43 | 4182.72 | 2026-06-19 07:30 IST | time (partial taken) | 2.0568 | $10324.73 |

### G · G-CANDIDATE (R6+VOL4)

- VOL4 interpretation: VOLCOMP_pct0.3_2R: NR7/inside-chain compression with ATR14 percentile (trailing 500) < 0.3; first 4h close beyond compression range within 6 bars enters next 4h open; stop beyond opposite range edge + 0.1 ATR; skip risk > 2 ATR; pure 2R; time stop 12 4h bars; outcomes via v11 bracketSpread on GC 4h aggregation (complete UTC buckets). Config = v11 transfer/modal choice; v11's per-fold gated stack used pct0.3_2R in folds 2-4 (stack-eligible) — a single frozen config is the forward-paper interpretation.
- Signals seen: **154** · took (entries filled): **55** · skipped: none
- Closed: **55** · won **23** / lost **32** · win rate **41.8%** · target-hit 34.5% · PF **1.3137** · expectancy **0.1727R** · sum **9.4974R** · max DD 8.79% · 4.63 trades/mo
- Equity: $10,000 → **$10939.51** realized (9.4%)
- Per-stream (closed): S1: 3 trades, 2 wins, PF 2.9681, 1.9825R · S5: 4 trades, 3 wins, PF 9.7428, 5.3471R · VOL4: 48 trades, 18 wins, PF 1.0756, 2.1678R
- Per-stream signals: S1: seen 39, took —, skipped {htf-stack: 24, no-touch-expiry: 8, metaMoney<tau: 4} · S5: seen 39, took —, skipped {s5-filter: 24, no-touch-expiry: 8, dedupe: 3} · VOL4: seen 76, took —, skipped {stream-busy: 28}

| Entry (IST) | Dir | Stream | Entry | Stop | Target | Exit (IST) | Exit reason | R (net) | Equity after |
|---|---|---|---:|---:|---:|---|---|---:|---:|
| 2026-01-28 05:30 IST | long | S1 | 5169.3 | 5095.28 | 5317.33 | 2026-01-28 13:30 IST | target (partial taken) | 1.4959 | $10149.59 |
| 2026-03-09 07:30 IST | short | S1 | 5076.4 | 5117.5 | 4994.2 | 2026-03-09 10:30 IST | stop | -1.0073 | $10047.36 |
| 2026-04-17 05:30 IST | short | VOL4 | 4812 | 4848.5 | 4739 | 2026-04-17 17:30 IST | stop | -1.0082 | $9946.06 |
| 2026-04-20 21:30 IST | short | VOL4 | 4819.8 | 4900.4 | 4658.59 | 2026-04-23 09:30 IST | time | 1.0347 | $10048.97 |
| 2026-04-27 13:30 IST | short | VOL4 | 4728.4 | 4751.22 | 4682.75 | 2026-04-27 17:30 IST | target | 1.9869 | $10248.63 |
| 2026-04-27 21:30 IST | short | VOL4 | 4684.6 | 4734.09 | 4585.63 | 2026-04-28 13:30 IST | target | 1.9939 | $10452.98 |
| 2026-05-01 13:30 IST | short | VOL4 | 4589.7 | 4644.43 | 4480.24 | 2026-05-01 17:30 IST | stop | -1.0055 | $10347.88 |
| 2026-05-05 21:30 IST | long | VOL4 | 4579.4 | 4545.91 | 4646.39 | 2026-05-06 05:30 IST | target | 1.991 | $10553.91 |
| 2026-05-11 09:30 IST | short | VOL4 | 4686.4 | 4742.09 | 4575.01 | 2026-05-11 17:30 IST | stop | -1.0054 | $10447.8 |
| 2026-05-12 21:30 IST | short | VOL4 | 4673.5 | 4721.72 | 4577.06 | 2026-05-12 21:30 IST | stop | -1.0062 | $10342.67 |
| 2026-05-14 05:30 IST | short | VOL4 | 4703.1 | 4727.2 | 4654.9 | 2026-05-15 09:30 IST | target | 1.9876 | $10548.24 |
| 2026-05-19 21:30 IST | short | VOL4 | 4512.6 | 4567.25 | 4403.31 | 2026-05-21 05:30 IST | stop | -1.0055 | $10442.18 |
| 2026-05-26 17:30 IST | short | VOL4 | 4506.6 | 4547.48 | 4424.84 | 2026-05-28 05:30 IST | target | 1.9927 | $10650.25 |
| 2026-05-27 18:30 IST | short | S5 | 4468.8 | 4520.14 | 4366.12 | 2026-05-28 19:30 IST | time | -0.6116 | $10585.12 |
| 2026-05-29 17:30 IST | long | VOL4 | 4569.2 | 4527.08 | 4653.43 | 2026-06-01 09:30 IST | stop | -1.0071 | $10478.51 |
| 2026-06-01 21:30 IST | short | VOL4 | 4504.7 | 4547.18 | 4419.75 | 2026-06-02 09:30 IST | stop | -1.0071 | $10372.98 |
| 2026-06-02 21:30 IST | short | VOL4 | 4531.8 | 4573.42 | 4448.57 | 2026-06-05 09:30 IST | time | 1.0453 | $10481.41 |
| 2026-06-09 21:30 IST | short | VOL4 | 4296.5 | 4375.47 | 4138.55 | 2026-06-10 17:30 IST | target | 1.9962 | $10690.64 |
| 2026-06-18 06:30 IST | short | S1 | 4329.5 | 4378.43 | 4231.65 | 2026-06-19 00:30 IST | target (partial taken) | 1.4939 | $10850.34 |
| 2026-06-30 09:30 IST | short | VOL4 | 3982.5 | 4051.34 | 3844.83 | 2026-06-30 13:30 IST | stop | -1.0044 | $10741.37 |
| 2026-07-07 17:30 IST | long | VOL4 | 4168.6 | 4123.32 | 4259.17 | 2026-07-07 21:30 IST | stop | -1.0066 | $10633.24 |
| 2026-07-08 17:30 IST | short | VOL4 | 4072.2 | 4149.23 | 3918.14 | 2026-07-16 05:30 IST | time | 0.405 | $10676.31 |
| 2026-07-17 21:30 IST | long | VOL4 | 4024 | 3969.37 | 4133.25 | 2026-07-22 05:30 IST | target | 1.9945 | $10889.25 |
| 2026-07-24 09:30 IST | short | VOL4 | 4031.3 | 4060.91 | 3972.07 | 2026-07-24 13:30 IST | stop | -1.0101 | $10779.26 |
| 2026-07-27 21:30 IST | short | VOL4 | 4080.8 | 4110.31 | 4021.77 | 2026-07-28 13:30 IST | target | 1.9898 | $10993.74 |
| 2026-07-28 17:30 IST | short | VOL4 | 4024.6 | 4056.17 | 3961.45 | 2026-07-29 09:30 IST | stop | -1.0095 | $10882.76 |
| 2026-07-31 09:30 IST | short | VOL4 | 4132.6 | 4182.36 | 4033.08 | 2026-08-04 17:30 IST | time | -0.2392 | $10856.74 |
| 2026-08-06 21:30 IST | short | VOL4 | 4291.8 | 4331.52 | 4212.35 | 2026-08-07 09:30 IST | stop | -1.0076 | $10747.35 |
| 2026-08-10 13:30 IST | long | VOL4 | 4414.7 | 4383.46 | 4477.19 | 2026-08-10 17:30 IST | stop | -1.0096 | $10638.84 |
| 2026-08-12 09:30 IST | long | VOL4 | 4462.4 | 4415.64 | 4555.93 | 2026-08-13 17:30 IST | stop | -1.0064 | $10531.77 |
| 2026-08-14 21:30 IST | long | VOL4 | 4449.1 | 4394.19 | 4558.91 | 2026-08-18 21:30 IST | stop | -1.0055 | $10425.88 |
| 2026-08-20 17:30 IST | short | VOL4 | 4523.3 | 4560.6 | 4448.69 | 2026-08-20 17:30 IST | stop | -1.008 | $10320.78 |
| 2026-08-20 22:30 IST | long | S5 | 4566.7 | 4542.33 | 4615.45 | 2026-08-21 11:30 IST | target | 1.9877 | $10525.93 |
| 2026-08-26 21:30 IST | short | VOL4 | 4651.7 | 4691.09 | 4572.92 | 2026-08-27 05:30 IST | stop | -1.0076 | $10419.87 |
| 2026-08-28 09:30 IST | short | VOL4 | 4632.3 | 4676.26 | 4544.38 | 2026-08-28 17:30 IST | stop | -1.0068 | $10314.96 |
| 2026-09-01 16:30 IST | short | S5 | 4427.2 | 4462.51 | 4356.58 | 2026-09-02 06:30 IST | target | 1.9915 | $10520.38 |
| 2026-09-16 17:30 IST | long | VOL4 | 4383 | 4357.63 | 4433.73 | 2026-09-16 21:30 IST | stop | -1.0118 | $10413.93 |
| 2026-09-22 13:30 IST | short | VOL4 | 4337.2 | 4399.7 | 4212.2 | 2026-09-22 21:30 IST | stop | -1.0048 | $10309.29 |
| 2026-09-23 17:30 IST | short | VOL4 | 4346.4 | 4388.27 | 4262.65 | 2026-09-25 21:30 IST | time | 0.4657 | $10357.3 |
| 2026-09-28 21:30 IST | short | VOL4 | 4156.6 | 4197.11 | 4075.59 | 2026-09-29 17:30 IST | stop | -1.0074 | $10252.96 |
| 2026-09-30 13:30 IST | long | VOL4 | 4225.3 | 4195.04 | 4285.82 | 2026-09-30 17:30 IST | stop | -1.0099 | $10149.41 |
| 2026-10-01 09:30 IST | long | VOL4 | 4205 | 4174.61 | 4265.79 | 2026-10-02 05:30 IST | stop | -1.0099 | $10046.92 |
| 2026-10-02 21:30 IST | short | VOL4 | 4156 | 4230.83 | 4006.34 | 2026-10-07 05:30 IST | time | -0.1951 | $10027.31 |
| 2026-10-07 17:30 IST | short | VOL4 | 4147.4 | 4174.44 | 4093.31 | 2026-10-07 17:30 IST | target | 1.9889 | $10226.75 |
| 2026-10-12 13:30 IST | short | VOL4 | 4204.9 | 4231 | 4152.71 | 2026-10-14 17:30 IST | target | 1.9885 | $10430.11 |
| 2026-10-15 21:30 IST | long | VOL4 | 4170.5 | 4149.65 | 4212.2 | 2026-10-16 13:30 IST | target | 1.9856 | $10637.21 |
| 2026-10-19 09:30 IST | long | VOL4 | 4201.4 | 4173.33 | 4257.54 | 2026-10-19 17:30 IST | stop | -1.0107 | $10529.7 |
| 2026-10-20 13:30 IST | short | VOL4 | 4143 | 4171.68 | 4085.63 | 2026-10-20 17:30 IST | stop | -1.0105 | $10423.3 |
| 2026-10-23 21:30 IST | short | VOL4 | 4017.5 | 4049.01 | 3954.49 | 2026-10-27 17:30 IST | stop | -1.0095 | $10318.08 |
| 2026-10-28 09:30 IST | short | VOL4 | 4056.2 | 4082.34 | 4003.92 | 2026-10-28 21:30 IST | stop | -1.0115 | $10213.71 |
| 2026-10-30 09:30 IST | short | VOL4 | 4003.8 | 4040.26 | 3930.87 | 2026-10-30 17:30 IST | target | 1.9918 | $10417.14 |
| 2026-11-02 21:30 IST | long | VOL4 | 3968.3 | 3902.56 | 4099.79 | 2026-11-05 05:30 IST | target | 1.9954 | $10625.01 |
| 2026-11-09 13:30 IST | long | S5 | 4094.9 | 4080.29 | 4124.12 | 2026-11-09 17:30 IST | target | 1.9795 | $10835.33 |
| 2026-11-17 21:30 IST | long | VOL4 | 3878.7 | 3852.03 | 3932.04 | 2026-11-17 21:30 IST | stop | -1.0112 | $10725.76 |
| 2026-11-18 05:30 IST | short | VOL4 | 3851.1 | 3893.13 | 3767.05 | 2026-11-18 09:30 IST | target | 1.9929 | $10939.51 |

## Verification

- Deterministic: two consecutive runs produce byte-identical `model/past-year-paper-replay.json` and `PAST-YEAR-PAPER-REPLAY.md` (verified by sha256 comparison across runs).
- Accounting reconciled per portfolio (equityAfter chain = 10000·Π(1+0.01·rNet), tolerance for 4dp/2dp rounding): A max err $0.0166; B max err $0.0227; C max err $0.0083; D max err $0.0068; E max err $0.0045; F max err $0.0068; H max err $0.0027; G max err $0.0119.
- Live paper files untouched: sha256 before/after identical for `model/paper-state.json` (d3ba51bbd680…) and `paper-forward-log.csv` (341e0f54a858…).
- Engine summary (A–F,H): {"processedCandles":10966,"newSignals":243,"entries":84,"exits":84,"skips":{"htf-stack":96,"s5-filter":24,"invalid-entry":4,"dedupe-s1":3,"no-touch-expiry":69,"meta<tau":16,"metaMoney<tau":16}}.

## Method notes

- Replay start 2025-12-20T00:00:00.000Z; first in-window candle 2025-12-21T23:00:00.000Z (weekend gap after 2025-12-20). Touch/decision candle must close inside the window (engine rule: candleClose > portfolio start); context warm-up uses the full series from Jan 2025.
- G's S1/S5 outcomes are simulated with the engine's own `stepTrade` on GC 1h (entry next open, fill-validity guard risk >= 0.3·ATR(touch), SL-first, BE from the candle after the +1R trigger); VOL4 outcomes come from v11's `bracketSpread` on GC 4h complete-bucket aggregation (entry/stop/exit prices reconstructed from signal risk for display). G compounding is exit-order at 1%, matching the paper engine's exit-time compounding. VOL4 signals whose 12-bar outcome window extends past the series end are excluded by the v11 builder (last ~2 days).
- Reproduce: `node engine/replay-past-year.mjs`.
