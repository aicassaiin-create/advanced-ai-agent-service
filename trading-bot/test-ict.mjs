// Unit tests for the ICT detectors + simulator. Run: node test-ict.mjs
import { detectICT, computeSwings, fvgAt, inKillzone, KILLZONES } from "./engine/ict.mjs";
import { simulateSetups } from "./engine/ict-strategies.mjs";
import { makeWalkForwardFolds } from "./engine/folds.mjs";
import { atr } from "./engine/indicators.mjs";

let pass = 0, fail = 0;
function check(name, cond, extra = "") {
  if (cond) { pass++; console.log(`PASS ${name}`); }
  else { fail++; console.log(`FAIL ${name} ${extra}`); }
}

const H = 3600 * 1000;
function candle(i, o, h, l, c, hourUTC = null) {
  const base = Date.UTC(2026, 0, 5, 0, 0, 0); // Monday
  const t = hourUTC === null ? base + i * H : base + hourUTC * H;
  return { openTime: t, open: o, high: h, low: l, close: c, volume: 100 };
}
// Flat filler candles around price 100 with tiny range (keeps ATR small/stable)
function flat(i, p = 100) { return candle(i, p, p + 0.5, p - 0.5, p); }

// --- 1. Swing confirmation causality -------------------------------------
{
  const cs = [];
  for (let i = 0; i < 30; i++) cs.push(flat(i));
  cs[10] = candle(10, 100, 110, 99.5, 100); // swing high at 10
  const swings = computeSwings(cs, 2);
  const sh = swings.find((s) => s.type === "high" && s.index === 10);
  check("swing high detected", !!sh);
  check("swing confirmed at index+n", sh && sh.confirmedAt === 12, `got ${sh?.confirmedAt}`);
  // Truncation invariance: structure events up to k identical with/without future
  const cs2 = [...cs];
  cs2[13] = candle(13, 100, 112, 99.5, 111); // close beyond swing -> break at 13
  for (let i = 14; i < 30; i++) cs2[i] = candle(i, 111, 111.5, 110.5, 111);
  const full = detectICT(cs2, { swingN: 2 });
  const trunc = detectICT(cs2.slice(0, 20), { swingN: 2 });
  const evFull = full.events.filter((e) => e.index <= 17).map((e) => `${e.index}:${e.kind}:${e.dir}`);
  const evTrunc = trunc.events.filter((e) => e.index <= 17).map((e) => `${e.index}:${e.kind}:${e.dir}`);
  check("truncation invariance of structure events", JSON.stringify(evFull) === JSON.stringify(evTrunc),
    `${JSON.stringify(evFull)} vs ${JSON.stringify(evTrunc)}`);
  check("break at 13 is BOS up (no prior trend)", full.events.some((e) => e.index === 13 && e.kind === "BOS" && e.dir === "up"));
  // No event may reference a swing before its confirmation
  const swByIdx = new Map(full.swings.map((s) => [s.index + s.type, s]));
  const causal = full.events.every((e) => {
    const s = full.swings.find((x) => x.index === e.swingIndex);
    return s && e.index > s.confirmedAt;
  });
  check("breaks only use confirmed swings", causal);
}

// --- 2. FVG detection ------------------------------------------------------
{
  const cs = [candle(0, 100, 101, 99, 100), candle(1, 100, 106, 100, 105), candle(2, 105, 107, 103, 106)];
  const a = atr(cs, 14);
  // ATR warmup null at i=2 with period 14 -> use manual atr array
  const fakeAtr = [1, 1, 1];
  const f = fvgAt(cs, 2, fakeAtr, 0.1);
  check("bullish FVG detected", f && f.dir === "bull" && f.low === 101 && f.high === 103);
  const csB = [candle(0, 100, 101, 99, 100), candle(1, 100, 100, 94, 95), candle(2, 95, 97, 93, 94)];
  const fb = fvgAt(csB, 2, fakeAtr, 0.1);
  check("bearish FVG detected", fb && fb.dir === "bear" && fb.low === 97 && fb.high === 99);
  const fSmall = fvgAt(cs, 2, fakeAtr, 5); // min size 5 > gap 2
  check("FVG min-size filter works", fSmall === null);
  void a;
}

