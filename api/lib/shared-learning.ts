// Shared (server-side) learning for the calls.
//
// One JSON state file in the Vercel Blob store, written only by the
// recorder (/api/record) and read by /api/learning:
//
//   {
//     snapshots: { "<symbol>:<windowStart>": Snapshot },
//     outcomes: [ WindowOutcome, ... ] (capped at 500, newest last),
//     updatedAt: string | null
//   }
//
// A snapshot is the window's LOCKED CALL. The lock check happens
// 7 minutes into the window: flip risk under 40 locks the call;
// 40 or higher means no call that window at all (a sat-out window,
// counted separately, never an outcome). The decision is
// reconstructed as of the 7-minute mark from history (Yahoo
// 1-minute bars for the forming candle, Kalshi 1-minute
// candlesticks for the Yes-price movement, both truncated at the
// mark), no matter when the recorder actually runs. The trigger
// jitters by several minutes, so runs land before the check exists
// and after windows close; reconstruction keeps every decision
// meaning the same thing. First decision wins; a window whose
// history is unavailable is skipped, never faked from later data.
// When the window closes, a locked snapshot is finalized into one
// outcome (including the minute the call first flipped, when it
// did) and deleted. Hold/accuracy rates describe locked windows
// only. The recorder is the only writer, so there is no write
// contention; a 15-minute trigger cadence is assumed, but the code
// is idempotent at any cadence.
//
// About "final": with a ~15-minute trigger the recorder typically
// observes each window once, so taking the last observed direction
// as the final direction would make the shared hold rate ~100% by
// construction — true of the observations, useless as a signal. The
// final direction is therefore RECOMPUTED at the close from complete
// data (the closed candle plus the window's full Kalshi Yes-price
// movement). That is the same deterministic math the client runs, so
// it is what the call would have said at the close — not a guess.
// When the Kalshi history for a closed window is unavailable, the
// final direction falls back to the last observed confirmed
// direction.

import { get, put } from "@vercel/blob";
import {
  analyze,
  MODEL_VERSION,
  type KalshiSignal,
} from "../../src/analysis.js";
import {
  EDGE_START_ELAPSED_SEC,
  edgeSummary,
  evaluateEdge,
  flipBucket,
  isCallLive,
  isFinalKnown,
  isDelayedCommodity,
  kalshiSignal,
  liveCandles,
  paperPnlPts,
  scoreboardSummary,
  thinReason,
  type CallDir,
  type EdgeCallRecord,
  type FlipBucket,
  type ScoreboardRow,
  type SharedStats,
  type StrengthBucket,
  type WindowOutcome,
} from "../../src/learning-core.js";
import { WATCHLIST, type Market } from "./markets.js";
import {
  fetchBatchWindowCandles,
  fetchMarketsClosingBetween,
  fetchSeriesFee,
  groupMarketsBySeries,
  rememberTickers,
} from "./kalshi-candles.js";
import {
  fetchKalshiMinuteSignals,
  fetchKalshiTickerForWindow,
  fetchKalshiWindowSignal,
} from "./kalshi-history.js";
import {
  fetchMinuteBars,
  reconstructFormingCandle,
  type MinuteBar,
} from "./candle-history.js";

export const STATE_PATHNAME = "learning-state.json";
const MAX_OUTCOMES = 500;
const MAX_SCOREBOARD_ROWS = 2000;

export interface Snapshot {
  ticker: string | null; // the window's Kalshi contract ticker (for finalize); null when no contract existed
  dir: CallDir; // locked direction, as of the 7-minute lock check
  conf: StrengthBucket; // confidence bucket at the lock
  flip: FlipBucket; // flip-risk bucket at the lock
  lockElapsedSec?: number; // 420 for current locks; absent on pre-change snapshots (locked at 600)
  lastDir: CallDir; // last confirmed direction observed while open
  pendingDir: CallDir | null; // direction awaiting its 2nd sighting
  pendingCount: number;
  flips: number; // confirmed flips observed while the window was open
}

export interface SatOutRecord {
  s: string;
  w: number;
  flipRisk: number;
  reason?: "flip" | "thin"; // absent = flip risk (older rows)
}

/** A scoreboard prediction logged at the 7-minute check, awaiting
 *  the window's close to learn the outcome. */
export interface ScoreboardPending {
  s: string;
  w: number;
  modelProbUp: number; // percent
  marketProbUp: number; // percent (Yes price at the check)
  modelVersion: string;
  decision: "edge" | "no-edge" | "locked" | "sat-out";
  flipRisk: number;
}

export interface SharedLearningState {
  snapshots: Record<string, Snapshot>;
  outcomes: WindowOutcome[];
  // Sat-out windows (flip risk >= 40 at the 7-minute check): the
  // decision record dedupes recorder runs, the count/by-market/
  // recent lists feed the stats. No outcome is ever recorded.
  satOutDecisions?: Record<
    string,
    { flipRisk: number; reason?: "flip" | "thin" }
  >;
  satOutCount?: number;
  satOutByMarket?: Record<string, number>;
  satOutRecent?: SatOutRecord[];
  // Phase-1 scoreboard: predictions awaiting close, and finished
  // rows (capped at 2000, newest last) Brier-scored in aggregateStats.
  scoreboardPending?: Record<string, ScoreboardPending>;
  scoreboard?: ScoreboardRow[];
  // Edge era: fired calls awaiting close, finished paper trades,
  // highest minute evaluated per window, no-edge window count.
  edgePending?: Record<string, EdgePending>;
  edgeCalls?: EdgeCallRecord[];
  edgeChecked?: Record<string, number>;
  noEdgeCount?: number;
  updatedAt: string | null;
}

