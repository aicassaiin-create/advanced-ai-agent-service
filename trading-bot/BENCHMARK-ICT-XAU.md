# ICT on GOLD (XAUUSD) — honest walk-forward benchmark

> Paper trading only. Education/research tooling, **not financial advice**.
> Past backtest performance does not predict future results. No real orders
> were placed; no exchange/broker account is connected; no API keys are used.
> Win rate is reported with Wilson 95% CIs; judge PF/expectancy/drawdown too.

Generated: 2026-12-20T03:44:04.720Z

## Data secured

- **Primary: GC=F (COMEX gold futures), 1h, 10965 candles**, 2025-01-19T23:00:00.000Z → 2026-12-18T21:00:00.000Z, Yahoo Finance chart API. Null (market-closed) candles dropped: 2964; session gaps: 487 (max 116h, weekends/holidays). Prices are **never forward-filled** across closures.
- **15m check: GC=F, 3699 candles**, 2026-10-22T03:30:00.000Z → 2026-12-18T21:45:00.000Z.
- **Cross-check: PAXG-USD (tokenized gold, 24/7), 1h, 14356 candles**, 2025-05-01T00:00:00.000Z → 2026-12-20T03:00:00.000Z, Coinbase public candles.
- **Proxy caveat (plain):** free true spot XAUUSD intraday history was not directly obtainable from this VM (Stooq blocked by JS verification). GC=F futures is the primary proxy — it tracks spot closely and has real session structure, but it is a futures contract: front-month rolls, futures-vs-spot basis, and exchange halts (daily break ~22:00–23:00 UTC) differ from a spot CFD feed. PAXG is the 24/7 cross-check (token premium/discount and thinner liquidity are its caveats). Spot CFD spreads are typically wider and variable; see cost sensitivity below.

## Definitions (all causal)

- Swings: fractal n (tuned 2/3), usable only after confirmation candle. Displacement: body >= k·ATR(14), k tuned {1.2,1.5,2.0}. FVG: 3-candle wick gap >= f·ATR, f tuned {0.1,0.25}. Order block: last opposite candle within 12 before a displacement BOS. BOS: close beyond last confirmed swing; MSS: BOS against prior structure trend.
- Sessions (UTC, NY windows DST-aware via America/New_York): Asian range 00:00–07:00 UTC; London killzone 07:00–10:00 UTC; NY AM killzone 07:00–10:00 NY local (11:00–14:00 UTC EDT / 12:00–15:00 UTC EST); London close 15:00–17:00 UTC; Silver Bullet 10:00–11:00 NY local; killzone = London KZ ∪ NY AM ∪ London close.
- Liquidity pools: prior-day H/L, Asian H/L, London H/L, equal highs/lows (two confirmed swings within 0.1·ATR), and round numbers every $10 plus $50 levels. Sweep: wick beyond pool level with close back inside.
- Strategies (long+short symmetric):
  - **A Gold 2022 Model:** liquidity sweep → MSS with displacement + FVG → retrace entry into FVG in discount (long) / premium (short) of the sweep→displacement dealing range → 2R.
  - **B Silver Bullet Gold:** Silver Bullet window only; sweep of Asian range or London H/L → MSS → first FVG entry → 2R.
  - **C Order Block Retest:** displacement BOS → OB retest entry → 2R.
  - **D OTE Continuation:** displacement BOS → retrace to 62–79% OTE overlapping FVG/OB → entry → 2R.
- Fills: zone touch on candle t → fill at open t+1 (conservative). Stop beyond sweep extreme + 0.1·ATR (C: beyond OB edge; D: beyond leg extreme). Target 2R primary; opposing-liquidity variant in the tuning grid. Time stop 24h (24×1h / 6×4h / 96×15m). SL assumed first when stop and target touch in one candle. One position at a time.
- Costs: 0.02% fee/side + 0.02% slippage/side (0.04%/side total, futures-style assumption for GC). Sensitivity at 0.05%/side total below. Return/drawdown assume fixed 1% equity risk per trade.
- Protocol: expanding walk-forward, 5 folds, purged, embargo 24 candles. All tuning (displacement k, FVG min, fractal n, target variant) on inner validation folds only (3 blocks inside each train period); test folds untouched. Tuning score: Wilson lower bound + PF + expectancy, requiring >=8 validation trades.

## Results — GC=F 1h (primary, gold)