// --- 3. Sweep vs BOS distinction -------------------------------------------
{
  const cs = [];
  for (let i = 0; i < 40; i++) cs.push(flat(i));
  cs[10] = candle(10, 100, 110, 99.5, 100); // swing high 110, confirmed 12
  cs[20] = candle(20, 100, 112, 99.5, 105); // wick above 110, close back below -> sweep
  const det = detectICT(cs, { swingN: 2 });
  check("wick-through-close-back = sweep", det.sweeps.some((s) => s.index === 20 && s.side === "buy"));
  check("sweep candle is not a structure break", !det.events.some((e) => e.index === 20));

  const cs2 = [];
  for (let i = 0; i < 40; i++) cs2.push(flat(i));
  cs2[10] = candle(10, 100, 110, 99.5, 100);
  cs2[20] = candle(20, 100, 112, 99.5, 111); // close above 110 -> break
  const det2 = detectICT(cs2, { swingN: 2 });
  check("close-through = break, not sweep", det2.events.some((e) => e.index === 20) && !det2.sweeps.some((s) => s.index === 20));
}

// --- 4. Order block only after displacement close ---------------------------
{
  const cs = [];
  for (let i = 0; i < 60; i++) cs.push(flat(i));
  cs[10] = candle(10, 100, 110, 99.5, 100); // swing high
  cs[18] = candle(18, 101, 101.5, 98, 99);  // bearish candle (OB candidate)
  cs[19] = candle(19, 99, 113, 98.5, 112);  // displacement break up (body 13 >> ATR~1)
  for (let i = 20; i < 60; i++) cs[i] = candle(i, 112, 112.5, 111.5, 112);
  const det = detectICT(cs, { swingN: 2, dispMult: 1.5 });
  const ob = det.obs.find((o) => o.breakIndex === 19);
  check("OB created on displacement break", !!ob);
  check("OB candle is last opposite candle (18)", ob && ob.index === 18);
  check("OB usable only from displacement close (createdAt=19)", ob && ob.createdAt === 19);
  check("OB zone = full range of OB candle", ob && ob.low === 98 && ob.high === 101.5);
  // Non-displacement break creates no OB
  const cs2 = [];
  for (let i = 0; i < 60; i++) cs2.push(flat(i));
  cs2[10] = candle(10, 100, 110, 99.5, 100);
  cs2[18] = candle(18, 101, 101.5, 98, 99);
  cs2[19] = candle(19, 110.2, 110.6, 109.8, 110.4); // tiny body close beyond -> break, no displacement
  const det2 = detectICT(cs2, { swingN: 2, dispMult: 1.5 });
  check("non-displacement break creates no OB", det2.events.some((e) => e.index === 19) && det2.obs.length === 0);
}

// --- 5. Killzone windows ------------------------------------------------------
{
  check("London 07:00 in", inKillzone(candle(0, 1, 1, 1, 1, 7), "london"));
  check("London 10:00 out", !inKillzone(candle(0, 1, 1, 1, 1, 10), "london"));
  check("NY AM 12:00 in", inKillzone(candle(0, 1, 1, 1, 1, 12), "newYorkAM"));
  check("Silver Bullet 13:00 in", inKillzone(candle(0, 1, 1, 1, 1, 13), "silverBullet"));
  check("Silver Bullet 14:00 out", !inKillzone(candle(0, 1, 1, 1, 1, 14), "silverBullet"));
  check("Asian 03:00 in", inKillzone(candle(0, 1, 1, 1, 1, 3), "asian"));
  check("Asian 07:00 out", !inKillzone(candle(0, 1, 1, 1, 1, 7), "asian"));
  check("killzone table sane", KILLZONES.london[0] < KILLZONES.london[1]);
}

