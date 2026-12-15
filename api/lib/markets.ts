// Live market data for Market Watcher (standalone).
//
// Ported from the reference implementation's server actions. Prices come
// from two independent Yahoo Finance paths per symbol:
//
// - Candles: the 15-minute chart (range=5d). Yahoo appends a synthetic
//   final "candle" to this response — timestamped at the raw trade time
//   (not on the 15-minute grid) with open = high = low = close = the
//   live price. That point is NOT a candle and is filtered out.
// - Live quote: a separate 1-minute chart request whose meta carries
//   the current traded price — the price the cards move against the
//   current candle's open. (Yahoo's v6/v7 quote endpoints reject
//   unauthenticated calls, so the chart endpoint's meta is the quote
//   channel.)
// - Kalshi contract: the matching live Kalshi 15-minute market for the
//   same underlying and the same quarter-hour window, from Kalshi's
//   public (unauthenticated) market API.
//
// The Kalshi contract carries the TRUE Yes price at the window
// start (yesStart, from the contract's 1-minute candlesticks — the
// same definition the shared recorder uses, see
// api/lib/kalshi-candles.ts), so the window movement is correct
// even when the page is opened or reloaded mid-window. The browser
// still tracks samples for the chance line, and falls back to
// client-tracked movement only when yesStart is unavailable.
//
// On an upstream failure this serves the last cached data and marks it
// stale; it never invents prices. Caches are in-memory with the same
// TTLs as the reference: candles ~15s, quotes and Kalshi ~9s (just
// under the client's 3-second poll, so every poll returns fresh data).

// The 17 markets: 9 crypto, then 8 commodities. `code` is the short
// tile label and `accent` the tile / price-line color. HYPE trades on
// Yahoo under its CoinMarketCap-style symbol HYPE32196-USD (verified
// live); the user-facing name stays "HYPE". `kalshiSeries` is the
// Kalshi 15-minute series ticker for the same underlying (every one
// verified live against Kalshi's public API).
import {
  fetchBatchWindowCandles,
  fetchKalshiYesStart,
  fetchMarketsClosingBetween,
  fetchSeriesFee,
  groupMarketsBySeries,
  KALSHI_BASE,
  kalshiFetch,
  rememberTickers,
  yesPriceFromBook,
  yesStartFromCandles,
  type KalshiMarketRow,
} from "./kalshi-candles.js";

export const WATCHLIST = [
  { symbol: "BTC-USD", name: "Bitcoin", kind: "crypto", code: "BTC", accent: "#f7931a", kalshiSeries: "KXBTC15M" },
  { symbol: "ETH-USD", name: "Ethereum", kind: "crypto", code: "ETH", accent: "#627eea", kalshiSeries: "KXETH15M" },
  { symbol: "XRP-USD", name: "XRP", kind: "crypto", code: "XRP", accent: "#38bdf8", kalshiSeries: "KXXRP15M" },
  { symbol: "DOGE-USD", name: "Dogecoin", kind: "crypto", code: "DOGE", accent: "#d3b755", kalshiSeries: "KXDOGE15M" },
  { symbol: "SOL-USD", name: "Solana", kind: "crypto", code: "SOL", accent: "#9945ff", kalshiSeries: "KXSOL15M" },
  { symbol: "ZEC-USD", name: "Zcash", kind: "crypto", code: "ZEC", accent: "#f4b728", kalshiSeries: "KXZEC15M" },
  { symbol: "BNB-USD", name: "BNB", kind: "crypto", code: "BNB", accent: "#f0b90b", kalshiSeries: "KXBNB15M" },
  { symbol: "NEAR-USD", name: "NEAR", kind: "crypto", code: "NEAR", accent: "#00ec97", kalshiSeries: "KXNEAR15M" },
  { symbol: "HYPE32196-USD", name: "HYPE", kind: "crypto", code: "HYPE", accent: "#2dd4bf", kalshiSeries: "KXHYPE15M" },
  { symbol: "GC=F", name: "Gold", kind: "commodity", code: "GLD", accent: "#f5c542", kalshiSeries: "KXGOLD15M" },
  { symbol: "CL=F", name: "WTI Oil", kind: "commodity", code: "WTI", accent: "#7d9bb3", kalshiSeries: "KXWTI15M" },
  { symbol: "SI=F", name: "Silver", kind: "commodity", code: "SLV", accent: "#c0c8d4", kalshiSeries: "KXSILVER15M" },
  { symbol: "HG=F", name: "Copper", kind: "commodity", code: "COPR", accent: "#d97b4f", kalshiSeries: "KXCOPPER15M" },
  { symbol: "PL=F", name: "Platinum", kind: "commodity", code: "PLT", accent: "#b8c4ce", kalshiSeries: "KXPLATINUM15M" },
  { symbol: "BZ=F", name: "Brent Crude", kind: "commodity", code: "BRT", accent: "#a3b8cc", kalshiSeries: "KXBRENT15M" },
  { symbol: "NG=F", name: "Natural Gas", kind: "commodity", code: "GAS", accent: "#f97316", kalshiSeries: "KXNATGAS15M" },
  { symbol: "PA=F", name: "Palladium", kind: "commodity", code: "PALL", accent: "#c9a689", kalshiSeries: "KXPALLADIUM15M" },
] as const;

