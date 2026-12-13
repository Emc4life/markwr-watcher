// Unit tests for the Phase 2/3 safe batch (2026-12-13): midpoint
// pricing, thin-market rule, receipts line.
// Run: npx tsx scripts/test-phase23.ts
import assert from "node:assert";
import {
  minuteYes,
  signalFromCandles,
  yesPriceFromBook,
  type KalshiCandle,
} from "../api/lib/kalshi-candles.js";
import {
  receiptLine,
  thinReason,
  type SharedStats,
} from "../src/learning-core.js";

// --- Midpoint pricing ---------------------------------------------------
// Both sides real: midpoint wins over last trade.
{
  const r = yesPriceFromBook(0.64, 0.66, 0.8);
  assert.equal(r.price, 0.65);
  assert.equal(r.source, "midpoint");
}
// 0 bid = no bid: last trade fallback, labeled.
{
  const r = yesPriceFromBook(0, 0.66, 0.8);
  assert.equal(r.price, 0.8);
  assert.equal(r.source, "last");
}
// No book at all: last trade.
{
  const r = yesPriceFromBook(null, null, 0.42);
  assert.equal(r.price, 0.42);
  assert.equal(r.source, "last");
}
// Nothing usable.
{
  const r = yesPriceFromBook(0, null, 0);
  assert.equal(r.price, null);
  assert.equal(r.source, null);
}
// Crossed book (ask < bid) is not a real two-sided quote.
{
  const r = yesPriceFromBook(0.7, 0.6, 0.65);
  assert.equal(r.source, "last");
}
// minuteYes: midpoint at minute close beats last trade close.
{
  const c: KalshiCandle = {
    end_period_ts: 60,
    price: { close_dollars: "0.9000" },
    yes_bid: { close_dollars: "0.6000" },
    yes_ask: { close_dollars: "0.6400" },
  };
  assert.equal(minuteYes(c), 0.62);
}
// signalFromCandles carries spread + summed volume + source.
{
  const cs: KalshiCandle[] = [
    {
      end_period_ts: 60,
      volume_fp: "40.00",
      price: { open_dollars: "0.5000", close_dollars: "0.5100" },
      yes_bid: { close_dollars: "0.5000" },
      yes_ask: { close_dollars: "0.5200" },
    },
    {
      end_period_ts: 120,
      volume_fp: "35.00",
      price: { close_dollars: "0.9000" },
      yes_bid: { close_dollars: "0.5400" },
      yes_ask: { close_dollars: "0.5600" },
    },
  ];
  const sig = signalFromCandles(cs);
  assert.ok(Math.abs((sig?.yesPrice ?? 0) - 55) < 1e-9); // midpoint, not the 90¢ last trade
  assert.equal(sig?.yesPriceSource, "midpoint");
  assert.ok(Math.abs((sig?.yesSpread ?? 0) - 2) < 1e-9);
  assert.equal(sig?.yesVolume, 75);
}
console.log("midpoint pricing ok");

// --- Thin-market rule -----------------------------------------------------
assert.equal(thinReason(10, 5000), null); // spread at threshold: ok
assert.equal(thinReason(10.1, 5000), "spread");
assert.equal(thinReason(2, 100), null); // volume at threshold: ok
assert.equal(thinReason(2, 99), "volume");
assert.equal(thinReason(null, null), null); // unknown: not thin
assert.equal(thinReason(25, 5), "spread"); // spread named first
console.log("thin-market rule ok");

// --- Receipts -------------------------------------------------------------
function statsWith(
  buckets: Array<{ lo: number; n: number; actualFreq: number | null }>,
): SharedStats {
  return {
    ok: true,
    empty: false,
    updatedAt: null,
    total: 0,
    held: 0,
    perMarket: {},
    accuracy: {
      Weak: { right: 0, total: 0 },
      Medium: { right: 0, total: 0 },
      Strong: { right: 0, total: 0 },
    },
    scoreboard: {
      since: "2026-12-13",
      n: buckets.reduce((a, b) => a + b.n, 0),
      pending: 0,
      modelBrier: null,
      marketBrier: null,
      perMarket: {},
      calibration: Array.from({ length: 10 }, (_, i) => {
        const lo = i * 10;
        const b = buckets.find((x) => x.lo === lo);
        return {
          lo,
          hi: lo + 10,
          n: b?.n ?? 0,
          avgPredicted: b ? lo + 5 : null,
          actualFreq: b?.actualFreq ?? null,
        };
      }),
      modelVersions: [],
    },
  };
}
// Sufficient sample, UP lean.
{
  const r = receiptLine(
    statsWith([{ lo: 70, n: 40, actualFreq: 72.5 }]),
    "up",
    74,
  );
  assert.equal(r.sufficient, true);
  assert.match(r.text, /70–80% UP, it ended UP 73% of the time, out of 40/);
}
// DOWN lean reads the mirrored bucket (26% UP -> 20-30 bucket,
// ended DOWN = 100 - actualFreq).
{
  const r = receiptLine(
    statsWith([{ lo: 20, n: 50, actualFreq: 30 }]),
    "down",
    74,
  );
  assert.equal(r.sufficient, true);
  assert.match(r.text, /70–80% DOWN, it ended DOWN 70% of the time, out of 50/);
}
// Under 30: honest collecting line with count.
{
  const r = receiptLine(
    statsWith([{ lo: 70, n: 12, actualFreq: 75 }]),
    "up",
    74,
  );
  assert.equal(r.sufficient, false);
  assert.match(r.text, /still collecting/);
  assert.match(r.text, /\(12 so far\)/);
}
// No stats at all.
{
  const r = receiptLine(null, "up", 68);
  assert.equal(r.sufficient, false);
  assert.match(r.text, /60–70% UP/);
  assert.match(r.text, /\(0 so far\)/);
}
console.log("receipts ok");
console.log("phase23 tests ok");
