// GET /api/markets — live prices, 15-minute candles and the matching
// live Kalshi 15-minute contract for the 17 watched markets. No auth,
// no account, no API keys: Yahoo Finance and Kalshi's public APIs.
import type { VercelRequest, VercelResponse } from "@vercel/node";
import { getMarkets } from "./lib/markets.js";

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
    res.status(200).json(data);
  } catch (err) {
    res.status(502).json({
      error:
        err instanceof Error
          ? `Market feed unreachable: ${err.message}`
          : "Market feed unreachable.",
    });
  }
}
