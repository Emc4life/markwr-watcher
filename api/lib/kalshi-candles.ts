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
//
// Batch polling (2026-12-15, Elisabeth approved; findings in
// ~/workspace/rea/KALSHI-BUNDLE-REPORT.md): Kalshi's documented
// batch endpoints collapse the per-market request fan-out that
// used to hit the unauthenticated per-IP rate budget —
//   GET /markets?status=open&mve_filter=exclude&min/max_close_ts
//       one market list for every series closing this window
//   GET /markets/candlesticks?market_tickers=a,b,c (≤100 tickers)
//   GET /markets/orderbooks?tickers=a,b,c (≤100 tickers)
// on the recommended host external-api.kalshi.com. Every batch
// path falls back to the original per-market call on failure or a
// missing entry, so data semantics never change — only the number
// of requests. Per-series fee_multiplier is read from
// GET /series/{ticker} (cached 6h) instead of assuming 1.

import { createPrivateKey, sign as cryptoSign, type KeyObject } from "node:crypto";
import type { KalshiSignal } from "../../src/analysis.js";

export const KALSHI_BASE =
  "https://external-api.kalshi.com/trade-api/v2";

// --- Authenticated Kalshi requests (2026-12-15) --------------------------
//
// Elisabeth created a Kalshi API key and stored it as Vercel env vars
// (KALSHI_API_KEY_ID + KALSHI_PRIVATE_KEY, Ed25519 PEM). Server-side
// only: the key never leaves this module, is never logged, and is
// never sent to the browser. Signing follows Kalshi's documented
// scheme: signature = base64(Ed25519(timestampMs + METHOD + path)),
// path WITHOUT query string, headers KALSHI-ACCESS-KEY /
// KALSHI-ACCESS-TIMESTAMP / KALSHI-ACCESS-SIGNATURE.
//
// Authenticated reads get the account's rate-limit tier instead of
// the shared unauthenticated per-IP budget, which is what allows the
// faster (~3s) poll. Every request degrades gracefully: env vars
// absent, key unparseable, or Kalshi rejecting the signature
// (401/403) all fall back to the exact public path used before, so
// data semantics never change — only the rate-limit bucket. After an
// auth rejection we stop signing for a cooldown (status logged once,
// no key material) so a bad key can't turn every poll into a double
// request; signing resumes automatically after the cooldown, which
// also picks up a fixed env var on the next warm instance.

export type KalshiAuthState = "ok" | "failed" | "unconfigured";

let authKeyId: string | null = null;
let authPrivateKey: KeyObject | null = null;
let authConfigChecked = false;
let authState: KalshiAuthState = "unconfigured";
let authCooldownUntil = 0;
const AUTH_COOLDOWN_MS = 5 * 60_000;

/** Normalize a PEM pasted into an env var: literal "\n" escapes and
 *  surrounding quotes/whitespace are common paste artifacts. */
export function normalizePrivateKeyPem(raw: string): string {
  let s = raw.trim();
  if (
    (s.startsWith('"') && s.endsWith('"')) ||
    (s.startsWith("'") && s.endsWith("'"))
  ) {
    s = s.slice(1, -1).trim();
  }
  return s.replace(/\\n/g, "\n").trim();
}

function loadAuthConfig(): void {
  if (authConfigChecked) return;
  authConfigChecked = true;
  const keyId = process.env.KALSHI_API_KEY_ID?.trim();
  const pemRaw = process.env.KALSHI_PRIVATE_KEY;
  if (!keyId || !pemRaw?.trim()) {
    authState = "unconfigured";
    return;
  }
  try {
    authPrivateKey = createPrivateKey(normalizePrivateKeyPem(pemRaw));
    authKeyId = keyId;
    // Configured but not yet proven; first signed response decides.
    authState = "ok";
  } catch {
    authKeyId = null;
    authPrivateKey = null;
    authState = "failed";
    console.warn(
      "kalshi auth: KALSHI_PRIVATE_KEY is not a parseable PEM key — using public path",
    );
  }
}

