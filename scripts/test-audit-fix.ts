// Audit findings 1+2 tests (2026-12-15): edge final direction
// recomputed at close, legacy tautological rows excluded from
// held/flipped, payload rounding/trimming.
// Run: npx tsx scripts/test-audit-fix.ts
import {
  holdStats,
  isFinalKnown,
  scorecardLine,
  sharedScorecardLine,
  type SharedStats,
  type WindowOutcome,
} from "../src/learning-core";
import { analyze, type KalshiSignal } from "../src/analysis";
import {
  aggregateStats,
  edgeFinalFromHistory,
  emptyState,
  finalizeEdgePending,
  type EdgePending,
} from "../api/lib/shared-learning";
import {
  MARKETS_WIRE_CANDLES,
  roundSig6,
  trimCandles,
} from "../src/payload";

let failures = 0;
function check(name: string, cond: boolean, extra = "") {
  if (!cond) {
    failures += 1;
    console.error(`FAIL ${name} ${extra}`);
  } else {
    console.log(`ok   ${name}`);
  }
}

const W = 1797206400; // a 15-minute boundary
const prior = Array.from({ length: 40 }, (_, i) => ({
  t: W - (40 - i) * 900,
  o: 100,
  h: 101,
  l: 99,
  c: 100,
  v: 10,
}));
const closed = { t: W, o: 100, h: 101, l: 99, c: 100.5, v: 10 };
const bars = Array.from({ length: 15 }, (_, i) => ({
  t: W + i * 60,
  o: 100,
  h: 100.6,
  l: 99.8,
  c: 100.4,
  v: 5,
}));
const signal = (yesPrice: number): KalshiSignal => ({
  yesPrice,
  yesStart: 50,
  yesChange: yesPrice - 50,
  yesTrend: yesPrice >= 51 ? "up" : yesPrice <= 49 ? "down" : "flat",
  yesBid: yesPrice - 1,
  yesAsk: yesPrice + 1,
  yesSpread: 2,
  yesVolume: 10000,
  yesPriceSource: "midpoint",
});
function signalsMap(
  fn: (minute: number) => number | null,
): Map<number, KalshiSignal | null> {
  const m = new Map<number, KalshiSignal | null>();
  for (let minute = 1; minute <= 15; minute++) {
    const y = fn(minute);
    m.set(minute, y == null ? null : signal(y));
  }
  return m;
}

// --- Final recomputed: call UP, market collapses at minute 10 ---
const flipped = edgeFinalFromHistory({
  windowStart: W,
  priorCandles: prior,
  closedCandle: closed,
  bars,
  signals: signalsMap((min) => (min < 10 ? 80 : 20)),
  hasContract: true,
  callDir: "up",
  edgeMinute: 3,
});
check("final recomputed DOWN", flipped?.final === "down", JSON.stringify(flipped));
check("flips counted 1", flipped?.flips === 1);
check("flipAtMin 10", flipped?.flipAtMin === 10);

// --- Flip and flip back: final UP, 2 flips ---
const flipBack = edgeFinalFromHistory({
  windowStart: W,
  priorCandles: prior,
  closedCandle: closed,
  bars,
  signals: signalsMap((min) => (min >= 10 && min <= 12 ? 20 : 80)),
  hasContract: true,
  callDir: "up",
  edgeMinute: 3,
});
check("flip-back final UP", flipBack?.final === "up");
check("flip-back flips 2", flipBack?.flips === 2);
check("flip-back flipAtMin 10", flipBack?.flipAtMin === 10);

// --- Held all the way ---
const held = edgeFinalFromHistory({
  windowStart: W,
  priorCandles: prior,
  closedCandle: closed,
  bars,
  signals: signalsMap(() => 80),
  hasContract: true,
  callDir: "up",
  edgeMinute: 3,
});
check("held final UP flips 0", held?.final === "up" && held?.flips === 0 && held?.flipAtMin === null);

// --- Missing close signal: unknown, never guessed ---
const unknown = edgeFinalFromHistory({
  windowStart: W,
  priorCandles: prior,
  closedCandle: closed,
  bars,
  signals: signalsMap((min) => (min === 15 ? null : 80)),
  hasContract: true,
  callDir: "up",
  edgeMinute: 3,
});
check("missing close signal -> null", unknown === null);

// --- finalizeEdgePending with injected resolver ---
async function finalizeCase(
  resolverResult: { final: "up" | "down"; flips: number; flipAtMin: number | null } | null,
) {
  const state = emptyState();
  const entry: EdgePending = {
    s: "BTC-USD",
    w: W,
    dir: "up",
    minute: 3,
    modelProbUp: 74,
    marketProbUp: 66,
    ask: 66,
    edgeAfterFeesPts: 2.4,
    conf: "Medium",
    flipRisk: 30,
    feeMultiplier: 1,
    ticker: "KXBTC15M-TEST",
  };
  state.edgePending = { [`BTC-USD:${W}`]: entry };
  const notes: Array<{ symbol: string; note: string }> = [];
  const done = await finalizeEdgePending(
    state,
    "BTC-USD",
    [...prior, closed],
    W + 900,
    notes,
    async () => resolverResult,
  );
  return { state, done };
}
const fin1 = await finalizeCase({ final: "down", flips: 1, flipAtMin: 10 });
check("finalize done 1", fin1.done === 1);
check(
  "outcome final DOWN known",
  fin1.state.outcomes[0]?.final === "down" &&
    fin1.state.outcomes[0]?.finalKnown === true &&
    fin1.state.outcomes[0]?.flips === 1 &&
    fin1.state.outcomes[0]?.flipAtMin === 10,
);
check(
  "paper P&L still honest (win: out up)",
  (fin1.state.edgeCalls?.[0]?.pnlPts ?? 0) > 0,
);
const fin2 = await finalizeCase(null);
check(
  "unreconstructable final marked unknown",
  fin2.state.outcomes[0]?.finalKnown === false,
);

