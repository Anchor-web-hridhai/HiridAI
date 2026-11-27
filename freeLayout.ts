import { CARD_H, CARD_W, type EdgeGeometry } from "./mapLayout";

/**
 * Free-view physics for the Trust Map. Pure TypeScript (no React, no DOM) so it can be tested on its own.
 *
 * The simulation is a small force layout written for rectangular cards:
 *  - link springs pull connected cards towards a rest distance,
 *  - many-body repulsion spreads everything out,
 *  - a gentle gravity (plus a very weak pull towards the card's lane) keeps the graph together,
 *  - position-based rectangle collision means two 196x60 cards never overlap.
 * Pinned or held (being dragged) cards are immovable; everything else flows around them.
 */

export interface Pt {
  x: number;
  y: number;
}

export interface SimInit {
  id: string;
  x: number;
  y: number;
  pinned?: boolean;
  /** x of the lane this card belongs to in the structured view (weak pull), or null */
  ax?: number | null;
}

export interface SimNode extends Pt {
  id: string;
  vx: number;
  vy: number;
  pinned: boolean;
  held: boolean;
  deg: number;
  ax: number | null;
}

// ---- tuning (px, in the map's own coordinate space)
const AY = 2.0; // cards are wide and short: vertical distances count double, so the layout comes out wide like the screen
const LINK_DIST = 260;
const LINK_K = 0.9;
const REPEL = 7000;
const REPEL_RANGE2 = 1100 * 1100;
const MIN_D2 = 80 * 80;
const GRAVITY = 0.08;
const LANE_BIAS = 0.012;
const VELOCITY_DECAY = 0.58;
const ALPHA_DECAY = 0.032;
export const ALPHA_MIN = 0.012;
const GAP_X = 44; // minimum clear space between cards
const GAP_Y = 36;

export class FreeSim {
  nodes: SimNode[] = [];
  alpha = 1;
  alphaTarget = 0;
  readonly center: Pt;
  private index = new Map<string, number>();
  private links: { s: number; t: number; k: number; bias: number }[] = [];

  constructor(init: SimInit[], links: [string, string][], center: Pt) {
    this.center = center;
    init.forEach((n, i) => {
      this.index.set(n.id, i);
      this.nodes.push({ id: n.id, x: n.x, y: n.y, vx: 0, vy: 0, pinned: Boolean(n.pinned), held: false, deg: 0, ax: n.ax ?? null });
    });
    this.setLinks(links);
  }

  node(id: string): SimNode | undefined {
    const i = this.index.get(id);
    return i === undefined ? undefined : this.nodes[i];
  }

  setLinks(pairs: [string, string][]) {
    this.nodes.forEach((n) => (n.deg = 0));
    const valid: { s: number; t: number }[] = [];
    const seen = new Set<string>();
    pairs.forEach(([a, b]) => {
      const s = this.index.get(a);
      const t = this.index.get(b);
      if (s === undefined || t === undefined || s === t) return;
      // one spring per pair of cards, however many permissions connect them
      const key = s < t ? `${s}:${t}` : `${t}:${s}`;
      if (seen.has(key)) return;
      seen.add(key);
      valid.push({ s, t });
      this.nodes[s].deg++;
      this.nodes[t].deg++;
    });
    this.links = valid.map(({ s, t }) => {
      const ds = this.nodes[s].deg;
      const dt = this.nodes[t].deg;
      return { s, t, k: LINK_K / Math.min(ds, dt), bias: ds / (ds + dt) };
    });
  }

  get hot(): boolean {
    return this.alpha > ALPHA_MIN || this.alphaTarget > 0;
  }

  reheat(alpha: number) {
    this.alpha = Math.max(this.alpha, alpha);
  }

  tick() {
    this.alpha += (this.alphaTarget - this.alpha) * ALPHA_DECAY;
    const a = this.alpha;
    const ns = this.nodes;
    const n = ns.length;

    // link springs
    for (const l of this.links) {
      const s = ns[l.s];
      const t = ns[l.t];
      let dx = t.x + t.vx - s.x - s.vx;
      let dy = (t.y + t.vy - s.y - s.vy) * AY;
      const d = Math.hypot(dx, dy) || 1e-6;
      const f = ((d - LINK_DIST) / d) * a * l.k;
      dx *= f;
      dy *= f;
      t.vx -= dx * l.bias;
      t.vy -= (dy / AY) * l.bias;
      s.vx += dx * (1 - l.bias);
      s.vy += (dy / AY) * (1 - l.bias);
    }

    // many-body repulsion
    for (let i = 0; i < n; i++) {
      const p = ns[i];
      for (let j = i + 1; j < n; j++) {
        const q = ns[j];
        let dx = q.x - p.x;
        let dy = (q.y - p.y) * AY;
        let d2 = dx * dx + dy * dy;
        if (d2 < 1e-4) {
          dx = (i % 2 ? 1 : -1) * (1 + (j % 3));
          dy = (j % 2 ? 1 : -1) * (1 + (i % 3));
          d2 = dx * dx + dy * dy;
        }
        if (d2 > REPEL_RANGE2) continue;
        if (d2 < MIN_D2) d2 = MIN_D2;
        const w = (REPEL * a) / d2;
        const fx = dx * w;
        const fy = dy * w;
        p.vx -= fx;
        p.vy -= fy / AY;
        q.vx += fx;
        q.vy += fy / AY;
      }
    }

    // gravity towards the middle, and a faint pull back towards the card's lane
    const { x: cx, y: cy } = this.center;
    for (let i = 0; i < n; i++) {
      const p = ns[i];
      const own = p.deg === 0 ? 3 : 1; // loose cards are held closer so they do not drift away
      p.vx += (cx - p.x) * GRAVITY * a * own;
      p.vy += (cy - p.y) * GRAVITY * a * own;
      if (p.ax !== null) p.vx += (p.ax - p.x) * LANE_BIAS * a;
    }

    // integrate
    for (let i = 0; i < n; i++) {
      const p = ns[i];
      if (p.pinned || p.held) {
        p.vx = 0;
        p.vy = 0;
        continue;
      }
      p.vx *= VELOCITY_DECAY;
      p.vy *= VELOCITY_DECAY;
      p.x += p.vx;
      p.y += p.vy;
    }

    this.collide(0.7);
    this.collide(0.7);
  }

