"use client";

/**
 * Shared kit for the scrolling landing page. Every chapter is built from these pieces so the whole page moves,
 * looks and degrades the same way.
 *
 *  - <Pinned>      a one-screen chapter stage whose 0..1 progress autoplays when it scrolls into view, then
 *                  holds its final frame for 2 seconds and loops (no scrubbing needed)
 *  - <ChapterHead> numbered mono label + large muted lowercase title + lede (the site's section voice)
 *  - <Reveal>      fade/slide in once when scrolled into view
 *  - <ProductFrame> window chrome that makes a mini illustration read as "the real app"
 *  - <MiniCard>    the Trust Map's icon card, in HTML
 *  - useStage / useSeg / <Num>  helpers to turn scroll progress into text swaps, segments and counters
 *
 * Everything respects prefers-reduced-motion and small screens: <Pinned> collapses to a normal block with progress
 * fixed at 1 (the final state) and nothing autoplays, and <Reveal> renders immediately.
 */
import { useEffect, useRef, useState, useSyncExternalStore, type CSSProperties, type ReactNode } from "react";
import {
  animate,
  cubicBezier,
  motion,
  useInView,
  useMotionValue,
  useMotionValueEvent,
  useReducedMotion,
  useTransform,
  type AnimationPlaybackControls,
  type MotionValue,
} from "motion/react";
import type { LucideIcon } from "lucide-react";

export const EASE = [0.22, 1, 0.36, 1] as const;

/** The chapters of the page, in order. The nav rail and header links are generated from this list. */
export const CHAPTERS = [
  { id: "map", n: "01", label: "trust map" },
  { id: "free-view", n: "02", label: "free view" },
  { id: "detect", n: "03", label: "detect" },
  { id: "simulate", n: "04", label: "what-if lab" },
  { id: "breach", n: "05", label: "breach simulation" },
  { id: "act", n: "06", label: "act" },
  { id: "people-devices", n: "07", label: "people & devices" },
  { id: "connect", n: "08", label: "connect" },
  { id: "onboarding", n: "09", label: "for everyone" },
  { id: "ai", n: "10", label: "ai analysis" },
  { id: "security", n: "11", label: "security" },
] as const;

export function useReduced(): boolean {
  return useReducedMotion() ?? false;
}

// ---------------------------------------------------------------------------------- scrollytelling
const PIN_QUERY = "(min-width: 1024px) and (min-height: 600px)";
const subscribePin = (cb: () => void) => {
  const mq = window.matchMedia(PIN_QUERY);
  mq.addEventListener("change", cb);
  return () => mq.removeEventListener("change", cb);
};

/**
 * Whether the autoplaying stage layout is active: a large enough viewport and no reduced-motion preference.
 * Server render and the first hydration pass report false (static layout); desktop then switches to pinned.
 */
export function usePinnedActive(): boolean {
  const reduce = useReduced();
  const wide = useSyncExternalStore(
    subscribePin,
    () => window.matchMedia(PIN_QUERY).matches,
    () => false,
  );
  return wide && !reduce;
}

/** How long a finished chapter animation holds its last frame before it replays. */
export const LOOP_GAP_MS = 2000;
/** Cross-fade at the loop seam so the restart never snaps. */
const SEAM_FADE_S = 0.45;

/**
 * One full-screen stage per chapter. `children` receives a MotionValue that runs 0 -> 1 on its own while the stage
 * is on screen (autoplay), holds the final frame for {@link LOOP_GAP_MS}, fades out, fades back in and replays, so a
 * reader just scrolls from chapter to chapter and each one plays. It resets to 0 when scrolled away, so it replays
 * from the start on return. `length` (the old scroll length in vh) only sets the loop duration (~31 ms per vh, 6-18 s); pass `seconds`
 * to set it exactly. The stage reserves 64px at the top for the fixed header (pt-16).
 *
 * When NOT animated (small screens, short windows, reduced motion) it is a plain block, progress is fixed at 1 (the
 * final state) and `pinned` is false: render every stage's caption stacked instead of swapping them.
 */
