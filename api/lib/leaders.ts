// Leaders-view data: the five coins in Kalshi's "Crypto Leader -
// 15 minutes" race (BTC, ETH, SOL, XRP, HYPE). Yahoo supplies the
// underlying prices (1-minute bars for the live race and the model
// history, 15-minute candles for past winners); Kalshi's public API
// supplies the live leader-market Yes prices. No auth anywhere.
//
// Kalshi series (verified live 2026-12-12): KXCRYPTOLEAD15M,
// "Coin Race 15 minutes" in the series list, event title
// "Crypto Leader - 15 minutes". Each window is one mutually
// exclusive event with five binary markets, one per coin
// (ticker suffix -BTC / -ETH / -SOL / -XRP / -HYPE,
// custom_strike.Cryptocurrency naming the coin).
//
// Settlement note: Kalshi settles on CF Benchmarks spot rates
// averaged over the 60 seconds before the window start and end.
// Our live race uses Yahoo prices from the window open, so tiny
// differences from Kalshi's official returns are possible; the UI
// says so in plain words.
//
// Cached ~9s (just under the client's 10-second poll); the
// 15-minute candles behind past winners are cached 60s since they
// only change on quarter-hour boundaries.

const KALSHI_BASE = "https://api.elections.kalshi.com/trade-api/v2";
const LEADER_SERIES = "KXCRYPTOLEAD15M";
const CACHE_TTL_MS = 9_000;
const QUARTER_TTL_MS = 60_000;
const HISTORY_SEC = 6 * 3600;

export const LEADER_COINS = [
  { code: "BTC", name: "Bitcoin", symbol: "BTC-USD", accent: "#f7931a" },
  { code: "ETH", name: "Ethereum", symbol: "ETH-USD", accent: "#627eea" },
  { code: "SOL", name: "Solana", symbol: "SOL-USD", accent: "#9945ff" },
  { code: "XRP", name: "XRP", symbol: "XRP-USD", accent: "#38bdf8" },
  { code: "HYPE", name: "HYPE", symbol: "HYPE32196-USD", accent: "#2dd4bf" },
] as const;

export type LeaderCoinDef = (typeof LEADER_COINS)[number];

export interface LeaderBar {
  t: number; // bar start, epoch seconds
  o: number;
  h: number;
  l: number;
  c: number;
  v: number | null;
}

export interface LeaderRacePoint {
  t: number; // epoch seconds
  pct: number; // % change from the window-open price
}

export interface LeaderCoin {
  code: string;
  name: string;
  symbol: string;
  accent: string;
  price: number | null; // live price
  marketTime: number | null;
  basePrice: number | null; // price at the window open
  currentPct: number | null; // % change this window
  minuteBars: LeaderBar[]; // current window only
  race: LeaderRacePoint[];
  error: string | null;
}

/** One aligned minute of closes, in LEADER_COINS order. The client
 *  model turns consecutive rows into per-minute returns to estimate
 *  each coin's volatility and how the coins move together. */
export interface LeaderHistoryPoint {
  t: number;
  closes: (number | null)[];
}

export interface PastLeader {
  windowStart: number;
  windowEnd: number;
  winnerCode: string;
  winnerName: string;
  winningPct: number;
  marginPct: number; // winner minus runner-up, percentage points
  returns: Record<string, number>; // code -> % change that window
}

export interface LeaderKalshiOutcome {
  code: string;
  ticker: string;
  yesPrice: number | null; // cents: last trade, else bid/ask midpoint
  yesBid: number | null; // cents
  yesAsk: number | null; // cents
  lastPrice: number | null; // cents
  volume: number | null; // contracts this window
  openInterest: number | null;
}

export interface LeadersData {
  serverTime: number; // epoch ms
  windowStart: number; // epoch seconds
  windowEnd: number;
  coins: LeaderCoin[];
  history: LeaderHistoryPoint[];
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

function num(x: unknown): number | null {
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
  };
}

async function fetchYahoo(
  symbol: string,
  query: string,
): Promise<{ bars: LeaderBar[]; price: number | null; marketTime: number | null }> {
  const url =
    `https://query1.finance.yahoo.com/v8/finance/chart/` +
    `${encodeURIComponent(symbol)}?${query}&includePrePost=false`;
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
  const bars: LeaderBar[] = [];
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
    bars.push({ t, o, h, l, c, v: num(quote.volume?.[i]) });
  }
  bars.sort((a, b) => a.t - b.t);
  const meta = result.meta ?? {};
  return {
    bars,
    price: num(meta.regularMarketPrice),
    marketTime: num(meta.regularMarketTime),
  };
}

interface CoinFetch {
  def: LeaderCoinDef;
  minuteBars: LeaderBar[]; // full history window
  price: number | null;
  marketTime: number | null;
  error: string | null;
}

