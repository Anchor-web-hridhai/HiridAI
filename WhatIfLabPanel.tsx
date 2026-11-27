"use client";

import { useRef, useState } from "react";
import {
  ArrowRight,
  ChevronDown,
  History,
  Play,
  RotateCcw,
  ShieldAlert,
  ShieldCheck,
  ShieldX,
  Sparkles,
  X,
} from "lucide-react";
import { VERDICT_META } from "@/lib/theme";
import { useReveal } from "@/lib/useReveal";
import type {
  AttackRequest,
  AttackScenario,
  AttackSimulation,
  FixRequest,
  GraphPayload,
  NodeType,
  Scenario,
  SimHistoryItem,
  SimulateRequest,
  SimulationResult,
} from "@/lib/types";
import {
  Badge,
  Banner,
  Button,
  PanelHeader,
  PathChainView,
  ScopeChip,
  SectionTitle,
  Segmented,
  SensitivityBadge,
  TypeIcon,
} from "./ui";
import BreachLab from "./BreachLab";

interface Props {
  graph: GraphPayload;
  scenarios: Scenario[];
  simulation: SimulationResult | null;
  history: SimHistoryItem[];
  runningKey: string | null; // scenario id, "custom", "history", or null
  error: string | null;
  onRun: (req: SimulateRequest, key: string, title: string) => void;
  onExit: () => void;
  onSelectNode: (id: string) => void;
  onClearHistory: () => void;
  /** which lab is showing: grant a permission, or simulate a breach */
  mode: "grant" | "breach";
  onMode: (mode: "grant" | "breach") => void;
  /** open the custom proposal with this entity as the receiver (from the map's action bar) */
  prefill: { source: string; key: number } | null;
  // breach simulation
  attackScenarios: AttackScenario[];
  attack: AttackSimulation | null;
  attackStep: number | null;
  attackRunningKey: string | null;
  attackError: string | null;
  onRunAttack: (req: AttackRequest, key: string, title: string) => void;
  onExitAttack: () => void;
  onAttackStep: (step: number | null) => void;
  onPlayAttack: () => void;
  onFix: (req: FixRequest) => void;
  onAsk: (question?: string) => void;
}

const RELATIONSHIPS = ["accesses", "reads_from", "writes_to", "integrated_with", "delegates_to"];
const SCOPE_SUGGESTIONS = ["read:files", "write:files", "export:files", "read:drive_all", "admin:all"];
const GROUPS: { type: NodeType; label: string }[] = [
  { type: "user", label: "Users" },
  { type: "app", label: "Third-party apps" },
  { type: "ai_agent", label: "AI agents" },
  { type: "device", label: "Devices" },
  { type: "resource", label: "Resources & data" },
];

