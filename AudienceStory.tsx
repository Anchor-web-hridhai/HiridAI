"use client";

import { useState } from "react";
import { AnimatePresence, motion, useTransform, type MotionValue } from "motion/react";
import { Briefcase, Check, Cloud, Database, FileUp, Laptop, ScanLine, Sparkles, User } from "lucide-react";
import { Segmented, ScoreRing } from "@/components/ui";
import { ChapterHead, Container, EASE, Pill, ProductFrame, Reveal, Pinned, useStage, type Tone } from "./kit";

type Audience = "company" | "personal";

const STOPS = [0, 0.16, 0.34, 0.52, 0.7, 0.86];

interface StepCopy {
  id: string;
  label: string;
  company: string;
  personal: string;
}

const STEPS: StepCopy[] = [
  {
    id: "kind",
    label: "who is this for",
    company: "Pick a company: employees, company devices, cloud apps and AI agents.",
    personal: "Or just you: your own accounts, devices and connected apps.",
  },
  {
    id: "name",
    label: "name it",
    company: "Your workspace is saved in a local database on your machine.",
    personal: "Private to your machine. The map is built around you.",
  },
  {
    id: "data",
    label: "bring your data in",
    company: "Connect Microsoft 365, Google Workspace or GitHub, import a CSV, enrol laptops with the agent, or scan this computer.",
    personal: "Scan this computer, tell ANCHOR which accounts matter, and add your other devices.",
  },
  {
    id: "matters",
    label: "what matters most",
    company: "Tag the crown jewels. Risk only means something relative to what is at stake.",
    personal: "Your email and bank outrank your streaming account, and the map treats them that way.",
  },
  {
    id: "ai",
    label: "ai analysis",
    company: "Optional: paste a Gemini, Anthropic or OpenAI key. It is verified, then stored encrypted and never shown again.",
    personal: "Optional: add a key for live explanations, or skip and the local engine answers offline.",
  },
  {
    id: "analysis",
    label: "first analysis",
    company: "A security brief and your score appear, then the map opens.",
    personal: "A plain-English brief about your own setup, then the map.",
  },
];

export default function AudienceStory() {
  const [aud, setAud] = useState<Audience>("company");

  return (
    <Pinned id="onboarding" length={430}>
      {(progress, { pinned }) => <Stage progress={progress} pinned={pinned} aud={aud} setAud={setAud} />}
    </Pinned>
  );
}

