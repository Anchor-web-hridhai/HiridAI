"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Briefcase, Check, ChevronDown, FlaskConical, Plus, User } from "lucide-react";
import { api, setWorkspaceId } from "@/lib/api";
import { useWorkspaceId } from "@/lib/useWorkspace";
import { scoreColor } from "@/lib/theme";
import type { WorkspaceKind, WorkspaceSummary } from "@/lib/workspaceTypes";

const KIND_ICON: Record<WorkspaceKind, typeof Briefcase> = { demo: FlaskConical, company: Briefcase, personal: User };
const KIND_LABEL: Record<WorkspaceKind, string> = { demo: "demo", company: "company", personal: "personal" };

/** Current-workspace pill with a dropdown to switch (full reload keeps every panel's state consistent). */
export default function WorkspaceSwitcher() {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [list, setList] = useState<WorkspaceSummary[] | null>(null);
  const [failed, setFailed] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const currentId = useWorkspaceId();

  useEffect(() => {
    let alive = true;
    api
      .workspaces()
      .then((w) => alive && setList(w))
      .catch(() => alive && setFailed(true));
    return () => {
      alive = false;
    };
  }, []);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (!rootRef.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const current = list?.find((w) => w.id === currentId);
  const Icon = KIND_ICON[current?.kind ?? "demo"];

  function choose(id: string) {
    setOpen(false);
    if (id === currentId) return;
    setWorkspaceId(id);
    window.location.reload();
  }

  return (
    <div ref={rootRef} className="relative">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label="Switch workspace"
        className="flex h-9 max-w-[220px] items-center gap-2 rounded-md border border-line-strong px-3 text-left text-sm text-ink transition hover:border-ink-dim hover:bg-raised"
      >
        <Icon aria-hidden="true" className="h-3.5 w-3.5 shrink-0 text-signal" />
        <span className="min-w-0 truncate">{current?.name ?? (failed ? "workspace" : "loading…")}</span>
        <ChevronDown aria-hidden="true" className={`h-3.5 w-3.5 shrink-0 text-ink-dim transition ${open ? "rotate-180" : ""}`} />
      </button>

      {open && (
        <div
          role="listbox"
          aria-label="Workspaces"
          className="absolute right-0 top-11 z-50 w-[300px] animate-pop-in rounded-xl border border-line-strong bg-raised p-1.5 shadow-[var(--shadow-pop)]"
        >
          <p className="label-mono px-2.5 pb-1.5 pt-1.5 !text-[10px]">workspaces</p>
          {(list ?? []).map((w) => {
            const WIcon = KIND_ICON[w.kind];
            const on = w.id === currentId;
            return (
              <button
                key={w.id}
                role="option"
                aria-selected={on}
                type="button"
                onClick={() => choose(w.id)}
                className={`flex w-full items-center gap-3 rounded-lg px-2.5 py-2 text-left transition hover:bg-surface ${on ? "bg-surface" : ""}`}
              >
                <WIcon aria-hidden="true" className="h-4 w-4 shrink-0 text-ink-dim" />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm text-ink">{w.name}</span>
                  <span className="font-data block text-[10px] uppercase tracking-wide text-ink-dim">
                    {KIND_LABEL[w.kind]} · {w.nodes} entities · {w.findings} findings
                  </span>
                </span>
                <span className="font-data text-xs font-semibold" style={{ color: scoreColor(w.risk_level) }}>
                  {w.risk_score}
                </span>
                {on && <Check aria-hidden="true" className="h-3.5 w-3.5 text-signal" />}
              </button>
            );
          })}
          <div className="my-1.5 border-t border-line" />
          <button
            type="button"
            onClick={() => {
              setOpen(false);
              router.push("/onboarding?new=1");
            }}
            className="flex w-full items-center gap-3 rounded-lg px-2.5 py-2 text-left text-sm text-ink transition hover:bg-surface"
          >
            <Plus aria-hidden="true" className="h-4 w-4 text-signal" />
            new workspace
          </button>
        </div>
      )}
    </div>
  );
}
