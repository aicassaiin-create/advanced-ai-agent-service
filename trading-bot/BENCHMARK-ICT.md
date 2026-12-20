# ICT Mechanical Strategies — 93% Benchmark (honest walk-forward)

> Paper trading only. Education/research tooling, **not financial advice**.
> Past backtest performance does not predict future results. No real orders
> were placed; no exchange account is connected; no API keys are used.
> **Instrument note:** BTC is the *comparison* instrument for this study
> (Siddarth's primary instrument is XAUUSD/gold; the gold run reuses these
> detectors). BTC numbers here are the secondary reference, not the target
> market.

Generated: 2026-12-20T03:42:32.111Z

## Benchmark definition

- **Target:** win rate >= 93% on **taken trades only**, with >= 30 test
  trades AND profit factor > 1, on untouched walk-forward test folds.
  Reported with selectivity %, Wilson 95% CI, profit factor, expectancy in
  R per trade, avg win/loss R, max drawdown, and return vs buy-and-hold.
- **Protocol:** expanding walk-forward, 5 folds; purged splits with
  embargo = max holding horizon (48 candles); all detectors causal;
  parameters (swing fractal n ∈ {2,3}, displacement multiple ∈ {1.2, 1.5,
  2.0}×ATR, FVG min size ∈ {0.05, 0.1, 0.2}×ATR, target ∈ {2R, opposing
  pool}) tuned ONLY on an inner validation slice of each train period.
- **Costs/fills:** entries fill at the open after the trigger candle
  (+0.05% slippage); 0.1% fee per side; stop assumed before take-profit
  when both touch in one candle; 48-candle time stop; 20% paper position,
  max 5 entries/day, 15% drawdown kill-switch. Shorts simulated (paper).

## Mechanical ICT definitions used

- **Swings:** fractal highs/lows (n candles each side), usable only after
  the confirmation candle closes.
- **BOS / MSS:** close beyond the last confirmed unbroken swing; MSS
  (CHoCH) when the break is against the prevailing trend, BOS when with it.
- **Liquidity pools:** confirmed swing highs/lows; equal highs/lows merged
  within 0.1×ATR. **Sweep:** wick beyond the pool level with close back
  inside (a close beyond is a break, not a sweep).
- **Displacement:** break candle body >= multiple×ATR(14) that also leaves
  an FVG (middle candle of the gap).
- **FVG:** 3-candle gap, min size in ATR units; tracked until filled
  (price trades through the far edge) or 50 candles old.
- **Order block:** last opposite candle before a displacement break; zone
  = that candle's full high–low range; invalidated by a close through it.
- **Premium/discount:** dealing range = latest confirmed swing low→high;
  equilibrium 50%. **OTE:** 62–79% retracement of the displacement leg.
- **Killzones (UTC):** London 07:00–10:00, New York AM 12:00–15:00,
  Silver Bullet 13:00–14:00 (fixed year-round; ≈10:00–11:00 NY EST,
  DST approximated), Asian 00:00–07:00.

## Strategies

- **ICT2022:** liquidity sweep → MSS with displacement FVG → entry on
  retrace into the FVG within 20 candles, FVG in discount (longs) /
  premium (shorts) measured against the dealing-range equilibrium in
  force at the sweep; stop beyond sweep extreme + 0.1×ATR.
- **OBRetest:** displacement BOS creates an order block → entry on first
  retest of the OB zone within 30 candles; stop beyond OB far edge.
- **SilverBullet:** SB window only; sweep of Asian-range or prior-day
  high/low → MSS displacement FVG aligned with 4h EMA50-slope bias →
  FVG-retrace trigger inside the SB window; stop beyond sweep extreme.
- **OTE:** BOS displacement leg → retrace into the 62–79% OTE zone where
  it overlaps an active FVG/OB; stop beyond the leg swing.
- **+KZ variants:** ICT2022/OBRetest/OTE with the entry trigger restricted
  to London/NY-AM killzones, isolating the time filter's value.
