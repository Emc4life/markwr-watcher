// Wire-payload trimming (audit finding 2, 2026-12-15).
// Lives in src/ (shared client/server like learning-core) because
// every file under api/ counts toward Vercel Hobby's 12-function
// cap, which the project already sits exactly at.
//
// Internal server state keeps full precision and 120 candles (the
// recorder's reconstruction needs the history). Only the JSON sent
// to browsers is trimmed:
//   - /api/markets: last 56 candles per market (analysis needs
//     end >= 30 for EMA26/MACD/RSI warmup; 56 keeps the EMA seed
//     weight ~1% while the 96-candle detail chart now sources its
//     candles from /api/detail), OHLC rounded to 6 significant
//     figures (relative error <= 5e-7 — far below display and
//     trend-math sensitivity at any price magnitude, from XRP
//     cents to BTC tens of thousands), volume to whole contracts.
//   - Kalshi cents rounded to 2 decimals; floor strike kept exact
//     (distance-to-strike math reads it).
// Measured live before: 234,747 B. Target after: <= 80 KB.

export const MARKETS_WIRE_CANDLES = 56;
export const DETAIL_WIRE_CANDLES = 96;

/** Round to 6 significant figures; null-safe. */
export function roundSig6(x: number | null | undefined): number | null {
  if (x == null || !Number.isFinite(x)) return null;
  if (x === 0) return 0;
  const digits = 6 - 1 - Math.floor(Math.log10(Math.abs(x)));
  const f = 10 ** digits;
  return Math.round(x * f) / f;
}

export const round2 = (x: number | null | undefined): number | null =>
  x == null || !Number.isFinite(x) ? null : Math.round(x * 100) / 100;

export const round4 = (x: number | null | undefined): number | null =>
  x == null || !Number.isFinite(x) ? null : Math.round(x * 10000) / 10000;

export const roundInt = (x: number | null | undefined): number | null =>
  x == null || !Number.isFinite(x) ? null : Math.round(x);

export interface WireCandle {
  t: number;
  o: number;
  h: number;
  l: number;
  c: number;
  v: number | null;
}

export function trimCandles(
  candles: WireCandle[],
  count: number,
): WireCandle[] {
  return candles.slice(-count).map((c) => ({
    t: c.t,
    o: roundSig6(c.o) ?? c.o,
    h: roundSig6(c.h) ?? c.h,
    l: roundSig6(c.l) ?? c.l,
    c: roundSig6(c.c) ?? c.c,
    v: roundInt(c.v),
  }));
}
