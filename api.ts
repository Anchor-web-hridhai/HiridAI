import type {
  AssistantQuery,
  AssistantResponse,
  AttackRequest,
  AttackScenario,
  AttackSimulation,
  BlastRadius,
  Finding,
  GraphPayload,
  HealthResponse,
  RemediateRequest,
  RemediateResponse,
  RemediationPreview,
  Scenario,
  SimulateRequest,
  SimulationResult,
  AuditEntry,
} from "./types";
import type {
  AiProvider,
  AiSettings,
  ConnectorCatalogItem,
  ConnectorRecord,
  DeviceRow,
  EntityInput,
  Enrollment,
  EnrollmentCreated,
  ImportKind,
  ImportPreview,
  ImportResult,
  ImportTemplate,
  OffboardPlan,
  PermissionInput,
  PersonRow,
  PersonalPreset,
  QuarantinePlan,
  ScanResult,
  SetupState,
  SyncResult,
  WorkspaceKind,
  WorkspaceSummary,
} from "./workspaceTypes";

export const API_BASE = (process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:8000").replace(/\/$/, "");

export const DEMO_WORKSPACE = "meridian";
const WS_KEY = "anchor.workspace";

/** The workspace every analysis call is scoped to (persisted per browser). */
let currentWorkspace = DEMO_WORKSPACE;

export function getWorkspaceId(): string {
  return currentWorkspace;
}

export function setWorkspaceId(id: string): void {
  currentWorkspace = id;
  try {
    window.localStorage.setItem(WS_KEY, id);
  } catch {
    /* storage unavailable (private mode): the choice just will not persist */
  }
}

/** Restore the saved workspace choice. Call once on the client before the first request. */
export function restoreWorkspaceId(): string {
  try {
    const saved = window.localStorage.getItem(WS_KEY);
    if (saved) currentWorkspace = saved;
  } catch {
    /* ignore */
  }
  return currentWorkspace;
}

export class ApiError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = "ApiError";
    this.status = status;
  }
}

function scoped(path: string, ws: string | null): string {
  if (ws === null) return path;
  return `${path}${path.includes("?") ? "&" : "?"}ws=${encodeURIComponent(ws)}`;
}

async function request<T>(path: string, init?: RequestInit, ws: string | null = currentWorkspace): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`${API_BASE}${scoped(path, ws)}`, {
      ...init,
      cache: "no-store",
      // only requests with a body declare JSON; plain GETs stay "simple" and skip the CORS preflight
      headers: init?.body ? { "Content-Type": "application/json" } : undefined,
    });
  } catch {
    throw new ApiError(0, `Cannot reach the ANCHOR backend at ${API_BASE}. Is uvicorn running on port 8000?`);
  }
  if (!res.ok) {
    let detail = res.statusText;
    try {
      const body = (await res.json()) as { detail?: unknown };
      if (typeof body.detail === "string") detail = body.detail;
    } catch {
      /* non-JSON error body */
    }
    // A saved workspace that no longer exists (deleted elsewhere): fall back to the demo instead of looping on 404s.
    if (res.status === 404 && detail.startsWith("unknown workspace") && currentWorkspace !== DEMO_WORKSPACE && typeof window !== "undefined") {
      setWorkspaceId(DEMO_WORKSPACE);
      window.location.reload();
    }
    throw new ApiError(res.status, detail);
  }
  return (await res.json()) as T;
}

const post = <T>(path: string, body?: unknown, ws: string | null = currentWorkspace) =>
  request<T>(path, { method: "POST", body: body === undefined ? undefined : JSON.stringify(body) }, ws);
const patch = <T>(path: string, body: unknown) => request<T>(path, { method: "PATCH", body: JSON.stringify(body) });
const put = <T>(path: string, body: unknown, ws: string | null = null) =>
  request<T>(path, { method: "PUT", body: JSON.stringify(body) }, ws);
const del = <T>(path: string, ws: string | null = currentWorkspace) => request<T>(path, { method: "DELETE" }, ws);

const enc = encodeURIComponent;

