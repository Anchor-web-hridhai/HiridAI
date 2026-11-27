"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { motion, useMotionValueEvent, useTransform, type MotionValue } from "motion/react";
import {
  Database,
  FolderOpen,
  Headset,
  ImageIcon,
  Landmark,
  Mic,
  MessageSquareText,
  NotebookPen,
  Tablet,
  User,
  type LucideIcon,
} from "lucide-react";
import { COLORS } from "@/lib/theme";
import { ChapterHead, Container, Num, Pill, Pinned, ProductFrame, Reveal, useReduced, useSeg } from "./kit";

/* ------------------------------------------------------------------------------------------------
 * Chapter 01: the Trust Map assembling itself as you scroll.
 * A real slice of the Meridian Labs demo (12 of its 19 entities, with the real permission edges between
 * them) drawn in the app's own vocabulary: three lanes, icon cards, arrows that point in the direction of
 * access with dots flowing along them, risk flags on the line, and a blast-radius trace.
 * ---------------------------------------------------------------------------------------------- */

const W = 880;
const H = 520;
const CW = 196;
const CH = 56;
const LANE_X = [24, 342, 660] as const;

type Key = "ipad" | "maya" | "priya" | "elena" | "qn" | "support" | "helpdesk" | "mb" | "finance" | "shared" | "pii" | "brand";

interface N {
  key: Key;
  label: string;
  sub: string;
  icon: LucideIcon;
  tint: string;
  lane: 0 | 1 | 2;
  cy: number;
  inactive?: boolean;
}

const NODES: N[] = [
  { key: "ipad", label: "Maya's iPad", sub: "device · unmanaged", icon: Tablet, tint: COLORS.ink2, lane: 0, cy: 100 },
  { key: "maya", label: "Maya Lin", sub: "left 47 days ago", icon: User, tint: COLORS.ink, lane: 0, cy: 190, inactive: true },
  { key: "priya", label: "Priya Nair", sub: "user · operations", icon: User, tint: COLORS.ink, lane: 0, cy: 300 },
  { key: "elena", label: "Elena Rostova", sub: "user · finance", icon: User, tint: COLORS.ink, lane: 0, cy: 430 },
  { key: "qn", label: "QuickNotes Sync", sub: "app · third-party", icon: NotebookPen, tint: COLORS.open, lane: 1, cy: 100 },
  { key: "support", label: "SupportCopilot AI", sub: "agent · support", icon: MessageSquareText, tint: COLORS.agent, lane: 1, cy: 205 },
  { key: "helpdesk", label: "Helpdesk Sync", sub: "app · support", icon: Headset, tint: COLORS.open, lane: 1, cy: 320 },
  { key: "mb", label: "MeetingBot AI", sub: "app · calendar", icon: Mic, tint: COLORS.open, lane: 1, cy: 440 },
  { key: "finance", label: "Finance Vault", sub: "data · critical", icon: Landmark, tint: COLORS.risk, lane: 2, cy: 100 },
  { key: "shared", label: "Shared Ops Drive", sub: "data · high", icon: FolderOpen, tint: COLORS.drift, lane: 2, cy: 215 },
  { key: "pii", label: "Customer PII DB", sub: "data · critical", icon: Database, tint: COLORS.risk, lane: 2, cy: 330 },
  { key: "brand", label: "Brand Assets", sub: "data · low", icon: ImageIcon, tint: COLORS.dim, lane: 2, cy: 440 },
];
const NODE = Object.fromEntries(NODES.map((n) => [n.key, n])) as Record<Key, N>;
const nx = (k: Key) => LANE_X[NODE[k].lane];

type Pt = [number, number];
const right = (k: Key, dy = 0): Pt => [nx(k) + CW, NODE[k].cy + dy];
const left = (k: Key, dy = 0): Pt => [nx(k), NODE[k].cy + dy];
const top = (k: Key): Pt => [nx(k) + CW / 2, NODE[k].cy - CH / 2];
const bottom = (k: Key): Pt => [nx(k) + CW / 2, NODE[k].cy + CH / 2];

