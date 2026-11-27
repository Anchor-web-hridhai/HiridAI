"""Phase 1 verification gate for the ANCHOR backend.

Run with:  python -m pytest -q        (or)        python test_engine.py
"""
from __future__ import annotations

import copy
import urllib.request

import networkx as nx
import pytest
from fastapi.testclient import TestClient

from engine import ai_assistant, rules
from engine.graph_engine import GraphStore, blast_radius, effective_view
from engine.models import AssistantQuery, ProposedEdge
from engine.simulator import simulate


# ----------------------------------------------------------------------- fixtures
@pytest.fixture(autouse=True)
def _no_llm_keys(monkeypatch):
    for k in ("GEMINI_API_KEY", "ANTHROPIC_API_KEY", "OPENAI_API_KEY"):
        monkeypatch.delenv(k, raising=False)


@pytest.fixture()
def store() -> GraphStore:
    return GraphStore()


def snapshot(G: nx.DiGraph) -> dict:
    return {
        "nodes": {n: copy.deepcopy(dict(d)) for n, d in G.nodes(data=True)},
        "edges": {(u, v): copy.deepcopy(dict(d)) for u, v, d in G.edges(data=True)},
    }


def preset(store: GraphStore, scenario_id: str) -> ProposedEdge:
    return ProposedEdge(**store.scenario(scenario_id)["proposal"])


def by_id(findings, fid):
    return next((f for f in findings if f.id == fid), None)


# ---------------------------------------------------------------------- dataset
def test_dataset_shape(store):
    G = store.G
    types = {}
    for _, d in G.nodes(data=True):
        types[d["type"]] = types.get(d["type"], 0) + 1
    assert types["user"] == 5 and types["ai_agent"] == 2 and types["device"] == 2
    assert types["app"] >= 4 and types["resource"] == 5
    assert G.number_of_nodes() >= 18 and G.number_of_edges() >= 24
    for _, _, e in G.edges(data=True):
        for field in ("id", "relationship", "intended_purpose", "intended_scope", "actual_scope",
                      "approved_by", "approved_date", "owner"):
            assert field in e
    assert G.nodes["u_maya"]["status"] == "inactive"
    assert len(store.scenarios) == 3


# ---------------------------------------------------------------------- detectors
def test_permission_afterlife_fires(store):
    fs = rules.detect_permission_afterlife(store.G)
    maya = by_id(fs, "F-AFTERLIFE-u_maya")
    tablet = by_id(fs, "F-AFTERLIFE-dev_maya_tablet")
    assert maya and tablet
    assert maya.severity == "critical"
    assert "e_maya_shared" in maya.evidence.edge_ids
    assert maya.evidence.paths and maya.evidence.facts
    assert "e_tablet_quicknotes" in tablet.evidence.edge_ids
    assert "app_quicknotes" in tablet.evidence.node_ids
    # managed, compliant laptop and active users are NOT flagged
    assert by_id(fs, "F-AFTERLIFE-dev_marcus_laptop") is None
    assert len(fs) == 2


def test_purpose_drift_fires(store):
    fs = rules.detect_purpose_drift(store.G)
    assert len(fs) == 1
    f = fs[0]
    assert f.id == "F-DRIFT-e_quicknotes_shared"
    assert f.severity == "high"
    assert f.subject_node_id == "app_quicknotes"
    assert f.evidence.edge_ids == ["e_quicknotes_shared"]
    joined = " ".join(f.evidence.facts)
    assert "read:drive_all" in joined and "export:files" in joined
    reached = {c.target for c in f.evidence.paths}
    assert "res_finance_vault" in reached
    assert f.recommended_action.action == "tighten_scope"


def test_ai_agent_exposure_fires(store):
    fs = rules.detect_ai_agent_exposure(store.G)
    assert [f.subject_node_id for f in fs] == ["agent_support"]  # agent_ops reaches nothing sensitive yet
    f = fs[0]
    assert f.severity == "high" and f.observation == "theoretical_reachability"
    targets = {c.target for c in f.evidence.paths}
    assert {"res_shared_drive", "res_finance_vault", "res_pii_db"} <= targets
    chains = [c.nodes for c in f.evidence.paths]
    assert ["agent_support", "res_shared_drive", "res_finance_vault"] in chains
    assert ["agent_support", "res_shared_drive", "app_helpdesk_sync", "res_pii_db"] in chains
    assert all(c.hops <= 4 for c in f.evidence.paths)


