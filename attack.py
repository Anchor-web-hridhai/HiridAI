"""Breach simulation: how could a malicious or unauthorized party move through the graph?

Starting from an entry point the attacker controls (a stolen device token, a compromised vendor app, a
prompt-injected AI agent, a phished employee, an offboarded identity), this computes everything they can
reach, the exact chain to the most sensitive asset, why each hop works, and which single fix would cut the
most access. It is a deterministic graph computation on a copy; the live graph is never modified.
"""
from __future__ import annotations

import copy
from typing import Any, Optional

import networkx as nx

from .graph_engine import (
    apply_remediation,
    drifted_scopes,
    effective_view,
    is_sensitive,
    label_of,
)
from .models import (
    AttackPath,
    AttackScenario,
    AttackSimulation,
    AttackStats,
    AttackStep,
    ChokePoint,
    EvidencePoint,
    SensitiveRef,
)

TAG = "Simulated Outcome (Theoretical Reachability)"
SENS_RANK = {"critical": 0, "high": 1, "medium": 2, "low": 3}

TACTIC_LABEL = {
    "initial_access": "Initial access",
    "lateral_movement": "Lateral movement",
    "collection": "Collection",
    "exfiltration": "Exfiltration",
    "impact": "Impact",
}

VERB = {
    "synced_token": "replays the synced token held by",
    "integrated_with": "rides the integration with",
    "accesses": "uses the access to",
    "delegates_to": "acts through the delegation to",
    "reads_from": "reads from",
    "writes_to": "writes to",
    "uses_device": "operates",
}


# ------------------------------------------------------------------------------ helpers
def capabilities(scopes: list[str]) -> list[str]:
    """Plain-English consequences of a set of scopes."""
    out: list[str] = []

    def add(text: str) -> None:
        if text not in out:
            out.append(text)

    for s in scopes:
        low = s.lower()
        if "export" in low:
            add("copy data out of the organisation")
        if "admin" in low:
            add("take administrative control")
        if "write" in low or "delete" in low:
            add("modify or destroy data")
        if "_all" in low or "*" in low:
            add("read everything, not just what was approved")
        if low.startswith("read"):
            add("read data")
        if low.startswith("sync") or "token" in low:
            add("replay a synced session token")
        if low.startswith("delegate"):
            add("act on behalf of the delegating user")
        if low.startswith("deploy"):
            add("push changes into production systems")
        if low.startswith("use"):
            add("operate the device")
    return out


def _agent_context(G: nx.DiGraph, entry: str) -> Optional[dict[str, str]]:
    d = G.nodes[entry]
    if d.get("type") != "ai_agent":
        return None
    return {"label": d["label"], "boundary": d.get("attributes", {}).get("stated_boundary", "its approved purpose")}


def edge_reasons(G: nx.DiGraph, u: str, v: str, agent: Optional[dict[str, str]] = None) -> list[str]:
    """Why this permission should NOT work the way the attacker is using it."""
    d = G[u][v]
    src, tgt = G.nodes[u], G.nodes[v]
    reasons: list[str] = []
    extra = drifted_scopes(d)
    if extra:
        reasons.append(
            f"approved only for [{', '.join(d['intended_scope'])}] but now also holds {', '.join(extra)}"
        )
    if src.get("status") == "inactive":
        reasons.append(f"{src['label']} is offboarded, yet this permission is still live")
    attrs = src.get("attributes", {})
    if src.get("type") == "device" and attrs.get("managed") is False:
        age = attrs.get("token_age_days")
        reasons.append(
            f"{src['label']} is unmanaged, so its stored token cannot be wiped or revoked"
            + (f" (token is {age} days old and still valid)" if age else "")
        )
    if agent and tgt.get("type") == "resource" and tgt.get("sensitivity") in ("high", "critical"):
        reasons.append(
            f"{agent['label']} should only \"{agent['boundary']}\", but this reaches {tgt['label']} ({tgt['sensitivity']})"
        )
    return reasons


def entry_note(G: nx.DiGraph, node_id: str) -> str:
    d = G.nodes[node_id]
    a = d.get("attributes", {})
    t = d["type"]
    if t == "device" and a.get("managed") is False:
        return f"{d['label']} is unmanaged and holds a {a.get('token_status', 'long-lived')} token that nobody can revoke or wipe."
    if t == "user" and d.get("status") == "inactive":
        return f"{d['label']} is offboarded but the identity still holds {G.out_degree(node_id)} live permission(s)."
    if t == "app":
        return f"{d['label']} is a {'third-party' if a.get('third_party') else 'internal'} integration: breaching it hands the attacker every grant it holds."
    if t == "ai_agent":
        return f"{d['label']} acts autonomously (stated boundary: \"{a.get('stated_boundary', 'n/a')}\"), so crafted input can steer it."
    if t == "user":
        return f"A phished or malicious session as {d['label']} inherits everything they hold or have delegated."
    return f"The attacker controls {d['label']}."


def _ref(G: nx.DiGraph, nid: str) -> SensitiveRef:
    d = G.nodes[nid]
    return SensitiveRef(id=nid, label=d["label"], type=d["type"], sensitivity=d["sensitivity"])


