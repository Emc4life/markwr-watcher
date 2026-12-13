// On-device learning for the calls: every 15-minute window's outcome
// is remembered in this browser only (localStorage), so the app can
// say, in plain words, how past calls like this one actually did.
// Nothing leaves the device: no network calls, no backend, no cost.
//
// The trend math in analysis.ts never changes. Learning only affects
// what is DISPLAYED:
//   - hold lines and accuracy notes, from windows the device has seen
//     finish ("calls like this one have held 8 times out of 10");
//   - flip confirmation: once the hard call is live (the last 5
//     minutes of the window), the DISPLAYED call only changes sides
//     after the new direction shows up on 2 data polls in a row, so
//     one wobbly reading cannot flip the card. Before the hard call
//     the card shows a probability lean, which learning does not
//     record — outcomes start at the hard call.
//
// The pure helpers live in ./learning-core (shared with the
// server-side recorder); this file owns the browser storage and the
// React hooks. The shared server-side stats (from /api/learning) are
// fetched by useSharedStats below and preferred when they exist —
// the on-device numbers remain the fallback.

import { useCallback, useEffect, useRef, useState } from "react";
import { analyze } from "./analysis";
import type { MarketData } from "./api";
import {
  fetchSharedStats,
  flipBucket,
  isCallLive,
  kalshiSignal,
  liveCandles,
  type CallDir,
  type ConfirmedCall,
  type FlipBucket,
  type LearningState,
  type SharedStats,
  type StrengthBucket,
  type WindowOutcome,
} from "./learning-core";

// Re-exported so existing imports from "./learning" keep working.
export {
  accuracyByConfidence,
  flipBucket,
  HARD_CALL_ELAPSED_SEC,
  holdLine,
  holdStats,
  isCallLive,
  kalshiSignal,
  learningNote,
  liveCandles,
  scorecardLine,
  sharedAccuracy,
  sharedHoldLine,
  sharedScorecardLine,
} from "./learning-core";
export type {
  BucketStats,
  CallDir,
  ConfirmedCall,
  FlipBucket,
  HoldStats,
  LearningState,
  SharedStats,
  StrengthBucket,
  WindowOutcome,
} from "./learning-core";

const MAX_OUTCOMES = 500;

export const LEARNING_KEY = "mw-learning-v1";

export function loadLearning(): LearningState {
  try {
    const raw = window.localStorage.getItem(LEARNING_KEY);
    if (!raw) return { outcomes: [] };
    const parsed: unknown = JSON.parse(raw);
    if (
      !parsed ||
      typeof parsed !== "object" ||
      !Array.isArray((parsed as { outcomes?: unknown }).outcomes)
    ) {
      return { outcomes: [] };
    }
    const outcomes = (
      (parsed as { outcomes: unknown[] }).outcomes as WindowOutcome[]
    ).filter(
      (o) =>
        o != null &&
        typeof o === "object" &&
        typeof (o as WindowOutcome).s === "string" &&
        typeof (o as WindowOutcome).w === "number" &&
        ((o as WindowOutcome).first === "up" ||
          (o as WindowOutcome).first === "down") &&
        ((o as WindowOutcome).final === "up" ||
          (o as WindowOutcome).final === "down") &&
        ((o as WindowOutcome).out === "up" ||
          (o as WindowOutcome).out === "down"),
    );
    return { outcomes };
  } catch {
    return { outcomes: [] };
  }
}

function saveLearning(state: LearningState): void {
  try {
    window.localStorage.setItem(LEARNING_KEY, JSON.stringify(state));
  } catch {
    // Private mode or blocked storage: learning just doesn't persist.
  }
}

export function clearLearningStorage(): void {
  try {
    window.localStorage.removeItem(LEARNING_KEY);
  } catch {
    // Nothing to do — the log was never stored.
  }
}

function addOutcome(state: LearningState, o: WindowOutcome): LearningState {
  if (state.outcomes.some((x) => x.s === o.s && x.w === o.w)) return state;
  const outcomes = [...state.outcomes, o].slice(-MAX_OUTCOMES);
  return { outcomes };
}

// --- Shared (server-side) stats --------------------------------------

/**
 * Fetches the shared aggregates from /api/learning on mount and
 * every 60 seconds. Returns null until the first successful fetch
 * with real data — the caller falls back to the on-device numbers.
 * Never throws; a failed fetch just leaves the previous value (or
 * null) in place.
 */
export function useSharedStats(): SharedStats | null {
  const [shared, setShared] = useState<SharedStats | null>(null);
  useEffect(() => {
    let cancelled = false;
    const load = async () => {
      const s = await fetchSharedStats();
      if (!cancelled && s) setShared(s);
    };
    void load();
    const id = setInterval(() => void load(), 60_000);
    return () => {
      cancelled = true;
      clearInterval(id);
    };
  }, []);
  return shared;
}

// --- Per-window tracking ------------------------------------------------

interface TrackEntry {
  windowId: number;
  firstLive: {
    dir: CallDir;
    conf: StrengthBucket;
    flip: FlipBucket;
  } | null;
  flips: number;
  lastDir: CallDir | null; // last confirmed direction seen in this window
  confirmed: CallDir | null;
  pendingDir: CallDir | null;
  pendingCount: number;
  flipFrom: CallDir | null;
  flipAt: number | null;
}

function newEntry(windowId: number): TrackEntry {
  return {
    windowId,
    firstLive: null,
    flips: 0,
    lastDir: null,
    confirmed: null,
    pendingDir: null,
    pendingCount: 0,
    flipFrom: null,
    flipAt: null,
  };
}

