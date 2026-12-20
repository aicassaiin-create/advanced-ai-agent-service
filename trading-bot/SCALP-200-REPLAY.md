# 200-Scalp-Trades Replay — past 12 months of 15m spot gold, paper accounting

> Paper trading only. Education/research tooling, **not financial advice**.
> Past backtest performance does not predict future results. No real orders
> were placed; no account is connected; no API keys are used. No profit is
> promised or implied. Money win = net R > 0 after spread costs.

Siddarth asked for ~200 scalp trades traded over past data (2026-12-20). This replay runs v9's band-targeted combined 15m scalping config (**FRONTIER175|combined**, built to land at 150–200 trades/year) over the past 12 months of spot XAUUSD 15m, with the v9 best-PF 15m config (**ICT2022|selected-noMeta**) alongside for comparison. Full paper-style accounting: $10,000 start, 1% risk per trade compounding, 0.30 USD/oz round-trip spread, SL-first fills, one position at a time.

## Headline (window 2025-12-20 → 2026-12-18, entries in window)

| Config | Trades | Won | Lost | Win% [95% CI] | PF | Sum R | Equity | Max DD | Avg hold | Trades/week |
| --- | ---: | ---: | ---: | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| FRONTIER175|combined | 198 | 75 | 123 | 37.9% [31.4%–44.8%] | 0.958 | -5.02R | $9,354.84 (-6.45%) | 13.33% | 65m | 3.81 |
| ICT2022|selected-noMeta | 57 | 28 | 29 | 49.1% [36.6%–61.7%] | 1.273 | +4.93R | $10,480.74 (+4.81%) | 6.58% | 71m | 1.1 |

The band-targeted config produced **198 scalp trades** in the 12-month window (3.81/week): **75 won, 123 lost** (37.9% money-win), PF 0.958, -5.02R total, $10,000 → $9,354.84. Target-hit rate 25.3% (50 trades reached their final target). Longest win streak 5, longest loss streak 10. Best trade +1.99R (2026-02-05 07:15 IST, F1 short); worst -1.15R (2026-10-26 15:30 IST, ORB long).

The best-PF comparison config (ICT2022, no meta) took 57 trades: 28 won / 29 lost (49.1%), PF 1.273, +4.93R, $10,000 → $10,480.74.

## Monthly breakdown — FRONTIER175|combined (IST months; Dec-2025 and Dec-2026 are partial)

| Month | Trades | Won | Lost | Win% | PF | Sum R | Equity at month end |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 2025-12 | 5 | 3 | 2 | 60.0% | 1.235 | +0.49R | $10,046.17 |
| 2026-01 | 19 | 3 | 16 | 15.8% | 0.383 | -9.48R | $9,125.26 |
| 2026-02 | 13 | 7 | 6 | 53.8% | 1.95 | +5.86R | $9,661.88 |
| 2026-03 | 16 | 9 | 7 | 56.3% | 2.551 | +9.71R | $10,627.53 |
| 2026-04 | 19 | 7 | 12 | 36.8% | 0.808 | -2.41R | $10,358.95 |
| 2026-05 | 14 | 5 | 9 | 35.7% | 0.964 | -0.34R | $10,310.57 |
| 2026-06 | 16 | 5 | 11 | 31.3% | 0.455 | -6.15R | $9,686.24 |
| 2026-07 | 17 | 8 | 9 | 47.1% | 1.281 | +2.33R | $9,901.86 |
| 2026-08 | 16 | 8 | 8 | 50.0% | 1.826 | +6.35R | $10,533.14 |
| 2026-09 | 21 | 8 | 13 | 38.1% | 1.094 | +1.09R | $10,630.34 |
| 2026-10 | 17 | 3 | 14 | 17.6% | 0.242 | -11.30R | $9,484.00 |
| 2026-11 | 15 | 6 | 9 | 40.0% | 1.222 | +1.73R | $9,637.89 |
| 2026-12 | 10 | 3 | 7 | 30.0% | 0.601 | -2.90R | $9,354.84 |

### Monthly breakdown — ICT2022|selected-noMeta

