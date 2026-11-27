"""ANCHOR FastAPI app. Run with: uvicorn main:app --port 8000

Every analysis endpoint is scoped to a workspace with the ``ws`` query parameter (default: the Meridian Labs
demo). Real workspaces (company / personal) are persisted in SQLite; the demo is in-memory and resettable.
"""
from __future__ import annotations

import json
import os
import secrets as pysecrets
from pathlib import Path
from typing import Any, Literal, Optional

from fastapi import Depends, FastAPI, Header, HTTPException, Query, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse
from pydantic import BaseModel, Field

from engine import ai_assistant, ai_config, attack, devices as devices_mod, directory, importers, secrets as vault
from engine.db import Database, now_iso
from engine.graph_engine import GraphStore, blast_radius, graph_payload
from engine.ingest import merge_snapshot
from engine.models import (
    AssistantQuery,
    AssistantResponse,
    AttackRequest,
    AttackScenario,
    AttackSimulation,
    AuditEntry,
    BlastRadius,
    Finding,
    GraphPayload,
    ProposedEdge,
    RemediateRequest,
    RemediateResponse,
    RemediationPreview,
    SimulateRequest,
    SimulationResult,
)
from engine._credits import credit as _credit
from engine.simulator import simulate
from engine.workspaces import DEMO_ID, WorkspaceRegistry

BASE = Path(__file__).resolve().parent
ai_assistant.load_env_file(BASE / ".env")

_BY = _credit() or ""
app = FastAPI(
    title="ANCHOR - Connected Cybersecurity Intelligence",
    version="2.0.0",
    contact={"name": _BY} if _BY else None,
)
app.add_middleware(
    CORSMiddleware,
    allow_origins=[o.strip() for o in os.environ.get("ANCHOR_CORS_ORIGINS", "http://localhost:3000,http://127.0.0.1:3000").split(",") if o.strip()],
    allow_methods=["*"],
    allow_headers=["*"],
)

db = Database()
registry = WorkspaceRegistry(db)
# The demo store stays importable as ``main.store`` (tests and scripts reset it directly).
store = registry.demo


@app.middleware("http")
async def _sign_responses(request, call_next):
    """Standard authorship header on every response."""
    response = await call_next(request)
    if _BY:
        response.headers["X-Anchor-By"] = _BY
    return response


def get_store(ws: str = Query(DEMO_ID, description="workspace id")) -> GraphStore:
    try:
        return registry.get(ws)
    except KeyError:
        raise HTTPException(404, f"unknown workspace '{ws}'") from None


def require_real(s: GraphStore) -> GraphStore:
    if s.kind == "demo":
        raise HTTPException(409, "This action is not available in the demo workspace. Create your own workspace first.")
    return s


# --------------------------------------------------------------------------- health
@app.get("/api/health")
def health(s: GraphStore = Depends(get_store)) -> dict:
    return {
        "status": "ok",
        "workspace": s.id,
        "kind": s.kind,
        "environment": s.G.graph.get("organisation", {}).get("label") or s.name,
        "nodes": s.G.number_of_nodes(),
        "edges": s.G.number_of_edges(),
    }


# ----------------------------------------------------------------------- core graph
@app.get("/api/graph", response_model=GraphPayload)
def get_graph(s: GraphStore = Depends(get_store)) -> GraphPayload:
    return s.payload()


@app.get("/api/findings", response_model=list[Finding])
def get_findings(s: GraphStore = Depends(get_store)) -> list[Finding]:
    return s.findings()


@app.get("/api/audit", response_model=list[AuditEntry])
def get_audit(s: GraphStore = Depends(get_store)) -> list[AuditEntry]:
    return list(s.audit_log)


@app.get("/api/blast-radius/{node_id}", response_model=BlastRadius)
def get_blast_radius(node_id: str, s: GraphStore = Depends(get_store)) -> BlastRadius:
    if node_id not in s.G:
        raise HTTPException(404, f"unknown node '{node_id}'")
    return blast_radius(s.G, node_id)


@app.get("/api/scenarios")
def get_scenarios(s: GraphStore = Depends(get_store)) -> list[dict]:
    return s.scenarios