/** Harmless status for API responses: true only when a signed
 *  request has been accepted (or configured and not yet rejected).
 *  Never carries key material. */
export function kalshiAuthActive(): boolean {
  loadAuthConfig();
  return authState === "ok" && authKeyId != null;
}

export function kalshiAuthState(): KalshiAuthState {
  loadAuthConfig();
  return authState;
}

/** Pure signing helper (unit-tested): headers for one request, or
 *  null when the key can't sign. Path excludes the query string,
 *  per Kalshi's scheme. */
export function signKalshiHeaders(
  keyId: string,
  privateKey: KeyObject,
  method: string,
  url: string,
  timestampMs: number,
): Record<string, string> | null {
  try {
    const path = new URL(url).pathname;
    const message = `${timestampMs}${method.toUpperCase()}${path}`;
    const signature = cryptoSign(
      null,
      Buffer.from(message, "utf8"),
      privateKey,
    ).toString("base64");
    return {
      "KALSHI-ACCESS-KEY": keyId,
      "KALSHI-ACCESS-TIMESTAMP": String(timestampMs),
      "KALSHI-ACCESS-SIGNATURE": signature,
    };
  } catch {
    return null;
  }
}

/**
 * GET a Kalshi URL, signed when a key is configured, with one
 * unsigned retry if Kalshi rejects the signature. Same Response
 * contract as fetch; callers keep their existing !res.ok handling.
 */
