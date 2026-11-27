"use client";

import { memo, useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState } from "react";
import { useReducedMotion } from "motion/react";
import {
  AppWindow,
  Bot,
  Contact,
  Database,
  Download,
  FlaskConical,
  FolderOpen,
  GitBranch,
  Headset,
  ImageIcon,
  Landmark,
  Laptop,
  ListChecks,
  Maximize2,
  MessageSquareText,
  Mic,
  Minus,
  NotebookPen,
  Palette,
  PanelRightClose,
  PanelRightOpen,
  Pause,
  Pin,
  PinOff,
  Play,
  Plus,
  Rocket,
  Route,
  Shuffle,
  Skull,
  SkipBack,
  SkipForward,
  Sparkles,
  Tablet,
  User,
  X,
  type LucideIcon,
} from "lucide-react";
import { computeBends, freeEdgeGeometry, type FreeEdgeIn, type Pt } from "@/lib/freeLayout";
import { CARD_H, CARD_W, computeLayout, routeEdges, type EdgeGeometry, type Layout } from "@/lib/mapLayout";
import { useFreeLayout, useLayoutMode, type LayoutMode } from "@/lib/useFreeLayout";
import { COLORS, SEVERITY_META, TYPE_META, prettyRelationship } from "@/lib/theme";
import type {
  AttackSimulation,
  BlastRadius,
  Finding,
  GraphNode,
  GraphPayload,
  PermissionPassport,
  Selection,
  SimulationResult,
  Spotlight,
} from "@/lib/types";
import { Badge, IconButton, ScopeChip, Segmented, SensitivityBadge, SeverityBadge, TypeIcon } from "./ui";

const C = COLORS;

type Filter = "all" | "users" | "apps" | "agents" | "sensitive" | "risks";

const FILTERS: { id: Filter; label: string }[] = [
  { id: "all", label: "All" },
  { id: "users", label: "Users" },
  { id: "apps", label: "Apps" },
  { id: "agents", label: "AI Agents" },
  { id: "sensitive", label: "Sensitive Data" },
  { id: "risks", label: "Risks Only" },
];

export interface TrustMapHandle {
  fit: () => void;
  zoomBy: (factor: number) => void;
  /** re-centre the whole map (palette action) */
  relayout: () => void;
  exportPng: () => void;
  /** replay the active breach simulation step by step */
  playAttack: () => void;
}

// --------------------------------------------------------------------------- icons
const ICON_BY_ID: Record<string, LucideIcon> = {
  app_quicknotes: NotebookPen,
  app_meetingbot: Mic,
  app_hrportal: Contact,
  app_designflow: Palette,
  app_helpdesk_sync: Headset,
  agent_support: MessageSquareText,
  agent_ops: Rocket,
  dev_maya_tablet: Tablet,
  dev_marcus_laptop: Laptop,
  res_finance_vault: Landmark,
  res_pii_db: Database,
  res_shared_drive: FolderOpen,
  res_eng_repo: GitBranch,
  res_marketing_assets: ImageIcon,
};
const ICON_BY_TYPE: Record<string, LucideIcon> = {
  user: User,
  app: AppWindow,
  ai_agent: Bot,
  resource: Database,
  device: Laptop,
};

function tintFor(n: GraphNode): string {
  if (n.type === "user") return C.ink;
  if (n.type === "device") return C.ink2;
  if (n.type === "app") return C.open;
  if (n.type === "ai_agent") return C.agent;
  return n.sensitivity === "critical" ? C.risk : n.sensitivity === "high" ? C.drift : C.dim;
}

const TYPE_SHORT: Record<string, string> = { user: "user", device: "device", app: "app", ai_agent: "agent", resource: "data" };

function wrap(text: string, max: number, lines = 2): string[] {
  const out: string[] = [];
  let cur = "";
  for (const w of text.split(/\s+/)) {
    const next = cur ? `${cur} ${w}` : w;
    if (next.length <= max) cur = next;
    else {
      if (cur) out.push(cur);
      cur = w;
    }
  }
  if (cur) out.push(cur);
  const clipped = out.slice(0, lines).map((l) => (l.length > max ? `${l.slice(0, max - 1)}…` : l));
  if (out.length > lines) clipped[lines - 1] = `${clipped[lines - 1].slice(0, max - 1)}…`;
  return clipped;
}

function matchesFilter(n: GraphNode, f: Filter): boolean {
  switch (f) {
    case "users":
      return n.type === "user";
    case "apps":
      return n.type === "app";
    case "agents":
      return n.type === "ai_agent";
    case "sensitive":
      return n.type === "resource" && (n.sensitivity === "high" || n.sensitivity === "critical");
    case "risks":
      return n.risk_level !== null || n.flags.length > 0;
    default:
      return true;
  }
}

// ----------------------------------------------------------------------- visual state
interface NodeVis {
  dim: boolean;
  ring?: string;
  pulse?: boolean;
  tint?: string; // card background wash
  tag?: { text: string; color: string; skull?: boolean };
  step?: number;
}

type ArrowKey = "ink" | "drift" | "risk" | "accent" | "safe";

interface EdgeVis {
  color: string;
  opacity: number;
  width: number;
  flow: "none" | "slow" | "fast";
  pulse: boolean;
  arrow: ArrowKey;
  label?: { text: string; color: string };
  step?: number;
  dashed?: boolean;
  z: number;
}

interface VisInput {
  graph: GraphPayload;
  findings: Finding[];
  hover: { kind: "node" | "edge"; id: string } | null;
  selection: Selection;
  filter: Filter;
  simulation: SimulationResult | null;
  blast: BlastRadius | null;
  attack: AttackSimulation | null;
  attackStep: number | null;
  spotlight: Spotlight | null;
}

const ARROW_BY_COLOR: Record<string, ArrowKey> = {
  [C.drift]: "drift",
  [C.risk]: "risk",
  [C.accent]: "accent", // (safe shares the mint value, so it maps to the same marker)
};

