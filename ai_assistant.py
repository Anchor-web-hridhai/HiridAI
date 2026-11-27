"""Layer 2: evidence-grounded AI security assistant.

The assistant only ever sees a strict context bundle built from Layer 1 facts.
If no API key is set, or the network call fails, a deterministic Python evidence
synthesizer answers from the same bundle, so the demo can never crash offline.
"""
from __future__ import annotations

import json
import os
import re
import urllib.error
import urllib.request
from pathlib import Path
from typing import Any, Optional

import networkx as nx

from . import rules
from .graph_engine import (
    GraphStore,
    blast_radius,
    find_edge,
    label_of,
    passport,
)
from .models import (
    AssistantQuery,
    AssistantResponse,
    ProposedEdge,
    SimulationResult,
)
from .attack import simulate_attack
from .models import AttackSimulation
from .simulator import simulate

SYSTEM_PROMPT = """You are ANCHOR's security assistant for a SIMULATED organisation (Meridian Labs).
You are given a JSON evidence bundle produced by a deterministic graph engine. Rules:
1. Answer strictly using the provided JSON evidence. Never invent vulnerabilities, nodes, scopes or paths that are not in the JSON.
2. Cite node names with their ids in brackets, e.g. "Maya Lin [u_maya]", cite Permission Passport scopes exactly, and cite multi-hop paths as "A -> B -> C".
3. Label each claim as one of: Confirmed Observation (present in current permissions), Theoretical Reachability (a path exists if the entity were compromised), or Simulated Outcome (result of a what-if simulation, not live).
4. Give a short plain-English explanation, then 2-3 prioritised safeguards. All safeguards require human approval; you never act on your own.
5. If the evidence does not answer the question, say so plainly."""

LLM_TIMEOUT_SECONDS = 15


def system_prompt_for(store: "GraphStore") -> str:
    """The demo prompt says 'simulated'; a real workspace must not, because its data is the user's own."""
    if store.kind == "demo":
        return SYSTEM_PROMPT
    return SYSTEM_PROMPT.replace(
        "for a SIMULATED organisation (Meridian Labs)",
        f"for the user's own organisation workspace '{store.name}' ({store.kind}); the data comes from the user's real sources",
    )


# ------------------------------------------------------------------ environment
def load_env_file(path: Path | str) -> None:
    """Tiny .env loader (no extra dependency). Existing environment variables win."""
    p = Path(path)
    if not p.is_file():
        return
    for line in p.read_text(encoding="utf-8").splitlines():
        line = line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        k, _, v = line.partition("=")
        k, v = k.strip(), v.strip().strip('"').strip("'")
        if k and k not in os.environ:
            os.environ[k] = v


def _key(name: str) -> Optional[str]:
    v = (os.environ.get(name) or "").strip()
    if not v or v.lower().startswith(("your", "changeme", "xxx", "<")):
        return None
    return v


# -------------------------------------------------------------- context bundle
def _chain_labels(G: nx.DiGraph, nodes: list[str]) -> str:
    return " -> ".join(label_of(G, n) for n in nodes)