- Targets: fixed 2R, or the opposing liquidity pool (tuned variant).

## BTC 1-year data (comparison instrument)

- **Data:** BTC-USD 1h, 9000 candles from coinbase-public-candles; range 2025-12-10T04:00:00.000Z → 2026-12-20T03:00:00.000Z. Public data, no key.
- **Buy & hold (same test spans):** -40.8%

### Strategy results (pooled untouched test folds)

| Strategy | Win rate (95% CI) | Trades | Selectivity | Profit factor | Expectancy | Avg win | Avg loss | Return | Max DD |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| ICT2022 | 40.0% [12%–77%] | 5 | 0.10% | 0.14 | -0.35R | 0.99R | -1.24R | -0.9% | 1.0% |
| ICT2022+KZ | 0.0% [0%–79%] | 1 | 0.02% | 0.00 | -1.39R | 0.00R | -1.39R | -0.2% | 0.2% |
| OBRetest | 36.1% [23%–52%] | 36 | 0.69% | 0.88 | -0.40R | 1.56R | -1.50R | -0.5% | 1.8% |
| OBRetest+KZ | 18.8% [7%–43%] | 16 | 0.31% | 0.52 | -1.04R | 1.70R | -1.67R | -0.9% | 1.0% |
| SilverBullet | 0.0% [0%–56%] | 3 | 0.06% | 0.00 | -0.71R | 0.00R | -0.71R | -0.8% | 0.8% |
| OTE | 17.9% [8%–36%] | 28 | 0.54% | 0.20 | -0.85R | 1.23R | -1.30R | -4.1% | 4.1% |
| OTE+KZ | 0.0% [0%–26%] | 11 | 0.21% | 0.00 | -1.36R | 0.00R | -1.36R | -2.5% | 2.5% |

Per-fold win rate (trades):

| Strategy | Fold 0 | Fold 1 | Fold 2 | Fold 3 | Fold 4 |
| --- | --- | --- | --- | --- | --- |
| ICT2022 | 0% (0) | 50% (2) | 0% (0) | 0% (1) | 50% (2) |
| ICT2022+KZ | 0% (0) | 0% (0) | 0% (0) | 0% (1) | 0% (0) |
| OBRetest | 50% (10) | 36% (11) | 25% (4) | 29% (7) | 25% (4) |
| OBRetest+KZ | 0% (1) | 40% (5) | 0% (2) | 17% (6) | 0% (2) |
| SilverBullet | 0% (1) | 0% (1) | 0% (0) | 0% (0) | 0% (1) |
| OTE | 33% (6) | 17% (6) | 0% (5) | 14% (7) | 25% (4) |
| OTE+KZ | 0% (1) | 0% (4) | 0% (2) | 0% (3) | 0% (1) |

Parameters chosen per fold (tuned on inner validation only; folds 0–4 left to right):

