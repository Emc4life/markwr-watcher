// On-device learning for the calls: every 15-minute window's outcome
// is remembered in this browser only (localStorage), so the app can
// say, in plain words, how past calls like this one actually did.
// Nothing leaves the device: no network calls, no backend, no cost.
//
// The trend math in analysis.ts never changes. Learning only affects
// what is DISPLAYED:
//   - hold lines and accuracy notes, from windows the device has seen
//     finish ("calls like this one have held 8 times out of 10");
//   - edge-only calls (2026-12-13): from minute 2, the first poll
//     where our model probability beats the ask by more than fees
//     + spread + safety records the window's one edge call. Most
//     windows never fire — "market looks right, no edge" — and no
//     outcome is recorded. Thin/stale/paused feeds never fire.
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
  EDGE_START_ELAPSED_SEC,
  evaluateEdge,
  fetchSharedStats,
  flipBucket,
  isDelayedCommodity,
  kalshiSignal,
  liveCandles,
  paperPnlPts,
  thinReason,
  type CallDir,
  type ConfirmedCall,
  type SatOutWindow,
  type LearningState,
  type SharedStats,
  type StrengthBucket,
  type WindowOutcome,
} from "./learning-core";

// Re-exported so existing imports from "./learning" keep working.
export {
  accuracyByConfidence,
  COMMODITY_DELAY_LABEL,
  COMMODITY_TRADING_MAX_AGE_SEC,
  EDGE_SAFETY_PTS,
  EDGE_START_ELAPSED_SEC,
  evaluateEdge,
  flipBucket,
  holdLine,
  holdStats,
  isFinalKnown,
  isDelayedCommodity,
  kalshiFeePts,
  kalshiSignal,
  learningNote,
  liveCandles,
  paperLine,
  paperPnlPts,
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
  CallStatus,
  ConfirmedCall,
  EdgeCallRecord,
  EdgeEvaluation,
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

export function pendingCall(): ConfirmedCall {
  return {
    status: "watching",
    edgeDir: null,
    edgeElapsedSec: null,
    edgeAsk: null,
    edgeAfterFeesPts: null,
    modelProbUpAtCall: null,
    marketProbUpAtCall: null,
    conf: null,
    flipRiskAtCall: null,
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
  call: ConfirmedCall;
  conf: StrengthBucket | null;
  flipRisk: number | null;
  // Direction tracking after the edge call fires, for an honest
  // final/flips at rollover (2026-12-15): last confirmed direction
  // (2-poll confirmation), when it was last observed, flip count.
  lastDir: CallDir | null;
  pendingDir: CallDir | null;
  pendingCount: number;
  flips: number;
  flipAtMin: number | null;
  lastObservedElapsed: number | null;
}

function newEntry(windowId: number): TrackEntry {
  return {
    windowId,
    call: pendingCall(),
    conf: null,
    flipRisk: null,
    lastDir: null,
    pendingDir: null,
    pendingCount: 0,
    flips: 0,
    flipAtMin: null,
    lastObservedElapsed: null,
  };
}

/**
 * Watches every market on every data poll (10 seconds):
 *   1. edge detection — from minute 2 of the window, the first
 *      poll where our model probability beats the ask by more
 *      than fees + spread + safety records the window's one edge
 *      call (thin/stale/paused feeds never fire);
 *   2. the outcome log — when a window rolls over, an edge call
 *      is recorded with its paper P&L (only if this device saw it
 *      fire and the closed candle is in the data; ties skipped).
 *      No-edge windows record nothing.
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
    const publish = (symbol: string, entry: TrackEntry) => {
      const prev = nextConfirmed.get(symbol);
      if (prev !== entry.call) {
        if (!confirmedChanged) {
          nextConfirmed = new Map(confirmedRef.current);
          confirmedChanged = true;
        }
        nextConfirmed.set(symbol, entry.call);
      }
    };

    for (const m of markets) {
      const candles = liveCandles(m);
      const lastC = candles[candles.length - 1];
      if (!lastC) continue;
      const windowId = lastC.t;
      const feedAge =
        m.marketTime != null ? nowSec - m.marketTime : Infinity;
      const fresh = feedAge <= 180 && !m.stale && !(m.kalshi?.stale ?? false);

      let entry = trackRef.current.get(m.symbol);
      if (!entry || entry.windowId !== windowId) {
        if (entry && entry.call.status === "edge" && entry.call.edgeDir) {
          const prev = entry;
          const closed = candles.find((c) => c.t === prev.windowId);
          if (closed && closed.c !== closed.o) {
            const out: CallDir = closed.c > closed.o ? "up" : "down";
            const outcome: WindowOutcome = {
              s: m.symbol,
              w: prev.windowId,
              first: prev.call.edgeDir as CallDir,
              // Final = last confirmed direction this device
              // observed; only claimed as known when it was seen
              // in the window's final minute. Otherwise the row
              // is excluded from held/flipped (honesty fix
              // 2026-12-15 — final used to be copied from the
              // call direction by construction).
              final: prev.lastDir ?? (prev.call.edgeDir as CallDir),
              conf: prev.conf ?? "Weak",
              flip: flipBucket(prev.flipRisk ?? 50),
              flips: prev.flips,
              flipAtMin: prev.flipAtMin,
              finalKnown:
                prev.lastDir != null &&
                (prev.lastObservedElapsed ?? 0) >= 840,
              out,
              kind: "edge",
              edgeMinute: Math.floor(
                (prev.call.edgeElapsedSec ?? 0) / 60,
              ),
              ask: prev.call.edgeAsk ?? undefined,
              pnlPts:
                prev.call.edgeAsk != null
                  ? paperPnlPts({
                      dir: prev.call.edgeDir as CallDir,
                      ask: prev.call.edgeAsk,
                      out,
                      feeMultiplier: prev.call.feeMultiplier ?? null,
                    })
                  : undefined,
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

      // Delayed commodities never fire edge calls (2026-12-14):
      // the chart read is ~10 minutes stale.
      if (isDelayedCommodity(m.kind)) continue;
      if (!fresh || windowId !== wallWindow) continue;
      if (elapsed < EDGE_START_ELAPSED_SEC) continue;
      const sig = kalshiSignal(m);
      if (!sig || thinReason(sig.yesSpread, sig.yesVolume) != null) {
        continue;
      }
      const a = analyze(candles, sig, {
        secondsRemaining: 900 - elapsed,
      });
      if (!a.ready || a.marketProbUp == null) continue;
      if (entry.call.status === "edge") {
        // Observe the direction for honest final/flips accounting:
        // a new direction needs 2 polls in a row to count.
        if (a.direction === "up" || a.direction === "down") {
          const dir = a.direction as CallDir;
          entry.lastObservedElapsed = elapsed;
          if (entry.lastDir == null) {
            entry.lastDir = dir;
          } else if (dir !== entry.lastDir) {
            if (entry.pendingDir === dir) {
              entry.pendingCount += 1;
              if (entry.pendingCount >= 2) {
                entry.lastDir = dir;
                entry.flips += 1;
                if (
                  entry.flipAtMin == null &&
                  dir !== entry.call.edgeDir
                ) {
                  entry.flipAtMin = Math.floor(elapsed / 60);
                }
                entry.pendingDir = null;
                entry.pendingCount = 0;
              }
            } else {
              entry.pendingDir = dir;
              entry.pendingCount = 1;
            }
          } else {
            entry.pendingDir = null;
            entry.pendingCount = 0;
          }
        }
        continue;
      }
      const edge = evaluateEdge({
        modelProbUp: a.adjustedProbUp,
        yesBid: sig.yesBid,
        yesAsk: sig.yesAsk,
        feeMultiplier: m.kalshi?.feeMultiplier ?? null,
      });
      if (!edge || !edge.fires) continue;
      entry.conf = a.strengthLabel as StrengthBucket;
      entry.flipRisk = a.flipRisk;
      entry.lastDir = edge.dir;
      entry.lastObservedElapsed = elapsed;
      entry.call = {
        status: "edge",
        edgeDir: edge.dir,
        edgeElapsedSec: elapsed,
        edgeAsk: edge.ask,
        edgeAfterFeesPts: edge.edgeAfterFeesPts,
        modelProbUpAtCall: a.adjustedProbUp,
        marketProbUpAtCall: a.marketProbUp,
        conf: entry.conf,
        flipRiskAtCall: a.flipRisk,
        feeMultiplier: m.kalshi?.feeMultiplier ?? null,
      };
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
