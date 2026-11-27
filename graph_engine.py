"""NetworkX graph loader, metrics, blast-radius paths and the in-memory live store.

Edge direction convention: ``source -> target`` means *source holds (or delegates)
access to target*. Reachability therefore answers "what can this entity ultimately
touch?" which is exactly the blast radius if that entity is compromised.
"""
from __future__ import annotations

import copy
import json
import threading
from datetime import datetime, timezone
from pathlib import Path
from typing import Iterable, Optional

import networkx as nx

from .models import (
    AuditEntry,
    BlastRadius,
    GraphPayload,
    GraphStats,
    Node,
    PathChain,
    PermissionPassport,
    ReachableNode,
    RiskScore,
)

DATA_PATH = Path(__file__).resolve().parent.parent / "data" / "meridian_labs.json"

SENSITIVE_LEVELS = {"high", "critical"}
SEVERITY_RANK = {"critical": 0, "high": 1, "medium": 2, "low": 3}

# Scopes that only expose metadata (e.g. calendar dates). An edge whose *entire*
# actual scope is metadata-only does not open a data path into its target, so it
# is excluded from reachability. This is what makes "tighten to intended scope"
# genuinely shrink a blast radius.
METADATA_ONLY_SCOPES = {"read:calendar", "read:meeting_dates", "read:presence"}

PRIVILEGED_MARKERS = ("admin", "write", "delete", "export", "_all", "*")


# ------------------------------------------------------------------------ loading
def load_dataset(path: Path | str = DATA_PATH) -> dict:
    with open(path, "r", encoding="utf-8") as fh:
        return json.load(fh)


def build_graph(data: dict) -> nx.DiGraph:
    G = nx.DiGraph(organisation=copy.deepcopy(data.get("organisation", {})))
    for n in data["nodes"]:
        G.add_node(n["id"], **copy.deepcopy(n))
    seen_ids: set[str] = set()
    for e in data["edges"]:
        if e["id"] in seen_ids:
            raise ValueError(f"duplicate edge id {e['id']}")
        seen_ids.add(e["id"])
        if e["source"] not in G or e["target"] not in G:
            raise ValueError(f"edge {e['id']} references unknown node")
        if G.has_edge(e["source"], e["target"]):
            raise ValueError(f"edge {e['id']} duplicates {e['source']}->{e['target']}")
        G.add_edge(e["source"], e["target"], **copy.deepcopy(e))
    return G


# ------------------------------------------------------------------------ helpers
def edge_grants_access(attrs: dict) -> bool:
    scopes = set(attrs.get("actual_scope", []))
    return bool(scopes - METADATA_ONLY_SCOPES)


def effective_view(G: nx.DiGraph) -> nx.DiGraph:
    """Read-only view containing only edges that actually open a data path."""
    return nx.subgraph_view(G, filter_edge=lambda u, v: edge_grants_access(G[u][v]))


def is_sensitive(G: nx.DiGraph, node_id: str) -> bool:
    d = G.nodes[node_id]
    return d.get("type") == "resource" and d.get("sensitivity") in SENSITIVE_LEVELS


def drifted_scopes(attrs: dict) -> list[str]:
    return sorted(set(attrs.get("actual_scope", [])) - set(attrs.get("intended_scope", [])))


def is_privileged_scope(scopes: Iterable[str]) -> bool:
    return any(m in s.lower() for s in scopes for m in PRIVILEGED_MARKERS)


def find_edge(G: nx.DiGraph, edge_id: str) -> Optional[tuple[str, str]]:
    for u, v, d in G.edges(data=True):
        if d["id"] == edge_id:
            return u, v
    return None


def edge_ids_for_path(G: nx.DiGraph, nodes: list[str]) -> list[str]:
    return [G[a][b]["id"] for a, b in zip(nodes, nodes[1:])]


def make_chain(G: nx.DiGraph, nodes: list[str]) -> PathChain:
    return PathChain(
        nodes=list(nodes),
        edge_ids=edge_ids_for_path(G, nodes),
        origin=nodes[0],
        target=nodes[-1],
        hops=len(nodes) - 1,
    )


def node_model(G: nx.DiGraph, node_id: str) -> Node:
    d = G.nodes[node_id]
    return Node(**{k: v for k, v in d.items() if k in Node.model_fields})


def passport(G: nx.DiGraph, u: str, v: str) -> PermissionPassport:
    d = G[u][v]
    fields = {k: val for k, val in d.items() if k in PermissionPassport.model_fields}
    fields["drifted_scopes"] = drifted_scopes(d)
    fields["grants_data_access"] = edge_grants_access(d)
    return PermissionPassport(**fields)


