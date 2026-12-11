// SVG candlestick chart for 15-minute candles. Draws wicks, bodies, an
// optional volume strip, optional EMA 9 / EMA 26 overlays, a dashed
// last-price line, and sparse price/time axis labels. Pure SVG so it stays
// crisp at any width and re-renders with the live candle.
//
// With `interactive` on (the detail view), the chart gains a zoomable,
// pannable viewport: pinch to zoom on touch, mouse wheel to zoom on
// desktop, drag to pan, on-screen +/−/reset buttons, and double-click /
// double-tap to reset. The viewport is a window {start, count} over the
// candle array; the price scale follows the candles inside the window,
// so zooming in also magnifies the price moves. When the window's right
// edge sits on the newest candle, new candles slide it forward so the
// live candle stays in view; panned back, the window stays put.

import {
  memo,
  useEffect,
  useMemo,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { Maximize2, Minus, Plus } from "lucide-react";
import type { Candle } from "./analysis";
import { fmtClock, fmtPrice } from "./format";

const UP = "#22c55e";
const DOWN = "#ef4444";
const MIN_COUNT = 6;

function ema(values: number[], period: number): number[] {
  const k = 2 / (period + 1);
  const out: number[] = [];
  let prev = values[0] ?? 0;
  values.forEach((v, i) => {
    prev = i === 0 ? v : v * k + prev * (1 - k);
    out.push(prev);
  });
  return out;
}

interface View {
  start: number; // first visible candle index (fractional while panning)
  count: number; // how many candles are visible
}

interface Props {
  symbol: string;
  candles: Candle[];
  height?: number;
  showVolume?: boolean;
  showEma?: boolean;
  showTimeAxis?: boolean;
  interactive?: boolean;
}

export const CandleChart = memo(function CandleChart({
  symbol,
  candles,
  height = 180,
  showVolume = false,
  showEma = false,
  showTimeAxis = false,
  interactive = false,
}: Props) {
  const W = 640;
  const H = height;
  const padR = 78;
  const padT = 8;
  const padB = showTimeAxis ? 20 : 8;
  const volH = showVolume ? Math.round(H * 0.14) : 0;
  const plotW = W - padR;
  const plotH = H - padT - padB - volH;

  const n = candles.length;

  // null = follow the live edge showing every candle (the plain chart).
  const [view, setView] = useState<View | null>(null);
  const prevLenRef = useRef(n);
  // When fresh candles arrive: a window pinned to the live edge slides
  // forward with the data; a window panned into history stays where it
  // was put, just clamped back into range.
  useEffect(() => {
    const prevLen = prevLenRef.current;
    prevLenRef.current = n;
    if (!interactive || n === 0) return;
    setView((v) => {
      if (!v) return v;
      const count = Math.min(v.count, n);
      let start = v.start;
      if (v.start + v.count >= prevLen - 0.001 && n > prevLen) {
        start += n - prevLen;
      }
      start = Math.max(0, Math.min(start, n - count));
      return start === v.start && count === v.count ? v : { start, count };
    });
  }, [n, interactive]);

  const eff: View = view ?? { start: 0, count: Math.max(1, n) };
  const step = plotW / Math.max(1, eff.count);
  const bodyW = Math.max(1.5, step * 0.62);
  const xAt = (i: number) => (i - eff.start + 0.5) * step;
  const firstIdx = Math.max(0, Math.floor(eff.start));
  const lastIdx = Math.min(n - 1, Math.ceil(eff.start + eff.count) - 1);

  const model = useMemo(() => {
    if (candles.length === 0) return null;
    const closes = candles.map((c) => c.c);
    const emaFast = ema(closes, 9);
    const emaSlow = ema(closes, 26);
    let min = Infinity;
    let max = -Infinity;
    for (let i = firstIdx; i <= lastIdx; i++) {
      const c = candles[i];
      if (!c) continue;
      min = Math.min(min, c.l);
      max = Math.max(max, c.h);
      if (showEma) {
        min = Math.min(min, emaFast[i] ?? c.l, emaSlow[i] ?? c.l);
        max = Math.max(max, emaFast[i] ?? c.h, emaSlow[i] ?? c.h);
      }
    }
    if (!Number.isFinite(min) || !Number.isFinite(max)) return null;
    if (!(max > min)) {
      max = min + 1;
    }
    const pad = (max - min) * 0.07;
    min -= pad;
    max += pad;
    let maxVol = 1;
    for (let i = firstIdx; i <= lastIdx; i++) {
      maxVol = Math.max(maxVol, candles[i]?.v ?? 0);
    }
    return { emaFast, emaSlow, min, max, maxVol };
  }, [candles, showEma, firstIdx, lastIdx]);

  // ---- zoom / pan gestures (interactive mode only) ----
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const pointersRef = useRef(new Map<number, { x: number; y: number }>());
  const gestureRef = useRef<{
    view: View;
    midX: number;
    dist: number;
  } | null>(null);
  const movedRef = useRef(false);
  const lastTapRef = useRef(0);

  const clampView = (v: View): View => {
    const count = Math.max(Math.min(MIN_COUNT, n), Math.min(n, v.count));
    const start = Math.max(0, Math.min(v.start, n - count));
    return { start, count };
  };

  /** Zoom by `factor` (>1 zooms in), keeping the candle at fraction
   *  `frac` of the plot width under the same spot. */
  const zoomAt = (factor: number, frac: number) => {
    setView((prev) => {
      const cur = prev ?? { start: 0, count: n };
      const anchor = cur.start + frac * cur.count;
      const count = cur.count / factor;
      return clampView({ start: anchor - frac * count, count });
    });
  };

  // Native wheel listener: React's onWheel cannot stop the page from
  // also scrolling (it is registered passive), so attach non-passive.
  const zoomAtRef = useRef(zoomAt);
  zoomAtRef.current = zoomAt;
  const hasData = candles.length > 0;
  useEffect(() => {
    const el = wrapRef.current;
    if (!interactive || !el) return;
    const onWheelNative = (e: WheelEvent) => {
      e.preventDefault();
      const rect = el.getBoundingClientRect();
      if (rect.width === 0) return;
      const frac = Math.max(
        0,
        Math.min(1, ((e.clientX - rect.left) / rect.width) * (W / plotW)),
      );
      zoomAtRef.current(e.deltaY < 0 ? 1.18 : 1 / 1.18, frac);
    };
    el.addEventListener("wheel", onWheelNative, { passive: false });
    return () => el.removeEventListener("wheel", onWheelNative);
  }, [interactive, plotW, W, hasData]);

  if (!model || candles.length === 0) {
    return (
      <div
        className="flex items-center justify-center text-sm text-[var(--dim)]"
        style={{ height }}
      >
        No chart data
      </div>
    );
  }

  const { emaFast, emaSlow, min, max, maxVol } = model;
  const y = (v: number) => padT + (1 - (v - min) / (max - min)) * plotH;
  const last = candles[n - 1];
  const lastVisible = lastIdx >= n - 1;
  const lastUp = last ? last.c >= last.o : true;
  const ticks = [0.15, 0.42, 0.68, 0.93].map((f) => min + (max - min) * f);
  const visibleCount = Math.max(1, lastIdx - firstIdx + 1);
  const timeEvery = Math.max(1, Math.floor(visibleCount / 4));
  // The right edge always labels the last visible candle, so the axis
  // never looks hours behind the live round. When that candle is the
  // newest one it is marked "· now" and drawn brighter below.
  const lastVisibleCandle = candles[lastIdx];
  const rightLabel = lastVisibleCandle
    ? fmtClock(lastVisibleCandle.t) + (lastVisible ? " · now" : "")
    : null;
  // Approx rendered width of that label (11px JetBrains Mono), used to
  // keep the spaced labels from running into it.
  const rightLabelW = rightLabel ? rightLabel.length * 6.6 : 0;
  const zoomed = view != null && (eff.count < n - 0.001 || eff.start > 0.001);

  const emaPath = (arr: number[]) => {
    let d = "";
    for (let i = firstIdx; i <= lastIdx; i++) {
      const v = arr[i];
      if (v == null) continue;
      d += `${d === "" ? "M" : "L"}${xAt(i)},${y(v)} `;
    }
    return d.trim();
  };

  const onPointerDown = (e: ReactPointerEvent) => {
    if (!interactive) return;
    // The zoom buttons live inside the gesture area; their taps are
    // clicks, not chart gestures (and must not trip double-tap reset).
    if ((e.target as Element).closest("button")) return;
    pointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    (e.target as Element).setPointerCapture?.(e.pointerId);
    if (pointersRef.current.size === 2) {
      const [p1, p2] = [...pointersRef.current.values()] as [
        { x: number; y: number },
        { x: number; y: number },
      ];
      gestureRef.current = {
        view: view ?? { start: 0, count: n },
        midX: (p1.x + p2.x) / 2,
        dist: Math.max(1, Math.hypot(p1.x - p2.x, p1.y - p2.y)),
      };
    } else {
      gestureRef.current = {
        view: view ?? { start: 0, count: n },
        midX: e.clientX,
        dist: 0,
      };
    }
    movedRef.current = false;
  };

  const onPointerMove = (e: ReactPointerEvent) => {
    if (!interactive) return;
    const g = gestureRef.current;
    if (!g || !pointersRef.current.has(e.pointerId)) return;
    pointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    const rect = wrapRef.current?.getBoundingClientRect();
    if (!rect || rect.width === 0) return;
    const pxToCandles = (px: number) =>
      (px / rect.width) * W * (g.view.count / plotW);
    const pts = [...pointersRef.current.values()];
    if (pts.length >= 2) {
      const [p1, p2] = pts as [
        { x: number; y: number },
        { x: number; y: number },
      ];
      const dist = Math.max(1, Math.hypot(p1.x - p2.x, p1.y - p2.y));
      const midX = (p1.x + p2.x) / 2;
      const count = g.view.count * (g.dist / dist);
      const frac = Math.max(
        0,
        Math.min(1, ((g.midX - rect.left) / rect.width) * (W / plotW)),
      );
      const anchor = g.view.start + frac * g.view.count;
      const start =
        anchor - frac * count - pxToCandles(midX - g.midX) * (count / g.view.count);
      if (Math.abs(dist - g.dist) > 2 || Math.abs(midX - g.midX) > 2) {
        movedRef.current = true;
      }
      setView(clampView({ start, count }));
    } else {
      const dx = e.clientX - g.midX;
      if (Math.abs(dx) > 2) movedRef.current = true;
      setView(
        clampView({
          start: g.view.start - pxToCandles(dx),
          count: g.view.count,
        }),
      );
    }
  };

  const endPointer = (e: ReactPointerEvent) => {
    if (!interactive) return;
    // Button taps bubble up here too; they are clicks, not chart taps,
    // and must not count toward the double-tap reset.
    if ((e.target as Element).closest("button")) return;
    pointersRef.current.delete(e.pointerId);
    if (pointersRef.current.size === 0) {
      gestureRef.current = null;
      // Double-tap resets the view.
      const nowMs = Date.now();
      if (!movedRef.current && nowMs - lastTapRef.current < 350) {
        setView(null);
        lastTapRef.current = 0;
      } else if (!movedRef.current) {
        lastTapRef.current = nowMs;
      }
    } else {
      // One finger lifted mid-pinch: re-anchor the remaining drag.
      const [p] = [...pointersRef.current.values()] as [{ x: number; y: number }];
      gestureRef.current = {
        view: view ?? { start: 0, count: n },
        midX: p.x,
        dist: 0,
      };
    }
  };

  const visible: { c: Candle; i: number }[] = [];
  for (let i = firstIdx; i <= lastIdx; i++) {
    const c = candles[i];
    if (c) visible.push({ c, i });
  }

  const svg = (
    <svg
      viewBox={`0 0 ${W} ${H}`}
      className="block w-full"
      role="img"
      aria-label={
        interactive
          ? `Candlestick chart for ${symbol}, 15-minute candles. Showing ${visibleCount} of ${n} candles. Pinch or scroll to zoom, drag to move around.`
          : `Candlestick chart for ${symbol}, 15-minute candles`
      }
    >
      {ticks.map((tv, i) => (
        <g key={i}>
          <line
            x1={0}
            x2={plotW}
            y1={y(tv)}
            y2={y(tv)}
            stroke="var(--border)"
            strokeWidth={0.6}
            strokeDasharray="3 4"
          />
          <text
            x={plotW + 6}
            y={y(tv) + 3.5}
            fontSize={11}
            fill="var(--dim)"
            fontFamily="JetBrains Mono, monospace"
          >
            {fmtPrice(symbol, tv)}
          </text>
        </g>
      ))}

      {showVolume &&
        visible.map(({ c, i }) => {
          const vh = ((c.v ?? 0) / maxVol) * volH;
          return (
            <rect
              key={`v${i}`}
              x={xAt(i) - bodyW / 2}
              y={padT + plotH + (volH - vh)}
              width={bodyW}
              height={Math.max(0.5, vh)}
              fill={c.c >= c.o ? UP : DOWN}
              opacity={0.45}
            />
          );
        })}

      {visible.map(({ c, i }) => {
        const cx = xAt(i);
        const up = c.c >= c.o;
        const col = up ? UP : DOWN;
        const yO = y(c.o);
        const yC = y(c.c);
        const isLive = i === n - 1;
        return (
          <g key={i}>
            <line
              x1={cx}
              x2={cx}
              y1={y(c.h)}
              y2={y(c.l)}
              stroke={col}
              strokeWidth={1}
            />
            <rect
              x={cx - bodyW / 2}
              y={Math.min(yO, yC)}
              width={bodyW}
              height={Math.max(1.2, Math.abs(yC - yO))}
              fill={col}
              className={
                isLive
                  ? interactive
                    ? "candle-live"
                    : "candle-live candle-glide"
                  : undefined
              }
            />
          </g>
        );
      })}

      {showEma && (
        <>
          <path
            d={emaPath(emaFast)}
            fill="none"
            stroke="#f5b83d"
            strokeWidth={1.4}
          />
          <path
            d={emaPath(emaSlow)}
            fill="none"
            stroke="#5ea8ff"
            strokeWidth={1.4}
          />
        </>
      )}

      {last && lastVisible && (
        <g>
          <line
            x1={0}
            x2={plotW}
            y1={y(last.c)}
            y2={y(last.c)}
            stroke={lastUp ? UP : DOWN}
            strokeWidth={0.9}
            strokeDasharray="5 4"
            opacity={0.85}
            className={interactive ? undefined : "last-price-glide"}
          />
          <rect
            x={plotW + 2}
            y={y(last.c) - 9}
            width={padR - 4}
            height={18}
            rx={3}
            fill={lastUp ? UP : DOWN}
            className={interactive ? undefined : "last-price-glide"}
          />
          <text
            x={plotW + padR / 2}
            y={y(last.c) + 4}
            fontSize={11.5}
            fontWeight={700}
            fill="#0a0e14"
            textAnchor="middle"
            fontFamily="JetBrains Mono, monospace"
            className={interactive ? undefined : "last-price-glide"}
          >
            {fmtPrice(symbol, last.c)}
          </text>
        </g>
      )}

      {showTimeAxis && (
        <>
          {visible.map(({ c, i }) => {
            if ((i - firstIdx) % timeEvery !== 0) return null;
            if (i !== firstIdx) {
              // Skip a spaced label that would run into the right-edge
              // label (or duplicate it at the last visible candle).
              const labelRight =
                i >= lastIdx - timeEvery + 1
                  ? Math.min(xAt(i), plotW - 2)
                  : xAt(i) + 26;
              if (labelRight > plotW - 2 - rightLabelW - 6) return null;
            }
            return (
              <text
                key={`t${i}`}
                x={i === firstIdx ? 2 : Math.min(xAt(i), plotW - 2)}
                y={H - 5}
                fontSize={11}
                fill="var(--dim)"
                textAnchor={
                  i === firstIdx
                    ? "start"
                    : i >= lastIdx - timeEvery + 1
                      ? "end"
                      : "middle"
                }
                fontFamily="JetBrains Mono, monospace"
              >
                {fmtClock(c.t)}
              </text>
            );
          })}
          {rightLabel && (
            <text
              x={plotW - 2}
              y={H - 5}
              fontSize={11}
              fill={lastVisible ? "var(--text)" : "var(--dim)"}
              textAnchor="end"
              fontFamily="JetBrains Mono, monospace"
            >
              {rightLabel}
            </text>
          )}
        </>
      )}
    </svg>
  );

  if (!interactive) return svg;

  return (
    <div>
      <div
        ref={wrapRef}
        className="relative touch-none select-none"
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={endPointer}
        onPointerCancel={endPointer}
        onDoubleClick={() => setView(null)}
      >
        {svg}
        <div className="absolute right-1 top-1 flex gap-1.5">
          <button
            type="button"
            aria-label="Zoom in on the chart"
            onClick={() => zoomAt(1.5, 0.5)}
            className="flex h-9 w-9 items-center justify-center rounded-lg border border-[var(--border)] bg-[var(--surface-2)] text-[var(--text)] opacity-90"
          >
            <Plus size={17} aria-hidden />
          </button>
          <button
            type="button"
            aria-label="Zoom out on the chart"
            onClick={() => zoomAt(1 / 1.5, 0.5)}
            className="flex h-9 w-9 items-center justify-center rounded-lg border border-[var(--border)] bg-[var(--surface-2)] text-[var(--text)] opacity-90"
          >
            <Minus size={17} aria-hidden />
          </button>
          {zoomed && (
            <button
              type="button"
              aria-label="Reset the chart to show all candles"
              onClick={() => setView(null)}
              className="flex h-9 w-9 items-center justify-center rounded-lg border border-[var(--border)] bg-[var(--surface-2)] text-[var(--text)] opacity-90"
            >
              <Maximize2 size={16} aria-hidden />
            </button>
          )}
        </div>
      </div>
      <p className="px-2 pt-1 text-xs text-[var(--dim)]">
        {zoomed
          ? `Showing ${visibleCount} of ${n} candles. `
          : ""}
        Pinch with two fingers or scroll to zoom in and out. Drag to move
        around the chart. Double-tap to see all the candles again.
      </p>
    </div>
  );
});
