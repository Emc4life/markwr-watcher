// Trend engine for 15-minute candles, combined with the live Kalshi
// 15-minute contract.
//
// LEVEL MODEL (switched 2026-12-13, Elisabeth's decision after an
// external review): the Kalshi Yes price IS the market's probability
// that the window ends UP — 80¢ means the market says 80% Up. Our
// adjusted probability starts from that level and adds a capped
// trend edge from the candle score (EMA trend, MACD, RSI, momentum,
// last 5 closed candles; composite in [-1, 1]):
//
//   marketProbUp   = Yes price in cents (0..100)
//   trendEdgePts   = clamp(trendScore, -1, 1) * 10   (max ±10 points)
//   adjustedProbUp = clamp(marketProbUp + trendEdgePts, 2, 98)
//
// Direction/lean side = adjustedProbUp >= 50 ? UP : DOWN; lean % =
// adjusted probability of that side. Cards show both numbers
// ("Kalshi market says 80% Up · our chart read 74% Up"). The Yes
// price's movement this window (start -> now) is still shown as
// information but no longer decides direction. With no live Kalshi
// price, the read falls back to the trend alone and is labeled so.
//
// Confidence buckets derive from the adjusted probability's
// distance from 50 plus market/trend agreement (see below); the
// displayed confidence is the lean probability itself. Flip risk
// (0..100, warning at >= 40, lock check at 7 minutes in) is driven
// by that same distance, the time remaining, recent Yes movement
// magnitude, and the trend-exhaustion warning signs. A contract at
// 80¢ late in the window has low flip risk; 51¢ early has high.

export interface Candle {
  t: number;
  o: number;
  h: number;
  l: number;
  c: number;
  v: number | null;
}

export type Direction = "up" | "down" | "flat";

/** Tag recorded with every scoreboard prediction, so stats from one
 *  model never mix silently with the next. Bump on any model change. */
export const MODEL_VERSION = "level-v1-2026-12-13";

/** The live Kalshi signal the server returns for a market, if any. */
export interface KalshiSignal {
  yesPrice: number | null; // cents, 0–100 — bid/ask midpoint when both sides exist, else last trade
  yesStart: number | null; // Yes price at the window start, cents
  yesChange: number | null; // cents, live Yes − yesStart
  yesTrend: "up" | "down" | "flat" | null; // movement over this window
  // Book facts for thin-market checks and honest source labeling
  // (additive; older payloads may not carry them).
  yesBid?: number | null; // cents
  yesAsk?: number | null; // cents
  yesSpread?: number | null; // cents, ask − bid
  yesVolume?: number | null; // contracts traded this window
  yesPriceSource?: "midpoint" | "last" | null;
}

export interface SignalCheck {
  label: string;
  hit: boolean;
  detail: string;
}

