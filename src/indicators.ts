// Chart indicators for the detail view, standard formulas, computed
// over whichever timeframe's candles are displayed (1m / 5m / 15m).
// Every series is aligned to the candle array; null = not enough
// history yet at that candle (the chart just starts the line later).

import type { Candle } from "./analysis";

export type Series = (number | null)[];

export function emaSeries(values: number[], period: number): number[] {
  const k = 2 / (period + 1);
  const out: number[] = [];
  let prev = values[0] ?? 0;
  for (let i = 0; i < values.length; i++) {
    const v = values[i] ?? prev;
    prev = i === 0 ? v : v * k + prev * (1 - k);
    out.push(prev);
  }
  return out;
}

function smaSeries(values: number[], period: number): Series {
  const out: Series = new Array(values.length).fill(null);
  let sum = 0;
  for (let i = 0; i < values.length; i++) {
    sum += values[i] ?? 0;
    if (i >= period) sum -= values[i - period] ?? 0;
    if (i >= period - 1) out[i] = sum / period;
  }
  return out;
}

function stdevAt(values: number[], end: number, period: number): number {
  const start = end - period + 1;
  let mean = 0;
  for (let i = start; i <= end; i++) mean += values[i] ?? 0;
  mean /= period;
  let sq = 0;
  for (let i = start; i <= end; i++) {
    const d = (values[i] ?? 0) - mean;
    sq += d * d;
  }
  return Math.sqrt(sq / period);
}

export interface Bollinger {
  upper: Series;
  mid: Series;
  lower: Series;
}

/** Bollinger Bands (20, 2): 20-candle average ± 2 standard deviations. */
export function bollinger(closes: number[], period = 20, mult = 2): Bollinger {
  const mid = smaSeries(closes, period);
  const upper: Series = new Array(closes.length).fill(null);
  const lower: Series = new Array(closes.length).fill(null);
  for (let i = period - 1; i < closes.length; i++) {
    const m = mid[i];
    if (m == null) continue;
    const sd = stdevAt(closes, i, period);
    upper[i] = m + mult * sd;
    lower[i] = m - mult * sd;
  }
  return { upper, mid, lower };
}

/** Wilder ATR series. */
export function atrSeries(candles: Candle[], period = 14): Series {
  const out: Series = new Array(candles.length).fill(null);
  let atr: number | null = null;
  for (let i = 1; i < candles.length; i++) {
    const cur = candles[i];
    const prev = candles[i - 1];
    if (!cur || !prev) continue;
    const tr = Math.max(
      cur.h - cur.l,
      Math.abs(cur.h - prev.c),
      Math.abs(cur.l - prev.c),
    );
    if (atr == null) {
      if (i >= period) {
        // Seed with the simple average of the first `period` ranges.
        let sum = 0;
        for (let j = i - period + 1; j <= i; j++) {
          const c = candles[j];
          const p = candles[j - 1];
          if (!c || !p) continue;
          sum += Math.max(c.h - c.l, Math.abs(c.h - p.c), Math.abs(c.l - p.c));
        }
        atr = sum / period;
        out[i] = atr;
      }
    } else {
      atr = (atr * (period - 1) + tr) / period;
      out[i] = atr;
    }
  }
  return out;
}

export interface SuperTrend {
  line: Series;
  up: (boolean | null)[]; // true = line is support below price (uptrend)
}

/** SuperTrend (ATR 10, multiplier 3) — the common default. */
export function superTrend(
  candles: Candle[],
  period = 10,
  mult = 3,
): SuperTrend {
  const atr = atrSeries(candles, period);
  const line: Series = new Array(candles.length).fill(null);
  const up: (boolean | null)[] = new Array(candles.length).fill(null);
  let finalUpper: number | null = null;
  let finalLower: number | null = null;
  let trendUp = true;
  for (let i = 0; i < candles.length; i++) {
    const c = candles[i];
    const a = atr[i];
    if (!c || a == null) continue;
    const mid = (c.h + c.l) / 2;
    const basicUpper = mid + mult * a;
    const basicLower = mid - mult * a;
    const prev = candles[i - 1];
    if (finalUpper == null || finalLower == null || !prev) {
      finalUpper = basicUpper;
      finalLower = basicLower;
      trendUp = c.c >= mid;
    } else {
      finalUpper =
        basicUpper < finalUpper || prev.c > finalUpper
          ? basicUpper
          : finalUpper;
      finalLower =
        basicLower > finalLower || prev.c < finalLower
          ? basicLower
          : finalLower;
      if (trendUp && c.c < finalLower) trendUp = false;
      else if (!trendUp && c.c > finalUpper) trendUp = true;
    }
    line[i] = trendUp ? finalLower : finalUpper;
    up[i] = trendUp;
  }
  return { line, up };
}

