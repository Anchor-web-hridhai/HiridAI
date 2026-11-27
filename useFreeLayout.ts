"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { FreeSim, computeBends, freeEdgeGeometry, loadFree, saveFree, seedPositions, type FreeEdgeIn, type Pt, type SimInit } from "./freeLayout";

/* ------------------------------------------------------------------------------ layout mode */
export type LayoutMode = "structured" | "free";

const modeListeners = new Set<() => void>();
const memoryMode = new Map<string, LayoutMode>();
const modeStorageKey = (k: string) => `${k}:trustmap:mode`;

function readMode(k: string): LayoutMode {
  const mem = memoryMode.get(k);
  if (mem) return mem;
  try {
    return window.localStorage.getItem(modeStorageKey(k)) === "free" ? "free" : "structured";
  } catch {
    return "structured";
  }
}

function subscribeMode(cb: () => void) {
  modeListeners.add(cb);
  window.addEventListener("storage", cb);
  return () => {
    modeListeners.delete(cb);
    window.removeEventListener("storage", cb);
  };
}

/** structured (lanes) or free (physics); remembered per workspace in localStorage */
export function useLayoutMode(storageKey: string): [LayoutMode, (m: LayoutMode) => void] {
  const mode = useSyncExternalStore(
    subscribeMode,
    () => readMode(storageKey),
    () => "structured" as LayoutMode,
  );
  const set = useCallback(
    (m: LayoutMode) => {
      memoryMode.set(storageKey, m);
      try {
        window.localStorage.setItem(modeStorageKey(storageKey), m);
      } catch {
        /* the choice just lasts for this visit */
      }
      modeListeners.forEach((cb) => cb());
    },
    [storageKey],
  );
  return [mode, set];
}

/* -------------------------------------------------------------------------------- free layout */
interface Model {
  key: string;
  init: SimInit[];
  alpha0: number;
  center: Pt;
}

export interface FreeState {
  model: Model;
  /** positions as of the last time the simulation came to rest (or the start) */
  pos: Map<string, Pt>;
  pinned: Set<string>;
  /** the simulation is running or a card is being dragged */
  moving: boolean;
  /** bumps every time `pos` is refreshed */
  rev: number;
  /** what the camera should do for this revision: 0 nothing, 1 fit unless the user has taken over, 2 always fit */
  fit: 0 | 1 | 2;
  dragId: string | null;
}

export interface FreeOptions {
  enabled: boolean;
  storageKey: string;
  nodes: { id: string }[];
  /** the permissions: these drive the physics (springs) */
  edges: FreeEdgeIn[];
  /** extra connections that are drawn but exert no force (a proposed grant) */
  overlay: FreeEdgeIn[];
  /** structured-view positions, used to seed the very first free layout */
  lanes: ReadonlyMap<string, Pt>;
  reduced: boolean;
  svgRef: React.RefObject<SVGSVGElement | null>;
  /** screen -> map coordinates */
  toWorld: (clientX: number, clientY: number) => Pt;
}

export interface FreeApi {
  state: FreeState | null;
  startDrag: (id: string, e: React.PointerEvent) => void;
  unpin: (id: string) => void;
  /** unpin everything and let the physics find a fresh arrangement */
  arrange: () => void;
  setAllPinned: (pinned: boolean) => void;
  isDragging: () => boolean;
  /** true right after a drag ends, so the click that follows it can be ignored */
  justDragged: () => boolean;
}

interface DomCache {
  nodes: Map<string, Element>;
  edges: Map<string, { d: Element[]; mid: { el: Element; dy: number }[] }>;
}

const r1 = (v: number) => Math.round(v * 10) / 10;
const pairsOf = (edges: FreeEdgeIn[]) => edges.map((e) => [e.source, e.target] as [string, string]);
const DRAG_THRESHOLD = 4;

