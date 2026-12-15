// Kalshi Yes-price movement for one 15-minute window, reconstructed
// from Kalshi's public 1-minute candlesticks.
//
// The recorder cannot rely on the browser, so it rebuilds the
// signal from the market's own candlestick history: the Yes price
// at the window start and the Yes LEVEL at the end of the range
// (the level is the market probability the call starts from).
// The candlestick fetching and the window-start definition live in
// api/lib/kalshi-candles.ts, shared with the live /api/markets feed
// so the live screen and the record agree. Same meaning as the
// client's signal (rising = UP, falling = DOWN, level never
// decides), same ±1¢ trend threshold.

import type { KalshiSignal } from "../../src/analysis.js";
import {
  fetchWindowCandles,
  KALSHI_BASE,
  knownTickerForClose,
  signalFromCandles,
} from "./kalshi-candles.js";
import { WATCHLIST } from "./markets.js";

/**
 * The Kalshi signal over [windowStart, endTs): Yes level at endTs
 * (market probability) plus window movement for information.
 * Returns null when the history is unavailable — the caller then
 * treats Kalshi as giving no direction, exactly as the client does
 * when the Yes price has not moved.
 */
export async function fetchKalshiWindowSignal(
  symbol: string,
  ticker: string | null,
  windowStart: number,
  endTs: number,
): Promise<KalshiSignal | null> {
  if (!ticker) return null;
  const entry = WATCHLIST.find((w) => w.symbol === symbol);
  if (!entry) return null;
  const cs = await fetchWindowCandles(
    entry.kalshiSeries,
    ticker,
    windowStart,
    endTs,
  );
  return cs ? signalFromCandles(cs) : null;
}

/**
 * The Kalshi signal as of each minute mark of the window (Yes
 * level at that mark)
 * (keys 1..15, minutes into the window), from ONE candlestick
 * fetch. Used to reconstruct when a locked call flipped. A minute
 * with no candlestick history up to it maps to null — the caller
 * skips that minute rather than guessing its direction.
 */
export async function fetchKalshiMinuteSignals(
  symbol: string,
  ticker: string | null,
  windowStart: number,
  // Fetch only up to this mark (default: whole window). The
  // recorder passes the current minute for the live window so
  // the batch-prefetch cache can answer without a request.
  endTs: number = windowStart + 900,
): Promise<Map<number, KalshiSignal | null> | null> {
  if (!ticker) return null;
  const entry = WATCHLIST.find((w) => w.symbol === symbol);
  if (!entry) return null;
  const cs = await fetchWindowCandles(
    entry.kalshiSeries,
    ticker,
    windowStart,
    endTs,
  );
  if (!cs) return null;
  const out = new Map<number, KalshiSignal | null>();
  for (let minute = 1; minute <= 15; minute++) {
    const upTo = cs.filter(
      (c) => (c.end_period_ts ?? 0) <= windowStart + minute * 60,
    );
    out.set(minute, upTo.length > 0 ? signalFromCandles(upTo) : null);
  }
  return out;
}

export type KalshiTickerLookup =
  | { status: "found"; ticker: string }
  | { status: "none" }
  | { status: "error" };

/**
 * The Kalshi contract ticker for a past 15-minute window, resolved
 * by series and exact close time. The recorder needs it when it
 * snapshots a window after the fact (the live feed only carries
 * the current contract). "none" means Kalshi answered but listed
 * no contract closing at that window's end; "error" means the
 * lookup itself failed. The caller treats both as "cannot
 * reconstruct honestly" and skips the window — a contract that
 * existed but could not be found must not silently become a
 * trend-only snapshot.
 */
export async function fetchKalshiTickerForWindow(
  symbol: string,
  windowStart: number,
): Promise<KalshiTickerLookup> {
  const entry = WATCHLIST.find((w) => w.symbol === symbol);
  if (!entry) return { status: "error" };
  const close = windowStart + 900;
  // Batch-prefetch cache (recordTick / live poll market lists):
  // a known ticker needs no request of its own.
  const known = knownTickerForClose(entry.kalshiSeries, close);
  if (known) return { status: "found", ticker: known };
  const url =
    `${KALSHI_BASE}/markets?series_ticker=` +
    `${encodeURIComponent(entry.kalshiSeries)}` +
    `&min_close_ts=${close - 60}&max_close_ts=${close + 60}&limit=10`;
  try {
    const res = await fetch(url, {
      headers: { Accept: "application/json" },
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) return { status: "error" };
    const json = (await res.json()) as {
      markets?: Array<Record<string, unknown>>;
    };
    for (const r of json.markets ?? []) {
      const ct =
        typeof r.close_time === "string"
          ? Math.floor(Date.parse(r.close_time) / 1000)
          : null;
      if (ct === close && typeof r.ticker === "string") {
        return { status: "found", ticker: r.ticker };
      }
    }
    return { status: "none" };
  } catch {
    return { status: "error" };
  }
}
