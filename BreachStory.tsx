"use client";

import { motion, useMotionValue, useTransform, type MotionValue } from "motion/react";
import { AppWindow, Database, FolderOpen, Headset, Landmark, ShieldCheck, Tablet } from "lucide-react";
import { Container, Num, Pill, Pinned, ProductFrame, Reveal, useSeg, useStage } from "./kit";
import { C, EdgeLine, ScaledStage, StageCard, StagePill, edgeGeom, useViewportHeight, type Box } from "./DetectStage";

const W = 720;
const H = 400;
const BW = 184;
const BH = 58;
const box = (x: number, y: number): Box => ({ x, y, w: BW, h: BH });

const IPAD = box(110, 86);
const QN = box(360, 86);
const SHARED = box(360, 206);
const FINANCE = box(620, 206);
const HELP = box(360, 326);
const PII = box(620, 326);

const G_IQ = edgeGeom(IPAD, QN);
const G_QS = edgeGeom(QN, SHARED);
const G_SF = edgeGeom(SHARED, FINANCE);
const G_SH = edgeGeom(SHARED, HELP);
const G_HP = edgeGeom(HELP, PII);

const STEPS = [
  {
    k: "entry",
    tactic: "initial access",
    title: "an attacker steals Maya's personal iPad.",
    why: "the device is unmanaged, so its stored token cannot be wiped or revoked. the token is 47 days old and still valid.",
  },
  {
    k: "hop1",
    tactic: "lateral movement · abused permission",
    title: "it replays the synced QuickNotes token.",
    why: "an unmanaged iPad was never meant to act as QuickNotes, yet a stale synced token is still accepted.",
  },
  {
    k: "hop2",
    tactic: "collection · abused permission",
    title: "quicknotes reaches the shared drive.",
    why: "its drifted read:drive_all scope was never approved: QuickNotes was approved for read:calendar only.",
  },
  {
    k: "hop3",
    tactic: "impact · inherited permission",
    title: "the drive bridges to the finance vault.",
    why: "the drive legitimately integrates with the accounting subfolder, so the attacker inherits it. a branch through helpdesk sync also reaches the customer pii database.",
  },
  {
    k: "fix",
    tactic: "break the chain",
    title: "one revoke contains it.",
    why: "anchor proves it on a copy of the graph: revoke iPad → QuickNotes and 1 of 19 entities stays compromised. risk score 70 → 55.",
  },
];
const STOPS = [0, 0.18, 0.38, 0.58, 0.78];

const SCENARIOS = ["vendor breach", "prompt-injected agent", "phished manager", "returning contractor"];

