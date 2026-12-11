import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  Activity,
  ArrowDown,
  ArrowLeft,
  ArrowUp,
  CircleCheck,
  CircleX,
  Info,
  Minus,
  RefreshCw,
  Repeat,
  TrendingDown,
  TrendingUp,
  TriangleAlert,
} from "lucide-react";
import { fetchMarkets, type MarketData } from "./api";
import { withYesHistory } from "./kalshi";
import { analyze, type Analysis } from "./analysis";
import { CandleChart } from "./CandleChart";
import { Sparkline } from "./Sparkline";
import { DonateButton, Welcome } from "./Welcome";
import {
  accuracyByConfidence,
  holdLine,
  kalshiSignal,
  learningNote,
  liveCandles,
  scorecardLine,
  sharedAccuracy,
  sharedHoldLine,
  sharedScorecardLine,
  useCallLearning,
  useSharedStats,
  type ConfirmedCall,
  type LearningState,
  type SharedStats,
  type StrengthBucket,
} from "./learning";
import {
fmtAgo,
fmtCents,
fmtCountdown,
fmtPct,
fmtPrice,
fmtSigned,
fmtTime,
fmtTimeSec,
} from "./format";

type KalshiData = NonNullable<MarketData["kalshi"]>;

const UP = "var(--up)";
const DOWN = "var(--down)";
const WARN = "var(--warn)";

/**
 * The 3 reasons that decided the call most. The trend engine lists
 * 7–9 reasons; the Yes-price LEVEL note is information only — it
 * never decides the call — so it is left out, and the rest are
 * ranked: Kalshi's movement first, then whether the two clues
 * agree, then the strongest signals from the price chart.
 */
function topReasons(a: Analysis): string[] {
  const rank = (r: string): number => {
    if (
      /Kalshi's Yes price (rose|fell|has hardly moved)/.test(r) ||
      /first price of this 15 minutes/.test(r) ||
      /no live Kalshi price/.test(r)
    )
      return 0;
    if (/Both clues agree|two clues disagree/.test(r)) return 1;
    if (/trend line/.test(r)) return 2;
    if (/in the last hour/.test(r)) return 3;
    if (/push score is/.test(r)) return 4;
    if (/push behind the trend/.test(r)) return 5;
    if (/last 8 candles/.test(r)) return 6;
    return 99;
  };
  return a.reasons
    .map((r, i) => ({ r, rank: rank(r), i }))
    .filter((x) => x.rank < 99)
    .sort((x, y) => x.rank - y.rank || x.i - y.i)
    .slice(0, 3)
    .map((x) => x.r);
}