export default function WhatIfLabPanel({
  graph,
  scenarios,
  simulation,
  history,
  runningKey,
  error,
  onRun,
  onExit,
  onAsk,
  onSelectNode,
  onClearHistory,
  mode,
  onMode,
  prefill,
  attackScenarios,
  attack,
  attackStep,
  attackRunningKey,
  attackError,
  onRunAttack,
  onExitAttack,
  onAttackStep,
  onPlayAttack,
  onFix,
}: Props) {
  const labels = Object.fromEntries(graph.nodes.map((n) => [n.id, n.label]));
  const types = Object.fromEntries(graph.nodes.map((n) => [n.id, n.type])) as Record<string, NodeType>;
  const [customOpen, setCustomOpen] = useState(false);
  const [appliedPrefill, setAppliedPrefill] = useState(0);
  const [source, setSource] = useState("");
  const [target, setTarget] = useState("");
  const [relationship, setRelationship] = useState("reads_from");
  const [scopeText, setScopeText] = useState("");
  const [purpose, setPurpose] = useState("");

  // a "grant access" click on the map pre-selects the receiver (derived state, applied once per click)
  if (prefill && prefill.key !== appliedPrefill) {
    setAppliedPrefill(prefill.key);
    setSource(prefill.source);
    setCustomOpen(true);
  }

  const scopes = Array.from(new Set(scopeText.split(/[,\s]+/).map((s) => s.trim()).filter(Boolean)));
  const problems: string[] = [];
  if (source && target && source === target) problems.push("Source and target must be different entities.");
  const customValid = Boolean(source && target && source !== target && scopes.length);
  const busy = runningKey !== null;

  const addScope = (s: string) => {
    if (!scopes.includes(s)) setScopeText([...scopes, s].join(", "));
  };

  const options = (exclude?: string) =>
    GROUPS.map((g) => {
      const items = graph.nodes.filter((n) => n.type === g.type && n.id !== exclude);
      if (!items.length) return null;
      return (
        <optgroup key={g.type} label={g.label}>
          {items.map((n) => (
            <option key={n.id} value={n.id}>
              {n.label}
              {n.type === "resource" ? ` (${n.sensitivity})` : ""}
            </option>
          ))}
        </optgroup>
      );
    });

  return (
    <div className="p-6">
      <PanelHeader n="02" label="what-if lab" title={mode === "breach" ? "breach simulation." : "what-if permission lab."}>
        {mode === "breach"
          ? "Assume an attacker controls one entity. See exactly how far they get and which fix stops them. Nothing live changes."
          : "Preview a permission's blast radius before it is approved. Simulations run on a copy, so live permissions never change."}
      </PanelHeader>

      <div className="mt-6">
        <Segmented
          ariaLabel="Choose a simulation"
          value={mode}
          onChange={onMode}
          options={[
            { id: "grant", label: "grant a permission" },
            { id: "breach", label: "simulate a breach" },
          ]}
        />
      </div>

      {mode === "breach" && (
        <div className="mt-7">
          <BreachLab
            graph={graph}
            scenarios={attackScenarios}
            attack={attack}
            attackStep={attackStep}
            runningKey={attackRunningKey}
            error={attackError}
            onRun={onRunAttack}
            onExit={onExitAttack}
            onStep={onAttackStep}
            onPlay={onPlayAttack}
            onFix={onFix}
            onSelectNode={onSelectNode}
            onAsk={(q) => onAsk(q)}
          />
        </div>
      )}

      {mode === "grant" && error && (
        <div className="pt-2">
          <Banner tone="error">{error}</Banner>
        </div>
      )}

      {mode === "grant" && <>
      <SectionTitle>Preset scenarios</SectionTitle>
      <ul className="space-y-4">
        {scenarios.map((s) => {
          const active = simulation?.scenario_id === s.id;
          const src = graph.nodes.find((n) => n.id === s.proposal.source);
          return (
            <li
              key={s.id}
              className={`rounded-2xl border p-5 transition ${
                active ? "border-signal/60 bg-signal/[0.07] " : "border-line bg-raised hover:border-line-strong"
              }`}
            >
              <div className="flex items-start gap-3.5">
                <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-surface">
                  {src && <TypeIcon type={src.type} className="h-5 w-5" />}
                </span>
                <div className="min-w-0">
                  <h3 className="text-[15px] font-semibold leading-snug">{s.title}</h3>
                  <p className="mt-1.5 text-[13px] leading-relaxed text-ink-dim">{s.description}</p>
                </div>
              </div>
              <p className="mt-4 flex flex-wrap items-center gap-x-2 gap-y-1.5 text-xs text-ink-dim">
                <span className="text-ink">{labels[s.proposal.source]}</span>
                <ArrowRight aria-hidden="true" className="h-3 w-3" />
                <span className="text-ink">{labels[s.proposal.target]}</span>
                {s.proposal.actual_scope.map((sc) => (
                  <ScopeChip key={sc} scope={sc} />
                ))}
              </p>
              <Button
                className="mt-5 w-full py-2.5"
                variant={active ? "secondary" : "primary"}
                loading={runningKey === s.id}
                disabled={busy && runningKey !== s.id}
                onClick={() => onRun({ scenario_id: s.id }, s.id, s.title)}
                icon={active ? <RotateCcw className="h-4 w-4" /> : <Play className="h-4 w-4" />}
              >
                {active ? "Re-run simulation" : "Run Pre-Grant Simulation"}
              </Button>
            </li>
          );
        })}
      </ul>

      <div className="mt-5 rounded-2xl border border-line bg-raised">
        <button
          type="button"
          aria-expanded={customOpen}
          onClick={() => setCustomOpen((v) => !v)}
          className="flex w-full items-center gap-2 px-5 py-4 text-left text-sm font-medium"
        >
          <ChevronDown aria-hidden="true" className={`h-4 w-4 text-ink-dim transition ${customOpen ? "rotate-180" : "-rotate-90"}`} />
          Custom proposal
          <span className="ml-auto text-[11px] font-normal text-ink-dim">any entity, any scope</span>
        </button>
        {customOpen && (
          <form
            className="space-y-5 border-t border-line p-5"
            onSubmit={(e) => {
              e.preventDefault();
              if (!customValid) return;
              onRun(
                { source, target, relationship, actual_scope: scopes, intended_purpose: purpose.trim() || undefined }, "custom",
                `${labels[source]} → ${labels[target]}`,
              );
            }}
          >
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <Field label="Who receives access">
                <select value={source} onChange={(e) => setSource(e.target.value)} className={INPUT}>
                  <option value="">Select…</option>
                  {options()}
                </select>
              </Field>
              <Field label="What it can access">
                <select value={target} onChange={(e) => setTarget(e.target.value)} className={INPUT}>
                  <option value="">Select…</option>
                  {options(source)}
                </select>
              </Field>
            </div>
            <Field label="Relationship">
              <select value={relationship} onChange={(e) => setRelationship(e.target.value)} className={INPUT}>
                {RELATIONSHIPS.map((r) => (
                  <option key={r} value={r}>
                    {r.replace(/_/g, " ")}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="Scopes (comma separated)">
              <input
                value={scopeText}
                onChange={(e) => setScopeText(e.target.value)}
                placeholder="read:finance, export:files"
                className={`${INPUT} font-data`}
              />
              <div className="mt-1.5 flex flex-wrap gap-1">
                {SCOPE_SUGGESTIONS.map((s) => (
                  <button
                    key={s}
                    type="button"
                    onClick={() => addScope(s)}
                    className={`font-data rounded border px-1.5 py-0.5 text-[10px] transition ${
                      scopes.includes(s) ? "border-signal/50 bg-signal/15 text-ink" : "border-line text-ink-dim hover:border-signal/40 hover:text-ink"
                    }`}
                  >
                    + {s}
                  </button>
                ))}
              </div>
            </Field>
            <Field label="Business purpose (optional)">
              <input value={purpose} onChange={(e) => setPurpose(e.target.value)} placeholder="Why is this access requested?" className={INPUT} />
            </Field>
            {problems.map((p) => (
              <Banner key={p} tone="error">
                {p}
              </Banner>
            ))}
            <div className="flex gap-2">
              <Button type="submit" variant="primary" className="flex-1" disabled={!customValid || (busy && runningKey !== "custom")} loading={runningKey === "custom"} icon={<Play className="h-4 w-4" />}>
                Run Pre-Grant Simulation
              </Button>
              <Button
                onClick={() => {
                  setSource("");
                  setTarget("");
                  setScopeText("");
                  setPurpose("");
                }}
              >
                Clear
              </Button>
            </div>
          </form>
        )}
      </div>

      {simulation && <Result sim={simulation} labels={labels} types={types} onExit={onExit} onAsk={onAsk} onSelectNode={onSelectNode} />}

      {history.length > 0 && (
        <div>
          <SectionTitle
            right={
              <button type="button" onClick={onClearHistory} className="text-[11px] text-ink-dim hover:text-ink">
                Clear
              </button>
            }
          >
            Session history
          </SectionTitle>
          <ul className="space-y-1.5">
            {history.map((h) => {
              const v = VERDICT_META[h.verdict];
              return (
                <li key={h.id}>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => onRun(h.request, "history", h.title)}
                    className="group flex w-full items-center gap-2.5 rounded-lg border border-line bg-raised px-2.5 py-2 text-left transition hover:border-signal/40 hover:bg-surface disabled:opacity-60"
                  >
                    <History aria-hidden="true" className="h-3.5 w-3.5 shrink-0 text-ink-dim" />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-xs">{h.title}</span>
                      <span className="font-data text-[10px] text-ink-dim">{h.at}</span>
                    </span>
                    <span className={`font-data text-[11px] font-semibold ${v.text}`}>
                      {h.delta > 0 ? "+" : ""}
                      {h.delta}
                    </span>
                    <span className={`h-2 w-2 shrink-0 rounded-full ${v.bar}`} title={v.label} />
                    <Play aria-hidden="true" className="h-3 w-3 shrink-0 text-ink-dim opacity-0 transition group-hover:opacity-100" />
                  </button>
                </li>
              );
            })}
          </ul>
        </div>
      )}
      </>}
    </div>
  );
}

const INPUT ="w-full rounded-md border border-line-strong bg-midnight/70 px-2.5 py-2 text-sm text-ink placeholder:text-ink-dim/60 focus:border-signal focus:outline-none";

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label className="block">
      <span className="mb-1 block text-[11px] text-ink-dim">{label}</span>
      {children}
    </label>
  );
}

