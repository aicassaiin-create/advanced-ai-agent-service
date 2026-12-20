// Paper trading loop over the latest klines in the local dataset.
// Simulated fills only. Paper balance 10,000 USDT. NO real orders, ever.
// Usage: node paper-trade.mjs [dataFile] [steps]

import { readFileSync, appendFileSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { buildFeatures, predictProb, signalFromProb, RiskManager } from "./engine/strategy.mjs";
import { atr } from "./engine/indicators.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const dataFile = process.argv[2] || join(here, "data", "BTCUSDT-1h.json");
const steps = Number(process.argv[3] || 100);

const data = JSON.parse(readFileSync(dataFile, "utf8"));
const model = JSON.parse(readFileSync(join(here, "model", "weights.json"), "utf8"));
const weights = model.weights;
const candles = data.candles;
const features = buildFeatures(candles);
const atrs = atr(candles, 14);

mkdirSync(join(here, "logs"), { recursive: true });
const logPath = join(here, "logs", "paper.jsonl");

let cash = 10000;
let position = null;
const risk = new RiskManager({}, 10000);
const startIdx = Math.max(0, candles.length - steps);

for (let i = startIdx; i < candles.length; i++) {
  const c = candles[i];
  const day = new Date(c.openTime).toISOString().slice(0, 10);
  const equity = cash + (position ? position.qty * c.close : 0);
  const entry = {
    time: new Date(c.openTime).toISOString(), symbol: data.symbol, close: c.close,
    equity: Number(equity.toFixed(2)), syntheticData: data.synthetic,
  };

  if (position) {
    let exit = null, reason = null;
    if (c.low <= position.stopLoss) { exit = position.stopLoss; reason = "stop-loss"; }
    else if (c.high >= position.takeProfit) { exit = position.takeProfit; reason = "take-profit"; }
    else if (features[i] && signalFromProb(predictProb(weights, features[i])) === "sell") { exit = c.close; reason = "model-sell"; }
    if (exit !== null) {
      const proceeds = position.qty * exit * (1 - 0.0005) * (1 - 0.001);
      entry.action = "paper-sell"; entry.reason = reason; entry.pnl = Number((proceeds - position.cost).toFixed(2));
      cash += proceeds; position = null;
      appendFileSync(logPath, JSON.stringify(entry) + "\n");
      continue;
    }
  }

  if (!position && features[i]) {
    const prob = predictProb(weights, features[i]);
    entry.probability = Number(prob.toFixed(4));
    entry.features = features[i].map((v) => Number(v.toFixed(4)));
    const sig = signalFromProb(prob);
    entry.signal = sig;
    if (sig === "buy") {
      const size = risk.positionSize(cash);
      const chk = risk.check({ equity: cash, day, positionValue: size });
      entry.riskCheck = chk;
      if (chk.allowed && size > 10) {
        const fill = c.close * (1 + 0.0005);
        const qty = (size * (1 - 0.001)) / fill;
        position = { qty, entryPrice: fill, cost: size, ...risk.stops(fill, atrs[i] || c.close * 0.01) };
        cash -= size;
        risk.recordTrade();
        entry.action = "paper-buy"; entry.fillPrice = Number(fill.toFixed(2)); entry.qty = Number(qty.toFixed(6));
      } else entry.action = "blocked-by-risk";
    } else entry.action = "hold";
  } else entry.action = position ? "holding" : "warmup";

  appendFileSync(logPath, JSON.stringify(entry) + "\n");
}

const finalEquity = cash + (position ? position.qty * candles[candles.length - 1].close : 0);
console.log(`Paper session done. Steps: ${candles.length - startIdx}. Final paper equity: ${finalEquity.toFixed(2)} USDT (started 10000). Kill-switch: ${risk.killed}. Log: logs/paper.jsonl`);