def build_context(store: GraphStore, q: AssistantQuery) -> dict[str, Any]:
    """Strict bundle of Layer 1 facts. Nothing else is given to the model."""
    G = store.G
    findings = store.findings()
    risk = store.risk(findings)
    ctx: dict[str, Any] = {
        "environment": (
            "Simulated Organisation Environment (Meridian Labs) - read-only analysis"
            if store.kind == "demo"
            else f"Workspace '{store.name}' ({store.kind}) - read-only analysis of the user's own synced data"
        ),
        "risk_score": risk.model_dump(),
        "findings": [
            {
                "id": f.id,
                "category": f.category,
                "severity": f.severity,
                "observation_type": f.observation,
                "title": f.title,
                "summary": f.summary,
                "subject_node_id": f.subject_node_id,
                "node_ids": f.evidence.node_ids,
                "edge_ids": f.evidence.edge_ids,
                "facts": f.evidence.facts,
                "paths": [c.nodes for c in f.evidence.paths],
                "recommended_action": f.recommended_action.model_dump() if f.recommended_action else None,
                "guidance": f.guidance,
            }
            for f in findings
        ],
        "node_names": {n: G.nodes[n]["label"] for n in G.nodes},
    }
    if q.selected_node_id and q.selected_node_id in G:
        nid = q.selected_node_id
        br = blast_radius(G, nid)
        ctx["selected_node"] = {
            "node": {k: v for k, v in G.nodes[nid].items()},
            "outgoing_permissions": [passport(G, nid, v).model_dump() for v in G.successors(nid)],
            "incoming_permissions": [passport(G, u, nid).model_dump() for u in G.predecessors(nid)],
            "blast_radius": {
                "reachable": [r.model_dump() for r in br.reachable_nodes],
                "paths_to_sensitive": [c.nodes for c in br.critical_paths],
            },
        }
    if q.selected_edge_id:
        uv = find_edge(G, q.selected_edge_id)
        if uv:
            ctx["selected_edge"] = passport(G, *uv).model_dump()
    sim = _resolve_simulation(store, q)
    if sim is not None:
        ctx["simulation"] = sim.model_dump()
    atk = _resolve_attack(store, q)
    if atk is not None:
        ctx["attack"] = atk.model_dump()
    return ctx


def _resolve_attack(store: GraphStore, q: AssistantQuery) -> Optional[AttackSimulation]:
    """Re-run the breach simulation server-side from its entry point (never trust client-supplied evidence)."""
    if not q.attack_entry_node_id:
        return None
    scenario = next((s for s in store.attack_scenarios if s["entry_node"] == q.attack_entry_node_id), None)
    try:
        return simulate_attack(store.G, q.attack_entry_node_id, scenario)
    except (KeyError, ValueError):
        return None


def _resolve_simulation(store: GraphStore, q: AssistantQuery) -> Optional[SimulationResult]:
    """Re-run the simulation server-side from its proposal so the evidence cannot be forged."""
    raw = q.simulation_result
    if not raw:
        return None
    try:
        proposal = ProposedEdge(**raw["proposal"])
        return simulate(store.G, proposal, scenario_id=raw.get("scenario_id"))
    except Exception:  # noqa: BLE001 - stale or malformed client payload: ignore it
        return None


# --------------------------------------------------------- local evidence engine
class _Cites:
    def __init__(self) -> None:
        self.nodes: list[str] = []
        self.edges: list[str] = []

    def node(self, *ids: str) -> None:
        for i in ids:
            if i not in self.nodes:
                self.nodes.append(i)

    def edge(self, *ids: str) -> None:
        for i in ids:
            if i not in self.edges:
                self.edges.append(i)


def _name(G: nx.DiGraph, nid: str) -> str:
    return f"{label_of(G, nid)} [{nid}]"


def _bullets(items: list[str]) -> str:
    return "\n".join(f"- {i}" for i in items)


def _safeguards(items: list[str]) -> str:
    return "**Recommended safeguards (human-approved)**\n" + "\n".join(f"{i}. {t}" for i, t in enumerate(items, 1))