export interface EdgePending {
  s: string;
  w: number;
  dir: CallDir;
  minute: number;
  modelProbUp: number;
  marketProbUp: number;
  ask: number;
  edgeAfterFeesPts: number;
  conf: StrengthBucket;
  flipRisk: number;
  // Per-series fee multiplier at firing time (paper P&L);
  // absent on rows recorded before 2026-12-15 → default 1.
  feeMultiplier?: number | null;
  // Contract ticker, so finalize can reconstruct the final
  // direction at the close (honesty fix 2026-12-15). Absent on
  // pending rows recorded before then — resolved by lookup.
  ticker?: string | null;
}

export function emptyState(): SharedLearningState {
  return {
    snapshots: {},
    outcomes: [],
    satOutDecisions: {},
    satOutCount: 0,
    satOutByMarket: {},
    satOutRecent: [],
    scoreboardPending: {},
    scoreboard: [],
    edgePending: {},
    edgeCalls: [],
    edgeChecked: {},
    noEdgeCount: 0,
    updatedAt: null,
  };
}

function blobToken(): string | null {
  const t = process.env.BLOB_READ_WRITE_TOKEN;
  return t != null && t.length > 0 ? t : null;
}

/** False when the Blob store is not linked to this project. */
export function storeConfigured(): boolean {
  return blobToken() != null;
}

/**
 * Loads the shared state. Returns null when the store is not
 * configured or unreadable (callers fall back gracefully), and an
 * empty state on the very first run when the file does not exist yet.
 */
export async function loadState(): Promise<SharedLearningState | null> {
  const t = blobToken();
  if (!t) return null;
  try {
    const result = await get(STATE_PATHNAME, {
      access: "private",
      useCache: false,
      token: t,
    });
    if (!result || !result.stream) return emptyState();
    const parsed: unknown = JSON.parse(
      await new Response(result.stream).text(),
    );
    if (!parsed || typeof parsed !== "object") return emptyState();
    const p = parsed as Partial<SharedLearningState>;
    const snapshots =
      p.snapshots && typeof p.snapshots === "object"
        ? (p.snapshots as Record<string, Snapshot>)
        : {};
    const outcomes = Array.isArray(p.outcomes)
      ? (p.outcomes as WindowOutcome[])
      : [];
    return {
      snapshots,
      satOutDecisions:
        p.satOutDecisions && typeof p.satOutDecisions === "object"
          ? p.satOutDecisions
          : {},
      satOutCount:
        typeof p.satOutCount === "number" ? p.satOutCount : 0,
      satOutByMarket:
        p.satOutByMarket && typeof p.satOutByMarket === "object"
          ? p.satOutByMarket
          : {},
      satOutRecent: Array.isArray(p.satOutRecent)
        ? p.satOutRecent.filter(
            (o) =>
              o != null &&
              typeof o === "object" &&
              typeof o.s === "string" &&
              typeof o.w === "number",
          )
        : [],
      scoreboardPending:
        p.scoreboardPending && typeof p.scoreboardPending === "object"
          ? Object.fromEntries(
              Object.entries(p.scoreboardPending).filter(
                ([, v]) =>
                  v != null &&
                  typeof v === "object" &&
                  typeof v.s === "string" &&
                  typeof v.w === "number" &&
                  typeof v.modelProbUp === "number" &&
                  typeof v.marketProbUp === "number",
              ),
            )
          : {},
      scoreboard: Array.isArray(p.scoreboard)
        ? p.scoreboard.filter(
            (r) =>
              r != null &&
              typeof r === "object" &&
              typeof r.s === "string" &&
              typeof r.w === "number" &&
              typeof r.modelProbUp === "number" &&
              typeof r.marketProbUp === "number" &&
              (r.out === "up" || r.out === "down"),
          )
        : [],
      edgePending:
        p.edgePending && typeof p.edgePending === "object"
          ? p.edgePending
          : {},
      edgeCalls: Array.isArray(p.edgeCalls)
        ? p.edgeCalls.filter(
            (r) =>
              r != null &&
              typeof r === "object" &&
              typeof r.s === "string" &&
              typeof r.w === "number" &&
              typeof r.pnlPts === "number",
          )
        : [],
      edgeChecked:
        p.edgeChecked && typeof p.edgeChecked === "object"
          ? p.edgeChecked
          : {},
      noEdgeCount:
        typeof p.noEdgeCount === "number" ? p.noEdgeCount : 0,
      outcomes: outcomes.filter(
        (o) =>
          o != null &&
          typeof o === "object" &&
          typeof (o as WindowOutcome).s === "string" &&
          typeof (o as WindowOutcome).w === "number",
      ),
      updatedAt:
        typeof p.updatedAt === "string" ? p.updatedAt : null,
    };
  } catch {
    // Missing file on first run, or an unreadable store: the caller
    // treats null as "no shared data" and keeps working.
    return null;
  }
}

/** Writes the state back; false when the store is not configured
 *  or the write failed. Never throws. */
export async function saveState(
  state: SharedLearningState,
): Promise<boolean> {
  const t = blobToken();
  if (!t) return false;
  try {
    await put(
      STATE_PATHNAME,
      JSON.stringify({ ...state, updatedAt: new Date().toISOString() }),
      {
        access: "private",
        addRandomSuffix: false,
        allowOverwrite: true,
        contentType: "application/json",
        token: t,
      },
    );
    return true;
  } catch {
    return false;
  }
}

// --- Aggregates ---------------------------------------------------------