def label_of(G: nx.DiGraph, node_id: str) -> str:
    return G.nodes[node_id].get("label", node_id)


def sensitive_reachable(G: nx.DiGraph, source: str) -> list[str]:
    """Sensitive (high/critical) resources reachable from ``source`` via real data paths."""
    view = effective_view(G)
    if source not in view:
        return []
    return sorted(n for n in nx.descendants(view, source) if is_sensitive(G, n))


def paths_between(G: nx.DiGraph, source: str, target: str, cutoff: int = 4, limit: int = 5) -> list[list[str]]:
    view = effective_view(G)
    if source not in view or target not in view:
        return []
    paths = list(nx.all_simple_paths(view, source, target, cutoff=cutoff))
    paths.sort(key=lambda p: (len(p), p))
    return paths[:limit]


def shortest_chain(G: nx.DiGraph, source: str, target: str) -> Optional[PathChain]:
    view = effective_view(G)
    try:
        return make_chain(G, nx.shortest_path(view, source, target))
    except (nx.NetworkXNoPath, nx.NodeNotFound):
        return None


# ------------------------------------------------------------------- remediation
def apply_remediation(G: nx.DiGraph, action: str, edge_ids: list[str]) -> list[str]:
    """Apply a remediation to ``G`` in place and return human-readable detail lines.

    Used on the live graph by ``GraphStore.remediate`` and on a deep copy by the preview.
    """
    if not edge_ids:
        raise ValueError("no edges specified")
    if action not in ("revoke_edge", "tighten_scope", "approve_scope"):
        raise ValueError(f"unsupported action {action}")
    located = []
    for eid in edge_ids:
        uv = find_edge(G, eid)
        if uv is None:
            raise KeyError(eid)
        located.append((eid, uv))
    details = []
    for eid, (u, v) in located:
        if action == "revoke_edge":
            details.append(f"Revoked {eid}: {label_of(G, u)} -> {label_of(G, v)}")
            G.remove_edge(u, v)
        elif action == "approve_scope":
            d = G[u][v]
            accepted = drifted_scopes(d)
            d["intended_scope"] = sorted(set(d.get("intended_scope", [])) | set(d["actual_scope"]))
            d["approved_by"] = "Reviewed in ANCHOR"
            details.append(f"Approved {eid} as intended; accepted {', '.join(accepted) or 'no extra scopes'}")
        else:
            d = G[u][v]
            removed = drifted_scopes(d)
            d["actual_scope"] = list(d.get("intended_scope", []))
            details.append(f"Tightened {eid} to intended scope; removed {', '.join(removed) or 'nothing'}")
    return details


# ------------------------------------------------------------------- blast radius
def blast_radius(G: nx.DiGraph, node_id: str) -> BlastRadius:
    if node_id not in G:
        raise KeyError(node_id)
    view = effective_view(G)
    dist = nx.single_source_shortest_path_length(view, node_id)
    dist.pop(node_id, None)
    reachable = [
        ReachableNode(
            id=n,
            label=label_of(G, n),
            type=G.nodes[n]["type"],
            sensitivity=G.nodes[n]["sensitivity"],
            distance=d,
        )
        for n, d in sorted(dist.items(), key=lambda kv: (kv[1], kv[0]))
    ]
    members = set(dist) | {node_id}
    edge_ids = sorted(
        view[u][v]["id"] for u, v in view.edges() if u in members and v in members
    )
    critical_paths = []
    for n, _ in sorted(dist.items(), key=lambda kv: (G.nodes[kv[0]]["sensitivity"] != "critical", kv[1], kv[0])):
        if is_sensitive(G, n):
            critical_paths.append(make_chain(G, nx.shortest_path(view, node_id, n)))
    return BlastRadius(
        source_id=node_id,
        reachable_nodes=reachable,
        reachable_edge_ids=edge_ids,
        critical_paths=critical_paths,
    )