export type WatchlistEntry = (typeof WATCHLIST)[number];

const CANDLE_TTL_MS = 15_000;
// The client polls every 3 seconds (2026-12-15, authenticated
// Kalshi reads). The Kalshi cache lives just under that so Kalshi
// numbers refresh each poll; the Yahoo quote cache stays at 9s —
// Yahoo is unchanged and its per-symbol fan-out should not triple.
const QUOTE_TTL_MS = 9_000;
const KALSHI_TTL_MS = 2_000;
const MAX_CANDLES = 120;

export interface Candle {
  t: number; // candle start, epoch seconds
  o: number;
  h: number;
  l: number;
  c: number;
  v: number | null;
}

export interface KalshiContract {
  ticker: string;
  targetPrice: number | null; // floor strike: the price to beat
  yesPrice: number | null; // cents, 0–100 — bid/ask midpoint, else last trade
  yesPriceSource: "midpoint" | "last" | null;
  yesBid: number | null; // cents
  yesAsk: number | null; // cents
  openTime: number | null; // epoch seconds
  closeTime: number | null; // epoch seconds
  direction: "up" | "down" | null;
  volume: number | null; // contracts traded this window
  stale: boolean;
  yesStart: number | null;
  yesChange: number | null; // cents, live Yes − window-start Yes
  yesTrend: "up" | "down" | "flat" | null;
  yesHistory: { t: number; p: number }[];
  // Per-series Kalshi fee multiplier (GET /series/{ticker},
  // cached 6h server-side). Null when unavailable — edge math
  // then uses the documented default 1.
  feeMultiplier: number | null;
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

export interface Quote {
  price: number | null;
  marketTime: number | null; // last trade time, epoch seconds
}

interface YahooChart {
  chart?: {
    result?: Array<{
      meta?: Record<string, unknown>;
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
    error?: unknown;
  };
}

function num(x: unknown): number | null {
  return typeof x === "number" && Number.isFinite(x) ? x : null;
}

async function fetchCandles(entry: WatchlistEntry): Promise<Market> {
  const url =
    `https://query1.finance.yahoo.com/v8/finance/chart/` +
    `${encodeURIComponent(entry.symbol)}?interval=15m&range=5d&includePrePost=false`;
  const res = await fetch(url, {
    headers: {
      "User-Agent":
        "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36",
      Accept: "application/json",
    },
    signal: AbortSignal.timeout(9000),
  });
  if (!res.ok) throw new Error(`Yahoo Finance returned HTTP ${res.status}`);
  const json = (await res.json()) as YahooChart;
  const result = json.chart?.result?.[0];
  if (!result) throw new Error("Yahoo Finance returned no chart data");
  const meta = result.meta ?? {};
  const quote = result.indicators?.quote?.[0] ?? {};
  const stamps = result.timestamp ?? [];
  const candles: Candle[] = [];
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
      !Number.isFinite(c)
    ) {
      continue;
    }
    // Drop Yahoo's synthetic trailing quote point: it sits at the raw
    // trade time instead of a 15-minute boundary and has
    // open = high = low = close = live price. Real 15-minute candles are
    // always aligned to the 900-second grid.
    if (t % 900 !== 0) continue;
    candles.push({ t, o, h, l, c, v: num(quote.volume?.[i]) });
  }
  const price = num(meta.regularMarketPrice);
  const prevClose =
    num(meta.chartPreviousClose) ?? num(meta.previousClose);
  const changePct =
    num(meta.regularMarketChangePercent) ??
    (price != null && prevClose != null && prevClose !== 0
      ? ((price - prevClose) / prevClose) * 100
      : null);
  return {
    symbol: entry.symbol,
    name: entry.name,
    kind: entry.kind,
    code: entry.code,
    accent: entry.accent,
    exchange:
      typeof meta.fullExchangeName === "string"
        ? meta.fullExchangeName
        : typeof meta.exchangeName === "string"
          ? meta.exchangeName
          : null,
    price,
    prevClose,
    dayChangePct: changePct,
    dayHigh: num(meta.regularMarketDayHigh),
    dayLow: num(meta.regularMarketDayLow),
    marketTime: num(meta.regularMarketTime),
    candles: candles.slice(-MAX_CANDLES),
    kalshi: null,
    kalshiError: null,
    asOf: new Date().toISOString(),
    stale: false,
    error: null,
  };
}

