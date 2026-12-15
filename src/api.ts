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
 *  server returns it: yesStart is the true Yes price at the window
 *  start (from the contract's candlesticks), so the movement is
 *  right even on a mid-window page load. The client merges each
 *  contract with the previous one (see ./kalshi.ts) to track
 *  samples for the chance line. */
export interface KalshiContract {
  ticker: string;
  targetPrice: number | null; // floor strike: the price to beat
  yesPrice: number | null; // cents, 0–100 — bid/ask midpoint, else last trade
  yesPriceSource?: "midpoint" | "last" | null;
  yesBid: number | null; // cents
  yesAsk: number | null; // cents
  openTime: number | null; // epoch seconds
  closeTime: number | null; // epoch seconds
  direction: "up" | "down" | null; // market side from Yes level (>=50¢ UP)
  volume: number | null; // contracts traded this window
  stale: boolean;
  yesStart: number | null;
  // Client-side only: true when yesStart is the server's true
  // window-start price; false when it is the first sample seen
  // since page load (server candlesticks unavailable).
  yesStartExact?: boolean;
  yesChange: number | null; // cents, live Yes − window-start Yes
  yesTrend: "up" | "down" | "flat" | null;
  yesHistory: { t: number; p: number }[];
  feeMultiplier?: number | null; // per-series; null/absent → 1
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
  /** True when server-side Kalshi reads are authenticated with
   *  Elisabeth's read-scoped API key (status only, no key material). */
  kalshiAuth?: boolean;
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
  yesPrice: number | null; // cents — bid/ask midpoint, else last trade
  yesPriceSource?: "midpoint" | "last" | null;
  yesBid: number | null;
  yesAsk: number | null;
  openTime: number | null;
  closeTime: number | null;
  volume: number | null;
  feeMultiplier?: number | null;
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
  // 15-minute candles (96) for the detail chart; absent on older
  // payloads, where the markets payload's candles are the fallback.
  candles?: DetailBar[];
  minuteError: string | null;
  kalshi: DetailKalshi | null;
  kalshiError: string | null;
  chance: ChancePoint[];
  book: DetailBook | null;
  bookError: string | null;
  flipTimes: Record<string, number | null>;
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

// --- Leaders view (/api/leaders) --------------------------------------
// Kalshi's Crypto Leader race: BTC, ETH, SOL, XRP and HYPE compete
// for the highest % gain in each 15-minute window. The endpoint
// returns each coin's live race (% change from the window open),
// aligned 1-minute closes for the probability model, past winners,
// and Kalshi's live Yes price per coin.

export interface LeaderBar {
  t: number;
  o: number;
  h: number;
  l: number;
  c: number;
  v: number | null;
}

export interface LeaderCoin {
  code: string;
  name: string;
  symbol: string;
  accent: string;
  price: number | null;
  marketTime: number | null;
  basePrice: number | null;
  currentPct: number | null;
  minuteBars: LeaderBar[];
  race: { t: number; pct: number }[];
  error: string | null;
}

export interface PastLeader {
  windowStart: number;
  windowEnd: number;
  winnerCode: string;
  winnerName: string;
  winningPct: number;
  marginPct: number;
  returns: Record<string, number>;
}

export interface LeaderKalshiOutcome {
  code: string;
  ticker: string;
  yesPrice: number | null; // cents
  yesBid: number | null;
  yesAsk: number | null;
  lastPrice: number | null;
  volume: number | null;
  openInterest: number | null;
}

export interface LeadersData {
  serverTime: number;
  windowStart: number;
  windowEnd: number;
  coins: LeaderCoin[];
  history: { t: number; closes: (number | null)[] }[];
  pastLeaders: PastLeader[];
  kalshi: {
    seriesTicker: string;
    eventTicker: string;
    openTime: number | null;
    closeTime: number | null;
    totalVolume: number | null;
    outcomes: LeaderKalshiOutcome[];
  } | null;
  kalshiError: string | null;
}

export async function fetchLeaders(): Promise<LeadersData> {
  const res = await fetch("/api/leaders", {
    headers: { Accept: "application/json" },
  });
  if (!res.ok) {
    throw new Error(`Leaders feed returned HTTP ${res.status}`);
  }
  return (await res.json()) as LeadersData;
}
