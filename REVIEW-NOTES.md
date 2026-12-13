# External code review — Market Watcher (received 2026-12-13, via Elisabeth)

Reviewer ranked issues, then a rebuild philosophy, then a junk drawer. Elisabeth decisions so far:
- Switched calls from Yes movement to Yes LEVEL (2026-12-13 06:22 PST). Done, live bundle index-ByCwQLiw.js.
- CDN cache headers + user-scalable=no removal. Done.

## Review 1 (ranked)
1. Call ignores Yes level meaning -> FIXED via level switch; show market % vs our chart read.
2. Lean % not calibrated probability -> partly answered by level anchor; full calibration (isotonic/Platt) open.
3. Recorder probably never runs -> it does (Muse cron :10/:25/:40/:55, 500 outcomes); CRON_SECRET hardening optional, low risk (dedupe + reconstruction).
4. Commodity Yahoo futures may be ~10min delayed -> CHECK when futures reopen Sun evening; drop/delay-label if true.
5. Yahoo vs CF Benchmarks settlement mismatch -> disclosed in UI; settlement-source feeds open.
6. Viral scaling / CDN cache -> FIXED (s-maxage=5, verified HIT/STALE).
7. Wording contradiction (never buy/sell vs CALL: UP + Donate) -> Elisabeth decision; soften to lean language or own signal + track record.
8. Housekeeping: split App.tsx (CallArea split done), unit tests (lock/yes-start/level exist), CI open, repo rename markwr (Elisabeth GitHub action), README Muse mention removal open.
9. Accessibility user-scalable=no -> FIXED.

## Review 2 (rebuild philosophy)
Accurate = calibrated (70% calls happen ~70%) + speaks only with edge vs market.
1. Scoreboard first: log model prob, Kalshi Yes at same moment, outcome; Brier score both; accurate only if beats market over hundreds of windows.
2. Settlement-source prices (CF Benchmarks constituents: Coinbase/Kraken feeds); commodities per contract rules; drop delayed markets.
3. Backbone: distance-to-strike + volatility + time-left formula (digital-option probability); indicators as small adjustments that must prove themselves.
4. Backfill thousands of past windows from Kalshi settled markets + 1-min candlesticks; walk-forward testing.
5. Live recorder every minute (features, bid/ask, outcome); weekly retrain; kill switch fallback to market number.
6. Edge-only calls: model prob beats Yes ask by > fees + spread; replaces 7-min lock/flip-risk. MOST windows no call. Elisabeth decision pending.
7. Receipts on screen: market %, model %, track record by confidence bucket with sample size.

## Review 3 (junk drawer)
Settlement: final-minute averaging -> effective time shorter (Leaders already adjusts); use floor_strike + Kalshi close_time (detail already uses floor strike); bid/ask midpoint not last trade (Leaders already; main cards use last/midpoint? verify).
Model: volatility by time of day; fat tails; BTC leads alts; news calendar blackouts (CPI/Fed/EIA Wed/gas Thu); skip thin markets (wide spread/low volume); uncertainty on %.
Testing: lookahead bias discipline; untouched final test period; calibration; model version tags; paper-trade P&L after fees/spread.
Engineering: real DB (Neon Postgres) vs Blob; streaming vs polling; stale data blocks calls loudly; golden-window unit tests + GitHub Actions CI; error alerts; split App.tsx + lazy-load charts (~400KB bundle); hide commodity cards when not trading.
Legal: Yahoo API licensing, CF Benchmarks/Kalshi terms; calls+donations combo professional advice; drop 'locked' language, trade-responsibly link.
Design: screen-reader labels; not red/green alone (arrows/shapes); web push for edge calls (iOS 16.4+ home-screen); onboarding around two numbers; rename repo, README cleanup, license.

## Proposed phases (awaiting Elisabeth go-ahead)
Phase 1 (evidence): scoreboard logging (model prob vs market prob vs outcome, Brier both, model version tag) + backfill walk-forward test of distance/vol backbone vs market. No UI behavior change.
Phase 2 (model): adopt backbone if it beats/ties market in backtest; calibrated %; midpoint pricing; thin-market skip; stale blocks calls.
Phase 3 (product): edge-only calls vs keep 7-min lock (her decision); receipts UI; wording; push alerts; DB migration; CI/golden tests; commodity delay verdict.

## Phase 2/3 safe batch (2026-12-13, Elisabeth approved phases 2+3)
Done: midpoint pricing live+recorder (last-trade fallback labeled in detail); thin-market skip (spread >10¢ or volume <100 contracts, sat-out reason 'thin' recorded client+shared); stale data blocks calls with big banner; commodity cards hidden while closed with plain note; receipts line from scoreboard calibration (quoted at n>=30 per decile, honest collecting state); ▲/▼ arrows paired with color everywhere audited; aria labels added (meters, pills, banners role=alert); README Muse/private-copy mentions removed, MIT LICENSE added (flag: license choice MIT unless Elisabeth objects); welcome reframed around two numbers; DetailChart+LeadersView lazy-loaded (main bundle 405KB -> 381KB); GitHub Actions CI running all unit tests + build; golden-window tests from real Yahoo candles (Kalshi signal fixed input — Kalshi 429 during capture, full candlestick fixtures follow-up).
Not in safe batch: model formula/backbone, calibration transform, edge-only calls (decided separately 2026-12-13 07:10 PST — implemented next), DB migration, streaming, push alerts, repo rename.