export function Pinned({
  id,
  length = 300,
  seconds,
  className = "",
  children,
}: {
  id?: string;
  length?: number;
  seconds?: number;
  className?: string;
  children: (progress: MotionValue<number>, info: { pinned: boolean }) => ReactNode;
}) {
  const pinned = usePinnedActive();
  const ref = useRef<HTMLElement>(null);
  const inView = useInView(ref, { amount: 0.55 });
  const auto = useMotionValue(0);
  const fade = useMotionValue(1);
  const still = useMotionValue(1);
  const duration = seconds ?? Math.max(6, Math.min(18, length * 0.031));

  useEffect(() => {
    if (!pinned) return;
    if (!inView) {
      auto.set(0); // ready for a clean replay next time it scrolls into view
      fade.set(1);
      return;
    }
    let cancelled = false;
    const controls: AnimationPlaybackControls[] = [];
    let timer: ReturnType<typeof setTimeout> | null = null;
    const play = () => {
      if (cancelled) return;
      auto.set(0);
      controls.push(animate(fade, 1, { duration: SEAM_FADE_S, ease: "easeOut" }));
      controls.push(
        animate(auto, 1, {
          duration,
          ease: "linear",
          onComplete: () => {
            // hold the finished frame, then dissolve and restart
            timer = setTimeout(() => {
              if (cancelled) return;
              controls.push(animate(fade, 0, { duration: SEAM_FADE_S, ease: "easeIn", onComplete: play }));
            }, LOOP_GAP_MS);
          },
        }),
      );
    };
    play();
    return () => {
      cancelled = true;
      controls.forEach((c) => c.stop());
      if (timer) clearTimeout(timer);
    };
  }, [pinned, inView, duration, auto, fade]);

  const progress = pinned ? auto : still;
  return (
    <section id={id} ref={ref} className={`relative [scroll-margin-top:-72px] ${className}`}>
      <motion.div style={pinned ? { opacity: fade } : undefined} className={pinned ? "h-screen min-h-[600px] overflow-hidden pt-16" : "py-20 sm:py-28"}>
        {children(progress, { pinned })}
      </motion.div>
    </section>
  );
}

const stageOf = (v: number, stops: number[]) => stops.reduce((acc, s, i) => (v >= s ? i : acc), 0);

/**
 * Index of the last `stops` entry that progress has passed (for swapping captions as you scroll).
 * Re-syncs when the MotionValue itself changes (e.g. <Pinned> switching from the fixed value to live scroll
 * after hydration), so a page that loads mid-chapter never shows a stale stage.
 */
export function useStage(progress: MotionValue<number>, stops: number[]): number {
  const [state, setState] = useState(() => ({ mv: progress, stage: stageOf(progress.get(), stops) }));
  let current = state;
  if (state.mv !== progress) {
    current = { mv: progress, stage: stageOf(progress.get(), stops) };
    setState(current); // derived state: adjust during render when the source changes
  }
  useMotionValueEvent(progress, "change", (v) => {
    const s = stageOf(v, stops);
    setState((cur) => (cur.mv === progress && cur.stage === s ? cur : { mv: progress, stage: s }));
  });
  return current.stage;
}

const SEG_EASE = cubicBezier(0.4, 0, 0.2, 1);

/**
 * 0..1 progress of the segment [from, to] of the parent progress (clamped), eased in and out so each beat of a
 * chapter starts and settles smoothly instead of moving at a constant, mechanical speed.
 */
export function useSeg(progress: MotionValue<number>, from: number, to: number): MotionValue<number> {
  return useTransform(progress, [from, to], [0, 1], { clamp: true, ease: SEG_EASE });
}

/** A MotionValue rendered as a rounded integer; updates without re-rendering React. */
export function Num({ value, className }: { value: MotionValue<number>; className?: string }) {
  const text = useTransform(value, (v) => String(Math.round(v)));
  return <motion.span className={className}>{text}</motion.span>;
}

// ------------------------------------------------------------------------------------- reveal
export function Reveal({
  children,
  delay = 0,
  y = 22,
  className,
  as = "div",
}: {
  children: ReactNode;
  delay?: number;
  y?: number;
  className?: string;
  as?: "div" | "li" | "p" | "span";
}) {
  const reduce = useReduced();
  const M = motion[as];
  if (reduce) return <M className={className}>{children}</M>;
  return (
    <M
      className={className}
      initial={{ opacity: 0, y }}
      whileInView={{ opacity: 1, y: 0 }}
      viewport={{ once: true, margin: "0px 0px -12% 0px" }}
      transition={{ duration: 0.7, delay, ease: EASE }}
    >
      {children}
    </M>
  );
}

// --------------------------------------------------------------------------------- chapter head
export function ChapterHead({
  n,
  label,
  title,
  lede,
  hideLedeOnShort = false,
  className = "",
}: {
  n: string;
  label: string;
  title: ReactNode;
  lede?: ReactNode;
  /** on short desktop windows (pinned stages) drop the lede so the stage always fits */
  hideLedeOnShort?: boolean;
  className?: string;
}) {
  return (
    <header className={className}>
      <Reveal>
        <p className="label-mono">
          <span className="text-ink-2">{n}</span> {label}
        </p>
      </Reveal>
      <Reveal delay={0.06}>
        <h2 className="title mt-4 text-[clamp(2rem,1.3rem+2.6vw,3.6rem)] text-ink-2 [@media(max-height:780px)_and_(min-width:1024px)]:mt-2 [@media(max-height:780px)_and_(min-width:1024px)]:text-[clamp(1.7rem,1.2rem+1.4vw,2.3rem)]">{title}</h2>
      </Reveal>
      {lede && (
        <Reveal delay={0.12}>
          <p className={`mt-5 max-w-[56ch] text-[clamp(15px,0.9rem+0.25vw,17px)] leading-relaxed text-ink-dim ${hideLedeOnShort ? "[@media(max-height:780px)_and_(min-width:1024px)]:hidden" : ""}`}>{lede}</p>
        </Reveal>
      )}
    </header>
  );
}

