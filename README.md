# Market Watcher

Live 15-minute candlestick charts and up/down calls for crypto and commodity markets, matched to the live Kalshi 15-minute contracts.

**View-only market tracker.** It never trades and never places bets. It watches the markets and tells you, in plain words, which way each one looks like it is going.

## What it watches

17 markets, 15 minutes each — Bitcoin, Ethereum, XRP, Dogecoin, Solana, Zcash, BNB, NEAR, HYPE, Gold, WTI Oil, Silver, Copper, Platinum, Brent Crude, Natural Gas, Palladium.

## How the call works

- **Edge-only calls (since Dec 13, 2026):** each card shows two numbers — what the market thinks and what we think. A call is made **only when our model probability beats the price you'd pay (the ask) by more than Kalshi's taker fee + the spread + a 2-point safety margin**. Most windows the card honestly says **"Market looks right — no edge"**. When the rule fires (checked from minute 2 to the close; first firing is the window's one recorded call), the card shows `EDGE: ▲ UP — our 74% vs ask 66¢, edge +6 after fees` and the call is logged as a **paper trade at the ask**, settled at the close minus fees, with cumulative/per-market paper P&L on the site. Edge means "our model disagrees enough to speak", **not proven edge** — a Dec 13, 2026 backtest found nothing we tested beats the Kalshi price after fees, so the buffer stays conservative and the paper scoreboard shows the truth over time.
- The lean and the call start from the **Kalshi Yes price level** — the price is the market's probability (80¢ = Kalshi says 80% Up) — adjusted by a capped trend edge from the price chart (trend lines, push score, momentum, last 5 closed candles; composite score × 10, max ±10 points, adjusted probability clamped to 2–98%). Cards show both numbers: `Kalshi market says 80% Up · our chart read 74% Up`. The Yes price's movement this window (from the true window-start price, read server-side from the contract's 1-minute candlesticks) is shown as information only. With no live Kalshi price, the read falls back to the trend alone and says so. (Switched to the level model Dec 13, 2026; earlier calls followed Yes movement, so the track record mixes both during the transition.) Flip risk comes from the adjusted probability's distance from 50%, time remaining, recent Yes movement magnitude, and trend-exhaustion warning signs.
- **Fee math:** Kalshi taker fee = 0.07·P·(1−P) dollars per contract (fee schedule effective July 7, 2026, per-series multiplier read from `GET /series/{ticker}` since Dec 15, 2026, cached 6h, default 1 when unavailable; verified against kalshi.com/docs/kalshi-fee-schedule.pdf), i.e. `multiplier·7·p·(1−p)` probability points, max 1.75 at a 50¢ ask. Buffer = fee + full spread + 2 safety points (the ask already sits half a spread above the midpoint, so this is deliberately conservative). DOWN side uses NoAsk = 100 − YesBid. No two-sided book = no ask to beat = no edge call. Thin or stale feeds never fire. The recorder reconstructs the same rule minute by minute (minutes 2–15) from Yahoo 1-minute bars + Kalshi candlestick bid/ask, so shared records match the site to about a minute.
- **Flip warning**: whenever flip risk is 40 or higher, the card and detail view say "this could still flip" in plain words — information only, it never creates or cancels a call. Past Cycles shows edge calls with their paper result, "no edge" windows, and older locked-era rows. Track-record eras: movement-based (before Dec 13, 2026) → level-based locked calls → edge-only calls; stats mix eras during the transition. In a downtrend, the detail view also scores whether a bounce back up is setting up.
- The Yes price shown is the **bid/ask midpoint** when both sides of the book are real (a 0¢ bid is no bid); the last trade is only a fallback and is labeled as such in the detail view. The recorder reconstructs the same midpoint from candlestick bid/ask closes.
- **Too thin to call:** a contract with a spread over 10¢ or fewer than 100 contracts traded this window gets no call — the card says so plainly and the lean shows grayed. Sat-out windows record the reason (`thin` vs flip risk).
- **Stale data blocks calls loudly:** if a feed stops answering, the card shows a big STALE banner and no lean/call numbers are presented as live.
- **Receipts:** cards and the detail view quote the scoreboard calibration for the current lean's decile ("when we said 70–80% UP, it ended UP X% of the time, out of N windows") once at least 30 finished windows are in that bucket; before that they say how many have been collected.
- **Delayed commodities (since Dec 14, 2026):** all 8 Yahoo commodity futures feeds measured 10.0–11.6 minutes behind wall clock, and real-time public display is not licensable at reasonable cost (CME prohibits real-time display on public websites). Commodity cards stay for viewing, plainly labeled **"Delayed ~10 min"** — Kalshi's probability is live, our chart read is stale — and **edge calls are blocked on commodities** (live and recorder; no paper trades). Commodity windows are also excluded from new Brier scoreboard rows since Dec 14, 2026 (the model input is delayed; earlier rows include them). A commodity counts as trading while its last trade is within 25 minutes (delay plus slack); cards hide while contracts aren't trading, with a plain note naming what's closed, and return when futures trading resumes.
- Data refreshes every 3 seconds (Kalshi numbers; Yahoo prices cache ~9s server-side); the candle-close countdown ticks every second.
- The **Leaders** tab follows Kalshi's Crypto Leader race: BTC, ETH, SOL, XRP and HYPE compete for the highest % gain in each 15-minute window. It shows the live race lines, the leader and margin, our model's probability that each coin finishes in front next to Kalshi's live Yes price, and who won the last 10 windows. Our probability is a correlated Monte Carlo: it replays the rest of the window 4,000 times using each coin's recent one-minute volatility and how the coins move together (no drift assumed), with the time left adjusted for Kalshi settling on the average price over the final minute.
- Tap any market for the full detail view: a plain-words summary and the call's track record up top, then a live chart (1m / 5m / 15m candles, pinch/scroll to zoom, drag to pan) with toggleable indicators (EMA 9/21, Bollinger Bands, SuperTrend, RSI, MACD, Stochastic, Squeeze Momentum, WaveTrend), the strike line with crossed-strike diamonds, LEANING / EDGE markers, Kalshi volume and chance-of-Up panels, the live Kalshi order book, the last 10 finished windows with our call (or "no edge") next to each result, an edge-check panel showing the buffer math, and every number explained in short, plain sentences.

## Data sources

- Underlying prices and 15-minute candles: Yahoo Finance chart API.
- Kalshi contracts: Kalshi's market API, read server-side with a read-scoped API key when `KALSHI_API_KEY_ID` / `KALSHI_PRIVATE_KEY` env vars are configured (Ed25519-signed requests, Dec 15, 2026 — authenticated rate-limit tier enables the 3-second poll; the key never reaches the browser and `/api/markets` reports only `kalshiAuth: true/false`). Without the env vars, or if Kalshi rejects the signature, every read falls back to the public unauthenticated path with identical semantics. Each market shows its matching live Kalshi 15-minute contract — Yes price, Kalshi's target, and the live move against it. The detail view also reads Kalshi's public 1-minute candlesticks (chance of Up + total contracts traded per minute) and the public order book. The Leaders tab reads the `KXCRYPTOLEAD15M` series (one mutually exclusive event per window, five binary markets). Note Kalshi settles the race on CF Benchmarks prices averaged over the minute before the window start and end, while our live race lines use Yahoo prices from the window open, so tiny differences are possible.
- Browsers cannot fetch Yahoo Finance directly (no CORS), so all data fetching runs in serverless functions (`api/markets.ts` for the cards, `api/detail.ts` for one market's detail view, `api/leaders.ts` for the Leaders race). The browser only calls those same-origin endpoints.

## Live site

**https://market-watcher-stagelab.vercel.app/** — deployed on Vercel. Open it in Safari on your iPhone, tap Share → Add to Home Screen, and it installs as a full-screen app.

## Deploy it

The site is already deployed at the link above. To redeploy after changes, either:

- **From GitHub** (once this repo is connected): import this repo into Vercel (Add New → Project → Import Git Repository) and deploy. Optional env vars `KALSHI_API_KEY_ID` / `KALSHI_PRIVATE_KEY` enable authenticated Kalshi reads (see Data sources); without them the public path is used. Pushes to the main branch redeploy automatically.
- **From this folder**: `node scripts/upload-to-vercel.mjs` uploads the source files to Vercel, then create a production deployment from them with the Vercel connector (`create_deployment`, project `market-watcher`, target `production`).

Or from the command line, with the [Vercel CLI](https://vercel.com/docs/cli):

```bash
npm install
vercel --prod
```

## Run it locally

```bash
npm install
npm run dev
```

Then open the printed localhost URL. The dev server proxies nothing — the browser calls `/api/markets`, so run `vercel dev` instead if you want the serverless function locally:

```bash
vercel dev
```

## Kalshi data path (since Dec 15, 2026)

Server-side Kalshi reads use the recommended host
`external-api.kalshi.com` and Kalshi's documented batch endpoints:
one market-list request for every series closing this window
(`mve_filter=exclude`), one batch candlesticks request for
window-start Yes prices / recorder reconstruction, batch
orderbooks in the detail view. A warm poll is 1 Kalshi request
(was 17); every batch path falls back to the original per-market
call on failure, so data semantics never change.

## Audit fixes (Dec 15, 2026)

- **Held/flipped honesty:** edge outcomes now recompute the final
  direction at the close from complete data (minute-by-minute
  reconstruction, same analyze() as the site). Before this fix the
  recorder wrote final = call direction, so "held" was true by
  construction; those earlier edge rows are excluded from
  held/flipped counts and the scorecard line says so. Accuracy and
  paper P&L were always computed from the actual outcome and are
  unaffected.
- **Payload:** /api/markets sends the last 56 candles per market
  with OHLC rounded to 6 significant figures (was 120 candles at
  full float precision, ~235 KB per 10s poll; target <= 80 KB).
  The detail view's 96-candle 15m chart sources candles from
  /api/detail. Internal recorder data keeps full precision and
  120 candles.

## Tests

```bash
npx tsx scripts/test-edge.ts        # edge rule, fee math, paper P&L
npx tsx scripts/test-lock.ts        # legacy lock rules (history)
npx tsx scripts/test-level.ts       # Yes-level model
npx tsx scripts/test-yes-start.ts   # window-start Yes price
npx tsx scripts/test-scoreboard.ts  # Brier scoreboard math
npx tsx scripts/test-phase23.ts     # midpoint pricing, thin markets, receipts
npx tsx scripts/test-golden.ts      # saved real windows with known answers
npx tsx scripts/test-batch.ts       # batch endpoint parsing, fee multiplier
npx tsx scripts/test-audit-fix.ts   # final-direction honesty, payload trims
npx tsx scripts/test-kalshi-auth.ts # Ed25519 request signing, PEM paste normalization
```

GitHub Actions runs these plus the production build on every push.

## Verify the live data

```bash
npm run test:live
```

Calls the real Yahoo and Kalshi APIs for all 17 markets and runs the call logic on the live data — no fake prices anywhere.

## Project layout

- `src/` — the React app (cards, detail view, trend engine in `analysis.ts`, Kalshi Yes-history merge in `kalshi.ts`)
- `api/markets.ts` + `api/lib/markets.ts` — the serverless data endpoint (Yahoo + Kalshi fetching, in-memory caches)
- `src/LeadersView.tsx` + `src/leaders-model.ts` + `api/leaders.ts` — the Crypto Leader race view, its Monte Carlo probability model, and its data endpoint
- `public/` — PWA manifest and app icons (the PNG icons are generated from `scripts/icons.base64.json` at build time so the repo stays text-only)
- `vercel.json` — Vite preset for Vercel

Calls are a reading of the charts, not financial advice.

## License

MIT — see [LICENSE](LICENSE).

## Scoreboard (since 2026-12-13)

At every window's 7-minute mark, the recorder logs our model
probability of UP and Kalshi's Yes midpoint (the market's
probability) at the same moment — edge fired by then or not —
tagged with the model version (`edge-v1-2026-12-13`; earlier rows
`level-v1-2026-12-13`). At the close it adds the outcome. Edge
calls are additionally paper-traded (buy 1 contract at the ask,
settle, minus fee) with cumulative and per-market P&L.
Both numbers are Brier-scored over the same finished windows (lower
is better; 0.25 is a coin flip), with per-market scores and model
calibration deciles served by `/api/learning`. The app only counts
as accurate if it beats the market's own number over hundreds of
windows. Logging started fresh on 2026-12-13 — earlier outcomes did
not store both probabilities, so they are not backfilled.