function computeVisuals(inp: VisInput): { nodes: Record<string, NodeVis>; edges: Record<string, EdgeVis> } {
  const { graph, findings, hover, selection, filter, simulation, blast, attack, attackStep, spotlight } = inp;
  const nodes: Record<string, NodeVis> = {};
  const edges: Record<string, EdgeVis> = {};
  const afterlife = new Set(findings.filter((f) => f.category === "permission_afterlife").flatMap((f) => f.evidence.edge_ids));

  graph.nodes.forEach((n) => {
    const flag = n.risk_level === "critical" ? C.risk : n.risk_level === "high" ? C.drift : n.risk_level === "medium" ? C.open : undefined;
    nodes[n.id] = { dim: false, ring: flag, pulse: Boolean(flag) };
  });
  graph.edges.forEach((e) => {
    const drift = e.drifted_scopes.length > 0;
    const after = afterlife.has(e.id);
    const risky = drift || after;
    const color = after ? C.risk : drift ? C.drift : C.ink;
    edges[e.id] = {
      color,
      opacity: risky ? 0.95 : 0.2,
      width: risky ? 1.8 : 1.3,
      flow: !e.grants_data_access ? "none" : risky ? "fast" : "slow",
      pulse: risky,
      arrow: after ? "risk" : drift ? "drift" : "ink",
      label: after ? { text: "afterlife", color: C.risk } : drift ? { text: "purpose drift", color: C.drift } : undefined,
      dashed: !e.grants_data_access,
      z: risky ? 3 : 1,
    };
  });

  const dimNode = (id: string) => {
    if (nodes[id]) nodes[id] = { dim: true };
  };
  const dimEdge = (id: string) => {
    if (edges[id]) edges[id] = { ...edges[id], opacity: Math.min(edges[id].opacity, 0.08), flow: "none", pulse: false, label: undefined, z: 0 };
  };
  const hotEdge = (id: string, color: string, fast = true, width = 2) => {
    if (edges[id]) edges[id] = { ...edges[id], color, opacity: 1, width, flow: fast ? "fast" : "slow", pulse: true, arrow: ARROW_BY_COLOR[color] ?? "ink", label: undefined, z: 5 };
  };

  if (attack) {
    const compromised = new Set(attack.compromised_nodes);
    const reachable = new Set(attack.reachable_edge_ids);
    const primary = attack.steps;
    const kmax = attackStep ?? primary.length - 1;
    const litNodes = new Set(primary.filter((s) => s.n <= kmax).map((s) => s.to_id));
    const litEdges = new Set(primary.filter((s) => s.n <= kmax && s.edge_id).map((s) => s.edge_id as string));
    const stepNodes = new Map(primary.map((s) => [s.to_id, s.n]));
    const stepEdges = new Map(primary.filter((s) => s.edge_id).map((s) => [s.edge_id as string, s]));
    const targetId = attack.primary_target_id;

    graph.nodes.forEach((n) => {
      const isEntry = n.id === attack.entry.id;
      const inChain = stepNodes.has(n.id);
      if (attackStep === null) {
        if (!compromised.has(n.id)) return void (nodes[n.id] = { dim: true });
        nodes[n.id] = {
          dim: false,
          ring: inChain || isEntry ? C.risk : `${C.risk}88`,
          pulse: false,
          tint: "#1b1110",
          step: inChain && !isEntry ? stepNodes.get(n.id) : undefined,
          tag: isEntry
            ? { text: "attacker entry", color: C.risk, skull: true }
            : attack.sensitive_reached.some((s) => s.id === n.id) && n.id === targetId
              ? { text: "breached", color: C.risk }
              : undefined,
        };
      } else {
        if (!litNodes.has(n.id)) return void (nodes[n.id] = { dim: true });
        const current = stepNodes.get(n.id) === attackStep;
        nodes[n.id] = {
          dim: false,
          ring: C.risk,
          pulse: current,
          tint: "#1b1110",
          step: !isEntry ? stepNodes.get(n.id) : undefined,
          tag: isEntry
            ? { text: "attacker entry", color: C.risk, skull: true }
            : n.id === targetId && kmax === primary.length - 1
              ? { text: "breached", color: C.risk }
              : undefined,
        };
      }
    });
    graph.edges.forEach((e) => {
      const st = stepEdges.get(e.id);
      if (attackStep === null) {
        if (st) {
          edges[e.id] = {
            color: C.risk,
            opacity: 1,
            width: st.status === "abuse" ? 2.6 : 2,
            flow: "fast",
            pulse: true,
            arrow: "risk",
            label: st.status === "abuse" ? { text: "abused", color: C.risk } : undefined,
            step: st.n,
            z: 6,
          };
        } else if (reachable.has(e.id)) {
          edges[e.id] = { ...edges[e.id], color: C.risk, opacity: 0.38, width: 1.4, flow: "slow", pulse: false, arrow: "risk", label: undefined, z: 2 };
        } else dimEdge(e.id);
      } else if (st && litEdges.has(e.id)) {
        const current = st.n === attackStep;
        edges[e.id] = {
          color: C.risk,
          opacity: current ? 1 : 0.75,
          width: current ? 3 : 2,
          flow: "fast",
          pulse: current,
          arrow: "risk",
          label: st.status === "abuse" ? { text: "abused", color: C.risk } : undefined,
          step: st.n,
          z: 6,
        };
      } else dimEdge(e.id);
    });
    return { nodes, edges };
  }

  if (simulation) {
    const safe = simulation.verdict === "LOW_RISK_SAFE";
    const p = simulation.proposal;
    const exposed = new Set(simulation.newly_exposed_nodes.map((n) => n.id));
    const pathNodes = new Set(simulation.new_exposure_paths.flatMap((c) => c.nodes));
    const pathEdges = new Set(simulation.new_exposure_paths.flatMap((c) => c.edge_ids));
    const involved = new Set<string>([p.source, p.target, ...exposed, ...pathNodes]);
    graph.nodes.forEach((n) => {
      if (!involved.has(n.id)) return void (nodes[n.id] = { dim: true });
      nodes[n.id] = {
        dim: false,
        ring: exposed.has(n.id) ? C.risk : n.id === p.source || n.id === p.target ? (safe ? C.safe : C.ink) : undefined,
        tint: exposed.has(n.id) ? "#1b1110" : undefined,
        tag: exposed.has(n.id) ? { text: "newly exposed", color: C.risk } : undefined,
      };
    });
    graph.edges.forEach((e) => (pathEdges.has(e.id) ? hotEdge(e.id, C.risk, true, 2.4) : dimEdge(e.id)));
    if (simulation.merged_into_existing_edge) hotEdge(simulation.proposed_edge_id, safe ? C.safe : C.risk, true, 2.6);
    return { nodes, edges };
  }

  if (blast) {
    const reach = new Set(blast.reachable_nodes.map((n) => n.id));
    const crit = new Set(blast.reachable_nodes.filter((n) => n.sensitivity === "critical" || n.sensitivity === "high").map((n) => n.id));
    const edgeSet = new Set(blast.reachable_edge_ids);
    graph.nodes.forEach((n) => {
      if (n.id !== blast.source_id && !reach.has(n.id)) return void (nodes[n.id] = { dim: true });
      nodes[n.id] = {
        dim: false,
        ring: n.type === "resource" && crit.has(n.id) ? C.risk : C.accent,
        tag: n.id === blast.source_id ? { text: "trace origin", color: C.accent } : undefined,
      };
    });
    graph.edges.forEach((e) => (edgeSet.has(e.id) ? hotEdge(e.id, C.accent, true, 2) : dimEdge(e.id)));
    return { nodes, edges };
  }

  // spotlight (finding focus / AI citation)
  if (spotlight) {
    spotlight.nodeIds.forEach((id) => {
      if (nodes[id]) nodes[id] = { ...nodes[id], ring: C.ink, pulse: true };
    });
    spotlight.edgeIds.forEach((id) => hotEdge(id, C.ink, true, 2.4));
  }

  if (filter !== "all") {
    const keep = new Set(graph.nodes.filter((n) => matchesFilter(n, filter)).map((n) => n.id));
    graph.nodes.forEach((n) => {
      if (!keep.has(n.id)) dimNode(n.id);
    });
    graph.edges.forEach((e) => {
      if (!keep.has(e.source) && !keep.has(e.target)) dimEdge(e.id);
    });
  }

  // selection: its connections light up
  if (selection?.kind === "node") {
    graph.edges.forEach((e) => {
      if (e.source === selection.id || e.target === selection.id) hotEdge(e.id, C.accent, true, 1.8);
    });
  } else if (selection?.kind === "edge") {
    hotEdge(selection.id, C.accent, true, 2.6);
  }

  // hover: spotlight the neighbourhood
  if (hover) {
    const near = new Set<string>();
    if (hover.kind === "node") {
      near.add(hover.id);
      graph.edges.forEach((e) => {
        if (e.source === hover.id || e.target === hover.id) {
          near.add(e.source);
          near.add(e.target);
          hotEdge(e.id, C.accent, true, 1.8);
        } else dimEdge(e.id);
      });
      graph.nodes.forEach((n) => {
        if (!near.has(n.id)) dimNode(n.id);
      });
    } else {
      const he = graph.edges.find((e) => e.id === hover.id);
      if (he) {
        hotEdge(he.id, C.accent, true, 2.4);
        graph.edges.forEach((e) => e.id !== he.id && dimEdge(e.id));
        graph.nodes.forEach((n) => n.id !== he.source && n.id !== he.target && dimNode(n.id));
      }
    }
  }
  return { nodes, edges };
}

// ------------------------------------------------------------------------- scene parts
function subtitleFor(n: GraphNode): { text: string; color: string } {
  if (n.status === "inactive") return { text: `inactive · ${n.department}`.toUpperCase().slice(0, 21), color: C.risk };
  if (n.type === "resource") {
    const color = n.sensitivity === "critical" ? C.risk : n.sensitivity === "high" ? C.drift : C.dim;
    return { text: `data · ${n.sensitivity}`.toUpperCase(), color };
  }
  return { text: `${TYPE_SHORT[n.type]} · ${n.department}`.toUpperCase().slice(0, 21), color: C.dim };
}