| Month | Trades | Won | Lost | Win% | PF | Sum R | Equity at month end |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 2025-12 | 2 | 0 | 2 | 0.0% | 0 | -0.63R | $9,937.18 |
| 2026-01 | 8 | 6 | 2 | 75.0% | 3.797 | +5.71R | $10,512.90 |
| 2026-02 | 3 | 2 | 1 | 66.7% | 1247.136 | +2.33R | $10,758.90 |
| 2026-03 | 3 | 2 | 1 | 66.7% | 7.54 | +0.94R | $10,860.12 |
| 2026-04 | 7 | 4 | 3 | 57.1% | 1.111 | +0.22R | $10,882.69 |
| 2026-05 | 6 | 4 | 2 | 66.7% | 5.082 | +2.20R | $11,123.26 |
| 2026-06 | 5 | 2 | 3 | 40.0% | 1.148 | +0.33R | $11,157.33 |
| 2026-07 | 6 | 4 | 2 | 66.7% | 0.375 | -0.69R | $11,079.66 |
| 2026-08 | 2 | 1 | 1 | 50.0% | 1.408 | +0.43R | $11,126.03 |
| 2026-09 | 7 | 2 | 5 | 28.6% | 0.73 | -0.87R | $11,025.58 |
| 2026-10 | 5 | 0 | 5 | 0.0% | 0 | -4.88R | $10,497.83 |
| 2026-11 | 1 | 0 | 1 | 0.0% | 0 | -0.14R | $10,482.85 |
| 2026-12 | 2 | 1 | 1 | 50.0% | 0.045 | -0.02R | $10,480.74 |

## Where the trades came from (FRONTIER175, window)

| Family | Trades | Won | Win% | PF | Sum R |
| --- | ---: | ---: | ---: | ---: | ---: |
| ORB | 140 | 48 | 34.3% | 0.768 | -20.86R |
| SWEEP | 7 | 6 | 85.7% | 8.887 | +8.08R |
| F1 | 48 | 21 | 43.8% | 1.411 | +10.85R |
| ICT2022 | 3 | 0 | 0.0% | 0 | -3.10R |

Per-fold band picks that produced the window trades (selection-slice choices, frozen before each test year):

- Fold 4 (test from 2025-01-01): FRONTIER175 pick `2R|16|target@0.225` (tier none (PF<=1 on selection slice), selection-slice rate 174/yr); ICT2022 choice q2512 / 2R|12 / filters [noFriday, minStop4].
- Fold 5 (test from 2026-01-01): FRONTIER175 pick `2R|8|target@0.175` (tier none (PF<=1 on selection slice), selection-slice rate 190.1/yr); ICT2022 choice q2512 / 2R|4 / filters [noNewsAll].

## Spread sensitivity (same trades, costs re-priced)

| Config | PF @0.20 | Win% @0.20 | Equity @0.20 | PF @0.30 | PF @0.50 | Win% @0.50 | Equity @0.50 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| FRONTIER175|combined | 0.981 | 37.9% | $9,615.00 | 0.958 | 0.915 | 37.9% | $8,854.00 |
| ICT2022|selected-noMeta | 1.299 | 52.6% | $10,522.00 | 1.273 | 1.224 | 47.4% | $10,398.00 |

## Honesty box — read this before the numbers

- **v9 full-test (2021–2026) numbers for these exact configs:** FRONTIER175|combined — 1154 trades, win 38.6%, PF 0.82, 193/yr. ICT2022|selected-noMeta — 289 trades, win 46.0%, PF 0.97. The 12-month window is a slice of that test span, so it inherits the full-test verdict: **no 15m config cleared PF > 1.0 selection-clean** (BENCHMARK-V9-SCALP15.md). A single 12-month slice can sit above or below the full-test PF by regime luck; it does not overturn 6 years of evidence.
- **In-sample / out-of-sample status:** every window trade is out-of-sample under the v9 protocol. Fold 4 (test 2025) choices — meta models, ICT variant/filters, band thresholds — were frozen on data up to 2025-01-01; fold 5 (test 2026) choices on data up to 2026-01-01. Window trades split by fold: fold 4: 5 trades, fold 5: 193 trades (primary). Nothing was tuned on the window itself; choosing to *report* the last 12 months is post-hoc presentation, not fitting.
- **Reproduction check:** this script re-ran the full v9 machinery and reproduced both configs' published full-test totals exactly (FRONTIER175: match; ICT2022|selected-noMeta: match). The window trades are those verified test trades with entry in the window; equity is re-based to $10,000 at the window start. Busy-rule continuity: 0 primary-config trade(s) opened before the window were still open at its start (max hold 4h, so the boundary effect is at most one trade).
- **1h comparison:** the 1h stack R6 {S1,S5} (BENCHMARK-V10.md) trades ~24/yr at PF 1.40 (+0.207R/trade, +32.5% over its ~6-year test; GC transfer 18 trades PF 1.89). Per 100 trades that is ~+20.7R vs the scalp config's -2.5R per 100 in this window. The 1h edge is slower but pays its costs; 15m frequency does not fix a negative expectancy — it compounds it faster.
- **Fills:** mid-price opens with a round-trip spread charge, SL-first on same-candle ambiguity. Real 15m scalping crosses spread on entry and exit and suffers slippage on fast candles; live results would be worse. Dukascopy XAUUSD is a CFD mid feed; wicks can differ from a broker feed.

