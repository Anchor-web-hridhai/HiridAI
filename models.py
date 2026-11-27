"""Pydantic schemas shared by the engine and the FastAPI layer.

The TypeScript interfaces in ``frontend/src/lib/types.ts`` mirror these models.
"""
from __future__ import annotations

from typing import Any, Literal, Optional

from pydantic import BaseModel, Field

NodeType = Literal["user", "app", "ai_agent", "resource", "device"]
Status = Literal["active", "inactive"]
Sensitivity = Literal["low", "medium", "high", "critical"]
Severity = Literal["critical", "high", "medium", "low"]
Verdict = Literal["HIGH_RISK_BLOCK", "REVIEW_REQUIRED", "LOW_RISK_SAFE"]
Category = Literal[
    "permission_afterlife", "purpose_drift", "ai_agent_exposure", "device_posture", "identity_hygiene"
]
Observation = Literal["confirmed_observation", "theoretical_reachability", "simulated_outcome"]


# --------------------------------------------------------------------------- graph
class Node(BaseModel):
    id: str
    label: str
    type: NodeType
    department: str
    status: Status
    sensitivity: Sensitivity
    owner: str
    description: str
    attributes: dict[str, Any] = Field(default_factory=dict)
    # Computed live by the engine (never stored in the dataset)
    flags: list[Category] = Field(default_factory=list)
    risk_level: Optional[Severity] = None


class PermissionPassport(BaseModel):
    """A directed edge (source -> target) with its approval trail."""

    id: str
    source: str
    target: str
    relationship: str
    intended_purpose: str
    intended_scope: list[str]
    actual_scope: list[str]
    approved_by: str
    approved_date: Optional[str] = None
    owner: str
    # Computed live by the engine
    drifted_scopes: list[str] = Field(default_factory=list)
    grants_data_access: bool = True


class RiskScore(BaseModel):
    score: int
    level: Severity
    breakdown: dict[str, int]


class GraphStats(BaseModel):
    total_nodes: int
    total_edges: int
    by_type: dict[str, int]
    assets: int
    ai_agents: int
    active_findings: int
    findings_by_severity: dict[str, int]


class GraphPayload(BaseModel):
    nodes: list[Node]
    edges: list[PermissionPassport]
    stats: GraphStats
    risk_score: RiskScore


# ------------------------------------------------------------------------ findings
class PathChain(BaseModel):
    nodes: list[str]
    edge_ids: list[str]
    origin: str
    target: str
    hops: int


class Evidence(BaseModel):
    node_ids: list[str] = Field(default_factory=list)
    edge_ids: list[str] = Field(default_factory=list)
    paths: list[PathChain] = Field(default_factory=list)
    facts: list[str] = Field(default_factory=list)


class RecommendedAction(BaseModel):
    action: Literal["revoke_edge", "tighten_scope", "approve_scope"]
    edge_ids: list[str]
    label: str


class Finding(BaseModel):
    id: str
    category: Category
    severity: Severity
    observation: Observation
    title: str
    summary: str
    subject_node_id: str
    evidence: Evidence
    recommended_action: Optional[RecommendedAction] = None
    # Manual how-to-fix steps for issues ANCHOR cannot change by itself (e.g. "turn on disk encryption")
    guidance: list[str] = Field(default_factory=list)
    score_weight: int = 0


# ------------------------------------------------------------------------ blast radius
class ReachableNode(BaseModel):
    id: str
    label: str
    type: NodeType
    sensitivity: Sensitivity
    distance: int


class BlastRadius(BaseModel):
    source_id: str
    reachable_nodes: list[ReachableNode]
    reachable_edge_ids: list[str]
    critical_paths: list[PathChain]


# --------------------------------------------------------------------------- simulator
class ProposedEdge(BaseModel):
    source: str
    target: str
    relationship: str = "accesses"
    actual_scope: list[str]
    intended_purpose: str = "Proposed grant under review"


class SimulateRequest(BaseModel):
    """Either reference a preset (``scenario_id``) or give a custom proposal."""

    scenario_id: Optional[str] = None
    source: Optional[str] = None
    target: Optional[str] = None
    relationship: Optional[str] = None
    actual_scope: Optional[list[str]] = None
    intended_purpose: Optional[str] = None


class EvidencePoint(BaseModel):
    label: str = "Simulated Outcome (Theoretical Reachability)"
    text: str


class SensitiveRef(BaseModel):
    id: str
    label: str
    type: NodeType
    sensitivity: Sensitivity


class SimulationResult(BaseModel):
    scenario_id: Optional[str] = None
    proposal: ProposedEdge
    proposed_edge_id: str
    merged_into_existing_edge: bool = False
    before_reachable_sensitive: list[SensitiveRef]
    after_reachable_sensitive: list[SensitiveRef]
    newly_exposed_nodes: list[SensitiveRef]
    new_exposure_paths: list[PathChain]
    upstream_impacted: list[str] = Field(default_factory=list)
    risk_score_before: int
    risk_score_after: int
    risk_delta: int
    findings_before: int
    findings_after: int
    new_finding_ids: list[str] = Field(default_factory=list)
    verdict: Verdict
    verdict_reason: str
    evidence_summary: list[EvidencePoint]


