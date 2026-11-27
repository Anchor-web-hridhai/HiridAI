"use client";

import { useEffect, useRef, useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import { Anchor, X } from "lucide-react";
import { credit } from "@/lib/credits";
import { EASE, useReduced } from "./kit";

/**
 * The anchor mark in the page footer. It looks like a normal logo; pressing it opens a small signature panel.
 */
export default function Signature() {
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const taps = useRef({ n: 0, last: 0 });

  // the panel only opens on the 5th quick click (each click must follow the last within 1.5 s)
  const onTap = () => {
    const now = Date.now();
    const t = taps.current;
    t.n = now - t.last < 1500 ? t.n + 1 : 1;
    t.last = now;
    if (t.n >= 5) {
      t.n = 0;
      setOpen(true);
    }
  };

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        onClick={onTap}
        aria-label="anchor"
        aria-haspopup="dialog"
        className="flex items-center gap-3 rounded-md outline-offset-4 transition-opacity hover:opacity-90"
      >
        <span className="flex h-7 w-7 items-center justify-center rounded-md border border-line-strong">
          <Anchor aria-hidden="true" className="h-3.5 w-3.5 text-signal" />
        </span>
        <span className="text-[15px] font-semibold tracking-[-0.02em]">anchor</span>
      </button>
      <AnimatePresence>{open && <Panel onClose={() => { setOpen(false); triggerRef.current?.focus(); }} />}</AnimatePresence>
    </>
  );
}

function Panel({ onClose }: { onClose: () => void }) {
  const reduce = useReduced();
  const closeRef = useRef<HTMLButtonElement>(null);
  const c = credit();

  useEffect(() => {
    closeRef.current?.focus();
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  return (
    <motion.div
      initial={reduce ? false : { opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      transition={{ duration: 0.25 }}
      className="fixed inset-0 z-[100] flex items-center justify-center bg-black/70 px-5"
      onMouseDown={(e) => e.target === e.currentTarget && onClose()}
    >
      <motion.div
        role="dialog"
        aria-modal="true"
        aria-label="signature"
        initial={reduce ? false : { opacity: 0, y: 18, scale: 0.97 }}
        animate={{ opacity: 1, y: 0, scale: 1 }}
        exit={{ opacity: 0, y: 10, scale: 0.98 }}
        transition={{ duration: 0.4, ease: EASE }}
        className="relative w-full max-w-md overflow-hidden rounded-2xl border border-line-strong bg-raised px-8 py-10 text-center shadow-[var(--shadow-pop)]"
      >
        <button
          ref={closeRef}
          type="button"
          onClick={onClose}
          aria-label="Close"
          className="absolute right-3 top-3 flex h-8 w-8 items-center justify-center rounded-md text-ink-dim transition hover:bg-surface hover:text-ink"
        >
          <X aria-hidden="true" className="h-4 w-4" />
        </button>

        <span className="mx-auto flex h-12 w-12 items-center justify-center rounded-xl border border-line-strong bg-surface">
          <Anchor aria-hidden="true" className="h-6 w-6 text-signal" />
        </span>

        {c ? (
          <>
            <p className="label-mono mt-6">signed</p>
            <p className="display mt-3 text-[clamp(1.6rem,1.2rem+1.6vw,2.2rem)] leading-[1.05]">
              <span className="text-ink-dim">coded by</span>
              <br />
              <span className="relative inline-block text-signal">
                {c.name.toLowerCase()}
                <svg aria-hidden="true" viewBox="0 0 300 12" preserveAspectRatio="none" className="absolute -bottom-1 left-0 h-[7px] w-full" fill="none">
                  <path
                    d="M2 7C40 2 70 11 108 6S180 2 214 7 270 10 298 4"
                    stroke="currentColor"
                    strokeWidth="2.5"
                    strokeLinecap="round"
                    pathLength={1}
                    strokeDasharray={1}
                    strokeDashoffset={1}
                    style={{ animation: "draw 0.9s var(--ease-out) 0.35s forwards" }}
                  />
                </svg>
              </span>
            </p>
          </>
        ) : (
          <p className="label-mono mt-6">anchor</p>
        )}

        <p className="font-data mt-8 text-[11px] uppercase tracking-[0.1em] text-ink-dim">esc to close</p>
      </motion.div>
    </motion.div>
  );
}