@app.post("/api/simulate", response_model=SimulationResult)
def post_simulate(req: SimulateRequest, s: GraphStore = Depends(get_store)) -> SimulationResult:
    if req.scenario_id:
        sc = s.scenario(req.scenario_id)
        if sc is None:
            raise HTTPException(404, f"unknown scenario '{req.scenario_id}'")
        proposal = ProposedEdge(**sc["proposal"])
    else:
        if not (req.source and req.target and req.actual_scope):
            raise HTTPException(422, "provide scenario_id, or source + target + actual_scope")
        proposal = ProposedEdge(
            source=req.source,
            target=req.target,
            relationship=req.relationship or "accesses",
            actual_scope=req.actual_scope,
            intended_purpose=req.intended_purpose or "Proposed grant under review",
        )
    try:
        return simulate(s.G, proposal, scenario_id=req.scenario_id)
    except KeyError as exc:
        raise HTTPException(404, f"unknown node {exc}") from exc
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from exc


@app.get("/api/attack-scenarios", response_model=list[AttackScenario])
def get_attack_scenarios(s: GraphStore = Depends(get_store)) -> list[AttackScenario]:
    return attack.build_scenarios(s.G, s.attack_scenarios)


@app.post("/api/attack/simulate", response_model=AttackSimulation)
def post_attack(req: AttackRequest, s: GraphStore = Depends(get_store)) -> AttackSimulation:
    """Breach simulation: what could an attacker who controls this entry point reach? Non-destructive."""
    scenario = None
    entry = req.entry_node_id
    if req.scenario_id:
        scenario = s.attack_scenario(req.scenario_id)
        if scenario is None:
            raise HTTPException(404, f"unknown attack scenario '{req.scenario_id}'")
        entry = scenario["entry_node"]
    if not entry:
        raise HTTPException(422, "provide scenario_id or entry_node_id")
    try:
        return attack.simulate_attack(s.G, entry, scenario)
    except KeyError as exc:
        raise HTTPException(404, f"unknown node {exc}") from exc
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from exc


def _resolve_edge_ids(s: GraphStore, req: RemediateRequest) -> list[str]:
    edge_ids = list(req.edge_ids or [])
    if req.edge_id:
        edge_ids.append(req.edge_id)
    if not edge_ids and req.finding_id:
        finding = next((f for f in s.findings() if f.id == req.finding_id), None)
        if finding is None or finding.recommended_action is None:
            raise HTTPException(404, f"no open finding '{req.finding_id}'")
        edge_ids = list(finding.recommended_action.edge_ids)
    if not edge_ids:
        raise HTTPException(422, "provide edge_id, edge_ids or finding_id")
    return edge_ids


@app.post("/api/actions/preview", response_model=RemediationPreview)
def post_preview(req: RemediateRequest, s: GraphStore = Depends(get_store)) -> RemediationPreview:
    """Non-destructive impact estimate shown in the confirmation dialog."""
    edge_ids = _resolve_edge_ids(s, req)
    try:
        return RemediationPreview(**s.preview_remediation(req.action, edge_ids))
    except KeyError as exc:
        raise HTTPException(404, f"unknown edge {exc}") from exc
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from exc


def _refreshed(s: GraphStore, entry: AuditEntry) -> RemediateResponse:
    findings = s.findings()
    risk = s.risk(findings)
    return RemediateResponse(
        ok=True,
        audit_entry=entry,
        audit_log=list(s.audit_log),
        graph=graph_payload(s.G, findings, risk),
        findings=findings,
        risk_score=risk,
    )


@app.post("/api/actions/remediate", response_model=RemediateResponse)
def post_remediate(req: RemediateRequest, s: GraphStore = Depends(get_store)) -> RemediateResponse:
    edge_ids = _resolve_edge_ids(s, req)
    try:
        entry, _, _ = s.remediate(req.action, edge_ids, req.finding_id)
    except KeyError as exc:
        raise HTTPException(404, f"unknown edge {exc}") from exc
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from exc
    return _refreshed(s, entry)


@app.post("/api/reset", response_model=GraphPayload)
def post_reset(s: GraphStore = Depends(get_store)) -> GraphPayload:
    if s.kind != "demo":
        raise HTTPException(409, "Only the demo workspace can be reset. Remove or re-sync sources to change a real workspace.")
    s.reset()
    return s.payload()


