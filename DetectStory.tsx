"use client";

import { AnimatePresence, motion, useTransform, type MotionValue } from "motion/react";
import {
  AppWindow,
  Bot,
  Check,
  CircleHelp,
  Database,
  FolderOpen,
  Headset,
  Laptop,
  Landmark,
  ShieldCheck,
  Tablet,
  User,
  UserCheck,
  UserX,
  X,
  type LucideIcon,
} from "lucide-react";
import { SeverityBadge } from "@/components/ui";
import { Container, Pinned, Pill, ProductFrame, Reveal, useSeg, useStage } from "./kit";
import { C, EdgeLine, FindingCard, ScaledStage, StageCard, StagePill, edgeGeom, useViewportHeight, type Box } from "./DetectStage";

const W = 720;
const H = 400;
const BW = 186;
const BH = 58;
const box = (x: number, y: number, w = BW): Box => ({ x, y, w, h: BH });

interface VisualProps {
  progress: MotionValue<number>;
  slot: number;
  maxH: number;
}

/** Each detector owns a fifth of the pinned scroll; its local progress runs 0 -> 1 over 85% of that slot. */
function useSlot(progress: MotionValue<number>, slot: number) {
  return useSeg(progress, slot * 0.2, slot * 0.2 + 0.17);
}

function Stage({ maxH, children }: { maxH: number; children: React.ReactNode }) {
  return (
    <ScaledStage w={W} h={H} maxH={maxH}>
      {children}
    </ScaledStage>
  );
}

function Svg({ children }: { children: React.ReactNode }) {
  return (
    <svg aria-hidden="true" className="pointer-events-none absolute left-0 top-0" width={W} height={H} viewBox={`0 0 ${W} ${H}`}>
      {children}
    </svg>
  );
}

// ================================================================================ 1. afterlife
const MAYA = box(130, 96);
const DRIVE_A = box(590, 196);
const IPAD = box(130, 306);
const QN_A = box(360, 306);
const G_MAYA_DRIVE = edgeGeom(MAYA, DRIVE_A);
const G_IPAD_QN = edgeGeom(IPAD, QN_A);
const G_QN_DRIVE = edgeGeom(QN_A, DRIVE_A);

function AfterlifeVisual({ progress, slot, maxH }: VisualProps) {
  const p = useSlot(progress, slot);
  const mayaIn = useSeg(p, 0, 0.12);
  const driveIn = useSeg(p, 0.04, 0.16);
  const ipadIn = useSeg(p, 0.08, 0.2);
  const qnIn = useSeg(p, 0.12, 0.24);
  const e1 = useSeg(p, 0.22, 0.4);
  const e2 = useSeg(p, 0.3, 0.46);
  const e3 = useSeg(p, 0.4, 0.52);
  const inactive = useSeg(p, 0.5, 0.62);
  const flagIpad = useSeg(p, 0.55, 0.66);
  const r1 = useSeg(p, 0.62, 0.72);
  const r2 = useSeg(p, 0.66, 0.76);
  const pill1 = useSeg(p, 0.7, 0.8);
  const pill2 = useSeg(p, 0.74, 0.84);
  const finding = useSeg(p, 0.82, 0.95);

  const solid = useTransform([mayaIn, inactive], ([a, b]: number[]) => a * (1 - b));
  const dashed = useTransform([mayaIn, inactive], ([a, b]: number[]) => a * b);
  const ipadPlain = useTransform([ipadIn, flagIpad], ([a, b]: number[]) => a * (1 - b));
  const ipadFlag = useTransform([ipadIn, flagIpad], ([a, b]: number[]) => a * b);

  return (
    <div>
      <Stage maxH={maxH}>
        <Svg>
          <EdgeLine geom={G_MAYA_DRIVE} draw={e1} color={C.dim} flow={false} />
          <EdgeLine geom={G_IPAD_QN} draw={e2} color={C.dim} flow={false} />
          <EdgeLine geom={G_QN_DRIVE} draw={e3} color={C.dim} flow={false} />
          <EdgeLine geom={G_MAYA_DRIVE} draw={r1} color={C.risk} width={2.2} />
          <EdgeLine geom={G_IPAD_QN} draw={r2} color={C.risk} width={2.2} />
        </Svg>
        <StageCard box={MAYA} appear={solid} icon={User} label="Maya Lin" sub="contractor · active" />
        <StageCard box={MAYA} appear={dashed} icon={UserX} label="Maya Lin" sub="left 47 days ago" tone="risk" dashed tag="inactive" pulse />
        <StageCard box={DRIVE_A} appear={driveIn} icon={FolderOpen} label="Shared Drive" sub="data · high" tone="drift" />
        <StageCard box={IPAD} appear={ipadPlain} icon={Tablet} label="Maya's iPad" sub="device · unmanaged" />
        <StageCard box={IPAD} appear={ipadFlag} icon={Tablet} label="Maya's iPad" sub="token 47 days old" tone="risk" pulse />
        <StageCard box={QN_A} appear={qnIn} icon={AppWindow} label="QuickNotes Sync" sub="app · third party" tone="open" />
        <StagePill at={G_MAYA_DRIVE.mid} show={pill1} tone="risk">e_maya_shared · still live</StagePill>
        <StagePill at={{ x: G_IPAD_QN.mid.x, y: IPAD.y + 50 }} show={pill2} tone="risk">e_tablet_quicknotes · synced token</StagePill>
      </Stage>
      <div className="px-4 pb-4">
        <FindingCard
          severity="critical"
          category="permission_afterlife"
          title="Permission Afterlife: Maya Lin is inactive but still has access"
          evidence="e_maya_shared · e_tablet_quicknotes"
          show={finding}
        />
      </div>
    </div>
  );
}

