import { useEffect, useState } from "react";
import {
  Activity,
  ChevronLeft,
  ChevronRight,
  Clock,
  Heart,
  MousePointerClick,
  TrendingUp,
  Trophy,
  X,
} from "lucide-react";
import { DONATE_URL } from "./donate";

/**
 * The Donate button. Renders nothing while DONATE_URL is empty, so
 * visitors never see a link that goes nowhere. Used in the header
 * and on the last step of the welcome tutorial.
 */
export function DonateButton({ big = false }: { big?: boolean }) {
  if (!DONATE_URL) return null;
  return (
    <a
      href={DONATE_URL}
      target="_blank"
      rel="noreferrer"
      aria-label="Donate with Cash App (opens in a new tab)"
      className={`inline-flex items-center gap-1.5 rounded-lg border border-[var(--border)] bg-[var(--surface)] font-semibold text-[var(--text)] ${
        big ? "px-4 py-2.5 text-sm" : "px-3 py-1.5 font-mono text-xs"
      }`}
    >
      <Heart size={big ? 16 : 14} aria-hidden style={{ color: "var(--down)" }} />
      Donate
    </a>
  );
}

type Step = {
  icon: typeof Activity;
  title: string;
  body: string;
};

const STEPS: Step[] = [
  {
    icon: Activity,
    title: "Welcome to Market Watcher",
    body: "A free tool that watches 17 crypto and commodity markets — like Bitcoin, gold, and oil — in 15-minute windows, and gives you one simple read on each: is it heading up or down?",
  },
  {
    icon: TrendingUp,
    title: "Two numbers on every card",
    body: "Every card is built around two numbers. First, what the market thinks: Kalshi's Yes price is a probability — 62¢ means Kalshi's traders say about 62% chance this window ends UP. Second, what we think: our chart read starts from that market number and adjusts it a little (at most 10 points) for the price trend. When the two numbers disagree, the card shows both, plainly.",
  },
  {
    icon: Clock,
    title: "The lean, then the call",
    body: "For the first 7 minutes of each window, every card shows a probability lean — like \"68% chance this ends UP\" — which is our number, next to the market's. Seven minutes in comes the lock check: if flip risk is under 40, you get one plain call, CALL: UP or CALL: DOWN, locked for the rest of the window. If flip risk is 40 or higher — or the contract is too thin to trust — there is no call that window at all, just the lean. Either way, the flip warning shows whenever flip risk is high, and the scoreboard at the bottom keeps honest score of our number against the market's.",
  },
  {
    icon: MousePointerClick,
    title: "Tap any market for the full story",
    body: "You get one plain sentence that sums it up, the call's track record, and a live chart (1-minute, 5-minute, or 15-minute candles) you can pinch, scroll, or drag to zoom — with indicators you can switch on and off, the strike line, Kalshi's order book, the last 10 finished windows, and the reasons behind the call. If a market says PAUSED, the exchange is closed for now. It wakes up on its own.",
  },
  {
    icon: Trophy,
    title: "The Leaders race",
    body: "The Leaders tab follows Kalshi's Crypto Leader race: Bitcoin, Ethereum, Solana, XRP and HYPE compete for the biggest % gain in each 15 minutes. You get the live race lines, who is in front and by how much, our model's chance that each coin finishes first next to Kalshi's own price, and who won the last 10 windows.",
  },
  {
    icon: Heart,
    title: "One last thing",
    body: "Market Watcher is a free educational tool. It shows you how to read the markets — it is not financial advice, and it never tells you what to buy or sell.",
  },
];

/**
 * First-visit welcome tutorial: a short stepper over the dashboard.
 * The parent decides when to show it (first visit, or the
 * "How it works" button) and marks the visit as welcomed on close.
 */
