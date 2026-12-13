// Trend engine for 15-minute candles, combined with the live Kalshi
// 15-minute contract.
//
// The underlying side is deterministic technical analysis over the candle
// series the server returns: EMA trend, MACD, RSI, momentum, the last
// 5 closed candles' up/down push and candle structure combine into
// one score in [-1, 1]. The Kalshi side comes
// ONLY from the Yes price's movement over the current 15-minute window
// (live Yes minus the Yes price at the window start, from the
// contract's candlesticks): a rising Yes price points Kalshi UP and a falling one
// points Kalshi DOWN, whatever the Yes level is. The Yes price LEVEL
// (above / below 50¢) is shown as information only and never decides
// the Kalshi side or the call. With no real Yes movement yet, Kalshi
// gives no direction and the call rests on the underlying trend alone.
// The CALL combines both: when Kalshi and the
// underlying trend agree, confidence is boosted; when they disagree,
// the CALL follows Kalshi and the disagreement is reported on the
// Analysis (kalshiAgrees / callFollowsKalshi / underlyingDirection vs
// kalshiDirection) so the card and detail view can show both sides.
// The same direction also drives the probability lean shown for the
// first 7 minutes of the window (leanPct, mapped from confidence);
// at 7 minutes in the call locks only if flip risk is under 40 —
// otherwise there is no call that window at all.
// A scan back over recent candles detects when the underlying call last
// flipped, and exhaustion signals estimate how likely the current trend
// is to flip next. The downtrend "bounce" panel scores the classic
// reversal signals that say a falling market is setting up to turn
// back up.

export interface Candle {
  t: number;
  o: number;
  h: number;
  l: number;
  c: number;
  v: number | null;
}

export type Direction = "up" | "down" | "flat";

/** The live Kalshi signal the server returns for a market, if any. */
export interface KalshiSignal {
  yesPrice: number | null; // cents, 0–100
  yesStart: number | null; // Yes price at the window start, cents
  yesChange: number | null; // cents, live Yes − yesStart
  yesTrend: "up" | "down" | "flat" | null; // movement over this window
}

export interface SignalCheck {
  label: string;
  hit: boolean;
  detail: string;
}

export interface Analysis {
  ready: boolean;
  direction: Direction; // the final CALL direction (follows Kalshi on disagreement); also the probability lean's side
  confidence: number; // 0..100, for the final call
  leanPct: number; // 51..92 — chance the lean side ends the window, mapped from confidence
  strengthLabel: string;
  score: number; // -1..1, the final call's score
  // The two sides behind the call, shown separately in the UI.
  underlyingDirection: Direction; // 15-minute candle trend only
  underlyingScore: number; // -1..1
  underlyingConfidence: number; // 0..100
  kalshiDirection: Direction | null; // Kalshi side from Yes movement only; null when the Yes price has not moved this window (or no live contract price)
  kalshiScore: number | null; // -1..1
  kalshiYesPrice: number | null; // cents
  kalshiYesStart: number | null; // cents
  kalshiYesChange: number | null; // cents over this window
  kalshiYesTrend: "up" | "down" | "flat" | null;
  kalshiAgrees: boolean | null; // null when there is no Kalshi signal
  callFollowsKalshi: boolean; // true when the sides disagreed and the call took Kalshi's side
  reasons: string[];
  emaFast: number | null;
  emaSlow: number | null;
  rsi: number | null;
  macdHist: number | null;
  momentum1hPct: number | null; // % change over the last 4 candles (1 hour)
  flipDetected: boolean;
  flipFrom: Direction | null;
  flipAt: number | null; // epoch seconds of the candle where the call flipped
  flipRisk: number; // 0..100 — chance the current trend flips soon
  flipRiskLabel: string;
  flipFactors: SignalCheck[];
  bounceScore: number; // 0..100 — downtrend reversal setup strength
  bounceVerdict: string;
  bounceSignals: SignalCheck[];
  support: number | null;
  resistance: number | null;
}

