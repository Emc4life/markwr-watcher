// Pure learning helpers shared by the browser and the serverless
// recorder. No React, no browser APIs at module scope — the
// serverless functions import this file directly, and src/learning.ts
// (on-device learning) re-exports these for the client.
//
// The trend math in analysis.ts never changes. Learning only affects
// what is DISPLAYED: hold lines and accuracy notes, from windows
// that have finished.

import type { Candle, KalshiSignal } from "./analysis";
import type { MarketData } from "./api";

export const LEARNING_KEY = "mw-learning-v1";
export const MIN_SAMPLES = 3;

export type CallDir = "up" | "down";
export type StrengthBucket = "Weak" | "Medium" | "Strong";
export type FlipBucket = "low" | "medium" | "high";

export interface WindowOutcome {
  s: string; // market symbol
  w: number; // window start, epoch seconds
  first: CallDir; // call direction (edge call, or legacy locked call)
  final: CallDir; // call direction at the close
  conf: StrengthBucket; // confidence bucket at the call
  flip: FlipBucket; // flip-risk bucket at the call
  flips: number; // confirmed flips after the call (legacy locked era)
  flipAtMin?: number | null;
  // Whether `final` was honestly recomputed/observed at the close.
  // Edge rows recorded before 2026-12-15 wrote final = call direction
  // by construction (the audit honesty bug); they carry no marker
  // and are excluded from held/flipped counts. Legacy locked rows
  // (no kind) recomputed final at close, so absence means known.
  finalKnown?: boolean;
  out: CallDir; // actual outcome: closed candle's close vs its open
  // Edge-era fields (absent on legacy locked-call outcomes):
  kind?: "edge" | "locked";
  edgeMinute?: number; // minute into the window the edge rule fired
  ask?: number; // price paid on paper, cents
  pnlPts?: number; // paper P&L per contract, points, after fees
}

export interface SatOutWindow {
  s: string;
  w: number;
  flipRisk: number; // flip risk at the 7-minute lock check
  reason?: "flip" | "thin"; // why no call; absent = flip risk (older rows)
}

export interface LearningState {
  outcomes: WindowOutcome[];
  satOuts?: SatOutWindow[];
}

/** Edge-era call state for one market's current window. */
export type CallStatus = "watching" | "edge";

export interface ConfirmedCall {
  status: CallStatus;
  /** The recorded edge call, once the rule has fired this window. */
  edgeDir: CallDir | null;
  edgeElapsedSec: number | null; // when it fired, seconds into window
  edgeAsk: number | null; // cents paid on paper
  edgeAfterFeesPts: number | null; // edge left after fees+spread+safety
  modelProbUpAtCall: number | null;
  marketProbUpAtCall: number | null;
  conf: StrengthBucket | null;
  flipRiskAtCall: number | null;
  // Per-series fee multiplier at firing time; absent/null → 1.
  feeMultiplier?: number | null;
}

export function flipBucket(flipRisk: number): FlipBucket {
  return flipRisk >= 65 ? "high" : flipRisk >= 40 ? "medium" : "low";
}

/**
 * Seconds into the 15-minute window when the one-time lock check
 * happens: 7 minutes in. Before that the card shows a probability
 * lean. At the check, the call locks only when flip risk is below
 * LOCK_FLIP_RISK_THRESHOLD; otherwise there is no call that window
 * at all (the lean keeps showing to the close).
 */
export const HARD_CALL_ELAPSED_SEC = 420;
export const LOCK_FLIP_RISK_THRESHOLD = 40;

export function decideLock(
  elapsedSec: number,
  flipRisk: number,
): "pending" | "locked" | "sat-out" {
  if (elapsedSec < HARD_CALL_ELAPSED_SEC) return "pending";
  return flipRisk < LOCK_FLIP_RISK_THRESHOLD ? "locked" : "sat-out";
}

/** Legacy lock-era helper (tests/history only; edge calls replaced it). */
export function isCallLive(nowSec: number): boolean {
  const elapsed = nowSec - Math.floor(nowSec / 900) * 900;
  return elapsed >= HARD_CALL_ELAPSED_SEC && elapsed < 900;
}

/**
 * Fold the latest traded price into the forming 15-minute candle so
 * the chart moves with the feed between Yahoo's own candle updates.
 * If the trade time has rolled into the next 15-minute window, start
 * that candle.
 */
