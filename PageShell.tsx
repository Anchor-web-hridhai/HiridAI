"use client";

import { useCallback, useState } from "react";
import Link from "next/link";
import { FlaskConical } from "lucide-react";
import { useIsDemo } from "@/lib/useWorkspace";
import AppHeader from "./AppHeader";
import ToastHost, { type Toast } from "./ToastHost";

export type PushToast = (t: Omit<Toast, "id">) => void;

export function useToasts(): { toasts: Toast[]; push: PushToast; dismiss: (id: number) => void } {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const dismiss = useCallback((id: number) => setToasts((all) => all.filter((t) => t.id !== id)), []);
  const push = useCallback<PushToast>((t) => {
    const id = Date.now() + Math.random();
    setToasts((all) => [...all, { ...t, id }]);
    window.setTimeout(() => setToasts((all) => all.filter((x) => x.id !== id)), 5200);
  }, []);
  return { toasts, push, dismiss };
}

/** Common frame for the people / devices / sources pages: header, content width, toasts. */
export default function PageShell({
  n,
  label,
  title,
  intro,
  actions,
  toasts,
  onDismiss,
  children,
}: {
  n: string;
  label: string;
  title: string;
  intro?: string;
  actions?: React.ReactNode;
  toasts: Toast[];
  onDismiss: (id: number) => void;
  children: React.ReactNode;
}) {
  const demo = useIsDemo();
  return (
    <div className="flex min-h-screen flex-col bg-midnight">
      <AppHeader />
      <main className="mx-auto w-full max-w-[1240px] flex-1 px-5 py-10 sm:px-7 lg:py-12">
        <header className="mb-8 flex flex-wrap items-end justify-between gap-5">
          <div>
            <p className="label-mono">
              <span className="text-ink-2">{n}</span> {label}
            </p>
            <h1 className="title mt-3 text-[clamp(1.9rem,1.4rem+1.6vw,2.7rem)] text-ink-2">{title}</h1>
            {intro && <p className="mt-3 max-w-[62ch] text-[15px] leading-relaxed text-ink-dim">{intro}</p>}
          </div>
          {actions && <div className="flex flex-wrap items-center gap-2.5">{actions}</div>}
        </header>
        {demo && (
          <div className="mb-6 flex flex-wrap items-center gap-3 rounded-xl border border-line-strong bg-raised/60 px-4 py-3 text-[13px] text-ink-2">
            <FlaskConical aria-hidden="true" className="h-4 w-4 shrink-0 text-signal" />
            <span className="min-w-0 flex-1">
              You are viewing the simulated Meridian Labs demo, which is read-only here. Create your own workspace to add people, devices and sources.
            </span>
            <Link href="/onboarding?new=1" className="text-link whitespace-nowrap">
              start setup
            </Link>
          </div>
        )}
        {children}
      </main>
      <ToastHost toasts={toasts} onDismiss={onDismiss} />
    </div>
  );
}

/** Row of summary figures above a table. */
export function Tiles({ items }: { items: { label: string; value: number | string; tone?: "risk" | "ok" | "warn" }[] }) {
  return (
    <div className="mb-6 grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
      {items.map((i) => (
        <div key={i.label} className="rounded-xl border border-line px-4 py-3.5">
          <p className="label-mono !text-[10px]">{i.label}</p>
          <p className={`font-data mt-1.5 text-2xl ${i.tone === "risk" ? "text-risk" : i.tone === "ok" ? "text-safe" : i.tone === "warn" ? "text-drift" : "text-ink"}`}>{i.value}</p>
        </div>
      ))}
    </div>
  );
}

export function SearchBox({ value, onChange, placeholder }: { value: string; onChange: (v: string) => void; placeholder: string }) {
  return (
    <input
      type="search"
      value={value}
      onChange={(e) => onChange(e.target.value)}
      placeholder={placeholder}
      aria-label={placeholder}
      className="font-data h-9 w-full max-w-xs rounded-md border border-line-strong bg-transparent px-3 text-xs text-ink placeholder:text-ink-dim/60 focus:border-signal focus:outline-none"
    />
  );
}