/** RSI (14), Wilder smoothing. */
export function rsiSeries(closes: number[], period = 14): Series {
  const out: Series = new Array(closes.length).fill(null);
  if (closes.length <= period) return out;
  let gains = 0;
  let losses = 0;
  for (let i = 1; i <= period; i++) {
    const d = (closes[i] ?? 0) - (closes[i - 1] ?? 0);
    if (d >= 0) gains += d;
    else losses -= d;
  }
  let avgGain = gains / period;
  let avgLoss = losses / period;
  const value = () =>
    avgLoss === 0 ? 100 : 100 - 100 / (1 + avgGain / avgLoss);
  out[period] = value();
  for (let i = period + 1; i < closes.length; i++) {
    const d = (closes[i] ?? 0) - (closes[i - 1] ?? 0);
    avgGain = (avgGain * (period - 1) + Math.max(d, 0)) / period;
    avgLoss = (avgLoss * (period - 1) + Math.max(-d, 0)) / period;
    out[i] = value();
  }
  return out;
}

export interface Macd {
  macd: Series;
  signal: Series;
  hist: Series;
}

/** MACD (12, 26, 9). */
export function macdSeries(closes: number[]): Macd {
  const ema12 = emaSeries(closes, 12);
  const ema26 = emaSeries(closes, 26);
  const macdLine = closes.map((_, i) => (ema12[i] ?? 0) - (ema26[i] ?? 0));
  const signalLine = emaSeries(macdLine, 9);
  const toSeries = (arr: number[], from: number): Series =>
    arr.map((v, i) => (i >= from ? v : null));
  return {
    macd: toSeries(macdLine, 25),
    signal: toSeries(signalLine, 33),
    hist: macdLine.map((v, i) =>
      i >= 33 ? v - (signalLine[i] ?? 0) : null,
    ),
  };
}

export interface Stochastic {
  k: Series;
  d: Series;
}

/** Stochastic (14, 3, 3): %K smoothed by 3, %D = 3-average of %K. */
export function stochastic(candles: Candle[], period = 14): Stochastic {
  const raw: Series = new Array(candles.length).fill(null);
  for (let i = period - 1; i < candles.length; i++) {
    let hh = -Infinity;
    let ll = Infinity;
    for (let j = i - period + 1; j <= i; j++) {
      const c = candles[j];
      if (!c) continue;
      hh = Math.max(hh, c.h);
      ll = Math.min(ll, c.l);
    }
    const c = candles[i];
    if (!c) continue;
    raw[i] = hh === ll ? 50 : ((c.c - ll) / (hh - ll)) * 100;
  }
  const smooth = (s: Series, p: number): Series => {
    const out: Series = new Array(s.length).fill(null);
    for (let i = 0; i < s.length; i++) {
      let sum = 0;
      let n = 0;
      for (let j = Math.max(0, i - p + 1); j <= i; j++) {
        const v = s[j];
        if (v != null) {
          sum += v;
          n++;
        }
      }
      if (n === p) out[i] = sum / p;
    }
    return out;
  };
  const k = smooth(raw, 3);
  const d = smooth(k, 3);
  return { k, d };
}

export interface Squeeze {
  momentum: Series; // histogram value
  squeezeOn: (boolean | null)[]; // Bollinger inside Keltner = coiled
}

