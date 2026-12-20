# Paper-to-Live Readiness Plan — Gold Trading Bot

> **Education and risk-management planning only. This is not financial
> advice, not a recommendation to trade, and not a promise of profit.**
> Nothing in this lab places real orders, connects to a broker/exchange
> account, or uses API keys. Past backtest performance does not predict
> future results. Real trading can lose some or all of the money put at
> risk; only ever risk money whose loss would not affect your life.
> Decisions about brokers, instruments, taxes and legality are yours —
> get professional advice (a SEBI-registered adviser / CA / lawyer)
> before committing real funds.

**Context.** On 2026-12-20 Siddarth said he will go with real funds once
the paper benchmark is hit. This document defines what "ready" actually
means, as five gates that must be passed **in order**. Passing the
backtest benchmark (Gate 1) is necessary but nowhere near sufficient.
No gate may be skipped because an earlier one "looked good."

**Current status (2026-12-20): Gate 1 in progress** — frontier is
68.8% win @1R (32 trades, PF 1.75; BENCHMARK-V4.md), v5/v6 runs are
working on the 80% @1:2 target. Gates 2–5 not started. **No real-money
trading is justified yet.**

---

## GATE 1 — Backtest benchmark

**Pass condition (all must hold, pre-registered before the final run):**

- Win rate **≥ 80% at 1:2 risk:reward** (2R target, 1R stop) on
  untouched test folds — data the model/parameters never saw during
  any tuning.
- **≥ 30 test trades** and **profit factor > 1** after realistic costs
  (spread, slippage, commissions).
- Protocol frozen in writing *before* the final evaluation: strategy
  rules, features, thresholds, folds, costs. Any change after seeing
  test results restarts the clock with a fresh holdout.

**Where we are:** 68.8% @1R is the current frontier; the @2R frontier
is being measured in v6. Note that 80% @2R implies PF ≈ 8 — far harder
than 80% @1R (PF ≈ 4). Also, v5 found a hard ceiling in the current
scored pool: only 23 of 37 test candidates are winners, so even
*perfect* ranking caps at 76.7% over 30 trades. Reaching 80% therefore
needs a **larger scored candidate pool** (more scored gold history
and/or 15m gold candidates scored jointly) under a pre-registered
protocol — not just a better model on the same 37 candidates.

**Why a passed backtest alone is not enough:**

1. **Overfitting / multiple comparisons.** This lab has run many
   iterations (v1–v6, ICT variants, FVG ablations). Every "add/remove
   and re-check" cycle spends some of the test data's innocence. A
   config that wins after dozens of tries may be partly luck. Mitigants
   already in use: purged walk-forward folds, validation-only tuning,
   frozen parameters — but the final claim still needs a truly
   untouched holdout and, ideally, forward confirmation (Gate 2).
2. **Small samples.** 32 trades at 68.8% carries a 95% CI of roughly
   51–82%. Even a future "80% over 30 trades" is statistically
   compatible with a true win rate in the low 60s. Trade count is a
   first-class requirement, not a formality.
3. **Regime change.** Gold in 2025–26 (the backtest window) trended
   strongly. A strategy tuned on a trending regime can fail in a
   ranging or crisis regime. Backtests cannot prove robustness to
   regimes they never saw.
4. **Costs are modelled, not real.** Our backtests use assumed
   spread/slippage (e.g. 0.04%/side on GC). Real XAUUSD spreads widen
   at news, at session opens, and on weekends; stops can slip or gap
   through. A strategy with thin expectancy can be profitable in the
   model and unprofitable at real fills.
5. **Instrument mismatch.** Backtests run on GC=F (COMEX gold futures)
   as a proxy. Spot XAUUSD CFDs, MCX gold futures and GC differ in
   hours, spreads, contract size and rollover. Numbers do not transfer
   automatically between instruments.

**Robustness checks required before Gate 1 is declared passed:**

- Per-fold stability (no single fold carrying the result).
- Cost stress test: still PF > 1 with **2× assumed spreads/slippage**.
- Parameter sensitivity: small perturbations of key parameters do not
  collapse the result (a knife-edge optimum is a red flag).
- Final evaluation on a holdout segment never used in any iteration.

---

## GATE 2 — Forward paper trading (live data, no real money)

Backtests replay the past; forward paper trading tests whether the
*frozen* champion config survives contact with the live market and
with real-time decision-making.

