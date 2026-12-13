// The call block shown on every card and at the top of the detail
// view: probability lean for the first 7 minutes, then the locked
// CALL — or the lean plus "No call this window — too likely to
// flip" when the window sat out at the lock check. The flip
// warning shows in every phase whenever flip risk is elevated.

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
  HARD_CALL_ELAPSED_SEC,
  type ConfirmedCall,
  type LockStatus,
} from "./learning";
import { fmtAgo, fmtCents, fmtCountdown } from "./format";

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

/**
 * Seconds until the 7-minute lock check for the current window, or
 * null once the check is due. Before it, the card shows a
 * probability lean; at the check the call locks only if flip risk
 * is under 40 — otherwise there is no call that window at all.
 */
export function lockCheckInSec(nowSec: number): number | null {
  const elapsed = nowSec - Math.floor(nowSec / 900) * 900;
  return elapsed < HARD_CALL_ELAPSED_SEC
    ? HARD_CALL_ELAPSED_SEC - elapsed
    : null;
}

/**
 * The lean percentage to display. Early in the window the readings
 * are thin — Kalshi's Yes price has barely had time to move — so
 * the lean starts closer to 50% and reaches its full strength by
 * the lock check, as more of the window is observed.
 */
export function leanDisplayPct(a: Analysis, nowSec: number): number {
  const elapsed = nowSec - Math.floor(nowSec / 900) * 900;
  const factor =
    0.25 + 0.75 * Math.min(1, elapsed / HARD_CALL_ELAPSED_SEC);
  return Math.max(51, Math.round(50 + (a.leanPct - 50) * factor));
}

function CallBadge({
  a,
  big = false,
  lockStatus = "pending",
  leanPct = 50,
  paused = false,
  dir = null,
  lockConfidence = null,
}: {
  a: Analysis;
  big?: boolean;
  /**
   * The window's lock decision. Pending (before the 7-minute check)
   * and sat-out (flip risk was 40+ at the check — no call this
   * window) show the probability lean; locked shows the CALL.
   */
  lockStatus?: LockStatus;
  /** The lean percentage to display (already damped for early readings). */
  leanPct?: number;
  /** Feed is paused (market closed): no lean or call on a paused feed. */
  paused?: boolean;
  /**
   * The confirmed (displayed) call direction, from on-device
   * learning. Once locked, the badge shows this — it only changes
   * after the new direction shows up on 2 polls in a row — instead
   * of the raw direction, which can flip on one wobbly reading.
   */
  dir?: "up" | "down" | null;
  /** Confidence frozen at the lock, shown on the CALL badge. */
  lockConfidence?: number | null;
}) {
  if (a.ready && paused) {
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
        <span>PAUSED — market closed</span>
        <span className="ml-auto hidden font-sans text-xs font-normal sm:inline">
          no lean while it is closed
        </span>
      </div>
    );
  }
  if (a.ready && lockStatus !== "locked") {
    // The probability lean: the side the call would take right now,
    // as one plain percentage. Dashed border = not a locked call.
    const leanDir = a.direction === "down" ? "down" : "up";
    return (
      <div
        className={`flex items-center gap-2 rounded-lg font-mono font-bold transition-colors duration-500 ${
          big ? "px-4 py-3 text-xl" : "px-3 py-2 text-sm"
        }`}
        style={{
          color: dirColor(leanDir),
          background: `color-mix(in srgb, ${dirColor(leanDir)} 10%, transparent)`,
          border: `1px dashed color-mix(in srgb, ${dirColor(leanDir)} 55%, transparent)`,
        }}
        aria-live="off"
      >
        <DirIcon d={leanDir} size={big ? 26 : 18} />
        <span>
          {leanPct}% chance this ends {leanDir === "up" ? "UP" : "DOWN"}
        </span>
        <span className="ml-auto font-sans text-xs font-normal opacity-80">
          lean
        </span>
      </div>
    );
  }
  const label = !a.ready
    ? "Still gathering candles…"
    : (dir ?? a.direction) === "up"
      ? "CALL: UP"
      : "CALL: DOWN";
  const shownDir = dir ?? a.direction;
  const conf = lockConfidence ?? a.confidence;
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
          {conf}% sure
        </span>
      )}
    </div>
  );
}

/**
 * The flip warning, in plain words. It shows whenever flip risk is
 * elevated (40 or higher) — in every phase, whether the call locks
 * or not: during the lean, after a lock, and in sat-out windows.
 * The card gives ONE answer; this line only says how steady it is.
 * The opposite direction is named only as the thing that might
 * happen, never as an alternative call. Renders nothing when the
 * reading looks steady.
 */