interface Geo {
  d: string;
  end: Pt;
  prev: Pt;
}
const bez = (a: Pt, b: Pt): Geo => {
  const dx = Math.max(40, (b[0] - a[0]) * 0.5);
  const c2: Pt = [b[0] - dx, b[1]];
  return { d: `M${a[0]},${a[1]} C${a[0] + dx},${a[1]} ${c2[0]},${c2[1]} ${b[0]},${b[1]}`, end: b, prev: c2 };
};
/** skip-a-lane connection: leaves its card, runs through a gap between the middle-lane cards, then drops in */
const bus = (a: Pt, b: Pt, gy: number): Geo => {
  const c2: Pt = [b[0] - 56, gy];
  return {
    d: `M${a[0]},${a[1]} C${a[0] + 56},${a[1]} ${a[0] + 56},${gy} ${a[0] + 100},${gy} L${b[0] - 100},${gy} C${c2[0]},${c2[1]} ${b[0] - 56},${b[1]} ${b[0]},${b[1]}`,
    end: b,
    prev: [b[0] - 56, b[1]],
  };
};
const line = (a: Pt, b: Pt): Geo => ({ d: `M${a[0]},${a[1]} L${b[0]},${b[1]}`, end: b, prev: a });

type Flag = "afterlife" | "drift";
interface E {
  id: string;
  geo: Geo;
  flag?: Flag;
}

const EDGES: E[] = [
  { id: "e_elena_finance", geo: bus(right("elena", -4), left("finance"), 50) },
  { id: "e_maya_shared", geo: bus(right("maya"), left("shared", -7), 152), flag: "afterlife" },
  { id: "e_priya_shared", geo: bus(right("priya", 4), left("shared", 7), 262) },
  { id: "e_elena_shared", geo: bus(right("elena", 4), left("shared", 14), 380) },
  { id: "e_maya_tablet", geo: line(top("maya"), bottom("ipad")) },
  { id: "e_tablet_quicknotes", geo: bez(right("ipad"), left("qn", -8)), flag: "afterlife" },
  { id: "e_priya_quicknotes", geo: bez(right("priya", -12), left("qn", 8)) },
  { id: "e_priya_support", geo: bez(right("priya", -4), left("support")) },
  { id: "e_priya_meetingbot", geo: bez(right("priya", 12), left("mb")) },
  { id: "e_quicknotes_shared", geo: bez(right("qn"), left("shared", -14)), flag: "drift" },
  { id: "e_support_shared", geo: bez(right("support"), left("shared")) },
  { id: "e_meetingbot_marketing", geo: bez(right("mb"), left("brand")) },
  { id: "e_shared_finance", geo: line(top("shared"), bottom("finance")) },
  { id: "e_shared_helpdesk", geo: { d: "M758,243 C758,300 620,326 538,326", end: [538, 326], prev: [620, 326] } },
  { id: "e_helpdesk_pii", geo: bez(right("helpdesk", -6), left("pii", 0)) },
];

/** what the selected card (Maya's iPad) can ultimately reach: the real breach chain from the demo */
const CHAIN_NODES = new Set<Key>(["ipad", "qn", "shared", "finance", "helpdesk", "pii"]);
const CHAIN_EDGES = new Set(["e_tablet_quicknotes", "e_quicknotes_shared", "e_shared_finance", "e_shared_helpdesk", "e_helpdesk_pii"]);

const PILLS: { edge: string; flag: Flag; x: number; y: number }[] = [
  { edge: "e_tablet_quicknotes", flag: "afterlife", x: 281, y: 100 },
  { edge: "e_maya_shared", flag: "afterlife", x: 440, y: 152 },
  { edge: "e_quicknotes_shared", flag: "drift", x: 599, y: 150 },
];

const CAPTIONS = [
  {
    title: "every entity becomes a card.",
    text: "People, devices, third-party apps, cloud data and autonomous AI agents, each with its own icon, in three lanes: who holds access, the tools in between, and the data at stake.",
  },
  {
    title: "every permission is an arrow.",
    text: "Arrows point in the direction of access and dots flow along them. Each connection carries a Permission Passport: scopes, owner, who approved it and when.",
  },
  {
    title: "risk shows up on the line.",
    text: "ANCHOR compares what was approved with what is actually granted. Offboarded people who still have access, apps that drifted past their scope, agents reaching past their boundary: flagged where they happen.",
  },
  {
    title: "click anything to trace its blast radius.",
    text: "Select a card and every path it can ultimately reach lights up while everything else steps back. From there: fix it, run a breach from that card, grant access or ask the AI.",
  },
] as const;

