"use client";

import { useRef } from "react";
import { ArrowRight, Bot, CheckCircle2, ShieldAlert } from "lucide-react";
import { CATEGORY_META, SEVERITY_META, scoreColor } from "@/lib/theme";
import { useReveal } from "@/lib/useReveal";
import type { Finding, GraphPayload, Severity } from "@/lib/types";
import { Badge, PanelHeader, ScoreRing, SectionTitle, SeverityBar, Sparkline, TypeIcon } from "./ui";
import type { ScorePoint } from "./TopCommandBar";

interface Props {
  graph: GraphPayload;
  findings: Finding[];
  history: ScorePoint[];
  onSelectNode: (id: string) => void;
  onFocusFinding: (f: Finding) => void;
  onGoTab: (tab: "whatif" | "actions") => void;
}

/** Shown in the Inspector when nothing is selected: the organisation's posture at a glance. */
export default function OverviewPanel({ graph, findings, history, onSelectNode, onFocusFinding, onGoTab }: Props) {
  const ref = useRef<HTMLDivElement>(null);
  useReveal(ref, "overview", { step: 40, distance: 8 });
  const { risk_score: risk, stats } = graph;
  const color = scoreColor(risk.level);
  const delta = risk.score - (history[0]?.score ?? risk.score);
  const agents = graph.nodes.filter((n) => n.type === "ai_agent");
  const top = findings.slice(0, 3);
  const sevs = (Object.keys(SEVERITY_META) as Severity[]).filter((s) => stats.findings_by_severity[s] > 0);

  return (
    <div ref={ref} className="space-y-8 p-6">
      <PanelHeader n="01" label="overview" title="posture overview.">
        Select anything on the map to inspect it, or start with the top risks below.
      </PanelHeader>

      {/* score */}
      <div className="rounded-2xl border border-line bg-raised p-5">
        <div className="flex items-center gap-5">
          <ScoreRing score={risk.score} level={risk.level} size={92} stroke={8} />
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-data text-sm font-bold uppercase" style={{ color }}>
                {risk.level} risk
              </span>
              {delta !== 0 && (
                <Badge className={delta < 0 ? "border-safe/40 bg-safe/10 text-safe" : "border-risk/40 bg-risk/10 text-risk"}>
                  {delta < 0 ? "▼" : "▲"} {Math.abs(delta)} since reset
                </Badge>
              )}
            </div>
            <p className="mt-2 text-[13px] leading-relaxed text-ink-dim">
              {stats.active_findings === 0
                ? "No open findings. Every detector is clean."
                : `${stats.active_findings} open finding${stats.active_findings === 1 ? "" : "s"} across ${stats.total_nodes} entities.`}
            </p>
            {history.length > 1 && (
              <div className="mt-3">
                <Sparkline values={history.map((h) => h.score)} color={color} width={160} height={28} />
              </div>
            )}
          </div>
        </div>
        <div className="mt-5">
          <SeverityBar counts={stats.findings_by_severity} />
          {sevs.length > 0 && (
            <div className="mt-3 flex flex-wrap gap-x-5 gap-y-1">
              {sevs.map((s) => (
                <span key={s} className="flex items-center gap-2 text-xs text-ink-dim">
                  <span className={`h-2 w-2 rounded-full ${SEVERITY_META[s].dot}`} />
                  {SEVERITY_META[s].label}
                  <span className="font-data text-ink">{stats.findings_by_severity[s]}</span>
                </span>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* top risks */}
      <section>
        <SectionTitle
          right={
            findings.length > top.length ? (
              <button type="button" onClick={() => onGoTab("actions")} className="flex items-center gap-1 text-xs text-signal hover:underline">
                View all {findings.length} <ArrowRight aria-hidden="true" className="h-3 w-3" />
              </button>
            ) : undefined
          }
        >
          Top risks
        </SectionTitle>
        {top.length === 0 ? (
          <div className="flex items-center gap-3 rounded-xl border border-safe/30 bg-safe/[0.07] p-4 text-[13px] text-safe">
            <CheckCircle2 aria-hidden="true" className="h-4 w-4 shrink-0 text-safe" /> Nothing needs attention.
          </div>
        ) : (
          <ul className="space-y-3">
            {top.map((f) => {
              const subject = graph.nodes.find((n) => n.id === f.subject_node_id);
              return (
                <li key={f.id}>
                  <button
                    type="button"
                    onClick={() => onFocusFinding(f)}
                    className="group flex w-full items-start gap-3.5 rounded-xl border border-line bg-raised p-4 text-left transition hover:border-signal/40 hover:bg-surface"
                  >
                    <span className={`mt-1.5 h-2.5 w-2.5 shrink-0 rounded-full ${SEVERITY_META[f.severity].dot}`} />
                    <span className="min-w-0 flex-1">
                      <span className="block text-[13px] font-medium leading-snug">{f.title}</span>
                      <span className="mt-2 flex items-center gap-2 text-xs text-ink-dim">
                        {subject && <TypeIcon type={subject.type} className="h-3.5 w-3.5" />}
                        {CATEGORY_META[f.category].label}
                      </span>
                    </span>
                    <ArrowRight aria-hidden="true" className="mt-1 h-4 w-4 shrink-0 text-ink-dim transition group-hover:translate-x-0.5 group-hover:text-signal" />
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </section>

      {/* AI agent guardian */}
      <section>
        <SectionTitle>AI agents</SectionTitle>
        <ul className="space-y-3">
          {agents.map((a) => {
            const f = findings.find((x) => x.category === "ai_agent_exposure" && x.subject_node_id === a.id);
            const boundary = typeof a.attributes.stated_boundary === "string" ? a.attributes.stated_boundary : null;
            return (
              <li key={a.id}>
                <button
                  type="button"
                  onClick={() => onSelectNode(a.id)}
                  className="flex w-full items-center gap-3.5 rounded-xl border border-line bg-raised p-4 text-left transition hover:border-agent/50 hover:bg-surface"
                >
                  <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-agent/15 ring-1 ring-agent/40">
                    <Bot aria-hidden="true" className="h-5 w-5 text-agent" />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[13px] font-medium">{a.label}</span>
                    {boundary && <span className="mt-0.5 block truncate text-xs text-ink-dim">{boundary}</span>}
                  </span>
                  {f ? (
                    <Badge className="shrink-0 border-risk/40 bg-risk/10 text-risk">
                      <ShieldAlert aria-hidden="true" className="h-3 w-3" /> Exceeds
                    </Badge>
                  ) : (
                    <Badge className="shrink-0 border-safe/40 bg-safe/10 text-safe">
                      <CheckCircle2 aria-hidden="true" className="h-3 w-3" /> Within
                    </Badge>
                  )}
                </button>
              </li>
            );
          })}
        </ul>
      </section>
    </div>
  );
}

// signed: Adhyayan Kiran Kumar