// ================================================================================== 2. drift
const QN_B = box(130, 100);
const DRIVE_B = box(590, 100);
const G_QN_DRIVE_B = edgeGeom(QN_B, DRIVE_B);

function ScopeChip({ show, tone, children }: { show: MotionValue<number>; tone: "plain" | "drift"; children: React.ReactNode }) {
  const x = useTransform(show, [0, 1], [-14, 0]);
  const cls = tone === "drift" ? "border-drift/60 bg-drift/15 text-drift" : "border-line-strong bg-raised text-ink";
  return (
    <motion.span style={{ opacity: show, x }} className={`font-data inline-block rounded-md border px-2.5 py-1 text-[12px] ${cls}`}>
      {children}
    </motion.span>
  );
}

function DriftVisual({ progress, slot, maxH }: VisualProps) {
  const p = useSlot(progress, slot);
  const qnIn = useSeg(p, 0, 0.1);
  const driveIn = useSeg(p, 0.04, 0.14);
  const e1 = useSeg(p, 0.14, 0.28);
  const panel = useSeg(p, 0.26, 0.36);
  const approved = useSeg(p, 0.34, 0.44);
  const obs1 = useSeg(p, 0.44, 0.52);
  const obs2 = useSeg(p, 0.52, 0.6);
  const obs3 = useSeg(p, 0.6, 0.68);
  const extra = useSeg(p, 0.66, 0.76);
  const e2 = useSeg(p, 0.68, 0.78);
  const pill = useSeg(p, 0.72, 0.82);
  const finding = useSeg(p, 0.82, 0.95);
  const panelY = useTransform(panel, [0, 1], [14, 0]);
  const qnFlag = useSeg(p, 0.66, 0.76);
  const qnPlain = useTransform([qnIn, qnFlag], ([a, b]: number[]) => a * (1 - b));
  const qnDrift = useTransform([qnIn, qnFlag], ([a, b]: number[]) => a * b);

  return (
    <div>
      <Stage maxH={maxH}>
        <Svg>
          <EdgeLine geom={G_QN_DRIVE_B} draw={e1} color={C.dim} flow={false} />
          <EdgeLine geom={G_QN_DRIVE_B} draw={e2} color={C.drift} width={2.4} />
        </Svg>
        <StageCard box={QN_B} appear={qnPlain} icon={AppWindow} label="QuickNotes Sync" sub="app · third party" tone="open" />
        <StageCard box={QN_B} appear={qnDrift} icon={AppWindow} label="QuickNotes Sync" sub="scope exceeded" tone="drift" pulse />
        <StageCard box={DRIVE_B} appear={driveIn} icon={FolderOpen} label="Shared Drive" sub="data · high" tone="drift" />
        <StagePill at={{ x: G_QN_DRIVE_B.mid.x, y: G_QN_DRIVE_B.mid.y - 20 }} show={pill} tone="drift">purpose drift</StagePill>

        <motion.div
          style={{ opacity: panel, y: panelY, left: 36, top: 184, width: 648 }}
          className="absolute rounded-xl border border-line-strong bg-surface p-4"
        >
          <p className="font-data text-[10px] uppercase tracking-[0.08em] text-ink-dim">permission passport · e_quicknotes_shared · integrated_with</p>
          <div className="mt-3.5 grid grid-cols-[130px_1fr] items-center gap-x-3 gap-y-3.5">
            <p className="font-data text-[10px] uppercase tracking-wide text-ink-dim">approved for</p>
            <motion.div style={{ opacity: approved }} className="flex flex-wrap items-center gap-2">
              <span className="font-data inline-block rounded-md border border-safe/40 bg-safe/10 px-2.5 py-1 text-[12px] text-safe">read:calendar</span>
              <span className="text-[12px] text-ink-dim">&ldquo;sync meeting dates&rdquo;</span>
            </motion.div>
            <p className="font-data text-[10px] uppercase tracking-wide text-ink-dim">observed now</p>
            <div className="flex flex-wrap items-center gap-2">
              <ScopeChip show={obs1} tone="plain">read:calendar</ScopeChip>
              <ScopeChip show={obs2} tone="drift">read:drive_all</ScopeChip>
              <ScopeChip show={obs3} tone="drift">export:files</ScopeChip>
              <motion.span style={{ opacity: extra }} className="font-data ml-1 rounded border border-drift/50 px-2 py-0.5 text-[11px] text-drift">
                +2 extra permissions
              </motion.span>
            </div>
          </div>
        </motion.div>
      </Stage>
      <div className="px-4 pb-4">
        <FindingCard
          severity="high"
          category="purpose_drift"
          title="Purpose Drift: QuickNotes Sync exceeds its approved scope on Shared Operations Drive"
          evidence="e_quicknotes_shared · excess: read:drive_all, export:files"
          show={finding}
        />
      </div>
    </div>
  );
}