/**
 * The live quote, fetched separately from the 15-minute candle data: a
 * 1-minute chart request whose meta carries the latest traded price.
 * (Yahoo's v6/v7 quote endpoints reject unauthenticated calls, so the
 * chart endpoint's meta is the quote channel.) This is the price the
 * cards move against the current candle's open.
 */
async function fetchQuote(entry: WatchlistEntry): Promise<Quote> {
  const url =
    `https://query1.finance.yahoo.com/v8/finance/chart/` +
    `${encodeURIComponent(entry.symbol)}?interval=1m&range=1d&includePrePost=false`;
  const res = await fetch(url, {
    headers: {
      "User-Agent":
        "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36",
      Accept: "application/json",
    },
    signal: AbortSignal.timeout(6000),
  });
  if (!res.ok) throw new Error(`Yahoo Finance returned HTTP ${res.status}`);
  const json = (await res.json()) as YahooChart;
  const meta = json.chart?.result?.[0]?.meta ?? {};
  const price = num(meta.regularMarketPrice);
  if (price == null) throw new Error("Yahoo Finance returned no live quote");
  return { price, marketTime: num(meta.regularMarketTime) };
}

interface KalshiMarkets {
  markets?: Array<Record<string, unknown>>;
}

/** Kalshi dollar-string fields ("0.5200") → a plain number. */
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

/**
 * The matching live Kalshi 15-minute contract for one watchlist entry,
 * from Kalshi's public market API (no auth). Returns null when Kalshi
 * lists no active contract for the current quarter-hour window — the
 * card then says so plainly instead of showing a Kalshi price. The
 * contract is matched by series and by its own open/close window, so
 * the Yes price on the dashboard is the same contract, in the same
 * 15-minute window, that Kalshi itself is trading.
 *
 * yesStart is the TRUE Yes price at the window start, from the
 * contract's 1-minute candlesticks (shared definition with the
 * recorder). It is fixed for the life of the contract, so it is
 * fetched once per ticker and cached in module scope; a warm
 * instance never refetches it, and a cold instance refetches it on
 * the first poll. Null only when the candlesticks are unavailable
 * yet (window just opened, or Kalshi unreachable) — the browser
 * then falls back to movement tracked since page load, and the
 * next poll retries.
 */
