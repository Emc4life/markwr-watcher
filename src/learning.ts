// On-device learning for the calls: every 15-minute window's outcome
// is remembered in this browser only (localStorage), so the app can
// say, in plain words, how past calls like this one actually did.
// Nothing leaves the device: no network calls, no backend, no cost.
//
// The trend math in analysis.ts never changes. Learning only affects
// what is DISPLAYED:
//   - hold lines and accuracy notes, from windows the device has seen
//     finish ("calls like this one have held 8 times out of 10");
//   - the lock check: at the first poll 7 minutes into the window,
//     the call locks only if flip risk is under 40. At 40 or higher
//     there is no call that window at all — the lean keeps showing
//     and no outcome is recorded (the sat-out window is remembered
//     only so the app can count it). Once locked, the DISPLAYED
//     call only changes sides after the new direction shows up on
//     2 data polls in a row, so one wobbly reading cannot flip the
//     card. Before the check the card shows a probability lean.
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
  decideLock,
  fetchSharedStats,
  flipBucket,
  HARD_CALL_ELAPSED_SEC,
  kalshiSignal,
  liveCandles,
  thinReason,
  type CallDir,
  type ConfirmedCall,
  type LockStatus,
  type SatOutWindow,
  type FlipBucket,
  type LearningState,
  type SharedStats,
  type StrengthBucket,
  type WindowOutcome,
} from "./learning-core";

// Re-exported so existing imports from "./learning" keep working.
export {
  accuracyByConfidence,
  decideLock,
  flipBucket,
  HARD_CALL_ELAPSED_SEC,
  LOCK_FLIP_RISK_THRESHOLD,
  holdLine,
  holdStats,
  isCallLive,
  kalshiSignal,
  learningNote,
  liveCandles,
  receiptLine,
  thinReason,
  scoreboardLine,
  scorecardLine,
  sharedAccuracy,
  sharedHoldLine,
  sharedScorecardLine,
} from "./learning-core";
export type {
  BucketStats,
  CallDir,
  ConfirmedCall,
  LockStatus,
  SatOutWindow,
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
    if (!raw) return { outcomes: [], satOuts: [] };
    const parsed: unknown = JSON.parse(raw);
    if (
      !parsed ||
      typeof parsed !== "object" ||
      !Array.isArray((parsed as { outcomes?: unknown }).outcomes)
    ) {
      return { outcomes: [], satOuts: [] };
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
    const rawSatOuts = (parsed as { satOuts?: unknown }).satOuts;
    const satOuts = (
      Array.isArray(rawSatOuts) ? (rawSatOuts as SatOutWindow[]) : []
    ).filter(
      (o) =>
        o != null &&
        typeof o === "object" &&
        typeof o.s === "string" &&
        typeof o.w === "number" &&
        typeof o.flipRisk === "number",
    );
    return { outcomes, satOuts };
  } catch {
    return { outcomes: [], satOuts: [] };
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
  return { ...state, outcomes };
}

function addSatOut(state: LearningState, o: SatOutWindow): LearningState {
  const satOuts = state.satOuts ?? [];
  if (satOuts.some((x) => x.s === o.s && x.w === o.w)) return state;
  return { ...state, satOuts: [...satOuts, o].slice(-MAX_OUTCOMES) };
}

export function pendingCall(): ConfirmedCall {
  return {
    direction: null,
    flipFrom: null,
    flipAt: null,
    lockStatus: "pending",
    lockedDir: null,
    lockConf: null,
    lockConfidence: null,
    lockFlipRisk: null,
    lockReason: null,
  };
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
  lockStatus: LockStatus;
  firstLive: {
    dir: CallDir;
    conf: StrengthBucket;
    flip: FlipBucket;
    confidence: number;
    flipRisk: number;
  } | null;
  lockFlipRisk: number | null;
  lockReason: "flip" | "thin" | null;
  flips: number;
  firstFlipAt: number | null;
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
    lockStatus: "pending",
    firstLive: null,
    lockFlipRisk: null,
    lockReason: null,
    flips: 0,
    firstFlipAt: null,
    lastDir: null,
    confirmed: null,
    pendingDir: null,
    pendingCount: 0,
    flipFrom: null,
    flipAt: null,
  };
}

function entryCall(entry: TrackEntry): ConfirmedCall {
  return {
    direction: entry.lockStatus === "locked" ? entry.confirmed : null,
    flipFrom: entry.flipFrom,
    flipAt: entry.flipAt,
    lockStatus: entry.lockStatus,
    lockedDir: entry.firstLive?.dir ?? null,
    lockConf: entry.firstLive?.conf ?? null,
    lockConfidence: entry.firstLive?.confidence ?? null,
    lockFlipRisk: entry.lockFlipRisk,
    lockReason: entry.lockReason,
  };
}

