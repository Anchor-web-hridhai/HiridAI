"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { animate, motion, useInView, useScroll, useTransform } from "motion/react";
import { ArrowDown, ArrowRight } from "lucide-react";
import HeroFigure from "@/components/HeroFigure";
import { Kbd } from "@/components/ui";
import { api } from "@/lib/api";
import { Container, EASE, useReduced } from "./kit";

type Engine =
  | { state: "checking" }
  | { state: "online"; entities: number; permissions: number; findings: number }
  | { state: "offline" };

const STRIP = [
  "trust map",
  "free view",
  "permission afterlife",
  "purpose drift",
  "ai agent guardian",
  "device posture",
  "identity hygiene",
  "what-if lab",
  "breach simulation",
  "people & devices",
  "connectors",
  "device agent",
  "evidence-grounded ai",
] as const;

const NUMBERS = [
  { to: 5, label: "deterministic detectors", note: "afterlife, drift, agents, devices, identity" },
  { to: 3, label: "live connectors", note: "microsoft 365, google workspace, github" },
  { to: 5, label: "attacker scenarios", note: "plus any entity as the entry point" },
  { to: 0, label: "findings invented by ai", note: "it only explains the engine's evidence" },
] as const;

export default function Hero() {
  const reduce = useReduced();
  const router = useRouter();
  const ref = useRef<HTMLElement>(null);
  const [engine, setEngine] = useState<Engine>({ state: "checking" });

  // scroll-linked exit: the copy drifts up and fades, the figure recedes
  const { scrollYProgress } = useScroll({ target: ref, offset: ["start start", "end start"] });
  const copyY = useTransform(scrollYProgress, [0, 1], [0, -70]);
  const copyOpacity = useTransform(scrollYProgress, [0, 0.7], [1, 0]);
  const figY = useTransform(scrollYProgress, [0, 1], [0, -40]);
  const figScale = useTransform(scrollYProgress, [0, 1], [1, 0.9]);
  const figOpacity = useTransform(scrollYProgress, [0, 0.85], [1, 0.15]);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const g = await api.demoGraph();
        if (!cancelled) setEngine({ state: "online", entities: g.stats.total_nodes, permissions: g.stats.total_edges, findings: g.stats.active_findings });
      } catch {
        if (!cancelled) setEngine({ state: "offline" });
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  // Enter launches the console
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (e.key !== "Enter" || e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return;
      if (t && (t.tagName === "A" || t.tagName === "BUTTON" || t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.tagName === "SELECT")) return;
      router.push("/dashboard");
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [router]);

  const rise = (delay: number) =>
    reduce
      ? {}
      : {
          initial: { opacity: 0, y: 18 },
          animate: { opacity: 1, y: 0 },
          transition: { duration: 0.7, delay, ease: EASE },
        };

  return (
    <>
      <section id="hero" ref={ref} className="relative flex min-h-screen items-center overflow-hidden pt-16">
        <div aria-hidden="true" className="bg-blueprint pointer-events-none absolute inset-0 opacity-60 [mask-image:radial-gradient(ellipse_at_60%_40%,black,transparent_70%)]" />
        <Container className="relative grid grid-cols-[minmax(0,1fr)] items-center gap-10 py-14 lg:grid-cols-[1.05fr_0.95fr] lg:gap-6">
          <motion.div style={reduce ? undefined : { y: copyY, opacity: copyOpacity }}>
            <motion.p {...rise(0)} className="label-mono">
              connected cybersecurity intelligence / ai that protects
            </motion.p>

            <motion.h1 {...rise(0.08)} className="display mt-8 text-[clamp(3rem,1rem+7.4vw,7.4rem)]">
              know what
              <br />
              <span className="relative inline-block text-signal">
                connects.
                <svg aria-hidden="true" viewBox="0 0 300 16" preserveAspectRatio="none" className="absolute -bottom-1 left-0 h-[0.13em] min-h-2 w-full" fill="none">
                  <path
                    d="M2 9C38 2 66 15 104 8S178 2 214 9 276 13 298 6"
                    stroke="currentColor"
                    strokeWidth="3.5"
                    strokeLinecap="round"
                    pathLength={1}
                    strokeDasharray={1}
                    strokeDashoffset={1}
                    style={{ animation: "draw 1.1s var(--ease-out) 0.7s forwards" }}
                  />
                </svg>
              </span>
            </motion.h1>

            <motion.p {...rise(0.18)} className="title mt-9 max-w-[24ch] text-[clamp(1.375rem,1.2rem+.8vw,1.875rem)] text-ink">
              understand what is exposed, then fix it.
            </motion.p>

            <motion.p {...rise(0.24)} className="mt-5 max-w-[54ch] text-[15px] leading-relaxed text-ink-dim">
              anchor maps every person, app, device and ai agent into one live graph, finds the permission risks hiding between them, shows how an attacker
              would get in, and lets you fix it with the impact in front of you. for a company or just for you.
            </motion.p>

            <motion.div {...rise(0.3)} className="mt-9 flex flex-wrap items-stretch gap-3">
              <Link
                href="/dashboard"
                className="group inline-flex h-11 items-center justify-center gap-2.5 whitespace-nowrap rounded-md border border-ink bg-ink px-6 text-sm font-medium lowercase text-midnight transition hover:border-signal hover:bg-signal active:translate-y-px"
              >
                open the live demo
                <ArrowRight aria-hidden="true" className="h-4 w-4 transition-transform group-hover:translate-x-[3px]" />
              </Link>
              <Link
                href="/onboarding"
                className="inline-flex h-11 items-center justify-center gap-2 whitespace-nowrap rounded-md border border-line-strong px-5 text-sm lowercase text-ink transition hover:border-ink-dim hover:bg-raised active:translate-y-px"
              >
                set up your workspace
              </Link>
              <EngineField engine={engine} />
            </motion.div>

            <motion.p {...rise(0.4)} className="font-data mt-5 flex items-center gap-2 text-[11px] text-ink-dim">
              press <Kbd>↵</Kbd> to open the console
            </motion.p>
          </motion.div>

          <motion.div {...rise(0.15)} style={reduce ? undefined : { y: figY, scale: figScale, opacity: figOpacity }} className="relative">
            <HeroFigure />
          </motion.div>
        </Container>

        {/* scroll cue */}
        <a
          href="#map"
          aria-label="Scroll to the first chapter"
          className="font-data absolute bottom-6 left-1/2 hidden -translate-x-1/2 flex-col items-center gap-2 text-[10px] uppercase tracking-[0.12em] text-ink-dim transition hover:text-ink sm:flex"
        >
          scroll
          <span className="relative block h-9 w-px overflow-hidden bg-line-strong">
            <span className="absolute inset-x-0 top-0 h-3 animate-[scroll-cue_1.8s_ease-in-out_infinite] bg-signal" />
          </span>
          <ArrowDown aria-hidden="true" className="h-3 w-3" />
        </a>
      </section>

      <CapabilityStrip />
      <NumbersBand />
    </>
  );
}