function Stage({
  progress,
  pinned,
  aud,
  setAud,
}: {
  progress: MotionValue<number>;
  pinned: boolean;
  aud: Audience;
  setAud: (a: Audience) => void;
}) {
  const stage = useStage(progress, STOPS);
  const active = pinned ? stage : STEPS.length - 1;

  return (
    <Container className="grid h-full items-center gap-10 lg:grid-cols-[0.92fr_1.08fr] lg:gap-14">
      <div>
        <ChapterHead
          n="09"
          label="for everyone"
          title="one tool for a company or just you."
          lede="The same engine maps a 500-person company and one person's digital life. A guided setup gets you from nothing to a first analysis in minutes."
          hideLedeOnShort
        />
        <Reveal delay={0.16} className="mt-7 [@media(max-height:780px)_and_(min-width:1024px)]:mt-4">
          <Segmented
            ariaLabel="Walkthrough audience"
            value={aud}
            onChange={setAud}
            options={[
              { id: "company", label: "my company" },
              { id: "personal", label: "just me" },
            ]}
          />
        </Reveal>

        <ol className="mt-8 space-y-1.5 [@media(max-height:780px)_and_(min-width:1024px)]:mt-4 [@media(max-height:780px)_and_(min-width:1024px)]:space-y-0.5" aria-label="Setup steps">
          {STEPS.map((s, i) => {
            const on = i === active;
            const show = on || !pinned;
            return (
              <li key={s.id} className={`rounded-lg border px-4 py-3 [@media(max-height:780px)_and_(min-width:1024px)]:py-1.5 transition-colors duration-300 ${on ? "border-line-strong bg-raised" : "border-transparent"}`}>
                <p className={`label-mono flex items-center gap-3 ${on ? "!text-ink" : i < active ? "!text-ink-2" : ""}`}>
                  <span
                    className={`flex h-4 w-4 items-center justify-center rounded-full border text-[9px] ${
                      i < active ? "border-signal bg-signal text-midnight" : on ? "border-signal text-signal" : "border-line-strong"
                    }`}
                  >
                    {i < active ? <Check aria-hidden="true" className="h-2.5 w-2.5" /> : i + 1}
                  </span>
                  {s.label}
                </p>
                <AnimatePresence initial={false}>
                  {show && (
                    <motion.p
                      initial={{ height: 0, opacity: 0 }}
                      animate={{ height: "auto", opacity: 1 }}
                      exit={{ height: 0, opacity: 0 }}
                      transition={{ duration: 0.35, ease: EASE }}
                      className="overflow-hidden pl-7 pt-2 text-[13.5px] leading-relaxed text-ink-dim"
                    >
                      {aud === "company" ? s.company : s.personal}
                    </motion.p>
                  )}
                </AnimatePresence>
              </li>
            );
          })}
        </ol>
      </div>

      <ProductFrame label={`setup · example ${aud === "company" ? "company" : "personal"} workspace`} right={`step ${active + 1} of ${STEPS.length}`} bodyClassName="p-5 sm:p-6">
        <div className="mb-5 flex items-center gap-1.5" aria-hidden="true">
          {STEPS.map((s, i) => (
            <span key={s.id} className={`h-1 flex-1 rounded-full transition-colors duration-500 ${i <= active ? "bg-signal" : "bg-line-strong"}`} />
          ))}
        </div>
        <div className="relative min-h-[340px]">
          <AnimatePresence mode="wait" initial={false}>
            <motion.div
              key={`${STEPS[active].id}-${aud}`}
              initial={{ opacity: 0, y: 14 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -10 }}
              transition={{ duration: 0.32, ease: EASE }}
            >
              <StepBody step={STEPS[active].id} aud={aud} progress={progress} />
            </motion.div>
          </AnimatePresence>
        </div>
      </ProductFrame>
    </Container>
  );
}

// -------------------------------------------------------------------------------- step bodies
function StepBody({ step, aud, progress }: { step: string; aud: Audience; progress: MotionValue<number> }) {
  switch (step) {
    case "kind":
      return <KindStep aud={aud} />;
    case "name":
      return <NameStep aud={aud} progress={progress} />;
    case "data":
      return aud === "company" ? <CompanyData /> : <PersonalData />;
    case "matters":
      return <MattersStep aud={aud} />;
    case "ai":
      return <AiStep />;
    default:
      return <AnalysisStep aud={aud} />;
  }
}

function Heading({ children, sub }: { children: React.ReactNode; sub?: string }) {
  return (
    <div className="mb-5">
      <h3 className="title text-2xl text-ink">{children}</h3>
      {sub && <p className="mt-1.5 text-[13px] text-ink-dim">{sub}</p>}
    </div>
  );
}

function KindStep({ aud }: { aud: Audience }) {
  const opts = [
    { id: "company" as const, title: "my company", Icon: Briefcase, line: "people, devices, cloud apps" },
    { id: "personal" as const, title: "just me", Icon: User, line: "accounts, devices, connected apps" },
  ];
  return (
    <div>
      <Heading sub="You can add the other later.">what are we protecting?</Heading>
      <div className="grid gap-3 sm:grid-cols-2">
        {opts.map(({ id, title, Icon, line }) => (
          <div key={id} className={`rounded-xl border p-4 transition ${aud === id ? "border-signal bg-signal/[0.07]" : "border-line"}`}>
            <Icon aria-hidden="true" className={`h-5 w-5 ${aud === id ? "text-signal" : "text-ink-dim"}`} />
            <p className="title mt-3 text-lg text-ink">{title}</p>
            <p className="mt-1 text-xs text-ink-dim">{line}</p>
          </div>
        ))}
      </div>
    </div>
  );
}

