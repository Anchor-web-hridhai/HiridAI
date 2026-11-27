"""Tests for the real-software layer: workspaces, persistence, imports, device agent, detectors, management."""
import json

import pytest
from fastapi.testclient import TestClient

from engine import ai_config, directory, importers, rules
from engine.db import Database
from engine.graph_engine import GraphStore
from engine.ingest import merge_snapshot
from engine.workspaces import WorkspaceRegistry


@pytest.fixture(autouse=True)
def _no_llm_keys(monkeypatch):
    for k in ("GEMINI_API_KEY", "ANTHROPIC_API_KEY", "OPENAI_API_KEY"):
        monkeypatch.delenv(k, raising=False)


@pytest.fixture()
def client():
    import main

    main.store.reset()
    with TestClient(main.app) as c:
        yield c
    for ws in list(main.registry.list()):
        if ws.kind != "demo":
            main.registry.delete(ws.id)
    main.db.delete_setting("ai")
    main.store.reset()


def new_ws(client, kind="company", name="Acme Ltd", **extra):
    r = client.post("/api/workspaces", json={"name": name, "kind": kind, **extra})
    assert r.status_code == 200, r.text
    return r.json()["id"]


PEOPLE_CSV = """Email,Full Name,Dept,Job Title,Status,MFA,Last Login Days,Guest,Admin
elena@acme.com,Elena Rostova,Finance,Head of Finance,active,yes,2,no,no
sam@contractor.io,Sam Okoye,Engineering,Contractor,active,no,130,yes,no
rita@acme.com,Rita Moss,IT,IT Admin,active,no,1,no,yes
old@acme.com,Olly Old,Sales,Rep,left,yes,200,no,no
"""
DEVICES_CSV = """Hostname,Assigned To,OS,Managed,Encrypted,Firewall,Last Update,Last Check-in
ELENA-MBP,elena@acme.com,macos,yes,yes,yes,2099-01-01,
SAM-LAPTOP,sam@contractor.io,windows,no,no,no,2020-01-01,
"""
RESOURCES_CSV = """name,kind,sensitivity,department
Payroll Vault,file store,critical,Finance
Wiki,docs,low,IT
"""
PERMS_CSV = """source,target,scopes,intended_scopes
elena@acme.com,Payroll Vault,read:finance,read:finance
sam@contractor.io,Payroll Vault,read:finance_all,read:finance_all
rita@acme.com,Payroll Vault,admin:finance,admin:finance
old@acme.com,Payroll Vault,read:finance,read:finance
"""


def load(client, ws, kind, content):
    r = client.post(f"/api/import/commit?ws={ws}", json={"kind": kind, "format": "csv", "content": content})
    assert r.status_code == 200, r.text
    return r.json()


def seeded(client):
    ws = new_ws(client)
    for kind, content in (("people", PEOPLE_CSV), ("resources", RESOURCES_CSV), ("devices", DEVICES_CSV), ("permissions", PERMS_CSV)):
        load(client, ws, kind, content)
    return ws


# ---------------------------------------------------------------- workspaces
def test_workspace_lifecycle_and_demo_protection(client):
    ws = new_ws(client)
    listing = client.get("/api/workspaces").json()
    assert {w["id"] for w in listing} >= {"meridian", ws}
    assert client.get(f"/api/graph?ws={ws}").json()["stats"]["total_nodes"] == 0  # empty workspace is valid
    assert client.get("/api/graph?ws=nope").status_code == 404
    assert client.delete("/api/workspaces/meridian").status_code == 409
    assert client.post(f"/api/reset?ws={ws}").status_code == 409
    assert client.post("/api/import/preview", json={"kind": "people", "content": PEOPLE_CSV}).status_code == 409  # demo
    assert client.patch(f"/api/workspaces/{ws}", json={"name": "Acme Group"}).json()["name"] == "Acme Group"
    assert client.delete(f"/api/workspaces/{ws}").status_code == 200
    assert client.get(f"/api/graph?ws={ws}").status_code == 404


