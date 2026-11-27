"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import {
  Bot,
  Download,
  FlaskConical,
  Info,
  LayoutDashboard,
  ListChecks,
  Maximize2,
  PanelRightClose,
  RotateCcw,
  ServerCrash,
  ShieldCheck,
  Sparkles,
  X,
  Keyboard,
  ShieldAlert,
  Skull,
} from "lucide-react";
import ActionCentrePanel from "@/components/ActionCentrePanel";
import AIAssistantPanel, { type ChatMessage } from "@/components/AIAssistantPanel";
import CommandPalette, { type Command } from "@/components/CommandPalette";
import InspectorDrawer from "@/components/InspectorDrawer";
import OverviewPanel from "@/components/OverviewPanel";
import RemediationDialog from "@/components/RemediationDialog";
import ShortcutsDialog from "@/components/ShortcutsDialog";
import StatusBar from "@/components/StatusBar";
import ToastHost, { type Toast } from "@/components/ToastHost";
import TopCommandBar, { type ScorePoint } from "@/components/TopCommandBar";
import TrustMap, { type TrustMapHandle } from "@/components/TrustMap";
import WhatIfLabPanel from "@/components/WhatIfLabPanel";
import { Button, Skeleton, Spinner, TypeIcon } from "@/components/ui";
import { ApiError, DEMO_WORKSPACE, api, getWorkspaceId } from "@/lib/api";
import { useWorkspaceId } from "@/lib/useWorkspace";
import { CATEGORY_META, SEVERITY_META } from "@/lib/theme";
import type { SetupState, WorkspaceSummary } from "@/lib/workspaceTypes";
import type {
  AttackRequest,
  AttackScenario,
  AttackSimulation,
  AuditEntry,
  BlastRadius,
  Finding,
  FixRequest,
  GraphPayload,
  Scenario,
  Selection,
  SimHistoryItem,
  SimulateRequest,
  SimulationResult,
  Spotlight,
} from "@/lib/types";

type Tab = "inspector" | "whatif" | "actions" | "assistant";

const TAB_ORDER: Tab[] = ["inspector", "whatif", "actions", "assistant"];
const DOCK_MIN = 340;

const errMsg = (e: unknown) => (e instanceof ApiError || e instanceof Error ? e.message : "Unexpected error");
const clock = () => new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });

function EmptyWorkspace({ name, kind }: { name: string; kind: string }) {
  return (
    <div className="bg-blueprint flex min-h-0 flex-1 items-center justify-center px-6">
      <div className="max-w-md text-center">
        <p className="label-mono">
          <span className="text-ink-2">00</span> empty map
        </p>
        <h2 className="title mt-3 text-[clamp(1.8rem,1.4rem+1.4vw,2.4rem)] text-ink-2">nothing to map yet.</h2>
        <p className="mt-3 text-[15px] leading-relaxed text-ink-dim">
          {name} has no {kind === "personal" ? "accounts or devices" : "people, devices or apps"} yet. Connect a source, import a CSV, or scan this computer and the map builds itself.
        </p>
        <div className="mt-6 flex flex-wrap justify-center gap-3">
          <Link href="/sources" className="inline-flex items-center gap-2 rounded-md border border-ink bg-ink px-4 py-2 text-sm font-medium lowercase text-midnight transition hover:border-signal hover:bg-signal">
            add sources
          </Link>
          <Link href="/onboarding" className="inline-flex items-center gap-2 rounded-md border border-line-strong px-4 py-2 text-sm lowercase text-ink transition hover:border-ink-dim hover:bg-raised">
            guided setup
          </Link>
        </div>
      </div>
    </div>
  );
}