export function liveCandles(m: MarketData): Candle[] {
  const cs: Candle[] = m.candles.map((c) => ({ ...c }));
  if (m.price == null || m.marketTime == null || cs.length === 0) return cs;
  const price = m.price;
  const mt = m.marketTime;
  const lastC = cs[cs.length - 1];
  if (!lastC) return cs;
  if (mt >= lastC.t && mt < lastC.t + 900) {
    lastC.c = price;
    lastC.h = Math.max(lastC.h, price);
    lastC.l = Math.min(lastC.l, price);
  } else if (mt >= lastC.t + 900) {
    const t = Math.floor(mt / 900) * 900;
    cs.push({
      t,
      o: lastC.c,
      h: Math.max(lastC.c, price),
      l: Math.min(lastC.l, price),
      c: price,
      v: null,
    });
  }
  return cs;
}

/** Build the Kalshi signal the trend engine consumes from a market row. */
export function kalshiSignal(m: MarketData): KalshiSignal | null {
  const k = m.kalshi;
  if (!k) return null;
  return {
    yesPrice: k.yesPrice,
    yesStart: k.yesStart,
    yesChange: k.yesChange,
    yesTrend: k.yesTrend,
    yesBid: k.yesBid,
    yesAsk: k.yesAsk,
    yesSpread:
      k.yesBid != null && k.yesBid > 0 && k.yesAsk != null && k.yesAsk > 0
        ? k.yesAsk - k.yesBid
        : null,
    yesVolume: k.volume,
    yesPriceSource: k.yesPriceSource ?? null,
  };
}

// --- Thin markets ------------------------------------------------------
// A contract too thin to trust gets no call: a wide bid-ask spread
// means the "market probability" is mostly guesswork, and near-zero
// volume means almost nobody is actually betting. Thresholds:
// spread over 10¢, or fewer than 100 contracts traded this window
// (live crypto windows trade tens of thousands; 100 is a floor for
// "somebody is here", judged from minute 2 onward so the opening
// seconds don't read as thin).
export const THIN_SPREAD_CENTS = 10;
export const THIN_VOLUME_CONTRACTS = 100;

export function thinReason(
  spreadCents: number | null | undefined,
  volume: number | null | undefined,
): "spread" | "volume" | null {
  if (spreadCents != null && spreadCents > THIN_SPREAD_CENTS) {
    return "spread";
  }
  if (volume != null && volume < THIN_VOLUME_CONTRACTS) return "volume";
  return null;
}

// --- Stats, in plain words --------------------------------------------

export interface HoldStats {
  held: number;
  total: number; // rows whose final direction is honestly known
  excluded: number; // legacy edge rows with tautological final
  finished: number; // all finished rows, known + excluded
}

/** True when the row's final direction was recomputed at the close
 *  (locked era, and edge rows since the 2026-12-15 honesty fix). */
export function isFinalKnown(o: WindowOutcome): boolean {
  return o.kind !== "edge" || o.finalKnown === true;
}

export function holdStats(
  state: LearningState,
  symbol?: string,
): HoldStats {
  const list = symbol
    ? state.outcomes.filter((o) => o.s === symbol)
    : state.outcomes;
  const known = list.filter(isFinalKnown);
  const held = known.filter((o) => o.first === o.final).length;
  return {
    held,
    total: known.length,
    excluded: list.length - known.length,
    finished: list.length,
  };
}

/** "Calls like this one have held 8 times out of 10." — null until
 *  there are enough samples for the number to mean anything. */
export function holdLine(
  state: LearningState,
  symbol: string,
): string | null {
  const { held, total } = holdStats(state, symbol);
  if (total < MIN_SAMPLES) return null;
  return `Calls like this one have held ${held} time${held === 1 ? "" : "s"} out of ${total}.`;
}

/** Shown while a market has only 1–2 finished windows: the app is
 *  still learning and the numbers would be noise. */
export function learningNote(
  state: LearningState,
  symbol: string,
): string | null {
  const { total } = holdStats(state, symbol);
  if (total === 0 || total >= MIN_SAMPLES) return null;
  return "Still learning from past calls — check back after a few windows close.";
}

export interface BucketStats {
  right: number;
  total: number;
}

/** Of the finished locked windows where the call locked with this
 *  confidence, how many pointed the same way the price actually ended. */
