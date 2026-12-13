// GET /api/leaders — the Crypto Leader race: Yahoo 1-minute bars
// and 15-minute candles for BTC/ETH/SOL/XRP/HYPE plus Kalshi's live
// Crypto Leader Yes prices. Public endpoints only, no auth. Fetched
// only while the Leaders section is open, polled every 10 seconds.
import type { VercelRequest, VercelResponse } from "@vercel/node";
import { getLeaders } from "./lib/leaders.js";

export default async function handler(
  _req: VercelRequest,
  res: VercelResponse,
): Promise<void> {
  try {
    const data = await getLeaders();
    res.setHeader("Cache-Control", "public, s-maxage=5, stale-while-revalidate=10");
    res.status(200).json(data);
  } catch (err) {
    res.status(502).json({
      error:
        err instanceof Error
          ? `Leaders feed unreachable: ${err.message}`
          : "Leaders feed unreachable.",
    });
  }
}
