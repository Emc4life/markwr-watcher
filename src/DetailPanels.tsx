// Detail-view panels below the chart: indicators menu, KALSHI BOOK
// order book, PAST CYCLES table, EDGE CHECK panel, and the big
// strike / live price / time left / current call cards. Plain words
// throughout; every number says what it means.

import { useState } from "react";
import { ChevronDown, SlidersHorizontal } from "lucide-react";
import type { BookLevel, DetailBook } from "./api";
import {
  fmtCents,
  fmtClock,
  fmtCountdown,
  fmtPrice,
  fmtTime,
} from "./format";
import type { ConfirmedCall, EdgeEvaluation } from "./learning";

const UP = "var(--up)";
const DOWN = "var(--down)";

// --- Indicators menu -----------------------------------------------------

export interface IndicatorToggles {
  ema: boolean;
  bb: boolean;
  superTrend: boolean;
  rsi: boolean;
  macd: boolean;
  stochastic: boolean;
  squeeze: boolean;
  waveTrend: boolean;
  chance: boolean;
}

export const DEFAULT_TOGGLES: IndicatorToggles = {
  ema: true,
  bb: false,
  superTrend: false,
  rsi: true,
  macd: false,
  stochastic: false,
  squeeze: false,
  waveTrend: false,
  chance: true,
};

const TOGGLES_KEY = "mw-indicators-v1";

export function loadToggles(): IndicatorToggles {
  try {
    const raw = window.localStorage.getItem(TOGGLES_KEY);
    if (!raw) return DEFAULT_TOGGLES;
    const parsed = JSON.parse(raw) as Partial<IndicatorToggles>;
    return { ...DEFAULT_TOGGLES, ...parsed };
  } catch {
    return DEFAULT_TOGGLES;
  }
}

export function saveToggles(t: IndicatorToggles): void {
  try {
    window.localStorage.setItem(TOGGLES_KEY, JSON.stringify(t));
  } catch {
    // Blocked storage: toggles just don't persist.
  }
}

const MENU: {
  group: string;
  items: { key: keyof IndicatorToggles; label: string; hint: string }[];
}[] = [
  {
    group: "On the candles",
    items: [
      { key: "ema", label: "EMA 9 / 21", hint: "trend lines" },
      { key: "bb", label: "Bollinger Bands", hint: "how stretched" },
      { key: "superTrend", label: "SuperTrend", hint: "trend line" },
    ],
  },
  {
    group: "Under the chart",
    items: [
      { key: "rsi", label: "RSI", hint: "push score" },
      { key: "macd", label: "MACD", hint: "push" },
      { key: "stochastic", label: "Stochastic", hint: "push" },
      { key: "squeeze", label: "Squeeze Momentum", hint: "breakout" },
      { key: "waveTrend", label: "WaveTrend", hint: "push" },
      { key: "chance", label: "Kalshi chance of Up", hint: "Kalshi odds line" },
    ],
  },
];

