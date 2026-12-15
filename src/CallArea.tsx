// The call block shown on every card and at the top of the detail
// view, edge-era: both numbers always (what the market thinks vs
// what we think), and a call ONLY when our model probability beats
// the ask by more than fees + spread + safety. Most windows the
// honest state is "Market looks right — no edge". Edge calls mean
// our model disagrees enough to speak — not proven edge; the
// paper-trading scoreboard keeps the receipts. The flip warning
// shows whenever flip risk is elevated, as information.

import { useEffect, useState } from "react";
import {
  Activity,
  Minus,
  TrendingDown,
  TrendingUp,
  TriangleAlert,
} from "lucide-react";
import type { Analysis } from "./analysis";
import {
  COMMODITY_DELAY_LABEL,
  COMMODITY_TRADING_MAX_AGE_SEC,
  EDGE_START_ELAPSED_SEC,
  type ConfirmedCall,
  type EdgeEvaluation,
} from "./learning";
import { fmtCents, fmtCountdown } from "./format";

const UP = "var(--up)";
const DOWN = "var(--down)";
const WARN = "var(--warn)";

/** Ticks once per second so countdowns, ages and the live candle re-render. */
export function useNowSec(): number {
  const [now, setNow] = useState(() => Math.floor(Date.now() / 1000));
  useEffect(() => {
    const id = setInterval(
      () => setNow(Math.floor(Date.now() / 1000)),
      1000,
    );
    return () => clearInterval(id);
  }, []);
  return now;
}

export function dirColor(d: Analysis["direction"]): string {
  return d === "up" ? UP : d === "down" ? DOWN : "var(--dim)";
}

export function DirIcon({
  d,
  size = 18,
}: {
  d: Analysis["direction"];
  size?: number;
}) {
  if (d === "up") return <TrendingUp size={size} aria-hidden />;
  if (d === "down") return <TrendingDown size={size} aria-hidden />;
  return <Minus size={size} aria-hidden />;
}

/** The lean percentage: adjusted probability of the lean side. */
export function leanDisplayPct(a: Analysis, _nowSec: number): number {
  return a.leanPct;
}

/** Both numbers, plainly: what the market thinks vs what we think. */
export function ProbLine({ a }: { a: Analysis }) {
  if (!a.ready) return null;
  if (a.marketProbUp == null) {
    return (
      <p className="mt-1.5 text-xs text-[var(--dim)]">
        No live Kalshi price right now — this read is from the price
        chart only ({Math.round(a.adjustedProbUp)}% Up), so no edge
        call can be priced.
      </p>
    );
  }
  return (
    <p className="mt-1.5 text-xs text-[var(--dim)]">
      Market thinks {Math.round(a.marketProbUp)}% Up · we think{" "}
      {Math.round(a.adjustedProbUp)}% Up
      {a.kalshiYesChange != null && Math.abs(a.kalshiYesChange) >= 0.5
        ? ` · Yes ${fmtCents(a.kalshiYesStart)} → ${fmtCents(a.kalshiYesPrice)} this 15 min`
        : ""}
    </p>
  );
}

function badgeStyle(big: boolean): string {
  return `flex items-center gap-2 rounded-lg font-mono font-bold transition-colors duration-500 ${
    big ? "px-4 py-3 text-xl" : "px-3 py-2 text-sm"
  }`;
}