export function accuracyByConfidence(
  state: LearningState,
  bucket: StrengthBucket,
): BucketStats {
  const list = state.outcomes.filter((o) => o.conf === bucket);
  const right = list.filter((o) => o.first === o.out).length;
  return { right, total: list.length };
}

/** Dashboard scorecard line — null until the first window finishes. */
export function scorecardLine(state: LearningState): string | null {
  const { held, total, excluded, finished } = holdStats(state);
  if (finished === 0) return null;
  const flipped = total - held;
  const satOut = state.satOuts?.length ?? 0;
  const heldPart =
    total > 0
      ? `${held} of ${total} with a known final direction held to the end, ${flipped} flipped`
      : "no calls with a known final direction yet";
  return `So far on this device: ${finished} call${finished === 1 ? "" : "s"} finished — ${heldPart}${excluded > 0 ? `; ${excluded} earlier edge call${excluded === 1 ? "" : "s"} excluded from held/flipped (their final direction was not recomputed before Dec 15, 2026)` : ""}${satOut > 0 ? `; we sat out ${satOut} window${satOut === 1 ? "" : "s"} for flip risk` : ""}. Note: eras — before Dec 13, 2026 calls followed the Yes price's movement; then level-based locked calls; since Dec 13, 2026 edge-only calls (speak only when our probability beats the ask by more than fees + spread + safety). The track record mixes eras during the transition.`;
}

// --- Shared (server-side) stats --------------------------------------
// The recorder watches every window on the server and writes outcomes
// to one shared store; /api/learning serves these aggregates. The
// frontend prefers them when they exist and falls back to the
// on-device numbers above when they don't.

export interface SharedStats {
  ok: boolean;
  empty: boolean;
  updatedAt: string | null;
  total: number;
  held: number;
  // Denominator for held: rows whose final direction was honestly
  // recomputed at the close. heldExcluded = legacy edge rows whose
  // final was written as the call direction (pre-2026-12-15) and
  // are excluded from held/flipped. Absent on older payloads.
  heldTotal?: number;
  heldExcluded?: number;
  perMarket: Record<string, { held: number; total: number }>;
  accuracy: Record<StrengthBucket, { right: number; total: number }>;
  // Detail-view extras (additive; older payloads may not carry them):
  // accuracy per market per confidence bucket, and each market's most
  // recent finished windows (newest last) for the Past Cycles table.
  perMarketAccuracy?: Record<
    string,
    Record<StrengthBucket, { right: number; total: number }>
  >;
  recent?: Record<
    string,
    Array<{
      w: number;
      first: CallDir;
      final: CallDir;
      conf: StrengthBucket;
      flips: number;
      flipAtMin?: number | null;
      finalKnown?: boolean;
      out: CallDir;
    }>
  >;
  // Windows sat out at the 7-minute lock check because flip risk
  // was 40 or higher. Hold/accuracy rates above describe locked
  // windows only.
  satOut?: number;
  perMarketSatOut?: Record<string, number>;
  satOutRecent?: Record<
    string,
    Array<{ w: number; flipRisk: number; reason?: "flip" | "thin" }>
  >;
  // Phase-1 scoreboard (additive; older payloads may not carry it):
  // our probability vs Kalshi's price at the 7-minute check,
  // Brier-scored over finished windows since 2026-12-13.
  scoreboard?: ScoreboardSummary;
  // Edge-era calls + paper trading (additive):
  edge?: EdgeSummary;
  noEdge?: number; // windows where the edge rule never fired
}

export interface EdgeCallRecord {
  s: string;
  w: number;
  dir: CallDir;
  minute: number; // minute into the window the rule fired
  modelProbUp: number;
  marketProbUp: number;
  ask: number; // cents
  edgeAfterFeesPts: number;
  out: CallDir;
  pnlPts: number; // per contract, after fees
}

export interface EdgeSummary {
  calls: number;
  wins: number;
  pnlPts: number; // cumulative paper P&L, points per contract summed
  perMarket: Record<
    string,
    { calls: number; wins: number; pnlPts: number }
  >;
  recent: Record<string, EdgeCallRecord[]>; // newest last, per market
}

/** Fetch the shared aggregates; null when the store is unconfigured,
 *  empty, or unreachable — the caller falls back to on-device stats. */