export function IndicatorsMenu({
  toggles,
  onChange,
}: {
  toggles: IndicatorToggles;
  onChange: (t: IndicatorToggles) => void;
}) {
  const [open, setOpen] = useState(false);
  const activeCount = Object.values(toggles).filter(Boolean).length;
  return (
    <div className="relative">
      <button
        type="button"
        aria-expanded={open}
        aria-label="Choose which indicators show on the chart"
        onClick={() => setOpen((v) => !v)}
        className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border)] bg-[var(--surface-2)] px-3 py-2 text-sm font-semibold text-[var(--text)]"
      >
        <SlidersHorizontal size={15} aria-hidden />
        Indicators
        <span
          className="rounded-full px-1.5 font-mono text-xs font-bold"
          style={{ background: "var(--warn)", color: "#0a0e14" }}
        >
          {activeCount}
        </span>
        <ChevronDown
          size={15}
          aria-hidden
          style={{ transform: open ? "rotate(180deg)" : undefined }}
        />
      </button>
      {open && (
        <div className="absolute left-0 top-full z-30 mt-1.5 w-72 max-w-[86vw] rounded-xl border border-[var(--border)] bg-[var(--surface)] p-2 shadow-2xl">
          {MENU.map((g) => (
            <div key={g.group} className="mb-1">
              <div className="px-2 pb-1 pt-2 font-mono text-[11px] font-bold tracking-wider text-[var(--dim)]">
                {g.group.toUpperCase()}
              </div>
              {g.items.map((item) => {
                const on = toggles[item.key];
                return (
                  <button
                    key={item.key}
                    type="button"
                    role="switch"
                    aria-checked={on}
                    aria-label={`${item.label} — ${item.hint}`}
                    onClick={() =>
                      onChange({ ...toggles, [item.key]: !on })
                    }
                    className="flex w-full items-center gap-2 rounded-lg px-2 py-2 text-left active:bg-[var(--surface-2)]"
                  >
                    <span
                      aria-hidden
                      className="flex h-5 w-9 shrink-0 items-center rounded-full px-0.5 transition-colors"
                      style={{
                        background: on ? "var(--up)" : "var(--border)",
                        justifyContent: on ? "flex-end" : "flex-start",
                      }}
                    >
                      <span className="h-4 w-4 rounded-full bg-white" />
                    </span>
                    <span className="flex-1 text-sm font-semibold text-[var(--text)]">
                      {item.label}
                    </span>
                    <span className="text-xs text-[var(--dim)]">
                      {item.hint}
                    </span>
                  </button>
                );
              })}
            </div>
          ))}
          <p className="px-2 pb-1 pt-1 text-xs text-[var(--dim)]">
            Your choices are remembered on this device.
          </p>
        </div>
      )}
    </div>
  );
}

// --- KALSHI BOOK -----------------------------------------------------------

function BookSide({
  title,
  color,
  asks,
  bids,
  maxQty,
}: {
  title: string;
  color: string;
  asks: BookLevel[];
  bids: BookLevel[];
  maxQty: number;
}) {
  const row = (l: BookLevel, side: "ask" | "bid") => (
    <div
      key={`${side}-${l.price}`}
      className="relative flex items-center justify-between px-2 py-1 font-mono text-sm"
    >
      <span
        aria-hidden
        className="absolute inset-y-0 right-0 rounded"
        style={{
          width: `${Math.max(2, (l.qty / maxQty) * 100)}%`,
          background: `color-mix(in srgb, ${side === "ask" ? DOWN : UP} 16%, transparent)`,
        }}
      />
      <span
        className="relative font-bold"
        style={{ color: side === "ask" ? DOWN : UP }}
      >
        {fmtCents(l.price)}
      </span>
      <span className="relative text-[var(--text)]">
        {Math.round(l.qty).toLocaleString("en-US")}
      </span>
    </div>
  );
  return (
    <div className="min-w-0 flex-1">
      <div className="flex items-baseline justify-between px-2">
        <span className="text-sm font-bold" style={{ color }}>
          {title}
        </span>
        <span className="font-mono text-[11px] text-[var(--dim)]">Qty</span>
      </div>
      <div className="mt-1">
        {[...asks].reverse().map((l) => row(l, "ask"))}
      </div>
      <div className="my-1 border-t border-dashed border-[var(--border)]" />
      <div>{bids.map((l) => row(l, "bid"))}</div>
    </div>
  );
}

