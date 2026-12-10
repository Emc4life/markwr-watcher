// Live verification: calls the real Yahoo and Kalshi APIs for all 17
// markets (twice, ~12 seconds apart, so the Yes-price movement over
// the window is real), merges the Kalshi window history the way the
// browser does, and runs the call logic on the live data. No fake
// prices anywhere. Run with: npm run test:live
import { getMarkets } from "../api/lib/markets";
import { analyze } from "../src/analysis";
import { withYesHistory } from "../src/kalshi";
import type { KalshiContract, Market } from "../src/api";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function liveCandles(m: Market) {
  const cs = m.candles.map((c) => ({ ...c }));
  if (m.price == null || m.marketTime == null || cs.length === 0) return cs;
  const lastC = cs[cs.length - 1];
  if (!lastC) return cs;
  if (m.marketTime >= lastC.t && m.marketTime < lastC.t + 900) {
    lastC.c = m.price;
    lastC.h = Math.max(lastC.h, m.price);
    lastC.l = Math.min(lastC.l, m.price);
  }
  return cs;
}

async function main() {
  console.log("Poll 1: fetching all 17 markets from live Yahoo + Kalshi…");
  const first = await getMarkets();
  console.log(
    `  -> ${first.markets.length} markets, serverTime ${new Date(first.serverTime).toISOString()}`,
  );
  const firstKalshi = new Map<string, KalshiContract>();
  for (const m of first.markets) {
    if (m.kalshi) firstKalshi.set(m.symbol, m.kalshi);
  }

  console.log("Waiting ~12s for a second poll (real Yes-price movement)…");
  await sleep(12_000);

  console.log("Poll 2: fetching again…");
  const second = await getMarkets();
  const nowSec = Math.floor(Date.now() / 1000);

  let withCandles = 0;
  let withKalshi = 0;
  let withPrice = 0;
  let errors = 0;
  for (const m of second.markets) {
    const candles = m.candles.length;
    if (candles > 0) withCandles++;
    if (m.price != null) withPrice++;
    if (m.kalshi?.yesPrice != null) withKalshi++;
    if (m.error) {
      errors++;
      console.log(`  !! ${m.name}: ${m.error}`);
    }
    const prev = firstKalshi.get(m.symbol) ?? null;
    const merged = m.kalshi ? withYesHistory(prev, m.kalshi, nowSec) : null;
    const kalshiTxt = merged
      ? `Yes ${merged.yesPrice}¢ start ${merged.yesStart}¢ change ${merged.yesChange}¢ trend ${merged.yesTrend}`
      : m.kalshiError ?? "no contract";
    console.log(
      `  ${m.name.padEnd(11)} price ${m.price ?? "—"} candles ${candles} | ${kalshiTxt}`,
    );
    if (m.symbol === "BTC-USD" || m.symbol === "ETH-USD") {
      const a = analyze(
        liveCandles(m),
        merged
          ? {
              yesPrice: merged.yesPrice,
              yesStart: merged.yesStart,
              yesChange: merged.yesChange,
              yesTrend: merged.yesTrend,
            }
          : null,
      );
      console.log(
        `    -> CALL ${a.direction.toUpperCase()} ${a.confidence}% (${a.strengthLabel}) ` +
          `| underlying ${a.underlyingDirection} ${a.underlyingConfidence}% ` +
          `| kalshi ${a.kalshiDirection ?? "none"} | ready=${a.ready} flipRisk=${a.flipRisk}%`,
      );
    }
  }
  console.log(
    `\nSummary: ${second.markets.length} markets, ${withPrice} with live price, ` +
      `${withCandles} with candles, ${withKalshi} with live Kalshi Yes price, ${errors} errors.`,
  );
  if (errors > 0 || withPrice < 17 || withCandles < 17) {
    console.log("WARNING: some markets did not return full live data.");
    process.exitCode = 1;
  }
}

main().catch((err) => {
  console.error("test:live failed:", err);
  process.exit(1);
});