| Strategy | Chosen parameters |
| --- | --- |
| ICT2022 | n=3, disp=1.2xATR, fvg>=0.05xATR, target=2R · n=2, disp=1.2xATR, fvg>=0.05xATR, target=2R · n=2, disp=1.2xATR, fvg>=0.05xATR, target=2R · n=2, disp=1.2xATR, fvg>=0.05xATR, target=2R · n=2, disp=1.2xATR, fvg>=0.05xATR, target=2R |
| ICT2022+KZ | n=2, disp=1.2xATR, fvg>=0.05xATR, target=2R · n=2, disp=1.2xATR, fvg>=0.05xATR, target=2R · n=2, disp=1.2xATR, fvg>=0.05xATR, target=2R · n=2, disp=1.2xATR, fvg>=0.05xATR, target=2R · n=2, disp=1.2xATR, fvg>=0.05xATR, target=2R |
| OBRetest | n=2, disp=1.2xATR, fvg>=0.05xATR, target=2R · n=2, disp=1.2xATR, fvg>=0.05xATR, target=2R · n=3, disp=1.2xATR, fvg>=0.05xATR, target=2R · n=3, disp=1.2xATR, fvg>=0.05xATR, target=2R · n=2, disp=1.5xATR, fvg>=0.05xATR, target=2R |
| OBRetest+KZ | n=2, disp=1.2xATR, fvg>=0.05xATR, target=2R · n=2, disp=1.2xATR, fvg>=0.05xATR, target=2R · n=2, disp=1.2xATR, fvg>=0.05xATR, target=2R · n=2, disp=1.2xATR, fvg>=0.05xATR, target=2R · n=2, disp=1.2xATR, fvg>=0.05xATR, target=2R |
| SilverBullet | n=2, disp=1.2xATR, fvg>=0.05xATR, target=2R · n=2, disp=1.2xATR, fvg>=0.05xATR, target=2R · n=2, disp=1.2xATR, fvg>=0.05xATR, target=2R · n=2, disp=1.2xATR, fvg>=0.05xATR, target=2R · n=3, disp=1.2xATR, fvg>=0.05xATR, target=2R |
| OTE | n=2, disp=1.2xATR, fvg>=0.05xATR, target=2R · n=2, disp=1.2xATR, fvg>=0.05xATR, target=2R · n=2, disp=1.2xATR, fvg>=0.05xATR, target=2R · n=2, disp=1.2xATR, fvg>=0.05xATR, target=pool · n=3, disp=1.2xATR, fvg>=0.05xATR, target=pool |
| OTE+KZ | n=2, disp=1.2xATR, fvg>=0.05xATR, target=2R · n=2, disp=1.2xATR, fvg>=0.05xATR, target=2R · n=2, disp=1.2xATR, fvg>=0.05xATR, target=2R · n=2, disp=1.2xATR, fvg>=0.05xATR, target=2R · n=2, disp=1.2xATR, fvg>=0.05xATR, target=2R |

### Verdict vs the 93% benchmark

**93% benchmark NOT hit.** Closest honest result (≥10 trades): OBRetest at 36.1% win rate over 36 trades (PF 0.88, expectancy -0.40R).
Success required win rate ≥93% with ≥30 test trades AND profit factor >1 on untouched test folds.

### Concept diagnostics (test folds, default parameters n=2, disp=1.5×ATR, FVG≥0.1×ATR)

| Diagnostic | n | Rate | What it tests |
| --- | --- | --- | --- |
| P(reversal ≥1 ATR within 10 | liquidity sweep) | 668 | 43.9% | ICT claim: sweeps precede reversals |
| …sweeps inside London/NY killzones | 224 | 47.3% | killzone refinement |
| …sweeps outside killzones | 444 | 42.1% | killzone refinement |
| Base rate P(up ≥1 ATR first, arbitrary candle) | 474 | 46.4% | coin-flip reference ≈50% |
| P(FVG fully filled within 20 candles) | 747 | 69.9% | ICT claim: price returns to fill gaps |
| P(FVG touched/mitigated within 20) | 747 | 82.1% | weaker form of the fill claim |
| P(displacement FVG filled within 20) | 84 | 53.6% | gaps left by displacement |
| P(continuation ≥0.5 ATR | BOS) | 255 | 50.6% | ICT claim: BOS = trend continues |
| P(continuation ≥0.5 ATR | MSS) | 231 | 42.0% | MSS as reversal confirmation |
| P(≥1 ATR reaction | first OB touch) | 98 | 43.9% | ICT claim: OBs react |

## BTC 3-year data (comparison instrument)

- **Data:** BTC-USD 1h, 26298 candles from coinbase-public-candles; range 2023-12-20T09:00:00.000Z → 2026-12-20T02:00:00.000Z. Public data, no key.
- **Buy & hold (same test spans):** -43.1%

### Strategy results (pooled untouched test folds)

