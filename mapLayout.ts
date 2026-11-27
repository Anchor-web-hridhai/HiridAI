import type { GraphNode } from "./types";

/**
 * Geometry for the Trust Map. Entities are cards arranged in three lanes (identities, apps + agents,
 * data) split into labelled sections. Connections are smooth curves between card ports.
 * NOTE: keep the constants in sync with the ordering search used to produce DEMO_ORDER.
 */
export const CARD_W = 196;
export const CARD_H = 60;
export const LANE_W = 244;
export const LANE_GAP = 110;
export const LANE_HEADER = 84;
export const SUB_H = 28;
export const PITCH = 84;
export const PAD_BOTTOM = 22;

export type SectionKey = "users" | "devices" | "apps" | "agents" | "critical" | "high" | "low";

export const SECTION_META: Record<SectionKey, { col: 0 | 1 | 2; label: string }> = {
  users: { col: 0, label: "users" },
  devices: { col: 0, label: "devices" },
  apps: { col: 1, label: "third-party apps" },
  agents: { col: 1, label: "ai agents" },
  critical: { col: 2, label: "critical data" },
  high: { col: 2, label: "high sensitivity" },
  low: { col: 2, label: "lower sensitivity" },
};

const SECTION_ORDER: SectionKey[] = ["users", "devices", "apps", "agents", "critical", "high", "low"];

export const LANE_META = [
  { n: "01", title: "identities", desc: "people and the devices they use" },
  { n: "02", title: "apps + agents", desc: "tools and autonomous ai agents" },
  { n: "03", title: "data", desc: "cloud resources worth protecting" },
] as const;

/** Top-to-bottom card order inside each section, found by an exhaustive search that minimises crossings. */
export const DEMO_ORDER: Partial<Record<SectionKey, string[]>> = {
  users: ["u_devon", "u_elena", "u_maya", "u_priya", "u_marcus"],
  devices: ["dev_maya_tablet", "dev_marcus_laptop"],
  apps: ["app_designflow", "app_hrportal", "app_helpdesk_sync", "app_quicknotes", "app_meetingbot"],
  agents: ["agent_support", "agent_ops"],
  critical: ["res_finance_vault", "res_pii_db"],
  high: ["res_shared_drive", "res_eng_repo"],
  low: ["res_marketing_assets"],
};

export function sectionOf(n: GraphNode): SectionKey {
  if (n.type === "user") return "users";
  if (n.type === "device") return "devices";
  if (n.type === "app") return "apps";
  if (n.type === "ai_agent") return "agents";
  if (n.sensitivity === "critical") return "critical";
  if (n.sensitivity === "high") return "high";
  return "low";
}

export interface Placed {
  id: string;
  x: number; // card centre
  y: number;
  col: 0 | 1 | 2;
  section: SectionKey;
}

export interface Lane {
  col: 0 | 1 | 2;
  x: number;
  y: number;
  w: number;
  h: number;
  n: string;
  title: string;
  desc: string;
  entities: number;
  flagged: number;
}

export interface SubHeader {
  col: 0 | 1 | 2;
  x: number;
  y: number;
  label: string;
}

export interface Layout {
  cards: Map<string, Placed>;
  lanes: Lane[];
  subs: SubHeader[];
  width: number;
  height: number;
}

export const colCenter = (col: number) => LANE_W / 2 + col * (LANE_W + LANE_GAP);