// --- 6. Simulator: SL-first, next-open fill, time stop -----------------------
{
  const cs = [];
  for (let i = 0; i < 80; i++) cs.push(flat(i));
  cs[11] = candle(11, 100, 103, 97, 100); // entry candle: touches stop 98 and target 102 -> SL first
  const det = { atrArr: new Array(80).fill(2) };
  const setups = [{ strategy: "T", signalIndex: 10, side: "long", stopPrice: 98, targetMode: "2R", targetPrice: null, meta: {} }];
  const { trades } = simulateSetups(cs, det, setups, { fromIdx: 0, toIdx: 79 });
  check("one trade simulated", trades.length === 1);
  check("entry at next open (11)", trades[0] && trades[0].entryIndex === 11);
  check("SL-first when both barriers touch", trades[0] && trades[0].reason === "stop-loss");
  check("R multiple ≈ -1 (minus costs)", trades[0] && trades[0].rMultiple < -0.9 && trades[0].rMultiple > -1.2,
    `got ${trades[0]?.rMultiple}`);

  // Take-profit path
  const cs2 = [];
  for (let i = 0; i < 80; i++) cs2.push(flat(i));
  cs2[11] = candle(11, 100, 100.5, 99.5, 100);
  cs2[12] = candle(12, 100, 105, 99.5, 104);
  const r2 = simulateSetups(cs2, det, setups, { fromIdx: 0, toIdx: 79 });
  check("take-profit exit at 2R", r2.trades[0] && r2.trades[0].reason === "take-profit" && r2.trades[0].rMultiple > 1.8);

  // Time stop at entry+48
  const cs3 = [];
  for (let i = 0; i < 120; i++) cs3.push(flat(i));
  const r3 = simulateSetups(cs3, { atrArr: new Array(120).fill(2) }, setups, { fromIdx: 0, toIdx: 119 });
  check("time stop at entry+48", r3.trades[0] && r3.trades[0].reason === "time-stop" && r3.trades[0].exitIndex === 59,
    `got ${r3.trades[0]?.exitIndex} ${r3.trades[0]?.reason}`);

  // No overlapping positions
  const two = [
    { strategy: "T", signalIndex: 10, side: "long", stopPrice: 98, targetMode: "2R", targetPrice: null, meta: {} },
    { strategy: "T", signalIndex: 12, side: "long", stopPrice: 98, targetMode: "2R", targetPrice: null, meta: {} },
  ];
  const r4 = simulateSetups(cs3, { atrArr: new Array(120).fill(2) }, two, { fromIdx: 0, toIdx: 119 });
  check("no overlapping positions", r4.trades.length === 1);
}

// --- 7. Embargo respected ------------------------------------------------------
{
  const idx = Array.from({ length: 5000 }, (_, i) => i + 300);
  const folds = makeWalkForwardFolds(idx, { folds: 5, horizon: 48, initialTrainFrac: 0.4 });
  check("5 folds built", folds.length === 5);
  const ok = folds.every((f) => f.trainIdx.every((i) => i + 48 < f.testStart));
  check("embargo: every train index + 48 < testStart", ok);
  const expanding = folds.every((f, i) => i === 0 || f.trainIdx.length > folds[i - 1].trainIdx.length);
  check("expanding train windows", expanding);
}

// --- 8. FVG fill tracking --------------------------------------------------------
{
  const cs = [];
  for (let i = 0; i < 60; i++) cs.push(flat(i, 100));
  // Build a bullish FVG: c1 high 101, displacement, c3 low 103
  cs[20] = candle(20, 100, 101, 99, 100);
  cs[21] = candle(21, 100, 106, 100, 105);
  cs[22] = candle(22, 105, 107, 103, 106);
  cs[23] = candle(23, 106, 106.5, 104, 105); // touches FVG (low 104 <= 103? no: 104 > 103 -> no touch)... use 102.5
  cs[23] = candle(23, 106, 106.5, 102.5, 105); // low 102.5 <= fvg.high 103 -> touch, not fill (>101)
  cs[24] = candle(24, 105, 105.5, 100.5, 102); // low 100.5 <= fvg.low 101 -> filled
  const det = detectICT(cs, { swingN: 2, fvgMinAtr: 0.05 });
  const g = det.fvgs.find((x) => x.index === 22 && x.dir === "bull");
  check("FVG tracked", !!g);
  check("FVG touched at 23", g && g.touchedAt === 23, `got ${g?.touchedAt}`);
  check("FVG filled at 24", g && g.filledAt === 24, `got ${g?.filledAt}`);
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
