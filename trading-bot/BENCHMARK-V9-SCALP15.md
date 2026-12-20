# Trading Pipeline v9 — DEDICATED 15-MINUTE SCALPING: five event families on spot gold vs realistic costs

> Paper trading only. Education/research tooling, **not financial advice**.
> Past backtest performance does not predict future results. No real orders
> were placed; no exchange/broker account is connected; no API keys are used.
> No profit is promised or implied by any number below. Every win rate
> states its exit geometry and spread scenario and carries a Wilson 95% CI.

Generated: 2026-12-20T05:12:23.604Z · Runtime 12s

## Benchmark definition

- **Question (Siddarth, 2026-12-20: "Need in 15 min need to be a scalp trading"):** can a dedicated 15-minute scalping strategy on spot gold clear the paper gate — **PF > 1.2 at 0.30 USD/oz spread with >= 100 test trades** — and how close can 15m scalping get to **80% win at 1:2**? v7 found the XAU15 MSS+disp stack at PF 1.15 (below gate) and v8's 15m arena failed at a 6h time stop; v9 goes wider (five event families) and deeper (session-conditioned meta, cost-aware labels, shrinkage greedy stacks) on 15m specifically.
- **Arena:** spot XAUUSD 15m (Dukascopy CFD mid feed), 188,432 candles 2019-01-01T23:00:00.000Z → 2026-12-18T21:45:00.000Z; test span 2021-01-01 → 2026-12-20 (1855 trading days). Spread 0.30 USD/oz round trip primary (netR = grossR − spread/stopDist; sensitivity 0.20/0.50). Entry fills next candle open (mid), SL-first. One position at a time per portfolio, 1% risk/trade.
- **Families (pre-stated):** F1 MSS+displacement FVG (edge/q25/CE × expiry 6/10); F2 ICT 2022 on 15m (sweep → displacement MSS → FVG, premium/discount gate, stop beyond sweep extreme); F3 Silver Bullet (F1 entries inside 10:00–11:00 ET / 14:00–15:00 ET, DST-aware); F4 Sweep+MSS immediate market entry (frequency family); F5 opening-range breakout-retest (London 08:00–08:30 UTC, NY 13:30–14:00 UTC). Exits: pure 0.5/0.75/1/1.5/2R × time stops 4/6/8/12/16 candles (1–4h); partials 50%@0.75R→BE→1.5R and 50%@1R→BE→2R.
- **Protocol:** 6 yearly purged walk-forward folds (train labelEnd <= testStart; label horizon = entry+16). Per fold the train pool (15m rows all families + 1h F1 rows, same feature schema) splits 60/20/20 by time with purge: fit → Platt calibration → selection. On the selection slice only: per-family (variant, exit) choice by shrinkage-scored expectancy (expR·n/(n+50), PF>1 preferred, >= 50 trades), greedy filter stack (each step >= 50 trades, shrinkage improvement >= 0.005, PF>1 preserved), meta tau (exp/win objectives) and overlay choice {none, money@tauExp, money@tauWin, target@tauWin, money2R@tauExp, money session-tau}. Meta = GBDT+logistic ensemble; labels: money1R (net>0 at 1R|8), target2R (target-hit at 2R|8), money2R. Test folds scored once with frozen choices. Predeclared configs (fixed geometry, meta tau from selection slice) reported alongside. Descriptive tables are labelled.
- **Win definitions:** money win = net R > 0 after spread. Target-hit = final target barrier reached. The 80%@1:2 verdict uses target-hit rate at 2R exits with >= 30 trades and PF > 1 (selection-clean configs).

## Candidate accounting (full history)

| Family | Signals | Rows (variants) | No-touch | Invalid | Test setups/day |
| --- | ---: | ---: | ---: | ---: | ---: |
| F1 | 1346 | 4039 | 2915 | 1122 | 0.35 |
| ICT2022 | 775 | 1423 | 751 | 151 | 0.22 |
| SWEEP | 1408 | 1395 | 0 | 13 | 0.58 |
| ORB | 3937 | 1549 | 2383 | 5 | 0.61 |
| SB (F1 subset, entry in ET windows) | — | 464 | — | — | 0.05 |
| 1h F1 (meta training only) | 388 | 1035 | 1033 | 260 | — |

## Headline verdicts (0.30 spread, selection-clean)