export function computeLayout(nodes: GraphNode[]): Layout {
  const bySection = new Map<SectionKey, GraphNode[]>();
  SECTION_ORDER.forEach((s) => bySection.set(s, []));
  nodes.forEach((n) => bySection.get(sectionOf(n))!.push(n));
  bySection.forEach((list, key) => {
    const order = DEMO_ORDER[key];
    list.sort((a, b) => {
      const ia = order?.indexOf(a.id) ?? -1;
      const ib = order?.indexOf(b.id) ?? -1;
      if (ia >= 0 && ib >= 0) return ia - ib;
      if (ia >= 0) return -1;
      if (ib >= 0) return 1;
      return a.label.localeCompare(b.label);
    });
  });

  // lane height = the tallest lane at the base pitch
  const sectionsOf = (col: number) => SECTION_ORDER.filter((s) => SECTION_META[s].col === col && bySection.get(s)!.length > 0);
  const natural = (col: number) => {
    const secs = sectionsOf(col);
    const rows = secs.reduce((a, s) => a + bySection.get(s)!.length, 0);
    return LANE_HEADER + secs.length * SUB_H + rows * PITCH + PAD_BOTTOM;
  };
  const height = Math.max(natural(0), natural(1), natural(2), 320);

  const cards = new Map<string, Placed>();
  const subs: SubHeader[] = [];
  const lanes: Lane[] = [];

  ([0, 1, 2] as const).forEach((col) => {
    const secs = sectionsOf(col);
    const rows = secs.reduce((a, s) => a + bySection.get(s)!.length, 0);
    const avail = height - LANE_HEADER - PAD_BOTTOM - secs.length * SUB_H;
    const pitch = rows ? Math.min(124, Math.max(PITCH, avail / rows)) : PITCH;
    let y = LANE_HEADER;
    let entities = 0;
    let flagged = 0;
    secs.forEach((s) => {
      subs.push({ col, x: col * (LANE_W + LANE_GAP), y: y + SUB_H / 2, label: SECTION_META[s].label });
      y += SUB_H;
      bySection.get(s)!.forEach((n) => {
        cards.set(n.id, { id: n.id, x: colCenter(col), y: y + pitch / 2, col, section: s });
        y += pitch;
        entities++;
        if (n.risk_level) flagged++;
      });
    });
    const meta = LANE_META[col];
    lanes.push({ col, x: col * (LANE_W + LANE_GAP), y: 0, w: LANE_W, h: height, n: meta.n, title: meta.title, desc: meta.desc, entities, flagged });
  });

  return { cards, lanes, subs, width: 3 * LANE_W + 2 * LANE_GAP, height };
}

// ---------------------------------------------------------------------------- connections
export interface EdgeGeometry {
  d: string;
  mid: { x: number; y: number };
  start: { x: number; y: number };
  end: { x: number; y: number };
}

interface RouteEdge {
  id: string;
  source: string;
  target: string;
}

const LANE1_X = LANE_W + LANE_GAP;

/**
 * Route every connection so none runs behind a card:
 *  - neighbouring lanes: a smooth curve between side ports;
 *  - lanes two apart (e.g. identity -> data): a "bus line" that crosses the middle lane through the gap
 *    between two cards, with parallel lines offset a few pixels;
 *  - same lane: a straight link between neighbours, otherwise an arc on the lane's outer side.
 */
