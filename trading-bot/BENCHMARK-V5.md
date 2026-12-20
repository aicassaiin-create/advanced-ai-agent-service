# Trading Pipeline v5 — More Training Data for the Gold MSS/Displacement FVG Meta-Labeler, 2R Headline Geometry (honest walk-forward)

> Paper trading only. Education/research tooling, **not financial advice**.
> Past backtest performance does not predict future results. No real orders
> were placed; no exchange/broker account is connected; no API keys are used.
> No profit is promised or implied by any number below.

Generated: 2026-12-20T04:46:33.472Z

## Benchmark definition

- **Question:** v4.1's frontier (gold MSS+disp FVG + pooled meta @tau, 1R: 68.8% win, 32 trades, PF 1.75, +0.255R; pooled test AUC 0.519 on 37 candidates) is limited by weak meta ranking skill. v5 changes **only the training data**: longer gold history, 15m MSS+disp events (training-only), PAXG/XAUT MSS+disp events (training-only). Strategy geometry, scored GC set, folds, purge, tau rule and calibration are identical to v4.1.
- **Headline milestone geometry: 2R (1:2 risk:reward), user-specified after v4.** The 80%/90% milestones are judged at 2R: win rate >= target AND >= 30 test trades AND PF > 1, selection-clean @tau configs with the meta-labeler trained on 2R labels. 1R/1.5R rows are sensitivity (v4.1 comparability). Coverage rows are descriptive only and excluded from every hit pool.
- **Predeclared primary variant: (v) ALL combined** (pooled + long + 15m + PAXG), 2R-trained pooled meta @tau (tau objective: maximise inner-OOF expectancy, as v4; milestone judged on win rate). All variants are reported; the primary carries the headline verdicts, multi-seed stability, and the paired comparison vs v4.1.
- **Two milestone arenas.** (A) **GC-only arena** (v4.1 comparability): the 37 GC=F 1h MSS+disp test candidates. At 2R only 15 are winners, so the oracle-max win rate at 30 trades is 15/30 = **50.0% — the 80%@2R milestone is infeasible by construction in this arena** (at 1R: 23 winners, oracle 76.7%, also infeasible). GC-only verdicts are reported for comparability and labelled infeasible. (B) **Extended arena** (where 80% can honestly be won or lost): GC + PAXG/XAUT test-window MSS+disp candidates (218 candidates, 61 winners at 2R; oracle-max at 30 trades 100.0%). Token-gold candidates are test-scored ONLY in this arena (transfer scoring by each variant's fold model; purge guarantees they never trained their own fold). GC and PAXG track the same underlying and are correlated — pooled arena CIs use fold-block cluster bootstrap and pooled n is never claimed as independent. Long-gold (XAUUSD) test-window candidates form a third (spot-transfer) arena row in the transfer section.
- **Geometry (frozen, FVG study):** MSS+displacement FVG (dispK 1.5, size >= 0.1 ATR), edge entry (1h: within 20 bars; 15m: within 80 bars = 20h), stop beyond far zone edge + 0.1·ATR, min-risk 0.3·ATR, targets at 1R / 1.5R / **2R** from the same entry/stop (target = entry ± k·stop-distance), time stop 24h (15m: 96 bars), SL-first. Costs: GC/XAU 0.04%/side; PAXG/XAUT 0.1% fee + 0.05% slippage/side (Coinbase-style, as the FVG study's PAXG rows). Labels use each instrument's own costs (variant (vi) sensitivity: token training labels at GC costs). Barrier nesting is exact (2R TP ⇒ 1.5R TP ⇒ 1R TP; exitIdx non-decreasing in R); net-label monotonicity holds exactly on GC-cost families and can break on token venues only when round-trip cost >= the smaller target (asserted in tests).
- **Features:** FEATURE_NAMES_V5 = v4's 109 + 7 appended one-hots (asset_PAXG, asset_XAUT, asset_XAU, tf_15m, src_goldFVG15m, src_paxgFVG, src_xauFVG). `trainingOnly` is metadata, not a feature. 15m events: base features on 15m candles, HTF block from last completed 1h candle, daily block and 4h-bias flag computed on the companion 1h series; 15m labelEnd = formation + (80+1+96) bars in ms.
- **Protocol (identical to v4):** global expanding time folds (5 test blocks 2025-07-01 → 2026-12-20), train admissible only if labelEndTime <= testStart (asserted in code for every family/variant/fold), gold ICT-A/C parameters re-tuned per fold on train inner folds only, meta = GBDT+logistic with Platt on inner OOF, tau tuned on the inner-OOF goldFVG subset (min 8 trades; 2R outcomes for the headline). One position at a time (time-based busy rule across instruments in the pooled arena), 1% risk/trade. Training pools are identical across geometries; only FVG-family labels change (crypto keeps 1.5R-geometry labels per v4 convention; gold A/C labels are already 2R geometry).
- **Candidate-level AUC is the primary ranking comparison** (2R relabelling changes exitIdx, hence the busy-rule taken set; portfolio metrics are secondary). Scored GC candidate IDs are asserted identical to v4.1's 37.

## Data secured

| Series | Role | Status | File | Candles | Range |
| --- | --- | --- | --- | --- | --- |
| GC-1h.json | scored gold (v4.1) | secured | GC-1h.json | 10965 | 2025-01-19 → 2026-12-18 |
| BTC-USD-1h-3y.json | crypto training (v4) | secured | BTC-USD-1h-3y.json | — | — |
| ETH-USD-1h-3y.json | crypto training (v4) | secured | ETH-USD-1h-3y.json | — | — |
| XAUUSD-1h-long.json | long gold (training only) | secured | XAUUSD-1h-long.json | 47131 | 2019-01-01 → 2026-12-18 |
| PAXG 1h | tokenized gold (training only) | secured | PAXGUSDT-1h.json | 55292 | 2020-08-28 → 2026-12-20 |
| XAUT 1h | tokenized gold (training only) | secured | XAUT-USDT-1h.json | 38756 | 2022-07-19 → 2026-12-20 |
| GC 15m | 15m FVG (training only) | secured | GC-15m.json | 3699 | 2026-10-22 → 2026-12-18 |
| PAXG 15m | 15m FVG (training only) | secured | PAXGUSDT-15m.json | 221154 | 2020-08-28 → 2026-12-20 |
| XAU 15m | 15m FVG (training only) | secured | XAUUSD-15m-long.json | 188432 | 2019-01-01 → 2026-12-18 |
| XAUT 15m | 15m FVG (training only) | **missing** | — | — | — |

Training additions built: long-gold: 260 additions from XAUUSD-1h-long.json (260 built); 15m: PAXGUSDT-15m.json 1027 events, XAUUSD-15m-long.json 1087 events, GC-15m.json 7 events; PAXG/XAUT 1h: 463 events (194 PAXG + 269 XAUT).

Repo note: data files larger than ~4 MB (XAUUSD-1h-long.json 5.8 MB, PAXGUSDT-1h.json 5.2 MB, PAXG-USD-15m.json 5.6 MB, PAXGUSDT-15m.json 21 MB, XAUUSD-15m-long.json 24 MB) exceed the GitHub push tool's request limit (HTTP 413) and are not stored in the repo; XAUT-USDT-1h.json (3.7 MB) is. Reproduce all of them with `node data/fetch-v5.mjs` (public sources, no keys; Dukascopy via plain HTTP — HTTPS returns empty replies from this VM). File hashes are recorded in model/benchmark-v5-results.json.
Long-gold instrument is a non-GC gold series (XAUUSD): all its FVG events are training-only additions; its test-window events are scored only in the spot-transfer arena row, never in the GC arena.

Train-eligible counts per family per fold (primary variant (v) ALL; purge labelEndTime <= testStart asserted):

| Fold | Test start | Train total | crypto | goldA | goldC | goldFVG | long | m15 | paxg |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 0 | 2025-07-01 | 3841 | 1837 | 13 | 27 | 11 | 215 | 1457 | 281 |
| 1 | 2025-10-16 | 4412 | 2214 | 14 | 20 | 17 | 224 | 1602 | 321 |
| 2 | 2026-01-31 | 4951 | 2562 | 22 | 25 | 24 | 231 | 1737 | 350 |
| 3 | 2026-05-19 | 5474 | 2945 | 27 | 10 | 30 | 239 | 1846 | 377 |
| 4 | 2026-09-03 | 6040 | 3300 | 35 | 16 | 42 | 255 | 1966 | 426 |

GC-15m-sourced events are train-eligible in folds 0–3 only if longer 15m history exists; the secured GC-15m file (2026-10-22 → 2026-12-18) lies inside the final test window, so its admissible count is 0 in every fold under the purge (built events are reported, never trained).

## v4.1 reproduction gate (1R, sensitivity geometry)

V4-sliced vectors (first 109 features; appended one-hots are constant-zero on the v4 pool, so slicing removes only GBDT feature-sampling noise) through the v5 pipeline. An independent audit reproduced v4.1 bit-for-bit (68.8%/32/PF 1.7509/+0.2552R, AUC 0.5186).

| Metric | Published v4.1 | v5 reproduction | Tolerance | Verdict |
| --- | --- | --- | --- | --- |
| Win rate @tau | 68.8% | 68.8% | ±0.2pt | PASS |
| Trades | 32 | 32 | exact | PASS |
| PF | 1.75 | 1.75 | ±0.02 | PASS |
| Expectancy | +0.255R | 0.255R | — | — |
| Test AUC (GC FVG) | 0.519 | 0.519 | ±0.01 | PASS |
| 2R-trained reference (audit: AUC@2R 0.467, @tau 41.4%/29/PF 1.22/+0.139R) | — | AUC 0.467, 41.4%/29/PF 1.22/0.139R | near-exact (identical pools) | PASS |

**Reproduction: PASS.** Variant (i) trains on full V5-length vectors (the controlled baseline for variant deltas); its numbers may differ from the gate by feature-sampling noise only. All non-primary variants are single-seed (42); the primary is multi-seed (below).

## Headline: primary variant (v) ALL at 2R

**GC-only arena (infeasible by construction — oracle 50.0%):** AUC@2R 0.430 (seed 42); multi-seed AUC 0.418 ± 0.008 over seeds {42, 7, 123, 2024, 555}. @tau (seed 42): 33.3% [19–52] over 27 trades, PF 0.77, -0.166R, DD 7.36%. Multi-seed @tau: win 33.6% ± 1.4pt, trades 26.8 ± 1.1, PF 0.78 ± 0.05, exp -0.156 ± 0.042R. Per-seed: seed 42: AUC 0.430, 33.3%/27/PF 0.77/-0.166R; seed 7: AUC 0.418, 32.1%/28/PF 0.73/-0.199R; seed 123: AUC 0.415, 33.3%/27/PF 0.77/-0.166R; seed 2024: AUC 0.409, 33.3%/27/PF 0.77/-0.166R; seed 555: AUC 0.415, 36.0%/25/PF 0.88/-0.085R.

**Extended arena (GC+PAXG/XAUT, 218 candidates, 61 winners at 2R):** pooled AUC@2R 0.586 (GC 0.430, token 0.596). Pooled @tau: 29.7% [21–41] over 74 trades, PF 0.39, -0.623R, DD 37.46%. Fold-block cluster bootstrap (B=1000, 5 fold blocks): AUC 95% CI [0.524, 0.750], @tau-selected candidate win rate CI [12%, 37%], selected PF CI [0.15, 0.64], portfolio win rate CI [14%, 40%]. Per-instrument @tau: GC 33.3%/27/PF 0.77; token 29.2%/65/PF 0.35/-0.716R (unfiltered token: 26.7%/120/PF 0.23/-1.084R).

## Milestone verdicts

**Extended arena, 2R (headline venue):**
- **80%@2R: NOT hit.** No arena @tau config reached >= 30 trades with PF > 1. Highest arena win rate among >= 30-trade configs (any PF): **(iii) +15m arena @tau (2R)** 34.6% [25–46]/78tr PF0.49 -0.488R. Arena oracle-max at 30 trades is 100.0% (61 winners in pool), so the milestone was arithmetically feasible here and failed on ranking/precision and PF, not arithmetic.
- **90%@2R: NOT hit.** 
- Arena frontier @2R: max precision at PF >= 1 (>= 30 trades): none; max PF at win >= 80%: no config reached 80% with >= 30 trades; max expectancy: **(iii) +15m arena @tau (2R)** -0.488R.

**GC-only arena (infeasible by construction — oracle 50.0% at 2R, 76.7% at 1R; reported for v4.1 comparability):**
- **80%@2R: NOT hit (infeasible: pool holds 15 winners, 24 needed).** No config reached >= 30 trades with PF > 1; highest GC win rate among >= 30-trade configs: none; best PF>1 config (any count): **(i) v4.1 pooled (V5 vectors) @tau (2R)** 41.4%/29tr PF1.22 0.139R.
- **90%@2R: NOT hit (infeasible).** Sensitivity 1R: 80% NOT hit (infeasible: 23 winners, 24 needed) (closest (i) v4.1 pooled (V5 vectors) @tau (1R) 62.2%/37tr PF1.30); 1.5R outcomes: 80% NOT hit.
- GC frontier @2R: max precision at PF >= 1: none; oracle ceiling (30 trades): 50.0% win, PF 1.66, 0.348R.

## Paired comparison vs v4.1 (identical GC candidates; candidate-level AUC primary)

- 1R labels: primary (ALL, 1R-trained) AUC 0.472 vs v4.1 (repro) 0.519; paired Δ = -0.047, 95% CI [-0.263, 0.189], P(Δ>0) = 0.32 (paired bootstrap, B=2000, n=37).
- 2R labels: primary (ALL, 2R-trained) AUC 0.430 vs v4.1-pools 2R-trained (repro) 0.467; paired Δ = -0.036, 95% CI [-0.230, 0.143], P(Δ>0) = 0.34.
- **Power honesty:** at n=37 the Hanley–McNeil SE of an AUC near 0.60 is ≈0.097; power to detect AUC 0.60 vs 0.52 (Δ=0.08) is only ≈15% (paired scores, ρ≈0.6 assumed; audit estimate 15–20%), and ≈425 candidates would be needed for 80% power (audit ≈470). The 2R Δ CI includes 0: at this n the AUC comparison is **uninformative**, not evidence of no improvement. Likewise the 1R Δ is uninformative at this n.

## Extended arena detail (2R; token candidates scored by transfer, own-cost outcomes)

Arena pool: 218 candidates (37 GC + 181 token), 61 winners at 2R (GC 15 + token 46), base precision 28.0%. Pooled portfolio uses a time-based one-position rule across instruments (GC/PAXG trades on the same move overlap; pooled trades < sum of per-instrument trades).

| Variant | AUC GC | AUC token | AUC pooled | Token @tau win/tr/PF/exp | Pooled @tau win (95% CI) | Trades | PF | Exp (R) | Max DD |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| (i) v4.1 pooled (V5 vectors) | 0.452 | 0.570 | 0.535 | 27.6% / 87 / 0.26 / -0.984R | 27.8% [20–38] | 97 | 0.31 | -0.862 | 58.17% |
| (ii) +longGold | 0.361 | 0.547 | 0.505 | 25.8% / 89 / 0.24 / -0.988R | 26.5% [19–36] | 98 | 0.28 | -0.895 | 59.01% |
| (iii) +15m | 0.455 | 0.563 | 0.559 | 32.9% / 70 / 0.41 / -0.625R | 34.6% [25–46] | 78 | 0.49 | -0.488 | 32.31% |
| (iv) +PAXG | 0.427 | 0.454 | 0.458 | 26.3% / 38 / 0.28 / -0.939R | 27.7% [17–42] | 47 | 0.38 | -0.731 | 30.56% |
| (v) ALL (long + 15m + PAXG) — PRIMARY (predeclared) | 0.430 | 0.596 | 0.586 | 29.2% / 65 / 0.35 / -0.716R | 29.7% [21–41] | 74 | 0.39 | -0.623 | 37.46% |
| (vi) ALL, PAXG labels at GC costs (sensitivity) | 0.455 | 0.578 | 0.566 | 29.2% / 65 / 0.35 / -0.713R | 31.0% [21–43] | 71 | 0.42 | -0.577 | 34.16% |
| goldOnly + ALL gold data (secondary) | 0.330 | 0.516 | 0.490 | 23.9% / 46 / 0.25 / -0.916R | 20.4% [12–33] | 54 | 0.24 | -0.905 | 39.06% |
| goldOnly v4.1 (reference) | 0.503 | 0.540 | 0.532 | 27.3% / 66 / 0.26 / -0.991R | 26.4% [18–38] | 72 | 0.26 | -0.952 | 50.24% |

Primary-variant arena precision–coverage (2R, descriptive): pooled top-5/10/20/40% money precision top 5%: 18.2% (11 cands); top 10%: 27.3% (22 cands); top 20%: 38.6% (44 cands); top 40%: 34.1% (88 cands). Sensitivity (primary, 1R arena): pooled AUC 0.712, pooled @tau 48.5%/66/PF 0.45/-0.382R.

## GC-only variant results at 2R (2R-trained meta @tau; scored GC candidates)

Train events = fold-4 admissible train pool. Unfiltered 2R reference: 40.5% [26–56] over 37 trades, PF 1.09, 0.057R, avg win/loss 1.75 / -1.09R, DD 6.84%.

| Variant | Train events (fold 4) | AUC (2R) | Win rate (95% CI) | Trades | PF | Exp (R) | AvgWin/AvgLoss (R) | Max DD |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| (i) v4.1 pooled (V5 vectors) | 3393 | 0.452 | 41.4% [26–59] | 29 | 1.22 | 0.139 | 1.87 / -1.08 | 6.84% |
| (ii) +longGold | 3648 | 0.361 | 33.3% [19–52] | 27 | 0.77 | -0.165 | 1.67 / -1.08 | 7.14% |
| (iii) +15m | 5359 | 0.455 | 39.3% [24–58] | 28 | 1.01 | 0.008 | 1.70 / -1.09 | 6.84% |
| (iv) +PAXG | 3819 | 0.427 | 35.0% [18–57] | 20 | 0.95 | -0.034 | 1.90 / -1.08 | 6.54% |
| (v) ALL (long + 15m + PAXG) — PRIMARY (predeclared) | 6040 | 0.430 | 33.3% [19–52] | 27 | 0.77 | -0.166 | 1.67 / -1.08 | 7.36% |
| (vi) ALL, PAXG labels at GC costs (sensitivity) | 6026 | 0.455 | 33.3% [17–55] | 21 | 0.75 | -0.176 | 1.62 / -1.08 | 5.55% |
| goldOnly + ALL gold data (secondary) | 1822 | 0.330 | 28.6% [14–50] | 21 | 0.70 | -0.231 | 1.87 / -1.07 | 7.42% |
| goldOnly v4.1 (reference) | 93 | 0.503 | 31.6% [15–54] | 19 | 0.70 | -0.214 | 1.60 / -1.05 | 5.77% |

### @tau detail (2R, GC-only)

| Config | Win rate (95% CI) | Trades | Sel. % cands | PF | Exp (R) | AvgWin/AvgLoss (R) | Return (1% risk) | Max DD |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| (i) v4.1 pooled (V5 vectors) @tau (2R) | 41.4% [26–59] | 29 | 78.4% | 1.22 | 0.139 | 1.87 / -1.08 | 3.79% | 6.84% |
| (ii) +longGold @tau (2R) | 33.3% [19–52] | 27 | 73.0% | 0.77 | -0.165 | 1.67 / -1.08 | -4.59% | 7.14% |
| (iii) +15m @tau (2R) | 39.3% [24–58] | 28 | 75.7% | 1.01 | 0.008 | 1.70 / -1.09 | -0.04% | 6.84% |
| (iv) +PAXG @tau (2R) | 35.0% [18–57] | 20 | 54.1% | 0.95 | -0.034 | 1.90 / -1.08 | -0.87% | 6.54% |
| (v) ALL (long + 15m + PAXG) — PRIMARY (predeclared) @tau (2R) | 33.3% [19–52] | 27 | 73.0% | 0.77 | -0.166 | 1.67 / -1.08 | -4.61% | 7.36% |
| (vi) ALL, PAXG labels at GC costs (sensitivity) @tau (2R) | 33.3% [17–55] | 21 | 56.8% | 0.75 | -0.176 | 1.62 / -1.08 | -3.82% | 5.55% |
| goldOnly + ALL gold data (secondary) @tau (2R) | 28.6% [14–50] | 21 | 56.8% | 0.70 | -0.231 | 1.87 / -1.07 | -4.91% | 7.42% |
| goldOnly v4.1 (reference) @tau (2R) | 31.6% [15–54] | 19 | 51.4% | 0.70 | -0.214 | 1.60 / -1.05 | -4.13% | 5.77% |
| Unfiltered (2R) | 40.5% [26–56] | 37 | 100.0% | 1.09 | 0.057 | 1.75 / -1.09 | 1.76% | 6.84% |

### Precision–coverage at 2R (GC-only, descriptive, test-ranked)

Primary (v) ALL, 2R-trained:
| Coverage | Candidates | Label precision | Money precision | Trades | Win rate | PF | Exp (R) |
| --- | --- | --- | --- | --- | --- | --- | --- |
| top 5% | 2 | 0.0% | 0.0% | 2 | 0.0% | 0.00 | -0.858 |
| top 10% | 4 | 0.0% | 0.0% | 4 | 0.0% | 0.00 | -0.949 |
| top 20% | 8 | 25.0% | 25.0% | 8 | 25.0% | 0.62 | -0.288 |
| top 40% | 15 | 46.7% | 46.7% | 15 | 46.7% | 1.38 | 0.209 |

(i) v4.1 pooled (V5 vectors), 2R-trained:
| Coverage | Candidates | Label precision | Money precision | Trades | Win rate | PF | Exp (R) |
| --- | --- | --- | --- | --- | --- | --- | --- |
| top 5% | 2 | 50.0% | 50.0% | 2 | 50.0% | 1.65 | 0.342 |
| top 10% | 4 | 50.0% | 50.0% | 4 | 50.0% | 2.15 | 0.492 |
| top 20% | 8 | 25.0% | 25.0% | 8 | 25.0% | 0.59 | -0.315 |
| top 40% | 15 | 33.3% | 33.3% | 15 | 33.3% | 0.86 | -0.098 |

Best-AUC(2R) variant (goldOnly v4.1 (reference), AUC 0.503):
| Coverage | Candidates | Label precision | Money precision | Trades | Win rate | PF | Exp (R) |
| --- | --- | --- | --- | --- | --- | --- | --- |
| top 5% | 2 | 0.0% | 0.0% | 2 | 0.0% | 0.00 | -0.869 |
| top 10% | 4 | 50.0% | 50.0% | 4 | 50.0% | 2.23 | 0.533 |
| top 20% | 8 | 50.0% | 50.0% | 8 | 50.0% | 1.52 | 0.248 |
| top 40% | 15 | 40.0% | 40.0% | 15 | 40.0% | 1.04 | 0.026 |

## AUC comparison (GC candidates, n=37; 0.5 = no ranking skill)

| Variant | AUC (2R labels) | AUC (1R labels) | @tau 2R win/trades/PF/exp | @tau 1R win/trades/PF/exp |
| --- | --- | --- | --- | --- |
| (i) v4.1 pooled (V5 vectors) | 0.452 | 0.475 | 41.4% / 29 / 1.22 / 0.139R | 62.2% / 37 / 1.30 / 0.124R |
| (ii) +longGold | 0.361 | 0.491 | 33.3% / 27 / 0.77 / -0.165R | 61.5% / 26 / 1.29 / 0.120R |
| (iii) +15m | 0.455 | 0.425 | 39.3% / 28 / 1.01 / 0.008R | 60.6% / 33 / 1.22 / 0.097R |
| (iv) +PAXG | 0.427 | 0.422 | 35.0% / 20 / 0.95 / -0.034R | 65.4% / 26 / 1.55 / 0.206R |
| (v) ALL (long + 15m + PAXG) — PRIMARY (predeclared) | 0.430 | 0.472 | 33.3% / 27 / 0.77 / -0.166R | 64.3% / 28 / 1.46 / 0.177R |
| (vi) ALL, PAXG labels at GC costs (sensitivity) | 0.455 | 0.444 | 33.3% / 21 / 0.75 / -0.176R | 60.0% / 25 / 1.21 / 0.089R |
| goldOnly + ALL gold data (secondary) | 0.330 | 0.366 | 28.6% / 21 / 0.70 / -0.231R | 59.4% / 32 / 1.17 / 0.074R |
| goldOnly v4.1 (reference) | 0.503 | 0.447 | 31.6% / 19 / 0.70 / -0.214R | 59.1% / 22 / 1.21 / 0.093R |

Primary multi-seed AUC@2R: 0.418 ± 0.008 (seeds {42, 7, 123, 2024, 555}); other variants single-seed 42. v4.1 published 1R AUC: 0.519 (pooled), 0.432 (goldOnly). Audit 2R-trained reference on v4 pools: AUC@2R 0.467.

## What would have to be true at 2R (updated)

- Gross break-even precision at 2R is **33.3%**. At observed unfiltered 2R sizes (avg win 1.75R, avg loss -1.09R, net of costs incl. time exits), empirical break-even precision is **38.5%**; precision needed for PF = 1.5 is 48.5%, for PF = 2 is **55.6%**. GC base precision at 2R is 40.5% (15/37); extended-arena base precision is 28.0% (61/218).
- A true 80% win rate at 2R implies PF ≈ 8.0 gross; at observed GC sizes PF ≈ 6.4 and expectancy ≈ 1.18R/trade. That is the size of the claim the milestone makes.
- GC-only: coverage needed for 30 trades is 81.1% of 37; maximum precision at that coverage under perfect ranking is 50.0% — **no AUC reaches 80% at 2R on the GC pool**. Observed 2R tail slope (40%→100%): v4.1 0.12 (top-40% money precision 33.3%), extrapolated ≈ 38.3% at 81% coverage; ALL slope -0.10, extrapolated ≈ 42.5%; shortfall to 80%: 37.5 points.
- Extended arena: coverage needed for 30 trades is 13.8% of 218; perfect-ranking ceiling 100.0%. Binormal AUC needed for 80% precision at that coverage (arena base precision 28.0%): 0.86. GC-only expansion scenarios (binormal, GC base precision): 37 candidates: AUC needed unreachable; 50 candidates: AUC needed unreachable; 74 candidates: AUC needed 0.91; 100 candidates: AUC needed 0.86; 150 candidates: AUC needed 0.81; 200 candidates: AUC needed 0.78.
- At 1R (sensitivity): empirical break-even 55.9% at observed sizes; perfect-ranking ceiling 76.7% at 81% coverage.

## Sensitivity: 1R / 1.5R tables (v4.1 comparability, GC-only)

1R-trained @tau at 1R, 1.5R outcomes under the same selection, and 1R-trained selection applied to 2R outcomes (transfer sensitivity, as v4 did for 1.5R):

| Variant | AUC (1R) | Win rate @tau 1R (95% CI) | Trades | PF | Exp (R) | 1.5R outcomes win/PF/exp (trades) | 1R-trained → 2R outcomes win/PF/exp (trades) |
| --- | --- | --- | --- | --- | --- | --- | --- |
| (i) v4.1 pooled (V5 vectors) | 0.475 | 62.2% [46–76] | 37 | 1.30 | 0.124 | 54.1% / 1.42 / 0.206 (37) | 40.5% / 1.09 / 0.057 (37) |
| (ii) +longGold | 0.491 | 61.5% [43–78] | 26 | 1.29 | 0.120 | 50.0% / 1.29 / 0.154 (26) | 30.8% / 0.77 / -0.173 (26) |
| (iii) +15m | 0.425 | 60.6% [44–75] | 33 | 1.22 | 0.097 | 51.5% / 1.27 / 0.143 (33) | 39.4% / 1.03 / 0.022 (33) |
| (iv) +PAXG | 0.422 | 65.4% [46–81] | 26 | 1.55 | 0.206 | 53.8% / 1.53 / 0.260 (26) | 34.6% / 0.93 / -0.048 (26) |
| (v) ALL (long + 15m + PAXG) — PRIMARY (predeclared) | 0.472 | 64.3% [46–79] | 28 | 1.46 | 0.177 | 53.6% / 1.40 / 0.196 (28) | 39.3% / 1.03 / 0.017 (28) |
| (vi) ALL, PAXG labels at GC costs (sensitivity) | 0.444 | 60.0% [41–77] | 25 | 1.21 | 0.089 | 48.0% / 1.09 / 0.051 (25) | 32.0% / 0.71 / -0.209 (25) |
| goldOnly + ALL gold data (secondary) | 0.366 | 59.4% [42–75] | 32 | 1.17 | 0.074 | 50.0% / 1.28 / 0.148 (32) | 34.4% / 0.90 / -0.070 (32) |
| goldOnly v4.1 (reference) | 0.447 | 59.1% [39–77] | 22 | 1.21 | 0.093 | 50.0% / 1.23 / 0.118 (22) | 36.4% / 0.91 / -0.064 (22) |
| Unfiltered | — | 62.2% [46–76] | 37 | 1.30 | 0.124 | 54.1% / 1.42 / 0.206 (37) | 40.5% / 1.09 / 0.057 (37) |

### Precision–coverage at 1R (GC-only, descriptive)

Primary (v) ALL, 1R-trained:
| Coverage | Candidates | Label precision | Money precision | Trades | Win rate | PF | Exp (R) |
| --- | --- | --- | --- | --- | --- | --- | --- |
| top 5% | 2 | 50.0% | 50.0% | 2 | 50.0% | 0.81 | -0.099 |
| top 10% | 4 | 50.0% | 50.0% | 4 | 50.0% | 0.86 | -0.075 |
| top 20% | 8 | 62.5% | 62.5% | 8 | 62.5% | 1.42 | 0.163 |
| top 40% | 15 | 60.0% | 60.0% | 15 | 60.0% | 1.27 | 0.113 |

(i) v4.1 pooled (V5 vectors), 1R-trained:
| Coverage | Candidates | Label precision | Money precision | Trades | Win rate | PF | Exp (R) |
| --- | --- | --- | --- | --- | --- | --- | --- |
| top 5% | 2 | 50.0% | 50.0% | 2 | 50.0% | 0.72 | -0.149 |
| top 10% | 4 | 75.0% | 75.0% | 4 | 75.0% | 2.32 | 0.346 |
| top 20% | 8 | 62.5% | 62.5% | 8 | 62.5% | 1.31 | 0.122 |
| top 40% | 15 | 53.3% | 53.3% | 15 | 53.3% | 0.91 | -0.043 |

## PAXG label-cost sensitivity (variant vi)

Token-gold training labels at own costs (primary) vs GC costs (vi): PAXG base (1R) own-cost 28.9% / -0.989R (194 events) vs GC-cost 41.0% / -0.364R (188 events; candidate counts differ slightly because slipped-entry validity depends on the slippage assumption); at 2R own-cost 29.4% / -0.838R vs GC-cost 35.6% / -0.204R. Label flips own→GC costs: 1R 21/188, 2R 10/188; XAUT 1R 38/259, 2R 21/259. GC reference base (1R): 62.2% / 0.124R. Variant (vi) vs (v) on GC @2R: AUC 0.455 vs 0.430; @tau 33.3%/21/PF 0.75 vs 33.3%/27/PF 0.77. Arena PAXG outcomes always use own costs (real trading costs).

## Spot-transfer arena row (long-gold instrument, descriptive)

Variant (v) ALL 2R-trained fold models scored the long-gold instrument's (XAUUSD) own test-window FVG candidates at 2R: 45 candidates, base win rate 42.2%, AUC 0.439, unfiltered 42.2% / PF 1.15 / 0.100R (45 trades), @tau 35.1% / PF 0.86 / -0.109R (37 trades). Descriptive only — same underlying gold price action, different instrument/costs; never used for milestone verdicts.

## Methodology notes

- Event building: `engine/events-v5.mjs` generalises v4's gold FVG builder (`buildFvgEventsForSeries`, frozen FVG-study parameters, fvg-v5 `buildFvgContext`/`entryTouchIdx`/`bracketTrade`); on GC 1h its 1R outcomes reproduce v4 `buildGoldFvgEvents` event-for-event (ids, labels, rNet, feature prefixes — asserted in `test-v5.mjs`). v4 crypto and gold A/C builders are imported unchanged; their vectors gain the 7 appended one-hots (zero for v4 families). Each FVG event stores 1R/1.5R/2R outcomes from one bracket geometry (same slipped entry and stop; target = entry ± k·risk) plus a `geom` record; tests assert target prices, label = (rNet > 0) at every geometry, exact barrier nesting (2R TP ⇒ 1.5R TP ⇒ 1R TP), exitIdx non-decreasing in R, labelEndIdx = formation+45 (1h), and label monotonicity (exact on GC-cost families; token-venue exceptions only where round-trip cost >= the smaller target).
- The reproduction gate trains on V4-sliced vectors because the GBDT's per-node feature subsampling draws depend on feature count: 7 constant-zero features would otherwise perturb the v4.1 numbers with pure sampling noise. All v5 variants train on full V5 vectors, so variant deltas vs (i) are controlled.
- Tau is tuned on the inner-OOF **goldFVG** subset only (as v4.1), with 2R outcomes for the headline — the traded population is unchanged even when the pool contains PAXG/15m/long events; the same fold tau is applied to arena token candidates (transfer scoring, selection-clean). Inner OOF folds split the (larger) training pool by event-time quantiles under the same labelEnd purge, so OOF composition shifts with pool size; that is part of the "more data" treatment, disclosed here.
- 2R training swaps only FVG-family labels to 2R; crypto keeps 1.5R-geometry labels (v4 convention, disclosed — moving crypto to 2R would break the v4.1 reproduction) and gold A/C labels are already 2R geometry. Pools are identical across geometries.
- 15m semantics: ATR/features/sweep windows keep candle-count meanings (ret24 = 6h on 15m vs 24h on 1h; sweep lookback 14 bars = 3.5h). Only wall-clock quantities were rescaled (time stop 96, max age 80, gap skip 30min, label horizon formation+(80+1+96) bars). FVG detection skips patterns spanning > 30min gaps on 15m (2h on 1h).
- Long-GC dedupe: if the long file is GC-extended, only pre-GC-1h-history events are additions; if it is a non-GC instrument, all its events are training-only additions and its test-window events are scored only in the spot-transfer row (purge still governs which folds they may train).
- PAXG/XAUT labels use 0.15%/side costs (primary); variant (vi) relabels token training events at GC costs (0.04%/side) including the costRapprox feature. Arena token outcomes always use own costs. The model sees costRapprox and the asset one-hots, so it can discount venue effects — whether it does so usefully is what the AUC deltas measure.
- Multi-seed: primary variant only, seeds {42, 7, 123, 2024, 555} (same seed drives GBDT subsampling in inner and final fits); other variants single-seed 42, labelled as such. Paired bootstrap resamples GC candidates (both models scored on identical resamples). Arena CIs resample whole fold blocks (GC+token together) to preserve cross-instrument correlation.

## Disclosures and honest caveats

- **(a) FVG family/geometry selection contamination:** the MSS+disp FVG family and its 1R geometry were selected by the FVG study on overlapping data — 31 of the 37 GC test candidates' formation candles lie inside FVG-study test folds. Reported levels (62.2% unfiltered, 68.8% v4.1) are plausibly optimistic by a few points; variant *deltas* are less affected because all variants share the same candidates.
- **(b) 2R headline geometry is user-specified post-v4** (1:2 risk:reward milestone), adopted before the v5 run was finalised; 1R/1.5R retained as sensitivity with the v4.1 gate intact. 80% at 2R (PF ≈ 8 gross) is a far stronger claim than 80% at 1R (PF ≈ 4 gross) — judge 2R rows by PF/expectancy alongside win rate.
- **(c) GC 4h aggregation** (ict-xau `aggregate4h`, used for HTF context) keeps partial buckets with >= 2 candles (488 of 2863 buckets) — kept for v4.1 comparability; it uses no future information, but the HTF close in partial buckets may be stale relative to a complete 4h close.
- **(d) Platt calibration and tau share the inner-OOF pool** (v4 convention): mild within-train optimism in tau selection; test folds remain untouched.
- **(e) PAXG distribution shift:** PAXG MSS+disp base is 41.0% / -0.364R at GC costs, 28.9% / -0.989R at own costs (194 events) vs GC 62.2% / 0.124R. Pooling PAXG is a hypothesis; the GC-only ablation (variant (ii) vs (iv), and (v) vs (vi)) decides whether it helps GC ranking. **15m token cost drag is severe:** PAXGUSDT-15m.json: 1027 events, win 16.0%@1R / 19.5%@2R, exp -1.937R@1R, mean TP drag 1.18R (52% of 1R target-hits still lose money after costs); XAUUSD-15m-long.json: 1087 events, win 41.6%@1R / 30.8%@2R, exp -0.570R@1R, mean TP drag 0.37R (2% of 1R target-hits still lose money after costs); GC-15m.json: 7 events, win 42.9%@1R / 28.6%@2R, exp -0.323R@1R, mean TP drag 0.15R (0% of 1R target-hits still lose money after costs). At 15m ATR scale the 0.15%/side token cost often exceeds the 1R target, so token-15m labels are substantially cost artifacts — a concrete mechanism by which 15m pooling can inject label noise rather than ranking signal.
- **Inventory bounds:** GC-only 80%@30trades is infeasible at both geometries (ceilings 76.7% at 1R, 50.0% at 2R). The extended arena removes the arithmetic barrier but adds instrument-transfer assumptions; its pooled n=218 is NOT 218 independent observations (GC/PAXG correlation; fold-block CIs reported).
- **Proxy/instrument differences:** GC=F futures ≠ spot XAUUSD (basis, rolls, halts) ≠ PAXG/XAUT tokenized gold (24/7 trading, venue fees/spreads, premium/discount to spot, thinner books, weekend price discovery that GC never sees). The FVG study found the A-chain edge did **not** transfer to PAXG (-0.667R); v5's PAXG additions carry the same transfer risk inside the training pool, and arena PAXG scoring measures it directly.
- **Training-only transfer risk:** one-hots let the model separate families, but GBDT splits on shared features can still import venue-specific patterns (e.g., PAXG weekend behaviour) into GC scoring. AUC deltas, not intentions, are the evidence.
- **15m usable history:** GC-15m is short (GC-15m.json: 3699 candles, 2026-10-22 → 2026-12-18) and contributes 0 train-eligible events under the purge; token 15m history is long (PAXGUSDT-15m.json: 221154 candles, XAUUSD-15m-long.json: 188432 candles) but its labels are cost-dominated (disclosure (e)). Built 15m counts overstate usable GC-relevant training data; train-eligible counts per fold are tabled above.
- **Power:** n=37 GC candidates gives ~15% power for ΔAUC 0.08; null AUC deltas are uninformative, not evidence of no effect. Win-rate CIs span ~30 points.
- Index-based features treat gappy series as contiguous (v3/v4 convention). Backtest fills assume next-open execution with fixed slippage; barrier fills assume intrabar achievability (SL-first).
- Geometries and milestones were fixed before running; all tuning on inner OOF only. Paper trading only; nothing here is a recommendation to trade.

Reproduce: `node benchmark-v5.mjs` (data auto-detected in `data/`; event builds cached in `/tmp/v5-cache` by file hash). Tests: `node test-v5.mjs`. Machine-readable results: `model/benchmark-v5-results.json`.
