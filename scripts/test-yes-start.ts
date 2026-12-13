// Regression tests for true window-start Yes price (yesStart).
// Bug: /api/markets used to return a fresh contract with
// yesStart = live price, so opening/reloading mid-window erased
// all earlier Kalshi movement and the call could point opposite
// to the market. Run: npx tsx scripts/test-yes-start.ts
import assert from "node:assert";
import {
  signalFromCandles,
  yesStartFromCandles,
  type KalshiCandle,
} from "../api/lib/kalshi-candles.js";
import type { KalshiContract } from "../src/api.js";
import { withYesHistory } from "../src/kalshi.js";

const W = 1_700_000_100; // window start, aligned to 900
assert.equal(W % 900, 0);

function contract(p: Partial<KalshiContract>): KalshiContract {
  return {
    ticker: "KXBTC15M-TEST",
    targetPrice: 100000,
    yesPrice: 50,
    yesBid: 49,
    yesAsk: 51,
    openTime: W,
    closeTime: W + 900,
    direction: null,
    volume: 1000,
    stale: false,
    yesStart: null,
    yesChange: null,
    yesTrend: null,
    yesHistory: [],
    ...p,
  };
}

// --- Mid-window first load: movement from window start, not page load ---
// Page opened 10 minutes in; Yes fell 62¢ → 30¢ over the window.
const mid = withYesHistory(
  null,
  contract({ yesPrice: 30, yesStart: 62 }),
  W + 600,
);
assert.equal(mid.yesStart, 62);
assert.equal(mid.yesStartExact, true);
assert.equal(mid.yesChange, -32);
assert.equal(mid.yesTrend, "down");
assert.equal(mid.direction, "down", "falling Yes points DOWN on first load");

// Rising case, also first load mid-window.
const midUp = withYesHistory(
  null,
  contract({ yesPrice: 71, yesStart: 44 }),
  W + 600,
);
assert.equal(midUp.yesChange, 27);
assert.equal(midUp.direction, "up");

// Server yesStart wins over earlier client samples (e.g. samples
// gathered before the candlesticks became available).
const sampled = withYesHistory(
  null,
  contract({ yesPrice: 40, yesStart: null }),
  W + 300,
);
const corrected = withYesHistory(
  sampled,
  contract({ yesPrice: 30, yesStart: 62 }),
  W + 310,
);
assert.equal(corrected.yesStart, 62);
assert.equal(corrected.yesChange, -32);
assert.equal(corrected.direction, "down");
// Samples still tracked for the chance line.
assert.equal(corrected.yesHistory.length, 2);

// --- Fallback: no server yesStart → client-tracked movement ---
const fb1 = withYesHistory(
  null,
  contract({ yesPrice: 40, yesStart: null }),
  W + 300,
);
assert.equal(fb1.yesStart, 40);
assert.equal(fb1.yesStartExact, false);
assert.equal(fb1.yesTrend, "flat");
// Direction is the market side from the Yes LEVEL (40¢ = DOWN),
// even when movement is flat (level model, 2026-12-13).
assert.equal(fb1.direction, "down");
const fb2 = withYesHistory(
  fb1,
  contract({ yesPrice: 35, yesStart: null }),
  W + 310,
);
assert.equal(fb2.yesStart, 40);
assert.equal(fb2.yesChange, -5);
assert.equal(fb2.direction, "down");

// ±1¢ flat threshold unchanged.
const flat = withYesHistory(
  null,
  contract({ yesPrice: 50.5, yesStart: 50 }),
  W + 600,
);
assert.equal(flat.yesTrend, "flat");
assert.equal(flat.direction, "up"); // 50.5¢ level = market leans UP

// --- Shared window-start definition (recorder + live feed) ---
const candles: KalshiCandle[] = [
  {
    end_period_ts: W + 60,
    price: { open_dollars: "0.6200", close_dollars: "0.5800" },
  },
  { end_period_ts: W + 120, price: { close_dollars: "0.3000" } },
];
assert.equal(yesStartFromCandles(candles), 62, "first minute's open");
const sig = signalFromCandles(candles);
assert.equal(sig?.yesStart, 62);
assert.equal(sig?.yesPrice, 30);
assert.equal(sig?.yesChange, -32);
assert.equal(sig?.yesTrend, "down");

// No open price → first minute's computed price (close, then
// previous, then bid/ask midpoint).
assert.equal(
  yesStartFromCandles([
    { end_period_ts: W + 60, price: { close_dollars: "0.4500" } },
  ]),
  45,
);
assert.ok(
  Math.abs(
    (yesStartFromCandles([
      {
        end_period_ts: W + 60,
        yes_bid: { close_dollars: "0.4000" },
        yes_ask: { close_dollars: "0.4400" },
      },
    ]) ?? 0) - 42,
  ) < 1e-9,
);
assert.equal(yesStartFromCandles([]), null);
assert.equal(yesStartFromCandles([{ end_period_ts: W + 60 }]), null);

console.log("yes-start tests ok");
