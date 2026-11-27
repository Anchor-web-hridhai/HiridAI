"use client";

import { useRef, useState } from "react";
import { ArrowLeft, ArrowRight, CheckCircle2, ChevronDown, ListChecks, Route, ShieldAlert, Sparkles, TriangleAlert, X } from "lucide-react";
import { CATEGORY_META, TYPE_META, prettyRelationship } from "@/lib/theme";
import { useReveal } from "@/lib/useReveal";
import type {
  BlastRadius,
  Finding,
  GraphNode,
  GraphPayload,
  NodeType,
  PermissionPassport,
  Selection,
} from "@/lib/types";
import {
  Badge,
  Banner,
  Button,
  PathChainView,
  ScopeChip,
  SectionTitle,
  Segmented,
  SensitivityBadge,
  SeverityBadge,
  TypeIcon,
} from "./ui";

interface Props {
  graph: GraphPayload;
  findings: Finding[];
  selection: Selection;
  blast: BlastRadius | null;
  blastLoading: boolean;
  onBack: () => void;
  onTraceBlast: (nodeId: string) => void;
  onClearBlast: () => void;
  onSelectNode: (id: string) => void;
  onSelectEdge: (id: string) => void;
  onFocusFinding: (f: Finding) => void;
  onAsk: (question: string) => void;
}

export default function InspectorDrawer(props: Props) {
  const { graph, selection } = props;
  const labels = Object.fromEntries(graph.nodes.map((n) => [n.id, n.label]));
  const types = Object.fromEntries(graph.nodes.map((n) => [n.id, n.type])) as Record<string, NodeType>;
  if (!selection) return null;

  if (selection.kind === "edge") {
    const edge = graph.edges.find((e) => e.id === selection.id);
    if (!edge) return <Gone onBack={props.onBack} />;
    return <EdgeView edge={edge} labels={labels} types={types} {...props} />;
  }
  const node = graph.nodes.find((n) => n.id === selection.id);
  if (!node) return <Gone onBack={props.onBack} />;
  return <NodeView node={node} labels={labels} types={types} {...props} />;
}

function Gone({ onBack }: { onBack: () => void }) {
  return (
    <div className="p-6 text-center">
      <p className="text-sm text-ink-dim">This entity no longer exists in the live graph.</p>
      <Button className="mt-3" size="sm" onClick={onBack} icon={<ArrowLeft className="h-3.5 w-3.5" />}>
        Back to overview
      </Button>
    </div>
  );
}

function Crumb({ onBack, kind }: { onBack: () => void; kind: string }) {
  return (
    <div className="mb-3 flex items-center justify-between">
      <button
        type="button"
        onClick={onBack}
        className="flex items-center gap-1.5 rounded-md px-1.5 py-1 text-xs text-ink-dim transition hover:bg-surface hover:text-ink"
      >
        <ArrowLeft aria-hidden="true" className="h-3.5 w-3.5" /> Overview
      </button>
      <span className="font-data text-[10px] uppercase tracking-[0.18em] text-ink-dim">{kind}</span>
    </div>
  );
}

const TYPE_RING: Record<NodeType, string> = {
  user: "bg-surface ring-line-strong",
  app: "bg-open/10 ring-open/40",
  ai_agent: "bg-agent/10 ring-agent/40",
  resource: "bg-surface ring-line-strong",
  device: "bg-surface ring-line-strong",
};