const NodeCard = memo(function NodeCard({
  node,
  at,
  vis,
  selected,
  hovered,
  free = false,
  pinned = false,
  dragging = false,
  onSelect,
  onHover,
  onDragStart,
  onUnpin,
}: {
  node: GraphNode;
  at: Pt;
  vis: NodeVis;
  selected: boolean;
  hovered: boolean;
  /** free view: the card can be dragged */
  free?: boolean;
  pinned?: boolean;
  dragging?: boolean;
  onSelect: (id: string) => void;
  onHover: (e: React.PointerEvent | null, id: string) => void;
  onDragStart?: (id: string, e: React.PointerEvent) => void;
  onUnpin?: (id: string) => void;
}) {
  // module-level lookup tables, so the icon component is stable across renders
  const Icon = ICON_BY_ID[node.id] ?? ICON_BY_TYPE[node.type] ?? Database;
  const tint = tintFor(node);
  const lines = wrap(node.label, 16);
  const sub = subtitleFor(node);
  const inactive = node.status === "inactive";
  const ring = selected ? C.accent : vis.ring;
  const border = selected ? C.accent : hovered ? C.ink2 : vis.ring ? `${vis.ring}cc` : "#e8ebe430";
  const textY = lines.length === 1 ? -4 : -9;
  return (
    <g
      data-hit
      data-nid={node.id}
      transform={`translate(${at.x} ${at.y})`}
      opacity={vis.dim ? 0.22 : 1}
      className={`${free ? (dragging ? "cursor-grabbing" : "cursor-grab") : "cursor-pointer"} transition-opacity duration-200`}
      onClick={() => onSelect(node.id)}
      onPointerDown={onDragStart ? (e) => onDragStart(node.id, e) : undefined}
      onDoubleClick={onUnpin ? () => onUnpin(node.id) : undefined}
      onPointerEnter={(e) => onHover(e, node.id)}
      onPointerMove={(e) => onHover(e, node.id)}
      onPointerLeave={() => onHover(null, node.id)}
    >
      {ring && (
        <rect
          x={-CARD_W / 2 - 5}
          y={-CARD_H / 2 - 5}
          width={CARD_W + 10}
          height={CARD_H + 10}
          rx={17}
          fill="none"
          stroke={ring}
          strokeWidth={1.4}
          className={vis.pulse ? "ring-pulse" : undefined}
          opacity={vis.pulse ? undefined : 0.45}
        />
      )}
      <rect
        x={-CARD_W / 2}
        y={-CARD_H / 2}
        width={CARD_W}
        height={CARD_H}
        rx={12}
        fill={vis.tint ?? "#121512"}
        stroke={border}
        strokeWidth={selected || vis.ring ? 1.6 : 1.2}
        strokeDasharray={inactive ? "4 4" : undefined}
      />
      {/* icon tile */}
      <rect x={-CARD_W / 2 + 10} y={-20} width={40} height={40} rx={10} fill={tint} fillOpacity={0.12} stroke={tint} strokeOpacity={0.4} strokeWidth={1} />
      <Icon x={-CARD_W / 2 + 19} y={-11} width={22} height={22} strokeWidth={1.7} color={tint} opacity={inactive ? 0.6 : 1} />
      {/* text */}
      <text x={-CARD_W / 2 + 60} y={textY} fontSize={13} fontWeight={600} fill={inactive ? "#8a9086" : "#e8ebe4"} style={{ letterSpacing: "-0.01em" }}>
        {lines.map((l, i) => (
          <tspan key={i} x={-CARD_W / 2 + 60} dy={i === 0 ? 0 : 15}>
            {l}
          </tspan>
        ))}
      </text>
      <text x={-CARD_W / 2 + 60} y={textY + lines.length * 15 + 3} fontSize={9.5} fill={sub.color} className="font-data" style={{ letterSpacing: "0.06em" }}>
        {sub.text}
      </text>
      {/* ports */}
      <circle cx={-CARD_W / 2} cy={0} r={3} fill="#0c0e0c" stroke={hovered || selected ? C.accent : "#e8ebe44d"} strokeWidth={1.2} />
      <circle cx={CARD_W / 2} cy={0} r={3} fill="#0c0e0c" stroke={hovered || selected ? C.accent : "#e8ebe44d"} strokeWidth={1.2} />
      {/* open-finding dot */}
      {node.risk_level && !vis.tint && <circle cx={CARD_W / 2 - 12} cy={-CARD_H / 2 + 12} r={3.6} fill={vis.ring ?? C.risk} />}
      {/* step badge (attack route) */}
      {vis.step !== undefined && (
        <g transform={`translate(${-CARD_W / 2 + 4} ${-CARD_H / 2 + 2})`}>
          <circle r={10} fill={C.risk} />
          <text textAnchor="middle" dy={4} fontSize={11} fontWeight={700} fill="#0c0e0c" className="font-data">
            {vis.step}
          </text>
        </g>
      )}
      {/* pin (free view): the card stays where it was dropped until released */}
      {pinned && (
        <g
          transform={`translate(${CARD_W / 2 - 6} ${-CARD_H / 2 - 2})`}
          className="cursor-pointer"
          onPointerDown={(e) => e.stopPropagation()}
          onDoubleClick={(e) => e.stopPropagation()}
          onClick={(e) => {
            e.stopPropagation();
            onUnpin?.(node.id);
          }}
        >
          <title>Pinned. Click to release it back to the physics.</title>
          <circle r={9.5} fill="#0c0e0c" stroke={C.accent} strokeWidth={1.2} />
          <Pin x={-5} y={-5} width={10} height={10} color={C.accent} strokeWidth={2.2} />
        </g>
      )}
      {/* tag */}
      {vis.tag && (
        <g transform={`translate(0 ${-CARD_H / 2 - 13})`}>
          <rect x={-(vis.tag.text.length * 3.5 + 16)} y={-9} width={vis.tag.text.length * 7 + 32} height={18} rx={9} fill="#0c0e0c" stroke={vis.tag.color} strokeWidth={1} />
          {vis.tag.skull && <Skull x={-(vis.tag.text.length * 3.5 + 8)} y={-6} width={12} height={12} color={vis.tag.color} strokeWidth={2} />}
          <text x={vis.tag.skull ? 5 : 0} textAnchor="middle" dy={3.5} fontSize={9.5} fill={vis.tag.color} className="font-data" style={{ letterSpacing: "0.08em" }}>
            {vis.tag.text.toUpperCase()}
          </text>
        </g>
      )}
    </g>
  );
});

const EdgeLine = memo(function EdgeLine({
  id,
  geo,
  vis,
  reduced,
  index,
  live = false,
  onSelect,
  onHover,
}: {
  id: string;
  geo: EdgeGeometry;
  vis: EdgeVis;
  reduced: boolean;
  index: number;
  /** free view: the geometry is rewritten every frame while cards move, so pulses follow the path by reference */
  live?: boolean;
  onSelect: (id: string) => void;
  onHover: (e: React.PointerEvent | null, id: string) => void;
}) {
  const flowClass = vis.flow === "none" ? "" : vis.flow === "fast" ? "edge-flow edge-flow-fast" : "edge-flow";
  const pathId = `ep-${id.replace(/[^A-Za-z0-9_-]/g, "_")}`;
  return (
    <g data-hit className="cursor-pointer" onClick={() => onSelect(id)} onPointerEnter={(e) => onHover(e, id)} onPointerMove={(e) => onHover(e, id)} onPointerLeave={() => onHover(null, id)}>
      {/* fat invisible hit area */}
      <path data-eid={id} data-role="d" d={geo.d} fill="none" stroke="transparent" strokeWidth={14} />
      <path
        data-eid={id}
        data-role="d"
        id={live ? pathId : undefined}
        d={geo.d}
        fill="none"
        stroke={vis.color}
        strokeOpacity={vis.opacity}
        strokeWidth={vis.width}
        strokeDasharray={vis.dashed ? "3 5" : undefined}
        markerEnd={`url(#arrow-${vis.arrow})`}
        style={{ transition: "stroke-opacity .2s, stroke-width .2s" }}
      />
      {flowClass && (
        <path data-eid={id} data-role="d" d={geo.d} fill="none" stroke={vis.color} strokeOpacity={Math.min(1, vis.opacity + 0.25)} strokeWidth={vis.flow === "fast" ? 3.4 : 2.6} className={flowClass} />
      )}
      {vis.pulse && !reduced && (
        <circle r={vis.width + 2} fill={vis.color}>
          <animateMotion dur={`${2.4 + (index % 3) * 0.4}s`} begin={`${-(index % 5) * 0.6}s`} repeatCount="indefinite" path={live ? undefined : geo.d}>
            {live && <mpath href={`#${pathId}`} />}
          </animateMotion>
        </circle>
      )}
      {vis.label && (
        <g data-eid={id} data-role="mid" transform={`translate(${geo.mid.x} ${geo.mid.y})`} pointerEvents="none">
          <rect x={-(vis.label.text.length * 3.2 + 8)} y={-9} width={vis.label.text.length * 6.4 + 16} height={18} rx={5} fill="#0c0e0c" stroke={vis.label.color} strokeWidth={1} />
          <text textAnchor="middle" dy={3.5} fontSize={9.5} fill={vis.label.color} className="font-data" style={{ letterSpacing: "0.06em" }}>
            {vis.label.text.toUpperCase()}
          </text>
        </g>
      )}
      {vis.step !== undefined && (
        <g data-eid={id} data-role="mid" data-dy={vis.label ? 18 : 0} transform={`translate(${geo.mid.x} ${geo.mid.y + (vis.label ? 18 : 0)})`} pointerEvents="none">
          <circle r={10} fill={C.risk} />
          <text textAnchor="middle" dy={4} fontSize={11} fontWeight={700} fill="#0c0e0c" className="font-data">
            {vis.step}
          </text>
        </g>
      )}
    </g>
  );
});

