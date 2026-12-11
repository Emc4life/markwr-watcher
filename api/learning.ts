// GET /api/learning — the shared-learning aggregates.
//
// Reads the shared outcome log from the Blob store and returns hold
// rates and accuracy by confidence bucket, for all visitors to learn
// from. When the store is unconfigured or empty it returns
// {ok:true, empty:true} and the frontend falls back to the on-device
// numbers. Read-only; no auth.
import type { VercelRequest, VercelResponse } from "@vercel/node";
import {
  aggregateStats,
  loadState,
} from "./lib/shared-learning.js";

export default async function handler(
  _req: VercelRequest,
  res: VercelResponse,
): Promise<void> {
  // Shared stats change at most once per 15-minute window; a short
  // cache keeps the 60-second frontend poll cheap.
  res.setHeader("Cache-Control", "public, max-age=60");
  try {
    const state = await loadState();
    if (!state) {
      res.status(200).json({ ok: true, empty: true });
      return;
    }
    res.status(200).json(aggregateStats(state));
  } catch {
    res.status(200).json({ ok: true, empty: true });
  }
}
