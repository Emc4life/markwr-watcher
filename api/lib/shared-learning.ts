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
// A snapshot is the window's HARD CALL — the call made 10 minutes
// into the window, 5 minutes before it closes — reconstructed as
// of that 10-minute mark from history (Yahoo 1-minute bars for the
// forming candle, Kalshi 1-minute candlesticks for the Yes-price
// movement, both truncated at the mark), no matter when the
// recorder actually runs. The trigger jitters by several minutes,
// so runs land before the hard call exists and after windows
// close; reconstruction keeps every snapshot meaning the same
// thing. First snapshot wins; a window whose history is
// unavailable is skipped, never faked from later data. When the
// window closes, the snapshot is finalized into one outcome and
// deleted. The recorder is the only writer, so there is no write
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
import { analyze, type KalshiSignal } from "../../src/analysis.js";
import {
  flipBucket,
  HARD_CALL_ELAPSED_SEC,
  isCallLive,
  kalshiSignal,
  liveCandles,
  type CallDir,
  type FlipBucket,
  type SharedStats,
  type StrengthBucket,
  type WindowOutcome,
} from "../../src/learning-core.js";
import type { Market } from "./markets.js";
import {
  fetchKalshiTickerForWindow,
  fetchKalshiWindowSignal,
} from "./kalshi-history.js";
import {
  fetchMinuteBars,
  reconstructFormingCandle,
} from "./candle-history.js";

export const STATE_PATHNAME = "learning-state.json";
const MAX_OUTCOMES = 500;

export interface Snapshot {
  ticker: string | null; // the window's Kalshi contract ticker (for finalize); null when no contract existed
  dir: CallDir; // hard-call direction, as of 10 minutes into the window
  conf: StrengthBucket; // confidence bucket at the hard call
  flip: FlipBucket; // flip-risk bucket at the hard call
  lastDir: CallDir; // last confirmed direction observed while open
  pendingDir: CallDir | null; // direction awaiting its 2nd sighting
  pendingCount: number;
  flips: number; // confirmed flips observed while the window was open
}

export interface SharedLearningState {
  snapshots: Record<string, Snapshot>;
  outcomes: WindowOutcome[];
  updatedAt: string | null;
}

export function emptyState(): SharedLearningState {
  return { snapshots: {}, outcomes: [], updatedAt: null };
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
      out: o.out,
    });
    recent[o.s] = list.slice(-12);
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
  notes: TickNote[];
}

function snapshotKey(symbol: string, windowStart: number): string {
  return `${symbol}:${windowStart}`;
}

/**
 * Snapshots one window's hard call, reconstructed as of the
 * 10-minute mark: the forming candle rebuilt from Yahoo 1-minute
 * bars up to the mark, the Kalshi Yes movement truncated at the
 * mark, then the same analyze() the site runs. Returns true when a
 * snapshot was taken. When any history needed for an honest
 * reconstruction is unavailable — thin 1-minute bars, a contract
 * that cannot be resolved, missing Kalshi candlesticks — the
 * window is skipped with a note, never faked from later data. The
 * one trend-only case is a current window where Kalshi confirms
 * no contract is open: the site's hard call was trend-only too.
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
  );
  if (!forming) {
    notes.push({
      symbol: m.symbol,
      note: `window ${w} skipped (1-minute bars too thin to reconstruct the hard call)`,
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
    // the site's hard call rested on the price trend alone, and so
    // does this snapshot.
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

  const a = analyze([...prior.slice(-119), forming], signal);
  if (!a.ready || (a.direction !== "up" && a.direction !== "down")) {
    notes.push({
      symbol: m.symbol,
      note: `window ${w} skipped (call not ready)`,
    });
    return false;
  }
  const dir = a.direction as CallDir;
  state.snapshots[snapshotKey(m.symbol, w)] = {
    ticker,
    dir,
    conf: a.strengthLabel as StrengthBucket,
    flip: flipBucket(a.flipRisk),
    lastDir: dir,
    pendingDir: null,
    pendingCount: 0,
    flips: 0,
  };
  notes.push({
    symbol: m.symbol,
    note: `hard-call snapshot ${dir} (${a.strengthLabel}, flip risk ${a.flipRisk}) for window ${w}`,
  });
  return true;
}

/**
 * One recorder pass over fresh market data. For each market it
 * snapshots the hard call of every recent window whose 10-minute
 * mark has passed (the previous window first, so a run that landed
 * early last cycle recovers it), observes the current window's
 * displayed call while the hard call is live for flip accounting,
 * and finalizes snapshots whose window has closed. Never throws: a
 * bad market is skipped with a note, and the rest still record.
 */
export async function recordTick(
  state: SharedLearningState,
  markets: Market[],
  nowSec: number,
): Promise<{ state: SharedLearningState; result: TickResult }> {
  const notes: TickNote[] = [];
  let snapshotsTaken = 0;
  let finalized = 0;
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

      // 1) Snapshot hard calls whose 10-minute mark has passed.
      //    Dedupe by symbol+window; the first snapshot wins.
      for (const w of [wallWindow - 900, wallWindow]) {
        if (nowSec < w + HARD_CALL_ELAPSED_SEC) continue;
        if (state.snapshots[snapshotKey(m.symbol, w)]) continue;
        if (
          state.outcomes.some((o) => o.s === m.symbol && o.w === w)
        ) {
          continue;
        }
        if (await snapshotHardCall(state, m, w, nowSec, notes)) {
          snapshotsTaken += 1;
          changed = true;
        }
      }

      // 2) While the hard call is live, observe the displayed call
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
          const a = analyze(candles, signal ?? kalshiSignal(m));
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
        // closed candle plus the window's full Kalshi movement.
        let finalDir: CallDir = snap.lastDir;
        const closeCandles = candles.filter((c) => c.t <= w);
        const closeSignal = await fetchKalshiWindowSignal(
          m.symbol,
          snap.ticker,
          w,
          w + 900,
        );
        const aClose = analyze(closeCandles, closeSignal);
        const recomputed =
          aClose.ready &&
          (aClose.direction === "up" || aClose.direction === "down");
        if (recomputed) finalDir = aClose.direction as CallDir;
        const out: CallDir = closed.c > closed.o ? "up" : "down";
        const extraFlip =
          recomputed && finalDir !== snap.lastDir ? 1 : 0;
        const outcome: WindowOutcome = {
          s: m.symbol,
          w,
          first: snap.dir,
          final: finalDir,
          conf: snap.conf,
          flip: snap.flip,
          flips: snap.flips + extraFlip,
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
    } catch (err) {
      notes.push({
        symbol: m.symbol,
        note: `skipped: ${err instanceof Error ? err.message : "error"}`,
      });
    }
  }

  return {
    state,
    result: { changed, snapshots: snapshotsTaken, finalized, notes },
  };
}
