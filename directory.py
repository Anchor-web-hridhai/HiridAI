"""People & device directory views, and the management actions behind them (add, offboard, quarantine, edit)."""
from __future__ import annotations

import copy
from datetime import date
from typing import Any, Optional

import networkx as nx

from . import rules
from .graph_engine import GraphStore, SEVERITY_RANK, effective_view, is_sensitive, label_of
from .ingest import edge_id_for, find_node_ref, normalize_edge, normalize_node, slug

EDITABLE_FIELDS = ("label", "department", "owner", "description", "sensitivity", "status")


def _subject_index(findings) -> dict[str, list]:
    idx: dict[str, list] = {}
    for f in findings:
        idx.setdefault(f.subject_node_id, []).append(f)
    return idx


def _worst(fs) -> Optional[str]:
    return min((f.severity for f in fs), key=lambda s: SEVERITY_RANK[s]) if fs else None


def _reach(G: nx.DiGraph, view: nx.DiGraph, nid: str) -> tuple[int, int]:
    """(entities reachable, sensitive resources reachable) if this entity were compromised."""
    if not view.has_node(nid):
        return 0, 0
    desc = nx.descendants(view, nid)
    return len(desc), sum(1 for n in desc if is_sensitive(G, n))


def people(store: GraphStore) -> list[dict[str, Any]]:
    G = store.G
    view = effective_view(G)
    findings = store.findings()
    idx = _subject_index(findings)
    rows = []
    for nid, d in G.nodes(data=True):
        if d["type"] != "user":
            continue
        a = d.get("attributes", {})
        ident = a.get("identity", {}) if isinstance(a.get("identity"), dict) else {}
        devs = [p for p in G.predecessors(nid) if G.nodes[p]["type"] == "device"] + [
            s for s in G.successors(nid) if G.nodes[s]["type"] == "device"
        ]
        apps = [s for s in G.successors(nid) if G.nodes[s]["type"] in ("app", "ai_agent")]
        reach, sens = _reach(G, view, nid)
        fs = idx.get(nid, [])
        rows.append({
            "id": nid, "label": d["label"], "email": a.get("email"), "title": a.get("title") or d.get("description"),
            "department": d["department"], "status": d["status"], "manager": a.get("manager"),
            "is_admin": ident.get("is_admin"), "mfa_enabled": ident.get("mfa_enabled"),
            "last_sign_in_days": ident.get("last_sign_in_days"), "external": ident.get("external"),
            "left_days_ago": a.get("left_days_ago"),
            "device_ids": sorted(set(devs)), "devices": [label_of(G, x) for x in sorted(set(devs))],
            "app_count": len(apps), "permission_count": G.out_degree(nid),
            "reach_count": reach, "sensitive_reach": sens,
            "findings": len(fs), "risk_level": _worst(fs), "sources": a.get("sources", []),
        })
    return sorted(rows, key=lambda r: (SEVERITY_RANK.get(r["risk_level"] or "low", 4) if r["risk_level"] else 5, r["label"].lower()))


def _device_health(p: dict, risk: Optional[str]) -> str:
    if not p:
        return "unknown"
    if risk in ("critical", "high"):
        return "at_risk"
    if risk in ("medium", "low"):
        return "attention"
    return "healthy"


def devices(store: GraphStore) -> list[dict[str, Any]]:
    G = store.G
    view = effective_view(G)
    findings = store.findings()
    idx = _subject_index(findings)
    rows = []
    for nid, d in G.nodes(data=True):
        if d["type"] != "device":
            continue
        a = d.get("attributes", {})
        p = a.get("posture") if isinstance(a.get("posture"), dict) else {}
        owner = a.get("bound_user")
        if not owner:
            owner = next((u for u in G.predecessors(nid) if G.nodes[u]["type"] == "user"), None)
        fs = idx.get(nid, [])
        reach, sens = _reach(G, view, nid)
        last_seen = p.get("last_seen")
        rows.append({
            "id": nid, "label": d["label"], "platform": a.get("platform") or p.get("os"),
            "os_version": p.get("os_name") or p.get("os_version"), "owner_id": owner if owner in G else None,
            "owner": label_of(G, owner) if owner in G else (d.get("owner") or None),
            "managed": a.get("managed"), "disk_encrypted": p.get("disk_encrypted"),
            "firewall_enabled": p.get("firewall_enabled"), "antivirus_enabled": p.get("antivirus_enabled"),
            "os_patch_age_days": p.get("os_patch_age_days"), "days_since_boot": p.get("days_since_boot"),
            "exposed_services": p.get("exposed_services", []), "compliant": p.get("compliant"),
            "last_seen": last_seen, "has_posture": bool(p), "source": p.get("source"),
            "reach_count": reach, "sensitive_reach": sens, "permission_count": G.out_degree(nid),
            "findings": len(fs), "risk_level": _worst(fs), "health": _device_health(p, _worst(fs)),
            "sources": a.get("sources", []),
        })
    order = {"at_risk": 0, "attention": 1, "unknown": 2, "healthy": 3}
    return sorted(rows, key=lambda r: (order[r["health"]], r["label"].lower()))