| Strategy | Win rate (95% CI) | Trades | Selectivity | Profit factor | Expectancy | Avg win | Avg loss | Return | Max DD |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| ICT2022 | 46.7% [25%–70%] | 15 | 0.10% | 0.66 | -0.48R | 1.04R | -1.82R | -0.6% | 1.4% |
| ICT2022+KZ | 100.0% [44%–100%] | 3 | 0.02% | inf | 0.82R | 0.82R | 0.00R | 0.4% | 0.0% |
| OBRetest | 29.6% [21%–40%] | 81 | 0.52% | 0.53 | -0.61R | 1.55R | -1.52R | -5.3% | 5.7% |
| OBRetest+KZ | 16.7% [7%–36%] | 24 | 0.15% | 0.29 | -1.05R | 1.46R | -1.55R | -2.5% | 2.5% |
| SilverBullet | 28.6% [8%–64%] | 7 | 0.04% | 0.57 | -0.03R | 1.76R | -0.74R | -0.6% | 0.9% |
| OTE | 28.3% [17%–43%] | 46 | 0.29% | 0.43 | -0.61R | 1.12R | -1.29R | -4.5% | 4.8% |
| OTE+KZ | 21.1% [9%–43%] | 19 | 0.12% | 0.38 | -0.78R | 1.45R | -1.37R | -2.0% | 2.7% |

Per-fold win rate (trades):

| Strategy | Fold 0 | Fold 1 | Fold 2 | Fold 3 | Fold 4 |
| --- | --- | --- | --- | --- | --- |
| ICT2022 | 50% (2) | 75% (4) | 0% (3) | 67% (3) | 33% (3) |
| ICT2022+KZ | 0% (0) | 100% (2) | 0% (0) | 100% (1) | 0% (0) |
| OBRetest | 29% (21) | 25% (20) | 33% (15) | 45% (11) | 21% (14) |
| OBRetest+KZ | 0% (2) | 100% (1) | 0% (2) | 22% (9) | 10% (10) |
| SilverBullet | 25% (4) | 100% (1) | 0% (0) | 0% (1) | 0% (1) |
| OTE | 60% (5) | 22% (9) | 36% (14) | 40% (5) | 8% (13) |
| OTE+KZ | 0% (0) | 67% (3) | 33% (3) | 0% (7) | 17% (6) |

Parameters chosen per fold (tuned on inner validation only; folds 0–4 left to right):

| Strategy | Chosen parameters |
| --- | --- |
| ICT2022 | n=2, disp=1.2xATR, fvg>=0.05xATR, target=2R · n=2, disp=1.2xATR, fvg>=0.05xATR, target=2R · n=2, disp=1.2xATR, fvg>=0.05xATR, target=pool · n=2, disp=1.2xATR, fvg>=0.05xATR, target=2R · n=2, disp=1.2xATR, fvg>=0.05xATR, target=2R |
| ICT2022+KZ | n=2, disp=1.2xATR, fvg>=0.05xATR, target=2R · n=2, disp=1.2xATR, fvg>=0.05xATR, target=2R · n=2, disp=1.2xATR, fvg>=0.05xATR, target=2R · n=2, disp=1.2xATR, fvg>=0.05xATR, target=2R · n=3, disp=1.2xATR, fvg>=0.05xATR, target=2R |
| OBRetest | n=3, disp=1.2xATR, fvg>=0.05xATR, target=pool · n=3, disp=1.2xATR, fvg>=0.05xATR, target=2R · n=2, disp=1.5xATR, fvg>=0.05xATR, target=pool · n=3, disp=1.5xATR, fvg>=0.05xATR, target=pool · n=3, disp=1.5xATR, fvg>=0.05xATR, target=pool |
| OBRetest+KZ | n=2, disp=1.2xATR, fvg>=0.05xATR, target=2R · n=3, disp=1.2xATR, fvg>=0.05xATR, target=2R · n=2, disp=1.2xATR, fvg>=0.05xATR, target=2R · n=2, disp=1.2xATR, fvg>=0.05xATR, target=2R · n=2, disp=1.2xATR, fvg>=0.05xATR, target=pool |
| SilverBullet | n=2, disp=1.2xATR, fvg>=0.05xATR, target=2R · n=2, disp=1.2xATR, fvg>=0.05xATR, target=2R · n=3, disp=1.2xATR, fvg>=0.05xATR, target=2R · n=3, disp=1.2xATR, fvg>=0.05xATR, target=2R · n=2, disp=1.2xATR, fvg>=0.05xATR, target=2R |
| OTE | n=2, disp=2xATR, fvg>=0.1xATR, target=2R · n=3, disp=1.2xATR, fvg>=0.05xATR, target=2R · n=2, disp=1.5xATR, fvg>=0.1xATR, target=pool · n=2, disp=2xATR, fvg>=0.1xATR, target=pool · n=2, disp=1.5xATR, fvg>=0.05xATR, target=2R |
| OTE+KZ | n=2, disp=1.2xATR, fvg>=0.2xATR, target=2R · n=2, disp=1.2xATR, fvg>=0.05xATR, target=2R · n=2, disp=1.2xATR, fvg>=0.05xATR, target=2R · n=2, disp=1.2xATR, fvg>=0.05xATR, target=2R · n=2, disp=1.2xATR, fvg>=0.05xATR, target=pool |

