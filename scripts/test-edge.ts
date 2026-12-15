// Edge-only call rule tests: fee math, buffer, boundaries, DOWN
// side, no-ask fallback, paper P&L, summary aggregation.
// Run: npx tsx scripts/test-edge.ts
import {
  COMMODITY_DELAY_LABEL,
  COMMODITY_TRADING_MAX_AGE_SEC,
  EDGE_SAFETY_PTS,
  isDelayedCommodity,
  scoreboardLine,
  edgeSummary,
  evaluateEdge,
  kalshiFeePts,
  paperLine,
  paperPnlPts,
  type EdgeCallRecord,
} from "../src/learning-core";

let failures = 0;
function check(name: string, cond: boolean, extra = "") {
  if (!cond) {
    failures += 1;
    console.error(`FAIL ${name} ${extra}`);
  } else {
    console.log(`ok   ${name}`);
  }
}
const near = (a: number, b: number, eps = 1e-9) => Math.abs(a - b) <= eps;

// --- Fee math: 0.07*P*(1-P) dollars = 7*p*(1-p) points ---
check("fee at 50c = 1.75 pts", near(kalshiFeePts(50), 1.75));
check("fee at 0 = 0", kalshiFeePts(0) === 0);
check("fee at 100 = 0", kalshiFeePts(100) === 0);
check(
  "fee symmetric 20/80",
  near(kalshiFeePts(20), kalshiFeePts(80)),
);
check(
  "fee at 66c",
  near(kalshiFeePts(66), 7 * 0.66 * 0.34),
);
check("safety margin is 2", EDGE_SAFETY_PTS === 2);

// --- UP edge fires when model beats ask + fee + spread + safety ---
// bid 64 ask 66 spread 2, fee 1.5708, buffer 5.5708.
// model 74: raw edge 8, after buffer +2.4292 -> fires.
const up = evaluateEdge({ modelProbUp: 74, yesBid: 64, yesAsk: 66 });
check("UP edge fires", up != null && up.fires && up.dir === "up");
check("UP ask is YesAsk", up?.ask === 66);
check(
  "UP edge after fees",
  up != null && near(up.edgeAfterFeesPts, 74 - 66 - (7 * 0.66 * 0.34 + 2 + 2), 1e-9),
  String(up?.edgeAfterFeesPts),
);

// --- Boundary: exactly at buffer does NOT fire (strict >) ---
// bid 49 ask 50 spread 1 fee 1.75 buffer 4.75; model 54.75 raw 4.75.
const atBoundary = evaluateEdge({
  modelProbUp: 54.75,
  yesBid: 49,
  yesAsk: 50,
});
check(
  "exact boundary does not fire",
  atBoundary != null && !atBoundary.fires && near(atBoundary.edgeAfterFeesPts, 0),
);
const justOver = evaluateEdge({
  modelProbUp: 54.76,
  yesBid: 49,
  yesAsk: 50,
});
check("just over boundary fires", justOver?.fires === true);
const justUnder = evaluateEdge({
  modelProbUp: 54.74,
  yesBid: 49,
  yesAsk: 50,
});
check("just under boundary does not fire", justUnder?.fires === false);

// --- Typical window: model = midpoint + small trend -> no edge ---
// midpoint 50, model 53, ask 51: raw 2 < buffer 1.75+2+2=5.75.
const typical = evaluateEdge({ modelProbUp: 53, yesBid: 49, yesAsk: 51 });
check("typical small disagreement: no edge", typical?.fires === false);

// --- DOWN side: NoAsk = 100 - YesBid ---
// bid 34 ask 36 -> NoAsk 66, modelUp 26 -> modelDown 74, same math.
const down = evaluateEdge({ modelProbUp: 26, yesBid: 34, yesAsk: 36 });
check("DOWN edge fires", down != null && down.fires && down.dir === "down");
check("DOWN ask is 100-YesBid", down?.ask === 66);
check(
  "DOWN edge mirrors UP",
  down != null && up != null && near(down.edgeAfterFeesPts, up.edgeAfterFeesPts),
);