/** Ticks once per second so countdowns, ages and the live candle re-render. */
function useNowSec(): number {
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

function dirColor(d: Analysis["direction"]): string {
  return d === "up" ? UP : d === "down" ? DOWN : "var(--dim)";
}

function DirIcon({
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

/**
 * Seconds until the call is made for the current window, or null when
 * the call is live. The call is held until five minutes into the
 * 15-minute window so the market can settle and pick a lane; before
 * that the badge shows the waiting countdown instead of a call.
 */
function callWaitSec(nowSec: number): number | null {
  const elapsed = nowSec - Math.floor(nowSec / 900) * 900;
  return elapsed < 300 ? 300 - elapsed : null;
}

function CallBadge({
  a,
  big = false,
  callInSec = null,
  dir = null,
}: {
  a: Analysis;
  big?: boolean;
  callInSec?: number | null;
  /**
   * The confirmed (displayed) call direction, from on-device
   * learning. Once a call is live, the badge shows this — it only
   * changes after the new direction shows up on 2 polls in a row —
   * instead of the raw direction, which can flip on one wobbly
   * reading. Null before the call goes live, when the badge shows
   * the ANALYZING countdown instead.
   */
  dir?: "up" | "down" | null;
}) {
  if (a.ready && callInSec != null) {
    return (
      <div
        className={`flex items-center gap-2 rounded-lg font-mono font-bold transition-colors duration-500 ${
          big ? "px-4 py-3 text-xl" : "px-3 py-2 text-sm"
        }`}
        style={{
          color: "var(--dim)",
          background: "color-mix(in srgb, var(--dim) 10%, transparent)",
          border: "1px dashed color-mix(in srgb, var(--dim) 45%, transparent)",
        }}
        aria-live="off"
      >
        <Activity size={big ? 24 : 17} aria-hidden />
        <span>ANALYZING — CALL IN {fmtCountdown(callInSec)}</span>
        <span className="ml-auto hidden font-sans text-xs font-normal sm:inline">
          giving the market time to pick a direction
        </span>
      </div>
    );
  }
  const label = !a.ready
    ? "ANALYZING…"
    : (dir ?? a.direction) === "up"
      ? "CALL: UP"
      : "CALL: DOWN";
  const shownDir = dir ?? a.direction;
  return (
    <div
      className={`flex items-center gap-2 rounded-lg font-mono font-bold transition-colors duration-500 ${
        big ? "px-4 py-3 text-xl" : "px-3 py-2 text-sm"
      }`}
      style={{
        color: dirColor(shownDir),
        background: `color-mix(in srgb, ${dirColor(shownDir)} 14%, transparent)`,
        border: `1px solid color-mix(in srgb, ${dirColor(shownDir)} 45%, transparent)`,
      }}
    >
      <DirIcon d={shownDir} size={big ? 26 : 18} />
      <span>{label}</span>
      {a.ready && (
        <span className="ml-auto font-semibold opacity-90">
          {a.confidence}% sure · {a.strengthLabel}
        </span>
      )}
    </div>
  );
}

/**
 * The flip warning, in plain words. The card gives ONE call; this line
 * only says how steady that call is — "the call is UP, but watch out,
 * it might flip to DOWN". It never offers a second direction to take:
 * the opposite direction is named only as the thing that might happen,
 * not as an alternative call. Renders nothing when the call looks
 * steady.
 */
function FlipWarning({
  a,
  nowSec,
  display = null,
}: {
  a: Analysis;
  nowSec: number;
  /**
   * The confirmed (displayed) call, from on-device learning. The
   * just-flipped warning only shows after a CONFIRMED flip — one
   * that held for 2 polls in a row — and only for 5 minutes after
   * it, so "just flipped" never goes stale.
   */
  display?: ConfirmedCall | null;
}) {
  if (!a.ready) return null;
  const effDir = display?.direction ?? a.direction;
  if (
    display &&
    display.flipFrom != null &&
    display.flipAt != null &&
    display.direction != null &&
    display.flipFrom !== display.direction &&
    nowSec - display.flipAt < 300
  ) {
    return (
      <p
        className="mt-2 flex items-start gap-1.5 text-sm font-medium"
        style={{ color: WARN }}
      >
        <TriangleAlert size={15} className="mt-0.5 shrink-0" aria-hidden />
        <span>
          Careful — the call just flipped from{" "}
          {display.flipFrom === "up" ? "UP" : "DOWN"} to{" "}
          {display.direction === "up" ? "UP" : "DOWN"}{" "}
          {fmtAgo(display.flipAt, nowSec)}. Let it settle before you
          trust it.
        </span>
      </p>
    );
  }
  if (a.flipRisk >= 40) {
    const opp = effDir === "up" ? "DOWN" : "UP";
    return (
      <p
        className="mt-2 flex items-start gap-1.5 text-sm font-medium"
        style={{ color: WARN }}
      >
        <TriangleAlert size={15} className="mt-0.5 shrink-0" aria-hidden />
        <span>
          Heads up — this call is not locked in. It could flip to {opp}{" "}
          soon, so keep watching it.
        </span>
      </p>
    );
  }
  return null;
}

/**
 * The call block under each card and at the top of the detail view:
 * the badge itself, then either the "still watching" note (first five
 * minutes) or the flip warning. It owns its own one-second clock so
 * the countdown ticks without re-rendering the whole card — the card
 * around it only re-renders when fresh market data arrives.
 */
function CallArea({
  a,
  big = false,
  display = null,
  hold = null,
}: {
  a: Analysis;
  big?: boolean;
  /** The confirmed (displayed) call, from on-device learning. */
  display?: ConfirmedCall | null;
  /**
   * The learned hold line for this market ("Calls like this one
   * have held 8 times out of 10.") or the still-learning note.
   * Null until the device has seen any finished windows.
   */
  hold?: string | null;
}) {
  const nowSec = useNowSec();
  const waitSec = a.ready ? callWaitSec(nowSec) : null;
  const live = waitSec == null;
  return (
    <>
      <CallBadge
        a={a}
        big={big}
        callInSec={waitSec}
        dir={live ? (display?.direction ?? null) : null}
      />
      {waitSec != null ? (
        <WaitingNote a={a} callInSec={waitSec} />
      ) : (
        <>
          <FlipWarning a={a} nowSec={nowSec} display={display} />
          {hold && (
            <p className="mt-1.5 text-xs text-[var(--dim)]">{hold}</p>
          )}
        </>
      )}
    </>
  );
}

/**
 * While the call is held for the first five minutes, show what is
 * being collected so far — the Kalshi Yes movement and the underlying
 * trend lean — clearly labeled as readings, not a call.
 */
function WaitingNote({ a, callInSec }: { a: Analysis; callInSec: number }) {
  if (!a.ready) return null;
  const trendWord = a.underlyingDirection === "up" ? "UP" : "DOWN";
  const kalshiTxt =
    a.kalshiYesPrice == null
      ? "no Kalshi price yet this window"
      : a.kalshiYesChange != null && Math.abs(a.kalshiYesChange) >= 0.5
        ? `Kalshi Yes ${fmtCents(a.kalshiYesStart)} → ${fmtCents(a.kalshiYesPrice)} (${a.kalshiYesChange >= 0 ? "+" : "−"}${fmtCents(Math.abs(a.kalshiYesChange))}, ${a.kalshiYesChange >= 0 ? "rising" : "falling"})`
        : `Kalshi Yes ${fmtCents(a.kalshiYesPrice)}, flat so far`;
  return (
    <p className="mt-2 text-xs text-[var(--dim)]">
      Collecting the first 5 minutes — call in {fmtCountdown(callInSec)}.
      So far, not a call yet: {kalshiTxt} · 15-min trend leans {trendWord}{" "}
      so far.
    </p>
  );
}

function Meter({ value, color }: { value: number; color: string }) {
  return (
    <div
      className="h-2.5 w-full overflow-hidden rounded-full"
      style={{ background: "var(--border)" }}
      role="progressbar"
      aria-valuenow={Math.round(value)}
      aria-valuemin={0}
      aria-valuemax={100}
    >
      <div
        className="h-full rounded-full transition-all duration-500"
        style={{ width: `${Math.max(0, Math.min(100, value))}%`, background: color }}
      />
    </div>
  );
}

/**
 * The live market clock: a big countdown to the close of the current
 * 15-minute candle plus the next candle's open time. All markets share
 * quarter-hour boundaries, so one clock serves the whole dashboard; it
 * restarts on its own every 15 minutes because it is derived from the
 * ticking clock. Paused markets get no countdown — they are listed with
 * the next candle's open time instead.
 */
function MarketClock({
  markets,
  nowSec,
}: {
  markets: MarketData[];
  nowSec: number;
}) {
  const boundary = (Math.floor(nowSec / 900) + 1) * 900;
  const closesIn = boundary - nowSec;
  const elapsedPct = ((900 - closesIn) / 900) * 100;
  const paused = markets.filter(
    (m) => m.marketTime == null || nowSec - m.marketTime > 180,
  );
  return (
    <section
      aria-label="Live market clock"
      className="mb-3 rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] px-4 py-3"
    >
      <div className="flex flex-wrap items-end justify-between gap-x-6 gap-y-2">
        <div>
          <div className="font-mono text-xs font-semibold tracking-wide text-[var(--dim)]">
            CURRENT 15-MIN CANDLE CLOSES IN
          </div>
          <div
            className="font-mono text-4xl font-bold tabular-nums text-[var(--text)]"
            aria-live="off"
          >
            {fmtCountdown(closesIn)}
          </div>
        </div>
        <div className="text-right">
          <div className="font-mono text-xs font-semibold tracking-wide text-[var(--dim)]">
            NEXT CANDLE OPENS
          </div>
          <div className="font-mono text-xl font-semibold text-[var(--text)]">
            {fmtTimeSec(boundary)}
          </div>
        </div>
      </div>
      <div
        className="mt-2.5 h-1.5 w-full overflow-hidden rounded-full"
        style={{ background: "var(--border)" }}
        role="progressbar"
        aria-label="Time elapsed in the current candle"
        aria-valuenow={Math.round(elapsedPct)}
        aria-valuemin={0}
        aria-valuemax={100}
      >
        <div
          className="h-full rounded-full transition-[width] duration-1000 ease-linear"
          style={{ width: `${elapsedPct}%`, background: "var(--accent)" }}
        />
      </div>
      {paused.length > 0 && (
        <p className="mt-2.5 border-t border-[var(--border)] pt-2 text-sm text-[var(--warn)]">
          Paused: {paused.map((m) => m.name).join(", ")} — next candle opens{" "}
          {fmtTime(boundary)}
        </p>
      )}
    </section>
  );
}

/** Owns its own one-second clock so the LIVE/PAUSED state stays honest
 *  without re-rendering the card around it. */
function FeedChip({ m }: { m: MarketData }) {
  const nowSec = useNowSec();
  const age = m.marketTime != null ? nowSec - m.marketTime : Infinity;
  if (age <= 180) {
    return (
      <span className="inline-flex items-center gap-1.5 font-mono text-xs font-bold text-[var(--up)]">
        <span className="live-dot inline-block h-2 w-2 rounded-full bg-[var(--up)]" />
        LIVE
      </span>
    );
  }
  return (
    <span className="font-mono text-xs text-[var(--warn)]">
      PAUSED · last trade {fmtTime(m.marketTime)}
    </span>
  );
}

/** Colored tile with the market's short code, like the reference screenshots. */
function MarketTile({
  code,
  accent,
  size = 42,
}: {
  code: string;
  accent: string;
  size?: number;
}) {
  return (
    <span
      className="flex shrink-0 items-center justify-center rounded-[10px] font-mono font-extrabold"
      style={{
        width: size,
        height: size,
        fontSize: code.length > 3 ? 10.5 : 12.5,
        letterSpacing: "-0.02em",
        color: accent,
        background: `color-mix(in srgb, ${accent} 20%, var(--surface-2))`,
        border: `1px solid color-mix(in srgb, ${accent} 42%, transparent)`,
      }}
      aria-hidden
    >
      {code}
    </span>
  );
}

/**
 * The two percentage pills, model version — used only when there is no
 * live Kalshi contract to take the odds from: the model's implied odds
 * that the current 15-minute candle closes up vs down, derived from
 * the trend score so the pair always sums to 100. The side the call
 * favors is filled, the other stays an outline. When a Kalshi contract
 * is live, KalshiPills renders Kalshi's own Yes price instead.
 */
function PctPills({
  a,
  favor = null,
}: {
  a: Analysis;
  /**
   * The side the displayed call favors. Defaults to the raw call
   * direction; pass the confirmed direction so the filled pill
   * always matches the call on the card.
   */
  favor?: "up" | "down" | null;
}) {
  const fav = favor ?? a.direction;
  const upPct = a.ready
    ? Math.max(1, Math.min(99, Math.round(50 + a.score * 50)))
    : 50;
  const downPct = 100 - upPct;
  const pill = (pct: number, filled: boolean, color: string, label: string) => (
    <span
      className="flex-1 rounded-full py-1.5 text-center font-mono text-sm font-bold transition-all duration-700"
      style={
        filled
          ? { background: color, color: "#0a0e14" }
          : {
              color,
              border: `1px solid color-mix(in srgb, ${color} 45%, transparent)`,
            }
      }
      aria-label={`${label} ${pct}%`}
    >
      {pct}%
    </span>
  );
  return (
    <div className="flex gap-2">
      {pill(upPct, a.ready && fav === "up", UP, "Chance this candle closes up:")}
      {pill(downPct, a.ready && fav === "down", DOWN, "Chance this candle closes down:")}
    </div>
  );
}

/**
 * The Kalshi odds pills: the live Yes price of the matching Kalshi
 * 15-minute contract as the up percentage, and 100 − Yes as the down
 * percentage — Kalshi's own numbers, not the model's. The side at or
 * above 50¢ is filled. These pills are the Yes LEVEL shown as odds —
 * information only; the CALL follows the Yes price's movement, never
 * this level.
 */
function KalshiPills({ k }: { k: KalshiData }) {
  if (k.yesPrice == null) return null;
  const upPct = Math.max(0, Math.min(100, Math.round(k.yesPrice)));
  const downPct = 100 - upPct;
  const pill = (pct: number, filled: boolean, color: string, label: string) => (
    <span
      className="flex-1 rounded-full py-1.5 text-center font-mono text-sm font-bold transition-all duration-700"
      style={
        filled
          ? { background: color, color: "#0a0e14" }
          : {
              color,
              border: `1px solid color-mix(in srgb, ${color} 45%, transparent)`,
            }
      }
      aria-label={`${label} ${pct}%`}
    >
      {pct}%
    </span>
  );
  return (
    <div>
      <div className="flex gap-2">
        {pill(upPct, upPct >= 50, UP, "Kalshi chance this window closes up:")}
        {pill(downPct, downPct > 50, DOWN, "Kalshi chance this window closes down:")}
      </div>
      <div className="mt-1 text-right font-mono text-[11px] text-[var(--dim)]">
        Kalshi live odds{k.stale ? " · last received" : ""}
      </div>
    </div>
  );
}

/**
 * The Kalshi line on each card: just the facts, in plain words — the
 * live Yes price, whether it rose or fell since this 15 minutes began,
 * and Kalshi's target with the live price measured against it. It
 * never states a direction of its own: the card's one direction is
 * the CALL below. When there is no matching contract, the line says
 * so instead of showing a Kalshi price.
 */
function KalshiLine({ m }: { m: MarketData }) {
  const k = m.kalshi;
  if (!k) {
    return (
      <p className="mt-2.5 text-sm text-[var(--dim)]">
        <span className="font-semibold text-[var(--text)]">Kalshi:</span>{" "}
        {m.kalshiError ??
          "no bet is open for this market right now."}
      </p>
    );
  }
  const kMove =
    m.price != null && k.targetPrice != null ? m.price - k.targetPrice : null;
  const yc = k.yesChange;
  const moved = yc != null && Math.abs(yc) >= 0.5;
  return (
    <div className="mt-2.5 text-sm">
      <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
        <span className="text-[var(--dim)]">Kalshi Yes</span>
        <span className="font-mono text-base font-bold text-[var(--text)]">
          {fmtCents(k.yesPrice)}
        </span>
        {moved && yc != null && (
          <span
            className="font-mono text-xs font-semibold transition-colors duration-500"
            style={{ color: yc >= 0 ? UP : DOWN }}
          >
            {yc >= 0 ? "up" : "down"} {fmtCents(Math.abs(yc))} since this
            15 min began
          </span>
        )}
        {!moved && k.yesPrice != null && (
          <span className="text-xs text-[var(--dim)]">
            has not moved yet this 15 min
          </span>
        )}
        {k.stale && (
          <span className="text-xs text-[var(--warn)]">
            showing the last numbers received
          </span>
        )}
      </div>
      <div className="mt-0.5 font-mono text-xs text-[var(--dim)]">
        Kalshi target ${fmtPrice(m.symbol, k.targetPrice)}
        {kMove != null && (
          <>
            {" · "}
            the price is{" "}
            <span
              className="font-semibold transition-colors duration-500"
              style={{ color: kMove >= 0 ? UP : DOWN }}
            >
              {kMove >= 0 ? "above" : "below"} it by $
              {fmtPrice(m.symbol, Math.abs(kMove))}
            </span>
          </>
        )}
      </div>
      {m.kalshiError && (
        <p className="mt-1 text-xs text-[var(--warn)]">{m.kalshiError}</p>
      )}
    </div>
  );
}

/**
 * The Kalshi panel in the detail view, in plain words: what a Yes
 * ticket costs, what it pays, what Kalshi's target is, and how the
 * Yes price has moved this 15 minutes. This is also the one place
 * where a disagreement between Kalshi and the price chart is
 * explained — in calm, plain sentences, with the call itself staying
 * the single direction stated at the top of the page.
 */
function KalshiPanel({ m, a }: { m: MarketData; a: Analysis }) {
  const k = m.kalshi;
  return (
    <section
      aria-label="Kalshi 15-minute contract"
      className="mt-3 rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] p-4"
    >
      <h3 className="flex flex-wrap items-center gap-2 text-base font-bold text-[var(--text)]">
        Kalshi — the bet you can place
        {k && (
          <span className="inline-flex items-center gap-1.5 font-mono text-xs font-bold text-[var(--up)]">
            <span className="live-dot inline-block h-1.5 w-1.5 rounded-full bg-[var(--up)]" />
            LIVE
          </span>
        )}
        {k && (
          <span className="font-mono text-xs font-normal text-[var(--dim)]">
            {k.ticker}
          </span>
        )}
      </h3>
      {!k ? (
        <p className="mt-2 text-sm text-[var(--dim)]">
          {m.kalshiError ??
            "No Kalshi bet is open for this market right now. Kalshi opens one bet per 15 minutes, and none is open for this 15 minutes."}
        </p>
      ) : (
        <KalshiPanelBody m={m} k={k} a={a} />
      )}
    </section>
  );
}

function KalshiPanelBody({
  m,
  k,
  a,
}: {
  m: MarketData;
  k: KalshiData;
  a: Analysis;
}) {
  const kMove =
    m.price != null && k.targetPrice != null ? m.price - k.targetPrice : null;
  const priceDir =
    kMove == null || kMove === 0 ? null : kMove > 0 ? "up" : "down";
  const disagreePrice =
    k.direction != null && priceDir != null && k.direction !== priceDir;
  // The call follows Kalshi when the two clues disagree, so the
  // comparison that matters here is Kalshi vs the price chart.
  const disagreeCall = a.ready && a.kalshiAgrees === false;
  const yc = k.yesChange;
  const moved = yc != null && Math.abs(yc) >= 0.5;
  return (
    <>
      <div className="mt-2 flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <span className="font-mono text-3xl font-bold text-[var(--text)]">
          Yes {fmtCents(k.yesPrice)}
        </span>
        <span className="font-mono text-xs text-[var(--dim)]">
          this bet runs {fmtTime(k.openTime)} – {fmtTimeSec(k.closeTime)}
        </span>
      </div>
      <p className="mt-1.5 text-sm text-[var(--text)]">
        A Yes ticket costs {fmtCents(k.yesPrice)} right now. If the price
        ends this 15 minutes above Kalshi's target, the ticket pays $1.
        If it ends below, the ticket pays $0.
      </p>
      {k.yesPrice != null &&
        (moved && yc != null ? (
          <p className="mt-1 text-sm text-[var(--dim)]">
            When this 15 minutes began, a Yes ticket cost{" "}
            {fmtCents(k.yesStart)}. It costs {fmtCents(k.yesPrice)} now —{" "}
            {yc >= 0 ? "up" : "down"} {fmtCents(Math.abs(yc))}. A{" "}
            {yc >= 0 ? "rising" : "falling"} Yes price points{" "}
            {yc >= 0 ? "UP" : "DOWN"}.
          </p>
        ) : (
          <p className="mt-1 text-sm text-[var(--dim)]">
            The Yes price has not moved yet this 15 minutes, so Kalshi is
            not pointing either way. The call uses the price chart until
            the Yes price starts to move.
          </p>
        ))}

      {disagreePrice && (
        <p className="mt-2 rounded-lg bg-[var(--surface-2)] px-3 py-2 text-sm text-[var(--text)]">
          One odd thing to know: the live price is{" "}
          {priceDir === "up" ? "above" : "below"} Kalshi's target right
          now, but the Yes price is{" "}
          {k.direction === "up" ? "rising" : "falling"} this 15 minutes.
          The call follows the Yes price's movement, not which side of
          the target the price is on at this second.
        </p>
      )}
      {disagreeCall && (
        <p className="mt-2 rounded-lg bg-[var(--surface-2)] px-3 py-2 text-sm text-[var(--text)]">
          Two clues disagree right now. Kalshi points{" "}
          {a.kalshiDirection === "up" ? "UP" : "DOWN"} (Yes{" "}
          {fmtCents(k.yesPrice)}
          {moved && yc != null
            ? `, ${yc >= 0 ? "up" : "down"} ${fmtCents(Math.abs(yc))} this 15 minutes`
            : ""}
          ), but the price chart on its own points{" "}
          {a.underlyingDirection === "up" ? "UP" : "DOWN"}. When that
          happens, the call follows Kalshi, because Kalshi is the market
          you trade. The call stays{" "}
          {a.direction === "up" ? "UP" : "DOWN"}.
        </p>
      )}
      {!disagreePrice && !disagreeCall && k.direction && (
        <p className="mt-2 text-sm text-[var(--dim)]">
          Everything points the same way right now: Kalshi, the live
          price and the call all say {k.direction === "up" ? "UP" : "DOWN"}.
          That makes the call stronger.
        </p>
      )}

      <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-3">
        <StatCell
          label="Kalshi's target"
          value={`$${fmtPrice(m.symbol, k.targetPrice)}`}
          hint="The price to beat. End above it and Yes wins."
        />
        <StatCell
          label="Price vs that target"
          value={kMove != null ? fmtSigned(m.symbol, kMove) : "—"}
          color={kMove != null ? (kMove >= 0 ? UP : DOWN) : undefined}
          hint="How far the live price is from Kalshi's target right now."
        />
        <StatCell
          label="Yes buy / sell price"
          value={`${fmtCents(k.yesBid)} / ${fmtCents(k.yesAsk)}`}
          hint="Sell a Yes ticket and you get the first price. Buy one and you pay the second."
        />
        <StatCell
          label="Yes price at the start"
          value={fmtCents(k.yesStart)}
          hint="What a Yes ticket cost when this 15 minutes began."
        />
        <StatCell
          label="Yes price move"
          value={
            yc != null
              ? `${yc >= 0 ? "+" : "−"}${fmtCents(Math.abs(yc))}${k.yesTrend === "up" ? " · rising" : k.yesTrend === "down" ? " · falling" : " · flat"}`
              : "—"
          }
          color={
            k.yesTrend === "up"
              ? UP
              : k.yesTrend === "down"
                ? DOWN
                : undefined
          }
          hint="How much the Yes price moved in this 15 minutes, and which way."
        />
        <StatCell
          label="Price chart on its own"
          value={
            a.ready
              ? `${a.underlyingDirection === "up" ? "UP" : "DOWN"} · ${a.underlyingConfidence}% sure`
              : "—"
          }
          color={
            a.ready
              ? a.underlyingDirection === "up"
                ? UP
                : DOWN
              : undefined
          }
          hint="What the 15-minute candles say, without looking at Kalshi."
        />
        <StatCell
          label="Tickets traded"
          value={
            k.volume != null
              ? `${Math.round(k.volume).toLocaleString("en-US")}`
              : "—"
          }
          hint="How many tickets changed hands in this 15 minutes. More means more people are betting."
        />
        <StatCell
          label="This bet ends at"
          value={fmtTimeSec(k.closeTime)}
          hint="When this 15 minutes finishes and Kalshi pays the winners."
        />
        <StatCell
          label="Kalshi numbers"
          value={k.stale ? "Last received" : "Live"}
          color={k.stale ? WARN : UP}
          hint={
            k.stale
              ? "The Kalshi feed stopped answering, so these are the last numbers we got."
              : "These Kalshi numbers are live right now."
          }
        />
      </div>
      {m.kalshiError && (
        <p className="mt-2 text-sm text-[var(--warn)]">{m.kalshiError}</p>
      )}
      <p className="mt-2 text-sm text-[var(--dim)]">
        Kalshi uses its own price to decide the winner, so its target
        can be a little different from the chart's starting price. The
        move above uses Kalshi's target, with the live price from the
        same feed as the chart.
      </p>
    </>
  );
}

/**
 * The card's bottom line: the live price and the time left in this
 * 15 minutes. It owns its own one-second clock so the countdown
 * ticks without re-rendering the card around it.
 */
function CardFooter({ m }: { m: MarketData }) {
  const nowSec = useNowSec();
  const feedAge = m.marketTime != null ? nowSec - m.marketTime : Infinity;
  const closesIn =
    feedAge <= 180 ? (Math.floor(nowSec / 900) + 1) * 900 - nowSec : null;
  return (
    <div className="mt-3 flex items-center justify-between font-mono text-xs text-[var(--dim)]">
      <span>live ${fmtPrice(m.symbol, m.price)}</span>
      {closesIn != null ? (
        <span>this 15 min ends in {fmtCountdown(closesIn)}</span>
      ) : (
        <span>last trade {fmtTime(m.marketTime)}</span>
      )}
    </div>
  );
}

/**
 * One market card, in the calm look of the reference screenshots:
 * coin tile + name, Target, the move with its arrow, the Kalshi line,
 * a simple price line, the two percentage pills, and the one call.
 * Memoized on the market row: React Query keeps the row's identity
 * when a refresh changes nothing in it, so only cards whose numbers
 * actually moved re-render on each 10-second refresh.
 */
const MarketCard = memo(function MarketCard({
  m,
  onSelect,
  display = null,
  hold = null,
}: {
  m: MarketData;
  onSelect: (symbol: string) => void;
  /** The confirmed (displayed) call, from on-device learning. */
  display?: ConfirmedCall | null;
  /** The learned hold line for this market, or the still-learning note. */
  hold?: string | null;
}) {
  const candles = useMemo(() => liveCandles(m), [m]);
  const a = useMemo(
    () => analyze(candles, kalshiSignal(m)),
    [candles, m],
  );

  // The target is the open of the current forming candle — the price this
  // 15-minute window has to beat — and the move is live price vs target.
  const lastCandle = candles[candles.length - 1];
  const target = lastCandle?.o ?? null;
  const move =
    m.price != null && target != null ? m.price - target : null;
  const moveUp = (move ?? 0) >= 0;

  return (
    <button
      type="button"
      onClick={() => onSelect(m.symbol)}
      aria-label={`Open ${m.name} detail and flip analysis`}
      className="block w-full rounded-3xl border border-[var(--border)] bg-[var(--surface)] p-4 text-left transition-colors active:bg-[var(--surface-2)]"
    >
      <div className="flex items-center gap-2.5">
        <MarketTile code={m.code} accent={m.accent} />
        <span className="min-w-0 flex-1 truncate text-base font-bold text-[var(--text)]">
          {m.name} <span className="whitespace-nowrap">15 min</span>
        </span>
        <FeedChip m={m} />
      </div>

      {m.error && candles.length === 0 ? (
        <p className="py-6 text-sm text-[var(--dim)]">{m.error}</p>
      ) : (
        <>
          <div className="mt-3 text-lg font-semibold text-[var(--text)]">
            Target{" "}
            <span className="font-mono">${fmtPrice(m.symbol, target)}</span>
          </div>

          {move != null ? (
            <div
              className="mt-1 flex items-center gap-1.5 font-mono text-sm font-semibold transition-colors duration-500"
              style={{ color: moveUp ? UP : DOWN }}
            >
              <span
                className="inline-flex h-5 w-5 items-center justify-center rounded transition-colors duration-500"
                style={{
                  background: `color-mix(in srgb, ${moveUp ? UP : DOWN} 18%, transparent)`,
                }}
                aria-hidden
              >
                {moveUp ? <ArrowUp size={13} /> : <ArrowDown size={13} />}
              </span>
              {fmtSigned(m.symbol, move)}
              <span className="font-sans text-xs font-normal text-[var(--dim)]">
                vs target this 15 min
              </span>
            </div>
          ) : (
            <div className="mt-1 font-mono text-sm text-[var(--dim)]">—</div>
          )}

          <KalshiLine m={m} />

          <div className="mt-1.5">
            <Sparkline candles={candles.slice(-40)} color={m.accent} />
          </div>

          <div className="mt-2">
            {m.kalshi?.yesPrice != null ? (
              <KalshiPills k={m.kalshi} />
            ) : (
              <>
                <PctPills a={a} favor={display?.direction ?? null} />
                <div className="mt-1 text-right font-mono text-[11px] text-[var(--dim)]">
                  Our best guess — no Kalshi price right now
                </div>
              </>
            )}
          </div>

          <div className="mt-3">
            <CallArea a={a} display={display} hold={hold} />
          </div>

          <CardFooter m={m} />
          {m.stale && (
            <p className="mt-1 text-xs text-[var(--warn)]">{m.error}</p>
          )}
        </>
      )}
    </button>
  );
});

function StatCell({
  label,
  value,
  color,
  hint,
}: {
  label: string;
  value: string;
  color?: string;
  hint?: string;
}) {
  return (
    <div className="rounded-lg bg-[var(--surface-2)] px-3 py-2">
      <div className="text-xs text-[var(--dim)]">{label}</div>
      <div
        className="font-mono text-base font-semibold"
        style={{ color: color ?? "var(--text)" }}
      >
        {value}
      </div>
      {hint && (
        <div className="mt-0.5 text-xs leading-snug text-[var(--dim)]">
          {hint}
        </div>
      )}
    </div>
  );
}

function SignalList({
  signals,
  hitMeans,
}: {
  signals: Analysis["flipFactors"];
  hitMeans: "warn" | "good";
}) {
  return (
    <ul className="space-y-2.5">
      {signals.map((s) => (
        <li key={s.label} className="flex gap-2.5">
          {s.hit ? (
            <CircleCheck
              size={18}
              className="mt-0.5 shrink-0"
              style={{
                color: hitMeans === "warn" ? WARN : UP,
              }}
              aria-hidden
            />
          ) : (
            <CircleX
              size={18}
              className="mt-0.5 shrink-0 text-[var(--dim)]"
              aria-hidden
            />
          )}
          <div>
            <div className="text-sm font-semibold text-[var(--text)]">
              {s.label}
              <span className="ml-2 font-mono text-xs text-[var(--dim)]">
                {s.hit ? "YES" : "NO"}
              </span>
            </div>
            <div className="text-sm text-[var(--dim)]">{s.detail}</div>
          </div>
        </li>
      ))}
    </ul>
  );
}

function MarketDetail({
  m,
  onBack,
  display = null,
  hold = null,
  learning,
  shared = null,
}: {
  m: MarketData;
  onBack: () => void;
  /** The confirmed (displayed) call, from on-device learning. */
  display?: ConfirmedCall | null;
  /** The learned hold line for this market, or the still-learning note. */
  hold?: string | null;
  /** The on-device outcome log, for the accuracy notes. */
  learning: LearningState;
  /** The shared aggregates, when the server has any — preferred. */
  shared?: SharedStats | null;
}) {
  const nowSec = useNowSec();
  const candles = useMemo(() => liveCandles(m), [m]);
  const a = useMemo(
    () => analyze(candles, kalshiSignal(m)),
    [candles, m],
  );
  const waitSec = callWaitSec(nowSec);
  const feedAge = m.marketTime != null ? nowSec - m.marketTime : Infinity;
  const closesIn =
    feedAge <= 180 ? (Math.floor(nowSec / 900) + 1) * 900 - nowSec : null;
  const dayUp = (m.dayChangePct ?? 0) >= 0;
  const lastCandle = candles[candles.length - 1];
  const effDir = waitSec == null ? (display?.direction ?? a.direction) : a.direction;
  const target = lastCandle?.o ?? null;
  const move =
    m.price != null && target != null ? m.price - target : null;

  return (
    <div className="pb-8">
      <button
        type="button"
        onClick={onBack}
        aria-label="Back to all markets"
        className="mb-3 inline-flex items-center gap-1.5 rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-sm font-semibold text-[var(--text)]"
      >
        <ArrowLeft size={16} aria-hidden /> All markets
      </button>

      <div className="flex items-center gap-2.5">
        <MarketTile code={m.code} accent={m.accent} size={46} />
        <h2 className="min-w-0 flex-1 text-xl font-bold text-[var(--text)]">
          {m.name} 15 min{" "}
          <span className="font-mono text-sm font-normal text-[var(--dim)]">
            {m.code}
            {m.exchange ? ` · ${m.exchange}` : ""}
          </span>
        </h2>
        <FeedChip m={m} />
      </div>

      <div className="mt-2 flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <span className="font-mono text-4xl font-bold text-[var(--text)]">
          ${fmtPrice(m.symbol, m.price)}
        </span>
        <span
          className="font-mono text-base font-semibold"
          style={{ color: dayUp ? UP : DOWN }}
        >
          {fmtPct(m.dayChangePct)} today
        </span>
        {closesIn != null ? (
          <span className="font-mono text-xs text-[var(--dim)]">
            this 15 minutes ends in {fmtCountdown(closesIn)}
          </span>
        ) : (
          <span className="font-mono text-xs text-[var(--warn)]">
            feed paused · last trade {fmtTimeSec(m.marketTime)} · next 15
            minutes starts {fmtTime((Math.floor(nowSec / 900) + 1) * 900)}
          </span>
        )}
      </div>
      <p className="mt-1 text-sm text-[var(--dim)]">
        This is the price right now. It updates every 10 seconds. The
        "today" number is how much it moved since yesterday's close.
      </p>

      <div className="mt-2 flex flex-wrap items-baseline gap-x-2 font-mono text-sm text-[var(--dim)]">
        <span>
          Target (the price when this 15 minutes started){" "}
          <span className="font-semibold text-[var(--text)]">
            ${fmtPrice(m.symbol, target)}
          </span>
        </span>
        {move != null && (
          <span
            className="inline-flex items-center gap-1 font-semibold"
            style={{ color: move >= 0 ? UP : DOWN }}
          >
            {move >= 0 ? (
              <ArrowUp size={13} aria-hidden />
            ) : (
              <ArrowDown size={13} aria-hidden />
            )}
            {fmtSigned(m.symbol, move)} vs target
          </span>
        )}
      </div>
      <p className="mt-1 text-sm text-[var(--dim)]">
        If the price ends this 15 minutes above the target, UP wins.
        Below it, DOWN wins.
      </p>

      {m.stale && (
        <p className="mt-2 rounded-lg border border-[var(--warn)] px-3 py-2 text-sm text-[var(--warn)]">
          {m.error} Last data received{" "}
          {m.asOf ? fmtTimeSec(Date.parse(m.asOf) / 1000) : "—"}.
        </p>
      )}

      <div className="mt-3">
        <CallArea a={a} big display={display} hold={hold} />
      </div>
      <div className="mt-2">
        {m.kalshi?.yesPrice != null ? (
          <>
            <KalshiPills k={m.kalshi} />
            <p className="mt-1 text-sm text-[var(--dim)]">
              These are Kalshi's odds. Green is the chance this 15
              minutes ends UP, red is the chance it ends DOWN.
            </p>
          </>
        ) : (
          <>
            <PctPills a={a} favor={display?.direction ?? null} />
            <p className="mt-1 text-sm text-[var(--dim)]">
              Kalshi has no live price right now, so these odds are our
              best guess from the price chart. Green is the chance this
              15 minutes ends UP, red is the chance it ends DOWN.
            </p>
          </>
        )}
      </div>

      <div className="mt-3 rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] p-2">
        <CandleChart
          symbol={m.symbol}
          candles={candles.slice(-96)}
          height={560}
          showVolume
          showEma
          showTimeAxis
          interactive
        />
        <div className="flex gap-4 px-2 pb-1 font-mono text-xs text-[var(--dim)]">
          <span>
            <span style={{ color: WARN }}>—</span> fast trend line
          </span>
          <span>
            <span style={{ color: "#5ea8ff" }}>—</span> slow trend line
          </span>
          <span>15-minute candles</span>
        </div>
      </div>

      <KalshiPanel m={m} a={a} />

      <section
        aria-label="Why this call"
        className="mt-4 rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] p-4"
      >
        <h3 className="flex items-center gap-2 text-base font-bold text-[var(--text)]">
          <Activity size={17} aria-hidden /> Why the call is{" "}
          {a.ready ? (effDir === "up" ? "UP" : "DOWN") : "coming"}
        </h3>
        {a.ready && waitSec != null && (
          <p className="mt-2 text-sm text-[var(--dim)]">
            No call yet — the call is made at five minutes into the 15
            minutes, so the market has time to pick a direction first.
            Call in {fmtCountdown(waitSec)}. The clues below are what it
            will be made from.
          </p>
        )}
        {a.ready && a.kalshiDirection != null && (
          <div className="mt-3 grid grid-cols-2 gap-2">
            <StatCell
              label="What Kalshi is doing"
              value={`${a.kalshiDirection === "up" ? "UP" : "DOWN"} · Yes ${fmtCents(a.kalshiYesPrice)}${a.kalshiYesChange != null && Math.abs(a.kalshiYesChange) >= 0.5 ? ` (${a.kalshiYesChange >= 0 ? "+" : "−"}${fmtCents(Math.abs(a.kalshiYesChange))} this 15 min)` : ""}`}
              color={a.kalshiDirection === "up" ? UP : DOWN}
              hint="Kalshi buyers are pushing the Yes price up or down. The call listens to this."
            />
            <StatCell
              label="What the price chart is doing"
              value={`${a.underlyingDirection === "up" ? "UP" : "DOWN"} · ${a.underlyingConfidence}% sure`}
              color={a.underlyingDirection === "up" ? UP : DOWN}
              hint="What the 15-minute candles say on their own, without Kalshi."
            />
          </div>
        )}
        {a.ready ? (
          <ul className="mt-2 list-disc space-y-1.5 pl-5 text-sm text-[var(--text)]">
            {topReasons(a).map((r, i) => (
              <li key={i}>{r}</li>
            ))}
          </ul>
        ) : (
          <p className="mt-2 text-sm text-[var(--dim)]">
            Still gathering candles — the call firms up after about 30
            candles (roughly 7 hours of 15-minute data).
          </p>
        )}
        <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-3">
          <StatCell
            label="Push score (0–100)"
            value={a.rsi != null ? a.rsi.toFixed(0) : "—"}
            color={
              a.rsi != null && a.rsi >= 70
                ? DOWN
                : a.rsi != null && a.rsi <= 30
                  ? UP
                  : undefined
            }
            hint="How hard the price has been pushed lately. Over 70 means pushed up a lot and it could get tired. Under 30 means pushed down a lot and it could bounce."
          />
          <StatCell
            label="Last hour"
            value={a.momentum1hPct != null ? fmtPct(a.momentum1hPct) : "—"}
            color={
              (a.momentum1hPct ?? 0) >= 0 ? UP : DOWN
            }
            hint="How much the price moved in the last hour (4 candles)."
          />
          <StatCell
            label="Push behind the trend"
            value={
              a.macdHist == null
                ? "—"
                : a.macdHist >= 0
                  ? "Getting stronger"
                  : "Getting weaker"
            }
            color={a.macdHist != null && a.macdHist >= 0 ? UP : DOWN}
            hint="Whether the push behind the trend is growing or fading."
          />
          <StatCell
            label="Highest price today"
            value={`$${fmtPrice(m.symbol, m.dayHigh)}`}
            hint="The highest the price has been so far today."
          />
          <StatCell
            label="Lowest price today"
            value={`$${fmtPrice(m.symbol, m.dayLow)}`}
            hint="The lowest the price has been so far today."
          />
          <StatCell
            label="Floor — lowest in 5 hours"
            value={`$${fmtPrice(m.symbol, a.support)}`}
            hint="The price bounced near here before. If a candle closes below it, the trend has probably changed."
          />
          <StatCell
            label="Ceiling — highest in 5 hours"
            value={`$${fmtPrice(m.symbol, a.resistance)}`}
            hint="The price turned down near here before."
          />
          <StatCell
            label="Fast trend line"
            value={`$${fmtPrice(m.symbol, a.emaFast)}`}
            hint="The average price over the last 9 candles (about 2 hours). Above the slow line means the trend points up."
          />
          <StatCell
            label="Slow trend line"
            value={`$${fmtPrice(m.symbol, a.emaSlow)}`}
            hint="The average price over the last 26 candles (about 6½ hours)."
          />
        </div>
      </section>

      <section
        aria-label="Flip analysis"
        className="mt-4 rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] p-4"
      >
        <h3 className="flex items-center gap-2 text-base font-bold text-[var(--text)]">
          <Repeat size={17} aria-hidden /> Could the call flip?
        </h3>
        <div className="mt-3 flex items-baseline justify-between">
          <span className="font-mono text-2xl font-bold" style={{ color: a.flipRisk >= 65 ? DOWN : a.flipRisk >= 40 ? WARN : UP }}>
            {a.flipRisk}%
          </span>
          <span className="text-sm font-semibold text-[var(--text)]">
            {a.flipRiskLabel}
          </span>
        </div>
        <div className="mt-1.5">
          <Meter
            value={a.flipRisk}
            color={a.flipRisk >= 65 ? DOWN : a.flipRisk >= 40 ? WARN : UP}
          />
        </div>
        <p className="mt-2 text-sm text-[var(--dim)]">
          This number says how shaky the trend looks, from 0 (rock
          solid) to 100 (about to flip). It counts the warning signs
          below. It is a warning light, not a promise.
        </p>
        <div className="mt-3">
          <SignalList signals={a.flipFactors} hitMeans="warn" />
        </div>
        <div className="mt-4 border-t border-[var(--border)] pt-3">
          <h4 className="text-sm font-bold text-[var(--text)]">
            {shared != null && shared.total > 0
              ? "What past calls did (from all devices)"
              : "What past calls on this device did"}
          </h4>
          {shared != null && shared.total > 0 ? (
            (["Strong", "Medium", "Weak"] as StrengthBucket[]).map((b) => {
              const s = sharedAccuracy(shared, b);
              if (!s || s.total === 0) return null;
              return (
                <p key={b} className="mt-1 text-sm text-[var(--dim)]">
                  {s.total >= 3
                    ? `${b} calls have been right ${s.right} out of ${s.total} times.`
                    : `${b} calls: not enough yet — ${s.total} finished so far.`}
                </p>
              );
            })
          ) : learning.outcomes.length === 0 ? (
            <p className="mt-1 text-sm text-[var(--dim)]">
              No finished calls yet on this device — come back after a
              few 15-minute windows close and the app will start keeping
              score.
            </p>
          ) : (
            (["Strong", "Medium", "Weak"] as StrengthBucket[]).map(
              (b) => {
                const s = accuracyByConfidence(learning, b);
                if (s.total === 0) return null;
                return (
                  <p
                    key={b}
                    className="mt-1 text-sm text-[var(--dim)]"
                  >
                    {s.total >= 3
                      ? `${b} calls have been right ${s.right} out of ${s.total} times.`
                      : `${b} calls: not enough yet — ${s.total} finished so far.`}
                  </p>
                );
              },
            )
          )}
        </div>
      </section>

      {waitSec == null && a.underlyingDirection === "down" && (
        <section
          aria-label="Bounce watch"
          className="mt-4 rounded-[var(--radius)] border bg-[var(--surface)] p-4"
          style={{
            borderColor:
              a.bounceScore >= 50
                ? "color-mix(in srgb, var(--up) 55%, transparent)"
                : "var(--border)",
          }}
        >
          <h3 className="flex items-center gap-2 text-base font-bold text-[var(--text)]">
            <TrendingUp size={17} aria-hidden /> It is falling — could it
            bounce back up?
          </h3>
          <div className="mt-3 flex items-baseline justify-between">
            <span
              className="font-mono text-2xl font-bold"
              style={{ color: a.bounceScore >= 50 ? UP : a.bounceScore >= 30 ? WARN : DOWN }}
            >
              {a.bounceScore}%
            </span>
            <span className="text-sm text-[var(--dim)]">
              of the bounce signs are showing
            </span>
          </div>
          <div className="mt-1.5">
            <Meter
              value={a.bounceScore}
              color={a.bounceScore >= 50 ? UP : a.bounceScore >= 30 ? WARN : DOWN}
            />
          </div>
          <p className="mt-2 text-sm font-medium text-[var(--text)]">
            {a.bounceVerdict}
          </p>
          {a.support != null && (
            <p className="mt-1 text-sm text-[var(--dim)]">
              Buyers need to hold the floor at $
              {fmtPrice(m.symbol, a.support)} — the lowest price of the
              last 5 hours. If a candle closes below it, the bounce idea
              is off.
            </p>
          )}
          <div className="mt-3">
            <SignalList signals={a.bounceSignals} hitMeans="good" />
          </div>
        </section>
      )}

      {waitSec == null && a.underlyingDirection === "up" && (
        <section
          aria-label="Pullback watch"
          className="mt-4 rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] p-4"
        >
          <h3 className="flex items-center gap-2 text-base font-bold text-[var(--text)]">
            <TrendingDown size={17} aria-hidden /> What would flip it down?
          </h3>
          <p className="mt-2 text-sm text-[var(--text)]">
            The call stays UP while the warning signs above stay quiet.
            The first real crack would be one candle (15 minutes) closing
            below the floor at ${fmtPrice(m.symbol, a.support)} — the
            lowest price of the last 5 hours — while the fast trend line
            slips under the slow one. That mix is what flipped past
            trends in this data.
          </p>
        </section>
      )}

      <p className="mt-4 font-mono text-xs text-[var(--dim)]">
        Prices come from Yahoo Finance, in 15-minute candles. Kalshi
        prices come from Kalshi. Everything refreshes every 10 seconds.
        The call is made five minutes into each 15 minutes, from
        Kalshi's Yes price movement and the price trend together — if
        they disagree, the call follows Kalshi. Last trade{" "}
        {fmtTimeSec(m.marketTime)} · numbers as of{" "}
        {m.asOf ? fmtTimeSec(Date.parse(m.asOf) / 1000) : "—"}. This is
        a reading of the charts, not financial advice.
      </p>
    </div>
  );
}

type Tab = "all" | "crypto" | "commodity";

/**
 * Merges each fresh Kalshi contract from /api/markets with the
 * previous merged contract for the same market, so the Yes-price
 * movement over the current 15-minute window is tracked in the
 * browser (the serverless backend is stateless). History resets when
 * a contract's ticker changes — a new window. The merged markets are
 * what every card and detail view reads.
 */
function useMergedMarkets(raw: MarketData[]): MarketData[] {
  const historyRef = useRef(new Map<string, KalshiData>());
  const [merged, setMerged] = useState<MarketData[]>([]);
  useEffect(() => {
    if (raw.length === 0) return;
    const nowSec = Math.floor(Date.now() / 1000);
    const next = raw.map((m) => {
      if (!m.kalshi) return m;
      const prev = historyRef.current.get(m.symbol) ?? null;
      const mergedK = withYesHistory(prev, m.kalshi, nowSec);
      historyRef.current.set(m.symbol, mergedK);
      return { ...m, kalshi: mergedK };
    });
    setMerged(next);
  }, [raw]);
  return merged.length > 0 ? merged : raw;
}

export function App() {
  const nowSec = useNowSec();
  const [selected, setSelected] = useState<string | null>(null);
  const [tab, setTab] = useState<Tab>("all");
  const [showWelcome, setShowWelcome] = useState(false);
  // First visit only: the welcome tutorial appears once, until it is
  // dismissed. "How it works" in the header brings it back any time.
  useEffect(() => {
    try {
      if (window.localStorage.getItem("mw-welcomed-v1") !== "1") {
        setShowWelcome(true);
      }
    } catch {
      setShowWelcome(true);
    }
  }, []);
  const handleCloseWelcome = useCallback(() => {
    try {
      window.localStorage.setItem("mw-welcomed-v1", "1");
    } catch {
      // Private mode or blocked storage: the tutorial just shows
      // again next visit; nothing else breaks.
    }
    setShowWelcome(false);
  }, []);
  const query = useQuery({
    queryKey: ["markets"],
    queryFn: fetchMarkets,
    // Ten seconds between refreshes: long enough to read down the
    // list of calls without the screen changing under her, short
    // enough that every refresh carries fresh prices. The countdown
    // clock keeps its own one-second tick — it is one small number
    // and does not disturb reading.
    refetchInterval: 10000,
    refetchIntervalInBackground: false,
  });
  const handleSelect = useCallback((symbol: string) => {
    setSelected(symbol);
  }, []);
  const handleBack = useCallback(() => {
    setSelected(null);
  }, []);

  const rawMarkets = query.data?.markets ?? [];
  // Fresh contracts merged with their window history, so the CALL
  // sees the Yes price's movement over this 15 minutes.
  const markets = useMergedMarkets(rawMarkets);
  // On-device learning: watches every poll, remembers each finished
  // window's outcome in this browser, and confirms the displayed
  // call — it only changes sides after the new direction shows up
  // on 2 polls in a row.
  const { learning, confirmed, clear } = useCallLearning(markets);
  // Shared learning: the server watches every window for all
  // visitors. Its numbers win when they exist; the on-device log is
  // the fallback.
  const shared = useSharedStats();
  const scoreText = sharedScorecardLine(shared) ?? scorecardLine(learning);
  const holdFor = (symbol: string): string | null =>
    sharedHoldLine(shared, symbol) ??
    holdLine(learning, symbol) ??
    learningNote(learning, symbol);
  const visible =
    tab === "all" ? markets : markets.filter((x) => x.kind === tab);
  const selectedMarket = selected
    ? markets.find((x) => x.symbol === selected)
    : undefined;
  const anyStale = markets.some((x) => x.stale);
  const latestAsOf = markets.reduce<string | null>((acc, x) => {
    if (!x.asOf) return acc;
    return acc == null || x.asOf > acc ? x.asOf : acc;
  }, null);

  const tabs: { id: Tab; label: string }[] = [
    { id: "all", label: "All" },
    { id: "crypto", label: "Crypto" },
    { id: "commodity", label: "Commodities" },
  ];

  return (
    <div className="min-h-screen bg-[var(--bg)] font-sans">
      <div
        aria-hidden
        style={{ height: "env(safe-area-inset-top, 0px)" }}
      />
      <main className="mx-auto w-full max-w-6xl px-3 pb-6 sm:px-4">
        <div className="flex items-center justify-between gap-2 py-3">
          <div className="flex min-w-0 items-center gap-2 font-mono text-xs text-[var(--dim)]">
            <span className="live-dot inline-block h-2 w-2 shrink-0 rounded-full bg-[var(--up)]" />
            <span className="truncate">
              LIVE · 15-minute candles · refreshing every 10 seconds
              {latestAsOf
                ? ` · updated ${fmtTimeSec(Date.parse(latestAsOf) / 1000)}`
                : ""}
            </span>
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            <button
              type="button"
              onClick={() => setShowWelcome(true)}
              aria-label="How it works — reopen the welcome tutorial"
              className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-1.5 font-mono text-xs font-semibold text-[var(--text)]"
            >
              <Info size={14} aria-hidden />
              <span className="hidden min-[480px]:inline">
                How it works
              </span>
            </button>
            <DonateButton />
            <button
              type="button"
              aria-label="Refresh market data now"
              onClick={() => void query.refetch()}
              className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-1.5 font-mono text-xs font-semibold text-[var(--text)]"
            >
              <RefreshCw
                size={14}
                aria-hidden
                className={query.isFetching ? "animate-spin" : undefined}
              />
              Refresh
            </button>
          </div>
        </div>

        {anyStale && (
          <p className="mb-3 rounded-lg border border-[var(--warn)] px-3 py-2 text-sm text-[var(--warn)]">
            The live feed is delayed right now — showing the last data
            received until it reconnects.
          </p>
        )}

        {selectedMarket ? (
          <MarketDetail
            m={selectedMarket}
            onBack={handleBack}
            display={confirmed.get(selectedMarket.symbol) ?? null}
            hold={holdFor(selectedMarket.symbol)}
            learning={learning}
            shared={shared}
          />
        ) : query.isPending ? (
          <div className="py-16 text-center">
            <p className="font-mono text-sm text-[var(--dim)]">
              Connecting to the live feed…
            </p>
          </div>
        ) : query.isError && markets.length === 0 ? (
          <div className="py-16 text-center">
            <p className="text-base font-semibold text-[var(--text)]">
              Couldn't reach the market feed.
            </p>
            <p className="mt-1 text-sm text-[var(--dim)]">
              Check your connection and try again.
            </p>
            <button
              type="button"
              onClick={() => void query.refetch()}
              className="mt-4 rounded-lg bg-[var(--accent)] px-4 py-2 font-semibold text-[var(--on-accent)]"
            >
              Retry
            </button>
          </div>
        ) : (
          <>
            <MarketClock markets={markets} nowSec={nowSec} />
            <div
              className="mb-3 flex gap-2"
              role="tablist"
              aria-label="Market category"
            >
              {tabs.map((t) => {
                const active = tab === t.id;
                return (
                  <button
                    key={t.id}
                    type="button"
                    role="tab"
                    aria-selected={active}
                    aria-label={`Show ${t.label} markets`}
                    onClick={() => setTab(t.id)}
                    className="rounded-full px-4 py-2 text-sm font-semibold"
                    style={
                      active
                        ? {
                            color: "var(--text)",
                            background: "var(--surface-2)",
                            border:
                              "1px solid color-mix(in srgb, var(--text) 55%, transparent)",
                          }
                        : {
                            color: "var(--dim)",
                            background: "var(--surface)",
                            border: "1px solid var(--border)",
                          }
                    }
                  >
                    {t.label}
                  </button>
                );
              })}
            </div>
            <div className="grid grid-cols-1 gap-3 min-[480px]:grid-cols-2 xl:grid-cols-3">
              {visible.map((m) => (
                <MarketCard
                  key={m.symbol}
                  m={m}
                  onSelect={handleSelect}
                  display={confirmed.get(m.symbol) ?? null}
                  hold={holdFor(m.symbol)}
                />
              ))}
            </div>
            <p className="mt-4 font-mono text-xs text-[var(--dim)]">
              Tap a market to see everything explained in plain words —
              the full chart, whether the call could flip, and, if the
              price is falling, whether it looks ready to bounce back
              up. The green and red pills are Kalshi's live odds for
              this 15 minutes — the Yes price and 100 minus it —
              refreshing every 10 seconds; when no Kalshi bet is open
              they show our best guess instead and say so. Each card
              gives one call, UP or DOWN. The call is made five minutes
              into each 15 minutes, from Kalshi's Yes price movement
              and the price trend together — if they disagree, the call
              follows Kalshi. Prices: Yahoo Finance and Kalshi. Calls
              are a reading of the charts, not financial advice.
            </p>
            <p className="mt-3 text-center font-mono text-xs text-[var(--dim)]">
              Educational tool — not financial advice.
            </p>
            {scoreText != null && (
              <p className="mt-2 text-center font-mono text-xs text-[var(--dim)]">
                {scoreText}{" "}
                <button
                  type="button"
                  onClick={clear}
                  aria-label="Clear learning data from this device"
                  className="underline underline-offset-2"
                >
                  Clear learning data
                </button>
              </p>
            )}
          </>
        )}
      </main>
      {showWelcome && <Welcome onClose={handleCloseWelcome} />}
    </div>
  );
}