function toInit(ids: string[], pos: Map<string, Pt>, pinned: Set<string>, lanes: ReadonlyMap<string, Pt>): SimInit[] {
  return ids.map((id) => {
    const p = pos.get(id) ?? { x: 0, y: 0 };
    return { id, x: p.x, y: p.y, pinned: pinned.has(id), ax: lanes.get(id)?.x ?? null };
  });
}

function buildState(key: string, ids: string[], edges: FreeEdgeIn[], lanes: ReadonlyMap<string, Pt>, storageKey: string, reduced: boolean): FreeState {
  const seed = seedPositions(ids, edges, lanes, loadFree(storageKey));
  let pos = seed.pos;
  let alpha0 = seed.alpha0;
  if (reduced && alpha0 > 0) {
    // reduced motion: no animated settle, start from the finished layout
    const sim = new FreeSim(toInit(ids, pos, seed.pinned, lanes), pairsOf(edges), seed.center);
    sim.alpha = alpha0;
    sim.settle();
    pos = sim.snapshot();
    alpha0 = 0;
  }
  return {
    model: { key, init: toInit(ids, pos, seed.pinned, lanes), alpha0, center: seed.center },
    pos,
    pinned: seed.pinned,
    moving: alpha0 > 0,
    rev: 0,
    fit: 0,
    dragId: null,
  };
}