const STOPS = [0, 0.25, 0.5, 0.75];

type EdgeState = "base" | "afterlife" | "drift" | "chain" | "dim";
const STROKE: Record<EdgeState, string> = {
  base: "rgba(232,235,228,0.30)",
  afterlife: COLORS.risk,
  drift: COLORS.drift,
  chain: COLORS.risk,
  dim: "rgba(232,235,228,0.30)",
};
const FLOW: Record<EdgeState, string> = {
  base: "rgba(232,235,228,0.8)",
  afterlife: COLORS.risk,
  drift: COLORS.drift,
  chain: COLORS.risk,
  dim: "rgba(232,235,228,0.8)",
};

// ------------------------------------------------------------------------------------------ pieces
const stageOf = (v: number) => STOPS.reduce((acc, s, i) => (v >= s ? i : acc), 0);

/**
 * Current stage index. Same idea as the kit's useStage, but it also re-reads the progress a moment after the
 * MotionValue changes identity (<Pinned> swaps a constant for the live scroll value when it becomes pinned), so a
 * page that loads already scrolled into the chapter never shows a stale stage.
 */
function useMapStage(progress: MotionValue<number>): number {
  const [stage, setStage] = useState(() => stageOf(progress.get()));
  useMotionValueEvent(progress, "change", (v) => {
    const next = stageOf(v);
    setStage((cur) => (cur === next ? cur : next));
  });
  useEffect(() => {
    const sync = () => setStage(stageOf(progress.get()));
    const raf = requestAnimationFrame(sync);
    const t = window.setTimeout(sync, 200);
    return () => {
      cancelAnimationFrame(raf);
      window.clearTimeout(t);
    };
  }, [progress]);
  return stage;
}
/** Scales a fixed-size drawing to the width of its container without re-rendering React. */
function ScaledStage({ width, height, children }: { width: number; height: number; children: ReactNode }) {
  const outer = useRef<HTMLDivElement>(null);
  const inner = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const o = outer.current;
    const i = inner.current;
    if (!o || !i) return;
    const fit = () => {
      i.style.transform = `scale(${o.clientWidth / width})`;
      i.style.opacity = "1";
    };
    fit();
    const ro = new ResizeObserver(fit);
    ro.observe(o);
    return () => ro.disconnect();
  }, [width]);
  return (
    <div ref={outer} className="relative w-full overflow-hidden" style={{ aspectRatio: `${width} / ${height}` }}>
      <div ref={inner} className="absolute left-0 top-0 origin-top-left opacity-0" style={{ width, height }}>
        {children}
      </div>
    </div>
  );
}

function EdgeView({ edge, index, progress, state }: { edge: E; index: number; progress: MotionValue<number>; state: EdgeState }) {
  const from = 0.26 + index * 0.012;
  const draw = useSeg(progress, from, from + 0.07);
  const flowOpacity = useSeg(progress, 0.4, 0.5);
  const head = useTransform(draw, [0.9, 1], [0, 1]);
  const [ex, ey] = edge.geo.end;
  const angle = (Math.atan2(ey - edge.geo.prev[1], ex - edge.geo.prev[0]) * 180) / Math.PI;
  const dim = state === "dim";
  return (
    <g className="transition-opacity duration-500" style={{ opacity: dim ? 0.13 : 1 }}>
      <motion.path
        d={edge.geo.d}
        fill="none"
        strokeWidth={state === "chain" ? 2.2 : 1.6}
        strokeLinecap="round"
        pathLength={draw}
        className="transition-[stroke] duration-500"
        style={{ stroke: STROKE[state] }}
      />
      <motion.path
        d={edge.geo.d}
        fill="none"
        strokeWidth={3}
        className={`edge-flow transition-[stroke] duration-500 ${state === "chain" ? "edge-flow-fast" : ""}`}
        style={{ stroke: FLOW[state], opacity: flowOpacity }}
      />
      <motion.path
        d="M-9,-4.5 L0,0 L-9,4.5 Z"
        transform={`translate(${ex} ${ey}) rotate(${angle})`}
        className="transition-[fill] duration-500"
        style={{ fill: STROKE[state] === STROKE.base ? "rgba(232,235,228,0.55)" : STROKE[state], opacity: head }}
      />
    </g>
  );
}