# --------------------------------------------------------------------------- actions
def _access_edges(G: nx.DiGraph, nid: str, *, include_incoming_devices: bool) -> list[str]:
    ids = [G[nid][v]["id"] for v in G.successors(nid)]
    if include_incoming_devices:
        ids += [G[u][nid]["id"] for u in G.predecessors(nid) if G.nodes[u]["type"] == "device" and G[u][nid].get("relationship") == "holds_session_of"]
    return ids


def offboard_plan(store: GraphStore, node_id: str, revoke: bool = True) -> dict[str, Any]:
    G = store.G
    if node_id not in G or G.nodes[node_id]["type"] != "user":
        raise KeyError(node_id)
    edge_ids = _access_edges(G, node_id, include_incoming_devices=True) if revoke else []
    items = []
    for eid in edge_ids:
        for u, v, d in G.edges(data=True):
            if d["id"] == eid:
                items.append({"id": eid, "source": label_of(G, u), "target": label_of(G, v), "scopes": list(d["actual_scope"])})
    return {
        "node_id": node_id, "label": G.nodes[node_id]["label"], "revoke": revoke,
        "already_inactive": G.nodes[node_id]["status"] == "inactive",
        "edges": items,
        "devices": [label_of(G, p) for p in G.predecessors(node_id) if G.nodes[p]["type"] == "device"],
    }


def offboard(store: GraphStore, node_id: str, revoke: bool = True, reason: str = ""):
    plan = offboard_plan(store, node_id, revoke)
    edge_ids = [e["id"] for e in plan["edges"]]

    def run(G: nx.DiGraph) -> str:
        d = G.nodes[node_id]
        d["status"] = "inactive"
        d.setdefault("attributes", {})["left_days_ago"] = 0
        d["attributes"]["left_date"] = date.today().isoformat()
        if reason:
            d["attributes"]["offboard_reason"] = reason[:200]
        removed = 0
        for eid in edge_ids:
            for u, v, ed in list(G.edges(data=True)):
                if ed["id"] == eid:
                    G.remove_edge(u, v)
                    removed += 1
        return f"Offboarded {d['label']}" + (f"; revoked {removed} access edge(s)" if revoke else "; access left in place for review")

    return store.mutate("offboard", run, edge_ids=edge_ids)


def quarantine_plan(store: GraphStore, node_id: str) -> dict[str, Any]:
    G = store.G
    if node_id not in G or G.nodes[node_id]["type"] != "device":
        raise KeyError(node_id)
    items = [
        {"id": G[node_id][v]["id"], "source": label_of(G, node_id), "target": label_of(G, v), "scopes": list(G[node_id][v]["actual_scope"])}
        for v in G.successors(node_id)
    ]
    return {"node_id": node_id, "label": G.nodes[node_id]["label"], "edges": items}


def quarantine(store: GraphStore, node_id: str):
    plan = quarantine_plan(store, node_id)
    edge_ids = [e["id"] for e in plan["edges"]]

    def run(G: nx.DiGraph) -> str:
        for v in list(G.successors(node_id)):
            G.remove_edge(node_id, v)
        G.nodes[node_id].setdefault("attributes", {})["quarantined"] = True
        return f"Quarantined {G.nodes[node_id]['label']}; cut {len(edge_ids)} access edge(s)"

    return store.mutate("quarantine_device", run, edge_ids=edge_ids)