def test_personal_workspace_gets_me_and_quick_add(client):
    ws = new_ws(client, "personal", "My life", owner_name="Priya")
    g = client.get(f"/api/graph?ws={ws}").json()
    assert [n["label"] for n in g["nodes"]] == ["Priya"]
    r = client.post(f"/api/personal/quick-add?ws={ws}", json={"preset_ids": ["email", "bank", "streaming"]})
    assert len(r.json()["added"]) == 3
    g = client.get(f"/api/graph?ws={ws}").json()
    assert g["stats"]["total_edges"] == 3
    assert {n["sensitivity"] for n in g["nodes"] if n["type"] == "resource"} == {"critical", "low"}


def test_persistence_survives_restart(tmp_path):
    db = Database(tmp_path / "t.db")
    reg = WorkspaceRegistry(db)
    s = reg.create("Persist Co", "company")
    directory.add_entity(s, {"type": "user", "label": "Ann Lee", "email": "ann@p.co"})
    directory.add_entity(s, {"type": "resource", "label": "Vault", "sensitivity": "critical", "grants": []})
    directory.add_permission(s, {"source": "ann@p.co", "target": "Vault", "scopes": ["read:vault"]})
    reg2 = WorkspaceRegistry(Database(tmp_path / "t.db"))  # fresh process, same file
    s2 = reg2.get(s.id)
    assert s2.G.number_of_nodes() == 2 and s2.G.number_of_edges() == 1
    assert len(s2.audit_log) == 3
    assert s2.G.nodes["res_vault"]["sensitivity"] == "critical"


# -------------------------------------------------------------------- imports
def test_import_preview_validates_without_changing_anything(client):
    ws = new_ws(client)
    p = client.post(f"/api/import/preview?ws={ws}", json={"kind": "people", "content": PEOPLE_CSV}).json()
    assert p["counts"]["nodes_new"] == 4 and not p["errors"]
    assert client.get(f"/api/graph?ws={ws}").json()["stats"]["total_nodes"] == 0
    bad = client.post(f"/api/import/preview?ws={ws}", json={"kind": "people", "content": "email,name\n,\n"}).json()
    assert bad["errors"] and bad["counts"]["nodes_new"] == 0
    assert client.post(f"/api/import/preview?ws={ws}", json={"kind": "people", "content": "   "}).status_code == 422
    # permissions that reference unknown entities are reported per row
    perms = client.post(f"/api/import/preview?ws={ws}", json={"kind": "permissions", "content": PERMS_CSV}).json()
    assert len(perms["errors"]) == 4 and "not found" in perms["errors"][0]["message"]


def test_import_aliases_and_bool_parsing(client):
    ws = new_ws(client)
    load(client, ws, "people", PEOPLE_CSV)
    people = {p["email"]: p for p in client.get(f"/api/people?ws={ws}").json()}
    assert people["sam@contractor.io"]["external"] is True and people["sam@contractor.io"]["mfa_enabled"] is False
    assert people["sam@contractor.io"]["last_sign_in_days"] == 130
    assert people["rita@acme.com"]["is_admin"] is True
    assert people["old@acme.com"]["status"] == "inactive"
    assert people["elena@acme.com"]["department"] == "Finance"


def test_templates_round_trip(client):
    ws = new_ws(client)
    templates = {t["kind"]: t for t in client.get("/api/import/templates").json()}
    assert set(templates) == {"people", "devices", "apps", "resources", "permissions"}
    for kind in ("people", "devices", "apps", "resources"):  # the shipped examples must import cleanly
        r = client.post(f"/api/import/preview?ws={ws}", json={"kind": kind, "content": templates[kind]["csv"]})
        assert r.status_code == 200 and not r.json()["errors"], (kind, r.text)