/**
 * Watches every market on every data poll (10 seconds) and keeps
 * three things up to date:
 *   1. the one-time lock decision — at the first fresh poll at or
 *      after 7 minutes into the window, flip risk under 40 locks
 *      the call for the rest of the window; 40 or higher means no
 *      call that window at all (never a later lock);
 *   2. the outcome log — when a window rolls over, a locked window
 *      is recorded (only if this device saw the lock and the closed
 *      candle is in the data; ties are skipped, never guessed).
 *      Sat-out windows record no outcome, only a sat-out count;
 *   3. the confirmed call per market — the DISPLAYED locked call,
 *      which only changes sides after the new direction shows up on
 *      2 polls in a row. All reset when the window rolls over. The
 *      probability lean is never recorded as a call.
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
    const wallWindow = Math.floor(nowSec / 900) * 900;
    const elapsed = nowSec - wallWindow;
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
    const publish = (symbol: string, entry: TrackEntry) => {
      const next = entryCall(entry);
      const prev = nextConfirmed.get(symbol);
      if (
        !prev ||
        prev.direction !== next.direction ||
        prev.flipFrom !== next.flipFrom ||
        prev.flipAt !== next.flipAt ||
        prev.lockStatus !== next.lockStatus ||
        prev.lockedDir !== next.lockedDir ||
        prev.lockFlipRisk !== next.lockFlipRisk ||
        prev.lockReason !== next.lockReason
      ) {
        confirmedMap().set(symbol, next);
      }
    };

    for (const m of markets) {
      const candles = liveCandles(m);
      const lastC = candles[candles.length - 1];
      if (!lastC) continue;
      const windowId = lastC.t;
      const feedAge =
        m.marketTime != null ? nowSec - m.marketTime : Infinity;
      const fresh = feedAge <= 180;

      let entry = trackRef.current.get(m.symbol);
      if (!entry || entry.windowId !== windowId) {
        if (entry) {
          // The window that just closed: record it only if it locked
          // and the closed candle is in the data.
          const prev = entry;
          const closed = candles.find((c) => c.t === prev.windowId);
          if (prev.firstLive && closed && closed.c !== closed.o) {
            const outcome: WindowOutcome = {
              s: m.symbol,
              w: prev.windowId,
              first: prev.firstLive.dir,
              final: prev.lastDir ?? prev.firstLive.dir,
              conf: prev.firstLive.conf,
              flip: prev.firstLive.flip,
              flips: prev.flips,
              flipAtMin:
                prev.firstFlipAt != null
                  ? Math.floor((prev.firstFlipAt - prev.windowId) / 60)
                  : null,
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
        publish(m.symbol, entry);
      }

      // Only the current wall-clock window can take the lock check or
      // update a locked call; a stale/paused feed decides nothing.
      if (!fresh || windowId !== wallWindow) continue;
      if (elapsed < HARD_CALL_ELAPSED_SEC) continue;
      const a = analyze(candles, kalshiSignal(m), {
        secondsRemaining: 900 - elapsed,
      });
      if (!a.ready || (a.direction !== "up" && a.direction !== "down")) {
        continue;
      }
      const dir = a.direction as CallDir;

      if (entry.lockStatus === "pending") {
        // The one-time check. A thin market (spread over 10¢ or
        // under 100 contracts traded) sits out too. This decision
        // holds for the window:
        // locked stays locked (the displayed call may still flip
        // with 2-poll confirmation); sat-out never locks later.
        const sig = kalshiSignal(m);
        const thin = sig
          ? thinReason(sig.yesSpread, sig.yesVolume)
          : null;
        entry.lockStatus =
          thin != null ? "sat-out" : decideLock(elapsed, a.flipRisk);
        entry.lockReason =
          entry.lockStatus === "sat-out"
            ? thin != null
              ? "thin"
              : "flip"
            : null;
        entry.lockFlipRisk = a.flipRisk;
        if (entry.lockStatus === "locked") {
          entry.firstLive = {
            dir,
            conf: a.strengthLabel as StrengthBucket,
            flip: flipBucket(a.flipRisk),
            confidence: a.confidence,
            flipRisk: a.flipRisk,
          };
          entry.confirmed = dir;
          entry.lastDir = dir;
        } else {
          const added = addSatOut(nextLearning, {
            s: m.symbol,
            w: windowId,
            flipRisk: a.flipRisk,
            reason: entry.lockReason ?? "flip",
          });
          if (added !== nextLearning) {
            nextLearning = added;
            learningChanged = true;
          }
        }
        publish(m.symbol, entry);
        continue;
      }

      if (entry.lockStatus !== "locked") continue;
      if (entry.confirmed == null) {
        entry.confirmed = dir;
      } else if (dir !== entry.confirmed) {
        // New direction: it must show up on 2 polls in a row before
        // the displayed call changes. One wobbly reading is not a flip.
        if (entry.pendingDir === dir) {
          entry.pendingCount += 1;
          if (entry.pendingCount >= 2) {
            const from = entry.confirmed;
            entry.confirmed = dir;
            entry.flips += 1;
            if (entry.firstFlipAt == null) entry.firstFlipAt = nowSec;
            entry.pendingDir = null;
            entry.pendingCount = 0;
            entry.flipFrom = from;
            entry.flipAt = nowSec;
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
      publish(m.symbol, entry);
    }

    if (learningChanged) {
      setLearning(nextLearning);
      saveLearning(nextLearning);
    }
    if (confirmedChanged) setConfirmed(nextConfirmed);
  }, [markets]);

  const clear = useCallback(() => {
    clearLearningStorage();
    setLearning({ outcomes: [], satOuts: [] });
  }, []);

  return { learning, confirmed, clear };
}