| Strategy | Win rate [95% CI] | Trades | Selectivity | PF | Exp (R) | Avg win/loss (R) | Return | Max DD | Buy&hold |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| GC1h-A-KZ | 50.0% [28–72] | 16 | 0.24% | 1.53 | 0.287 | 1.65 / -1.07 | 4.52% | 4.37% | -9.8% |
| GC1h-A-noKZ | 54.2% [35–72] | 24 | 0.36% | 2.05 | 0.343 | 1.23 / -0.71 | 8.39% | 3.24% | -9.8% |
| GC1h-B | 50.0% [24–76] | 10 | 0.15% | 0.85 | -0.083 | 0.95 / -1.12 | -0.89% | 2.40% | -9.8% |
| GC1h-C-KZ | 34.8% [19–55] | 23 | 0.35% | 1.32 | 0.259 | 3.05 / -1.23 | 5.24% | 8.40% | -9.8% |
| GC1h-C-noKZ | 33.3% [17–55] | 21 | 0.32% | 0.73 | -0.213 | 1.72 / -1.18 | -4.58% | 6.85% | -9.8% |
| GC1h-D-KZ | 30.0% [15–52] | 20 | 0.30% | 0.62 | -0.308 | 1.64 / -1.14 | -6.15% | 9.18% | -9.8% |
| GC1h-D-noKZ | 37.2% [24–52] | 43 | 0.65% | 0.85 | -0.095 | 1.50 / -1.04 | -4.41% | 12.81% | -9.8% |

## Results — GC=F 4h (timeframe comparison)

| Strategy | Win rate [95% CI] | Trades | Selectivity | PF | Exp (R) | Avg win/loss (R) | Return | Max DD | Buy&hold |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| GC4h-A-KZ | 66.7% [21–94] | 3 | 0.17% | 2.28 | 0.440 | 1.18 / -1.03 | 1.30% | 1.03% | -10.8% |
| GC4h-A-noKZ | 50.0% [15–85] | 4 | 0.23% | 1.36 | 0.157 | 1.18 / -0.86 | 0.60% | 1.03% | -10.8% |
| GC4h-D-KZ | 25.0% [5–70] | 4 | 0.23% | 0.61 | -0.311 | 1.95 / -1.06 | -1.27% | 2.15% | -10.8% |
| GC4h-D-noKZ | 16.7% [3–56] | 6 | 0.35% | 0.36 | -0.568 | 1.95 / -1.07 | -3.40% | 3.40% | -10.8% |

## Results — PAXG-USD 1h (24/7 cross-check)

| Strategy | Win rate [95% CI] | Trades | Selectivity | PF | Exp (R) | Avg win/loss (R) | Return | Max DD | Buy&hold |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| PAXG1h-A-KZ | 35.7% [16–61] | 14 | 0.16% | 0.69 | -0.203 | 1.27 / -1.02 | -2.91% | 5.02% | -19.7% |
| PAXG1h-A-noKZ | 34.3% [21–51] | 35 | 0.41% | 0.61 | -0.284 | 1.28 / -1.10 | -9.75% | 13.08% | -19.7% |
| PAXG1h-B | 66.7% [30–90] | 6 | 0.07% | 3.87 | 0.883 | 1.79 / -0.92 | 5.37% | 1.05% | -19.7% |

## Cost sensitivity (0.05%/side total, same test setups)

| Strategy | Win rate | Trades | PF | Exp (R) |
| --- | --- | --- | --- | --- |
| GC1h-A-KZ | 50.0% | 16 | 1.48 | 0.263 |
| GC1h-A-noKZ | 50.0% | 24 | 1.95 | 0.320 |
| GC1h-B | 50.0% | 10 | 0.82 | -0.105 |

## 15m exploratory check (GC=F, single 50/50 split — weaker evidence)

Strategy A on 15m (3699 candles, 2026-10-22T03:30:00.000Z → 2026-12-18T21:45:00.000Z; tuned on first half only, params k=1.2, fvg=0.1, n=3, target=2R): killzone-filtered produced **0 test trades** (3 setups in the test half — the strict 2022-model chain rarely completes on 15m GC in this window); unfiltered produced **1 test trades, win rate 100.0% [21–100], PF inf, expectancy 1.857R**. One split on ~8 weeks of data — a hint about setup frequency, not a verdict on edge.

## Concept diagnostics (GC 1h test folds, default params k=1.5/fvg=0.1/n=2)

- P(reversal ≥0.5·ATR within 6 candles | session/prior-day liquidity sweep): **53.6%** over 2423 sweeps.
- P(reversal | round-number sweep): **53.4%** over 8737 sweeps. Round $10 levels are crossed/swept far more often than session pools (price lives near one), so raw counts are not comparable — compare reversal rates.
- Share of strategy-A setups whose sweep pool was a round number: 87.9%.

