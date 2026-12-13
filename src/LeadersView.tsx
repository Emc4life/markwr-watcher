// The Leaders section: Kalshi's Crypto Leader race. Five coins —
// BTC, ETH, SOL, XRP, HYPE — compete for the highest % gain in each
// 15-minute window. This view shows who is leading, the race lines,
// our model's probability that each coin finishes in front next to
// Kalshi's own Yes price, and who won the last 10 windows. Plain
// words throughout; the model is explained, not hidden.

import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { ArrowDown, ArrowUp, Crown, Info, Trophy } from "lucide-react";
import {
  fetchLeaders,
  type LeaderCoin,
  type LeadersData,
} from "./api";
import { leaderProbabilities } from "./leaders-model";
import { fmtClock, fmtCountdown, fmtTimeSec } from "./format";

const UP = "var(--up)";
const DOWN = "var(--down)";

/** Signed % with three decimals — leader margins live in thousandths. */
function fmtPct3(v: number | null): string {
  if (v == null || !Number.isFinite(v)) return "—";
  return `${v >= 0 ? "+" : ""}${v.toFixed(3)}%`;
}

function fmtProb(v: number | null): string {
  if (v == null || !Number.isFinite(v)) return "—";
  if (v > 0 && v < 1) return "<1%";
  if (v < 100 && v > 99) return ">99%";
  return `${Math.round(v)}%`;
}

function CoinTile({ coin, size = 34 }: { coin: LeaderCoin; size?: number }) {
  return (
    <span
      aria-hidden
      className="flex shrink-0 items-center justify-center rounded-[9px] font-mono font-bold"
      style={{
        width: size,
        height: size,
        fontSize: coin.code.length > 3 ? 10 : 12,
        color: coin.accent,
        background: `color-mix(in srgb, ${coin.accent} 18%, var(--surface-2))`,
        border: `1px solid color-mix(in srgb, ${coin.accent} 45%, transparent)`,
      }}
    >
      {coin.code}
    </span>
  );
}

// --- Race chart -----------------------------------------------------------