// --- Legacy tautological rows excluded from held/flipped ---
const legacyEdge: WindowOutcome = {
  s: "BTC-USD", w: W - 900, first: "up", final: "up", conf: "Weak",
  flip: "low", flips: 0, flipAtMin: null, out: "down", kind: "edge",
  edgeMinute: 3, ask: 66, pnlPts: -67.6,
};
const lockedRow: WindowOutcome = {
  s: "BTC-USD", w: W - 1800, first: "up", final: "down", conf: "Strong",
  flip: "low", flips: 1, flipAtMin: 12, out: "down",
};
const newEdge: WindowOutcome = {
  ...legacyEdge, w: W, final: "down", flips: 1, flipAtMin: 10,
  finalKnown: true, out: "up",
};
check("legacy edge final unknown", !isFinalKnown(legacyEdge));
check("locked final known", isFinalKnown(lockedRow));
check("new edge final known", isFinalKnown(newEdge));

const hs = holdStats({ outcomes: [legacyEdge, lockedRow, newEdge] });
check(
  "holdStats excludes legacy",
  hs.held === 0 && hs.total === 2 && hs.excluded === 1 && hs.finished === 3,
  JSON.stringify(hs),
);
const line = scorecardLine({ outcomes: [legacyEdge, lockedRow, newEdge] });
check(
  "scorecard line labels exclusion",
  line != null && line.includes("excluded from held/flipped") && line.includes("0 of 2"),
  line ?? "",
);

const aggState = emptyState();
aggState.outcomes = [legacyEdge, lockedRow, newEdge];
const agg = aggregateStats(aggState);
check(
  "aggregate held/heldTotal/heldExcluded",
  agg.held === 0 && agg.heldTotal === 2 && agg.heldExcluded === 1 && agg.total === 3,
  JSON.stringify({ held: agg.held, heldTotal: agg.heldTotal, heldExcluded: agg.heldExcluded }),
);
check(
  "aggregate accuracy still counts all rows",
  agg.accuracy.Weak.total === 2 && agg.accuracy.Strong.total === 1,
);
check(
  "recent carries finalKnown",
  agg.recent?.["BTC-USD"]?.[0]?.finalKnown === false &&
    agg.recent?.["BTC-USD"]?.[2]?.finalKnown === true,
);
const sharedLine = sharedScorecardLine(agg as SharedStats);
check(
  "shared line labels exclusion + transition",
  sharedLine != null &&
    sharedLine.includes("excluded from held/flipped") &&
    sharedLine.includes("not comparable"),
  sharedLine ?? "",
);

// --- Payload rounding/trimming ---
check("roundSig6 BTC", roundSig6(45783.62109375) === 45783.6);
check("roundSig6 XRP", roundSig6(0.782731234) === 0.782731);
check("roundSig6 zero/null", roundSig6(0) === 0 && roundSig6(null) === null);
const many = Array.from({ length: 120 }, (_, i) => ({
  t: W + i * 900,
  o: 45783.62109375,
  h: 45901.12345678,
  l: 45600.98765432,
  c: 45850.55555555,
  v: 123456.789,
}));
const trimmed = trimCandles(many, MARKETS_WIRE_CANDLES);
check("trim count 56", trimmed.length === 56);
check(
  "trim keeps newest",
  trimmed[trimmed.length - 1]?.t === many[many.length - 1]?.t,
);
const candleBytes17 = JSON.stringify(
  Array.from({ length: 17 }, () => trimmed),
).length;
check(
  // Worst case: every market priced like BTC. Live mixed-price
  // payload measured separately against the 80 KB total target.
  "17-market candle bytes (all BTC-priced worst case)",
  candleBytes17 < 72_000,
  String(candleBytes17),
);

// --- Trend math stable at 56 vs 120 candles ---
const trendCandles = Array.from({ length: 120 }, (_, i) => {
  const base = 100 + i * 0.35 + Math.sin(i / 5) * 1.2;
  return { t: W + i * 900, o: base, h: base + 0.8, l: base - 0.8, c: base + 0.2, v: 10 };
});
const a120 = analyze(trendCandles, signal(62), { secondsRemaining: 480 });
const a56 = analyze(trendCandles.slice(-56), signal(62), {
  secondsRemaining: 480,
});
check("analyze ready at 56", a56.ready);
check(
  "56 vs 120 direction same, score close",
  a56.direction === a120.direction &&
    Math.abs(a56.underlyingScore - a120.underlyingScore) < 0.05,
  `56=${a56.underlyingScore} 120=${a120.underlyingScore}`,
);

if (failures > 0) {
  console.error(`\n${failures} failure(s)`);
  process.exit(1);
}
console.log("\nall audit-fix tests passed");