export function aggregateStats(
  state: SharedLearningState,
): SharedStats {
  const perMarket: SharedStats["perMarket"] = {};
  let held = 0;
  let heldTotal = 0;
  let heldExcluded = 0;
  const accuracy: SharedStats["accuracy"] = {
    Weak: { right: 0, total: 0 },
    Medium: { right: 0, total: 0 },
    Strong: { right: 0, total: 0 },
  };
  const perMarketAccuracy: NonNullable<
    SharedStats["perMarketAccuracy"]
  > = {};
  const recent: NonNullable<SharedStats["recent"]> = {};
  for (const o of state.outcomes) {
    // Held/flipped counts only rows whose final direction was
    // honestly recomputed at the close. Legacy edge rows (before
    // 2026-12-15) wrote final = call direction by construction;
    // counting them made "held" a tautology, so they are excluded
    // here and reported as heldExcluded. Accuracy below still
    // uses every row (first vs out was always honest).
    const pm = perMarket[o.s] ?? { held: 0, total: 0 };
    if (isFinalKnown(o)) {
      pm.total += 1;
      heldTotal += 1;
      if (o.first === o.final) {
        pm.held += 1;
        held += 1;
      }
    } else {
      heldExcluded += 1;
    }
    perMarket[o.s] = pm;
    const b = accuracy[o.conf];
    if (b) {
      b.total += 1;
      if (o.first === o.out) b.right += 1;
    }
    const pma = perMarketAccuracy[o.s] ?? {
      Weak: { right: 0, total: 0 },
      Medium: { right: 0, total: 0 },
      Strong: { right: 0, total: 0 },
    };
    const mb = pma[o.conf];
    if (mb) {
      mb.total += 1;
      if (o.first === o.out) mb.right += 1;
    }
    perMarketAccuracy[o.s] = pma;
    const list = recent[o.s] ?? [];
    list.push({
      w: o.w,
      first: o.first,
      final: o.final,
      conf: o.conf,
      flips: o.flips,
      flipAtMin: o.flipAtMin ?? null,
      finalKnown: isFinalKnown(o),
      out: o.out,
    });
    recent[o.s] = list.slice(-10);
  }
  const satOutRecent: NonNullable<SharedStats["satOutRecent"]> = {};
  for (const r of state.satOutRecent ?? []) {
    const list = satOutRecent[r.s] ?? [];
    list.push({ w: r.w, flipRisk: r.flipRisk, reason: r.reason });
    satOutRecent[r.s] = list.slice(-10);
  }
  return {
    ok: true,
    empty: state.outcomes.length === 0,
    updatedAt: state.updatedAt,
    total: state.outcomes.length,
    held,
    heldTotal,
    heldExcluded,
    perMarket,
    accuracy,
    perMarketAccuracy,
    recent,
    satOut: state.satOutCount ?? 0,
    perMarketSatOut: state.satOutByMarket ?? {},
    satOutRecent,
    scoreboard: scoreboardSummary(
      state.scoreboard ?? [],
      Object.keys(state.scoreboardPending ?? {}).length,
    ),
    edge: edgeSummary(state.edgeCalls ?? []),
    noEdge: state.noEdgeCount ?? 0,
  };
}

// --- Recorder tick ------------------------------------------------------

export interface TickNote {
  symbol: string;
  note: string;
}

export interface TickResult {
  changed: boolean;
  snapshots: number; // snapshots taken this run
  finalized: number; // outcomes recorded this run
  scoreboardFinalized: number; // scoreboard rows completed this run
  notes: TickNote[];
}

function snapshotKey(symbol: string, windowStart: number): string {
  return `${symbol}:${windowStart}`;
}

/**
 * The first minute mark after the lock (minutes into the window,
 * lockMinute+1..15) where the reconstructed direction differed
 * from the locked direction, or null when no reconstructed minute
 * shows a flip. Each minute rebuilds the forming candle from
 * 1-minute bars truncated at that mark and the Kalshi Yes movement
 * level at that mark, then runs the same analyze() the site
 * runs. Minutes whose history is missing are skipped, never
 * guessed — so the result is precise to about a minute and can be
 * late (or null) when data has gaps.
 */
export async function reconstructFlipMinute(args: {
  symbol: string;
  ticker: string | null;
  windowStart: number;
  priorCandles: Array<{ t: number; o: number; h: number; l: number; c: number; v: number | null }>;
  closedCandle: { t: number; o: number; h: number; l: number; c: number; v: number | null };
  lockedDir: CallDir;
  lockElapsedSec?: number;
}): Promise<number | null> {
  const { symbol, ticker, windowStart: w, closedCandle, lockedDir } = args;
  const prior = args.priorCandles.filter((c) => c.t < w);
  if (prior.length < 30) return null;
  const bars = await fetchMinuteBars(symbol, w, w + 900);
  if (!bars || bars.length === 0) return null;
  const signals = ticker
    ? await fetchKalshiMinuteSignals(symbol, ticker, w)
    : null;
  if (ticker && !signals) return null;
  return flipMinuteFromHistory({
    windowStart: w,
    priorCandles: prior,
    closedCandle,
    bars,
    signals,
    hasContract: ticker != null,
    lockedDir,
    lockElapsedSec: args.lockElapsedSec,
  });
}

/**
 * Pure core of reconstructFlipMinute (unit-testable): given the
 * window's 1-minute bars and per-minute Kalshi signals (Yes level
 * at each minute mark), the first
 * minute mark after the lock whose reconstructed direction differs
 * from the locked direction. `signals` null + hasContract false =
 * trend-only window. Minutes with missing history are skipped.
 */