/**
 * Watches every market on every data poll (10 seconds) and keeps two
 * things up to date:
 *   1. the outcome log — when a window rolls over, the window that
 *      just closed is recorded (only if this device saw its hard
 *      call, 10 minutes into the window, and the closed candle is
 *      in the data; ties are skipped, never guessed);
 *   2. the confirmed call per market — the DISPLAYED hard call,
 *      which only changes sides after the new direction shows up on
 *      2 polls in a row. Both reset when the window rolls over. The
 *      probability lean shown before the hard call is not recorded.
 */
export function useCallLearning(markets: MarketData[]): {
  learning: LearningState;
  confirmed: Map<string, ConfirmedCall>;
  clear: () => void;
} {
  const [learning, setLearning] = useState<LearningState>(() =>
    loadLearning(),
  );
  const [confirmed, setConfirmed] = useState<Map<string, ConfirmedCall>>(
    new Map(),
  );
  const trackRef = useRef(new Map<string, TrackEntry>());
  const learningRef = useRef(learning);
  const confirmedRef = useRef(confirmed);
  learningRef.current = learning;
  confirmedRef.current = confirmed;

  useEffect(() => {
    if (markets.length === 0) return;
    const nowSec = Math.floor(Date.now() / 1000);
    let nextLearning = learningRef.current;
    let learningChanged = false;
    let nextConfirmed = confirmedRef.current;
    let confirmedChanged = false;
    const confirmedMap = (): Map<string, ConfirmedCall> => {
      if (!confirmedChanged) {
        nextConfirmed = new Map(confirmedRef.current);
        confirmedChanged = true;
      }
      return nextConfirmed;
    };

    for (const m of markets) {
      const candles = liveCandles(m);
      const lastC = candles[candles.length - 1];
      if (!lastC) continue;
      const windowId = lastC.t;
      const feedAge =
        m.marketTime != null ? nowSec - m.marketTime : Infinity;
      // A paused feed does not advance: its window never rolls over
      // here, so no outcome is recorded from stale candles.
      const live = feedAge <= 180 && isCallLive(nowSec);

      let entry = trackRef.current.get(m.symbol);
      if (!entry || entry.windowId !== windowId) {
        if (entry) {
          // The window that just closed: record it if this device
          // saw its hard call and the closed candle is in the data.
          const prev = entry;
          const closed = candles.find((c) => c.t === prev.windowId);
          if (
            prev.firstLive &&
            closed &&
            closed.c !== closed.o
          ) {
            const outcome: WindowOutcome = {
              s: m.symbol,
              w: prev.windowId,
              first: prev.firstLive.dir,
              final: prev.lastDir ?? prev.firstLive.dir,
              conf: prev.firstLive.conf,
              flip: prev.firstLive.flip,
              flips: prev.flips,
              out: closed.c > closed.o ? "up" : "down",
            };
            const added = addOutcome(nextLearning, outcome);
            if (added !== nextLearning) {
              nextLearning = added;
              learningChanged = true;
            }
          }
        }
        entry = newEntry(windowId);
        trackRef.current.set(m.symbol, entry);
        const prev = nextConfirmed.get(m.symbol);
        if (
          prev &&
          (prev.direction !== null ||
            prev.flipFrom !== null ||
            prev.flipAt !== null)
        ) {
          confirmedMap().set(m.symbol, {
            direction: null,
            flipFrom: null,
            flipAt: null,
          });
        }
      }

      if (!live) continue;
      const a = analyze(candles, kalshiSignal(m));
      if (
        !a.ready ||
        (a.direction !== "up" && a.direction !== "down")
      ) {
        continue;
      }
      const dir = a.direction as CallDir;
      if (!entry.firstLive) {
        entry.firstLive = {
          dir,
          conf: a.strengthLabel as StrengthBucket,
          flip: flipBucket(a.flipRisk),
        };
      }
      if (entry.confirmed == null) {
        // First hard-call poll of the window: the call is what it is.
        entry.confirmed = dir;
        confirmedMap().set(m.symbol, {
          direction: dir,
          flipFrom: null,
          flipAt: null,
        });
      } else if (dir !== entry.confirmed) {
        // New direction: it must show up on 2 polls in a row before
        // the displayed call changes. One wobbly reading is not a flip.
        if (entry.pendingDir === dir) {
          entry.pendingCount += 1;
          if (entry.pendingCount >= 2) {
            const from = entry.confirmed;
            entry.confirmed = dir;
            entry.flips += 1;
            entry.pendingDir = null;
            entry.pendingCount = 0;
            entry.flipFrom = from;
            entry.flipAt = nowSec;
            confirmedMap().set(m.symbol, {
              direction: dir,
              flipFrom: from,
              flipAt: nowSec,
            });
          }
        } else {
          entry.pendingDir = dir;
          entry.pendingCount = 1;
        }
      } else {
        entry.pendingDir = null;
        entry.pendingCount = 0;
      }
      entry.lastDir = entry.confirmed;
    }

    if (learningChanged) {
      setLearning(nextLearning);
      saveLearning(nextLearning);
    }
    if (confirmedChanged) setConfirmed(nextConfirmed);
  }, [markets]);

  const clear = useCallback(() => {
    clearLearningStorage();
    setLearning({ outcomes: [] });
  }, []);

  return { learning, confirmed, clear };
}
