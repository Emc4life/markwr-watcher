// Display formatting for prices and times.

const DECIMALS: Record<string, number> = {
  "BTC-USD": 2,
  "ETH-USD": 2,
  "XRP-USD": 4,
  "DOGE-USD": 5,
  "SOL-USD": 4,
  "ZEC-USD": 4,
  "BNB-USD": 2,
  "NEAR-USD": 4,
  "HYPE32196-USD": 4,
  "GC=F": 2,
  "SI=F": 3,
  "CL=F": 2,
  "HG=F": 5,
  "PL=F": 3,
  "BZ=F": 2,
  "NG=F": 5,
  "PA=F": 3,
};

export function fmtPrice(symbol: string, v: number | null): string {
  if (v == null || !Number.isFinite(v)) return "—";
  const d = DECIMALS[symbol] ?? 2;
  return v.toLocaleString("en-US", {
    minimumFractionDigits: d,
    maximumFractionDigits: d,
  });
}

/** Signed dollar move, e.g. "+$0.190" / "-$16.94", at the symbol's precision. */
export function fmtSigned(symbol: string, v: number | null): string {
  if (v == null || !Number.isFinite(v)) return "—";
  return `${v < 0 ? "-" : "+"}$${fmtPrice(symbol, Math.abs(v))}`;
}

export function fmtPct(v: number | null): string {
  if (v == null || !Number.isFinite(v)) return "—";
  return `${v >= 0 ? "+" : ""}${v.toFixed(2)}%`;
}

/** Kalshi Yes price in cents, e.g. 86 → "86¢", 99.9 → "99.9¢". */
export function fmtCents(v: number | null): string {
  if (v == null || !Number.isFinite(v)) return "—";
  const r = Math.round(v * 10) / 10;
  return `${Number.isInteger(r) ? r.toFixed(0) : r.toFixed(1)}¢`;
}

export function fmtTime(epochSec: number | null): string {
  if (epochSec == null) return "—";
  return new Date(epochSec * 1000).toLocaleTimeString("en-US", {
    hour: "numeric",
    minute: "2-digit",
  });
}

export function fmtTimeSec(epochSec: number | null): string {
  if (epochSec == null) return "—";
  return new Date(epochSec * 1000).toLocaleTimeString("en-US", {
    hour: "numeric",
    minute: "2-digit",
    second: "2-digit",
  });
}

export function fmtClock(epochSec: number): string {
  return new Date(epochSec * 1000).toLocaleTimeString("en-US", {
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
}

/** "07:32" style countdown from a number of seconds. */
export function fmtCountdown(totalSec: number): string {
  const s = Math.max(0, Math.floor(totalSec));
  const m = Math.floor(s / 60);
  const r = s % 60;
  return `${String(m).padStart(2, "0")}:${String(r).padStart(2, "0")}`;
}

/** Human "x min ago" for a flip timestamp. */
export function fmtAgo(epochSec: number, nowSec: number): string {
  const diff = Math.max(0, nowSec - epochSec);
  if (diff < 90) return "just now";
  if (diff < 3600) return `${Math.round(diff / 60)} min ago`;
  const h = Math.floor(diff / 3600);
  const m = Math.round((diff % 3600) / 60);
  return m > 0 ? `${h}h ${m}m ago` : `${h}h ago`;
}
