// Kalshi Yes-price movement over the current 15-minute window.
//
// The server serves the TRUE Yes price at the window start
// (yesStart, from the contract's candlesticks), so the movement is
// correct even when the page is opened or reloaded mid-window —
// e.g. iOS reloading the home-screen app when switching back from
// the Kalshi app. Samples are still tracked here for the chance
// line/sparkline, and client-tracked movement is the fallback only
// when the server could not supply yesStart. History resets when
// the ticker changes (a new window). A new sample is appended when
// the price moved or at least ~5 seconds passed since the last one.
//
// The contract's direction is the market's side from the Yes
// LEVEL: the price is the market's probability of UP, so >= 50¢
// points UP and below 50¢ points DOWN. Movement (yesChange /
// yesTrend) is information only.

import type { KalshiContract } from "./api";

/**
 * Merge a freshly fetched contract with the previous merged contract
 * for the same market to build the Yes-price movement over the
 * current 15-minute window.
 */
export function withYesHistory(
  prev: KalshiContract | null,
  next: KalshiContract,
  nowSec: number,
): KalshiContract {
  if (next.yesPrice == null) {
    return {
      ...next,
      yesStart: null,
      yesChange: null,
      yesTrend: null,
      yesHistory: [],
    };
  }
  const sameWindow = prev != null && prev.ticker === next.ticker;
  const history: { t: number; p: number }[] = sameWindow
    ? [...(prev.yesHistory ?? [])]
    : [];
  const lastPt = history[history.length - 1];
  if (
    !lastPt ||
    lastPt.p !== next.yesPrice ||
    nowSec - lastPt.t >= 5
  ) {
    history.push({ t: nowSec, p: next.yesPrice });
  }
  // Keep only this window's samples (and at most the last 900).
  const windowed = history
    .filter((pt) => next.openTime == null || pt.t >= next.openTime - 5)
    .slice(-900);
  // Prefer the server's true window-start Yes price; fall back to
  // the first sample seen since page load only when it is missing.
  const yesStartExact = next.yesStart != null;
  const yesStart = next.yesStart ?? windowed[0]?.p ?? next.yesPrice;
  const yesChange = next.yesPrice - yesStart;
  const yesTrend: KalshiContract["yesTrend"] =
    yesChange >= 1 ? "up" : yesChange <= -1 ? "down" : "flat";
  // Direction from the Yes level (market probability side).
  const direction: KalshiContract["direction"] =
    next.yesPrice >= 50 ? "up" : "down";
  return { ...next, direction, yesStart, yesStartExact, yesChange, yesTrend, yesHistory: windowed };
}