function CallBadge({
  a,
  big = false,
  leanPct = 50,
  paused = false,
  stale = false,
  thin = null,
  display = null,
  edgeNow = null,
  elapsedSec = 0,
  delayed = false,
}: {
  a: Analysis;
  big?: boolean;
  leanPct?: number;
  paused?: boolean;
  stale?: boolean;
  thin?: "spread" | "volume" | null;
  /** Delayed commodity feed (~10 min): labeled, no edge calls. */
  delayed?: boolean;
  /** The recorded edge call for this window, once it fired. */
  display?: ConfirmedCall | null;
  /** Live edge evaluation right now (for the no-edge gap). */
  edgeNow?: EdgeEvaluation | null;
  elapsedSec?: number;
}) {
  if (stale && !paused) {
    return (
      <div
        role="alert"
        className={badgeStyle(big)}
        style={{
          color: "var(--warn)",
          background: "color-mix(in srgb, var(--warn) 16%, transparent)",
          border: "2px solid var(--warn)",
        }}
      >
        <TriangleAlert size={big ? 24 : 17} aria-hidden />
        <span>⚠ STALE DATA — not live, no call</span>
      </div>
    );
  }
  if (a.ready && paused) {
    return (
      <div
        className={badgeStyle(big)}
        style={{
          color: "var(--dim)",
          background: "color-mix(in srgb, var(--dim) 10%, transparent)",
          border:
            "1px dashed color-mix(in srgb, var(--dim) 45%, transparent)",
        }}
        aria-live="off"
      >
        <Activity size={big ? 24 : 17} aria-hidden />
        <span>PAUSED — market closed</span>
        <span className="ml-auto hidden font-sans text-xs font-normal sm:inline">
          no lean while it is closed
        </span>
      </div>
    );
  }
  if (!a.ready) {
    return (
      <div
        className={badgeStyle(big)}
        style={{
          color: "var(--dim)",
          background: "color-mix(in srgb, var(--dim) 10%, transparent)",
          border:
            "1px dashed color-mix(in srgb, var(--dim) 45%, transparent)",
        }}
      >
        <Activity size={big ? 24 : 17} aria-hidden />
        <span>Still gathering candles…</span>
      </div>
    );
  }
  if (delayed) {
    const leanDir = a.direction === "down" ? "down" : "up";
    return (
      <div
        className={`rounded-lg font-mono font-bold ${
          big ? "px-4 py-3 text-xl" : "px-3 py-2 text-sm"
        }`}
        style={{
          color: "var(--warn)",
          background: "color-mix(in srgb, var(--warn) 12%, transparent)",
          border:
            "1px dashed color-mix(in srgb, var(--warn) 60%, transparent)",
        }}
        aria-live="off"
      >
        <div className="flex items-center gap-2">
          <TriangleAlert size={big ? 24 : 17} aria-hidden />
          <span>{COMMODITY_DELAY_LABEL} — no edge call</span>
        </div>
        <div className="mt-1 font-sans text-xs font-normal opacity-85">
          Kalshi's probability above is live; our chart read is about
          10 minutes behind, so we make no call on commodities. Lean
          would be {leanPct}% {leanDir === "up" ? "▲ UP" : "▼ DOWN"}.
        </div>
      </div>
    );
  }
  // The recorded edge call stands for the window.
  if (display?.status === "edge" && display.edgeDir) {
    const dir = display.edgeDir;
    const modelSide =
      display.modelProbUpAtCall != null
        ? Math.round(
            dir === "up"
              ? display.modelProbUpAtCall
              : 100 - display.modelProbUpAtCall,
          )
        : null;
    return (
      <div
        className={badgeStyle(big)}
        style={{
          color: dirColor(dir),
          background: `color-mix(in srgb, ${dirColor(dir)} 14%, transparent)`,
          border: `1px solid color-mix(in srgb, ${dirColor(dir)} 45%, transparent)`,
        }}
        aria-live="off"
      >
        <DirIcon d={dir} size={big ? 26 : 18} />
        <span>
          EDGE: {dir === "up" ? "▲ UP" : "▼ DOWN"}
          {modelSide != null && display.edgeAsk != null
            ? ` — our ${modelSide}% vs ask ${fmtCents(display.edgeAsk)}`
            : ""}
        </span>
        {display.edgeAfterFeesPts != null && (
          <span className="ml-auto font-sans text-xs font-normal opacity-90">
            edge +{display.edgeAfterFeesPts.toFixed(1)} after fees
          </span>
        )}
      </div>
    );
  }
  if (thin != null) {
    const leanDir = a.direction === "down" ? "down" : "up";
    return (
      <div
        className={`rounded-lg font-mono font-bold ${
          big ? "px-4 py-3 text-xl" : "px-3 py-2 text-sm"
        }`}
        style={{
          color: "var(--dim)",
          background: "color-mix(in srgb, var(--dim) 10%, transparent)",
          border:
            "1px dashed color-mix(in srgb, var(--dim) 55%, transparent)",
        }}
        aria-live="off"
      >
        <div className="flex items-center gap-2">
          <TriangleAlert size={big ? 24 : 17} aria-hidden />
          <span>
            Too thin to call — {thin === "spread" ? "wide spread" : "low volume"}
          </span>
        </div>
        <div className="mt-1 font-sans text-xs font-normal opacity-75">
          Lean would be {leanPct}% {leanDir === "up" ? "▲ UP" : "▼ DOWN"},
          but almost nobody is trading this contract, so we make no
          call.
        </div>
      </div>
    );
  }
  // No edge (yet): the lean, plainly labeled as no call.
  const leanDir = a.direction === "down" ? "down" : "up";
  return (
    <div
      className={badgeStyle(big)}
      style={{
        color: "var(--dim)",
        background: "color-mix(in srgb, var(--dim) 8%, transparent)",
        border:
          "1px dashed color-mix(in srgb, var(--dim) 45%, transparent)",
      }}
      aria-live="off"
    >
      <DirIcon d={leanDir} size={big ? 26 : 18} />
      <span>
        {elapsedSec < EDGE_START_ELAPSED_SEC
          ? `Watching — edge checks start at minute 2`
          : "Market looks right — no edge"}
      </span>
      <span className="ml-auto font-sans text-xs font-normal opacity-80">
        lean {leanPct}% {leanDir === "up" ? "▲ UP" : "▼ DOWN"}
        {edgeNow != null && elapsedSec >= EDGE_START_ELAPSED_SEC
          ? ` · gap ${edgeNow.edgeAfterFeesPts.toFixed(1)}`
          : ""}
      </span>
    </div>
  );
}