# ----------------------------------------------------------------------------- AI
@app.post("/api/assistant/query", response_model=AssistantResponse)
def post_assistant(q: AssistantQuery, s: GraphStore = Depends(get_store)) -> AssistantResponse:
    return ai_assistant.answer_query(s, q, ai_config.resolve(db))


BRIEF_QUESTION = "What should we fix first? Give a short executive security brief: overall posture, the top risks with evidence, and a prioritised plan."


@app.post("/api/analysis/brief", response_model=AssistantResponse)
def post_brief(s: GraphStore = Depends(get_store)) -> AssistantResponse:
    """AI security brief for the workspace (live LLM when a key is saved, otherwise the Local Evidence Engine)."""
    return ai_assistant.answer_query(s, AssistantQuery(question=BRIEF_QUESTION), ai_config.resolve(db))


class AiSettingsBody(BaseModel):
    provider: Literal["gemini", "anthropic", "openai"]
    api_key: str = Field(min_length=1, max_length=400)
    model: Optional[str] = Field(default=None, max_length=80)
    verify: bool = True


@app.get("/api/settings/ai")
def get_ai_settings() -> dict:
    return ai_config.public_view(db)


@app.put("/api/settings/ai")
def put_ai_settings(body: AiSettingsBody) -> dict:
    """Save (encrypted) the key used for analysis. With ``verify`` a real test call is made first."""
    try:
        if body.verify:
            ok, message = ai_config.test_key(body.provider, body.api_key, body.model)
            if not ok:
                raise HTTPException(422, message)
        ai_config.save(db, body.provider, body.api_key, body.model)
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from exc
    return ai_config.public_view(db)


@app.post("/api/settings/ai/test")
def test_ai_settings(body: AiSettingsBody) -> dict:
    ok, message = ai_config.test_key(body.provider, body.api_key, body.model)
    return {"ok": ok, "message": message}


@app.delete("/api/settings/ai")
def delete_ai_settings() -> dict:
    ai_config.clear(db)
    return ai_config.public_view(db)


# ------------------------------------------------------------------------ workspaces
def _workspace_summary(s: GraphStore) -> dict[str, Any]:
    findings = s.findings()
    risk = s.risk(findings)
    types: dict[str, int] = {}
    for _, d in s.G.nodes(data=True):
        types[d["type"]] = types.get(d["type"], 0) + 1
    last_sync = None
    connectors = 0
    if s.kind != "demo":
        cons = db.list_connectors(s.id)
        connectors = len(cons)
        last_sync = max((c["last_sync"] for c in cons if c["last_sync"]), default=None)
    return {
        "id": s.id, "name": s.name, "kind": s.kind,
        "nodes": s.G.number_of_nodes(), "edges": s.G.number_of_edges(), "by_type": types,
        "findings": len(findings), "risk_score": risk.score, "risk_level": risk.level,
        "connectors": connectors, "last_sync": last_sync,
    }


class WorkspaceBody(BaseModel):
    name: str = Field(min_length=1, max_length=80)
    kind: Literal["company", "personal"] = "company"
    owner_name: Optional[str] = Field(default=None, max_length=80)


@app.get("/api/workspaces")
def list_workspaces() -> list[dict]:
    return [_workspace_summary(s) for s in registry.list()]


@app.post("/api/workspaces")
def create_workspace(body: WorkspaceBody) -> dict:
    try:
        s = registry.create(body.name, body.kind, {"owner_name": body.owner_name} if body.owner_name else {})
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from exc
    if body.kind == "personal":
        me = (body.owner_name or "Me").strip() or "Me"
        directory.add_entity(s, {"type": "user", "label": me, "description": "You", "department": "Personal"})
        s.audit_log.clear()
        s.save()
    return _workspace_summary(s)


class RenameBody(BaseModel):
    name: str = Field(min_length=1, max_length=80)


@app.patch("/api/workspaces/{ws_id}")
def rename_workspace(ws_id: str, body: RenameBody) -> dict:
    if not registry.exists(ws_id):
        raise HTTPException(404, "unknown workspace")
    try:
        registry.rename(ws_id, body.name)
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from exc
    return _workspace_summary(registry.get(ws_id))