def test_risk_score_deterministic_and_bounded(store):
    a = store.risk()
    b = GraphStore().risk()
    assert a.score == b.score
    assert 0 < a.score <= 100
    assert a.level in ("critical", "high", "medium", "low")
    findings = store.findings()
    assert [f.severity for f in findings] == sorted((f.severity for f in findings),
                                                    key=lambda s: ["critical", "high", "medium", "low"].index(s))


# --------------------------------------------------------------------- simulator
def test_meetingbot_simulation_high_risk_and_non_destructive(store):
    before = snapshot(store.G)
    before_score = store.risk().score
    result = simulate(store.G, preset(store, "sc_meetingbot_shared_drive"), "sc_meetingbot_shared_drive")

    assert result.risk_score_after > result.risk_score_before == before_score
    assert result.risk_delta == result.risk_score_after - result.risk_score_before > 0
    newly = {n.id for n in result.newly_exposed_nodes}
    assert {"res_finance_vault", "res_pii_db", "res_shared_drive"} <= newly
    assert result.verdict == "HIGH_RISK_BLOCK"
    chains = [c.nodes for c in result.new_exposure_paths]
    assert ["app_meetingbot", "res_shared_drive", "res_finance_vault"] in chains
    assert ["app_meetingbot", "res_shared_drive", "app_helpdesk_sync", "res_pii_db"] in chains
    assert all("simulated" in p.label.lower() for p in result.evidence_summary)
    assert result.before_reachable_sensitive == []
    # live graph untouched
    assert snapshot(store.G) == before
    assert not store.G.has_edge("app_meetingbot", "res_shared_drive")
    assert store.risk().score == before_score


def test_agent_ops_simulation_expands_blast_radius(store):
    result = simulate(store.G, preset(store, "sc_agentops_repo_admin"))
    newly = {n.id for n in result.newly_exposed_nodes}
    assert {"res_eng_repo", "res_pii_db"} <= newly
    assert result.verdict == "HIGH_RISK_BLOCK"
    assert "F-AIGUARD-agent_ops" in result.new_finding_ids
    assert result.risk_delta > 0
    assert "agent_ops" in {c.origin for c in result.new_exposure_paths}


def test_designflow_simulation_is_safe(store):
    result = simulate(store.G, preset(store, "sc_designflow_brand_assets"))
    assert result.verdict == "LOW_RISK_SAFE"
    assert result.newly_exposed_nodes == [] and result.new_exposure_paths == []
    assert result.risk_delta == 0 and result.new_finding_ids == []


def test_custom_simulation_and_errors(store):
    ok = simulate(store.G, ProposedEdge(source="u_devon", target="res_finance_vault", actual_scope=["read:finance"]))
    assert "res_finance_vault" in {n.id for n in ok.newly_exposed_nodes}
    with pytest.raises(KeyError):
        simulate(store.G, ProposedEdge(source="nope", target="res_pii_db", actual_scope=["read:x"]))
    with pytest.raises(ValueError):
        simulate(store.G, ProposedEdge(source="u_devon", target="u_devon", actual_scope=["read:x"]))


def test_extending_existing_grant_merges_scope_in_clone_only(store):
    prop = ProposedEdge(source="u_devon", target="res_marketing_assets", actual_scope=["admin:brand_assets"])
    before = snapshot(store.G)
    result = simulate(store.G, prop)
    assert result.merged_into_existing_edge and result.proposed_edge_id == "e_devon_marketing"
    assert snapshot(store.G) == before


# ----------------------------------------------------------------- breach simulation
from engine import attack as attack_engine  # noqa: E402


def run_attack(store, scenario_id):
    sc = store.attack_scenario(scenario_id)
    return attack_engine.simulate_attack(store.G, sc["entry_node"], sc)


