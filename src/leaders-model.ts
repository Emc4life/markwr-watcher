// Our probability model for the Crypto Leader race: which of the
// five coins finishes the 15-minute window with the highest % gain?
//
// Method — correlated Monte Carlo:
// 1. From the last ~6 hours of aligned 1-minute closes, take each
//    coin's per-minute log returns (only minutes where all five
//    coins reported, exactly 60s apart; last 360 such minutes).
// 2. Estimate the 5x5 covariance of those returns (demeaned, so no
//    drift is assumed — the model does not extrapolate momentum),
//    with 10% shrinkage toward the diagonal for stability.
// 3. Simulate the rest of the window 4,000 times (2,000 antithetic
//    pairs): each path adds a correlated normal shock, scaled by
//    the time left, to every coin's current % change. The coin
//    ending highest wins the path; probability = share of paths won.
//
// Time scaling accounts for Kalshi's settlement: the ending price
// is the average over the final 60 seconds, not the last tick, so
// the effective remaining variance is (minutesLeft - 2/3) before
// the final minute and minutesLeft^3 / 3 inside it. That is why
// probabilities settle toward the actual leader as the close nears
// instead of staying jumpy to the last second.
//
// The random seed is fixed per window, so the same 4,000 paths are
// reused on every 10-second poll — numbers move because prices and
// time moved, not because the dice were re-rolled.

export interface LeaderHistoryPoint {
  t: number;
  closes: (number | null)[];
}

export interface LeaderModelResult {
  /** Probability (0–100) each coin finishes as leader, input order.
   *  All null when there is not enough history to model honestly. */
  probabilities: (number | null)[];
  /** Aligned one-minute returns the covariance was estimated from. */
  sampleReturns: number;
  /** Per-minute volatility in % for each coin, input order. */
  volatilitiesPctPerMin: (number | null)[];
  /** Variance-equivalent minutes left, after the settlement-average
   *  adjustment described above. */
  effectiveMinutes: number;
  paths: number;
}

const PAIRS = 2000;
const MAX_RETURNS = 360;
const MIN_RETURNS = 30;
const SHRINKAGE = 0.1;

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function normalFactory(rand: () => number): () => number {
  let spare: number | null = null;
  return () => {
    if (spare != null) {
      const v = spare;
      spare = null;
      return v;
    }
    let u = 0;
    let v = 0;
    let s = 0;
    do {
      u = rand() * 2 - 1;
      v = rand() * 2 - 1;
      s = u * u + v * v;
    } while (s >= 1 || s === 0);
    const mul = Math.sqrt((-2 * Math.log(s)) / s);
    spare = v * mul;
    return u * mul;
  };
}

/** Lower-triangular Cholesky factor, with escalating diagonal
 *  jitter if the covariance is numerically singular (e.g. a coin
 *  whose feed repeated the same close for a stretch). */
function cholesky(cov: number[][]): number[][] | null {
  const n = cov.length;
  for (const jitter of [0, 1e-14, 1e-12, 1e-10, 1e-8]) {
    const L: number[][] = Array.from({ length: n }, () =>
      new Array<number>(n).fill(0),
    );
    let ok = true;
    for (let i = 0; i < n && ok; i++) {
      for (let j = 0; j <= i; j++) {
        let sum = (cov[i]?.[j] ?? 0) + (i === j ? jitter : 0);
        for (let k = 0; k < j; k++) {
          sum -= (L[i]?.[k] ?? 0) * (L[j]?.[k] ?? 0);
        }
        if (i === j) {
          if (sum <= 0) {
            ok = false;
            break;
          }
          const row = L[i];
          if (row) row[j] = Math.sqrt(sum);
        } else {
          const row = L[i];
          const diag = L[j]?.[j] ?? 0;
          if (row && diag > 0) row[j] = sum / diag;
        }
      }
    }
    if (ok) return L;
  }
  return null;
}

export function effectiveMinutesLeft(remainingSec: number): number {
  const remMin = Math.min(15, Math.max(0, remainingSec / 60));
  if (remMin >= 1) return remMin - 2 / 3;
  return (remMin * remMin * remMin) / 3;
}

