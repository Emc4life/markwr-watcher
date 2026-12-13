// Typed client for the standalone app's data endpoint.
//
// The browser fetches `/api/markets` — a same-origin Vercel serverless
// function. Browsers cannot fetch Yahoo Finance directly (no CORS), so
// the Yahoo and Kalshi calls live server-side, never in this file.

export interface Candle {
  t: number; // candle start, epoch seconds
  o: number;
  h: number;
  l: number;
  c: number;
  v: number | null;
}

/** The live Kalshi 15-minute contract matched to a market, as the
 *  server returns it: a fresh contract with no window movement yet.
 *  The client merges each fresh contract with the previous one (see
 *  ./kalshi.ts) to build the Yes-price movement over the window. */
export interface KalshiContract {
  ticker: string;
  targetPrice: number | null; // floor strike: the price to beat
  yesPrice: number | null; // cents, 0–100
  yesBid: number | null; // cents
  yesAsk: number | null; // cents
  openTime: number | null; // epoch seconds
  closeTime: number | null; // epoch seconds
  direction: "up" | "down" | null; // from Yes movement; null until it moves
  volume: number | null; // contracts traded this window
  stale: boolean;
  yesStart: number | null;
  yesChange: number | null; // cents, live Yes − window-start Yes
  yesTrend: "up" | "down" | "flat" | null;
  yesHistory: { t: number; p: number }[];
}

export interface Market {
  symbol: string;
  name: string;
  kind: "crypto" | "commodity";
  code: string;
  accent: string;
  exchange: string | null;
  price: number | null;
  prevClose: number | null;
  dayChangePct: number | null;
  dayHigh: number | null;
  dayLow: number | null;
  marketTime: number | null; // last trade time, epoch seconds
  candles: Candle[];
  kalshi: KalshiContract | null;
  kalshiError: string | null;
  asOf: string | null; // ISO time this snapshot was fetched
  stale: boolean;
  error: string | null;
}

export type MarketData = Market;

export interface MarketsResponse {
  markets: Market[];
  serverTime: number; // epoch ms
}

export async function fetchMarkets(): Promise<MarketsResponse> {
  const res = await fetch("/api/markets", {
    headers: { Accept: "application/json" },
  });
  if (!res.ok) {
    throw new Error(`Market feed returned HTTP ${res.status}`);
  }
  return (await res.json()) as MarketsResponse;
}

// --- Detail view (/api/detail) -------------------------------------------
// One market's 1-minute bars, live Kalshi contract, per-minute
// chance-of-Up + total traded volume for the current window, and the
// live Kalshi order book. Fetched only while a detail view is open.

export interface DetailBar {
  t: number;
  o: number;
  h: number;
  l: number;
  c: number;
  v: number | null;
}

export interface DetailKalshi {
  ticker: string;
  strike: number | null;
  yesPrice: number | null; // cents
  yesBid: number | null;
  yesAsk: number | null;
  openTime: number | null;
  closeTime: number | null;
  volume: number | null;
}

export interface ChancePoint {
  t: number; // minute end, epoch seconds
  yes: number; // cents, end of minute
  yesOpen: number | null; // cents, start of minute
  vol: number | null; // contracts traded that minute, both sides
}

export interface BookLevel {
  price: number; // cents
  qty: number;
}

export interface DetailBook {
  upAsks: BookLevel[];
  upBids: BookLevel[];
  downAsks: BookLevel[];
  downBids: BookLevel[];
  spread: number | null;
}

export interface DetailData {
  symbol: string;
  serverTime: number;
  windowStart: number;
  minuteBars: DetailBar[];
  minuteError: string | null;
  kalshi: DetailKalshi | null;
  kalshiError: string | null;
  chance: ChancePoint[];
  book: DetailBook | null;
  bookError: string | null;
}

export async function fetchDetail(symbol: string): Promise<DetailData> {
  const res = await fetch(
    `/api/detail?symbol=${encodeURIComponent(symbol)}`,
    { headers: { Accept: "application/json" } },
  );
  if (!res.ok) {
    throw new Error(`Detail feed returned HTTP ${res.status}`);
  }
  return (await res.json()) as DetailData;
}