def test_stolen_ipad_attack_chain(store):
    before = snapshot(store.G)
    r = run_attack(store, "atk_stolen_ipad")
    assert snapshot(store.G) == before  # non-destructive
    assert r.severity == "critical" and r.entry.id == "dev_maya_tablet"
    assert {"res_shared_drive", "res_finance_vault", "res_pii_db"} <= {s.id for s in r.sensitive_reached}
    # story: entry, then the nearest critical asset (finance) in 3 hops
    assert [s.to_id for s in r.steps] == ["dev_maya_tablet", "app_quicknotes", "res_shared_drive", "res_finance_vault"]
    entry, hop1, hop2, hop3 = r.steps
    assert entry.status == "entry" and entry.tactic == "initial_access"
    assert hop1.status == "abuse" and any("unmanaged" in x for x in hop1.reasons)
    assert hop2.status == "abuse" and {"read:drive_all", "export:files"} <= set(hop2.drifted_scopes)
    assert "copy data out of the organisation" in hop2.capabilities
    assert hop3.status == "inherited" and hop3.tactic == "collection"
    assert r.stats.abuse_hops == 2 and r.stats.hops_to_first_sensitive == 2


def test_attack_choke_points_really_cut_access(store):
    r = run_attack(store, "atk_stolen_ipad")
    assert r.choke_points
    top = r.choke_points[0]
    assert len(top.cuts) == 3 and top.remaining_sensitive == 0
    drift = next(c for c in r.choke_points if c.edge_id == "e_quicknotes_shared")
    assert drift.action == "tighten_scope"
    # prove it: applying the suggested fix to a copy really removes that reach
    G2 = copy.deepcopy(store.G)
    from engine.graph_engine import apply_remediation

    apply_remediation(G2, drift.action, [drift.edge_id])
    after = attack_engine.simulate_attack(G2, "dev_maya_tablet")
    assert not after.sensitive_reached


def test_prompt_injected_agent_exceeds_its_boundary(store):
    r = run_attack(store, "atk_prompt_injection")
    assert r.severity == "critical"
    reasons = " ".join(" ".join(s.reasons) for s in r.steps)
    assert "should only" in reasons and "public help docs" in reasons
    assert r.stats.abuse_hops >= 1


def test_vendor_breach_and_returning_contractor(store):
    v = run_attack(store, "atk_vendor_breach")
    assert v.steps[1].drifted_scopes and v.severity == "critical"
    m = run_attack(store, "atk_returning_contractor")
    assert any("offboarded" in x for s in m.steps for x in s.reasons)


def test_low_exposure_entry_is_not_alarmist(store):
    r = attack_engine.simulate_attack(store.G, "u_devon")
    assert r.severity == "medium" and not r.sensitive_reached and r.paths == []
    assert len(r.steps) == 1 and r.choke_points == []
    leaf = attack_engine.simulate_attack(store.G, "app_designflow")
    assert leaf.severity == "low" and "cannot move" in leaf.headline


def test_attack_rejects_bad_entries(store):
    with pytest.raises(KeyError):
        attack_engine.simulate_attack(store.G, "ghost")
    with pytest.raises(ValueError):
        attack_engine.simulate_attack(store.G, "res_pii_db")
    assert len(attack_engine.build_scenarios(store.G, store.attack_scenarios)) == 5


# ------------------------------------------------------------------ blast radius
def test_blast_radius(store):
    br = blast_radius(store.G, "u_maya")
    ids = {r.id for r in br.reachable_nodes}
    assert {"res_shared_drive", "res_finance_vault", "res_pii_db", "app_quicknotes"} <= ids
    assert br.critical_paths and all(
        store.G.nodes[p.target]["sensitivity"] in ("high", "critical") for p in br.critical_paths
    )
    assert br.reachable_edge_ids
    assert blast_radius(store.G, "res_marketing_assets").reachable_nodes == []
    with pytest.raises(KeyError):
        blast_radius(store.G, "ghost")


# ------------------------------------------------------------------- remediation
def test_remediate_revoke_reduces_findings_and_score_then_reset(store):
    n_before, score_before = len(store.findings()), store.risk().score
    entry, findings, risk = store.remediate("revoke_edge", ["e_maya_shared", "e_maya_tablet"], "F-AFTERLIFE-u_maya")
    assert len(findings) < n_before
    assert by_id(findings, "F-AFTERLIFE-u_maya") is None
    assert risk.score < score_before
    assert entry.risk_score_before == score_before and entry.risk_score_after == risk.score
    assert not store.G.has_edge("u_maya", "res_shared_drive")
    assert len(store.audit_log) == 1

    store.reset()
    assert store.G.has_edge("u_maya", "res_shared_drive")
    assert len(store.findings()) == n_before and store.risk().score == score_before
    assert store.audit_log == []