// ticker → window-start Yes price (cents) + contract close, for
// pruning. Only known values are cached; misses retry next refresh.
const yesStartCache = new Map<
  string,
  { value: number; closeTime: number | null }
>();

function cachedYesStart(ticker: string): number | null {
  return yesStartCache.get(ticker)?.value ?? null;
}

function rememberYesStart(
  ticker: string,
  value: number,
  closeTime: number | null,
  nowSec: number,
): void {
  // Prune contracts whose windows have ended so the map stays
  // small on a long-lived warm instance.
  if (yesStartCache.size >= 64) {
    for (const [t, row] of yesStartCache) {
      if (row.closeTime != null && row.closeTime <= nowSec) {
        yesStartCache.delete(t);
      }
    }
  }
  yesStartCache.set(ticker, { value, closeTime });
}

/** Per-series contract list — the original path, now the fallback
 *  when the batch list fails or a series is missing from it. */
async function fetchKalshiRows(
  entry: WatchlistEntry,
): Promise<KalshiMarketRow[]> {
  const url =
    `${KALSHI_BASE}/markets` +
    `?series_ticker=${encodeURIComponent(entry.kalshiSeries)}&status=open&limit=10`;
  const res = await kalshiFetch(url, 6000);
  if (!res.ok) throw new Error(`Kalshi returned HTTP ${res.status}`);
  const json = (await res.json()) as KalshiMarkets;
  return (json.markets ?? []).filter(
    (r) => typeof r.ticker === "string",
  );
}

/**
 * Build the contract from candidate rows (batch list or
 * per-series fallback — identical parsing either way). yesStart
 * and feeMultiplier are filled in by the batch phase in
 * getMarkets; here they start from cache / null.
 */
function contractFromRows(
  rows: KalshiMarketRow[],
  nowSec: number,
): KalshiContract | null {
  // Prefer the contract whose own window contains now; otherwise take
  // the soonest-closing active one (Kalshi lists exactly one open
  // contract per 15-minute series in practice).
  const parsed = rows
    .map((r) => ({
      raw: r,
      open: kTime(r.open_time),
      close: kTime(r.close_time),
    }))
    .filter((x) => typeof x.raw.ticker === "string")
    .sort((a, b) => (a.close ?? Infinity) - (b.close ?? Infinity));
  const inWindow = parsed.find(
    (x) =>
      x.open != null && x.close != null && nowSec >= x.open && nowSec < x.close,
  );
  const chosen = inWindow ?? parsed[0];
  if (!chosen) return null;
  const r = chosen.raw;
  const yesBid = kNum(r.yes_bid_dollars);
  const yesAsk = kNum(r.yes_ask_dollars);
  const last = kNum(r.last_price_dollars);
  // Yes price in cents: the bid/ask midpoint when both sides are
  // real (a 0¢ bid is no bid) — that is what the market thinks
  // right now. The last trade is only a fallback, labeled as such:
  // in a thin market it can be minutes old.
  const { price: yesDollars, source: yesPriceSource } = yesPriceFromBook(
    yesBid,
    yesAsk,
    last,
  );
  const yesPrice = yesDollars != null ? yesDollars * 100 : null;
  const ticker = r.ticker as string;
  const yesStart = cachedYesStart(ticker);
  const yesChange =
    yesPrice != null && yesStart != null ? yesPrice - yesStart : null;
  return {
    ticker,
    targetPrice: kNum(r.floor_strike),
    yesPrice,
    yesPriceSource,
    yesBid: yesBid != null ? yesBid * 100 : null,
    yesAsk: yesAsk != null ? yesAsk * 100 : null,
    openTime: chosen.open,
    closeTime: chosen.close,
    // Direction is the market's side from the Yes LEVEL (the price
    // is the market's probability of UP): >= 50¢ UP, below DOWN.
    direction:
      yesPrice == null ? null : yesPrice >= 50 ? "up" : "down",
    volume: kNum(r.volume_fp),
    stale: false,
    yesStart,
    yesChange,
    yesTrend:
      yesChange == null
        ? null
        : yesChange >= 1
          ? "up"
          : yesChange <= -1
            ? "down"
            : "flat",
    yesHistory: [],
    feeMultiplier: null,
  };
}

