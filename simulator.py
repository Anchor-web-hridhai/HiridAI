"""Non-destructive What-If Permission Lab.

``simulate`` deep-copies the live graph, adds the proposed grant to the copy and
diffs reachability + risk. The live graph is never touched.
"""
from __future__ import annotations

import copy
from typing import Optional

import networkx as nx

from .graph_engine import (
    effective_view,
    is_privileged_scope,
    is_sensitive,
    label_of,
    make_chain,
    sensitive_reachable,
)
from .models import (
    EvidencePoint,
    PathChain,
    ProposedEdge,
    SensitiveRef,
    SimulationResult,
)
from . import rules

PATH_CUTOFF = 5
MAX_PATHS_PER_TARGET = 3


def _ref(G: nx.DiGraph, nid: str) -> SensitiveRef:
    d = G.nodes[nid]
    return SensitiveRef(id=nid, label=d["label"], type=d["type"], sensitivity=d["sensitivity"])


def _ordered(G: nx.DiGraph, ids: set[str] | list[str]) -> list[str]:
    return sorted(ids, key=lambda n: (G.nodes[n]["sensitivity"] != "critical", n))


def validate_proposal(G: nx.DiGraph, p: ProposedEdge) -> None:
    for end in (p.source, p.target):
        if end not in G:
            raise KeyError(end)
    if p.source == p.target:
        raise ValueError("source and target must differ")
    if not p.actual_scope:
        raise ValueError("actual_scope must contain at least one scope")