export async function fetchSharedStats(): Promise<SharedStats | null> {
  try {
    const res = await fetch("/api/learning", {
      headers: { Accept: "application/json" },
    });
    if (!res.ok) return null;
    const data: unknown = await res.json();
    if (!data || typeof data !== "object") return null;
    const d = data as Partial<SharedStats>;
    if (d.ok !== true || d.empty === true) return null;
    if (
      typeof d.total !== "number" ||
      typeof d.held !== "number" ||
      !d.perMarket ||
      typeof d.perMarket !== "object" ||
      !d.accuracy ||
      typeof d.accuracy !== "object"
    ) {
      return null;
    }
    return d as SharedStats;
  } catch {
    return null;
  }
}

/** Shared hold line — null until the shared store has enough samples
 *  for this market. */
export function sharedHoldLine(
  stats: SharedStats | null,
  symbol: string,
): string | null {
  if (!stats) return null;
  const s = stats.perMarket[symbol];
  if (!s || s.total < MIN_SAMPLES) return null;
  return `Calls like this one have held ${s.held} time${s.held === 1 ? "" : "s"} out of ${s.total} (from all devices).`;
}

/** Shared scorecard line — null until the shared store has any outcome. */
export function sharedScorecardLine(stats: SharedStats | null): string | null {
  if (!stats || stats.total === 0) return null;
  const heldTotal = stats.heldTotal ?? stats.total;
  const excluded = stats.heldExcluded ?? 0;
  const flipped = heldTotal - stats.held;
  const satOut = stats.satOut ?? 0;
  const heldPart =
    heldTotal > 0
      ? `${stats.held} of ${heldTotal} with a known final direction held to the end, ${flipped} flipped`
      : "no calls with a known final direction yet";
  return `Shared learning: ${stats.total} call${stats.total === 1 ? "" : "s"} finished — ${heldPart}${excluded > 0 ? `; ${excluded} earlier edge call${excluded === 1 ? "" : "s"} excluded from held/flipped (their final direction was not recomputed at the close before Dec 15, 2026, so held/flipped before that fix is not comparable — accuracy and paper P&L are unaffected)` : ""}${satOut > 0 ? `; we sat out ${satOut} window${satOut === 1 ? "" : "s"} for flip risk` : ""}. Note: eras — before Dec 13, 2026 calls followed the Yes price's movement; then level-based locked calls; since Dec 13, 2026 edge-only calls (speak only when our probability beats the ask by more than fees + spread + safety). The track record mixes eras during the transition.`;
}

/** Shared accuracy for one confidence bucket — null when no shared stats. */
export function sharedAccuracy(
  stats: SharedStats | null,
  bucket: StrengthBucket,
): BucketStats | null {
  if (!stats) return null;
  return stats.accuracy[bucket] ?? null;
}

// --- Scoreboard: our probability vs the market's, Brier-scored --------
// Phase 1 of the 2026-12-13 review: at each window's 7-minute lock
// check the recorder logs our model probability of UP and Kalshi's
// Yes price (the market's probability) at the same moment, locked or
// sat out, tagged with the model version; at the close it adds the
// outcome. Both numbers are Brier-scored over the same windows
// (mean squared error of the probability; lower is better, 0.25 is
// a coin flip). We only count as accurate if we beat the market's
// own number over hundreds of windows.

export interface ScoreboardRow {
  s: string; // market symbol
  w: number; // window start, epoch seconds
  modelProbUp: number; // our adjusted probability of UP at the check, percent 0..100
  marketProbUp: number; // Kalshi Yes price at the check, percent 0..100
  modelVersion: string;
  decision: "edge" | "no-edge" | "locked" | "sat-out"; // last two: legacy lock era
  flipRisk: number; // flip risk at the check
  out: CallDir; // actual outcome
}

export interface CalibrationBucket {
  lo: number; // decile lower bound, percent (0,10,...,90)
  hi: number; // decile upper bound, percent
  n: number;
  avgPredicted: number | null; // mean model probability in bucket, percent
  actualFreq: number | null; // share that actually ended UP, percent
}

export interface ScoreboardSummary {
  since: string; // ISO date scoreboard logging started
  n: number; // finished windows scored
  pending: number; // windows logged, awaiting close
  modelBrier: number | null; // lower is better
  marketBrier: number | null;
  perMarket: Record<
    string,
    { n: number; modelBrier: number; marketBrier: number }
  >;
  calibration: CalibrationBucket[]; // model probability deciles
  modelVersions: string[]; // versions present in scored rows
}