@app.delete("/api/workspaces/{ws_id}")
def delete_workspace(ws_id: str) -> dict:
    try:
        registry.delete(ws_id)
    except KeyError:
        raise HTTPException(404, "unknown workspace") from None
    except ValueError as exc:
        raise HTTPException(409, str(exc)) from exc
    return {"ok": True}


@app.get("/api/setup")
def get_setup(s: GraphStore = Depends(get_store)) -> dict:
    """Onboarding checklist computed from what the workspace actually contains."""
    by: dict[str, int] = {}
    sensitive = 0
    for _, d in s.G.nodes(data=True):
        by[d["type"]] = by.get(d["type"], 0) + 1
        if d["type"] == "resource" and d["sensitivity"] in ("high", "critical"):
            sensitive += 1
    connectors = db.list_connectors(s.id) if s.kind != "demo" else []
    enrollments = db.list_enrollments(s.id) if s.kind != "demo" else []
    ai = ai_config.public_view(db)
    steps = [
        {"id": "people", "label": "Add people" if s.kind == "company" else "Add yourself", "done": by.get("user", 0) > 0},
        {"id": "devices", "label": "Add devices", "done": by.get("device", 0) > 0},
        {"id": "apps", "label": "Connect apps", "done": by.get("app", 0) + by.get("ai_agent", 0) > 0},
        {"id": "data", "label": "Mark sensitive data", "done": sensitive > 0},
        {"id": "ai", "label": "Turn on AI analysis", "done": ai["configured"]},
    ]
    return {
        "workspace": s.id, "kind": s.kind, "empty": s.G.number_of_nodes() == 0,
        "counts": by, "sensitive_assets": sensitive, "connectors": len(connectors), "enrollments": len(enrollments),
        "ai_configured": ai["configured"], "steps": steps, "complete": all(x["done"] for x in steps),
    }


# --------------------------------------------------------------------------- import
class ImportBody(BaseModel):
    kind: Literal["people", "devices", "apps", "resources", "permissions"]
    format: Literal["csv", "json"] = "csv"
    content: str = Field(min_length=1, max_length=5_000_000)


@app.get("/api/import/templates")
def import_templates() -> list[dict]:
    return importers.template_catalog()


@app.post("/api/import/preview")
def import_preview(body: ImportBody, s: GraphStore = Depends(get_store)) -> dict:
    require_real(s)
    try:
        res = importers.build_import(body.kind, body.content, body.format, s.G)
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from exc
    res.pop("nodes")
    res.pop("edges")
    return res


@app.post("/api/import/commit")
def import_commit(body: ImportBody, s: GraphStore = Depends(get_store)) -> dict:
    require_real(s)
    try:
        res = importers.build_import(body.kind, body.content, body.format, s.G)
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from exc
    if not res["nodes"] and not res["edges"]:
        raise HTTPException(422, "nothing valid to import: " + "; ".join(e["message"] for e in res["errors"][:3]))
    summary: dict[str, Any] = {}

    def run(G) -> str:
        summary.update(merge_snapshot(G, f"import:{body.kind}", res["nodes"], res["edges"]))
        return (
            f"Imported {body.kind}: {summary['nodes_added']} new, {summary['nodes_updated']} updated"
            + (f", {summary['edges_added']} permission(s) added" if res["edges"] else "")
        )

    entry = s.mutate("import", run)
    return {"ok": True, "summary": summary, "errors": res["errors"], "warnings": res["warnings"] + summary.get("warnings", []), "audit_entry": entry}


# ------------------------------------------------------- people, devices, entities
@app.get("/api/people")
def get_people(s: GraphStore = Depends(get_store)) -> list[dict]:
    return directory.people(s)


@app.get("/api/devices")
def get_devices(s: GraphStore = Depends(get_store)) -> list[dict]:
    return directory.devices(s)


class EntityBody(BaseModel):
    type: Literal["user", "app", "ai_agent", "resource", "device"]
    label: str = Field(min_length=1, max_length=120)
    email: Optional[str] = None
    title: Optional[str] = None
    department: Optional[str] = None
    owner: Optional[str] = None
    description: Optional[str] = None
    sensitivity: Optional[Literal["low", "medium", "high", "critical"]] = None
    platform: Optional[str] = None
    grants: list[dict] = Field(default_factory=list)