// --- No-ask / one-sided book fallback: null, never fires ---
check(
  "no bid -> null",
  evaluateEdge({ modelProbUp: 90, yesBid: 0, yesAsk: 50 }) === null,
);
check(
  "no ask -> null",
  evaluateEdge({ modelProbUp: 90, yesBid: 49, yesAsk: null }) === null,
);
check(
  "missing book -> null",
  evaluateEdge({ modelProbUp: 90, yesBid: undefined, yesAsk: undefined }) ===
    null,
);
check(
  "crossed book -> null",
  evaluateEdge({ modelProbUp: 90, yesBid: 60, yesAsk: 50 }) === null,
);

// --- Wide spread eats the edge ---
// bid 40 ask 60 spread 20: even model 74 cannot fire.
const wide = evaluateEdge({ modelProbUp: 74, yesBid: 40, yesAsk: 60 });
check("wide spread blocks edge", wide?.fires === false);

// --- Paper P&L ---
check(
  "paper win: 100 - ask - fee",
  near(paperPnlPts({ dir: "up", ask: 66, out: "up" }), 100 - 66 - 7 * 0.66 * 0.34),
);
check(
  "paper loss: -ask - fee",
  near(paperPnlPts({ dir: "up", ask: 66, out: "down" }), -66 - 7 * 0.66 * 0.34),
);
check(
  "paper DOWN win",
  near(paperPnlPts({ dir: "down", ask: 66, out: "down" }), 100 - 66 - 7 * 0.66 * 0.34),
);

// --- Summary + honest line ---
const rows: EdgeCallRecord[] = [
  { s: "BTC-USD", w: 900, dir: "up", minute: 3, modelProbUp: 74, marketProbUp: 65, ask: 66, edgeAfterFeesPts: 2.4, out: "up", pnlPts: 32.43 },
  { s: "BTC-USD", w: 1800, dir: "down", minute: 5, modelProbUp: 26, marketProbUp: 35, ask: 66, edgeAfterFeesPts: 2.4, out: "up", pnlPts: -67.57 },
  { s: "ETH-USD", w: 900, dir: "up", minute: 2, modelProbUp: 70, marketProbUp: 60, ask: 61, edgeAfterFeesPts: 1.2, out: "up", pnlPts: 37.34 },
];
const sum = edgeSummary(rows);
check("summary calls/wins", sum.calls === 3 && sum.wins === 2);
check("summary pnl", near(sum.pnlPts, 32.43 - 67.57 + 37.34, 1e-9));
check(
  "summary per market",
  sum.perMarket["BTC-USD"]?.calls === 2 &&
    sum.perMarket["ETH-USD"]?.wins === 1,
);
check(
  "paper line small sample honesty",
  paperLine({ edge: sum } as never).includes("small sample"),
);
check(
  "paper line empty state",
  paperLine(null).includes("no edge calls yet"),
);

// --- Delayed commodities: labeled, edge-blocked (2026-12-14) ---
check("commodity is delayed", isDelayedCommodity("commodity"));
check("crypto is not delayed", !isDelayedCommodity("crypto"));
check(
  "delay label wording",
  COMMODITY_DELAY_LABEL === "Delayed ~10 min",
);
check(
  "trading window covers the ~10-14 min delay",
  COMMODITY_TRADING_MAX_AGE_SEC >= 14 * 60 &&
    COMMODITY_TRADING_MAX_AGE_SEC <= 30 * 60,
);
check(
  "scoreboard line notes commodity exclusion",
  scoreboardLine({
    scoreboard: {
      since: "2026-12-13",
      n: 313,
      pending: 0,
      modelBrier: 0.159,
      marketBrier: 0.157,
      perMarket: {},
      calibration: [],
      modelVersions: ["edge-v1-2026-12-13"],
    },
  } as never).includes("Commodity windows are excluded since Dec 14, 2026"),
);

if (failures > 0) {
  console.error(`\n${failures} failure(s)`);
  process.exit(1);
}
console.log("\nAll edge tests passed.");