**Pass conditions (pre-stated; all must hold):**

- **Duration ≥ 4–6 weeks AND ≥ 30 fresh paper trades** — both, not
  either/or. *Honest constraint:* MSS+displacement FVG setups on 1h
  gold produced ~48 filled events in ~2 years (≈2/month), so 30 fresh
  trades at 1h could take many months. If that is too slow, the honest
  options are (a) accept the longer wait, or (b) expand the scored
  setup family (e.g. 15m) — which sends the strategy back through
  Gate 1 for that family. Shortening Gate 2 by lowering the trade
  count is not an option.
- **Win rate within the backtest's confidence interval**, **PF > 1.2**
  after simulated realistic costs, **max drawdown within the backtest
  range** (e.g. ≤ 1.5× backtest max DD).
- **Process compliance ≥ 90%**: every candidate signal logged,
  decisions timestamped *before* outcomes are known, no retro-edits.

**How it differs from the Trainer:** the Trading Bot Trainer already
has a paper portfolio and Train mode, but those replay historical
candles — outcomes are knowable and decisions can be second-guessed.
Forward paper trading uses a **live feed**: each signal is recorded in
real time with the spread visible at that moment, entries/exits are
simulated with conservative fills (fill price = signal price adjusted
by half the live spread + a slippage allowance), and skipped signals
are logged with reasons. No peeking, no re-running the day.

**Logging:** use `paper-forward-log-template.csv` (same folder). One
row per candidate signal — taken *or* skipped. Columns:

`trade_id, mode, signal_time_utc, signal_time_ist, instrument,
timeframe, setup_type, direction, meta_prob, tau_threshold, decision,
skip_reason, entry_planned, entry_simulated_or_actual, stop_loss,
take_profit, target_R, spread_at_signal_usd, slippage_est_usd,
position_size_lots, risk_pct, risk_usd, exit_time_utc, exit_price,
exit_reason, result_R, result_usd, news_blackout_check,
rules_followed, notes`

Rules for the log: append-only (never edit a past row; corrections go
in a new row referencing the old `trade_id`), filled in at decision
time — not from memory at night.

**Weekly review checklist (30 minutes, same day each week):**

- [ ] All signals from the week logged? Any gaps — why?
- [ ] Win rate / PF / expectancy so far vs backtest CI — inside?
- [ ] Drawdown so far vs backtest max DD — inside?
- [ ] Average spread and slippage vs backtest assumptions — realistic?
- [ ] Rule violations (chased entries, moved stops, skipped logging)?
- [ ] Any market-regime change (range vs trend, volatility shift)?
- [ ] Decision: continue / pause-and-review / fail Gate 2 (back to
      Gate 1). Write it down with the date.

**Failing Gate 2** (PF ≤ 1.2, win rate below CI, DD beyond range, or
poor process compliance) means: no live trading; return to Gate 1 with
the forward data as new evidence. That is the gate working as intended.

---

## GATE 3 — Risk rules (concrete defaults; adjust deliberately, in writing)

These are starting defaults for a beginner-sized account. Changing
them is allowed; changing them *mid-drawdown* is not.

| Rule | Default |
| --- | --- |
| Risk per trade | **0.5%** of account equity to start; never above **1%** |
| Max concurrent positions | **2** (same-direction gold positions count as one risk unit — do not stack correlated risk) |
| Max trades per day | **3** |
| Daily loss limit | **−2%** → stop trading for the day |
| Weekly loss limit | **−5%** → stop for the week, review journal |
| Drawdown hard stop | **−10%** from peak → pause all trading, full review before resuming; **−15%** → strategy back to Gate 1/2 revalidation |
| Position management | **No martingale, no averaging down, no widening stops.** Stop and target set at entry; stop may only move toward breakeven/profit if that rule was part of the tested strategy |
| News blackout | No new entries within **±30 min** of CPI / NFP / FOMC (and other top-tier USD releases) unless the strategy was explicitly backtested *with* news trading |
| Weekend/gap risk | Prefer flat over weekends unless the tested strategy holds through; planned risk is not guaranteed maximum loss — gaps can exceed stops |

**Position-size formula (XAUUSD):**

```
Risk $          = Account equity × Risk %
Stop distance $ = |Entry price − Stop price|        (USD per ounce)
Ounces          = Risk $ ÷ Stop distance $
Lots            = Ounces ÷ Ounces-per-lot            (verify with broker)
```