// ------------------------------------------------------------------------ result
function Result({
  sim,
  labels,
  types,
  onExit,
  onAsk,
  onSelectNode,
}: {
  sim: SimulationResult;
  labels: Record<string, string>;
  types: Record<string, NodeType>;
  onExit: () => void;
  onAsk: () => void;
  onSelectNode: (id: string) => void;
}) {
  const v = VERDICT_META[sim.verdict];
  const p = sim.proposal;
  const VerdictIcon = sim.verdict === "HIGH_RISK_BLOCK" ? ShieldX : sim.verdict === "REVIEW_REQUIRED" ? ShieldAlert : ShieldCheck;
  const ref = useRef<HTMLElement>(null);
  // anime.js: each block of the result slides in one after another, re-run for every new simulation
  useReveal(ref, `${sim.proposed_edge_id}:${sim.risk_score_after}:${sim.scenario_id ?? "custom"}`, { step: 70 });
  const [evidenceOpen, setEvidenceOpen] = useState(false);

  return (
    <section ref={ref} aria-label="Simulation result" className="mt-9 space-y-7 border-t border-line pt-8">
      <div className={`rounded-2xl border p-5 ${v.box}`}>
        <div className="flex items-center gap-4">
          <span className={`flex h-12 w-12 shrink-0 items-center justify-center rounded-xl bg-black/25 ${v.text}`}>
            <VerdictIcon aria-hidden="true" className="h-6 w-6" />
          </span>
          <div className="min-w-0">
            <div className={`font-data text-sm font-bold uppercase tracking-wider ${v.text}`}>{sim.verdict.replace(/_/g, " ")}</div>
            <p className="mt-1 text-[13px] leading-relaxed text-ink">{sim.verdict_reason}</p>
          </div>
        </div>
        <p className="mt-4 flex flex-wrap items-center gap-x-2 gap-y-1.5 text-xs text-ink-dim">
          <Badge className="border-line-strong bg-black/20 text-ink-dim">Simulated Outcome</Badge>
          <span className="text-ink">{labels[p.source]}</span>
          <ArrowRight aria-hidden="true" className="h-3 w-3" />
          <span className="text-ink">{labels[p.target]}</span>
          {p.actual_scope.map((s) => (
            <ScopeChip key={s} scope={s} />
          ))}
          {sim.merged_into_existing_edge && <span>(extends an existing grant)</span>}
        </p>
      </div>

      <div>
        <SectionTitle>Organisation risk score</SectionTitle>
        <div className="rounded-2xl border border-line bg-raised p-5">
          <div className="flex items-center gap-4">
            <span className="font-data text-2xl font-semibold text-ink-dim">{sim.risk_score_before}</span>
            <ArrowRight aria-hidden="true" className="h-5 w-5 text-ink-dim" />
            <span className={`font-data text-4xl font-bold ${v.text}`}>{sim.risk_score_after}</span>
            <span
              className={`font-data ml-auto rounded-lg border px-3 py-1.5 text-sm font-semibold ${v.box} ${v.text}`}
              aria-label={`Risk delta ${sim.risk_delta}`}
            >
              {sim.risk_delta > 0 ? "+" : ""}
              {sim.risk_delta}
            </span>
          </div>
          <div aria-hidden="true" className="relative mt-5 h-2 overflow-hidden rounded-full bg-surface">
            <div className={`absolute inset-y-0 left-0 ${v.bar} opacity-90 transition-all duration-700`} style={{ width: `${sim.risk_score_after}%` }} />
            <div className="absolute inset-y-[-2px] w-0.5 bg-white" style={{ left: `${sim.risk_score_before}%` }} />
          </div>
          <div className="font-data mt-2 flex justify-between text-[11px] text-ink-dim">
            <span>0</span>
            <span>baseline {sim.risk_score_before}</span>
            <span>100</span>
          </div>
        </div>
      </div>

      <div>
        <SectionTitle>Newly reachable sensitive resources ({sim.newly_exposed_nodes.length})</SectionTitle>
        {sim.newly_exposed_nodes.length === 0 ? (
          <Banner tone="ok">No high or critical resource becomes newly reachable from {labels[p.source]}.</Banner>
        ) : (
          <ul className="space-y-3">
            {sim.newly_exposed_nodes.map((n) => (
              <li key={n.id}>
                <button
                  type="button"
                  onClick={() => onSelectNode(n.id)}
                  className="flex w-full items-center gap-3 rounded-xl border border-risk/30 bg-risk/[0.07] px-4 py-3 text-left text-[13px] transition hover:border-risk/60"
                >
                  <TypeIcon type={n.type} className="h-4 w-4" />
                  <span className="min-w-0 flex-1 truncate">{n.label}</span>
                  <SensitivityBadge sensitivity={n.sensitivity} />
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>

      {sim.new_exposure_paths.length > 0 && (
        <div>
          <SectionTitle>Exposure paths</SectionTitle>
          <ul className="space-y-3">
            {sim.new_exposure_paths.map((c, i) => (
              <li key={`${c.nodes.join(">")}-${i}`} className="rounded-xl border border-risk/30 bg-risk/[0.05] p-3.5">
                <PathChainView nodes={c.nodes} labels={labels} types={types} tone="risk" />
              </li>
            ))}
          </ul>
        </div>
      )}

      <div>
        <button
          type="button"
          aria-expanded={evidenceOpen}
          onClick={() => setEvidenceOpen((o) => !o)}
          className="flex items-center gap-1.5 rounded-md py-1 text-xs text-signal hover:underline"
        >
          <ChevronDown aria-hidden="true" className={`h-3.5 w-3.5 transition ${evidenceOpen ? "rotate-180" : "-rotate-90"}`} />
          {evidenceOpen ? "Hide details" : "Details: before vs after and evidence"}
        </button>
        {evidenceOpen && (
          <div className="mt-4 space-y-5">
            <div className="grid grid-cols-2 gap-3 text-xs">
              <Reach title="Before" items={sim.before_reachable_sensitive.map((n) => n.label)} />
              <Reach title="After" items={sim.after_reachable_sensitive.map((n) => n.label)} highlight={sim.newly_exposed_nodes.map((n) => n.label)} />
            </div>
            <ul className="space-y-2.5 border-l border-line pl-3.5">
              {sim.evidence_summary.map((e, i) => (
                <li key={i} className="text-xs leading-relaxed text-ink">
                  <span className="font-data mr-1.5 text-[11px] uppercase text-drift">{e.label.split(" (")[0]}</span>
                  {e.text}
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>

      <div className="flex gap-3">
        <Button variant="violet" className="flex-1 py-2.5" onClick={() => onAsk()} icon={<Sparkles className="h-4 w-4" />}>
          Ask AI to Explain This Simulation
        </Button>
        <Button onClick={onExit} icon={<X className="h-4 w-4" />}>
          Exit
        </Button>
      </div>
    </section>
  );
}

function Reach({ title, items, highlight = [] }: { title: string; items: string[]; highlight?: string[] }) {
  return (
    <div className="rounded-xl border border-line bg-raised p-3.5">
      <div className="font-data mb-2 text-[11px] uppercase tracking-wider text-ink-dim">{title}</div>
      {items.length === 0 ? (
        <span className="text-ink-dim">No sensitive assets</span>
      ) : (
        <ul className="space-y-0.5">
          {items.map((l) => (
            <li key={l} className={highlight.includes(l) ? "font-medium text-risk" : "text-ink"}>
              {l}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

// signed: Adhyayan Kiran Kumar