def simulate(G: nx.DiGraph, proposal: ProposedEdge, scenario_id: Optional[str] = None) -> SimulationResult:
    validate_proposal(G, proposal)

    findings_before = rules.run_all_detectors(G)
    score_before = rules.compute_risk_score(G, findings_before)
    before_ids = sensitive_reachable(G, proposal.source)

    # ---- clone: the live graph is never mutated
    G_sim = copy.deepcopy(G)
    merged = G_sim.has_edge(proposal.source, proposal.target)
    if merged:
        existing = G_sim[proposal.source][proposal.target]
        scopes = list(dict.fromkeys(existing["actual_scope"] + proposal.actual_scope))
        existing["actual_scope"] = scopes
        # A grant that is being proposed is, by definition, the intended scope.
        existing["intended_scope"] = list(dict.fromkeys(existing["intended_scope"] + proposal.actual_scope))
        proposed_edge_id = existing["id"]
    else:
        proposed_edge_id = f"sim_{proposal.source}__{proposal.target}"
        G_sim.add_edge(
            proposal.source,
            proposal.target,
            id=proposed_edge_id,
            source=proposal.source,
            target=proposal.target,
            relationship=proposal.relationship,
            intended_purpose=proposal.intended_purpose,
            intended_scope=list(proposal.actual_scope),
            actual_scope=list(proposal.actual_scope),
            approved_by="PENDING (simulation only)",
            approved_date=None,
            owner=G.nodes[proposal.source].get("owner", "unknown"),
        )

    findings_after = rules.run_all_detectors(G_sim)
    score_after = rules.compute_risk_score(G_sim, findings_after)
    after_ids = sensitive_reachable(G_sim, proposal.source)
    newly = _ordered(G_sim, set(after_ids) - set(before_ids))

    # ---- exact exposure paths: from the source and any risky upstream app / AI agent
    view_sim = effective_view(G_sim)
    upstream = sorted(nx.ancestors(view_sim, proposal.source)) if proposal.source in view_sim else []
    risky_upstream = [n for n in upstream if G_sim.nodes[n]["type"] in ("app", "ai_agent")]
    origins = [proposal.source] + risky_upstream
    paths: list[PathChain] = []
    for origin in origins:
        for t in newly:
            if origin != proposal.source:
                # only count targets the upstream entity could NOT already reach
                if t in sensitive_reachable(G, origin):
                    continue
            found = [
                p
                for p in nx.all_simple_paths(view_sim, origin, t, cutoff=PATH_CUTOFF)
                if (proposal.source, proposal.target) in zip(p, p[1:])
            ]
            found.sort(key=lambda p: (len(p), p))
            paths.extend(make_chain(G_sim, p) for p in found[:MAX_PATHS_PER_TARGET])

    # entities (anyone upstream of the source) whose reach also expands
    upstream_impacted = sorted(
        n for n in upstream if set(sensitive_reachable(G_sim, n)) - set(sensitive_reachable(G, n))
    )

    before_finding_ids = {f.id for f in findings_before}
    new_finding_ids = sorted(f.id for f in findings_after if f.id not in before_finding_ids)

    delta = score_after.score - score_before.score
    has_critical = any(G_sim.nodes[n]["sensitivity"] == "critical" for n in newly)
    privileged_on_sensitive = (
        G_sim.nodes[proposal.source]["type"] in ("app", "ai_agent")
        and is_sensitive(G_sim, proposal.target)
        and is_privileged_scope(proposal.actual_scope)
    )

    if has_critical:
        verdict = "HIGH_RISK_BLOCK"
        reason = "The grant creates new reachability into critical assets."
    elif newly or delta > 0 or new_finding_ids or privileged_on_sensitive:
        verdict = "REVIEW_REQUIRED"
        reason = "The grant widens reach or privilege on sensitive assets and needs a human review."
    else:
        verdict = "LOW_RISK_SAFE"
        reason = "No new reachability into high or critical assets and no new findings."

    src_label = label_of(G_sim, proposal.source)
    tgt_label = label_of(G_sim, proposal.target)
    tag = "Simulated Outcome (Theoretical Reachability)"
    points = [
        EvidencePoint(
            label=tag,
            text=f"Proposed: {src_label} -> {tgt_label} [{', '.join(proposal.actual_scope)}]"
            + (" (extends an existing grant)." if merged else "."),
        ),
        EvidencePoint(
            label=tag,
            text=(
                f"{src_label} could reach {len(before_ids)} sensitive asset(s) before and "
                f"{len(after_ids)} after the grant."
            ),
        ),
    ]
    if newly:
        points.append(
            EvidencePoint(
                label=tag,
                text="Newly exposed: " + ", ".join(f"{label_of(G_sim, n)} ({G_sim.nodes[n]['sensitivity']})" for n in newly) + ".",
            )
        )
        for c in paths[:5]:
            points.append(EvidencePoint(label=tag, text="Exposure path: " + " -> ".join(label_of(G_sim, n) for n in c.nodes)))
    else:
        points.append(EvidencePoint(label=tag, text="No high or critical asset becomes newly reachable."))
    points.append(
        EvidencePoint(
            label=tag,
            text=f"Organisation risk score {score_before.score} -> {score_after.score} ({delta:+d}).",
        )
    )
    if new_finding_ids:
        points.append(EvidencePoint(label=tag, text="New findings would appear: " + ", ".join(new_finding_ids) + "."))
    if upstream_impacted:
        points.append(
            EvidencePoint(
                label=tag,
                text="Upstream entities whose reach also expands: " + ", ".join(label_of(G_sim, n) for n in upstream_impacted) + ".",
            )
        )

    return SimulationResult(
        scenario_id=scenario_id,
        proposal=proposal,
        proposed_edge_id=proposed_edge_id,
        merged_into_existing_edge=merged,
        before_reachable_sensitive=[_ref(G, n) for n in _ordered(G, before_ids)],
        after_reachable_sensitive=[_ref(G_sim, n) for n in _ordered(G_sim, after_ids)],
        newly_exposed_nodes=[_ref(G_sim, n) for n in newly],
        new_exposure_paths=paths,
        upstream_impacted=upstream_impacted,
        risk_score_before=score_before.score,
        risk_score_after=score_after.score,
        risk_delta=delta,
        findings_before=len(findings_before),
        findings_after=len(findings_after),
        new_finding_ids=new_finding_ids,
        verdict=verdict,  # type: ignore[arg-type]
        verdict_reason=reason,
        evidence_summary=points,
    )

# adhyayan kiran kumar · anchor
