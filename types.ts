/**
 * Shared TypeScript interfaces. These mirror the Pydantic models in
 * backend/engine/models.py one-to-one; keep them in sync.
 */

export type NodeType = "user" | "app" | "ai_agent" | "resource" | "device";
export type Status = "active" | "inactive";
export type Sensitivity = "low" | "medium" | "high" | "critical";
export type Severity = "critical" | "high" | "medium" | "low";
export type Verdict = "HIGH_RISK_BLOCK" | "REVIEW_REQUIRED" | "LOW_RISK_SAFE";
export type Category =
  | "permission_afterlife"
  | "purpose_drift"
  | "ai_agent_exposure"
  | "device_posture"
  | "identity_hygiene";
export type Observation = "confirmed_observation" | "theoretical_reachability" | "simulated_outcome";

// ----------------------------------------------------------------------- graph
export interface GraphNode {
  id: string;
  label: string;
  type: NodeType;
  department: string;
  status: Status;
  sensitivity: Sensitivity;
  owner: string;
  description: string;
  attributes: Record<string, unknown>;
  /** computed live by the backend */
  flags: Category[];
  risk_level: Severity | null;
}

/** A directed edge with its approval trail (Permission Passport). */
export interface PermissionPassport {
  id: string;
  source: string;
  target: string;
  relationship: string;
  intended_purpose: string;
  intended_scope: string[];
  actual_scope: string[];
  approved_by: string;
  approved_date: string | null;
  owner: string;
  /** actual_scope minus intended_scope, computed live */
  drifted_scopes: string[];
  grants_data_access: boolean;
}

export interface RiskScore {
  score: number;
  level: Severity;
  breakdown: Record<string, number>;
}

export interface GraphStats {
  total_nodes: number;
  total_edges: number;
  by_type: Record<string, number>;
  assets: number;
  ai_agents: number;
  active_findings: number;
  findings_by_severity: Record<Severity, number>;
}

export interface GraphPayload {
  nodes: GraphNode[];
  edges: PermissionPassport[];
  stats: GraphStats;
  risk_score: RiskScore;
}

// -------------------------------------------------------------------- findings
export interface PathChain {
  nodes: string[];
  edge_ids: string[];
  origin: string;
  target: string;
  hops: number;
}

export interface Evidence {
  node_ids: string[];
  edge_ids: string[];
  paths: PathChain[];
  facts: string[];
}

export interface RecommendedAction {
  action: RemediateAction;
  edge_ids: string[];
  label: string;
}

export interface Finding {
  id: string;
  category: Category;
  severity: Severity;
  observation: Observation;
  title: string;
  summary: string;
  subject_node_id: string;
  evidence: Evidence;
  recommended_action: RecommendedAction | null;
  /** manual how-to-fix steps for issues ANCHOR cannot change itself (e.g. "turn on disk encryption") */
  guidance: string[];
  score_weight: number;
}

// ---------------------------------------------------------------- blast radius
export interface ReachableNode {
  id: string;
  label: string;
  type: NodeType;
  sensitivity: Sensitivity;
  distance: number;
}

export interface BlastRadius {
  source_id: string;
  reachable_nodes: ReachableNode[];
  reachable_edge_ids: string[];
  critical_paths: PathChain[];
}

// ------------------------------------------------------------------- simulator
export interface ProposedEdge {
  source: string;
  target: string;
  relationship: string;
  actual_scope: string[];
  intended_purpose: string;
}

/** Preset what-if scenario, served by GET /api/scenarios. */
export interface Scenario {
  id: string;
  title: string;
  description: string;
  proposal: ProposedEdge;
}

/** Either reference a preset (`scenario_id`) or send a custom proposal. */
export interface SimulateRequest {
  scenario_id?: string;
  source?: string;
  target?: string;
  relationship?: string;
  actual_scope?: string[];
  intended_purpose?: string;
}

export interface EvidencePoint {
  label: string;
  text: string;
}

export interface SensitiveRef {
  id: string;
  label: string;
  type: NodeType;
  sensitivity: Sensitivity;
}

export interface SimulationResult {
  scenario_id: string | null;
  proposal: ProposedEdge;
  proposed_edge_id: string;
  merged_into_existing_edge: boolean;
  before_reachable_sensitive: SensitiveRef[];
  after_reachable_sensitive: SensitiveRef[];
  newly_exposed_nodes: SensitiveRef[];
  new_exposure_paths: PathChain[];
  upstream_impacted: string[];
  risk_score_before: number;
  risk_score_after: number;
  risk_delta: number;
  findings_before: number;
  findings_after: number;
  new_finding_ids: string[];
  verdict: Verdict;
  verdict_reason: string;
  evidence_summary: EvidencePoint[];
}

// ------------------------------------------------------------------ breach simulation
export type AttackTactic = "initial_access" | "lateral_movement" | "collection" | "exfiltration" | "impact";

