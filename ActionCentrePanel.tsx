"use client";

import { useRef, useState } from "react";
import {
  ArrowRight,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Crosshair,
  History,
  ScanSearch,
  Search,
  Sparkles,
} from "lucide-react";
import { CATEGORY_META, SEVERITY_META } from "@/lib/theme";
import { useReveal } from "@/lib/useReveal";
import type { AuditEntry, Finding, FixRequest, GraphPayload, NodeType, Severity } from "@/lib/types";
import {
  Badge,
  Banner,
  Button,
  EmptyState,
  PanelHeader,
  PathChainView,
  SeverityBar,
  TypeIcon,
} from "./ui";

interface Props {
  graph: GraphPayload;
  findings: Finding[];
  auditLog: AuditEntry[];
  error: string | null;
  onFocus: (finding: Finding) => void;
  onSelectNode: (id: string) => void;
  onAsk: (question: string) => void;
  /** open the shared confirm-with-impact dialog for this fix */
  onRequestFix: (req: FixRequest) => void;
}

export default function ActionCentrePanel({ graph, findings, auditLog, error, onFocus, onSelectNode, onAsk, onRequestFix }: Props) {
  const labels = Object.fromEntries(graph.nodes.map((n) => [n.id, n.label]));
  const types = Object.fromEntries(graph.nodes.map((n) => [n.id, n.type])) as Record<string, NodeType>;
  const [open, setOpen] = useState<Record<string, boolean>>({});
  const [sev, setSev] = useState<Severity | "all">("all");
  const [query, setQuery] = useState("");
  const [auditOpen, setAuditOpen] = useState(false);

  const listRef = useRef<HTMLUListElement>(null);

  const counts = graph.stats.findings_by_severity;
  const q = query.trim().toLowerCase();
  const visible = findings.filter(
    (f) =>
      (sev === "all" || f.severity === sev) &&
      (!q ||
        `${f.title} ${f.summary} ${labels[f.subject_node_id] ?? ""} ${CATEGORY_META[f.category].label}`.toLowerCase().includes(q)),
  );
  useReveal(listRef, `${sev}|${q}|${visible.map((f) => f.id).join(",")}`, { step: 40, distance: 8 });

  const sevOptions: (Severity | "all")[] = ["all", ...(Object.keys(SEVERITY_META) as Severity[]).filter((s) => counts[s] > 0)];

  return (
    <div className="space-y-6 p-6">
      <PanelHeader
        n="03"
        label="action centre"
        title="action centre."
        right={<Badge className="font-data border-line-strong text-ink">{findings.length} open</Badge>}
      >
        Found by deterministic graph analysis. Every action shows its impact first and needs your confirmation.
      </PanelHeader>

      {findings.length > 0 && (
        <div className="space-y-4">
          <SeverityBar counts={counts} />
          <div className="flex flex-wrap items-center gap-3">
            <div role="group" aria-label="Filter by severity" className="flex flex-wrap gap-2">
              {sevOptions.map((s) => {
                const on = sev === s;
                return (
                  <button
                    key={s}
                    type="button"
                    aria-pressed={on}
                    onClick={() => setSev(s)}
                    className={`flex items-center gap-2 rounded-full border px-3.5 py-1.5 text-[13px] capitalize transition ${
                      on ? "border-signal bg-signal/15 text-ink" : "border-line bg-raised text-ink-dim hover:text-ink"
                    }`}
                  >
                    {s !== "all" && <span className={`h-2 w-2 rounded-full ${SEVERITY_META[s].dot}`} />}
                    {s}
                  </button>
                );
              })}
            </div>
            <label className="relative ml-auto min-w-[150px] flex-1 sm:max-w-[200px]">
              <span className="sr-only">Filter findings</span>
              <Search aria-hidden="true" className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-dim" />
              <input
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Filter…"
                className="w-full rounded-lg border border-line bg-midnight/70 py-2 pl-9 pr-3 text-[13px] text-ink placeholder:text-ink-dim/60 focus:border-signal focus:outline-none"
              />
            </label>
          </div>
        </div>
      )}

      {error && <Banner tone="error">{error}</Banner>}

      {findings.length === 0 ? (
        <EmptyState
          icon={<CheckCircle2 aria-hidden="true" className="h-5 w-5 text-safe" />}
          title="No open findings"
          action={
            <Button size="sm" variant="violet" icon={<Sparkles className="h-3.5 w-3.5" />} onClick={() => onAsk("Audit our AI agents")}>
              Audit AI agents
            </Button>
          }
        >
          Every detector is clean. New findings appear here as your sources change.
        </EmptyState>
      ) : visible.length === 0 ? (
        <EmptyState icon={<ScanSearch aria-hidden="true" className="h-5 w-5 text-ink-dim" />} title="No findings match">
          Try another severity or clear the filter.
        </EmptyState>
      ) : (
        <ul ref={listRef} className="space-y-5">
          {visible.map((f) => {
            const ra = f.recommended_action;
            const expanded = open[f.id] ?? false;
            const isRevoke = ra?.action === "revoke_edge";
            const fixLabel = ra ? fixButtonLabel(f.category, ra.action) : "";
            const subject = graph.nodes.find((n) => n.id === f.subject_node_id);
            const m = SEVERITY_META[f.severity];
            const border = { critical: "border-l-risk", high: "border-l-drift", medium: "border-l-open", low: "border-l-safe" }[f.severity];
            return (
              <li key={f.id} className={`rounded-2xl border border-line border-l-4 bg-raised p-5 ${border}`}>
                <div className="flex flex-wrap items-center gap-2">
                  <Badge className={`font-data uppercase tracking-wide ${m.chip}`}>{m.label}</Badge>
                  <Badge className={CATEGORY_META[f.category].chip}>{CATEGORY_META[f.category].label}</Badge>
                </div>

                <h3 className="mt-3.5 text-[15px] font-semibold leading-snug">{f.title}</h3>
                <p className="mt-2 text-[13px] leading-relaxed text-ink-dim">{f.summary}</p>

                {ra && (
                  <Button
                    variant={isRevoke ? "danger" : "warn"}
                    className="mt-5 w-full py-2.5"
                    onClick={() => onRequestFix({ title: f.title, action: ra.action, edgeIds: ra.edge_ids, finding: f })}
                  >
                    {fixLabel}
                  </Button>
                )}

                {f.guidance.length > 0 && (
                  <div className="mt-4 rounded-lg border border-line bg-midnight/40 px-3.5 py-3">
                    <p className="label-mono !text-[10px]">how to fix</p>
                    <ol className="mt-2 list-decimal space-y-1.5 pl-4 text-[12.5px] leading-snug text-ink-2">
                      {f.guidance.map((g) => (
                        <li key={g}>{g}</li>
                      ))}
                    </ol>
                    <p className="mt-2.5 text-[11px] leading-snug text-ink-dim">The finding clears by itself on the next device check-in or source sync once this is done.</p>
                  </div>
                )}

                <div className="mt-3 flex items-center justify-between gap-2">
                  <button
                    type="button"
                    aria-expanded={expanded}
                    onClick={() => setOpen((o) => ({ ...o, [f.id]: !expanded }))}
                    className="flex items-center gap-1.5 rounded-md px-1 py-1 text-xs text-signal hover:underline"
                  >
                    {expanded ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
                    {expanded ? "Hide details" : "Details"}
                  </button>
                  <div className="flex gap-1">
                    {f.category === "purpose_drift" && ra?.action === "tighten_scope" && (
                      <Button
                        size="sm"
                        variant="ghost"
                        icon={<CheckCircle2 className="h-3.5 w-3.5" />}
                        onClick={() => onRequestFix({ title: f.title, action: "approve_scope", edgeIds: ra.edge_ids, finding: f })}
                      >
                        Approve
                      </Button>
                    )}
                    <Button size="sm" variant="ghost" icon={<Crosshair className="h-3.5 w-3.5" />} onClick={() => onFocus(f)}>
                      Locate
                    </Button>
                    <Button size="sm" variant="ghost" icon={<Sparkles className="h-3.5 w-3.5" />} onClick={() => onAsk(`Explain finding ${f.id}`)}>
                      Explain
                    </Button>
                  </div>
                </div>

                {expanded && (
                  <div className="mt-4 space-y-5 border-t border-line pt-5">
                    <div className="flex flex-wrap items-center gap-2 text-xs text-ink-dim">
                      <Badge className="border-line bg-raised text-ink-dim">
                        {f.observation === "confirmed_observation" ? "Confirmed observation" : "Theoretical reachability"}
                      </Badge>
                      {subject && (
                        <button
                          type="button"
                          onClick={() => onSelectNode(subject.id)}
                          className="inline-flex items-center gap-1.5 rounded-md border border-line bg-raised px-2 py-1 text-ink transition hover:border-signal/50"
                        >
                          <TypeIcon type={subject.type} className="h-3.5 w-3.5" />
                          {subject.label}
                          <ArrowRight aria-hidden="true" className="h-3 w-3 text-ink-dim" />
                        </button>
                      )}
                    </div>

                    {f.evidence.paths.length > 0 && (
                      <div>
                        <p className="mb-2.5 text-[11px] uppercase tracking-wider text-ink-dim">Paths (longest first)</p>
                        <div className="space-y-2.5">
                          {[...f.evidence.paths]
                            .sort((a, b) => b.hops - a.hops)
                            .map((c, i) => (
                              <PathChainView key={i} nodes={c.nodes} labels={labels} types={types} />
                            ))}
                        </div>
                      </div>
                    )}

                    <div>
                      <p className="mb-2.5 text-[11px] uppercase tracking-wider text-ink-dim">Evidence</p>
                      <ul className="space-y-2 border-l border-line pl-3.5">
                        {f.evidence.facts.map((fact, i) => (
                          <li key={i} className="text-xs leading-relaxed text-ink">
                            {fact}
                          </li>
                        ))}
                      </ul>
                      <p className="font-data mt-2.5 text-[11px] text-ink-dim">edges: {f.evidence.edge_ids.join(", ")}</p>
                    </div>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}

      {auditLog.length > 0 && (
        <div className="rounded-xl border border-line bg-raised">
          <button
            type="button"
            aria-expanded={auditOpen}
            onClick={() => setAuditOpen((v) => !v)}
            className="flex w-full items-center gap-2 px-3 py-2.5 text-left text-xs font-medium"
          >
            <History aria-hidden="true" className="h-3.5 w-3.5 text-ink-dim" />
            Audit trail
            <Badge className="font-data border-line-strong bg-raised text-ink-dim">{auditLog.length}</Badge>
            <ChevronDown aria-hidden="true" className={`ml-auto h-3.5 w-3.5 text-ink-dim transition ${auditOpen ? "rotate-180" : ""}`} />
          </button>
          {auditOpen && (
            <ol className="space-y-1.5 border-t border-line p-2.5">
              {[...auditLog].reverse().map((a) => (
                <li key={a.seq} className="rounded-md border border-line bg-raised p-2 text-[11px] leading-snug">
                  <div className="flex items-center gap-2">
                    <span className="font-data text-ink-dim">#{a.seq}</span>
                    <span className="font-data text-ink-dim">{new Date(a.timestamp).toLocaleTimeString()}</span>
                    <span className="font-data ml-auto text-safe">
                      {a.risk_score_before} → {a.risk_score_after}
                    </span>
                  </div>
                  <p className="mt-0.5 text-ink">{a.detail}</p>
                </li>
              ))}
            </ol>
          )}
        </div>
      )}

    </div>
  );
}

function fixButtonLabel(category: string, action: "revoke_edge" | "tighten_scope" | "approve_scope"): string {
  if (action === "tighten_scope") return "Tighten to Intended Scope";
  if (action === "approve_scope") return "Approve as intended";
  if (category === "device_posture") return "Quarantine device";
  return "Revoke Access";
}

// © Adhyayan Kiran Kumar