function Lanes({ layout }: { layout: Layout }) {
  return (
    <g pointerEvents="none">
      {layout.lanes.map((l) => (
        <g key={l.col}>
          <rect x={l.x} y={l.y} width={l.w} height={l.h} rx={22} fill="#0f120f" stroke="#e8ebe426" strokeWidth={1} />
          <text x={l.x + 22} y={32} fontSize={11.5} className="font-data" style={{ letterSpacing: "0.1em" }}>
            <tspan fill="#b3b8ad">{l.n}</tspan>
            <tspan fill="#8a9086" dx={8}>
              {l.title.toUpperCase()}
            </tspan>
          </text>
          <text x={l.x + 22} y={54} fontSize={12} fill="#8a9086">
            {l.desc}
          </text>
          <g transform={`translate(${l.x + l.w - 22} 32)`}>
            <text textAnchor="end" fontSize={11.5} fill="#8a9086" className="font-data">
              {l.entities}
              {l.flagged > 0 && (
                <tspan fill={C.drift} dx={8}>
                  ● {l.flagged}
                </tspan>
              )}
            </text>
          </g>
        </g>
      ))}
      {layout.subs.map((s) => (
        <g key={`${s.col}-${s.label}`}>
          <text x={s.x + 22} y={s.y + 4} fontSize={10} fill="#8a9086" className="font-data" style={{ letterSpacing: "0.1em" }}>
            {s.label.toUpperCase()}
          </text>
          <line x1={s.x + 22 + s.label.length * 7.4 + 10} x2={s.x + 244 - 22} y1={s.y} y2={s.y} stroke="#e8ebe41f" strokeWidth={1} />
        </g>
      ))}
    </g>
  );
}

const MARKERS: [ArrowKey, string][] = [
  ["ink", "#e8ebe4"],
  ["drift", C.drift],
  ["risk", C.risk],
  ["accent", C.accent],
  ["safe", C.safe],
];

// ---------------------------------------------------------------------------- component
interface Hover {
  kind: "node" | "edge";
  id: string;
  x: number;
  y: number;
  cw: number;
  ch: number;
}

interface Props {
  handleRef?: React.Ref<TrustMapHandle>;
  /** namespaces the remembered layout mode and free-view card positions (one per workspace); default "anchor" */
  storageKey?: string;
  graph: GraphPayload;
  findings: Finding[];
  simulation: SimulationResult | null;
  attack: AttackSimulation | null;
  attackStep: number | null;
  blast: BlastRadius | null;
  blastLabel: string | null;
  blastLoading: boolean;
  selection: Selection;
  spotlight: Spotlight | null;
  dockOpen: boolean;
  onToggleDock: () => void;
  onSelectNode: (id: string) => void;
  onSelectEdge: (id: string) => void;
  onClearSelection: () => void;
  onExitSimulation: () => void;
  onExitAttack: () => void;
  onAttackStep: (step: number | null) => void;
  onClearBlast: () => void;
  onTraceBlast: (id: string) => void;
  onBreachFrom: (id: string) => void;
  onSimulateFrom: (id: string) => void;
  onAsk: (question: string) => void;
  onFocusFinding: (f: Finding) => void;
}

interface Cam {
  x: number;
  y: number;
  k: number;
}

const K_MIN = 0.3;
const K_MAX = 2.4;

