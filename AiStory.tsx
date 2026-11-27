"use client";

import { motion, useTransform, type MotionValue } from "motion/react";
import { Bot, KeyRound, ShieldCheck, Tags, UserCheck } from "lucide-react";
import { ChapterHead, Container, EASE, Pill, Pinned, ProductFrame, Reveal, useStage, type Tone } from "./kit";

interface Line {
  label?: { text: string; tone: Tone };
  text: string;
}

const QUESTION = "Why is this simulation risky?";

const ANSWER: Line[] = [
  {
    label: { text: "simulated outcome", tone: "agent" },
    text: "Granting MeetingBot AI read:shared_drive on the Shared Operations Drive is a proposal, not a live change. Live permissions are unchanged.",
  },
  {
    label: { text: "theoretical reachability", tone: "drift" },
    text: "Path: MeetingBot AI → Shared Operations Drive → Q4 Payroll & Finance Vault (2 hops). It would also reach the Customer PII Database. Risk score 70 → 82.",
  },
  {
    label: { text: "confirmed observation", tone: "safe" },
    text: "The Shared Drive already bridges to the Finance Vault through a shared accounting integration today.",
  },
];

const SAFEGUARDS = [
  "Do not approve: keep MeetingBot AI at read:calendar.",
  "If it is needed, grant one scoped folder instead of the whole drive.",
];

const CITES = ["app_meetingbot", "res_shared_drive", "res_finance_vault", "res_pii_db"];

const TOTAL = ANSWER.reduce((n, l) => n + l.text.length, 0);
/** character offset at which each answer line starts, so a partial reveal needs no mutation while rendering */
const STARTS = ANSWER.map((_, i) => ANSWER.slice(0, i).reduce((n, l) => n + l.text.length, 0));

const POINTS = [
  { Icon: ShieldCheck, title: "answers only from evidence", text: "The model receives a strict bundle of the engine's findings, passports, paths and simulations. Nothing else." },
  { Icon: Tags, title: "every claim is labelled", text: "Confirmed observation, theoretical reachability or simulated outcome: you always know how solid a statement is." },
  { Icon: UserCheck, title: "suggestions, never actions", text: "Safeguards need a human to approve them. The assistant cannot change anything." },
  { Icon: KeyRound, title: "bring your own key, or none", text: "Gemini, Claude or OpenAI, stored encrypted. No key? The local evidence engine answers offline." },
];

export default function AiStory() {
  return (
    <Pinned id="ai" length={340}>
      {(progress, { pinned }) => <Stage progress={progress} pinned={pinned} />}
    </Pinned>
  );
}

const clampInt = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, Math.round(v)));

/** One streamed answer line. The text is a MotionValue<string>, so streaming never re-renders React. */
function StreamLine({ progress, line, start }: { progress: MotionValue<number>; line: Line; start: number }) {
  const count = useTransform(progress, (v) => clampInt(((v - 0.22) / 0.46) * TOTAL - start, 0, line.text.length));
  const text = useTransform(count, (n) => line.text.slice(0, n));
  const opacity = useTransform(count, (n) => (n > 0 ? 1 : 0));
  return (
    <motion.p style={{ opacity }}>
      {line.label && (
        <Pill tone={line.label.tone} className="mr-2 align-middle">
          {line.label.text}
        </Pill>
      )}
      <motion.span>{text}</motion.span>
    </motion.p>
  );
}

function Stage({ progress, pinned }: { progress: MotionValue<number>; pinned: boolean }) {
  const stage = useStage(progress, [0, 0.22, 0.72]);
  const live = !pinned || stage >= 2;
  const asked = !pinned || stage >= 0;
  const done = !pinned || stage >= 2;
  const thinking = useTransform(progress, (v) => (v < 0.235 ? 1 : 0));

  return (
    <Container className="grid h-full items-center gap-10 lg:grid-cols-[0.9fr_1.1fr] lg:gap-14">
      <div>
        <ChapterHead
          n="10"
          label="ai analysis"
          title="an ai that cites its evidence."
          lede="Ask in plain English. The answer is built from what the engine actually found, with the exact entities, scopes and paths named so you can check every claim."
          hideLedeOnShort
        />
        <ul className="mt-8 space-y-5 [@media(max-height:780px)_and_(min-width:1024px)]:mt-5 [@media(max-height:780px)_and_(min-width:1024px)]:space-y-3">
          {POINTS.map(({ Icon, title, text }, i) => (
            <Reveal as="li" key={title} delay={0.08 * i} className="flex gap-4">
              <span className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-line-strong">
                <Icon aria-hidden="true" className="h-4 w-4 text-signal" />
              </span>
              <span>
                <span className="block text-[14.5px] font-medium text-ink">{title}</span>
                <span className="mt-0.5 block max-w-[46ch] text-[13.5px] leading-relaxed text-ink-dim [@media(max-height:780px)_and_(min-width:1024px)]:text-[12.5px] [@media(max-height:780px)_and_(min-width:1024px)]:leading-snug">{text}</span>
              </span>
            </Reveal>
          ))}
        </ul>
      </div>

      <ProductFrame
        label="ai assistant"
        right={
          <span className="inline-flex items-center gap-2">
            <span aria-hidden="true" className={`h-1.5 w-1.5 rounded-full ${live ? "bg-agent" : "bg-signal"}`} />
            {live ? "live llm" : "local evidence engine"}
          </span>
        }
        bodyClassName="p-5 sm:p-6"
      >
        <div className="flex min-h-[420px] flex-col gap-4">
          {asked && (
            <motion.div
              initial={{ opacity: 0, y: 10 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.4, ease: EASE }}
              className="ml-auto max-w-[80%] rounded-2xl rounded-br-md border border-line-strong bg-surface px-4 py-2.5 text-[13.5px] text-ink"
            >
              {QUESTION}
            </motion.div>
          )}

          <div className="flex gap-3">
            <span className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-full border border-line-strong bg-surface">
              <Bot aria-hidden="true" className="h-3.5 w-3.5 text-agent" />
            </span>
            <div className="min-w-0 flex-1 space-y-3 text-[13.5px] leading-relaxed text-ink-2">
              <motion.span style={{ opacity: thinking }} className="inline-flex gap-1 pt-1.5" aria-label="thinking">
                {[0, 1, 2].map((i) => (
                  <span key={i} className="h-1.5 w-1.5 animate-pulse rounded-full bg-ink-dim" style={{ animationDelay: `${i * 160}ms` }} />
                ))}
              </motion.span>
              {ANSWER.map((line, i) => (
                <StreamLine key={i} progress={progress} line={line} start={STARTS[i]} />
              ))}

              {done && (
                <motion.div initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.45, ease: EASE }} className="space-y-3 pt-1">
                  <div>
                    <p className="label-mono !text-[10px]">recommended safeguards · human-approved</p>
                    <ol className="mt-1.5 list-decimal space-y-1 pl-5 text-[13px] text-ink-2">
                      {SAFEGUARDS.map((s) => (
                        <li key={s}>{s}</li>
                      ))}
                    </ol>
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {CITES.map((c) => (
                      <span key={c} className="font-data rounded border border-signal/40 bg-signal/10 px-1.5 py-0.5 text-[11px] text-ink">
                        {c}
                      </span>
                    ))}
                  </div>
                </motion.div>
              )}
            </div>
          </div>
        </div>
      </ProductFrame>
    </Container>
  );
}
