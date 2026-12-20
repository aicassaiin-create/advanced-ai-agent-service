# Trading Pipeline v7 — SCALPING: MSS+displacement FVG on gold 5m/15m vs realistic costs

> Paper trading only. Education/research tooling, **not financial advice**.
> Past backtest performance does not predict future results. No real orders
> were placed; no exchange/broker account is connected; no API keys are used.
> No profit is promised or implied by any number below. Every win rate
> states its target geometry and spread scenario and carries a Wilson 95% CI.

Generated: 2026-12-20T04:53:26.288Z · Runtime 9s

## Benchmark definition

- **Question (Siddarth, 2026-12-20: "Should be scalping"):** does the proven gold event family — MSS+displacement FVG (v4.1 frontier 68.8% at 1R on 1h; v6 partial-exit 63.2% money-win) — survive as a **scalping** strategy on 5m/15m once realistic spread costs are charged on every trade? Scalping here: 5m/15m entries, holds of minutes to ~2h, tight zone stops, quick targets, multiple trades/day possible.
- **Geometry (pre-stated, frozen):** MSS+disp FVG (dispK 1.5, size >= 0.1 ATR of TF), entries edge / q25, expiry 6/10 candles, stop beyond far zone edge + 0.1·ATR(touch), min-risk 0.3·ATR(touch), targets 0.75/1/1.5/2R, time stops 8/12/24 candles, entry at next candle open (mid), SL-first. One position at a time per portfolio (lab busy rule).
- **Costs (decisive at scalping scale):** netR = grossR − spread/stopDist, spread ∈ {0.20, 0.30, 0.50} USD/oz round trip. Headline spread 0.30 (matches the live paper engine's cost assumption). Min-stop filter variants: stopDist >= 2× / 3× spread.
- **Protocol:** global expanding time folds, 5 test blocks 2022-01-01 → 2026-12-19; train admissible only if labelEnd <= testStart (purge + embargo of the full 24-candle outcome horizon). Meta = pooled GBDT (meta-v4 machinery) on edge/expiry-10 events, labels = 1R target-hit at time stop 12 / spread 0.30, tau tuned on inner-OOF expectancy (min 30 trades). A second meta variant (**metaMoney**) uses cost-aware labels (net R > 0 at the same geometry) with the identical tau rule — it tests whether target-hit labels are cost-blind at scalping stop distances. Selection-clean stack: (entry, expiry, timeStop, filter) chosen per fold on the last 30% of the train period, frozen, scored once. Base config per TF chosen on pre-2022 events only. Everything else is descriptive and labelled.
- **Milestone framing:** Siddarth's 80% at 1:2 = target-hit rate >= 80% at 2R with >= 30 test trades AND PF > 1 at 0.30 spread, selection-clean configs only. Realistic scalping frontier reported alongside: max PF with >= 100 test trades; max win rate with PF > 1 (>= 30 trades), both at 0.30.
- **Win definitions:** win = net R > 0 after spread cost (money win). Target-hit = target barrier reached before stop (time exits with net R > 0 are money wins, not target hits). The 80%@2R verdict uses target-hit rate.

## Data secured

| Series | Role | File | Candles | Range | Gaps (max) |
| --- | --- | --- | --- | --- | --- |
| XAU5 (Spot gold XAU/USD (Dukascopy CFD feed, bid/ask mid)) | primary | data/XAUUSD-5m-long.json | 565261 | 2019-01-01 → 2026-12-18 | 2071 (76.33h) |
| XAU15 (Spot gold XAU/USD (Dukascopy CFD feed, bid/ask mid)) | primary | data/XAUUSD-15m-long.json | 188432 | 2019-01-01 → 2026-12-18 | 2063 (76.5h) |
| GC5 (COMEX gold futures (XAUUSD proxy)) | transfer | data/GC-5m.json | 11049 | 2026-10-22 → 2026-12-18 | 50 (53.17h) |
| GC15 (COMEX gold futures (XAUUSD proxy)) | transfer | data/GC-15m-long.json | 3695 | 2026-10-22 → 2026-12-18 | 41 (53h) |
| PAXG5 (PAX Gold tokenized gold (24/7 cross-check)) | transfer | data/PAXG-5m.json | 170046 | 2025-05-08 → 2026-12-20 | 0 (0.08h) |
| PAXG15 (PAX Gold tokenized gold (24/7 cross-check)) | transfer | data/PAXG-USD-15m.json | 56679 | 2025-05-08 → 2026-12-20 | 0 (0.25h) |

Dukascopy XAUUSD is a spot CFD bid/ask-mid feed (min1 aggregated; the same source as v5's long history) — the closest series here to tradeable spot; spreads are modelled explicitly because mid-price fills do not pay the spread by themselves. GC=F (Yahoo) intraday history is capped at ~60 days, so GC 5m/15m cover only Oct–Dec 2026 and act as a transfer cross-check inside the final test fold, not as independent long-run evidence. PAXG (Coinbase) trades 24/7 including weekends when spot gold is closed; its effective spreads are wider than spot — PAXG rows use the same spread scenarios for comparability and should be read as optimistic for that venue.

## Candidate accounting (MSS+disp FVG, size >= 0.1 ATR)

| Series | FVGs | MSS+disp | Events (4 entry variants) | No-touch | Censored | Invalid (min-risk/entry) | EMA signals | EMA events |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| XAU5 | 123905 | 3718 | 8551 | 4482 | 0 | 1839 | 84117 | 84116 |
| XAU15 | 37718 | 1346 | 3046 | 1692 | 0 | 646 | 28502 | 28499 |
| GC5 | 2520 | 67 | 157 | 71 | 0 | 40 | 1529 | 1528 |
| GC15 | 769 | 14 | 20 | 24 | 0 | 12 | 544 | 541 |
| PAXG5 | 71450 | 1695 | 3771 | 1885 | 4 | 1120 | 14793 | 14790 |
| PAXG15 | 16093 | 466 | 1054 | 541 | 0 | 269 | 7359 | 7356 |

## Headline verdicts

- **80% at 1:2 (scalping): NOT hit.** Closest selection-clean config at 2R with >= 30 trades: **XAU15 stack** — target-hit 35.0% [28%–42%], money-win 42.9%, 177 trades, PF 1.15, +0.092R at 0.30 spread.
- **Does scalping survive 0.30 USD/oz spread?** Best selection-clean PF with >= 100 test trades: **XAU15 stack at 2R** — PF 1.15, win 42.9% [36%–50%], 177 trades, +0.092R, 0.11 trades/day.
- **Max win rate with PF > 1 (>= 30 trades, 0.30):** **XAU15 stack at 1.5R** — 48.0% [41%–55%], PF 1.12, 177 trades.
- **Paper-portfolio gate (PF > 1.2 at 0.30 with >= 100 test trades):** not cleared — no scalping portfolio spec added.
- **Meta ranking:** target-hit-label meta@tau underperforms the unfiltered base on every XAU arena despite test AUCs of 0.50–0.64 (cost-blind selection — see Meta diagnostics). Cost-aware metaMoney@tau: XAU5 PF 0.65 @1R (496 trades), XAU15 PF 0.85 @1R (239 trades), XAUpool PF 0.70 @1R. The rule-based session stacks beat both metas.

Oracle bounds at 2R (perfect ranking of edge-10 test candidates; caps what selection can achieve):

| Arena | Test candidates | 2R winners (ts12) | Oracle @30 trades | 2R winners (ts24) | Oracle @30 (ts24) |
| --- | --- | --- | --- | --- | --- |
| XAU5 | 1416 | 333 | 100% | 399 | 100% |
| XAU15 | 526 | 118 | 100% | 159 | 100% |
| XAUpool | 1942 | 451 | 100% | 558 | 100% |
| GC5 | 44 | 13 | 43% | 13 | 43% |
| GC15 | 5 | 1 | 3% | 1 | 3% |
| PAXG5 | 1132 | 261 | 100% | 324 | 100% |
| PAXG15 | 303 | 78 | 100% | 86 | 100% |

## Selection-clean stacks (headline; 0.30 spread)

Per-fold chosen configs (validation = last 30% of train period):

| Fold | Test window | Meta train (edge-10) | OOF AUC | tau | XAU5 stack | XAU15 stack | XAUpool stack |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 0 | 2022-01-01 → 2022-12-29 | 1406 | 0.566 | 0.375 | edge-10 ts24 [dispStrong] | edge-6 ts24 [atrLo] | q25-10 ts24 [minStop3] |
| 1 | 2022-12-29 → 2023-12-27 | 1812 | 0.563 | 0.4 | edge-6 ts24 [ny13_16] | q25-10 ts24 [asiaOnly] | q25-6 ts24 [minStop3] |
| 2 | 2023-12-27 → 2024-12-23 | 2218 | 0.570 | 0.475 | edge-6 ts24 [ny13_16] | edge-6 ts24 [htfBoth] | edge-10 ts24 [ny13_16] |
| 3 | 2024-12-23 → 2025-12-21 | 2604 | 0.570 | 0.475 | edge-6 ts24 [ny13_16] | edge-6 ts24 [asiaOnly] | edge-6 ts12 [minStop3] |
| 4 | 2025-12-21 → 2026-12-19 | 3341 | 0.566 | 0.5 | q25-10 ts24 [ny13_16] | edge-6 ts24 [ob] | q25-10 ts24 [ny13_16] |

(* = fallback: insufficient validation trades.)

### XAU5

| Config | Win rate [95% CI] | Target-hit | Trades | PF | Exp (R) | AvgW/L | Max DD | Avg hold | Trades/day |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| stack @1R | 52.5% [47%–58%] | 50.2% | 305 | 0.83 | -0.093 | 0.84/-1.13 | 31.3% | 27m | 0.20 |
| stack @2R | 40.8% [35%–46%] | 30.9% | 304 | 0.98 | -0.013 | 1.59/-1.11 | 31.1% | 43m | 0.20 |
| meta@tau @0.75R | 54.1% [50%–58%] | 54.4% | 623 | 0.48 | -0.289 | 0.50/-1.22 | 84.6% | 17m | 0.40 |
| meta@tau @1R | 49.0% [45%–53%] | 46.5% | 622 | 0.55 | -0.286 | 0.71/-1.24 | 83.9% | 20m | 0.40 |
| meta@tau @1.5R | 41.9% [38%–46%] | 33.2% | 620 | 0.62 | -0.271 | 1.05/-1.23 | 82.5% | 26m | 0.40 |
| meta@tau @2R | 37.4% [34%–41%] | 23.9% | 620 | 0.65 | -0.269 | 1.31/-1.22 | 82.9% | 30m | 0.40 |
| metaMoney@tau @1R | 48.0% [44%–52%] | 44.4% | 496 | 0.65 | -0.198 | 0.78/-1.10 | 64.3% | 23m | 0.32 |
| metaMoney@tau @2R | 38.1% [34%–42%] | 23.6% | 496 | 0.77 | -0.155 | 1.36/-1.09 | 57.6% | 32m | 0.32 |

### XAU15

| Config | Win rate [95% CI] | Target-hit | Trades | PF | Exp (R) | AvgW/L | Max DD | Avg hold | Trades/day |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| stack @1R | 50.8% [44%–58%] | 48.6% | 177 | 0.85 | -0.081 | 0.88/-1.08 | 24.2% | 84m | 0.11 |
| stack @2R | 42.9% [36%–50%] | 35.0% | 177 | 1.15 | +0.092 | 1.66/-1.08 | 22.6% | 124m | 0.11 |
| meta@tau @0.75R | 55.0% [48%–62%] | 52.3% | 218 | 0.69 | -0.151 | 0.60/-1.08 | 30.7% | 52m | 0.14 |
| meta@tau @1R | 47.2% [41%–54%] | 40.4% | 218 | 0.66 | -0.192 | 0.79/-1.07 | 37.4% | 67m | 0.14 |
| meta@tau @1.5R | 40.4% [34%–47%] | 28.4% | 218 | 0.69 | -0.200 | 1.09/-1.07 | 40.6% | 82m | 0.14 |
| meta@tau @2R | 37.8% [32%–44%] | 20.7% | 217 | 0.72 | -0.185 | 1.28/-1.07 | 40.6% | 90m | 0.14 |
| metaMoney@tau @1R | 51.0% [45%–57%] | 43.1% | 239 | 0.85 | -0.074 | 0.80/-0.99 | 30.3% | 74m | 0.15 |
| metaMoney@tau @2R | 42.3% [36%–49%] | 25.1% | 239 | 1.01 | +0.005 | 1.37/-1.00 | 30.6% | 99m | 0.15 |

### XAUpool

| Config | Win rate [95% CI] | Target-hit | Trades | PF | Exp (R) | AvgW/L | Max DD | Avg hold | Trades/day |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| stack @1R | 48.7% [45%–52%] | 45.5% | 895 | 0.73 | -0.148 | 0.83/-1.08 | 76.9% | 43m | 0.58 |
| stack @2R | 36.9% [34%–40%] | 27.1% | 881 | 0.84 | -0.111 | 1.52/-1.07 | 72.4% | 60m | 0.57 |
| meta@tau @0.75R | 54.0% [51%–57%] | 53.6% | 815 | 0.52 | -0.261 | 0.53/-1.18 | 88.9% | 26m | 0.53 |
| meta@tau @1R | 48.5% [45%–52%] | 45.0% | 813 | 0.57 | -0.266 | 0.73/-1.20 | 89.2% | 32m | 0.53 |
| meta@tau @1.5R | 41.4% [38%–45%] | 32.1% | 806 | 0.63 | -0.257 | 1.07/-1.19 | 88.3% | 40m | 0.52 |
| meta@tau @2R | 37.3% [34%–41%] | 23.1% | 804 | 0.66 | -0.256 | 1.31/-1.19 | 88.5% | 45m | 0.52 |
| metaMoney@tau @1R | 48.5% [45%–52%] | 43.6% | 714 | 0.70 | -0.167 | 0.78/-1.06 | 71.7% | 39m | 0.46 |
| metaMoney@tau @2R | 39.0% [35%–43%] | 23.8% | 711 | 0.82 | -0.116 | 1.36/-1.06 | 63.5% | 53m | 0.46 |

### GC5

| Config | Win rate [95% CI] | Target-hit | Trades | PF | Exp (R) | AvgW/L | Max DD | Avg hold | Trades/day |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| stack @1R | 47.7% [34%–62%] | 38.6% | 44 | 0.76 | -0.120 | 0.79/-0.95 | 8.7% | 25m | 0.88 |
| stack @2R | 40.9% [28%–56%] | 29.5% | 44 | 1.04 | +0.023 | 1.45/-0.97 | 7.5% | 31m | 0.88 |
| meta@tau @0.75R | 0.0% [0%–100%] | 0.0% | 0 | 0.00 | +0.000 | 0.00/0.00 | 0.0% | 0m | 0.00 |
| meta@tau @1R | 0.0% [0%–100%] | 0.0% | 0 | 0.00 | +0.000 | 0.00/0.00 | 0.0% | 0m | 0.00 |
| meta@tau @1.5R | 0.0% [0%–100%] | 0.0% | 0 | 0.00 | +0.000 | 0.00/0.00 | 0.0% | 0m | 0.00 |
| meta@tau @2R | 0.0% [0%–100%] | 0.0% | 0 | 0.00 | +0.000 | 0.00/0.00 | 0.0% | 0m | 0.00 |
| metaMoney@tau @1R | 40.0% [17%–69%] | 40.0% | 10 | 0.69 | -0.168 | 0.95/-0.91 | 4.5% | 29m | 0.20 |
| metaMoney@tau @2R | 40.0% [17%–69%] | 30.0% | 10 | 1.12 | +0.063 | 1.53/-0.91 | 3.5% | 36m | 0.20 |

### GC15

| Config | Win rate [95% CI] | Target-hit | Trades | PF | Exp (R) | AvgW/L | Max DD | Avg hold | Trades/day |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| stack @1R | 40.0% [12%–77%] | 40.0% | 5 | 0.65 | -0.216 | 0.98/-1.01 | 1.1% | 90m | 0.10 |
| stack @2R | 20.0% [4%–62%] | 20.0% | 5 | 0.49 | -0.416 | 1.99/-1.02 | 3.0% | 120m | 0.10 |
| meta@tau @0.75R | 0.0% [0%–100%] | 0.0% | 0 | 0.00 | +0.000 | 0.00/0.00 | 0.0% | 0m | 0.00 |
| meta@tau @1R | 0.0% [0%–100%] | 0.0% | 0 | 0.00 | +0.000 | 0.00/0.00 | 0.0% | 0m | 0.00 |
| meta@tau @1.5R | 0.0% [0%–100%] | 0.0% | 0 | 0.00 | +0.000 | 0.00/0.00 | 0.0% | 0m | 0.00 |
| meta@tau @2R | 0.0% [0%–100%] | 0.0% | 0 | 0.00 | +0.000 | 0.00/0.00 | 0.0% | 0m | 0.00 |
| metaMoney@tau @1R | 0.0% [0%–66%] | 0.0% | 2 | 0.00 | -1.016 | 0.00/-1.02 | 2.0% | 128m | 0.04 |
| metaMoney@tau @2R | 0.0% [0%–66%] | 0.0% | 2 | 0.00 | -1.016 | 0.00/-1.02 | 2.0% | 128m | 0.04 |

### PAXG5

| Config | Win rate [95% CI] | Target-hit | Trades | PF | Exp (R) | AvgW/L | Max DD | Avg hold | Trades/day |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| stack @1R | 48.5% [44%–54%] | 39.3% | 377 | 0.76 | -0.116 | 0.77/-0.95 | 38.7% | 28m | 0.64 |
| stack @2R | 42.6% [38%–48%] | 20.5% | 376 | 0.91 | -0.047 | 1.18/-0.96 | 25.4% | 35m | 0.64 |
| meta@tau @0.75R | 50.0% [29%–71%] | 44.4% | 18 | 0.51 | -0.263 | 0.54/-1.07 | 6.3% | 19m | 0.03 |
| meta@tau @1R | 50.0% [29%–71%] | 44.4% | 18 | 0.72 | -0.152 | 0.77/-1.07 | 5.4% | 21m | 0.03 |
| meta@tau @1.5R | 38.9% [20%–61%] | 27.8% | 18 | 0.62 | -0.258 | 1.07/-1.10 | 5.9% | 26m | 0.03 |
| meta@tau @2R | 38.9% [20%–61%] | 22.2% | 18 | 0.72 | -0.189 | 1.25/-1.10 | 5.7% | 29m | 0.03 |
| metaMoney@tau @1R | 49.4% [43%–56%] | 43.1% | 255 | 0.82 | -0.091 | 0.84/-1.00 | 30.0% | 24m | 0.43 |
| metaMoney@tau @2R | 41.2% [35%–47%] | 22.4% | 255 | 0.91 | -0.053 | 1.30/-1.00 | 22.5% | 33m | 0.43 |

### PAXG15

| Config | Win rate [95% CI] | Target-hit | Trades | PF | Exp (R) | AvgW/L | Max DD | Avg hold | Trades/day |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| stack @1R | 46.9% [39%–55%] | 40.0% | 160 | 0.76 | -0.120 | 0.83/-0.96 | 23.7% | 68m | 0.27 |
| stack @2R | 40.0% [33%–48%] | 24.4% | 160 | 0.98 | -0.012 | 1.40/-0.95 | 14.6% | 83m | 0.27 |
| meta@tau @0.75R | 0.0% [0%–49%] | 0.0% | 4 | 0.00 | -1.076 | 0.00/-1.08 | 4.2% | 23m | 0.01 |
| meta@tau @1R | 0.0% [0%–49%] | 0.0% | 4 | 0.00 | -1.076 | 0.00/-1.08 | 4.2% | 23m | 0.01 |
| meta@tau @1.5R | 0.0% [0%–49%] | 0.0% | 4 | 0.00 | -1.076 | 0.00/-1.08 | 4.2% | 23m | 0.01 |
| meta@tau @2R | 0.0% [0%–49%] | 0.0% | 4 | 0.00 | -1.076 | 0.00/-1.08 | 4.2% | 23m | 0.01 |
| metaMoney@tau @1R | 39.8% [30%–50%] | 33.0% | 88 | 0.56 | -0.255 | 0.81/-0.96 | 26.2% | 74m | 0.15 |
| metaMoney@tau @2R | 36.4% [27%–47%] | 23.9% | 88 | 0.86 | -0.088 | 1.45/-0.96 | 18.3% | 83m | 0.15 |

Meta test AUC by fold/arena (edge-10 candidates; 0.5 = no ranking skill; target-hit labels / money labels):

| Fold | XAU5 | XAU15 | XAUpool | GC5 | GC15 | PAXG5 | PAXG15 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 0 | 0.532/0.516 (n=306) | 0.615/0.580 (n=101) | 0.553/0.535 (n=407) | — (n=0) | — (n=0) | — (n=0) | — (n=0) |
| 1 | 0.571/0.559 (n=292) | 0.524/0.477 (n=113) | 0.555/0.534 (n=405) | — (n=0) | — (n=0) | — (n=0) | — (n=0) |
| 2 | 0.582/0.523 (n=270) | 0.559/0.477 (n=116) | 0.580/0.508 (n=386) | — (n=0) | — (n=0) | — (n=0) | — (n=0) |
| 3 | 0.518/0.514 (n=262) | 0.626/0.567 (n=104) | 0.550/0.530 (n=366) | — (n=0) | — (n=0) | 0.636/0.499 (n=290) | 0.546/0.482 (n=83) |
| 4 | 0.528/0.469 (n=286) | 0.502/0.503 (n=92) | 0.522/0.477 (n=378) | 0.545/0.400 (n=44) | 0.333/0.000 (n=5) | 0.567/0.494 (n=842) | 0.503/0.434 (n=220) |

## Meta diagnostics — why the meta underperforms the stacks

Probability mass at/above tau per fold/arena (edge-10 test candidates). A fold whose calibrated probabilities collapse below tau abstains entirely — visible below as 0%:

| Fold | tau (target/money) | XAU5 | XAU15 | XAUpool | GC5 | GC15 | PAXG5 | PAXG15 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 0 | 0.375/0.5 | 96%/28% (med 0.46/0.49) | 96%/45% (med 0.46/0.50) | 96%/32% (med 0.46/0.49) | — | — | — | — |
| 1 | 0.4/0.5 | 98%/24% (med 0.47/0.49) | 95%/39% (med 0.47/0.50) | 97%/28% (med 0.47/0.49) | — | — | — | — |
| 2 | 0.475/0.475 | 16%/72% (med 0.44/0.48) | 9%/77% (med 0.44/0.49) | 13%/74% (med 0.44/0.49) | — | — | — | — |
| 3 | 0.475/0.475 | 2%/29% (med 0.42/0.47) | 4%/32% (med 0.40/0.47) | 2%/30% (med 0.41/0.47) | — | — | 6%/25% (med 0.40/0.46) | 5%/36% (med 0.40/0.47) |
| 4 | 0.5/0.475 | 0%/24% (med 0.41/0.47) | 0%/32% (med 0.39/0.47) | 0%/26% (med 0.41/0.47) | 0%/23% (med 0.41/0.47) | 0%/40% (med 0.37/0.47) | 0%/22% (med 0.38/0.47) | 0%/26% (med 0.40/0.47) |

Cost-blindness check — what the meta selects vs the full candidate pool (1R/ts12 geometry; gross PF excludes spread):

| Arena | Pool | n | Avg stopDist (USD) | Avg costR @0.30 | Gross PF | Target-hit rate |
| --- | --- | --- | --- | --- | --- | --- |
| XAU5 | all candidates | 1416 | 3.91 | 0.193 | 0.93 | 43.5% |
| XAU5 | meta-selected | 625 | 1.73 | 0.287 | 1.00 | 46.4% |
| XAU5 | metaMoney-selected | 496 | 3.41 | 0.171 | 0.94 | 44.4% |
| XAU15 | all candidates | 526 | 7.01 | 0.094 | 0.94 | 40.5% |
| XAU15 | meta-selected | 218 | 3.39 | 0.139 | 0.89 | 40.4% |
| XAU15 | metaMoney-selected | 240 | 5.66 | 0.097 | 1.06 | 43.3% |
| XAUpool | all candidates | 1942 | 4.75 | 0.166 | 0.93 | 42.7% |
| XAUpool | meta-selected | 843 | 2.16 | 0.249 | 0.97 | 44.8% |
| XAUpool | metaMoney-selected | 736 | 4.14 | 0.147 | 0.98 | 44.0% |
| GC5 | all candidates | 44 | 7.41 | 0.061 | 0.87 | 38.6% |
| GC5 | meta-selected | 0 | — | — | — | — |
| GC5 | metaMoney-selected | 10 | 7.46 | 0.047 | 0.77 | 40.0% |
| PAXG5 | all candidates | 1132 | 6.23 | 0.113 | 1.00 | 41.1% |
| PAXG5 | meta-selected | 18 | 3.22 | 0.141 | 0.98 | 44.4% |
| PAXG5 | metaMoney-selected | 256 | 6.25 | 0.078 | 0.98 | 43.4% |

Reading: if meta-selected trades carry smaller stop distances (higher costR) than the pool while their gross PF is no better, the target-hit ranking is selecting for cheap-to-hit targets rather than money — the signature of cost-blind labels at scalping scale. metaMoney's labels price the spread in; its rows show whether that fixes the selection.

## Target × spread matrices (pre-2022 base; meta@tau)

### XAU5 — base edge-10 ts24 [none] (chosen pre-2022: -0.346R, 1043 trades)

| Target | Spread | Base win [CI] | Base PF | Base Exp | Base trades | Meta win [CI] | Meta PF | Meta Exp | Meta trades |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 0.75R | 0.20 | 55.5% [53%–58%] | 0.69 | -0.156 | 1413 | 56.2% [52%–60%] | 0.62 | -0.194 | 623 |
| 0.75R | 0.30 | 54.4% [52%–57%] | 0.59 | -0.220 | 1413 | 54.1% [50%–58%] | 0.48 | -0.289 | 623 |
| 0.75R | 0.50 | 50.8% [48%–53%] | 0.43 | -0.349 | 1413 | 48.2% [44%–52%] | 0.29 | -0.481 | 623 |
| 1R | 0.20 | 49.1% [46%–52%] | 0.73 | -0.154 | 1412 | 49.7% [46%–54%] | 0.67 | -0.190 | 622 |
| 1R | 0.30 | 48.5% [46%–51%] | 0.64 | -0.218 | 1412 | 49.0% [45%–53%] | 0.55 | -0.286 | 622 |
| 1R | 0.50 | 46.4% [44%–49%] | 0.49 | -0.346 | 1412 | 45.3% [41%–49%] | 0.36 | -0.477 | 622 |
| 1.5R | 0.20 | 40.9% [38%–43%] | 0.79 | -0.135 | 1406 | 42.1% [38%–46%] | 0.73 | -0.175 | 620 |
| 1.5R | 0.30 | 40.7% [38%–43%] | 0.71 | -0.199 | 1406 | 41.9% [38%–46%] | 0.62 | -0.271 | 620 |
| 1.5R | 0.50 | 39.8% [37%–42%] | 0.58 | -0.327 | 1406 | 40.0% [36%–44%] | 0.44 | -0.461 | 620 |
| 2R | 0.20 | 35.7% [33%–38%] | 0.82 | -0.131 | 1403 | 37.7% [34%–42%] | 0.75 | -0.174 | 620 |
| 2R | 0.30 | 35.4% [33%–38%] | 0.74 | -0.195 | 1403 | 37.4% [34%–41%] | 0.65 | -0.269 | 620 |
| 2R | 0.50 | 35.0% [33%–38%] | 0.62 | -0.323 | 1403 | 36.5% [33%–40%] | 0.48 | -0.460 | 620 |

### XAU15 — base edge-10 ts24 [none] (chosen pre-2022: -0.128R, 358 trades)

| Target | Spread | Base win [CI] | Base PF | Base Exp | Base trades | Meta win [CI] | Meta PF | Meta Exp | Meta trades |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 0.75R | 0.20 | 57.1% [53%–61%] | 0.88 | -0.053 | 525 | 55.0% [48%–62%] | 0.77 | -0.105 | 218 |
| 0.75R | 0.30 | 57.0% [53%–61%] | 0.82 | -0.084 | 525 | 55.0% [48%–62%] | 0.69 | -0.151 | 218 |
| 0.75R | 0.50 | 56.8% [52%–61%] | 0.70 | -0.147 | 525 | 55.0% [48%–62%] | 0.54 | -0.244 | 218 |
| 1R | 0.20 | 48.7% [44%–53%] | 0.84 | -0.084 | 524 | 47.2% [41%–54%] | 0.73 | -0.145 | 218 |
| 1R | 0.30 | 48.5% [44%–53%] | 0.79 | -0.115 | 524 | 47.2% [41%–54%] | 0.66 | -0.192 | 218 |
| 1R | 0.50 | 48.3% [44%–53%] | 0.69 | -0.177 | 524 | 47.2% [41%–54%] | 0.54 | -0.284 | 218 |
| 1.5R | 0.20 | 43.4% [39%–48%] | 0.97 | -0.019 | 523 | 40.4% [34%–47%] | 0.75 | -0.154 | 218 |
| 1.5R | 0.30 | 43.2% [39%–47%] | 0.91 | -0.051 | 523 | 40.4% [34%–47%] | 0.69 | -0.200 | 218 |
| 1.5R | 0.50 | 42.8% [39%–47%] | 0.82 | -0.113 | 523 | 40.4% [34%–47%] | 0.58 | -0.292 | 218 |
| 2R | 0.20 | 39.3% [35%–44%] | 1.03 | +0.017 | 522 | 37.8% [32%–44%] | 0.78 | -0.139 | 217 |
| 2R | 0.30 | 39.1% [35%–43%] | 0.98 | -0.014 | 522 | 37.8% [32%–44%] | 0.72 | -0.185 | 217 |
| 2R | 0.50 | 38.7% [35%–43%] | 0.89 | -0.076 | 522 | 37.8% [32%–44%] | 0.62 | -0.277 | 217 |

## Base grid (descriptive on test, 0.30 spread, no filter)

### XAU5

| Entry | Expiry | Time stop | 1R win [CI] | 1R PF | 1R Exp | Trades | 2R target-hit | 2R PF | 2R Exp | Avg hold (1R) |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| edge | 6 | 8 | 45.1% [42%–48%] | 0.59 | -0.234 | 1305 | 19.8% | 0.66 | -0.230 | 20m |
| edge | 6 | 12 | 47.3% [45%–50%] | 0.62 | -0.227 | 1304 | 23.1% | 0.72 | -0.199 | 23m |
| edge | 6 | 24 | 48.6% [46%–51%] | 0.64 | -0.217 | 1303 | 27.7% | 0.73 | -0.203 | 27m |
| edge | 10 | 8 | 45.5% [43%–48%] | 0.60 | -0.230 | 1414 | 20.0% | 0.67 | -0.218 | 20m |
| edge | 10 | 12 | 47.4% [45%–50%] | 0.62 | -0.225 | 1413 | 23.5% | 0.73 | -0.191 | 23m |
| edge | 10 | 24 | 48.5% [46%–51%] | 0.64 | -0.218 | 1412 | 28.1% | 0.74 | -0.195 | 26m |
| q25 | 6 | 8 | 47.0% [44%–50%] | 0.58 | -0.254 | 1039 | 23.6% | 0.67 | -0.244 | 16m |
| q25 | 6 | 12 | 48.2% [45%–51%] | 0.60 | -0.248 | 1039 | 26.8% | 0.71 | -0.221 | 18m |
| q25 | 6 | 24 | 49.1% [46%–52%] | 0.62 | -0.235 | 1038 | 30.6% | 0.72 | -0.223 | 20m |
| q25 | 10 | 8 | 47.3% [44%–50%] | 0.59 | -0.252 | 1183 | 24.1% | 0.69 | -0.226 | 16m |
| q25 | 10 | 12 | 48.4% [46%–51%] | 0.60 | -0.248 | 1183 | 27.7% | 0.73 | -0.202 | 18m |
| q25 | 10 | 24 | 49.1% [46%–52%] | 0.62 | -0.239 | 1182 | 31.2% | 0.74 | -0.207 | 20m |

### XAU15

| Entry | Expiry | Time stop | 1R win [CI] | 1R PF | 1R Exp | Trades | 2R target-hit | 2R PF | 2R Exp | Avg hold (1R) |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| edge | 6 | 8 | 47.3% [43%–52%] | 0.74 | -0.128 | 488 | 19.5% | 0.89 | -0.062 | 62m |
| edge | 6 | 12 | 48.2% [44%–53%] | 0.75 | -0.128 | 488 | 21.8% | 0.89 | -0.066 | 74m |
| edge | 6 | 24 | 48.3% [44%–53%] | 0.78 | -0.119 | 487 | 29.7% | 0.97 | -0.022 | 94m |
| edge | 10 | 8 | 47.4% [43%–52%] | 0.75 | -0.121 | 525 | 20.0% | 0.91 | -0.052 | 63m |
| edge | 10 | 12 | 48.2% [44%–52%] | 0.76 | -0.125 | 525 | 22.3% | 0.90 | -0.059 | 76m |
| edge | 10 | 24 | 48.5% [44%–53%] | 0.79 | -0.115 | 524 | 29.9% | 0.98 | -0.014 | 97m |
| q25 | 6 | 8 | 46.3% [41%–51%] | 0.68 | -0.174 | 365 | 22.7% | 0.85 | -0.095 | 52m |
| q25 | 6 | 12 | 46.0% [41%–51%] | 0.68 | -0.185 | 365 | 25.2% | 0.83 | -0.112 | 60m |
| q25 | 6 | 24 | 46.8% [42%–52%] | 0.71 | -0.169 | 365 | 31.5% | 0.92 | -0.051 | 72m |
| q25 | 10 | 8 | 47.2% [42%–52%] | 0.72 | -0.152 | 411 | 23.1% | 0.88 | -0.075 | 54m |
| q25 | 10 | 12 | 46.7% [42%–52%] | 0.70 | -0.165 | 411 | 25.8% | 0.85 | -0.096 | 62m |
| q25 | 10 | 24 | 47.7% [43%–53%] | 0.74 | -0.149 | 411 | 31.9% | 0.94 | -0.040 | 75m |

## Filter ablation on pre-2022 base (descriptive on test)

### XAU5

| Filter | 1R win [CI] | 1R PF | 1R Exp | Trades | 1R PF @0.50 | 2R target-hit | 2R PF | 2R Exp |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| none | 48.5% [46%–51%] | 0.64 | -0.218 | 1412 | 0.49 | 28.1% | 0.74 | -0.195 |
| london08_11 | 44.8% [37%–53%] | 0.54 | -0.301 | 154 | 0.41 | 20.1% | 0.52 | -0.382 |
| ny13_16 | 56.8% [51%–63%] | 1.07 | +0.032 | 250 | 0.92 | 32.0% | 1.16 | +0.094 |
| active08_16 | 49.2% [45%–53%] | 0.73 | -0.154 | 583 | 0.60 | 26.6% | 0.76 | -0.172 |
| noAsia | 48.2% [45%–52%] | 0.68 | -0.187 | 814 | 0.55 | 26.7% | 0.75 | -0.181 |
| asiaOnly | 49.0% [45%–53%] | 0.59 | -0.260 | 598 | 0.42 | 30.0% | 0.73 | -0.211 |
| htfEma | 50.0% [46%–54%] | 0.66 | -0.205 | 626 | 0.49 | 28.0% | 0.73 | -0.206 |
| htfMss | 48.3% [44%–52%] | 0.64 | -0.220 | 640 | 0.49 | 28.5% | 0.76 | -0.182 |
| htfBoth | 49.0% [45%–54%] | 0.63 | -0.223 | 463 | 0.48 | 27.9% | 0.73 | -0.207 |
| atrHi | 48.7% [45%–52%] | 0.70 | -0.171 | 816 | 0.58 | 25.4% | 0.76 | -0.175 |
| atrMid | 49.2% [46%–53%] | 0.65 | -0.208 | 788 | 0.50 | 30.2% | 0.79 | -0.153 |
| atrLo | 48.3% [44%–52%] | 0.57 | -0.282 | 596 | 0.40 | 32.0% | 0.73 | -0.216 |
| dispStrong | 49.5% [45%–54%] | 0.72 | -0.156 | 519 | 0.58 | 27.3% | 0.83 | -0.117 |
| sizeMid | 47.1% [43%–51%] | 0.55 | -0.301 | 594 | 0.39 | 31.0% | 0.68 | -0.260 |
| sizeBig | 48.4% [46%–51%] | 0.65 | -0.207 | 1243 | 0.51 | 26.8% | 0.73 | -0.198 |
| ob | 47.2% [44%–51%] | 0.61 | -0.246 | 739 | 0.47 | 27.1% | 0.72 | -0.215 |
| sweepSess | 50.7% [47%–55%] | 0.72 | -0.162 | 672 | 0.56 | 28.6% | 0.78 | -0.158 |
| noNews | 48.6% [46%–51%] | 0.64 | -0.217 | 1402 | 0.49 | 28.1% | 0.74 | -0.193 |
| noNewsAll | 49.1% [46%–52%] | 0.66 | -0.206 | 1269 | 0.51 | 28.4% | 0.76 | -0.178 |
| minStop2 | 49.5% [47%–52%] | 0.72 | -0.161 | 1310 | 0.68 | 28.0% | 0.80 | -0.144 |
| minStop3 | 50.5% [48%–53%] | 0.78 | -0.118 | 1191 | 0.74 | 27.9% | 0.85 | -0.103 |

### XAU15

| Filter | 1R win [CI] | 1R PF | 1R Exp | Trades | 1R PF @0.50 | 2R target-hit | 2R PF | 2R Exp |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| none | 48.5% [44%–53%] | 0.79 | -0.115 | 524 | 0.69 | 29.9% | 0.98 | -0.014 |
| london08_11 | 47.5% [36%–60%] | 0.70 | -0.180 | 61 | 0.58 | 30.0% | 0.73 | -0.210 |
| ny13_16 | 38.5% [31%–46%] | 0.55 | -0.276 | 156 | 0.49 | 20.5% | 0.71 | -0.191 |
| active08_16 | 42.9% [37%–49%] | 0.64 | -0.216 | 261 | 0.56 | 26.2% | 0.81 | -0.131 |
| noAsia | 44.6% [39%–50%] | 0.68 | -0.183 | 336 | 0.60 | 24.5% | 0.81 | -0.123 |
| asiaOnly | 55.6% [48%–62%] | 1.02 | +0.012 | 189 | 0.88 | 39.9% | 1.32 | +0.190 |
| htfEma | 49.8% [43%–56%] | 0.84 | -0.081 | 235 | 0.74 | 29.8% | 1.02 | +0.011 |
| htfMss | 48.6% [43%–54%] | 0.81 | -0.097 | 284 | 0.72 | 32.0% | 1.11 | +0.068 |
| htfBoth | 48.7% [42%–56%] | 0.82 | -0.091 | 189 | 0.73 | 30.2% | 1.06 | +0.034 |
| atrHi | 46.8% [41%–52%] | 0.77 | -0.122 | 327 | 0.69 | 24.8% | 0.90 | -0.065 |
| atrMid | 50.3% [45%–56%] | 0.81 | -0.103 | 288 | 0.70 | 31.5% | 0.93 | -0.044 |
| atrLo | 51.5% [45%–58%] | 0.82 | -0.098 | 198 | 0.69 | 38.6% | 1.11 | +0.076 |
| dispStrong | 46.0% [40%–53%] | 0.77 | -0.120 | 226 | 0.69 | 25.2% | 0.94 | -0.033 |
| sizeMid | 51.9% [45%–59%] | 0.82 | -0.096 | 206 | 0.70 | 38.0% | 1.11 | +0.073 |
| sizeBig | 48.9% [44%–53%] | 0.82 | -0.095 | 464 | 0.73 | 29.6% | 1.00 | +0.002 |
| ob | 51.5% [46%–57%] | 0.91 | -0.047 | 272 | 0.80 | 35.1% | 1.28 | +0.160 |
| sweepSess | 45.0% [40%–50%] | 0.67 | -0.189 | 347 | 0.59 | 27.1% | 0.87 | -0.083 |
| noNews | 48.2% [44%–52%] | 0.78 | -0.121 | 521 | 0.68 | 29.9% | 0.98 | -0.014 |
| noNewsAll | 48.5% [44%–53%] | 0.79 | -0.114 | 468 | 0.69 | 29.2% | 0.97 | -0.020 |
| minStop2 | 48.7% [44%–53%] | 0.80 | -0.109 | 522 | 0.73 | 30.0% | 0.99 | -0.008 |
| minStop3 | 48.9% [45%–53%] | 0.82 | -0.096 | 509 | 0.80 | 30.2% | 1.02 | +0.010 |

Filter definitions: london08_11 / ny13_16 / active08_16 / noAsia / asiaOnly = entry-candle UTC session windows; htfEma/htfMss/htfBoth = 1h EMA50-slope / 1h BOS-direction alignment; atrHi = ATR percentile >= 0.5 (trailing 500), atrMid = [0.25, 0.85], atrLo = < 0.5; dispStrong = displacement >= 2 ATR; sizeMid = FVG size 0.25–1 ATR; sizeBig = >= 0.5 ATR; ob = order-block overlap; sweepSess = session-pool sweep before formation; noNews = exclude entries overlapping NFP/FOMC ±15min; noNewsAll = also CPI (±1d date tolerance); minStop2/3 = stopDist >= 2×/3× spread.

## Meta threshold frontier (descriptive, test-ranked by pooled meta p; 1R, ts12, 0.30)

### XAU5

| Config | Win rate [95% CI] | Target-hit | Trades | PF | Exp (R) | AvgW/L | Max DD | Avg hold | Trades/day |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| top 5% (n=71) | 52.1% [41%–63%] | 52.1% | 71 | 0.55 | -0.288 | 0.69/-1.35 | 22.9% | 12m | 0.05 |
| top 10% (n=142) | 51.4% [43%–59%] | 51.4% | 142 | 0.54 | -0.304 | 0.69/-1.35 | 36.4% | 13m | 0.09 |
| top 20% (n=284) | 49.6% [44%–55%] | 48.2% | 284 | 0.53 | -0.314 | 0.71/-1.32 | 61.0% | 15m | 0.18 |
| top 40% (n=567) | 48.8% [45%–53%] | 48.1% | 566 | 0.54 | -0.302 | 0.72/-1.28 | 82.5% | 16m | 0.37 |
| top 60% (n=850) | 48.3% [45%–52%] | 46.3% | 849 | 0.57 | -0.270 | 0.74/-1.22 | 90.4% | 18m | 0.55 |

### XAU15

| Config | Win rate [95% CI] | Target-hit | Trades | PF | Exp (R) | AvgW/L | Max DD | Avg hold | Trades/day |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| top 5% (n=27) | 48.1% [31%–66%] | 48.1% | 27 | 0.62 | -0.237 | 0.82/-1.22 | 10.3% | 32m | 0.02 |
| top 10% (n=53) | 52.8% [40%–66%] | 52.8% | 53 | 0.81 | -0.105 | 0.83/-1.15 | 10.4% | 40m | 0.03 |
| top 20% (n=106) | 47.2% [38%–57%] | 46.2% | 106 | 0.64 | -0.220 | 0.82/-1.15 | 23.9% | 47m | 0.07 |
| top 40% (n=211) | 46.0% [39%–53%] | 42.2% | 211 | 0.62 | -0.229 | 0.82/-1.12 | 43.1% | 51m | 0.14 |
| top 60% (n=316) | 47.0% [42%–52%] | 41.3% | 315 | 0.67 | -0.188 | 0.81/-1.07 | 47.7% | 59m | 0.20 |

### XAUpool

| Config | Win rate [95% CI] | Target-hit | Trades | PF | Exp (R) | AvgW/L | Max DD | Avg hold | Trades/day |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| top 5% (n=98) | 51.0% [41%–61%] | 51.0% | 98 | 0.58 | -0.265 | 0.72/-1.29 | 26.4% | 18m | 0.06 |
| top 10% (n=195) | 51.8% [45%–59%] | 51.8% | 195 | 0.60 | -0.251 | 0.72/-1.30 | 42.0% | 21m | 0.13 |
| top 20% (n=389) | 49.2% [44%–54%] | 47.9% | 384 | 0.56 | -0.283 | 0.74/-1.27 | 68.5% | 24m | 0.25 |
| top 40% (n=777) | 48.1% [45%–52%] | 46.5% | 763 | 0.56 | -0.283 | 0.75/-1.24 | 89.1% | 25m | 0.49 |
| top 60% (n=1166) | 47.5% [45%–50%] | 44.8% | 1126 | 0.58 | -0.257 | 0.76/-1.18 | 94.9% | 28m | 0.73 |

## EMA(9/21) pullback baseline (fixed params, same costs; time stop 12)

### XAU5

| Target | Spread 0.20 win/PF/Exp | Spread 0.30 win/PF/Exp | Spread 0.50 win/PF/Exp | Trades (0.30) |
| --- | --- | --- | --- | --- |
| 0.75R | 55.8% / 0.69 / -0.156 | 55.6% / 0.58 / -0.224 | 52.3% / 0.40 / -0.360 | 38358 |
| 1R | 49.0% / 0.74 / -0.151 | 48.9% / 0.64 / -0.219 | 48.0% / 0.48 / -0.355 | 34846 |
| 1.5R | 40.4% / 0.79 / -0.137 | 40.2% / 0.71 / -0.205 | 39.6% / 0.56 / -0.341 | 30518 |
| 2R | 35.5% / 0.81 / -0.132 | 35.2% / 0.73 / -0.200 | 34.5% / 0.60 / -0.337 | 28079 |

### XAU15

| Target | Spread 0.20 win/PF/Exp | Spread 0.30 win/PF/Exp | Spread 0.50 win/PF/Exp | Trades (0.30) |
| --- | --- | --- | --- | --- |
| 0.75R | 55.0% / 0.78 / -0.104 | 54.9% / 0.71 / -0.140 | 54.8% / 0.59 / -0.212 | 12782 |
| 1R | 48.6% / 0.83 / -0.093 | 48.5% / 0.77 / -0.129 | 48.4% / 0.66 / -0.201 | 11626 |
| 1.5R | 40.2% / 0.87 / -0.083 | 40.0% / 0.81 / -0.119 | 39.7% / 0.72 / -0.190 | 10283 |
| 2R | 35.5% / 0.89 / -0.073 | 35.3% / 0.84 / -0.109 | 34.9% / 0.75 / -0.180 | 9489 |

### XAUpool

| Target | Spread 0.20 win/PF/Exp | Spread 0.30 win/PF/Exp | Spread 0.50 win/PF/Exp | Trades (0.30) |
| --- | --- | --- | --- | --- |
| 0.75R | 55.7% / 0.72 / -0.136 | 55.5% / 0.62 / -0.194 | 53.4% / 0.46 / -0.310 | 32491 |
| 1R | 49.0% / 0.77 / -0.130 | 48.9% / 0.68 / -0.187 | 48.3% / 0.53 / -0.302 | 29451 |
| 1.5R | 40.4% / 0.82 / -0.118 | 40.1% / 0.74 / -0.175 | 39.7% / 0.61 / -0.289 | 25804 |
| 2R | 35.6% / 0.84 / -0.113 | 35.3% / 0.77 / -0.169 | 34.6% / 0.65 / -0.283 | 23602 |

### GC5

| Target | Spread 0.20 win/PF/Exp | Spread 0.30 win/PF/Exp | Spread 0.50 win/PF/Exp | Trades (0.30) |
| --- | --- | --- | --- | --- |
| 0.75R | 58.1% / 0.94 / -0.027 | 58.1% / 0.89 / -0.049 | 58.1% / 0.80 / -0.093 | 1161 |
| 1R | 52.3% / 1.00 / +0.001 | 52.2% / 0.96 / -0.021 | 52.2% / 0.88 / -0.065 | 1061 |
| 1.5R | 43.5% / 1.03 / +0.017 | 43.2% / 0.99 / -0.005 | 43.2% / 0.92 / -0.049 | 918 |
| 2R | 37.8% / 1.00 / -0.002 | 37.6% / 0.96 / -0.024 | 37.1% / 0.90 / -0.068 | 836 |

### GC15

| Target | Spread 0.20 win/PF/Exp | Spread 0.30 win/PF/Exp | Spread 0.50 win/PF/Exp | Trades (0.30) |
| --- | --- | --- | --- | --- |
| 0.75R | 56.5% / 0.93 / -0.032 | 56.5% / 0.90 / -0.044 | 56.5% / 0.85 / -0.068 | 384 |
| 1R | 49.6% / 0.95 / -0.027 | 49.6% / 0.92 / -0.039 | 49.6% / 0.88 / -0.062 | 351 |
| 1.5R | 41.9% / 1.01 / +0.007 | 41.9% / 0.99 / -0.004 | 41.9% / 0.95 / -0.028 | 301 |
| 2R | 35.7% / 0.96 / -0.025 | 35.7% / 0.94 / -0.036 | 35.7% / 0.91 / -0.060 | 277 |

### PAXG5

| Target | Spread 0.20 win/PF/Exp | Spread 0.30 win/PF/Exp | Spread 0.50 win/PF/Exp | Trades (0.30) |
| --- | --- | --- | --- | --- |
| 0.75R | 55.8% / 0.77 / -0.110 | 55.5% / 0.69 / -0.156 | 53.8% / 0.55 / -0.248 | 12735 |
| 1R | 50.6% / 0.86 / -0.076 | 50.5% / 0.78 / -0.122 | 49.6% / 0.64 / -0.215 | 12050 |
| 1.5R | 42.9% / 0.95 / -0.032 | 42.8% / 0.88 / -0.079 | 42.4% / 0.75 / -0.172 | 11042 |
| 2R | 38.0% / 1.00 / -0.002 | 37.9% / 0.93 / -0.049 | 37.5% / 0.81 / -0.142 | 10339 |

### PAXG15

| Target | Spread 0.20 win/PF/Exp | Spread 0.30 win/PF/Exp | Spread 0.50 win/PF/Exp | Trades (0.30) |
| --- | --- | --- | --- | --- |
| 0.75R | 53.8% / 0.79 / -0.102 | 53.7% / 0.75 / -0.124 | 53.6% / 0.67 / -0.169 | 5647 |
| 1R | 47.9% / 0.84 / -0.088 | 47.9% / 0.80 / -0.110 | 47.8% / 0.73 / -0.155 | 5268 |
| 1.5R | 39.2% / 0.86 / -0.088 | 39.2% / 0.82 / -0.110 | 38.9% / 0.76 / -0.156 | 4694 |
| 2R | 35.1% / 0.89 / -0.073 | 35.1% / 0.86 / -0.096 | 34.8% / 0.80 / -0.141 | 4382 |

## Per-year breakdown (1R, 0.30)

### metaXAUpool

| Year | Win [CI] | PF | Exp (R) | Trades | Max DD |
| --- | --- | --- | --- | --- | --- |
| 2022 | 48.4% [43%–53%] | 0.58 | -0.259 | 376 | 64.1% |
| 2023 | 47.9% [43%–53%] | 0.54 | -0.292 | 378 | 67.9% |
| 2024 | 51.0% [38%–64%] | 0.68 | -0.183 | 51 | 9.8% |
| 2025 | 62.5% [31%–86%] | 1.27 | +0.116 | 8 | 2.3% |

### metaMoneyXAUpool

| Year | Win [CI] | PF | Exp (R) | Trades | Max DD |
| --- | --- | --- | --- | --- | --- |
| 2022 | 50.8% [42%–59%] | 0.63 | -0.228 | 130 | 27.8% |
| 2023 | 53.8% [45%–62%] | 0.78 | -0.112 | 119 | 17.9% |
| 2024 | 46.1% [40%–52%] | 0.65 | -0.187 | 271 | 42.4% |
| 2025 | 46.2% [37%–56%] | 0.67 | -0.180 | 104 | 20.4% |
| 2026 | 47.8% [38%–58%] | 0.85 | -0.075 | 90 | 11.1% |

### stackXAUpool

| Year | Win [CI] | PF | Exp (R) | Trades | Max DD |
| --- | --- | --- | --- | --- | --- |
| 2022 | 50.9% [44%–57%] | 0.76 | -0.137 | 228 | 34.2% |
| 2023 | 51.0% [44%–58%] | 0.73 | -0.157 | 198 | 28.1% |
| 2024 | 47.1% [38%–57%] | 0.74 | -0.147 | 104 | 17.7% |
| 2025 | 45.0% [40%–51%] | 0.66 | -0.186 | 313 | 46.2% |
| 2026 | 55.8% [42%–68%] | 1.13 | +0.056 | 52 | 5.4% |

### stackXAU15at2R

| Year | Win [CI] | PF | Exp (R) | Trades | Max DD |
| --- | --- | --- | --- | --- | --- |
| 2022 | 46.7% [30%–64%] | 1.29 | +0.185 | 30 | 7.2% |
| 2023 | 30.0% [17%–48%] | 0.63 | -0.323 | 30 | 14.0% |
| 2024 | 35.3% [21%–52%] | 0.79 | -0.139 | 34 | 11.4% |
| 2025 | 35.1% [22%–51%] | 0.97 | -0.019 | 37 | 7.6% |
| 2026 | 60.9% [46%–74%] | 2.43 | +0.561 | 46 | 4.9% |

### metaXAU5

| Year | Win [CI] | PF | Exp (R) | Trades | Max DD |
| --- | --- | --- | --- | --- | --- |
| 2022 | 47.6% [42%–53%] | 0.53 | -0.309 | 290 | 60.7% |
| 2023 | 49.8% [44%–56%] | 0.55 | -0.284 | 287 | 57.0% |
| 2024 | 53.7% [39%–68%] | 0.73 | -0.145 | 41 | 8.0% |
| 2025 | 50.0% [15%–85%] | 0.70 | -0.172 | 4 | 2.3% |

### metaXAU15

| Year | Win [CI] | PF | Exp (R) | Trades | Max DD |
| --- | --- | --- | --- | --- | --- |
| 2022 | 50.5% [41%–60%] | 0.81 | -0.095 | 97 | 10.9% |
| 2023 | 43.9% [35%–53%] | 0.54 | -0.288 | 107 | 27.7% |
| 2024 | 40.0% [17%–69%] | 0.50 | -0.343 | 10 | 3.4% |
| 2025 | 75.0% [30%–95%] | 2.44 | +0.405 | 4 | 1.1% |

## Cost sensitivity (headline configs, 1R)

| Config | Break-even spread (USD/oz) | PF @0.20 | PF @0.30 | PF @0.50 | PF @1.00 |
| --- | --- | --- | --- | --- | --- |
| metaXAU5-1R | 0.001 | 0.67 | 0.55 | 0.36 | 0.13 |
| metaXAU15-1R | PF<1 at 0 spread | 0.73 | 0.66 | 0.54 | 0.32 |
| metaXAUpool-1R | PF<1 at 0 spread | 0.68 | 0.57 | 0.40 | 0.16 |
| metaMoneyXAU5-1R | PF<1 at 0 spread | 0.74 | 0.65 | 0.50 | 0.26 |
| metaMoneyXAU15-1R | 0.07 | 0.91 | 0.85 | 0.73 | 0.50 |
| metaMoneyXAUpool-1R | PF<1 at 0 spread | 0.78 | 0.70 | 0.56 | 0.31 |
| stackXAUpool-1R | PF<1 at 0 spread | 0.80 | 0.73 | 0.61 | 0.37 |
| stackXAU15-2R | 0.562 | 1.21 | 1.15 | 1.03 | 0.80 |
| stackXAU5-2R | 0.274 | 1.06 | 0.98 | 0.85 | 0.60 |

Break-even spread = round-trip spread at which the config's PF crosses 1.00 (same taken trades; min-stop filters would change the taken set). Retail XAUUSD spreads are typically ~0.20–0.50 USD/oz in liquid hours and wider around news/rollover — a config whose break-even sits below ~0.30 has no margin for real execution.

## Gap analysis

**Q1 — does the 1h MSS+disp edge exist at 5m/15m before costs?** Weakly at 15m, barely at 5m. Unfiltered base gross PF (spread 0): XAU5 0.95 @1R / 1.00 @2R; XAU15 0.96 @1R / 1.14 @2R — versus the 1h unfiltered FVG family at PF 1.30 (v4.1, 62.2% win). The reaction edge measured on 1h does not scale down intact: at 5m the same event definition is close to gross break-even, and longer time stops (24 candles = 2h) dominate the grid — the phenomenon needs hours, not minutes, to play out.

**Q2 — does it survive spread costs?** At 5m, no; at 15m, only in filtered 2R form. Average cost drag at 0.30 spread is 0.193R/trade on 5m (avg stopDist $3.91) and 0.094R/trade on 15m (avg stopDist $7.01) — the 5m drag alone exceeds the gross expectancy of every unfiltered config. Min-stop filters (stopDist >= 3× spread) improve PF monotonically on both TFs, confirming the mechanism, but do not reach PF 1 by themselves. The one selection-clean survivor is the XAU15 stack at 2R (PF 1.15, 177 trades, break-even spread 0.562 USD/oz) — but its per-year rows show regime dependence, not uniform edge: PF 1.29 (2022), 0.63 (2023), 0.79 (2024), 0.97 (2025), 2.43 (2026). The aggregate is carried by the two trending years; three of five years lose money. metaMoney@2R on XAU15 is the only other PF>1 selection-clean scalping config (PF 1.01, 239 trades).

**Q3 — can meta ranking lift scalping precision?** Not with target-hit labels. Test AUCs (0.50–0.64) look respectable, yet meta@tau PF trails the unfiltered base on every XAU arena, and its selected trades are gross-negative (break-even spread ≈ 0). The diagnostics table shows why: meta-selected 5m trades average stopDist $1.73 (costR 0.287) vs $3.91 (0.193) for the pool — target-hit ranking preferentially picks small-stop trades whose 1R target is cheap to reach gross and expensive net. metaMoney (cost-aware labels) is the controlled fix; compare its rows in the headline tables and its selected-pool costR (0.171 on XAU5). Separately, fold-4 calibrated probabilities collapse below tau on XAU/GC (see p-mass table): the meta abstains through 2026, a calibration-drift failure that per-fold Platt on OOF does not prevent when the test regime (gold > $4,000) leaves the training feature range.

**Frequency reality check.** MSS+disp FVG produces ~0.92 edge-10 candidates/day on 5m and ~0.34/day on 15m in the test windows; headline configs trade 0.1–0.4/day. This event family cannot deliver multi-trade-per-day scalping at any filter setting — frequency requires a different event family (the EMA baseline fires ~22/day on 5m and loses at PF 0.64 @1R/0.30, so frequency alone buys nothing).

**Session structure (selection-clean corroboration).** The per-fold stacks independently re-select ny13_16 (13:00–16:00 UTC) for XAU5 in 4 of 5 folds and asiaOnly twice for XAU15; the descriptive ablation agrees (XAU5 ny13_16 PF 1.07 @1R; XAU15 asiaOnly PF 1.02 @1R, 1.32 @2R). Killzone timing hurt on 1h (v4/FVG study) but session selection is the strongest single lever at scalping TFs — with opposite signs by TF, which is itself a warning against over-reading either.

**80% at 1:2 — what would have to be true.** Arithmetic is not the barrier here (oracle @30 trades = 100% on XAU arenas; hundreds of 2R winners exist in-pool). Precision is: 80% target-hit at 2R with PF>1 needs sustained money-ranking AUC ≈ 0.85+ at ~15% coverage (binormal estimate at the pools' ~24% base target rate); observed test AUCs are 0.50–0.64 and the best selection-clean 2R target-hit rate is 35.0%. No measured lever — session, HTF, regime, meta — closes a 45-point precision gap. The honest scalping frontier on this event family is the XAU15 stack family (PF ~1.1–1.2 at 2R, ~43% money-win, ~0.1 trades/day) — a slow intraday strategy wearing scalping clothes, not an 80% scalper.

- **Descriptive ceiling (not selection-clean):** best filter row with >= 100 trades at 1R/0.30 is XAU5 [ny13_16] — PF 1.07, win 56.8%, 250 trades. Descriptive rows are hypotheses for the next run, not results.
- **Selection-clean frontier:** max PF >= 100 trades = 1.15 (XAU15 stack @2R); max win at PF>1 = 48.0% (XAU15 stack @1.5R).

## Caveats

- Fills are mid-price opens with a round-trip spread charge (netR = grossR − spread/stopDist). Real scalping fills cross the spread on entry and exit, suffer slippage on fast candles, and stops can gap through news — all three make live results worse than this model, especially at 5m. Same-candle stop/target ambiguity is resolved SL-first (conservative), but intrabar path within a 5m candle is unknowable from OHLC.
- Dukascopy XAUUSD is a CFD feed aggregated from bid/ask minute mids; a bucket built from few traded minutes can print wicks a broker feed would smooth differently. GC=F cross-checks cover only ~60 days. PAXG trades 24/7 (weekend crypto-hours gold moves are in its series but not in spot) and its real spreads exceed the scenarios used.
- One position at a time per portfolio (lab busy rule). A scalper running overlapping signals would take more trades with correlated risk; trades/day here is a lower bound on signal frequency, and portfolio DD assumes 1% risk compounding.
- News calendar: FOMC exact 2019–2026 (federalreserve.gov, fetched 2026-12-20; March 2020 unscheduled statement times approximated); NFP rule-based (first Friday — BLS exceptions, e.g. shutdown delays, are not modelled); CPI rule-based approximate with ±1d tolerance, so noNewsAll excludes ~2 days/month around an approximate date.
- Time stops count candles, not wall-clock: trades open over weekends/holidays hold through the gap (exit on the next traded candle). Hold minutes are market minutes (candles × TF).
- Meta features include logPrice (era proxy); GBDT splits on it can memorise regimes — per-year tables are the check. Pooled training mixes correlated series (XAU 5m/15m share underlying minutes; PAXG tracks spot), so pooled n overstates independent evidence; per-arena test AUCs and per-year rows carry the honest weight.
- Descriptive tables (base grid, filters, frontier) are test-scored: their best rows are hypotheses. Only the per-fold stacks, meta@tau, pre-2022 base matrices and the fixed-param EMA baseline are selection-clean.

## Reproduce

`node data/fetch-v7.mjs` (data; Dukascopy 5m rebuilds from the v5 min1 cache) · `node benchmark-v7-scalp.mjs` · `node test-v7.mjs` · machine-readable results in `model/benchmark-v7-scalp-results.json`.