/** a camera target around a set of card centres, with room for tags, rings and pins */
function rectAround(pts: Pt[], padX = 24, padTop = 40, padBottom = 20) {
  const x0 = Math.min(...pts.map((p) => p.x)) - CARD_W / 2 - padX;
  const x1 = Math.max(...pts.map((p) => p.x)) + CARD_W / 2 + padX;
  const y0 = Math.min(...pts.map((p) => p.y)) - CARD_H / 2 - padTop;
  const y1 = Math.max(...pts.map((p) => p.y)) + CARD_H / 2 + padBottom;
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

export default function TrustMap(props: Props) {
  const { graph, findings, simulation, attack, attackStep, blast, selection, spotlight, dockOpen, storageKey = "anchor" } = props;
  const { onSelectNode, onSelectEdge, onClearSelection, onAttackStep } = props;
  const reduced = Boolean(useReducedMotion());
  const containerRef = useRef<HTMLDivElement>(null);
  const svgRef = useRef<SVGSVGElement>(null);
  const [mode, setMode] = useLayoutMode(storageKey);
  const [filter, setFilter] = useState<Filter>("all");
  const [legendOpen, setLegendOpen] = useState(false);
  const [hover, setHover] = useState<Hover | null>(null);
  const [size, setSize] = useState({ w: 0, h: 0 });
  const [cam, setCam] = useState<Cam>({ x: 0, y: 0, k: 1 });
  const [anim, setAnim] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [touched, setTouched] = useState(false); // the user has panned or zoomed: stop auto-fitting
  const [lastSize, setLastSize] = useState("");
  const [grabbing, setGrabbing] = useState(false);
  const dragRef = useRef<{ x: number; y: number; cx: number; cy: number; moved: boolean } | null>(null);
  const playRef = useRef<ReturnType<typeof setInterval> | null>(null);

  // ---- layout and routing (stable unless the graph changes)
  const layout = useMemo(() => computeLayout(graph.nodes), [graph.nodes]);
  const lanePos = useMemo(() => new Map<string, Pt>([...layout.cards].map(([id, p]) => [id, { x: p.x, y: p.y }])), [layout]);
  const proposed = simulation && !simulation.merged_into_existing_edge ? simulation : null;
  const physEdges = useMemo<FreeEdgeIn[]>(() => graph.edges.map((e) => ({ id: e.id, source: e.source, target: e.target })), [graph.edges]);
  const overlayEdges = useMemo<FreeEdgeIn[]>(
    () => (proposed ? [{ id: proposed.proposed_edge_id, source: proposed.proposal.source, target: proposed.proposal.target }] : []),
    [proposed],
  );

  // ---- free view: physics owns the card positions (the structured lanes above stay the default)
  const camRef = useRef<Cam>({ x: 0, y: 0, k: 1 });
  useEffect(() => {
    camRef.current = cam;
  });
  const toWorld = useCallback((clientX: number, clientY: number): Pt => {
    const el = containerRef.current;
    const c = camRef.current;
    if (!el) return { x: 0, y: 0 };
    const r = el.getBoundingClientRect();
    return { x: (clientX - r.left - c.x) / c.k, y: (clientY - r.top - c.y) / c.k };
  }, []);
  const free = useFreeLayout({
    enabled: mode === "free",
    storageKey,
    nodes: graph.nodes,
    edges: physEdges,
    overlay: overlayEdges,
    lanes: lanePos,
    reduced,
    svgRef,
    toWorld,
  });
  const { startDrag, unpin, isDragging, justDragged } = free;
  const freeState = mode === "free" ? free.state : null;
  const freePos = freeState ? freeState.pos : null;
  const freeOn = freeState !== null;
  const placed: ReadonlyMap<string, Pt> = freePos ?? lanePos;
  const routes = useMemo(() => {
    const list = [...physEdges, ...overlayEdges];
    if (freePos) {
      const bends = computeBends(list);
      const out = new Map<string, EdgeGeometry>();
      list.forEach((e) => {
        const a = freePos.get(e.source);
        const b = freePos.get(e.target);
        if (a && b) out.set(e.id, freeEdgeGeometry(a, b, bends.get(e.id) ?? 0.13));
      });
      return out;
    }
    return routeEdges(layout, list);
  }, [layout, physEdges, overlayEdges, freePos]);

  // ---- visual state
  const hoverRef = hover ? { kind: hover.kind, id: hover.id } : null;
  const hoverKey = hover ? `${hover.kind}:${hover.id}` : "";
  const vis = useMemo(
    () =>
      computeVisuals({
        graph,
        findings,
        hover: hoverRef,
        selection,
        filter,
        simulation,
        blast,
        attack,
        attackStep,
        spotlight,
      }),
    // hoverRef is derived from hoverKey
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [graph, findings, hoverKey, selection, filter, simulation, blast, attack, attackStep, spotlight],
  );

  // ---- camera helpers
  const rectCam = useCallback(
    (r: { x: number; y: number; w: number; h: number }, pad: number, maxK = 1.35): Cam => {
      const k = Math.min(K_MAX, maxK, (size.w - pad * 2) / r.w, (size.h - pad * 2) / r.h);
      return { k, x: (size.w - r.w * k) / 2 - r.x * k, y: (size.h - r.h * k) / 2 - r.y * k };
    },
    [size.w, size.h],
  );
  // a little margin so side-arc labels and the lane borders are never clipped
  const wholeRect = useMemo(
    () => (freePos && freePos.size ? rectAround([...freePos.values()], 36, 44, 28) : { x: -44, y: -12, w: layout.width + 88, h: layout.height + 24 }),
    [layout, freePos],
  );
  const boundsOf = useCallback(
    (ids: string[]) => {
      const pts = ids.map((id) => placed.get(id)).filter(Boolean) as Pt[];
      return pts.length ? rectAround(pts, 20, 36, 20) : wholeRect;
    },
    [placed, wholeRect],
  );

  const flyTo = (next: Cam) => {
    setAnim(!reduced);
    setCam(next);
  };
  useEffect(() => {
    if (!anim) return;
    const t = setTimeout(() => setAnim(false), 520);
    return () => clearTimeout(t);
  }, [anim, cam]);

  // ---- measure the container; fit once when the size is first known
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => {
      const w = el.clientWidth;
      const h = el.clientHeight;
      setSize({ w, h });
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // fit when the canvas first gets a size, and again whenever it resizes (until the user takes over)
  const sizeSig = `${size.w}x${size.h}`;
  if (size.w > 0 && sizeSig !== lastSize) {
    setLastSize(sizeSig);
    if (!touched) setCam(rectCam(wholeRect, 20));
  }

  // ---- retarget the camera when an overlay or focus changes (derived state, not an effect)
  // switching between the lanes and the free view is a fresh start for the camera
  const [lastMode, setLastMode] = useState(mode);
  if (mode !== lastMode) {
    setLastMode(mode);
    setTouched(false);
  }
  const focusSig = `${simulation?.proposed_edge_id ?? ""}|${blast?.source_id ?? ""}|${spotlight?.key ?? ""}|${attack?.entry.id ?? ""}|${attackStep ?? ""}|${freeOn ? "free" : "lanes"}`;
  const [lastSig, setLastSig] = useState(focusSig);
  if (focusSig !== lastSig && size.w > 0) {
    setLastSig(focusSig);
    let next: Cam;
    if (attack) {
      const kmax = attackStep ?? attack.steps.length - 1;
      const ids = attackStep === null ? attack.compromised_nodes : attack.steps.filter((s) => s.n <= kmax).map((s) => s.to_id);
      next = rectCam(boundsOf(ids), 44);
    } else if (simulation) {
      const p = simulation.proposal;
      next = rectCam(boundsOf([p.source, p.target, ...simulation.newly_exposed_nodes.map((n) => n.id), ...simulation.new_exposure_paths.flatMap((c) => c.nodes)]), 50);
    } else if (blast) {
      next = rectCam(boundsOf([blast.source_id, ...blast.reachable_nodes.map((n) => n.id)]), 50);
    } else if (spotlight) {
      const ids = new Set(spotlight.nodeIds);
      spotlight.edgeIds.forEach((eid) => {
        const e = graph.edges.find((x) => x.id === eid);
        if (e) {
          ids.add(e.source);
          ids.add(e.target);
        }
      });
      next = ids.size <= 1 ? { ...cam, ...(() => {
        const p = placed.get([...ids][0]);
        return p ? { x: size.w / 2 - p.x * cam.k, y: size.h / 2 - p.y * cam.k } : {};
      })() } : rectCam(boundsOf([...ids]), 60);
    } else {
      next = rectCam(wholeRect, 20);
    }
    setAnim(!reduced);
    setCam(next);
  }

  // free view: once the physics has come to rest, frame the result (unless the user has taken the camera)
  const freeRev = freeState ? `${freeState.model.key}#${freeState.rev}` : "";
  const [lastRev, setLastRev] = useState(freeRev);
  if (freeRev !== lastRev) {
    setLastRev(freeRev);
    if (freeState && freeState.fit > 0 && size.w > 0 && (freeState.fit === 2 || !touched) && !attack && !simulation && !blast && !spotlight) {
      if (freeState.fit === 2) setTouched(false);
      setAnim(!reduced);
      setCam(rectCam(wholeRect, 20));
    }
  }

  // ---- wheel zoom (needs a non-passive native listener to stop the page from scrolling)
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      setTouched(true);
      const r = el.getBoundingClientRect();
      const px = e.clientX - r.left;
      const py = e.clientY - r.top;
      setAnim(false);
      setCam((c) => {
        const k = Math.min(K_MAX, Math.max(K_MIN, c.k * Math.exp(-e.deltaY * 0.0016)));
        const f = k / c.k;
        return { k, x: px - (px - c.x) * f, y: py - (py - c.y) * f };
      });
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, []);

  // ---- pan by dragging the background
  const onPointerDown = (e: React.PointerEvent) => {
    if ((e.target as Element).closest("[data-hit]")) return;
    (e.currentTarget as Element).setPointerCapture(e.pointerId);
    dragRef.current = { x: e.clientX, y: e.clientY, cx: cam.x, cy: cam.y, moved: false };
  };
  const onPointerMove = (e: React.PointerEvent) => {
    const d = dragRef.current;
    if (!d) return;
    const dx = e.clientX - d.x;
    const dy = e.clientY - d.y;
    if (!d.moved && Math.hypot(dx, dy) < 4) return;
    d.moved = true;
    setTouched(true);
    setGrabbing(true);
    setAnim(false);
    setCam((c) => ({ ...c, x: d.cx + dx, y: d.cy + dy }));
  };
  const onPointerUp = () => {
    const d = dragRef.current;
    dragRef.current = null;
    setGrabbing(false);
    if (d && !d.moved) onClearSelection();
  };

  // ---- hover cards
  const onHover = useCallback(
    (e: React.PointerEvent | null, id: string) => {
      if (!e) return setHover(null);
      const el = containerRef.current;
      if (!el || dragRef.current?.moved || isDragging()) return;
      const r = el.getBoundingClientRect();
      const isEdge = (e.currentTarget as Element).querySelector("[stroke=transparent]") !== null;
      setHover({ kind: isEdge ? "edge" : "node", id, x: e.clientX - r.left, y: e.clientY - r.top, cw: r.width, ch: r.height });
    },
    [isDragging],
  );
  // the click that ends a card drag must not also select the card
  const selectNode = useCallback(
    (id: string) => {
      if (justDragged()) return;
      onSelectNode(id);
    },
    [justDragged, onSelectNode],
  );

  // ---- imperative API
  const doFit = () => {
    setTouched(false);
    flyTo(rectCam(wholeRect, 20));
  };
  const doZoom = (factor: number) => {
    setTouched(true);
    const k = Math.min(K_MAX, Math.max(K_MIN, cam.k * factor));
    const f = k / cam.k;
    const cx = size.w / 2;
    const cy = size.h / 2;
    flyTo({ k, x: cx - (cx - cam.x) * f, y: cy - (cy - cam.y) * f });
  };
  const doExport = () => {
    const svg = svgRef.current;
    if (!svg) return;
    const clone = svg.cloneNode(true) as SVGSVGElement;
    const srcEls = svg.querySelectorAll("*");
    const dstEls = clone.querySelectorAll("*");
    const props = ["fill", "fill-opacity", "stroke", "stroke-opacity", "stroke-width", "stroke-dasharray", "stroke-linecap", "stroke-linejoin", "opacity", "font-family", "font-size", "font-weight", "letter-spacing", "text-anchor", "color"];
    srcEls.forEach((el, i) => {
      const cs = getComputedStyle(el);
      (dstEls[i] as SVGElement).style.cssText = props.map((p) => `${p}:${cs.getPropertyValue(p)}`).join(";");
    });
    const cam0 = clone.querySelector("[data-cam]") as SVGGElement | null;
    if (cam0) cam0.removeAttribute("style");
    const pad = 30;
    const area = freePos && freePos.size ? rectAround([...freePos.values()], 20, 40, 20) : { x: 0, y: 0, w: layout.width, h: layout.height };
    const w = area.w + pad * 2;
    const h = area.h + pad * 2;
    clone.setAttribute("viewBox", `${area.x - pad} ${area.y - pad} ${w} ${h}`);
    clone.setAttribute("width", String(w * 2));
    clone.setAttribute("height", String(h * 2));
    clone.setAttribute("xmlns", "http://www.w3.org/2000/svg");
    const url = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(new XMLSerializer().serializeToString(clone))}`;
    const img = new Image();
    img.onload = () => {
      const canvas = document.createElement("canvas");
      canvas.width = w * 2;
      canvas.height = h * 2;
      const ctx = canvas.getContext("2d");
      if (!ctx) return;
      ctx.fillStyle = C.midnight;
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(img, 0, 0);
      const a = document.createElement("a");
      a.href = canvas.toDataURL("image/png");
      a.download = "anchor-trust-map.png";
      a.click();
    };
    img.src = url;
  };
  // (declared below with the playback helpers; the handle is assembled after them)

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "+" || e.key === "=") doZoom(1.25);
    else if (e.key === "-" || e.key === "_") doZoom(0.8);
    else if (e.key === "0" || e.key.toLowerCase() === "f") doFit();
  };

  // ---- attack playback
  const stopPlay = useCallback(() => {
    if (playRef.current) clearInterval(playRef.current);
    playRef.current = null;
    setPlaying(false);
  }, []);
  useEffect(() => () => {
    if (playRef.current) clearInterval(playRef.current);
  }, []);
  const total = attack ? attack.steps.length : 0;
  const startPlay = () => {
    if (!attack) return;
    stopPlay();
    let step = 0;
    onAttackStep(0);
    setPlaying(true);
    playRef.current = setInterval(() => {
      step += 1;
      if (step >= attack.steps.length) {
        stopPlay();
        onAttackStep(null);
        return;
      }
      onAttackStep(step);
    }, 1700);
  };
  // in the free view "relayout" reheats the physics (unpins everything); in the lanes it re-centres
  useImperativeHandle(props.handleRef, () => ({ fit: doFit, zoomBy: doZoom, relayout: freeOn ? free.arrange : doFit, exportPng: doExport, playAttack: startPlay }));

  const stepBy = (d: number) => {
    stopPlay();
    const cur = attackStep ?? total - 1;
    const next = cur + d;
    if (next < 0) onAttackStep(0);
    else if (next >= total) onAttackStep(null);
    else onAttackStep(next);
  };

  // ---- derived data for the overlays
  const labels = useMemo(() => Object.fromEntries(graph.nodes.map((n) => [n.id, n.label])), [graph.nodes]);
  const nodeById = useMemo(() => new Map(graph.nodes.map((n) => [n.id, n])), [graph.nodes]);
  const edgeById = useMemo(() => new Map(graph.edges.map((e) => [e.id, e])), [graph.edges]);
  const counts = useMemo(() => {
    const out = {} as Record<Filter, number>;
    FILTERS.forEach((f) => (out[f.id] = graph.nodes.filter((n) => matchesFilter(n, f.id)).length));
    return out;
  }, [graph.nodes]);

  const toScreen = (x: number, y: number) => ({ x: cam.x + x * cam.k, y: cam.y + y * cam.k });
  const sim = simulation;
  const attackActive = attack !== null;
  const interactive = !attackActive && !sim && !blast;

  // ---- in-map action bar for the selection (in the free view it waits until the cards stop moving)
  let actionBar: React.ReactNode = null;
  const settledForBar = !freeState || !freeState.moving;
  if (!settledForBar) {
    // no bar while cards are in motion
  } else if (selection?.kind === "node") {
    const n = nodeById.get(selection.id);
    const at = placed.get(selection.id);
    if (n && at) {
      const p = toScreen(at.x, at.y + CARD_H / 2 + 12);
      const f = findings.find((x) => x.subject_node_id === n.id);
      const tracing = blast?.source_id === n.id;
      const half = Math.min(225, size.w / 2);
      const left = Math.min(Math.max(p.x, half), size.w - half);
      actionBar = (
        <ActionBar left={left} top={p.y}>
          {f && (
            <BarButton primary icon={<ListChecks className="h-3.5 w-3.5" />} onClick={() => props.onFocusFinding(f)}>
              fix
            </BarButton>
          )}
          {tracing ? (
            <BarButton icon={<X className="h-3.5 w-3.5" />} onClick={props.onClearBlast}>
              clear trace
            </BarButton>
          ) : (
            <BarButton icon={<Route className="h-3.5 w-3.5" />} onClick={() => props.onTraceBlast(n.id)} busy={props.blastLoading}>
              blast radius
            </BarButton>
          )}
          {n.type !== "resource" && (
            <BarButton danger icon={<Skull className="h-3.5 w-3.5" />} onClick={() => props.onBreachFrom(n.id)}>
              breach from here
            </BarButton>
          )}
          {n.type !== "resource" && (
            <BarButton icon={<FlaskConical className="h-3.5 w-3.5" />} onClick={() => props.onSimulateFrom(n.id)}>
              grant access
            </BarButton>
          )}
          <BarButton icon={<Sparkles className="h-3.5 w-3.5" />} onClick={() => props.onAsk(`Explain the access and risk of ${n.label}.`)}>
            ask ai
          </BarButton>
        </ActionBar>
      );
    }
  } else if (selection?.kind === "edge") {
    const g = routes.get(selection.id);
    const e = edgeById.get(selection.id);
    if (g && e) {
      const p = toScreen(g.mid.x, g.mid.y + 22);
      const f = findings.find((x) => x.evidence.edge_ids.includes(e.id));
      const half = Math.min(150, size.w / 2);
      const left = Math.min(Math.max(p.x, half), size.w - half);
      actionBar = (
        <ActionBar left={left} top={p.y}>
          {f && (
            <BarButton primary icon={<ListChecks className="h-3.5 w-3.5" />} onClick={() => props.onFocusFinding(f)}>
              fix this
            </BarButton>
          )}
          <BarButton icon={<Sparkles className="h-3.5 w-3.5" />} onClick={() => props.onAsk(`Explain the Permission Passport ${e.id}.`)}>
            ask ai
          </BarButton>
        </ActionBar>
      );
    }
  }

  const camStyle: React.CSSProperties = {
    transform: `translate(${cam.x}px, ${cam.y}px) scale(${cam.k})`,
    transformOrigin: "0 0",
    transition: anim ? "transform 480ms cubic-bezier(0.22, 1, 0.36, 1)" : "none",
  };

  const orderedEdges = [...graph.edges].sort((a, b) => (vis.edges[a.id]?.z ?? 1) - (vis.edges[b.id]?.z ?? 1));
  const dragId = freeState?.dragId ?? null;
  const orderedNodes = dragId ? [...graph.nodes.filter((n) => n.id !== dragId), ...graph.nodes.filter((n) => n.id === dragId)] : graph.nodes;
  const allPinned = freeState !== null && graph.nodes.length > 0 && freeState.pinned.size >= graph.nodes.length;

  return (
    <div className="flex h-full min-h-0 flex-col">
      {/* filter chips */}
      <div className="flex flex-wrap items-center gap-2 border-b border-line px-5 py-3">
        <div role="group" aria-label="Filter the Trust Map" className="flex flex-wrap gap-2">
          {FILTERS.map((f) => {
            const on = filter === f.id;
            return (
              <button
                key={f.id}
                type="button"
                aria-pressed={on}
                onClick={() => setFilter(f.id)}
                title={`${counts[f.id]} ${f.label.toLowerCase()}`}
                className={`rounded-md border px-3 py-1.5 text-[13px] lowercase transition active:translate-y-px ${
                  on ? "border-ink bg-surface text-ink" : "border-line-strong text-ink-dim hover:border-ink-dim hover:text-ink"
                }`}
              >
                {f.label}
              </button>
            );
          })}
        </div>
        <div className="ml-auto flex items-center gap-2.5">
          <span className="label-mono hidden sm:inline">layout</span>
          <Segmented<LayoutMode>
            ariaLabel="Trust Map layout"
            value={mode}
            onChange={setMode}
            options={[
              { id: "structured", label: "structured" },
              { id: "free", label: "free" },
            ]}
          />
        </div>
      </div>

      <div
        className="bg-blueprint relative min-h-0 flex-1 overflow-hidden"
        style={freeOn ? { backgroundSize: `${28 * cam.k}px ${28 * cam.k}px`, backgroundPosition: `${cam.x}px ${cam.y}px` } : undefined}
      >
        <div
          ref={containerRef}
          role="application"
          tabIndex={0}
          onKeyDown={onKeyDown}
          aria-label={
            freeOn
              ? "Digital Trust Map, free view. Cards float and can be dragged; a dropped card stays pinned. Click a card or a connection to inspect it. Plus and minus zoom, F fits the view."
              : "Digital Trust Map. Entities are grouped in three lanes. Click a card or a connection to inspect it. Plus and minus zoom, F fits the view."
          }
          className="absolute inset-0 outline-none focus-visible:ring-1 focus-visible:ring-signal/50"
          onPointerLeave={() => setHover(null)}
        >
          <svg
            ref={svgRef}
            width="100%"
            height="100%"
            className="block touch-none select-none"
            onPointerDown={onPointerDown}
            onPointerMove={onPointerMove}
            onPointerUp={onPointerUp}
            style={{ cursor: grabbing ? "grabbing" : "grab" }}
          >
            <defs>
              {MARKERS.map(([key, color]) => (
                <marker key={key} id={`arrow-${key}`} viewBox="0 0 10 10" refX="8" refY="5" markerWidth="9" markerHeight="9" markerUnits="userSpaceOnUse" orient="auto">
                  <path d="M1 1.5 L9 5 L1 8.5 Z" fill={color} />
                </marker>
              ))}
            </defs>
            <g data-cam style={camStyle}>
              {/* keyed by view, so switching starts from clean elements (the free view moves them by hand) */}
              <g key={freeOn ? "free" : "lanes"}>
              {!freeOn && <Lanes layout={layout} />}
              {/* connections */}
              {orderedEdges.map((e, i) => {
                const geo = routes.get(e.id);
                const v = vis.edges[e.id];
                if (!geo || !v) return null;
                return <EdgeLine key={e.id} id={e.id} geo={geo} vis={v} reduced={reduced} index={i} live={freeOn} onSelect={onSelectEdge} onHover={onHover} />;
              })}
              {/* proposed grant (simulation) */}
              {proposed && routes.get(proposed.proposed_edge_id) && (
                <g pointerEvents="none">
                  <path
                    data-eid={proposed.proposed_edge_id}
                    data-role="d"
                    d={routes.get(proposed.proposed_edge_id)!.d}
                    fill="none"
                    stroke={proposed.verdict === "LOW_RISK_SAFE" ? C.safe : C.risk}
                    strokeWidth={3}
                    strokeDasharray="9 6"
                    markerEnd={`url(#arrow-${proposed.verdict === "LOW_RISK_SAFE" ? "safe" : "risk"})`}
                    className="edge-march"
                  />
                  <g data-eid={proposed.proposed_edge_id} data-role="mid" transform={`translate(${routes.get(proposed.proposed_edge_id)!.mid.x} ${routes.get(proposed.proposed_edge_id)!.mid.y})`}>
                    <rect x={-52} y={-10} width={104} height={20} rx={6} fill="#0c0e0c" stroke={proposed.verdict === "LOW_RISK_SAFE" ? C.safe : C.risk} />
                    <text textAnchor="middle" dy={4} fontSize={9.5} className="font-data" fill={proposed.verdict === "LOW_RISK_SAFE" ? C.safe : C.risk} style={{ letterSpacing: "0.08em" }}>
                      PROPOSED GRANT
                    </text>
                  </g>
                </g>
              )}
              {/* entities (a card being dragged is drawn last, so it stays on top) */}
              {orderedNodes.map((n) => {
                const at = placed.get(n.id);
                const v = vis.nodes[n.id];
                if (!at || !v) return null;
                return (
                  <NodeCard
                    key={n.id}
                    node={n}
                    at={at}
                    vis={v}
                    selected={selection?.kind === "node" && selection.id === n.id}
                    hovered={hover?.kind === "node" && hover.id === n.id}
                    free={freeOn}
                    pinned={freeState ? freeState.pinned.has(n.id) : false}
                    dragging={freeState ? freeState.dragId === n.id : false}
                    onSelect={selectNode}
                    onHover={onHover}
                    onDragStart={freeOn ? startDrag : undefined}
                    onUnpin={freeOn ? unpin : undefined}
                  />
                );
              })}
              </g>
            </g>
          </svg>
        </div>

        {/* floating toolbar */}
        <div className="absolute right-4 top-4 z-10 flex flex-col gap-2">
          <IconButton label="Zoom in (+)" side="left" onClick={() => doZoom(1.25)}>
            <Plus aria-hidden="true" className="h-4 w-4" />
          </IconButton>
          <IconButton label="Zoom out (-)" side="left" onClick={() => doZoom(0.8)}>
            <Minus aria-hidden="true" className="h-4 w-4" />
          </IconButton>
          <IconButton label="Fit to view (F)" side="left" onClick={doFit}>
            <Maximize2 aria-hidden="true" className="h-4 w-4" />
          </IconButton>
          {freeState && (
            <>
              <IconButton label="Arrange: release every card and let the physics re-organise" side="left" onClick={free.arrange}>
                <Shuffle aria-hidden="true" className="h-4 w-4" />
              </IconButton>
              <IconButton
                label={allPinned ? "Unpin all cards" : "Pin all cards where they are"}
                side="left"
                active={allPinned}
                onClick={() => free.setAllPinned(!allPinned)}
              >
                {allPinned ? <PinOff aria-hidden="true" className="h-4 w-4" /> : <Pin aria-hidden="true" className="h-4 w-4" />}
              </IconButton>
            </>
          )}
          <IconButton label="Export map as PNG" side="left" onClick={doExport}>
            <Download aria-hidden="true" className="h-4 w-4" />
          </IconButton>
          <IconButton label={dockOpen ? "Hide panel (])" : "Show panel (])"} side="left" onClick={props.onToggleDock}>
            {dockOpen ? <PanelRightClose aria-hidden="true" className="h-4 w-4" /> : <PanelRightOpen aria-hidden="true" className="h-4 w-4" />}
          </IconButton>
        </div>

        {/* breach simulation banner with step playback */}
        {attack && (
          <div
            role="status"
            className="absolute left-1/2 top-4 z-10 flex w-max max-w-[78%] -translate-x-1/2 animate-pop items-center gap-3 rounded-md border border-risk/60 bg-raised px-3 py-2 text-xs shadow-[var(--shadow-pop)]"
          >
            <Skull aria-hidden="true" className="h-4 w-4 shrink-0 text-risk" />
            <span className="font-data font-medium uppercase tracking-[0.04em] text-ink">Breach simulation — live permissions unchanged</span>
            <span className="flex items-center gap-1 border-l border-line-strong pl-3">
              <button type="button" aria-label="Previous step" onClick={() => stepBy(-1)} className="rounded p-1 text-ink-dim hover:bg-surface hover:text-ink">
                <SkipBack className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                aria-label={playing ? "Pause playback" : "Play the attack step by step"}
                onClick={() => (playing ? stopPlay() : startPlay())}
                className="flex items-center gap-1.5 rounded border border-risk/50 px-2 py-0.5 text-risk transition hover:bg-risk/10"
              >
                {playing ? <Pause className="h-3 w-3" /> : <Play className="h-3 w-3" />}
                <span className="font-data">{attackStep === null ? "play" : `step ${attackStep + 1}/${total}`}</span>
              </button>
              <button type="button" aria-label="Next step" onClick={() => stepBy(1)} className="rounded p-1 text-ink-dim hover:bg-surface hover:text-ink">
                <SkipForward className="h-3.5 w-3.5" />
              </button>
            </span>
            <button
              type="button"
              onClick={() => {
                stopPlay();
                props.onExitAttack();
              }}
              className="flex shrink-0 items-center gap-1 rounded border border-line-strong px-2 py-0.5 text-ink transition hover:bg-surface"
            >
              <X aria-hidden="true" className="h-3 w-3" /> Exit
            </button>
          </div>
        )}

        {sim && !attack && (
          <div
            role="status"
            className="absolute left-1/2 top-4 z-10 flex w-max max-w-[78%] -translate-x-1/2 animate-pop items-center gap-3 rounded-md border border-risk/50 bg-raised px-4 py-2.5 text-xs shadow-[var(--shadow-pop)]"
          >
            <FlaskConical aria-hidden="true" className="h-4 w-4 shrink-0 text-risk" />
            <span className="font-data font-medium uppercase tracking-[0.04em] text-ink">Simulation preview active — Live permissions unchanged</span>
            <button type="button" onClick={props.onExitSimulation} className="flex shrink-0 items-center gap-1 rounded border border-line-strong px-2 py-0.5 text-ink transition hover:bg-surface">
              <X aria-hidden="true" className="h-3 w-3" /> Exit Simulation
            </button>
          </div>
        )}

        {!sim && !attack && blast && (
          <div
            role="status"
            className="absolute left-1/2 top-4 z-10 flex w-max max-w-[78%] -translate-x-1/2 animate-pop items-center gap-3 rounded-md border border-signal/50 bg-raised px-4 py-2.5 text-xs shadow-[var(--shadow-pop)]"
          >
            <Route aria-hidden="true" className="h-4 w-4 shrink-0 text-signal" />
            <span className="text-ink">
              Blast radius of <strong>{props.blastLabel ?? blast.source_id}</strong>: {blast.reachable_nodes.length} reachable
              {blast.critical_paths.length > 0 && `, ${blast.critical_paths.length} sensitive`}
            </span>
            <button type="button" onClick={props.onClearBlast} className="flex shrink-0 items-center gap-1 rounded border border-line-strong px-2 py-0.5 text-ink transition hover:bg-surface">
              <X aria-hidden="true" className="h-3 w-3" /> Clear
            </button>
          </div>
        )}

        {interactive && hover && !(selection && selection.kind === hover.kind && selection.id === hover.id) && <HoverCard hover={hover} graph={graph} findings={findings} labels={labels} nodeById={nodeById} edgeById={edgeById} />}
        {actionBar}

        {freeOn && !attack && !sim && (
          <p className="label-mono pointer-events-none absolute bottom-4 left-1/2 z-10 max-w-[52%] -translate-x-1/2 truncate rounded-md border border-line bg-midnight/80 px-3 py-1.5 text-center">
            drag a card to move it · it pins where you drop it · double-click to release
          </p>
        )}

        {/* legend */}
        <div className="absolute bottom-4 left-4 z-10">
          {legendOpen && <Legend free={freeOn} />}
          <button
            type="button"
            aria-expanded={legendOpen}
            onClick={() => setLegendOpen((v) => !v)}
            className="label-mono mt-2 rounded-md border border-line-strong bg-midnight px-3 py-1.5 transition hover:border-ink-dim hover:text-ink"
          >
            {legendOpen ? "hide key" : "how to read this"}
          </button>
        </div>
      </div>
    </div>
  );
}

