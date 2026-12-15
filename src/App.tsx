import {
  lazy,
  memo,
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useQuery } from "@tanstack/react-query";
import {
  Activity,
  ArrowDown,
  ArrowLeft,
  ArrowUp,
  CircleCheck,
  CircleX,
  Info,
  RefreshCw,
  Repeat,
  TrendingDown,
  TrendingUp,
} from "lucide-react";
import { fetchDetail, fetchMarkets, type DetailData, type MarketData } from "./api";
import { withYesHistory } from "./kalshi";
import { analyze, type Analysis } from "./analysis";
import type {
  ChartMarker,
  ChartPanel,
  CrossMark,
} from "./DetailChart";

// The detail chart and Leaders view are heavy and only needed after
// a tap — lazy-load them so the first screen (the cards) is light.
const DetailChart = lazy(() =>
  import("./DetailChart").then((m) => ({ default: m.DetailChart })),
);
const LeadersView = lazy(() =>
  import("./LeadersView").then((m) => ({ default: m.LeadersView })),
);
import {
  BigCards,
  IndicatorsMenu,
  KalshiBookPanel,
  loadToggles,
  PastCyclesPanel,
  saveToggles,
  EdgePanel,
  type IndicatorToggles,
  type PastCycle,
} from "./DetailPanels";
import {
  aggregateBars,
  bollinger,
  emaSeries,
  macdSeries,
  rsiSeries,
  squeezeMomentum,
  stochastic,
  superTrend,
  waveTrend,
} from "./indicators";
import { Sparkline } from "./Sparkline";
import {
  CallArea,
  dirColor,
  leanDisplayPct,
  useNowSec,
} from "./CallArea";
import { DonateButton, Welcome } from "./Welcome";
import {
  accuracyByConfidence,
  COMMODITY_DELAY_LABEL,
  COMMODITY_TRADING_MAX_AGE_SEC,
  evaluateEdge,
  isDelayedCommodity,
  holdLine,
  isFinalKnown,
  kalshiSignal,
  learningNote,
  liveCandles,
  paperLine,
  receiptLine,
  scoreboardLine,
  scorecardLine,
  sharedAccuracy,
  sharedHoldLine,
  sharedScorecardLine,
  thinReason,
  useCallLearning,
  useSharedStats,
  type ConfirmedCall,
  type LearningState,
  type SharedStats,
  type StrengthBucket,
  type WindowOutcome,
} from "./learning";
import {
fmtCents,
fmtClock,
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
 * The 3 reasons that decided the call most, ranked: the market
 * probability + chart-read adjustment first, then whether the two
 * clues agree, then the strongest signals from the price chart.
 */
function topReasons(a: Analysis): string[] {
  const rank = (r: string): number => {
    if (
      /market's probability/.test(r) ||
      /no live Kalshi price/.test(r)
    )
      return 0;
    if (/Both clues agree|two clues disagree/.test(r)) return 1;
    if (/trend line/.test(r)) return 2;
    if (/in the last hour/.test(r)) return 3;
    if (/push score is/.test(r)) return 4;
    if (/push behind the trend/.test(r)) return 5;
    if (/last 5 candles/.test(r)) return 6;
    return 99;
  };
  return a.reasons
    .map((r, i) => ({ r, rank: rank(r), i }))
    .filter((x) => x.rank < 99)
    .sort((x, y) => x.rank - y.rank || x.i - y.i)
    .slice(0, 3)
    .map((x) => x.r);
}

/**
 * Is this market's Kalshi contract too thin to call right now?
 * Spread is judged any time; volume only from minute 2 onward, so
 * the opening seconds (naturally quiet) don't read as thin. The
 * edge evaluation starts at minute 2, where both are judged.
 */
function thinFor(
  m: MarketData,
  nowSec: number,
): "spread" | "volume" | null {
  const k = m.kalshi;
  if (!k || k.yesPrice == null) return null;
  const spread =
    k.yesBid != null && k.yesBid > 0 && k.yesAsk != null && k.yesAsk > 0
      ? k.yesAsk - k.yesBid
      : null;
  const elapsed = nowSec - Math.floor(nowSec / 900) * 900;
  return thinReason(spread, elapsed >= 120 ? k.volume : null);
}

function Meter({
  value,
  color,
  label,
}: {
  value: number;
  color: string;
  label: string;
}) {
  return (
    <div
      className="h-2.5 w-full overflow-hidden rounded-full"
      style={{ background: "var(--border)" }}
      role="progressbar"
      aria-label={label}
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
    (m) =>
      m.kind === "crypto" &&
      (m.marketTime == null || nowSec - m.marketTime > 180),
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
  if (
    isDelayedCommodity(m.kind) &&
    age <= COMMODITY_TRADING_MAX_AGE_SEC
  ) {
    return (
      <span className="font-mono text-xs font-bold text-[var(--warn)]">
        {COMMODITY_DELAY_LABEL}
      </span>
    );
  }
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
  const pill = (
    pct: number,
    filled: boolean,
    color: string,
    label: string,
    arrow: string,
  ) => (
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
      role="img"
      aria-label={`${label} ${pct}%`}
    >
      <span aria-hidden>
        {arrow} {pct}%
      </span>
    </span>
  );
  return (
    <div className="flex gap-2">
      {pill(upPct, a.ready && fav === "up", UP, "Chance this candle closes up:", "▲")}
      {pill(downPct, a.ready && fav === "down", DOWN, "Chance this candle closes down:", "▼")}
    </div>
  );
}

/**
 * The Kalshi odds pills: the live Yes price of the matching Kalshi
 * 15-minute contract as the up percentage, and 100 − Yes as the down
 * percentage — Kalshi's own numbers, not the model's. The side at or
 * above 50¢ is filled. These pills are the Yes LEVEL shown as odds:
 * the price is the market's probability, and the call starts from
 * it (our chart read adjusts it by at most 10 points).
 */
function KalshiPills({ k }: { k: KalshiData }) {
  if (k.yesPrice == null) return null;
  const upPct = Math.max(0, Math.min(100, Math.round(k.yesPrice)));
  const downPct = 100 - upPct;
  const pill = (
    pct: number,
    filled: boolean,
    color: string,
    label: string,
    arrow: string,
  ) => (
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
      role="img"
      aria-label={`${label} ${pct}%`}
    >
      <span aria-hidden>
        {arrow} {pct}%
      </span>
    </span>
  );
  return (
    <div>
      <div className="flex gap-2">
        {pill(upPct, upPct >= 50, UP, "Kalshi chance this window closes up:", "▲")}
        {pill(downPct, downPct > 50, DOWN, "Kalshi chance this window closes down:", "▼")}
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
            {yc >= 0 ? "▲ up" : "▼ down"} {fmtCents(Math.abs(yc))} since
            this 15 min began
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
        {k.yesPriceSource === "last" && !k.stale && (
          <span className="text-xs text-[var(--dim)]">
            (last trade — no live two-sided quote)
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
              {kMove >= 0 ? "▲ above" : "▼ below"} it by $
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
  // The call starts from Kalshi's market probability; the chart
  // adjusts it by a capped edge.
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
      {k.yesPriceSource === "last" && (
        <p className="mt-1.5 rounded-lg bg-[var(--surface-2)] px-3 py-2 text-sm text-[var(--text)]">
          Honest label: there is no live two-sided quote right now, so
          the Yes price above is the <strong>last trade</strong> — in a
          thin market that can be minutes old. Treat it gently.
        </p>
      )}
      <p className="mt-1.5 text-sm text-[var(--text)]">
        A Yes ticket costs {fmtCents(k.yesPrice)} right now. If the price
        ends this 15 minutes above Kalshi's target, the ticket pays $1.
        If it ends below, the ticket pays $0.
      </p>
      {k.yesPrice != null &&
        (moved && yc != null ? (
          <p className="mt-1 text-sm text-[var(--dim)]">
            {k.yesStartExact === false
              ? "When we started watching this 15 minutes, a Yes ticket cost"
              : "When this 15 minutes began, a Yes ticket cost"}{" "}
            {fmtCents(k.yesStart)}. It costs {fmtCents(k.yesPrice)} now —{" "}
            {yc >= 0 ? "up" : "down"} {fmtCents(Math.abs(yc))} this
            15 minutes. The price itself is the market's probability:
            at {fmtCents(k.yesPrice)}, Kalshi says about{" "}
            {k.yesPrice != null ? Math.round(k.yesPrice) : "—"}% chance
            this ends UP. The move is shown for information; the call
            starts from where the price is now.
          </p>
        ) : (
          <p className="mt-1 text-sm text-[var(--dim)]">
            The Yes price has not moved yet this 15 minutes. It still
            says what the market thinks: at {fmtCents(k.yesPrice)},
            Kalshi says about{" "}
            {k.yesPrice != null ? Math.round(k.yesPrice) : "—"}% chance
            this ends UP, and the call starts from that.
          </p>
        ))}

      {disagreePrice && (
        <p className="mt-2 rounded-lg bg-[var(--surface-2)] px-3 py-2 text-sm text-[var(--text)]">
          One odd thing to know: the live price is{" "}
          {priceDir === "up" ? "above" : "below"} Kalshi's target right
          now, but the Kalshi market still leans{" "}
          {k.direction === "up" ? "UP" : "DOWN"} (Yes{" "}
          {fmtCents(k.yesPrice)}). Kalshi settles on its own averaged
          price, so the market can disagree with this second's price.
        </p>
      )}
      {disagreeCall && (
        <p className="mt-2 rounded-lg bg-[var(--surface-2)] px-3 py-2 text-sm text-[var(--text)]">
          Two clues disagree right now. The Kalshi market says{" "}
          {a.marketProbUp != null ? Math.round(a.marketProbUp) : "—"}%
          Up, but the price chart on its own points{" "}
          {a.underlyingDirection === "up" ? "UP" : "DOWN"}. Our chart
          read adjusts the market by at most 10 points, landing at{" "}
          {Math.round(a.adjustedProbUp)}% Up — so the read stays{" "}
          {a.direction === "up" ? "UP" : "DOWN"}.
        </p>
      )}
      {!disagreePrice && !disagreeCall && k.direction && (
        <p className="mt-2 text-sm text-[var(--dim)]">
          Everything points the same way right now: the Kalshi market,
          the live price and the call all say{" "}
          {k.direction === "up" ? "UP" : "DOWN"}. That makes the call
          stronger.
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
          label={
            k.yesStartExact === false
              ? "Yes price when watching began"
              : "Yes price at the start"
          }
          value={fmtCents(k.yesStart)}
          hint={
            k.yesStartExact === false
              ? "What a Yes ticket cost when this page started watching; the window-start price was unavailable."
              : "What a Yes ticket cost when this 15 minutes began."
          }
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
  shared = null,
}: {
  m: MarketData;
  onSelect: (symbol: string) => void;
  /** The confirmed (displayed) call, from on-device learning. */
  display?: ConfirmedCall | null;
  /** The learned hold line for this market, or the still-learning note. */
  hold?: string | null;
  /** Shared stats for the receipts line (quoted only at n>=30). */
  shared?: SharedStats | null;
}) {
  const candles = useMemo(() => liveCandles(m), [m]);
  const a = useMemo(
    () =>
      analyze(candles, kalshiSignal(m), {
        secondsRemaining:
          900 - (Math.floor(Date.now() / 1000) % 900),
      }),
    [candles, m],
  );

  // The target is the open of the current forming candle — the price this
  // 15-minute window has to beat — and the move is live price vs target.
  const lastCandle = candles[candles.length - 1];
  const target = lastCandle?.o ?? null;
  const move =
    m.price != null && target != null ? m.price - target : null;
  const moveUp = (move ?? 0) >= 0;
  const nowSecCard = Math.floor(Date.now() / 1000);
  const thin = thinFor(m, nowSecCard);
  const staleFeed = m.stale || (m.kalshi?.stale ?? false);
  const receipt = a.ready
    ? receiptLine(
        shared,
        a.direction === "down" ? "down" : "up",
        a.leanPct,
      )
    : null;
  const sig = kalshiSignal(m);
  const delayed = isDelayedCommodity(m.kind);
  const edgeNow =
    a.ready && sig && thin == null && !delayed
      ? evaluateEdge({
          modelProbUp: a.adjustedProbUp,
          yesBid: sig.yesBid,
          yesAsk: sig.yesAsk,
          feeMultiplier: m.kalshi?.feeMultiplier ?? null,
        })
      : null;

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

          <div
            className="mt-2"
            style={staleFeed ? { opacity: 0.45 } : undefined}
          >
            {m.kalshi?.yesPrice != null ? (
              <KalshiPills k={m.kalshi} />
            ) : (
              <>
                <PctPills a={a} favor={display?.edgeDir ?? null} />
                <div className="mt-1 text-right font-mono text-[11px] text-[var(--dim)]">
                  Our best guess — no Kalshi price right now
                </div>
              </>
            )}
          </div>

          <div className="mt-3">
            <CallArea
              a={a}
              display={display}
              hold={hold}
              marketTime={m.marketTime}
              stale={staleFeed}
              thin={thin}
              receipt={receipt?.sufficient ? receipt.text : null}
              edgeNow={edgeNow}
              delayed={delayed}
            />
          </div>

          <CardFooter m={m} />
          {m.stale && (
            <p
              role="alert"
              className="mt-2 rounded-lg border-2 border-[var(--warn)] px-3 py-2 text-sm font-semibold text-[var(--warn)]"
            >
              ⚠ {m.error} Numbers above are not live.
            </p>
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

type Timeframe = "1m" | "5m" | "15m";

/** "2:16 ago" relative time for the event line. */
function fmtAgoClock(epochSec: number, nowSec: number): string {
  const s = Math.max(0, nowSec - epochSec);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")} ago`;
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
    () =>
      analyze(candles, kalshiSignal(m), {
        secondsRemaining: 900 - (nowSec % 900),
      }),
    // nowSec ticks every second; re-analyze on data refresh only —
    // flip risk moves slowly enough between 10s polls.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [candles, m],
  );
  const windowStart = Math.floor(nowSec / 900) * 900;
  const elapsed = nowSec - windowStart;
  const feedAge = m.marketTime != null ? nowSec - m.marketTime : Infinity;
  const delayed = isDelayedCommodity(m.kind);
  const paused =
    feedAge > (delayed ? COMMODITY_TRADING_MAX_AGE_SEC : 180);
  const staleFeed = !paused && (m.stale || (m.kalshi?.stale ?? false));
  const thin = paused ? null : thinFor(m, nowSec);
  const closesIn = paused ? null : windowStart + 900 - nowSec;
  const dayUp = (m.dayChangePct ?? 0) >= 0;
  const lastCandle = candles[candles.length - 1];
  const hasEdge = display?.status === "edge";
  const effDir: "up" | "down" =
    (hasEdge ? (display?.edgeDir ?? a.direction) : a.direction) ===
    "down"
      ? "down"
      : "up";
  const sigDetail = kalshiSignal(m);
  const edgeNow =
    a.ready && sigDetail && thin == null && !delayed
      ? evaluateEdge({
          modelProbUp: a.adjustedProbUp,
          yesBid: sigDetail.yesBid,
          yesAsk: sigDetail.yesAsk,
          feeMultiplier: m.kalshi?.feeMultiplier ?? null,
        })
      : null;
  const target = lastCandle?.o ?? null;

  const [timeframe, setTimeframe] = useState<Timeframe>("1m");
  const [toggles, setToggles] = useState<IndicatorToggles>(() =>
    loadToggles(),
  );
  const handleToggles = useCallback((t: IndicatorToggles) => {
    setToggles(t);
    saveToggles(t);
  }, []);

  // Detail data (1-minute bars, Kalshi chance/volume, order book),
  // polled at the same calm 10-second cadence as the list.
  const detailQuery = useQuery({
    queryKey: ["detail", m.symbol],
    queryFn: () => fetchDetail(m.symbol),
    refetchInterval: 10000,
    refetchIntervalInBackground: false,
  });
  const detail: DetailData | null = detailQuery.data ?? null;

  const strike =
    detail?.kalshi?.strike ?? m.kalshi?.targetPrice ?? target;
  const strikeIsKalshi =
    detail?.kalshi?.strike != null || m.kalshi?.targetPrice != null;
  const strikeWord = strikeIsKalshi ? "strike" : "starting price";
  const dist =
    m.price != null && strike != null ? m.price - strike : null;

  // 1-minute bars with the live price folded into the forming bar.
  const minuteBars = useMemo(() => {
    const bars = (detail?.minuteBars ?? []).map((b) => ({ ...b }));
    if (m.price != null && m.marketTime != null && bars.length > 0) {
      const last = bars[bars.length - 1];
      if (last && m.marketTime >= last.t && m.marketTime < last.t + 60) {
        last.c = m.price;
        last.h = Math.max(last.h, m.price);
        last.l = Math.min(last.l, m.price);
      } else if (last && m.marketTime >= last.t + 60) {
        const t = Math.floor(m.marketTime / 60) * 60;
        if (t - last.t <= 300) {
          bars.push({
            t,
            o: last.c,
            h: Math.max(last.c, m.price),
            l: Math.min(last.c, m.price),
            c: m.price,
            v: null,
          });
        }
      }
    }
    return bars;
  }, [detail, m.price, m.marketTime]);
  const hasMinute = minuteBars.length >= 10;
  const effTimeframe: Timeframe = hasMinute ? timeframe : "15m";

  const chartCandles = useMemo(() => {
    if (effTimeframe === "1m") return minuteBars;
    if (effTimeframe === "5m") return aggregateBars(minuteBars, 5);
    // 96-candle 15m chart sources from /api/detail; the markets
    // payload only carries 56 candles (payload trim 2026-12-15).
    return (detail?.candles ?? candles).slice(-96);
  }, [effTimeframe, minuteBars, candles, detail]);
  const chartSpanSec =
    effTimeframe === "1m" ? 60 : effTimeframe === "5m" ? 300 : 900;
  const defaultCount =
    effTimeframe === "1m" ? 60 : effTimeframe === "5m" ? 48 : 64;

  // --- Markers + crossings -------------------------------------------
  // LEANING: direction in the window's first minute, reconstructed
  // from prior candles + first minute bars + Yes level then.
  // EDGE: where the recorded edge call fired this window (from
  // on-device tracking). Omitted when history is missing.
  const { markers, crosses } = useMemo(() => {
    const prior = candles.filter((c) => c.t < windowStart);
    const chance = detail?.chance ?? [];
    const yesStart = chance[0]?.yesOpen ?? chance[0]?.yes ?? null;
    const signalAt = (endTs: number) => {
      const pts = chance.filter((p) => p.t <= endTs);
      const lastPt = pts[pts.length - 1];
      if (!lastPt || yesStart == null) return null;
      const yesChange = lastPt.yes - yesStart;
      return {
        yesPrice: lastPt.yes,
        yesStart,
        yesChange,
        yesTrend: (yesChange >= 1
          ? "up"
          : yesChange <= -1
            ? "down"
            : "flat") as "up" | "down" | "flat",
      };
    };
    const formingAt = (minutes: number) => {
      const bars = minuteBars.filter(
        (b) => b.t >= windowStart && b.t < windowStart + minutes * 60,
      );
      const first = bars[0];
      const last = bars[bars.length - 1];
      if (!first || !last) return null;
      return {
        candle: {
          t: windowStart,
          o: target ?? first.o,
          h: Math.max(...bars.map((b) => b.h)),
          l: Math.min(...bars.map((b) => b.l)),
          c: last.c,
          v: null,
        },
        first,
        last,
        count: bars.length,
      };
    };

    const marks: ChartMarker[] = [];

    if (!paused && prior.length >= 30 && elapsed >= 60) {
      const f = formingAt(1);
      if (f) {
        const lean = analyze(
          [...prior.slice(-119), f.candle],
          signalAt(windowStart + 60),
          { secondsRemaining: 840 },
        );
        if (lean.ready && lean.direction !== "flat") {
          marks.push({
            t: windowStart,
            dir: lean.direction,
            label: "LEANING",
            price: f.first.o,
          });
        }
      }
    }
    if (
      !paused &&
      display?.status === "edge" &&
      display.edgeDir &&
      display.edgeElapsedSec != null
    ) {
      const f = formingAt(Math.ceil(display.edgeElapsedSec / 60));
      marks.push({
        t: windowStart + display.edgeElapsedSec,
        dir: display.edgeDir,
        label: "EDGE",
        price: f?.last.c ?? target ?? 0,
      });
    }

    const cross: CrossMark[] = [];
    if (strike != null) {
      const winBars = minuteBars.filter((b) => b.t >= windowStart);
      let prevSide: number | null = null;
      for (const b of winBars) {
        const side = Math.sign(b.c - strike);
        if (side !== 0) {
          if (prevSide != null && side !== prevSide) {
            cross.push({ t: b.t + 60, dir: side > 0 ? "up" : "down" });
          }
          prevSide = side;
        }
      }
    }
    return { markers: marks, crosses: cross };
  }, [
    candles,
    detail,
    minuteBars,
    windowStart,
    elapsed,
    paused,
    strike,
    target,
    display?.status,
    display?.edgeDir,
    display?.edgeElapsedSec,
  ]);

  const lastCross = crosses[crosses.length - 1] ?? null;
  const prevCandle = candles.filter((c) => c.t < windowStart).slice(-1)[0];
  const prevResult = prevCandle
    ? {
        label: fmtClock(prevCandle.t),
        dir: (prevCandle.c >= prevCandle.o ? "up" : "down") as
          | "up"
          | "down",
      }
    : null;

  // --- Indicators over the displayed timeframe ----------------------------
  const ind = useMemo(() => {
    const closes = chartCandles.map((c) => c.c);
    return {
      emaFast: emaSeries(closes, 9),
      emaSlow: emaSeries(closes, 21),
      bb: bollinger(closes),
      st: superTrend(chartCandles),
      rsi: rsiSeries(closes),
      macd: macdSeries(closes),
      stoch: stochastic(chartCandles),
      squeeze: squeezeMomentum(chartCandles),
      wt: waveTrend(chartCandles),
    };
  }, [chartCandles]);
  const lastIdx = chartCandles.length - 1;
  const lastChart = chartCandles[lastIdx];

  const seriesPoints = (s: (number | null)[]) =>
    chartCandles.flatMap((c, i) => {
      const v = s[i];
      return v == null ? [] : [{ t: c.t, v }];
    });
  const smallFmt = (v: number) =>
    Math.abs(v) >= 100
      ? v.toFixed(0)
      : Math.abs(v) >= 1
        ? v.toFixed(2)
        : v.toFixed(4);

  const panels = useMemo(() => {
    const out: ChartPanel[] = [];
    const chance = detail?.chance ?? [];
    // Kalshi volume, bucketed to the chart timeframe. Total contracts
    // per bucket; colored by whether the chance of Up rose or fell.
    if (chance.length > 0) {
      const buckets = new Map<
        number,
        { vol: number; firstYes: number; lastYes: number }
      >();
      for (const p of chance) {
        const t = Math.floor((p.t - 60) / chartSpanSec) * chartSpanSec;
        const b = buckets.get(t) ?? {
          vol: 0,
          firstYes: p.yesOpen ?? p.yes,
          lastYes: p.yes,
        };
        b.vol += p.vol ?? 0;
        b.lastYes = p.yes;
        buckets.set(t, b);
      }
      const totalVol = chance.reduce((s, p) => s + (p.vol ?? 0), 0);
      out.push({
        id: "kalshi-vol",
        title: "Kalshi vol",
        headerRight: `${Math.round(totalVol).toLocaleString("en-US")} contracts this window`,
        bars: {
          defaultColor: "#5ea8ff",
          points: [...buckets.entries()].map(([t, b]) => ({
            t,
            v: b.vol,
            color: b.lastYes >= b.firstYes ? "#22c55e" : "#ef4444",
          })),
        },
        fmt: (v) =>
          v >= 1000 ? `${Math.round(v / 1000)}k` : `${Math.round(v)}`,
      });
    }
    if (toggles.rsi) {
      const cur = ind.rsi[lastIdx];
      out.push({
        id: "rsi",
        title: "RSI 14 · push score",
        headerRight: cur != null ? cur.toFixed(0) : undefined,
        lines: [{ points: seriesPoints(ind.rsi), color: "#a78bfa" }],
        hlines: [
          { y: 70, label: "70" },
          { y: 30, label: "30" },
        ],
        yDomain: [0, 100],
        fmt: (v) => v.toFixed(0),
      });
    }
    if (toggles.macd) {
      const cur = ind.macd.hist[lastIdx];
      out.push({
        id: "macd",
        title: "MACD · push",
        headerRight: cur != null ? smallFmt(cur) : undefined,
        bars: {
          defaultColor: "#22c55e",
          points: chartCandles.flatMap((c, i) => {
            const v = ind.macd.hist[i];
            return v == null
              ? []
              : [{ t: c.t, v, color: v >= 0 ? "#22c55e" : "#ef4444" }];
          }),
        },
        lines: [
          { points: seriesPoints(ind.macd.macd), color: "#5ea8ff", width: 1.2 },
          { points: seriesPoints(ind.macd.signal), color: "#f5b83d", width: 1.2 },
        ],
        hlines: [{ y: 0 }],
        fmt: smallFmt,
      });
    }
    if (toggles.stochastic) {
      const cur = ind.stoch.k[lastIdx];
      out.push({
        id: "stochastic",
        title: "Stochastic · push",
        headerRight: cur != null ? cur.toFixed(0) : undefined,
        lines: [
          { points: seriesPoints(ind.stoch.k), color: "#5ea8ff", width: 1.3 },
          { points: seriesPoints(ind.stoch.d), color: "#f5b83d", width: 1.3 },
        ],
        hlines: [
          { y: 80, label: "80" },
          { y: 20, label: "20" },
        ],
        yDomain: [0, 100],
        fmt: (v) => v.toFixed(0),
      });
    }
    if (toggles.squeeze) {
      const on = ind.squeeze.squeezeOn[lastIdx];
      out.push({
        id: "squeeze",
        title: "Squeeze Momentum · breakout",
        headerRight:
          on == null ? undefined : on ? "squeeze ON — coiled" : "squeeze off",
        bars: {
          defaultColor: "#22c55e",
          points: chartCandles.flatMap((c, i) => {
            const v = ind.squeeze.momentum[i];
            return v == null
              ? []
              : [{ t: c.t, v, color: v >= 0 ? "#22c55e" : "#ef4444" }];
          }),
        },
        hlines: [{ y: 0 }],
        fmt: smallFmt,
      });
    }
    if (toggles.waveTrend) {
      const cur = ind.wt.wt1[lastIdx];
      out.push({
        id: "wavetrend",
        title: "WaveTrend · push",
        headerRight: cur != null ? cur.toFixed(0) : undefined,
        lines: [
          { points: seriesPoints(ind.wt.wt1), color: "#2dd4bf", width: 1.3 },
          { points: seriesPoints(ind.wt.wt2), color: "#f5b83d", width: 1.1 },
        ],
        hlines: [
          { y: 60, label: "60" },
          { y: -60, label: "-60" },
        ],
        fmt: (v) => v.toFixed(0),
      });
    }
    if (toggles.chance && chance.length > 0) {
      const pts = chance.map((p) => ({ t: p.t, v: p.yes }));
      if (m.kalshi?.yesPrice != null) {
        pts.push({ t: nowSec, v: m.kalshi.yesPrice });
      }
      const cur = pts[pts.length - 1]?.v;
      out.push({
        id: "chance",
        title: "Kalshi chance of Up",
        headerRight: cur != null ? `${Math.round(cur)}%` : undefined,
        lines: [{ points: pts, color: "#22c55e", width: 1.6 }],
        hlines: [{ y: 50, label: "50%" }],
        fmt: (v) => `${v.toFixed(0)}%`,
      });
    }
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [detail, toggles, ind, chartCandles, chartSpanSec, lastIdx, m.kalshi, nowSec]);

  // --- Plain sentence + track record --------------------------------------
  const leanPct = leanDisplayPct(a, nowSec);
  const distTxt =
    dist != null
      ? `$${fmtPrice(m.symbol, Math.abs(dist))} ${dist >= 0 ? "above" : "below"} the ${strikeWord}`
      : null;
  const kalshiClause = !a.ready
    ? ""
    : a.marketProbUp == null
      ? " There's no live Kalshi price right now, so this is from the price chart only."
      : ` Kalshi market says ${Math.round(a.marketProbUp)}% Up; our chart read is ${Math.round(a.adjustedProbUp)}% Up.`;
  const weakCaution =
    a.ready && a.strengthLabel === "Weak"
      ? " This one is close to a coin flip — treat it gently."
      : "";
  const plainSentence = paused
    ? `${m.name} is paused — the market is closed right now, so there's no lean. It wakes up on its own when trading starts again.`
    : staleFeed
      ? `⚠ Stale data — the live feed for ${m.name} stopped answering, so there is no lean and no call until it reconnects. The numbers below are the last ones received, not live.`
      : delayed && a.ready
        ? `${m.name} price feed is delayed about 10 minutes, so our chart read is stale and we make no edge call on commodities. Kalshi's probability is live.${kalshiClause}`
        : thin != null && !hasEdge
        ? `Too thin to call — ${thin === "spread" ? "the bid-ask spread is too wide" : "too few contracts have traded"} on ${m.name} right now, so we make no call this window. The lean would be ${effDir === "up" ? "UP" : "DOWN"}, ${leanPct}%, shown grayed below.${kalshiClause}`
        : !a.ready
          ? `Still gathering candles for ${m.name} — the read firms up after about 30 candles.`
          : hasEdge
            ? `Edge call ${effDir === "up" ? "▲ UP" : "▼ DOWN"}: our model disagreed with the market by more than fees + spread + safety, so this window gets a call, logged as a paper trade at the ask. Disagreement, not proven edge.${distTxt && closesIn != null ? ` Price is ${distTxt} with ${fmtCountdown(closesIn)} left.` : ""}${kalshiClause}${weakCaution}`
            : `Market looks right — no edge. Leaning ${effDir === "up" ? "UP" : "DOWN"}, ${leanPct}%, but our number does not beat the ask by more than fees + spread + safety, so no call.${distTxt && closesIn != null ? ` Price is ${distTxt} with ${fmtCountdown(closesIn)} left.` : ""}${kalshiClause}${weakCaution}`;

  const trackRecord = useMemo(() => {
    if (!a.ready) return null;
    const bucket = (hasEdge && display?.conf
      ? display.conf
      : a.strengthLabel) as StrengthBucket;
    const pctOf = (right: number, total: number) =>
      Math.round((right / total) * 100);
    const perMarketBucket =
      shared?.perMarketAccuracy?.[m.symbol]?.[bucket] ?? null;
    if (perMarketBucket && perMarketBucket.total >= 10) {
      return `${bucket} calls on ${m.name} have been right ${pctOf(perMarketBucket.right, perMarketBucket.total)}% of the time (${perMarketBucket.right} of ${perMarketBucket.total} finished windows, from all devices; eras mix during the transition).`;
    }
    const bucketAll = shared?.accuracy?.[bucket] ?? null;
    if (bucketAll && bucketAll.total >= 10) {
      return `${bucket} calls across all markets have been right ${pctOf(bucketAll.right, bucketAll.total)}% of the time (${bucketAll.right} of ${bucketAll.total} finished windows, from all devices; eras mix during the transition).`;
    }
    const local = accuracyByConfidence(learning, bucket);
    if (local.total >= 10) {
      return `${bucket} calls on this device have been right ${pctOf(local.right, local.total)}% of the time (${local.right} of ${local.total} finished windows).`;
    }
    const seen = shared?.total ?? learning.outcomes.length;
    return seen > 0
      ? `Still learning — ${seen} finished call${seen === 1 ? "" : "s"} recorded so far. The track record shows here once there are enough to mean something.`
      : "Still learning — no finished calls recorded yet. The track record shows here as windows close.";
  }, [
    a.ready,
    a.strengthLabel,
    shared,
    learning,
    m.symbol,
    m.name,
    hasEdge,
    display?.conf,
  ]);

  // --- Past cycles ------------------------------------------------------------
  const pastCycles = useMemo<PastCycle[]>(() => {
    const recentMap = new Map(
      (shared?.recent?.[m.symbol] ?? []).map((r) => [r.w, r]),
    );
    const edgeMap = new Map(
      (shared?.edge?.recent?.[m.symbol] ?? []).map((r) => [r.w, r]),
    );
    const localMap = new Map(
      learning.outcomes
        .filter((o) => o.s === m.symbol)
        .map((o) => [o.w, o]),
    );
    const satOutMap = new Map<number, "flip" | "thin">([
      ...(shared?.satOutRecent?.[m.symbol] ?? []).map(
        (r) => [r.w, r.reason ?? "flip"] as const,
      ),
      ...(learning.satOuts ?? [])
        .filter((o) => o.s === m.symbol)
        .map((o) => [o.w, o.reason ?? "flip"] as const),
    ]);
    return candles
      .filter((c) => c.t < windowStart && c.c !== c.o)
      .slice(-10)
      .reverse()
      .map((c) => {
        const edgeRec = edgeMap.get(c.t) ?? null;
        const rec = recentMap.get(c.t) ?? localMap.get(c.t) ?? null;
        const flipAtMin = rec
          ? (rec.flipAtMin ?? detail?.flipTimes?.[String(c.t)] ?? null)
          : null;
        return {
          w: c.t,
          start: c.o,
          end: c.c,
          result: (c.c > c.o ? "up" : "down") as "up" | "down",
          call: edgeRec ? edgeRec.dir : rec ? rec.first : null,
          held:
            rec && isFinalKnown(rec as WindowOutcome)
              ? rec.first === rec.final
              : null,
          right: edgeRec
            ? edgeRec.dir === edgeRec.out
            : rec
              ? rec.first === rec.out
              : null,
          flipAtMin,
          satOut: !rec && !edgeRec && satOutMap.has(c.t),
          satOutReason: satOutMap.get(c.t),
          edgeMinute: edgeRec?.minute ?? null,
          pnlPts: edgeRec?.pnlPts ?? null,
        };
      });
  }, [candles, windowStart, shared, learning, m.symbol, detail]);

  const yesNow = m.kalshi?.yesPrice ?? detail?.kalshi?.yesPrice ?? null;
  const callSub = paused
    ? "no lean while the market is closed"
    : delayed
      ? `${COMMODITY_DELAY_LABEL} — no edge call`
      : staleFeed
        ? "stale data — no call"
      : hasEdge
        ? `paper trade at ask ${fmtCents(display?.edgeAsk ?? null)} · Yes ${fmtCents(yesNow)} now`
        : thin != null
          ? "too thin to call"
          : edgeNow != null
            ? `gap ${edgeNow.edgeAfterFeesPts.toFixed(1)} pts after fees + spread + safety`
            : "no live ask to beat";

  const eventParts: string[] = [];
  if (!paused && a.ready) {
    if (hasEdge && display?.edgeElapsedSec != null) {
      eventParts.push(
        `Edge ${effDir === "up" ? "▲ Up" : "▼ Down"} fired ${fmtAgoClock(windowStart + display.edgeElapsedSec, nowSec)}`,
      );
    } else if (delayed) {
      eventParts.push(`${COMMODITY_DELAY_LABEL} — no edge call`);
    } else if (thin != null) {
      eventParts.push("Too thin to call");
    } else {
      eventParts.push(
        `No edge — leaning ${effDir === "up" ? "▲ Up" : "▼ Down"}`,
      );
    }
  }
  if (lastCross) {
    eventParts.push(
      `Crossed ${strikeWord} ${lastCross.dir === "up" ? "↑" : "↓"} ${fmtAgoClock(lastCross.t, nowSec)}`,
    );
  }

  const ohlcLine = lastChart
    ? `${m.code} · ${effTimeframe}  O ${fmtPrice(m.symbol, lastChart.o)}  H ${fmtPrice(m.symbol, lastChart.h)}  L ${fmtPrice(m.symbol, lastChart.l)}  C ${fmtPrice(m.symbol, lastChart.c)}  ${fmtSigned(m.symbol, lastChart.c - lastChart.o)}`
    : null;
  const indLineParts: string[] = [];
  if (toggles.ema && ind.emaFast[lastIdx] != null) {
    indLineParts.push(
      `EMA 9 ${fmtPrice(m.symbol, ind.emaFast[lastIdx] ?? null)} · EMA 21 ${fmtPrice(m.symbol, ind.emaSlow[lastIdx] ?? null)}`,
    );
  }
  if (toggles.bb && ind.bb.upper[lastIdx] != null) {
    indLineParts.push(
      `Bollinger top ${fmtPrice(m.symbol, ind.bb.upper[lastIdx] ?? null)} · bottom ${fmtPrice(m.symbol, ind.bb.lower[lastIdx] ?? null)}`,
    );
  }
  if (toggles.superTrend && ind.st.line[lastIdx] != null) {
    indLineParts.push(
      `SuperTrend ${fmtPrice(m.symbol, ind.st.line[lastIdx] ?? null)} (${ind.st.up[lastIdx] ? "uptrend" : "downtrend"})`,
    );
  }

  return (
    <div className="pb-8">
      {/* Sticky answer bar: the call, time left, distance — always visible */}
      <div
        className="sticky top-0 z-20 -mx-3 px-3 py-2 sm:-mx-4 sm:px-4"
        style={{
          background:
            "color-mix(in srgb, var(--bg) 88%, transparent)",
          backdropFilter: "blur(8px)",
          borderBottom: "1px solid var(--border)",
        }}
      >
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={onBack}
            aria-label="Back to all markets"
            className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2.5 py-2 text-sm font-semibold text-[var(--text)]"
          >
            <ArrowLeft size={16} aria-hidden />
            <span className="hidden min-[480px]:inline">All markets</span>
          </button>
          <span className="font-mono text-sm font-bold text-[var(--text)]">
            {m.code}
          </span>
          {paused ? (
            <span className="font-mono text-sm font-bold text-[var(--dim)]">
              PAUSED
            </span>
          ) : staleFeed ? (
            <span className="font-mono text-sm font-bold text-[var(--warn)]">
              ⚠ STALE — no call
            </span>
          ) : delayed ? (
            <span className="font-mono text-sm font-bold text-[var(--warn)]">
              {COMMODITY_DELAY_LABEL} — no edge call
            </span>
          ) : thin != null && !hasEdge ? (
            <span className="font-mono text-sm font-bold text-[var(--dim)]">
              TOO THIN — no call
            </span>
          ) : a.ready ? (
            <span
              className="font-mono text-sm font-bold"
              style={{ color: dirColor(effDir) }}
            >
              {hasEdge
                ? `EDGE: ${effDir === "up" ? "▲ UP" : "▼ DOWN"}`
                : `no edge · ${leanPct}% ${effDir === "up" ? "▲ UP" : "▼ DOWN"}`}
            </span>
          ) : null}
          <span className="ml-auto flex items-center gap-3 font-mono text-sm text-[var(--dim)]">
            {dist != null && !paused && (
              <span
                className="font-semibold"
                style={{ color: dist >= 0 ? UP : DOWN }}
              >
                {fmtSigned(m.symbol, dist)}
              </span>
            )}
            {closesIn != null && (
              <span className="font-bold text-[var(--text)]">
                {fmtCountdown(closesIn)} left
              </span>
            )}
          </span>
        </div>
      </div>

      <div className="mt-3 flex items-center gap-2.5">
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
      <div className="mt-1.5 flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <span className="font-mono text-3xl font-bold text-[var(--text)]">
          ${fmtPrice(m.symbol, m.price)}
        </span>
        <span
          className="font-mono text-sm font-semibold"
          style={{ color: dayUp ? UP : DOWN }}
        >
          {fmtPct(m.dayChangePct)} today
        </span>
        {paused && (
          <span className="font-mono text-xs text-[var(--warn)]">
            last trade {fmtTimeSec(m.marketTime)}
          </span>
        )}
      </div>

      <p className="mt-3 text-base font-medium leading-relaxed text-[var(--text)]">
        {plainSentence}
      </p>
      {trackRecord && (
        <p className="mt-1 text-sm text-[var(--dim)]">{trackRecord}</p>
      )}
      {a.ready && !paused && !staleFeed && (
        <p className="mt-1 text-sm text-[var(--dim)]">
          {receiptLine(shared, effDir, leanPct).text}
        </p>
      )}

      {m.stale && (
        <p
          role="alert"
          className="mt-2 rounded-lg border-2 border-[var(--warn)] px-3 py-2 text-sm font-semibold text-[var(--warn)]"
        >
          ⚠ {m.error} Last data received{" "}
          {m.asOf ? fmtTimeSec(Date.parse(m.asOf) / 1000) : "—"}. No
          lean and no call while the feed is stale.
        </p>
      )}

      <div className="mt-3">
        <CallArea
          a={a}
          big
          display={display}
          hold={hold}
          marketTime={m.marketTime}
          stale={staleFeed}
          thin={thin}
          edgeNow={edgeNow}
          delayed={delayed}
        />
      </div>

      {/* Chart */}
      <section
        aria-label="Live chart"
        className="mt-4 rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] p-2"
      >
        <div className="flex flex-wrap items-center gap-2 px-1 pb-2 pt-1">
          <h3 className="mr-1 font-mono text-base font-bold tracking-wide text-[var(--text)]">
            LIVE CHART
          </h3>
          <div
            className="flex rounded-lg border border-[var(--border)] bg-[var(--surface-2)] p-0.5"
            role="tablist"
            aria-label="Chart timeframe"
          >
            {(["1m", "5m", "15m"] as Timeframe[]).map((tf) => {
              const disabled = tf !== "15m" && !hasMinute;
              const active = effTimeframe === tf;
              return (
                <button
                  key={tf}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  disabled={disabled}
                  aria-label={`${tf} candles${disabled ? " — not available right now" : ""}`}
                  onClick={() => setTimeframe(tf)}
                  className="rounded-md px-3 py-1.5 font-mono text-sm font-bold disabled:opacity-35"
                  style={
                    active
                      ? { background: "var(--surface)", color: "var(--text)" }
                      : { color: "var(--dim)" }
                  }
                >
                  {tf}
                </button>
              );
            })}
          </div>
          <IndicatorsMenu toggles={toggles} onChange={handleToggles} />
        </div>
        {eventParts.length > 0 && (
          <p className="flex flex-wrap gap-x-4 gap-y-0.5 px-2 pb-1.5 font-mono text-xs text-[var(--dim)]">
            {eventParts.map((p, i) => (
              <span key={i} className="inline-flex items-center gap-1.5">
                <span
                  aria-hidden
                  className="inline-block h-2 w-2 rounded-full"
                  style={{
                    background:
                      i === 0
                        ? dirColor(effDir)
                        : "var(--warn)",
                  }}
                />
                {p}
              </span>
            ))}
          </p>
        )}
        {ohlcLine && (
          <p className="px-2 pb-1 font-mono text-xs text-[var(--dim)]">
            {ohlcLine}
            {indLineParts.length > 0 && (
              <>
                <br />
                {indLineParts.join("  ·  ")}
              </>
            )}
          </p>
        )}
        <Suspense
          fallback={
            <p className="px-2 py-8 text-center font-mono text-sm text-[var(--dim)]">
              Loading chart…
            </p>
          }
        >
        <DetailChart
          key={`${m.symbol}-${effTimeframe}`}
          symbol={m.symbol}
          candles={chartCandles}
          timeframeLabel={effTimeframe}
          defaultCount={defaultCount}
          ema={
            toggles.ema
              ? { fast: ind.emaFast, slow: ind.emaSlow }
              : null
          }
          bb={toggles.bb ? ind.bb : null}
          superTrend={toggles.superTrend ? ind.st : null}
          strike={paused ? null : strike}
          livePrice={paused ? null : m.price}
          countdownSec={closesIn}
          distanceLabel={
            !paused && dist != null ? fmtSigned(m.symbol, dist) : null
          }
          markers={markers}
          crosses={crosses}
          windowStart={paused ? null : windowStart}
          prevResult={prevResult}
          panels={panels}
        />
        </Suspense>
        <div className="flex flex-wrap gap-x-4 gap-y-1 px-2 pb-1 font-mono text-xs text-[var(--dim)]">
          {toggles.ema && (
            <>
              <span>
                <span style={{ color: WARN }}>—</span> EMA 9 (fast trend)
              </span>
              <span>
                <span style={{ color: "#5ea8ff" }}>—</span> EMA 21 (slow
                trend)
              </span>
            </>
          )}
          {toggles.bb && (
            <span>
              <span style={{ color: "#5ea8ff" }}>—</span> Bollinger Bands
              (how stretched)
            </span>
          )}
          {toggles.superTrend && (
            <span>
              <span style={{ color: "#a78bfa" }}>- -</span> SuperTrend
            </span>
          )}
          {!paused && strike != null && (
            <span>
              <span style={{ color: WARN }}>- -</span> {strikeWord}{" "}
              ${fmtPrice(m.symbol, strike)} · ◆ = price crossed it
            </span>
          )}
          <span>{effTimeframe} candles</span>
        </div>
        {detail?.minuteError && (
          <p className="px-2 pb-1 text-xs text-[var(--warn)]">
            {detail.minuteError}
          </p>
        )}
        {detailQuery.isError && (
          <p className="px-2 pb-1 text-xs text-[var(--warn)]">
            The detail feed (1-minute bars, order book) did not answer —
            showing the 15-minute chart. It retries on its own.
          </p>
        )}
      </section>

      {/* Summary line */}
      {!paused && (
        <div className="mt-3 px-1">
          {yesNow != null ? (
            <p className="text-base text-[var(--text)]">
              Kalshi chance{" "}
              <span className="font-bold" style={{ color: UP }}>
                ▲ Up {Math.round(yesNow)}%
              </span>{" "}
              ·{" "}
              <span className="font-bold" style={{ color: DOWN }}>
                ▼ Down {100 - Math.round(yesNow)}%
              </span>
            </p>
          ) : (
            <p className="text-base text-[var(--dim)]">
              No live Kalshi odds right now.
            </p>
          )}
          {m.price != null && dist != null && closesIn != null && (
            <p className="mt-0.5 font-mono text-sm text-[var(--dim)]">
              ${fmtPrice(m.symbol, m.price)} ·{" "}
              <span
                className="font-bold"
                style={{ color: dist >= 0 ? UP : DOWN }}
              >
                {dist >= 0 ? "▲" : "▼"} $
                {fmtPrice(m.symbol, Math.abs(dist))}{" "}
                {dist >= 0 ? "above" : "below"} {strikeWord}
              </span>{" "}
              · {fmtCountdown(closesIn)} left
            </p>
          )}
          {m.price != null && dist != null && closesIn != null && (
            <p className="mt-1 text-sm text-[var(--text)]">
              {dist === 0
                ? `Price is right on the ${strikeWord} — the next move decides it.`
                : `Price would have to ${dist > 0 ? "fall" : "rise"} ${((Math.abs(dist) / m.price) * 100).toFixed(2)}% in the next ${fmtCountdown(closesIn)} to flip this.`}
            </p>
          )}
          {(detail?.chance.length ?? 0) > 0 && (
            <p className="mt-1 text-xs text-[var(--dim)]">
              The volume bars under the chart are total Kalshi
              contracts traded each minute. Kalshi doesn't publish how
              much of each minute was Up vs Down in one number, so the
              bars are colored by whether Kalshi's chance of Up rose
              (green) or fell (red) that minute.
            </p>
          )}
        </div>
      )}

      <KalshiBookPanel
        book={detail?.book ?? null}
        error={detail?.bookError ?? detail?.kalshiError ?? null}
      />

      <PastCyclesPanel
        symbol={m.symbol}
        cycles={pastCycles}
        delayed={delayed}
      />

      <EdgePanel
        edgeNow={edgeNow}
        display={display}
        thin={thin}
        elapsedSec={elapsed}
        delayed={delayed}
      />

      <BigCards
        symbol={m.symbol}
        strike={strike}
        strikeIsKalshi={strikeIsKalshi}
        livePrice={m.price}
        paused={paused}
        closesInSec={closesIn}
        callLabel={
          paused
            ? "PAUSED"
            : delayed
              ? COMMODITY_DELAY_LABEL.toUpperCase()
              : staleFeed
                ? "⚠ STALE"
                : thin != null && !hasEdge
                  ? "TOO THIN"
                : !a.ready
                  ? "—"
                  : hasEdge
                    ? `EDGE: ${effDir === "up" ? "▲ UP" : "▼ DOWN"}`
                    : `NO EDGE · ${leanPct}% ${effDir === "up" ? "▲ UP" : "▼ DOWN"}`
        }
        callColor={paused || !a.ready ? "var(--dim)" : dirColor(effDir)}
        callSub={callSub}
      />

      <KalshiPanel m={m} a={a} />

      <section
        aria-label="Why this call"
        className="mt-4 rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] p-4"
      >
        <h3 className="flex items-center gap-2 text-base font-bold text-[var(--text)]">
          <Activity size={17} aria-hidden />{" "}
          {hasEdge ? "Why the edge call is" : "Why it's leaning"}{" "}
          {a.ready ? (effDir === "up" ? "UP" : "DOWN") : "coming"}
        </h3>
        {a.ready && !hasEdge && !paused && (
          <p className="mt-2 text-sm text-[var(--dim)]">
            No edge call — our probability does not beat the ask by
            more than fees + spread + safety, so the market looks
            right and we stay quiet. The clues below are what our
            number is made from.
          </p>
        )}
        {a.ready && a.kalshiDirection != null && (
          <div className="mt-3 grid grid-cols-2 gap-2">
            <StatCell
              label="What the Kalshi market says"
              value={`${a.kalshiDirection === "up" ? "UP" : "DOWN"} · Yes ${fmtCents(a.kalshiYesPrice)}${a.kalshiYesChange != null && Math.abs(a.kalshiYesChange) >= 0.5 ? ` (${a.kalshiYesChange >= 0 ? "+" : "−"}${fmtCents(Math.abs(a.kalshiYesChange))} this 15 min)` : ""}`}
              color={a.kalshiDirection === "up" ? UP : DOWN}
              hint="The Yes price is the market's probability of UP. The call starts from it; our chart read adjusts it by at most 10 points."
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
            color={(a.momentum1hPct ?? 0) >= 0 ? UP : DOWN}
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
          <span
            className="font-mono text-2xl font-bold"
            style={{
              color: a.flipRisk >= 65 ? DOWN : a.flipRisk >= 40 ? WARN : UP,
            }}
          >
            {a.flipRisk}%
          </span>
          <span className="text-sm font-semibold text-[var(--text)]">
            {a.flipRiskLabel}
          </span>
        </div>
        <div className="mt-1.5">
          <Meter
            value={a.flipRisk}
            label={`Flip risk ${a.flipRisk} out of 100`}
            color={a.flipRisk >= 65 ? DOWN : a.flipRisk >= 40 ? WARN : UP}
          />
        </div>
        <p className="mt-2 text-sm text-[var(--dim)]">
          This number says how likely the read is to flip sides
          before the window ends, from 0 (rock solid) to 100 (about
          to flip). It comes from how far our chart read sits from
          50%, how much time is left, how much the Yes price has
          moved, and the warning signs below. It is a warning light,
          not a promise.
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
              few 15-minute windows close and the app will start
              keeping score.
            </p>
          ) : (
            (["Strong", "Medium", "Weak"] as StrengthBucket[]).map((b) => {
              const s = accuracyByConfidence(learning, b);
              if (s.total === 0) return null;
              return (
                <p key={b} className="mt-1 text-sm text-[var(--dim)]">
                  {s.total >= 3
                    ? `${b} calls have been right ${s.right} out of ${s.total} times.`
                    : `${b} calls: not enough yet — ${s.total} finished so far.`}
                </p>
              );
            })
          )}
        </div>
      </section>

      {(hasEdge || elapsed >= 600) &&
        !paused &&
        a.underlyingDirection === "down" && (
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
            <TrendingUp size={17} aria-hidden /> It is falling — could
            it bounce back up?
          </h3>
          <div className="mt-3 flex items-baseline justify-between">
            <span
              className="font-mono text-2xl font-bold"
              style={{
                color:
                  a.bounceScore >= 50
                    ? UP
                    : a.bounceScore >= 30
                      ? WARN
                      : DOWN,
              }}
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
              label={`Bounce signs ${a.bounceScore} percent showing`}
              color={
                a.bounceScore >= 50
                  ? UP
                  : a.bounceScore >= 30
                    ? WARN
                    : DOWN
              }
            />
          </div>
          <p className="mt-2 text-sm font-medium text-[var(--text)]">
            {a.bounceVerdict}
          </p>
          {a.support != null && (
            <p className="mt-1 text-sm text-[var(--dim)]">
              Buyers need to hold the floor at $
              {fmtPrice(m.symbol, a.support)} — the lowest price of
              the last 5 hours. If a candle closes below it, the
              bounce idea is off.
            </p>
          )}
          <div className="mt-3">
            <SignalList signals={a.bounceSignals} hitMeans="good" />
          </div>
        </section>
      )}

      {(hasEdge || elapsed >= 600) &&
        !paused &&
        a.underlyingDirection === "up" && (
        <section
          aria-label="Pullback watch"
          className="mt-4 rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] p-4"
        >
          <h3 className="flex items-center gap-2 text-base font-bold text-[var(--text)]">
            <TrendingDown size={17} aria-hidden /> What would flip it
            down?
          </h3>
          <p className="mt-2 text-sm text-[var(--text)]">
            The call stays UP while the warning signs above stay
            quiet. The first real crack would be one candle (15
            minutes) closing below the floor at $
            {fmtPrice(m.symbol, a.support)} — the lowest price of the
            last 5 hours — while the fast trend line slips under the
            slow one. That mix is what flipped past trends in this
            data.
          </p>
        </section>
      )}

      <p className="mt-4 font-mono text-xs text-[var(--dim)]">
        Prices come from Yahoo Finance. Kalshi prices, odds, volume
        and the order book come from Kalshi. Everything refreshes
        every 10 seconds. Two numbers: what the market thinks and
        what we think. A call happens only when our number beats
        the ask by more than fees + spread + safety (from minute
        2); otherwise the market looks right and there is no call.
        Our number starts from Kalshi's Yes midpoint — the
        market's probability of UP — with our chart read adjusting
        it by at most 10 points for the price trend. The LEANING
        marker shows which way the lean pointed in the first
        minute; EDGE shows where an edge call fired. Last trade {fmtTimeSec(m.marketTime)} · numbers as
        of {m.asOf ? fmtTimeSec(Date.parse(m.asOf) / 1000) : "—"}.
        This is a reading of the charts, not financial advice.
      </p>
    </div>
  );
}
type Tab = "all" | "crypto" | "commodity" | "leaders";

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
  // Commodity cards hide while their contracts aren't trading
  // (exchange closed): a wall of PAUSED cards helps nobody. A plain
  // note names what's closed instead. They return on their own
  // when trading resumes.
  // Commodity feeds run ~10 minutes delayed, so "closed" means
  // no trade for 25+ minutes — delayed-but-trading cards stay
  // visible, labeled Delayed ~10 min, with edge calls blocked.
  const closedCommodities = markets.filter(
    (x) =>
      x.kind === "commodity" &&
      (x.marketTime == null ||
        nowSec - x.marketTime > COMMODITY_TRADING_MAX_AGE_SEC),
  );
  const visible = (
    tab === "all" || tab === "leaders"
      ? markets
      : markets.filter((x) => x.kind === tab)
  ).filter((x) => !closedCommodities.includes(x));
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
    { id: "leaders", label: "Leaders" },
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
        ) : (
          <>
            <MarketClock markets={markets} nowSec={nowSec} />
            <div
              className="mb-3 flex flex-wrap gap-2"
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
                    aria-label={t.id === "leaders" ? "Show Leaders race" : `Show ${t.label} markets`}
                    onClick={() => setTab(t.id)}
                    className="rounded-full px-3.5 py-2 text-sm font-semibold sm:px-4"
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
            {tab === "leaders" ? (
              <Suspense
                fallback={
                  <p className="py-16 text-center font-mono text-sm text-[var(--dim)]">
                    Loading the Leaders race…
                  </p>
                }
              >
                <LeadersView nowSec={nowSec} onSelect={handleSelect} />
              </Suspense>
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
            {closedCommodities.length > 0 && tab !== "crypto" && (
              <p className="mb-3 rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] px-4 py-3 text-sm text-[var(--dim)]">
                <span className="font-semibold text-[var(--text)]">
                  Commodities are closed right now
                </span>{" "}
                — {closedCommodities.map((x) => x.name).join(", ")}.
                Their cards come back on their own when futures trading
                resumes (usually Sunday evening US time).
              </p>
            )}
            <div className="grid grid-cols-1 gap-3 min-[480px]:grid-cols-2 xl:grid-cols-3">
              {visible.map((m) => (
                <MarketCard
                  key={m.symbol}
                  m={m}
                  onSelect={handleSelect}
                  display={confirmed.get(m.symbol) ?? null}
                  hold={holdFor(m.symbol)}
                  shared={shared}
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
              shows two numbers — what the market thinks and what we
              think. A call happens only when our number beats the
              price you'd pay (the ask) by more than Kalshi's fee +
              the spread + a safety margin; most windows the honest
              answer is "market looks right — no edge". Edge calls
              are logged as paper trades and scored in public below.
              Our number starts from Kalshi's Yes midpoint — the
              market's probability of UP — adjusted by at most 10
              points for the price trend. Commodity cards are
              labeled Delayed ~10 min: their price feed runs about
              10 minutes behind, so our chart read there is stale
              (Kalshi's probability is live) and no edge calls are
              made on commodities. Prices: Yahoo Finance and
              Kalshi. Educational tool — not financial advice; trade
              responsibly.
            </p>
            <p className="mt-3 text-center font-mono text-xs text-[var(--dim)]">
              Educational tool — not financial advice.
            </p>
            <p className="mt-2 text-center font-mono text-xs text-[var(--dim)]">
              {paperLine(shared)}
            </p>
            <p className="mt-2 text-center font-mono text-xs text-[var(--dim)]">
              {scoreboardLine(shared)}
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
          </>
        )}
      </main>
      {showWelcome && <Welcome onClose={handleCloseWelcome} />}
    </div>
  );
}