export function useFreeLayout(o: FreeOptions): FreeApi {
  const { enabled, storageKey, nodes, edges, overlay, lanes, reduced, svgRef, toWorld } = o;

  // ---- state is rebuilt (derived during render) whenever the free view is switched on or the set of cards changes
  const ids = nodes.map((n) => n.id);
  const key = enabled && ids.length ? `${storageKey}|${ids.join(",")}` : "";
  const [st, setSt] = useState<FreeState | null>(null);
  if ((st?.model.key ?? "") !== key) {
    setSt(key ? buildState(key, ids, edges, lanes, storageKey, reduced) : null);
  }
  const model = st ? st.model : null;

  // ---- everything the animation loop and the pointer handlers need, kept in refs
  const simRef = useRef<FreeSim | null>(null);
  const ctxRef = useRef<{ model: Model; patch: (fn: (prev: FreeState) => Partial<FreeState>) => void } | null>(null);
  const loop = useRef({ raf: 0, last: 0, announced: false, fit: 0 as 0 | 1 | 2 });
  const domRef = useRef<DomCache | null>(null);
  const geoRef = useRef<{ edges: FreeEdgeIn[]; bends: Map<string, number> }>({ edges: [], bends: new Map() });
  const edgesRef = useRef(edges);
  const toWorldRef = useRef(toWorld);
  const reducedRef = useRef(reduced);
  const keyRef = useRef(storageKey);
  const lastLinks = useRef("");
  const dragRef = useRef<{ teardown: () => void; active: boolean } | null>(null);
  const justDraggedRef = useRef(false);

  useEffect(() => {
    toWorldRef.current = toWorld;
    reducedRef.current = reduced;
    keyRef.current = storageKey;
    edgesRef.current = edges;
  });
  // (a layout effect, so it is current before the post-commit position sync below runs)
  useLayoutEffect(() => {
    const all = [...edges, ...overlay];
    geoRef.current = { edges: all, bends: computeBends(all) };
  }, [edges, overlay]);

  // ---- writing positions straight into the DOM (no React render per frame)
  const applyDom = useCallback(() => {
    const sim = simRef.current;
    const svg = svgRef.current;
    if (!sim || !svg) return;
    let dom = domRef.current;
    if (!dom) {
      const nodesMap = new Map<string, Element>();
      svg.querySelectorAll("[data-nid]").forEach((el) => nodesMap.set(el.getAttribute("data-nid") ?? "", el));
      const edgesMap: DomCache["edges"] = new Map();
      svg.querySelectorAll("[data-eid]").forEach((el) => {
        const id = el.getAttribute("data-eid") ?? "";
        let rec = edgesMap.get(id);
        if (!rec) edgesMap.set(id, (rec = { d: [], mid: [] }));
        if (el.getAttribute("data-role") === "mid") rec.mid.push({ el, dy: Number(el.getAttribute("data-dy") ?? 0) });
        else rec.d.push(el);
      });
      dom = domRef.current = { nodes: nodesMap, edges: edgesMap };
    }
    for (const p of sim.nodes) dom.nodes.get(p.id)?.setAttribute("transform", `translate(${r1(p.x)} ${r1(p.y)})`);
    const { edges: list, bends } = geoRef.current;
    for (const e of list) {
      const rec = dom.edges.get(e.id);
      if (!rec) continue;
      const a = sim.node(e.source);
      const b = sim.node(e.target);
      if (!a || !b) continue;
      const g = freeEdgeGeometry(a, b, bends.get(e.id) ?? 0.13);
      for (const el of rec.d) el.setAttribute("d", g.d);
      for (const m of rec.mid) m.el.setAttribute("transform", `translate(${g.mid.x} ${g.mid.y + m.dy})`);
    }
  }, [svgRef]);

  const persist = useCallback((sim: FreeSim) => {
    const pinned = new Set(sim.nodes.filter((n) => n.pinned).map((n) => n.id));
    saveFree(keyRef.current, sim.snapshot(), pinned);
  }, []);

  // ---- the animation loop: runs only while the simulation has energy
  const kick = useCallback(() => {
    const L = loop.current;
    if (L.raf) return;
    L.last = performance.now();
    const frame = (t: number) => {
      L.raf = 0;
      const sim = simRef.current;
      const ctx = ctxRef.current;
      if (!sim || !ctx) return;
      if (!L.announced) {
        L.announced = true;
        ctx.patch(() => ({ moving: true }));
      }
      const dt = Math.min(250, Math.max(0, t - L.last));
      L.last = t;
      const steps = reducedRef.current ? 420 : Math.max(1, Math.min(10, Math.round(dt / 16.7)));
      for (let i = 0; i < steps && sim.hot; i++) sim.tick();
      applyDom();
      if (sim.hot) {
        L.raf = requestAnimationFrame(frame);
        return;
      }
      sim.finalize();
      applyDom();
      L.announced = false;
      const pos = sim.snapshot();
      const pinned = new Set(sim.nodes.filter((n) => n.pinned).map((n) => n.id));
      const fit = L.fit;
      L.fit = 0;
      ctx.patch((prev) => ({ pos, pinned, moving: false, rev: prev.rev + 1, fit, dragId: null }));
      saveFree(keyRef.current, pos, pinned);
    };
    L.raf = requestAnimationFrame(frame);
  }, [applyDom]);

  // ---- create the simulation for a model, tear it down when the model goes away
  useEffect(() => {
    if (!model) return;
    const sim = new FreeSim(model.init, pairsOf(edgesRef.current), model.center);
    sim.alpha = model.alpha0;
    simRef.current = sim;
    ctxRef.current = { model, patch: (fn) => setSt((prev) => (prev && prev.model === model ? { ...prev, ...fn(prev) } : prev)) };
    domRef.current = null;
    lastLinks.current = edgesRef.current.map((e) => `${e.source}>${e.target}`).sort().join("|");
    const L = loop.current;
    L.announced = false;
    L.fit = model.alpha0 > 0 ? 1 : 0;
    if (model.alpha0 > 0) kick();
    return () => {
      if (L.raf) cancelAnimationFrame(L.raf);
      L.raf = 0;
      dragRef.current?.teardown();
      dragRef.current = null;
      simRef.current = null;
      ctxRef.current = null;
      domRef.current = null;
    };
  }, [model, kick]);

  // ---- permissions changed (a revoke, a new grant): relink and let things settle gently
  const linksSig = edges.map((e) => `${e.source}>${e.target}`).sort().join("|");
  useEffect(() => {
    const sim = simRef.current;
    if (!sim || lastLinks.current === linksSig) return;
    lastLinks.current = linksSig;
    sim.setLinks(pairsOf(edgesRef.current));
    sim.reheat(0.25);
    kick();
  }, [linksSig, kick]);

  // ---- React commits can reset element attributes (new cards, re-mounted paths): re-apply the live positions
  useLayoutEffect(() => {
    domRef.current = null;
    if (model && ctxRef.current?.model === model) applyDom();
  });

  // ---- direct manipulation
  const startDrag = useCallback(
    (id: string, e: React.PointerEvent) => {
      if (e.button !== 0 || !e.isPrimary) return;
      const sim = simRef.current;
      const ctx = ctxRef.current;
      const node = sim?.node(id);
      if (!sim || !ctx || !node) return;
      dragRef.current?.teardown();
      const sx = e.clientX;
      const sy = e.clientY;
      const w0 = toWorldRef.current(sx, sy);
      const ox = node.x - w0.x;
      const oy = node.y - w0.y;
      let moved = false;

      const onMove = (ev: PointerEvent) => {
        if (!moved) {
          if (Math.hypot(ev.clientX - sx, ev.clientY - sy) < DRAG_THRESHOLD) return;
          moved = true;
          if (dragRef.current) dragRef.current.active = true;
          node.held = true;
          if (!reducedRef.current) {
            sim.alphaTarget = 0.28;
            sim.reheat(0.28);
          }
          ctx.patch(() => ({ moving: true, dragId: id }));
        }
        const w = toWorldRef.current(ev.clientX, ev.clientY);
        node.x = w.x + ox;
        node.y = w.y + oy;
        node.vx = 0;
        node.vy = 0;
        if (reducedRef.current) applyDom();
        else kick();
      };
      const finish = () => {
        teardown();
        if (!moved) return;
        node.held = false;
        node.pinned = true;
        sim.alphaTarget = 0;
        justDraggedRef.current = true;
        window.setTimeout(() => (justDraggedRef.current = false), 0);
        ctx.patch((prev) => ({ pinned: new Set(prev.pinned).add(id), dragId: null }));
        sim.reheat(reducedRef.current ? 0.5 : 0.2);
        kick();
        persist(sim);
      };
      const teardown = () => {
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("pointerup", finish);
        window.removeEventListener("pointercancel", finish);
        if (dragRef.current && dragRef.current.teardown === teardown) dragRef.current = null;
      };
      window.addEventListener("pointermove", onMove);
      window.addEventListener("pointerup", finish);
      window.addEventListener("pointercancel", finish);
      dragRef.current = { teardown, active: false };
    },
    [applyDom, kick, persist],
  );

  const unpin = useCallback(
    (id: string) => {
      const sim = simRef.current;
      const ctx = ctxRef.current;
      const node = sim?.node(id);
      if (!sim || !ctx || !node || !node.pinned) return;
      node.pinned = false;
      ctx.patch((prev) => {
        const pinned = new Set(prev.pinned);
        pinned.delete(id);
        return { pinned };
      });
      sim.reheat(0.25);
      kick();
    },
    [kick],
  );

  const arrange = useCallback(() => {
    const sim = simRef.current;
    const ctx = ctxRef.current;
    if (!sim || !ctx) return;
    sim.nodes.forEach((n) => (n.pinned = false));
    ctx.patch(() => ({ pinned: new Set<string>() }));
    loop.current.fit = 2;
    sim.alphaTarget = 0;
    sim.alpha = 1;
    kick();
  }, [kick]);

  const setAllPinned = useCallback(
    (pinned: boolean) => {
      const sim = simRef.current;
      const ctx = ctxRef.current;
      if (!sim || !ctx) return;
      sim.nodes.forEach((n) => (n.pinned = pinned));
      ctx.patch(() => ({ pinned: pinned ? new Set(sim.nodes.map((n) => n.id)) : new Set<string>() }));
      persist(sim);
    },
    [persist],
  );

  const isDragging = useCallback(() => dragRef.current?.active === true, []);
  const justDragged = useCallback(() => justDraggedRef.current, []);

  return { state: st, startDrag, unpin, arrange, setAllPinned, isDragging, justDragged };
}

// signed: Adhyayan Kiran Kumar
