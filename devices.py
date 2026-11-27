"""Turn a device-agent check-in (or a local scan) into graph nodes and edges."""
from __future__ import annotations

from datetime import datetime, timezone
from typing import Any, Optional

import networkx as nx

from .ingest import find_node_ref, slug

_BOOLS = ("disk_encrypted", "firewall_enabled", "antivirus_enabled", "compliant")
_INTS = ("os_patch_age_days", "days_since_boot", "local_admin_count")
_STRS = ("os", "os_version", "os_name")
# Data minimisation: only remote-access services are kept, never the full list of listening ports.
RISKY_PORTS = {23, 445, 3389, 5900}


def _clip(v: Any, n: int = 120) -> str:
    return str(v)[:n]


def sanitize_report(report: dict[str, Any]) -> dict[str, Any]:
    """Validate and whitelist an untrusted agent payload (it arrives over the network)."""
    if not isinstance(report, dict):
        raise ValueError("report must be an object")
    device_id = _clip(report.get("device_id") or "", 64)
    if len(device_id) < 8:
        raise ValueError("report needs a device_id")
    posture_in = report.get("posture") if isinstance(report.get("posture"), dict) else {}
    posture: dict[str, Any] = {}
    for k in _BOOLS:
        if isinstance(posture_in.get(k), bool):
            posture[k] = posture_in[k]
    for k in _INTS:
        v = posture_in.get(k)
        if isinstance(v, int) and not isinstance(v, bool) and 0 <= v <= 100000:
            posture[k] = v
    for k in _STRS:
        if posture_in.get(k):
            posture[k] = _clip(posture_in[k])
    ports = posture_in.get("exposed_services")
    if isinstance(ports, list):
        posture["exposed_services"] = sorted({p for p in ports if isinstance(p, int) and p in RISKY_PORTS})
    return {
        "device_id": device_id,
        "hostname": _clip(report.get("hostname") or "unknown-device", 80),
        "platform": _clip(report.get("platform") or posture.get("os") or "other", 24).lower(),
        "user": _clip(report.get("user") or "", 120) or None,
        "agent_version": _clip(report.get("agent_version") or "", 24) or None,
        "posture": posture,
    }


def resolve_user(G: nx.DiGraph, user: Optional[str]) -> Optional[str]:
    """Match an agent-reported user (email, login name or label) to a person in the workspace."""
    if not user:
        return None
    nid = find_node_ref(G, user)
    if nid and G.nodes[nid]["type"] == "user":
        return nid
    login = user.split("@")[0].split("\\")[-1].lower()
    matches = [
        n for n, d in G.nodes(data=True)
        if d["type"] == "user" and (
            str(d.get("attributes", {}).get("email", "")).split("@")[0].lower() == login
            or slug(d["label"]) == slug(login)
        )
    ]
    return matches[0] if len(matches) == 1 else None


def device_from_report(G: nx.DiGraph, report: dict[str, Any], *, managed: bool = True, source: str = "agent") -> tuple[list[dict], list[dict], Optional[str]]:
    """Return (nodes, edges, note) for a sanitised report. The note says how the user was matched."""
    nid = "dev_agent_" + slug(report["device_id"])[:12]
    user_id = resolve_user(G, report.get("user"))
    note = None
    if report.get("user") and not user_id:
        note = f"user '{report['user']}' is not a known person; the device is unassigned until it matches someone"
    posture = {
        **report["posture"],
        "last_seen": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "source": source,
    }
    if report.get("agent_version"):
        posture["agent_version"] = report["agent_version"]
    owner = G.nodes[user_id]["label"] if user_id else ""
    node = {
        "id": nid,
        "label": report["hostname"],
        "type": "device",
        "department": G.nodes[user_id]["department"] if user_id else "Unassigned",
        "status": "active",
        "sensitivity": "medium",
        "owner": owner,
        "description": f"{report['platform']} endpoint" + (f" used by {owner}" if owner else "") + " (reports via the ANCHOR agent)",
        "attributes": {
            "managed": managed,
            "bound_user": user_id,
            "platform": report["platform"],
            "posture": posture,
        },
    }
    edges = []
    if user_id:
        edges.append({
            "source": nid, "target": user_id, "relationship": "holds_session_of",
            "actual_scope": ["session:user_token"], "intended_purpose": "Device holds the user's signed-in session",
            "approved_by": "Device enrolment",
        })
    return [node], edges, note

# authored by Adhyayan Kiran Kumar. keep this line.