### Verdict vs the 93% benchmark

**93% benchmark NOT hit.** Closest honest result (≥10 trades): ICT2022 at 46.7% win rate over 15 trades (PF 0.66, expectancy -0.48R).
Success required win rate ≥93% with ≥30 test trades AND profit factor >1 on untouched test folds.

### Concept diagnostics (test folds, default parameters n=2, disp=1.5×ATR, FVG≥0.1×ATR)

| Diagnostic | n | Rate | What it tests |
| --- | --- | --- | --- |
| P(reversal ≥1 ATR within 10 | liquidity sweep) | 2050 | 42.8% | ICT claim: sweeps precede reversals |
| …sweeps inside London/NY killzones | 690 | 45.7% | killzone refinement |
| …sweeps outside killzones | 1360 | 41.4% | killzone refinement |
| Base rate P(up ≥1 ATR first, arbitrary candle) | 1420 | 48.6% | coin-flip reference ≈50% |
| P(FVG fully filled within 20 candles) | 2235 | 69.6% | ICT claim: price returns to fill gaps |
| P(FVG touched/mitigated within 20) | 2235 | 82.3% | weaker form of the fill claim |
| P(displacement FVG filled within 20) | 242 | 50.0% | gaps left by displacement |
| P(continuation ≥0.5 ATR | BOS) | 716 | 47.3% | ICT claim: BOS = trend continues |
| P(continuation ≥0.5 ATR | MSS) | 743 | 49.4% | MSS as reversal confirmation |
| P(≥1 ATR reaction | first OB touch) | 277 | 42.2% | ICT claim: OBs react |


## Honest caveats

- ICT was designed around forex/futures session structure; BTC trades
  24/7 with different session dynamics, so killzone effects may not
  transfer. Results on BTC do not automatically transfer to XAUUSD.
- Discretionary ICT elements (which swing "counts", narrative bias,
  manual zone refinement) are fixed mechanically here. These results test
  this mechanical translation, not Michael Huddleston's discretionary
  trading or any individual's live results.
- One venue's public candles; backtest fills assume next-open execution
  with fixed slippage; real spreads/latency differ. Shorts are simulated
  without borrow/funding costs.
- Win rate is not profitability; judge by profit factor, expectancy (R)
  and drawdown together. Small trade counts have wide confidence
  intervals — the CI column exposes that.
- 93% was treated as a target to test honestly, not a number to
  manufacture. Nothing was tuned on test folds.

## Reproduce

```
node benchmark-ict.mjs   # writes BENCHMARK-ICT.md + model/benchmark-ict-results.json
node test-ict.mjs        # detector/backtest unit tests
```
