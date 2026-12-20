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
   frozen pooled meta model. Entry fills at the **next candle open**.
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

## The three portfolios

Each starts at **$10,000 paper equity, 1% risk per trade**
(compounding), one open trade at a time (lab busy rule: a signal
arriving while a trade is open is skipped and logged as `busy`).

| Portfolio | Entry | Exit | Filter | Backtest reference |
| --- | --- | --- | --- | --- |
| **CHAMPION-1R** | FVG edge (<= 20 candles) | 1R target, zone stop +0.1 ATR, time stop 24 | pooled meta p >= tau | v4.1: 68.8% win, 32 trades, PF 1.75, +0.255R |
| **PARTIAL-12** | q25 depth (<= 10 candles) | 50% at +1R, stop -> breakeven, runner to 2R, time stop 24 | none (v6 descriptive config) | v6: 63.2% money-win, 38 trades, PF 1.24 |
| **PURE-2R** | FVG edge (<= 20 candles) | 2R target, zone stop +0.1 ATR, time stop 24 | pooled meta p >= tau | v6: 40.9% target-hit, 22 trades, PF 1.17 |

Win definitions stay separate, as in the lab: CHAMPION-1R / PURE-2R
wins are net R > 0 after costs (PURE-2R also tracks the stricter
target-hit rate); PARTIAL-12's win is net R > 0 after the partial
structure. They are never blended.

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

## Commands

```bash
node engine/paper-forward.mjs run     # fetch + process new candles, JSON summary
node engine/paper-forward.mjs status  # portfolios, open trades, stats, equity curve
node engine/paper-forward.mjs train   # frozen-model info / retrain (--force, monthly review only)
node test-paper.mjs                   # engine tests (causality, idempotency, accounting, busy, no-backfill)
```

Scheduler (hourly): run `node engine/paper-forward.mjs run` from the
`trading-bot/` directory once per hour (a few minutes after the hour,
so the just-closed 1h candle is available). Gold futures are closed
on weekends; weekend runs simply find no new candles.

## How to read the stats

`status` reports per portfolio: equity, return %, closed trades, win
rate, target-hit rate, profit factor, expectancy (R), max drawdown,
open/pending trades, and the equity curve. Early numbers mean little:
at ~2 filled MSS+disp setups/month on 1h gold, the first month may
produce only a handful of trades. Judge nothing before 30 trades.

Log rows: one row per signal at decision time (`decision=taken` rows
are written when the entry candle fills, with `signal_time_utc` = the
touch candle), skipped signals carry `skip_reason`
(`meta<tau`, `busy`, `invalid-entry`, `no-touch-expiry`,
`features-dropped`), and each closed trade gets a second row with the
same `trade_id` and the exit fields filled (`notes` starts with
`EXIT`). The log is append-only; past rows are never edited.

## Weekly review checklist (Gate 2)

From [LIVE-READINESS.md](LIVE-READINESS.md) — 30 minutes, same day
each week:

- [ ] All signals from the week logged? Any gaps — why? (Check the
      hourly runs actually happened.)
- [ ] Win rate / PF / expectancy so far vs backtest CI — inside?
      (CHAMPION-1R reference: 68.8% [51–82], PF 1.75.)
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