/** The whole breach, driven by `progress`: entry -> three hops -> branch -> choke point applied -> contained. */
function BreachScene({ progress, maxH }: { progress: MotionValue<number>; maxH: number }) {
  const base = useSeg(progress, 0, 0.1);
  const baseEdges = useSeg(progress, 0.02, 0.12);
  const fixed = useSeg(progress, 0.86, 0.94);
  const entryPill = useReach(progress, 0.04, 0.12, fixed);
  const notFixed = useTransform(fixed, (v) => 1 - v);

  // reached (compromised) states, released again once the chain is cut
  const rQn = useReach(progress, 0.26, 0.34, fixed);
  const rShared = useReach(progress, 0.46, 0.54, fixed);
  const rFin = useReach(progress, 0.64, 0.72, fixed);
  const rHelp = useReach(progress, 0.66, 0.74, fixed);
  const rPii = useReach(progress, 0.7, 0.78, fixed);

  const e1 = useSeg(progress, 0.2, 0.32);
  const e2 = useSeg(progress, 0.4, 0.52);
  const e3 = useSeg(progress, 0.6, 0.7);
  const e4 = useSeg(progress, 0.62, 0.72);
  const e5 = useSeg(progress, 0.68, 0.78);

  const pill1 = useReach(progress, 0.28, 0.36, fixed);
  const pill2 = useReach(progress, 0.48, 0.56, fixed);
  const pill3 = useReach(progress, 0.66, 0.74, fixed);
  const pill4 = useReach(progress, 0.74, 0.8, fixed);
  const cutPill = useSeg(progress, 0.88, 0.94);
  const choke = useSeg(progress, 0.8, 0.88);
  const chokeY = useTransform(choke, [0, 1], [14, 0]);
  const entryRisk = useSeg(progress, 0.06, 0.14);
  const critical = useTransform([entryRisk, notFixed], ([a, b]: number[]) => a * b);
  const entryPlain = useTransform([base, entryRisk], ([a, b]: number[]) => a * (1 - b));
  const entryHot = useTransform([base, entryRisk], ([a, b]: number[]) => a * b);

  const compromised = useTransform(progress, [0, 0.06, 0.26, 0.34, 0.46, 0.54, 0.64, 0.72, 0.74, 0.78, 0.86, 0.94, 1], [0, 1, 1, 2, 2, 3, 3, 4, 5, 6, 6, 1, 1]);
  const sensitive = useTransform(progress, [0, 0.46, 0.54, 0.64, 0.72, 0.74, 0.78, 0.86, 0.94, 1], [0, 0, 1, 1, 2, 2, 3, 3, 0, 0]);
  const hopsRaw = useTransform(progress, [0, 0.46, 0.54, 0.86, 0.94, 1], [0, 0, 2, 2, 0, 0]);
  const hops = useTransform(hopsRaw, (v) => (v < 0.5 ? "–" : String(Math.round(v))));
  const abused = useTransform(progress, [0, 0.26, 0.34, 0.46, 0.54, 0.86, 0.94, 1], [0, 0, 1, 1, 2, 2, 0, 0]);
  const statColor = useTransform(progress, (v): string => (v < 0.06 ? "#e8ebe4" : v > 0.9 ? C.safe : C.risk));

  return (
    <div>
      {/* verdict banner: critical breach, then contained once the choke point is applied */}
      <div className="grid min-h-11 border-b border-line px-4 py-2.5 [&>*]:col-start-1 [&>*]:row-start-1">
        <motion.p style={{ opacity: critical }} className="font-data flex flex-wrap items-center gap-x-2.5 gap-y-1 self-center text-[11px] leading-snug text-risk">
          <span className="inline-flex items-center gap-1.5 rounded border border-risk/60 bg-risk/10 px-2 py-0.5 font-semibold uppercase tracking-wider">
            <span aria-hidden="true" className="h-1.5 w-1.5 animate-pulse rounded-full bg-risk" /> critical breach
          </span>
          from Maya Personal iPad an attacker reaches 3 sensitive assets (2 critical), the nearest in 2 hops
        </motion.p>
        <motion.p style={{ opacity: fixed }} className="font-data flex flex-wrap items-center gap-x-2.5 gap-y-1 self-center text-[11px] leading-snug text-safe">
          <span className="inline-flex items-center gap-1.5 rounded border border-safe/60 bg-safe/10 px-2 py-0.5 font-semibold uppercase tracking-wider">
            <ShieldCheck aria-hidden="true" className="h-3 w-3" /> contained
          </span>
          1 of 19 entities compromised · risk score 70 → 55 · live permissions unchanged
        </motion.p>
      </div>

      <ScaledStage w={W} h={H} maxH={maxH}>
        <svg aria-hidden="true" className="pointer-events-none absolute left-0 top-0" width={W} height={H} viewBox={`0 0 ${W} ${H}`}>
          <EdgeLine geom={G_IQ} draw={baseEdges} color={C.dim} flow={false} dim={fixed} />
          <EdgeLine geom={G_QS} draw={baseEdges} color={C.dim} flow={false} />
          <EdgeLine geom={G_SF} draw={baseEdges} color={C.dim} flow={false} />
          <EdgeLine geom={G_SH} draw={baseEdges} color={C.dim} flow={false} />
          <EdgeLine geom={G_HP} draw={baseEdges} color={C.dim} flow={false} />
          <EdgeLine geom={G_IQ} draw={e1} color={C.risk} width={2.4} dim={fixed} />
          <EdgeLine geom={G_QS} draw={e2} color={C.risk} width={2.4} dim={fixed} />
          <EdgeLine geom={G_SF} draw={e3} color={C.risk} width={2.2} dim={fixed} />
          <EdgeLine geom={G_SH} draw={e4} color={C.risk} width={2.2} dim={fixed} />
          <EdgeLine geom={G_HP} draw={e5} color={C.risk} width={2.2} dim={fixed} />
        </svg>

        <StageCard box={IPAD} appear={entryPlain} icon={Tablet} label="Maya's iPad" sub="device · unmanaged" />
        <StageCard box={IPAD} appear={entryHot} icon={Tablet} label="Maya's iPad" sub="stolen · token valid" tone="risk" pulse tag="attacker entry" />

        <Compromised box={QN} base={base} reached={rQn} icon={AppWindow} label="QuickNotes Sync" sub="app · third party" />
        <Compromised box={SHARED} base={base} reached={rShared} icon={FolderOpen} label="Shared Drive" sub="data · high" />
        <Compromised box={FINANCE} base={base} reached={rFin} icon={Landmark} label="Finance Vault" sub="data · critical" />
        <Compromised box={HELP} base={base} reached={rHelp} icon={Headset} label="Helpdesk Sync" sub="service integration" />
        <Compromised box={PII} base={base} reached={rPii} icon={Database} label="PII Database" sub="data · critical" />

        <StagePill at={{ x: IPAD.x, y: IPAD.y + 46 }} show={entryPill} tone="risk">0 · initial access</StagePill>
        <StagePill at={{ x: G_IQ.mid.x, y: IPAD.y - 46 }} show={pill1} tone="risk">1 · lateral movement · abused</StagePill>
        <StagePill at={{ x: G_QS.mid.x + 96, y: G_QS.mid.y }} show={pill2} tone="risk">2 · collection · abused</StagePill>
        <StagePill at={{ x: G_SF.mid.x, y: G_SF.mid.y - 24 }} show={pill3} tone="risk">3 · impact</StagePill>
        <StagePill at={{ x: G_SH.mid.x + 70, y: G_SH.mid.y }} show={pill4} tone="default">also reachable</StagePill>
        <StagePill at={{ x: G_IQ.mid.x, y: IPAD.y + 46 }} show={cutPill} tone="safe">e_tablet_quicknotes · revoked</StagePill>

        <motion.div style={{ opacity: choke, y: chokeY, left: 14, top: 168, width: 216 }} className="absolute rounded-xl border border-signal/50 bg-signal/[0.06] p-3.5">
          <p className="label-mono !text-[10px] !text-signal">break the chain</p>
          <p className="mt-1.5 text-[13px] font-medium leading-snug text-ink">revoke Maya Personal iPad → QuickNotes</p>
          <p className="font-data mt-1.5 text-[10.5px] leading-snug text-ink-dim">e_tablet_quicknotes · cuts 5 entities · 0 sensitive assets remain</p>
        </motion.div>
      </ScaledStage>

      <div className="grid grid-cols-2 gap-px border-t border-line bg-line sm:grid-cols-4">
        <Stat label="entities compromised" color={statColor}>
          <Num value={compromised} />
          <span className="text-ink-dim"> / 19</span>
        </Stat>
        <Stat label="sensitive assets in reach" color={statColor}>
          <Num value={sensitive} />
        </Stat>
        <Stat label="hops to first sensitive" color={statColor}>
          <motion.span>{hops}</motion.span>
        </Stat>
        <Stat label="abused permissions" color={statColor}>
          <Num value={abused} />
        </Stat>
      </div>
    </div>
  );
}