// ================================================================================== 3. agent
const AGENT = box(110, 100);
const DRIVE_C = box(380, 100);
const HELP = box(380, 300);
const PII = box(620, 300);
const G_A_D = edgeGeom(AGENT, DRIVE_C);
const G_D_H = edgeGeom(DRIVE_C, HELP);
const G_H_P = edgeGeom(HELP, PII);

function AgentVisual({ progress, slot, maxH }: VisualProps) {
  const p = useSlot(progress, slot);
  const agentIn = useSeg(p, 0, 0.1);
  const ring = useSeg(p, 0.1, 0.26);
  const ringLabel = useSeg(p, 0.2, 0.3);
  const driveIn = useSeg(p, 0.28, 0.38);
  const e1 = useSeg(p, 0.32, 0.42);
  const e2 = useSeg(p, 0.44, 0.54);
  const helpIn = useSeg(p, 0.42, 0.52);
  const e3 = useSeg(p, 0.56, 0.66);
  const piiIn = useSeg(p, 0.54, 0.64);
  const reach = useSeg(p, 0.7, 0.8);
  const finding = useSeg(p, 0.82, 0.95);
  const ringOpacity = useTransform(ring, [0, 0.2], [0, 1]);
  const beyond = useTransform(p, [0.64, 0.74], [0, 1], { clamp: true });
  const piiRisk = useTransform([piiIn, beyond], ([a, b]: number[]) => a * b);
  const piiPlain = useTransform([piiIn, beyond], ([a, b]: number[]) => a * (1 - b));

  return (
    <div>
      <Stage maxH={maxH}>
        <Svg>
          <motion.rect
            x={6}
            y={38}
            width={208}
            height={132}
            rx={16}
            fill="none"
            stroke={C.agent}
            strokeWidth={1.6}
            strokeDasharray="6 6"
            style={{ pathLength: ring, opacity: ringOpacity }}
          />
          <EdgeLine geom={G_A_D} draw={e1} color={C.agent} />
          <EdgeLine geom={G_D_H} draw={e2} color={C.agent} />
          <EdgeLine geom={G_H_P} draw={e3} color={C.risk} width={2.2} />
        </Svg>
        <motion.p style={{ opacity: ringLabel, left: 6, top: 176, width: 208 }} className="font-data absolute text-center text-[10px] uppercase leading-snug tracking-wide text-agent">
          stated boundary: read public help docs only
        </motion.p>
        <StageCard box={AGENT} appear={agentIn} icon={Bot} label="SupportCopilot AI" sub="ai agent" tone="agent" />
        <StageCard box={DRIVE_C} appear={driveIn} icon={FolderOpen} label="Shared Drive" sub="data · high" tone="drift" />
        <StageCard box={HELP} appear={helpIn} icon={Headset} label="Helpdesk Sync" sub="service integration" />
        <StageCard box={PII} appear={piiPlain} icon={Database} label="PII Database" sub="data · critical" />
        <StageCard box={PII} appear={piiRisk} icon={Database} label="PII Database" sub="data · critical" tone="risk" pulse />
        <StagePill at={{ x: 300, y: G_D_H.mid.y + 34 }} show={e2} tone="agent">sync:ticket_attachments</StagePill>
        <StagePill at={{ x: G_H_P.mid.x, y: HELP.y - 52 }} show={e3} tone="risk">read:ticket_customer_ids</StagePill>
        <StagePill at={{ x: 556, y: 200 }} show={reach} tone="risk">theoretical reachability · 3 hops</StagePill>
      </Stage>
      <div className="px-4 pb-4">
        <FindingCard
          severity="high"
          category="ai_agent_exposure"
          title="AI Agent Exposure: SupportCopilot AI can reach sensitive resources"
          evidence="SupportCopilot → Shared Drive → Helpdesk Sync → Customer PII Database"
          show={finding}
        />
      </div>
    </div>
  );
}

