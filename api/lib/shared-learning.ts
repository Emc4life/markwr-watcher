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
// A snapshot is the call as first observed while a window is live
// (first observation wins). When the window closes, the snapshot is
// finalized into one outcome and deleted. The recorder is the only
// writer, so there is no write contention; a 15-minute trigger
// cadence is assumed, but the code is idempotent at any cadence.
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
import { analyze } from "../../src/analysis.js";
import {
  flipBucket,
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
import { fetchKalshiWindowSignal } from "./kalshi-history.js";

export const STATE_PATHNAME = "learning-state.json";
const MAX_OUTCOMES = 500;

export interface Snapshot {
  ticker: string | null; // the window's Kalshi contract ticker (for finalize)
  dir: CallDir; // call direction when first observed live
  conf: StrengthBucket; // confidence bucket at first observation
  flip: FlipBucket; // flip-risk bucket at first observation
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
  }
  return {
    ok: true,
    empty: state.outcomes.length === 0,
    updatedAt: state.updatedAt,
    total: state.outcomes.length,
    held,
    perMarket,
    accuracy,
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
 * One recorder pass over fresh market data. For each market it
 * finalizes snapshots whose window has closed and snapshots (or
 * updates) the current window's call when live. Never throws: a bad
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
      const feedAge =
        m.marketTime != null ? nowSec - m.marketTime : Infinity;
      const fresh = feedAge <= 180;

      // 1) Finalize snapshots whose window has closed.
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

      if (!fresh) {
        notes.push({ symbol: m.symbol, note: "feed stale, skipped" });
        continue;
      }

      // 2) Snapshot (or update) the current window's call, when live.
      if (!isCallLive(nowSec)) continue;
      const signal = await fetchKalshiWindowSignal(
        m.symbol,
        m.kalshi?.ticker ?? null,
        windowId,
        nowSec,
      );
      // kalshiSignal() reads the fresh contract's (movement-less)
      // fields; the reconstructed window signal replaces them when
      // available, so the call sees the same Yes movement the
      // browser tracks live.
      const merged = signal ?? kalshiSignal(m);
      const a = analyze(candles, merged);
      if (!a.ready || (a.direction !== "up" && a.direction !== "down")) {
        notes.push({ symbol: m.symbol, note: "call not ready" });
        continue;
      }
      const dir = a.direction as CallDir;
      const key = snapshotKey(m.symbol, windowId);
      const snap = state.snapshots[key];
      if (!snap) {
        state.snapshots[key] = {
          ticker: m.kalshi?.ticker ?? null,
          dir,
          conf: a.strengthLabel as StrengthBucket,
          flip: flipBucket(a.flipRisk),
          lastDir: dir,
          pendingDir: null,
          pendingCount: 0,
          flips: 0,
        };
        snapshotsTaken += 1;
        changed = true;
        notes.push({
          symbol: m.symbol,
          note: `snapshot ${dir} (${a.strengthLabel}, flip risk ${a.flipRisk})`,
        });
      } else if (dir !== snap.lastDir) {
        // New direction: it must show up on 2 recorder runs in a row
        // before the confirmed direction changes — one wobbly
        // reading is not a flip.
        if (snap.pendingDir === dir) {
          snap.pendingCount += 1;
          if (snap.pendingCount >= 2) {
            snap.lastDir = dir;
            snap.flips += 1;
            snap.pendingDir = null;
            snap.pendingCount = 0;
            changed = true;
            notes.push({
              symbol: m.symbol,
              note: `confirmed flip to ${dir}`,
            });
          } else {
            changed = true;
          }
        } else {
          snap.pendingDir = dir;
          snap.pendingCount = 1;
          changed = true;
        }
      } else if (snap.pendingDir !== null || snap.pendingCount !== 0) {
        snap.pendingDir = null;
        snap.pendingCount = 0;
        changed = true;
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
