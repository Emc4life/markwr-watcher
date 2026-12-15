// Unit tests for the Phase-1 scoreboard: Brier math, calibration
// deciles, summary aggregation, footer wording, and pending-row
// finalization. Synthetic rows only — no live APIs.
// Run: npx tsx scripts/test-scoreboard.ts
import {
  brierScore,
  calibrationBuckets,
  scoreboardLine,
  scoreboardSummary,
  type ScoreboardRow,
  type SharedStats,
} from "../src/learning-core.js";
import {
  aggregateStats,
  emptyState,
  finalizeScoreboardPending,
  type TickNote,
} from "../api/lib/shared-learning.js";

let failures = 0;
function check(name: string, cond: boolean, detail = ""): void {
  if (cond) {
    console.log(`ok - ${name}`);
  } else {
    failures += 1;
    console.error(`FAIL - ${name} ${detail}`);
  }
}
function approx(a: number | null, b: number, eps = 1e-9): boolean {
  return a != null && Math.abs(a - b) < eps;
}

const row = (
  partial: Partial<ScoreboardRow> & Pick<ScoreboardRow, "out">,
): ScoreboardRow => ({
  s: "BTC-USD",
  w: 0,
  modelProbUp: 50,
  marketProbUp: 50,
  modelVersion: "level-v1-2026-12-13",
  decision: "locked",
  flipRisk: 10,
  ...partial,
});

// Brier: perfect, coin-flip, confidently wrong, empty.
check("brier empty is null", brierScore([]) === null);
check(
  "brier perfect = 0",
  approx(brierScore([{ probUp: 100, out: "up" }, { probUp: 0, out: "down" }]), 0),
);
check(
  "brier coin flip = 0.25",
  approx(brierScore([{ probUp: 50, out: "up" }, { probUp: 50, out: "down" }]), 0.25),
);
check(
  "brier confidently wrong = 1",
  approx(brierScore([{ probUp: 100, out: "down" }]), 1),
);

// Summary: model beats market on these two windows.
const rows: ScoreboardRow[] = [
  row({ w: 900, modelProbUp: 80, marketProbUp: 70, out: "up" }),
  row({ w: 1800, modelProbUp: 30, marketProbUp: 40, out: "down", decision: "sat-out" }),
  row({ s: "ETH-USD", w: 900, modelProbUp: 95, marketProbUp: 90, out: "up" }),
];
const sum = scoreboardSummary(rows, 2);
check("summary n", sum.n === 3);
check("summary pending", sum.pending === 2);
check("summary since", sum.since === "2026-12-13");
// model: (0.04 + 0.09 + 0.0025)/3 ; market: (0.09 + 0.16 + 0.01)/3
check("model brier", approx(sum.modelBrier, 0.1325 / 3, 1e-6), String(sum.modelBrier));
check("market brier", approx(sum.marketBrier, 0.26 / 3, 1e-6), String(sum.marketBrier));
check("per-market BTC n", sum.perMarket["BTC-USD"]?.n === 2);
check(
  "per-market BTC model brier",
  approx(sum.perMarket["BTC-USD"]?.modelBrier ?? null, 0.065),
);
check("model versions", sum.modelVersions.join() === "level-v1-2026-12-13");

// Calibration deciles, including the 90-100 top bucket edge.
const cal = calibrationBuckets([
  ...rows,
  row({ w: 2700, modelProbUp: 100, marketProbUp: 99, out: "down" }),
  row({ w: 3600, modelProbUp: 5, marketProbUp: 8, out: "down" }),
]);
check("calibration has 10 buckets", cal.length === 10);
const b80 = cal.find((b) => b.lo === 80);
check("80s bucket", b80?.n === 1 && approx(b80.avgPredicted, 80) && approx(b80.actualFreq, 100));
const b90 = cal.find((b) => b.lo === 90);
check(
  "90-100 bucket includes 95 and 100",
  b90?.n === 2 && approx(b90.avgPredicted, 97.5) && approx(b90.actualFreq, 50),
);
const b0 = cal.find((b) => b.lo === 0);
check("0-10 bucket", b0?.n === 1 && approx(b0.actualFreq, 0));
const b50 = cal.find((b) => b.lo === 50);
check("empty bucket nulls", b50?.n === 0 && b50.avgPredicted === null && b50.actualFreq === null);