# ------------------------------------------------------------------------ payload
def graph_payload(G: nx.DiGraph, findings: list, risk: RiskScore) -> GraphPayload:
    """Serialise the live graph, decorated with live finding flags and stats."""
    flags: dict[str, set[str]] = {}
    worst: dict[str, str] = {}
    for f in findings:
        for nid in set(f.evidence.node_ids) | {f.subject_node_id}:
            if nid not in G:
                continue
            flags.setdefault(nid, set()).add(f.category)
            if nid not in worst or SEVERITY_RANK[f.severity] < SEVERITY_RANK[worst[nid]]:
                worst[nid] = f.severity
    # Only the subject of a finding is "flagged" with the finding's severity; entities
    # that merely appear on an exposure path are marked with a flag but no risk level.
    subject_level: dict[str, str] = {}
    for f in findings:
        s = f.subject_node_id
        if s not in subject_level or SEVERITY_RANK[f.severity] < SEVERITY_RANK[subject_level[s]]:
            subject_level[s] = f.severity

    nodes = []
    for nid in G.nodes:
        m = node_model(G, nid)
        m.flags = sorted(flags.get(nid, set()))  # type: ignore[assignment]
        m.risk_level = subject_level.get(nid)  # type: ignore[assignment]
        nodes.append(m)
    edges = [passport(G, u, v) for u, v in G.edges]

    by_type: dict[str, int] = {}
    for n in nodes:
        by_type[n.type] = by_type.get(n.type, 0) + 1
    sev_counts = {"critical": 0, "high": 0, "medium": 0, "low": 0}
    for f in findings:
        sev_counts[f.severity] += 1
    stats = GraphStats(
        total_nodes=len(nodes),
        total_edges=len(edges),
        by_type=by_type,
        assets=by_type.get("resource", 0),
        ai_agents=by_type.get("ai_agent", 0),
        active_findings=len(findings),
        findings_by_severity=sev_counts,
    )
    return GraphPayload(nodes=nodes, edges=edges, stats=stats, risk_score=risk)