export const api = {
  // -- analysis (workspace scoped)
  health: () => request<HealthResponse>("/api/health"),
  graph: () => request<GraphPayload>("/api/graph"),
  /** the simulated Meridian Labs graph, regardless of the active workspace (the landing page always shows the demo) */
  demoGraph: () => request<GraphPayload>("/api/graph", undefined, DEMO_WORKSPACE),
  findings: () => request<Finding[]>("/api/findings"),
  audit: () => request<AuditEntry[]>("/api/audit"),
  blastRadius: (nodeId: string) => request<BlastRadius>(`/api/blast-radius/${enc(nodeId)}`),
  scenarios: () => request<Scenario[]>("/api/scenarios"),
  simulate: (req: SimulateRequest) => post<SimulationResult>("/api/simulate", req),
  attackScenarios: () => request<AttackScenario[]>("/api/attack-scenarios"),
  simulateAttack: (req: AttackRequest) => post<AttackSimulation>("/api/attack/simulate", req),
  previewRemediation: (req: RemediateRequest) => post<RemediationPreview>("/api/actions/preview", req),
  remediate: (req: RemediateRequest) => post<RemediateResponse>("/api/actions/remediate", req),
  reset: () => post<GraphPayload>("/api/reset"),
  askAssistant: (q: AssistantQuery) => post<AssistantResponse>("/api/assistant/query", q),
  brief: () => post<AssistantResponse>("/api/analysis/brief"),

  // -- workspaces & onboarding
  workspaces: () => request<WorkspaceSummary[]>("/api/workspaces", undefined, null),
  createWorkspace: (name: string, kind: Exclude<WorkspaceKind, "demo">, ownerName?: string) =>
    post<WorkspaceSummary>("/api/workspaces", { name, kind, owner_name: ownerName }, null),
  renameWorkspace: (id: string, name: string) => request<WorkspaceSummary>(`/api/workspaces/${enc(id)}`, { method: "PATCH", body: JSON.stringify({ name }) }, null),
  deleteWorkspace: (id: string) => del<{ ok: boolean }>(`/api/workspaces/${enc(id)}`, null),
  setup: () => request<SetupState>("/api/setup"),
  personalPresets: () => request<PersonalPreset[]>("/api/personal/presets", undefined, null),
  personalQuickAdd: (presetIds: string[]) => post<{ ok: boolean; added: string[] }>("/api/personal/quick-add", { preset_ids: presetIds }),

  // -- import
  importTemplates: () => request<ImportTemplate[]>("/api/import/templates", undefined, null),
  importPreview: (kind: ImportKind, content: string, format: "csv" | "json") =>
    post<ImportPreview>("/api/import/preview", { kind, content, format }),
  importCommit: (kind: ImportKind, content: string, format: "csv" | "json") =>
    post<ImportResult>("/api/import/commit", { kind, content, format }),

  // -- people & devices
  people: () => request<PersonRow[]>("/api/people"),
  devices: () => request<DeviceRow[]>("/api/devices"),
  addEntity: (input: EntityInput) => post<{ ok: boolean; id: string }>("/api/entities", input),
  updateEntity: (id: string, body: Record<string, unknown>) => patch<{ ok: boolean }>(`/api/entities/${enc(id)}`, body),
  removeEntity: (id: string) => del<{ ok: boolean }>(`/api/entities/${enc(id)}`),
  addPermission: (input: PermissionInput) => post<{ ok: boolean; edge_id: string }>("/api/permissions", input),
  offboardPreview: (id: string, revoke: boolean) => post<OffboardPlan>(`/api/people/${enc(id)}/offboard/preview`, { revoke }),
  offboard: (id: string, revoke: boolean, reason: string) => post<{ ok: boolean }>(`/api/people/${enc(id)}/offboard`, { revoke, reason }),
  quarantinePreview: (id: string) => post<QuarantinePlan>(`/api/devices/${enc(id)}/quarantine/preview`),
  quarantine: (id: string) => post<{ ok: boolean }>(`/api/devices/${enc(id)}/quarantine`),

  // -- device agent & local scan
  enrollments: () => request<Enrollment[]>("/api/agent/enrollments"),
  createEnrollment: (label: string) => post<EnrollmentCreated>("/api/agent/enrollments", { label }),
  revokeEnrollment: (id: string) => del<{ ok: boolean }>(`/api/agent/enrollments/${enc(id)}`),
  agentDownloadUrl: () => `${API_BASE}/api/agent/download`,
  scanLocal: (user?: string) => post<ScanResult>("/api/devices/scan-local", { user }),

  // -- connectors
  connectorCatalog: () => request<ConnectorCatalogItem[]>("/api/connectors/catalog", undefined, null),
  connectors: () => request<ConnectorRecord[]>("/api/connectors"),
  testConnector: (kind: string, config: Record<string, string>) =>
    post<{ ok: boolean; message: string }>("/api/connectors/test", { kind, config }, null),
  createConnector: (kind: string, name: string, config: Record<string, string>) =>
    post<ConnectorRecord>("/api/connectors", { kind, name, config }),
  syncConnector: (id: string) => post<SyncResult>(`/api/connectors/${enc(id)}/sync`),
  deleteConnector: (id: string, removeData: boolean) => del<{ ok: boolean }>(`/api/connectors/${enc(id)}?remove_data=${removeData}`),

  // -- AI analysis key (global, stored encrypted on the server)
  aiSettings: () => request<AiSettings>("/api/settings/ai", undefined, null),
  saveAiKey: (provider: AiProvider, apiKey: string, model?: string) =>
    put<AiSettings>("/api/settings/ai", { provider, api_key: apiKey, model: model || undefined, verify: true }),
  testAiKey: (provider: AiProvider, apiKey: string, model?: string) =>
    post<{ ok: boolean; message: string }>("/api/settings/ai/test", { provider, api_key: apiKey, model: model || undefined }, null),
  clearAiKey: () => del<AiSettings>("/api/settings/ai", null),
};

// Restore the saved workspace before any component fires its first request (client only).
if (typeof window !== "undefined") restoreWorkspaceId();

// © Adhyayan Kiran Kumar