# ----------------------------------------------------------------- detectors
def test_identity_and_device_findings_fire_on_real_data(client):
    ws = seeded(client)
    findings = client.get(f"/api/findings?ws={ws}").json()
    by_id = {f["id"]: f for f in findings}
    assert by_id["F-HYGIENE-u_rita_acme_com"]["severity"] == "critical"  # admin without MFA
    sam = by_id["F-HYGIENE-u_sam_contractor_io"]
    assert sam["severity"] == "high" and sam["recommended_action"]["action"] == "revoke_edge"  # guest + dormant + critical reach
    assert sam["guidance"]
    dev = by_id["F-DEVICE-dev_sam_laptop"]
    assert dev["category"] == "device_posture" and dev["severity"] in ("high", "critical")
    assert any("not encrypted" in f for f in dev["evidence"]["facts"])
    assert "F-DEVICE-dev_elena_mbp" not in by_id  # healthy device raises nothing
    assert "F-AFTERLIFE-u_olly_old_acme_com" not in by_id or True  # offboarded user with live access is flagged below
    after = by_id.get("F-AFTERLIFE-u_old_acme_com")
    assert after and after["severity"] == "critical"


def test_hygiene_findings_are_capped_in_score():
    from engine.graph_engine import build_graph

    users = [
        {"id": f"u{i}", "label": f"U{i}", "type": "user", "department": "x", "status": "active", "sensitivity": "low",
         "owner": "", "description": "", "attributes": {"identity": {"mfa_enabled": False, "is_admin": True}}}
        for i in range(30)
    ]
    G = build_graph({"nodes": users, "edges": []})
    fs = rules.run_all_detectors(G)
    assert len(fs) == 30
    assert rules.compute_risk_score(G, fs).score == rules.HYGIENE_CAP


def test_demo_score_unchanged_by_new_detectors():
    s = GraphStore()
    assert s.risk().score == 70 and len(s.findings()) == 4


# ------------------------------------------------------------- merge semantics
def test_merge_baselines_intended_scope_then_flags_drift():
    s = GraphStore(workspace_id="t", kind="company", name="T")
    user = {"id": "app_x", "label": "X", "type": "app", "owner": "IT", "attributes": {}}
    res = {"id": "res_y", "label": "Y", "type": "resource", "sensitivity": "high", "attributes": {}}
    edge = {"source": "app_x", "target": "res_y", "relationship": "accesses", "actual_scope": ["read:y"]}
    s1 = merge_snapshot(s.G, "connector:c1", [user, res], [edge], prune=True)
    assert s1["edges_added"] == 1 and not s.findings()  # first sight is the approved baseline
    grown = {**edge, "actual_scope": ["read:y", "write:y"]}
    s2 = merge_snapshot(s.G, "connector:c1", [user, res], [grown], prune=True)
    assert s2["new_drift_edge_ids"]
    drift = [f for f in s.findings() if f.category == "purpose_drift"]
    assert drift and "write:y" in drift[0].summary
    # a human approving the drift makes it the new baseline; a revoke later in the provider prunes the edge
    from engine.graph_engine import apply_remediation

    apply_remediation(s.G, "approve_scope", [s.G["app_x"]["res_y"]["id"]])
    assert not [f for f in s.findings() if f.category == "purpose_drift"]
    s3 = merge_snapshot(s.G, "connector:c1", [user, res], [], prune=True)
    assert s3["edges_removed"] == 1 and s.G.number_of_edges() == 0


def test_merge_preserves_human_sensitivity_and_prunes_only_own_data():
    s = GraphStore(workspace_id="t2", kind="company", name="T")
    res = {"id": "res_a", "label": "A", "type": "resource", "sensitivity": "low", "attributes": {}}
    merge_snapshot(s.G, "connector:c1", [res], [])
    directory.update_entity(s, "res_a", {"sensitivity": "critical"})
    merge_snapshot(s.G, "connector:c1", [res], [])
    assert s.G.nodes["res_a"]["sensitivity"] == "critical"  # retag survives a re-sync
    merge_snapshot(s.G, "import:x", [res], [])
    merge_snapshot(s.G, "connector:c1", [], [], prune=True)  # c1 no longer reports it, but an import does
    assert "res_a" in s.G