def test_remediate_tighten_scope_closes_drift_and_blast_radius(store):
    score_before = store.risk().score
    assert "res_finance_vault" in {r.id for r in blast_radius(store.G, "app_quicknotes").reachable_nodes}
    _, findings, risk = store.remediate("tighten_scope", ["e_quicknotes_shared"])
    assert by_id(findings, "F-DRIFT-e_quicknotes_shared") is None
    assert store.G["app_quicknotes"]["res_shared_drive"]["actual_scope"] == ["read:calendar"]
    assert risk.score < score_before
    assert blast_radius(store.G, "app_quicknotes").reachable_nodes == []
    # the edge still exists but no longer opens a data path
    assert not effective_view(store.G).has_edge("app_quicknotes", "res_shared_drive")


def test_preview_is_non_destructive_and_matches_the_real_outcome(store):
    before = snapshot(store.G)
    score_before, n_before = store.risk().score, len(store.findings())
    p = store.preview_remediation("revoke_edge", ["e_maya_shared", "e_maya_tablet"])
    assert snapshot(store.G) == before and store.audit_log == []
    assert p["risk_score_before"] == score_before and p["findings_before"] == n_before
    assert p["risk_delta"] < 0 and "F-AFTERLIFE-u_maya" in p["resolved_finding_ids"]
    assert {e["id"] for e in p["edges"]} == {"e_maya_shared", "e_maya_tablet"}
    # the preview must predict exactly what the real remediation then does
    _, findings, risk = store.remediate("revoke_edge", ["e_maya_shared", "e_maya_tablet"])
    assert risk.score == p["risk_score_after"] and len(findings) == p["findings_after"]

    tight = GraphStore().preview_remediation("tighten_scope", ["e_quicknotes_shared"])
    assert tight["edges"][0]["removed_scopes"] == ["export:files", "read:drive_all"]
    assert tight["risk_delta"] < 0
    with pytest.raises(KeyError):
        store.preview_remediation("revoke_edge", ["nope"])


def test_remediate_unknown_edge(store):
    with pytest.raises(KeyError):
        store.remediate("revoke_edge", ["no_such_edge"])


def test_fixing_everything_reaches_a_clean_state(store):
    store.remediate("revoke_edge", ["e_maya_shared", "e_maya_tablet", "e_tablet_quicknotes"])
    store.remediate("tighten_scope", ["e_quicknotes_shared"])
    store.remediate("revoke_edge", ["e_support_shared"])
    assert store.findings() == []
    assert store.risk().score < 25


# ------------------------------------------------------------------------- AI
QUESTIONS = [
    "Why is this simulation risky?",
    "What should we fix first?",
    "Audit our AI agents",
    "Explain Maya Lin's lingering access",
]


@pytest.mark.parametrize("question", QUESTIONS)
def test_assistant_offline_is_structured_and_cited(store, question):
    sim = simulate(store.G, preset(store, "sc_meetingbot_shared_drive"), "sc_meetingbot_shared_drive")
    resp = ai_assistant.answer_query(
        store, AssistantQuery(question=question, simulation_result=sim.model_dump())
    )
    assert resp.mode == "local_evidence_engine" and resp.mode_label == "Local Evidence Engine"
    assert resp.answer and "safeguards" in resp.answer.lower()
    assert resp.cited_nodes, "answer must cite graph entities"
    assert all(n in store.G for n in resp.cited_nodes)
    live_edge_ids = {d["id"] for _, _, d in store.G.edges(data=True)}
    # cited edges are live edges, or the simulation's proposed (not yet live) edge
    assert all(e in live_edge_ids or e.startswith("sim_") for e in resp.cited_edges)


def test_assistant_simulation_answer_cites_paths(store):
    sim = simulate(store.G, preset(store, "sc_meetingbot_shared_drive"), "sc_meetingbot_shared_drive")
    resp = ai_assistant.answer_query(
        store, AssistantQuery(question="Why is this simulation risky?", simulation_result=sim.model_dump())
    )
    assert "Simulated Outcome" in resp.answer and "Theoretical Reachability" in resp.answer
    assert "MeetingBot AI [app_meetingbot] -> Shared Operations Drive [res_shared_drive] -> Q4 Payroll & Finance Vault" in resp.answer
    assert {"app_meetingbot", "res_finance_vault", "res_pii_db"} <= set(resp.cited_nodes)
    assert "preview" in resp.answer.lower()


