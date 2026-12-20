// Runs walk-forward backtest: trains on first 70%, backtests last 30%,
// also backtests train segment for overfitting comparison. Writes RESULTS.md.
// Usage: node run-backtest.mjs [dataFile]

import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { backtest, walkForwardSplit } from "./engine/backtest.mjs";
import { buildFeatures, labelCandles, trainLogistic, accuracy } from "./engine/strategy.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const dataFile = process.argv[2] || join(here, "data", "BTCUSDT-1h.json");
const data = JSON.parse(readFileSync(dataFile, "utf8"));
const candles = data.candles;
const model = JSON.parse(readFileSync(join(here, "model", "weights.json"), "utf8"));

const { train, test } = walkForwardSplit(candles, 0.7);
const testRun = backtest(test, model.weights);
const trainRun = backtest(train, model.weights);

// Buy-and-hold comparison on test segment
const bh = (test[test.length - 1].close / test[0].close - 1) * 100;

const m = testRun.metrics, tm = trainRun.metrics;
const md = `# Trading Bot Lab — Results

> Paper trading only. Education/research tooling, not financial advice.
> Past backtest performance does not predict future results.

- **Data:** ${data.symbol} ${data.interval}, ${candles.length} candles, synthetic=${data.synthetic}${data.synthetic ? " (SYNTHETIC fallback — Binance public API returned HTTP 451 from this network; metrics below demonstrate the pipeline, not real market behaviour)" : " (Binance public API)"}
- **Walk-forward:** trained on first 70% (${train.length} candles), tested on last 30% (${test.length} candles)
- **Model:** logistic regression on 7 features (RSI, MACD hist, EMA cross, Bollinger position, ATR%, volume z-score, momentum)
- **Label:** price rises >= 1% within 12 candles
- **Train accuracy:** ${(model.trainAccuracy * 100).toFixed(1)}% | **Test accuracy:** ${(model.testAccuracy * 100).toFixed(1)}% | Majority-class baseline: ${(Math.max(model.positiveRateTrain, 1 - model.positiveRateTrain) * 100).toFixed(1)}%
- **Test confusion:** TP ${model.testConfusion.tp}, FP ${model.testConfusion.fp}, TN ${model.testConfusion.tn}, FN ${model.testConfusion.fn}

## Test-segment backtest (unseen data, fees 0.1% + slippage 0.05% included)

| Metric | Value |
| --- | --- |
| Start capital (paper) | ${m.startCapital} USDT |
| Final equity | ${m.finalEquity} USDT |
| Total return | ${m.totalReturnPct}% |
| Buy & hold (same segment) | ${bh.toFixed(2)}% |
| Trades | ${m.tradeCount} |
| Win rate | ${m.winRatePct}% |
| Profit factor | ${m.profitFactor} |
| Max drawdown | ${m.maxDrawdownPct}% |
| Sharpe (approx, annualised) | ${m.sharpeApprox} |
| Kill-switch triggered | ${m.killSwitchTriggered} |

## Train-segment backtest (seen data — for overfitting comparison)

| Metric | Value |
| --- | --- |
| Total return | ${tm.totalReturnPct}% |
| Trades | ${tm.tradeCount} |
| Win rate | ${tm.winRatePct}% |
| Max drawdown | ${tm.maxDrawdownPct}% |

## Honest caveats

- ${data.synthetic ? "This run used SYNTHETIC data because the Binance public API was unreachable (HTTP 451) from this machine. Synthetic regimes are learnable by construction, so accuracies here are inflated versus real markets. Re-run \`node data/fetch-klines.mjs\` on a network where the API responds, then retrain." : "Real public market data was used, but 1000 hourly candles is a short window; results are regime-dependent."}
- Test accuracy above baseline does not mean profitable trading: fees, slippage, and false positives (FP ${model.testConfusion.fp}) eat returns.
- The risk manager caps position size at 20% of paper capital, stops at 2x ATR, takes profit at 3x ATR, max 5 trades/day, kill-switch at 15% drawdown.
- No real orders were placed. This lab never connects to an exchange account.

## How to train it your way

1. Fetch fresh data: \`node data/fetch-klines.mjs ETHUSDT 4h 1000\`
2. Review paper trades in \`logs/paper.jsonl\`; add approvals/rejections to \`feedback.jsonl\` as \`{"timestamp":"<ISO>","symbol":"BTCUSDT","decision":"approve","note":"why"}\`
3. Retrain: \`node train.mjs\` — approved patterns get 2x weight, rejected get 0.25x.
4. Re-run: \`node run-backtest.mjs && node paper-trade.mjs\`
`;

writeFileSync(join(here, "RESULTS.md"), md);
console.log(`Test segment: return ${m.totalReturnPct}% (B&H ${bh.toFixed(2)}%), trades ${m.tradeCount}, win ${m.winRatePct}%, maxDD ${m.maxDrawdownPct}%, Sharpe ${m.sharpeApprox}`);
console.log("Wrote RESULTS.md");