type Ring = "none" | "risk" | "drift" | "agent" | "selected";
const RING_COLOR: Record<Exclude<Ring, "none">, string> = {
  risk: COLORS.risk,
  drift: COLORS.drift,
  agent: COLORS.agent,
  selected: COLORS.signal,
};

function NodeView({
  node,
  order,
  progress,
  ring,
  pulse,
  dim,
  tag,
}: {
  node: N;
  order: number;
  progress: MotionValue<number>;
  ring: Ring;
  pulse: boolean;
  dim: boolean;
  tag?: string;
}) {
  const start = 0.02 + node.lane * 0.065 + order * 0.012;
  const seg = useSeg(progress, start, start + 0.07);
  const y = useTransform(seg, [0, 1], [18, 0]);
  const scale = useTransform(seg, [0, 1], [0.92, 1]);
  const Icon = node.icon;
  const color = ring === "none" ? undefined : RING_COLOR[ring];
  return (
    <motion.div className="absolute" style={{ left: LANE_X[node.lane], top: node.cy - CH / 2, width: CW, height: CH, opacity: seg, y, scale }}>
      <div className="relative h-full transition-opacity duration-500" style={{ opacity: dim ? 0.25 : 1 }}>
        {ring !== "none" && (
          <span
            aria-hidden="true"
            className={`absolute -inset-[5px] rounded-[15px] border ${pulse ? "ring-pulse" : "opacity-60"}`}
            style={{ borderColor: color }}
          />
        )}
        <div
          className={`flex h-full items-center gap-3 rounded-xl border bg-surface px-3 transition-colors duration-500 ${node.inactive ? "border-dashed" : ""}`}
          style={{ borderColor: color ? `${color}aa` : "rgba(232,235,228,0.19)" }}
        >
          <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-line bg-raised">
            <Icon aria-hidden="true" className="h-[18px] w-[18px]" style={{ color: node.tint }} />
          </span>
          <span className="min-w-0">
            <span className="block truncate text-[13px] font-medium leading-tight text-ink">{node.label}</span>
            <span className="font-data mt-0.5 block truncate text-[10px] uppercase tracking-wide text-ink-dim">{node.sub}</span>
          </span>
        </div>
        {tag && (
          <span
            className="font-data absolute -top-2.5 left-3 rounded border bg-midnight px-1.5 text-[9px] uppercase tracking-wider"
            style={{ borderColor: color ?? "rgba(232,235,228,0.19)", color: color ?? COLORS.ink2 }}
          >
            {tag}
          </span>
        )}
      </div>
    </motion.div>
  );
}

const LANES = [
  { label: "01 identities", sub: "people and the devices they use" },
  { label: "02 apps + agents", sub: "tools and autonomous agents" },
  { label: "03 data", sub: "cloud resources worth protecting" },
] as const;

