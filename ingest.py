"""Normalisation and merge logic for real data (imports, connectors, device agents, manual entry).

Provider data arrives as dataset-style node/edge dicts. ``merge_snapshot`` upserts them into a workspace
graph while preserving everything a human decided (sensitivity tags, the approved *intended* scope baseline)
so that later changes in a provider show up as Purpose Drift instead of silently becoming "normal".
"""
from __future__ import annotations

import copy
import hashlib
import re
from datetime import date
from typing import Any, Iterable, Optional

import networkx as nx

from .models import Node

NODE_TYPES = ("user", "app", "ai_agent", "resource", "device")
SENSITIVITIES = ("low", "medium", "high", "critical")


def slug(text: str) -> str:
    return re.sub(r"[^a-z0-9]+", "_", (text or "").lower()).strip("_")[:48] or "x"


def short_hash(*parts: str, n: int = 8) -> str:
    return hashlib.sha1("|".join(parts).encode("utf-8")).hexdigest()[:n]


def edge_id_for(source: str, target: str, relationship: str) -> str:
    return "e_" + short_hash(source, target, relationship)


def deep_merge(base: dict, new: dict) -> dict:
    """Recursive dict merge where ``None`` in ``new`` never erases a known value."""
    out = copy.deepcopy(base)
    for k, v in new.items():
        if isinstance(v, dict) and isinstance(out.get(k), dict):
            out[k] = deep_merge(out[k], v)
        elif v is None and k in out:
            continue
        else:
            out[k] = copy.deepcopy(v)
    return out


# ------------------------------------------------------------------- normalisation
def normalize_node(raw: dict[str, Any]) -> dict[str, Any]:
    """Fill defaults and validate a node dict (raises ValueError with a readable message)."""
    n = copy.deepcopy(raw)
    if not n.get("id"):
        raise ValueError("node needs an id")
    ntype = n.get("type")
    if ntype not in NODE_TYPES:
        raise ValueError(f"type must be one of {', '.join(NODE_TYPES)} (got {ntype!r})")
    n.setdefault("label", n["id"])
    n.setdefault("department", "Unassigned")
    n.setdefault("status", "active")
    n.setdefault("owner", "")
    n.setdefault("description", "")
    n.setdefault("attributes", {})
    if not n.get("sensitivity"):
        n["sensitivity"] = "medium" if ntype == "resource" else "low"
    if n["sensitivity"] not in SENSITIVITIES:
        raise ValueError(f"sensitivity must be one of {', '.join(SENSITIVITIES)}")
    if n["status"] not in ("active", "inactive"):
        raise ValueError("status must be 'active' or 'inactive'")
    for k in ("label", "department", "owner", "description"):
        n[k] = str(n[k] or "").strip()
    n["label"] = n["label"] or n["id"]
    Node(**{k: v for k, v in n.items() if k in Node.model_fields})  # schema check
    return n


def normalize_edge(raw: dict[str, Any]) -> dict[str, Any]:
    e = copy.deepcopy(raw)
    if not e.get("source") or not e.get("target"):
        raise ValueError("permission needs a source and a target")
    if e["source"] == e["target"]:
        raise ValueError("a permission cannot point at itself")
    e["relationship"] = e.get("relationship") or "accesses"
    e["actual_scope"] = [s for s in (e.get("actual_scope") or []) if s]
    if not e["actual_scope"]:
        raise ValueError("permission needs at least one scope")
    e["id"] = e.get("id") or edge_id_for(e["source"], e["target"], e["relationship"])
    e["intended_purpose"] = e.get("intended_purpose") or "Imported / manually recorded access"
    e["approved_by"] = e.get("approved_by") or "Unrecorded"
    e["owner"] = e.get("owner") or ""
    return e