// ================================================================================== 4. device
const LAPTOP = box(550, 64);
const OWNER = box(550, 192);
const VAULT = box(550, 320);
const G_L_O = edgeGeom(LAPTOP, OWNER);
const G_O_V = edgeGeom(OWNER, VAULT);

function CheckRow({
  show,
  label,
  value,
  state,
  note,
}: {
  show: MotionValue<number>;
  label: string;
  value: string;
  state: "bad" | "ok" | "warn" | "unknown";
  note?: string;
}) {
  const x = useTransform(show, [0, 1], [-12, 0]);
  const color = { bad: "text-risk", ok: "text-safe", warn: "text-drift", unknown: "text-ink-dim" }[state];
  const Icon: LucideIcon = state === "bad" ? X : state === "ok" ? Check : state === "warn" ? Laptop : CircleHelp;
  return (
    <motion.li style={{ opacity: show, x }} className="flex items-center gap-3 border-t border-line py-2.5 first:border-t-0">
      <span className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-full border ${state === "bad" ? "border-risk/50" : state === "ok" ? "border-safe/50" : state === "warn" ? "border-drift/50" : "border-line-strong"}`}>
        <Icon aria-hidden="true" className={`h-3.5 w-3.5 ${color}`} />
      </span>
      <span className="min-w-0 flex-1">
        <span className="block text-[13px] text-ink">{label}</span>
        {note && <span className="font-data block text-[10px] uppercase tracking-wide text-ink-dim">{note}</span>}
      </span>
      <span className={`font-data text-[12px] ${color}`}>{value}</span>
    </motion.li>
  );
}

function DeviceVisual({ progress, slot, maxH }: VisualProps) {
  const p = useSlot(progress, slot);
  const panel = useSeg(p, 0, 0.1);
  const r1 = useSeg(p, 0.1, 0.2);
  const r2 = useSeg(p, 0.22, 0.32);
  const r3 = useSeg(p, 0.34, 0.44);
  const r4 = useSeg(p, 0.46, 0.56);
  const r5 = useSeg(p, 0.58, 0.66);
  const lapIn = useSeg(p, 0.62, 0.7);
  const ownIn = useSeg(p, 0.66, 0.74);
  const vaultIn = useSeg(p, 0.7, 0.78);
  const e1 = useSeg(p, 0.68, 0.76);
  const e2 = useSeg(p, 0.74, 0.82);
  const reach = useSeg(p, 0.78, 0.86);
  const raise = useSeg(p, 0.8, 0.88);
  const finding = useSeg(p, 0.86, 0.96);
  const medium = useTransform(raise, (v) => 1 - v);

  return (
    <div>
      <Stage maxH={maxH}>
        <Svg>
          <EdgeLine geom={G_L_O} draw={e1} color={C.open} />
          <EdgeLine geom={G_O_V} draw={e2} color={C.risk} width={2.2} />
        </Svg>
        <motion.div style={{ opacity: panel, left: 16, top: 14, width: 352, height: 372 }} className="absolute rounded-xl border border-line-strong bg-surface p-4">
          <div className="flex items-center gap-3">
            <span className="flex h-9 w-9 items-center justify-center rounded-lg border border-line bg-raised">
              <Laptop aria-hidden="true" className="h-[18px] w-[18px] text-ink-2" />
            </span>
            <span>
              <span className="block text-[13px] font-medium text-ink">ELENA-LAPTOP</span>
              <span className="font-data block text-[10px] uppercase tracking-wide text-ink-dim">windows · reports via the agent</span>
            </span>
          </div>
          <ul className="mt-3">
            <CheckRow show={r1} label="disk encryption" value="off" state="bad" />
            <CheckRow show={r2} label="host firewall" value="on" state="ok" />
            <CheckRow show={r3} label="last os update" value="44 days ago" state="warn" />
            <CheckRow show={r4} label="remote access" value="SMB 445 open" state="bad" />
            <CheckRow show={r5} label="antivirus" value="unknown" state="unknown" note="unknown is never counted as bad" />
          </ul>
          <div className="relative mt-3 h-7">
            <motion.span style={{ opacity: medium }} className="absolute left-0 top-0">
              <SeverityBadge severity="medium" />
            </motion.span>
            <motion.span style={{ opacity: raise }} className="absolute left-0 top-0">
              <SeverityBadge severity="high" />
            </motion.span>
          </div>
        </motion.div>
        <StageCard box={LAPTOP} appear={lapIn} icon={Laptop} label="ELENA-LAPTOP" sub="device · weak posture" tone="open" />
        <StageCard box={OWNER} appear={ownIn} icon={User} label="Elena Rostova" sub="head of finance" />
        <StageCard box={VAULT} appear={vaultIn} icon={Landmark} label="Finance Vault" sub="data · critical" tone="risk" />
        <StagePill at={{ x: 550, y: 128 }} show={reach} tone="open">holds her session</StagePill>
        <StagePill at={{ x: 550, y: 256 }} show={reach} tone="risk">reaches 1 critical asset</StagePill>
      </Stage>
      <div className="px-4 pb-4">
        <FindingCard
          severity="high"
          category="device_posture"
          title="Device posture: ELENA-LAPTOP has 3 issues"
          evidence="severity raised because the owner's session reaches the Payroll & Finance Vault"
          show={finding}
        />
      </div>
    </div>
  );
}

// ================================================================================ 5. identity
function IdRow({
  show,
  y,
  icon: Icon,
  who,
  issue,
  severity,
  reach,
}: {
  show: MotionValue<number>;
  y: number;
  icon: LucideIcon;
  who: string;
  issue: string;
  severity: "critical" | "high";
  reach?: string;
}) {
  const dy = useTransform(show, [0, 1], [16, 0]);
  return (
    <motion.div
      style={{ opacity: show, y: dy, top: y, left: 24, width: 672 }}
      className={`absolute flex items-center gap-4 rounded-xl border border-l-4 border-line bg-surface px-4 py-3.5 ${severity === "critical" ? "border-l-risk" : "border-l-drift"}`}
    >
      <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg border border-line bg-raised">
        <Icon aria-hidden="true" className="h-5 w-5 text-ink-2" />
      </span>
      <span className="min-w-0 flex-1">
        <span className="block text-[14px] font-medium text-ink">{who}</span>
        <span className="mt-0.5 block text-[12.5px] leading-snug text-ink-dim">{issue}</span>
        {reach && <span className="font-data mt-1.5 block text-[10.5px] uppercase tracking-wide text-ink-dim">reaches · {reach}</span>}
      </span>
      <SeverityBadge severity={severity} />
    </motion.div>
  );
}

function IdentityVisual({ progress, slot, maxH }: VisualProps) {
  const p = useSlot(progress, slot);
  const a = useSeg(p, 0.05, 0.25);
  const b = useSeg(p, 0.3, 0.5);
  const c = useSeg(p, 0.55, 0.75);
  const sum = useSeg(p, 0.8, 0.95);
  const sumY = useTransform(sum, [0, 1], [10, 0]);
  return (
    <div>
      <Stage maxH={maxH}>
        <IdRow show={a} y={22} icon={UserCheck} who="Rita Moss · IT administrator" issue="Multi-factor authentication is off on an administrator account." severity="critical" />
        <IdRow show={b} y={148} icon={User} who="Contractor · last sign-in 130 days ago" issue="The account is still active and can reach sensitive data." severity="high" reach="Payroll & Finance Vault" />
        <IdRow show={c} y={274} icon={UserX} who="External guest" issue="An outside identity can reach sensitive data it was never reviewed for." severity="high" reach="Payroll & Finance Vault" />
      </Stage>
      <motion.div style={{ opacity: sum, y: sumY }} className="px-4 pb-4">
        <div className="flex flex-wrap items-center gap-2 rounded-xl border border-line bg-surface px-4 py-3">
          <Pill tone="risk">1 critical</Pill>
          <Pill tone="drift">2 high</Pill>
          <span className="text-[12.5px] text-ink-dim">no mfa, dormant accounts, external guests and ownerless apps: found from your directory data.</span>
        </div>
      </motion.div>
    </div>
  );
}

// ============================================================================================ story
const DETECTORS: {
  key: string;
  name: string;
  blurb: string;
  Visual: (p: VisualProps) => React.ReactNode;
  frame: string;
}[] = [
  { key: "afterlife", name: "permission afterlife", blurb: "people and devices that left, whose access is still live.", Visual: AfterlifeVisual, frame: "permission afterlife · meridian labs" },
  { key: "drift", name: "purpose drift", blurb: "grants that quietly grew past what was approved.", Visual: DriftVisual, frame: "purpose drift · permission passport" },
  { key: "agent", name: "ai agent guardian", blurb: "autonomous agents whose multi-hop reach passes their stated boundary.", Visual: AgentVisual, frame: "ai agent guardian · multi-hop reach" },
  { key: "device", name: "device posture", blurb: "weak endpoints, weighed by what their owner can reach.", Visual: DeviceVisual, frame: "device posture · example endpoint" },
  { key: "identity", name: "identity hygiene", blurb: "missing mfa, dormant accounts and external identities.", Visual: IdentityVisual, frame: "identity hygiene · example directory" },
];

const STOPS = [0, 0.2, 0.4, 0.6, 0.8];

function Head({ compact }: { compact?: boolean }) {
  return (
    <header>
      <p className="label-mono">
        <span className="text-ink-2">03</span> detect
      </p>
      <h2 className={`title mt-3 text-ink-2 ${compact ? "text-[clamp(1.8rem,1.1rem+1.9vw,2.8rem)]" : "text-[clamp(2rem,1.3rem+2.6vw,3.6rem)]"}`}>
        find what is hiding between the permissions.
      </h2>
    </header>
  );
}

function Principle() {
  return (
    <p className="font-data flex items-start gap-2.5 text-[11.5px] leading-relaxed text-ink-dim">
      <ShieldCheck aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0 text-signal" />
      <span>
        deterministic, not guessed: every finding cites node ids, edge ids and paths. the ai never invents findings.
      </span>
    </p>
  );
}

function DetectBody({ progress, pinned }: { progress: MotionValue<number>; pinned: boolean }) {
  const stage = useStage(progress, STOPS);
  const vh = useViewportHeight();
  const maxH = Math.max(210, vh - 300);

  if (!pinned) {
    return (
      <Container>
        <Head />
        <p className="mt-5 max-w-[56ch] text-[15px] leading-relaxed text-ink-dim">
          five deterministic detectors read the permission graph. each one produces findings with the evidence attached.
        </p>
        <div className="mt-12 space-y-14">
          {DETECTORS.map((d, i) => (
            <Reveal key={d.key}>
              <p className="label-mono">
                <span className="text-ink-2">{String(i + 1).padStart(2, "0")}</span> {d.name}
              </p>
              <p className="mt-2 max-w-[48ch] text-[15px] leading-relaxed text-ink-dim">{d.blurb}</p>
              <ProductFrame label={d.frame} className="mt-4">
                <d.Visual progress={progress} slot={i} maxH={9999} />
              </ProductFrame>
            </Reveal>
          ))}
        </div>
        <div className="mt-10">
          <Principle />
        </div>
      </Container>
    );
  }

  const active = DETECTORS[stage];
  return (
    <Container className="h-full">
      <div className="grid h-full items-center gap-8 lg:grid-cols-[minmax(0,5fr)_minmax(0,7fr)] lg:gap-12">
        <div>
          <Head compact />
          <ol className="mt-7 space-y-0.5" aria-label="Detectors">
            {DETECTORS.map((d, i) => {
              const on = i === stage;
              return (
                <li key={d.key} aria-current={on ? "step" : undefined} className={`border-l-2 pl-4 transition-colors duration-300 ${on ? "border-signal" : "border-line"}`}>
                  <p className={`flex items-baseline gap-3 py-1.5 transition-colors duration-300 ${on ? "text-ink" : "text-ink-dim"}`}>
                    <span className={`font-data text-[11px] ${on ? "text-signal" : ""}`}>{String(i + 1).padStart(2, "0")}</span>
                    <span className="title text-[clamp(1.05rem,0.95rem+0.4vw,1.3rem)]">{d.name}</span>
                  </p>
                  <div className={`grid transition-all duration-500 ${on ? "grid-rows-[1fr] opacity-100" : "grid-rows-[0fr] opacity-0"}`}>
                    <div className="overflow-hidden">
                      <p className="min-h-[2.9em] max-w-[44ch] pb-2 text-[14px] leading-relaxed text-ink-dim">{d.blurb}</p>
                    </div>
                  </div>
                </li>
              );
            })}
          </ol>
          <div className="mt-6 max-w-[46ch]">
            <Principle />
          </div>
        </div>

        <ProductFrame label={active.frame} right={`${stage + 1} / ${DETECTORS.length}`}>
          <AnimatePresence mode="wait" initial={false}>
            <motion.div key={active.key} initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={{ duration: 0.22 }}>
              <active.Visual progress={progress} slot={stage} maxH={maxH} />
            </motion.div>
          </AnimatePresence>
        </ProductFrame>
      </div>
    </Container>
  );
}

/** Chapter 03: the five detectors, one per scroll step. */
export default function DetectStory() {
  return (
    <Pinned id="detect" length={500}>
      {(progress, { pinned }) => <DetectBody progress={progress} pinned={pinned} />}
    </Pinned>
  );
}

// signed: Adhyayan Kiran Kumar