def _explain_simulation(store: GraphStore, ctx: dict, c: _Cites) -> str:
    G = store.G
    sim = SimulationResult(**ctx["simulation"])
    p = sim.proposal
    c.node(p.source, p.target)
    src, tgt = _name(G, p.source), _name(G, p.target)
    verdict = {
        "HIGH_RISK_BLOCK": "HIGH RISK - recommend blocking as proposed",
        "REVIEW_REQUIRED": "REVIEW REQUIRED",
        "LOW_RISK_SAFE": "LOW RISK - safe to approve",
    }[sim.verdict]
    out = [
        f"**Simulated Outcome - {verdict}.** Granting {src} the scope [{', '.join(p.actual_scope)}] on {tgt} "
        f"moves the organisation risk score from {sim.risk_score_before} to {sim.risk_score_after} ({sim.risk_delta:+d}). "
        "This is a preview; live permissions are unchanged."
    ]
    if sim.newly_exposed_nodes:
        c.node(*[n.id for n in sim.newly_exposed_nodes])
        out.append(
            "**Theoretical Reachability** (would become reachable from "
            f"{label_of(G, p.source)}):\n"
            + _bullets([f"{n.label} [{n.id}] - {n.sensitivity}" for n in sim.newly_exposed_nodes])
        )
        out.append(
            "**Exposure paths**\n"
            + _bullets([_chain_with_ids(G, ch.nodes) for ch in sim.new_exposure_paths[:5]])
        )
        for ch in sim.new_exposure_paths:
            c.node(*ch.nodes)
            c.edge(*ch.edge_ids)
        bridging = sorted(
            {
                eid
                for ch in sim.new_exposure_paths
                for eid in ch.edge_ids
                if eid != sim.proposed_edge_id
            }
        )
    else:
        out.append(
            f"**Simulated Outcome:** no high or critical asset becomes newly reachable from {label_of(G, p.source)}. "
            "The evaluation is deliberately non-alarmist: a grant that adds no sensitive reachability is not flagged."
        )
        bridging = []
    if sim.upstream_impacted:
        c.node(*sim.upstream_impacted)
        out.append("Upstream entities whose reach also grows: " + ", ".join(_name(G, n) for n in sim.upstream_impacted) + ".")
    if sim.new_finding_ids:
        out.append("This grant would also create new findings: " + ", ".join(sim.new_finding_ids) + ".")

    if sim.verdict == "LOW_RISK_SAFE":
        tips = [
            "Approve with a named owner and a review date, since the evidence shows no new sensitive reachability.",
            "Keep the scope exactly as proposed; re-run this simulation if the scope is ever widened.",
        ]
    else:
        first_bridge = [e for e in bridging][:2]
        for e in first_bridge:
            c.edge(e)
        tips = [
            f"Do not approve the grant to {label_of(G, p.source)} as proposed; ask the requester for a narrower scope or a dedicated folder/resource instead of {label_of(G, p.target)}.",
        ]
        if first_bridge:
            names = ", ".join(
                f"{e} ({label_of(G, G.edges[find_edge(G, e)]['source'])} -> {label_of(G, G.edges[find_edge(G, e)]['target'])})"
                for e in first_bridge
                if find_edge(G, e)
            )
            tips.append(f"If the grant is business-critical, first break the bridging permission(s) that carry the exposure: {names}.")
        tips.append("If approved, time-box the grant and require a named human owner to re-certify it.")
    out.append(_safeguards(tips[:3]))
    return "\n\n".join(out)


def _chain_with_ids(G: nx.DiGraph, nodes: list[str]) -> str:
    return " -> ".join(f"{label_of(G, n)} [{n}]" for n in nodes)


def _explain_edge(store: GraphStore, ctx: dict, c: _Cites) -> str:
    G = store.G
    e = ctx["selected_edge"]
    c.node(e["source"], e["target"])
    c.edge(e["id"])
    lines = [
        f"**Confirmed Observation - Permission Passport {e['id']}:** {_name(G, e['source'])} -> {_name(G, e['target'])} ({e['relationship']}).",
        _bullets(
            [
                f"Intended purpose: {e['intended_purpose']}",
                f"Intended scope: [{', '.join(e['intended_scope'])}]",
                f"Observed scope: [{', '.join(e['actual_scope'])}]",
                f"Approved by {e['approved_by']} on {e['approved_date'] or 'n/a'}; owner {e['owner']}.",
            ]
        ),
    ]
    tips: list[str] = []
    if e["drifted_scopes"]:
        lines.append(
            f"**Purpose Drift:** the edge holds {len(e['drifted_scopes'])} permission(s) that were never approved: "
            f"{', '.join(e['drifted_scopes'])}."
        )
        tips.append(f"Tighten {e['id']} back to its intended scope [{', '.join(e['intended_scope'])}] (one click in the Action Centre).")
        tips.append("Ask the owner to re-certify the integration and record why the extra scopes were granted.")
        tips.append("Add the app to periodic access review so drift is caught early.")
    else:
        lines.append("Observed scope matches the approved scope: no drift on this edge.")
        src = G.nodes[e["source"]]
        if src.get("status") == "inactive":
            c.node(e["source"])
            lines.append(f"**Permission Afterlife:** the holder {_name(G, e['source'])} is inactive, yet this permission is still live.")
            tips.append(f"Revoke {e['id']} (and any other edge held by {src['label']}).")
        else:
            tips.append("No action needed on this edge; keep it in the periodic review.")
    lines.append(_safeguards(tips[:3]))
    return "\n\n".join(lines)


