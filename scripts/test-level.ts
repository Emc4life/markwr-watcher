// Unit tests for the Kalshi Yes LEVEL model (switched 2026-12-13):
// market probability = Yes price, adjusted by a capped trend edge.
// Run: npx tsx scripts/test-level.ts
import assert from "node:assert";
import { analyze, type Candle, type KalshiSignal } from "../src/analysis.js";
import { signalFromCandles } from "../api/lib/kalshi-candles.js";

function candles(driftPerCandle: number, n = 80): Candle[] {
  const out: Candle[] = [];
  let price = 100;
  for (let i = 0; i < n; i++) {
    const o = price;
    const c = price + driftPerCandle;
    out.push({
      t: i * 900,
      o,
      h: Math.max(o, c) + 0.05,
      l: Math.min(o, c) - 0.05,
      c,
      v: null,
    });
    price = c;
  }
  return out;
}
const flat = candles(0);
const upTrend = candles(0.3);
const downTrend = candles(-0.3);

function sig(yesPrice: number, yesStart: number): KalshiSignal {
  const yesChange = yesPrice - yesStart;
  return {
    yesPrice,
    yesStart,
    yesChange,
    yesTrend: yesChange >= 1 ? "up" : yesChange <= -1 ? "down" : "flat",
  };
}

// 85¢ dipping to 80¢ still leans UP (level, not movement).
{
  const a = analyze(flat, sig(80, 85), { secondsRemaining: 480 });
  assert.equal(a.direction, "up");
  assert.equal(a.marketProbUp, 80);
  assert.ok(Math.abs(a.adjustedProbUp - 80) < 2, `adj ${a.adjustedProbUp}`);
  assert.ok(a.leanPct >= 78);
  console.log("85->80 leans UP ok", a.adjustedProbUp, a.leanPct);
}
// 30¢ rising to 35¢ leans DOWN.
{
  const a = analyze(flat, sig(35, 30), { secondsRemaining: 480 });
  assert.equal(a.direction, "down");
  assert.ok(a.leanPct >= 63);
  console.log("30->35 leans DOWN ok", a.adjustedProbUp, a.leanPct);
}
// 50¢ + strong uptrend leans UP via the edge.
{
  const a = analyze(upTrend, sig(50, 50), { secondsRemaining: 480 });
  assert.equal(a.direction, "up");
  assert.ok(a.trendEdgePts > 3, `edge ${a.trendEdgePts}`);
  assert.ok(a.adjustedProbUp > 53);
  console.log("50 + uptrend leans UP ok", a.trendEdgePts, a.adjustedProbUp);
}
// Edge cap: even a violent trend moves the read at most 10 points,
// and the adjusted probability clamps to [2, 98].
{
  const a = analyze(candles(2), sig(50, 50), { secondsRemaining: 480 });
  assert.ok(a.trendEdgePts <= 10, `edge ${a.trendEdgePts}`);
  const b = analyze(candles(2), sig(97, 90), { secondsRemaining: 480 });
  assert.ok(b.adjustedProbUp <= 98);
  const c = analyze(candles(-2), sig(3, 10), { secondsRemaining: 480 });
  assert.ok(c.adjustedProbUp >= 2);
  console.log("edge cap + clamp ok", a.trendEdgePts, b.adjustedProbUp, c.adjustedProbUp);
}
// Flip risk: low at 80¢ with 2 min left, high at 51¢ with 12 min left.
{
  const low = analyze(flat, sig(80, 78), { secondsRemaining: 120 });
  const high = analyze(flat, sig(51, 50), { secondsRemaining: 720 });
  assert.ok(low.flipRisk < 20, `low ${low.flipRisk}`);
  assert.ok(high.flipRisk >= 65, `high ${high.flipRisk}`);
  // At the lock check (8 min left): ~70% locks, ~60% sits out.
  const lock = analyze(flat, sig(70, 68), { secondsRemaining: 480 });
  const sit = analyze(flat, sig(60, 58), { secondsRemaining: 480 });
  assert.ok(lock.flipRisk < 40, `70% flipRisk ${lock.flipRisk}`);
  assert.ok(sit.flipRisk >= 40, `60% flipRisk ${sit.flipRisk}`);
  console.log("flipRisk ok", low.flipRisk, high.flipRisk, lock.flipRisk, sit.flipRisk);
}
// Confidence buckets from distance + agreement.
{
  const strong = analyze(upTrend, sig(80, 75), { secondsRemaining: 480 });
  assert.equal(strong.strengthLabel, "Strong");
  const weak = analyze(flat, sig(54, 53), { secondsRemaining: 480 });
  assert.equal(weak.strengthLabel, "Weak");
  console.log("buckets ok", strong.strengthLabel, weak.strengthLabel);
}
// No Kalshi price: trend-alone fallback, honestly null market prob.
{
  const a = analyze(upTrend, null, { secondsRemaining: 480 });
  assert.equal(a.marketProbUp, null);
  assert.equal(a.direction, "up");
  console.log("trend-only fallback ok", a.leanPct);
}
// Recorder reconstruction uses the Yes LEVEL at the mark:
// signalFromCandles over candles truncated at 7:00 yields yesPrice =
// last minute's price (the level then), whatever the start was.
{
  const mk = (endTs: number, close: string) => ({
    end_period_ts: endTs,
    price: { open_dollars: "0.85", close_dollars: close },
  });
  const cs = [mk(60, "0.84"), mk(120, "0.82"), mk(420, "0.80")];
  const s = signalFromCandles(cs);
  assert.ok(s);
  assert.equal(Math.round(s.yesPrice ?? 0), 80);
  assert.equal(Math.round(s.yesStart ?? 0), 85);
  const a = analyze(flat, s, { secondsRemaining: 480 });
  assert.equal(a.direction, "up", "level at mark decides, not the dip");
  console.log("recorder level-at-mark ok", s.yesPrice, s.yesStart);
}
console.log("ALL LEVEL TESTS PASSED");
