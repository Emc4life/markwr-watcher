// Detail-view data for ONE market: Yahoo 1-minute bars (the chart's
// 1m/5m timeframes and the strike-crossing / marker reconstruction),
// the live Kalshi contract, its 1-minute candlesticks for the current
// window (chance-of-Up line + per-minute traded volume), and the live
// Kalshi order book. All from public, unauthenticated endpoints —
// verified live 2026-12-12 (orderbook + candlesticks + trades all
// answer without auth).
//
// Honest-volume note: Kalshi's trades endpoint returns ~1,000 trades
// covering only a few seconds on a busy market, so the full window's
// Up/Down taker split cannot be fetched in a sane number of calls.
// The per-minute volume here is Kalshi's own candlestick volume
// (total contracts that minute); the UI labels it as total volume
// and never invents a split.
//
// Cached ~9s per symbol, just under the client's 10-second poll.

import {
  getSymbolCandles,
  WATCHLIST,
  type WatchlistEntry,
} from "./markets.js";
import { fetchKalshiTickerForWindow } from "./kalshi-history.js";
import {
  fetchBatchOrderbooks,
  fetchBatchWindowCandles,
  fetchSeriesFee,
  KALSHI_BASE,
  minuteYes,
  yesPriceFromBook,
  type RawOrderbook,
} from "./kalshi-candles.js";
import {
  loadState,
  reconstructFlipMinute,
} from "./shared-learning.js";
import {
  DETAIL_WIRE_CANDLES,
  round2,
  roundInt,
  trimCandles,
} from "../../src/payload.js";

const CACHE_TTL_MS = 9_000;
// 6 hours of 1-minute bars: enough history for the indicators to be
// meaningful on the 1m/5m charts without a huge payload.
const MINUTE_LOOKBACK_SEC = 6 * 3600;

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
  strike: number | null; // floor strike, underlying price units
  yesPrice: number | null; // cents — bid/ask midpoint, else last trade
  yesPriceSource: "midpoint" | "last" | null;
  yesBid: number | null;
  yesAsk: number | null;
  openTime: number | null;
  closeTime: number | null;
  volume: number | null; // contracts this window
  feeMultiplier: number | null; // per-series, cached; null → default 1
}

export interface ChancePoint {
  t: number; // minute end, epoch seconds
  yes: number; // cents, end of minute
  yesOpen: number | null; // cents, start of minute
  vol: number | null; // contracts traded that minute (total, both sides)
}

export interface BookLevel {
  price: number; // cents
  qty: number; // contracts waiting
}

export interface DetailBook {
  upAsks: BookLevel[]; // cheapest first
  upBids: BookLevel[]; // highest first
  downAsks: BookLevel[];
  downBids: BookLevel[];
  spread: number | null; // cents, best Up ask − best Up bid
}

export interface DetailData {
  symbol: string;
  serverTime: number; // epoch ms
  windowStart: number; // epoch seconds
  minuteBars: DetailBar[];
  // 15-minute candles for the detail chart (96). The markets
  // payload carries only 56 since the 2026-12-15 payload trim.
  candles: DetailBar[];
  minuteError: string | null;
  kalshi: DetailKalshi | null;
  kalshiError: string | null;
  chance: ChancePoint[]; // current window, per minute
  book: DetailBook | null;
  bookError: string | null;
  // Reconstructed flip minute (minutes into the window) for recent
  // recorded calls that flipped but were stored before flip times
  // were recorded, keyed by window start. Null = could not be
  // reconstructed honestly from available history.
  flipTimes: Record<string, number | null>;
}

