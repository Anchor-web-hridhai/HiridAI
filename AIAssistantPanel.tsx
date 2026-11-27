"use client";

import { useEffect, useRef, useState } from "react";
import { Bot, Check, Copy, FlaskConical, ListChecks, Send, ShieldQuestion, Trash2, User, Workflow } from "lucide-react";
import { useReveal } from "@/lib/useReveal";
import type { AssistantResponse, AttackSimulation, GraphPayload, Selection, SimulationResult } from "@/lib/types";
import { Badge, IconButton, Kbd, PanelHeader, Spinner } from "./ui";

export interface ChatMessage {
  id: number;
  role: "user" | "assistant";
  text: string;
  at: string;
  response?: AssistantResponse;
  error?: boolean;
}

const QUICK_PROMPTS: { text: string; Icon: typeof Bot; hint: string }[] = [
  { text: "Why is this simulation risky?", Icon: FlaskConical, hint: "Explains the active what-if with exact paths" },
  { text: "What should we fix first?", Icon: ListChecks, hint: "Ranks open findings by severity" },
  { text: "Audit our AI agents", Icon: Workflow, hint: "Checks each agent against its stated boundary" },
  { text: "Explain Maya Lin's lingering access", Icon: ShieldQuestion, hint: "Permission Afterlife evidence" },
];

interface Props {
  graph: GraphPayload;
  messages: ChatMessage[];
  asking: boolean;
  selection: Selection;
  simulation: SimulationResult | null;
  attack: AttackSimulation | null;
  onAsk: (question: string) => void;
  onCite: (nodeIds: string[], edgeIds: string[]) => void;
  onClear: () => void;
}