def _explain_node(store: GraphStore, ctx: dict, c: _Cites) -> str:
    G = store.G
    sn = ctx["selected_node"]
    n = sn["node"]
    nid = n["id"]
    c.node(nid)
    out = [
        f"**Confirmed Observation - {_name(G, nid)}:** {n['type'].replace('_', ' ')}, {n['status']}, sensitivity {n['sensitivity']}, "
        f"owner {n['owner']}. {n['description']}"
    ]
    outs = sn["outgoing_permissions"]
    if outs:
        for p in outs:
            c.edge(p["id"])
            c.node(p["target"])
        out.append(
            "Permissions it holds:\n"
            + _bullets([f"{p['id']}: {label_of(G, p['source'])} -> {label_of(G, p['target'])} [{', '.join(p['actual_scope'])}]" for p in outs])
        )
    reach = sn["blast_radius"]["paths_to_sensitive"]
    if reach:
        for chain in reach:
            c.node(*chain)
        out.append(
            "**Theoretical Reachability** (blast radius if compromised):\n"
            + _bullets([_chain_with_ids(G, ch) for ch in reach[:5]])
        )
    else:
        out.append("No high or critical resource is reachable from this entity.")
    related = [f for f in ctx["findings"] if nid in f["node_ids"] or f["subject_node_id"] == nid]
    tips = []
    for f in related[:2]:
        tips.append(f"Address finding {f['id']} ({f['severity']}): {f['title']}.")
    if not tips:
        tips = ["No open finding involves this entity; keep it in the periodic access review."]
    out.append(_safeguards(tips[:3]))
    return "\n\n".join(out)


ATTACK_WORDS = ("attack", "breach", "hack", "malicious", "intrud", "unauthori", "compromis", "stolen", "steal", "break in", "get in")


def _explain_attack(store: GraphStore, ctx: dict, c: _Cites) -> str:
    G = store.G
    a = AttackSimulation(**ctx["attack"])
    c.node(a.entry.id)
    out = [
        f"**Simulated Outcome - {a.severity.upper()} breach.** {a.headline}",
        f"**How they get in ({a.actor}):** {a.vector}",
    ]
    if a.steps and len(a.steps) > 1:
        lines = []
        for s in a.steps[1:]:
            c.node(*[x for x in (s.from_id, s.to_id) if x])
            if s.edge_id:
                c.edge(s.edge_id)
            tag = "abused permission" if s.status == "abuse" else "inherited permission"
            lines.append(f"{s.n}. **{s.tactic_label}:** {s.headline} using [{', '.join(s.scopes)}] ({tag}). {s.why}")
        out.append("**The chain, hop by hop (Theoretical Reachability)**\n" + "\n".join(lines))
    else:
        out.append("The attacker cannot move beyond the entry point: it holds no onward permissions.")
    if a.sensitive_reached:
        c.node(*[s.id for s in a.sensitive_reached])
        out.append(
            "**Sensitive assets within reach:** "
            + ", ".join(f"{s.label} [{s.id}] ({s.sensitivity})" for s in a.sensitive_reached)
            + "."
        )
    tips = []
    for ch in a.choke_points:
        c.edge(ch.edge_id)
        tips.append(
            f"{ch.label} ({ch.edge_id}). This cuts the route to {', '.join(ch.cuts_labels)}"
            + (f" and leaves {ch.remaining_sensitive} sensitive asset(s) reachable." if ch.remaining_sensitive else " and contains the breach.")
        )
    if a.stats.abuse_hops:
        tips.append("Review why each abused permission exists: drift, offboarding and unmanaged devices are the common root causes.")
    if not tips:
        tips = ["No single permission needs to change for this scenario; keep it in the periodic access review."]
    out.append(_safeguards(tips[:3]))
    return "\n\n".join(out)


