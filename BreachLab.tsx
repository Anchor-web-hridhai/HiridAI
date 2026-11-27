"use client";

import { useRef, useState } from "react";
import { ArrowLeft, ArrowRight, ChevronDown, Crosshair, Play, ShieldCheck, Skull, Sparkles, Wrench } from "lucide-react";
import { SEVERITY_META } from "@/lib/theme";
import { useReveal } from "@/lib/useReveal";
import type { AttackRequest, AttackScenario, AttackSimulation, AttackStep, FixRequest, GraphPayload, NodeType } from "@/lib/types";
import { Badge, Banner, Button, PathChainView, ScopeChip, SectionTitle, SensitivityBadge, TypeIcon } from "./ui";

interface Props {
  graph: GraphPayload;
  scenarios: AttackScenario[];
  attack: AttackSimulation | null;
  attackStep: number | null;
  runningKey: string | null;
  error: string | null;
  onRun: (req: AttackRequest, key: string, title: string) => void;
  onExit: () => void;
  onStep: (step: number | null) => void;
  onPlay: () => void;
  onFix: (req: FixRequest) => void;
  onSelectNode: (id: string) => void;
  onAsk: (question: string) => void;
}

const GROUPS: { type: NodeType; label: string }[] = [
  { type: "user", label: "Users" },
  { type: "app", label: "Third-party apps" },
  { type: "ai_agent", label: "AI agents" },
  { type: "device", label: "Devices" },
];

const STATUS_STYLE = {
  entry: { label: "entry point", chip: "border-line-strong text-ink-2", rail: "bg-ink-dim" },
  abuse: { label: "abused permission", chip: "border-risk/50 text-risk", rail: "bg-risk" },
  inherited: { label: "inherited access", chip: "border-drift/50 text-drift", rail: "bg-drift" },
} as const;

export default function BreachLab(props: Props) {
  const { graph, scenarios, attack, runningKey, error, onRun } = props;
  const [entry, setEntry] = useState("");
  const labels = Object.fromEntries(graph.nodes.map((n) => [n.id, n.label]));
  const busy = runningKey !== null;

  if (attack) return <Result {...props} attack={attack} />;

  return (
    <div className="space-y-6">
      <p className="text-[13px] leading-relaxed text-ink-dim">
        See how a malicious or unauthorized party could actually get in. Pick who the attacker controls and ANCHOR traces everything they can reach,
        hop by hop, from the real permissions in the graph.
      </p>
      {error && <Banner tone="error">{error}</Banner>}

      <ul className="space-y-4">
        {scenarios.map((s) => (
          <li key={s.id} className="rounded-2xl border border-line-strong bg-raised p-5">
            <div className="flex items-start gap-3.5">
              <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-risk/40 bg-risk/10">
                <Skull aria-hidden="true" className="h-5 w-5 text-risk" />
              </span>
              <div className="min-w-0">
                <h3 className="text-[15px] font-semibold leading-snug">{s.title}</h3>
                <p className="label-mono mt-1.5 !text-[11px]">{s.actor}</p>
              </div>
            </div>
            <p className="mt-3.5 text-[13px] leading-relaxed text-ink-dim">{s.vector}</p>
            <p className="mt-4 flex items-center gap-2 text-xs text-ink-dim">
              <span className="label-mono !text-[11px]">entry point</span>
              <span className="inline-flex items-center gap-1.5 rounded-md border border-line-strong px-2 py-1 text-ink">
                <TypeIcon type={s.entry_type} className="h-3.5 w-3.5" />
                {s.entry_label}
              </span>
            </p>
            <Button
              className="mt-5 w-full py-2.5"
              variant="primary"
              loading={runningKey === s.id}
              disabled={busy && runningKey !== s.id}
              onClick={() => onRun({ scenario_id: s.id }, s.id, s.title)}
              icon={<Skull className="h-4 w-4" />}
            >
              run breach simulation
            </Button>
          </li>
        ))}
      </ul>

      <form
        className="rounded-2xl border border-line-strong bg-raised p-5"
        onSubmit={(e) => {
          e.preventDefault();
          if (entry) onRun({ entry_node_id: entry }, "custom", `Compromise of ${labels[entry]}`);
        }}
      >
        <h3 className="text-[15px] font-semibold">Choose any entry point</h3>
        <p className="mt-1.5 text-[13px] leading-relaxed text-ink-dim">Assume an attacker controls one entity and see what that gives them.</p>
        <label className="mt-4 block">
          <span className="label-mono mb-1.5 block !text-[11px]">attacker controls</span>
          <select
            value={entry}
            onChange={(e) => setEntry(e.target.value)}
            className="w-full rounded-md border border-line-strong bg-midnight px-3 py-2.5 text-sm text-ink focus:border-signal focus:outline-none"
          >
            <option value="">Select an entity…</option>
            {GROUPS.map((g) => {
              const items = graph.nodes.filter((n) => n.type === g.type);
              return items.length ? (
                <optgroup key={g.type} label={g.label}>
                  {items.map((n) => (
                    <option key={n.id} value={n.id}>
                      {n.label}
                    </option>
                  ))}
                </optgroup>
              ) : null;
            })}
          </select>
        </label>
        <Button type="submit" className="mt-4 w-full py-2.5" disabled={!entry || (busy && runningKey !== "custom")} loading={runningKey === "custom"} icon={<Skull className="h-4 w-4" />}>
          simulate this breach
        </Button>
      </form>
    </div>
  );
}