function FlipWarning({
  a,
  nowSec,
  display = null,
  lockStatus = "pending",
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
  lockStatus?: LockStatus;
}) {
  if (!a.ready) return null;
  const effDir = display?.direction ?? a.direction;
  if (
    lockStatus === "locked" &&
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
    const text =
      lockStatus === "locked"
        ? `Heads up — even though this call locked, it could flip to ${opp} soon, so keep watching it.`
        : lockStatus === "sat-out"
          ? `The lean itself could flip to ${opp} soon — that is exactly why there is no call this window.`
          : `Heads up — the lean could flip to ${opp} soon, so keep watching it.`;
    return (
      <p
        className="mt-2 flex items-start gap-1.5 text-sm font-medium"
        style={{ color: WARN }}
      >
        <TriangleAlert size={15} className="mt-0.5 shrink-0" aria-hidden />
        <span>{text}</span>
      </p>
    );
  }
  return null;
}

/**
 * The call block under each card and at the top of the detail view.
 * For the first 7 minutes it shows the probability lean with a
 * countdown to the lock check; after the check it shows the locked
 * CALL, or the lean plus the no-call note when the window sat out.
 * The flip warning shows in every phase whenever flip risk is
 * elevated. It owns its own one-second clock so the countdown ticks
 * without re-rendering the whole card.
 */
export function CallArea({
  a,
  big = false,
  display = null,
  hold = null,
  marketTime = null,
}: {
  a: Analysis;
  big?: boolean;
  /** The confirmed (displayed) call + lock decision, from learning. */
  display?: ConfirmedCall | null;
  /**
   * The learned hold line for this market ("Locked calls like this
   * one have held 8 times out of 10.") or the still-learning note.
   * Null until finished windows exist; shown only once locked.
   */
  hold?: string | null;
  /** Last trade time, epoch seconds — decides the paused state. */
  marketTime?: number | null;
}) {
  const nowSec = useNowSec();
  const lockIn = a.ready ? lockCheckInSec(nowSec) : null;
  const lockStatus: LockStatus =
    lockIn != null ? "pending" : (display?.lockStatus ?? "pending");
  const paused = marketTime == null || nowSec - marketTime > 180;
  return (
    <>
      <CallBadge
        a={a}
        big={big}
        lockStatus={lockStatus}
        leanPct={leanDisplayPct(a, nowSec)}
        paused={paused}
        dir={lockStatus === "locked" ? (display?.direction ?? null) : null}
        lockConfidence={display?.lockConfidence ?? null}
      />
      {paused ? (
        <p className="mt-2 text-xs text-[var(--dim)]">
          The market is closed right now, so there is no lean. It
          wakes up on its own when trading starts again.
        </p>
      ) : lockStatus === "pending" ? (
        <>
          <LeanNote a={a} lockCheckIn={lockIn} />
          <FlipWarning
            a={a}
            nowSec={nowSec}
            display={display}
            lockStatus={lockStatus}
          />
        </>
      ) : lockStatus === "sat-out" ? (
        <>
          <p className="mt-2 text-sm font-medium">
            No call this window — too likely to flip.
            {display?.lockFlipRisk != null && (
              <span className="font-normal text-[var(--dim)]">
                {" "}
                Flip risk was {display.lockFlipRisk} at the 7-minute
                check, so we sat this one out. The lean above keeps
                updating until the window ends.
              </span>
            )}
          </p>
          <FlipWarning
            a={a}
            nowSec={nowSec}
            display={display}
            lockStatus={lockStatus}
          />
        </>
      ) : (
        <>
          <FlipWarning
            a={a}
            nowSec={nowSec}
            display={display}
            lockStatus={lockStatus}
          />
          {hold && (
            <p className="mt-1.5 text-xs text-[var(--dim)]">{hold}</p>
          )}
        </>
      )}
    </>
  );
}

/**
 * While the lock check is still coming, say when it lands and show
 * the readings the lean is made from — the Kalshi Yes movement and
 * the underlying trend — clearly labeled as a lean, not the call.
 */
function LeanNote({
  a,
  lockCheckIn,
}: {
  a: Analysis;
  lockCheckIn: number | null;
}) {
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
      {lockCheckIn != null
        ? `Lock check in ${fmtCountdown(lockCheckIn)} — 7 minutes into this 15 minutes, the call locks only if flip risk is under 40. This is a lean, not the call yet.`
        : "Lock check due — the call locks only if flip risk is under 40. This is a lean, not the call yet."}{" "}
      So far: {kalshiTxt} · 15-min trend leans {trendWord}.
    </p>
  );
}

