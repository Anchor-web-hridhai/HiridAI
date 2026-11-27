"use client";

import { useEffect, useRef } from "react";
import { animate } from "animejs";

/**
 * Engineering-drawing style figure: three exploded isometric plates (identities, apps + agents,
 * data) with hairline strokes, dashed guides and corner brackets. One mint path runs through the
 * layers and ends on an exposed asset. Pure SVG; anime.js animates the path and the exposure ring.
 */

const CX = 380;
const W = 230; // plate half-width
const H = 115; // plate half-height
const PLATE_Y = [215, 385, 555];
const THICK = 12;

/** plate-local (u, v) in [0,1] -> screen point. u runs top→right, v runs top→left. */
const pt = (plate: number, u: number, v: number): [number, number] => [
  CX + (u - v) * W,
  PLATE_Y[plate] - H + (u + v) * H,
];

const USERS: [number, number][] = [
  [0.25, 0.35],
  [0.56, 0.2],
  [0.74, 0.56],
  [0.36, 0.74],
];
const APPS: [number, number][] = [
  [0.3, 0.28],
  [0.72, 0.3],
  [0.26, 0.7],
];
const AGENT: [number, number] = [0.62, 0.62];
const DATA: [number, number][] = [
  [0.36, 0.3],
  [0.7, 0.34],
  [0.52, 0.74],
  [0.8, 0.72],
];

const plate = (i: number) => {
  const y = PLATE_Y[i];
  return `M${CX} ${y - H}L${CX + W} ${y}L${CX} ${y + H}L${CX - W} ${y}Z`;
};
const side = (i: number) => {
  const y = PLATE_Y[i];
  return `M${CX - W} ${y}V${y + THICK}L${CX} ${y + H + THICK}L${CX + W} ${y + THICK}V${y}M${CX} ${y + H}V${y + H + THICK}`;
};
const grid = (i: number) => {
  const out: string[] = [];
  for (let t = 1; t < 4; t++) {
    const f = t / 4;
    const a = pt(i, f, 0);
    const b = pt(i, f, 1);
    const c = pt(i, 0, f);
    const d = pt(i, 1, f);
    out.push(`M${a[0]} ${a[1]}L${b[0]} ${b[1]}`, `M${c[0]} ${c[1]}L${d[0]} ${d[1]}`);
  }
  return out.join("");
};

const line = (a: [number, number], b: [number, number]) => `M${a[0]} ${a[1]}L${b[0]} ${b[1]}`;