function emaSeries(values: number[], period: number): number[] {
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

function rsiAt(closes: number[], end: number, period = 14): number | null {
  if (end < period) return null;
  let gains = 0;
  let losses = 0;
  for (let i = end - period + 1; i <= end; i++) {
    const d = (closes[i] ?? 0) - (closes[i - 1] ?? 0);
    if (d >= 0) gains += d;
    else losses -= d;
  }
  if (losses === 0) return 100;
  const rs = gains / losses;
  return 100 - 100 / (1 + rs);
}

function atrAt(candles: Candle[], end: number, period = 14): number {
  let sum = 0;
  let n = 0;
  for (let i = Math.max(1, end - period + 1); i <= end; i++) {
    const cur = candles[i];
    const prev = candles[i - 1];
    if (!cur || !prev) continue;
    const tr = Math.max(
      cur.h - cur.l,
      Math.abs(cur.h - prev.c),
      Math.abs(cur.l - prev.c),
    );
    sum += tr;
    n++;
  }
  const last = candles[end];
  return n > 0 && last ? sum / n : (last?.h ?? 1) * 0.005 + 1e-9;
}

interface Scored {
  score: number;
  direction: Direction;
  emaFast: number;
  emaSlow: number;
  rsi: number | null;
  macdHist: number;
}

/** Composite trend score for the series ending at candle index `end`. */
function scoreAt(candles: Candle[], end: number): Scored | null {
  if (end < 30) return null;
  const closes = candles.slice(0, end + 1).map((c) => c.c);
  const emaFastArr = emaSeries(closes, 9);
  const emaSlowArr = emaSeries(closes, 26);
  const ema12 = emaSeries(closes, 12);
  const macdLine = ema12.map((v, i) => v - (emaSlowArr[i] ?? v));
  const signal = emaSeries(macdLine, 9);
  const atr = atrAt(candles, end);
  const emaFast = emaFastArr[end] ?? 0;
  const emaSlow = emaSlowArr[end] ?? 0;
  const hist = (macdLine[end] ?? 0) - (signal[end] ?? 0);
  const rsi = rsiAt(closes, end);

  const spread = (emaFast - emaSlow) / atr;
  const slope =
    ((emaFastArr[end] ?? 0) - (emaFastArr[end - 3] ?? emaFast)) / atr;
  const histN = hist / atr;
  const mom =
    end >= 4 ? ((closes[end] ?? 0) - (closes[end - 4] ?? 0)) / (atr * 2) : 0;
  const rsiN = rsi != null ? (rsi - 50) / 50 : 0;

  // Recent-candles trend: the last 5 CLOSED candles (the candle at
  // `end` is still forming, so it is excluded — it is still moving).
  // The sum of their bodies in ATR units, scaled and clamped: five
  // green candles push up, five red push down, mixed sits near
  // zero. The /2.5 keeps it discriminating — unscaled, two or three
  // same-color bodies would already saturate the clamp. This is
  // the explicit "what have the last few candles been doing" input,
  // on top of the slower trend lines.
  let recentSum = 0;
  for (let i = end - 5; i < end; i++) {
    const c = candles[i];
    if (c) recentSum += (c.c - c.o) / atr;
  }

  const clamp = (x: number) => Math.max(-1, Math.min(1, x));
  const score =
    clamp(spread * 1.1) * 0.315 +
    clamp(slope * 1.6) * 0.18 +
    clamp(histN * 1.4) * 0.18 +
    clamp(rsiN) * 0.135 +
    clamp(mom) * 0.09 +
    clamp(recentSum / 2.5) * 0.1;

  // The call is always directional: the score's sign is the lean, and the
  // confidence number says how strong that lean is.
  const direction: Direction = score >= 0 ? "up" : "down";
  return { score, direction, emaFast, emaSlow, rsi, macdHist: hist };
}

function pct(x: number): string {
  const s = x >= 0 ? "+" : "";
  return `${s}${x.toFixed(2)}%`;
}

export function analyze(
  candles: Candle[],
  kalshi?: KalshiSignal | null,
): Analysis {
  const empty: Analysis = {
    ready: false,
    direction: "flat",
    confidence: 0,
    leanPct: 50,
    strengthLabel: "Not enough data",
    score: 0,
    underlyingDirection: "flat",
    underlyingScore: 0,
    underlyingConfidence: 0,
    kalshiDirection: null,
    kalshiScore: null,
    kalshiYesPrice: kalshi?.yesPrice ?? null,
    kalshiYesStart: kalshi?.yesStart ?? null,
    kalshiYesChange: kalshi?.yesChange ?? null,
    kalshiYesTrend: kalshi?.yesTrend ?? null,
    kalshiAgrees: null,
    callFollowsKalshi: false,
    reasons: [],
    emaFast: null,
    emaSlow: null,
    rsi: null,
    macdHist: null,
    momentum1hPct: null,
    flipDetected: false,
    flipFrom: null,
    flipAt: null,
    flipRisk: 0,
    flipRiskLabel: "Unknown",
    flipFactors: [],
    bounceScore: 0,
    bounceVerdict: "Not enough data yet",
    bounceSignals: [],
    support: null,
    resistance: null,
  };
  const end = candles.length - 1;
  const now = scoreAt(candles, end);
  if (!now) return empty;

  const closes = candles.map((c) => c.c);
  const last = candles[end];
  if (!last) return empty;
  const atr = atrAt(candles, end);
  const momentum1hPct =
    end >= 4 && closes[end - 4]
      ? ((last.c - (closes[end - 4] ?? last.c)) / (closes[end - 4] ?? last.c)) *
        100
      : null;

  // --- The call: underlying trend + live Kalshi Yes movement ------------------
  const underlyingDirection: Direction = now.direction;
  const underlyingScore = now.score;
  const underlyingConfidence = Math.min(
    97,
    Math.round(Math.abs(now.score) * 100),
  );

  // Kalshi score: the Yes price's MOVEMENT over this window only (a
  // 20¢ move = full strength). The Yes level never enters the score:
  // a Yes rising 37¢ → 41¢ points UP even though it is still below
  // 50¢, and a Yes falling 48¢ → 46¢ points DOWN. When the Yes price
  // has not really moved yet (flat trend, or no window-start price
  // sampled), Kalshi gives no direction at all — the level is NOT
  // used as a fallback — and the call rests on the underlying trend.
  const clampK = (x: number) => Math.max(-1, Math.min(1, x));
  let kalshiScore: number | null = null;
  let kalshiDirection: Direction | null = null;
  if (kalshi && kalshi.yesPrice != null && kalshi.yesChange != null) {
    const move = kalshi.yesChange;
    const trend =
      kalshi.yesTrend ??
      (Math.abs(move) >= 1 ? (move > 0 ? "up" : "down") : "flat");
    if (trend === "up" || trend === "down") {
      kalshiDirection = trend;
      kalshiScore = clampK(move / 20);
      // Keep the score's sign on the movement's side even for a move
      // the server calls rising/falling right at its ±1¢ threshold.
      if (trend === "up") kalshiScore = Math.max(kalshiScore, 0.05);
      else kalshiScore = Math.min(kalshiScore, -0.05);
    }
  }
  const kalshiAgrees =
    kalshiDirection != null
      ? kalshiDirection === underlyingDirection
      : null;

  let direction: Direction = underlyingDirection;
  let score = underlyingScore;
  let confidence = underlyingConfidence;
  let callFollowsKalshi = false;
  if (kalshiDirection != null && kalshiScore != null) {
    if (kalshiAgrees) {
      // Agreement boosts confidence above what either side earns alone.
      direction = underlyingDirection;
      score = underlyingScore * 0.5 + kalshiScore * 0.5;
      confidence = Math.min(
        97,
        Math.round(
          (Math.abs(underlyingScore) * 0.5 +
            Math.abs(kalshiScore) * 0.5) *
            100,
        ) + 12,
      );
    } else {
      // Disagreement: the CALL follows Kalshi, with no agreement boost.
      direction = kalshiDirection;
      score = kalshiScore;
      confidence = Math.max(
        8,
        Math.min(88, Math.round(Math.abs(kalshiScore) * 100)),
      );
      callFollowsKalshi = true;
    }
  }
  const strengthLabel =
    confidence >= 65
      ? "Strong"
      : confidence >= 40
        ? "Medium"
        : "Weak";
  // Probability lean for the first 7 minutes of the window: how
  // likely the lean side (the same direction the call would
  // take right now) is to end the window, mapped smoothly from
  // confidence. The quadratic keeps Weak leans just above 50
  // (51–57), Medium higher (57–68) and Strong highest (69–92);
  // floor 51 so the named side always reads above a coin flip,
  // cap 92. A lean indicator, not a calibrated forecast.
  const leanPct = Math.max(
    51,
    Math.round(50 + 42 * Math.pow(confidence / 97, 2)),
  );

  const reasons: string[] = [];
  // The Kalshi Yes movement is a core reason for the call, listed first.
  if (kalshi && kalshi.yesPrice != null) {
    const yp = kalshi.yesPrice.toFixed(kalshi.yesPrice % 1 === 0 ? 0 : 1);
    if (
      kalshi.yesStart != null &&
      kalshi.yesChange != null &&
      Math.abs(kalshi.yesChange) >= 0.5
    ) {
      const ys = kalshi.yesStart.toFixed(
        kalshi.yesStart % 1 === 0 ? 0 : 1,
      );
      const chg = `${kalshi.yesChange >= 0 ? "+" : "−"}${Math.abs(kalshi.yesChange).toFixed(Math.abs(kalshi.yesChange) % 1 === 0 ? 0 : 1)}¢`;
      reasons.push(
        kalshi.yesTrend === "up"
          ? `Kalshi's Yes price rose this 15 minutes, from ${ys}¢ to ${yp}¢ (${chg}). A rising Yes price points UP.`
          : kalshi.yesTrend === "down"
            ? `Kalshi's Yes price fell this 15 minutes, from ${ys}¢ to ${yp}¢ (${chg}). A falling Yes price points DOWN.`
            : `Kalshi's Yes price has hardly moved this 15 minutes (${ys}¢ to ${yp}¢), so Kalshi is not pointing either way yet. The call uses the price chart below instead.`,
      );
    } else {
      reasons.push(
        `Kalshi's Yes price is ${yp}¢. It is the first price of this 15 minutes, so there is nothing to compare it with yet. The call uses the price chart until the Yes price starts to move.`,
      );
    }
    reasons.push(
      kalshi.yesPrice >= 50
        ? `The Yes price is above 50¢, so right now more Kalshi buyers expect UP than DOWN. That alone does not make the call — only whether the Yes price is rising or falling does.`
        : `The Yes price is below 50¢, so right now more Kalshi buyers expect DOWN than UP. That alone does not make the call — only whether the Yes price is rising or falling does.`,
    );
    if (kalshiAgrees === true) {
      reasons.push(
        `Both clues agree: Kalshi and the price chart both point ${direction === "up" ? "UP" : "DOWN"}. That makes this call stronger.`,
      );
    } else if (kalshiAgrees === false) {
      reasons.push(
        `The two clues disagree: Kalshi points ${kalshiDirection === "up" ? "UP" : "DOWN"}, but the price chart points ${underlyingDirection === "up" ? "UP" : "DOWN"}. When that happens, the call follows Kalshi, because Kalshi is the market you trade.`,
      );
    }
  } else {
    reasons.push(
      "There is no live Kalshi price for this 15 minutes, so the call uses the price chart only.",
    );
  }
  if (now.emaFast > now.emaSlow)
    reasons.push("The fast trend line is above the slow trend line. In plain words, the price has been climbing lately.");
  else if (now.emaFast < now.emaSlow)
    reasons.push("The fast trend line is below the slow trend line. In plain words, the price has been falling lately.");
  if (momentum1hPct != null)
    reasons.push(`The price moved ${pct(momentum1hPct)} in the last hour.`);
  if (now.rsi != null) {
    if (now.rsi >= 70)
      reasons.push(`The push score is ${now.rsi.toFixed(0)} out of 100 — very high. The price ran up fast and could get tired.`);
    else if (now.rsi <= 30)
      reasons.push(`The push score is ${now.rsi.toFixed(0)} out of 100 — very low. The price fell fast and sellers could be running out of steam.`);
    else
      reasons.push(`The push score is ${now.rsi.toFixed(0)} out of 100 — in the middle, leaning ${now.rsi >= 50 ? "up" : "down"}.`);
  }
  if (now.macdHist > 0)
    reasons.push("The push behind the trend is positive, which backs a move up.");
  else if (now.macdHist < 0)
    reasons.push("The push behind the trend is negative, which backs a move down.");
  const last5 = candles.slice(end - 5, end);
  const upCount = last5.filter((c) => c.c >= c.o).length;
  reasons.push(`${upCount} of the last 5 candles (each candle is 15 minutes) closed up, ${last5.length - upCount} closed down.`);

  // --- Flip detection: scan the call over recent candles --------------------
  const dirs: Direction[] = [];
  for (let i = 0; i <= end; i++) {
    const s = scoreAt(candles, i);
    dirs.push(s ? s.direction : "flat");
  }
  let flipFrom: Direction | null = null;
  let flipAt: number | null = null;
  for (let i = end; i >= 1; i--) {
    const d = dirs[i];
    const p = dirs[i - 1];
    if (d && p && d !== "flat" && p !== "flat" && d !== p) {
      flipFrom = p;
      flipAt = candles[i]?.t ?? null;
      break;
    }
    if (d && p && d !== "flat" && p === "flat") {
      // emerged from flat — keep scanning for a true reversal
      continue;
    }
  }
  const flipDetected =
    flipAt != null &&
    flipFrom != null &&
    flipFrom !== now.direction &&
    now.direction !== "flat" &&
    end - (candles.findIndex((c) => c.t === flipAt)) <= 3;

  // --- Flip risk: how close is this trend to reversing? ----------------------
  const prev3 = scoreAt(candles, Math.max(30, end - 3));
  const spreadNow = Math.abs(now.emaFast - now.emaSlow) / atr;
  const spreadPrev = prev3
    ? Math.abs(prev3.emaFast - prev3.emaSlow) / atr
    : spreadNow;
  const gapShrinking = spreadNow < spreadPrev * 0.8;
  const histPrev = scoreAt(candles, Math.max(30, end - 1))?.macdHist ?? now.macdHist;
  const histShrinking =
    Math.sign(histPrev) === Math.sign(now.macdHist) &&
    Math.abs(now.macdHist) < Math.abs(histPrev) * 0.85;
  const histCrossed = Math.sign(histPrev) !== Math.sign(now.macdHist);
  const rsiExtreme =
    now.rsi != null && (now.rsi >= 72 || now.rsi <= 28);
  const rsiMidCross =
    now.rsi != null &&
    prev3?.rsi != null &&
    Math.sign(now.rsi - 50) !== Math.sign(prev3.rsi - 50);
  // Divergence: price extreme without an RSI extreme over the last 12 candles.
  let divergence = false;
  if (end >= 12 && now.rsi != null) {
    const win = candles.slice(end - 11, end + 1);
    const prior = candles.slice(end - 23, end - 11);
    if (prior.length >= 8) {
      if (now.direction === "up") {
        const newHigh = Math.max(...win.map((c) => c.h));
        const oldHigh = Math.max(...prior.map((c) => c.h));
        const rsiPrior = rsiAt(closes, end - 12);
        divergence =
          newHigh >= oldHigh && rsiPrior != null && now.rsi < rsiPrior - 3;
      } else if (now.direction === "down") {
        const newLow = Math.min(...win.map((c) => c.l));
        const oldLow = Math.min(...prior.map((c) => c.l));
        const rsiPrior = rsiAt(closes, end - 12);
        divergence =
          newLow <= oldLow && rsiPrior != null && now.rsi > rsiPrior + 3;
      }
    }
  }

  const flipFactors: SignalCheck[] = [
    {
      label: "Trend lines getting close",
      hit: gapShrinking,
      detail: gapShrinking
        ? "The fast and slow trend lines are moving toward each other. The trend is getting weaker."
        : "The two trend lines are still well apart. The trend looks steady.",
    },
    {
      label: "Push behind the trend fading",
      hit: histShrinking || histCrossed,
      detail: histCrossed
        ? "The push behind the trend just flipped to the other side."
        : histShrinking
          ? "The push behind the trend is getting smaller. Moves like this can turn around."
          : "The push behind the trend is steady.",
    },
    {
      label: "Push score at an extreme",
      hit: rsiExtreme,
      detail: rsiExtreme
        ? `The push score is ${now.rsi?.toFixed(0)} out of 100. Scores that far from the middle often snap back.`
        : "The push score is not at an extreme, so a snap-back is less likely.",
    },
    {
      label: "Push score crossed the middle",
      hit: rsiMidCross,
      detail: rsiMidCross
        ? "The push score just crossed 50. Short-term pushes have changed sides."
        : "The push score has not crossed 50 lately.",
    },
    {
      label: "Price and push score disagree",
      hit: divergence,
      detail: divergence
        ? "The price hit a new high or low, but the push score did not follow. That is an early warning the trend may turn."
        : "The push score agrees with the price. No warning here.",
    },
  ];
  const weights = [25, 25, 15, 15, 20];
  let flipRisk = flipFactors.reduce(
    (acc, f, i) => acc + (f.hit ? (weights[i] ?? 0) : 0),
    0,
  );
  // A weak, near-zero score flips easily — floor the risk gauge for it.
  if (Math.abs(now.score) < 0.12) flipRisk = Math.max(flipRisk, 55);
  const flipRiskLabel =
    flipRisk >= 65
      ? "High — a flip looks likely"
      : flipRisk >= 40
        ? "Medium — keep an eye on it"
        : flipRisk >= 20
          ? "Low to medium"
          : "Low — the trend looks steady";

  // --- Bounce setup: is a downtrend setting up to turn back up? --------------
  const recent = candles.slice(-16);
  const lowsIdx = recent
    .map((c, i) => ({ l: c.l, i }))
    .sort((a, b) => a.l - b.l);
  const firstLow = lowsIdx[0];
  const secondLow = lowsIdx.find(
    (x) => firstLow && Math.abs(x.i - firstLow.i) >= 3,
  );
  const doubleBottom =
    firstLow != null &&
    secondLow != null &&
    Math.abs(firstLow.l - secondLow.l) / firstLow.l < 0.002;
  const rsiRising =
    now.rsi != null &&
    prev3?.rsi != null &&
    now.rsi > prev3.rsi + 3 &&
    now.direction === "down";
  const oversold = now.rsi != null && now.rsi <= 32;
  const lastGreen = last.c > last.o;
  const engulfing =
    end >= 1 &&
    lastGreen &&
    (candles[end - 1]?.c ?? Infinity) < (candles[end - 1]?.o ?? 0) &&
    last.c >= (candles[end - 1]?.o ?? 0) &&
    last.o <= (candles[end - 1]?.c ?? 0);
  const histTurningUp =
    now.direction === "down" && (histCrossed || (histShrinking && now.macdHist > histPrev));
  const higherLow =
    firstLow != null &&
    secondLow != null &&
    secondLow.i > firstLow.i &&
    secondLow.l > firstLow.l * 1.001;

  const bounceSignals: SignalCheck[] = [
    {
      label: "Push score is very low",
      hit: oversold,
      detail: oversold
        ? `The push score is ${now.rsi?.toFixed(0)} out of 100. Selling has been heavy, and bounces often start from here.`
        : `The push score is ${now.rsi?.toFixed(0) ?? "—"} out of 100 — not low enough to call it oversold.`,
    },
    {
      label: "Push score turning up",
      hit: rsiRising,
      detail: rsiRising
        ? "The push score started rising while the price still falls. The push often turns before the price does."
        : "The push score is not rising yet.",
    },
    {
      label: "Sellers getting tired",
      hit: divergence && now.direction === "down",
      detail:
        divergence && now.direction === "down"
          ? "The price made a lower low, but the push score made a higher low. Sellers are losing strength."
          : "No sign of sellers getting tired in the last few hours.",
    },
    {
      label: "Price held the same low twice",
      hit: doubleBottom || higherLow,
      detail: doubleBottom
        ? "The price tested the same low twice and held both times. Buyers are defending that price."
        : higherLow
          ? "The newest low is higher than the one before. That is a first sign of a turn."
          : "Lows are still stepping down. There is no floor yet.",
    },
    {
      label: "Trend push turning up",
      hit: histTurningUp,
      detail: histTurningUp
        ? "The push behind the trend started getting better, even though the trend is still down."
        : "The push behind the trend still points down.",
    },
    {
      label: "A green candle",
      hit: engulfing || (lastGreen && now.direction === "down"),
      detail: engulfing
        ? "The last candle (15 minutes) swallowed the red candle before it. Buyers took that candle back."
        : lastGreen
          ? "The last candle closed green (up), but one candle alone is not a turn."
          : "The last candle closed red (down). No green candle yet.",
    },
  ];
  const bounceHits = bounceSignals.filter((s) => s.hit).length;
  const bounceScore = Math.round((bounceHits / bounceSignals.length) * 100);
  const bounceVerdict =
    now.direction !== "down"
      ? "The price is not in a downtrend right now."
      : bounceHits >= 4
        ? "A bounce looks likely — lots of turn-around signs are showing. If you want to be careful, wait for one green candle that closes above the recent high before buying."
        : bounceHits >= 2
          ? "Early signs of a bounce — some turn-around signs are showing, but the price has not turned yet. Wait for proof before buying."
          : "No bounce yet — the price is still falling and the turn-around signs are mostly missing. Buying now means guessing the bottom.";

  const win20 = candles.slice(-20);
  const support = win20.length ? Math.min(...win20.map((c) => c.l)) : null;
  const resistance = win20.length ? Math.max(...win20.map((c) => c.h)) : null;

  return {
    ready: true,
    direction,
    confidence,
    leanPct,
    strengthLabel,
    score,
    underlyingDirection,
    underlyingScore,
    underlyingConfidence,
    kalshiDirection,
    kalshiScore,
    kalshiYesPrice: kalshi?.yesPrice ?? null,
    kalshiYesStart: kalshi?.yesStart ?? null,
    kalshiYesChange: kalshi?.yesChange ?? null,
    kalshiYesTrend: kalshi?.yesTrend ?? null,
    kalshiAgrees,
    callFollowsKalshi,
    reasons,
    emaFast: now.emaFast,
    emaSlow: now.emaSlow,
    rsi: now.rsi,
    macdHist: now.macdHist,
    momentum1hPct,
    flipDetected,
    flipFrom,
    flipAt,
    flipRisk,
    flipRiskLabel,
    flipFactors,
    bounceScore,
    bounceVerdict,
    bounceSignals,
    support,
    resistance,
  };
}