function NameStep({ aud, progress }: { aud: Audience; progress: MotionValue<number> }) {
  const text = aud === "company" ? "Acme Ltd" : "Priya";
  // typed by a MotionValue<string>: no React re-render per keystroke
  const typed = useTransform(progress, (v) => {
    const seg = Math.min(1, Math.max(0, (v - STOPS[1]) / (STOPS[2] - STOPS[1] - 0.04)));
    return text.slice(0, Math.round(seg * text.length));
  });
  return (
    <div>
      <Heading sub={aud === "company" ? "This names your workspace." : "Your workspace is private to this machine."}>
        {aud === "company" ? "what is the company called?" : "what should we call you?"}
      </Heading>
      <p className="label-mono mb-1.5 !text-[10px]">{aud === "company" ? "company name" : "your first name"}</p>
      <div className="font-data flex h-11 items-center rounded-md border border-signal/60 bg-midnight/70 px-3 text-sm text-ink">
        <motion.span>{typed}</motion.span>
        <span aria-hidden="true" className="ml-px inline-block h-4 w-px animate-pulse bg-signal" />
      </div>
      <div className="mt-5">
        <span className="inline-flex h-9 items-center rounded-md border border-ink bg-ink px-4 text-sm font-medium lowercase text-midnight">create workspace</span>
      </div>
    </div>
  );
}

function SourceTile({ Icon, title, state, tone = "safe" }: { Icon: typeof Cloud; title: string; state: string; tone?: Tone }) {
  return (
    <div className="flex items-center gap-3 rounded-xl border border-line px-3.5 py-3">
      <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-line bg-surface">
        <Icon aria-hidden="true" className="h-[18px] w-[18px] text-signal" />
      </span>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[13px] font-medium text-ink">{title}</span>
      </span>
      <Pill tone={tone}>{state}</Pill>
    </div>
  );
}

function Counts({ items }: { items: [string, number][] }) {
  return (
    <div className="mt-5 flex flex-wrap gap-x-6 gap-y-2 rounded-xl border border-line px-4 py-3">
      {items.map(([k, v]) => (
        <span key={k} className="font-data text-xs text-ink-dim">
          <span className="text-ink">{v}</span> {k}
        </span>
      ))}
    </div>
  );
}

function CompanyData() {
  return (
    <div>
      <Heading sub="Read-only, and everything is previewed before it changes.">connect what you already have.</Heading>
      <div className="grid gap-2.5">
        <SourceTile Icon={Cloud} title="Microsoft 365 (Entra ID + Intune)" state="connected" />
        <SourceTile Icon={FileUp} title="people from a CSV roster" state="validated" tone="open" />
        <SourceTile Icon={Laptop} title="device agent on laptops" state="reporting" />
        <SourceTile Icon={ScanLine} title="scan this computer" state="done" />
      </div>
      <Counts items={[["people", 126], ["devices", 84], ["apps", 31], ["data assets", 12]]} />
    </div>
  );
}

function PersonalData() {
  return (
    <div>
      <Heading sub="Pick what you use; each becomes a data asset.">add your accounts and devices.</Heading>
      <div className="grid gap-2.5">
        <SourceTile Icon={ScanLine} title="scan this computer" state="done" />
      </div>
      <div className="mt-4 flex flex-wrap gap-2">
        {["Primary email", "Online banking", "Password manager", "Cloud storage"].map((a) => (
          <span key={a} className="rounded-full border border-signal bg-signal/10 px-3 py-1.5 text-xs text-ink">
            {a}
          </span>
        ))}
        {["Social media", "Streaming & games"].map((a) => (
          <span key={a} className="rounded-full border border-line-strong px-3 py-1.5 text-xs text-ink-dim">
            {a}
          </span>
        ))}
      </div>
      <Counts items={[["person", 1], ["device", 1], ["accounts", 4]]} />
    </div>
  );
}

