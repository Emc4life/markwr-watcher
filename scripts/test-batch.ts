// Batch-endpoint parsing tests (2026-12-15): batch candlesticks,
// batch orderbooks, market-list series grouping, ticker memory,
// and per-series fee multiplier in edge math. Fixtures mirror the
// live response shapes verified 2026-12-15 against
// external-api.kalshi.com. Run: npx tsx scripts/test-batch.ts
import {
  groupMarketsBySeries,
  knownTickerForClose,
  parseBatchCandlesticks,
  parseBatchOrderbooks,
  rememberTickers,
  signalFromCandles,
  yesStartFromCandles,
} from "../api/lib/kalshi-candles";
import {
  evaluateEdge,
  kalshiFeePts,
  paperPnlPts,
} from "../src/learning-core";

let failures = 0;
function check(name: string, cond: boolean, extra = "") {
  if (!cond) {
    failures += 1;
    console.error(`FAIL ${name} ${extra}`);
  } else {
    console.log(`ok   ${name}`);
  }
}
const near = (a: number, b: number, eps = 1e-9) =>
  Math.abs(a - b) <= eps;

const W = 1797340500; // window start from the live probe

// --- Batch candlesticks parsing -------------------------------------
const batchJson = {
  markets: [
    {
      market_ticker: "KXBTC15M-26DEC150830-30",
      candlesticks: [
        {
          end_period_ts: W + 120,
          volume_fp: "10.00",
          price: { open_dollars: "0.4400", close_dollars: "0.4500" },
          yes_bid: { close_dollars: "0.4400" },
          yes_ask: { close_dollars: "0.4600" },
        },
        {
          // Out of order + first minute: open is the yesStart.
          end_period_ts: W + 60,
          volume_fp: "193007.82",
          price: { open_dollars: "0.4900", close_dollars: "0.3000" },
          yes_bid: { close_dollars: "0.3000" },
          yes_ask: { close_dollars: "0.3100" },
        },
        {
          // Outside the requested range: must be filtered.
          end_period_ts: W,
          volume_fp: "1.00",
          price: { open_dollars: "0.9900", close_dollars: "0.9900" },
          yes_bid: { close_dollars: "0.9900" },
          yes_ask: { close_dollars: "0.9900" },
        },
      ],
    },
    {
      market_ticker: "KXETH15M-26DEC150830-30",
      candlesticks: [
        {
          end_period_ts: W + 60,
          volume_fp: "5.00",
          price: { open_dollars: "0.5200", close_dollars: "0.5300" },
          yes_bid: { close_dollars: "0.5200" },
          yes_ask: { close_dollars: "0.5400" },
        },
      ],
    },
    { market_ticker: "KXEMPTY15M-X", candlesticks: [] },
    { candlesticks: [] }, // no ticker: skipped, never invented
  ],
};
const parsed = parseBatchCandlesticks(batchJson, W, W + 900);
check("batch candles: 2 tickers with data", parsed.size === 2);
const btc = parsed.get("KXBTC15M-26DEC150830-30") ?? [];
check("batch candles: filtered to range", btc.length === 2);
check(
  "batch candles: sorted oldest first",
  btc[0]?.end_period_ts === W + 60,
);
check(
  "batch candles: yesStart = first minute open",
  yesStartFromCandles(btc) === 49,
);
const sig = signalFromCandles(btc);
check(
  "batch candles: signal midpoint at last minute",
  sig != null && near(sig.yesPrice, 45) && sig.yesStart === 49,
);
check(
  "batch candles: garbage input → empty map",
  parseBatchCandlesticks(null, W, W + 900).size === 0 &&
    parseBatchCandlesticks({ markets: "nope" }, W, W + 900).size === 0,
);

// --- Batch orderbooks parsing ----------------------------------------
const books = parseBatchOrderbooks({
  orderbooks: [
    {
      ticker: "KXBTC15M-26DEC150830-30",
      orderbook_fp: {
        yes_dollars: [["0.4400", "100.00"]],
        no_dollars: [["0.5400", "50.00"]],
      },
    },
    { ticker: "KXUNKNOWN-X", orderbook_fp: { yes_dollars: [], no_dollars: [] } },
    { orderbook_fp: {} },
  ],
});
check("batch books: 2 tickers", books.size === 2);
check(
  "batch books: levels preserved",
  books.get("KXBTC15M-26DEC150830-30")?.yes_dollars?.[0]?.[0] ===
    "0.4400",
);
check(
  "batch books: garbage → empty",
  parseBatchOrderbooks(undefined).size === 0,
);

// --- Market-list series grouping --------------------------------------
const rows = [
  { ticker: "KXBTC15M-26DEC150830-30", close_time: "2026-12-15T13:30:00Z" },
  { ticker: "KXCRYPTOLEAD15M-26DEC150830-BTC", close_time: "2026-12-15T13:30:00Z" },
  { ticker: "KXCRYPTOLEAD15M-26DEC150830-ETH", close_time: "2026-12-15T13:30:00Z" },
  { ticker: "KXUSPPIYOY-26DEC15-T7.0", close_time: "2026-12-15T13:29:00Z" },
  { ticker: 42 },
  {},
];
const grouped = groupMarketsBySeries(rows as never);
check("grouping: BTC series", grouped.get("KXBTC15M")?.length === 1);
check(
  "grouping: leader outcomes together",
  grouped.get("KXCRYPTOLEAD15M")?.length === 2,
);
check("grouping: non-15m tickers skipped", grouped.size === 2);

rememberTickers(rows as never);
const closeSec = Math.floor(Date.parse("2026-12-15T13:30:00Z") / 1000);
check(
  "ticker memory: found by series+close",
  knownTickerForClose("KXBTC15M", closeSec) ===
    "KXBTC15M-26DEC150830-30",
);
check(
  "ticker memory: miss is null",
  knownTickerForClose("KXBTC15M", closeSec + 900) === null,
);

// --- Fee multiplier ----------------------------------------------------
check(
  "fee multiplier 1 = default",
  near(kalshiFeePts(50, 1), kalshiFeePts(50)),
);
check("fee multiplier 2 doubles", near(kalshiFeePts(50, 2), 3.5));
check("fee multiplier 0 = free", kalshiFeePts(50, 0) === 0);
check(
  "fee multiplier garbage → default 1",
  near(kalshiFeePts(50, Number.NaN), 1.75),
);
const edgeDefault = evaluateEdge({
  modelProbUp: 74,
  yesBid: 64,
  yesAsk: 66,
});
const edgeDoubleFee = evaluateEdge({
  modelProbUp: 74,
  yesBid: 64,
  yesAsk: 66,
  feeMultiplier: 2,
});
check(
  "edge: double fee shrinks edgeAfterFees by one fee",
  edgeDefault != null &&
    edgeDoubleFee != null &&
    near(
      edgeDefault.edgeAfterFeesPts - edgeDoubleFee.edgeAfterFeesPts,
      kalshiFeePts(66),
    ),
);
check(
  "paper pnl: multiplier applied",
  near(
    paperPnlPts({ dir: "up", ask: 66, out: "up", feeMultiplier: 2 }),
    100 - 66 - 2 * 7 * 0.66 * 0.34,
  ),
);
check(
  "paper pnl: null multiplier = default",
  near(
    paperPnlPts({ dir: "up", ask: 66, out: "up", feeMultiplier: null }),
    paperPnlPts({ dir: "up", ask: 66, out: "up" }),
  ),
);

if (failures > 0) {
  console.error(`\n${failures} failure(s)`);
  process.exit(1);
}
console.log("\nall batch tests passed");
