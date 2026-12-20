// US macro release calendar for the v4 news-exclusion test (gold).
//
// Sources / honesty labels:
//  - FOMC statement times: REAL scheduled meeting dates fetched from
//    federalreserve.gov/monetarypolicy/fomccalendars.htm on 2026-12-20
//    (statement released 14:00 America/New_York on the second meeting day).
//  - NFP (Employment Situation): RULE-BASED (first Friday of month, 08:30 NY).
//    BLS follows this rule with rare exceptions; bls.gov returned HTTP 403
//    from this VM, so exact dates could not be fetched. Labelled approximate.
//  - CPI: RULE-BASED APPROXIMATE (Wednesday closest to the 12th, 08:30 NY).
//    BLS/FRED calendars were unreachable from this VM (403 / timeouts).
//    Real CPI dates deviate by a few days from this rule, so CPI exclusion
//    uses a +/-1 day tolerance and is reported separately from the
//    exact-calendar (NFP+FOMC) exclusion.
//
// Exclusion rule: a gold trade is "news-exposed" if its entry candle
// interval [openTime, openTime+1h) overlaps [release-30min, release+30min).
// For CPI-approx releases the window is widened by +/-1 day (date tolerance).
// All times computed DST-aware via Intl America/New_York (same approach as
// engine/ict-xau.mjs nyLocal).

const nyFmt = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/New_York", hourCycle: "h23",
  year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit",
});

// UTC timestamp (ms) for a NY-local wall time. Iteratively resolves the UTC
// offset (EDT -4 / EST -5) so DST transitions are handled.
export function nyWallToUtc(year, month, day, hour, minute = 0) {
  let guess = Date.UTC(year, month - 1, day, hour, minute);
  for (let k = 0; k < 3; k++) {
    const parts = {};
    for (const p of nyFmt.formatToParts(new Date(guess))) parts[p.type] = p.value;
    const asUtc = Date.UTC(+parts.year, +parts.month - 1, +parts.day, +parts.hour % 24, +parts.minute);
    const target = Date.UTC(year, month - 1, day, hour, minute);
    const diff = target - asUtc;
    if (diff === 0) break;
    guess += diff;
  }
  return guess;
}

export function nyOffsetHoursAt(ts) {
  const parts = {};
  for (const p of nyFmt.formatToParts(new Date(ts))) parts[p.type] = p.value;
  let d = (+parts.hour % 24) - new Date(ts).getUTCHours();
  if (d > 12) d -= 24;
  if (d < -12) d += 24;
  return d;
}

// FOMC meeting second days (statement day), fetched from federalreserve.gov.
export const FOMC_STATEMENT_DAYS = {
  2025: [[1, 29], [3, 19], [5, 7], [6, 18], [7, 30], [9, 17], [10, 29], [12, 10]],
  2026: [[1, 28], [3, 18], [4, 29], [6, 17], [7, 29], [9, 16], [10, 28], [12, 9]],
};

export function firstFriday(year, month) {
  // month 1-12; returns day-of-month of the first Friday
  const dow = new Date(Date.UTC(year, month - 1, 1)).getUTCDay(); // 0 Sun .. 5 Fri
  return 1 + ((5 - dow + 7) % 7);
}

export function cpiApproxDay(year, month) {
  // Wednesday closest to the 12th (BLS CPI usually lands 10th-15th).
  const dow12 = new Date(Date.UTC(year, month - 1, 12)).getUTCDay(); // 3 = Wed
  let delta = 3 - dow12;
  if (delta > 3) delta -= 7;
  if (delta < -3) delta += 7;
  return 12 + delta;
}

// Build release list covering [fromYear..toYear]. Each release:
// { kind: "NFP"|"CPI"|"FOMC", ts (UTC ms of release instant), exact: bool,
//   toleranceMs: extra date-uncertainty widening applied to the window }
export function buildReleaseCalendar(fromYear = 2025, toYear = 2026) {
  const out = [];
  for (let y = fromYear; y <= toYear; y++) {
    for (let m = 1; m <= 12; m++) {
      out.push({ kind: "NFP", ts: nyWallToUtc(y, m, firstFriday(y, m), 8, 30), exact: false, rule: "first Friday 08:30 NY", toleranceMs: 0 });
      out.push({ kind: "CPI", ts: nyWallToUtc(y, m, cpiApproxDay(y, m), 8, 30), exact: false, rule: "Wed closest to 12th 08:30 NY (approx)", toleranceMs: 24 * 3600000 });
    }
    for (const [m, d] of FOMC_STATEMENT_DAYS[y] || []) {
      out.push({ kind: "FOMC", ts: nyWallToUtc(y, m, d, 14, 0), exact: true, rule: "federalreserve.gov schedule 14:00 NY", toleranceMs: 0 });
    }
  }
  return out.sort((a, b) => a.ts - b.ts);
}

const HALF_HOUR = 30 * 60000;

// Is an entry candle [openTime, openTime+candleMs) news-exposed?
// kinds: subset of ["NFP","CPI","FOMC"] to consider.
export function isNewsExposed(entryOpenTime, releases, { candleMs = 3600000, kinds = ["NFP", "CPI", "FOMC"], windowMs = HALF_HOUR } = {}) {
  const start = entryOpenTime, end = entryOpenTime + candleMs;
  for (const r of releases) {
    if (!kinds.includes(r.kind)) continue;
    const w0 = r.ts - windowMs - (r.toleranceMs || 0);
    const w1 = r.ts + windowMs + (r.toleranceMs || 0);
    if (start < w1 && end > w0) return { exposed: true, release: r };
  }
  return { exposed: false, release: null };
}