export async function kalshiFetch(
  url: string,
  timeoutMs = 8000,
): Promise<Response> {
  loadAuthConfig();
  const baseHeaders = { Accept: "application/json" };
  const canSign =
    authKeyId != null &&
    authPrivateKey != null &&
    Date.now() >= authCooldownUntil;
  if (canSign) {
    const signed = signKalshiHeaders(
      authKeyId as string,
      authPrivateKey as KeyObject,
      "GET",
      url,
      Date.now(),
    );
    if (signed) {
      const res = await fetch(url, {
        headers: { ...baseHeaders, ...signed },
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (res.status === 401 || res.status === 403) {
        // Signature/scope problem: fall back to public for this
        // request and stop signing for a cooldown. Status only —
        // never log headers or key material.
        authState = "failed";
        authCooldownUntil = Date.now() + AUTH_COOLDOWN_MS;
        console.warn(
          `kalshi auth rejected HTTP ${res.status} — falling back to public path for ${AUTH_COOLDOWN_MS / 60000} min`,
        );
      } else {
        authState = "ok";
        return res;
      }
    }
  }
  return fetch(url, {
    headers: baseHeaders,
    signal: AbortSignal.timeout(timeoutMs),
  });
}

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
  volume_fp?: string;
  price?: {
    open_dollars?: string;
    close_dollars?: string;
    previous_dollars?: string;
  };
  yes_bid?: { close_dollars?: string };
  yes_ask?: { close_dollars?: string };
}

export type YesPriceSource = "midpoint" | "last";

/**
 * The market probability from a live book, in dollars: the bid/ask
 * MIDPOINT when both sides are real (a 0 bid is no bid — averaging
 * it in would invent a price), else the last trade. The midpoint
 * is what the market thinks right now; a last trade in a thin
 * market can be minutes old. Source is returned so the UI can
 * label a last-trade fallback honestly.
 */
export function yesPriceFromBook(
  yesBid: number | null,
  yesAsk: number | null,
  last: number | null,
): { price: number | null; source: YesPriceSource | null } {
  if (
    yesBid != null &&
    yesBid > 0 &&
    yesAsk != null &&
    yesAsk > 0 &&
    yesAsk >= yesBid
  ) {
    return { price: (yesBid + yesAsk) / 2, source: "midpoint" };
  }
  if (last != null && last > 0) return { price: last, source: "last" };
  const oneSide = yesAsk ?? yesBid;
  return oneSide != null && oneSide > 0
    ? { price: oneSide, source: "last" }
    : { price: null, source: null };
}

/** One minute's Yes price in dollars: bid/ask midpoint at the
 *  minute close when both sides exist, else last trade, else the
 *  previous price. Same convention as the live book. */
export function minuteYes(c: KalshiCandle): number | null {
  const bid = kNum(c.yes_bid?.close_dollars);
  const ask = kNum(c.yes_ask?.close_dollars);
  const close = kNum(c.price?.close_dollars);
  const { price } = yesPriceFromBook(bid, ask, close);
  if (price != null) return price;
  return kNum(c.price?.previous_dollars);
}

function filterSortCandles(
  raw: KalshiCandle[] | undefined,
  windowStart: number,
  endTs: number,
): KalshiCandle[] {
  const cs = (raw ?? []).filter(
    (c) =>
      typeof c.end_period_ts === "number" &&
      c.end_period_ts > windowStart &&
      c.end_period_ts <= endTs,
  );
  cs.sort((a, b) => (a.end_period_ts ?? 0) - (b.end_period_ts ?? 0));
  return cs;
}

// Candlesticks already fetched (batch prefetch or single call),
// keyed by ticker + window start, with the range they cover. A
// finished window's candles never change; a live window's entry
// only answers requests inside the range already fetched. This is
// what lets one batch request serve the recorder's per-market
// reconstruction without changing what it reconstructs.
interface CandleCacheRow {
  candles: KalshiCandle[];
  start: number;
  end: number;
  fetchedAt: number;
}
const candleCache = new Map<string, CandleCacheRow>();
const CANDLE_CACHE_MAX = 256;

function cacheCandles(
  ticker: string,
  windowStart: number,
  endTs: number,
  candles: KalshiCandle[],
): void {
  if (candles.length === 0) return;
  if (candleCache.size >= CANDLE_CACHE_MAX) {
    // Drop the oldest finished windows first.
    const nowSec = Math.floor(Date.now() / 1000);
    for (const [k, row] of candleCache) {
      if (row.end <= nowSec) candleCache.delete(k);
      if (candleCache.size < CANDLE_CACHE_MAX) break;
    }
    if (candleCache.size >= CANDLE_CACHE_MAX) {
      const first = candleCache.keys().next().value;
      if (first) candleCache.delete(first);
    }
  }
  // Keyed by ticker alone: a ticker is one contract in one
  // window, and the stored range says what it can answer — a
  // batch prefetch spanning two windows serves both.
  const existing = candleCache.get(ticker);
  if (
    existing &&
    existing.start <= windowStart &&
    existing.end >= endTs
  ) {
    return;
  }
  candleCache.set(ticker, {
    candles,
    start: windowStart,
    end: endTs,
    fetchedAt: Date.now(),
  });
}

function cachedCandles(
  ticker: string,
  windowStart: number,
  endTs: number,
): KalshiCandle[] | null {
  const row = candleCache.get(ticker);
  if (!row || row.start > windowStart || row.end < endTs) return null;
  const cs = filterSortCandles(row.candles, windowStart, endTs);
  return cs.length > 0 ? cs : null;
}

/**
 * Candlesticks for [windowStart, endTs) of one contract, oldest
 * first. Null when the history is unavailable or empty — callers
 * then treat Kalshi as giving no direction rather than guessing.
 * Served from the batch-prefetch cache when it covers the range.
 */
export async function fetchWindowCandles(
  series: string,
  ticker: string,
  windowStart: number,
  endTs: number,
  timeoutMs = 8000,
): Promise<KalshiCandle[] | null> {
  const hit = cachedCandles(ticker, windowStart, endTs);
  if (hit) return hit;
  const url =
    `${KALSHI_BASE}/series/${encodeURIComponent(series)}` +
    `/markets/${encodeURIComponent(ticker)}/candlesticks` +
    `?start_ts=${windowStart}&end_ts=${endTs}&period_interval=1`;
  try {
    const res = await kalshiFetch(url, timeoutMs);
    if (!res.ok) return null;
    const json = (await res.json()) as { candlesticks?: KalshiCandle[] };
    const cs = filterSortCandles(json.candlesticks, windowStart, endTs);
    if (cs.length > 0) cacheCandles(ticker, windowStart, endTs, cs);
    return cs.length > 0 ? cs : null;
  } catch {
    return null;
  }
}

/**
 * Parse a batch-candlesticks response into per-ticker candles,
 * filtered/sorted exactly like the single-market endpoint. Pure —
 * unit-tested with fixtures. A ticker Kalshi left out (unknown
 * market) is simply absent from the map; callers fall back.
 */
export function parseBatchCandlesticks(
  json: unknown,
  windowStart: number,
  endTs: number,
): Map<string, KalshiCandle[]> {
  const out = new Map<string, KalshiCandle[]>();
  const markets = (json as { markets?: unknown })?.markets;
  if (!Array.isArray(markets)) return out;
  for (const m of markets) {
    const row = m as {
      market_ticker?: unknown;
      candlesticks?: KalshiCandle[];
    };
    if (typeof row.market_ticker !== "string") continue;
    const cs = filterSortCandles(row.candlesticks, windowStart, endTs);
    if (cs.length > 0) out.set(row.market_ticker, cs);
  }
  return out;
}

/**
 * One batch-candlesticks request for many tickers over the same
 * [windowStart, endTs) range (≤100 tickers, ≤10,000 periods —
 * our widest use is ~34 tickers × 30 minutes). Null on any
 * failure; callers fall back to per-market calls.
 */
export async function fetchBatchWindowCandles(
  tickers: string[],
  windowStart: number,
  endTs: number,
  timeoutMs = 8000,
): Promise<Map<string, KalshiCandle[]> | null> {
  const unique = [...new Set(tickers)].filter(Boolean).slice(0, 100);
  if (unique.length === 0 || endTs <= windowStart) return null;
  const url =
    `${KALSHI_BASE}/markets/candlesticks` +
    `?market_tickers=${unique.map(encodeURIComponent).join(",")}` +
    `&start_ts=${windowStart}&end_ts=${endTs}&period_interval=1`;
  try {
    const res = await kalshiFetch(url, timeoutMs);
    if (!res.ok) {
      console.warn(
        `kalshi batch candlesticks HTTP ${res.status} (${unique.length} tickers) — falling back to per-market calls`,
      );
      return null;
    }
    const parsed = parseBatchCandlesticks(
      await res.json(),
      windowStart,
      endTs,
    );
    for (const [ticker, cs] of parsed) {
      cacheCandles(ticker, windowStart, endTs, cs);
    }
    return parsed;
  } catch (err) {
    console.warn(
      `kalshi batch candlesticks failed (${unique.length} tickers) — falling back to per-market calls`,
      err instanceof Error ? err.message : err,
    );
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
  // Book facts at the end of the range, for thin-market checks:
  // spread from the last minute's bid/ask close, volume summed over
  // the range. Null when the candlesticks don't carry them.
  const bid = kNum(last.yes_bid?.close_dollars);
  const ask = kNum(last.yes_ask?.close_dollars);
  const { source } = yesPriceFromBook(
    bid,
    ask,
    kNum(last.price?.close_dollars),
  );
  let volume: number | null = null;
  for (const c of cs) {
    const v = kNum(c.volume_fp);
    if (v != null) volume = (volume ?? 0) + v;
  }
  return {
    yesPrice,
    yesStart,
    yesChange,
    yesTrend,
    yesBid: bid != null ? bid * 100 : null,
    yesAsk: ask != null ? ask * 100 : null,
    yesSpread:
      bid != null && bid > 0 && ask != null && ask > 0
        ? (ask - bid) * 100
        : null,
    yesVolume: volume,
    yesPriceSource: source,
  };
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

// --- Batch market list -------------------------------------------------

export type KalshiMarketRow = Record<string, unknown>;

function rowCloseSec(r: KalshiMarketRow): number | null {
  if (typeof r.close_time !== "string") return null;
  const ms = Date.parse(r.close_time);
  return Number.isFinite(ms) ? Math.floor(ms / 1000) : null;
}

/**
 * Group market rows by series prefix. A 15-minute ticker is
 * SERIES-YYMMMDDHHMM-MM (leader outcomes end in the coin code),
 * so the series is everything before the date segment. Pure —
 * unit-tested. Rows whose ticker doesn't parse are skipped.
 */
export function groupMarketsBySeries(
  rows: KalshiMarketRow[],
): Map<string, KalshiMarketRow[]> {
  const out = new Map<string, KalshiMarketRow[]>();
  for (const r of rows) {
    if (typeof r.ticker !== "string") continue;
    const m = /^(.+)-\d{2}[A-Z]{3}\d{6}-/.exec(r.ticker);
    const series = m?.[1];
    if (!series) continue;
    const list = out.get(series) ?? [];
    list.push(r);
    out.set(series, list);
  }
  return out;
}

/**
 * ONE market-list request covering every series whose contract
 * closes in [minCloseTs, maxCloseTs]: status=open for the live
 * poll, or no status for the recorder's previous-window lookup
 * (those contracts have closed). mve_filter=exclude keeps the
 * multivariate combo flood (thousands of rows) out. Verified
 * live 2026-12-15: 72 rows, all 17 watchlist series + the 5
 * Crypto Leader outcomes, no cursor. Null on failure — callers
 * fall back to per-series calls. A non-empty cursor means the
 * list was truncated; treated as failure rather than silently
 * missing series.
 */
export async function fetchMarketsClosingBetween(
  minCloseTs: number,
  maxCloseTs: number,
  opts: { openOnly: boolean; timeoutMs?: number },
): Promise<KalshiMarketRow[] | null> {
  const url =
    `${KALSHI_BASE}/markets?mve_filter=exclude` +
    (opts.openOnly ? `&status=open` : ``) +
    `&min_close_ts=${minCloseTs}&max_close_ts=${maxCloseTs}&limit=1000`;
  try {
    const res = await kalshiFetch(url, opts.timeoutMs ?? 8000);
    if (!res.ok) {
      console.warn(
        `kalshi batch market list HTTP ${res.status} — falling back to per-series calls`,
      );
      return null;
    }
    const json = (await res.json()) as {
      markets?: KalshiMarketRow[];
      cursor?: string;
    };
    if (json.cursor) {
      console.warn(
        "kalshi batch market list truncated (cursor present) — falling back to per-series calls",
      );
      return null;
    }
    return (json.markets ?? []).filter(
      (r) => typeof r.ticker === "string",
    );
  } catch (err) {
    console.warn(
      "kalshi batch market list failed — falling back to per-series calls",
      err instanceof Error ? err.message : err,
    );
    return null;
  }
}

// Ticker-by-series-and-close learned from batch market lists, so
// the recorder's past-window lookup (kalshi-history.ts) usually
// needs no request of its own. Only positive finds are cached;
// a miss still does the original per-series lookup.
const tickerBySeriesClose = new Map<string, string>();

export function rememberTickers(rows: KalshiMarketRow[]): void {
  for (const [series, list] of groupMarketsBySeries(rows)) {
    for (const r of list) {
      const close = rowCloseSec(r);
      if (close != null && typeof r.ticker === "string") {
        tickerBySeriesClose.set(`${series}:${close}`, r.ticker);
      }
    }
  }
  if (tickerBySeriesClose.size > 512) {
    const nowSec = Math.floor(Date.now() / 1000);
    for (const key of tickerBySeriesClose.keys()) {
      const close = Number(key.split(":").pop());
      if (Number.isFinite(close) && close < nowSec - 3600) {
        tickerBySeriesClose.delete(key);
      }
    }
  }
}

export function knownTickerForClose(
  series: string,
  closeTs: number,
): string | null {
  return tickerBySeriesClose.get(`${series}:${closeTs}`) ?? null;
}

// --- Batch order books ---------------------------------------------------

export interface RawOrderbook {
  yes_dollars?: Array<[string, string]>;
  no_dollars?: Array<[string, string]>;
}

/** Parse a batch-orderbooks response. Pure — unit-tested. */
export function parseBatchOrderbooks(
  json: unknown,
): Map<string, RawOrderbook> {
  const out = new Map<string, RawOrderbook>();
  const books = (json as { orderbooks?: unknown })?.orderbooks;
  if (!Array.isArray(books)) return out;
  for (const b of books) {
    const row = b as { ticker?: unknown; orderbook_fp?: RawOrderbook };
    if (typeof row.ticker === "string" && row.orderbook_fp) {
      out.set(row.ticker, row.orderbook_fp);
    }
  }
  return out;
}

/**
 * One batch-orderbooks request (≤100 tickers). Null on failure;
 * callers fall back to the single-market orderbook endpoint.
 */
export async function fetchBatchOrderbooks(
  tickers: string[],
  timeoutMs = 6000,
): Promise<Map<string, RawOrderbook> | null> {
  const unique = [...new Set(tickers)].filter(Boolean).slice(0, 100);
  if (unique.length === 0) return null;
  // explode=true array param: repeated tickers= keys.
  const qs = unique
    .map((t) => `tickers=${encodeURIComponent(t)}`)
    .join("&");
  try {
    const res = await kalshiFetch(`${KALSHI_BASE}/markets/orderbooks?${qs}`, timeoutMs);
    if (!res.ok) {
      console.warn(
        `kalshi batch orderbooks HTTP ${res.status} — falling back to single orderbook`,
      );
      return null;
    }
    return parseBatchOrderbooks(await res.json());
  } catch (err) {
    console.warn(
      "kalshi batch orderbooks failed — falling back to single orderbook",
      err instanceof Error ? err.message : err,
    );
    return null;
  }
}

// --- Per-series fees -----------------------------------------------------

export interface SeriesFee {
  feeType: string | null;
  feeMultiplier: number;
}

// Fee structures change rarely (Kalshi publishes fee_changes with
// scheduled dates); 6h cache per series per warm instance.
const FEE_TTL_MS = 6 * 3600_000;
const feeCache = new Map<string, { fee: SeriesFee; fetchedAt: number }>();

/**
 * The series' fee_type/fee_multiplier from GET /series/{ticker}.
 * Null when unavailable — callers then use the documented
 * default multiplier 1, exactly as before this change.
 */
export async function fetchSeriesFee(
  series: string,
  timeoutMs = 4000,
): Promise<SeriesFee | null> {
  const hit = feeCache.get(series);
  if (hit && Date.now() - hit.fetchedAt < FEE_TTL_MS) return hit.fee;
  try {
    const res = await kalshiFetch(
      `${KALSHI_BASE}/series/${encodeURIComponent(series)}`,
      timeoutMs,
    );
    if (!res.ok) return hit?.fee ?? null;
    const json = (await res.json()) as {
      series?: { fee_type?: unknown; fee_multiplier?: unknown };
    };
    const mult = kNum(json.series?.fee_multiplier);
    if (mult == null || mult < 0) return hit?.fee ?? null;
    const fee: SeriesFee = {
      feeType:
        typeof json.series?.fee_type === "string"
          ? json.series.fee_type
          : null,
      feeMultiplier: mult,
    };
    feeCache.set(series, { fee, fetchedAt: Date.now() });
    return fee;
  } catch {
    return hit?.fee ?? null;
  }
}
