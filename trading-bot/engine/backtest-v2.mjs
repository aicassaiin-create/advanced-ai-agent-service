// Strategy backtester v2. Paper money only, long/short simulation.
// Honest fills: signal at close i -> entry at open i+1 (with slippage).
// Exits checked intrabar; if stop and take-profit are both touched in one
// candle, the stop is assumed first (conservative). Trailing stop activates
// after +1R and trails by trailAtrMult x ATR(entry). Time-stop after N candles.
// Model-reversal exit: long exits if p <= reversalLow, short if p >= reversalHigh
// (exit at next open).

export function runStrategyBacktest(candles, signals, {
  atrArr,
  probs = null,
  startCapital = 10000,
  feeRate = 0.001,
  slippage = 0.0005,
  positionPct = 0.2,
  maxTradesPerDay = 5,
  maxDrawdownPct = 0.15,
  reversalLow = 0.4,
  reversalHigh = 0.6,
  fromIdx = 0,
  toIdx = candles.length - 1,
} = {}) {
  let cash = startCapital;
  let position = null;
  const trades = [];
  const equityCurve = [];
  let peakEquity = startCapital;
  let killed = false;
  let tradesToday = 0;
  let currentDay = null;

  const equityAt = (price) => {
    if (!position) return cash;
    const unreal = position.side === "long"
      ? position.qty * (price - position.entryPrice)
      : position.qty * (position.entryPrice - price);
    return cash + position.margin + unreal;
  };

  function closePosition(i, exitPriceRaw, reason) {
    const p = position;
    const fill = p.side === "long" ? exitPriceRaw * (1 - slippage) : exitPriceRaw * (1 + slippage);
    const gross = p.side === "long" ? p.qty * (fill - p.entryPrice) : p.qty * (p.entryPrice - fill);
    const fees = p.qty * fill * feeRate + p.entryFee;
    const pnl = gross - fees;
    cash += p.margin + pnl;
    trades.push({
      side: p.side, entryIndex: p.entryIndex, exitIndex: i,
      entryTime: candles[p.entryIndex].openTime, exitTime: candles[i].openTime,
      entryPrice: p.entryPrice, exitPrice: fill, qty: p.qty, pnl, reason,
      reasons: p.reasons,
    });
    position = null;
  }

  for (let i = fromIdx; i <= toIdx; i++) {
    const c = candles[i];
    const day = new Date(c.openTime).toISOString().slice(0, 10);
    if (day !== currentDay) { currentDay = day; tradesToday = 0; }

    // --- Manage open position (entered at this candle's open or earlier) ---
    if (position && i >= position.entryIndex) {
      const p = position;
      let exited = false;
      if (p.side === "long") {
        if (c.low <= p.stopLoss) { closePosition(i, p.stopLoss, p.trailing ? "trailing-stop" : "stop-loss"); exited = true; }
        else if (c.high >= p.takeProfit) { closePosition(i, p.takeProfit, "take-profit"); exited = true; }
        else {
          // Update trailing after +1R
          if (c.high >= p.entryPrice + p.initialRisk) {
            p.trailing = true;
            p.highest = Math.max(p.highest, c.high);
            const trailStop = p.highest - p.trailAtrMult * p.atrEntry;
            if (trailStop > p.stopLoss) p.stopLoss = trailStop;
          }
          if (!exited && i - p.entryIndex >= p.timeStop) { closePosition(i, c.close, "time-stop"); exited = true; }
          if (!exited && probs && probs[i] !== null && probs[i] !== undefined && probs[i] <= reversalLow && i < toIdx) {
            closePosition(i + 1, candles[i + 1].open, "model-reversal"); exited = true;
            equityCurve.push({ time: c.openTime, equity: equityAt(c.close) });
            continue;
          }
        }
      } else { // short
        if (c.high >= p.stopLoss) { closePosition(i, p.stopLoss, p.trailing ? "trailing-stop" : "stop-loss"); exited = true; }
        else if (c.low <= p.takeProfit) { closePosition(i, p.takeProfit, "take-profit"); exited = true; }
        else {
          if (c.low <= p.entryPrice - p.initialRisk) {
            p.trailing = true;
            p.lowest = Math.min(p.lowest, c.low);
            const trailStop = p.lowest + p.trailAtrMult * p.atrEntry;
            if (trailStop < p.stopLoss) p.stopLoss = trailStop;
          }
          if (!exited && i - p.entryIndex >= p.timeStop) { closePosition(i, c.close, "time-stop"); exited = true; }
          if (!exited && probs && probs[i] !== null && probs[i] !== undefined && probs[i] >= reversalHigh && i < toIdx) {
            closePosition(i + 1, candles[i + 1].open, "model-reversal"); exited = true;
            equityCurve.push({ time: c.openTime, equity: equityAt(c.close) });
            continue;
          }
        }
      }
    }

    equityCurve.push({ time: c.openTime, equity: equityAt(c.close) });
    const eq = equityCurve[equityCurve.length - 1].equity;
    if (eq > peakEquity) peakEquity = eq;
    if (peakEquity > 0 && (peakEquity - eq) / peakEquity >= maxDrawdownPct) killed = true;

    // --- Entry: signal at close i -> fill at open i+1 ---
    if (!position && !killed && signals.has(i) && i < toIdx && tradesToday < maxTradesPerDay) {
      const sig = signals.get(i);
      const atrV = atrArr[i] || c.close * 0.01;
      const entryRaw = candles[i + 1].open;
      const fill = sig.side === "long" ? entryRaw * (1 + slippage) : entryRaw * (1 - slippage);
      const margin = cash * positionPct;
      if (margin > 10) {
        const qty = margin / fill;
        const entryFee = margin * feeRate;
        cash -= margin;
        const stopLoss = sig.side === "long" ? fill - sig.stopAtrMult * atrV : fill + sig.stopAtrMult * atrV;
        let takeProfit;
        if (sig.takeProfitPrice) takeProfit = sig.takeProfitPrice;
        else takeProfit = sig.side === "long" ? fill + sig.tpAtrMult * atrV : fill - sig.tpAtrMult * atrV;
        position = {
          side: sig.side, qty, margin, entryPrice: fill, entryFee,
          entryIndex: i + 1, stopLoss, takeProfit,
          initialRisk: Math.abs(fill - stopLoss),
          atrEntry: atrV, trailAtrMult: sig.trailAtrMult ?? 1.5,
          timeStop: sig.timeStop ?? 24, trailing: false,
          highest: fill, lowest: fill, reasons: sig.reasons || [],
        };
        tradesToday++;
      }
    }
  }

  if (position) closePosition(toIdx, candles[toIdx].close, "end-of-data");

  return { trades, equityCurve, finalEquity: cash, killed };
}