export function flipMinuteFromHistory(args: {
  windowStart: number;
  priorCandles: Array<{ t: number; o: number; h: number; l: number; c: number; v: number | null }>;
  closedCandle: { t: number; o: number; h: number; l: number; c: number; v: number | null };
  bars: MinuteBar[];
  signals: Map<number, KalshiSignal | null> | null;
  hasContract: boolean;
  lockedDir: CallDir;
  lockElapsedSec?: number;
}): number | null {
  const { windowStart: w, closedCandle, bars, signals, lockedDir } = args;
  const prior = args.priorCandles.filter((c) => c.t < w);
  if (prior.length < 30) return null;
  const lockMinute = Math.round((args.lockElapsedSec ?? 420) / 60);
  for (let minute = lockMinute + 1; minute <= 15; minute++) {
    const forming =
      minute === 15
        ? closedCandle
        : reconstructFormingCandle(bars, w, closedCandle.o, minute * 60);
    if (!forming) continue;
    const signal = args.hasContract
      ? (signals?.get(minute) ?? null)
      : null;
    if (args.hasContract && !signal) continue;
    const a = analyze([...prior.slice(-119), forming], signal, {
      secondsRemaining: (15 - minute) * 60,
    });
    if (
      a.ready &&
      (a.direction === "up" || a.direction === "down") &&
      a.direction !== lockedDir
    ) {
      return minute;
    }
  }
  return null;
}

/**
 * Evaluates the edge rule for one window, reconstructed minute by
 * minute (minutes 2..15, or up to the current minute for the live
 * window): forming candle from Yahoo 1-minute bars truncated at
 * each minute mark, Kalshi signal (midpoint + bid/ask) truncated
 * there, same analyze() + evaluateEdge() the site runs. The first
 * minute the rule fires is the window's recorded edge call — the
 * same semantics as the client, to about a minute. Thin minutes
 * never fire. At minute 7 the Brier scoreboard row is logged
 * (decision = edge state at 7:00). A closed window evaluated
 * through minute 15 with no firing counts once as no-edge.
 * History gaps skip minutes honestly, never guessed; a window
 * whose contract cannot be resolved is left unchecked for a later
 * run. Returns true when state changed.
 */