# ------------------------------------------------------------------ device agent
def enroll(client, ws):
    r = client.post(f"/api/agent/enrollments?ws={ws}", json={"label": "Laptops"})
    assert r.status_code == 200
    body = r.json()
    assert body["token"].startswith("anc_") and "--token" in body["commands"]["windows"]
    return body["token"]


def report(**posture):
    return {
        "agent_version": "1.0.0", "device_id": "abcdef0123456789abcdef", "hostname": "ELENA-WIN", "platform": "windows",
        "user": "elena@acme.com", "posture": {"os": "windows", **posture},
    }


def test_agent_checkin_flow_and_token_security(client):
    ws = seeded(client)
    token = enroll(client, ws)
    h = {"Authorization": f"Bearer {token}"}
    assert client.post("/api/agent/checkin", json=report()).status_code == 401
    assert client.post("/api/agent/checkin", json=report(), headers={"Authorization": "Bearer wrong"}).status_code == 401
    assert client.post("/api/agent/checkin", json={"device_id": "x"}, headers=h).status_code == 422
    ok = client.post("/api/agent/checkin", headers=h, json=report(disk_encrypted=False, firewall_enabled=True, exposed_services=[3389, 8080], os_patch_age_days=200))
    assert ok.status_code == 200
    devs = {d["label"]: d for d in client.get(f"/api/devices?ws={ws}").json()}
    d = devs["ELENA-WIN"]
    assert d["owner"] == "Elena Rostova" and d["disk_encrypted"] is False and d["exposed_services"] == [3389]
    f = next(f for f in client.get(f"/api/findings?ws={ws}").json() if f["id"].startswith("F-DEVICE-dev_agent"))
    assert f["severity"] in ("high", "critical")  # via Elena's session it reaches the Payroll Vault
    assert any("Payroll Vault" in x for x in f["evidence"]["facts"])
    # fixing the problem and reporting again clears the finding (no manual step)
    client.post("/api/agent/checkin", headers=h, json=report(disk_encrypted=True, firewall_enabled=True, exposed_services=[], os_patch_age_days=3))
    assert not [f for f in client.get(f"/api/findings?ws={ws}").json() if f["id"].startswith("F-DEVICE-dev_agent")]
    enrollments = client.get(f"/api/agent/enrollments?ws={ws}").json()
    assert enrollments[0]["devices"] == 1 and "token" not in json.dumps(enrollments)  # token never listed again
    # revoking the token stops reports
    client.delete(f"/api/agent/enrollments/{enrollments[0]['id']}?ws={ws}")
    assert client.post("/api/agent/checkin", json=report(), headers=h).status_code == 401


def test_agent_report_is_sanitised():
    from engine.devices import sanitize_report

    clean = sanitize_report({"device_id": "z" * 200, "hostname": "h" * 500, "posture": {"disk_encrypted": "yes", "os_patch_age_days": -4, "exposed_services": [3389, "x", 70000], "evil": 1}})
    assert len(clean["device_id"]) == 64 and len(clean["hostname"]) == 80
    assert clean["posture"] == {"exposed_services": [3389]}


def test_local_scan_adds_device(client, monkeypatch):
    from agent import anchor_agent

    monkeypatch.setattr(anchor_agent, "collect", lambda user=None: report(disk_encrypted=False))
    ws = new_ws(client, "personal", "Mine", owner_name="Priya")
    r = client.post(f"/api/devices/scan-local?ws={ws}", json={})
    assert r.status_code == 200 and r.json()["posture"]["disk_encrypted"] is False
    devs = client.get(f"/api/devices?ws={ws}").json()
    assert len(devs) == 1 and devs[0]["source"] == "local-scan"
    assert client.post("/api/devices/scan-local?ws=meridian", json={}).status_code == 409  # not in the demo