def test_assistant_selected_edge_and_node(store):
    e = ai_assistant.answer_query(store, AssistantQuery(question="Explain this", selected_edge_id="e_quicknotes_shared"))
    assert "read:drive_all" in e.answer and "Purpose Drift" in e.answer
    assert "e_quicknotes_shared" in e.cited_edges and "app_quicknotes" in e.cited_nodes
    n = ai_assistant.answer_query(store, AssistantQuery(question="Explain this", selected_node_id="u_maya"))
    assert "Maya Lin" in n.answer and "u_maya" in n.cited_nodes


def test_assistant_inspector_questions_route_to_selected_entity(store):
    n = ai_assistant.answer_query(
        store, AssistantQuery(question="Explain the access and risk of AutoOps Deploy Agent.", selected_node_id="agent_ops")
    )
    assert "AutoOps Deploy Agent [agent_ops]" in n.answer and "Permissions it holds" in n.answer
    e = ai_assistant.answer_query(
        store, AssistantQuery(question="Explain the Permission Passport e_maya_shared.", selected_edge_id="e_maya_shared")
    )
    assert "Permission Passport e_maya_shared" in e.answer and "Permission Afterlife" in e.answer


def test_assistant_explains_a_named_finding(store):
    r = ai_assistant.answer_query(store, AssistantQuery(question="Explain finding F-DRIFT-e_quicknotes_shared"))
    assert "Purpose Drift" in r.answer and "read:drive_all" in r.answer
    assert "e_quicknotes_shared" in r.cited_edges and "app_quicknotes" in r.cited_nodes
    assert "safeguards" in r.answer.lower()


def test_assistant_explains_an_active_breach_simulation(store):
    r = ai_assistant.answer_query(
        store, AssistantQuery(question="How could an attacker get in?", attack_entry_node_id="dev_maya_tablet")
    )
    assert r.mode == "local_evidence_engine"
    assert "Simulated Outcome" in r.answer and "The chain, hop by hop" in r.answer
    assert "abused permission" in r.answer and "Maya Personal iPad" in r.answer
    assert {"dev_maya_tablet", "res_finance_vault"} <= set(r.cited_nodes)
    assert "e_quicknotes_shared" in r.cited_edges
    assert "safeguards" in r.answer.lower()


def test_assistant_ignores_forged_simulation(store):
    resp = ai_assistant.answer_query(
        store, AssistantQuery(question="Why is this simulation risky?", simulation_result={"verdict": "LOW_RISK_SAFE"})
    )
    assert resp.mode == "local_evidence_engine" and resp.cited_nodes  # falls back to live findings


def test_assistant_survives_network_failure(store, monkeypatch):
    monkeypatch.setenv("GEMINI_API_KEY", "real-looking-key")
    monkeypatch.setenv("ANTHROPIC_API_KEY", "real-looking-key")
    monkeypatch.setenv("OPENAI_API_KEY", "real-looking-key")

    def boom(*a, **k):
        raise OSError("network down")

    monkeypatch.setattr(urllib.request, "urlopen", boom)
    resp = ai_assistant.answer_query(store, AssistantQuery(question="What should we fix first?"))
    assert resp.mode == "local_evidence_engine" and resp.cited_nodes


def test_assistant_live_mode_uses_provider_and_extracts_citations(store, monkeypatch):
    monkeypatch.setenv("GEMINI_API_KEY", "real-looking-key")
    monkeypatch.setattr(
        ai_assistant, "_call_gemini",
        lambda key, prompt: "Maya Lin [u_maya] keeps e_maya_shared. Revoke it.",
    )
    monkeypatch.setattr(ai_assistant, "PROVIDERS", (("gemini", "GEMINI_API_KEY", ai_assistant._call_gemini),))
    resp = ai_assistant.answer_query(store, AssistantQuery(question="Explain Maya"))
    assert resp.mode == "live_llm" and resp.provider == "gemini"
    assert "u_maya" in resp.cited_nodes and "e_maya_shared" in resp.cited_edges


# -------------------------------------------------------------------------- API
@pytest.fixture()
def client():
    import main

    main.store.reset()
    with TestClient(main.app) as c:
        yield c
    main.store.reset()