export const SCOREBOARD_SINCE = "2026-12-13";

const round2 = (x: number) => Math.round(x * 100) / 100;
const round6 = (x: number) => Math.round(x * 1e6) / 1e6;
const round6OrNull = (x: number | null) => (x == null ? null : round6(x));

/** Brier score of percent probabilities against outcomes; null when empty. */
export function brierScore(
  rows: Array<{ probUp: number; out: CallDir }>,
): number | null {
  if (rows.length === 0) return null;
  let sum = 0;
  for (const r of rows) {
    const p = Math.max(0, Math.min(100, r.probUp)) / 100;
    const y = r.out === "up" ? 1 : 0;
    sum += (p - y) * (p - y);
  }
  return sum / rows.length;
}

/** Model-probability deciles vs how often UP actually happened. */
export function calibrationBuckets(
  rows: ScoreboardRow[],
): CalibrationBucket[] {
  const buckets: CalibrationBucket[] = [];
  for (let lo = 0; lo < 100; lo += 10) {
    const inBucket = rows.filter((r) => {
      const p = Math.max(0, Math.min(100, r.modelProbUp));
      return lo === 90 ? p >= 90 : p >= lo && p < lo + 10;
    });
    buckets.push({
      lo,
      hi: lo + 10,
      n: inBucket.length,
      avgPredicted:
        inBucket.length > 0
          ? round2(
              inBucket.reduce((a, r) => a + r.modelProbUp, 0) /
                inBucket.length,
            )
          : null,
      actualFreq:
        inBucket.length > 0
          ? round2(
              (inBucket.filter((r) => r.out === "up").length /
                inBucket.length) *
                100,
            )
          : null,
    });
  }
  return buckets;
}

export function scoreboardSummary(
  rows: ScoreboardRow[],
  pending: number,
): ScoreboardSummary {
  const perMarket: ScoreboardSummary["perMarket"] = {};
  const byMarket = new Map<string, ScoreboardRow[]>();
  for (const r of rows) {
    const list = byMarket.get(r.s) ?? [];
    list.push(r);
    byMarket.set(r.s, list);
  }
  for (const [s, list] of byMarket) {
    perMarket[s] = {
      n: list.length,
      modelBrier: round6(
        brierScore(list.map((r) => ({ probUp: r.modelProbUp, out: r.out }))) ??
          0,
      ),
      marketBrier: round6(
        brierScore(
          list.map((r) => ({ probUp: r.marketProbUp, out: r.out })),
        ) ?? 0,
      ),
    };
  }
  return {
    since: SCOREBOARD_SINCE,
    n: rows.length,
    pending,
    modelBrier: round6OrNull(
      brierScore(rows.map((r) => ({ probUp: r.modelProbUp, out: r.out }))),
    ),
    marketBrier: round6OrNull(
      brierScore(rows.map((r) => ({ probUp: r.marketProbUp, out: r.out }))),
    ),
    perMarket,
    calibration: calibrationBuckets(rows),
    modelVersions: [...new Set(rows.map((r) => r.modelVersion))].sort(),
  };
}

/** Plain-words scoreboard line for the footer. Honest about sample
 *  size: Brier scores over a handful of windows are noise, and the
 *  line says so until hundreds have finished. */
export function scoreboardLine(stats: SharedStats | null): string {
  const sb = stats?.scoreboard;
  if (!sb || sb.n === 0) {
    const pending = sb?.pending ?? 0;
    return `Scoreboard since Dec 13, 2026: we now log our probability and Kalshi's price at every window's 7-minute check and score both against the result (Brier score — lower is better). Not enough finished windows yet${pending > 0 ? ` (${pending} in progress)` : ""} — check back after a few hundred.`;
  }
  const base = `Scoreboard since Dec 13, 2026: our probability vs Kalshi's price, Brier score (lower is better) — us ${(sb.modelBrier ?? 0).toFixed(3)}, market ${(sb.marketBrier ?? 0).toFixed(3)}, over ${sb.n} finished window${sb.n === 1 ? "" : "s"}.`;
  const note =
    " Commodity windows are excluded since Dec 14, 2026 — their price feed is delayed ~10 min, so no edge calls there (earlier rows include them).";
  return sb.n < 100
    ? `${base} Still early — this only means something after a few hundred windows.${note}`
    : `${base}${note}`;
}