async function fetchCoin(
  def: LeaderCoinDef,
  nowSec: number,
): Promise<CoinFetch> {
  try {
    const start = nowSec - HISTORY_SEC - 900;
    const { bars, price, marketTime } = await fetchYahoo(
      def.symbol,
      `interval=1m&period1=${start}&period2=${nowSec + 60}`,
    );
    return { def, minuteBars: bars, price, marketTime, error: null };
  } catch {
    return {
      def,
      minuteBars: [],
      price: null,
      marketTime: null,
      error: `The ${def.code} price feed did not answer just now.`,
    };
  }
}

// 15-minute candles per coin, cached longer than the live payload:
// they only change when a window closes.
const quarterCache = new Map<
  string,
  { bars: LeaderBar[]; fetchedAt: number }
>();

async function fetchQuarterBars(
  def: LeaderCoinDef,
  nowMs: number,
): Promise<LeaderBar[]> {
  const hit = quarterCache.get(def.symbol);
  if (hit && nowMs - hit.fetchedAt < QUARTER_TTL_MS) return hit.bars;
  try {
    const { bars } = await fetchYahoo(def.symbol, "interval=15m&range=2d");
    const grid = bars.filter((b) => b.t % 900 === 0);
    quarterCache.set(def.symbol, { bars: grid, fetchedAt: nowMs });
    return grid;
  } catch {
    return hit?.bars ?? [];
  }
}

function pastLeaders(
  quarterByCode: Map<string, LeaderBar[]>,
  windowStart: number,
): PastLeader[] {
  const byCode = new Map<string, Map<number, LeaderBar>>();
  for (const def of LEADER_COINS) {
    const m = new Map<number, LeaderBar>();
    for (const b of quarterByCode.get(def.code) ?? []) m.set(b.t, b);
    byCode.set(def.code, m);
  }
  const out: PastLeader[] = [];
  // Walk back until 10 complete windows are found (a missing candle
  // for any coin skips that window rather than guessing a winner).
  for (let i = 1; i <= 48 && out.length < 10; i++) {
    const t = windowStart - i * 900;
    const returns: Record<string, number> = {};
    let complete = true;
    for (const def of LEADER_COINS) {
      const bar = byCode.get(def.code)?.get(t);
      if (!bar || bar.o <= 0) {
        complete = false;
        break;
      }
      returns[def.code] = ((bar.c - bar.o) / bar.o) * 100;
    }
    if (!complete) continue;
    const ranked = LEADER_COINS.map((d) => ({
      def: d,
      pct: returns[d.code] ?? 0,
    })).sort((a, b) => b.pct - a.pct);
    const winner = ranked[0];
    const runner = ranked[1];
    if (!winner || !runner) continue;
    out.push({
      windowStart: t,
      windowEnd: t + 900,
      winnerCode: winner.def.code,
      winnerName: winner.def.name,
      winningPct: winner.pct,
      marginPct: winner.pct - runner.pct,
      returns,
    });
  }
  return out;
}

interface KalshiLeader {
  eventTicker: string;
  openTime: number | null;
  closeTime: number | null;
  totalVolume: number | null;
  outcomes: LeaderKalshiOutcome[];
}

async function fetchKalshiLeader(
  nowSec: number,
): Promise<KalshiLeader | null> {
  const url =
    `${KALSHI_BASE}/markets?series_ticker=${LEADER_SERIES}` +
    `&status=open&limit=50`;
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
  const inWindow = rows.filter((r) => {
    const open = kTime(r.open_time);
    const close = kTime(r.close_time);
    return open != null && close != null && nowSec >= open && nowSec < close;
  });
  if (inWindow.length === 0) return null;
  // One event per window; if more than one slips in, take the event
  // with the most markets in the current window.
  const byEvent = new Map<string, Array<Record<string, unknown>>>();
  for (const r of inWindow) {
    const ev = typeof r.event_ticker === "string" ? r.event_ticker : "";
    const list = byEvent.get(ev) ?? [];
    list.push(r);
    byEvent.set(ev, list);
  }
  const [eventTicker, eventRows] = [...byEvent.entries()].sort(
    (a, b) => b[1].length - a[1].length,
  )[0] ?? ["", []];
  const outcomes: LeaderKalshiOutcome[] = [];
  let totalVolume = 0;
  let sawVolume = false;
  for (const r of eventRows) {
    const strike = r.custom_strike as
      | Record<string, unknown>
      | undefined;
    const code =
      (typeof strike?.Cryptocurrency === "string"
        ? strike.Cryptocurrency
        : null) ??
      (typeof r.yes_sub_title === "string" ? r.yes_sub_title : null) ??
      String(r.ticker).split("-").pop() ??
      "";
    if (!LEADER_COINS.some((d) => d.code === code)) continue;
    const yesBid = num(r.yes_bid_dollars);
    const yesAsk = num(r.yes_ask_dollars);
    const last = num(r.last_price_dollars);
    // Same convention as the cards: last trade when there is one,
    // else the bid/ask midpoint — but only when both sides are real
    // (a 0¢ bid is no bid, and averaging it in would invent a price).
    const yesDollars =
      last != null && last > 0
        ? last
        : yesBid != null && yesBid > 0 && yesAsk != null && yesAsk > 0
          ? (yesBid + yesAsk) / 2
          : null;
    const volume = num(r.volume_fp);
    if (volume != null) {
      totalVolume += volume;
      sawVolume = true;
    }
    outcomes.push({
      code,
      ticker: r.ticker as string,
      yesPrice: yesDollars != null ? yesDollars * 100 : null,
      yesBid: yesBid != null ? yesBid * 100 : null,
      yesAsk: yesAsk != null ? yesAsk * 100 : null,
      lastPrice: last != null && last > 0 ? last * 100 : null,
      volume,
      openInterest: num(r.open_interest_fp),
    });
  }
  if (outcomes.length === 0) return null;
  const first = eventRows[0];
  return {
    eventTicker,
    openTime: first ? kTime(first.open_time) : null,
    closeTime: first ? kTime(first.close_time) : null,
    totalVolume: sawVolume ? totalVolume : null,
    outcomes,
  };
}

