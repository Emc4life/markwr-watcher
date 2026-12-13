// GET /api/detail?symbol=BTC-USD — detail-view data for one market:
// Yahoo 1-minute bars, the live Kalshi contract, its per-minute
// chance-of-Up + volume for the current window, and the live Kalshi
// order book. Public endpoints only, no auth. Fetched only while a
// detail view is open, polled every 10 seconds like the list.
import type { VercelRequest, VercelResponse } from "@vercel/node";
import { getDetail } from "./lib/detail.js";

export default async function handler(
  req: VercelRequest,
  res: VercelResponse,
): Promise<void> {
  const symbol = typeof req.query.symbol === "string" ? req.query.symbol : "";
  try {
    const data = await getDetail(symbol);
    if (!data) {
      res.status(404).json({ error: `Unknown market: ${symbol}` });
      return;
    }
    res.setHeader("Cache-Control", "public, s-maxage=5, stale-while-revalidate=10");
    res.status(200).json(data);
  } catch (err) {
    res.status(502).json({
      error:
        err instanceof Error
          ? `Detail feed unreachable: ${err.message}`
          : "Detail feed unreachable.",
    });
  }
}
