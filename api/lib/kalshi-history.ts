// Kalshi Yes-price movement for one 15-minute window, reconstructed
// from Kalshi's public 1-minute candlesticks.
//
// The live /api/markets feed returns FRESH contracts (yesStart = the
// live Yes price, no movement yet) because serverless functions are
// stateless — the browser tracks the movement live instead. The
// recorder cannot rely on the browser, so it rebuilds the movement
// from the market's own candlestick history: the Yes price at the
// window start and the Yes price at the end of the range. Same
// meaning as the client's signal (rising = UP, falling = DOWN,
// level never decides), same ±1¢ trend threshold.

import type { KalshiSignal } from "../../src/analysis.js";
import { WATCHLIST } from "./markets.js";

const KALSHI_BASE = "https://api.elections.kalshi.com/trade-api/v2";

function kNum(x: unknown): number | null {
  if (typeof x === "number") return Number.isFinite(x) ? x : null;
  if (typeof x === "string" && x.trim() !== "") {
    const n = Number(x);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

interface KalshiCandle {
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
function minuteYes(c: KalshiCandle): number | null {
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
 * The Yes-price movement over [windowStart, endTs) for one market.
 * Returns null when the history is unavailable — the caller then
 * treats Kalshi as giving no direction, exactly as the client does
 * when the Yes price has not moved.
 */
async function fetchWindowCandles(
  symbol: string,
  ticker: string,
  windowStart: number,
  endTs: number,
): Promise<KalshiCandle[] | null> {
  const entry = WATCHLIST.find((w) => w.symbol === symbol);
  if (!entry) return null;
  const url =
    `${KALSHI_BASE}/series/${encodeURIComponent(entry.kalshiSeries)}` +
    `/markets/${encodeURIComponent(ticker)}/candlesticks` +
    `?start_ts=${windowStart}&end_ts=${endTs}&period_interval=1`;
  try {
    const res = await fetch(url, {
      headers: { Accept: "application/json" },
      signal: AbortSignal.timeout(8000),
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

function signalFromCandles(cs: KalshiCandle[]): KalshiSignal | null {
  const first = cs[0];
  const last = cs[cs.length - 1];
  if (!first || !last) return null;
  // Yes price at the window start: the first minute's open, else
  // its first computed price. Yes price now: the last minute's price.
  const startPrice =
    kNum(first.price?.open_dollars) ?? minuteYes(first);
  const nowPrice = minuteYes(last);
  if (startPrice == null || nowPrice == null) return null;
  const yesStart = startPrice * 100;
  const yesPrice = nowPrice * 100;
  const yesChange = yesPrice - yesStart;
  const yesTrend: KalshiSignal["yesTrend"] =
    yesChange >= 1 ? "up" : yesChange <= -1 ? "down" : "flat";
  return { yesPrice, yesStart, yesChange, yesTrend };
}

export async function fetchKalshiWindowSignal(
  symbol: string,
  ticker: string | null,
  windowStart: number,
  endTs: number,
): Promise<KalshiSignal | null> {
  if (!ticker) return null;
  const cs = await fetchWindowCandles(symbol, ticker, windowStart, endTs);
  return cs ? signalFromCandles(cs) : null;
}

/**
 * The Yes-movement signal as of each minute mark of the window
 * (keys 1..15, minutes into the window), from ONE candlestick
 * fetch. Used to reconstruct when a locked call flipped. A minute
 * with no candlestick history up to it maps to null — the caller
 * skips that minute rather than guessing its direction.
 */
export async function fetchKalshiMinuteSignals(
  symbol: string,
  ticker: string | null,
  windowStart: number,
): Promise<Map<number, KalshiSignal | null> | null> {
  if (!ticker) return null;
  const cs = await fetchWindowCandles(
    symbol,
    ticker,
    windowStart,
    windowStart + 900,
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
