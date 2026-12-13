// Golden-window regression tests: saved REAL past windows (Yahoo
// 15m candles + 1m bars captured 2026-12-13) with known analyze()
// answers at the 7-minute check. A model tweak that changes these
// numbers must do so on purpose and update the expectations here.
//
// Note: the Kalshi signal in the fixture is a fixed input, not
// captured live — Kalshi returned HTTP 429 during capture (the
// backfill research was running). Full candlestick fixtures are a
// follow-up; the candle history and outcomes are real.
// Run: npx tsx scripts/test-golden.ts
import assert from "node:assert";
import { readFileSync } from "node:fs";
import { analyze, type Candle, type KalshiSignal } from "../src/analysis.js";
import { decideLock } from "../src/learning-core.js";

interface GoldenWindow {
  symbol: string;
  windowStart: number;
  priorCandles: Candle[];
  formingCandle: Candle;
  kalshiSignal: KalshiSignal;
  outcome: "up" | "down";
}

const fx = JSON.parse(
  readFileSync(
    new URL("./fixtures/golden-windows.json", import.meta.url),
    "utf8",
  ),
) as { windows: GoldenWindow[] };

assert.ok(fx.windows.length >= 2, "at least two golden windows");

// Known answers at capture time (2026-12-13, level-v1 model).
const expected: Record<
  string,
  { direction: string; leanPct: number; flipRisk: number; label: string }
> = {
  "BTC-USD:1797172200": { direction: "up", leanPct: 62, flipRisk: 51, label: "Weak" },
  "BTC-USD:1797173100": { direction: "up", leanPct: 62, flipRisk: 50, label: "Weak" },
  "ETH-USD:1797172200": { direction: "up", leanPct: 66, flipRisk: 38, label: "Medium" },
  "ETH-USD:1797173100": { direction: "up", leanPct: 65, flipRisk: 36, label: "Medium" },
};

for (const w of fx.windows) {
  const key = `${w.symbol}:${w.windowStart}`;
  const exp = expected[key];
  assert.ok(exp, `expectation recorded for ${key}`);
  const a = analyze([...w.priorCandles, w.formingCandle], w.kalshiSignal, {
    secondsRemaining: 480,
  });
  assert.equal(a.ready, true, key);
  assert.equal(a.direction, exp.direction, key);
  assert.equal(a.leanPct, exp.leanPct, key);
  assert.equal(a.flipRisk, exp.flipRisk, key);
  assert.equal(a.strengthLabel, exp.label, key);
  // Lock decision consistency: flip risk under 40 locks.
  assert.equal(
    decideLock(420, a.flipRisk),
    a.flipRisk < 40 ? "locked" : "sat-out",
    key,
  );
  console.log(
    `golden ${key}: ${a.direction} ${a.leanPct}% flipRisk ${a.flipRisk} (actual outcome ${w.outcome}) ok`,
  );
}
console.log("golden tests ok");
