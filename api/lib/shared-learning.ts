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
  decideLock,
  flipBucket,
  HARD_CALL_ELAPSED_SEC,
  isCallLive,
  kalshiSignal,
  liveCandles,
  scoreboardSummary,
  thinReason,
  type CallDir,
  type FlipBucket,
  type ScoreboardRow,
  type SharedStats,
  type StrengthBucket,
  type WindowOutcome,
} from "../../src/learning-core.js";
import type { Market } from "./markets.js";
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
  decision: "locked" | "sat-out";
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
  updatedAt: string | null;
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
    const pm = perMarket[o.s] ?? { held: 0, total: 0 };
    pm.total += 1;
    if (o.first === o.final) {
      pm.held += 1;
      held += 1;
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
      out: o.out,
    });
    recent[o.s] = list.slice(-12);
  }
  const satOutRecent: NonNullable<SharedStats["satOutRecent"]> = {};
  for (const r of state.satOutRecent ?? []) {
    const list = satOutRecent[r.s] ?? [];
    list.push({ w: r.w, flipRisk: r.flipRisk, reason: r.reason });
    satOutRecent[r.s] = list.slice(-12);
  }
  return {
    ok: true,
    empty: state.outcomes.length === 0,
    updatedAt: state.updatedAt,
    total: state.outcomes.length,
    held,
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
 * Decides one window's lock, reconstructed as of the 7-minute
 * mark: the forming candle rebuilt from Yahoo 1-minute bars up to
 * the mark, the Kalshi Yes level at the mark (from candlesticks
 * truncated there), then
 * the same analyze() the site runs. Flip risk under 40 stores a
 * locked snapshot; 40 or higher records a sat-out window (counted,
 * no outcome, never a later lock). Returns true when a decision
 * was recorded. When any history needed for an honest
 * reconstruction is unavailable — thin 1-minute bars, a contract
 * that cannot be resolved, missing Kalshi candlesticks — the
 * window is skipped with a note, never faked from later data. The
 * one trend-only case is a current window where Kalshi confirms
 * no contract is open: the site's lock check was trend-only too.
 */
async function snapshotHardCall(
  state: SharedLearningState,
  m: Market,
  w: number,
  nowSec: number,
  notes: TickNote[],
): Promise<boolean> {
  const prior = m.candles.filter((c) => c.t < w);
  if (prior.length < 30) {
    notes.push({
      symbol: m.symbol,
      note: `window ${w} skipped (not enough candle history)`,
    });
    return false;
  }
  const bars = await fetchMinuteBars(
    m.symbol,
    w,
    w + HARD_CALL_ELAPSED_SEC,
  );
  if (!bars || bars.length === 0) {
    notes.push({
      symbol: m.symbol,
      note: `window ${w} skipped (no 1-minute bars — market closed or history unavailable)`,
    });
    return false;
  }
  const windowCandle = m.candles.find((c) => c.t === w);
  const forming = reconstructFormingCandle(
    bars,
    w,
    windowCandle?.o ?? null,
    HARD_CALL_ELAPSED_SEC,
  );
  if (!forming) {
    notes.push({
      symbol: m.symbol,
      note: `window ${w} skipped (1-minute bars too thin to reconstruct the lock check)`,
    });
    return false;
  }

  const wallWindow = Math.floor(nowSec / 900) * 900;
  let ticker: string | null = null;
  let signal: KalshiSignal | null = null;
  if (w === wallWindow && m.kalshi && m.kalshi.closeTime === w + 900) {
    ticker = m.kalshi.ticker;
  } else if (w === wallWindow && !m.kalshi && !m.kalshiError) {
    // Kalshi answered and lists no open contract for this window:
    // the site's lock check rested on the price trend alone, and so
    // does this decision.
    ticker = null;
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
  if (ticker) {
    signal = await fetchKalshiWindowSignal(
      m.symbol,
      ticker,
      w,
      w + HARD_CALL_ELAPSED_SEC,
    );
    if (!signal) {
      notes.push({
        symbol: m.symbol,
        note: `window ${w} skipped (Kalshi history unavailable)`,
      });
      return false;
    }
  }

  const a = analyze([...prior.slice(-119), forming], signal, {
    secondsRemaining: 900 - HARD_CALL_ELAPSED_SEC,
  });
  if (!a.ready || (a.direction !== "up" && a.direction !== "down")) {
    notes.push({
      symbol: m.symbol,
      note: `window ${w} skipped (call not ready)`,
    });
    return false;
  }
  const dir = a.direction as CallDir;
  // Thin market at the check (spread over 10¢ or under 100
  // contracts traded, from the candlesticks truncated at the mark):
  // no call, sat out with reason "thin", whatever flip risk says.
  const thin = signal
    ? thinReason(signal.yesSpread, signal.yesVolume)
    : null;
  const decision =
    thin != null ||
    decideLock(HARD_CALL_ELAPSED_SEC, a.flipRisk) === "sat-out"
      ? "sat-out"
      : "locked";
  // Scoreboard: log our probability and the market's at the check,
  // locked or sat out, so both can be Brier-scored at the close.
  // Only when a live Kalshi price exists — without one there is no
  // market number to score against, and inventing one would lie.
  if (a.marketProbUp != null) {
    state.scoreboardPending = state.scoreboardPending ?? {};
    const key = snapshotKey(m.symbol, w);
    if (
      !state.scoreboardPending[key] &&
      !(state.scoreboard ?? []).some((r) => r.s === m.symbol && r.w === w)
    ) {
      state.scoreboardPending[key] = {
        s: m.symbol,
        w,
        modelProbUp: Math.round(a.adjustedProbUp * 100) / 100,
        marketProbUp: Math.round(a.marketProbUp * 100) / 100,
        modelVersion: MODEL_VERSION,
        decision,
        flipRisk: a.flipRisk,
      };
    }
  }
  if (decision === "sat-out") {
    state.satOutDecisions = state.satOutDecisions ?? {};
    state.satOutDecisions[snapshotKey(m.symbol, w)] = {
      flipRisk: a.flipRisk,
      reason: thin != null ? "thin" : "flip",
    };
    state.satOutCount = (state.satOutCount ?? 0) + 1;
    state.satOutByMarket = state.satOutByMarket ?? {};
    state.satOutByMarket[m.symbol] =
      (state.satOutByMarket[m.symbol] ?? 0) + 1;
    state.satOutRecent = [
      ...(state.satOutRecent ?? []),
      {
        s: m.symbol,
        w,
        flipRisk: a.flipRisk,
        reason: thin != null ? ("thin" as const) : ("flip" as const),
      },
    ].slice(-MAX_OUTCOMES);
    notes.push({
      symbol: m.symbol,
      note:
        thin != null
          ? `sat out window ${w} (too thin to call at the 7-minute check: ${thin === "spread" ? `spread ${signal?.yesSpread?.toFixed(1)}¢` : `volume ${Math.round(signal?.yesVolume ?? 0)} contracts`} — no call)`
          : `sat out window ${w} (flip risk ${a.flipRisk} at the 7-minute check — no call)`,
    });
    return true;
  }
  state.snapshots[snapshotKey(m.symbol, w)] = {
    ticker,
    dir,
    conf: a.strengthLabel as StrengthBucket,
    flip: flipBucket(a.flipRisk),
    lockElapsedSec: HARD_CALL_ELAPSED_SEC,
    lastDir: dir,
    pendingDir: null,
    pendingCount: 0,
    flips: 0,
  };
  notes.push({
    symbol: m.symbol,
    note: `locked ${dir} (${a.strengthLabel}, flip risk ${a.flipRisk}) for window ${w}`,
  });
  return true;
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

      // 1) Decide locks whose 7-minute mark has passed. Dedupe by
      //    symbol+window; the first decision wins.
      for (const w of [wallWindow - 900, wallWindow]) {
        if (nowSec < w + HARD_CALL_ELAPSED_SEC) continue;
        if (state.snapshots[snapshotKey(m.symbol, w)]) continue;
        if (state.satOutDecisions?.[snapshotKey(m.symbol, w)]) continue;
        if (
          state.outcomes.some((o) => o.s === m.symbol && o.w === w)
        ) {
          continue;
        }
        if (
          (state.satOutRecent ?? []).some(
            (o) => o.s === m.symbol && o.w === w,
          )
        ) {
          continue;
        }
        if (await snapshotHardCall(state, m, w, nowSec, notes)) {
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
      // 4) Complete scoreboard predictions whose window closed
      //    (locked and sat-out alike).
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