// ------------------------------------------------------------------------- action bar
function ActionBar({ left, top, children }: { left: number; top: number; children: React.ReactNode }) {
  return (
    <div
      className="absolute z-20 flex -translate-x-1/2 animate-pop flex-wrap items-center justify-center gap-1.5 rounded-lg border border-line-strong bg-raised p-1.5 shadow-[var(--shadow-pop)]"
      style={{ left, top, maxWidth: 420 }}
      onPointerDown={(e) => e.stopPropagation()}
    >
      {children}
    </div>
  );
}

function BarButton({
  children,
  icon,
  onClick,
  primary,
  danger,
  busy,
}: {
  children: React.ReactNode;
  icon: React.ReactNode;
  onClick: () => void;
  primary?: boolean;
  danger?: boolean;
  busy?: boolean;
}) {
  const tone = primary
    ? "border-ink bg-ink text-midnight hover:border-signal hover:bg-signal"
    : danger
      ? "border-risk/50 text-risk hover:bg-risk/10"
      : "border-transparent text-ink-2 hover:bg-surface hover:text-ink";
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={busy}
      className={`flex items-center gap-1.5 rounded-md border px-2.5 py-1.5 text-xs lowercase transition active:translate-y-px disabled:opacity-50 ${tone}`}
    >
      {icon}
      {children}
    </button>
  );
}