def test_api_contract(client):
    assert client.get("/api/health").json()["status"] == "ok"
    g = client.get("/api/graph").json()
    assert set(g) == {"nodes", "edges", "stats", "risk_score"}
    assert g["stats"]["active_findings"] == len(client.get("/api/findings").json()) > 0
    assert g["stats"]["ai_agents"] == 2 and 0 < g["risk_score"]["score"] <= 100
    maya = next(n for n in g["nodes"] if n["id"] == "u_maya")
    assert "permission_afterlife" in maya["flags"] and maya["risk_level"] == "critical"
    br = client.get("/api/blast-radius/agent_support").json()
    assert set(br) >= {"source_id", "reachable_nodes", "critical_paths"} and br["critical_paths"]
    assert client.get("/api/blast-radius/ghost").status_code == 404
    scs = client.get("/api/scenarios").json()
    assert len(scs) == 3 and all("proposal" in s for s in scs)


def test_api_simulate_does_not_mutate(client):
    before = client.get("/api/graph").json()
    r = client.post("/api/simulate", json={"scenario_id": "sc_meetingbot_shared_drive"})
    assert r.status_code == 200 and r.json()["verdict"] == "HIGH_RISK_BLOCK"
    assert client.get("/api/graph").json() == before
    custom = client.post("/api/simulate", json={
        "source": "u_devon", "target": "res_pii_db", "actual_scope": ["read:pii"]})
    assert custom.status_code == 200
    assert client.post("/api/simulate", json={"source": "x", "target": "res_pii_db", "actual_scope": ["r"]}).status_code == 404
    assert client.post("/api/simulate", json={"scenario_id": "nope"}).status_code == 404
    assert client.post("/api/simulate", json={}).status_code == 422


def test_api_remediate_and_reset(client):
    g0 = client.get("/api/graph").json()
    r = client.post("/api/actions/remediate", json={"action": "revoke_edge", "finding_id": "F-AFTERLIFE-u_maya"})
    assert r.status_code == 200
    body = r.json()
    assert body["risk_score"]["score"] < g0["risk_score"]["score"]
    assert body["graph"]["stats"]["active_findings"] < g0["stats"]["active_findings"]
    assert body["audit_entry"]["seq"] == 1
    assert client.post("/api/actions/remediate", json={"action": "revoke_edge", "edge_id": "zzz"}).status_code == 404
    assert client.post("/api/actions/remediate", json={"action": "revoke_edge"}).status_code == 422
    assert client.post("/api/reset").json() == g0


def test_api_attack(client):
    scs = client.get("/api/attack-scenarios").json()
    assert len(scs) == 5 and all(s["entry_label"] and s["vector"] for s in scs)
    g0 = client.get("/api/graph").json()
    r = client.post("/api/attack/simulate", json={"scenario_id": "atk_stolen_ipad"})
    assert r.status_code == 200
    body = r.json()
    assert body["severity"] == "critical" and body["steps"][0]["status"] == "entry"
    assert body["choke_points"] and body["stats"]["sensitive_count"] == 3
    assert client.get("/api/graph").json() == g0  # nothing changed
    custom = client.post("/api/attack/simulate", json={"entry_node_id": "u_elena"})
    assert custom.status_code == 200 and custom.json()["scenario_id"] is None
    assert client.post("/api/attack/simulate", json={"scenario_id": "nope"}).status_code == 404
    assert client.post("/api/attack/simulate", json={"entry_node_id": "ghost"}).status_code == 404
    assert client.post("/api/attack/simulate", json={"entry_node_id": "res_pii_db"}).status_code == 422
    assert client.post("/api/attack/simulate", json={}).status_code == 422


def test_api_preview(client):
    g0 = client.get("/api/graph").json()
    r = client.post("/api/actions/preview", json={"action": "revoke_edge", "finding_id": "F-AFTERLIFE-u_maya"})
    assert r.status_code == 200 and r.json()["risk_delta"] < 0
    assert client.get("/api/graph").json() == g0  # nothing changed
    assert client.post("/api/actions/preview", json={"action": "revoke_edge", "edge_id": "zzz"}).status_code == 404
    assert client.post("/api/actions/preview", json={"action": "revoke_edge"}).status_code == 422


def test_api_assistant_works_without_keys(client):
    r = client.post("/api/assistant/query", json={"question": "Audit our AI agents"})
    assert r.status_code == 200
    body = r.json()
    assert set(body) >= {"answer", "cited_nodes", "cited_edges", "mode"}
    assert body["mode"] == "local_evidence_engine" and "agent_support" in body["cited_nodes"]


if __name__ == "__main__":
    raise SystemExit(pytest.main([__file__, "-q"]))

# adhyayan kiran kumar · anchor
