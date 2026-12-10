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
    // Fresh on every poll: the client refetches every 10 seconds and
    // the server caches are ~9 seconds, so a CDN cache here would
    // serve stale prices.
    res.setHeader("Cache-Control", "no-store");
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
