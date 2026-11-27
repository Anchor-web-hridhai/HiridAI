"use client";

import Link from "next/link";
import { motion } from "motion/react";
import { ArrowRight } from "lucide-react";
import Signature from "./Signature";
import { Container, EASE, Reveal, useReduced } from "./kit";

const RINGS = [
  { r: 150, dur: 70, nodes: 5, reverse: false },
  { r: 240, dur: 110, nodes: 7, reverse: true },
  { r: 340, dur: 160, nodes: 9, reverse: false },
] as const;

/**
 * Each ring is its own SVG rotated with a CSS transform animation, so the browser animates it on the GPU
 * compositor instead of repainting a masked SVG every frame. (The mask lives on a static wrapper.)
 */
function Orbit() {
  return (
    <div
      aria-hidden="true"
      className="pointer-events-none absolute left-1/2 top-1/2 h-[900px] w-[900px] -translate-x-1/2 -translate-y-1/2 opacity-70 [mask-image:radial-gradient(circle,black_30%,transparent_72%)]"
    >
      {RINGS.map((ring, ri) => (
        <svg
          key={ri}
          viewBox="-400 -400 800 800"
          className="absolute inset-0 h-full w-full will-change-transform"
          style={{ animation: `orbit-spin ${ring.dur}s linear infinite ${ring.reverse ? "reverse" : "normal"}` }}
        >
          <circle r={ring.r} fill="none" stroke="#e8ebe430" strokeDasharray="2 7" />
          {Array.from({ length: ring.nodes }).map((_, i) => {
            const a = (i / ring.nodes) * Math.PI * 2 + ri;
            // rounded so the server and the browser print identical attribute strings (no hydration mismatch)
            const x = Math.round(Math.cos(a) * ring.r);
            const y = Math.round(Math.sin(a) * ring.r);
            const hot = (i + ri) % 4 === 0;
            return (
              <g key={i}>
                <circle cx={x} cy={y} r={hot ? 5 : 3.5} fill={hot ? "#84d9a0" : "#181b17"} stroke={hot ? "#84d9a0" : "#e8ebe445"} />
                {hot && <circle cx={x} cy={y} r={11} fill="none" stroke="#84d9a0" strokeOpacity={0.4} />}
              </g>
            );
          })}
        </svg>
      ))}
      <svg viewBox="-400 -400 800 800" className="absolute inset-0 h-full w-full">
        <circle r={5} fill="#84d9a0" />
      </svg>
    </div>
  );
}

export default function FinalCta() {
  const reduce = useReduced();
  return (
    <>
      <section id="start" className="relative flex min-h-[88vh] items-center overflow-hidden border-t border-line py-28">
        <Orbit />

        <Container className="relative text-center">
          <Reveal>
            <p className="label-mono">ready when you are</p>
          </Reveal>
          <Reveal delay={0.06}>
            <h2 className="display mx-auto mt-6 max-w-[14ch] text-[clamp(3rem,1.4rem+6vw,6.6rem)]">
              know what <span className="text-signal">connects.</span>
            </h2>
          </Reveal>
          <Reveal delay={0.12}>
            <p className="mx-auto mt-7 max-w-[52ch] text-[16px] leading-relaxed text-ink-dim">
              Explore the simulated Meridian Labs organisation in one click, or set up a workspace for your own company or your own digital life.
            </p>
          </Reveal>
          <motion.div
            initial={reduce ? false : { opacity: 0, y: 16 }}
            whileInView={{ opacity: 1, y: 0 }}
            viewport={{ once: true }}
            transition={{ duration: 0.6, delay: 0.2, ease: EASE }}
            className="mt-10 flex flex-wrap items-center justify-center gap-3"
          >
            <Link
              href="/dashboard"
              className="group inline-flex h-12 items-center gap-2.5 rounded-md border border-ink bg-ink px-7 text-[15px] font-medium lowercase text-midnight transition hover:border-signal hover:bg-signal active:translate-y-px"
            >
              open the live demo
              <ArrowRight aria-hidden="true" className="h-4 w-4 transition-transform group-hover:translate-x-[3px]" />
            </Link>
            <Link
              href="/onboarding"
              className="inline-flex h-12 items-center rounded-md border border-line-strong px-7 text-[15px] lowercase text-ink transition hover:border-ink-dim hover:bg-raised active:translate-y-px"
            >
              set up your workspace
            </Link>
          </motion.div>
        </Container>
      </section>

      <footer className="border-t border-line">
        <Container className="flex flex-wrap items-center justify-between gap-x-8 gap-y-4 py-7">
          <Signature />
          <nav aria-label="Footer" className="flex flex-wrap items-center gap-x-6 gap-y-2 text-sm">
            <Link href="/dashboard" className="text-link !text-ink-2 hover:!text-signal">map</Link>
            <Link href="/people" className="text-link !text-ink-2 hover:!text-signal">people</Link>
            <Link href="/devices" className="text-link !text-ink-2 hover:!text-signal">devices</Link>
            <Link href="/sources" className="text-link !text-ink-2 hover:!text-signal">sources</Link>
            <Link href="/onboarding" className="text-link !text-ink-2 hover:!text-signal">set up</Link>
          </nav>
          <p className="label-mono">runs on your machine · read-only analysis · meridian labs is a simulated organisation</p>
        </Container>
      </footer>
    </>
  );
}