/**
 * The flip warning, in plain words, whenever flip risk is elevated
 * (40+). Information only — it never creates or cancels a call.
 */
function FlipWarning({ a }: { a: Analysis }) {
  if (!a.ready || a.flipRisk < 40) return null;
  const opp = a.direction === "up" ? "DOWN" : "UP";
  return (
    <p
      className="mt-2 flex items-start gap-1.5 text-sm font-medium"
      style={{ color: WARN }}
    >
      <TriangleAlert size={15} className="mt-0.5 shrink-0" aria-hidden />
      <span>
        Heads up — this could still flip to {opp} before the window
        ends (flip risk {a.flipRisk}).
      </span>
    </p>
  );
}

export function CallArea({
  a,
  big = false,
  display = null,
  hold = null,
  marketTime = null,
  stale = false,
  thin = null,
  receipt = null,
  edgeNow = null,
  delayed = false,
}: {
  a: Analysis;
  big?: boolean;
  display?: ConfirmedCall | null;
  hold?: string | null;
  marketTime?: number | null;
  stale?: boolean;
  thin?: "spread" | "volume" | null;
  receipt?: string | null;
  edgeNow?: EdgeEvaluation | null;
  delayed?: boolean;
}) {
  const nowSec = useNowSec();
  const elapsedSec = nowSec - Math.floor(nowSec / 900) * 900;
  const paused =
    marketTime == null ||
    nowSec - marketTime >
      (delayed ? COMMODITY_TRADING_MAX_AGE_SEC : 180);
  const hasEdge = display?.status === "edge";
  return (
    <>
      <CallBadge
        a={a}
        big={big}
        leanPct={leanDisplayPct(a, nowSec)}
        paused={paused}
        stale={stale}
        thin={thin}
        display={display}
        edgeNow={edgeNow}
        elapsedSec={elapsedSec}
        delayed={delayed}
      />
      {!paused && !stale && <ProbLine a={a} />}
      {!paused && !stale && receipt && (
        <p className="mt-1 text-xs text-[var(--dim)]">{receipt}</p>
      )}
      {paused ? (
        <p className="mt-2 text-xs text-[var(--dim)]">
          The market is closed right now, so there is no lean. It
          wakes up on its own when trading starts again.
        </p>
      ) : stale ? (
        <p className="mt-2 text-sm font-medium" style={{ color: WARN }}>
          The live feed stopped answering, so these numbers are the
          last ones received — not live. No lean and no call until it
          reconnects.
        </p>
      ) : delayed ? (
        <p className="mt-2 text-xs text-[var(--dim)]">
          Commodity price feeds run about 10 minutes behind, so our
          chart read is stale even though Kalshi's probability is
          live. No edge calls on commodities until a real-time feed
          is in place.
        </p>
      ) : hasEdge ? (
        <>
          <p className="mt-2 text-sm text-[var(--dim)]">
            Our model disagreed with the market by more than fees +
            spread + safety
            {display?.edgeElapsedSec != null
              ? ` ${Math.floor(display.edgeElapsedSec / 60)}:${String(display.edgeElapsedSec % 60).padStart(2, "0")} into the window`
              : ""}
            , so this window gets a call — logged as a paper trade at
            the ask. That is disagreement, not proven edge; the
            scoreboard keeps the receipts.
          </p>
          <FlipWarning a={a} />
          {hold && <p className="mt-1.5 text-xs text-[var(--dim)]">{hold}</p>}
        </>
      ) : (
        <>
          <p className="mt-2 text-xs text-[var(--dim)]">
            {elapsedSec < EDGE_START_ELAPSED_SEC
              ? `Edge checks start at minute 2 (in ${fmtCountdown(EDGE_START_ELAPSED_SEC - elapsedSec)}). A call happens only if our number beats the ask by more than fees + spread + safety.`
              : "No call unless our number beats the ask by more than fees + spread + safety. Most windows, the market looks right."}
          </p>
          <FlipWarning a={a} />
        </>
      )}
    </>
  );
}
