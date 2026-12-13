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
  first: CallDir; // hard-call direction (made 10 minutes into the window)
  final: CallDir; // call direction at the close
  conf: StrengthBucket; // confidence bucket at the hard call
  flip: FlipBucket; // flip-risk bucket at the hard call
  flips: number; // confirmed flips after the hard call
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

/**
 * Seconds into the 15-minute window when the hard call is made:
 * 10 minutes in, 5 minutes before the window closes. Before that
 * the card shows a probability lean instead of a call.
 */
export const HARD_CALL_ELAPSED_SEC = 600;

/** The hard call is live from 10 minutes into the window until it closes. */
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
  };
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

/** Of the finished windows where the hard call was made with this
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
      out: CallDir;
    }>
  >;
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
  const flipped = stats.total - stats.held;
  return `Shared learning: ${stats.total} call${stats.total === 1 ? "" : "s"} finished — ${stats.held} held to the end, ${flipped} flipped.`;
}

/** Shared accuracy for one confidence bucket — null when no shared stats. */
export function sharedAccuracy(
  stats: SharedStats | null,
  bucket: StrengthBucket,
): BucketStats | null {
  if (!stats) return null;
  return stats.accuracy[bucket] ?? null;
}

// Re-exported types so the recorder can work with the same shapes
// the client does.
export type { Candle, KalshiSignal };