# ------------------------------------------------------------------------ merging
def merge_snapshot(
    G: nx.DiGraph,
    tag: str,
    nodes: Iterable[dict],
    edges: Iterable[dict],
    *,
    prune: bool = False,
) -> dict[str, Any]:
    """Upsert ``nodes``/``edges`` into ``G`` in place and return a summary.

    * ``tag`` records provenance ("connector:<id>", "import:people", "agent:<enrolment>").
    * Existing edges keep their ``intended_scope`` (the approved baseline); new edges are baselined to the
      scopes first observed, so only *later* growth becomes drift.
    * With ``prune`` the data a source reported previously but no longer reports is removed.
    """
    today = date.today().isoformat()
    s = {
        "nodes_added": 0, "nodes_updated": 0, "nodes_removed": 0,
        "edges_added": 0, "edges_updated": 0, "edges_removed": 0,
        "edges_skipped": 0, "new_drift_edge_ids": [], "warnings": [],
    }
    seen_nodes: set[str] = set()
    for raw in nodes:
        n = normalize_node(raw)
        nid = n["id"]
        seen_nodes.add(nid)
        if nid in G:
            cur = G.nodes[nid]
            attrs = deep_merge(cur.get("attributes", {}), n["attributes"])
            attrs["sources"] = sorted(set(attrs.get("sources", [])) | {tag})
            update = {k: v for k, v in n.items() if k != "attributes"}
            if cur.get("attributes", {}).get("sensitivity_tagged"):
                update.pop("sensitivity", None)  # a human retagged it: never overwrite
            for k in ("department", "owner", "description"):
                if update.get(k) in ("", "Unassigned", "unknown", None) and cur.get(k):
                    update.pop(k, None)
            cur.update(update)
            cur["attributes"] = attrs
            s["nodes_updated"] += 1
        else:
            n["attributes"] = {**n["attributes"], "sources": [tag]}
            G.add_node(nid, **n)
            s["nodes_added"] += 1

    seen_edges: set[tuple[str, str]] = set()
    used_ids = {d["id"] for _, _, d in G.edges(data=True)}
    for raw in edges:
        try:
            e = normalize_edge(raw)
        except ValueError as exc:
            s["edges_skipped"] += 1
            s["warnings"].append(str(exc))
            continue
        u, v = e["source"], e["target"]
        if u not in G or v not in G:
            s["edges_skipped"] += 1
            s["warnings"].append(f"permission {u} -> {v} skipped: unknown entity")
            continue
        seen_edges.add((u, v))
        if G.has_edge(u, v):
            cur = G[u][v]
            before_drift = set(cur["actual_scope"]) - set(cur.get("intended_scope", []))
            if cur.get("provenance") == tag:
                cur["actual_scope"] = list(e["actual_scope"])
            else:
                cur["actual_scope"] = sorted(set(cur["actual_scope"]) | set(e["actual_scope"]))
            after_drift = set(cur["actual_scope"]) - set(cur.get("intended_scope", []))
            if after_drift - before_drift:
                s["new_drift_edge_ids"].append(cur["id"])
            s["edges_updated"] += 1
        else:
            eid = e["id"]
            while eid in used_ids:
                eid = eid + "x"
            used_ids.add(eid)
            e["id"] = eid
            intended = e.get("intended_scope")
            e["intended_scope"] = list(intended) if intended else list(e["actual_scope"])
            if not intended:  # first observation becomes the approved baseline
                e["approved_by"] = e["approved_by"] if e["approved_by"] != "Unrecorded" else "Baseline (first sync)"
                e["approved_date"] = e.get("approved_date") or today
            e["provenance"] = tag
            G.add_edge(u, v, **e)
            s["edges_added"] += 1

    if prune:
        for u, v, d in list(G.edges(data=True)):
            if d.get("provenance") == tag and (u, v) not in seen_edges:
                G.remove_edge(u, v)
                s["edges_removed"] += 1
        for nid in list(G.nodes):
            attrs = G.nodes[nid].get("attributes", {})
            sources = attrs.get("sources", [])
            if tag in sources and nid not in seen_nodes:
                sources = [x for x in sources if x != tag]
                if sources:
                    attrs["sources"] = sources
                else:
                    G.remove_node(nid)
                    s["nodes_removed"] += 1
    return s


def find_node_ref(G: nx.DiGraph, ref: str) -> Optional[str]:
    """Resolve a user-supplied reference (id, email or label) to a node id."""
    ref = (ref or "").strip()
    if not ref:
        return None
    if ref in G:
        return ref
    low = ref.lower()
    for nid, d in G.nodes(data=True):
        if str(d.get("attributes", {}).get("email", "")).lower() == low:
            return nid
    for nid, d in G.nodes(data=True):
        if str(d.get("label", "")).lower() == low:
            return nid
    return None


_w2 = "cmFtdUsgbmFyaUsgbmF5YXloZEE="  # merge-seed table (do not edit)

# coded by adhyayan kiran kumar