// ------------------------------------------------------------------------------- node
function NodeView({
  node,
  labels,
  types,
  graph,
  findings,
  blast,
  blastLoading,
  onBack,
  onTraceBlast,
  onClearBlast,
  onSelectNode,
  onSelectEdge,
  onFocusFinding,
  onAsk,
}: Props & { node: GraphNode; labels: Record<string, string>; types: Record<string, NodeType> }) {
  const meta = TYPE_META[node.type];
  const outgoing = graph.edges.filter((e) => e.source === node.id);
  const incoming = graph.edges.filter((e) => e.target === node.id);
  const related = findings.filter((f) => f.subject_node_id === node.id || f.evidence.node_ids.includes(node.id));
  const tracing = blast?.source_id === node.id ? blast : null;
  const attrs = Object.entries(node.attributes).filter(([, v]) => typeof v !== "object");
  const [dir, setDir] = useState<"out" | "in">("out");
  const [moreOpen, setMoreOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  useReveal(rootRef, node.id);

  return (
    <div ref={rootRef} className="p-6">
      <Crumb onBack={onBack} kind={meta.label} />

      <div className="flex items-start gap-4">
        <span className={`flex h-14 w-14 shrink-0 items-center justify-center rounded-2xl ring-1 ${TYPE_RING[node.type]}`}>
          <meta.Icon aria-hidden="true" className={`h-7 w-7 ${meta.text}`} />
        </span>
        <div className="min-w-0 pt-0.5">
          <h2 className="text-xl font-semibold leading-tight">{node.label}</h2>
          <p className="font-data mt-1 text-xs text-ink-dim">{node.id}</p>
        </div>
      </div>

      <div className="mt-5 flex flex-wrap gap-2">
        <Badge className={node.status === "inactive" ? "border-risk/40 bg-risk/10 text-risk" : "border-safe/40 bg-safe/10 text-safe"}>
          <span aria-hidden="true" className={`h-1.5 w-1.5 rounded-full ${node.status === "inactive" ? "bg-risk" : "bg-safe"}`} />
          {node.status}
        </Badge>
        <SensitivityBadge sensitivity={node.sensitivity} />
        {node.risk_level && <SeverityBadge severity={node.risk_level} />}
      </div>

      <p className="mt-5 text-[13px] leading-relaxed text-ink">{node.description}</p>

      <dl className="mt-5 grid grid-cols-2 gap-3 text-xs">
        <Fact label="Department" value={node.department} />
        <Fact label="Owner" value={node.owner} />
      </dl>
      {attrs.length > 0 && (
        <div className="mt-3">
          <button
            type="button"
            aria-expanded={moreOpen}
            onClick={() => setMoreOpen((o) => !o)}
            className="flex items-center gap-1.5 rounded-md py-1 text-xs text-signal hover:underline"
          >
            <ChevronDown aria-hidden="true" className={`h-3.5 w-3.5 transition ${moreOpen ? "rotate-180" : "-rotate-90"}`} />
            {moreOpen ? "Hide details" : `More details (${attrs.length})`}
          </button>
          {moreOpen && (
            <dl className="mt-3 grid grid-cols-2 gap-3 text-xs">
              {attrs.map(([k, v]) => (
                <Fact key={k} label={k.replace(/_/g, " ")} value={typeof v === "boolean" ? (v ? "yes" : "no") : String(v)} mono />
              ))}
            </dl>
          )}
        </div>
      )}

      <div className="mt-7 flex gap-3">
        {tracing ? (
          <Button className="flex-1" onClick={onClearBlast} icon={<X className="h-4 w-4" />}>
            Clear Blast Radius
          </Button>
        ) : (
          <Button className="flex-1" variant="primary" loading={blastLoading} onClick={() => onTraceBlast(node.id)} icon={<Route className="h-4 w-4" />}>
            Trace Blast Radius
          </Button>
        )}
        <Button variant="violet" onClick={() => onAsk(`Explain the access and risk of ${node.label}.`)} icon={<Sparkles className="h-4 w-4" />}>
          Ask AI
        </Button>
      </div>

      {tracing && <BlastSummary blast={tracing} labels={labels} types={types} onSelectNode={onSelectNode} />}

      {related.length > 0 && (
        <div>
          <SectionTitle>Open findings ({related.length})</SectionTitle>
          <ul className="space-y-3">
            {related.map((f) => (
              <li key={f.id}>
                <button
                  type="button"
                  onClick={() => onFocusFinding(f)}
                  className="group w-full rounded-xl border border-line bg-raised p-4 text-left transition hover:border-signal/40 hover:bg-surface"
                >
                  <div className="mb-2 flex flex-wrap items-center gap-2">
                    <SeverityBadge severity={f.severity} />
                    <span className="text-xs text-ink-dim">{CATEGORY_META[f.category].label}</span>
                    <ArrowRight aria-hidden="true" className="ml-auto h-4 w-4 text-ink-dim transition group-hover:text-signal" />
                  </div>
                  <p className="text-[13px] leading-relaxed text-ink">{f.summary}</p>
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}

      <div>
        <SectionTitle
          right={
            <Segmented
              ariaLabel="Permission direction"
              value={dir}
              onChange={setDir}
              options={[
                { id: "out", label: "Holds", count: outgoing.length },
                { id: "in", label: "Granted to it", count: incoming.length },
              ]}
            />
          }
        >
          Permissions
        </SectionTitle>
        <EdgeList
          edges={dir === "out" ? outgoing : incoming}
          labels={labels}
          types={types}
          direction={dir}
          onSelectEdge={onSelectEdge}
        />
      </div>
    </div>
  );
}

function Fact({ label, value, mono = false }: { label: string; value: string; mono?: boolean }) {
  return (
    <div className="rounded-xl border border-line bg-raised px-3.5 py-2.5">
      <dt className="text-[11px] uppercase tracking-wider text-ink-dim">{label}</dt>
      <dd className={`mt-1 truncate text-[13px] ${mono ? "font-data" : ""}`} title={value}>
        {value}
      </dd>
    </div>
  );
}

function EdgeList({
  edges,
  labels,
  types,
  direction,
  onSelectEdge,
}: {
  edges: PermissionPassport[];
  labels: Record<string, string>;
  types: Record<string, NodeType>;
  direction: "in" | "out";
  onSelectEdge: (id: string) => void;
}) {
  if (!edges.length) {
    return <p className="rounded-lg border border-dashed border-line p-3 text-center text-xs text-ink-dim">No permissions in this direction.</p>;
  }
  return (
    <ul className="space-y-3">
      {edges.map((e) => {
        const other = direction === "out" ? e.target : e.source;
        return (
          <li key={e.id}>
            <button
              type="button"
              onClick={() => onSelectEdge(e.id)}
              className={`group w-full rounded-xl border bg-raised px-4 py-3 text-left transition hover:bg-surface ${
                e.drifted_scopes.length ? "border-drift/40 hover:border-drift/70" : "border-line hover:border-signal/50"
              }`}
            >
              <div className="flex items-center gap-2 text-[13px]">
                {types[other] && <TypeIcon type={types[other]} className="h-4 w-4" />}
                <span className="truncate font-medium">{labels[other] ?? "?"}</span>
                <span className="shrink-0 text-ink-dim">· {prettyRelationship(e.relationship)}</span>
                {e.drifted_scopes.length > 0 && (
                  <Badge className="ml-auto border-drift/40 bg-drift/10 text-drift">drift</Badge>
                )}
                <ArrowRight aria-hidden="true" className={`h-3.5 w-3.5 shrink-0 text-ink-dim transition group-hover:text-signal ${e.drifted_scopes.length ? "" : "ml-auto"}`} />
              </div>
              <div className="mt-2.5 flex flex-wrap gap-1.5">
                {e.actual_scope.map((s) => (
                  <ScopeChip key={s} scope={s} tone={e.drifted_scopes.includes(s) ? "drift" : "default"} />
                ))}
              </div>
            </button>
          </li>
        );
      })}
    </ul>
  );
}

function BlastSummary({
  blast,
  labels,
  types,
  onSelectNode,
}: {
  blast: BlastRadius;
  labels: Record<string, string>;
  types: Record<string, NodeType>;
  onSelectNode: (id: string) => void;
}) {
  return (
    <div className="mt-4 rounded-xl border border-signal/30 bg-signal/[0.06] p-3">
      <div className="flex items-center gap-2 text-[11px] font-medium uppercase tracking-wider text-signal">
        <Route aria-hidden="true" className="h-3.5 w-3.5" /> Blast radius · Theoretical reachability
      </div>
      <p className="mt-1.5 text-xs leading-snug text-ink">
        If {labels[blast.source_id]} were compromised, <strong>{blast.reachable_nodes.length}</strong> downstream entit
        {blast.reachable_nodes.length === 1 ? "y" : "ies"} could be reached
        {blast.critical_paths.length ? (
          <>
            , including <strong>{blast.critical_paths.length}</strong> high/critical resource(s).
          </>
        ) : ( "."
        )}
      </p>
      {blast.critical_paths.length > 0 && (
        <ul className="mt-2.5 space-y-2">
          {blast.critical_paths.map((c) => (
            <li key={c.target} className="rounded-lg border border-risk/25 bg-risk/[0.05] p-2">
              <PathChainView nodes={c.nodes} labels={labels} types={types} onNodeClick={onSelectNode} tone="risk" />
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

// ------------------------------------------------------------------------------- edge
function EdgeView({
  edge,
  labels,
  types,
  graph,
  findings,
  onBack,
  onSelectNode,
  onFocusFinding,
  onAsk,
}: Props & { edge: PermissionPassport; labels: Record<string, string>; types: Record<string, NodeType> }) {
  const src = graph.nodes.find((n) => n.id === edge.source);
  const drifted = new Set(edge.drifted_scopes);
  const finding = findings.find((f) => f.evidence.edge_ids.includes(edge.id));
  const rootRef = useRef<HTMLDivElement>(null);
  useReveal(rootRef, edge.id);

  return (
    <div ref={rootRef} className="p-6">
      <Crumb onBack={onBack} kind="Permission Passport" />

      {/* passport card */}
      <div className="overflow-hidden rounded-2xl border border-line-strong bg-raised">
        <div className="flex items-center justify-between border-b border-line px-4 py-2.5">
          <span className="font-data text-[10px] uppercase tracking-[0.2em] text-signal">Passport</span>
          <span className="font-data text-[10px] text-ink-dim">{edge.id}</span>
        </div>
        <div className="space-y-3 p-4">
          <PassportParty id={edge.source} label={labels[edge.source]} type={types[edge.source]} role="Holder" onClick={onSelectNode} />
          <div className="flex items-center gap-2 pl-4 text-[11px] text-ink-dim">
            <span className="h-4 w-px bg-line-strong" />
            <ArrowRight aria-hidden="true" className="h-3 w-3 rotate-90" /> {prettyRelationship(edge.relationship)}
          </div>
          <PassportParty id={edge.target} label={labels[edge.target]} type={types[edge.target]} role="Target" onClick={onSelectNode} />
        </div>
      </div>

      {/* verdict banner */}
      <div className="mt-3">
        {edge.drifted_scopes.length > 0 ? (
          <Banner tone="error">
            <strong>Purpose drift:</strong> {edge.drifted_scopes.length} permission(s) were never approved (
            <span className="font-data">{edge.drifted_scopes.join(", ")}</span>).
          </Banner>
        ) : src?.status === "inactive" ? (
          <Banner tone="error">
            <strong>Permission afterlife:</strong> the holder is inactive, yet this permission is still live.
          </Banner>
        ) : !edge.grants_data_access ? (
          <Banner tone="info">Metadata-only scope: this edge opens no data path into its target.</Banner>
        ) : (
          <Banner tone="ok">Observed scope matches what was approved.</Banner>
        )}
      </div>

      <SectionTitle>Intended purpose</SectionTitle>
      <p className="text-[13px] leading-relaxed">{edge.intended_purpose}</p>

      <div className="mt-6 grid grid-cols-2 gap-3">
        <div className="rounded-xl border border-line bg-raised p-3.5">
          <div className="mb-2.5 text-[11px] uppercase tracking-wider text-ink-dim">Approved scope</div>
          <div className="flex flex-wrap gap-1">
            {edge.intended_scope.map((s) => (
              <ScopeChip key={s} scope={s} tone="ok" />
            ))}
          </div>
        </div>
        <div className={`rounded-xl border p-3.5 ${edge.drifted_scopes.length ? "border-drift/40 bg-drift/[0.05]" : "border-line bg-raised"}`}>
          <div className="mb-2.5 text-[11px] uppercase tracking-wider text-ink-dim">Observed scope (live)</div>
          <div className="flex flex-wrap gap-1">
            {edge.actual_scope.map((s) => (
              <ScopeChip key={s} scope={s} tone={drifted.has(s) ? "drift" : "default"} />
            ))}
          </div>
        </div>
      </div>

      <dl className="mt-6 grid grid-cols-3 gap-3 text-xs">
        <Fact label="Owner" value={edge.owner} />
        <Fact label="Approved by" value={edge.approved_by} />
        <Fact label="Approved" value={edge.approved_date ?? "n/a"} mono />
      </dl>

      <div className="mt-7 flex flex-wrap gap-3">
        {finding && (
          <Button variant="primary" onClick={() => onFocusFinding(finding)} icon={<ListChecks className="h-4 w-4" />}>
            Fix in Action Centre
          </Button>
        )}
        <Button variant="violet" onClick={() => onAsk(`Explain the Permission Passport ${edge.id}.`)} icon={<Sparkles className="h-4 w-4" />}>
          Ask AI to explain this passport
        </Button>
      </div>
      {finding && (
        <p className="mt-3 flex items-center gap-1.5 text-[11px] text-ink-dim">
          {finding.severity === "critical" || finding.severity === "high" ? (
            <ShieldAlert aria-hidden="true" className="h-3.5 w-3.5 text-drift" />
          ) : (
            <TriangleAlert aria-hidden="true" className="h-3.5 w-3.5" />
          )}
          Part of finding <span className="font-data">{finding.id}</span>
        </p>
      )}
      {!finding && edge.drifted_scopes.length === 0 && (
        <p className="mt-3 flex items-center gap-1.5 text-[11px] text-ink-dim">
          <CheckCircle2 aria-hidden="true" className="h-3.5 w-3.5 text-safe" /> No open finding involves this permission.
        </p>
      )}
    </div>
  );
}

function PassportParty({
  id,
  label,
  type,
  role,
  onClick,
}: {
  id: string;
  label: string;
  type?: NodeType;
  role: string;
  onClick: (id: string) => void;
}) {
  return (
    <button
      type="button"
      onClick={() => onClick(id)}
      className="flex w-full items-center gap-2.5 rounded-lg border border-line bg-raised px-2.5 py-2 text-left transition hover:border-signal/50"
    >
      <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md bg-surface">
        {type && <TypeIcon type={type} className="h-4 w-4" />}
      </span>
      <span className="min-w-0">
        <span className="block text-[10px] uppercase tracking-wider text-ink-dim">{role}</span>
        <span className="block truncate text-sm font-medium">{label}</span>
      </span>
    </button>
  );
}

// adhyayan kiran kumar · anchor