def _reach_sensitive(G: nx.DiGraph, entry: str) -> set[str]:
    view = effective_view(G)
    if entry not in view:
        return set()
    return {n for n in nx.descendants(view, entry) if is_sensitive(G, n)}


def _best_path(G: nx.DiGraph, view: nx.DiGraph, entry: str, target: str, agent: Optional[dict[str, str]]) -> list[str]:
    """Shortest path; among ties prefer the one with the most abused permissions (the more damning chain)."""
    cands = list(nx.all_shortest_paths(view, entry, target))
    cands.sort(key=lambda p: (-sum(1 for a, b in zip(p, p[1:]) if edge_reasons(G, a, b, agent)), p))
    return cands[0]


# ---------------------------------------------------------------------------- scenarios
def build_scenarios(G: nx.DiGraph, raw: list[dict[str, Any]]) -> list[AttackScenario]:
    out = []
    for s in raw:
        if s["entry_node"] not in G:
            continue
        d = G.nodes[s["entry_node"]]
        out.append(
            AttackScenario(
                id=s["id"],
                title=s["title"],
                actor=s["actor"],
                vector=s["vector"],
                entry_node_id=s["entry_node"],
                entry_label=d["label"],
                entry_type=d["type"],
            )
        )
    return out


# ---------------------------------------------------------------------------- simulation
def simulate_attack(
    G: nx.DiGraph,
    entry_id: str,
    scenario: Optional[dict[str, Any]] = None,
) -> AttackSimulation:
    if entry_id not in G:
        raise KeyError(entry_id)
    if G.nodes[entry_id]["type"] == "resource":
        raise ValueError("an attack starts from an identity, app, device or agent, not from a data resource")

    view = effective_view(G)
    agent = _agent_context(G, entry_id)
    reach = nx.descendants(view, entry_id) if entry_id in view else set()
    compromised = {entry_id} | reach
    sensitive = sorted(
        (n for n in reach if is_sensitive(G, n)),
        key=lambda n: (SENS_RANK[G.nodes[n]["sensitivity"]], n),
    )

    # --- paths to every sensitive asset
    paths: list[AttackPath] = []
    raw_paths: dict[str, list[str]] = {}
    for t in sensitive:
        p = _best_path(G, view, entry_id, t, agent)
        raw_paths[t] = p
        abuse = sum(1 for a, b in zip(p, p[1:]) if edge_reasons(G, a, b, agent))
        paths.append(
            AttackPath(
                target_id=t,
                target_label=label_of(G, t),
                sensitivity=G.nodes[t]["sensitivity"],
                hops=len(p) - 1,
                nodes=p,
                edge_ids=[G[a][b]["id"] for a, b in zip(p, p[1:])],
                abuse_hops=abuse,
            )
        )
    paths.sort(key=lambda p: (SENS_RANK[p.sensitivity], p.hops, p.target_id))

    # --- the story: chain to the most sensitive, nearest asset
    primary = paths[0] if paths else None
    steps: list[AttackStep] = []
    d0 = G.nodes[entry_id]
    vector = (scenario or {}).get("vector") or entry_note(G, entry_id)
    steps.append(
        AttackStep(
            n=0,
            tactic="initial_access",
            tactic_label=TACTIC_LABEL["initial_access"],
            to_id=entry_id,
            to_label=d0["label"],
            status="entry",
            headline=f"The attacker takes control of {d0['label']}",
            why=vector,
            reasons=[entry_note(G, entry_id)] if scenario else [],
            sensitivity=d0["sensitivity"],
        )
    )
    if primary:
        chain = primary.nodes
        for i, (a, b) in enumerate(zip(chain, chain[1:]), start=1):
            e = G[a][b]
            scopes = list(e["actual_scope"])
            reasons = edge_reasons(G, a, b, agent)
            final = i == len(chain) - 1
            low = " ".join(scopes).lower()
            if not final:
                tactic = "lateral_movement"
            elif "export" in low:
                tactic = "exfiltration"
            elif any(m in low for m in ("write", "admin", "delete", "deploy")):
                tactic = "impact"
            else:
                tactic = "collection"
            verb = VERB.get(e["relationship"], "uses the permission to reach")
            status = "abuse" if reasons else "inherited"
            steps.append(
                AttackStep(
                    n=i,
                    tactic=tactic,
                    tactic_label=TACTIC_LABEL[tactic],
                    from_id=a,
                    to_id=b,
                    from_label=label_of(G, a),
                    to_label=label_of(G, b),
                    edge_id=e["id"],
                    relationship=e["relationship"],
                    scopes=scopes,
                    drifted_scopes=drifted_scopes(e),
                    capabilities=capabilities(scopes),
                    status=status,
                    headline=f"{label_of(G, a)} {verb} {label_of(G, b)}",
                    why=(
                        "; ".join(reasons).capitalize() + "."
                        if reasons
                        else f"A legitimate permission ({e['intended_purpose'].rstrip('.')}), but the attacker inherits it because {label_of(G, a)} is compromised."
                    ),
                    reasons=reasons,
                    sensitivity=G.nodes[b]["sensitivity"],
                )
            )

    # --- everything the attacker could traverse, and which hops are abusive
    reachable_edges: list[str] = []
    abuse_edges: list[str] = []
    for u, v, d in view.edges(data=True):
        if u in compromised:
            reachable_edges.append(d["id"])
            if edge_reasons(G, u, v, agent):
                abuse_edges.append(d["id"])
    reachable_edges.sort()
    abuse_edges.sort()

    # --- choke points: prove which single fix cuts the most access
    before = set(sensitive)
    cand_edges: list[str] = []
    for p in paths:
        for eid in p.edge_ids:
            if eid not in cand_edges:
                cand_edges.append(eid)
    primary_edges = primary.edge_ids if primary else []
    chokes: list[ChokePoint] = []
    for eid in cand_edges:
        uv = next(((u, v) for u, v, d in G.edges(data=True) if d["id"] == eid), None)
        if uv is None:
            continue
        u, v = uv
        action = "tighten_scope" if drifted_scopes(G[u][v]) else "revoke_edge"
        for attempt in (action, "revoke_edge"):
            G2 = copy.deepcopy(G)
            apply_remediation(G2, attempt, [eid])
            after = _reach_sensitive(G2, entry_id)
            cuts = sorted(before - after)
            if cuts or attempt == "revoke_edge":
                break
        if not cuts:
            continue
        verb = "Tighten" if attempt == "tighten_scope" else "Revoke"
        chokes.append(
            ChokePoint(
                edge_id=eid,
                source_label=label_of(G, u),
                target_label=label_of(G, v),
                action=attempt,  # type: ignore[arg-type]
                label=f"{verb} {label_of(G, u)} → {label_of(G, v)}"
                + (" to its approved scope" if attempt == "tighten_scope" else ""),
                cuts=cuts,
                cuts_labels=[label_of(G, c) for c in cuts],
                remaining_sensitive=len(after),
            )
        )
    chokes.sort(key=lambda c: (-len(c.cuts), primary_edges.index(c.edge_id) if c.edge_id in primary_edges else 99, c.edge_id))
    chokes = chokes[:3]

    # --- scoring + headline
    crit = [n for n in sensitive if G.nodes[n]["sensitivity"] == "critical"]
    if crit:
        severity = "critical"
    elif sensitive:
        severity = "high"
    elif reach:
        severity = "medium"
    else:
        severity = "low"
    first_hops = min((p.hops for p in paths), default=None)
    if sensitive:
        headline = (
            f"From {d0['label']}, an attacker can reach {len(sensitive)} sensitive asset{'s' if len(sensitive) != 1 else ''}"
            f"{f' ({len(crit)} critical)' if crit else ''}, the nearest in {first_hops} hop{'s' if first_hops != 1 else ''}."
        )
    elif reach:
        headline = f"From {d0['label']}, an attacker can reach {len(reach)} other entities, but no high or critical asset."
    else:
        headline = f"From {d0['label']}, the attacker cannot move anywhere: it holds no onward permissions."

    abuse_on_primary = sum(1 for s in steps if s.status == "abuse")
    evidence = [
        EvidencePoint(label=TAG, text=f"Entry point: {d0['label']}. {vector}"),
        EvidencePoint(label=TAG, text=f"{len(compromised)} of {G.number_of_nodes()} entities become reachable once {d0['label']} is controlled."),
    ]
    if primary:
        evidence.append(
            EvidencePoint(
                label=TAG,
                text="Most damaging chain: " + " → ".join(label_of(G, n) for n in primary.nodes)
                + f" ({primary.hops} hops, {abuse_on_primary} abused permission{'s' if abuse_on_primary != 1 else ''}).",
            )
        )
    if chokes:
        c = chokes[0]
        evidence.append(
            EvidencePoint(
                label=TAG,
                text=f"Best single fix: {c.label}. It removes the attacker's route to {', '.join(c.cuts_labels)}"
                + (f", leaving {c.remaining_sensitive} sensitive asset(s) reachable." if c.remaining_sensitive else " and contains the breach."),
            )
        )

    return AttackSimulation(
        scenario_id=(scenario or {}).get("id"),
        title=(scenario or {}).get("title") or f"Compromise of {d0['label']}",
        actor=(scenario or {}).get("actor") or "Unauthorized party with control of this entity",
        vector=vector,
        entry=_ref(G, entry_id),
        severity=severity,  # type: ignore[arg-type]
        headline=headline,
        compromised_nodes=sorted(compromised),
        reachable_edge_ids=reachable_edges,
        abuse_edge_ids=abuse_edges,
        sensitive_reached=[_ref(G, n) for n in sensitive],
        paths=paths,
        primary_target_id=primary.target_id if primary else None,
        steps=steps,
        choke_points=chokes,
        stats=AttackStats(
            total_entities=G.number_of_nodes(),
            compromised_count=len(compromised),
            sensitive_count=len(sensitive),
            critical_count=len(crit),
            hops_to_first_sensitive=first_hops,
            abuse_hops=abuse_on_primary,
        ),
        evidence_summary=evidence,
    )

# signed: Adhyayan Kiran Kumar
