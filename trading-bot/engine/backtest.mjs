// Event-driven backtester. Long-only spot simulation, paper money only.
// Fees 0.1% per side, slippage 0.05%. Walk-forward: caller trains on the
// first 70% and passes weights; this runs the last 30% honestly.

import { buildFeatures, predictProb, signalFromProb, RiskManager, DEFAULT_RISK } from "./strategy.mjs";
import { atr } from "./indicators.mjs";

export function backtest(candles, weights, { startCapital = 10000, feeRate = 0.001, slippage = 0.0005, riskConfig = {} } = {}) {
  const features = buildFeatures(candles);
  const atrs = atr(candles, 14);
  const risk = new RiskManager(riskConfig, startCapital);
  let cash = startCapital;
  let position = null; // {qty, entryPrice, stopLoss, takeProfit, entryIndex}
  const trades = [];
  const equityCurve = [];

  for (let i = 0; i < candles.length; i++) {
    const c = candles[i];
    const day = new Date(c.openTime).toISOString().slice(0, 10);
    const equityNow = cash + (position ? position.qty * c.close : 0);
    equityCurve.push({ time: c.openTime, equity: equityNow });

    // Exit checks first (stop / take-profit / model sell).
    if (position) {
      let exitPrice = null, reason = null;
      if (c.low <= position.stopLoss) { exitPrice = position.stopLoss; reason = "stop-loss"; }
      else if (c.high >= position.takeProfit) { exitPrice = position.takeProfit; reason = "take-profit"; }
      else if (features[i] && signalFromProb(predictProb(weights, features[i])) === "sell") { exitPrice = c.close; reason = "model-sell"; }
      if (exitPrice !== null) {
        const fill = exitPrice * (1 - slippage);
        const proceeds = position.qty * fill * (1 - feeRate);
        const pnl = proceeds - position.cost;
        trades.push({ entryIndex: position.entryIndex, exitIndex: i, entryPrice: position.entryPrice, exitPrice: fill, qty: position.qty, pnl, reason });
        cash += proceeds;
        position = null;
        continue;
      }
    }

    // Entry.
    if (!position && features[i]) {
      const prob = predictProb(weights, features[i]);
      if (signalFromProb(prob) === "buy") {
        const size = risk.positionSize(cash + 0);
        const chk = risk.check({ equity: cash, day, positionValue: size });
        if (chk.allowed && size > 10) {
          const fill = c.close * (1 + slippage);
          const qty = (size * (1 - feeRate)) / fill;
          const stops = risk.stops(fill, atrs[i] || c.close * 0.01);
          position = { qty, entryPrice: fill, cost: size, entryIndex: i, ...stops };
          cash -= size;
          risk.recordTrade();
        }
      }
    }
  }

  // Close any open position at the end for accounting.
  if (position) {
    const last = candles[candles.length - 1];
    const fill = last.close * (1 - slippage);
    const proceeds = position.qty * fill * (1 - feeRate);
    trades.push({ entryIndex: position.entryIndex, exitIndex: candles.length - 1, entryPrice: position.entryPrice, exitPrice: fill, qty: position.qty, pnl: proceeds - position.cost, reason: "end-of-data" });
    cash += proceeds;
    position = null;
  }

  const finalEquity = cash;
  const wins = trades.filter((t) => t.pnl > 0);
  const losses = trades.filter((t) => t.pnl <= 0);
  const grossWin = wins.reduce((s, t) => s + t.pnl, 0);
  const grossLoss = Math.abs(losses.reduce((s, t) => s + t.pnl, 0));
  let peak = -Infinity, maxDD = 0;
  for (const p of equityCurve) {
    peak = Math.max(peak, p.equity);
    if (peak > 0) maxDD = Math.max(maxDD, (peak - p.equity) / peak);
  }
  const returns = [];
  for (let i = 1; i < equityCurve.length; i++) {
    const prev = equityCurve[i - 1].equity;
    if (prev > 0) returns.push(equityCurve[i].equity / prev - 1);
  }
  const meanR = returns.reduce((s, v) => s + v, 0) / (returns.length || 1);
  const sdR = Math.sqrt(returns.reduce((s, v) => s + (v - meanR) ** 2, 0) / (returns.length || 1)) || 1e-9;
  const sharpe = (meanR / sdR) * Math.sqrt(24 * 365); // hourly candles -> annualised approx

  return {
    trades,
    equityCurve,
    metrics: {
      startCapital,
      finalEquity: Number(finalEquity.toFixed(2)),
      totalReturnPct: Number(((finalEquity / startCapital - 1) * 100).toFixed(2)),
      tradeCount: trades.length,
      winRatePct: trades.length ? Number((wins.length / trades.length * 100).toFixed(1)) : 0,
      profitFactor: grossLoss > 0 ? Number((grossWin / grossLoss).toFixed(2)) : (grossWin > 0 ? Infinity : 0),
      maxDrawdownPct: Number((maxDD * 100).toFixed(2)),
      sharpeApprox: Number(sharpe.toFixed(2)),
      killSwitchTriggered: risk.killed,
    },
  };
}

export function walkForwardSplit(candles, trainRatio = 0.7) {
  const cut = Math.floor(candles.length * trainRatio);
  return { train: candles.slice(0, cut), test: candles.slice(cut), cut };
}