async function evaluateEdgeWindow(
  state: SharedLearningState,
  m: Market,
  w: number,
  nowSec: number,
  notes: TickNote[],
): Promise<boolean> {
  const key = snapshotKey(m.symbol, w);
  state.edgePending = state.edgePending ?? {};
  state.edgeChecked = state.edgeChecked ?? {};
  if (state.edgePending[key]) return false;
  if ((state.edgeCalls ?? []).some((r) => r.s === m.symbol && r.w === w)) {
    return false;
  }
  const checked = state.edgeChecked[key] ?? 1;
  const closed = nowSec >= w + 900;
  const upTo = closed
    ? 15
    : Math.min(15, Math.floor((nowSec - w) / 60));
  if (upTo <= checked) return false;
  // Delayed commodities (2026-12-14): Yahoo futures feeds run
  // ~10 minutes behind, so the chart read is stale. No edge
  // calls, no paper trades, and no new Brier scoreboard rows
  // for commodities (the model input is delayed; rows logged
  // before Dec 14 include them). Mark checked so we don't spin.
  if (isDelayedCommodity(m.kind)) {
    state.edgeChecked[key] = upTo;
    if (closed) delete state.edgeChecked[key];
    notes.push({
      symbol: m.symbol,
      note: `window ${w}: commodity feed delayed ~10 min — edge calls blocked, no scoreboard row`,
    });
    return true;
  }
  const prior = m.candles.filter((c) => c.t < w);
  if (prior.length < 30) {
    notes.push({
      symbol: m.symbol,
      note: `window ${w} skipped (not enough candle history)`,
    });
    return false;
  }
  const wallWindow = Math.floor(nowSec / 900) * 900;
  let ticker: string | null = null;
  if (w === wallWindow && m.kalshi && m.kalshi.closeTime === w + 900) {
    ticker = m.kalshi.ticker;
  } else if (w === wallWindow && !m.kalshi && !m.kalshiError) {
    // Kalshi lists no open contract: no ask to beat, no edge call
    // can be priced. Mark checked so we don't spin on it.
    state.edgeChecked[key] = upTo;
    if (closed) {
      state.noEdgeCount = (state.noEdgeCount ?? 0) + 1;
      delete state.edgeChecked[key];
    }
    notes.push({
      symbol: m.symbol,
      note: `window ${w}: no Kalshi contract — no edge call possible`,
    });
    return true;
  } else {
    const look = await fetchKalshiTickerForWindow(m.symbol, w);
    if (look.status !== "found") {
      notes.push({
        symbol: m.symbol,
        note: `window ${w} skipped (Kalshi contract ${look.status === "none" ? "not found" : "lookup failed"})`,
      });
      return false;
    }
    ticker = look.ticker;
  }
  const bars = await fetchMinuteBars(m.symbol, w, w + upTo * 60);
  if (!bars || bars.length === 0) {
    notes.push({
      symbol: m.symbol,
      note: `window ${w} skipped (no 1-minute bars — market closed or history unavailable)`,
    });
    return false;
  }
  const signals = await fetchKalshiMinuteSignals(
    m.symbol,
    ticker,
    w,
    w + upTo * 60,
  );
  if (!signals) {
    notes.push({
      symbol: m.symbol,
      note: `window ${w} skipped (Kalshi history unavailable)`,
    });
    return false;
  }
  const windowCandle = m.candles.find((c) => c.t === w);
  // Per-series fee multiplier (6h cache; null → default 1 in
  // evaluateEdge, exactly the pre-2026-12-15 behavior).
  const feeEntry = WATCHLIST.find((x) => x.symbol === m.symbol);
  const feeMultiplier = feeEntry
    ? ((await fetchSeriesFee(feeEntry.kalshiSeries))?.feeMultiplier ??
      null)
    : null;
  let changed = false;
  let firedBy7 = false;
  for (let minute = Math.max(2, checked + 1); minute <= upTo; minute++) {
    const forming = reconstructFormingCandle(
      bars,
      w,
      windowCandle?.o ?? null,
      minute * 60,
    );
    const signal = signals.get(minute) ?? null;
    state.edgeChecked[key] = minute;
    changed = true;
    if (!forming || !signal) continue;
    const a = analyze([...prior.slice(-119), forming], signal, {
      secondsRemaining: 900 - minute * 60,
    });
    if (!a.ready || a.marketProbUp == null) continue;
    // Brier scoreboard at the 7-minute mark, edge or not.
    if (minute === 7) {
      const edge7 =
        thinReason(signal.yesSpread, signal.yesVolume) == null
          ? evaluateEdge({
              modelProbUp: a.adjustedProbUp,
              yesBid: signal.yesBid,
              yesAsk: signal.yesAsk,
              feeMultiplier,
            })
          : null;
      firedBy7 = edge7?.fires === true;
      state.scoreboardPending = state.scoreboardPending ?? {};
      if (
        !state.scoreboardPending[key] &&
        !(state.scoreboard ?? []).some(
          (r) => r.s === m.symbol && r.w === w,
        )
      ) {
        state.scoreboardPending[key] = {
          s: m.symbol,
          w,
          modelProbUp: Math.round(a.adjustedProbUp * 100) / 100,
          marketProbUp: Math.round(a.marketProbUp * 100) / 100,
          modelVersion: MODEL_VERSION,
          decision: firedBy7 ? "edge" : "no-edge",
          flipRisk: a.flipRisk,
        };
      }
    }
    if (thinReason(signal.yesSpread, signal.yesVolume) != null) {
      continue;
    }
    const edge = evaluateEdge({
      modelProbUp: a.adjustedProbUp,
      yesBid: signal.yesBid,
      yesAsk: signal.yesAsk,
      feeMultiplier,
    });
    if (edge?.fires) {
      state.edgePending[key] = {
        s: m.symbol,
        w,
        dir: edge.dir,
        minute,
        modelProbUp: Math.round(a.adjustedProbUp * 100) / 100,
        marketProbUp: Math.round(a.marketProbUp * 100) / 100,
        ask: edge.ask,
        edgeAfterFeesPts: Math.round(edge.edgeAfterFeesPts * 100) / 100,
        conf: a.strengthLabel as StrengthBucket,
        flipRisk: a.flipRisk,
        feeMultiplier,
        ticker,
      };
      notes.push({
        symbol: m.symbol,
        note: `edge call ${edge.dir} minute ${minute} window ${w}: our ${a.adjustedProbUp.toFixed(1)}% Up vs ask ${edge.ask.toFixed(1)}¢, edge +${edge.edgeAfterFeesPts.toFixed(1)} after fees`,
      });
      return true;
    }
  }
  if (closed && upTo >= 15) {
    state.noEdgeCount = (state.noEdgeCount ?? 0) + 1;
    delete state.edgeChecked[key];
    notes.push({
      symbol: m.symbol,
      note: `window ${w}: market looked right — no edge`,
    });
    changed = true;
  }
  return changed;
}

export interface EdgeFinal {
  final: CallDir;
  flips: number;
  flipAtMin: number | null;
}

/**
 * Pure core of the edge final-direction reconstruction
 * (unit-testable): direction at each minute mark after the edge
 * call fired, rebuilt the same way flipMinuteFromHistory does —
 * forming candle from 1-minute bars truncated at the mark, Kalshi
 * signal at the mark, same analyze(). Final is the direction at
 * minute 15 (closed candle + signal at the close); flips counts
 * direction transitions from the call direction through the
 * reconstructed minutes; flipAtMin is the first minute that
 * differed from the call. Returns null when the close itself
 * cannot be reconstructed (missing prior history, bars, or the
 * minute-15 signal) — the caller then records final as unknown
 * instead of dressing the call direction up as the final.
 */
export function edgeFinalFromHistory(args: {
  windowStart: number;
  priorCandles: Array<{ t: number; o: number; h: number; l: number; c: number; v: number | null }>;
  closedCandle: { t: number; o: number; h: number; l: number; c: number; v: number | null };
  bars: MinuteBar[];
  signals: Map<number, KalshiSignal | null> | null;
  hasContract: boolean;
  callDir: CallDir;
  edgeMinute: number;
}): EdgeFinal | null {
  const { windowStart: w, closedCandle, bars, signals, callDir } = args;
  const prior = args.priorCandles.filter((c) => c.t < w);
  if (prior.length < 30) return null;
  let lastDir: CallDir = callDir;
  let flips = 0;
  let flipAtMin: number | null = null;
  let final: CallDir | null = null;
  for (let minute = args.edgeMinute + 1; minute <= 15; minute++) {
    const forming =
      minute === 15
        ? closedCandle
        : reconstructFormingCandle(bars, w, closedCandle.o, minute * 60);
    if (!forming) continue;
    const signal = args.hasContract
      ? (signals?.get(minute) ?? null)
      : null;
    if (args.hasContract && !signal) continue;
    const a = analyze([...prior.slice(-119), forming], signal, {
      secondsRemaining: (15 - minute) * 60,
    });
    if (!a.ready || (a.direction !== "up" && a.direction !== "down")) {
      continue;
    }
    const dir = a.direction as CallDir;
    if (dir !== lastDir) {
      flips += 1;
      lastDir = dir;
    }
    if (flipAtMin == null && dir !== callDir) flipAtMin = minute;
    if (minute === 15) final = dir;
  }
  if (final == null) return null;
  return { final, flips, flipAtMin };
}