def _explain_finding(store: GraphStore, f: dict, c: _Cites) -> str:
    G = store.G
    c.node(*f["node_ids"])
    c.edge(*f["edge_ids"])
    kind = {
        "confirmed_observation": "Confirmed Observation",
        "theoretical_reachability": "Theoretical Reachability",
    }.get(f["observation_type"], "Observation")
    out = [f"**{kind} - {f['title']}** (severity: {f['severity']})", f["summary"], _bullets(f["facts"])]
    longest = sorted(f["paths"], key=len, reverse=True)[:4]
    if longest:
        out.append("**Exposure paths (Theoretical Reachability):**\n" + _bullets([_chain_with_ids(G, p) for p in longest]))
    tips = []
    ra = f["recommended_action"]
    if ra:
        c.edge(*ra["edge_ids"])
        verb = "Revoke" if ra["action"] == "revoke_edge" else "Tighten to the approved scope"
        tips.append(f"{ra['label']}: {verb} {', '.join(ra['edge_ids'])} (the Action Centre shows the exact score impact before you confirm).")
    tips.append("Ask the entity's owner to confirm whether the access is still needed before acting.")
    tips.append("After fixing, re-run the What-If Lab on any pending grants so the new baseline is used.")
    out.append(_safeguards(tips[:3]))
    return "\n\n".join(out)


def _maya(store: GraphStore, ctx: dict, c: _Cites) -> str:
    G = store.G
    fs = [f for f in ctx["findings"] if f["category"] == "permission_afterlife"]
    if "u_maya" not in G or not fs:
        return (
            "**Confirmed Observation:** there is no open Permission Afterlife finding for Maya Lin [u_maya] in the live graph. "
            "Her lingering access appears to have been remediated."
        )
    out = []
    for f in fs:
        c.node(*f["node_ids"])
        c.edge(*f["edge_ids"])
        out.append(f"**Confirmed Observation - {f['title']}**\n" + _bullets(f["facts"]))
        if f["paths"]:
            out.append("**Theoretical Reachability:**\n" + _bullets([_chain_with_ids(G, p) for p in f["paths"][:4]]))
    tips = []
    for f in fs[:2]:
        ra = f["recommended_action"]
        if ra:
            tips.append(f"{ra['label']} ({', '.join(ra['edge_ids'])}).")
    tips.append("Add automated offboarding so inactive identities lose all edges when their status changes.")
    out.append(_safeguards(tips[:3]))
    return "\n\n".join(out)


def _agents(store: GraphStore, ctx: dict, c: _Cites) -> str:
    G = store.G
    agents = [n for n, d in G.nodes(data=True) if d["type"] == "ai_agent"]
    out = ["**AI agent audit (Confirmed Observation + Theoretical Reachability)**"]
    tips = []
    for a in agents:
        c.node(a)
        d = G.nodes[a]
        f = next((x for x in ctx["findings"] if x["category"] == "ai_agent_exposure" and x["subject_node_id"] == a), None)
        boundary = d.get("attributes", {}).get("stated_boundary", "n/a")
        if f:
            c.node(*f["node_ids"])
            c.edge(*f["edge_ids"])
            out.append(
                f"- {_name(G, a)} (boundary: \"{boundary}\") - **{f['severity'].upper()}**. "
                + f["summary"]
                + "\n  Example path: "
                + (_chain_with_ids(G, f["paths"][0]) if f["paths"] else "n/a")
            )
            ra = f["recommended_action"]
            if ra:
                c.edge(*ra["edge_ids"])
                tips.append(f"{ra['label']} ({', '.join(ra['edge_ids'])}).")
        else:
            out.append(f"- {_name(G, a)} (boundary: \"{boundary}\") - no high or critical resource is reachable.")
    tips.append("Require human approval for any new grant to an AI agent and simulate it in the What-If Lab first.")
    out.append(_safeguards(tips[:3]))
    return "\n".join(out[:1]) + "\n\n" + "\n\n".join(out[1:])