// -------------------------------------------------------------------------- hover card
function HoverCard({
  hover,
  graph,
  findings,
  labels,
  nodeById,
  edgeById,
}: {
  hover: Hover;
  graph: GraphPayload;
  findings: Finding[];
  labels: Record<string, string>;
  nodeById: Map<string, GraphNode>;
  edgeById: Map<string, PermissionPassport>;
}) {
  const W = 272;
  const { cw, ch } = hover;
  const left = hover.x + 18 + W > cw ? Math.max(8, hover.x - 18 - W) : hover.x + 18;
  const top = Math.min(Math.max(8, hover.y + 12), Math.max(8, ch - 210));
  let body: React.ReactNode = null;
  if (hover.kind === "node") {
    const n = nodeById.get(hover.id);
    if (!n) return null;
    const outs = graph.edges.filter((e) => e.source === n.id).length;
    const ins = graph.edges.filter((e) => e.target === n.id).length;
    const f = findings.find((x) => x.subject_node_id === n.id);
    body = (
      <>
        <div className="flex items-center gap-2.5">
          <TypeIcon type={n.type} className="h-4 w-4" />
          <span className="truncate text-[15px] font-semibold tracking-[-0.01em]">{n.label}</span>
        </div>
        <p className="label-mono mt-1.5">
          {TYPE_META[n.type].label} · {n.department}
        </p>
        <div className="mt-3 flex flex-wrap gap-1.5">
          <Badge className={n.status === "inactive" ? "border-risk/40 text-risk" : "border-line-strong text-ink-2"}>{n.status}</Badge>
          <SensitivityBadge sensitivity={n.sensitivity} />
          {n.risk_level && <SeverityBadge severity={n.risk_level} />}
        </div>
        <p className="font-data mt-3 text-[11px] text-ink-dim">
          {outs} held · {ins} granted to it
        </p>
        {f && <p className={`mt-2 line-clamp-2 text-xs leading-snug ${SEVERITY_META[f.severity].text}`}>{f.title}</p>}
      </>
    );
  } else {
    const e = edgeById.get(hover.id);
    if (!e) return null;
    body = (
      <>
        <p className="label-mono">permission passport</p>
        <p className="mt-1.5 text-[15px] font-semibold leading-snug tracking-[-0.01em]">
          {labels[e.source]} → {labels[e.target]}
        </p>
        <p className="mt-1 text-xs text-ink-dim">
          {prettyRelationship(e.relationship)} · approved by {e.approved_by}
        </p>
        <div className="mt-3 flex flex-wrap gap-1.5">
          {e.actual_scope.map((s) => (
            <ScopeChip key={s} scope={s} tone={e.drifted_scopes.includes(s) ? "drift" : "default"} />
          ))}
        </div>
        {e.drifted_scopes.length > 0 && <p className="mt-2 text-xs text-drift">{e.drifted_scopes.length} scope(s) beyond what was approved</p>}
      </>
    );
  }
  return (
    <div role="status" className="pointer-events-none absolute z-30 animate-fade rounded-xl border border-line-strong bg-raised p-4 shadow-[var(--shadow-pop)]" style={{ left, top, width: W }}>
      {body}
      <p className="label-mono mt-3 border-t border-line pt-2.5">click to inspect</p>
    </div>
  );
}