## Trade list (FRONTIER175|combined, window)

Full machine-readable list with prices in `model/scalp-200-replay.json`. R is net of the 0.30 spread.

| # | Entry (IST) | Dir | Family | Exit | R | Equity |
| ---: | --- | --- | --- | --- | ---: | ---: |
| 1 | 2025-12-22 21:00 | short | ORB | stop | -1.05 | $9,895.15 |
| 2 | 2025-12-23 19:30 | short | SWEEP | target | +1.98 | $10,090.94 |
| 3 | 2025-12-24 22:30 | short | ORB | stop | -1.05 | $9,985.37 |
| 4 | 2025-12-30 19:15 | short | SWEEP | time | +0.34 | $10,019.55 |
| 5 | 2025-12-31 22:00 | short | ORB | time | +0.27 | $10,046.17 |
| 6 | 2026-01-02 14:45 | long | ORB | stop | -1.05 | $9,941.09 |
| 7 | 2026-01-05 15:00 | long | ORB | stop | -1.04 | $9,837.56 |
| 8 | 2026-01-05 17:30 | short | F1 | time | -0.62 | $9,776.41 |
| 9 | 2026-01-07 09:00 | short | F1 | target | +1.95 | $9,967.48 |
| 10 | 2026-01-07 17:15 | short | ORB | time | -0.19 | $9,948.61 |
| 11 | 2026-01-10 00:00 | short | F1 | stop | -1.03 | $9,846.33 |
| 12 | 2026-01-12 19:45 | long | F1 | stop | -1.05 | $9,743.26 |
| 13 | 2026-01-12 20:15 | short | ORB | stop | -1.02 | $9,643.75 |
| 14 | 2026-01-13 14:30 | long | ORB | stop | -1.07 | $9,540.47 |
| 15 | 2026-01-13 20:45 | long | ORB | stop | -1.03 | $9,442.33 |
| 16 | 2026-01-14 14:45 | long | ORB | stop | -1.04 | $9,344.19 |
| 17 | 2026-01-15 19:45 | short | F1 | stop | -1.08 | $9,242.84 |
| 18 | 2026-01-16 14:30 | short | ORB | stop | -1.05 | $9,146.11 |
| 19 | 2026-01-20 07:30 | long | F1 | target | +1.95 | $9,324.47 |
| 20 | 2026-01-20 20:15 | long | ORB | stop | -1.03 | $9,228.51 |
| 21 | 2026-01-20 21:30 | short | ICT2022 | stop | -1.02 | $9,134.31 |
| 22 | 2026-01-21 20:15 | short | F1 | target | +1.97 | $9,314.39 |
| 23 | 2026-01-22 15:45 | short | ORB | stop | -1.04 | $9,217.90 |
| 24 | 2026-01-30 20:00 | long | ORB | stop | -1.00 | $9,125.26 |
| 25 | 2026-02-03 20:30 | short | ORB | stop | -1.02 | $9,032.27 |
| 26 | 2026-02-05 07:15 | short | F1 | target | +1.99 | $9,211.90 |
| 27 | 2026-02-05 15:15 | short | F1 | target | +1.98 | $9,394.17 |
| 28 | 2026-02-09 20:00 | long | ORB | target | +1.99 | $9,580.65 |
| 29 | 2026-02-10 14:30 | long | ORB | target | +1.97 | $9,769.02 |
| 30 | 2026-02-11 15:30 | long | ORB | target | +1.97 | $9,961.51 |
| 31 | 2026-02-12 20:15 | short | ORB | stop | -1.02 | $9,860.09 |
| 32 | 2026-02-13 15:15 | short | ORB | target | +1.98 | $10,054.87 |
| 33 | 2026-02-16 22:15 | short | ORB | stop | -1.05 | $9,949.60 |
| 34 | 2026-02-17 20:45 | short | ORB | stop | -1.01 | $9,848.93 |
| 35 | 2026-02-18 14:30 | short | ORB | time | +0.17 | $9,865.31 |
| 36 | 2026-02-19 14:30 | long | ORB | stop | -1.04 | $9,762.69 |
| 37 | 2026-02-20 15:45 | long | ORB | stop | -1.03 | $9,661.88 |
| 38 | 2026-03-02 14:30 | short | ORB | time | +0.22 | $9,682.83 |
| 39 | 2026-03-03 14:30 | short | ORB | target | +1.98 | $9,875.00 |
| 40 | 2026-03-04 20:00 | short | ORB | stop | -1.02 | $9,774.40 |
| 41 | 2026-03-06 15:00 | short | ORB | target | +1.97 | $9,967.32 |
| 42 | 2026-03-11 07:45 | long | F1 | target | +1.93 | $10,159.57 |
| 43 | 2026-03-11 20:15 | long | ORB | stop | -1.03 | $10,055.02 |
| 44 | 2026-03-17 15:00 | short | ORB | target | +1.97 | $10,252.90 |
| 45 | 2026-03-17 22:15 | short | ORB | time | -0.13 | $10,239.75 |
| 46 | 2026-03-18 16:15 | short | ORB | target | +1.98 | $10,442.43 |
| 47 | 2026-03-18 22:45 | long | ORB | stop | -1.03 | $10,334.49 |
| 48 | 2026-03-24 15:45 | long | ORB | stop | -1.02 | $10,229.26 |
| 49 | 2026-03-25 17:00 | long | ORB | stop | -1.01 | $10,125.76 |
| 50 | 2026-03-25 18:45 | short | F1 | stop | -1.02 | $10,022.49 |
| 51 | 2026-03-27 14:45 | short | ORB | target | +1.97 | $10,220.08 |
| 52 | 2026-03-31 15:30 | short | ORB | target | +1.96 | $10,420.73 |
| 53 | 2026-03-31 18:45 | long | F1 | target | +1.98 | $10,627.53 |
| 54 | 2026-04-02 15:00 | short | ORB | time | +1.32 | $10,767.90 |
| 55 | 2026-04-02 21:45 | long | ORB | stop | -1.03 | $10,657.31 |
| 56 | 2026-04-06 20:15 | long | ORB | stop | -1.02 | $10,548.66 |
| 57 | 2026-04-07 11:30 | short | F1 | stop | -1.02 | $10,440.65 |
| 58 | 2026-04-08 14:30 | short | ORB | time | +0.39 | $10,481.39 |
| 59 | 2026-04-10 20:15 | long | ORB | stop | -1.02 | $10,374.46 |
| 60 | 2026-04-14 13:00 | long | F1 | target | +1.91 | $10,572.17 |
| 61 | 2026-04-14 16:45 | short | F1 | stop | -1.06 | $10,459.66 |
| 62 | 2026-04-15 20:45 | short | ORB | target | +1.97 | $10,665.80 |
| 63 | 2026-04-16 16:00 | short | ORB | stop | -1.03 | $10,555.72 |
| 64 | 2026-04-16 20:45 | short | F1 | target | +1.96 | $10,762.27 |
| 65 | 2026-04-17 07:30 | short | F1 | stop | -1.06 | $10,648.47 |
| 66 | 2026-04-17 15:30 | long | F1 | stop | -1.08 | $10,533.78 |
| 67 | 2026-04-24 15:15 | short | ORB | stop | -1.03 | $10,425.73 |
| 68 | 2026-04-27 16:15 | short | ORB | target | +1.95 | $10,629.13 |
| 69 | 2026-04-28 08:00 | short | F1 | time | +0.61 | $10,693.67 |
| 70 | 2026-04-29 06:30 | long | F1 | stop | -1.06 | $10,579.88 |
| 71 | 2026-04-29 07:15 | short | F1 | stop | -1.05 | $10,469.08 |
| 72 | 2026-04-30 22:15 | short | ORB | stop | -1.05 | $10,358.95 |
| 73 | 2026-05-01 20:30 | long | ORB | stop | -1.04 | $10,251.72 |
| 74 | 2026-05-04 15:00 | long | ORB | stop | -1.05 | $10,144.01 |
| 75 | 2026-05-05 14:45 | long | ORB | stop | -1.03 | $10,039.59 |
| 76 | 2026-05-11 18:00 | long | SWEEP | target | +1.99 | $10,239.13 |
| 77 | 2026-05-13 21:15 | long | ORB | time | -0.94 | $10,142.63 |
| 78 | 2026-05-18 16:00 | short | ORB | stop | -1.05 | $10,036.38 |
| 79 | 2026-05-18 17:45 | long | F1 | target | +1.98 | $10,235.03 |
| 80 | 2026-05-20 07:30 | short | F1 | target | +1.96 | $10,435.65 |
| 81 | 2026-05-21 15:00 | long | ORB | stop | -1.05 | $10,325.97 |
| 82 | 2026-05-22 12:00 | short | ICT2022 | stop | -1.05 | $10,217.52 |
| 83 | 2026-05-25 18:15 | short | F1 | stop | -1.09 | $10,106.37 |
| 84 | 2026-05-25 20:15 | long | ORB | time | +1.15 | $10,222.69 |
| 85 | 2026-05-26 05:00 | short | SWEEP | target | +1.90 | $10,417.21 |
| 86 | 2026-05-27 14:30 | long | ORB | stop | -1.02 | $10,310.57 |
| 87 | 2026-06-02 14:30 | short | ORB | stop | -1.04 | $10,203.27 |
| 88 | 2026-06-03 16:15 | long | F1 | time | +0.83 | $10,287.89 |
| 89 | 2026-06-04 04:30 | long | SWEEP | time | +0.93 | $10,383.86 |
| 90 | 2026-06-04 15:30 | long | ORB | target | +1.97 | $10,588.25 |
| 91 | 2026-06-05 17:45 | long | ORB | stop | -1.05 | $10,477.14 |
| 92 | 2026-06-09 16:45 | long | ORB | time | -0.87 | $10,386.46 |
| 93 | 2026-06-12 15:00 | long | ORB | stop | -1.06 | $10,276.34 |
| 94 | 2026-06-12 21:30 | long | ORB | time | +1.13 | $10,392.94 |
| 95 | 2026-06-15 13:00 | short | F1 | stop | -1.03 | $10,285.85 |
| 96 | 2026-06-17 15:30 | long | ORB | stop | -1.06 | $10,176.80 |
| 97 | 2026-06-19 16:15 | short | ORB | stop | -1.04 | $10,071.19 |
| 98 | 2026-06-19 20:30 | short | ORB | stop | -1.05 | $9,965.54 |
| 99 | 2026-06-22 21:30 | short | ORB | stop | -1.04 | $9,862.36 |
| 100 | 2026-06-29 20:00 | short | ORB | time | +0.27 | $9,888.55 |
| 101 | 2026-06-30 14:45 | short | ORB | stop | -1.03 | $9,786.60 |
| 102 | 2026-06-30 20:45 | long | ORB | stop | -1.03 | $9,686.24 |
| 103 | 2026-07-07 13:45 | long | SWEEP | stop | -1.02 | $9,586.97 |
| 104 | 2026-07-08 06:45 | long | ICT2022 | stop | -1.03 | $9,488.36 |
| 105 | 2026-07-10 15:00 | short | ORB | stop | -1.08 | $9,385.50 |
| 106 | 2026-07-15 15:15 | long | ORB | target | +1.91 | $9,565.02 |
| 107 | 2026-07-15 21:15 | short | F1 | target | +1.93 | $9,750.09 |
| 108 | 2026-07-16 21:15 | long | ORB | stop | -1.02 | $9,651.06 |
| 109 | 2026-07-21 14:30 | short | ORB | stop | -1.10 | $9,544.59 |
| 110 | 2026-07-22 14:45 | long | ORB | time | -0.38 | $9,508.37 |
| 111 | 2026-07-23 08:30 | short | F1 | time | +0.58 | $9,563.83 |
| 112 | 2026-07-23 17:00 | short | ORB | target | +1.97 | $9,752.28 |
| 113 | 2026-07-24 14:30 | long | ORB | time | +0.35 | $9,786.77 |
| 114 | 2026-07-27 14:45 | long | ORB | stop | -1.08 | $9,681.30 |
| 115 | 2026-07-28 15:00 | short | ORB | target | +1.95 | $9,870.29 |
| 116 | 2026-07-28 21:00 | long | ORB | time | -0.53 | $9,817.95 |
| 117 | 2026-07-29 15:30 | short | ORB | time | +0.97 | $9,913.09 |
| 118 | 2026-07-31 15:45 | short | ORB | time | +0.94 | $10,006.32 |
| 119 | 2026-07-31 20:45 | long | ORB | stop | -1.04 | $9,901.86 |
| 120 | 2026-08-03 15:15 | short | ORB | stop | -1.03 | $9,799.45 |
| 121 | 2026-08-03 20:30 | long | ORB | stop | -1.06 | $9,695.74 |
| 122 | 2026-08-04 23:00 | long | ORB | stop | -1.09 | $9,589.58 |
| 123 | 2026-08-06 14:30 | long | ORB | stop | -1.02 | $9,491.42 |
| 124 | 2026-08-12 23:00 | short | ORB | stop | -1.05 | $9,391.64 |
| 125 | 2026-08-13 14:45 | long | ORB | target | +1.94 | $9,573.88 |
| 126 | 2026-08-14 12:00 | long | F1 | target | +1.94 | $9,759.66 |
| 127 | 2026-08-14 15:00 | long | ORB | time | +1.61 | $9,916.58 |
| 128 | 2026-08-17 20:30 | long | ORB | time | +0.76 | $9,992.34 |
| 129 | 2026-08-19 17:45 | long | ORB | target | +1.97 | $10,189.07 |
| 130 | 2026-08-20 12:15 | long | F1 | time | -0.35 | $10,153.36 |
| 131 | 2026-08-21 14:30 | long | ORB | target | +1.96 | $10,352.84 |
| 132 | 2026-08-25 20:00 | short | F1 | stop | -1.02 | $10,247.17 |
| 133 | 2026-08-26 15:15 | short | ORB | target | +1.92 | $10,444.38 |
| 134 | 2026-08-27 14:30 | short | ORB | target | +1.93 | $10,645.52 |
| 135 | 2026-08-31 14:30 | short | ORB | stop | -1.06 | $10,533.14 |
| 136 | 2026-09-01 15:45 | short | ORB | stop | -1.05 | $10,422.93 |
| 137 | 2026-09-02 14:30 | short | ORB | time | -0.68 | $10,352.26 |
| 138 | 2026-09-02 20:00 | long | ORB | stop | -1.03 | $10,245.61 |
| 139 | 2026-09-03 15:45 | short | ORB | stop | -1.04 | $10,138.71 |
| 140 | 2026-09-04 07:30 | short | F1 | stop | -1.11 | $10,025.66 |
| 141 | 2026-09-04 13:45 | long | F1 | stop | -1.03 | $9,922.35 |
| 142 | 2026-09-08 05:45 | long | F1 | target | +1.94 | $10,114.94 |
| 143 | 2026-09-09 15:00 | short | ORB | target | +1.93 | $10,310.15 |
| 144 | 2026-09-09 21:15 | short | F1 | stop | -1.02 | $10,204.72 |
| 145 | 2026-09-10 07:15 | long | F1 | time | -0.21 | $10,183.23 |
| 146 | 2026-09-10 11:45 | long | F1 | stop | -1.06 | $10,075.70 |
| 147 | 2026-09-11 16:45 | short | ORB | stop | -1.04 | $9,971.17 |
| 148 | 2026-09-11 20:30 | short | ORB | time | +0.29 | $10,000.55 |
| 149 | 2026-09-14 14:45 | short | ORB | target | +1.96 | $10,196.93 |
| 150 | 2026-09-16 15:45 | long | ORB | time | -0.27 | $10,169.72 |
| 151 | 2026-09-21 07:15 | long | F1 | stop | -1.03 | $10,064.71 |
| 152 | 2026-09-22 06:30 | short | F1 | target | +1.96 | $10,262.06 |
| 153 | 2026-09-22 15:00 | long | F1 | target | +1.96 | $10,463.57 |
| 154 | 2026-09-28 22:30 | long | F1 | target | +1.95 | $10,667.30 |
| 155 | 2026-09-30 14:45 | short | ORB | time | +0.69 | $10,741.44 |
| 156 | 2026-09-30 18:45 | long | F1 | stop | -1.03 | $10,630.34 |
| 157 | 2026-10-01 06:30 | short | F1 | stop | -1.05 | $10,518.34 |
| 158 | 2026-10-01 14:30 | short | ORB | stop | -1.05 | $10,408.10 |
| 159 | 2026-10-02 18:45 | long | F1 | stop | -1.03 | $10,300.93 |
| 160 | 2026-10-07 14:45 | short | ORB | target | +1.93 | $10,500.01 |
| 161 | 2026-10-07 20:15 | long | ORB | time | +0.84 | $10,587.79 |
| 162 | 2026-10-08 16:15 | short | ORB | stop | -1.03 | $10,478.46 |
| 163 | 2026-10-12 20:15 | short | ORB | stop | -1.07 | $10,366.83 |
| 164 | 2026-10-13 15:15 | short | ORB | stop | -1.09 | $10,253.95 |
| 165 | 2026-10-13 20:15 | short | ORB | stop | -1.10 | $10,141.54 |
| 166 | 2026-10-14 02:00 | long | F1 | stop | -1.07 | $10,032.88 |
| 167 | 2026-10-16 04:00 | long | F1 | stop | -1.05 | $9,927.18 |
| 168 | 2026-10-16 14:45 | long | ORB | stop | -1.04 | $9,824.40 |
| 169 | 2026-10-16 21:15 | long | F1 | stop | -1.05 | $9,721.72 |
| 170 | 2026-10-22 18:15 | short | ORB | stop | -1.04 | $9,620.78 |
| 171 | 2026-10-26 15:30 | long | ORB | stop | -1.15 | $9,510.12 |
| 172 | 2026-10-28 21:00 | short | ORB | time | +0.84 | $9,590.01 |
| 173 | 2026-10-30 15:00 | long | ORB | stop | -1.11 | $9,484.00 |
| 174 | 2026-11-03 15:00 | short | ORB | time | -0.45 | $9,441.65 |
| 175 | 2026-11-06 14:30 | long | ORB | time | -0.92 | $9,354.68 |
| 176 | 2026-11-06 22:00 | long | ORB | time | +0.82 | $9,431.82 |
| 177 | 2026-11-09 21:00 | short | ORB | stop | -1.05 | $9,332.62 |
| 178 | 2026-11-11 15:45 | short | ORB | time | +0.85 | $9,411.95 |
| 179 | 2026-11-13 11:15 | short | SWEEP | target | +1.96 | $9,596.79 |
| 180 | 2026-11-13 15:45 | long | ORB | stop | -1.04 | $9,497.13 |
| 181 | 2026-11-17 20:00 | long | ORB | target | +1.97 | $9,684.59 |
| 182 | 2026-11-19 20:15 | short | ORB | target | +1.96 | $9,874.22 |
| 183 | 2026-11-25 14:30 | long | ORB | stop | -1.05 | $9,770.16 |
| 184 | 2026-11-26 14:45 | long | ORB | stop | -1.06 | $9,666.43 |
| 185 | 2026-11-26 20:00 | long | ORB | time | -0.14 | $9,653.19 |
| 186 | 2026-11-27 20:00 | short | ORB | target | +1.97 | $9,843.26 |
| 187 | 2026-11-30 17:00 | long | ORB | stop | -1.06 | $9,738.55 |
| 188 | 2026-11-30 20:15 | short | ORB | stop | -1.03 | $9,637.89 |
| 189 | 2026-12-01 20:00 | short | ORB | stop | -1.03 | $9,538.34 |
| 190 | 2026-12-07 12:15 | long | F1 | target | +1.97 | $9,725.87 |
| 191 | 2026-12-07 21:00 | long | ORB | stop | -1.05 | $9,623.77 |
| 192 | 2026-12-08 14:45 | short | ORB | stop | -1.03 | $9,524.28 |
| 193 | 2026-12-09 20:15 | long | ORB | target | +1.94 | $9,708.57 |
| 194 | 2026-12-10 14:30 | long | ORB | stop | -1.04 | $9,607.74 |
| 195 | 2026-12-14 17:00 | short | ORB | stop | -1.06 | $9,505.54 |
| 196 | 2026-12-16 15:45 | short | ORB | time | +0.48 | $9,551.11 |
| 197 | 2026-12-17 15:15 | long | ORB | stop | -1.04 | $9,452.09 |
| 198 | 2026-12-17 20:00 | short | ORB | stop | -1.03 | $9,354.84 |

## Reproduce

`node scalp-200-replay.mjs` — deterministic (fixed seeds; no wall-clock fields in outputs). Accounting reconciled: equity = 10000·Π(1+0.01·rNet) and sum R match the trade list for both configs (see `reconciliation` in the JSON). Live paper files untouched.