Standard XAUUSD CFD contract = **100 oz per 1.0 lot** (so 0.01 lot =
1 oz) — *verify your broker's contract spec; mini/micro contracts
differ, and MCX gold contracts are gram-denominated.*

Worked examples at 1% risk with a typical $5/oz stop distance
(≈ 0.5×ATR-type stops vary; use your actual stop):

| Account | Risk $ (1%) | Ounces allowed | Lots (100 oz/lot) | Reality check |
| --- | --- | --- | --- | --- |
| $100 | $1 | 0.2 oz | 0.002 | Below the 0.01 minimum lot on most platforms → a $5 stop at min lot risks $5 = 5%. **A $100 account is too small for this strategy at 1% risk.** |
| $500 | $5 | 1 oz | 0.01 | Exactly minimum lot at a $5 stop; wider stops force over-risking or skipping the trade. |
| $1,000 | $10 | 2 oz | 0.02 | Workable; still skip trades whose stop makes min-lot risk exceed your % cap. |

Rule that follows: **if the minimum lot size makes the trade risk
more than your % cap, skip the trade.** Never solve it by tightening
the stop below what the strategy specifies.

Also remember: leverage does not change risk if position size is set
by the formula above — but it does change margin calls and how fast a
gap can hurt. Keep effective leverage low, and never risk money
needed for living expenses.

---

## GATE 4 — Execution readiness (platform choice is Siddarth's)

This lab will not pick a broker or open accounts. What to verify
before funding anything:

**Platform checks (any broker/exchange):**

- [ ] Regulated by a recognised authority; licence verifiable on the
      regulator's own website (not just the broker's claim).
- [ ] XAUUSD (or chosen gold instrument) **spreads measured during
      your actual trading hours** (London/NY overlap vs Asia), plus
      commissions and overnight swap/financing charges.
- [ ] Minimum lot size, contract size (oz per lot), tick value,
      margin requirements, stop-out level, negative-balance protection.
- [ ] Order types you need: limit entry at the FVG, stop-loss,
      take-profit — and how stops behave in fast markets (slippage,
      partial fills).
- [ ] Withdrawal process tested with a small amount *before* trading
      seriously (see Gate 5 / red flags).
- [ ] Platform stability during news releases (test on demo).

**India-specific considerations (general information only — get
professional advice):** Indian residents face significant restrictions
on leveraged forex/CFD trading. Under FEMA and RBI/SEBI guidance,
trading currency pairs not involving INR on offshore platforms is
prohibited, RBI has repeatedly warned against unauthorised forex
platforms, and offshore XAUUSD CFD trading sits in a legally risky
grey area for Indian residents (LRS limits and purpose restrictions
also apply to outward remittances). Treat offshore CFD routes as
**high legal risk until a qualified professional confirms otherwise
in writing**.

**Domestic alternatives to research instead:**

- **MCX gold futures/options** (GOLD 1 kg, GOLDM 100 g, GOLDGUINEA 8 g,
  GOLDPETAL 1 g) through a SEBI-registered Indian broker — exchange-
  traded, INR-denominated, legally clear for residents. Note the
  strategy was backtested on COMEX GC=F; MCX specs, hours and
  liquidity differ, so the strategy must be **revalidated on MCX data**
  (Gate 1) before any live use there.
- Gold ETFs / sovereign gold bonds suit *investment*, not an intraday
  1:2 strategy — listed only so the categories are not confused.

**Demo before live (on the chosen platform):**

- [ ] ≥ 2 weeks on demo with the exact Gate 2/3 rules.
- [ ] Place every order type the strategy needs; confirm stop/TP
      behaviour and partial-fill handling.
- [ ] Log demo spreads at signal times; compare with backtest cost
      assumptions. If real spreads are materially wider, update the
      backtest costs and re-check Gate 1.
- [ ] Practise the kill-switch: flatten all positions and disable
      trading quickly, on purpose, once.

---

## GATE 5 — Go-live protocol

**Start smallest.** First live phase: minimum lot size or 0.5% risk,
whichever is *smaller*; if min-lot risk exceeds the cap, skip the
trade (Gate 3 rule). The first live phase is still an experiment —
its job is to verify execution, not to make money.

**First 20 live trades:** review each within 24 hours, one by one:

- Was the setup valid per the frozen rules? (screenshot/chart saved?)
- Entry/stop/target placed as planned? Actual fill vs planned —
  slippage in $ and R?