@app.post("/api/entities")
def create_entity(body: EntityBody, s: GraphStore = Depends(get_store)) -> dict:
    require_real(s)
    try:
        node, entry = directory.add_entity(s, body.model_dump())
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from exc
    return {"ok": True, "id": node["id"], "audit_entry": entry}


class EntityPatch(BaseModel):
    label: Optional[str] = Field(default=None, max_length=120)
    department: Optional[str] = None
    owner: Optional[str] = None
    description: Optional[str] = None
    sensitivity: Optional[Literal["low", "medium", "high", "critical"]] = None
    status: Optional[Literal["active", "inactive"]] = None
    attributes: Optional[dict] = None


@app.patch("/api/entities/{node_id}")
def patch_entity(node_id: str, body: EntityPatch, s: GraphStore = Depends(get_store)) -> dict:
    require_real(s)
    try:
        entry = directory.update_entity(s, node_id, body.model_dump(exclude_none=True))
    except KeyError:
        raise HTTPException(404, f"unknown entity '{node_id}'") from None
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from exc
    return {"ok": True, "audit_entry": entry}


@app.delete("/api/entities/{node_id}")
def delete_entity(node_id: str, s: GraphStore = Depends(get_store)) -> dict:
    require_real(s)
    try:
        entry = directory.remove_entity(s, node_id)
    except KeyError:
        raise HTTPException(404, f"unknown entity '{node_id}'") from None
    return {"ok": True, "audit_entry": entry}


class PermissionBody(BaseModel):
    source: str
    target: str
    scopes: list[str] = Field(min_length=1)
    relationship: Optional[str] = None
    purpose: Optional[str] = None
    approved_by: Optional[str] = None


@app.post("/api/permissions")
def create_permission(body: PermissionBody, s: GraphStore = Depends(get_store)) -> dict:
    require_real(s)
    try:
        edge, entry = directory.add_permission(s, body.model_dump())
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from exc
    return {"ok": True, "edge_id": edge["id"], "audit_entry": entry}


class OffboardBody(BaseModel):
    revoke: bool = True
    reason: str = ""


@app.post("/api/people/{node_id}/offboard/preview")
def offboard_preview(node_id: str, body: OffboardBody, s: GraphStore = Depends(get_store)) -> dict:
    require_real(s)
    try:
        return directory.offboard_plan(s, node_id, body.revoke)
    except KeyError:
        raise HTTPException(404, f"unknown person '{node_id}'") from None


@app.post("/api/people/{node_id}/offboard")
def offboard_person(node_id: str, body: OffboardBody, s: GraphStore = Depends(get_store)) -> dict:
    require_real(s)
    try:
        entry = directory.offboard(s, node_id, body.revoke, body.reason)
    except KeyError:
        raise HTTPException(404, f"unknown person '{node_id}'") from None
    return {"ok": True, "audit_entry": entry}


@app.post("/api/devices/{node_id}/quarantine/preview")
def quarantine_preview(node_id: str, s: GraphStore = Depends(get_store)) -> dict:
    require_real(s)
    try:
        return directory.quarantine_plan(s, node_id)
    except KeyError:
        raise HTTPException(404, f"unknown device '{node_id}'") from None


@app.post("/api/devices/{node_id}/quarantine")
def quarantine_device(node_id: str, s: GraphStore = Depends(get_store)) -> dict:
    require_real(s)
    try:
        entry = directory.quarantine(s, node_id)
    except KeyError:
        raise HTTPException(404, f"unknown device '{node_id}'") from None
    return {"ok": True, "audit_entry": entry}


# Quick-add presets so an individual can model their own digital life in a few clicks.
PERSONAL_PRESETS: list[dict[str, str]] = [
    {"id": "email", "label": "Primary email", "sensitivity": "critical", "hint": "Resets every other password"},
    {"id": "bank", "label": "Online banking", "sensitivity": "critical", "hint": "Money and identity"},
    {"id": "passwords", "label": "Password manager", "sensitivity": "critical", "hint": "Holds all your logins"},
    {"id": "cloud", "label": "Cloud storage (photos, documents)", "sensitivity": "high", "hint": "Drive / iCloud / OneDrive"},
    {"id": "work", "label": "Work account", "sensitivity": "high", "hint": "Employer data"},
    {"id": "social", "label": "Social media", "sensitivity": "medium", "hint": "Reputation and contacts"},
    {"id": "shopping", "label": "Shopping & payments", "sensitivity": "medium", "hint": "Saved cards"},
    {"id": "streaming", "label": "Streaming & games", "sensitivity": "low", "hint": "Low impact"},
]


