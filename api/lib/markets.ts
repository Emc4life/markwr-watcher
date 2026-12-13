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
// The Kalshi contract returned here is FRESH (no window movement yet):
// the browser merges each fresh contract with the previous one to
// track the Yes-price movement over the window (see src/kalshi.ts),
// because serverless functions are stateless and a warm instance
// cannot be relied on to hold the history.
//
// On an upstream failure this serves the last cached data and marks it
// stale; it never invents prices. Caches are in-memory with the same
// TTLs as the reference: candles ~15s, quotes and Kalshi ~9s (just
// under the client's 10-second poll, so every poll returns fresh data).

// The 17 markets: 9 crypto, then 8 commodities. `code` is the short
// tile label and `accent` the tile / price-line color. HYPE trades on
// Yahoo under its CoinMarketCap-style symbol HYPE32196-USD (verified
// live); the user-facing name stays "HYPE". `kalshiSeries` is the
// Kalshi 15-minute series ticker for the same underlying (every one
// verified live against Kalshi's public API).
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
// The client polls every 10 seconds; the quote and Kalshi caches live
// just under that, so every poll fetches fresh data instead of serving
// a cache written by the previous poll.
const QUOTE_TTL_MS = 9_000;
const KALSHI_TTL_MS = 9_000;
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
  yesPrice: number | null; // cents, 0–100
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
 * The returned contract is FRESH: yesStart is the live Yes price,
 * yesChange is 0, yesTrend is "flat", direction is null and the
 * history is empty. The browser fills in the window movement (see
 * src/kalshi.ts).
 */
async function fetchKalshi(
  entry: WatchlistEntry,
): Promise<KalshiContract | null> {
  const url =
    `https://api.elections.kalshi.com/trade-api/v2/markets` +
    `?series_ticker=${encodeURIComponent(entry.kalshiSeries)}&status=open&limit=10`;
  const res = await fetch(url, {
    headers: { Accept: "application/json" },
    signal: AbortSignal.timeout(6000),
  });
  if (!res.ok) throw new Error(`Kalshi returned HTTP ${res.status}`);
  const json = (await res.json()) as KalshiMarkets;
  const rows = json.markets ?? [];
  const nowSec = Math.floor(Date.now() / 1000);
  // Prefer the contract whose own window contains now; otherwise take
  // the soonest-closing active one (Kalshi lists exactly one open
  // contract per 15-minute series in practice).
  const parsed = rows
    .map((r) => ({
      raw: r,
      open: kTime(r.open_time),
      close: kTime(r.close_time),
    }))
    .filter((x) => typeof x.raw.ticker === "string");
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
  // Yes price in cents: the last trade when there is one, else the
  // midpoint of the live bid/ask — the same number Kalshi shows as the
  // contract's chance.
  const yesDollars =
    last != null && last > 0
      ? last
      : yesBid != null && yesAsk != null
        ? (yesBid + yesAsk) / 2
        : (yesAsk ?? yesBid ?? last);
  const yesPrice = yesDollars != null ? yesDollars * 100 : null;
  return {
    ticker: r.ticker as string,
    targetPrice: kNum(r.floor_strike),
    yesPrice,
    yesBid: yesBid != null ? yesBid * 100 : null,
    yesAsk: yesAsk != null ? yesAsk * 100 : null,
    openTime: chosen.open,
    closeTime: chosen.close,
    // Movement direction is filled in client-side by withYesHistory;
    // a fresh contract on its own has no window movement yet.
    direction: null,
    volume: kNum(r.volume_fp),
    stale: false,
    yesStart: yesPrice,
    yesChange: yesPrice != null ? 0 : null,
    yesTrend: yesPrice != null ? "flat" : null,
    yesHistory: [],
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
 * client's 10-second poll, so every poll returns fresh data.
 */
export async function getMarkets(): Promise<MarketsResult> {
  const now = Date.now();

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
            const raw = await fetchKalshi(entry);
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
