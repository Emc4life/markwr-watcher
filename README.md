# Market Watcher

Live 15-minute candlestick charts and up/down calls for crypto and commodity markets, matched to the live Kalshi 15-minute contracts.

**View-only market tracker.** It never trades, never places bets, and needs no account and no API keys. It watches the markets and tells you, in plain words, which way each one looks like it is going.

## What it watches

17 markets, 15 minutes each — Bitcoin, Ethereum, XRP, Dogecoin, Solana, Zcash, BNB, NEAR, HYPE, Gold, WTI Oil, Silver, Copper, Platinum, Brent Crude, Natural Gas, Palladium.

## How the call works

- Each card shows a **probability lean** from the start of the window — like `68% chance this ends UP` — and **one plain hard call: UP or DOWN**, with a confidence number, 5 minutes before the window closes.
- The lean and the call are based on the **Kalshi Yes price's movement** over the current 15 minutes — a rising Yes price points UP, a falling one points DOWN — blended with the price chart's own trend (trend lines, push score, momentum, and the last 5 closed candles). The Yes price *level* (above or below 50¢) is shown as information only and never decides the call.
- **The hard call comes 5 minutes before the window closes** (10 minutes in). Before that, the card shows the probability lean with a countdown to the hard call.
- **Flip detection**: if the call looks shaky, the card says so in plain words (`the call is not locked in — it could flip to DOWN soon`). In a downtrend, the detail view also scores whether a bounce back up is setting up.
- Data refreshes every 10 seconds; the candle-close countdown ticks every second.
- Tap any market for the full detail view: a plain-words summary and the call's track record up top, then a live chart (1m / 5m / 15m candles, pinch/scroll to zoom, drag to pan) with toggleable indicators (EMA 9/21, Bollinger Bands, SuperTrend, RSI, MACD, Stochastic, Squeeze Momentum, WaveTrend), the strike line with crossed-strike diamonds, LEANING / LOCKED markers showing where the lean and the hard call stood, Kalshi volume and chance-of-Up panels, the live Kalshi order book, the last 10 finished windows with our call next to each result, a call-stability score, and every number explained in short, plain sentences.

## Data sources

- Underlying prices and 15-minute candles: Yahoo Finance chart API.
- Kalshi contracts: Kalshi's public market API (no key). Each market shows its matching live Kalshi 15-minute contract — Yes price, Kalshi's target, and the live move against it. The detail view also reads Kalshi's public 1-minute candlesticks (chance of Up + total contracts traded per minute) and the public order book.
- Browsers cannot fetch Yahoo Finance directly (no CORS), so all data fetching runs in serverless functions (`api/markets.ts` for the cards, `api/detail.ts` for one market's detail view). The browser only calls those same-origin endpoints.

## Live site

**https://market-watcher-stagelab.vercel.app/** — deployed on Vercel (free tier), under the StageLab team. Open it in Safari on your iPhone, tap Share → Add to Home Screen, and it installs as a full-screen app.

## Deploy it

The site is already deployed at the link above. To redeploy after changes, either:

- **From GitHub** (once this repo is connected): import this repo into Vercel (Add New → Project → Import Git Repository) and deploy. No environment variables are needed — pushes to the main branch redeploy automatically.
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

## Verify the live data

```bash
npm run test:live
```

Calls the real Yahoo and Kalshi APIs for all 17 markets and runs the call logic on the live data — no fake prices anywhere.

## Project layout

- `src/` — the React app (cards, detail view, trend engine in `analysis.ts`, Kalshi window-movement merge in `kalshi.ts`)
- `api/markets.ts` + `api/lib/markets.ts` — the serverless data endpoint (Yahoo + Kalshi fetching, in-memory caches)
- `public/` — PWA manifest and app icons (the PNG icons are generated from `scripts/icons.base64.json` at build time so the repo stays text-only)
- `vercel.json` — Vite preset for Vercel

## A note on the other copy

This standalone site is a port of a private copy that still lives inside the Muse app. The private copy keeps working exactly as before; this repo is the public, shareable one.

Calls are a reading of the charts, not financial advice.