/**
 * Receipts: how often reads in the current lean's decile actually
 * came true, from the scoreboard calibration buckets. Quoted only
 * with at least 30 finished windows in the bucket — below that the
 * honest line says we're still collecting, with the count so far.
 */
export const RECEIPT_MIN_N = 30;
export function receiptLine(
  stats: SharedStats | null,
  leanDir: "up" | "down",
  leanPct: number,
): { text: string; sufficient: boolean } {
  const lo = Math.min(90, Math.floor(leanPct / 10) * 10);
  const range = `${lo}–${lo + 10}%`;
  const side = leanDir === "up" ? "UP" : "DOWN";
  const buckets = stats?.scoreboard?.calibration ?? [];
  // Calibration buckets are keyed by model probability of UP; a
  // DOWN lean at 74% is a 26% UP read, in the 20–30 bucket.
  const probUp = leanDir === "up" ? leanPct : 100 - leanPct;
  const bucketLo = Math.min(90, Math.floor(probUp / 10) * 10);
  const bucket = buckets.find((b) => b.lo === bucketLo) ?? null;
  const n = bucket?.n ?? 0;
  if (!bucket || n < RECEIPT_MIN_N || bucket.actualFreq == null) {
    return {
      text: `Receipts: still collecting — when we say ${range} ${side}, we need ${RECEIPT_MIN_N}+ finished windows like that before quoting how often it happened (${n} so far).`,
      sufficient: false,
    };
  }
  const happened =
    leanDir === "up" ? bucket.actualFreq : 100 - bucket.actualFreq;
  return {
    text: `Receipts: when we said ${range} ${side}, it ended ${side} ${Math.round(happened)}% of the time, out of ${n} finished windows.`,
    sufficient: true,
  };
}

// --- Edge-only calls ---------------------------------------------------
// Elisabeth's decision 2026-12-13: a call is made only when our
// model probability beats the price you'd actually pay (the ask)
// by more than Kalshi's taker fee + the spread + a safety margin.
// Most windows the honest answer is "market looks right — no
// edge". Backtest context (2026-12-13): nothing we tested beats
// the market price, so the buffer stays conservative and edge
// calls mean "our model disagrees enough to speak", NOT proven
// edge — the paper P&L below shows the truth over time.
//
// Fee: Kalshi taker fee = multiplier * 0.07 * P * (1-P) dollars
// per contract (fee schedule effective July 7, 2026; verified
// against kalshi.com/docs/kalshi-fee-schedule.pdf). The
// multiplier is read per series from GET /series/{ticker}
// (2026-12-15; cached server-side, carried on the contract
// payload) instead of assuming the default 1. In probability
// points: feePts = multiplier * 7 * p * (1-p), p = ask/100,
// max 1.75 points at a 50¢ ask with multiplier 1.
// Buffer = feePts(ask) + spreadCents + EDGE_SAFETY_PTS (2).
// The ask already sits half a spread above the midpoint, so
// adding the full spread is deliberately conservative.
// Rule: modelProb - ask > buffer (strictly greater).
// Evaluated from minute 2 (opening noise) to the close; the first
// firing is the window's recorded call.
export const EDGE_SAFETY_PTS = 2;

// Delayed commodities (Elisabeth's decision 2026-12-14): all 8
// Yahoo commodity futures feeds measured 10.0-11.6 minutes behind
// wall clock, and real-time public display is not licensable at
// reasonable cost. Commodity cards stay for viewing, plainly
// labeled; the Kalshi probability is live, our chart read is
// stale, so edge calls are blocked on commodities (live +
// recorder) and commodity windows are excluded from new Brier
// scoreboard rows (the model input is delayed; rows logged
// before Dec 14, 2026 include commodities). A commodity feed
// counts as trading while its last trade is within 25 minutes
// (the ~10-minute delay plus slack); older means closed.
export const COMMODITY_DELAY_LABEL = "Delayed ~10 min";
export const COMMODITY_TRADING_MAX_AGE_SEC = 1500;
export function isDelayedCommodity(kind: string): boolean {
  return kind === "commodity";
}
export const EDGE_START_ELAPSED_SEC = 120;

export function kalshiFeePts(
  priceCents: number,
  feeMultiplier = 1,
): number {
  const p = Math.max(0, Math.min(100, priceCents)) / 100;
  const mult =
    Number.isFinite(feeMultiplier) && feeMultiplier >= 0
      ? feeMultiplier
      : 1;
  return mult * 7 * p * (1 - p);
}