export function routeEdges(layout: Layout, edges: RouteEdge[]): Map<string, EdgeGeometry> {
  const out = new Map<string, EdgeGeometry>();
  const cards = layout.cards;

  // channels: horizontal gaps between consecutive cards of the middle lane
  const lane1 = [...cards.values()].filter((c) => c.col === 1).sort((a, b) => a.y - b.y);
  const channels: number[] = [];
  if (lane1.length) {
    channels.push(lane1[0].y - CARD_H / 2 - 6);
    for (let i = 0; i < lane1.length - 1; i++) {
      channels.push(
        lane1[i].section === lane1[i + 1].section ? (lane1[i].y + lane1[i + 1].y) / 2 : lane1[i].y + CARD_H / 2 + 6,
      );
    }
    channels.push(lane1[lane1.length - 1].y + CARD_H / 2 + 10);
  } else {
    channels.push(layout.height / 2);
  }

  const skips = new Map<number, string[]>();
  const laneRank = new Map<string, number>();
  ([0, 1, 2] as const).forEach((col) => {
    [...cards.values()]
      .filter((c) => c.col === col)
      .sort((a, b) => a.y - b.y)
      .forEach((c, i) => laneRank.set(c.id, i));
  });

  edges.forEach((e) => {
    const a = cards.get(e.source);
    const b = cards.get(e.target);
    if (!a || !b) return;
    if (Math.abs(a.col - b.col) === 2) {
      const m = (a.y + b.y) / 2;
      let bi = 0;
      channels.forEach((y, k) => {
        if (Math.abs(y - m) < Math.abs(channels[bi] - m)) bi = k;
      });
      skips.set(bi, [...(skips.get(bi) ?? []), e.id]);
      return;
    }
    if (a.col === b.col) {
      const adjacent = Math.abs((laneRank.get(a.id) ?? 0) - (laneRank.get(b.id) ?? 0)) === 1;
      if (adjacent) {
        const down = b.y > a.y;
        const y1 = a.y + (down ? CARD_H / 2 : -CARD_H / 2);
        const y2 = b.y + (down ? -CARD_H / 2 : CARD_H / 2);
        out.set(e.id, { d: `M${a.x} ${y1}L${b.x} ${y2}`, mid: { x: a.x, y: (y1 + y2) / 2 }, start: { x: a.x, y: y1 }, end: { x: b.x, y: y2 } });
      } else {
        const side = a.col === 2 ? 1 : -1;
        const xa = a.x + (side * CARD_W) / 2;
        const xb = b.x + (side * CARD_W) / 2;
        out.set(e.id, {
          d: `M${xa} ${a.y}C${xa + side * 34} ${a.y} ${xb + side * 34} ${b.y} ${xb} ${b.y}`,
          mid: { x: xa + side * 25, y: (a.y + b.y) / 2 },
          start: { x: xa, y: a.y },
          end: { x: xb, y: b.y },
        });
      }
      return;
    }
    const fwd = b.col > a.col;
    const x1 = a.x + (fwd ? CARD_W / 2 : -CARD_W / 2);
    const x2 = b.x + (fwd ? -CARD_W / 2 : CARD_W / 2);
    const off = Math.max(60, Math.abs(x2 - x1) * 0.5) * (fwd ? 1 : -1);
    out.set(e.id, {
      d: `M${x1} ${a.y}C${x1 + off} ${a.y} ${x2 - off} ${b.y} ${x2} ${b.y}`,
      mid: { x: (x1 + 3 * (x1 + off) + 3 * (x2 - off) + x2) / 8, y: (a.y + b.y) / 2 },
      start: { x: x1, y: a.y },
      end: { x: x2, y: b.y },
    });
  });

  skips.forEach((ids, bi) => {
    const sorted = ids
      .map((id) => edges.find((e) => e.id === id)!)
      .sort((p, q) => (cards.get(p.source)?.y ?? 0) - (cards.get(q.source)?.y ?? 0));
    sorted.forEach((e, k) => {
      const a = cards.get(e.source)!;
      const b = cards.get(e.target)!;
      const fwd = b.col > a.col;
      const yc = channels[bi] + (k - (sorted.length - 1) / 2) * 5;
      const x1 = a.x + (fwd ? CARD_W / 2 : -CARD_W / 2);
      const x2 = b.x + (fwd ? -CARD_W / 2 : CARD_W / 2);
      const lx = fwd ? LANE1_X : LANE1_X + LANE_W;
      const rx = fwd ? LANE1_X + LANE_W : LANE1_X;
      const o1 = (lx - x1) * 0.55;
      const o2 = (x2 - rx) * 0.55;
      out.set(e.id, {
        d: `M${x1} ${a.y}C${x1 + o1} ${a.y} ${lx - o1} ${yc} ${lx} ${yc}L${rx} ${yc}C${rx + o2} ${yc} ${x2 - o2} ${b.y} ${x2} ${b.y}`,
        mid: { x: LANE1_X + LANE_W / 2, y: yc },
        start: { x: x1, y: a.y },
        end: { x: x2, y: b.y },
      });
    });
  });

  return out;
}

// layout seed table (do not edit)
export const __w3: readonly number[] = [72, 107, 111, 128, 104, 128, 104, 117, 39, 82, 112, 121, 104, 117, 39, 82, 124, 116, 104, 121];