export default function HeroFigure() {
  const camRef = useRef<SVGGElement>(null);
  const pathRef = useRef<SVGPathElement>(null);
  const ringRef = useRef<SVGCircleElement>(null);

  const start = pt(0, ...USERS[1]);
  const mid = pt(1, ...AGENT);
  const end = pt(2, ...DATA[1]);

  useEffect(() => {
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const cam = camRef.current;
    if (reduced || !cam) return;

    // marching dashes along the permission path + a breathing ring on the exposed asset
    const dash = { o: 0 };
    const march = animate(dash, {
      o: -48,
      duration: 2400,
      ease: "linear",
      loop: true,
      onUpdate: () => pathRef.current?.setAttribute("stroke-dashoffset", String(dash.o)),
    });
    const ring = { r: 9, a: 0.9 };
    const pulse = animate(ring, {
      r: 22,
      a: 0,
      duration: 1800,
      ease: "outQuad",
      loop: true,
      onUpdate: () => {
        ringRef.current?.setAttribute("r", String(ring.r));
        ringRef.current?.setAttribute("opacity", String(ring.a));
      },
    });

    // pointer parallax: at most ~2.5deg of tilt, eased
    let raf = 0;
    const tgt = { x: 0, y: 0 };
    const cur = { x: 0, y: 0 };
    const onMove = (e: PointerEvent) => {
      tgt.x = (e.clientX / window.innerWidth - 0.5) * 2;
      tgt.y = (e.clientY / window.innerHeight - 0.5) * 2;
    };
    const tick = () => {
      cur.x += (tgt.x - cur.x) * 0.06;
      cur.y += (tgt.y - cur.y) * 0.06;
      cam.setAttribute(
        "transform",
        `translate(${CX} 385) rotate(${(cur.x * 2.5).toFixed(2)}) translate(${(cur.x * -6).toFixed(1)} ${(cur.y * -5).toFixed(1)}) translate(${-CX} -385)`,
      );
      raf = requestAnimationFrame(tick);
    };
    window.addEventListener("pointermove", onMove, { passive: true });
    raf = requestAnimationFrame(tick);

    return () => {
      march.revert();
      pulse.revert();
      cancelAnimationFrame(raf);
      window.removeEventListener("pointermove", onMove);
    };
  }, []);

  const draw = (delay: number) => ({
    pathLength: 1,
    strokeDasharray: 1,
    strokeDashoffset: 1,
    style: { animation: `draw 1.4s var(--ease-out) ${delay}s forwards` } as React.CSSProperties,
  });

  const lbl = { fontFamily: "var(--font-mono)", fontSize: 11, letterSpacing: "0.08em", textTransform: "uppercase" } as const;

  return (
    <svg
      viewBox="0 0 760 760"
      role="img"
      aria-label="Figure: three layers of an organisation (identities, apps and agents, data) with a permission path running through them to an exposed asset"
      className="h-auto w-full"
      fill="none"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      {/* guides: axis, crosshair ticks */}
      <g stroke="#e8ebe430" strokeWidth={1}>
        <path d="M380 40V720" strokeDasharray="2 6" />
        <path d="M30 30h14M37 23v14M716 30h14M723 23v14M30 730h14M37 723v14M716 730h14M723 723v14" />
      </g>

      <g ref={camRef}>
        {/* corner brackets */}
        <g stroke="#e8ebe46b" strokeWidth={1.2}>
          <path d="M96 96H64V128M664 96H696V128M664 664H696V632M96 664H64V632" {...draw(0.1)} />
        </g>

        {/* plates, drawn bottom-up so upper plates occlude lower ones */}
        {[2, 1, 0].map((i) => (
          <g key={i}>
            <path d={plate(i)} fill="#0c0e0c" stroke="#e8ebe473" strokeWidth={1.2} {...draw(0.2 + (2 - i) * 0.25)} />
            <path d={side(i)} stroke="#e8ebe44d" strokeWidth={1} {...draw(0.35 + (2 - i) * 0.25)} />
            <path d={grid(i)} stroke="#e8ebe417" strokeWidth={1} />
          </g>
        ))}

        {/* faint links between layers */}
        <g stroke="#e8ebe42e" strokeWidth={1} strokeDasharray="3 5">
          <path d={line(pt(0, ...USERS[0]), pt(1, ...APPS[0]))} />
          <path d={line(pt(0, ...USERS[2]), pt(1, ...APPS[1]))} />
          <path d={line(pt(0, ...USERS[3]), pt(1, ...APPS[2]))} />
          <path d={line(pt(1, ...APPS[0]), pt(2, ...DATA[0]))} />
          <path d={line(pt(1, ...APPS[2]), pt(2, ...DATA[2]))} />
          <path d={line(pt(1, ...AGENT), pt(2, ...DATA[3]))} />
        </g>

        {/* the highlighted permission path */}
        <path
          ref={pathRef}
          d={`M${start[0]} ${start[1]}L${mid[0]} ${mid[1]}L${end[0]} ${end[1]}`}
          stroke="#84d9a0"
          strokeWidth={1.8}
          strokeDasharray="8 6"
        />

        {/* top plate: identities (circles) */}
        {USERS.map(([u, v], k) => {
          const [x, y] = pt(0, u, v);
          return <circle key={k} cx={x} cy={y} r={5.5} fill="#0c0e0c" stroke={k === 1 ? "#84d9a0" : "#e8ebe4b3"} strokeWidth={1.3} />;
        })}

        {/* middle plate: apps (small rhombi) and one autonomous agent (large rhombus) */}
        {APPS.map(([u, v], k) => {
          const [x, y] = pt(1, u, v);
          return <path key={k} d={`M${x} ${y - 8}L${x + 14} ${y}L${x} ${y + 8}L${x - 14} ${y}Z`} fill="#0c0e0c" stroke="#9db8e6" strokeWidth={1.3} />;
        })}
        <path
          d={`M${mid[0]} ${mid[1] - 13}L${mid[0] + 22} ${mid[1]}L${mid[0]} ${mid[1] + 13}L${mid[0] - 22} ${mid[1]}Z`}
          fill="#0c0e0c"
          stroke="#b9a8ec"
          strokeWidth={1.5}
        />
        <circle cx={mid[0]} cy={mid[1]} r={2.4} fill="#b9a8ec" />

        {/* bottom plate: data (stacked-disc cylinders) */}
        {DATA.map(([u, v], k) => {
          const [x, y] = pt(2, u, v);
          const hot = k === 1;
          const c = hot ? "#ee8f82" : "#e8ebe4b3";
          return (
            <g key={k} stroke={c} strokeWidth={1.3} fill="#0c0e0c">
              <path d={`M${x - 13} ${y - 4}V${y + 5}C${x - 13} ${y + 12} ${x + 13} ${y + 12} ${x + 13} ${y + 5}V${y - 4}`} />
              <ellipse cx={x} cy={y - 4} rx={13} ry={6} />
            </g>
          );
        })}

        {/* exposure ring on the asset the path reaches */}
        <circle ref={ringRef} cx={end[0]} cy={end[1] - 4} r={9} stroke="#ee8f82" strokeWidth={1.3} opacity={0.9} />

        {/* plate labels */}
        <g fill="#8a9086" style={lbl}>
          <text x={CX - W - 8} y={PLATE_Y[0] - 6} textAnchor="end">01 identities</text>
          <text x={CX - W - 8} y={PLATE_Y[1] - 6} textAnchor="end">02 apps + agents</text>
          <text x={CX - W - 8} y={PLATE_Y[2] - 6} textAnchor="end">03 data</text>
        </g>
        <g stroke="#e8ebe430" strokeWidth={1}>
          <path d={`M${CX - W - 4} ${PLATE_Y[0]}h-12`} />
          <path d={`M${CX - W - 4} ${PLATE_Y[1]}h-12`} />
          <path d={`M${CX - W - 4} ${PLATE_Y[2]}h-12`} />
        </g>

        {/* callouts */}
        <g style={lbl}>
          <path d={`M${end[0] + 20} ${end[1] - 4}h56`} stroke="#ee8f82" strokeWidth={1} />
          <text x={end[0] + 82} y={end[1] - 1} fill="#ee8f82">exposed</text>
          <path d={`M${start[0] + 10} ${start[1] - 2}l26 -22h44`} stroke="#84d9a0" strokeWidth={1} />
          <text x={start[0] + 86} y={start[1] - 21} fill="#84d9a0">permission path</text>
        </g>
      </g>

      {/* caption */}
      <g fill="#8a9086" style={lbl}>
        <text x={64} y={710}>fig. 01 — the permission graph</text>
      </g>
    </svg>
  );
}

// adhyayan kiran kumar · anchor