export function leaderProbabilities(args: {
  /** Current % change this window per coin, input order. */
  currentPct: (number | null)[];
  history: LeaderHistoryPoint[];
  remainingSec: number;
  /** Fixed per window (the window start) so polls reuse the paths. */
  seed: number;
}): LeaderModelResult {
  const n = args.currentPct.length;
  const eff = effectiveMinutesLeft(args.remainingSec);
  const empty: LeaderModelResult = {
    probabilities: new Array<number | null>(n).fill(null),
    sampleReturns: 0,
    volatilitiesPctPerMin: new Array<number | null>(n).fill(null),
    effectiveMinutes: eff,
    paths: PAIRS * 2,
  };
  if (args.currentPct.some((p) => p == null || !Number.isFinite(p))) {
    return empty;
  }
  const current = args.currentPct as number[];

  // Aligned per-minute log returns, most recent MAX_RETURNS.
  const returns: number[][] = [];
  const hist = args.history;
  for (let i = 1; i < hist.length; i++) {
    const prev = hist[i - 1];
    const cur = hist[i];
    if (!prev || !cur || cur.t - prev.t !== 60) continue;
    const row: number[] = [];
    let complete = true;
    for (let c = 0; c < n; c++) {
      const a = prev.closes[c];
      const b = cur.closes[c];
      if (a == null || b == null || a <= 0 || b <= 0) {
        complete = false;
        break;
      }
      row.push(Math.log(b / a));
    }
    if (complete) returns.push(row);
  }
  const sample = returns.slice(-MAX_RETURNS);
  if (sample.length < MIN_RETURNS) {
    return { ...empty, sampleReturns: sample.length };
  }

  // Covariance of demeaned returns, shrunk 10% toward its diagonal.
  const means = new Array<number>(n).fill(0);
  for (const row of sample) {
    for (let c = 0; c < n; c++) means[c] = (means[c] ?? 0) + (row[c] ?? 0);
  }
  for (let c = 0; c < n; c++) means[c] = (means[c] ?? 0) / sample.length;
  const cov: number[][] = Array.from({ length: n }, () =>
    new Array<number>(n).fill(0),
  );
  for (const row of sample) {
    for (let i = 0; i < n; i++) {
      const di = (row[i] ?? 0) - (means[i] ?? 0);
      for (let j = 0; j < n; j++) {
        const dj = (row[j] ?? 0) - (means[j] ?? 0);
        const covRow = cov[i];
        if (covRow) covRow[j] = (covRow[j] ?? 0) + di * dj;
      }
    }
  }
  const denom = Math.max(1, sample.length - 1);
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < n; j++) {
      const covRow = cov[i];
      if (!covRow) continue;
      const v = (covRow[j] ?? 0) / denom;
      covRow[j] = i === j ? v : v * (1 - SHRINKAGE);
    }
  }
  const volatilities = cov.map((row, i) =>
    Math.sqrt(Math.max(0, row[i] ?? 0)) * 100,
  );

  const wins = new Array<number>(n).fill(0);
  const award = (finals: number[]) => {
    const best = Math.max(...finals);
    const tied = finals.filter((f) => f === best).length;
    finals.forEach((f, i) => {
      if (f === best) wins[i] = (wins[i] ?? 0) + 1 / tied;
    });
  };

  if (eff <= 0) {
    // Window closed (or inside the settlement average's last
    // instant): the current leader is the answer.
    for (let p = 0; p < PAIRS * 2; p++) award(current);
  } else {
    const L = cholesky(cov);
    if (!L) return { ...empty, sampleReturns: sample.length };
    const rand = mulberry32(args.seed);
    const normal = normalFactory(rand);
    const scale = Math.sqrt(eff) * 100; // log return -> % points
    for (let p = 0; p < PAIRS; p++) {
      const z = Array.from({ length: n }, () => normal());
      const shock = new Array<number>(n).fill(0);
      for (let i = 0; i < n; i++) {
        let s = 0;
        for (let k = 0; k <= i; k++) s += (L[i]?.[k] ?? 0) * (z[k] ?? 0);
        shock[i] = s * scale;
      }
      // Antithetic pair: the same shock up and down. Halves the
      // simulation noise and keeps a dead-even race dead even.
      award(current.map((c, i) => c + (shock[i] ?? 0)));
      award(current.map((c, i) => c - (shock[i] ?? 0)));
    }
  }

  return {
    probabilities: wins.map((w) => (w / (PAIRS * 2)) * 100),
    sampleReturns: sample.length,
    volatilitiesPctPerMin: volatilities,
    effectiveMinutes: eff,
    paths: PAIRS * 2,
  };
}