def _priorities(store: GraphStore, ctx: dict, c: _Cites) -> str:
    G = store.G
    fs = ctx["findings"]
    r = ctx["risk_score"]
    if not fs:
        return f"**Confirmed Observation:** there are no open findings. Organisation risk score is {r['score']} ({r['level']})."
    out = [f"**Confirmed Observation:** organisation risk score is {r['score']} ({r['level']}) with {len(fs)} open finding(s). Highest priority first:"]
    top = fs[:4]
    for i, f in enumerate(top, 1):
        c.node(*f["node_ids"][:4])
        c.edge(*f["edge_ids"])
        out.append(f"{i}. [{f['severity'].upper()}] {f['title']} - {f['summary']}")
    tips = []
    for f in top:
        # fix the cause first (manual steps ANCHOR cannot do itself), then the access-cutting action
        tips.extend(f.get("guidance", [])[:2])
        ra = f["recommended_action"]
        if ra:
            tips.append(f"{ra['label']} ({', '.join(ra['edge_ids'])}).")
        if len(tips) >= 3:
            break
    tips = tips[:3]
    out.append(_safeguards(tips))
    return "\n\n".join(out)


def _overview(store: GraphStore, ctx: dict, c: _Cites) -> str:
    return _priorities(store, ctx, c)


def local_evidence_answer(store: GraphStore, q: AssistantQuery, ctx: dict) -> tuple[str, _Cites]:
    c = _Cites()
    t = q.question.lower()
    has_sim = "simulation" in ctx
    # An active breach simulation plus attacker-style wording is about that simulation.
    if "attack" in ctx and any(w in t for w in ATTACK_WORDS):
        return _explain_attack(store, ctx, c), c
    # A question that names a finding id is about that finding.
    for f in ctx["findings"]:
        if f["id"].lower() in t:
            return _explain_finding(store, f, c), c
    # Questions asked from the Inspector name their subject explicitly.
    if "permission passport" in t and "selected_edge" in ctx:
        return _explain_edge(store, ctx, c), c
    if "access and risk of" in t and "selected_node" in ctx:
        return _explain_node(store, ctx, c), c
    sim_words = ("simulat", "grant", "this change", "risky", "what if", "what-if", "explain this")
    if has_sim and any(w in t for w in sim_words):
        return _explain_simulation(store, ctx, c), c
    if "maya" in t or "afterlife" in t or "former" in t or "lingering" in t or "offboard" in t:
        return _maya(store, ctx, c), c
    if "agent" in t or re.search(r"\bai\b", t):
        return _agents(store, ctx, c), c
    if any(w in t for w in ("fix first", "first", "prioriti", "remediat", "what should")):
        return _priorities(store, ctx, c), c
    if has_sim:
        return _explain_simulation(store, ctx, c), c
    if "selected_edge" in ctx:
        return _explain_edge(store, ctx, c), c
    if "selected_node" in ctx:
        return _explain_node(store, ctx, c), c
    return _overview(store, ctx, c), c


# ------------------------------------------------------------------- live LLM
def _http_json(url: str, headers: dict[str, str], body: dict) -> dict:
    req = urllib.request.Request(url, data=json.dumps(body).encode("utf-8"), headers=headers, method="POST")
    with urllib.request.urlopen(req, timeout=LLM_TIMEOUT_SECONDS) as resp:  # noqa: S310 - fixed https endpoints
        return json.loads(resp.read().decode("utf-8"))


def _call_gemini(key: str, user_prompt: str, model: Optional[str] = None, system: str = SYSTEM_PROMPT) -> str:
    model = model or os.environ.get("GEMINI_MODEL", "gemini-2.0-flash")
    data = _http_json(
        f"https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent",
        {"Content-Type": "application/json", "x-goog-api-key": key},
        {
            "systemInstruction": {"parts": [{"text": system}]},
            "contents": [{"role": "user", "parts": [{"text": user_prompt}]}],
            "generationConfig": {"temperature": 0.2, "maxOutputTokens": 900},
        },
    )
    return "".join(p.get("text", "") for p in data["candidates"][0]["content"]["parts"]).strip()


def _call_anthropic(key: str, user_prompt: str, model: Optional[str] = None, system: str = SYSTEM_PROMPT) -> str:
    model = model or os.environ.get("ANTHROPIC_MODEL", "claude-haiku-5-5")
    data = _http_json(
        "https://api.anthropic.com/v1/messages",
        {"Content-Type": "application/json", "x-api-key": key, "anthropic-version": "2023-06-01"},
        {
            "model": model,
            "max_tokens": 900,
            "temperature": 0.2,
            "system": system,
            "messages": [{"role": "user", "content": user_prompt}],
        },
    )
    return "".join(b.get("text", "") for b in data["content"] if b.get("type") == "text").strip()