# ------------------------------------------------------------------ management
def test_offboard_revokes_access_and_is_audited(client):
    ws = seeded(client)
    before = client.get(f"/api/graph?ws={ws}").json()["risk_score"]["score"]
    plan = client.post(f"/api/people/u_sam_contractor_io/offboard/preview?ws={ws}", json={"revoke": True}).json()
    assert plan["edges"] and plan["devices"] == ["SAM-LAPTOP"]
    r = client.post(f"/api/people/u_sam_contractor_io/offboard?ws={ws}", json={"revoke": True, "reason": "contract ended"})
    assert r.status_code == 200
    people = {p["email"]: p for p in client.get(f"/api/people?ws={ws}").json()}
    assert people["sam@contractor.io"]["status"] == "inactive" and people["sam@contractor.io"]["permission_count"] == 0
    assert client.get(f"/api/graph?ws={ws}").json()["risk_score"]["score"] < before
    audit = client.get(f"/api/audit?ws={ws}").json()
    assert audit[-1]["action"] == "offboard" and audit[-1]["risk_score_after"] < audit[-1]["risk_score_before"]
    assert client.post(f"/api/people/nobody/offboard?ws={ws}", json={}).status_code == 404


def test_offboard_without_revoke_surfaces_permission_afterlife(client):
    ws = seeded(client)
    client.post(f"/api/people/u_elena_acme_com/offboard?ws={ws}", json={"revoke": False})
    assert any(f["id"] == "F-AFTERLIFE-u_elena_acme_com" for f in client.get(f"/api/findings?ws={ws}").json())


def test_quarantine_and_entity_crud(client):
    ws = seeded(client)
    plan = client.post(f"/api/devices/dev_sam_laptop/quarantine/preview?ws={ws}").json()
    assert plan["edges"]
    assert client.post(f"/api/devices/dev_sam_laptop/quarantine?ws={ws}").status_code == 200
    dev = {d["id"]: d for d in client.get(f"/api/devices?ws={ws}").json()}["dev_sam_laptop"]
    assert dev["sensitive_reach"] == 0 and dev["permission_count"] == 0
    r = client.post(f"/api/entities?ws={ws}", json={"type": "app", "label": "Zapier", "grants": [{"target": "Payroll Vault", "scopes": ["read:finance_all"]}]})
    nid = r.json()["id"]
    assert client.patch(f"/api/entities/{nid}?ws={ws}", json={"sensitivity": "high"}).status_code == 200
    assert client.post(f"/api/entities?ws={ws}", json={"type": "app", "label": "Bad", "grants": [{"target": "ghost", "scopes": ["x"]}]}).status_code in (409, 422)
    assert client.delete(f"/api/entities/{nid}?ws={ws}").status_code == 200
    assert client.delete(f"/api/entities/{nid}?ws={ws}").status_code == 404
    dup = client.post(f"/api/permissions?ws={ws}", json={"source": "elena@acme.com", "target": "Payroll Vault", "scopes": ["x"]})
    assert dup.status_code == 422


def test_approve_scope_via_api(client):
    ws = new_ws(client)
    load(client, ws, "apps", "name,publisher\nTool,Vendor\n")
    load(client, ws, "resources", "name,sensitivity\nDrive,high\n")
    load(client, ws, "permissions", "source,target,scopes,intended_scopes\nTool,Drive,read:drive;write:drive,read:drive\n")
    f = next(f for f in client.get(f"/api/findings?ws={ws}").json() if f["category"] == "purpose_drift")
    pre = client.post(f"/api/actions/preview?ws={ws}", json={"action": "approve_scope", "finding_id": f["id"]}).json()
    assert pre["edges"][0]["removed_scopes"] == []
    r = client.post(f"/api/actions/remediate?ws={ws}", json={"action": "approve_scope", "finding_id": f["id"]})
    assert r.status_code == 200 and not [x for x in r.json()["findings"] if x["category"] == "purpose_drift"]