function applyYesStart(
  contract: KalshiContract,
  yesStart: number,
): KalshiContract {
  const yesChange =
    contract.yesPrice != null ? contract.yesPrice - yesStart : null;
  return {
    ...contract,
    yesStart,
    yesChange,
    yesTrend:
      yesChange == null
        ? null
        : yesChange >= 1
          ? "up"
          : yesChange <= -1
            ? "down"
            : "flat",
  };
}

// In-memory caches (module scope). A warm serverless instance reuses
// them across polls; a cold start simply refetches. Each cache row
// carries its fetch time so stale rows are refetched on schedule.
interface CacheRow<T> {
  payload: T;
  fetchedAt: number;
}

const candleCache = new Map<string, CacheRow<Market>>();
const quoteCache = new Map<string, CacheRow<Quote>>();
// The cached Kalshi payload may be JSON null — Kalshi reachable, no
// active contract — which is a real answer, not a failure.
const kalshiCache = new Map<string, CacheRow<KalshiContract | null>>();

/** 15-minute candles for one symbol (shared cache with getMarkets). */
export async function getSymbolCandles(
  symbol: string,
): Promise<Candle[] | null> {
  const entry = WATCHLIST.find((w) => w.symbol === symbol);
  if (!entry) return null;
  const now = Date.now();
  const row = candleCache.get(symbol);
  if (row && now - row.fetchedAt < CANDLE_TTL_MS) {
    return row.payload.candles;
  }
  try {
    const fetched = await fetchCandles(entry);
    candleCache.set(symbol, { payload: fetched, fetchedAt: now });
    return fetched.candles;
  } catch {
    return row?.payload.candles ?? null;
  }
}

export interface MarketsResult {
  markets: Market[];
  serverTime: number; // epoch ms
}

/**
 * Returns live prices, 15-minute candles and the matching live Kalshi
 * 15-minute contract (Yes price and that contract's window) for the
 * watched crypto and commodity markets. The live price comes from a
 * separate quote fetch, the candles from the 15-minute chart, and the
 * Kalshi contract from Kalshi's public API; quotes and Kalshi
 * contracts are cached server-side for ~9 seconds, just under the
 * client's 3-second poll, so every poll returns fresh data.
 */
