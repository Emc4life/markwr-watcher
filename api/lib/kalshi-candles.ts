// Kalshi 1-minute candlesticks for one 15-minute window, and the
// Yes-price movement derived from them.
//
// This is the single definition of "Yes price at window start" for
// the whole app: the first minute's open (else its first computed
// price). The shared recorder reconstructs window movement from it
// (api/lib/kalshi-history.ts) and the live /api/markets feed serves
// it as yesStart (api/lib/markets.ts), so the live screen and the
// recorded history always agree — even when the page is opened or
// reloaded mid-window.

import type { KalshiSignal } from "../../src/analysis.js";

export const KALSHI_BASE = "https://api.elections.kalshi.com/trade-api/v2";

export function kNum(x: unknown): number | null {
  if (typeof x === "number") return Number.isFinite(x) ? x : null;
  if (typeof x === "string" && x.trim() !== "") {
    const n = Number(x);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

export interface KalshiCandle {
  end_period_ts?: number;
  price?: {
    open_dollars?: string;
    close_dollars?: string;
    previous_dollars?: string;
  };
  yes_bid?: { close_dollars?: string };
  yes_ask?: { close_dollars?: string };
}

/** One minute's Yes price in dollars: last trade, else the previous
 *  price, else the bid/ask midpoint. */
export function minuteYes(c: KalshiCandle): number | null {
  const close = kNum(c.price?.close_dollars);
  if (close != null) return close;
  const prev = kNum(c.price?.previous_dollars);
  if (prev != null) return prev;
  const bid = kNum(c.yes_bid?.close_dollars);
  const ask = kNum(c.yes_ask?.close_dollars);
  if (bid != null && ask != null) return (bid + ask) / 2;
  return ask ?? bid;
}

/**
 * Candlesticks for [windowStart, endTs) of one contract, oldest
 * first. Null when the history is unavailable or empty — callers
 * then treat Kalshi as giving no direction rather than guessing.
 */
export async function fetchWindowCandles(
  series: string,
  ticker: string,
  windowStart: number,
  endTs: number,
  timeoutMs = 8000,
): Promise<KalshiCandle[] | null> {
  const url =
    `${KALSHI_BASE}/series/${encodeURIComponent(series)}` +
    `/markets/${encodeURIComponent(ticker)}/candlesticks` +
    `?start_ts=${windowStart}&end_ts=${endTs}&period_interval=1`;
  try {
    const res = await fetch(url, {
      headers: { Accept: "application/json" },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) return null;
    const json = (await res.json()) as { candlesticks?: KalshiCandle[] };
    const cs = (json.candlesticks ?? []).filter(
      (c) =>
        typeof c.end_period_ts === "number" &&
        c.end_period_ts > windowStart &&
        c.end_period_ts <= endTs,
    );
    cs.sort(
      (a, b) => (a.end_period_ts ?? 0) - (b.end_period_ts ?? 0),
    );
    return cs.length > 0 ? cs : null;
  } catch {
    return null;
  }
}

/**
 * The Yes price at the window start, in cents: the first minute's
 * open, else its first computed price. Null when the candles carry
 * no usable price.
 */
export function yesStartFromCandles(cs: KalshiCandle[]): number | null {
  const first = cs[0];
  if (!first) return null;
  const startPrice = kNum(first.price?.open_dollars) ?? minuteYes(first);
  return startPrice != null ? startPrice * 100 : null;
}

export function signalFromCandles(
  cs: KalshiCandle[],
): KalshiSignal | null {
  const last = cs[cs.length - 1];
  if (!last) return null;
  // Yes price at the window start (shared definition above); Yes
  // price now: the last minute's price.
  const yesStart = yesStartFromCandles(cs);
  const nowPrice = minuteYes(last);
  if (yesStart == null || nowPrice == null) return null;
  const yesPrice = nowPrice * 100;
  const yesChange = yesPrice - yesStart;
  const yesTrend: KalshiSignal["yesTrend"] =
    yesChange >= 1 ? "up" : yesChange <= -1 ? "down" : "flat";
  return { yesPrice, yesStart, yesChange, yesTrend };
}

/**
 * The true window-start Yes price (cents) for a live contract, from
 * its candlesticks up to endTs. Null when unavailable yet (e.g. the
 * window's first minute has no candle) — the caller retries on a
 * later poll and falls back to client-tracked movement meanwhile.
 */
export async function fetchKalshiYesStart(
  series: string,
  ticker: string,
  windowStart: number,
  endTs: number,
  timeoutMs = 4000,
): Promise<number | null> {
  if (endTs <= windowStart) return null;
  const cs = await fetchWindowCandles(
    series,
    ticker,
    windowStart,
    endTs,
    timeoutMs,
  );
  return cs ? yesStartFromCandles(cs) : null;
}