function RaceChart({
  data,
  nowSec,
}: {
  data: LeadersData;
  nowSec: number;
}) {
  const W = 440;
  const H = 330;
  const left = 46;
  const right = 104;
  const top = 14;
  const bottom = 30;
  const plotW = W - left - right;
  const plotH = H - top - bottom;
  const { windowStart, windowEnd, coins } = data;

  const allPct = coins.flatMap((c) => c.race.map((p) => p.pct));
  const rawMin = Math.min(0, ...allPct);
  const rawMax = Math.max(0, ...allPct);
  const pad = Math.max(0.02, (rawMax - rawMin) * 0.15);
  const yMin = rawMin - pad;
  const yMax = rawMax + pad;
  const x = (t: number) =>
    left + ((t - windowStart) / (windowEnd - windowStart)) * plotW;
  const y = (pct: number) =>
    top + (1 - (pct - yMin) / (yMax - yMin)) * plotH;

  const ticks = Array.from({ length: 5 }, (_, i) =>
    yMin + ((yMax - yMin) * i) / 4,
  );
  const timeTicks = [0, 300, 600, 900].map((s) => windowStart + s);
  const nowX =
    nowSec >= windowStart && nowSec <= windowEnd ? x(nowSec) : null;

  // End labels, nudged apart so close lines stay readable.
  const labels = coins
    .map((c) => {
      const last = c.race[c.race.length - 1];
      return {
        coin: c,
        pct: c.currentPct,
        endX: last ? x(last.t) : left,
        endY: last ? y(last.pct) : top,
        labelY: last ? y(last.pct) : top,
      };
    })
    .sort((a, b) => a.labelY - b.labelY);
  const GAP = 24;
  for (let i = 1; i < labels.length; i++) {
    const prev = labels[i - 1];
    const cur = labels[i];
    if (prev && cur && cur.labelY < prev.labelY + GAP) {
      cur.labelY = prev.labelY + GAP;
    }
  }
  for (let i = labels.length - 2; i >= 0; i--) {
    const next = labels[i + 1];
    const cur = labels[i];
    if (next && cur && cur.labelY > next.labelY - GAP) {
      cur.labelY = next.labelY - GAP;
    }
  }

  return (
    <svg
      viewBox={`0 0 ${W} ${H}`}
      className="h-auto w-full"
      role="img"
      aria-label="Race chart: percent change since the window opened, one line per coin"
    >
      {ticks.map((t) => (
        <g key={t}>
          <line
            x1={left}
            x2={left + plotW}
            y1={y(t)}
            y2={y(t)}
            stroke="var(--border)"
            strokeWidth={1}
          />
          <text
            x={left - 6}
            y={y(t) + 4}
            textAnchor="end"
            fontSize={11}
            fill="var(--dim)"
            fontFamily="var(--font-mono)"
          >
            {t >= 0 ? "+" : ""}
            {t.toFixed(2)}%
          </text>
        </g>
      ))}
      {/* Zero line: above it a coin is up this window, below it down. */}
      <line
        x1={left}
        x2={left + plotW}
        y1={y(0)}
        y2={y(0)}
        stroke="var(--dim)"
        strokeWidth={1}
        strokeDasharray="4 4"
        opacity={0.7}
      />
      {nowX != null && (
        <line
          x1={nowX}
          x2={nowX}
          y1={top}
          y2={top + plotH}
          stroke="var(--warn)"
          strokeWidth={1}
          strokeDasharray="3 4"
          opacity={0.8}
        />
      )}
      {coins.map((c) =>
        c.race.length > 1 ? (
          <polyline
            key={c.code}
            points={c.race.map((p) => `${x(p.t)},${y(p.pct)}`).join(" ")}
            fill="none"
            stroke={c.accent}
            strokeWidth={2.4}
            strokeLinejoin="round"
            strokeLinecap="round"
          />
        ) : null,
      )}
      {labels.map(({ coin, pct, endX, endY, labelY }) => (
        <g key={coin.code}>
          <circle cx={endX} cy={endY} r={4} fill={coin.accent} />
          <line
            x1={endX + 5}
            x2={left + plotW + 6}
            y1={endY}
            y2={labelY}
            stroke={coin.accent}
            strokeWidth={1}
            opacity={0.55}
          />
          <text
            x={left + plotW + 10}
            y={labelY - 1}
            fontSize={12}
            fontWeight={700}
            fill={coin.accent}
            fontFamily="var(--font-mono)"
          >
            {coin.code}
          </text>
          <text
            x={left + plotW + 10}
            y={labelY + 13}
            fontSize={11}
            fill="var(--text)"
            fontFamily="var(--font-mono)"
          >
            {pct == null ? "—" : `${pct >= 0 ? "▲" : "▼"} ${fmtPct3(pct)}`}
          </text>
        </g>
      ))}
      {timeTicks.map((t) => (
        <text
          key={t}
          x={x(t)}
          y={H - 8}
          textAnchor="middle"
          fontSize={11}
          fill="var(--dim)"
          fontFamily="var(--font-mono)"
        >
          {fmtClock(t)}
        </text>
      ))}
    </svg>
  );
}

// --- Leaders view ---------------------------------------------------------

