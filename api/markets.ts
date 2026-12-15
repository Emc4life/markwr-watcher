// GET /api/markets — live prices, 15-minute candles and the matching
// live Kalshi 15-minute contract for the 17 watched markets. No auth,
// no account, no API keys: Yahoo Finance and Kalshi's public APIs.
import type { VercelRequest, VercelResponse } from "@vercel/node";
import { getMarkets, type Market } from "./lib/markets.js";
import {
  MARKETS_WIRE_CANDLES,
  round2,
  round4,
  roundInt,
  roundSig6,
  trimCandles,
} from "../src/payload.js";

/** Trim one market for the wire (see lib/payload.ts). Internal
 *  recorder data is untouched — this runs only on the response. */
function wireMarket(m: Market): Market {
  return {
    ...m,
    price: roundSig6(m.price),
    prevClose: roundSig6(m.prevClose),
    dayChangePct: round4(m.dayChangePct),
    dayHigh: roundSig6(m.dayHigh),
    dayLow: roundSig6(m.dayLow),
    candles: trimCandles(m.candles, MARKETS_WIRE_CANDLES),
    kalshi: m.kalshi
      ? {
          ...m.kalshi,
          // targetPrice (floor strike) stays exact.
          yesPrice: round2(m.kalshi.yesPrice),
          yesBid: round2(m.kalshi.yesBid),
          yesAsk: round2(m.kalshi.yesAsk),
          volume: roundInt(m.kalshi.volume),
          yesStart: round2(m.kalshi.yesStart),
          yesChange: round2(m.kalshi.yesChange),
        }
      : null,
  };
}

export default async function handler(
  _req: VercelRequest,
  res: VercelResponse,
): Promise<void> {
  try {
    const data = await getMarkets();
    // Public market data, nothing per-user: let Vercel's CDN share
    // one fetch across all visitors for 5 seconds (stale up to 10s
    // more while revalidating) instead of every 10s poll hitting
    // Yahoo/Kalshi per serverless instance.
    res.setHeader("Cache-Control", "public, s-maxage=5, stale-while-revalidate=10");
    res.status(200).json({
      markets: data.markets.map(wireMarket),
      serverTime: data.serverTime,
    });
  } catch (err) {
    res.status(502).json({
      error:
        err instanceof Error
          ? `Market feed unreachable: ${err.message}`
          : "Market feed unreachable.",
    });
  }
}