export interface Analysis {
  ready: boolean;
  direction: Direction; // the final CALL direction (adjusted probability's side); also the lean's side
  confidence: number; // 0..100 — adjusted probability of the call side (trend-only fallback: trend confidence)
  leanPct: number; // 50..98 — adjusted probability of the lean side
  marketProbUp: number | null; // Kalshi Yes price = market's % chance of UP; null with no live Kalshi price
  trendEdgePts: number; // trend edge added to the market probability, points, capped at ±10
  adjustedProbUp: number; // our chart read: % chance of UP (market + edge, or trend-only)
  strengthLabel: string;
  score: number; // -1..1, the final call's score
  // The two sides behind the call, shown separately in the UI.
  underlyingDirection: Direction; // 15-minute candle trend only
  underlyingScore: number; // -1..1
  underlyingConfidence: number; // 0..100
  kalshiDirection: Direction | null; // Kalshi market's side from the Yes LEVEL (>=50¢ UP); null with no live contract price
  kalshiScore: number | null; // -1..1
  kalshiYesPrice: number | null; // cents
  kalshiYesStart: number | null; // cents
  kalshiYesChange: number | null; // cents over this window
  kalshiYesTrend: "up" | "down" | "flat" | null;
  kalshiAgrees: boolean | null; // null when there is no Kalshi signal
  callFollowsKalshi: boolean; // true when trend disagreed with the market and the edge did not overturn the market side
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

export interface AnalyzeOptions {
  /** Seconds left in the 15-minute window (flip risk input). */
  secondsRemaining?: number | null;
}

export function analyze(
  candles: Candle[],
  kalshi?: KalshiSignal | null,
  opts?: AnalyzeOptions,
): Analysis {
  const empty: Analysis = {
    ready: false,
    direction: "flat",
    confidence: 0,
    leanPct: 50,
    marketProbUp: kalshi?.yesPrice ?? null,
    trendEdgePts: 0,
    adjustedProbUp: 50,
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

  // --- The call: Kalshi Yes LEVEL (market probability) + trend edge --------
  const underlyingDirection: Direction = now.direction;
  const underlyingScore = now.score;
  const underlyingConfidence = Math.min(
    97,
    Math.round(Math.abs(now.score) * 100),
  );

  const clampK = (x: number) => Math.max(-1, Math.min(1, x));
  const trendEdgePts = clampK(underlyingScore) * 10;
  const marketProbUp =
    kalshi && kalshi.yesPrice != null
      ? Math.max(0, Math.min(100, kalshi.yesPrice))
      : null;
  let kalshiScore: number | null = null;
  let kalshiDirection: Direction | null = null;
  if (marketProbUp != null) {
    kalshiDirection = marketProbUp >= 50 ? "up" : "down";
    kalshiScore = (marketProbUp - 50) / 50;
  }
  const kalshiAgrees =
    kalshiDirection != null
      ? kalshiDirection === underlyingDirection
      : null;

  let direction: Direction;
  let score: number;
  let confidence: number;
  let leanPct: number;
  let adjustedProbUp: number;
  let callFollowsKalshi = false;
  let strengthLabel: string;
  if (marketProbUp != null) {
    adjustedProbUp = Math.max(
      2,
      Math.min(98, marketProbUp + trendEdgePts),
    );
    direction = adjustedProbUp >= 50 ? "up" : "down";
    score = (adjustedProbUp - 50) / 50;
    leanPct = Math.round(
      direction === "up" ? adjustedProbUp : 100 - adjustedProbUp,
    );
    confidence = leanPct;
    callFollowsKalshi =
      kalshiAgrees === false && direction === kalshiDirection;
    // Buckets: distance from 50 (doubled) plus/minus 6 for
    // market/trend agreement. Strong >= 60 (e.g. adjusted 80%
    // agreeing, or 90% disagreeing), Medium >= 35 (adjusted ~70%
    // agreeing), else Weak (near a coin flip).
    const bucketScore =
      Math.abs(adjustedProbUp - 50) * 2 +
      (kalshiAgrees === true ? 6 : kalshiAgrees === false ? -6 : 0);
    strengthLabel =
      bucketScore >= 60 ? "Strong" : bucketScore >= 35 ? "Medium" : "Weak";
  } else {
    // No live Kalshi price: trend alone, as before, labeled honestly
    // in the UI. Lean mapped from trend confidence (51..92).
    direction = underlyingDirection;
    score = underlyingScore;
    confidence = underlyingConfidence;
    leanPct = Math.max(
      51,
      Math.round(50 + 42 * Math.pow(confidence / 97, 2)),
    );
    adjustedProbUp = direction === "up" ? leanPct : 100 - leanPct;
    strengthLabel =
      confidence >= 65 ? "Strong" : confidence >= 40 ? "Medium" : "Weak";
  }

  const reasons: string[] = [];
  if (marketProbUp != null && kalshi?.yesPrice != null) {
    const yp = kalshi.yesPrice.toFixed(kalshi.yesPrice % 1 === 0 ? 0 : 1);
    const edgeTxt = `${trendEdgePts >= 0 ? "+" : "−"}${Math.abs(trendEdgePts).toFixed(1)} points`;
    reasons.push(
      `Kalshi's Yes price is ${yp}¢, and that price is the market's probability: Kalshi says ${Math.round(marketProbUp)}% chance this ends UP. Our price-chart read adjusts it by ${edgeTxt} for the trend, to ${Math.round(adjustedProbUp)}% Up.`,
    );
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
        `This 15 minutes the Yes price moved from ${ys}¢ to ${yp}¢ (${chg}). That move is shown for information — the call starts from where the price is now, not from which way it traveled.`,
      );
    }
    if (kalshiAgrees === true) {
      reasons.push(
        `Both clues agree: the Kalshi market and the price chart both point ${kalshiDirection === "up" ? "UP" : "DOWN"}. That makes this read stronger.`,
      );
    } else if (kalshiAgrees === false) {
      reasons.push(
        callFollowsKalshi
          ? `The two clues disagree: the Kalshi market points ${kalshiDirection === "up" ? "UP" : "DOWN"} (${Math.round(marketProbUp)}% Up), but the price chart points ${underlyingDirection === "up" ? "UP" : "DOWN"}. The chart's edge is capped at 10 points, so it narrows the market's lead without overturning it — the read stays ${direction === "up" ? "UP" : "DOWN"}.`
          : `The two clues disagree: the Kalshi market points ${kalshiDirection === "up" ? "UP" : "DOWN"} (${Math.round(marketProbUp)}% Up), but the price chart points ${underlyingDirection === "up" ? "UP" : "DOWN"} strongly enough that our chart read crosses to ${direction === "up" ? "UP" : "DOWN"}.`,
      );
    }
  } else {
    reasons.push(
      "There is no live Kalshi price for this 15 minutes, so this read uses the price chart only — no market probability to start from.",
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
  let trendRisk = flipFactors.reduce(
    (acc, f, i) => acc + (f.hit ? (weights[i] ?? 0) : 0),
    0,
  );
  // A weak, near-zero trend score flips easily — floor it.
  if (Math.abs(now.score) < 0.12) trendRisk = Math.max(trendRisk, 55);

  // Flip risk, level model: how likely the adjusted probability is
  // to cross 50 before the close. Driven by its distance from 50,
  // time remaining, recent Yes movement magnitude, and the trend
  // warning signs above:
  //   scale = 4 + 3.2*sqrt(minutesLeft)
  //         + min(8, |yesChange| * 0.2) + trendRisk * 0.06
  //   flipRisk = clamp(round(100 * exp(-distance / scale)), 2, 98)
  // e.g. 80% with 2 min left -> low (<20); 51% with 12 min left ->
  // high (>=65); at the 7-minute lock check (8 min left) an
  // adjusted ~70% locks (flipRisk <40), ~60% sits out (>=40).
  // Trend-only fallback (no Kalshi price): the trend warning score.
  let flipRisk: number;
  if (marketProbUp != null) {
    const distance = Math.abs(adjustedProbUp - 50);
    const minutesLeft = Math.max(
      0,
      Math.min(15, (opts?.secondsRemaining ?? 480) / 60),
    );
    const moveMag = Math.min(8, Math.abs(kalshi?.yesChange ?? 0) * 0.2);
    const scale =
      4 + 3.2 * Math.sqrt(minutesLeft) + moveMag + trendRisk * 0.06;
    flipRisk = Math.max(
      2,
      Math.min(98, Math.round(100 * Math.exp(-distance / scale))),
    );
    flipFactors.unshift({
      label: "Close to a coin flip",
      hit: distance < 12,
      detail:
        distance < 12
          ? `Our chart read is ${Math.round(adjustedProbUp)}% Up — close to 50, so a small move can flip the side.`
          : `Our chart read is ${Math.round(adjustedProbUp)}% Up — well away from 50, so flipping sides takes a big move.`,
    });
  } else {
    flipRisk = trendRisk;
  }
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
    marketProbUp,
    trendEdgePts,
    adjustedProbUp,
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