/** Default resolver: fetch the window's history and reconstruct. */
async function resolveEdgeFinal(
  entry: EdgePending,
  candles: Array<{ t: number; o: number; h: number; l: number; c: number; v: number | null }>,
  closedCandle: { t: number; o: number; h: number; l: number; c: number; v: number | null },
): Promise<EdgeFinal | null> {
  let ticker = entry.ticker ?? null;
  if (!ticker) {
    const look = await fetchKalshiTickerForWindow(entry.s, entry.w);
    if (look.status !== "found") return null;
    ticker = look.ticker;
  }
  const bars = await fetchMinuteBars(entry.s, entry.w, entry.w + 900);
  if (!bars || bars.length === 0) return null;
  const signals = await fetchKalshiMinuteSignals(entry.s, ticker, entry.w);
  if (!signals) return null;
  return edgeFinalFromHistory({
    windowStart: entry.w,
    priorCandles: candles,
    closedCandle,
    bars,
    signals,
    hasContract: true,
    callDir: entry.dir,
    edgeMinute: entry.minute,
  });
}

/**
 * Finalizes fired edge calls whose windows closed: paper P&L per
 * contract (buy at ask, settle, minus fee) plus a WindowOutcome
 * row (kind "edge") so accuracy/Past Cycles include them. The
 * outcome's final direction is RECOMPUTED at the close from
 * complete data (honesty fix 2026-12-15 — before it, final was
 * written as the call direction and held/flipped was a
 * tautology). When reconstruction is impossible the row is marked
 * finalKnown: false and excluded from held/flipped counts.
 * Ties or missing candles drop without a row — never guessed.
 */
export async function finalizeEdgePending(
  state: SharedLearningState,
  symbol: string,
  candles: Array<{ t: number; o: number; h: number; l: number; c: number; v: number | null }>,
  nowSec: number,
  notes: TickNote[],
  resolveFinal: (
    entry: EdgePending,
    candles: Array<{ t: number; o: number; h: number; l: number; c: number; v: number | null }>,
    closedCandle: { t: number; o: number; h: number; l: number; c: number; v: number | null },
  ) => Promise<EdgeFinal | null> = resolveEdgeFinal,
): Promise<number> {
  const pending = state.edgePending ?? {};
  let done = 0;
  for (const key of Object.keys(pending)) {
    if (!key.startsWith(`${symbol}:`)) continue;
    const entry = pending[key];
    if (!entry || entry.w + 900 > nowSec) continue;
    const closedCandle = candles.find((c) => c.t === entry.w);
    if (!closedCandle) {
      if (entry.w + 900 + 3600 < nowSec) {
        delete pending[key];
        notes.push({
          symbol,
          note: `edge window ${entry.w} dropped (no closed candle)`,
        });
      }
      continue;
    }
    delete pending[key];
    if (state.edgeChecked) delete state.edgeChecked[key];
    if (closedCandle.c === closedCandle.o) {
      notes.push({
        symbol,
        note: `edge window ${entry.w} dropped (exact tie)`,
      });
      continue;
    }
    const out: CallDir = closedCandle.c > closedCandle.o ? "up" : "down";
    const pnlPts =
      Math.round(
        paperPnlPts({
          dir: entry.dir,
          ask: entry.ask,
          out,
          feeMultiplier: entry.feeMultiplier ?? null,
        }) * 100,
      ) / 100;
    const record: EdgeCallRecord = {
      s: entry.s,
      w: entry.w,
      dir: entry.dir,
      minute: entry.minute,
      modelProbUp: entry.modelProbUp,
      marketProbUp: entry.marketProbUp,
      ask: entry.ask,
      edgeAfterFeesPts: entry.edgeAfterFeesPts,
      out,
      pnlPts,
    };
    if (
      !(state.edgeCalls ?? []).some(
        (r) => r.s === record.s && r.w === record.w,
      )
    ) {
      state.edgeCalls = [...(state.edgeCalls ?? []), record].slice(-2000);
      done += 1;
    }
    const ef = await resolveFinal(entry, candles, closedCandle).catch(
      () => null,
    );
    const outcome: WindowOutcome = {
      s: entry.s,
      w: entry.w,
      first: entry.dir,
      final: ef?.final ?? entry.dir,
      conf: entry.conf,
      flip: flipBucket(entry.flipRisk),
      flips: ef?.flips ?? 0,
      flipAtMin: ef?.flipAtMin ?? null,
      finalKnown: ef != null,
      out,
      kind: "edge",
      edgeMinute: entry.minute,
      ask: entry.ask,
      pnlPts,
    };
    if (
      !state.outcomes.some((o) => o.s === outcome.s && o.w === outcome.w)
    ) {
      state.outcomes = [...state.outcomes, outcome].slice(-MAX_OUTCOMES);
    }
    notes.push({
      symbol,
      note: `edge window ${entry.w} finalized: ${entry.dir} ask ${entry.ask.toFixed(1)}¢, final ${ef ? ef.final : "unknown (history unavailable)"}, actual ${out}, paper ${pnlPts >= 0 ? "+" : ""}${pnlPts.toFixed(1)} pts`,
    });
  }
  state.edgePending = pending;
  return done;
}

