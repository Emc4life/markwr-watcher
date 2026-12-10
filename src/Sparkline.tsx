// Small price line for the dashboard cards, in the style of the user's
// reference screenshots: recent closes as a single accent-colored line
// over a faint baseline, ending in a glowing dot at the latest price.
// The viewBox keeps a fixed aspect so the dot stays round at any width.

import { memo, useMemo } from "react";
import type { Candle } from "./analysis";

export const Sparkline = memo(function Sparkline({
  candles,
  color,
}: {
  candles: Candle[];
  color: string;
}) {
  const W = 300;
  const H = 48;

  const model = useMemo(() => {
    const closes = candles.map((c) => c.c);
    if (closes.length < 2) return null;
    let min = Math.min(...closes);
    let max = Math.max(...closes);
    if (!(max > min)) max = min + 1;
    const pad = (max - min) * 0.18;
    min -= pad;
    max += pad;
    const pts = closes.map(
      (v, i) =>
        [
          (i / (closes.length - 1)) * (W - 18),
          7 + (1 - (v - min) / (max - min)) * (H - 14),
        ] as const,
    );
    return pts;
  }, [candles]);

  if (!model) return <div style={{ aspectRatio: `${W} / ${H}` }} />;

  const d = model
    .map((p, i) => `${i === 0 ? "M" : "L"}${p[0].toFixed(1)},${p[1].toFixed(1)}`)
    .join(" ");
  const lastPt = model[model.length - 1];

  return (
    <svg
      viewBox={`0 0 ${W} ${H}`}
      className="block h-auto w-full"
      role="img"
      aria-label="Recent price line"
    >
      <line
        x1={0}
        x2={W - 18}
        y1={H - 3}
        y2={H - 3}
        stroke="var(--border)"
        strokeWidth={1}
      />
      <path
        d={d}
        fill="none"
        stroke={color}
        strokeWidth={2.2}
        strokeLinejoin="round"
        strokeLinecap="round"
        className="spark-path"
      />
      {lastPt && (
        <>
          <circle cx={lastPt[0]} cy={lastPt[1]} r={9} fill={color} opacity={0.22} className="spark-dot" />
          <circle cx={lastPt[0]} cy={lastPt[1]} r={4} fill={color} className="spark-dot" />
        </>
      )}
    </svg>
  );
});