let cache: { payload: LeadersData; fetchedAt: number } | null = null;

export async function getLeaders(): Promise<LeadersData> {
  const now = Date.now();
  if (cache && now - cache.fetchedAt < CACHE_TTL_MS) return cache.payload;

  const nowSec = Math.floor(now / 1000);
  const windowStart = Math.floor(nowSec / 900) * 900;
  const windowEnd = windowStart + 900;

  const [coinFetches, quarterFetches, kalshiR] = await Promise.all([
    Promise.all(LEADER_COINS.map((d) => fetchCoin(d, nowSec))),
    Promise.all(LEADER_COINS.map((d) => fetchQuarterBars(d, now))),
    fetchKalshiLeader(nowSec).then(
      (v) => ({ ok: true as const, value: v }),
      () => ({ ok: false as const, value: null }),
    ),
  ]);

  const coins: LeaderCoin[] = coinFetches.map((f) => {
    const windowBars = f.minuteBars.filter(
      (b) => b.t >= windowStart && b.t < windowEnd,
    );
    const openBar = windowBars.find((b) => b.t === windowStart);
    const before = [...f.minuteBars]
      .reverse()
      .find((b) => b.t < windowStart);
    const basePrice =
      openBar?.o ?? before?.c ?? windowBars[0]?.o ?? null;
    const race: LeaderRacePoint[] = [];
    if (basePrice != null && basePrice > 0) {
      race.push({ t: windowStart, pct: 0 });
      for (const b of windowBars) {
        const t = Math.min(b.t + 60, Math.max(nowSec, windowStart));
        const pct = ((b.c - basePrice) / basePrice) * 100;
        const lastPoint = race[race.length - 1];
        if (lastPoint && lastPoint.t === t) lastPoint.pct = pct;
        else race.push({ t, pct });
      }
      if (f.price != null && nowSec > windowStart) {
        const pct = ((f.price - basePrice) / basePrice) * 100;
        const lastPoint = race[race.length - 1];
        if (lastPoint && lastPoint.t >= nowSec) {
          lastPoint.t = nowSec;
          lastPoint.pct = pct;
        } else {
          race.push({ t: nowSec, pct });
        }
      }
    }
    const currentPct =
      f.price != null && basePrice != null && basePrice > 0
        ? ((f.price - basePrice) / basePrice) * 100
        : (race[race.length - 1]?.pct ?? null);
    return {
      code: f.def.code,
      name: f.def.name,
      symbol: f.def.symbol,
      accent: f.def.accent,
      price: f.price,
      marketTime: f.marketTime,
      basePrice,
      currentPct,
      minuteBars: windowBars,
      race,
      error: f.error,
    };
  });

  // Aligned closes for the model: one row per minute timestamp that
  // any coin reported, closes in LEADER_COINS order.
  const closeMaps = coinFetches.map((f) => {
    const m = new Map<number, number>();
    for (const b of f.minuteBars) m.set(b.t, b.c);
    return m;
  });
  const stamps = new Set<number>();
  for (const m of closeMaps) {
    for (const t of m.keys()) {
      if (t >= nowSec - HISTORY_SEC && t <= nowSec) stamps.add(t);
    }
  }
  const history: LeaderHistoryPoint[] = [...stamps]
    .sort((a, b) => a - b)
    .map((t) => ({
      t,
      closes: closeMaps.map((m) => m.get(t) ?? null),
    }));

  const quarterByCode = new Map<string, LeaderBar[]>();
  LEADER_COINS.forEach((d, i) => {
    quarterByCode.set(d.code, quarterFetches[i] ?? []);
  });

  const kalshi = kalshiR.ok ? kalshiR.value : null;
  const kalshiError = !kalshiR.ok
    ? "Kalshi feed unreachable — showing our model only right now."
    : kalshi == null
      ? "No Kalshi Crypto Leader market is open for this window right now."
      : null;

  const payload: LeadersData = {
    serverTime: now,
    windowStart,
    windowEnd,
    coins,
    history,
    pastLeaders: pastLeaders(quarterByCode, windowStart),
    kalshi: kalshi
      ? { seriesTicker: LEADER_SERIES, ...kalshi }
      : null,
    kalshiError,
  };
  cache = { payload, fetchedAt: now };
  return payload;
}