// ----------------------------------------------------------------------------- legend
function Legend({ free = false }: { free?: boolean }) {
  const rows: [React.ReactNode, string][] = [
    free
      ? [<Pin key="a" className="h-3.5 w-3.5 text-signal" />, "drag a card to move it; connected cards follow like springs and it pins where you drop it"]
      : [<span key="a" className="font-data w-5 text-center text-[10px] text-ink-dim">01</span>, "three lanes: who → which tools → what data"],
    [<span key="b" className="h-3 w-5 rounded-sm border border-line-strong" />, "each card is one entity; the icon shows what it is"],
    [<span key="c" className="h-3 w-3 rounded-full bg-drift" />, "pulsing ring + dot = an open finding"],
  ];
  const lines: [string, string, string][] = [
    [C.ink, "dots", "dots flow along a connection in the direction of access"],
    [C.drift, "solid", "purpose drift: more access than was approved"],
    [C.risk, "solid", "afterlife: access held by an offboarded identity"],
    [C.risk, "dashed", "proposed grant, or an attacker's route"],
  ];
  return (
    <div className="w-80 animate-pop rounded-xl border border-line-strong bg-raised p-4 text-xs text-ink shadow-[var(--shadow-pop)]">
      <ul className="space-y-2.5">
        {rows.map(([icon, label]) => (
          <li key={label} className="flex items-center gap-3">
            <span className="flex w-5 justify-center">{icon}</span> {label}
          </li>
        ))}
      </ul>
      <ul className="mt-3.5 space-y-2.5 border-t border-line pt-3.5">
        {lines.map(([c, style, label]) => (
          <li key={label} className="flex items-center gap-3">
            <svg width="20" height="6" aria-hidden="true">
              <line x1="0" y1="3" x2="20" y2="3" stroke={c} strokeWidth={style === "dots" ? 3 : 2} strokeLinecap={style === "dots" ? "round" : undefined} strokeDasharray={style === "dashed" ? "5 3" : style === "dots" ? "0.1 6" : undefined} />
            </svg>
            {label}
          </li>
        ))}
      </ul>
    </div>
  );
}

/* a.k.k. — Adhyayan Kiran Kumar */