function MattersStep({ aud }: { aud: Audience }) {
  const rows: [string, "critical" | "high" | "medium" | "low"][] =
    aud === "company"
      ? [["Q4 Payroll & Finance Vault", "critical"], ["Customer PII database", "critical"], ["Core production repo", "high"], ["Team wiki", "low"]]
      : [["Primary email", "critical"], ["Online banking", "critical"], ["Cloud storage (photos, documents)", "high"], ["Streaming & games", "low"]];
  const tone: Record<string, Tone> = { critical: "risk", high: "drift", medium: "open", low: "safe" };
  return (
    <div>
      <Heading sub="Mark what would hurt to lose.">which data matters most?</Heading>
      <ul className="divide-y divide-line rounded-xl border border-line">
        {rows.map(([name, s], i) => (
          <motion.li
            key={name}
            initial={{ opacity: 0, x: -10 }}
            animate={{ opacity: 1, x: 0 }}
            transition={{ delay: 0.06 * i, duration: 0.35, ease: EASE }}
            className="flex items-center gap-3 px-4 py-3"
          >
            <Database aria-hidden="true" className="h-4 w-4 text-ink-dim" />
            <span className="min-w-0 flex-1 truncate text-sm text-ink">{name}</span>
            <Pill tone={tone[s]}>{s}</Pill>
          </motion.li>
        ))}
      </ul>
    </div>
  );
}

function AiStep() {
  return (
    <div>
      <Heading sub="Optional. Skip it and the local evidence engine answers offline.">want an ai to explain it?</Heading>
      <div className="grid gap-2 sm:grid-cols-3">
        {[
          ["Google Gemini", true],
          ["Anthropic Claude", false],
          ["OpenAI", false],
        ].map(([name, on]) => (
          <div key={String(name)} className={`rounded-xl border px-3.5 py-3 ${on ? "border-signal bg-signal/[0.07]" : "border-line"}`}>
            <span className="flex items-center gap-2 text-[13px] font-medium text-ink">
              <Sparkles aria-hidden="true" className={`h-3.5 w-3.5 ${on ? "text-signal" : "text-ink-dim"}`} />
              {name}
            </span>
          </div>
        ))}
      </div>
      <p className="label-mono mb-1.5 mt-5 !text-[10px]">gemini api key</p>
      <div className="font-data flex h-11 items-center rounded-md border border-line-strong bg-midnight/70 px-3 text-sm tracking-[0.2em] text-ink-2">••••••••••••••••••••</div>
      <div className="mt-4 flex flex-wrap items-center gap-3">
        <span className="inline-flex h-9 items-center gap-2 rounded-md border border-ink bg-ink px-4 text-sm font-medium lowercase text-midnight">
          <Check aria-hidden="true" className="h-3.5 w-3.5" /> verify &amp; save
        </span>
        <span className="font-data text-[11px] text-safe">ai analysis is on · key saved ••••k7Qa</span>
      </div>
    </div>
  );
}

function AnalysisStep({ aud }: { aud: Audience }) {
  const lines =
    aud === "company"
      ? [
          ["critical", "identity hygiene: Rita Moss is an administrator with MFA off"],
          ["high", "device posture: SAM-LAPTOP is unencrypted and reaches the Finance Vault"],
          ["high", "purpose drift: an app now holds read:drive_all it was never approved for"],
        ]
      : [
          ["high", "device posture: this computer's disk is not encrypted"],
          ["medium", "remote-access service (SMB) is listening on the network"],
        ];
  const tone: Record<string, Tone> = { critical: "risk", high: "drift", medium: "open" };
  return (
    <div>
      <Heading sub="Nothing is changed: this is read-only analysis.">here is what we found.</Heading>
      <div className="flex items-center gap-5 rounded-xl border border-line px-4 py-3.5">
        <ScoreRing score={aud === "company" ? 58 : 8} level={aud === "company" ? "high" : "low"} size={56} stroke={4} />
        <div>
          <p className="label-mono !text-[10px]">risk score</p>
          <p className="mt-1 text-sm text-ink">{aud === "company" ? "3 open findings across 253 entities" : "1 open finding across 5 entities"}</p>
        </div>
      </div>
      <ul className="mt-4 space-y-2">
        {lines.map(([sev, text], i) => (
          <motion.li
            key={text}
            initial={{ opacity: 0, y: 8 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ delay: 0.1 * i, duration: 0.35, ease: EASE }}
            className="flex items-start gap-3 text-[13px] leading-snug text-ink-2"
          >
            <Pill tone={tone[sev]} className="mt-0.5 uppercase">
              {sev}
            </Pill>
            {text}
          </motion.li>
        ))}
      </ul>
    </div>
  );
}