export function strategyMetrics(trades, equityCurve, { startCapital = 10000, evaluatedCandles = 0 } = {}) {
  const wins = trades.filter((t) => t.pnl > 0);
  const losses = trades.filter((t) => t.pnl <= 0);
  const grossWin = wins.reduce((s, t) => s + t.pnl, 0);
  const grossLoss = Math.abs(losses.reduce((s, t) => s + t.pnl, 0));
  const finalEquity = equityCurve.length ? equityCurve[equityCurve.length - 1].equity : startCapital;
  let peak = -Infinity, maxDD = 0;
  for (const p of equityCurve) {
    peak = Math.max(peak, p.equity);
    if (peak > 0) maxDD = Math.max(maxDD, (peak - p.equity) / peak);
  }
  const n = trades.length;
  const winRate = n ? wins.length / n : 0;
  // Wilson 95% interval for win rate (statistical honesty on small samples)
  let ciLow = 0, ciHigh = 0;
  if (n > 0) {
    const z = 1.96, phat = winRate;
    const denom = 1 + (z * z) / n;
    const centre = (phat + (z * z) / (2 * n)) / denom;
    const half = (z * Math.sqrt((phat * (1 - phat)) / n + (z * z) / (4 * n * n))) / denom;
    ciLow = Math.max(0, centre - half); ciHigh = Math.min(1, centre + half);
  }
  return {
    trades: n,
    wins: wins.length,
    winRate,
    winRateCI95: [Number(ciLow.toFixed(3)), Number(ciHigh.toFixed(3))],
    selectivityPct: evaluatedCandles > 0 ? (n / evaluatedCandles) * 100 : 0,
    profitFactor: grossLoss > 0 ? grossWin / grossLoss : (grossWin > 0 ? Infinity : 0),
    expectancy: n ? trades.reduce((s, t) => s + t.pnl, 0) / n : 0,
    avgWin: wins.length ? grossWin / wins.length : 0,
    avgLoss: losses.length ? -grossLoss / losses.length : 0,
    totalReturnPct: (finalEquity / startCapital - 1) * 100,
    finalEquity,
    maxDrawdownPct: maxDD * 100,
  };
}

export function buyAndHoldPct(candles, fromIdx, toIdx) {
  if (toIdx <= fromIdx) return 0;
  return (candles[toIdx].close / candles[fromIdx].open - 1) * 100;
}