// -------------------------------------------------------------------------------- result
function Result({
  graph,
  attack,
  attackStep,
  onExit,
  onStep,
  onPlay,
  onFix,
  onSelectNode,
  onAsk,
}: Props & { attack: AttackSimulation }) {
  const ref = useRef<HTMLDivElement>(null);
  useReveal(ref, `${attack.entry.id}:${attack.stats.sensitive_count}:${attack.stats.compromised_count}`, { step: 70 });
  const [evidenceOpen, setEvidenceOpen] = useState(false);
  const labels = Object.fromEntries(graph.nodes.map((n) => [n.id, n.label]));
  const types = Object.fromEntries(graph.nodes.map((n) => [n.id, n.type])) as Record<string, NodeType>;
  const sev = SEVERITY_META[attack.severity];
  const contained = attack.stats.sensitive_count === 0;
  const s = attack.stats;

  return (
    <div ref={ref} className="space-y-7">
      <button type="button" onClick={onExit} className="flex items-center gap-1.5 rounded-md py-1 text-xs text-ink-dim transition hover:text-ink">
        <ArrowLeft aria-hidden="true" className="h-3.5 w-3.5" /> all scenarios
      </button>

      {/* verdict */}
      <div className={`rounded-2xl border p-5 ${contained ? "border-safe/40 bg-safe/[0.06]" : "border-risk/40 bg-risk/[0.06]"}`}>
        <div className="flex items-center gap-4">
          <span className={`flex h-12 w-12 shrink-0 items-center justify-center rounded-xl bg-black/25 ${contained ? "text-safe" : "text-risk"}`}>
            {contained ? <ShieldCheck aria-hidden="true" className="h-6 w-6" /> : <Skull aria-hidden="true" className="h-6 w-6" />}
          </span>
          <div className="min-w-0">
            <div className={`font-data text-sm font-bold uppercase tracking-wider ${contained ? "text-safe" : sev.text}`}>
              {contained ? "contained" : `${attack.severity} breach`}
            </div>
            <p className="mt-1 text-[13px] leading-relaxed text-ink">{attack.headline}</p>
          </div>
        </div>
        <p className="mt-4 text-xs leading-relaxed text-ink-dim">
          <Badge className="mr-2 border-line-strong text-ink-dim">Simulated Outcome</Badge>
          {attack.title} · {attack.actor}
        </p>
      </div>

      {/* numbers */}
      <dl className="grid grid-cols-2 gap-3">
        <Stat label="entities compromised" value={`${s.compromised_count}/${s.total_entities}`} tone={s.compromised_count > 1 ? "risk" : "ink"} />
        <Stat label="sensitive assets in reach" value={String(s.sensitive_count)} tone={s.sensitive_count ? "risk" : "safe"} />
        <Stat label="hops to first sensitive" value={s.hops_to_first_sensitive === null ? "—" : String(s.hops_to_first_sensitive)} tone="ink" />
        <Stat label="abused permissions" value={String(s.abuse_hops)} tone={s.abuse_hops ? "drift" : "ink"} />
      </dl>

      {/* how they get in */}
      <section>
        <SectionTitle>How they get in</SectionTitle>
        <div className="rounded-xl border border-line bg-raised p-4 text-[13px] leading-relaxed text-ink">{attack.vector}</div>
      </section>

      {/* kill chain */}
      <section>
        <SectionTitle
          right={
            attack.steps.length > 1 ? (
              <span className="flex gap-2">
                <button type="button" onClick={onPlay} className="flex items-center gap-1 text-xs text-risk hover:underline">
                  <Play aria-hidden="true" className="h-3 w-3" /> play on map
                </button>
                {attackStep !== null && (
                  <button type="button" onClick={() => onStep(null)} className="text-xs text-ink-dim hover:text-ink">
                    show all
                  </button>
                )}
              </span>
            ) : undefined
          }
        >
          The attack chain
        </SectionTitle>
        {attack.steps.length <= 1 ? (
          <Banner tone="ok">The attacker cannot move beyond the entry point: it holds no onward permissions.</Banner>
        ) : (
          <ol className="relative space-y-4">
            {attack.steps.map((st, i) => (
              <StepCard key={st.n} step={st} last={i === attack.steps.length - 1} current={attackStep === st.n} onClick={() => onStep(st.n)} />
            ))}
          </ol>
        )}
      </section>

      {/* sensitive reach */}
      {attack.paths.length > 0 && (
        <section>
          <SectionTitle>Sensitive assets in reach</SectionTitle>
          <ul className="space-y-3">
            {attack.paths.map((p) => (
              <li key={p.target_id} className="rounded-xl border border-risk/30 bg-risk/[0.05] p-4">
                <div className="flex items-center gap-2.5">
                  <button type="button" onClick={() => onSelectNode(p.target_id)} className="flex min-w-0 items-center gap-2 text-left text-[13px] font-medium hover:text-signal">
                    <TypeIcon type={types[p.target_id] ?? "resource"} className="h-4 w-4" />
                    <span className="truncate">{p.target_label}</span>
                  </button>
                  <SensitivityBadge sensitivity={p.sensitivity} />
                  <span className="font-data ml-auto shrink-0 text-[11px] text-ink-dim">
                    {p.hops} hop{p.hops === 1 ? "" : "s"}
                    {p.abuse_hops ? ` · ${p.abuse_hops} abused` : ""}
                  </span>
                </div>
                <div className="mt-3">
                  <PathChainView nodes={p.nodes} labels={labels} types={types} tone="risk" />
                </div>
              </li>
            ))}
          </ul>
        </section>
      )}

      {/* break the chain */}
      <section>
        <SectionTitle>Break the chain</SectionTitle>
        {attack.choke_points.length === 0 ? (
          <Banner tone="ok">
            {contained ? "Nothing to fix for this scenario: no sensitive asset is reachable." : "No single permission change breaks every route; review the abused permissions above."}
          </Banner>
        ) : (
          <ul className="space-y-3">
            {attack.choke_points.map((c, i) => (
              <li key={c.edge_id} className="rounded-xl border border-line-strong bg-raised p-4">
                <div className="flex items-start gap-3">
                  <span className="font-data mt-0.5 text-[11px] text-ink-dim">{i === 0 ? "best fix" : `option ${i + 1}`}</span>
                  <p className="min-w-0 flex-1 text-[13px] font-medium leading-snug">{c.label}</p>
                </div>
                <p className="mt-2.5 text-xs leading-relaxed text-ink-dim">
                  Cuts the attacker&apos;s route to <span className="text-ink">{c.cuts_labels.join(", ")}</span>.{" "}
                  {c.remaining_sensitive === 0 ? (
                    <span className="text-safe">Nothing sensitive stays reachable.</span>
                  ) : (
                    <span>{c.remaining_sensitive} sensitive asset(s) would stay reachable.</span>
                  )}
                </p>
                <Button
                  className="mt-3.5 w-full"
                  variant={c.action === "revoke_edge" ? "danger" : "warn"}
                  icon={<Wrench className="h-4 w-4" />}
                  onClick={() => onFix({ title: c.label, action: c.action, edgeIds: [c.edge_id] })}
                >
                  {c.action === "revoke_edge" ? "revoke access" : "tighten to intended scope"}
                </Button>
              </li>
            ))}
          </ul>
        )}
      </section>

      <div>
        <button
          type="button"
          aria-expanded={evidenceOpen}
          onClick={() => setEvidenceOpen((o) => !o)}
          className="flex items-center gap-1.5 rounded-md py-1 text-xs text-signal hover:underline"
        >
          <ChevronDown aria-hidden="true" className={`h-3.5 w-3.5 transition ${evidenceOpen ? "rotate-180" : "-rotate-90"}`} />
          {evidenceOpen ? "Hide evidence" : "Evidence"}
        </button>
        {evidenceOpen && (
          <ul className="mt-3 space-y-2.5 border-l border-line-strong pl-3.5">
            {attack.evidence_summary.map((e, i) => (
              <li key={i} className="text-xs leading-relaxed text-ink">
                <span className="font-data mr-1.5 text-[11px] uppercase text-drift">{e.label.split(" (")[0]}</span>
                {e.text}
              </li>
            ))}
          </ul>
        )}
      </div>

      <div className="flex gap-3">
        <Button variant="violet" className="flex-1 py-2.5" icon={<Sparkles className="h-4 w-4" />} onClick={() => onAsk("How could an attacker get in, and what should we fix first?")}>
          explain this breach
        </Button>
        <Button icon={<Crosshair className="h-4 w-4" />} onClick={() => onSelectNode(attack.entry.id)}>
          entry point
        </Button>
      </div>
    </div>
  );
}