export interface EdgeEvaluation {
  dir: CallDir; // side with the larger edge (may not fire)
  ask: number; // cents you'd pay for that side
  feePts: number;
  spreadPts: number;
  bufferPts: number; // fee + spread + safety
  edgeAfterFeesPts: number; // model - ask - buffer; >0 fires
  fires: boolean;
}

/**
 * Evaluate the edge rule. Null when there is no two-sided book —
 * without a real ask there is no price you'd pay, so no edge call
 * can be priced honestly.
 */
export function evaluateEdge(args: {
  modelProbUp: number;
  yesBid: number | null | undefined;
  yesAsk: number | null | undefined;
  feeMultiplier?: number | null;
}): EdgeEvaluation | null {
  const { modelProbUp, yesBid, yesAsk } = args;
  if (
    yesBid == null ||
    yesAsk == null ||
    yesBid <= 0 ||
    yesAsk <= 0 ||
    yesAsk < yesBid ||
    yesAsk >= 100 ||
    yesBid >= 100
  ) {
    return null;
  }
  const spreadPts = yesAsk - yesBid;
  const upAsk = yesAsk;
  const downAsk = 100 - yesBid;
  const upEdge = modelProbUp - upAsk;
  const downEdge = 100 - modelProbUp - downAsk;
  const dir: CallDir = upEdge >= downEdge ? "up" : "down";
  const ask = dir === "up" ? upAsk : downAsk;
  const rawEdge = dir === "up" ? upEdge : downEdge;
  const feePts = kalshiFeePts(ask, args.feeMultiplier ?? 1);
  const bufferPts = feePts + spreadPts + EDGE_SAFETY_PTS;
  const edgeAfterFeesPts = rawEdge - bufferPts;
  return {
    dir,
    ask,
    feePts,
    spreadPts,
    bufferPts,
    edgeAfterFeesPts,
    fires: edgeAfterFeesPts > 0,
  };
}

/** Paper P&L per contract in points: buy at ask, settle 100/0, minus fee. */
export function paperPnlPts(args: {
  dir: CallDir;
  ask: number;
  out: CallDir;
  feeMultiplier?: number | null;
}): number {
  const payout = args.dir === args.out ? 100 : 0;
  return payout - args.ask - kalshiFeePts(args.ask, args.feeMultiplier ?? 1);
}

export function edgeSummary(rows: EdgeCallRecord[]): EdgeSummary {
  const perMarket: EdgeSummary["perMarket"] = {};
  const recent: EdgeSummary["recent"] = {};
  let wins = 0;
  let pnlPts = 0;
  for (const r of rows) {
    const win = r.dir === r.out;
    if (win) wins += 1;
    pnlPts += r.pnlPts;
    const pm = perMarket[r.s] ?? { calls: 0, wins: 0, pnlPts: 0 };
    pm.calls += 1;
    if (win) pm.wins += 1;
    pm.pnlPts += r.pnlPts;
    perMarket[r.s] = pm;
    const list = recent[r.s] ?? [];
    list.push(r);
    recent[r.s] = list.slice(-12);
  }
  for (const pm of Object.values(perMarket)) {
    pm.pnlPts = round2(pm.pnlPts);
  }
  return {
    calls: rows.length,
    wins,
    pnlPts: round2(pnlPts),
    perMarket,
    recent,
  };
}

/** Plain-words paper-trading line. Honest about sample size. */
export function paperLine(stats: SharedStats | null): string {
  const e = stats?.edge;
  if (!e || e.calls === 0) {
    return "Paper trading: no edge calls yet. When our model disagrees with the market by more than fees + spread + safety, we log a paper trade at the ask and keep score here — backtests say beating the market is hard, so this number has to earn trust.";
  }
  const pnl = `${e.pnlPts >= 0 ? "+" : "−"}${Math.abs(e.pnlPts).toFixed(1)} points`;
  return `Paper trading edge calls: ${e.calls} call${e.calls === 1 ? "" : "s"}, ${e.wins} right, ${pnl} total after fees (1 contract each). ${e.calls < 100 ? "Still a small sample — this only means something after a few hundred calls." : ""}`.trim();
}

// Re-exported types so the recorder can work with the same shapes
// the client does.
export type { Candle, KalshiSignal };