- **Paper gate (PF > 1.2, >= 100 trades): NOT cleared.** Closest >= 100-trade config: **ICT2022|selected-noMeta** — PF 0.97, 289 trades, win 46.0%, exp -0.011R. No portfolio F spec added (gate not met).
- **80% at 1:2 (15m scalping): NOT hit.** Closest selection-clean 2R config (>= 30 trades): **F1|q25-10|2R|16|money@tauExp** — target-hit 28.7% [25%–33%], money-win 39.5%, 446 trades, PF 0.94, exp -0.036R — 51.3 points short.
- **Max win rate with PF > 1 (>= 30 trades):** none — no selection-clean config with >= 30 trades has PF > 1 at 0.30 spread. (Small-n exceptions below 30 trades are listed in the config tables and do not count.)
- **>= 1 trade/day configs:** COMBINED|1R|8 (1.23/day, PF 0.81); COMBINED|2R|8 (1.21/day, PF 0.85); COMBINED|P1|16 (1.18/day, PF 0.83); FRONTIER500|combined (1.15/day, PF 0.82); FRONTIER300|combined (1.02/day, PF 0.86).
- **Frequency band 150-200 trades/year (Siddarth's target, ~3-4/week, most trades winning):** **no selection-clean config in the band clears PF > 1.0** at 0.30 spread (so the PF>1.2 and PF>1.0 tiers are both empty). Band-targeted combined config: **FRONTIER175|combined** — win 38.6%, target-hit 26.7%, PF 0.82, 1154 trades (193/yr), exp -0.118R. Highest-PF config already in band: **SWEEP|mkt|2R|8** — win 45.9%, PF 0.94, 178/yr. Highest win rate in band: **SWEEP|mkt|P075|8** — win 53.3% (most trades win by count) but PF 0.91 (average loss still exceeds average win after costs), 179/yr. Single families cannot reach the band alone (busy-rule caps ~73/yr max); the band needs combined rows. See the frequency-band section for the 100/175/300/500-per-year frontier.

## Per-family selected configs (headline)

| Config | Win [95% CI] | Target-hit | Trades | PF | Exp (R) | Max DD | Avg hold | Trades/day |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| F1 selected | 43.6% [38%–50%] | 29.1% | 275 | 0.70 | -0.169 | 43.0% | 60m | 0.15 |
| F1 selected (no meta) | 43.3% [38%–49%] | 27.6% | 319 | 0.71 | -0.164 | 44.9% | 63m | 0.17 |
| F1 selected (base, no stack) | 42.8% [39%–47%] | 28.1% | 545 | 0.71 | -0.159 | 63.7% | 62m | 0.29 |
| ICT2022 selected | 46.2% [40%–52%] | 22.2% | 275 | 0.95 | -0.024 | 29.3% | 105m | 0.15 |
| ICT2022 selected (no meta) | 46.0% [40%–52%] | 21.5% | 289 | 0.97 | -0.011 | 29.3% | 104m | 0.16 |
| ICT2022 selected (base, no stack) | 44.2% [39%–49%] | 21.3% | 389 | 0.92 | -0.038 | 35.6% | 106m | 0.21 |
| SB selected | 58.8% [36%–78%] | 41.2% | 17 | 2.37 | +0.412 | 3.5% | 49m | 0.01 |
| SB selected (no meta) | 58.8% [36%–78%] | 41.2% | 17 | 2.37 | +0.412 | 3.5% | 49m | 0.01 |
| SB selected (base, no stack) | 52.6% [32%–73%] | 36.8% | 19 | 1.97 | +0.313 | 3.5% | 51m | 0.01 |
| SWEEP selected | 52.3% [47%–57%] | 34.1% | 417 | 0.78 | -0.088 | 38.3% | 131m | 0.22 |
| SWEEP selected (no meta) | 52.5% [48%–57%] | 34.4% | 436 | 0.79 | -0.083 | 38.0% | 129m | 0.24 |
| SWEEP selected (base, no stack) | 51.4% [48%–54%] | 25.6% | 1060 | 0.93 | -0.028 | 49.3% | 141m | 0.57 |
| ORB selected | 41.6% [37%–47%] | 21.4% | 351 | 0.97 | -0.017 | 18.6% | 72m | 0.19 |
| ORB selected (no meta) | 41.6% [37%–47%] | 21.0% | 377 | 0.96 | -0.020 | 21.2% | 73m | 0.20 |
| ORB selected (base, no stack) | 41.7% [38%–46%] | 19.9% | 523 | 0.95 | -0.028 | 23.6% | 74m | 0.28 |

Per-fold choices (variant / exit / greedy filters / overlay):

| Fold | Test | F1 | ICT2022 | SB | SWEEP | ORB |
| --- | --- | --- | --- | --- | --- | --- |
| 0 | 2021-01-01 → 2022-01-01 | edge10 1.5R|6 [noFriday,minStop4] target@tauWin | edge12 1R|16 [midWeek] money@tauExp | fallback | mkt 0.5R|16 [noFriday] money@tauExp | ny 2R|16 [midWeek] money@tauExp |
| 1 | 2022-01-01 → 2023-01-01 | edge10 2R|8 [atrMid] none | edge12 2R|16 [ret4Pos,noNewsAll,sizeBig] none | fallback | mkt 0.75R|16 [noFriday,minStop3,sweepSess] money2R@tauExp | london 2R|6 [sessLondon,minStop2] target@tauWin |
| 2 | 2023-01-01 → 2024-01-01 | edge10 1R|4 [midWeek,minStop4] money2R@tauExp | edge12 1.5R|16 [noNewsAll,sizeBig] none | fallback | mkt 2R|16 [atrLo,noNewsAll] none | ny 1.5R|4 [ret4Pos,volExp] money2R@tauExp |
| 3 | 2024-01-01 → 2025-01-01 | ce6 P075|16 [sizeBig] target@tauWin | edge12 1.5R|4 [ret4Pos] money2R@tauExp | fallback | mkt P075|6 [htf4] money@tauExp | ny 2R|4 [minStop4,volExp,midWeek] target@tauWin |
| 4 | 2025-01-01 → 2026-01-01 | edge10 0.75R|6 [ob,noFriday,noNewsAll,minStop3] none | q2512 2R|12 [noFriday,minStop4] none | edge6 1.5R|4 [—] money@tauExp | mkt 2R|16 [sweepSess,noFriday,noNewsAll] none | ny 2R|8 [atrHi] none |
| 5 | 2026-01-01 → 2026-12-20 | ce6 1.5R|16 [volExp] none | q2512 2R|4 [noNewsAll] target@tauWin | edge6 1.5R|4 [noNewsAll] none | mkt 2R|16 [htf1,noFriday] money2R@tauExp | ny 2R|8 [atrMid,sessNyam] none |

## Predeclared configs (fixed geometry; meta tau from selection slice)

| Config | Win [95% CI] | Target-hit | Trades | PF | Exp (R) | Max DD | Avg hold | Trades/day |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| F1|edge10|1R|8 | 47.0% [43%–51%] | 37.3% | 651 | 0.73 | -0.133 | 66.0% | 63m | 0.35 |
| F1|edge10|1R|8 +money@tau | 46.4% [42%–51%] | 36.8% | 541 | 0.71 | -0.148 | 60.6% | 63m | 0.29 |
| F1|edge10|2R|8 | 40.3% [37%–44%] | 19.4% | 650 | 0.89 | -0.064 | 59.0% | 80m | 0.35 |
| F1|edge10|2R|8 +money@tau | 39.5% [35%–44%] | 19.6% | 504 | 0.87 | -0.075 | 48.3% | 78m | 0.27 |
| F1|edge10|2R|16 | 38.8% [35%–43%] | 25.0% | 649 | 0.92 | -0.049 | 57.1% | 116m | 0.35 |
| F1|edge10|2R|16 +money@tau | 39.6% [36%–44%] | 25.8% | 558 | 0.95 | -0.031 | 48.0% | 114m | 0.30 |
| F1|edge10|P1|16 | 48.0% [44%–52%] | 20.8% | 650 | 0.81 | -0.099 | 61.5% | 106m | 0.35 |
| F1|edge10|P1|16 +money@tau | 48.0% [44%–52%] | 21.1% | 540 | 0.80 | -0.104 | 55.0% | 105m | 0.29 |
| F1|q25-10|2R|16 | 38.2% [34%–43%] | 27.5% | 505 | 0.89 | -0.072 | 59.3% | 96m | 0.27 |
| F1|q25-10|2R|16 +money@tau | 39.5% [35%–44%] | 28.7% | 446 | 0.94 | -0.036 | 50.0% | 95m | 0.24 |
| F1|ce10|1R|8 | 48.3% [43%–53%] | 44.8% | 377 | 0.70 | -0.170 | 55.3% | 42m | 0.20 |
| F1|ce10|1R|8 +money@tau | 48.4% [43%–54%] | 44.3% | 316 | 0.70 | -0.169 | 49.6% | 42m | 0.17 |
| ICT|edge12|1R|8 | 46.7% [42%–52%] | 32.5% | 415 | 0.82 | -0.072 | 37.0% | 84m | 0.22 |
| ICT|edge12|1R|8 +money@tau | 46.4% [41%–52%] | 31.6% | 323 | 0.81 | -0.081 | 32.6% | 84m | 0.17 |
| ICT|edge12|2R|8 | 42.4% [38%–47%] | 11.8% | 415 | 0.93 | -0.032 | 34.8% | 101m | 0.22 |
| ICT|edge12|2R|8 +money@tau | 42.4% [37%–48%] | 12.8% | 335 | 0.92 | -0.036 | 28.2% | 100m | 0.18 |
| SB|edge10|1R|8 | 47.2% [36%–59%] | 33.3% | 72 | 0.89 | -0.046 | 11.8% | 71m | 0.04 |
| SB|edge10|1R|8 +money@tau | 43.6% [29%–59%] | 28.2% | 39 | 0.78 | -0.101 | 8.0% | 76m | 0.02 |
| SB|edge10|2R|8 | 37.5% [27%–49%] | 12.5% | 72 | 0.81 | -0.101 | 13.8% | 89m | 0.04 |
| SB|edge10|2R|8 +money@tau | 33.3% [21%–49%] | 10.3% | 39 | 0.62 | -0.210 | 10.4% | 92m | 0.02 |
| SWEEP|mkt|1R|8 | 48.8% [46%–52%] | 26.3% | 1064 | 0.88 | -0.044 | 47.9% | 98m | 0.57 |
| SWEEP|mkt|1R|8 +money@tau | 49.1% [46%–53%] | 27.5% | 770 | 0.90 | -0.038 | 41.8% | 97m | 0.42 |
| SWEEP|mkt|2R|8 | 45.9% [43%–49%] | 8.4% | 1064 | 0.94 | -0.022 | 42.3% | 111m | 0.57 |
| SWEEP|mkt|2R|8 +money@tau | 46.1% [43%–50%] | 8.9% | 818 | 0.97 | -0.011 | 34.7% | 111m | 0.44 |
| SWEEP|mkt|P075|8 | 53.3% [50%–56%] | 12.8% | 1066 | 0.91 | -0.029 | 40.3% | 102m | 0.57 |
| SWEEP|mkt|P075|8 +money@tau | 53.4% [50%–57%] | 13.2% | 771 | 0.92 | -0.029 | 37.5% | 101m | 0.42 |
| ORB|london|1R|8 | 47.9% [44%–52%] | 43.7% | 595 | 0.72 | -0.148 | 60.6% | 53m | 0.32 |
| ORB|london|1R|8 +money@tau | 46.5% [42%–51%] | 42.2% | 445 | 0.68 | -0.175 | 57.0% | 53m | 0.24 |
| ORB|ny|1R|8 | 49.9% [46%–54%] | 41.7% | 535 | 0.89 | -0.051 | 29.3% | 62m | 0.29 |
| ORB|ny|1R|8 +money@tau | 48.9% [44%–53%] | 41.3% | 472 | 0.87 | -0.061 | 29.6% | 62m | 0.25 |
| ORB|both|2R|8 | 38.6% [36%–41%] | 22.1% | 1130 | 0.86 | -0.084 | 65.3% | 76m | 0.61 |
| ORB|both|2R|8 +money@tau | 38.1% [35%–41%] | 22.4% | 924 | 0.85 | -0.089 | 59.6% | 75m | 0.50 |
| COMBINED 1R|8 | 48.4% [46%–50%] | 34.4% | 2284 | 0.81 | -0.085 | 87.3% | 77m | 1.23 |
| COMBINED 1R|8 +money@tau | 47.4% [45%–50%] | 34.3% | 1506 | 0.78 | -0.097 | 78.1% | 75m | 0.81 |
| COMBINED 2R|8 | 41.5% [40%–44%] | 14.8% | 2247 | 0.85 | -0.077 | 85.4% | 93m | 1.21 |
| COMBINED 2R|8 +money@tau | 40.4% [38%–43%] | 15.8% | 1605 | 0.84 | -0.081 | 78.0% | 91m | 0.87 |
| COMBINED P1|16 | 48.8% [47%–51%] | 16.1% | 2192 | 0.83 | -0.082 | 85.8% | 131m | 1.18 |
| COMBINED P1|16 +money@tau | 48.2% [46%–51%] | 16.8% | 1581 | 0.82 | -0.090 | 78.1% | 128m | 0.85 |

## Frequency band: 150-200 trades/year (headline)

Siddarth's frequency target: **150-200 trades per year** on 15m (~0.6-0.8 per trading day, ~3-4 per week) with most trades winning. Selection rule inside the band: maximise win rate subject to PF > 1.2 at 0.30 spread, then PF > 1.0; if nothing clears PF > 1, the highest-PF in-band config is shown and flagged. Band-targeted configs tune the meta threshold (and, for the combined frontier, the exit) on each fold's selection slice to land in the band, then score the test fold once — fully selection-clean. Trades/year uses the 5.97-year test span. **Verdict: no in-band selection-clean config clears PF > 1.0.** The band is reachable only with combined rows — each single family caps out below the band under the one-position busy rule (per-family band-targeted test rates: F1 53/yr, ICT2022 48/yr, SB 3/yr, SWEEP 73/yr, ORB 63/yr), and even the combined ~500/yr target caps at ~358/yr. Inside the band, "most trades winning" by count is achievable (best 53.3% money-win) but the average loss still exceeds the average win after spread costs, so PF stays below 1.

### Band-targeted configs (per family, target 150-200/yr)

| Config | Win [95% CI] | Target-hit | Trades | Trades/yr | PF | Exp (R) | Max DD | Avg hold |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| F1 band175 | 43.3% [38%–49%] | 27.6% | 319 | 53 | 0.71 | -0.164 | 44.9% | 63m |
| ICT2022 band175 | 46.0% [40%–52%] | 21.5% | 289 | 48 | 0.97 | -0.011 | 29.3% | 104m |
| SB band175 | 58.8% [36%–78%] | 41.2% | 17 | 3 | 2.37 | +0.412 | 3.5% | 49m |
| SWEEP band175 | 52.5% [48%–57%] | 34.4% | 436 | 73 | 0.79 | -0.083 | 38.0% | 129m |
| ORB band175 | 41.6% [37%–47%] | 21.0% | 377 | 63 | 0.96 | -0.020 | 21.2% | 73m |

Per-fold band picks (selection-slice annualised rate -> frozen threshold):

| Fold | F1 | ICT2022 | SB | SWEEP | ORB |
| --- | --- | --- | --- | --- | --- |
| 0 (2021-01-01) | 1.5R|6|none (PF>1.2, sel 97/yr) | 1R|16|none (PF>1.2, sel 47/yr) | — | 0.5R|16|none (PF>1.2, sel 155/yr) | 2R|16|none (PF>1.0, sel 70/yr) |
| 1 (2022-01-01) | 2R|8|none (PF>1.0, sel 91/yr) | 2R|16|none (PF>1.2, sel 47/yr) | — | 0.75R|16|none (none (PF<=1 on selection slice), sel 120/yr) | 2R|6|none (none (PF<=1 on selection slice), sel 97/yr) |
| 2 (2023-01-01) | 1R|4|none (PF>1.0, sel 59/yr) | 1.5R|16|none (PF>1.2, sel 35/yr) | — | 2R|16|none (PF>1.2, sel 56/yr) | 1.5R|4|none (PF>1.2, sel 77/yr) |
| 3 (2024-01-01) | P075|16|none (none (PF<=1 on selection slice), sel 52/yr) | 1.5R|4|none (PF>1.0, sel 58/yr) | — | P075|6|none (PF>1.2, sel 67/yr) | 2R|4|none (PF>1.2, sel 52/yr) |
| 4 (2025-01-01) | 0.75R|6|none (PF>1.2, sel 44/yr) | 2R|12|none (PF>1.2, sel 50/yr) | 1.5R|4|none (PF>1.2, sel 16/yr) | 2R|16|none (PF>1.2, sel 63/yr) | 2R|8|none (PF>1.2, sel 92/yr) |
| 5 (2026-01-01) | 1.5R|16|none (PF>1.2, sel 39/yr) | 2R|4|none (PF>1.2, sel 56/yr) | 1.5R|4|none (PF>1.2, sel 10/yr) | 2R|16|none (PF>1.2, sel 39/yr) | 2R|8|none (PF>1.2, sel 34/yr) |

### Win-rate vs frequency frontier (combined canonical rows, band-targeted)

| Target | Config | Win [95% CI] | Target-hit | Trades | Trades/yr | PF | Exp (R) | Max DD |
| --- | --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| ~100/yr | FRONTIER100|combined | 39.8% [36%–43%] | 28.5% | 731 | 123 | 0.81 | -0.122 | 66.0% |
| ~175/yr | FRONTIER175|combined | 38.6% [36%–41%] | 26.7% | 1154 | 193 | 0.82 | -0.118 | 77.7% |
| ~300/yr | FRONTIER300|combined | 41.8% [40%–44%] | 19.7% | 1886 | 316 | 0.86 | -0.075 | 80.4% |
| ~500/yr | FRONTIER500|combined | 50.3% [48%–52%] | 28.4% | 2135 | 358 | 0.82 | -0.078 | 82.8% |

Reading the frontier: higher frequency buys more trades at lower precision (the meta threshold drops); the 150-200/yr band is where win rate is maximised subject to the PF floor. Nearest pre-existing (non-band-targeted) configs: ~100/yr -> SWEEP|mkt|P075|8|money@tauExp (win 53.4%, PF 0.92, 129/yr); ~175/yr -> SWEEP|mkt|P075|8|money@tauExp (win 53.4%, PF 0.92, 129/yr); ~300/yr -> COMBINED|P1|16 (win 48.8%, PF 0.83, 367/yr); ~500/yr -> COMBINED|P1|16 (win 48.8%, PF 0.83, 367/yr).

### Pre-existing selection-clean configs already in the 150-200/yr band

| Config | Win [95% CI] | Target-hit | Trades | Trades/yr | PF | Exp (R) | Max DD |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| SWEEP|mkt|P075|8 | 53.3% [50%–56%] | 12.8% | 1066 | 179 | 0.91 | -0.029 | 40.3% |
| SWEEP|selected-base | 51.4% [48%–54%] | 25.6% | 1060 | 178 | 0.93 | -0.028 | 49.3% |
| SWEEP|mkt|1R|8 | 48.8% [46%–52%] | 26.3% | 1064 | 178 | 0.88 | -0.044 | 47.9% |
| SWEEP|mkt|2R|8 | 45.9% [43%–49%] | 8.4% | 1064 | 178 | 0.94 | -0.022 | 42.3% |
| ORB|both|2R|8 | 38.6% [36%–41%] | 22.1% | 1130 | 189 | 0.86 | -0.084 | 65.3% |
| FRONTIER175|combined | 38.6% [36%–41%] | 26.7% | 1154 | 193 | 0.82 | -0.118 | 77.7% |
| ORB|both|2R|8|money@tauExp | 38.1% [35%–41%] | 22.4% | 924 | 155 | 0.85 | -0.089 | 59.6% |

## Meta ranking (test AUC by fold; 0.5 = no skill)

| Label | 2021 | 2022 | 2023 | 2024 | 2025 | 2026 | Weighted |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| money1R | 0.458 | 0.464 | 0.516 | 0.499 | 0.528 | 0.491 | 0.493 |
| target2R | 0.674 | 0.669 | 0.634 | 0.732 | 0.726 | 0.656 | 0.682 |
| money2R | 0.468 | 0.495 | 0.549 | 0.514 | 0.476 | 0.532 | 0.506 |
| money15only | 0.439 | 0.553 | 0.537 | 0.530 | 0.515 | 0.503 | 0.512 |

Calibration (per fold, money1R): cal meanP/base vs test base rate — see JSON `folds[].meta` / `testAuc`. Per-fold Platt on the calibration slice prevents the v7-style probability collapse; residual error is base-rate drift.

## Per-year stability (headline configs)

### F1|selected

| Year | Win [CI] | PF | Exp (R) | Trades | Max DD | Trades/day |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| 2021 | 46.8% [35%–59%] | 0.93 | -0.033 | 62 | 8.7% | 0.20 |
| 2022 | 42.9% [31%–56%] | 0.81 | -0.119 | 56 | 11.3% | 0.18 |
| 2023 | 37.0% [25%–50%] | 0.54 | -0.245 | 54 | 12.6% | 0.17 |
| 2024 | 33.3% [22%–47%] | 0.36 | -0.478 | 48 | 20.7% | 0.15 |
| 2025 | 67.6% [51%–81%] | 1.12 | +0.043 | 34 | 3.6% | 0.11 |
| 2026 | 38.1% [21%–59%] | 0.78 | -0.142 | 21 | 6.0% | 0.07 |

Profitable years (PF>1): 1/6 — **carried by a single year; treat as regime luck, not edge**.

### ICT2022|selected

| Year | Win [CI] | PF | Exp (R) | Trades | Max DD | Trades/day |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| 2021 | 54.5% [40%–68%] | 0.95 | -0.022 | 44 | 5.6% | 0.14 |
| 2022 | 56.0% [37%–73%] | 1.82 | +0.291 | 25 | 3.2% | 0.08 |
| 2023 | 42.9% [31%–56%] | 0.89 | -0.060 | 56 | 16.7% | 0.18 |
| 2024 | 38.1% [27%–50%] | 0.73 | -0.118 | 63 | 10.4% | 0.20 |
| 2025 | 40.9% [28%–56%] | 0.76 | -0.112 | 44 | 11.7% | 0.14 |
| 2026 | 53.5% [39%–67%] | 1.17 | +0.065 | 43 | 7.8% | 0.14 |

Profitable years (PF>1): 2/6.

### SB|selected

| Year | Win [CI] | PF | Exp (R) | Trades | Max DD | Trades/day |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| 2025 | 45.5% [21%–72%] | 1.50 | +0.184 | 11 | 3.5% | 0.04 |
| 2026 | 83.3% [44%–97%] | 5.87 | +0.829 | 6 | 1.0% | 0.02 |

Profitable years (PF>1): 2/2.

### SWEEP|selected

| Year | Win [CI] | PF | Exp (R) | Trades | Max DD | Trades/day |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| 2021 | 63.2% [56%–70%] | 0.84 | -0.049 | 163 | 13.6% | 0.53 |
| 2022 | 50.7% [39%–62%] | 0.69 | -0.138 | 73 | 11.7% | 0.24 |
| 2023 | 32.8% [23%–45%] | 0.62 | -0.228 | 67 | 16.6% | 0.22 |
| 2024 | 51.1% [37%–65%] | 0.74 | -0.093 | 47 | 8.3% | 0.15 |
| 2025 | 53.6% [36%–70%] | 1.81 | +0.275 | 28 | 1.6% | 0.09 |
| 2026 | 43.6% [29%–59%] | 0.63 | -0.165 | 39 | 11.8% | 0.13 |

Profitable years (PF>1): 1/6 — **carried by a single year; treat as regime luck, not edge**.

### ORB|selected

| Year | Win [CI] | PF | Exp (R) | Trades | Max DD | Trades/day |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| 2021 | 35.7% [23%–51%] | 0.63 | -0.245 | 42 | 14.1% | 0.14 |
| 2022 | 37.8% [28%–49%] | 0.92 | -0.047 | 74 | 11.7% | 0.24 |
| 2023 | 49.3% [38%–61%] | 1.38 | +0.151 | 67 | 6.2% | 0.22 |
| 2024 | 44.2% [32%–58%] | 0.84 | -0.068 | 52 | 8.4% | 0.17 |
| 2025 | 43.4% [33%–55%] | 1.21 | +0.098 | 76 | 7.5% | 0.24 |
| 2026 | 35.0% [22%–50%] | 0.74 | -0.154 | 40 | 10.4% | 0.13 |

Profitable years (PF>1): 2/6.

## Spread sensitivity (headline configs; selection frozen at 0.30)

| Config | Break-even spread | PF @0.20 | PF @0.30 | PF @0.50 |
| --- | ---: | ---: | ---: | ---: |
| F1|selected | PF<1 at 0 | 0.76 | 0.70 | 0.60 |
| ICT2022|selected | 0.188 | 0.99 | 0.95 | 0.86 |
| SB|selected | 3.969 | 2.44 | 2.37 | 2.25 |
| SWEEP|selected | PF<1 at 0 | 0.82 | 0.78 | 0.70 |
| ORB|selected | 0.242 | 1.02 | 0.97 | 0.86 |

## Descriptive base grid (test-scored, unfiltered — hypotheses, not results)

### F1

| Variant | 0.5R|4 PF | 0.75R|6 PF | 1R|8 PF | 1.5R|12 PF | 2R|8 PF | 2R|16 PF | P075|8 PF | P1|16 PF |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| edge6 (607tr) | 0.58 | 0.70 | 0.72 | 0.84 | 0.87 | 0.91 | 0.77 | 0.81 |
| edge10 (651tr) | 0.59 | 0.72 | 0.73 | 0.84 | 0.89 | 0.92 | 0.78 | 0.81 |
| q256 (451tr) | 0.50 | 0.65 | 0.68 | 0.81 | 0.83 | 0.88 | 0.72 | 0.75 |
| q2510 (506tr) | 0.52 | 0.66 | 0.70 | 0.82 | 0.86 | 0.89 | 0.75 | 0.76 |
| ce6 (321tr) | 0.46 | 0.60 | 0.69 | 0.84 | 0.88 | 0.96 | 0.68 | 0.77 |
| ce10 (377tr) | 0.49 | 0.63 | 0.70 | 0.83 | 0.87 | 0.94 | 0.71 | 0.76 |

### ICT2022

| Variant | 0.5R|4 PF | 0.75R|6 PF | 1R|8 PF | 1.5R|12 PF | 2R|8 PF | 2R|16 PF | P075|8 PF | P1|16 PF |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| edge12 (415tr) | 0.81 | 0.81 | 0.82 | 0.89 | 0.93 | 0.93 | 0.82 | 0.88 |
| q2512 (363tr) | 0.78 | 0.77 | 0.82 | 0.89 | 0.95 | 0.93 | 0.80 | 0.85 |
| ce12 (309tr) | 0.69 | 0.70 | 0.73 | 0.84 | 0.87 | 0.89 | 0.70 | 0.78 |

### SB

| Variant | 0.5R|4 PF | 0.75R|6 PF | 1R|8 PF | 1.5R|12 PF | 2R|8 PF | 2R|16 PF | P075|8 PF | P1|16 PF |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| edge6 (71tr) | 0.81 | 0.85 | 0.90 | 0.94 | 0.81 | 0.96 | 0.94 | 1.00 |
| edge10 (72tr) | 0.83 | 0.88 | 0.89 | 0.91 | 0.81 | 0.94 | 0.96 | 0.97 |
| q256 (47tr) | 0.56 | 0.67 | 0.77 | 0.76 | 0.52 | 0.56 | 0.80 | 0.66 |
| q2510 (48tr) | 0.58 | 0.67 | 0.76 | 0.75 | 0.52 | 0.56 | 0.80 | 0.65 |
| ce6 (40tr) | 0.55 | 0.63 | 0.87 | 0.78 | 0.50 | 0.65 | 0.78 | 0.80 |
| ce10 (42tr) | 0.60 | 0.63 | 0.87 | 0.81 | 0.52 | 0.67 | 0.79 | 0.78 |

### SWEEP

| Variant | 0.5R|4 PF | 0.75R|6 PF | 1R|8 PF | 1.5R|12 PF | 2R|8 PF | 2R|16 PF | P075|8 PF | P1|16 PF |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| mkt (1064tr) | 0.80 | 0.90 | 0.88 | 0.93 | 0.94 | 1.03 | 0.91 | 0.96 |

### ORB

| Variant | 0.5R|4 PF | 0.75R|6 PF | 1R|8 PF | 1.5R|12 PF | 2R|8 PF | 2R|16 PF | P075|8 PF | P1|16 PF |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| london (595tr) | 0.59 | 0.66 | 0.72 | 0.74 | 0.77 | 0.78 | 0.67 | 0.71 |
| ny (535tr) | 0.75 | 0.82 | 0.89 | 0.94 | 0.98 | 0.97 | 0.88 | 0.90 |

## Descriptive filter ablation (canonical variant; test-scored)

### F1

| Filter | 1R|8 win | 1R PF | 1R Exp | Trades | 2R|8 target | 2R PF | 2R Exp |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| sessAsia | 52.2% | 0.87 | -0.060 | 184 | 22.8% | 1.09 | +0.048 |
| sessLondon | 51.9% | 0.82 | -0.088 | 154 | 24.8% | 1.00 | -0.002 |
| sessNyam | 39.5% | 0.57 | -0.249 | 233 | 17.2% | 0.70 | -0.187 |
| sessNypm | 45.9% | 0.84 | -0.059 | 74 | 8.1% | 0.85 | -0.060 |
| sessActive | 44.4% | 0.66 | -0.185 | 387 | 20.2% | 0.81 | -0.114 |
| sbAny | 47.2% | 0.89 | -0.046 | 72 | 12.5% | 0.81 | -0.101 |
| sbAM | 42.6% | 0.67 | -0.163 | 54 | 14.8% | 0.68 | -0.191 |
| sbPM | 61.1% | 2.18 | +0.306 | 18 | 5.6% | 1.45 | +0.170 |
| htf1 | 48.2% | 0.77 | -0.110 | 228 | 19.3% | 0.94 | -0.033 |
| htf4 | 49.8% | 0.81 | -0.092 | 211 | 18.5% | 0.99 | -0.003 |
| htfAll | 51.9% | 0.85 | -0.070 | 133 | 19.5% | 1.01 | +0.006 |
| dailyAlign | 45.5% | 0.68 | -0.163 | 314 | 15.3% | 0.76 | -0.140 |
| atrHi | 45.1% | 0.71 | -0.144 | 417 | 15.6% | 0.80 | -0.111 |
| atrMid | 49.2% | 0.75 | -0.127 | 372 | 19.4% | 0.85 | -0.085 |
| atrLo | 50.6% | 0.79 | -0.108 | 235 | 26.1% | 1.03 | +0.016 |
| disp2 | 43.0% | 0.71 | -0.136 | 286 | 15.4% | 0.87 | -0.065 |
| sizeMid | 50.4% | 0.77 | -0.126 | 254 | 29.2% | 1.01 | +0.004 |
| sizeBig | 47.4% | 0.77 | -0.111 | 578 | 18.3% | 0.92 | -0.043 |
| sizeSmall | 43.8% | 0.54 | -0.304 | 73 | 28.8% | 0.73 | -0.203 |
| ob | 48.1% | 0.79 | -0.101 | 337 | 23.2% | 1.07 | +0.039 |
| sweepSess | 44.5% | 0.65 | -0.186 | 429 | 17.9% | 0.81 | -0.108 |
| noNews | 46.8% | 0.73 | -0.138 | 648 | 19.3% | 0.88 | -0.067 |
| noNewsAll | 47.1% | 0.74 | -0.129 | 584 | 19.2% | 0.89 | -0.059 |
| minStop2 | 47.1% | 0.74 | -0.127 | 647 | 19.3% | 0.89 | -0.059 |
| minStop3 | 47.5% | 0.77 | -0.111 | 630 | 19.2% | 0.92 | -0.042 |
| minStop4 | 47.7% | 0.79 | -0.098 | 606 | 18.8% | 0.95 | -0.027 |
| volExp | 45.7% | 0.72 | -0.136 | 433 | 17.4% | 0.85 | -0.084 |
| ceReached | 47.5% | 0.65 | -0.208 | 183 | 25.7% | 0.80 | -0.134 |
| midWeek | 50.2% | 0.84 | -0.075 | 418 | 22.5% | 1.06 | +0.034 |
| noFriday | 48.3% | 0.78 | -0.108 | 520 | 20.4% | 0.95 | -0.028 |
| ret4Pos | 45.7% | 0.70 | -0.154 | 508 | 18.5% | 0.84 | -0.092 |

### ICT2022

| Filter | 1R|8 win | 1R PF | 1R Exp | Trades | 2R|8 target | 2R PF | 2R Exp |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| sessAsia | 47.4% | 0.79 | -0.090 | 114 | 14.9% | 1.00 | -0.001 |
| sessLondon | 54.4% | 1.07 | +0.028 | 79 | 19.0% | 1.36 | +0.150 |
| sessNyam | 44.0% | 0.76 | -0.109 | 168 | 9.5% | 0.76 | -0.123 |
| sessNypm | 43.2% | 0.91 | -0.027 | 44 | 2.3% | 0.88 | -0.035 |
| sessActive | 47.4% | 0.85 | -0.065 | 247 | 12.6% | 0.93 | -0.035 |
| sbAny | 49.1% | 0.78 | -0.087 | 53 | 3.8% | 0.68 | -0.142 |
| sbAM | 48.8% | 0.67 | -0.137 | 41 | 4.9% | 0.56 | -0.210 |
| sbPM | 50.0% | 1.27 | +0.085 | 12 | 0.0% | 1.28 | +0.089 |
| htf1 | 49.7% | 0.91 | -0.036 | 161 | 13.7% | 1.07 | +0.029 |
| htf4 | 48.3% | 0.80 | -0.089 | 145 | 14.5% | 0.97 | -0.015 |
| htfAll | 52.1% | 0.92 | -0.032 | 94 | 14.9% | 1.14 | +0.062 |
| dailyAlign | 41.4% | 0.61 | -0.185 | 198 | 11.6% | 0.69 | -0.156 |
| atrHi | 44.6% | 0.77 | -0.095 | 289 | 9.3% | 0.86 | -0.064 |
| atrMid | 47.3% | 0.77 | -0.101 | 239 | 12.6% | 0.90 | -0.045 |
| atrLo | 51.6% | 0.95 | -0.020 | 126 | 17.5% | 1.09 | +0.042 |
| disp2 | 47.5% | 0.89 | -0.043 | 223 | 10.3% | 0.93 | -0.029 |
| sizeMid | 54.3% | 1.07 | +0.028 | 162 | 16.7% | 1.12 | +0.055 |
| sizeBig | 46.9% | 0.88 | -0.048 | 337 | 10.4% | 0.97 | -0.013 |
| sizeSmall | 46.2% | 0.67 | -0.176 | 78 | 17.9% | 0.81 | -0.111 |
| ob | 0.0% | 0.00 | +0.000 | 0 | 0.0% | 0.00 | +0.000 |
| sweepSess | 46.1% | 0.79 | -0.090 | 191 | 9.9% | 0.82 | -0.083 |
| noNews | 46.7% | 0.82 | -0.072 | 415 | 11.8% | 0.93 | -0.032 |
| noNewsAll | 48.4% | 0.89 | -0.042 | 374 | 12.6% | 1.02 | +0.008 |
| minStop2 | 46.9% | 0.83 | -0.068 | 414 | 11.8% | 0.94 | -0.028 |
| minStop3 | 46.8% | 0.84 | -0.065 | 410 | 11.7% | 0.95 | -0.022 |
| minStop4 | 47.3% | 0.87 | -0.051 | 402 | 11.4% | 0.97 | -0.011 |
| volExp | 46.4% | 0.83 | -0.069 | 278 | 9.0% | 0.84 | -0.070 |
| ceReached | 49.7% | 0.83 | -0.079 | 161 | 18.0% | 0.92 | -0.041 |
| midWeek | 50.2% | 0.92 | -0.032 | 251 | 13.5% | 1.04 | +0.018 |
| noFriday | 49.2% | 0.92 | -0.030 | 333 | 12.9% | 1.01 | +0.006 |
| ret4Pos | 48.8% | 0.91 | -0.035 | 322 | 13.4% | 1.03 | +0.014 |

### SB

| Filter | 1R|8 win | 1R PF | 1R Exp | Trades | 2R|8 target | 2R PF | 2R Exp |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| sessAsia | 0.0% | 0.00 | +0.000 | 0 | 0.0% | 0.00 | +0.000 |
| sessLondon | 0.0% | 0.00 | +0.000 | 0 | 0.0% | 0.00 | +0.000 |
| sessNyam | 42.6% | 0.67 | -0.163 | 54 | 14.8% | 0.68 | -0.191 |
| sessNypm | 61.1% | 2.18 | +0.306 | 18 | 5.6% | 1.45 | +0.170 |
| sessActive | 42.6% | 0.67 | -0.163 | 54 | 14.8% | 0.68 | -0.191 |
| sbAny | 47.2% | 0.89 | -0.046 | 72 | 12.5% | 0.81 | -0.101 |
| sbAM | 42.6% | 0.67 | -0.163 | 54 | 14.8% | 0.68 | -0.191 |
| sbPM | 61.1% | 2.18 | +0.306 | 18 | 5.6% | 1.45 | +0.170 |
| htf1 | 38.1% | 0.50 | -0.259 | 21 | 9.5% | 0.50 | -0.312 |
| htf4 | 52.6% | 1.10 | +0.040 | 19 | 15.8% | 1.41 | +0.187 |
| htfAll | 50.0% | 1.03 | +0.012 | 12 | 16.7% | 1.19 | +0.086 |
| dailyAlign | 48.6% | 0.83 | -0.075 | 35 | 11.4% | 0.91 | -0.044 |
| atrHi | 45.7% | 0.83 | -0.074 | 70 | 11.4% | 0.78 | -0.117 |
| atrMid | 41.2% | 0.84 | -0.069 | 17 | 11.8% | 0.46 | -0.338 |
| atrLo | 100.0% | inf | +0.944 | 2 | 50.0% | 1.81 | +0.444 |
| disp2 | 37.5% | 0.58 | -0.219 | 40 | 7.5% | 0.64 | -0.203 |
| sizeMid | 58.3% | 1.30 | +0.120 | 24 | 33.3% | 1.06 | +0.037 |
| sizeBig | 46.0% | 0.89 | -0.046 | 63 | 11.1% | 0.85 | -0.077 |
| sizeSmall | 55.6% | 0.91 | -0.045 | 9 | 22.2% | 0.65 | -0.267 |
| ob | 53.7% | 0.98 | -0.011 | 41 | 14.6% | 1.01 | +0.004 |
| sweepSess | 46.0% | 0.77 | -0.113 | 50 | 12.0% | 0.80 | -0.111 |
| noNews | 47.2% | 0.89 | -0.046 | 72 | 12.5% | 0.81 | -0.101 |
| noNewsAll | 50.0% | 1.06 | +0.023 | 64 | 14.1% | 0.92 | -0.039 |
| minStop2 | 47.2% | 0.89 | -0.046 | 72 | 12.5% | 0.81 | -0.101 |
| minStop3 | 47.2% | 0.89 | -0.046 | 72 | 12.5% | 0.81 | -0.101 |
| minStop4 | 47.2% | 0.89 | -0.046 | 72 | 12.5% | 0.81 | -0.101 |
| volExp | 48.4% | 0.90 | -0.046 | 62 | 12.9% | 0.84 | -0.085 |
| ceReached | 52.2% | 0.92 | -0.040 | 23 | 17.4% | 0.69 | -0.208 |
| midWeek | 51.0% | 1.08 | +0.034 | 49 | 12.2% | 1.03 | +0.014 |
| noFriday | 44.8% | 0.86 | -0.065 | 58 | 10.3% | 0.79 | -0.117 |
| ret4Pos | 48.4% | 0.92 | -0.034 | 62 | 12.9% | 0.85 | -0.082 |

### SWEEP

| Filter | 1R|8 win | 1R PF | 1R Exp | Trades | 2R|8 target | 2R PF | 2R Exp |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| sessAsia | 49.8% | 0.89 | -0.040 | 313 | 7.7% | 0.92 | -0.032 |
| sessLondon | 53.8% | 1.07 | +0.020 | 197 | 7.1% | 1.09 | +0.029 |
| sessNyam | 45.7% | 0.78 | -0.092 | 453 | 10.2% | 0.86 | -0.060 |
| sessNypm | 42.3% | 0.85 | -0.048 | 71 | 1.4% | 0.89 | -0.036 |
| sessActive | 48.2% | 0.85 | -0.058 | 650 | 9.2% | 0.92 | -0.033 |
| sbAny | 47.5% | 1.10 | +0.027 | 118 | 4.2% | 1.12 | +0.032 |
| sbAM | 46.7% | 1.06 | +0.016 | 92 | 5.4% | 1.12 | +0.032 |
| sbPM | 50.0% | 1.22 | +0.063 | 26 | 0.0% | 1.12 | +0.034 |
| htf1 | 52.9% | 1.05 | +0.017 | 295 | 7.5% | 1.03 | +0.010 |
| htf4 | 51.0% | 0.95 | -0.017 | 351 | 8.8% | 1.01 | +0.005 |
| htfAll | 51.9% | 1.01 | +0.003 | 183 | 6.6% | 0.98 | -0.008 |
| dailyAlign | 48.4% | 0.87 | -0.050 | 504 | 8.1% | 0.89 | -0.045 |
| atrHi | 47.9% | 0.88 | -0.041 | 639 | 7.7% | 0.97 | -0.009 |
| atrMid | 49.8% | 0.90 | -0.037 | 620 | 9.4% | 0.96 | -0.014 |
| atrLo | 50.2% | 0.88 | -0.047 | 426 | 9.4% | 0.91 | -0.039 |
| disp2 | 45.7% | 0.81 | -0.069 | 495 | 7.9% | 0.93 | -0.027 |
| sizeMid | 48.5% | 0.89 | -0.040 | 524 | 7.6% | 0.96 | -0.015 |
| sizeBig | 45.9% | 0.82 | -0.064 | 327 | 8.0% | 0.96 | -0.016 |
| sizeSmall | 50.3% | 0.91 | -0.032 | 740 | 8.5% | 0.94 | -0.022 |
| ob | 0.0% | 0.00 | +0.000 | 0 | 0.0% | 0.00 | +0.000 |
| sweepSess | 50.5% | 0.90 | -0.038 | 503 | 8.7% | 0.98 | -0.008 |
| noNews | 48.8% | 0.88 | -0.044 | 1053 | 8.3% | 0.94 | -0.024 |
| noNewsAll | 49.8% | 0.92 | -0.028 | 952 | 8.6% | 0.98 | -0.006 |
| minStop2 | 48.8% | 0.88 | -0.042 | 1063 | 8.4% | 0.95 | -0.021 |
| minStop3 | 48.9% | 0.89 | -0.040 | 1060 | 8.3% | 0.95 | -0.020 |
| minStop4 | 48.8% | 0.89 | -0.041 | 1057 | 8.1% | 0.94 | -0.022 |
| volExp | 46.3% | 0.83 | -0.062 | 622 | 8.2% | 0.92 | -0.030 |
| ceReached | 0.0% | 0.00 | +0.000 | 0 | 0.0% | 0.00 | +0.000 |
| midWeek | 48.9% | 0.88 | -0.043 | 660 | 8.8% | 0.96 | -0.016 |
| noFriday | 48.9% | 0.89 | -0.038 | 846 | 7.8% | 0.93 | -0.025 |
| ret4Pos | 48.8% | 0.88 | -0.044 | 1064 | 8.4% | 0.94 | -0.022 |

### ORB

| Filter | 1R|8 win | 1R PF | 1R Exp | Trades | 2R|8 target | 2R PF | 2R Exp |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| sessAsia | 0.0% | 0.00 | +0.000 | 0 | 0.0% | 0.00 | +0.000 |
| sessLondon | 48.4% | 0.74 | -0.138 | 564 | 23.4% | 0.77 | -0.152 |
| sessNyam | 48.7% | 0.85 | -0.073 | 483 | 21.7% | 1.02 | +0.012 |
| sessNypm | 52.4% | 0.93 | -0.028 | 82 | 15.9% | 0.67 | -0.191 |
| sessActive | 48.5% | 0.79 | -0.108 | 1047 | 22.6% | 0.87 | -0.076 |
| sbAny | 48.1% | 0.80 | -0.095 | 231 | 16.9% | 1.00 | -0.001 |
| sbAM | 48.2% | 0.82 | -0.085 | 226 | 17.3% | 1.02 | +0.010 |
| sbPM | 40.0% | 0.18 | -0.527 | 5 | 0.0% | 0.18 | -0.527 |
| htf1 | 50.2% | 0.87 | -0.063 | 496 | 22.8% | 0.91 | -0.056 |
| htf4 | 49.4% | 0.81 | -0.094 | 443 | 22.6% | 0.96 | -0.023 |
| htfAll | 52.3% | 0.92 | -0.038 | 279 | 23.7% | 1.02 | +0.012 |
| dailyAlign | 50.1% | 0.84 | -0.081 | 561 | 23.4% | 0.94 | -0.037 |
| atrHi | 49.4% | 0.82 | -0.085 | 733 | 20.2% | 0.86 | -0.083 |
| atrMid | 49.6% | 0.80 | -0.100 | 686 | 24.1% | 0.84 | -0.098 |
| atrLo | 47.9% | 0.75 | -0.133 | 397 | 25.7% | 0.86 | -0.087 |
| disp2 | 52.9% | 1.32 | +0.121 | 17 | 23.5% | 1.50 | +0.191 |
| sizeMid | 47.6% | 0.86 | -0.070 | 63 | 23.8% | 0.83 | -0.103 |
| sizeBig | 48.8% | 0.80 | -0.102 | 1130 | 22.1% | 0.86 | -0.084 |
| sizeSmall | 0.0% | 0.00 | +0.000 | 0 | 0.0% | 0.00 | +0.000 |
| ob | 0.0% | 0.00 | +0.000 | 0 | 0.0% | 0.00 | +0.000 |
| sweepSess | 0.0% | 0.00 | +0.000 | 0 | 0.0% | 0.00 | +0.000 |
| noNews | 49.0% | 0.80 | -0.098 | 1126 | 22.2% | 0.86 | -0.081 |
| noNewsAll | 48.6% | 0.79 | -0.107 | 1031 | 21.9% | 0.85 | -0.090 |
| minStop2 | 48.7% | 0.79 | -0.103 | 1127 | 22.0% | 0.86 | -0.086 |
| minStop3 | 48.4% | 0.79 | -0.104 | 1107 | 21.4% | 0.85 | -0.092 |
| minStop4 | 48.4% | 0.81 | -0.094 | 1063 | 21.0% | 0.86 | -0.082 |
| volExp | 49.9% | 0.84 | -0.077 | 808 | 22.3% | 0.90 | -0.060 |
| ceReached | 0.0% | 0.00 | +0.000 | 0 | 0.0% | 0.00 | +0.000 |
| midWeek | 46.8% | 0.75 | -0.125 | 679 | 21.5% | 0.83 | -0.104 |
| noFriday | 48.0% | 0.78 | -0.110 | 891 | 22.3% | 0.87 | -0.078 |
| ret4Pos | 49.1% | 0.80 | -0.099 | 1001 | 22.5% | 0.90 | -0.056 |

## Meta frontier (descriptive; combined canonical rows ranked by pooled money score)

| Rank cut | Candidates | 1R|8 win | 1R PF | 1R trades | 2R|8 target | 2R PF | 2R trades |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| top5 | 164 | 43.3% | 0.62 | 127 | 9.5% | 0.70 | 126 |
| top10 | 327 | 47.4% | 0.79 | 249 | 10.9% | 0.85 | 248 |
| top20 | 654 | 46.5% | 0.77 | 488 | 12.2% | 0.81 | 482 |
| top40 | 1307 | 48.3% | 0.79 | 996 | 15.7% | 0.85 | 985 |
| top60 | 1960 | 47.7% | 0.78 | 1445 | 15.9% | 0.84 | 1425 |

## Oracle bounds (canonical variant, 2R|8)

| Family | Candidates | 2R winners | Base rate | Oracle @30 | Oracle @100 |
| --- | ---: | ---: | ---: | ---: | ---: |
| F1 | 652 | 127 | 19.5% | 100% | 100% |
| ICT2022 | 415 | 49 | 11.8% | 100% | 49% |
| SB | 72 | 9 | 12.5% | 30% | 9% |
| SWEEP | 1069 | 90 | 8.4% | 100% | 90% |
| ORB | 1130 | 250 | 22.1% | 100% | 100% |

## Gap analysis

**Q1 — does any 15m family clear the paper gate (PF > 1.2, >= 100 trades)?** No. The strongest selected family config is SB (PF 2.37, 17 trades, exp +0.412R); the highest-expectancy selected config is SB (+0.412R, PF 2.37). Compare v7's XAU15 stack (PF 1.15, 177 trades): v9's wider family set and shrinkage selection did not move the frontier past the gate.

**Q2 — frequency.** Test-span setup rates: F1 0.35/day, ICT2022 0.22/day, SB 0.05/day, SWEEP 0.58/day, ORB 0.61/day. Selected-config trade rates: F1 0.15/day, ICT2022 0.15/day, SB 0.01/day, SWEEP 0.22/day, ORB 0.19/day. Some configs reach >= 1 trade/day (see verdicts).

**Q3 — ranking skill.** Weighted test AUCs: money1R 0.493, target2R 0.682, money2R 0.506, money-15m-only 0.512. 80% target-hit at 2R needs binormal AUC ≈ 0.85+ at these base rates (~20-30% 2R winners); observed ranking remains ~0.5-0.65, so the 80% gap is a precision gap, not an arithmetic one (oracle bounds are 100% @30 for every family).

**Q4 — what would have to change?** Break-even spreads of the selected configs (table above) show how much execution improvement would be needed; alternatively ranking AUC would need to rise from ~0.49 to ~0.75+ for PF>1.2 at >= 100 trades with these base rates, or the event families would need a gross edge closer to the 1h family's (gross PF ~1.3) instead of the 15m gross PF ~0.95-1.1 measured here and in v7.

**Q5 — the 150-200 trades/year band.** No in-band config clears PF > 1.0 (both PF tiers empty). Band-targeted combined: FRONTIER175|combined at win 38.6%, PF 0.82, 193/yr. Highest win rate in band: SWEEP|mkt|P075|8 win 53.3%, PF 0.91 — most trades win by count, yet the system still loses after costs because the average loss is larger than the average win. Frontier (combined): ~100/yr win 39.8% PF 0.81; 150-200/yr win 38.6% PF 0.82; ~300/yr win 41.8% PF 0.86; ~500/yr target caps at 358/yr win 50.3% PF 0.82. Frequency is not the binding constraint — combined rows supply it, and single families cap below the band — money-ranking precision after spread costs is. What would have to change for the band to work: PF must cross 1.0, which needs either a cheaper spread (break-even spreads in the config tables), a money-ranking AUC well above the ~0.49 measured, or trading the 1h edge at 15m frequency by stacking independent 1h families instead of forcing 15m events.

## Caveats

- Fills are mid-price opens with a round-trip spread charge. Real 15m scalping crosses the spread on entry and exit, suffers slippage on fast candles, and stops can gap through news — live results would be worse, especially around the 08:30 ET releases and rollovers. Same-candle stop/target ambiguity is SL-first (conservative); intrabar path inside a 15m candle is unknowable from OHLC.
- Dukascopy XAUUSD is a CFD bid/ask-mid feed aggregated from minute data; wicks can differ from a broker feed. GC 15m history is ~60 days (Yahoo cap) and PAXG trades 24/7 with wider real spreads, so neither is used as primary evidence here.
- One position at a time per portfolio. Overlapping family signals are resolved by the busy rule; a combined multi-family scalper would correlate risk. Trades/day uses 1855 UTC dates with candles in the test span.
- News calendar: FOMC exact 2019-2026; NFP rule-based (first Friday); CPI rule-approximate with ±1d tolerance, so noNewsAll excludes ~2 days/month around an approximate date.
- Silver Bullet windows use entry-candle open inside 10:00-11:00 / 14:00-15:00 America/New_York (DST-aware via Intl). ICT 2022 uses the lab's premium/discount gate and genuine-sweep anchor; it is one faithful operationalisation of the model, not the only one.
- Meta training pools 15m rows with 1h F1 rows (same schema; 1h label horizon is 8h vs 2h at 15m — the tf15 feature lets the model separate them, disclosed). Pooled rows are correlated (shared underlying minutes across families), so pooled n overstates independent evidence; per-fold test AUCs and per-year rows carry the honest weight.
- Descriptive tables (base grid, ablation, frontier) are test-scored: their best rows are hypotheses. Only per-family selected configs, predeclared configs and meta@tau rows are selection-clean.

## Reproduce

`node benchmark-v9-scalp15.mjs` · `node test-v9.mjs` · machine-readable results in `model/benchmark-v9-scalp15-results.json`. Data files >4MB are not in the repo; reproduce with `node data/fetch-v5.mjs` and `node data/fetch-v7.mjs`.