export function KalshiBookPanel({
  book,
  error,
}: {
  book: DetailBook | null;
  error: string | null;
}) {
  const maxQty = book
    ? Math.max(
        1,
        ...[...book.upAsks, ...book.upBids, ...book.downAsks, ...book.downBids].map(
          (l) => l.qty,
        ),
      )
    : 1;
  const upWaiting = book
    ? [...book.upAsks, ...book.upBids].reduce((s, l) => s + l.qty, 0)
    : 0;
  const downWaiting = book
    ? [...book.downAsks, ...book.downBids].reduce((s, l) => s + l.qty, 0)
    : 0;
  const imbalance =
    book && upWaiting + downWaiting > 0
      ? Math.abs(upWaiting - downWaiting) / (upWaiting + downWaiting) < 0.08
        ? "About the same amount of money is waiting on both sides."
        : upWaiting > downWaiting
          ? "More money is waiting on Up than Down."
          : "More money is waiting on Down than Up."
      : null;
  return (
    <section
      aria-label="Kalshi order book"
      className="mt-4 rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] p-4"
    >
      <h3 className="font-mono text-base font-bold tracking-wide text-[var(--text)]">
        KALSHI BOOK
      </h3>
      {!book ? (
        <p className="mt-2 text-sm text-[var(--dim)]">
          {error ?? "No Kalshi bet is open right now, so there is no book to show."}
        </p>
      ) : (
        <>
          <div className="mt-2 flex gap-3">
            <BookSide
              title="▲ Up"
              color={UP}
              asks={book.upAsks}
              bids={book.upBids}
              maxQty={maxQty}
            />
            <BookSide
              title="▼ Down"
              color={DOWN}
              asks={book.downAsks}
              bids={book.downBids}
              maxQty={maxQty}
            />
          </div>
          {book.spread != null && (
            <p className="mt-2 text-center font-mono text-xs text-[var(--dim)]">
              spread {fmtCents(book.spread)}
            </p>
          )}
          {imbalance && (
            <p className="mt-1.5 text-sm font-medium text-[var(--text)]">
              {imbalance}
            </p>
          )}
          <p className="mt-1 text-sm text-[var(--dim)]">
            This is everyone waiting to trade. Red prices are what
            sellers are asking; green prices are what buyers are
            offering. Qty is how many tickets are waiting at that
            price — the longer the bar, the more tickets. The spread
            is the gap between the best buy and sell price; a small
            spread means lots of people are trading.
          </p>
        </>
      )}
    </section>
  );
}

// --- PAST CYCLES -----------------------------------------------------------

export interface PastCycle {
  w: number; // window start, epoch seconds
  start: number;
  end: number;
  result: "up" | "down";
  call: "up" | "down" | null; // our locked call, when recorded
  held: boolean | null; // call held to the close without flipping
  right: boolean | null; // call matched the result
  flipAtMin?: number | null; // minute the locked call first flipped, when known
  satOut?: boolean; // legacy: window sat out at the old lock check
  satOutReason?: "flip" | "thin";
  edgeMinute?: number | null;
  pnlPts?: number | null;
}