/**
 * Squeeze Momentum (LazyBear): squeeze is on when the Bollinger
 * Bands (20, 2) sit inside the Keltner Channels (20, 1.5×ATR) —
 * the market is coiled. Momentum is the linear-regression slope
 * basis of (close − midpoint of Donchian mid and SMA), length 20.
 */
export function squeezeMomentum(candles: Candle[], length = 20): Squeeze {
  const closes = candles.map((c) => c.c);
  const bb = bollinger(closes, length, 2);
  const sma = smaSeries(closes, length);
  const atr = atrSeries(candles, length);
  const squeezeOn: (boolean | null)[] = new Array(candles.length).fill(null);
  const delta: (number | null)[] = new Array(candles.length).fill(null);
  for (let i = 0; i < candles.length; i++) {
    const bu = bb.upper[i];
    const bl = bb.lower[i];
    const m = sma[i];
    const a = atr[i];
    if (bu != null && bl != null && m != null && a != null) {
      squeezeOn[i] = bl > m - 1.5 * a && bu < m + 1.5 * a;
    }
    if (i >= length - 1 && m != null) {
      let hh = -Infinity;
      let ll = Infinity;
      for (let j = i - length + 1; j <= i; j++) {
        const c = candles[j];
        if (!c) continue;
        hh = Math.max(hh, c.h);
        ll = Math.min(ll, c.l);
      }
      const c = candles[i];
      if (c) delta[i] = c.c - ((hh + ll) / 2 + m) / 2;
    }
  }
  // Linear regression value at the right edge, length window.
  const momentum: Series = new Array(candles.length).fill(null);
  const xMean = (length - 1) / 2;
  let xVar = 0;
  for (let x = 0; x < length; x++) xVar += (x - xMean) * (x - xMean);
  for (let i = length - 1; i < candles.length; i++) {
    let yMean = 0;
    let ok = true;
    for (let x = 0; x < length; x++) {
      const v = delta[i - length + 1 + x];
      if (v == null) {
        ok = false;
        break;
      }
      yMean += v;
    }
    if (!ok) continue;
    yMean /= length;
    let cov = 0;
    for (let x = 0; x < length; x++) {
      const v = delta[i - length + 1 + x] ?? 0;
      cov += (x - xMean) * (v - yMean);
    }
    const slope = cov / xVar;
    momentum[i] = yMean + slope * xMean;
  }
  return { momentum, squeezeOn };
}

export interface WaveTrend {
  wt1: Series;
  wt2: Series;
}

/** WaveTrend (LazyBear, channel 10, average 21, signal 4). */
export function waveTrend(candles: Candle[]): WaveTrend {
  const ap = candles.map((c) => (c.h + c.l + c.c) / 3);
  const esa = emaSeries(ap, 10);
  const dev = emaSeries(
    ap.map((v, i) => Math.abs(v - (esa[i] ?? v))),
    10,
  );
  const ci = ap.map((v, i) => {
    const d = dev[i] ?? 0;
    return d === 0 ? 0 : (v - (esa[i] ?? v)) / (0.015 * d);
  });
  const wt1raw = emaSeries(ci, 21);
  const wt2raw = smaSeries(wt1raw, 4);
  const from = 30;
  return {
    wt1: wt1raw.map((v, i) => (i >= from ? v : null)),
    wt2: wt2raw.map((v, i) => (i >= from + 3 ? v : null)),
  };
}

/** Aggregate 1-minute bars into `minutes`-minute candles (grid-aligned). */
export function aggregateBars(
  bars: Candle[],
  minutes: number,
): Candle[] {
  const span = minutes * 60;
  const out: Candle[] = [];
  for (const b of bars) {
    const t = Math.floor(b.t / span) * span;
    const last = out[out.length - 1];
    if (last && last.t === t) {
      last.h = Math.max(last.h, b.h);
      last.l = Math.min(last.l, b.l);
      last.c = b.c;
      last.v =
        last.v == null && b.v == null
          ? null
          : (last.v ?? 0) + (b.v ?? 0);
    } else {
      out.push({ t, o: b.o, h: b.h, l: b.l, c: b.c, v: b.v });
    }
  }
  return out;
}