function MapDrawing({ progress, stage }: { progress: MotionValue<number>; stage: number }) {
  const flagged = stage >= 2;
  const trace = stage >= 3;

  const laneOpacity = useSeg(progress, 0, 0.1);
  const barY = useTransform(useSeg(progress, 0.75, 0.82), [0, 1], [8, 0]);
  const barOpacity = useSeg(progress, 0.75, 0.82);

  const edgeState = (e: E): EdgeState => {
    if (trace) return CHAIN_EDGES.has(e.id) ? "chain" : "dim";
    if (flagged && e.flag) return e.flag;
    return "base";
  };

  const nodeRing = (k: Key): { ring: Ring; pulse: boolean; tag?: string } => {
    if (trace) {
      if (k === "ipad") return { ring: "selected", pulse: false, tag: "selected" };
      if (CHAIN_NODES.has(k)) return { ring: "risk", pulse: false };
      return { ring: "none", pulse: false };
    }
    if (flagged) {
      if (k === "maya" || k === "ipad") return { ring: "risk", pulse: true };
      if (k === "qn") return { ring: "drift", pulse: true };
      if (k === "support") return { ring: "agent", pulse: true };
    }
    return { ring: "none", pulse: false };
  };

  return (
    <div className="bg-blueprint relative h-full w-full bg-raised">
      {/* lane panels */}
      {LANES.map((l, i) => (
        <motion.div
          key={l.label}
          aria-hidden="true"
          className="absolute rounded-2xl border border-line bg-black/20"
          style={{ left: LANE_X[i] - 14, top: 6, width: CW + 28, height: H - 12, opacity: laneOpacity }}
        >
          <p className="label-mono absolute left-4 top-3 !text-[10px]">{l.label}</p>
          <p className={`absolute left-4 top-[28px] text-[9px] text-ink-dim/70 transition-opacity duration-500 ${trace ? "opacity-0" : ""}`}>{l.sub}</p>
        </motion.div>
      ))}

      <svg aria-hidden="true" viewBox={`0 0 ${W} ${H}`} className="absolute inset-0 h-full w-full">
        {EDGES.map((e, i) => (
          <EdgeView key={e.id} edge={e} index={i} progress={progress} state={edgeState(e)} />
        ))}
      </svg>

      {PILLS.map((p) => {
        const dim = trace && !CHAIN_EDGES.has(p.edge);
        return (
          <div
            key={p.edge}
            aria-hidden="true"
            className="absolute z-10 -translate-x-1/2 -translate-y-1/2 transition-all duration-500"
            style={{ left: p.x, top: p.y, opacity: flagged ? (dim ? 0.25 : 1) : 0, scale: flagged ? 1 : 0.8 }}
          >
            <span
              className="font-data rounded border bg-midnight px-1.5 py-[2px] text-[10px]"
              style={{
                borderColor: p.flag === "drift" ? COLORS.drift : COLORS.risk,
                color: p.flag === "drift" ? COLORS.drift : COLORS.risk,
              }}
            >
              {p.flag === "drift" ? "purpose drift" : "afterlife"}
            </span>
          </div>
        );
      })}

      {NODES.map((n) => {
        const r = nodeRing(n.key);
        const order = NODES.filter((m) => m.lane === n.lane).indexOf(n);
        return (
          <NodeView key={n.key} node={n} order={order} progress={progress} ring={r.ring} pulse={r.pulse} tag={r.tag} dim={trace && !CHAIN_NODES.has(n.key)} />
        );
      })}

      {/* floating action bar over the selected card (illustration only) */}
      <motion.div
        aria-hidden="true"
        className="font-data absolute z-20 flex items-center gap-1 rounded-lg border border-line-strong bg-midnight px-1.5 py-1 text-[10px] text-ink-2 shadow-[var(--shadow-pop)]"
        style={{ left: 24, top: 34, opacity: barOpacity, y: barY }}
      >
        {["fix", "blast radius", "breach", "grant", "ask ai"].map((b, i) => (
          <span key={b} className={`whitespace-nowrap rounded px-1.5 py-0.5 ${i === 1 ? "bg-surface text-ink" : ""}`}>
            {b}
          </span>
        ))}
      </motion.div>
    </div>
  );
}

function StageList({ stage, pinned, progress }: { stage: number; pinned: boolean; progress: MotionValue<number> }) {
  return (
    <ol className="relative mt-8 space-y-1">
      {pinned && <span aria-hidden="true" className="absolute bottom-2 left-0 top-2 w-px bg-line" />}
      {pinned && (
        <motion.span
          aria-hidden="true"
          className="absolute bottom-2 left-0 top-2 w-px origin-top bg-signal"
          style={{ scaleY: progress }}
        />
      )}
      {CAPTIONS.map((c, i) => {
        const open = !pinned || stage === i;
        return (
          <li key={c.title} aria-current={pinned && stage === i ? "step" : undefined} className={pinned ? "pl-6" : "border-t border-line pt-5 first:border-t-0 first:pt-0 not-first:mt-5"}>
            <p className="label-mono !text-[10px]">
              <span className={`transition-colors duration-500 ${open ? "text-signal" : ""}`}>0{i + 1}</span>
            </p>
            <h3 className={`title mt-1 text-[clamp(1.1rem,1rem+0.5vw,1.45rem)] transition-colors duration-500 ${open ? "text-ink" : "text-ink-dim"}`}>{c.title}</h3>
            <div className={`grid transition-[grid-template-rows,opacity] duration-500 ${open ? "grid-rows-[1fr] opacity-100" : "grid-rows-[0fr] opacity-0"}`}>
              <div className="overflow-hidden">
                <p className="max-w-[46ch] pb-3 pt-2 text-[14px] leading-relaxed text-ink-dim">{c.text}</p>
              </div>
            </div>
          </li>
        );
      })}
    </ol>
  );
}