- Exit per rules? Any manual interference — why?
- Emotional state and rule compliance noted in the journal?

**Scale-up ladder (only if live stats track paper stats):**

- After **30 live trades** with PF > 1.2, win rate within the paper
  CI, and drawdown within limits → risk may rise by **+0.25%** steps
  (0.5% → 0.75% → 1.0% max), one step per further 30 qualifying
  trades. Any failed checkpoint → step back down.
- Never scale up to "win back" losses. Size follows evidence, not
  feelings.

**Kill-switch criteria (any one triggers an immediate pause):**

- Drawdown hits **−10%** from peak (Gate 3 hard stop).
- Live PF < 0.8 after 30 live trades, or win rate below the paper CI.
- 5 rule violations in any rolling 20 trades (moved stops, oversized,
  traded through blackout, unlogged trades).
- Broker/platform problems: repeated slippage anomalies, withdrawal
  delays, spread regime change.
- Personal red flags: trading to recover losses, hiding trades,
  inability to stop at daily limits. Pause first, analyse second.

**Journaling:** keep using `paper-forward-log-template.csv` with
`mode=live`, adding actual fill prices and slippage. The journal is
the evidence for every scale-up or kill-switch decision — no journal,
no scaling.

**Weekly stats vs benchmark (template):**

| Week | Trades | Win % | PF | Expectancy (R) | Max DD % | Avg spread $ | Rule violations | vs benchmark |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| (example) W1 | 3 | 66.7 | 1.40 | +0.30 | 1.2 | 0.35 | 0 | within CI |

Benchmark column = backtest/forward-paper reference values from
Gates 1–2. Two consecutive weeks outside the reference range →
pause and review before trading further.

---

## Red flags & scam warnings

- **Never share broker passwords, API keys, OTPs or seed phrases with
  anyone — including Muse.** No legitimate helper needs them. Anyone
  asking is a scammer or creating a security disaster.
- **No "signal sellers", tip groups or account managers.** Guaranteed
  or "80–90% accurate" paid signals are a classic fraud pattern;
  genuine strategies publish audited track records, not screenshots.
- **Guaranteed-return promises = fraud.** Anyone promising fixed
  monthly returns from trading is lying, full stop.
- **Test withdrawals early** with a small amount before depositing
  more; delayed/refused withdrawals are the oldest broker scam.
- **Check the regulator's register yourself**; cloned broker websites
  and fake "SEBI-registered" claims are common.
- **Beware social-media "gold trading mentors"** selling courses off
  rented Lamborghinis and demo-account screenshots.
- **Taxes:** trading income is taxable in India and record-keeping is
  mandatory; keep the journal and statements, and take CA advice on
  classification (speculative/business income, F&O audit thresholds,
  foreign-asset disclosure if any offshore account is ever used).
  General information only — your CA decides.

---

## Summary — the five gates

| Gate | Requirement | Status (2026-12-20) |
| --- | --- | --- |
| 1. Backtest benchmark | ≥80% win @1:2, ≥30 untouched-test trades, PF > 1, frozen pre-registered protocol, robustness + cost-stress checks | **In progress** — frontier 68.8% @1R (32 trades, PF 1.75); v5/v6 running; current scored pool caps at 76.7%, so pool expansion required |
| 2. Forward paper trading | ≥4–6 weeks **and** ≥30 fresh live-data paper trades; win rate within backtest CI, PF > 1.2, DD in range, ≥90% process compliance | Not started |
| 3. Risk rules | 0.5–1% risk/trade, max 2 positions, −2% daily / −5% weekly stops, −10% hard pause, no martingale/averaging, news blackout, formula-based sizing | Defaults written here; not yet adopted/tested |
| 4. Execution readiness | Broker/platform verified (regulation, spreads, contract specs); India legality checked with a professional; ≥2 weeks demo incl. order-type and kill-switch tests | Not started |
| 5. Go-live protocol | Smallest size first, first 20 trades individually reviewed, evidence-based scale-up, kill-switch criteria, journal + weekly benchmark table | Not started |

**What happens next:** finish Gate 1 (v5/v6 → expanded-pool,
pre-registered 80% @1:2 evaluation). Only then start Gate 2's forward
paper clock. Real funds enter the picture only after Gates 1–4 are
passed and Gate 5's smallest-size phase begins — in that order, with
no exceptions for enthusiasm.
