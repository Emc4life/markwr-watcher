// GET /api/record — the shared-learning recorder.
//
// Called on a schedule (every 15 minutes): fetches the live markets
// exactly the way /api/markets does, decides each window's lock
// (reconstructed as of 7 minutes into the window: flip risk under
// 40 locks, 40 or higher sits the window out with no call), and
// finalizes locked windows that have closed into the shared outcome log in
// the Blob store. Idempotent and safe to call by anyone: it only
// records observations, never trades, and never throws — bad market
// data is skipped per market with a note. If the Blob store is not
// configured, it reports that honestly and writes nothing.
import type { VercelRequest, VercelResponse } from "@vercel/node";
import { getMarkets } from "./lib/markets.js";
import {
  loadState,
  recordTick,
  saveState,
  storeConfigured,
} from "./lib/shared-learning.js";

export default async function handler(
  _req: VercelRequest,
  res: VercelResponse,
): Promise<void> {
  res.setHeader("Cache-Control", "no-store");
  if (!storeConfigured()) {
    res.status(200).json({
      ok: false,
      reason: "store not configured",
      snapshots: 0,
      finalized: 0,
      notes: [],
    });
    return;
  }
  try {
    const { markets } = await getMarkets();
    const nowSec = Math.floor(Date.now() / 1000);
    const state = (await loadState()) ?? {
      snapshots: {},
      outcomes: [],
      updatedAt: null,
    };
    const { state: next, result } = await recordTick(
      state,
      markets,
      nowSec,
    );
    let saved = false;
    if (result.changed) {
      saved = await saveState(next);
    }
    res.status(200).json({
      ok: true,
      saved,
      snapshots: result.snapshots,
      finalized: result.finalized,
      scoreboardFinalized: result.scoreboardFinalized,
      scoreboardRows: next.scoreboard?.length ?? 0,
      scoreboardPending: Object.keys(next.scoreboardPending ?? {}).length,
      outcomes: next.outcomes.length,
      openSnapshots: Object.keys(next.snapshots).length,
      notes: result.notes,
    });
  } catch (err) {
    res.status(200).json({
      ok: false,
      reason:
        err instanceof Error ? err.message : "recorder failed",
      snapshots: 0,
      finalized: 0,
      notes: [],
    });
  }
}
