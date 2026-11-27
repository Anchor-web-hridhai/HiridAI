"use client";

import { useEffect, useRef, useState } from "react";
import { animate } from "motion";
import { ArrowDownRight, ArrowUpRight, CircleHelp, RotateCcw } from "lucide-react";
import { scoreColor } from "@/lib/theme";
import type { RiskScore } from "@/lib/types";
import AppNav, { Brand } from "./AppNav";
import WorkspaceSwitcher from "./WorkspaceSwitcher";
import { IconButton, Kbd, ScoreRing, Spinner } from "./ui";

export interface ScorePoint {
  label: string;
  score: number;
}

/** Counts smoothly to `value` (instantly when the user prefers reduced motion). */
function useAnimatedNumber(value: number): number {
  const [shown, setShown] = useState(value);
  const fromRef = useRef(value);
  useEffect(() => {
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const controls = animate(fromRef.current, value, {
      duration: reduced ? 0 : 0.8,
      ease: "easeOut",
      onUpdate: (v) => {
        fromRef.current = v;
        setShown(Math.round(v));
      },
    });
    return () => controls.stop();
  }, [value]);
  return shown;
}

interface Props {
  risk: RiskScore;
  history: ScorePoint[];
  /** the demo workspace can be reset; real workspaces cannot */
  demo: boolean;
  resetting: boolean;
  onReset: () => void;
  onOpenPalette: () => void;
  onOpenHelp: () => void;
}

/** Sparse by design: brand, a `~$ jump to` command trigger, the one number that matters, two utilities. */
export default function TopCommandBar({ risk, history, demo, resetting, onReset, onOpenPalette, onOpenHelp }: Props) {
  const shown = useAnimatedNumber(risk.score);
  const color = scoreColor(risk.level);
  const delta = risk.score - (history[0]?.score ?? risk.score);

  return (
    <header className="site-header relative z-30 shrink-0">
      <div className="flex h-16 items-center gap-6 px-5 sm:px-7">
        {/* brand + primary navigation */}
        <div className="flex shrink-0 items-center gap-4">
          <Brand />
          <AppNav />
        </div>

        {/* command trigger */}
        <button
          type="button"
          onClick={onOpenPalette}
          aria-label="Search entities, findings and actions"
          className="font-data mx-auto flex h-9 min-w-0 max-w-md flex-1 items-center gap-3 rounded-md border border-line-strong px-3.5 text-left text-xs text-ink-dim transition hover:border-ink-dim hover:text-ink"
        >
          <span aria-hidden="true">~$</span>
          <span className="hidden min-w-0 flex-1 truncate sm:inline">jump to entities, findings, actions…</span>
          <span className="ml-auto flex shrink-0 items-center gap-1">
            <Kbd>/</Kbd>
          </span>
        </button>

        {/* the one number that matters */}
        <div className="flex shrink-0 items-center gap-3" aria-label={`Organisation risk score ${risk.score} out of 100, ${risk.level}`}>
          <ScoreRing score={shown} level={risk.level} size={40} stroke={3} />
          <div className="hidden leading-tight md:block">
            <div className="label-mono !text-[11px]">org risk</div>
            <div className="mt-1 flex items-center gap-2">
              <span className="font-data text-[12px] font-semibold uppercase tracking-[0.04em]" style={{ color }}>
                {risk.level}
              </span>
              {delta !== 0 && (
                <span
                  className={`font-data inline-flex items-center text-[11px] ${delta < 0 ? "text-safe" : "text-risk"}`}
                  title={`${delta < 0 ? "Down" : "Up"} ${Math.abs(delta)} since this view was loaded`}
                >
                  {delta < 0 ? <ArrowDownRight className="h-3 w-3" /> : <ArrowUpRight className="h-3 w-3" />}
                  {Math.abs(delta)}
                </span>
              )}
            </div>
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-3">
          <IconButton label="Keyboard shortcuts (?)" onClick={onOpenHelp} className="hidden sm:flex">
            <CircleHelp aria-hidden="true" className="h-4 w-4" />
          </IconButton>
          {demo && (
            <button
              type="button"
              onClick={onReset}
              disabled={resetting}
              className="flex h-9 items-center gap-2 rounded-md border border-line-strong px-3.5 text-sm lowercase text-ink transition hover:border-ink-dim hover:bg-raised active:translate-y-px disabled:opacity-60"
            >
              {resetting ? <Spinner /> : <RotateCcw aria-hidden="true" className="h-4 w-4" />}
              <span className="hidden 2xl:inline">Reset Demo</span>
              <span className="sr-only 2xl:hidden">Reset Demo</span>
            </button>
          )}
          <WorkspaceSwitcher />
        </div>
      </div>
    </header>
  );
}