// aggregateStats carries the scoreboard summary.
const state = emptyState();
state.scoreboard = rows;
state.scoreboardPending = {
  "BTC-USD:4500": {
    s: "BTC-USD", w: 4500, modelProbUp: 60, marketProbUp: 55,
    modelVersion: "level-v1-2026-12-13", decision: "locked", flipRisk: 20,
  },
};
const stats = aggregateStats(state);
check("aggregate scoreboard n", stats.scoreboard?.n === 3);
check("aggregate scoreboard pending", stats.scoreboard?.pending === 1);

// Footer wording: empty, early, and established states.
const mkStats = (sb: SharedStats["scoreboard"]): SharedStats => ({
  ok: true, empty: false, updatedAt: null, total: 0, held: 0,
  perMarket: {}, accuracy: { Weak: { right: 0, total: 0 }, Medium: { right: 0, total: 0 }, Strong: { right: 0, total: 0 } },
  scoreboard: sb,
});
check(
  "line empty is honest",
  scoreboardLine(null).includes("Not enough finished windows yet"),
);
check(
  "line early shows numbers + caveat",
  scoreboardLine(mkStats(sum)).includes("us 0.044, market 0.087, over 3 finished windows") &&
    scoreboardLine(mkStats(sum)).includes("Still early"),
);
const big = scoreboardSummary(
  Array.from({ length: 150 }, (_, i) =>
    row({ w: i * 900, modelProbUp: 70, marketProbUp: 65, out: i % 3 === 0 ? "down" : "up" }),
  ),
  0,
);
check(
  "line established drops caveat",
  !scoreboardLine(mkStats(big)).includes("Still early") &&
    scoreboardLine(mkStats(big)).includes("over 150 finished windows"),
);

// Finalize pending: close, tie drop, missing-candle keep-then-drop.
const st2 = emptyState();
st2.scoreboardPending = {
  "BTC-USD:900": { s: "BTC-USD", w: 900, modelProbUp: 80, marketProbUp: 70, modelVersion: "v", decision: "locked", flipRisk: 5 },
  "BTC-USD:1800": { s: "BTC-USD", w: 1800, modelProbUp: 40, marketProbUp: 45, modelVersion: "v", decision: "sat-out", flipRisk: 60 },
  "BTC-USD:2700": { s: "BTC-USD", w: 2700, modelProbUp: 55, marketProbUp: 52, modelVersion: "v", decision: "locked", flipRisk: 30 },
  "ETH-USD:900": { s: "ETH-USD", w: 900, modelProbUp: 60, marketProbUp: 58, modelVersion: "v", decision: "locked", flipRisk: 20 },
};
const notes: TickNote[] = [];
const candles = [
  { t: 900, o: 100, c: 101 }, // up
  { t: 1800, o: 100, c: 100 }, // tie -> dropped
  // 2700 missing
];
let done = finalizeScoreboardPending(st2, "BTC-USD", candles, 3600, notes);
check("finalize completes 1", done === 1);
check("finalize row outcome up", st2.scoreboard?.[0]?.out === "up");
check("finalize keeps other market pending", !!st2.scoreboardPending?.["ETH-USD:900"]);
check("finalize keeps missing-candle pending (feed lag)", !!st2.scoreboardPending?.["BTC-USD:2700"]);
check("finalize dropped tie", !st2.scoreboardPending?.["BTC-USD:1800"]);
// An hour past close with still no candle: give up, no invented row.
done = finalizeScoreboardPending(st2, "BTC-USD", candles, 2700 + 900 + 3601, notes);
check("finalize drops stale missing", done === 0 && !st2.scoreboardPending?.["BTC-USD:2700"] && st2.scoreboard?.length === 1);
// Not yet closed: untouched.
done = finalizeScoreboardPending(st2, "ETH-USD", [{ t: 900, o: 1, c: 2 }], 1000, notes);
check("finalize waits for close", done === 0 && !!st2.scoreboardPending?.["ETH-USD:900"]);

if (failures > 0) {
  console.error(`${failures} failure(s)`);
  process.exit(1);
}
console.log("all scoreboard tests passed");