export default function DashboardPage() {
  const [graph, setGraph] = useState<GraphPayload | null>(null);
  const [findings, setFindings] = useState<Finding[]>([]);
  const [scenarios, setScenarios] = useState<Scenario[]>([]);
  const [auditLog, setAuditLog] = useState<AuditEntry[]>([]);
  const [scoreHistory, setScoreHistory] = useState<ScorePoint[]>([]);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [loadKey, setLoadKey] = useState(0);
  const [workspace, setWorkspace] = useState<WorkspaceSummary | null>(null);
  const [setup, setSetup] = useState<SetupState | null>(null);
  const workspaceId = useWorkspaceId();
  const demo = workspaceId === DEMO_WORKSPACE;

  const [tab, setTab] = useState<Tab>("inspector");
  const [dockOpen, setDockOpen] = useState(true);
  const [dockWidth, setDockWidth] = useState<number | null>(null);
  const [selection, setSelection] = useState<Selection>(null);
  const [blast, setBlast] = useState<BlastRadius | null>(null);
  const [blastLoading, setBlastLoading] = useState(false);
  const [simulation, setSimulation] = useState<SimulationResult | null>(null);
  const [simHistory, setSimHistory] = useState<SimHistoryItem[]>([]);
  const [labMode, setLabMode] = useState<"grant" | "breach">("grant");
  const [attackScenarios, setAttackScenarios] = useState<AttackScenario[]>([]);
  const [attack, setAttack] = useState<AttackSimulation | null>(null);
  const [attackStep, setAttackStep] = useState<number | null>(null);
  const [attackRunningKey, setAttackRunningKey] = useState<string | null>(null);
  const [attackError, setAttackError] = useState<string | null>(null);
  const [prefill, setPrefill] = useState<{ source: string; key: number } | null>(null);
  const [fix, setFix] = useState<FixRequest | null>(null);
  const [runningKey, setRunningKey] = useState<string | null>(null);
  const [simError, setSimError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [resetting, setResetting] = useState(false);
  const [spotlight, setSpotlight] = useState<Spotlight | null>(null);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [asking, setAsking] = useState(false);
  const [toasts, setToasts] = useState<Toast[]>([]);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [helpOpen, setHelpOpen] = useState(false);

  const idRef = useRef(0);
  const gridRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<TrustMapHandle>(null);
  const spotTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const toastTimers = useRef<Set<ReturnType<typeof setTimeout>>>(new Set());
  const nextId = () => ++idRef.current;

  // ---- initial load -------------------------------------------------------------------
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const [g, f, s, a, all, st] = await Promise.all([
          api.graph(),
          api.findings(),
          api.scenarios(),
          api.attackScenarios(),
          api.workspaces(),
          api.setup(),
        ]);
        if (cancelled) return;
        setWorkspace(all.find((w) => w.id === getWorkspaceId()) ?? null);
        setSetup(st);
        setGraph(g);
        // deep link from the people / devices pages: /dashboard?focus=<entity id>
        const focus = new URLSearchParams(window.location.search).get("focus");
        if (focus && g.nodes.some((n) => n.id === focus)) {
          setSelection({ kind: "node", id: focus });
          setTab("inspector");
          window.history.replaceState(null, "", window.location.pathname);
        }
        setFindings(f);
        setScenarios(s);
        setAttackScenarios(a);
        setScoreHistory([{ label: "Initial state", score: g.risk_score.score }]);
        setLoadError(null);
      } catch (e) {
        if (!cancelled) setLoadError(errMsg(e));
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [loadKey]);

  useEffect(() => {
    const timers = toastTimers.current;
    return () => {
      if (spotTimer.current) clearTimeout(spotTimer.current);
      timers.forEach(clearTimeout);
    };
  }, []);

  // ---- toasts / spotlight ---------------------------------------------------------------
  const dismissToast = useCallback((id: number) => setToasts((t) => t.filter((x) => x.id !== id)), []);
  const toast = useCallback(
    (tone: Toast["tone"], title: string, text?: string) => {
      const id = ++idRef.current;
      setToasts((t) => [...t.slice(-2), { id, tone, title, text }]);
      const timer = setTimeout(() => {
        dismissToast(id);
        toastTimers.current.delete(timer);
      }, 4800);
      toastTimers.current.add(timer);
    },
    [dismissToast],
  );

  const spot = useCallback((nodeIds: string[], edgeIds: string[]) => {
    if (spotTimer.current) clearTimeout(spotTimer.current);
    setSpotlight({ nodeIds, edgeIds, key: ++idRef.current });
    spotTimer.current = setTimeout(() => setSpotlight(null), 8000);
  }, []);

  // ---- selection ----------------------------------------------------------------------
  const selectNode = useCallback((id: string) => {
    setSelection({ kind: "node", id });
    setTab("inspector");
    setDockOpen(true);
  }, []);
  const selectEdge = useCallback((id: string) => {
    setSelection({ kind: "edge", id });
    setTab("inspector");
    setDockOpen(true);
  }, []);
  const clearSelection = useCallback(() => setSelection(null), []);

  const focusFinding = useCallback(
    (f: Finding) => {
      setTab("actions");
      setDockOpen(true);
      spot(f.evidence.node_ids, f.evidence.edge_ids);
    },
    [spot],
  );

  // ---- blast radius ---------------------------------------------------------------------
  const traceBlast = async (nodeId: string) => {
    setBlastLoading(true);
    try {
      const b = await api.blastRadius(nodeId);
      setSimulation(null);
      setAttack(null);
      setAttackStep(null);
      setBlast(b);
    } catch (e) {
      toast("error", "Could not trace the blast radius", errMsg(e));
    } finally {
      setBlastLoading(false);
    }
  };

  // ---- what-if lab ------------------------------------------------------------------------
  const runSimulation = useCallback(
    async (req: SimulateRequest, key: string, title: string) => {
      setRunningKey(key);
      setSimError(null);
      setTab("whatif");
      setLabMode("grant");
      setDockOpen(true);
      try {
        const result = await api.simulate(req);
        setBlast(null);
        setAttack(null);
        setAttackStep(null);
        setSimulation(result);
        setSimHistory((h) =>
          [
            { id: ++idRef.current, title, request: req, verdict: result.verdict, delta: result.risk_delta, at: clock() },
            ...h.filter((x) => JSON.stringify(x.request) !== JSON.stringify(req)),
          ].slice(0, 6),
        );
      } catch (e) {
        setSimError(errMsg(e));
      } finally {
        setRunningKey(null);
      }
    },
    [],
  );

  // ---- AI assistant ----------------------------------------------------------------------
  const ask = useCallback(
    async (question: string) => {
      setTab("assistant");
      setDockOpen(true);
      setAsking(true);
      setMessages((m) => [...m, { id: nextId(), role: "user", text: question, at: clock() }]);
      try {
        const response = await api.askAssistant({
          question,
          selected_node_id: selection?.kind === "node" ? selection.id : null,
          selected_edge_id: selection?.kind === "edge" ? selection.id : null,
          simulation_result: simulation,
          attack_entry_node_id: attack?.entry.id ?? null,
        });
        setMessages((m) => [...m, { id: nextId(), role: "assistant", text: response.answer, at: clock(), response }]);
      } catch (e) {
        setMessages((m) => [...m, { id: nextId(), role: "assistant", text: errMsg(e), at: clock(), error: true }]);
      } finally {
        setAsking(false);
      }
    },
    [selection, simulation, attack],
  );

  // ---- breach simulation ------------------------------------------------------------------
  const runAttack = useCallback(
    async (req: AttackRequest, key: string, title: string) => {
      void title;
      setAttackRunningKey(key);
      setAttackError(null);
      setTab("whatif");
      setLabMode("breach");
      setDockOpen(true);
      try {
        const result = await api.simulateAttack(req);
        setBlast(null);
        setSimulation(null);
        setAttackStep(null);
        setAttack(result);
      } catch (e) {
        setAttackError(errMsg(e));
      } finally {
        setAttackRunningKey(null);
      }
    },
    [],
  );
  const exitAttack = useCallback(() => {
    setAttack(null);
    setAttackStep(null);
  }, []);
  const breachFrom = useCallback(
    (nodeId: string) => {
      const label = graph?.nodes.find((n) => n.id === nodeId)?.label ?? nodeId;
      const scenario = attackScenarios.find((s) => s.entry_node_id === nodeId);
      void runAttack(scenario ? { scenario_id: scenario.id } : { entry_node_id: nodeId }, "custom", `Compromise of ${label}`);
    },
    [graph, attackScenarios, runAttack],
  );
  const simulateFrom = useCallback((nodeId: string) => {
    setAttack(null);
    setAttackStep(null);
    setLabMode("grant");
    setTab("whatif");
    setDockOpen(true);
    setPrefill({ source: nodeId, key: ++idRef.current });
  }, []);
  const switchLabMode = useCallback((m: "grant" | "breach") => {
    setLabMode(m);
    if (m === "grant") {
      setAttack(null);
      setAttackStep(null);
    } else {
      setSimulation(null);
    }
  }, []);

  // ---- remediation ------------------------------------------------------------------------
  const remediate = async (req: FixRequest): Promise<boolean> => {
    const { action, edgeIds, finding } = req;
    setActionError(null);
    try {
      const res = await api.remediate({ action, edge_ids: edgeIds, finding_id: finding?.id });
      setGraph(res.graph);
      setFindings(res.findings);
      setAuditLog(res.audit_log);
      setScoreHistory((h) => [...h, { label: req.title, score: res.risk_score.score }]);
      setSimulation(null);
      setBlast(null);
      setSpotlight(null);
      setSelection((sel) => {
        if (!sel) return sel;
        const exists =
          sel.kind === "edge"
            ? res.graph.edges.some((e) => e.id === sel.id)
            : res.graph.nodes.some((n) => n.id === sel.id);
        return exists ? sel : null;
      });
      // if a breach simulation is open, re-run it against the fixed graph so the payoff is visible
      let breachNote = "";
      if (attack) {
        try {
          const again = await api.simulateAttack(attack.scenario_id ? { scenario_id: attack.scenario_id } : { entry_node_id: attack.entry.id });
          breachNote = ` Breach re-simulated: ${again.stats.sensitive_count} sensitive asset(s) now reachable (was ${attack.stats.sensitive_count}).`;
          setAttack(again);
          setAttackStep(null);
        } catch {
          setAttack(null);
        }
      }
      const a = res.audit_entry;
      toast( "ok",
        action === "revoke_edge" ? "Access revoked" : action === "approve_scope" ? "Scope approved" : "Scope tightened",
        `Risk score ${a.risk_score_before} → ${a.risk_score_after}. ${res.findings.length} finding${res.findings.length === 1 ? "" : "s"} remain.${breachNote}`,
      );
      return true;
    } catch (e) {
      setActionError(errMsg(e));
      toast("error", "Action failed", errMsg(e));
      return false;
    }
  };

  // ---- reset ------------------------------------------------------------------------------
  const reset = useCallback(async () => {
    setResetting(true);
    try {
      const g = await api.reset();
      const f = await api.findings();
      setGraph(g);
      setFindings(f);
      setAuditLog([]);
      setScoreHistory([{ label: "Initial state", score: g.risk_score.score }]);
      setSelection(null);
      setBlast(null);
      setSimulation(null);
      setSimHistory([]);
      setAttack(null);
      setAttackStep(null);
      setLabMode("grant");
      setFix(null);
      setSpotlight(null);
      setMessages([]);
      setSimError(null);
      setActionError(null);
      setTab("inspector");
      toast("ok", "Demo reset", `Meridian Labs restored. Risk score ${g.risk_score.score}.`);
    } catch (e) {
      toast("error", "Reset failed", errMsg(e));
    } finally {
      setResetting(false);
    }
  }, [toast]);

  // ---- keyboard shortcuts -----------------------------------------------------------------
  const kb = useRef({ simulation, attack, blast, spotlight, selection, paletteOpen, helpOpen });
  useEffect(() => {
    kb.current = { simulation, attack, blast, spotlight, selection, paletteOpen, helpOpen };
  });
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const s = kb.current;
      const target = e.target as HTMLElement | null;
      const typing =
        !!target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.tagName === "SELECT" || target.isContentEditable);

      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setPaletteOpen((o) => !o);
        return;
      }
      if (typing || e.metaKey || e.ctrlKey || e.altKey) return;
      if (s.paletteOpen || s.helpOpen || document.querySelector('[role="dialog"]')) return;

      if (e.key === "/") {
        e.preventDefault();
        setPaletteOpen(true);
      } else if (e.key === "?") {
        setHelpOpen(true);
      } else if (e.key === "Escape") {
        if (s.attack) {
          setAttack(null);
          setAttackStep(null);
        } else if (s.simulation) setSimulation(null);
        else if (s.blast) setBlast(null);
        else if (s.spotlight) setSpotlight(null);
        else if (s.selection) setSelection(null);
      } else if (e.key === "]") {
        setDockOpen((o) => !o);
      } else if (["1", "2", "3", "4"].includes(e.key)) {
        setTab(TAB_ORDER[Number(e.key) - 1]);
        setDockOpen(true);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  // ---- command palette items --------------------------------------------------------------
  const commands = useMemo<Command[]>(() => {
    if (!graph) return [];
    const ic = "h-3.5 w-3.5 text-ink";
    const list: Command[] = [
      { id: "go-inspector", group: "Go to", title: "Inspector / overview", icon: <Info className={ic} />, hint: "1", run: () => { setTab("inspector"); setDockOpen(true); } },
      { id: "go-whatif", group: "Go to", title: "What-If Permission Lab", icon: <FlaskConical className={ic} />, hint: "2", run: () => { setTab("whatif"); setDockOpen(true); } },
      { id: "go-actions", group: "Go to", title: "Action Centre", subtitle: `${findings.length} open findings`, icon: <ListChecks className={ic} />, hint: "3", run: () => { setTab("actions"); setDockOpen(true); } },
      { id: "go-assistant", group: "Go to", title: "AI Assistant", icon: <Bot className={ic} />, hint: "4", run: () => { setTab("assistant"); setDockOpen(true); } },
      { id: "act-fit", group: "Actions", title: "Fit the Trust Map to view", icon: <Maximize2 className={ic} />, hint: "F", keywords: "zoom reset camera", run: () => mapRef.current?.fit() },
      { id: "act-layout", group: "Actions", title: "Reset the map layout", icon: <LayoutDashboard className={ic} />, keywords: "relayout arrange", run: () => mapRef.current?.relayout() },
      { id: "act-export", group: "Actions", title: "Export the Trust Map as PNG", icon: <Download className={ic} />, keywords: "download image screenshot", run: () => mapRef.current?.exportPng() },
      { id: "act-dock", group: "Actions", title: dockOpen ? "Hide the side panel" : "Show the side panel", icon: <PanelRightClose className={ic} />, hint: "]", run: () => setDockOpen((o) => !o) },
      ...(demo
        ? [{ id: "act-reset", group: "Actions", title: "Reset demo", subtitle: "Restore the original Meridian Labs state", icon: <RotateCcw className={ic} />, keywords: "restart clean replay", run: () => void reset() }]
        : []),
      { id: "act-help", group: "Actions", title: "Keyboard shortcuts", icon: <Keyboard className={ic} />, hint: "?", run: () => setHelpOpen(true) },
    ];
    if (attack) list.unshift({ id: "act-exit-attack", group: "Actions", title: "Exit breach simulation", icon: <X className={ic} />, hint: "Esc", run: exitAttack });
    attackScenarios.forEach((s) =>
      list.push({
        id: `atk-${s.id}`,
        group: "Breach simulations",
        title: `Breach: ${s.title}`,
        subtitle: s.actor,
        icon: <Skull className={ic} />,
        keywords: "attack attacker malicious unauthorized hack intrusion",
        run: () => void runAttack({ scenario_id: s.id }, s.id, s.title),
      }),
    );
    if (simulation) list.unshift({ id: "act-exit-sim", group: "Actions", title: "Exit simulation preview", icon: <X className={ic} />, hint: "Esc", run: () => setSimulation(null) });
    if (selection) list.unshift({ id: "act-clear-sel", group: "Actions", title: "Clear selection", icon: <X className={ic} />, run: () => setSelection(null) });
    scenarios.forEach((s) =>
      list.push({
        id: `sim-${s.id}`,
        group: "What-if scenarios",
        title: `Simulate: ${s.title}`,
        subtitle: s.description,
        icon: <FlaskConical className={ic} />,
        keywords: "run what-if grant permission",
        run: () => void runSimulation({ scenario_id: s.id }, s.id, s.title),
      }),
    );
    findings.forEach((f) =>
      list.push({
        id: `finding-${f.id}`,
        group: "Findings",
        title: f.title,
        subtitle: `${SEVERITY_META[f.severity].label} · ${CATEGORY_META[f.category].label}`,
        icon: <ShieldAlert className={`h-3.5 w-3.5 ${SEVERITY_META[f.severity].text}`} />,
        keywords: f.id,
        run: () => focusFinding(f),
      }),
    );
    graph.nodes.forEach((n) =>
      list.push({
        id: `node-${n.id}`,
        group: "Entities",
        title: n.label,
        subtitle: `${n.type.replace("_", " ")} · ${n.department} · ${n.sensitivity}${n.status === "inactive" ? " · inactive" : ""}`,
        icon: <TypeIcon type={n.type} className="h-3.5 w-3.5" />,
        keywords: `${n.id} ${n.owner}`,
        run: () => {
          selectNode(n.id);
          spot([n.id], []);
        },
      }),
    );
    (["Why is this simulation risky?", "What should we fix first?", "Audit our AI agents", "Explain Maya Lin's lingering access"] as const).forEach((q) =>
      list.push({ id: `ask-${q}`, group: "Ask the AI", title: q, icon: <Sparkles className={ic} />, run: () => void ask(q) }),
    );
    return list;
  }, [graph, findings, scenarios, attackScenarios, attack, simulation, selection, dockOpen, demo, reset, runSimulation, runAttack, exitAttack, focusFinding, selectNode, spot, ask]);

  // ---- resizable dock ---------------------------------------------------------------------
  const startDrag = (e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    const handle = e.currentTarget;
    handle.setPointerCapture(e.pointerId);
    const move = (ev: PointerEvent) => {
      const box = gridRef.current?.getBoundingClientRect();
      if (!box) return;
      const w = box.right - ev.clientX;
      setDockWidth(Math.round(Math.min(Math.max(DOCK_MIN, w), Math.min(780, box.width * 0.66))));
    };
    const up = () => {
      handle.removeEventListener("pointermove", move);
      handle.removeEventListener("pointerup", up);
      handle.removeEventListener("pointercancel", up);
    };
    handle.addEventListener("pointermove", move);
    handle.addEventListener("pointerup", up);
    handle.addEventListener("pointercancel", up);
  };
  const onSplitterKey = (e: React.KeyboardEvent) => {
    const base = dockWidth ?? (gridRef.current ? gridRef.current.clientWidth * 0.36 : 480);
    if (e.key === "ArrowLeft") setDockWidth(Math.min(780, Math.round(base + 32)));
    else if (e.key === "ArrowRight") setDockWidth(Math.max(DOCK_MIN, Math.round(base - 32)));
    else if (e.key === "Home") setDockWidth(null);
  };

  const onTabKey = (e: React.KeyboardEvent) => {
    const i = TAB_ORDER.indexOf(tab);
    let next = -1;
    if (e.key === "ArrowRight") next = (i + 1) % TAB_ORDER.length;
    else if (e.key === "ArrowLeft") next = (i - 1 + TAB_ORDER.length) % TAB_ORDER.length;
    else if (e.key === "Home") next = 0;
    else if (e.key === "End") next = TAB_ORDER.length - 1;
    if (next >= 0) {
      e.preventDefault();
      setTab(TAB_ORDER[next]);
      document.getElementById(`tab-${TAB_ORDER[next]}`)?.focus();
    }
  };

  // ---- render ------------------------------------------------------------------------------
  if (loadError) {
    return (
      <main className="bg-blueprint flex h-screen items-center justify-center bg-midnight px-6">
        <div role="alert" className="glass-panel max-w-lg animate-pop rounded-2xl p-8">
          <ServerCrash aria-hidden="true" className="mb-3 h-8 w-8 text-risk" />
          <h1 className="text-xl font-semibold">Cannot reach the ANCHOR backend</h1>
          <p className="mt-2 text-sm text-ink-dim">{loadError}</p>
          <p className="mt-4 text-sm text-ink-dim">Start it in a terminal, then retry:</p>
          <pre className="font-data mt-2 overflow-x-auto rounded-md border border-line bg-black/40 p-3 text-xs text-ink">
            cd backend{"\n"}.\.venv\Scripts\python.exe -m uvicorn main:app --port 8000
          </pre>
          <div className="mt-5 flex gap-3">
            <Button
              variant="primary"
              onClick={() => {
                setLoadError(null);
                setLoadKey((k) => k + 1);
              }}
            >
              Retry
            </Button>
            <Link href="/" className="inline-flex items-center rounded-lg border border-line-strong px-4 py-2 text-sm transition hover:bg-surface">
              Back
            </Link>
          </div>
        </div>
      </main>
    );
  }

  if (!graph) {
    return (
      <main className="flex h-screen flex-col bg-midnight" aria-busy="true" aria-label="Loading the intelligence graph">
        <div className="glass-panel flex h-14 items-center gap-4 border-x-0 border-t-0 px-4">
          <Skeleton className="h-8 w-8" />
          <Skeleton className="h-5 w-28" />
          <Skeleton className="mx-auto h-9 w-full max-w-md" />
          <Skeleton className="h-10 w-44" />
        </div>
        <div className="flex min-h-0 flex-1">
          <div className="bg-blueprint relative flex-1">
            <div className="absolute inset-0 flex items-center justify-center text-sm text-ink-dim">
              <Spinner className="mr-3 h-5 w-5 text-signal" /> Loading the intelligence graph…
            </div>
          </div>
          <div className="hidden w-[36%] space-y-3 border-l border-line p-4 lg:block">
            <Skeleton className="h-8" />
            <Skeleton className="h-28" />
            <Skeleton className="h-16" />
            <Skeleton className="h-16" />
          </div>
        </div>
      </main>
    );
  }

  const blastLabel = blast ? (graph.nodes.find((n) => n.id === blast.source_id)?.label ?? blast.source_id) : null;
  const tabs: { id: Tab; label: string; short: string; Icon: typeof Info; key: string; badge?: React.ReactNode }[] = [
    {
      id: "inspector",
      label: selection ? "Inspector" : "Overview",
      short: selection ? "Inspect" : "Overview",
      Icon: selection ? Info : LayoutDashboard,
      key: "1",
    },
    {
      id: "whatif",
      label: "What-If Lab",
      short: "What-If",
      Icon: FlaskConical,
      key: "2",
      badge: simulation ? <span aria-label="simulation active" className="h-2 w-2 animate-pulse rounded-full bg-risk" /> : undefined,
    },
    {
      id: "actions",
      label: "Action Centre",
      short: "Actions",
      Icon: ListChecks,
      key: "3",
      badge: findings.length ? (
        <span className="font-data rounded-full bg-risk/20 px-1.5 text-[10px] text-risk">{findings.length}</span>
      ) : (
        <ShieldCheck aria-label="no findings" className="h-3 w-3 text-safe" />
      ),
    },
    { id: "assistant", label: "AI Assistant", short: "AI", Icon: Bot, key: "4" },
  ];

  return (
    <div className="flex h-screen flex-col overflow-hidden bg-midnight">
      <TopCommandBar
        risk={graph.risk_score}
        history={scoreHistory}
        demo={demo}
        resetting={resetting}
        onReset={reset}
        onOpenPalette={() => setPaletteOpen(true)}
        onOpenHelp={() => setHelpOpen(true)}
      />

      {!demo && setup && !setup.complete && graph.nodes.length > 0 && (
        <div className="flex shrink-0 items-center gap-3 border-b border-line bg-raised/50 px-5 py-1.5 text-xs sm:px-7">
          <span className="label-mono !text-[10px]">
            setup {setup.steps.filter((x) => x.done).length}/{setup.steps.length}
          </span>
          <span className="min-w-0 flex-1 truncate text-ink-dim">
            still to do: {setup.steps.filter((x) => !x.done).map((x) => x.label.toLowerCase()).join(" · ")}
          </span>
          <Link href="/sources" className="text-link whitespace-nowrap">
            continue setup
          </Link>
        </div>
      )}

      {graph.nodes.length === 0 ? (
        <EmptyWorkspace name={workspace?.name ?? "This workspace"} kind={workspace?.kind ?? "company"} />
      ) : (
      <div ref={gridRef} className="flex min-h-0 flex-1 flex-col lg:flex-row">
          <section aria-label="Digital Trust Map" className="h-[46vh] min-h-0 min-w-0 shrink-0 border-b border-line lg:h-auto lg:flex-1 lg:border-b-0">
            <TrustMap
              handleRef={mapRef}
              storageKey={workspaceId}
              graph={graph}
              findings={findings}
              simulation={simulation}
              attack={attack}
              attackStep={attackStep}
              blast={blast}
              blastLabel={blastLabel}
              blastLoading={blastLoading}
              selection={selection}
              spotlight={spotlight}
              dockOpen={dockOpen}
              onToggleDock={() => setDockOpen((o) => !o)}
              onSelectNode={selectNode}
              onSelectEdge={selectEdge}
              onClearSelection={clearSelection}
              onExitSimulation={() => setSimulation(null)}
              onExitAttack={exitAttack}
              onAttackStep={setAttackStep}
              onClearBlast={() => setBlast(null)}
              onTraceBlast={traceBlast}
              onBreachFrom={breachFrom}
              onSimulateFrom={simulateFrom}
              onAsk={ask}
              onFocusFinding={focusFinding}
            />
          </section>

          {dockOpen && (
            <div
              role="separator"
              aria-orientation="vertical"
              aria-label="Resize the side panel"
              aria-valuenow={dockWidth ?? undefined}
              aria-valuemin={DOCK_MIN}
              aria-valuemax={780}
              tabIndex={0}
              onPointerDown={startDrag}
              onKeyDown={onSplitterKey}
              onDoubleClick={() => setDockWidth(null)}
              title="Drag to resize · double-click to reset"
              className="group relative hidden w-1.5 shrink-0 cursor-col-resize touch-none bg-line transition hover:bg-signal/60 focus-visible:bg-signal lg:block"
            >
              <span aria-hidden="true" className="absolute left-1/2 top-1/2 h-8 w-1 -translate-x-1/2 -translate-y-1/2 rounded-full bg-line-strong transition group-hover:bg-ink-dim" />
            </div>
          )}

          {dockOpen && (
            <aside
              aria-label="Intelligence dock"
              style={{ "--dock-w": dockWidth ? `${dockWidth}px` : "clamp(380px, 36%, 620px)" } as React.CSSProperties}
              className="glass-panel @container flex min-h-0 min-w-0 flex-1 flex-col border-0 lg:w-[var(--dock-w)] lg:flex-none"
            >
              <div
                role="tablist"
                aria-label="Intelligence dock"
                onKeyDown={onTabKey}
                className="flex shrink-0 border-b border-line px-3"
              >
                {tabs.map(({ id, label, short, Icon, badge, key }) => {
                  const on = tab === id;
                  return (
                    <button
                      key={id}
                      type="button"
                      role="tab"
                      id={`tab-${id}`}
                      aria-selected={on}
                      aria-controls={`panel-${id}`}
                      tabIndex={on ? 0 : -1}
                      title={`${label} (${key})`}
                      onClick={() => setTab(id)}
                      className={`relative flex flex-1 items-center justify-center gap-2 px-2 py-4 text-sm lowercase transition ${
                        on ? "text-ink" : "text-ink-dim hover:text-ink"
                      }`}
                    >
                      <Icon aria-hidden="true" className="h-4 w-4 shrink-0 @[340px]:hidden" />
                      <span className="hidden truncate @[340px]:inline @[540px]:hidden">{short}</span>
                      <span className="hidden truncate @[540px]:inline">{label}</span>
                      {badge}
                      {on && <span aria-hidden="true" className="absolute inset-x-2 bottom-0 h-px bg-ink" />}
                    </button>
                  );
                })}
              </div>

              <div role="tabpanel" id="panel-inspector" aria-labelledby="tab-inspector" hidden={tab !== "inspector"} className="scroll-thin min-h-0 flex-1 overflow-y-auto">
                {selection ? (
                  <InspectorDrawer
                    graph={graph}
                    findings={findings}
                    selection={selection}
                    blast={blast}
                    blastLoading={blastLoading}
                    onBack={clearSelection}
                    onTraceBlast={traceBlast}
                    onClearBlast={() => setBlast(null)}
                    onSelectNode={selectNode}
                    onSelectEdge={selectEdge}
                    onFocusFinding={focusFinding}
                    onAsk={ask}
                  />
                ) : (
                  <OverviewPanel
                    graph={graph}
                    findings={findings}
                    history={scoreHistory}
                    onSelectNode={(id) => {
                      selectNode(id);
                      spot([id], []);
                    }}
                    onFocusFinding={focusFinding}
                    onGoTab={setTab}
                  />
                )}
              </div>
              <div role="tabpanel" id="panel-whatif" aria-labelledby="tab-whatif" hidden={tab !== "whatif"} className="scroll-thin min-h-0 flex-1 overflow-y-auto">
                <WhatIfLabPanel
                  graph={graph}
                  scenarios={scenarios}
                  simulation={simulation}
                  history={simHistory}
                  runningKey={runningKey}
                  error={simError}
                  onRun={runSimulation}
                  onExit={() => setSimulation(null)}
                  onAsk={(q?: string) => ask(q ?? "Explain this simulation and its risk.")}
                  onSelectNode={selectNode}
                  onClearHistory={() => setSimHistory([])}
                  mode={labMode}
                  onMode={switchLabMode}
                  prefill={prefill}
                  attackScenarios={attackScenarios}
                  attack={attack}
                  attackStep={attackStep}
                  attackRunningKey={attackRunningKey}
                  attackError={attackError}
                  onRunAttack={runAttack}
                  onExitAttack={exitAttack}
                  onAttackStep={setAttackStep}
                  onPlayAttack={() => mapRef.current?.playAttack()}
                  onFix={setFix}
                />
              </div>
              <div role="tabpanel" id="panel-actions" aria-labelledby="tab-actions" hidden={tab !== "actions"} className="scroll-thin min-h-0 flex-1 overflow-y-auto">
                <ActionCentrePanel
                  graph={graph}
                  findings={findings}
                  auditLog={auditLog}
                  error={actionError}
                  onFocus={focusFinding}
                  onSelectNode={(id) => {
                    selectNode(id);
                    spot([id], []);
                  }}
                  onAsk={ask}
                  onRequestFix={setFix}
                />
              </div>
              <div role="tabpanel" id="panel-assistant" aria-labelledby="tab-assistant" hidden={tab !== "assistant"} className="min-h-0 flex-1 overflow-hidden">
                <AIAssistantPanel
                  graph={graph}
                  messages={messages}
                  asking={asking}
                  selection={selection}
                  simulation={simulation}
                  attack={attack}
                  onAsk={ask}
                  onCite={spot}
                  onClear={() => setMessages([])}
                />
              </div>
            </aside>
          )}
        </div>
      )}

      <StatusBar stats={graph.stats} workspace={workspace?.name ?? "workspace"} demo={demo} />

      {paletteOpen && <CommandPalette commands={commands} onClose={() => setPaletteOpen(false)} />}
      <RemediationDialog
        request={fix}
        findings={findings}
        onCancel={() => setFix(null)}
        onConfirm={async (req) => {
          const ok = await remediate(req);
          if (ok) setFix(null);
          return ok;
        }}
      />
      <ShortcutsDialog open={helpOpen} onClose={() => setHelpOpen(false)} />
      <ToastHost toasts={toasts} onDismiss={dismissToast} />
    </div>
  );
}

/* a.k.k. — Adhyayan Kiran Kumar */
