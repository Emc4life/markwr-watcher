// On-device learning for the calls: every 15-minute window's outcome
// is remembered in this browser only (localStorage), so the app can
// say, in plain words, how past calls like this one actually did.
// Nothing leaves the device: no network calls, no backend, no cost.
//
// The trend math in analysis.ts never changes. Learning only affects
// what is DISPLAYED:
//   - hold lines and accuracy notes, from windows the device has seen
//     finish ("calls like this one have held 8 times out of 10");
//   - flip confirmation: once a call is live, the DISPLAYED call only
//     changes sides after the new direction shows up on 2 data polls
//     in a row, so one wobbly reading cannot flip the card.

import { useCallback, useEffect, useRef, useState } from "react";
import { analyze, type Candle, type KalshiSignal } from "./analysis";
import type { MarketData } from "./api";

export const LEARNING_KEY = "mw-learning-v1";
const MAX_OUTCOMES = 500;
const MIN_SAMPLES = 3;

export type CallDir = "up" | "down";
export type StrengthBucket = "Weak" | "Medium" | "Strong";
export type FlipBucket = "low" | "medium" | "high";

export interface WindowOutcome {
  s: string; // market symbol
  w: number; // window start, epoch seconds
  first: CallDir; // call direction when it first went live
  final: CallDir; // call direction at the close
  conf: StrengthBucket; // confidence bucket at first-live
  flip: FlipBucket; // flip-risk bucket at first-live
  flips: number; // confirmed flips after going live
  out: CallDir; // actual outcome: closed candle's close vs its open
}

export interface LearningState {
  outcomes: WindowOutcome[];
}

export interface ConfirmedCall {
  direction: CallDir | null;
  flipFrom: CallDir | null;
  flipAt: number | null; // epoch seconds the confirmed flip happened
}

export function flipBucket(flipRisk: number): FlipBucket {
  return flipRisk >= 65 ? "high" : flipRisk >= 40 ? "medium" : "low";
}

/** The call is live from 5 minutes into the window until it closes. */
export function isCallLive(nowSec: number): boolean {
  const elapsed = nowSec - Math.floor(nowSec / 900) * 900;
  return elapsed >= 300 && elapsed < 900;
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
  };
}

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

// --- Stats, in plain words --------------------------------------------

export interface HoldStats {
  held: number;
  total: number;
}

export function holdStats(
  state: LearningState,
  symbol?: string,
): HoldStats {
  const list = symbol
    ? state.outcomes.filter((o) => o.s === symbol)
    : state.outcomes;
  const held = list.filter((o) => o.first === o.final).length;
  return { held, total: list.length };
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

/** Of the finished windows where the call first went live with this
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
  const { held, total } = holdStats(state);
  if (total === 0) return null;
  const flipped = total - held;
  return `So far on this device: ${total} call${total === 1 ? "" : "s"} finished — ${held} held to the end, ${flipped} flipped.`;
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
 *      just closed is recorded (only if this device saw its call go
 *      live and the closed candle is still in the data; ties are
 *      skipped, never guessed);
 *   2. the confirmed call per market — the DISPLAYED call, which only
 *      changes sides after the new direction shows up on 2 polls in
 *      a row. Both reset when the window rolls over.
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
          // saw its call go live and the closed candle is in the data.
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
        // First live poll of the window: the call is what it is.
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