/** Wrapper with the standard page gutters. */
export function Container({ children, className = "" }: { children: ReactNode; className?: string }) {
  return <div className={`mx-auto w-full max-w-[1280px] px-5 sm:px-8 lg:px-12 ${className}`}>{children}</div>;
}

// ----------------------------------------------------------------------------- product frame
/** Window chrome around an illustration: mono title bar, hairline border, raised surface. */
export function ProductFrame({
  label,
  right,
  children,
  className = "",
  bodyClassName = "",
}: {
  label: string;
  right?: ReactNode;
  children: ReactNode;
  className?: string;
  bodyClassName?: string;
}) {
  return (
    <div className={`overflow-hidden rounded-2xl border border-line-strong bg-raised shadow-[var(--shadow-pop)] ${className}`}>
      <div className="flex h-10 items-center gap-3 border-b border-line px-4">
        <span className="flex gap-1.5" aria-hidden="true">
          <span className="h-2 w-2 rounded-full bg-line-strong" />
          <span className="h-2 w-2 rounded-full bg-line-strong" />
          <span className="h-2 w-2 rounded-full bg-line-strong" />
        </span>
        <span className="font-data truncate text-[11px] uppercase tracking-[0.06em] text-ink-dim">{label}</span>
        {right && <span className="font-data ml-auto text-[11px] text-ink-dim">{right}</span>}
      </div>
      <div className={bodyClassName}>{children}</div>
    </div>
  );
}

// ---------------------------------------------------------------------------------- mini card
export type Tone = "default" | "risk" | "drift" | "agent" | "safe" | "open";

const TONE: Record<Tone, { ring: string; icon: string; dot: string }> = {
  default: { ring: "border-line-strong", icon: "text-ink-2", dot: "bg-ink-dim" },
  risk: { ring: "border-risk/60", icon: "text-risk", dot: "bg-risk" },
  drift: { ring: "border-drift/60", icon: "text-drift", dot: "bg-drift" },
  agent: { ring: "border-agent/60", icon: "text-agent", dot: "bg-agent" },
  safe: { ring: "border-safe/60", icon: "text-safe", dot: "bg-safe" },
  open: { ring: "border-open/60", icon: "text-open", dot: "bg-open" },
};

/** The Trust Map's card in HTML: icon tile, name, mono subtitle, optional status dot and tag. */
export function MiniCard({
  icon: Icon,
  label,
  sub,
  tone = "default",
  dashed = false,
  dim = false,
  tag,
  pulse = false,
  className = "",
  style,
  ref,
}: {
  icon: LucideIcon;
  label: string;
  sub?: string;
  tone?: Tone;
  dashed?: boolean;
  dim?: boolean;
  tag?: string;
  pulse?: boolean;
  className?: string;
  style?: CSSProperties;
  ref?: React.Ref<HTMLDivElement>;
}) {
  const t = TONE[tone];
  return (
    <div
      ref={ref}
      style={style}
      className={`relative flex w-[188px] items-center gap-3 rounded-xl border bg-surface px-3 py-2.5 transition-opacity duration-300 ${t.ring} ${dashed ? "border-dashed" : ""} ${dim ? "opacity-30" : ""} ${className}`}
    >
      <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-line bg-raised">
        <Icon aria-hidden="true" className={`h-[18px] w-[18px] ${t.icon}`} />
      </span>
      <span className="min-w-0">
        <span className="block truncate text-[13px] font-medium leading-tight text-ink">{label}</span>
        {sub && <span className="font-data mt-0.5 block truncate text-[10px] uppercase tracking-wide text-ink-dim">{sub}</span>}
      </span>
      {tone !== "default" && (
        <span aria-hidden="true" className={`absolute right-2 top-2 h-1.5 w-1.5 rounded-full ${t.dot} ${pulse ? "animate-pulse" : ""}`} />
      )}
      {tag && (
        <span className="font-data absolute -top-2.5 left-3 rounded border border-line-strong bg-midnight px-1.5 text-[9px] uppercase tracking-wider text-ink-2">
          {tag}
        </span>
      )}
    </div>
  );
}

/** A small mono pill (labels, verdict stamps, scope chips). */
export function Pill({
  children,
  tone = "default",
  className = "",
}: {
  children: ReactNode;
  tone?: Tone;
  className?: string;
}) {
  const cls = {
    default: "border-line-strong text-ink-2",
    risk: "border-risk/50 bg-risk/10 text-risk",
    drift: "border-drift/50 bg-drift/10 text-drift",
    agent: "border-agent/50 bg-agent/10 text-agent",
    safe: "border-safe/50 bg-safe/10 text-safe",
    open: "border-open/50 bg-open/10 text-open",
  }[tone];
  return (
    <span className={`font-data inline-flex items-center gap-1.5 whitespace-nowrap rounded border px-2 py-0.5 text-[11px] ${cls} ${className}`}>
      {children}
    </span>
  );
}

/* a.k.k. — Adhyayan Kiran Kumar */