function Counters({ progress }: { progress: MotionValue<number> }) {
  const entities = useTransform(progress, [0.02, 0.24], [0, 19], { clamp: true });
  const perms = useTransform(progress, [0.26, 0.5], [0, 25], { clamp: true });
  const findings = useTransform(progress, [0.5, 0.74], [0, 4], { clamp: true });
  const score = useTransform(progress, [0.5, 0.74], [0, 70], { clamp: true });
  return (
    <div className="mt-4 flex flex-wrap items-center justify-center gap-2 xl:justify-start" aria-label="Meridian Labs demo totals">
      <Pill>
        <Num value={entities} /> entities
      </Pill>
      <Pill>
        <Num value={perms} /> permissions
      </Pill>
      <Pill tone="drift">
        <Num value={findings} /> open findings
      </Pill>
      <Pill tone="risk">
        risk <Num value={score} />
      </Pill>
      <span className="font-data text-[10px] uppercase tracking-wide text-ink-dim">12 of 19 entities shown</span>
    </div>
  );
}

// -------------------------------------------------------------------------------------- chapter
export default function MapStory() {
  const reduce = useReduced();
  return (
    <Pinned id="map" length={380}>
      {(progress, { pinned }) => <MapChapter progress={progress} pinned={pinned} reduce={reduce} />}
    </Pinned>
  );
}

function MapChapter({ progress, pinned, reduce }: { progress: MotionValue<number>; pinned: boolean; reduce: boolean }) {
  const stage = useMapStage(progress);
  const frameScale = useTransform(progress, [0, 0.3], [0.955, 1], { clamp: true });
  const frameY = useTransform(progress, [0, 1], [16, -6]);

  const frame = (
    <div className="mx-auto w-full max-w-[min(100%,calc((100svh_-_27rem)*1.692))] xl:max-w-[min(100%,calc((100svh_-_15rem)*1.692))]" style={pinned ? undefined : { maxWidth: "100%" }}>
      <motion.div style={reduce ? undefined : { scale: frameScale, y: frameY }}>
        <ProductFrame label="trust map · meridian labs (simulated)" right={pinned ? "read-only analysis" : undefined}>
          <ScaledStage width={W} height={H}>
            <MapDrawing progress={progress} stage={stage} />
          </ScaledStage>
        </ProductFrame>
      </motion.div>
      <Counters progress={progress} />
    </div>
  );

  if (!pinned) {
    return (
      <Container>
        <ChapterHead
          n="01"
          label="trust map"
          title="see every connection."
          lede="Every identity, app, device, cloud resource and AI agent becomes one live graph, drawn the way you would sketch it on a whiteboard."
        />
        <Reveal className="mt-10">{frame}</Reveal>
        <StageList stage={stage} pinned={false} progress={progress} />
      </Container>
    );
  }

  return (
    <Container className="flex h-full items-center">
      <div className="grid w-full items-center gap-6 xl:grid-cols-[340px_minmax(0,1fr)] xl:gap-12">
        <div>
          {/* wide screens: the full list of stages. In between: a compact title and only the active stage */}
          <p className="label-mono">
            <span className="text-ink-2">01</span> trust map
          </p>
          <h2 className="title mt-3 text-[clamp(1.7rem,1.2rem+1.6vw,3rem)] text-ink-2">see every connection.</h2>
          <div className="hidden xl:block">
            <StageList stage={stage} pinned progress={progress} />
          </div>
          <div className="mt-3 xl:hidden">
            <h3 className="title text-[1.15rem] text-ink">{CAPTIONS[stage].title}</h3>
            <p className="mt-1.5 max-w-[60ch] text-[13.5px] leading-relaxed text-ink-dim">{CAPTIONS[stage].text}</p>
          </div>
        </div>
        {frame}
      </div>
    </Container>
  );
}

// adhyayan kiran kumar · anchor