@app.get("/api/personal/presets")
def personal_presets() -> list[dict]:
    return PERSONAL_PRESETS


class QuickAddBody(BaseModel):
    preset_ids: list[str] = Field(min_length=1)


@app.post("/api/personal/quick-add")
def personal_quick_add(body: QuickAddBody, s: GraphStore = Depends(get_store)) -> dict:
    require_real(s)
    me = next((n for n, d in s.G.nodes(data=True) if d["type"] == "user"), None)
    if me is None:
        raise HTTPException(409, "this workspace has no person to attach accounts to")
    added = []
    for p in PERSONAL_PRESETS:
        if p["id"] not in body.preset_ids:
            continue
        try:
            node, _ = directory.add_entity(
                s,
                {
                    "type": "resource", "label": p["label"], "sensitivity": p["sensitivity"], "department": "Personal",
                    "description": p["hint"], "owner": s.G.nodes[me]["label"],
                    "grants": [],
                },
            )
        except ValueError:
            continue
        directory.add_permission(s, {"source": me, "target": node["id"], "scopes": ["admin:account"], "relationship": "owns", "purpose": "You own this account"})
        added.append(node["id"])
    return {"ok": True, "added": added}


# ----------------------------------------------------------------- device agent
class EnrollBody(BaseModel):
    label: str = Field(default="Company devices", min_length=1, max_length=80)


@app.get("/api/agent/enrollments")
def list_enrollments(s: GraphStore = Depends(get_store)) -> list[dict]:
    require_real(s)
    return db.list_enrollments(s.id)


@app.post("/api/agent/enrollments")
def create_enrollment(body: EnrollBody, request: Request, s: GraphStore = Depends(get_store)) -> dict:
    """Create an enrolment token. The token is shown ONCE; only its hash is stored."""
    require_real(s)
    token = "anc_" + pysecrets.token_urlsafe(24)
    enrollment_id = "en_" + pysecrets.token_hex(4)
    db.add_enrollment(s.id, enrollment_id, token, body.label)
    server = str(request.base_url).rstrip("/")
    return {
        "id": enrollment_id, "label": body.label, "token": token, "server": server,
        "commands": {
            "windows": f'python anchor_agent.py --server {server} --token {token} --user you@company.com --interval 3600',
            "macos_linux": f"python3 anchor_agent.py --server {server} --token {token} --user you@company.com --interval 3600",
            "preview": "python anchor_agent.py --print",
        },
    }


@app.delete("/api/agent/enrollments/{enrollment_id}")
def revoke_enrollment(enrollment_id: str, s: GraphStore = Depends(get_store)) -> dict:
    require_real(s)
    if not db.revoke_enrollment(s.id, enrollment_id):
        raise HTTPException(404, "unknown enrolment")
    return {"ok": True}


@app.get("/api/agent/download")
def download_agent() -> FileResponse:
    return FileResponse(BASE / "agent" / "anchor_agent.py", media_type="text/x-python", filename="anchor_agent.py")


@app.post("/api/agent/checkin")
def agent_checkin(report: dict, authorization: Optional[str] = Header(default=None)) -> dict:
    """Called by the device agent. Authenticated by enrolment token (workspace is derived from it)."""
    token = (authorization or "").removeprefix("Bearer ").strip()
    enrol = db.find_enrollment(token) if token else None
    if not enrol:
        raise HTTPException(401, "invalid or revoked enrolment token")
    s = registry.get(enrol["workspace_id"]) if registry.exists(enrol["workspace_id"]) else None
    if s is None:
        raise HTTPException(401, "workspace no longer exists")
    try:
        clean = devices_mod.sanitize_report(report)
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from exc
    with s._lock:  # noqa: SLF001 - routine telemetry: no audit entry per check-in
        nodes, edges, note = devices_mod.device_from_report(s.G, clean, managed=True, source="agent")
        merge_snapshot(s.G, f"agent:{enrol['id']}", nodes, edges)
        s.save()
        count = sum(1 for _, d in s.G.nodes(data=True) if f"agent:{enrol['id']}" in d.get("attributes", {}).get("sources", []))
    db.touch_enrollment(enrol["id"], count)
    return {"ok": True, "device_id": nodes[0]["id"], "message": f"{clean['hostname']} reported" + (f" ({note})" if note else "")}