export async function getMarkets(): Promise<MarketsResult> {
  const now = Date.now();
  const nowSec = Math.floor(now / 1000);
  const wallClose = Math.floor(nowSec / 900) * 900 + 900;

  // Kalshi batch phase (2026-12-15): ONE market-list request for
  // every series closing this window replaces 17 per-series
  // calls; yesStart misses below collapse into one batch
  // candlesticks request. Any batch failure or missing series
  // falls back to the original per-series call, so semantics
  // (in-window contract preferred, midpoint pricing, floor
  // strike, close time) are unchanged — only request count.
  const kalshiStale = WATCHLIST.filter((entry) => {
    const krow = kalshiCache.get(entry.symbol);
    return !(krow && now - krow.fetchedAt < KALSHI_TTL_MS);
  });
  let batchBySeries: Map<string, KalshiMarketRow[]> | null = null;
  if (kalshiStale.length > 0) {
    const rows = await fetchMarketsClosingBetween(
      wallClose - 60,
      wallClose + 60,
      { openOnly: true },
    );
    if (rows) {
      rememberTickers(rows);
      batchBySeries = groupMarketsBySeries(rows);
    }
  }
  // Per-series fee multipliers (6h cache; only misses fetch).
  const feeBySeries = new Map<string, number | null>();
  await Promise.all(
    kalshiStale.map(async (entry) => {
      const fee = await fetchSeriesFee(entry.kalshiSeries);
      feeBySeries.set(entry.kalshiSeries, fee?.feeMultiplier ?? null);
    }),
  );

  // Fetch every stale symbol in parallel — with 17 markets a serial
  // loop would take too long and the snapshots would skew in time.
  const results = await Promise.all(
    WATCHLIST.map(
      async (
        entry,
      ): Promise<{
        market: Market;
        fetchedCandles: Market | null;
        fetchedQuote: Quote | null;
        fetchedKalshi: { value: KalshiContract | null } | null;
      }> => {
        // Candle side: 15-minute chart bundle, ~15s cache.
        const crow = candleCache.get(entry.symbol);
        let base: Market | null = null;
        if (crow) base = crow.payload;
        let fetchedCandles: Market | null = null;
        let candleFailed = false;
        const candleFresh =
          crow != null && now - crow.fetchedAt < CANDLE_TTL_MS;
        if (!candleFresh) {
          try {
            fetchedCandles = await fetchCandles(entry);
            base = fetchedCandles;
          } catch {
            candleFailed = true;
          }
        }

        // Quote side: separate live quote, ~9s cache.
        const qrow = quoteCache.get(entry.symbol);
        let quote: Quote | null = qrow?.payload ?? null;
        let fetchedQuote: Quote | null = null;
        let quoteFailed = false;
        const quoteFresh =
          qrow != null && quote != null && now - qrow.fetchedAt < QUOTE_TTL_MS;
        if (!quoteFresh) {
          try {
            fetchedQuote = await fetchQuote(entry);
            quote = fetchedQuote;
          } catch {
            quoteFailed = true;
          }
        }

        // Kalshi side: matching live 15-minute contract, ~9s cache,
        // independent of the Yahoo paths. The cached payload may be
        // null — Kalshi reachable, no active contract — which is a
        // real answer, not a failure.
        const krow = kalshiCache.get(entry.symbol);
        let kalshi: KalshiContract | null = null;
        let kalshiKnown = false;
        if (krow) {
          kalshi = krow.payload;
          kalshiKnown = true;
        }
        let fetchedKalshi: { value: KalshiContract | null } | null = null;
        let kalshiFailed = false;
        const kalshiFresh =
          krow != null && kalshiKnown && now - krow.fetchedAt < KALSHI_TTL_MS;
        if (!kalshiFresh) {
          try {
            const batchRows = batchBySeries?.get(entry.kalshiSeries);
            const rows =
              batchRows && batchRows.length > 0
                ? batchRows
                : await fetchKalshiRows(entry);
            const raw = contractFromRows(rows, nowSec);
            if (raw) {
              raw.feeMultiplier =
                feeBySeries.get(entry.kalshiSeries) ?? null;
            }
            fetchedKalshi = { value: raw };
            kalshi = raw;
            kalshiKnown = true;
          } catch {
            kalshiFailed = true;
          }
        }
        const kalshiOut: KalshiContract | null =
          kalshi != null && kalshiFailed && !fetchedKalshi
            ? { ...kalshi, stale: true }
            : kalshi;
        const kalshiError = kalshiFailed
          ? kalshiOut != null
            ? "Kalshi feed unreachable — showing its last contract data received."
            : "Kalshi feed unreachable — no Kalshi price to show right now."
          : !kalshiKnown
            ? "Kalshi contract not loaded yet."
            : null;

        if (!base) {
          return {
            market: {
              symbol: entry.symbol,
              name: entry.name,
              kind: entry.kind,
              code: entry.code,
              accent: entry.accent,
              exchange: null,
              price: quote?.price ?? null,
              prevClose: null,
              dayChangePct: null,
              dayHigh: null,
              dayLow: null,
              marketTime: quote?.marketTime ?? null,
              candles: [],
              kalshi: kalshiOut,
              kalshiError,
              asOf: null,
              stale: true,
              error: `Could not load ${entry.name} from the live feed.`,
            },
            fetchedCandles: null,
            fetchedQuote,
            fetchedKalshi,
          };
        }

        const stale = candleFailed || quoteFailed;
        const candleAt = fetchedCandles
          ? now
          : (crow?.fetchedAt ?? null);
        const quoteAt = fetchedQuote ? now : (qrow?.fetchedAt ?? null);
        const latestAt = Math.max(candleAt ?? 0, quoteAt ?? 0);
        const market: Market = {
          ...base,
          // The live quote wins over the candle bundle's own meta
          // price: the move is quote − current candle open.
          price: quote?.price ?? base.price,
          marketTime: quote?.marketTime ?? base.marketTime,
          kalshi: kalshiOut,
          kalshiError,
          asOf:
            latestAt > 0
              ? new Date(latestAt).toISOString()
              : base.asOf,
          stale,
          error: stale
            ? "Live feed unreachable — showing the last data received."
            : null,
        };
        return { market, fetchedCandles, fetchedQuote, fetchedKalshi };
      },
    ),
  );

  // Batch yesStart phase: contracts whose window-start Yes price
  // isn't cached yet share ONE batch candlesticks request per
  // window-open group (normally one group). Still-missing entries
  // fall back to the original per-market candlestick call.
  const yesStartMisses = results.filter(
    (r) =>
      r.fetchedKalshi?.value != null &&
      r.fetchedKalshi.value.yesStart == null &&
      r.fetchedKalshi.value.openTime != null &&
      nowSec > r.fetchedKalshi.value.openTime,
  );
  if (yesStartMisses.length > 0) {
    const byOpen = new Map<number, typeof yesStartMisses>();
    for (const r of yesStartMisses) {
      const open = r.fetchedKalshi!.value!.openTime!;
      const list = byOpen.get(open) ?? [];
      list.push(r);
      byOpen.set(open, list);
    }
    await Promise.all(
      [...byOpen.entries()].map(async ([open, group]) => {
        const endTs = Math.min(
          nowSec,
          ...group.map(
            (r) => r.fetchedKalshi!.value!.closeTime ?? nowSec,
          ),
        );
        const batch = await fetchBatchWindowCandles(
          group.map((r) => r.fetchedKalshi!.value!.ticker),
          open,
          Math.max(endTs, open + 1),
          4000,
        );
        await Promise.all(
          group.map(async (r) => {
            const contract = r.fetchedKalshi!.value!;
            const cs = batch?.get(contract.ticker);
            let value = cs ? yesStartFromCandles(cs) : null;
            if (value == null) {
              const entry = WATCHLIST.find(
                (w) => w.symbol === r.market.symbol,
              );
              if (entry) {
                value = await fetchKalshiYesStart(
                  entry.kalshiSeries,
                  contract.ticker,
                  open,
                  Math.min(nowSec, contract.closeTime ?? nowSec),
                );
              }
            }
            if (value != null) {
              rememberYesStart(
                contract.ticker,
                value,
                contract.closeTime,
                nowSec,
              );
              const patched = applyYesStart(contract, value);
              r.fetchedKalshi = { value: patched };
              if (r.market.kalshi?.ticker === contract.ticker) {
                r.market = { ...r.market, kalshi: patched };
              }
            }
          }),
        );
      }),
    );
  }

  // Cache writes stay sequential so the tables never see concurrent
  // writers.
  for (const r of results) {
    if (r.fetchedCandles) {
      candleCache.set(r.fetchedCandles.symbol, {
        payload: r.fetchedCandles,
        fetchedAt: now,
      });
    }
    if (r.fetchedQuote) {
      quoteCache.set(r.market.symbol, {
        payload: r.fetchedQuote,
        fetchedAt: now,
      });
    }
    if (r.fetchedKalshi) {
      kalshiCache.set(r.market.symbol, {
        payload: r.fetchedKalshi.value,
        fetchedAt: now,
      });
    }
  }
  return { markets: results.map((r) => r.market), serverTime: now };
}