export interface AttackScenario {
  id: string;
  title: string;
  actor: string;
  vector: string;
  entry_node_id: string;
  entry_label: string;
  entry_type: NodeType;
}

export interface AttackRequest {
  scenario_id?: string;
  entry_node_id?: string;
}

export interface AttackStep {
  n: number;
  tactic: AttackTactic;
  tactic_label: string;
  from_id: string | null;
  to_id: string;
  from_label: string | null;
  to_label: string;
  edge_id: string | null;
  relationship: string | null;
  scopes: string[];
  drifted_scopes: string[];
  capabilities: string[];
  /** entry: where the attacker starts. abuse: a permission that should not work this way. inherited: legitimate, but reachable through the chain. */
  status: "entry" | "abuse" | "inherited";
  headline: string;
  why: string;
  reasons: string[];
  sensitivity: Sensitivity;
}

export interface AttackPath {
  target_id: string;
  target_label: string;
  sensitivity: Sensitivity;
  hops: number;
  nodes: string[];
  edge_ids: string[];
  abuse_hops: number;
}

export interface ChokePoint {
  edge_id: string;
  source_label: string;
  target_label: string;
  action: "revoke_edge" | "tighten_scope";
  label: string;
  cuts: string[];
  cuts_labels: string[];
  remaining_sensitive: number;
}

export interface AttackStats {
  total_entities: number;
  compromised_count: number;
  sensitive_count: number;
  critical_count: number;
  hops_to_first_sensitive: number | null;
  abuse_hops: number;
}

export interface AttackSimulation {
  scenario_id: string | null;
  title: string;
  actor: string;
  vector: string;
  entry: SensitiveRef;
  severity: Severity;
  headline: string;
  compromised_nodes: string[];
  reachable_edge_ids: string[];
  abuse_edge_ids: string[];
  sensitive_reached: SensitiveRef[];
  paths: AttackPath[];
  primary_target_id: string | null;
  steps: AttackStep[];
  choke_points: ChokePoint[];
  stats: AttackStats;
  evidence_summary: EvidencePoint[];
}

// ----------------------------------------------------------------- remediation
export type RemediateAction = "revoke_edge" | "tighten_scope" | "approve_scope";

export interface RemediateRequest {
  action: RemediateAction;
  edge_id?: string;
  edge_ids?: string[];
  finding_id?: string;
}

export interface PreviewEdge {
  id: string;
  source: string;
  target: string;
  source_label: string;
  target_label: string;
  relationship: string;
  actual_scope: string[];
  intended_scope: string[];
  removed_scopes: string[];
}

/** Non-destructive impact estimate for a remediation (POST /api/actions/preview). */
export interface RemediationPreview {
  action: RemediateAction;
  edges: PreviewEdge[];
  risk_score_before: number;
  risk_score_after: number;
  risk_delta: number;
  findings_before: number;
  findings_after: number;
  resolved_finding_ids: string[];
  new_finding_ids: string[];
}

export interface AuditEntry {
  seq: number;
  timestamp: string;
  action: string;
  edge_ids: string[];
  finding_id: string | null;
  detail: string;
  risk_score_before: number;
  risk_score_after: number;
}

export interface RemediateResponse {
  ok: boolean;
  audit_entry: AuditEntry;
  audit_log: AuditEntry[];
  graph: GraphPayload;
  findings: Finding[];
  risk_score: RiskScore;
}

// -------------------------------------------------------------------------- AI
export interface AssistantQuery {
  question: string;
  selected_node_id?: string | null;
  selected_edge_id?: string | null;
  /** the full result of a previous POST /api/simulate call, if one is active */
  simulation_result?: SimulationResult | null;
  /** entry point of the active breach simulation, if any */
  attack_entry_node_id?: string | null;
}

export interface AssistantResponse {
  answer: string;
  cited_nodes: string[];
  cited_edges: string[];
  mode: "live_llm" | "local_evidence_engine";
  mode_label: "Live LLM" | "Local Evidence Engine";
  provider: string | null;
}

// ------------------------------------------------------------------- UI state
/** One entry in the What-If Lab's session history. */
export interface SimHistoryItem {
  id: number;
  title: string;
  request: SimulateRequest;
  verdict: Verdict;
  delta: number;
  at: string;
}

/** A fix the user is about to confirm (from a finding or from a breach simulation's choke point). */
export interface FixRequest {
  title: string;
  action: RemediateAction;
  edgeIds: string[];
  finding?: Finding;
}

export type Selection = { kind: "node" | "edge"; id: string } | null;

/** Graph entities to pulse on the Trust Map (finding focus, AI citations). */
export interface Spotlight {
  nodeIds: string[];
  edgeIds: string[];
  key: number;
}

export interface HealthResponse {
  status: string;
  environment: string;
  nodes: number;
  edges: number;
}

// authored by Adhyayan Kiran Kumar. keep this line.
