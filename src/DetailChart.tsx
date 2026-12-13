// Detail-view chart: candles with toggleable indicator overlays,
// the strike line with crossed-strike diamonds, LEANING / LOCKED
// markers, previous-window result + NOW labels, a window progress
// bar, and stacked sub-panels (RSI, MACD, Kalshi chance, volume…)
// that share the candle x-axis so everything stays aligned through
// pinch/scroll zoom and drag pan. Pure SVG, calm palette — layout
// borrowed from the reference tool, styling stays Market Watcher's.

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
import type { Bollinger, Series, SuperTrend } from "./indicators";
import { fmtClock, fmtCountdown, fmtPrice } from "./format";

const UP = "#22c55e";
const DOWN = "#ef4444";
const WARN = "#f5b83d";
const BLUE = "#5ea8ff";
const PURPLE = "#a78bfa";
const MIN_COUNT = 6;

export interface ChartMarker {
  t: number; // epoch seconds the marker stands at
  dir: "up" | "down";
  label: string; // "LEANING" | "LOCKED"
  price: number; // price the marker pins to
}

export interface CrossMark {
  t: number;
  dir: "up" | "down"; // direction price crossed the strike
}

export interface PanelPoint {
  t: number;
  v: number;
  color?: string;
}

export interface ChartPanel {
  id: string;
  title: string;
  headerRight?: string;
  lines?: { points: PanelPoint[]; color: string; width?: number }[];
  bars?: { points: PanelPoint[]; defaultColor: string };
  hlines?: { y: number; label?: string }[];
  yDomain?: [number, number];
  fmt?: (v: number) => string;
}

interface Props {
  symbol: string;
  candles: Candle[];
  timeframeLabel: string;
  /** Candles visible before any zooming. */
  defaultCount: number;
  ema?: { fast: Series; slow: Series } | null;
  bb?: Bollinger | null;
  superTrend?: SuperTrend | null;
  strike?: number | null;
  livePrice?: number | null;
  /** Seconds left in the window, shown inside the price tag. */
  countdownSec?: number | null;
  distanceLabel?: string | null;
  markers?: ChartMarker[];
  crosses?: CrossMark[];
  windowStart?: number | null;
  prevResult?: { label: string; dir: "up" | "down" } | null;
  panels?: ChartPanel[];
}

interface View {
  start: number;
  count: number;
}

const PANEL_H = 92;

