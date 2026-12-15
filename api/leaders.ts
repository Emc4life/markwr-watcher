// GET /api/leaders — the Crypto Leader race: Yahoo 1-minute bars
// and 15-minute candles for BTC/ETH/SOL/XRP/HYPE plus Kalshi's live
// Crypto Leader Yes prices. Public endpoints only, no auth. Fetched
// only while the Leaders section is open, polled every 10 seconds.
import type { VercelRequest, VercelResponse } from "@vercel/node";
import { getLeaders, type LeadersData } from "./lib/leaders.js";
import {
  round2,
  round4,
  roundInt,
  roundSig6,
  trimCandles,
} from "../src/payload.js";

/** Trim for the wire: history closes to 6 significant figures
 *  (the model reads log returns; relative error <= 5e-7),
 *  race/past percentages to 4 decimals, bars like markets. */
function wireLeaders(d: LeadersData): LeadersData {
  return {
    ...d,
    coins: d.coins.map((c) => ({
      ...c,
      price: roundSig6(c.price),
      basePrice: roundSig6(c.basePrice),
      currentPct: round4(c.currentPct),
      minuteBars: trimCandles(c.minuteBars, c.minuteBars.length),
      race: c.race.map((r) => ({ t: r.t, pct: round4(r.pct) ?? r.pct })),
    })),
    history: d.history.map((h) => ({
      t: h.t,
      closes: h.closes.map((x) => roundSig6(x)),
    })),
    pastLeaders: d.pastLeaders.map((pl) => ({
      ...pl,
      winningPct: round4(pl.winningPct) ?? pl.winningPct,
      marginPct: round4(pl.marginPct) ?? pl.marginPct,
      returns: Object.fromEntries(
        Object.entries(pl.returns).map(([k, v]) => [k, round4(v) ?? v]),
      ),
    })),
    kalshi: d.kalshi
      ? {
          ...d.kalshi,
          totalVolume: roundInt(d.kalshi.totalVolume),
          outcomes: d.kalshi.outcomes.map((o) => ({
            ...o,
            yesPrice: round2(o.yesPrice),
            yesBid: round2(o.yesBid),
            yesAsk: round2(o.yesAsk),
            lastPrice: round2(o.lastPrice),
            volume: roundInt(o.volume),
            openInterest: roundInt(o.openInterest),
          })),
        }
      : null,
  };
}

export default async function handler(
  _req: VercelRequest,
  res: VercelResponse,
): Promise<void> {
  try {
    const data = await getLeaders();
    res.setHeader("Cache-Control", "public, s-maxage=5, stale-while-revalidate=10");
    res.status(200).json(wireLeaders(data));
  } catch (err) {
    res.status(502).json({
      error:
        err instanceof Error
          ? `Leaders feed unreachable: ${err.message}`
          : "Leaders feed unreachable.",
    });
  }
}