export function LeadersView({
  nowSec,
  onSelect,
}: {
  nowSec: number;
  onSelect: (symbol: string) => void;
}) {
  const query = useQuery({
    queryKey: ["leaders"],
    queryFn: fetchLeaders,
    refetchInterval: 10000,
    refetchIntervalInBackground: false,
  });
  const data = query.data;

  const model = useMemo(() => {
    if (!data) return null;
    return leaderProbabilities({
      currentPct: data.coins.map((c) => c.currentPct),
      history: data.history,
      remainingSec: data.windowEnd - nowSec,
      seed: data.windowStart,
    });
  }, [data, nowSec]);

  if (!data) {
    return (
      <section
        aria-label="Leaders"
        className="rounded-3xl border border-[var(--border)] bg-[var(--surface)] p-5"
      >
        <h2 className="flex items-center gap-2 text-xl font-bold text-[var(--text)]">
          <Trophy size={20} aria-hidden style={{ color: "var(--warn)" }} />
          Leaders
        </h2>
        {query.isError ? (
          <>
            <p className="mt-2 text-base font-semibold text-[var(--text)]">
              Couldn't reach the Leaders feed.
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
          </>
        ) : (
          <p className="mt-2 font-mono text-sm text-[var(--dim)]">
            Loading the race…
          </p>
        )}
      </section>
    );
  }

  const remaining = data.windowEnd - nowSec;
  const elapsedPct = Math.min(
    100,
    Math.max(0, ((nowSec - data.windowStart) / 900) * 100),
  );
  const kalshiByCode = new Map(
    (data.kalshi?.outcomes ?? []).map((o) => [o.code, o]),
  );
  const rows = data.coins
    .map((coin, i) => ({
      coin,
      modelProb: model?.probabilities[i] ?? null,
      kalshi: kalshiByCode.get(coin.code) ?? null,
    }))
    .sort((a, b) => (b.coin.currentPct ?? -Infinity) - (a.coin.currentPct ?? -Infinity));
  const leader = rows[0];
  const second = rows[1];
  const margin =
    leader?.coin.currentPct != null && second?.coin.currentPct != null
      ? leader.coin.currentPct - second.coin.currentPct
      : null;
  const modelFavorite = [...rows]
    .filter((r) => r.modelProb != null)
    .sort((a, b) => (b.modelProb ?? 0) - (a.modelProb ?? 0))[0];
  const kalshiFavorite = [...rows]
    .filter((r) => r.kalshi?.yesPrice != null)
    .sort(
      (a, b) => (b.kalshi?.yesPrice ?? 0) - (a.kalshi?.yesPrice ?? 0),
    )[0];

  // The one plain sentence, in the same voice as the detail view.
  const sentenceParts: string[] = [];
  if (leader && leader.coin.currentPct != null && second) {
    if (remaining <= 0) {
      sentenceParts.push(
        `${leader.coin.code} ended the window in front at ${fmtPct3(leader.coin.currentPct)} on our live prices. The next race is starting now.`,
      );
    } else if (margin != null && margin < 0.01) {
      sentenceParts.push(
        `${leader.coin.code} and ${second.coin.code} are almost tied at the top (${fmtPct3(leader.coin.currentPct)} vs ${fmtPct3(second.coin.currentPct)}) with ${fmtCountdown(remaining)} left.`,
      );
    } else {
      sentenceParts.push(
        `${leader.coin.code} is leading at ${fmtPct3(leader.coin.currentPct)}, ${margin != null ? `${margin.toFixed(3)}%` : "a hair"} ahead of ${second.coin.code} with ${fmtCountdown(remaining)} left.`,
      );
    }
    if (modelFavorite?.modelProb != null) {
      sentenceParts.push(
        modelFavorite.coin.code === leader.coin.code
          ? `Our model gives ${leader.coin.code} a ${fmtProb(modelFavorite.modelProb)} chance to still be leading at the close.`
          : `Our model thinks ${modelFavorite.coin.code} is most likely to finish in front (${fmtProb(modelFavorite.modelProb)}), even though ${leader.coin.code} leads right now.`,
      );
    } else {
      sentenceParts.push(
        "Our model does not have enough recent minute-by-minute data to call this race yet.",
      );
    }
    const leaderKalshi = leader.kalshi?.yesPrice;
    if (kalshiFavorite?.kalshi?.yesPrice != null) {
      sentenceParts.push(
        kalshiFavorite.coin.code === leader.coin.code
          ? `Kalshi's market says ${fmtProb(kalshiFavorite.kalshi.yesPrice)}.`
          : `Kalshi's market favors ${kalshiFavorite.coin.code} at ${fmtProb(kalshiFavorite.kalshi.yesPrice)}${leaderKalshi != null ? ` and prices ${leader.coin.code} at ${fmtProb(leaderKalshi)}` : ""}.`,
      );
    } else {
      sentenceParts.push(
        "Kalshi's prices for this race are not available right now.",
      );
    }
  } else {
    sentenceParts.push(
      "The live prices for this race are not available right now — check back in a few seconds.",
    );
  }

  return (
    <div>
      <section
        aria-label="Crypto Leader race"
        className="rounded-3xl border border-[var(--border)] bg-[var(--surface)] p-4 sm:p-5"
      >
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div>
            <h2 className="flex items-center gap-2 text-2xl font-bold text-[var(--text)]">
              <Trophy size={22} aria-hidden style={{ color: "var(--warn)" }} />
              Leaders
            </h2>
            <p className="mt-0.5 text-sm text-[var(--dim)]">
              Crypto Leader · 15 minutes — which coin gains the most
              this window: BTC, ETH, SOL, XRP or HYPE.
            </p>
          </div>
          <div className="text-right font-mono text-xs text-[var(--dim)]">
            <div>
              {fmtClock(data.windowStart)}–{fmtClock(data.windowEnd)}
            </div>
            <div>updated {fmtTimeSec(data.serverTime / 1000)}</div>
            {data.kalshi?.totalVolume != null && (
              <div>
                Kalshi volume{" "}
                {Math.round(data.kalshi.totalVolume).toLocaleString("en-US")}{" "}
                contracts
              </div>
            )}
          </div>
        </div>

        <p className="mt-3 rounded-xl border border-[var(--border)] bg-[var(--surface-2)] px-4 py-3 text-base leading-relaxed text-[var(--text)]">
          {sentenceParts.join(" ")}
        </p>
        {query.isError && (
          <p className="mt-2 text-sm text-[var(--warn)]">
            The Leaders feed is delayed right now — showing the last
            data received until it reconnects.
          </p>
        )}

        <div className="mt-3 grid grid-cols-3 gap-2">
          <div className="rounded-lg bg-[var(--surface-2)] px-3 py-2">
            <div className="flex items-center gap-1 text-xs text-[var(--dim)]">
              <Crown size={13} aria-hidden /> Leader
            </div>
            <div
              className="font-mono text-base font-bold sm:text-lg"
              style={{ color: leader?.coin.accent ?? "var(--text)" }}
            >
              {leader
                ? `${leader.coin.code} ${fmtPct3(leader.coin.currentPct)}`
                : "—"}
            </div>
          </div>
          <div className="rounded-lg bg-[var(--surface-2)] px-3 py-2">
            <div className="text-xs text-[var(--dim)]">Margin</div>
            <div className="font-mono text-base font-bold text-[var(--text)] sm:text-lg">
              {margin != null ? `+${margin.toFixed(3)}%` : "—"}
            </div>
            <div className="text-xs text-[var(--dim)]">
              {second ? `over ${second.coin.code}` : ""}
            </div>
          </div>
          <div className="rounded-lg bg-[var(--surface-2)] px-3 py-2">
            <div className="text-xs text-[var(--dim)]">Time left</div>
            <div className="font-mono text-base font-bold tabular-nums text-[var(--text)] sm:text-lg">
              {fmtCountdown(remaining)}
            </div>
            <div className="text-xs text-[var(--dim)]">in this window</div>
          </div>
        </div>
        <div
          className="mt-2.5 h-1.5 w-full overflow-hidden rounded-full"
          style={{ background: "var(--border)" }}
          role="progressbar"
          aria-label="Time elapsed in the current window"
          aria-valuenow={Math.round(elapsedPct)}
          aria-valuemin={0}
          aria-valuemax={100}
        >
          <div
            className="h-full rounded-full transition-[width] duration-1000 ease-linear"
            style={{ width: `${elapsedPct}%`, background: "var(--warn)" }}
          />
        </div>

        <h3 className="mt-5 text-base font-bold text-[var(--text)]">
          The race
        </h3>
        <p className="text-sm text-[var(--dim)]">
          Each line is one coin's % change since this window opened.
          Highest line at the close wins.
        </p>
        <div className="mt-1">
          <RaceChart data={data} nowSec={nowSec} />
        </div>
      </section>

      <section
        aria-label="Leader ranking and probabilities"
        className="mt-3 rounded-3xl border border-[var(--border)] bg-[var(--surface)] p-4 sm:p-5"
      >
        <h3 className="text-base font-bold text-[var(--text)]">
          Who finishes in front?
        </h3>
        <p className="text-sm text-[var(--dim)]">
          Ranked by % gained so far this window. "Our model" is our
          estimate; "Kalshi Yes" is Kalshi's live price for that coin
          winning the race. Tap a coin for its full detail view.
        </p>
        <div
          className="mt-3 grid items-end gap-2 px-1 font-mono text-[11px] font-bold tracking-wide text-[var(--dim)]"
          style={{ gridTemplateColumns: "28px minmax(0,1fr) 68px 68px" }}
          aria-hidden
        >
          <span>#</span>
          <span>COIN · THIS WINDOW</span>
          <span className="text-right">OUR MODEL</span>
          <span className="text-right">KALSHI YES</span>
        </div>
        <div className="mt-1 divide-y divide-[var(--border)]">
          {rows.map((r, i) => {
            const pct = r.coin.currentPct;
            return (
              <button
                key={r.coin.code}
                type="button"
                onClick={() => onSelect(r.coin.symbol)}
                aria-label={`Open ${r.coin.name} detail view`}
                className="block w-full px-1 py-2.5 text-left active:bg-[var(--surface-2)]"
              >
                <span
                  className="grid items-center gap-2"
                  style={{
                    gridTemplateColumns: "28px minmax(0,1fr) 68px 68px",
                  }}
                >
                  <span
                    className="flex h-6 w-6 items-center justify-center rounded-full font-mono text-xs font-bold"
                    style={
                      i === 0
                        ? { background: "var(--warn)", color: "#0a0e14" }
                        : {
                            background: "var(--surface-2)",
                            color: "var(--dim)",
                          }
                    }
                  >
                    {i + 1}
                  </span>
                  <span className="flex min-w-0 items-center gap-2">
                    <CoinTile coin={r.coin} />
                    <span className="min-w-0">
                      <span className="block truncate font-bold text-[var(--text)]">
                        {r.coin.code}
                        <span className="ml-1.5 text-sm font-normal text-[var(--dim)]">
                          {r.coin.name}
                        </span>
                      </span>
                      <span
                        className="flex items-center gap-1 font-mono text-sm font-semibold"
                        style={{
                          color:
                            pct == null
                              ? "var(--dim)"
                              : pct >= 0
                                ? UP
                                : DOWN,
                        }}
                      >
                        {pct != null &&
                          (pct >= 0 ? (
                            <ArrowUp size={13} aria-hidden />
                          ) : (
                            <ArrowDown size={13} aria-hidden />
                          ))}
                        {fmtPct3(pct)}
                      </span>
                    </span>
                  </span>
                  <span className="text-right font-mono text-lg font-bold text-[var(--text)]">
                    {fmtProb(r.modelProb)}
                  </span>
                  <span className="text-right font-mono text-lg font-bold text-[var(--dim)]">
                    {fmtProb(r.kalshi?.yesPrice ?? null)}
                  </span>
                </span>
                <span
                  className="mt-2 block h-1.5 overflow-hidden rounded-full"
                  style={{ background: "var(--border)" }}
                  aria-hidden
                >
                  <span
                    className="block h-full rounded-full transition-[width] duration-700"
                    style={{
                      width: `${Math.min(100, Math.max(0, r.modelProb ?? 0))}%`,
                      background: r.coin.accent,
                    }}
                  />
                </span>
                {r.coin.error && (
                  <span className="mt-1 block text-xs text-[var(--warn)]">
                    {r.coin.error}
                  </span>
                )}
              </button>
            );
          })}
        </div>
        {data.kalshiError && (
          <p className="mt-2 text-sm text-[var(--warn)]">
            {data.kalshiError}
          </p>
        )}
        <p className="mt-2 font-mono text-xs text-[var(--dim)]">
          The bar under each coin is our model's chance. The five
          model chances add up to 100% — one coin has to win.
        </p>
      </section>

      <section
        aria-label="Past leaders"
        className="mt-3 rounded-3xl border border-[var(--border)] bg-[var(--surface)] p-4 sm:p-5"
      >
        <h3 className="text-base font-bold text-[var(--text)]">
          Past leaders
        </h3>
        <p className="text-sm text-[var(--dim)]">
          Who gained the most in each of the last 10 finished windows,
          from the 15-minute candles.
        </p>
        {data.pastLeaders.length === 0 ? (
          <p className="mt-3 text-sm text-[var(--dim)]">
            Past windows are not available right now.
          </p>
        ) : (
          <div className="mt-2 divide-y divide-[var(--border)]">
            {data.pastLeaders.map((p) => {
              const coin = data.coins.find((c) => c.code === p.winnerCode);
              return (
                <div
                  key={p.windowStart}
                  className="flex items-center gap-2.5 py-2"
                >
                  <span className="w-24 shrink-0 font-mono text-xs text-[var(--dim)]">
                    {fmtClock(p.windowStart)}–{fmtClock(p.windowEnd)}
                  </span>
                  {coin && <CoinTile coin={coin} size={28} />}
                  <span className="min-w-0 flex-1 font-bold text-[var(--text)]">
                    {p.winnerCode}
                    <span className="ml-1.5 text-sm font-normal text-[var(--dim)]">
                      won by {p.marginPct.toFixed(3)}%
                    </span>
                  </span>
                  <span
                    className="font-mono text-sm font-bold"
                    style={{
                      color: p.winningPct >= 0 ? UP : DOWN,
                    }}
                  >
                    {p.winningPct >= 0 ? "▲ " : "▼ "}
                    {fmtPct3(p.winningPct)}
                  </span>
                </div>
              );
            })}
          </div>
        )}
      </section>

      <section
        aria-label="How the Leaders model works"
        className="mt-3 rounded-3xl border border-[var(--border)] bg-[var(--surface)] p-4 sm:p-5"
      >
        <h3 className="flex items-center gap-2 text-base font-bold text-[var(--text)]">
          <Info size={17} aria-hidden />
          How our % works
        </h3>
        <div className="mt-2 space-y-2 text-sm leading-relaxed text-[var(--text)]">
          <p>
            We replay the rest of the window 4,000 times. In each
            replay, every coin moves minute by minute the way it has
            actually been moving over the last few hours — including
            how the coins tend to move together, so a market-wide
            jump lifts all five lines at once. The coin that ends
            highest wins that replay. Our % is simply how often each
            coin wins.
          </p>
          <p>
            A coin that swings more gets a better chance when the
            race is close, because big swings are how a coin comes
            from behind — and also how a leader falls back. The
            closer the close, the less room there is to change the
            result, so the chances settle toward whoever is in front.
          </p>
          <p className="text-[var(--dim)]">
            Two honest notes. Kalshi settles this race using
            CF Benchmarks prices averaged over the minute before the
            window starts and ends; our live lines use Yahoo prices
            from the window open, so tiny differences are possible.
            And our % is a model estimate, not a guarantee — it can
            be wrong, especially when news hits mid-window.
          </p>
          <p className="font-mono text-xs text-[var(--dim)]">
            Prices: Yahoo Finance and Kalshi. Educational tool — not
            financial advice.
          </p>
        </div>
      </section>
    </div>
  );
}