/** 0..1 "this entity is compromised" value that releases when the chain is cut. */
function useReach(progress: MotionValue<number>, from: number, to: number, fixed: MotionValue<number>) {
  const r = useSeg(progress, from, to);
  return useTransform([r, fixed], ([a, b]: number[]) => a * (1 - b));
}

function Compromised({
  box: b,
  base,
  reached,
  icon,
  label,
  sub,
}: {
  box: Box;
  base: MotionValue<number>;
  reached: MotionValue<number>;
  icon: typeof AppWindow;
  label: string;
  sub: string;
}) {
  // not compromised: shown dim; compromised: crimson and pulsing (as in the product's breach overlay)
  const plain = useTransform([base, reached], ([a, r]: number[]) => a * (1 - r) * 0.34);
  const hot = useTransform([base, reached], ([a, r]: number[]) => a * r);
  return (
    <>
      <StageCard box={b} appear={plain} icon={icon} label={label} sub={sub} />
      <StageCard box={b} appear={hot} icon={icon} label={label} sub={sub} tone="risk" pulse />
    </>
  );
}

function Stat({ label, color, children }: { label: string; color: MotionValue<string>; children: React.ReactNode }) {
  return (
    <div className="bg-raised px-4 py-3">
      <p className="label-mono !text-[10px]">{label}</p>
      <motion.p style={{ color }} className="font-data mt-1.5 text-2xl font-semibold">
        {children}
      </motion.p>
    </div>
  );
}

function Head() {
  return (
    <header>
      <p className="label-mono">
        <span className="text-ink-2">05</span> breach simulation
      </p>
      <h2 className="title mt-3 text-[clamp(1.8rem,1.1rem+1.9vw,2.8rem)] text-ink-2">see how an attacker really gets in.</h2>
    </header>
  );
}