class ScanBody(BaseModel):
    user: Optional[str] = None


@app.post("/api/devices/scan-local")
def scan_local_device(body: ScanBody, request: Request, s: GraphStore = Depends(get_store)) -> dict:
    """Scan the computer that is running ANCHOR (loopback requests only) and add it as a device."""
    require_real(s)
    host = request.client.host if request.client else ""
    if host not in ("127.0.0.1", "::1", "localhost", "testclient"):
        raise HTTPException(403, "Local scan only works from the computer running ANCHOR. Install the agent on other devices instead.")
    from agent import anchor_agent

    user = body.user
    if not user:
        users = [n for n, d in s.G.nodes(data=True) if d["type"] == "user"]
        if len(users) == 1 and s.kind == "personal":
            user = users[0]
    try:
        clean = devices_mod.sanitize_report(anchor_agent.collect(user))
    except ValueError as exc:
        raise HTTPException(500, f"scan failed: {exc}") from exc
    summary: dict[str, Any] = {}
    box: dict[str, Any] = {}

    def run(G) -> str:
        nodes, edges, note = devices_mod.device_from_report(G, clean, managed=True, source="local-scan")
        summary.update(merge_snapshot(G, "scan:local", nodes, edges))
        box["id"] = nodes[0]["id"]
        box["note"] = note
        return f"Scanned this computer ({clean['hostname']})"

    entry = s.mutate("scan_device", run)
    return {"ok": True, "device_id": box["id"], "note": box["note"], "posture": clean["posture"], "audit_entry": entry}


# --------------------------------------------------------------------- connectors
def _public_connector(rec: dict, catalog: dict[str, dict]) -> dict:
    fields = {f["key"]: f for f in catalog.get(rec["kind"], {}).get("fields", [])}
    secret_keys: list[str] = []
    if rec["secrets_enc"]:
        try:
            secret_keys = sorted(json.loads(vault.decrypt(rec["secrets_enc"])).keys())
        except (ValueError, json.JSONDecodeError):
            secret_keys = []
    return {
        "id": rec["id"], "kind": rec["kind"], "name": rec["name"], "status": rec["status"],
        "title": catalog.get(rec["kind"], {}).get("title", rec["kind"]),
        "config": {k: v for k, v in rec["config"].items() if not fields.get(k, {}).get("secret")},
        "secrets_set": secret_keys, "last_sync": rec["last_sync"], "last_message": rec["last_message"],
        "summary": rec["summary"], "created_at": rec["created_at"],
    }


def _catalog() -> dict[str, dict]:
    from engine import connectors

    return {c["kind"]: c for c in connectors.catalog()}


def _split_config(kind: str, values: dict[str, str]) -> tuple[dict[str, str], dict[str, str]]:
    cat = _catalog().get(kind)
    if cat is None:
        raise HTTPException(404, f"unknown connector '{kind}'")
    plain: dict[str, str] = {}
    secret: dict[str, str] = {}
    for f in cat["fields"]:
        v = str(values.get(f["key"], "") or "").strip()
        if not v:
            if f.get("required", True):
                raise HTTPException(422, f"'{f['label']}' is required")
            continue
        (secret if f.get("secret") else plain)[f["key"]] = v
    return plain, secret


def _load_connector(rec: dict):
    from engine import connectors

    secrets_json = json.loads(vault.decrypt(rec["secrets_enc"])) if rec["secrets_enc"] else {}
    return connectors.get_connector(rec["kind"], {**rec["config"], **secrets_json})


@app.get("/api/connectors/catalog")
def connector_catalog() -> list[dict]:
    from engine import connectors

    return connectors.catalog()


