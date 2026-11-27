"use client";

import { useEffect, type RefObject } from "react";
import { animate, stagger } from "animejs";

interface RevealOptions {
  /** px each child travels while fading in */
  distance?: number;
  /** ms between consecutive children */
  step?: number;
  /** children are rendered with `opacity-0`; make them visible when motion is reduced */
  initiallyHidden?: boolean;
}

/**
 * anime.js staggered fade/slide-in of an element's direct children.
 * Re-runs whenever `key` changes. A no-op (children just visible) under prefers-reduced-motion.
 */
export function useReveal(
  ref: RefObject<HTMLElement | null>,
  key: unknown,
  { distance = 10, step = 45, initiallyHidden = false }: RevealOptions = {},
) {
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const targets = Array.from(el.children) as HTMLElement[];
    if (!targets.length) return;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      if (initiallyHidden) targets.forEach((t) => (t.style.opacity = "1"));
      return;
    }
    const anim = animate(targets, {
      opacity: [0, 1],
      translateY: [distance, 0],
      duration: 480,
      ease: "outQuad",
      delay: stagger(step),
    });
    return () => {
      anim.revert();
    };
  }, [ref, key, distance, step, initiallyHidden]);
}