function Scenarios() {
  return (
    <div className="mt-6 max-w-[48ch]">
      <p className="label-mono !text-[10px]">more scenarios</p>
      <div className="mt-2.5 flex flex-wrap gap-2">
        {SCENARIOS.map((s) => (
          <Pill key={s}>{s}</Pill>
        ))}
      </div>
      <p className="mt-3 text-[13px] leading-relaxed text-ink-dim">or pick any person, app, device or agent as the entry point, in your own workspace too.</p>
    </div>
  );
}

function BreachBody({ progress, pinned }: { progress: MotionValue<number>; pinned: boolean }) {
  const stage = useStage(progress, STOPS);
  const vh = useViewportHeight();
  const maxH = Math.max(200, vh - 310);
  // unpinned: two static scenes (the breach in full, then the same breach contained)
  const chain = useMotionValue(0.8);
  const contained = useMotionValue(1);

  if (!pinned) {
    return (
      <Container>
        <Head />
        <ol className="mt-8 space-y-6">
          {STEPS.map((s, i) => (
            <li key={s.k} className="border-l-2 border-line-strong pl-4">
              <p className="font-data text-[11px] uppercase tracking-wide text-signal">
                {String(i).padStart(2, "0")} · {s.tactic}
              </p>
              <p className="title mt-1.5 text-[1.2rem] text-ink">{s.title}</p>
              <p className="mt-1.5 text-[14.5px] leading-relaxed text-ink-dim">{s.why}</p>
            </li>
          ))}
        </ol>
        <div className="mt-10 space-y-8">
          <Reveal>
            <ProductFrame label="breach simulation · stolen personal iPad" right={<span className="hidden sm:inline">live permissions unchanged</span>}>
              <BreachScene progress={chain} maxH={9999} />
            </ProductFrame>
          </Reveal>
          <Reveal>
            <ProductFrame label="after the fix · same breach, re-simulated" right={<span className="hidden sm:inline">live permissions unchanged</span>}>
              <BreachScene progress={contained} maxH={9999} />
            </ProductFrame>
          </Reveal>
        </div>
        <Scenarios />
      </Container>
    );
  }

  return (
    <Container className="h-full">
      <div className="grid h-full items-center gap-8 lg:grid-cols-[minmax(0,5fr)_minmax(0,7fr)] lg:gap-12">
        <div>
          <Head />
          <ol className="mt-7 space-y-0.5" aria-label="Attack chain">
            {STEPS.map((s, i) => {
              const on = i === stage;
              return (
                <li key={s.k} aria-current={on ? "step" : undefined} className={`border-l-2 pl-4 transition-colors duration-300 ${on ? (i === STEPS.length - 1 ? "border-safe" : "border-risk") : "border-line"}`}>
                  <p className={`flex items-baseline gap-3 py-1.5 transition-colors duration-300 ${on ? "text-ink" : "text-ink-dim"}`}>
                    <span className={`font-data text-[11px] ${on ? (i === STEPS.length - 1 ? "text-safe" : "text-risk") : ""}`}>{i === STEPS.length - 1 ? "fix" : String(i).padStart(2, "0")}</span>
                    <span className="title text-[clamp(1rem,0.9rem+0.4vw,1.25rem)]">{s.title}</span>
                  </p>
                  <div className={`grid transition-all duration-500 ${on ? "grid-rows-[1fr] opacity-100" : "grid-rows-[0fr] opacity-0"}`}>
                    <div className="overflow-hidden">
                      <div className="min-h-[7.4rem]">
                        <p className="font-data text-[10.5px] uppercase tracking-wide text-ink-dim">{s.tactic}</p>
                        <p className="max-w-[46ch] pb-2.5 pt-1 text-[14px] leading-relaxed text-ink-dim">{s.why}</p>
                      </div>
                    </div>
                  </div>
                </li>
              );
            })}
          </ol>
          <Scenarios />
        </div>
        <ProductFrame label="breach simulation · stolen personal iPad" right={<span className="hidden sm:inline">live permissions unchanged</span>}>
          <BreachScene progress={progress} maxH={maxH} />
        </ProductFrame>
      </div>
    </Container>
  );
}

/** Chapter 05: an attacker's route into the Meridian Labs demo, hop by hop, then the one fix that cuts it. */
export default function BreachStory() {
  return (
    <Pinned id="breach" length={440}>
      {(progress, { pinned }) => <BreachBody progress={progress} pinned={pinned} />}
    </Pinned>
  );
}

/* coded by adhyayan kiran kumar */