  /** push overlapping cards apart along the axis of least penetration; pinned/held cards do not move */
  collide(strength: number) {
    const ns = this.nodes;
    const n = ns.length;
    const bw = CARD_W + GAP_X;
    const bh = CARD_H + GAP_Y;
    for (let i = 0; i < n; i++) {
      const p = ns[i];
      for (let j = i + 1; j < n; j++) {
        const q = ns[j];
        const dx = q.x - p.x;
        const ox = bw - Math.abs(dx);
        if (ox <= 0) continue;
        const dy = q.y - p.y;
        const oy = bh - Math.abs(dy);
        if (oy <= 0) continue;
        const wp = p.pinned || p.held ? 0 : 1;
        const wq = q.pinned || q.held ? 0 : 1;
        const ws = wp + wq;
        if (ws === 0) continue;
        if (ox < oy) {
          const s = dx >= 0 ? 1 : -1;
          const m = ox * strength;
          p.x -= (s * m * wp) / ws;
          q.x += (s * m * wq) / ws;
        } else {
          const s = dy >= 0 ? 1 : -1;
          const m = oy * strength;
          p.y -= (s * m * wp) / ws;
          q.y += (s * m * wq) / ws;
        }
      }
    }
  }

  /** run the simulation to rest without animating (used for reduced motion and for tests) */
  settle(maxTicks = 420) {
    this.alphaTarget = 0;
    this.alpha = Math.max(this.alpha, 0.5);
    for (let i = 0; i < maxTicks && this.alpha > ALPHA_MIN; i++) this.tick();
    this.finalize();
  }

  /** a last strong overlap pass once the simulation has come to rest */
  finalize() {
    for (let i = 0; i < 8; i++) this.collide(1);
  }

  snapshot(): Map<string, Pt> {
    return new Map(this.nodes.map((p) => [p.id, { x: p.x, y: p.y }]));
  }
}

// ----------------------------------------------------------------------------- connections
export interface FreeEdgeIn {
  id: string;
  source: string;
  target: string;
}

/**
 * How far each connection bows. Every connection curves to the left of its own direction, so two
 * permissions running in opposite directions between the same cards bow to opposite sides and never overlap;
 * several in the same direction fan out.
 */
export function computeBends(edges: FreeEdgeIn[]): Map<string, number> {
  const groups = new Map<string, string[]>();
  edges.forEach((e) => {
    const key = `${e.source}>${e.target}`;
    groups.set(key, [...(groups.get(key) ?? []), e.id]);
  });
  const out = new Map<string, number>();
  groups.forEach((ids) => ids.forEach((id, k) => out.set(id, 0.13 + k * 0.13)));
  return out;
}

const r1 = (v: number) => Math.round(v * 10) / 10;

/** where a ray from the centre of a card towards (tx, ty) leaves the card's rectangle */
function borderPoint(c: Pt, tx: number, ty: number, gap: number): Pt {
  const vx = tx - c.x;
  const vy = ty - c.y;
  const l = Math.hypot(vx, vy);
  if (l < 1e-6) return c;
  const ux = vx / l;
  const uy = vy / l;
  const hw = CARD_W / 2 + gap;
  const hh = CARD_H / 2 + gap;
  const t = Math.min(ux === 0 ? Infinity : hw / Math.abs(ux), uy === 0 ? Infinity : hh / Math.abs(uy));
  return { x: c.x + ux * t, y: c.y + uy * t };
}