export const DetailChart = memo(function DetailChart(props: Props) {
  const {
    symbol,
    candles,
    timeframeLabel,
    defaultCount,
    ema = null,
    bb = null,
    superTrend: st = null,
    strike = null,
    livePrice = null,
    countdownSec = null,
    distanceLabel = null,
    markers = [],
    crosses = [],
    windowStart = null,
    prevResult = null,
    panels = [],
  } = props;

  const W = 640;
  const padR = 82;
  const padT = 26; // window progress bar + labels
  const padB = 20; // time axis
  const plotH = 340;
  const H = padT + plotH + panels.length * PANEL_H + padB;
  const plotW = W - padR;
  const n = candles.length;
  const span =
    n > 1 ? Math.max(60, (candles[1]?.t ?? 0) - (candles[0]?.t ?? 0)) : 60;

  const [view, setView] = useState<View | null>(null);
  const prevLenRef = useRef(n);
  useEffect(() => {
    const prevLen = prevLenRef.current;
    prevLenRef.current = n;
    if (n === 0) return;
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
  }, [n]);

  const eff: View =
    view ??
    ({
      start: Math.max(0, n - defaultCount),
      count: Math.min(defaultCount, Math.max(1, n)),
    } satisfies View);
  const step = plotW / Math.max(1, eff.count);
  const bodyW = Math.max(1.5, step * 0.62);
  const xAt = (i: number) => (i - eff.start + 0.5) * step;
  const firstIdx = Math.max(0, Math.floor(eff.start));
  const lastIdx = Math.min(n - 1, Math.ceil(eff.start + eff.count) - 1);

  /** Fractional candle index for an epoch time (for markers/panels). */
  const indexAtTime = (t: number): number => {
    if (n === 0) return 0;
    let lo = 0;
    let hi = n - 1;
    if (t <= (candles[0]?.t ?? 0)) {
      return ((t - (candles[0]?.t ?? 0)) / span);
    }
    while (lo < hi) {
      const mid = Math.ceil((lo + hi) / 2);
      if ((candles[mid]?.t ?? 0) <= t) lo = mid;
      else hi = mid - 1;
    }
    const base = candles[lo]?.t ?? t;
    return lo + Math.min(1, Math.max(0, (t - base) / span));
  };
  const xAtTime = (t: number) => xAt(indexAtTime(t) - 0.5) + step / 2;

  const model = useMemo(() => {
    if (candles.length === 0) return null;
    let min = Infinity;
    let max = -Infinity;
    const eat = (v: number | null | undefined) => {
      if (v != null && Number.isFinite(v)) {
        min = Math.min(min, v);
        max = Math.max(max, v);
      }
    };
    for (let i = firstIdx; i <= lastIdx; i++) {
      const c = candles[i];
      if (!c) continue;
      eat(c.l);
      eat(c.h);
      if (ema) {
        eat(ema.fast[i]);
        eat(ema.slow[i]);
      }
      if (bb) {
        eat(bb.upper[i]);
        eat(bb.lower[i]);
      }
      if (st) eat(st.line[i]);
    }
    if (strike != null) {
      // Keep the strike in frame when it is anywhere near the action;
      // if price has run far away, including it would squash the
      // candles into a line, so only stretch the scale a little.
      const range = max - min;
      if (strike > max && strike < max + range * 0.6) eat(strike);
      if (strike < min && strike > min - range * 0.6) eat(strike);
      if (strike >= min && strike <= max) eat(strike);
    }
    if (!Number.isFinite(min) || !Number.isFinite(max)) return null;
    if (!(max > min)) max = min + 1;
    const pad = (max - min) * 0.08;
    return { min: min - pad, max: max + pad };
  }, [candles, ema, bb, st, strike, firstIdx, lastIdx]);

  // ---- zoom / pan ----
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const pointersRef = useRef(new Map<number, { x: number; y: number }>());
  const gestureRef = useRef<{ view: View; midX: number; dist: number } | null>(
    null,
  );
  const movedRef = useRef(false);
  const lastTapRef = useRef(0);

  const clampView = (v: View): View => {
    const count = Math.max(Math.min(MIN_COUNT, n), Math.min(n, v.count));
    const start = Math.max(0, Math.min(v.start, n - count));
    return { start, count };
  };
  const zoomAt = (factor: number, frac: number) => {
    setView((prev) => {
      const cur = prev ?? eff;
      const anchor = cur.start + frac * cur.count;
      const count = cur.count / factor;
      return clampView({ start: anchor - frac * count, count });
    });
  };
  const zoomAtRef = useRef(zoomAt);
  zoomAtRef.current = zoomAt;
  const hasData = candles.length > 0;
  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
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
  }, [plotW, W, hasData]);

  if (!model || candles.length === 0) {
    return (
      <div
        className="flex items-center justify-center px-4 py-10 text-center text-sm text-[var(--dim)]"
      >
        No {timeframeLabel} chart data right now — the market may be
        closed. It fills in on its own when trading starts again.
      </div>
    );
  }

  const { min, max } = model;
  const y = (v: number) => padT + (1 - (v - min) / (max - min)) * plotH;
  const last = candles[n - 1];
  const lastVisible = lastIdx >= n - 1;
  const priceNow = livePrice ?? last?.c ?? null;
  const priceUp =
    strike != null && priceNow != null
      ? priceNow >= strike
      : last
        ? last.c >= last.o
        : true;
  const ticks = [0.15, 0.42, 0.68, 0.93].map((f) => min + (max - min) * f);
  const visibleCount = Math.max(1, lastIdx - firstIdx + 1);
  const timeEvery = Math.max(1, Math.floor(visibleCount / 4));
  const lastVisibleCandle = candles[lastIdx];
  const rightLabel = lastVisibleCandle
    ? fmtClock(lastVisibleCandle.t) + (lastVisible ? " · now" : "")
    : null;
  const rightLabelW = rightLabel ? rightLabel.length * 6.6 : 0;
  const zoomed =
    view != null &&
    (Math.abs(eff.count - Math.min(defaultCount, n)) > 0.001 ||
      Math.abs(eff.start - Math.max(0, n - defaultCount)) > 0.001);

  const seriesPath = (s: Series) => {
    let d = "";
    for (let i = firstIdx; i <= lastIdx; i++) {
      const v = s[i];
      if (v == null) {
        d += " ";
        continue;
      }
      const cmd = d === "" || d.endsWith(" ") ? "M" : "L";
      d += `${cmd}${xAt(i).toFixed(1)},${y(v).toFixed(1)} `;
    }
    return d.trim();
  };

  const onPointerDown = (e: ReactPointerEvent) => {
    if ((e.target as Element).closest("button")) return;
    pointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    (e.target as Element).setPointerCapture?.(e.pointerId);
    if (pointersRef.current.size === 2) {
      const [p1, p2] = [...pointersRef.current.values()] as [
        { x: number; y: number },
        { x: number; y: number },
      ];
      gestureRef.current = {
        view: eff,
        midX: (p1.x + p2.x) / 2,
        dist: Math.max(1, Math.hypot(p1.x - p2.x, p1.y - p2.y)),
      };
    } else {
      gestureRef.current = { view: eff, midX: e.clientX, dist: 0 };
    }
    movedRef.current = false;
  };
  const onPointerMove = (e: ReactPointerEvent) => {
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
        anchor -
        frac * count -
        pxToCandles(midX - g.midX) * (count / g.view.count);
      if (Math.abs(dist - g.dist) > 2 || Math.abs(midX - g.midX) > 2) {
        movedRef.current = true;
      }
      setView(clampView({ start, count }));
    } else {
      const dx = e.clientX - g.midX;
      if (Math.abs(dx) > 2) movedRef.current = true;
      setView(
        clampView({ start: g.view.start - pxToCandles(dx), count: g.view.count }),
      );
    }
  };
  const endPointer = (e: ReactPointerEvent) => {
    if ((e.target as Element).closest("button")) return;
    pointersRef.current.delete(e.pointerId);
    if (pointersRef.current.size === 0) {
      gestureRef.current = null;
      const nowMs = Date.now();
      if (!movedRef.current && nowMs - lastTapRef.current < 350) {
        setView(null);
        lastTapRef.current = 0;
      } else if (!movedRef.current) {
        lastTapRef.current = nowMs;
      }
    } else {
      const [p] = [...pointersRef.current.values()] as [{ x: number; y: number }];
      gestureRef.current = { view: eff, midX: p.x, dist: 0 };
    }
  };

  const visible: { c: Candle; i: number }[] = [];
  for (let i = firstIdx; i <= lastIdx; i++) {
    const c = candles[i];
    if (c) visible.push({ c, i });
  }

  const windowX = windowStart != null ? xAtTime(windowStart) : null;
  const nowX = last ? xAtTime(last.t + span) : plotW;
  const strikeInFrame = strike != null && strike >= min && strike <= max;

  const panelSvg = (panel: ChartPanel, pi: number) => {
    const top = padT + plotH + pi * PANEL_H;
    const innerH = PANEL_H - 22;
    const innerTop = top + 18;
    let lo = Infinity;
    let hi = -Infinity;
    const eat = (v: number) => {
      lo = Math.min(lo, v);
      hi = Math.max(hi, v);
    };
    if (panel.yDomain) {
      [lo, hi] = panel.yDomain;
    } else {
      for (const l of panel.lines ?? [])
        for (const p of l.points) eat(p.v);
      for (const p of panel.bars?.points ?? []) eat(p.v);
      for (const h of panel.hlines ?? []) eat(h.y);
      if (!Number.isFinite(lo)) {
        lo = 0;
        hi = 1;
      }
      if (panel.bars) lo = Math.min(lo, 0);
      const pad = (hi - lo) * 0.12 || 1;
      lo -= panel.bars ? 0 : pad;
      hi += pad;
      if (!(hi > lo)) hi = lo + 1;
    }
    const py = (v: number) =>
      innerTop + (1 - (v - lo) / (hi - lo)) * innerH;
    const fmt = panel.fmt ?? ((v: number) => v.toFixed(0));
    return (
      <g key={panel.id}>
        <line
          x1={0}
          x2={plotW}
          y1={top}
          y2={top}
          stroke="var(--border)"
          strokeWidth={0.8}
        />
        <text
          x={2}
          y={top + 13}
          fontSize={11}
          fill="var(--dim)"
          fontFamily="JetBrains Mono, monospace"
        >
          {panel.title}
          {panel.headerRight ? (
            <tspan fill="var(--text)" fontWeight={700}>
              {"  "}
              {panel.headerRight}
            </tspan>
          ) : null}
        </text>
        {(panel.hlines ?? []).map((h, i) => (
          <g key={i}>
            <line
              x1={0}
              x2={plotW}
              y1={py(h.y)}
              y2={py(h.y)}
              stroke="var(--dim)"
              strokeWidth={0.6}
              strokeDasharray="3 4"
              opacity={0.7}
            />
            {h.label && (
              <text
                x={plotW + 6}
                y={py(h.y) + 3.5}
                fontSize={11}
                fill="var(--dim)"
                fontFamily="JetBrains Mono, monospace"
              >
                {h.label}
              </text>
            )}
          </g>
        ))}
        <text
          x={plotW + 6}
          y={innerTop + 4}
          fontSize={11}
          fill="var(--dim)"
          fontFamily="JetBrains Mono, monospace"
        >
          {fmt(hi)}
        </text>
        <text
          x={plotW + 6}
          y={innerTop + innerH}
          fontSize={11}
          fill="var(--dim)"
          fontFamily="JetBrains Mono, monospace"
        >
          {fmt(lo)}
        </text>
        {panel.bars &&
          panel.bars.points.map((p, i) => {
            const x = xAtTime(p.t);
            if (x < -step || x > plotW + step) return null;
            const yTop = py(Math.max(p.v, 0));
            const yBot = py(Math.min(p.v, 0));
            return (
              <rect
                key={i}
                x={x - bodyW / 2}
                y={yTop}
                width={bodyW}
                height={Math.max(0.6, yBot - yTop)}
                fill={p.color ?? panel.bars?.defaultColor ?? BLUE}
                opacity={0.75}
              />
            );
          })}
        {(panel.lines ?? []).map((l, li) => {
          let d = "";
          for (const p of l.points) {
            const x = xAtTime(p.t);
            if (x < -step * 2 || x > plotW + step * 2) continue;
            d += `${d === "" ? "M" : "L"}${x.toFixed(1)},${py(p.v).toFixed(1)} `;
          }
          return (
            <path
              key={li}
              d={d.trim()}
              fill="none"
              stroke={l.color}
              strokeWidth={l.width ?? 1.5}
            />
          );
        })}
      </g>
    );
  };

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
        <svg
          viewBox={`0 0 ${W} ${H}`}
          className="block w-full"
          role="img"
          aria-label={`Candlestick chart for ${symbol}, ${timeframeLabel} candles. Showing ${visibleCount} of ${n} candles. Pinch or scroll to zoom, drag to move around.`}
        >
          {/* window shading + progress */}
          {windowX != null && windowX < plotW && (
            <rect
              x={Math.max(0, windowX)}
              y={padT}
              width={Math.max(0, Math.min(plotW, nowX) - Math.max(0, windowX))}
              height={plotH + panels.length * PANEL_H}
              fill="var(--text)"
              opacity={0.04}
            />
          )}
          {windowX != null && (
            <g>
              <line
                x1={Math.max(0, windowX)}
                x2={plotW}
                y1={10}
                y2={10}
                stroke="var(--border)"
                strokeWidth={3}
                strokeLinecap="round"
              />
              <line
                x1={Math.max(0, windowX)}
                x2={Math.max(Math.max(0, windowX), Math.min(plotW, nowX))}
                y1={10}
                y2={10}
                stroke={WARN}
                strokeWidth={3}
                strokeLinecap="round"
              />
              {windowStart != null && windowX >= 0 && windowX < plotW - 70 && (
                <text
                  x={windowX + 2}
                  y={22}
                  fontSize={11}
                  fontFamily="JetBrains Mono, monospace"
                  fill="var(--dim)"
                >
                  {fmtClock(windowStart)}{" "}
                  <tspan fill={WARN} fontWeight={700}>
                    NOW
                  </tspan>
                </text>
              )}
              {prevResult && windowX > 90 && (
                <text
                  x={Math.min(windowX - 6, plotW - 6)}
                  y={22}
                  fontSize={11}
                  textAnchor="end"
                  fontFamily="JetBrains Mono, monospace"
                  fill="var(--dim)"
                >
                  {prevResult.label}{" "}
                  <tspan
                    fill={prevResult.dir === "up" ? UP : DOWN}
                    fontWeight={700}
                  >
                    {prevResult.dir === "up" ? "▲ UP" : "▼ DOWN"}
                  </tspan>
                </text>
              )}
            </g>
          )}

          {/* price grid */}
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

          {/* Bollinger fill */}
          {bb && (
            <path
              d={(() => {
                let top = "";
                let bot = "";
                for (let i = firstIdx; i <= lastIdx; i++) {
                  const u = bb.upper[i];
                  const l = bb.lower[i];
                  if (u == null || l == null) continue;
                  top += `${top === "" ? "M" : "L"}${xAt(i).toFixed(1)},${y(u).toFixed(1)} `;
                  bot = `L${xAt(i).toFixed(1)},${y(l).toFixed(1)} ` + bot;
                }
                return top && bot ? `${top}${bot}Z` : "";
              })()}
              fill={BLUE}
              opacity={0.08}
              stroke="none"
            />
          )}

          {/* candles */}
          {visible.map(({ c, i }) => {
            const cx = xAt(i);
            const up = c.c >= c.o;
            const col = up ? UP : DOWN;
            const yO = y(c.o);
            const yC = y(c.c);
            return (
              <g key={i}>
                <line x1={cx} x2={cx} y1={y(c.h)} y2={y(c.l)} stroke={col} strokeWidth={1} />
                <rect
                  x={cx - bodyW / 2}
                  y={Math.min(yO, yC)}
                  width={bodyW}
                  height={Math.max(1.2, Math.abs(yC - yO))}
                  fill={col}
                  className={i === n - 1 ? "candle-live" : undefined}
                />
              </g>
            );
          })}

          {/* overlays */}
          {bb && (
            <>
              <path d={seriesPath(bb.upper)} fill="none" stroke={BLUE} strokeWidth={1.1} opacity={0.8} />
              <path d={seriesPath(bb.mid)} fill="none" stroke={BLUE} strokeWidth={0.9} strokeDasharray="4 3" opacity={0.6} />
              <path d={seriesPath(bb.lower)} fill="none" stroke={BLUE} strokeWidth={1.1} opacity={0.8} />
            </>
          )}
          {st && (
            <path
              d={seriesPath(st.line)}
              fill="none"
              stroke={PURPLE}
              strokeWidth={1.4}
              strokeDasharray="6 3"
            />
          )}
          {ema && (
            <>
              <path d={seriesPath(ema.fast)} fill="none" stroke={WARN} strokeWidth={1.4} />
              <path d={seriesPath(ema.slow)} fill="none" stroke={BLUE} strokeWidth={1.4} />
            </>
          )}

          {/* strike line + tag + crossed diamonds */}
          {strike != null && strikeInFrame && (
            <g>
              <line
                x1={0}
                x2={plotW}
                y1={y(strike)}
                y2={y(strike)}
                stroke={WARN}
                strokeWidth={1}
                strokeDasharray="7 4"
                opacity={0.9}
              />
              <rect
                x={plotW + 2}
                y={y(strike) - 9}
                width={padR - 4}
                height={18}
                rx={3}
                fill="none"
                stroke={WARN}
                strokeWidth={1.2}
              />
              <text
                x={plotW + padR / 2}
                y={y(strike) + 4}
                fontSize={11.5}
                fontWeight={700}
                fill={WARN}
                textAnchor="middle"
                fontFamily="JetBrains Mono, monospace"
              >
                {fmtPrice(symbol, strike)}
              </text>
              {crosses.map((cr, i) => {
                const x = xAtTime(cr.t);
                if (x < 0 || x > plotW) return null;
                const cy = y(strike);
                return (
                  <path
                    key={i}
                    d={`M${x},${cy - 6} L${x + 6},${cy} L${x},${cy + 6} L${x - 6},${cy} Z`}
                    fill="var(--bg)"
                    stroke={WARN}
                    strokeWidth={1.6}
                  />
                );
              })}
            </g>
          )}

          {/* LEANING / LOCKED markers */}
          {markers.map((mk, i) => {
            const x = xAtTime(mk.t);
            if (x < 24 || x > plotW - 4) return null;
            const col = mk.dir === "up" ? UP : DOWN;
            const py = Math.max(padT + 16, Math.min(padT + plotH - 8, y(mk.price)));
            const labelW = mk.label.length * 7.4 + 14;
            const lx = Math.max(2, Math.min(x - labelW / 2, plotW - labelW - 2));
            const ly = mk.dir === "up" ? py + 12 : py - 30;
            return (
              <g key={i}>
                <path
                  d={
                    mk.dir === "up"
                      ? `M${x},${py + 2} L${x - 6},${py + 12} L${x + 6},${py + 12} Z`
                      : `M${x},${py - 2} L${x - 6},${py - 12} L${x + 6},${py - 12} Z`
                  }
                  fill={col}
                />
                <rect x={lx} y={ly} width={labelW} height={18} rx={9} fill={col} />
                <text
                  x={lx + labelW / 2}
                  y={ly + 13}
                  fontSize={11}
                  fontWeight={800}
                  fill="#0a0e14"
                  textAnchor="middle"
                  fontFamily="JetBrains Mono, monospace"
                >
                  {mk.label}
                </text>
              </g>
            );
          })}

          {/* live price line + tag + distance */}
          {priceNow != null && lastVisible && priceNow >= min && priceNow <= max && (
            <g>
              <line
                x1={0}
                x2={plotW}
                y1={y(priceNow)}
                y2={y(priceNow)}
                stroke={priceUp ? UP : DOWN}
                strokeWidth={0.9}
                strokeDasharray="5 4"
                opacity={0.85}
              />
              <rect
                x={plotW + 2}
                y={y(priceNow) - (countdownSec != null ? 17 : 9)}
                width={padR - 4}
                height={countdownSec != null ? 34 : 18}
                rx={3}
                fill={priceUp ? UP : DOWN}
              />
              <text
                x={plotW + padR / 2}
                y={y(priceNow) + (countdownSec != null ? -2 : 4)}
                fontSize={11.5}
                fontWeight={700}
                fill="#0a0e14"
                textAnchor="middle"
                fontFamily="JetBrains Mono, monospace"
              >
                {fmtPrice(symbol, priceNow)}
              </text>
              {countdownSec != null && (
                <text
                  x={plotW + padR / 2}
                  y={y(priceNow) + 12}
                  fontSize={11}
                  fontWeight={700}
                  fill="#0a0e14"
                  textAnchor="middle"
                  fontFamily="JetBrains Mono, monospace"
                >
                  {fmtCountdown(countdownSec)}
                </text>
              )}
              {distanceLabel && (
                <g>
                  <rect
                    x={plotW - distanceLabel.length * 7.6 - 18}
                    y={y(priceNow) - 10}
                    width={distanceLabel.length * 7.6 + 12}
                    height={20}
                    rx={4}
                    fill="var(--surface-2)"
                    stroke="var(--border)"
                  />
                  <text
                    x={plotW - 12}
                    y={y(priceNow) + 4}
                    fontSize={12}
                    fontWeight={700}
                    fill={priceUp ? UP : DOWN}
                    textAnchor="end"
                    fontFamily="JetBrains Mono, monospace"
                  >
                    {distanceLabel}
                  </text>
                </g>
              )}
            </g>
          )}

          {panels.map(panelSvg)}

          {/* time axis */}
          {visible.map(({ c, i }) => {
            if ((i - firstIdx) % timeEvery !== 0) return null;
            if (i !== firstIdx) {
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
        </svg>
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
              aria-label="Reset the chart to the usual view"
              onClick={() => setView(null)}
              className="flex h-9 w-9 items-center justify-center rounded-lg border border-[var(--border)] bg-[var(--surface-2)] text-[var(--text)] opacity-90"
            >
              <Maximize2 size={16} aria-hidden />
            </button>
          )}
        </div>
      </div>
      <p className="px-2 pt-1 text-xs text-[var(--dim)]">
        {zoomed ? `Showing ${visibleCount} of ${n} candles. ` : ""}
        Pinch with two fingers or scroll to zoom. Drag to move around.
        Double-tap to go back to the usual view.
      </p>
    </div>
  );
});