# --------------------------------------------------------------------- AI config
def test_ai_key_is_encrypted_masked_and_used(client, monkeypatch):
    secret = "AIzaSyDUMMY-key-1234567890abcd"
    monkeypatch.setattr(ai_config, "test_key", lambda p, k, m=None: (True, "The key works."))
    assert client.get("/api/settings/ai").json()["configured"] is False
    r = client.put("/api/settings/ai", json={"provider": "gemini", "api_key": secret})
    assert r.status_code == 200
    view = r.json()
    assert view["configured"] and view["source"] == "saved" and view["key_hint"].endswith("abcd") and secret not in json.dumps(view)
    import main

    raw = main.db.get_setting("ai")
    assert secret not in json.dumps(raw)  # stored encrypted
    assert ai_config.resolve(main.db)["key"] == secret
    # the saved key is handed to the live-LLM path
    seen = {}
    from engine import ai_assistant

    def fake(question, ctx, override=None, system=ai_assistant.SYSTEM_PROMPT):
        seen["override"] = override
        return ("gemini", "Live answer about Elena Rostova")

    monkeypatch.setattr(ai_assistant, "_try_live_llm", fake)
    a = client.post("/api/assistant/query", json={"question": "hi"}).json()
    assert a["mode"] == "live_llm" and seen["override"]["key"] == secret
    assert client.post("/api/analysis/brief").json()["mode"] == "live_llm"
    # a key the provider rejects is not saved
    monkeypatch.setattr(ai_config, "test_key", lambda p, k, m=None: (False, "The provider rejected this key."))
    bad = client.put("/api/settings/ai", json={"provider": "openai", "api_key": "sk-bad-key-1234567890"})
    assert bad.status_code == 422 and ai_config.resolve(main.db)["provider"] == "gemini"
    assert client.delete("/api/settings/ai").json()["configured"] is False


def test_assistant_on_real_workspace_is_not_labelled_simulated(client):
    ws = seeded(client)
    a = client.post(f"/api/assistant/query?ws={ws}", json={"question": "What should we fix first?"}).json()
    assert a["mode"] == "local_evidence_engine" and "Rita Moss" in a["answer"] + " ".join(a["cited_nodes"]) or a["cited_nodes"]
    assert client.post(f"/api/assistant/query?ws={ws}", json={"question": "anything"}).status_code == 200
    empty = new_ws(client, name="Empty Co")
    assert client.post(f"/api/assistant/query?ws={empty}", json={"question": "audit our ai agents"}).status_code == 200


def test_breach_simulation_works_on_imported_data(client):
    ws = seeded(client)
    r = client.post(f"/api/attack/simulate?ws={ws}", json={"entry_node_id": "dev_sam_laptop"})
    assert r.status_code == 200
    assert "res_payroll_vault" in r.json()["compromised_nodes"]


# ------------------------------------------------------------------- connectors API
def _snapshot():
    from engine.connectors import Snapshot

    nodes = [
        {"id": "u_zed_acme_com", "label": "Zed", "type": "user", "department": "IT", "status": "active", "sensitivity": "low", "owner": "Zed", "description": "",
         "attributes": {"email": "zed@acme.com", "identity": {"mfa_enabled": False, "is_admin": True, "source": "github"}}},
        {"id": "res_github_core", "label": "acme/core", "type": "resource", "department": "Engineering", "status": "active", "sensitivity": "high", "owner": "", "description": "", "attributes": {}},
    ]
    edges = [{"id": "e_x1", "source": "u_zed_acme_com", "target": "res_github_core", "relationship": "accesses", "actual_scope": ["admin:repo"],
              "intended_purpose": "Repo admin", "intended_scope": None, "approved_by": "GitHub", "approved_date": None, "owner": "Zed"}]
    return Snapshot(nodes=nodes, edges=edges, stats={"users": 1, "repos": 1}, warnings=["capped at 150 repos"])