/**
 * Completes scoreboard predictions for one market whose windows
 * have closed: outcome is the closed candle's close vs its open
 * (same definition as learning outcomes). A tie or a candle that
 * has aged out of the feed drops the prediction without a row —
 * never guessed. Pure given the candle list, so it is unit-tested.
 * Returns how many rows were completed.
 */
export function finalizeScoreboardPending(
  state: SharedLearningState,
  symbol: string,
  candles: Array<{ t: number; o: number; c: number }>,
  nowSec: number,
  notes: TickNote[],
): number {
  const pending = state.scoreboardPending ?? {};
  let done = 0;
  for (const key of Object.keys(pending)) {
    if (!key.startsWith(`${symbol}:`)) continue;
    const entry = pending[key];
    if (!entry || entry.w + 900 > nowSec) continue;
    const closed = candles.find((c) => c.t === entry.w);
    if (!closed) {
      // Feed may lag a little; only give up once the window is an
      // hour past close and the candle still is not there.
      if (entry.w + 900 + 3600 < nowSec) {
        delete pending[key];
        notes.push({
          symbol,
          note: `scoreboard window ${entry.w} dropped (no closed candle)`,
        });
      }
      continue;
    }
    delete pending[key];
    if (closed.c === closed.o) {
      notes.push({
        symbol,
        note: `scoreboard window ${entry.w} dropped (exact tie)`,
      });
      continue;
    }
    const row: ScoreboardRow = {
      ...entry,
      out: closed.c > closed.o ? "up" : "down",
    };
    if (
      !(state.scoreboard ?? []).some((r) => r.s === row.s && r.w === row.w)
    ) {
      state.scoreboard = [...(state.scoreboard ?? []), row].slice(
        -MAX_SCOREBOARD_ROWS,
      );
      done += 1;
      notes.push({
        symbol,
        note: `scoreboard window ${entry.w}: us ${row.modelProbUp}% vs market ${row.marketProbUp}% Up, actual ${row.out} (${row.decision})`,
      });
    }
  }
  state.scoreboardPending = pending;
  return done;
}

/**
 * One recorder pass over fresh market data. For each market it
 * decides the lock of every recent window whose 7-minute mark has
 * passed (the previous window first, so a run that landed early
 * last cycle recovers it), observes the current window's displayed
 * call while it is locked for flip accounting, and finalizes
 * locked snapshots whose window has closed. Never throws: a bad
 * market is skipped with a note, and the rest still record.
 */