# --------------------------------------------------------------------- breach simulation
class AttackScenario(BaseModel):
    id: str
    title: str
    actor: str
    vector: str
    entry_node_id: str
    entry_label: str
    entry_type: NodeType


class AttackRequest(BaseModel):
    """Either reference a preset (``scenario_id``) or name any entry point (``entry_node_id``)."""

    scenario_id: Optional[str] = None
    entry_node_id: Optional[str] = None


class AttackStep(BaseModel):
    n: int
    tactic: Literal["initial_access", "lateral_movement", "collection", "exfiltration", "impact"]
    tactic_label: str
    from_id: Optional[str] = None
    to_id: str
    from_label: Optional[str] = None
    to_label: str
    edge_id: Optional[str] = None
    relationship: Optional[str] = None
    scopes: list[str] = Field(default_factory=list)
    drifted_scopes: list[str] = Field(default_factory=list)
    capabilities: list[str] = Field(default_factory=list)
    # entry: where the attacker starts; abuse: a permission that should not work this way;
    # inherited: a legitimate permission the attacker inherits through the chain
    status: Literal["entry", "abuse", "inherited"]
    headline: str
    why: str
    reasons: list[str] = Field(default_factory=list)
    sensitivity: Sensitivity


class AttackPath(BaseModel):
    target_id: str
    target_label: str
    sensitivity: Sensitivity
    hops: int
    nodes: list[str]
    edge_ids: list[str]
    abuse_hops: int


class ChokePoint(BaseModel):
    edge_id: str
    source_label: str
    target_label: str
    action: Literal["revoke_edge", "tighten_scope"]
    label: str
    cuts: list[str]
    cuts_labels: list[str]
    remaining_sensitive: int


class AttackStats(BaseModel):
    total_entities: int
    compromised_count: int
    sensitive_count: int
    critical_count: int
    hops_to_first_sensitive: Optional[int] = None
    abuse_hops: int


class AttackSimulation(BaseModel):
    scenario_id: Optional[str] = None
    title: str
    actor: str
    vector: str
    entry: SensitiveRef
    severity: Severity
    headline: str
    compromised_nodes: list[str]
    reachable_edge_ids: list[str]
    abuse_edge_ids: list[str]
    sensitive_reached: list[SensitiveRef]
    paths: list[AttackPath]
    primary_target_id: Optional[str] = None
    steps: list[AttackStep]
    choke_points: list[ChokePoint]
    stats: AttackStats
    evidence_summary: list[EvidencePoint]


# ---------------------------------------------------------------------- remediation
class RemediateRequest(BaseModel):
    action: Literal["revoke_edge", "tighten_scope", "approve_scope"]
    edge_id: Optional[str] = None
    edge_ids: Optional[list[str]] = None
    finding_id: Optional[str] = None


class PreviewEdge(BaseModel):
    id: str
    source: str
    target: str
    source_label: str
    target_label: str
    relationship: str
    actual_scope: list[str]
    intended_scope: list[str]
    removed_scopes: list[str]


class RemediationPreview(BaseModel):
    """Non-destructive impact estimate for a remediation (computed on a copy of the graph)."""

    action: Literal["revoke_edge", "tighten_scope", "approve_scope"]
    edges: list[PreviewEdge]
    risk_score_before: int
    risk_score_after: int
    risk_delta: int
    findings_before: int
    findings_after: int
    resolved_finding_ids: list[str]
    new_finding_ids: list[str]


class AuditEntry(BaseModel):
    seq: int
    timestamp: str
    action: str
    edge_ids: list[str]
    finding_id: Optional[str] = None
    detail: str
    risk_score_before: int
    risk_score_after: int


class RemediateResponse(BaseModel):
    ok: bool
    audit_entry: AuditEntry
    audit_log: list[AuditEntry]
    graph: GraphPayload
    findings: list[Finding]
    risk_score: RiskScore


# ----------------------------------------------------------------------------- AI
class AssistantQuery(BaseModel):
    question: str
    selected_node_id: Optional[str] = None
    selected_edge_id: Optional[str] = None
    simulation_result: Optional[dict[str, Any]] = None
    # entry point of an active breach simulation (re-derived server-side, never trusted from the client)
    attack_entry_node_id: Optional[str] = None


class AssistantResponse(BaseModel):
    answer: str
    cited_nodes: list[str]
    cited_edges: list[str]
    mode: Literal["live_llm", "local_evidence_engine"]
    mode_label: Literal["Live LLM", "Local Evidence Engine"]
    provider: Optional[str] = None

# authored by Adhyayan Kiran Kumar. keep this line.