function Stat({ label, value, tone }: { label: string; value: string; tone: "risk" | "drift" | "safe" | "ink" }) {
  const color = { risk: "text-risk", drift: "text-drift", safe: "text-safe", ink: "text-ink" }[tone];
  return (
    <div className="rounded-xl border border-line bg-raised px-4 py-3">
      <dt className="label-mono !text-[11px]">{label}</dt>
      <dd className={`font-data mt-1.5 text-2xl font-semibold ${color}`}>{value}</dd>
    </div>
  );
}

function StepCard({ step, last, current, onClick }: { step: AttackStep; last: boolean; current: boolean; onClick: () => void }) {
  const st = STATUS_STYLE[step.status];
  return (
    <li className="relative flex gap-4">
      {/* rail */}
      <div className="flex w-7 shrink-0 flex-col items-center">
        <span className={`font-data flex h-7 w-7 items-center justify-center rounded-full text-[12px] font-bold text-midnight ${st.rail}`}>{step.n}</span>
        {!last && <span aria-hidden="true" className="mt-1 w-px flex-1 bg-line-strong" />}
      </div>
      <button
        type="button"
        onClick={onClick}
        aria-current={current ? "step" : undefined}
        className={`mb-1 min-w-0 flex-1 rounded-xl border p-4 text-left transition ${
          current ? "border-risk bg-risk/[0.07]" : "border-line bg-raised hover:border-line-strong hover:bg-surface"
        }`}
      >
        <div className="flex flex-wrap items-center gap-2">
          <span className="label-mono !text-[11px] !text-risk">{step.tactic_label}</span>
          <Badge className={st.chip}>{st.label}</Badge>
        </div>
        <p className="mt-2.5 text-[13.5px] font-medium leading-snug">{step.headline}</p>

        {step.scopes.length > 0 && (
          <div className="mt-3 flex flex-wrap gap-1.5">
            {step.scopes.map((sc) => (
              <ScopeChip key={sc} scope={sc} tone={step.drifted_scopes.includes(sc) ? "drift" : "default"} />
            ))}
          </div>
        )}

        {step.capabilities.length > 0 && (
          <p className="mt-3 text-xs leading-relaxed text-ink-dim">
            <span className="text-ink-2">Lets the attacker:</span> {step.capabilities.join(" · ")}
          </p>
        )}

        {step.status === "abuse" && step.reasons.length > 0 ? (
          <ul className="mt-3 space-y-1.5 rounded-lg border border-risk/30 bg-risk/[0.06] p-3">
            {step.reasons.map((r) => (
              <li key={r} className="flex gap-2 text-xs leading-relaxed text-ink">
                <ArrowRight aria-hidden="true" className="mt-0.5 h-3 w-3 shrink-0 text-risk" />
                <span>
                  <span className="text-risk">Why this works:</span> {r}
                </span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="mt-3 text-xs leading-relaxed text-ink-dim">{step.why}</p>
        )}
      </button>
    </li>
  );
}

/* coded by adhyayan kiran kumar */