# ---------------------------------------------------------------------- live store
class GraphStore:
    """A workspace's live graph.

    The demo workspace (``kind == "demo"``) is in-memory only: ``reset`` reloads the JSON, which is what makes
    "Reset Demo" instant. Real workspaces (``company`` / ``personal``) load from and write through to SQLite.
    """

    def __init__(
        self,
        path: Path | str = DATA_PATH,
        *,
        workspace_id: str = "meridian",
        kind: str = "demo",
        name: Optional[str] = None,
        db=None,
    ):
        self.path = Path(path)
        self.id = workspace_id
        self.kind = kind
        self.name = name
        self.db = db
        self._lock = threading.RLock()
        self.data: dict = {}
        self.G: nx.DiGraph = nx.DiGraph()
        self.audit_log: list[AuditEntry] = []
        if kind == "demo":
            self.reset()
        else:
            self._load_persisted()

    @property
    def persistent(self) -> bool:
        return self.kind != "demo" and self.db is not None

    # -- lifecycle
    def reset(self) -> None:
        """Reload the pristine demo dataset (demo workspace only)."""
        if self.kind != "demo":
            raise ValueError("only the demo workspace can be reset")
        with self._lock:
            self.data = load_dataset(self.path)
            self.G = build_graph(self.data)
            self.audit_log = []

    def _load_persisted(self) -> None:
        with self._lock:
            self.data = {"scenarios": [], "attack_scenarios": []}
            self.G = nx.DiGraph(organisation={"label": self.name or "Workspace", "kind": self.kind})
            self.audit_log = []
            if self.db is None:
                return
            nodes, edges, audit = self.db.load_graph(self.id)
            for n in nodes:
                self.G.add_node(n["id"], **n)
            for e in edges:
                if e["source"] in self.G and e["target"] in self.G:
                    self.G.add_edge(e["source"], e["target"], **e)
            self.audit_log = [AuditEntry(**a) for a in audit]

    def to_dataset(self) -> tuple[list[dict], list[dict], list[dict]]:
        nodes = [copy.deepcopy(dict(d)) for _, d in self.G.nodes(data=True)]
        edges = [copy.deepcopy(dict(d)) for _, _, d in self.G.edges(data=True)]
        return nodes, edges, [a.model_dump() for a in self.audit_log]

    def save(self) -> None:
        if not self.persistent:
            return
        nodes, edges, audit = self.to_dataset()
        self.db.save_graph(self.id, nodes, edges, audit)

    def mutate(self, action: str, fn, *, edge_ids: Optional[list[str]] = None, finding_id: Optional[str] = None):
        """Run ``fn(G)`` on the live graph with before/after risk scoring, an audit entry and persistence.

        ``fn`` returns a human-readable detail string. If it raises, the graph is restored untouched.
        """
        from . import rules

        with self._lock:
            before = rules.compute_risk_score(self.G).score
            backup = copy.deepcopy(self.G)
            try:
                detail = fn(self.G)
            except Exception:
                self.G = backup
                raise
            after = rules.compute_risk_score(self.G).score
            entry = AuditEntry(
                seq=len(self.audit_log) + 1,
                timestamp=datetime.now(timezone.utc).isoformat(timespec="seconds"),
                action=action,
                edge_ids=list(edge_ids or []),
                finding_id=finding_id,
                detail=detail,
                risk_score_before=before,
                risk_score_after=after,
            )
            self.audit_log.append(entry)
            self.save()
            return entry

    @property
    def scenarios(self) -> list[dict]:
        return copy.deepcopy(self.data.get("scenarios", []))

    @property
    def attack_scenarios(self) -> list[dict]:
        return copy.deepcopy(self.data.get("attack_scenarios", []))

    def attack_scenario(self, scenario_id: str) -> Optional[dict]:
        for s in self.data.get("attack_scenarios", []):
            if s["id"] == scenario_id:
                return copy.deepcopy(s)
        return None

    def scenario(self, scenario_id: str) -> Optional[dict]:
        for s in self.data.get("scenarios", []):
            if s["id"] == scenario_id:
                return copy.deepcopy(s)
        return None

    # -- analysis
    def findings(self):
        from . import rules

        return rules.run_all_detectors(self.G)

    def risk(self, findings=None) -> RiskScore:
        from . import rules

        return rules.compute_risk_score(self.G, findings)

    def payload(self) -> GraphPayload:
        findings = self.findings()
        return graph_payload(self.G, findings, self.risk(findings))

    # -- remediation (mutates the LIVE graph; simulator and preview never do)
    def preview_remediation(self, action: str, edge_ids: list[str]) -> dict:
        """Non-destructive: apply the action to a deep copy and report the impact."""
        from . import rules

        with self._lock:
            before_findings = rules.run_all_detectors(self.G)
            before = rules.compute_risk_score(self.G, before_findings)
            G = copy.deepcopy(self.G)
            edges = []
            for eid in edge_ids:
                uv = find_edge(G, eid)
                if uv is None:
                    raise KeyError(eid)
                d = G[uv[0]][uv[1]]
                edges.append(
                    {
                        "id": eid,
                        "source": uv[0],
                        "target": uv[1],
                        "source_label": label_of(G, uv[0]),
                        "target_label": label_of(G, uv[1]),
                        "relationship": d["relationship"],
                        "actual_scope": list(d["actual_scope"]),
                        "intended_scope": list(d["intended_scope"]),
                        "removed_scopes": (
                            drifted_scopes(d) if action == "tighten_scope"
                            else [] if action == "approve_scope"
                            else list(d["actual_scope"])
                        ),
                    }
                )
            apply_remediation(G, action, edge_ids)
            after_findings = rules.run_all_detectors(G)
            after = rules.compute_risk_score(G, after_findings)
            b_ids = {f.id for f in before_findings}
            a_ids = {f.id for f in after_findings}
            return {
                "action": action,
                "edges": edges,
                "risk_score_before": before.score,
                "risk_score_after": after.score,
                "risk_delta": after.score - before.score,
                "findings_before": len(before_findings),
                "findings_after": len(after_findings),
                "resolved_finding_ids": sorted(b_ids - a_ids),
                "new_finding_ids": sorted(a_ids - b_ids),
            }

    def remediate(self, action: str, edge_ids: list[str], finding_id: Optional[str] = None):
        from . import rules

        with self._lock:
            before_findings = rules.run_all_detectors(self.G)
            before = rules.compute_risk_score(self.G, before_findings)
            if not edge_ids:
                raise ValueError("no edges specified")
            located = []
            for eid in edge_ids:
                uv = find_edge(self.G, eid)
                if uv is None:
                    raise KeyError(eid)
                located.append((eid, uv))
            details = apply_remediation(self.G, action, edge_ids)
            after_findings = rules.run_all_detectors(self.G)
            after = rules.compute_risk_score(self.G, after_findings)
            entry = AuditEntry(
                seq=len(self.audit_log) + 1,
                timestamp=datetime.now(timezone.utc).isoformat(timespec="seconds"),
                action=action,
                edge_ids=[e for e, _ in located],
                finding_id=finding_id,
                detail="; ".join(details),
                risk_score_before=before.score,
                risk_score_after=after.score,
            )
            self.audit_log.append(entry)
            self.save()
            return entry, after_findings, after

# authored by Adhyayan Kiran Kumar. keep this line.
