/** Types for workspaces, onboarding, imports, people/devices, the device agent, connectors and AI settings. */
import type { NodeType, Sensitivity, Severity, Status } from "./types";

// ======================================================================= workspaces
export type WorkspaceKind = "demo" | "company" | "personal";

export interface WorkspaceSummary {
  id: string;
  name: string;
  kind: WorkspaceKind;
  nodes: number;
  edges: number;
  by_type: Record<string, number>;
  findings: number;
  risk_score: number;
  risk_level: Severity;
  connectors: number;
  last_sync: string | null;
}

export interface SetupStep {
  id: "people" | "devices" | "apps" | "data" | "ai";
  label: string;
  done: boolean;
}

export interface SetupState {
  workspace: string;
  kind: WorkspaceKind;
  empty: boolean;
  counts: Record<string, number>;
  sensitive_assets: number;
  connectors: number;
  enrollments: number;
  ai_configured: boolean;
  steps: SetupStep[];
  complete: boolean;
}

// ========================================================================== import
export type ImportKind = "people" | "devices" | "apps" | "resources" | "permissions";

export interface ImportTemplate {
  kind: ImportKind;
  title: string;
  description: string;
  columns: string[];
  csv: string;
}

export interface ImportPreview {
  kind: ImportKind;
  rows: number;
  errors: { row: number; message: string }[];
  warnings: string[];
  counts: { nodes_new: number; nodes_existing: number; edges_new: number; edges_existing: number };
  sample: { id: string; label: string; type: string; department: string; status: string }[];
}

export interface MergeSummary {
  nodes_added: number;
  nodes_updated: number;
  nodes_removed: number;
  edges_added: number;
  edges_updated: number;
  edges_removed: number;
  new_drift_edge_ids: string[];
}

export interface ImportResult {
  ok: boolean;
  summary: MergeSummary;
  errors: { row: number; message: string }[];
  warnings: string[];
}

// ================================================================ people & devices
export interface PersonRow {
  id: string;
  label: string;
  email: string | null;
  title: string | null;
  department: string;
  status: Status;
  manager: string | null;
  is_admin: boolean | null;
  mfa_enabled: boolean | null;
  last_sign_in_days: number | null;
  external: boolean | null;
  left_days_ago: number | null;
  device_ids: string[];
  devices: string[];
  app_count: number;
  permission_count: number;
  reach_count: number;
  sensitive_reach: number;
  findings: number;
  risk_level: Severity | null;
  sources: string[];
}

export type DeviceHealth = "healthy" | "attention" | "at_risk" | "unknown";

export interface DeviceRow {
  id: string;
  label: string;
  platform: string | null;
  os_version: string | null;
  owner_id: string | null;
  owner: string | null;
  managed: boolean | null;
  disk_encrypted: boolean | null;
  firewall_enabled: boolean | null;
  antivirus_enabled: boolean | null;
  os_patch_age_days: number | null;
  days_since_boot: number | null;
  exposed_services: number[];
  compliant: boolean | null;
  last_seen: string | null;
  has_posture: boolean;
  source: string | null;
  reach_count: number;
  sensitive_reach: number;
  permission_count: number;
  findings: number;
  risk_level: Severity | null;
  health: DeviceHealth;
  sources: string[];
}

export interface AccessPlanItem {
  id: string;
  source: string;
  target: string;
  scopes: string[];
}

export interface OffboardPlan {
  node_id: string;
  label: string;
  revoke: boolean;
  already_inactive: boolean;
  edges: AccessPlanItem[];
  devices: string[];
}

export interface QuarantinePlan {
  node_id: string;
  label: string;
  edges: AccessPlanItem[];
}

export interface EntityInput {
  type: NodeType;
  label: string;
  email?: string;
  title?: string;
  department?: string;
  owner?: string;
  description?: string;
  sensitivity?: Sensitivity;
  platform?: string;
  grants?: { target: string; scopes: string[]; relationship?: string; purpose?: string }[];
}

export interface PermissionInput {
  source: string;
  target: string;
  scopes: string[];
  relationship?: string;
  purpose?: string;
}

export interface PersonalPreset {
  id: string;
  label: string;
  sensitivity: Sensitivity;
  hint: string;
}

// ================================================================== agent & scan
export interface Enrollment {
  id: string;
  label: string;
  created_at: string;
  revoked: boolean;
  last_used: string | null;
  devices: number;
}

export interface EnrollmentCreated {
  id: string;
  label: string;
  token: string;
  server: string;
  commands: { windows: string; macos_linux: string; preview: string };
}

export interface ScanResult {
  ok: boolean;
  device_id: string;
  note: string | null;
  posture: Record<string, unknown>;
}

// ================================================================== connectors
export interface ConnectorField {
  key: string;
  label: string;
  secret: boolean;
  placeholder: string;
  help: string;
  required: boolean;
  multiline: boolean;
}

export interface ConnectorCatalogItem {
  kind: string;
  title: string;
  description: string;
  docs_url: string;
  fields: ConnectorField[];
  required_permissions: string[];
  read_only: boolean;
}

export interface ConnectorRecord {
  id: string;
  kind: string;
  name: string;
  title: string;
  status: "new" | "ok" | "error";
  config: Record<string, string>;
  secrets_set: string[];
  last_sync: string | null;
  last_message: string | null;
  summary: {
    nodes_added?: number;
    nodes_updated?: number;
    nodes_removed?: number;
    edges_added?: number;
    provider_stats?: Record<string, number>;
    provider_warnings?: string[];
  };
  created_at: string;
}

export interface SyncResult {
  ok: boolean;
  connector: ConnectorRecord;
  warnings: string[];
}

// ========================================================================== AI key
export type AiProvider = "gemini" | "anthropic" | "openai";

export interface AiProviderInfo {
  id: AiProvider;
  title: string;
  default_model: string;
  key_url: string;
  hint: string;
}

export interface AiSettings {
  configured: boolean;
  source: "saved" | "environment" | "none";
  provider: AiProvider | null;
  provider_title: string | null;
  model: string | null;
  key_hint: string;
  providers: AiProviderInfo[];
}

/* a.k.k. — Adhyayan Kiran Kumar */