| Pool kind | Sweeps (test) | P(reversal ≤6) |
| --- | --- | --- |
| round10 | 8737 | 53.4% |
| round50 | 2764 | 51.6% |
| londonLow | 619 | 52.3% |
| londonHigh | 557 | 53.5% |
| asianHigh | 432 | 53.5% |
| asianLow | 419 | 53.0% |
| priorDayLow | 381 | 48.3% |
| equalLows | 304 | 49.0% |
| priorDayHigh | 290 | 53.1% |
| equalHighs | 245 | 51.0% |

- P(FVG touched/filled within 24 candles): **83.8%** over 1023 FVGs.
- P(continuation 6 candles after BOS): **50.3%** over 591 BOS; after displacement BOS: **53.3%**.
- Killzone value (identical A setups, split by MSS-in-killzone): in-KZ expectancy **0.231R** (9 trades, WR 44.4%) vs not-KZ **0.410R** (15 trades, WR 60.0%).

### Hour-of-day expectancy (UTC, pooled A/C/D unfiltered test trades)

| Entry hour (UTC) | Trades | Exp (R) | Win rate |
| --- | --- | --- | --- |
| 21:00 | 1 | 1.98 | 100% |
| 11:00 | 1 | 1.948 | 100% |
| 09:00 | 1 | 1.528 | 100% |
| 01:00 | 5 | 1.246 | 80% |
| 00:00 | 3 | 0.985 | 67% |
| 16:00 | 4 | 0.983 | 100% |
| 08:00 | 4 | 0.832 | 75% |
| 22:00 | 2 | 0.376 | 50% |
| 03:00 | 7 | 0.197 | 43% |
| 02:00 | 8 | 0.152 | 50% |
| 17:00 | 7 | -0.244 | 29% |
| 04:00 | 6 | -0.246 | 50% |
| 14:00 | 5 | -0.276 | 20% |
| 20:00 | 3 | -0.283 | 33% |
| 18:00 | 4 | -0.335 | 25% |
| 06:00 | 6 | -0.447 | 17% |
| 12:00 | 5 | -0.499 | 20% |
| 13:00 | 3 | -0.542 | 33% |
| 23:00 | 4 | -0.627 | 25% |
| 19:00 | 3 | -0.776 | 0% |
| 10:00 | 2 | -1.085 | 0% |
| 15:00 | 4 | -1.257 | 0% |

(Small per-hour samples — read as a heatmap hint, not proof. London/NY overlap hours are where gold volatility concentrates.)

## Verdict vs the 93% benchmark

**93% NOT hit on gold.** No strategy reached 93% win rate with >=30 test trades and PF>1. Closest by win rate (≥10 trades): **GC1h-A-noKZ at 54.2% [35–72] over 24 trades, PF 2.05**. Best profit factor (≥20 trades): **GC1h-A-noKZ, PF 2.05, WR 54.2%, expectancy 0.343R over 24 trades**.

Why: ICT setups on 1h gold are genuinely selective (well under 1% of candles) but a 2R target needs only ~34% wins to break even before costs — the strategies live or die on expectancy, not win rate. A 93% win rate at 2R would be an extraordinary edge; honest causal ICT rules on public OHLCV do not deliver it here. What the numbers do support: compare expectancy/PF across killzone filters and timeframes above, and treat any sub-30-trade "high win rate" as noise (the CIs show it).

## Most promising next lever for gold

1. **Meta-label filter on ICT candidates** — train a classifier (v3 pipeline) to take/skip strategy-A/B setups using context features (sweep pool kind, round-number proximity, displacement size, session, ATR percentile, distance to opposing liquidity). ICT gives high-quality candidates; meta-labeling is the standard way to lift precision without inventing new rules.
2. **15m refinement of 1h setups** — the 15m check above hints whether finer entries improve fill/stop placement; needs more 15m history than Yahoo's ~60 days for a real verdict.
3. **News-time exclusion** — gold's worst ICT failures cluster around US CPI/NFP/FOMC minutes; excluding ±30 min around scheduled releases (calendar is public) is a cheap, causal filter to test next.
4. **Round-number-aware targets** — if round-pool sweeps reverse at a different rate (see diagnostics), bias entries/targets around $10/$50 levels instead of treating them as ordinary pools.

## Caveats

- GC=F ≠ spot XAUUSD: futures basis, rolls, halts; PAXG ≠ spot either. A broker CFD feed would differ in spread and candle construction.
- Fills are next-open after zone touch; intrabar path is unknown (SL-first assumed). Real slippage around news can exceed assumptions.
- Shorts are paper-simulated; futures margin/roll costs are not modelled beyond per-side costs.
- ~23 months of 1h gold is one macro regime (strong uptrend); buy&hold columns show the tailwind. Results may not generalise to range-bound gold.
