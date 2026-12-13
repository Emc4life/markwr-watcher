// Unit tests for the 7-minute conditional lock and flip-minute
// reconstruction. Run: npx tsx scripts/test-lock.ts
import assert from "node:assert";
import {
  decideLock,
  HARD_CALL_ELAPSED_SEC,
  LOCK_FLIP_RISK_THRESHOLD,
  sharedScorecardLine,
  type SharedStats,
} from "../src/learning-core.js";
import { reconstructFormingCandle } from "../api/lib/candle-history.js";
import {
  aggregateStats,
  emptyState,
  flipMinuteFromHistory,
} from "../api/lib/shared-learning.js";
import type { KalshiSignal } from "../src/analysis.js";

// --- Lock decision boundaries -------------------------------------------
assert.equal(HARD_CALL_ELAPSED_SEC, 420);
assert.equal(LOCK_FLIP_RISK_THRESHOLD, 40);
assert.equal(decideLock(0, 0), "pending");
assert.equal(decideLock(419, 0), "pending", "419s is still the lean");
assert.equal(decideLock(419, 99), "pending");
assert.equal(decideLock(420, 39), "locked", "flipRisk 39 locks");
assert.equal(decideLock(420, 40), "sat-out", "flipRisk 40 does not lock");
assert.equal(decideLock(420, 0), "locked");
assert.equal(decideLock(899, 99), "sat-out");
console.log("lock boundaries ok");

// --- Forming-candle reconstruction at the 7-minute mark ------------------
const w = 1_700_000_100; // aligned to 900
assert.equal(w % 900, 0);
const bars = Array.from({ length: 15 }, (_, i) => ({
  t: w + i * 60,
  o: 100 + i,
  h: 101 + i,
  l: 99 + i,
  c: 100.5 + i,
  v: 10,
}));
const at7 = reconstructFormingCandle(bars, w, 100, 420);
assert.ok(at7, "7-minute reconstruction succeeds with full bars");
assert.equal(at7.c, 106.5, "close is the 7th minute bar's close");
assert.equal(at7.h, 107);
assert.equal(
  reconstructFormingCandle(bars.slice(0, 3), w, 100, 420),
  null,
  "too-thin bars are refused, not guessed",
);
assert.equal(
  reconstructFormingCandle(bars.slice(5), w, 100, 420),
  null,
  "missing first minutes are refused",
);
console.log("forming candle ok");

// --- Flip-minute reconstruction (synthetic) -------------------------------
// Prior candles: gentle uptrend. Window bars keep rising, but the
// Kalshi Yes movement turns down at minute 12 — direction follows
// Kalshi, so the reconstructed flip minute must be 12.
const prior = Array.from({ length: 60 }, (_, i) => {
  const base = 90 + i * 0.15;
  return {
    t: w - (60 - i) * 900,
    o: base,
    h: base + 0.4,
    l: base - 0.4,
    c: base + 0.15,
    v: 100,
  };
});
const closed = { t: w, o: 100, h: 115, l: 99, c: 114.5, v: 100 };
const sig = (trend: "up" | "down"): KalshiSignal => ({
  yesPrice: trend === "up" ? 65 : 35,
  yesStart: 50,
  yesChange: trend === "up" ? 15 : -15,
  yesTrend: trend,
});
const signals = new Map<number, KalshiSignal | null>();
for (let minute = 1; minute <= 15; minute++) {
  signals.set(minute, sig(minute >= 12 ? "down" : "up"));
}
const flip = flipMinuteFromHistory({
  windowStart: w,
  priorCandles: prior,
  closedCandle: closed,
  bars,
  signals,
  hasContract: true,
  lockedDir: "up",
  lockElapsedSec: 420,
});
assert.equal(flip, 12, `expected flip at minute 12, got ${flip}`);

// No flip when Kalshi keeps rising.
const signalsUp = new Map<number, KalshiSignal | null>();
for (let minute = 1; minute <= 15; minute++) signalsUp.set(minute, sig("up"));
assert.equal(
  flipMinuteFromHistory({
    windowStart: w,
    priorCandles: prior,
    closedCandle: closed,
    bars,
    signals: signalsUp,
    hasContract: true,
    lockedDir: "up",
    lockElapsedSec: 420,
  }),
  null,
);

// Missing signal minutes are skipped, never guessed: with minutes
// 8-14 missing and only the close showing down, flip reports 15.
const signalsGap = new Map<number, KalshiSignal | null>();
for (let minute = 1; minute <= 15; minute++) {
  signalsGap.set(minute, minute === 15 ? sig("down") : null);
}
assert.equal(
  flipMinuteFromHistory({
    windowStart: w,
    priorCandles: prior,
    closedCandle: closed,
    bars,
    signals: signalsGap,
    hasContract: true,
    lockedDir: "up",
    lockElapsedSec: 420,
  }),
  15,
);
console.log("flip minute ok");

// --- Sat-out counting in shared stats --------------------------------------
const state = emptyState();
state.satOutCount = 3;
state.satOutByMarket = { "BTC-USD": 2, "ETH-USD": 1 };
state.satOutRecent = [
  { s: "BTC-USD", w: w - 900, flipRisk: 55 },
  { s: "BTC-USD", w: w - 1800, flipRisk: 61 },
  { s: "ETH-USD", w: w - 900, flipRisk: 44 },
];
state.outcomes = [
  {
    s: "BTC-USD",
    w: w - 2700,
    first: "up",
    final: "down",
    conf: "Strong",
    flip: "low",
    flips: 1,
    flipAtMin: 12,
    out: "down",
  },
];
const stats = aggregateStats(state) as SharedStats;
assert.equal(stats.satOut, 3);
assert.equal(stats.perMarketSatOut?.["BTC-USD"], 2);
assert.equal(stats.satOutRecent?.["BTC-USD"]?.length, 2);
assert.equal(stats.recent?.["BTC-USD"]?.[0]?.flipAtMin, 12);
const line = sharedScorecardLine(stats);
assert.ok(line?.includes("locked call"), line ?? "");
assert.ok(line?.includes("sat out 3 windows"), line ?? "");
console.log("sat-out stats ok:", line);

console.log("ALL LOCK TESTS PASSED");