function kNum(x: unknown): number | null {
  if (typeof x === "number") return Number.isFinite(x) ? x : null;
  if (typeof x === "string" && x.trim() !== "") {
    const n = Number(x);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

function kTime(x: unknown): number | null {
  if (typeof x !== "string") return null;
  const ms = Date.parse(x);
  return Number.isFinite(ms) ? Math.floor(ms / 1000) : null;
}

interface YahooChart {
  chart?: {
    result?: Array<{
      timestamp?: number[];
      indicators?: {
        quote?: Array<{
          open?: Array<number | null>;
          high?: Array<number | null>;
          low?: Array<number | null>;
          close?: Array<number | null>;
          volume?: Array<number | null>;
        }>;
      };
    }>;
  };
}

async function fetchMinuteBars(
  entry: WatchlistEntry,
  nowSec: number,
): Promise<DetailBar[]> {
  const start = nowSec - MINUTE_LOOKBACK_SEC;
  const url =
    `https://query1.finance.yahoo.com/v8/finance/chart/` +
    `${encodeURIComponent(entry.symbol)}?interval=1m&period1=${start}` +
    `&period2=${nowSec + 60}&includePrePost=false`;
  const res = await fetch(url, {
    headers: {
      "User-Agent":
        "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36",
      Accept: "application/json",
    },
    signal: AbortSignal.timeout(8000),
  });
  if (!res.ok) throw new Error(`Yahoo Finance returned HTTP ${res.status}`);
  const json = (await res.json()) as YahooChart;
  const result = json.chart?.result?.[0];
  if (!result) throw new Error("Yahoo Finance returned no chart data");
  const quote = result.indicators?.quote?.[0] ?? {};
  const stamps = result.timestamp ?? [];
  const bars: DetailBar[] = [];
  for (let i = 0; i < stamps.length; i++) {
    const t = stamps[i];
    const o = quote.open?.[i];
    const h = quote.high?.[i];
    const l = quote.low?.[i];
    const c = quote.close?.[i];
    if (
      t == null ||
      o == null ||
      h == null ||
      l == null ||
      c == null ||
      !Number.isFinite(o) ||
      !Number.isFinite(h) ||
      !Number.isFinite(l) ||
      !Number.isFinite(c)
    ) {
      continue;
    }
    bars.push({ t, o, h, l, c, v: kNum(quote.volume?.[i]) });
  }
  bars.sort((a, b) => a.t - b.t);
  return bars;
}

async function fetchContract(
  entry: WatchlistEntry,
  nowSec: number,
): Promise<DetailKalshi | null> {
  const url =
    `${KALSHI_BASE}/markets?series_ticker=` +
    `${encodeURIComponent(entry.kalshiSeries)}&status=open&limit=10`;
  const res = await fetch(url, {
    headers: { Accept: "application/json" },
    signal: AbortSignal.timeout(6000),
  });
  if (!res.ok) throw new Error(`Kalshi returned HTTP ${res.status}`);
  const json = (await res.json()) as {
    markets?: Array<Record<string, unknown>>;
  };
  const rows = (json.markets ?? []).filter(
    (r) => typeof r.ticker === "string",
  );
  const inWindow = rows.find((r) => {
    const open = kTime(r.open_time);
    const close = kTime(r.close_time);
    return open != null && close != null && nowSec >= open && nowSec < close;
  });
  const r = inWindow ?? rows[0];
  if (!r) return null;
  const yesBid = kNum(r.yes_bid_dollars);
  const yesAsk = kNum(r.yes_ask_dollars);
  const last = kNum(r.last_price_dollars);
  // Midpoint when both sides are real, else last trade (labeled).
  const { price: yesDollars, source: yesPriceSource } = yesPriceFromBook(
    yesBid,
    yesAsk,
    last,
  );
  return {
    ticker: r.ticker as string,
    strike: kNum(r.floor_strike),
    yesPrice: yesDollars != null ? yesDollars * 100 : null,
    yesPriceSource,
    yesBid: yesBid != null ? yesBid * 100 : null,
    yesAsk: yesAsk != null ? yesAsk * 100 : null,
    openTime: kTime(r.open_time),
    closeTime: kTime(r.close_time),
    volume: kNum(r.volume_fp),
    feeMultiplier:
      (await fetchSeriesFee(entry.kalshiSeries))?.feeMultiplier ??
      null,
  };
}

interface KalshiCandle {
  end_period_ts?: number;
  volume_fp?: string;
  price?: { open_dollars?: string; close_dollars?: string; previous_dollars?: string };
  yes_bid?: { close_dollars?: string };
  yes_ask?: { close_dollars?: string };
}

/** Per-minute Yes price + total traded volume for the current window.
 *  Batch candlesticks endpoint first (same data, shared parser);
 *  the single-market endpoint is the fallback. */
async function fetchChance(
  entry: WatchlistEntry,
  ticker: string,
  windowStart: number,
  nowSec: number,
): Promise<ChancePoint[]> {
  const batch = await fetchBatchWindowCandles(
    [ticker],
    windowStart,
    nowSec,
    6000,
  );
  let candles = batch?.get(ticker);
  if (!candles) {
    const url =
      `${KALSHI_BASE}/series/${encodeURIComponent(entry.kalshiSeries)}` +
      `/markets/${encodeURIComponent(ticker)}/candlesticks` +
      `?start_ts=${windowStart}&end_ts=${nowSec}&period_interval=1`;
    const res = await fetch(url, {
      headers: { Accept: "application/json" },
      signal: AbortSignal.timeout(6000),
    });
    if (!res.ok) throw new Error(`Kalshi returned HTTP ${res.status}`);
    const json = (await res.json()) as { candlesticks?: KalshiCandle[] };
    candles = json.candlesticks ?? [];
  }
  const points: ChancePoint[] = [];
  for (const c of candles) {
    const t = c.end_period_ts;
    if (typeof t !== "number" || t <= windowStart || t > nowSec + 60) {
      continue;
    }
    const yesDollars = minuteYes(c);
    if (yesDollars == null) continue;
    const openDollars = kNum(c.price?.open_dollars);
    points.push({
      t,
      yes: yesDollars * 100,
      yesOpen: openDollars != null ? openDollars * 100 : null,
      vol: kNum(c.volume_fp),
    });
  }
  points.sort((a, b) => a.t - b.t);
  return points;
}

/**
 * The live order book. Kalshi's public book lists bids on each side
 * (yes_dollars / no_dollars as [price, quantity] pairs). Asks are
 * the mirror: an Up ask at 33¢ is a Down bid at 67¢. Top 5 levels
 * each way, quantities in contracts.
 */
async function fetchBook(ticker: string): Promise<DetailBook> {
  const batch = await fetchBatchOrderbooks([ticker]);
  let book: RawOrderbook | undefined = batch?.get(ticker);
  if (!book) {
    const url = `${KALSHI_BASE}/markets/${encodeURIComponent(ticker)}/orderbook`;
    const res = await fetch(url, {
      headers: { Accept: "application/json" },
      signal: AbortSignal.timeout(6000),
    });
    if (!res.ok) throw new Error(`Kalshi returned HTTP ${res.status}`);
    const json = (await res.json()) as { orderbook_fp?: RawOrderbook };
    book = json.orderbook_fp;
  }
  const parse = (rows?: Array<[string, string]>): BookLevel[] =>
    (rows ?? [])
      .map(([p, q]) => ({ price: (kNum(p) ?? 0) * 100, qty: kNum(q) ?? 0 }))
      .filter((l) => l.price > 0 && l.price < 100 && l.qty > 0);
  const yesBids = parse(book?.yes_dollars).sort(
    (a, b) => b.price - a.price,
  );
  const noBids = parse(book?.no_dollars).sort(
    (a, b) => b.price - a.price,
  );
  const mirror = (levels: BookLevel[]): BookLevel[] =>
    levels
      .map((l) => ({ price: 100 - l.price, qty: l.qty }))
      .sort((a, b) => a.price - b.price);
  const upBids = yesBids.slice(0, 5);
  const downBids = noBids.slice(0, 5);
  const upAsks = mirror(noBids).slice(0, 5);
  const downAsks = mirror(yesBids).slice(0, 5);
  const bestBid = upBids[0]?.price ?? null;
  const bestAsk = upAsks[0]?.price ?? null;
  return {
    upAsks,
    upBids,
    downAsks,
    downBids,
    spread:
      bestBid != null && bestAsk != null
        ? Math.round((bestAsk - bestBid) * 10) / 10
        : null,
  };
}

const cache = new Map<string, { payload: DetailData; fetchedAt: number }>();

// Flip times for finished windows never change; cache per window.
// Nulls (history unavailable) retry after an hour, not every poll.
const flipTimeCache = new Map<
  string,
  { minute: number | null; at: number }
>();

async function getFlipTimes(
  symbol: string,
  windowStart: number,
): Promise<Record<string, number | null>> {
  const out: Record<string, number | null> = {};
  try {
    const state = await loadState();
    if (!state) return out;
    const targets = state.outcomes
      .filter(
        (o) =>
          o.s === symbol &&
          o.w < windowStart &&
          o.first !== o.final &&
          o.flipAtMin == null,
      )
      .slice(-12);
    if (targets.length === 0) return out;
    const candles = await getSymbolCandles(symbol);
    if (!candles) return out;
    await Promise.all(
      targets.map(async (o) => {
        const key = `${symbol}:${o.w}`;
        const hit = flipTimeCache.get(key);
        if (hit && (hit.minute != null || Date.now() - hit.at < 3600_000)) {
          out[String(o.w)] = hit.minute;
          return;
        }
        const closed = candles.find((c) => c.t === o.w);
        if (!closed) return;
        const look = await fetchKalshiTickerForWindow(symbol, o.w);
        if (look.status !== "found") {
          // Cannot tell whether the original call had a Kalshi
          // signal — do not reconstruct trend-only and call it the
          // flip time.
          out[String(o.w)] = null;
          flipTimeCache.set(key, { minute: null, at: Date.now() });
          return;
        }
        const minute = await reconstructFlipMinute({
          symbol,
          ticker: look.ticker,
          windowStart: o.w,
          priorCandles: candles,
          closedCandle: closed,
          lockedDir: o.first,
          // Outcomes stored before flip times existed locked at the
          // old 10-minute mark; newer ones at 7 minutes.
          lockElapsedSec: "flipAtMin" in o ? 420 : 600,
        });
        out[String(o.w)] = minute;
        flipTimeCache.set(key, { minute, at: Date.now() });
      }),
    );
  } catch {
    // Flip times are an extra; the detail view works without them.
  }
  return out;
}

export async function getDetail(symbol: string): Promise<DetailData | null> {
  const entry = WATCHLIST.find((w) => w.symbol === symbol);
  if (!entry) return null;
  const now = Date.now();
  const hit = cache.get(symbol);
  if (hit && now - hit.fetchedAt < CACHE_TTL_MS) return hit.payload;

  const nowSec = Math.floor(now / 1000);
  const windowStart = Math.floor(nowSec / 900) * 900;

  const [barsR, contractR, flipTimesR, candlesR] =
    await Promise.allSettled([
      fetchMinuteBars(entry, nowSec),
      fetchContract(entry, nowSec),
      getFlipTimes(symbol, windowStart),
      getSymbolCandles(symbol),
    ]);

  const minuteBars = barsR.status === "fulfilled" ? barsR.value : [];
  const minuteError =
    barsR.status === "rejected"
      ? "The 1-minute price feed did not answer — the 15-minute chart still works."
      : null;
  const kalshi = contractR.status === "fulfilled" ? contractR.value : null;
  const kalshiError =
    contractR.status === "rejected"
      ? "Kalshi feed unreachable — no Kalshi numbers to show right now."
      : kalshi == null
        ? "No Kalshi bet is open for this market right now."
        : null;

  let chance: ChancePoint[] = [];
  let book: DetailBook | null = null;
  let bookError: string | null = null;
  if (kalshi) {
    const [chanceR, bookR] = await Promise.allSettled([
      fetchChance(entry, kalshi.ticker, windowStart, nowSec),
      fetchBook(kalshi.ticker),
    ]);
    if (chanceR.status === "fulfilled") chance = chanceR.value;
    if (bookR.status === "fulfilled") {
      book = bookR.value;
    } else {
      bookError = "The Kalshi order book did not answer just now.";
    }
  }

  const payload: DetailData = {
    symbol,
    serverTime: now,
    windowStart,
    minuteBars: trimCandles(minuteBars, minuteBars.length),
    candles: trimCandles(
      candlesR.status === "fulfilled" ? (candlesR.value ?? []) : [],
      DETAIL_WIRE_CANDLES,
    ),
    minuteError,
    kalshi: kalshi
      ? {
          ...kalshi,
          // strike stays exact (distance math).
          yesPrice: round2(kalshi.yesPrice),
          yesBid: round2(kalshi.yesBid),
          yesAsk: round2(kalshi.yesAsk),
          volume: roundInt(kalshi.volume),
        }
      : null,
    kalshiError,
    chance: chance.map((c) => ({
      t: c.t,
      yes: round2(c.yes) ?? c.yes,
      yesOpen: round2(c.yesOpen),
      vol: roundInt(c.vol),
    })),
    book: book
      ? {
          ...book,
          upAsks: book.upAsks.map((l) => ({
            price: round2(l.price) ?? l.price,
            qty: round2(l.qty) ?? l.qty,
          })),
          upBids: book.upBids.map((l) => ({
            price: round2(l.price) ?? l.price,
            qty: round2(l.qty) ?? l.qty,
          })),
          downAsks: book.downAsks.map((l) => ({
            price: round2(l.price) ?? l.price,
            qty: round2(l.qty) ?? l.qty,
          })),
          downBids: book.downBids.map((l) => ({
            price: round2(l.price) ?? l.price,
            qty: round2(l.qty) ?? l.qty,
          })),
        }
      : null,
    bookError,
    flipTimes: flipTimesR.status === "fulfilled" ? flipTimesR.value : {},
  };
  cache.set(symbol, { payload, fetchedAt: now });
  return payload;
}