export function PastCyclesPanel({
  symbol,
  cycles,
  delayed = false,
}: {
  symbol: string;
  cycles: PastCycle[];
  delayed?: boolean;
}) {
  return (
    <section
      aria-label="Past cycles"
      className="mt-4 rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] p-4"
    >
      <h3 className="font-mono text-base font-bold tracking-wide text-[var(--text)]">
        PAST CYCLES
      </h3>
      {cycles.length === 0 ? (
        <p className="mt-2 text-sm text-[var(--dim)]">
          No finished 15-minute windows to show yet.
        </p>
      ) : (
        <div className="mt-2 overflow-x-auto">
          <table className="w-full font-mono text-sm">
            <thead>
              <tr className="text-left text-xs text-[var(--dim)]">
                <th className="py-1 pr-2 font-semibold">Cycle</th>
                <th className="py-1 pr-2 font-semibold">Start</th>
                <th className="py-1 pr-2 font-semibold">End</th>
                <th className="py-1 pr-2 font-semibold">Result</th>
                <th className="py-1 font-semibold">Our call</th>
              </tr>
            </thead>
            <tbody>
              {cycles.map((c) => (
                <tr key={c.w} className="border-t border-[var(--border)]">
                  <td className="py-1.5 pr-2 text-[var(--text)]">
                    {fmtClock(c.w)}
                  </td>
                  <td className="py-1.5 pr-2 text-[var(--dim)]">
                    {fmtPrice(symbol, c.start)}
                  </td>
                  <td
                    className="py-1.5 pr-2 font-semibold"
                    style={{ color: c.result === "up" ? UP : DOWN }}
                  >
                    {fmtPrice(symbol, c.end)}
                  </td>
                  <td className="py-1.5 pr-2">
                    <span
                      className="rounded px-2 py-0.5 text-xs font-bold"
                      style={{
                        color: c.result === "up" ? UP : DOWN,
                        background: `color-mix(in srgb, ${c.result === "up" ? UP : DOWN} 16%, transparent)`,
                      }}
                    >
                      {c.result === "up" ? "▲ UP" : "▼ DOWN"}
                    </span>
                  </td>
                  <td className="py-1.5 text-xs text-[var(--dim)]">
                    {c.call == null ? (
                      c.satOut ? (
                        <span style={{ color: "var(--warn)" }}>
                          {c.satOutReason === "thin"
                            ? "sat out — too thin (old rules)"
                            : "sat out — too flippy (old rules)"}
                        </span>
                      ) : delayed ? (
                        "no call — delayed feed"
                      ) : (
                        "no edge"
                      )
                    ) : (
                      <span>
                        <span
                          className="font-bold"
                          style={{
                            color: c.call === "up" ? UP : DOWN,
                          }}
                        >
                          {c.call === "up" ? "▲ UP" : "▼ DOWN"}
                        </span>{" "}
                        {c.right ? "· right" : "· wrong"}
                        {c.edgeMinute != null
                          ? ` · edge min ${c.edgeMinute}${c.pnlPts != null ? ` · paper ${c.pnlPts >= 0 ? "+" : "−"}${Math.abs(c.pnlPts).toFixed(1)} pts` : ""}`
                          : ""}
                        {c.held === false
                          ? c.flipAtMin != null
                            ? ` · flipped ${c.flipAtMin} min in (${fmtTime(c.w + c.flipAtMin * 60)})`
                            : " · flipped"
                          : ""}
                      </span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <p className="mt-2 text-sm text-[var(--dim)]">
        The last {cycles.length || 10} finished 15-minute windows:
        where the price started, where it ended, and which way it
        went. Since Dec 13, 2026 a call happens only when our
        probability beat the ask by more than fees + spread +
        safety — "no edge" windows are the market looking right,
        and edge calls show their paper result. Older rows are
        from the previous locked-call rules.
        {delayed
          ? " Since Dec 14, 2026 commodities get no edge calls: their price feed is delayed ~10 min, so our chart read is stale (Kalshi's probability stays live)."
          : ""}
      </p>
    </section>
  );
}

// --- Edge check ---------------------------------------------------------------

export function EdgePanel({
  edgeNow,
  display,
  thin,
  elapsedSec,
  delayed = false,
}: {
  edgeNow: EdgeEvaluation | null;
  display: ConfirmedCall | null;
  thin: "spread" | "volume" | null;
  elapsedSec: number;
  delayed?: boolean;
}) {
  const fired = display?.status === "edge";
  return (
    <section
      aria-label="Edge check"
      className="mt-4 rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] p-4"
    >
      <h3 className="font-mono text-base font-bold tracking-wide text-[var(--text)]">
        EDGE CHECK
      </h3>
      <p className="mt-2 text-sm text-[var(--dim)]">
        A call happens only when our probability beats the price
        you'd pay (the ask) by more than Kalshi's fee + the spread +
        a 2-point safety margin. That is our model disagreeing
        enough to speak — not proven edge. Backtests say beating
        the market price is hard, so most windows the answer is no
        call, and the paper-trading scoreboard keeps the receipts.
      </p>
      {delayed ? (
        <p className="mt-2 text-sm font-semibold text-[var(--text)]">
          Blocked on commodities: the price feed is delayed ~10
          min, so our chart read is stale and no edge call is made
          here, however big the gap looks. Kalshi's probability
          above is live.
        </p>
      ) : fired ? (
        <p className="mt-2 text-sm font-semibold text-[var(--text)]">
          Edge fired this window: {display.edgeDir === "up" ? "▲ UP" : "▼ DOWN"},
          paper trade at ask {fmtCents(display.edgeAsk)}, edge +
          {display.edgeAfterFeesPts?.toFixed(1)} after fees.
        </p>
      ) : thin != null ? (
        <p className="mt-2 text-sm font-semibold text-[var(--text)]">
          Too thin to call right now — no edge call while the book is
          this quiet.
        </p>
      ) : elapsedSec < 120 ? (
        <p className="mt-2 text-sm font-semibold text-[var(--text)]">
          Watching — edge checks start at minute 2, to skip opening
          noise.
        </p>
      ) : edgeNow == null ? (
        <p className="mt-2 text-sm font-semibold text-[var(--text)]">
          No live two-sided quote, so there is no ask to beat.
        </p>
      ) : (
        <p className="mt-2 text-sm font-semibold text-[var(--text)]">
          Closest side {edgeNow.dir === "up" ? "▲ UP" : "▼ DOWN"}:
          ask {fmtCents(edgeNow.ask)}, fee {edgeNow.feePts.toFixed(1)}{" "}
          pts + spread {edgeNow.spreadPts.toFixed(1)} + safety 2 =
          buffer {edgeNow.bufferPts.toFixed(1)}. Gap after all that:{" "}
          {edgeNow.edgeAfterFeesPts.toFixed(1)} pts — needs to be
          above 0.
        </p>
      )}
    </section>
  );
}

// --- Big cards ----------------------------------------------------------------

function BigCard({
  label,
  value,
  sub,
  color,
}: {
  label: string;
  value: string;
  sub?: string;
  color?: string;
}) {
  return (
    <div className="rounded-[var(--radius)] border border-[var(--border)] bg-[var(--surface)] px-4 py-4 text-center">
      <div className="font-mono text-xs font-bold tracking-wider text-[var(--dim)]">
        {label}
      </div>
      <div
        className="mt-1 font-mono text-3xl font-bold tabular-nums"
        style={{ color: color ?? "var(--text)" }}
      >
        {value}
      </div>
      {sub && <div className="mt-1 text-sm text-[var(--dim)]">{sub}</div>}
    </div>
  );
}

export function BigCards({
  symbol,
  strike,
  strikeIsKalshi,
  livePrice,
  paused,
  closesInSec,
  callLabel,
  callColor,
  callSub,
}: {
  symbol: string;
  strike: number | null;
  strikeIsKalshi: boolean;
  livePrice: number | null;
  paused: boolean;
  closesInSec: number | null;
  callLabel: string;
  callColor?: string;
  callSub?: string;
}) {
  return (
    <div className="mt-4 grid grid-cols-1 gap-3 min-[480px]:grid-cols-2">
      <BigCard
        label={strikeIsKalshi ? "STRIKE PRICE" : "TARGET PRICE"}
        value={strike != null ? `$${fmtPrice(symbol, strike)}` : "—"}
        sub={
          strikeIsKalshi
            ? "Kalshi's price to beat. End above it and Up wins."
            : "The price when this 15 minutes started. End above it and Up wins."
        }
        color="var(--warn)"
      />
      <BigCard
        label={paused ? "LAST PRICE · PAUSED" : "LIVE PRICE"}
        value={livePrice != null ? `$${fmtPrice(symbol, livePrice)}` : "—"}
        sub={
          paused
            ? "The market is closed right now."
            : "Updating every 10 seconds."
        }
        color={paused ? "var(--dim)" : undefined}
      />
      <BigCard
        label="TIME LEFT"
        value={closesInSec != null ? fmtCountdown(closesInSec) : "—"}
        sub="until this 15 minutes closes"
        color="var(--warn)"
      />
      <BigCard
        label="CURRENT CALL"
        value={callLabel}
        sub={callSub}
        color={callColor}
      />
    </div>
  );
}