/** a curved arrow from the border of card `a` to the border of card `b` */
export function freeEdgeGeometry(a: Pt, b: Pt, bend: number): EdgeGeometry {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const dist = Math.hypot(dx, dy);
  if (dist < 1) return { d: `M${r1(a.x)} ${r1(a.y)}`, mid: { x: a.x, y: a.y }, start: a, end: b };
  const off = Math.min(dist * bend, 140);
  const cx = (a.x + b.x) / 2 + (dy / dist) * off;
  const cy = (a.y + b.y) / 2 - (dx / dist) * off;
  const s = borderPoint(a, cx, cy, 2);
  const e = borderPoint(b, cx, cy, 4);
  return {
    d: `M${r1(s.x)} ${r1(s.y)}Q${r1(cx)} ${r1(cy)} ${r1(e.x)} ${r1(e.y)}`,
    mid: { x: r1(0.25 * s.x + 0.5 * cx + 0.25 * e.x), y: r1(0.25 * s.y + 0.5 * cy + 0.25 * e.y) },
    start: s,
    end: e,
  };
}

// ---------------------------------------------------------------------------------- seeding
/** deterministic pseudo-random number in [0, 1) from a string (no Math.random: stays pure in render) */
export function hash01(s: string, salt = 0): number {
  let h = 2166136261 ^ salt;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return ((h >>> 0) % 100000) / 100000;
}

export interface SavedFree {
  pos: Record<string, [number, number]>;
  pinned: string[];
}

export interface SeedResult {
  pos: Map<string, Pt>;
  pinned: Set<string>;
  /** how much energy the simulation should start with (0 = the saved layout is restored exactly) */
  alpha0: number;
  center: Pt;
}

/**
 * Initial positions for the free view.
 *  - nothing saved: start from the structured lanes so switching views feels continuous (plus a hair of jitter
 *    so identical columns do not lock into perfect symmetry);
 *  - something saved: restore it; cards that are new are placed beside the neighbours they connect to.
 */
export function seedPositions(ids: string[], edges: FreeEdgeIn[], lanes: ReadonlyMap<string, Pt>, saved: SavedFree | null): SeedResult {
  const pos = new Map<string, Pt>();
  const pinned = new Set<string>();
  const jitter = (id: string, salt: number, amp: number) => (hash01(id, salt) - 0.5) * 2 * amp;

  if (saved) {
    ids.forEach((id) => {
      const p = saved.pos[id];
      if (p && Number.isFinite(p[0]) && Number.isFinite(p[1])) pos.set(id, { x: p[0], y: p[1] });
    });
    saved.pinned.forEach((id) => {
      if (pos.has(id)) pinned.add(id);
    });
  }

  let alpha0 = 0;
  if (pos.size === 0) {
    ids.forEach((id) => {
      const l = lanes.get(id) ?? { x: 0, y: 0 };
      pos.set(id, { x: l.x + jitter(id, 1, 5), y: l.y + jitter(id, 2, 5) });
    });
    alpha0 = 0.55;
  } else if (pos.size < ids.length) {
    alpha0 = 0.35;
    const known = [...pos.values()];
    const mx = known.reduce((s, p) => s + p.x, 0) / known.length;
    const my = known.reduce((s, p) => s + p.y, 0) / known.length;
    for (let pass = 0; pass < 4; pass++) {
      ids.forEach((id) => {
        if (pos.has(id)) return;
        const near = edges
          .filter((e) => e.source === id || e.target === id)
          .map((e) => pos.get(e.source === id ? e.target : e.source))
          .filter(Boolean) as Pt[];
        if (!near.length && pass < 3) return;
        const base = near.length
          ? { x: near.reduce((s, p) => s + p.x, 0) / near.length, y: near.reduce((s, p) => s + p.y, 0) / near.length }
          : { x: mx, y: my };
        pos.set(id, { x: base.x + jitter(id, 3, 110) + 60, y: base.y + jitter(id, 4, 110) });
      });
    }
  }

  const all = [...pos.values()];
  const center = all.length
    ? { x: all.reduce((s, p) => s + p.x, 0) / all.length, y: all.reduce((s, p) => s + p.y, 0) / all.length }
    : { x: 0, y: 0 };
  return { pos, pinned, alpha0, center };
}

// -------------------------------------------------------------------------------- persistence
const freeKey = (storageKey: string) => `${storageKey}:trustmap:free`;

export function loadFree(storageKey: string): SavedFree | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(freeKey(storageKey));
    if (!raw) return null;
    const v = JSON.parse(raw) as { v?: number; pos?: SavedFree["pos"]; pinned?: string[] };
    if (v.v !== 1 || !v.pos || typeof v.pos !== "object") return null;
    return { pos: v.pos, pinned: Array.isArray(v.pinned) ? v.pinned : [] };
  } catch {
    return null;
  }
}

export function saveFree(storageKey: string, pos: ReadonlyMap<string, Pt>, pinned: ReadonlySet<string>) {
  if (typeof window === "undefined") return;
  try {
    const rec: SavedFree["pos"] = {};
    pos.forEach((p, id) => (rec[id] = [r1(p.x), r1(p.y)]));
    window.localStorage.setItem(freeKey(storageKey), JSON.stringify({ v: 1, pos: rec, pinned: [...pinned] }));
  } catch {
    /* storage full or blocked: the layout simply is not remembered */
  }
}

export function clearFree(storageKey: string) {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.removeItem(freeKey(storageKey));
  } catch {
    /* ignore */
  }
}

// adhyayan kiran kumar · anchor