@app.get("/api/connectors")
def list_connectors(s: GraphStore = Depends(get_store)) -> list[dict]:
    require_real(s)
    cat = _catalog()
    return [_public_connector(r, cat) for r in db.list_connectors(s.id)]


class ConnectorBody(BaseModel):
    kind: str
    name: Optional[str] = Field(default=None, max_length=80)
    config: dict[str, str] = Field(default_factory=dict)


def _connector_error(exc: Exception) -> HTTPException:
    from engine.connectors import ConnectorError

    if isinstance(exc, ConnectorError):
        return HTTPException(502, str(exc))
    return HTTPException(502, "The connector failed unexpectedly. Check the credentials and permissions, then try again.")


@app.post("/api/connectors/test")
def test_connector(body: ConnectorBody) -> dict:
    """Try credentials with one real API call, without saving anything."""
    from engine import connectors

    plain, secret = _split_config(body.kind, body.config)
    try:
        message = connectors.get_connector(body.kind, {**plain, **secret}).test()
    except Exception as exc:  # noqa: BLE001
        raise _connector_error(exc) from exc
    return {"ok": True, "message": message}


@app.post("/api/connectors")
def create_connector(body: ConnectorBody, s: GraphStore = Depends(get_store)) -> dict:
    require_real(s)
    plain, secret = _split_config(body.kind, body.config)
    cat = _catalog()[body.kind]
    rec = {
        "id": "cn_" + pysecrets.token_hex(4), "workspace_id": s.id, "kind": body.kind,
        "name": (body.name or cat["title"]).strip(), "config": plain,
        "secrets_enc": vault.encrypt(json.dumps(secret)) if secret else "", "status": "new",
        "last_sync": None, "last_message": None, "summary": {}, "created_at": now_iso(),
    }
    db.put_connector(rec)
    return _public_connector(rec, _catalog())


@app.post("/api/connectors/{connector_id}/sync")
def sync_connector(connector_id: str, s: GraphStore = Depends(get_store)) -> dict:
    """Pull the provider's current state and merge it into the workspace (read-only against the provider)."""
    require_real(s)
    rec = db.get_connector(s.id, connector_id)
    if rec is None:
        raise HTTPException(404, "unknown connector")
    try:
        snapshot = _load_connector(rec).fetch()
    except Exception as exc:  # noqa: BLE001
        http = _connector_error(exc)
        rec.update(status="error", last_message=http.detail)
        db.put_connector(rec)
        raise http from exc
    tag = f"connector:{rec['id']}"
    summary: dict[str, Any] = {}

    def run(G) -> str:
        summary.update(merge_snapshot(G, tag, snapshot.nodes, snapshot.edges, prune=True))
        return (
            f"Synced {rec['name']}: {summary['nodes_added']} new, {summary['nodes_updated']} updated, "
            f"{summary['nodes_removed']} removed; {summary['edges_added']} permission(s) added"
        )

    entry = s.mutate("sync", run)
    message = entry.detail
    rec.update(
        status="ok", last_sync=now_iso(), last_message=message,
        summary={**summary, "provider_stats": snapshot.stats, "provider_warnings": snapshot.warnings},
    )
    db.put_connector(rec)
    return {"ok": True, "connector": _public_connector(rec, _catalog()), "audit_entry": entry, "warnings": snapshot.warnings}


@app.delete("/api/connectors/{connector_id}")
def delete_connector(connector_id: str, remove_data: bool = False, s: GraphStore = Depends(get_store)) -> dict:
    """Disconnect a source. With ``remove_data`` also removes the entities only this source provided."""
    require_real(s)
    rec = db.get_connector(s.id, connector_id)
    if rec is None:
        raise HTTPException(404, "unknown connector")
    if remove_data:
        tag = f"connector:{rec['id']}"
        s.mutate("disconnect", lambda G: f"Disconnected {rec['name']}" + _drop_source(G, tag))
    db.delete_connector(s.id, connector_id)
    return {"ok": True}


def _drop_source(G, tag: str) -> str:
    removed = merge_snapshot(G, tag, [], [], prune=True)
    return f"; removed {removed['nodes_removed']} entities and {removed['edges_removed']} permissions it provided"

# © Adhyayan Kiran Kumar