/** The mono status box next to the buttons: every number comes from the live engine. */
function EngineField({ engine }: { engine: Engine }) {
  const text =
    engine.state === "checking"
      ? "checking the analysis engine…"
      : engine.state === "offline"
        ? "engine offline: start the backend"
        : `${engine.entities} entities · ${engine.permissions} permissions · ${engine.findings} open finding${engine.findings === 1 ? "" : "s"}`;
  const dot = engine.state === "online" ? "bg-signal" : engine.state === "offline" ? "bg-drift" : "animate-pulse bg-ink-dim";
  const tag = engine.state === "online" ? "live" : engine.state === "offline" ? "off" : "…";
  return (
    <div role="status" className="font-data flex h-11 min-w-0 items-stretch rounded-md border border-line-strong text-[12px]">
      <span className="flex min-w-0 items-center gap-2.5 px-4 text-ink">
        <span aria-hidden="true" className={`h-1.5 w-1.5 shrink-0 rounded-full ${dot}`} />
        <span className="truncate">{text}</span>
      </span>
      <span className="flex items-center border-l border-line-strong px-3 uppercase tracking-[0.06em] text-ink-dim">{tag}</span>
    </div>
  );
}

function CapabilityStrip() {
  const items = [...STRIP, ...STRIP];
  return (
    <div className="marquee relative overflow-hidden border-y border-line py-4" aria-label="What anchor does">
      <div aria-hidden="true" className="pointer-events-none absolute inset-y-0 left-0 z-10 w-24 bg-gradient-to-r from-midnight to-transparent" />
      <div aria-hidden="true" className="pointer-events-none absolute inset-y-0 right-0 z-10 w-24 bg-gradient-to-l from-midnight to-transparent" />
      <ul className="marquee-track">
        {items.map((t, i) => (
          <li key={`${t}-${i}`} className="font-data flex items-center gap-8 pr-8 text-[12px] uppercase tracking-[0.1em] text-ink-dim" aria-hidden={i >= STRIP.length}>
            {t}
            <span aria-hidden="true" className="h-1 w-1 rounded-full bg-signal/70" />
          </li>
        ))}
      </ul>
    </div>
  );
}

function CountUp({ to }: { to: number }) {
  const reduce = useReduced();
  const ref = useRef<HTMLSpanElement>(null);
  const inView = useInView(ref, { once: true, margin: "0px 0px -10% 0px" });
  const [n, setN] = useState(reduce ? to : 0);
  useEffect(() => {
    if (!inView || reduce) return;
    const c = animate(0, to, { duration: 1.3, ease: EASE, onUpdate: (v) => setN(Math.round(v)) });
    return () => c.stop();
  }, [inView, to, reduce]);
  return <span ref={ref}>{reduce ? to : n}</span>;
}

function NumbersBand() {
  return (
    <section aria-label="At a glance" className="border-b border-line">
      <Container className="py-14">
        <ul className="grid gap-x-8 gap-y-10 sm:grid-cols-2 lg:grid-cols-4">
          {NUMBERS.map((x, i) => (
            <motion.li
              key={x.label}
              initial={{ opacity: 0, y: 18 }}
              whileInView={{ opacity: 1, y: 0 }}
              viewport={{ once: true, margin: "0px 0px -10% 0px" }}
              transition={{ duration: 0.6, delay: i * 0.08, ease: EASE }}
              className="border-t border-line-strong pt-5"
            >
              <p className="display text-[clamp(2.6rem,2rem+2vw,3.6rem)] text-signal">
                <CountUp to={x.to} />
              </p>
              <p className="label-mono mt-3 !text-ink-2">{x.label}</p>
              <p className="mt-2 max-w-[30ch] text-[13px] leading-snug text-ink-dim">{x.note}</p>
            </motion.li>
          ))}
        </ul>
      </Container>
    </section>
  );
}

// © Adhyayan Kiran Kumar