export default function AIAssistantPanel({ graph, messages, asking, selection, simulation, attack, onAsk, onCite, onClear }: Props) {
  const [draft, setDraft] = useState("");
  const endRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const labels = Object.fromEntries(graph.nodes.map((n) => [n.id, n.label]));
  const nodeIds = new Set(graph.nodes.map((n) => n.id));
  const edgeIds = new Set(graph.edges.map((e) => e.id));

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: "smooth", block: "end" });
  }, [messages.length, asking]);

  const ctxChips: string[] = [];
  if (selection?.kind === "node") ctxChips.push(`Node: ${labels[selection.id] ?? selection.id}`);
  if (selection?.kind === "edge") ctxChips.push(`Edge: ${selection.id}`);
  if (simulation) ctxChips.push(`Simulation: ${labels[simulation.proposal.source] ?? simulation.proposal.source}`);
  if (attack) ctxChips.push(`Breach: ${attack.entry.label}`);

  // suggestions that match what is currently selected
  const contextual: string[] = [];
  if (attack) contextual.push("How could an attacker get in, and what should we fix first?");
  if (selection?.kind === "node") contextual.push(`Explain the access and risk of ${labels[selection.id] ?? selection.id}.`);
  if (selection?.kind === "edge") contextual.push(`Explain the Permission Passport ${selection.id}.`);

  const submit = (q: string) => {
    const text = q.trim();
    if (!text || asking) return;
    setDraft("");
    if (inputRef.current) inputRef.current.style.height = "auto";
    onAsk(text);
  };

  const grow = (el: HTMLTextAreaElement) => {
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 112)}px`;
  };

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="border-b border-line px-6 py-6">
        <PanelHeader
          n="04"
          label="ai assistant"
          title="ai security assistant."
          right={
            messages.length > 0 ? (
              <IconButton label="Clear conversation" onClick={onClear}>
                <Trash2 aria-hidden="true" className="h-3.5 w-3.5" />
              </IconButton>
            ) : undefined
          }
        >
          Answers come only from the engine&apos;s evidence. Nothing is invented.
        </PanelHeader>
        <div className="mt-5 flex flex-wrap items-center gap-2">
          <span className="label-mono">context</span>
          {ctxChips.length === 0 ? (
            <Badge className="border-line bg-raised text-ink-dim">Whole organisation</Badge>
          ) : (
            ctxChips.map((c) => (
              <Badge key={c} className="border-agent/40 bg-agent/10 text-agent">
                {c}
              </Badge>
            ))
          )}
        </div>
      </div>

      <div className="scroll-thin min-h-0 flex-1 space-y-6 overflow-y-auto px-6 py-6" aria-live="polite">
        {messages.length === 0 && (
          <div className="space-y-4">
            <p className="text-[13px] text-ink-dim">Start with one of these, or ask your own question:</p>
            {QUICK_PROMPTS.map(({ text, Icon, hint }) => (
              <button
                key={text}
                type="button"
                disabled={asking}
                onClick={() => submit(text)}
                className="group flex w-full items-center gap-4 rounded-2xl border border-line bg-raised p-4 text-left transition hover:border-agent/50 hover:bg-agent/[0.07] disabled:opacity-60"
              >
                <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-agent/15 ring-1 ring-agent/30">
                  <Icon aria-hidden="true" className="h-5 w-5 text-agent" />
                </span>
                <span className="min-w-0">
                  <span className="block text-sm font-medium">{text}</span>
                  <span className="mt-0.5 block text-xs text-ink-dim">{hint}</span>
                </span>
              </button>
            ))}
          </div>
        )}
        {messages.map((m) => (
          <Message key={m.id} m={m} labels={labels} nodeIds={nodeIds} edgeIds={edgeIds} onCite={onCite} />
        ))}
        {asking && (
          <div className="flex items-center gap-2.5 text-xs text-ink-dim">
            <span className="flex h-6 w-6 items-center justify-center rounded-md bg-agent/15">
              <Bot aria-hidden="true" className="h-3.5 w-3.5 text-agent" />
            </span>
            <Spinner /> Reading the evidence…
          </div>
        )}
        <div ref={endRef} />
      </div>

      <div className="border-t border-line px-6 py-4">
        {messages.length > 0 && (
          <div className="scroll-thin mb-2.5 flex gap-1.5 overflow-x-auto pb-1">
            {[...contextual, ...QUICK_PROMPTS.map((p) => p.text)].map((p) => (
              <button
                key={p}
                type="button"
                disabled={asking}
                onClick={() => submit(p)}
                className="shrink-0 rounded-full border border-agent/40 bg-agent/10 px-2.5 py-1 text-[11px] text-agent transition hover:bg-agent/20 disabled:opacity-50"
              >
                {p.length > 44 ? `${p.slice(0, 42)}…` : p}
              </button>
            ))}
          </div>
        )}
        <form
          onSubmit={(e) => {
            e.preventDefault();
            submit(draft);
          }}
          className="flex items-end gap-2 rounded-xl border border-line-strong bg-midnight/70 p-1.5 transition focus-within:border-agent"
        >
          <textarea
            ref={inputRef}
            value={draft}
            rows={1}
            onChange={(e) => {
              setDraft(e.target.value);
              grow(e.target);
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                submit(draft);
              }
            }}
            aria-label="Ask the security assistant"
            placeholder="Ask about the selected entity or the whole org…"
            className="max-h-28 min-h-[34px] flex-1 resize-none bg-transparent px-2 py-1.5 text-sm text-ink outline-none placeholder:text-ink-dim/60"
          />
          <button
            type="submit"
            disabled={asking || !draft.trim()}
            aria-label="Send question"
            className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-agent text-midnight transition hover:bg-ink active:translate-y-px disabled:opacity-40"
          >
            <Send aria-hidden="true" className="h-4 w-4" />
          </button>
        </form>
        <p className="mt-1.5 flex items-center gap-1.5 text-[10px] text-ink-dim">
          <Kbd>Enter</Kbd> send <Kbd>Shift</Kbd>+<Kbd>Enter</Kbd> new line
        </p>
      </div>
    </div>
  );
}

// -------------------------------------------------------------------------- messages
function Message({
  m,
  labels,
  nodeIds,
  edgeIds,
  onCite,
}: {
  m: ChatMessage;
  labels: Record<string, string>;
  nodeIds: Set<string>;
  edgeIds: Set<string>;
  onCite: (nodeIds: string[], edgeIds: string[]) => void;
}) {
  const wrapRef = useRef<HTMLDivElement>(null);
  useReveal(wrapRef, m.id, { distance: 8 });
  const [copied, setCopied] = useState(false);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(m.text);
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    } catch {
      /* clipboard unavailable */
    }
  };

  if (m.role === "user") {
    return (
      <div ref={wrapRef}>
        <div className="flex items-start justify-end gap-2">
          <div className="max-w-[86%]">
            <p className="rounded-2xl rounded-tr-sm bg-signal/15 px-3 py-2 text-sm text-ink">{m.text}</p>
            <p className="font-data mt-1 text-right text-[10px] text-ink-dim">{m.at}</p>
          </div>
          <span className="mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-md bg-signal/15">
            <User aria-hidden="true" className="h-3.5 w-3.5 text-signal" />
          </span>
        </div>
      </div>
    );
  }
  const r = m.response;
  return (
    <div ref={wrapRef}>
      <div className="flex items-start gap-2">
        <span className="mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-md bg-agent/15">
          <Bot aria-hidden="true" className="h-3.5 w-3.5 text-agent" />
        </span>
        <div
          className={`min-w-0 flex-1 rounded-2xl rounded-tl-sm border p-3 ${
            m.error ? "border-risk/40 bg-risk/10" : "border-line bg-raised"
          }`}
        >
          <div className="mb-2 flex items-center gap-2">
            {r && (
              <Badge
                className={
                  r.mode === "live_llm" ? "border-safe/40 bg-safe/10 text-safe" : "border-signal/40 bg-signal/10 text-signal"
                }
              >
                <span aria-hidden="true" className={`h-1.5 w-1.5 rounded-full ${r.mode === "live_llm" ? "bg-safe" : "bg-signal"}`} />
                {r.mode_label}
                {r.provider ? ` · ${r.provider}` : ""}
              </Badge>
            )}
            <span className="font-data text-[10px] text-ink-dim">{m.at}</span>
            {!m.error && (
              <button
                type="button"
                onClick={copy}
                aria-label="Copy answer"
                className="ml-auto flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] text-ink-dim transition hover:bg-surface hover:text-ink"
              >
                {copied ? <Check aria-hidden="true" className="h-3 w-3 text-safe" /> : <Copy aria-hidden="true" className="h-3 w-3" />}
                {copied ? "Copied" : "Copy"}
              </button>
            )}
          </div>
          <RichText
            text={m.text}
            nodeIds={nodeIds}
            edgeIds={edgeIds}
            onNode={(id) => onCite([id], [])}
            onEdge={(id) => onCite([], [id])}
          />
          {r && (r.cited_nodes.length > 0 || r.cited_edges.length > 0) && (
            <div className="mt-3 border-t border-line pt-2.5">
              <div className="mb-1.5 text-[10px] uppercase tracking-wider text-ink-dim">Cited evidence · click to highlight on the map</div>
              <div className="flex flex-wrap gap-1.5">
                <button
                  type="button"
                  onClick={() => onCite(r.cited_nodes, r.cited_edges.filter((e) => edgeIds.has(e)))}
                  className="rounded-md border border-signal/50 bg-signal/10 px-1.5 py-0.5 text-[11px] text-ink transition hover:bg-signal/20"
                >
                  Highlight all
                </button>
                {r.cited_nodes.map((id) => (
                  <button
                    key={id}
                    type="button"
                    onClick={() => onCite([id], [])}
                    title={id}
                    className="rounded-md border border-line-strong bg-raised px-1.5 py-0.5 text-[11px] transition hover:border-signal/60"
                  >
                    {labels[id] ?? id}
                  </button>
                ))}
                {r.cited_edges
                  .filter((e) => edgeIds.has(e))
                  .map((id) => (
                    <button
                      key={id}
                      type="button"
                      onClick={() => onCite([], [id])}
                      className="font-data rounded-md border border-drift/30 bg-drift/10 px-1.5 py-0.5 text-[10px] text-drift transition hover:border-drift/70"
                    >
                      {id}
                    </button>
                  ))}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

/** Minimal renderer: **bold**, "- " bullets, "1." lists, and clickable [node_id] / edge-id tokens. */
export function RichText({
  text,
  nodeIds,
  edgeIds,
  onNode,
  onEdge,
}: {
  text: string;
  nodeIds: Set<string>;
  edgeIds: Set<string>;
  onNode: (id: string) => void;
  onEdge: (id: string) => void;
}) {
  const inline = (line: string, keyPrefix: string) =>
    line.split(/(\*\*[^*]+\*\*|\[[A-Za-z0-9_]+\]|\be_[a-z0-9_]+\b)/g).map((part, i) => {
      const key = `${keyPrefix}-${i}`;
      if (part.startsWith("**") && part.endsWith("**") && part.length > 4) {
        return (
          <strong key={key} className="font-semibold text-ink">
            {part.slice(2, -2)}
          </strong>
        );
      }
      const bracket = /^\[([A-Za-z0-9_]+)\]$/.exec(part);
      const id = bracket ? bracket[1] : part;
      if (bracket && nodeIds.has(id)) {
        return (
          <button
            key={key}
            type="button"
            onClick={() => onNode(id)}
            className="font-data mx-0.5 rounded border border-signal/40 bg-signal/10 px-1 text-[11px] text-ink transition hover:bg-signal/25"
          >
            {id}
          </button>
        );
      }
      if (edgeIds.has(id)) {
        return (
          <button
            key={key}
            type="button"
            onClick={() => onEdge(id)}
            className="font-data mx-0.5 rounded border border-drift/40 bg-drift/10 px-1 text-[11px] text-drift transition hover:bg-drift/25"
          >
            {id}
          </button>
        );
      }
      return <span key={key}>{part}</span>;
    });

  return (
    <div className="space-y-1.5 text-[13px] leading-relaxed text-ink">
      {text.split("\n").map((raw, i) => {
        const line = raw.trimEnd();
        if (!line.trim()) return <div key={i} className="h-1" />;
        const bullet = /^\s*[-*]\s+(.*)$/.exec(line);
        const numbered = /^\s*(\d+)\.\s+(.*)$/.exec(line);
        if (bullet)
          return (
            <div key={i} className="flex gap-2 pl-1">
              <span aria-hidden="true" className="text-signal">
                •
              </span>
              <span className="min-w-0">{inline(bullet[1], `b${i}`)}</span>
            </div>
          );
        if (numbered)
          return (
            <div key={i} className="flex gap-2 pl-1">
              <span className="font-data text-signal">{numbered[1]}.</span>
              <span className="min-w-0">{inline(numbered[2], `n${i}`)}</span>
            </div>
          );
        return <p key={i}>{inline(line, `p${i}`)}</p>;
      })}
    </div>
  );
}

// authored by Adhyayan Kiran Kumar. keep this line.