export function Welcome({ onClose }: { onClose: () => void }) {
  const [step, setStep] = useState(0);
  const last = step === STEPS.length - 1;
  const current = STEPS[step] ?? STEPS[0]!;

  // Escape closes; body scroll stays locked behind the overlay.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    document.addEventListener("keydown", onKey);
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.removeEventListener("keydown", onKey);
      document.body.style.overflow = prevOverflow;
    };
  }, [onClose]);

  const Icon = current.icon;

  return (
    <div
      className="fixed inset-0 z-50 flex items-end justify-center bg-black/75 p-3 backdrop-blur-sm sm:items-center"
      role="dialog"
      aria-modal="true"
      aria-labelledby="welcome-title"
      onClick={onClose}
    >
      <div
        className="w-full max-w-md rounded-3xl border border-[var(--border)] bg-[var(--surface)] p-5 shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-3">
          <span
            className="flex h-11 w-11 shrink-0 items-center justify-center rounded-[10px]"
            style={{
              color: "var(--accent)",
              background:
                "color-mix(in srgb, var(--accent) 20%, var(--surface-2))",
              border:
                "1px solid color-mix(in srgb, var(--accent) 42%, transparent)",
            }}
            aria-hidden
          >
            <Icon size={22} />
          </span>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close welcome tutorial"
            className="inline-flex shrink-0 items-center gap-1 rounded-lg px-2 py-1 text-sm font-semibold text-[var(--dim)]"
          >
            Skip <X size={16} aria-hidden />
          </button>
        </div>

        <h2
          id="welcome-title"
          className="mt-4 text-xl font-bold text-[var(--text)]"
        >
          {current.title}
        </h2>
        <p className="mt-2 text-base leading-relaxed text-[var(--text)]">
          {current.body}
        </p>

        {step === 1 && (
          <div
            className="mt-4 rounded-xl border border-[var(--border)] bg-[var(--surface-2)] px-4 py-3 font-mono text-sm"
            aria-label="Example of a market card"
          >
            <div className="flex justify-between">
              <span className="text-[var(--dim)]">Target</span>
              <span className="font-bold text-[var(--text)]">$97,400</span>
            </div>
            <div className="mt-1.5 flex justify-between">
              <span className="text-[var(--dim)]">Move vs target</span>
              <span className="font-bold" style={{ color: "var(--up)" }}>
                +$120
              </span>
            </div>
            <div className="mt-1.5 flex justify-between">
              <span className="text-[var(--dim)]">Market thinks</span>
              <span className="font-bold text-[var(--text)]">
                62% ▲ Up
              </span>
            </div>
            <div className="mt-1.5 flex justify-between">
              <span className="text-[var(--dim)]">We think</span>
              <span className="font-bold" style={{ color: "var(--up)" }}>
                68% ▲ Up
              </span>
            </div>
            <p className="mt-2 text-xs text-[var(--dim)]">
              Example card — not live prices.
            </p>
          </div>
        )}

        {last && DONATE_URL && (
          <div className="mt-4 rounded-xl border border-[var(--border)] bg-[var(--surface-2)] px-4 py-3">
            <p className="text-sm text-[var(--text)]">
              If this tool helps you learn, a small donation keeps it
              free for everyone.
            </p>
            <div className="mt-2.5">
              <DonateButton big />
            </div>
          </div>
        )}

        <div
          className="mt-5 flex items-center justify-center gap-2"
          aria-label={`Step ${step + 1} of ${STEPS.length}`}
        >
          {STEPS.map((s, i) => (
            <button
              key={s.title}
              type="button"
              onClick={() => setStep(i)}
              aria-label={`Go to step ${i + 1}: ${s.title}`}
              aria-current={i === step ? "step" : undefined}
              className="h-2 rounded-full transition-all"
              style={{
                width: i === step ? 24 : 8,
                background:
                  i === step ? "var(--accent)" : "var(--border)",
              }}
            />
          ))}
        </div>

        <div className="mt-4 flex items-center gap-2">
          <button
            type="button"
            onClick={() => setStep((s) => Math.max(0, s - 1))}
            disabled={step === 0}
            className="inline-flex items-center gap-1 rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-2.5 text-sm font-semibold text-[var(--text)] disabled:opacity-40"
          >
            <ChevronLeft size={16} aria-hidden /> Back
          </button>
          <button
            type="button"
            onClick={() => {
              if (last) {
                onClose();
              } else {
                setStep((s) => Math.min(STEPS.length - 1, s + 1));
              }
            }}
            className="inline-flex flex-1 items-center justify-center gap-1 rounded-lg bg-[var(--accent)] px-4 py-2.5 text-sm font-bold text-[var(--on-accent)]"
          >
            {last ? (
              "Start watching the markets"
            ) : (
              <>
                Next <ChevronRight size={16} aria-hidden />
              </>
            )}
          </button>
        </div>
      </div>
    </div>
  );
}