def add_entity(store: GraphStore, payload: dict[str, Any]):
    """Create a person / device / app / agent / data asset by hand. Returns (node, audit entry)."""
    label = str(payload.get("label") or "").strip()
    ntype = payload.get("type")
    if not label:
        raise ValueError("give it a name")
    prefix = {"user": "u", "device": "dev", "app": "app", "ai_agent": "agent", "resource": "res"}.get(ntype or "", "x")
    email = str(payload.get("email") or "").strip().lower()
    base = f"{prefix}_{slug(email or label)}"
    nid = base
    n = 2
    while nid in store.G:
        nid = f"{base}_{n}"
        n += 1
    attrs: dict[str, Any] = dict(payload.get("attributes") or {})
    if email:
        attrs["email"] = email
    if payload.get("title"):
        attrs["title"] = payload["title"]
    if ntype == "device":
        attrs.setdefault("managed", True)
        attrs.setdefault("platform", payload.get("platform"))
    if ntype == "resource" and payload.get("sensitivity"):
        attrs["sensitivity_tagged"] = True
    node = normalize_node({
        "id": nid, "label": label, "type": ntype, "department": payload.get("department") or "Unassigned",
        "status": "active", "sensitivity": payload.get("sensitivity") or ("medium" if ntype == "resource" else "low"),
        "owner": payload.get("owner") or "", "description": payload.get("description") or "", "attributes": attrs,
    })
    node["attributes"]["sources"] = ["manual"]
    grants = payload.get("grants") or []
    # validate grants before touching the graph
    resolved = []
    for g in grants:
        tid = find_node_ref(store.G, str(g.get("target") or ""))
        if not tid:
            raise ValueError(f"grant target '{g.get('target')}' not found")
        resolved.append((tid, g))

    def run(G: nx.DiGraph) -> str:
        G.add_node(nid, **node)
        for tid, g in resolved:
            e = normalize_edge({
                "source": nid, "target": tid, "relationship": g.get("relationship") or "accesses",
                "actual_scope": g.get("scopes") or g.get("actual_scope") or [], "intended_purpose": g.get("purpose") or "Granted at creation",
                "approved_by": "Created in ANCHOR",
            })
            e["intended_scope"] = list(e["actual_scope"])
            e["approved_date"] = date.today().isoformat()
            e["provenance"] = "manual"
            G.add_edge(nid, tid, **e)
        return f"Added {ntype} {label}" + (f" with {len(resolved)} permission(s)" if resolved else "")

    entry = store.mutate("add_entity", run)
    return store.G.nodes[nid], entry


def update_entity(store: GraphStore, node_id: str, patch: dict[str, Any]):
    if node_id not in store.G:
        raise KeyError(node_id)
    clean = {k: v for k, v in patch.items() if k in EDITABLE_FIELDS and v is not None}
    attrs_patch = {k: v for k, v in (patch.get("attributes") or {}).items() if k in ("email", "title", "manager", "stated_boundary")}
    if not clean and not attrs_patch:
        raise ValueError("nothing to change")
    candidate = {**copy.deepcopy(dict(store.G.nodes[node_id])), **clean}
    normalize_node(candidate)  # validates enums

    def run(G: nx.DiGraph) -> str:
        d = G.nodes[node_id]
        d.update(clean)
        d.setdefault("attributes", {}).update(attrs_patch)
        if "sensitivity" in clean:
            d["attributes"]["sensitivity_tagged"] = True
        return f"Updated {d['label']}: " + ", ".join(sorted(list(clean) + list(attrs_patch)))

    return store.mutate("update_entity", run)


def remove_entity(store: GraphStore, node_id: str):
    if node_id not in store.G:
        raise KeyError(node_id)
    edge_ids = [d["id"] for _, _, d in store.G.in_edges(node_id, data=True)] + [d["id"] for _, _, d in store.G.out_edges(node_id, data=True)]

    def run(G: nx.DiGraph) -> str:
        label = G.nodes[node_id]["label"]
        G.remove_node(node_id)
        return f"Removed {label} and its {len(edge_ids)} permission(s) from the map"

    return store.mutate("remove_entity", run, edge_ids=edge_ids)


def add_permission(store: GraphStore, payload: dict[str, Any]):
    G = store.G
    src = find_node_ref(G, str(payload.get("source") or ""))
    tgt = find_node_ref(G, str(payload.get("target") or ""))
    if not src:
        raise ValueError(f"source '{payload.get('source')}' not found")
    if not tgt:
        raise ValueError(f"target '{payload.get('target')}' not found")
    if G.has_edge(src, tgt):
        raise ValueError("these two already have a permission; edit or remove it instead")
    e = normalize_edge({
        "source": src, "target": tgt, "relationship": payload.get("relationship") or "accesses",
        "actual_scope": payload.get("scopes") or payload.get("actual_scope") or [],
        "intended_purpose": payload.get("purpose") or "Recorded in ANCHOR", "approved_by": payload.get("approved_by") or "Recorded in ANCHOR",
        "owner": label_of(G, src),
    })
    e["intended_scope"] = list(payload.get("intended_scope") or e["actual_scope"])
    e["approved_date"] = date.today().isoformat()
    e["provenance"] = "manual"

    def run(g: nx.DiGraph) -> str:
        g.add_edge(src, tgt, **e)
        return f"Recorded {label_of(g, src)} -> {label_of(g, tgt)} [{', '.join(e['actual_scope'])}]"

    return e, store.mutate("add_permission", run, edge_ids=[e["id"]])

# a.k.k. — Adhyayan Kiran Kumar