export async function recordTick(
  state: SharedLearningState,
  markets: Market[],
  nowSec: number,
): Promise<{ state: SharedLearningState; result: TickResult }> {
  const notes: TickNote[] = [];
  let snapshotsTaken = 0;
  let finalized = 0;
  let scoreboardFinalized = 0;
  let changed = false;

  // Batch prefetch (2026-12-15): one market-list request for the
  // previous + current windows' contracts and one batch
  // candlesticks request for all of them, so the per-market
  // reconstruction below usually needs no Kalshi requests of its
  // own. Any failure just leaves the original per-market paths
  // to run — semantics unchanged, only request count.
  try {
    const wallWindow = Math.floor(nowSec / 900) * 900;
    const rows = await fetchMarketsClosingBetween(
      wallWindow - 60,
      wallWindow + 960,
      { openOnly: false },
    );
    if (rows) {
      rememberTickers(rows);
      const bySeries = groupMarketsBySeries(rows);
      const tickers: string[] = [];
      for (const entry of WATCHLIST) {
        for (const r of bySeries.get(entry.kalshiSeries) ?? []) {
          if (typeof r.ticker === "string") tickers.push(r.ticker);
        }
      }
      if (tickers.length > 0) {
        await fetchBatchWindowCandles(
          tickers,
          wallWindow - 900,
          Math.max(nowSec, wallWindow - 899),
        );
      }
    }
  } catch (err) {
    console.warn(
      "kalshi recorder batch prefetch failed — per-market paths will run",
      err instanceof Error ? err.message : err,
    );
  }

  for (const m of markets) {
    try {
      const candles = liveCandles(m);
      const lastC = candles[candles.length - 1];
      if (!lastC) {
        notes.push({ symbol: m.symbol, note: "no candles" });
        continue;
      }
      const windowId = lastC.t;
      const wallWindow = Math.floor(nowSec / 900) * 900;
      const feedAge =
        m.marketTime != null ? nowSec - m.marketTime : Infinity;
      const fresh = feedAge <= 180;

      // 1) Evaluate the edge rule minute by minute for the
      //    previous and current windows (first firing is the
      //    recorded call; Brier row logged at minute 7).
      for (const w of [wallWindow - 900, wallWindow]) {
        if (nowSec < w + EDGE_START_ELAPSED_SEC) continue;
        if (await evaluateEdgeWindow(state, m, w, nowSec, notes)) {
          snapshotsTaken += 1;
          changed = true;
        }
      }

      // 2) While the call is locked, observe the displayed call
      //    for flip accounting: a new direction must show up on 2
      //    recorder runs in a row before the confirmed direction
      //    changes — one wobbly reading is not a flip.
      const snap = state.snapshots[snapshotKey(m.symbol, wallWindow)];
      if (snap && fresh && isCallLive(nowSec)) {
        const signal = snap.ticker
          ? await fetchKalshiWindowSignal(
              m.symbol,
              snap.ticker,
              wallWindow,
              nowSec,
            )
          : null;
        // With a contract, a failed history fetch means no honest
        // observation this run — never a trend-only guess. Without
        // a contract the call is trend-only by design.
        if (!snap.ticker || signal) {
          const a = analyze(candles, signal ?? kalshiSignal(m), {
            secondsRemaining: wallWindow + 900 - nowSec,
          });
          if (
            a.ready &&
            (a.direction === "up" || a.direction === "down")
          ) {
            const dir = a.direction as CallDir;
            if (dir !== snap.lastDir) {
              if (snap.pendingDir === dir) {
                snap.pendingCount += 1;
                if (snap.pendingCount >= 2) {
                  snap.lastDir = dir;
                  snap.flips += 1;
                  snap.pendingDir = null;
                  snap.pendingCount = 0;
                  notes.push({
                    symbol: m.symbol,
                    note: `confirmed flip to ${dir}`,
                  });
                }
                changed = true;
              } else {
                snap.pendingDir = dir;
                snap.pendingCount = 1;
                changed = true;
              }
            } else if (
              snap.pendingDir !== null ||
              snap.pendingCount !== 0
            ) {
              snap.pendingDir = null;
              snap.pendingCount = 0;
              changed = true;
            }
          }
        }
      }

      // 3) Finalize snapshots whose window has closed.
      for (const key of Object.keys(state.snapshots)) {
        if (!key.startsWith(`${m.symbol}:`)) continue;
        const w = Number(key.slice(m.symbol.length + 1));
        if (!Number.isFinite(w) || w === windowId) continue;
        const snap = state.snapshots[key];
        if (!snap) continue;
        const closed = candles.find((c) => c.t === w);
        if (!closed || closed.c === closed.o) {
          // No closed candle in the data (too old, or a paused feed
          // that never completed the window): drop the snapshot
          // without an outcome — never guess.
          delete state.snapshots[key];
          changed = true;
          notes.push({
            symbol: m.symbol,
            note: `window ${w} dropped (no closed candle)`,
          });
          continue;
        }
        // Recompute the call at the close from complete data: the
        // closed candle plus the Kalshi Yes level at the close.
        let finalDir: CallDir = snap.lastDir;
        const closeCandles = candles.filter((c) => c.t <= w);
        const closeSignal = await fetchKalshiWindowSignal(
          m.symbol,
          snap.ticker,
          w,
          w + 900,
        );
        const aClose = analyze(closeCandles, closeSignal, {
          secondsRemaining: 0,
        });
        const recomputed =
          aClose.ready &&
          (aClose.direction === "up" || aClose.direction === "down");
        if (recomputed) finalDir = aClose.direction as CallDir;
        const out: CallDir = closed.c > closed.o ? "up" : "down";
        const extraFlip =
          recomputed && finalDir !== snap.lastDir ? 1 : 0;
        const totalFlips = snap.flips + extraFlip;
        const flipAtMin =
          totalFlips > 0 || finalDir !== snap.dir
            ? await reconstructFlipMinute({
                symbol: m.symbol,
                ticker: snap.ticker,
                windowStart: w,
                priorCandles: candles,
                closedCandle: closed,
                lockedDir: snap.dir,
                lockElapsedSec: snap.lockElapsedSec ?? 600,
              })
            : null;
        const outcome: WindowOutcome = {
          s: m.symbol,
          w,
          first: snap.dir,
          final: finalDir,
          conf: snap.conf,
          flip: snap.flip,
          flips: totalFlips,
          flipAtMin,
          out,
        };
        if (
          !state.outcomes.some((o) => o.s === outcome.s && o.w === outcome.w)
        ) {
          state.outcomes = [...state.outcomes, outcome].slice(
            -MAX_OUTCOMES,
          );
          finalized += 1;
        }
        delete state.snapshots[key];
        changed = true;
        notes.push({
          symbol: m.symbol,
          note: `window ${w} finalized: ${snap.dir}→${finalDir}, actual ${out}`,
        });
      }
      // 4) Finalize fired edge calls (paper P&L) and complete
      //    scoreboard predictions whose window closed.
      const edgeDone = await finalizeEdgePending(
        state,
        m.symbol,
        candles,
        nowSec,
        notes,
      );
      if (edgeDone > 0) {
        finalized += edgeDone;
        changed = true;
      }
      const notesBefore = notes.length;
      const sbDone = finalizeScoreboardPending(
        state,
        m.symbol,
        candles,
        nowSec,
        notes,
      );
      if (sbDone > 0) scoreboardFinalized += sbDone;
      if (sbDone > 0 || notes.length > notesBefore) changed = true;
    } catch (err) {
      notes.push({
        symbol: m.symbol,
        note: `skipped: ${err instanceof Error ? err.message : "error"}`,
      });
    }
  }

  // Prune stale edge-check bookkeeping.
  if (state.edgeChecked) {
    const wallWindow = Math.floor(nowSec / 900) * 900;
    for (const key of Object.keys(state.edgeChecked)) {
      const w = Number(key.slice(key.lastIndexOf(":") + 1));
      if (Number.isFinite(w) && w < wallWindow - 7200) {
        delete state.edgeChecked[key];
        changed = true;
      }
    }
  }
  // Prune old sat-out decision records (counts/recent list keep the
  // history); candidates only ever reach one window back.
  if (state.satOutDecisions) {
    const wallWindow = Math.floor(nowSec / 900) * 900;
    for (const key of Object.keys(state.satOutDecisions)) {
      const w = Number(key.slice(key.lastIndexOf(":") + 1));
      if (Number.isFinite(w) && w < wallWindow - 7200) {
        delete state.satOutDecisions[key];
        changed = true;
      }
    }
  }

  return {
    state,
    result: {
      changed,
      snapshots: snapshotsTaken,
      finalized,
      scoreboardFinalized,
      notes,
    },
  };
}
