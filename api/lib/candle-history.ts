// Yahoo 1-minute bars for one 15-minute window, used by the shared
// recorder to rebuild the forming candle as it stood at the lock
// check (7 minutes into the window), no matter when the recorder
// actually runs.
//
// The lock check happens 7 minutes into the window, but the
// recorder's trigger jitters by several minutes, so a run can land
// before the check exists or after the window closed. The snapshot
// must still be the decision as of the 7-minute mark — never a
// later reading dressed up as the lock — so the forming candle is
// reconstructed from history: open = the window open, high/low/
// close from the 1-minute bars up to the mark. The same rebuild at
// later minute marks finds when a locked call flipped. When that
// history is unavailable or too thin, the caller skips rather than
// guess.

import type { Candle } from "../../src/analysis.js";

export interface MinuteBar {
  t: number; // bar start, epoch seconds
  o: number;
  h: number;
  l: number;
  c: number;
  v: number | null;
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
    error?: unknown;
  };
}

function num(x: unknown): number | null {
  return typeof x === "number" && Number.isFinite(x) ? x : null;
}

/**
 * 1-minute bars in [start, end) for one symbol. Returns null when
 * the fetch fails; an empty array when Yahoo answered but the
 * market did not trade in that range (closed market). Either way
 * the caller cannot honestly reconstruct and skips the window.
 */
export async function fetchMinuteBars(
  symbol: string,
  start: number,
  end: number,
): Promise<MinuteBar[] | null> {
  const url =
    `https://query1.finance.yahoo.com/v8/finance/chart/` +
    `${encodeURIComponent(symbol)}?interval=1m&period1=${start}` +
    `&period2=${end}&includePrePost=false`;
  try {
    const res = await fetch(url, {
      headers: {
        "User-Agent":
          "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36",
        Accept: "application/json",
      },
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) return null;
    const json = (await res.json()) as YahooChart;
    const result = json.chart?.result?.[0];
    if (!result) return null;
    const quote = result.indicators?.quote?.[0] ?? {};
    const stamps = result.timestamp ?? [];
    const bars: MinuteBar[] = [];
    for (let i = 0; i < stamps.length; i++) {
      const t = stamps[i];
      const o = quote.open?.[i];
      const h = quote.high?.[i];
      const l = quote.low?.[i];
      const c = quote.close?.[i];
      if (
        t == null ||
        t < start ||
        t >= end ||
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
    return bars;
  } catch {
    return null;
  }
}

/**
 * The forming 15-minute candle as of `markElapsedSec` into the
 * window (420 for the lock check, later marks for flip timing),
 * rebuilt from 1-minute bars in [windowStart, windowStart+mark).
 * `openPrice` is the window open from the 15-minute candle when
 * known; otherwise the first minute bar's open stands in. Returns
 * null when the bars are too thin to be an honest picture at the
 * mark: fewer than 60% of the minute bars, no bar in the first 2
 * minutes, or nothing traded in the last 3 minutes before the mark
 * (the close would be stale).
 */
export function reconstructFormingCandle(
  bars: MinuteBar[],
  windowStart: number,
  openPrice: number | null,
  markElapsedSec = 420,
): Candle | null {
  const inRange = bars.filter(
    (b) => b.t >= windowStart && b.t < windowStart + markElapsedSec,
  );
  const expected = Math.round(markElapsedSec / 60);
  if (inRange.length < Math.ceil(expected * 0.6)) return null;
  const first = inRange[0];
  const last = inRange[inRange.length - 1];
  if (!first || !last) return null;
  if (first.t > windowStart + 60) return null;
  if (last.t < windowStart + markElapsedSec - 180) return null;
  bars = inRange;
  const o = openPrice ?? first.o;
  const c = last.c;
  let h = Math.max(o, c);
  let l = Math.min(o, c);
  let vSum = 0;
  let vSeen = false;
  for (const b of bars) {
    h = Math.max(h, b.h);
    l = Math.min(l, b.l);
    if (b.v != null && b.v > 0) {
      vSum += b.v;
      vSeen = true;
    }
  }
  return { t: windowStart, o, h, l, c, v: vSeen ? vSum : null };
}