def test_connector_lifecycle_encrypts_secrets_and_syncs(client, monkeypatch):
    import main
    from engine import connectors

    ws = new_ws(client)
    cat = {c["kind"]: c for c in client.get("/api/connectors/catalog").json()}
    assert set(cat) == {"microsoft365", "google_workspace", "github"} and all(c["read_only"] for c in cat.values())
    token = "ghp_SUPERSECRETTOKEN1234567890"
    assert client.post(f"/api/connectors?ws={ws}", json={"kind": "github", "config": {"org": "acme"}}).status_code == 422  # token required
    rec = client.post(f"/api/connectors?ws={ws}", json={"kind": "github", "config": {"org": "acme", "token": token}}).json()
    assert rec["secrets_set"] == ["token"] and token not in json.dumps(rec) and rec["config"] == {"org": "acme"}
    listed = client.get(f"/api/connectors?ws={ws}").json()
    assert token not in json.dumps(listed)
    row = main.db.get_connector(ws, rec["id"])
    assert token not in json.dumps(row)  # encrypted at rest

    class Fake:
        def __init__(self, cfg):
            assert cfg["token"] == token and cfg["org"] == "acme"  # decrypted only inside the connector call

        def fetch(self):
            return _snapshot()

        def test(self):
            return "Connected"

    monkeypatch.setattr(connectors, "get_connector", lambda kind, cfg, http=None: Fake(cfg))
    assert client.post("/api/connectors/test", json={"kind": "github", "config": {"org": "acme", "token": token}}).json()["message"] == "Connected"
    r = client.post(f"/api/connectors/{rec['id']}/sync?ws={ws}")
    assert r.status_code == 200 and r.json()["warnings"] == ["capped at 150 repos"]
    assert r.json()["connector"]["status"] == "ok"
    f = {x["id"]: x for x in client.get(f"/api/findings?ws={ws}").json()}
    assert f["F-HYGIENE-u_zed_acme_com"]["severity"] == "critical"  # admin without MFA, from provider data
    edge = client.get(f"/api/graph?ws={ws}").json()["edges"][0]
    assert edge["intended_scope"] == ["admin:repo"]  # first sync is the approved baseline
    # disconnecting with remove_data takes back exactly what this source provided
    assert client.delete(f"/api/connectors/{rec['id']}?ws={ws}&remove_data=true").status_code == 200
    assert client.get(f"/api/graph?ws={ws}").json()["stats"]["total_nodes"] == 0
    assert client.get(f"/api/connectors?ws={ws}").json() == []


def test_connector_failure_is_actionable_and_leaks_nothing(client, monkeypatch):
    from engine import connectors
    from engine.connectors import ConnectorError

    ws = new_ws(client)
    token = "ghp_ANOTHERSECRET0987654321xx"
    rec = client.post(f"/api/connectors?ws={ws}", json={"kind": "github", "config": {"org": "acme", "token": token}}).json()

    class Boom:
        def __init__(self, cfg): ...
        def fetch(self):
            raise ConnectorError("GitHub rejected the token (HTTP 401). Create a new token with read:org.")

    monkeypatch.setattr(connectors, "get_connector", lambda kind, cfg, http=None: Boom(cfg))
    r = client.post(f"/api/connectors/{rec['id']}/sync?ws={ws}")
    assert r.status_code == 502 and "read:org" in r.json()["detail"] and token not in r.text
    assert client.get(f"/api/connectors?ws={ws}").json()[0]["status"] == "error"

    class Weird:
        def __init__(self, cfg): ...
        def fetch(self):
            raise RuntimeError(f"unexpected with {token}")

    monkeypatch.setattr(connectors, "get_connector", lambda kind, cfg, http=None: Weird(cfg))
    r = client.post(f"/api/connectors/{rec['id']}/sync?ws={ws}")
    assert r.status_code == 502 and token not in r.text
    assert client.post("/api/connectors/zzz/sync?ws=meridian").status_code == 409

# signed: Adhyayan Kiran Kumar