def _call_openai(key: str, user_prompt: str, model: Optional[str] = None, system: str = SYSTEM_PROMPT) -> str:
    model = model or os.environ.get("OPENAI_MODEL", "gpt-4o-mini")
    data = _http_json(
        "https://api.openai.com/v1/chat/completions",
        {"Content-Type": "application/json", "Authorization": f"Bearer {key}"},
        {
            "model": model,
            "temperature": 0.2,
            "max_tokens": 900,
            "messages": [
                {"role": "system", "content": system},
                {"role": "user", "content": user_prompt},
            ],
        },
    )
    return data["choices"][0]["message"]["content"].strip()


PROVIDERS = (
    ("gemini", "GEMINI_API_KEY", _call_gemini),
    ("anthropic", "ANTHROPIC_API_KEY", _call_anthropic),
    ("openai", "OPENAI_API_KEY", _call_openai),
)


def _try_live_llm(
    question: str, ctx: dict, override: Optional[dict] = None, system: str = SYSTEM_PROMPT
) -> Optional[tuple[str, str]]:
    """Ask a live model. ``override`` is a key the user saved in ANCHOR ({provider, key, model}); it wins over
    environment variables. Any failure returns None so the Local Evidence Engine answers instead."""
    if os.environ.get("ANCHOR_DISABLE_LLM") == "1":
        return None
    prompt = "EVIDENCE (JSON):" + chr(10) + json.dumps(ctx, default=str) + chr(10) * 2 + "QUESTION: " + question
    attempts: list[tuple[str, str, Any, Optional[str]]] = []
    if override and override.get("key"):
        fn = {"gemini": _call_gemini, "anthropic": _call_anthropic, "openai": _call_openai}.get(override["provider"])
        if fn:
            attempts.append((override["provider"], override["key"], fn, override.get("model")))
    for name, env, fn in PROVIDERS:
        key = _key(env)
        if key:
            attempts.append((name, key, fn, None))
    for name, key, fn, model in attempts:
        kwargs: dict[str, Any] = {}
        if system != SYSTEM_PROMPT:
            kwargs["system"] = system
        if model:
            kwargs["model"] = model
        try:
            text = fn(key, prompt, **kwargs)
            if text:
                return name, text
        except (urllib.error.URLError, TimeoutError, KeyError, IndexError, ValueError, OSError):
            continue  # try next provider, then the local engine
        except Exception:  # noqa: BLE001 - the app must never crash on an LLM failure
            continue
    return None


def _extract_citations(G: nx.DiGraph, text: str) -> tuple[list[str], list[str]]:
    nodes, edges = [], []
    low = text.lower()
    for nid in G.nodes:
        if re.search(rf"\b{re.escape(nid)}\b", text) or label_of(G, nid).lower() in low:
            nodes.append(nid)
    for _, _, d in G.edges(data=True):
        if re.search(rf"\b{re.escape(d['id'])}\b", text):
            edges.append(d["id"])
    return nodes, edges


# ----------------------------------------------------------------------- entry
def answer_query(store: GraphStore, q: AssistantQuery, llm: Optional[dict] = None) -> AssistantResponse:
    ctx = build_context(store, q)
    try:
        live = _try_live_llm(q.question, ctx, llm, system_prompt_for(store))
    except Exception:  # noqa: BLE001
        live = None
    if live:
        provider, text = live
        nodes, edges = _extract_citations(store.G, text)
        return AssistantResponse(
            answer=text,
            cited_nodes=nodes,
            cited_edges=edges,
            mode="live_llm",
            mode_label="Live LLM",
            provider=provider,
        )
    text, cites = local_evidence_answer(store, q, ctx)
    return AssistantResponse(
        answer=text,
        cited_nodes=[n for n in cites.nodes if n in store.G],
        cited_edges=cites.edges,
        mode="local_evidence_engine",
        mode_label="Local Evidence Engine",
        provider=None,
    )

# signed: Adhyayan Kiran Kumar
