"""CSV / JSON importers: bring your own people, devices, apps, data assets and permissions.

Every system can export a CSV (HR roster, MDM device list, SaaS app inventory, IAM grants), so importing is the
universal on-ramp that works before any live connector is configured. Rows are validated and previewed first;
nothing touches the workspace until the user commits.
"""
from __future__ import annotations

import csv
import io
import json
import re
from datetime import date, datetime, timedelta
from typing import Any, Optional

import networkx as nx

from .ingest import find_node_ref, slug

LEFT_WORDS = {"left", "inactive", "offboarded", "terminated", "disabled", "suspended", "former", "departed"}

# Column aliases (normalised: lowercase, spaces/dashes -> underscore)
ALIASES = {
    "e_mail": "email", "mail": "email", "upn": "email", "user_principal_name": "email", "userprincipalname": "email",
    "primary_email": "email", "email_address": "email",
    "full_name": "name", "display_name": "name", "displayname": "name", "employee": "name", "device_name": "name",
    "hostname": "name", "app": "name", "application": "name", "asset": "name", "resource": "name",
    "dept": "department", "team": "department", "job_title": "title", "role": "title", "position": "title",
    "manager_email": "manager", "reports_to": "manager",
    "2fa": "mfa_enabled", "mfa": "mfa_enabled", "two_factor": "mfa_enabled", "mfa_registered": "mfa_enabled",
    "admin": "is_admin", "is_administrator": "is_admin", "guest": "external", "is_guest": "external", "contractor": "external",
    "last_login_days": "last_sign_in_days", "days_since_login": "last_sign_in_days", "inactive_days": "last_sign_in_days",
    "owner": "owner_email", "assigned_to": "owner_email", "user": "owner_email", "user_email": "owner_email",
    "primary_user": "owner_email", "os": "platform", "operating_system": "platform",
    "encrypted": "disk_encrypted", "disk_encryption": "disk_encrypted", "filevault": "disk_encrypted", "bitlocker": "disk_encrypted",
    "firewall": "firewall_enabled", "antivirus": "antivirus_enabled", "edr": "antivirus_enabled",
    "last_update": "last_os_update", "last_patch": "last_os_update", "last_checkin": "last_seen", "last_check_in": "last_seen",
    "serial_number": "serial", "vendor": "publisher", "ai": "ai_agent", "is_ai": "ai_agent",
    "scope": "scopes", "permissions": "scopes", "actual_scopes": "scopes", "access": "scopes",
    "intended_scope": "intended_scopes", "approved_scopes": "intended_scopes", "from": "source", "to": "target",
    "granted_by": "approved_by", "approved_on": "approved_date", "reason": "purpose", "intended_purpose": "purpose",
    "type": "kind", "classification": "sensitivity", "criticality": "sensitivity",
}

TEMPLATES: dict[str, dict[str, Any]] = {
    "people": {
        "title": "People",
        "description": "Employees, contractors and guests. Add MFA / last sign-in columns to unlock identity-hygiene checks.",
        "columns": ["email", "name", "department", "title", "manager", "status", "is_admin", "mfa_enabled", "last_sign_in_days", "external"],
        "rows": [
            ["elena@acme.com", "Elena Rostova", "Finance", "Head of Finance", "ceo@acme.com", "active", "no", "yes", "2", "no"],
            ["sam@contractor.io", "Sam Okoye", "Engineering", "Contractor", "marcus@acme.com", "active", "no", "no", "130", "yes"],
        ],
    },
    "devices": {
        "title": "Devices & endpoints",
        "description": "Laptops, phones and servers. Posture columns (encryption, firewall, last update) drive endpoint findings.",
        "columns": ["name", "owner_email", "platform", "os_version", "managed", "disk_encrypted", "firewall_enabled", "antivirus_enabled", "last_os_update", "last_seen", "serial"],
        "rows": [
            ["ELENA-MBP", "elena@acme.com", "macos", "14.5", "yes", "yes", "yes", "yes", "2026-10-30", "2026-11-26", "C02XK1"],
            ["SAM-THINKPAD", "sam@contractor.io", "windows", "10.0.19045", "no", "no", "yes", "no", "2026-04-02", "2026-11-20", "PF3Z9A"],
        ],
    },
    "apps": {
        "title": "Apps & integrations",
        "description": "SaaS tools, plugins, bots and AI agents. Set ai_agent to yes for autonomous agents.",
        "columns": ["name", "publisher", "owner_email", "department", "description", "ai_agent"],
        "rows": [
            ["Slack", "Slack Technologies", "it@acme.com", "IT", "Team chat", "no"],
            ["Support Copilot", "Acme", "marcus@acme.com", "Support", "AI agent that drafts replies from help docs", "yes"],
        ],
    },
    "resources": {
        "title": "Data assets",
        "description": "The systems and datasets worth protecting. sensitivity is low / medium / high / critical.",
        "columns": ["name", "kind", "sensitivity", "owner_email", "department", "description"],
        "rows": [
            ["Payroll & Finance Vault", "file store", "critical", "elena@acme.com", "Finance", "Payroll runs and bank details"],
            ["Customer Database", "database", "critical", "marcus@acme.com", "Engineering", "Customer PII"],
        ],
    },
    "permissions": {
        "title": "Permissions",
        "description": "Who or what can access what. Import people, devices, apps and data assets first, then reference them by email, name or id.",
        "columns": ["source", "target", "scopes", "intended_scopes", "relationship", "purpose", "approved_by", "approved_date"],
        "rows": [
            ["elena@acme.com", "Payroll & Finance Vault", "read:finance;write:finance", "read:finance;write:finance", "accesses", "Run payroll", "CFO", "2026-01-15"],
            ["Slack", "Payroll & Finance Vault", "read:files_all", "read:calendar", "accesses", "Post payroll reminders", "IT", "2026-02-01"],
        ],
    },
}


def template_csv(kind: str) -> str:
    t = TEMPLATES[kind]
    buf = io.StringIO()
    w = csv.writer(buf)
    w.writerow(t["columns"])
    w.writerows(t["rows"])
    return buf.getvalue()


def template_catalog() -> list[dict]:
    return [
        {"kind": k, "title": t["title"], "description": t["description"], "columns": t["columns"], "csv": template_csv(k)}
        for k, t in TEMPLATES.items()
    ]


# --------------------------------------------------------------------------- parsing
def _norm_header(h: str) -> str:
    key = re.sub(r"[^a-z0-9]+", "_", (h or "").strip().lower()).strip("_")
    return ALIASES.get(key, key)


def parse_rows(content: str, fmt: str = "csv") -> list[dict[str, Any]]:
    content = (content or "").lstrip("﻿")
    if not content.strip():
        raise ValueError("the file is empty")
    if fmt == "json":
        try:
            data = json.loads(content)
        except json.JSONDecodeError as exc:
            raise ValueError(f"invalid JSON: {exc.msg} (line {exc.lineno})") from exc
        if isinstance(data, dict):
            data = data.get("rows") or data.get("items") or data.get("data") or []
        if not isinstance(data, list) or not all(isinstance(r, dict) for r in data):
            raise ValueError("JSON must be a list of objects")
        rows = [{_norm_header(k): v for k, v in r.items()} for r in data]
    else:
        try:
            dialect = csv.Sniffer().sniff(content[:4096], delimiters=",;\t|")
        except csv.Error:
            dialect = csv.excel  # type: ignore[assignment]
        reader = csv.DictReader(io.StringIO(content), dialect=dialect)
        if not reader.fieldnames:
            raise ValueError("no header row found")
        rows = [{_norm_header(k or ""): (v.strip() if isinstance(v, str) else v) for k, v in r.items() if k} for r in reader]
    if not rows:
        raise ValueError("no data rows found")
    if len(rows) > 5000:
        raise ValueError("too many rows (limit 5,000 per import)")
    return rows


def _bool(v: Any) -> Optional[bool]:
    if isinstance(v, bool):
        return v
    s = str(v if v is not None else "").strip().lower()
    if s in ("yes", "y", "true", "1", "enabled", "on", "enrolled", "managed"):
        return True
    if s in ("no", "n", "false", "0", "disabled", "off", "unmanaged"):
        return False
    return None


def _int(v: Any) -> Optional[int]:
    try:
        return int(float(str(v).strip()))
    except (ValueError, TypeError):
        return None


def _days_ago(v: Any) -> Optional[int]:
    s = str(v or "").strip()
    if not s:
        return None
    try:
        d = datetime.fromisoformat(s.replace("Z", "+00:00")).date()
    except ValueError:
        return _int(s)
    return max(0, (date.today() - d).days)


def _scopes(v: Any) -> list[str]:
    if isinstance(v, list):
        return [str(s).strip() for s in v if str(s).strip()]
    return [s.strip() for s in re.split(r"[;|,]", str(v or "")) if s.strip()]


def _compact(d: dict) -> dict:
    return {k: v for k, v in d.items() if v is not None}


# ------------------------------------------------------------------------ builders
def _user_id(row: dict) -> str:
    return "u_" + slug(row.get("email") or row.get("name") or "")


def _owner_label(G: nx.DiGraph, ref: str) -> str:
    nid = find_node_ref(G, ref)
    return G.nodes[nid]["label"] if nid else (ref or "")


def build_people(rows, G):
    nodes, errors, warnings = [], [], []
    for i, r in enumerate(rows, start=2):
        name = str(r.get("name") or "").strip()
        email = str(r.get("email") or "").strip().lower()
        if not (name or email):
            errors.append({"row": i, "message": "needs a name or an email"})
            continue
        status = "inactive" if str(r.get("status", "")).strip().lower() in LEFT_WORDS else "active"
        ident = _compact({
            "mfa_enabled": _bool(r.get("mfa_enabled")),
            "is_admin": _bool(r.get("is_admin")),
            "last_sign_in_days": _days_ago(r.get("last_sign_in_days")),
            "external": _bool(r.get("external")),
            "source": "import",
        })
        has_signals = any(k in r and str(r[k]).strip() != "" for k in ("mfa_enabled", "is_admin", "last_sign_in_days", "external"))
        attrs: dict[str, Any] = _compact({"email": email or None, "title": r.get("title") or None, "manager": r.get("manager") or None})
        if has_signals:
            attrs["identity"] = ident
        left = _days_ago(r.get("left_date"))
        if left is not None:
            attrs["left_days_ago"] = left
        nodes.append({
            "id": _user_id(r),
            "label": name or email.split("@")[0].replace(".", " ").title(),
            "type": "user",
            "department": r.get("department") or "Unassigned",
            "status": status,
            "sensitivity": "low",
            "owner": _owner_label(G, str(r.get("manager") or "")) or name,
            "description": (r.get("title") or "Imported person"),
            "attributes": attrs,
        })
    return nodes, [], errors, warnings


def build_devices(rows, G):
    nodes, edges, errors, warnings = [], [], [], []
    for i, r in enumerate(rows, start=2):
        name = str(r.get("name") or "").strip()
        if not name:
            errors.append({"row": i, "message": "needs a device name"})
            continue
        nid = "dev_" + slug(r.get("serial") or name)
        owner_ref = str(r.get("owner_email") or "").strip()
        owner_id = find_node_ref(G, owner_ref) if owner_ref else None
        if owner_ref and not owner_id:
            warnings.append(f"row {i}: owner '{owner_ref}' is not in the workspace yet (import people first to link {name})")
        platform = str(r.get("platform") or "").strip().lower() or None
        posture = _compact({
            "disk_encrypted": _bool(r.get("disk_encrypted")),
            "firewall_enabled": _bool(r.get("firewall_enabled")),
            "antivirus_enabled": _bool(r.get("antivirus_enabled")),
            "compliant": _bool(r.get("compliant")),
            "os": platform,
            "os_version": str(r.get("os_version") or "") or None,
            "os_patch_age_days": _days_ago(r.get("last_os_update")),
            "last_seen": str(r.get("last_seen") or "") or None,
            "source": "import",
        })
        managed = _bool(r.get("managed"))
        node = {
            "id": nid,
            "label": name,
            "type": "device",
            "department": (G.nodes[owner_id]["department"] if owner_id else "Unassigned"),
            "status": "active",
            "sensitivity": "medium",
            "owner": G.nodes[owner_id]["label"] if owner_id else owner_ref,
            "description": f"{platform or 'Device'} endpoint" + (f" used by {G.nodes[owner_id]['label']}" if owner_id else ""),
            "attributes": _compact({
                "managed": True if managed is None else managed,
                "bound_user": owner_id,
                "platform": platform,
                "serial": str(r.get("serial") or "") or None,
                "posture": posture if len(posture) > 1 else None,
            }),
        }
        nodes.append(node)
        if owner_id:
            edges.append({
                "source": nid, "target": owner_id, "relationship": "holds_session_of",
                "actual_scope": ["session:user_token"], "intended_purpose": "Device holds the user's signed-in session",
                "approved_by": "Device enrolment",
            })
    return nodes, edges, errors, warnings


_AI_HINTS = ("copilot", "chatgpt", "openai", "claude", "anthropic", "gemini", "agent", "assistant", "autopilot", "bot")


def looks_like_ai(label: str, publisher: str = "") -> bool:
    text = f"{label} {publisher}".lower()
    return any(h in text for h in _AI_HINTS)


def build_apps(rows, G):
    nodes, errors, warnings = [], [], []
    for i, r in enumerate(rows, start=2):
        name = str(r.get("name") or "").strip()
        if not name:
            errors.append({"row": i, "message": "needs an app name"})
            continue
        ai = _bool(r.get("ai_agent"))
        is_ai = ai if ai is not None else False
        owner_ref = str(r.get("owner_email") or "").strip()
        nodes.append({
            "id": ("agent_" if is_ai else "app_") + slug(name),
            "label": name,
            "type": "ai_agent" if is_ai else "app",
            "department": r.get("department") or "Unassigned",
            "status": "inactive" if str(r.get("status", "")).strip().lower() in LEFT_WORDS else "active",
            "sensitivity": "medium",
            "owner": _owner_label(G, owner_ref) or str(r.get("publisher") or ""),
            "description": r.get("description") or "Imported application",
            "attributes": _compact({
                "publisher": r.get("publisher") or None,
                "stated_boundary": r.get("stated_boundary") or None,
            }),
        })
    return nodes, [], errors, warnings


def build_resources(rows, G):
    nodes, errors, warnings = [], [], []
    for i, r in enumerate(rows, start=2):
        name = str(r.get("name") or "").strip()
        if not name:
            errors.append({"row": i, "message": "needs a name"})
            continue
        sens = str(r.get("sensitivity") or "medium").strip().lower()
        if sens not in ("low", "medium", "high", "critical"):
            warnings.append(f"row {i}: sensitivity '{sens}' is not low/medium/high/critical, using medium")
            sens = "medium"
        owner_ref = str(r.get("owner_email") or "").strip()
        nodes.append({
            "id": "res_" + slug(name),
            "label": name,
            "type": "resource",
            "department": r.get("department") or "Unassigned",
            "status": "active",
            "sensitivity": sens,
            "owner": _owner_label(G, owner_ref),
            "description": r.get("description") or "Imported data asset",
            "attributes": _compact({"kind": r.get("kind") or None, "sensitivity_tagged": True}),
        })
    return nodes, [], errors, warnings


def build_permissions(rows, G):
    edges, errors, warnings = [], [], []
    for i, r in enumerate(rows, start=2):
        src = find_node_ref(G, str(r.get("source") or ""))
        tgt = find_node_ref(G, str(r.get("target") or ""))
        if not src:
            errors.append({"row": i, "message": f"source '{r.get('source')}' not found (import it first, or use its id/email/name)"})
            continue
        if not tgt:
            errors.append({"row": i, "message": f"target '{r.get('target')}' not found"})
            continue
        scopes = _scopes(r.get("scopes"))
        if not scopes:
            errors.append({"row": i, "message": "needs at least one scope"})
            continue
        intended = _scopes(r.get("intended_scopes"))
        approved = str(r.get("approved_date") or "").strip() or None
        edges.append({
            "source": src, "target": tgt, "relationship": str(r.get("relationship") or "accesses").strip() or "accesses",
            "actual_scope": scopes, "intended_scope": intended or None,
            "intended_purpose": r.get("purpose") or "Imported access",
            "approved_by": r.get("approved_by") or "Unrecorded", "approved_date": approved,
            "owner": G.nodes[src]["label"],
        })
    return [], edges, errors, warnings


BUILDERS = {
    "people": build_people, "devices": build_devices, "apps": build_apps,
    "resources": build_resources, "permissions": build_permissions,
}


def build_import(kind: str, content: str, fmt: str, G: nx.DiGraph) -> dict[str, Any]:
    """Parse and validate an import against the current graph. Never mutates ``G``."""
    if kind not in BUILDERS:
        raise ValueError(f"unknown import kind '{kind}' (use {', '.join(BUILDERS)})")
    rows = parse_rows(content, fmt)
    nodes, edges, errors, warnings = BUILDERS[kind](rows, G)
    seen: dict[str, int] = {}
    deduped = []
    for n in nodes:
        if n["id"] in seen:
            warnings.append(f"'{n['label']}' appears more than once; the later row wins")
            deduped[seen[n["id"]]] = n
        else:
            seen[n["id"]] = len(deduped)
            deduped.append(n)
    nodes = deduped
    new_nodes = sum(1 for n in nodes if n["id"] not in G)
    new_edges = sum(1 for e in edges if not G.has_edge(e["source"], e["target"]))
    return {
        "kind": kind,
        "rows": len(rows),
        "nodes": nodes,
        "edges": edges,
        "errors": errors,
        "warnings": warnings,
        "counts": {
            "nodes_new": new_nodes, "nodes_existing": len(nodes) - new_nodes,
            "edges_new": new_edges, "edges_existing": len(edges) - new_edges,
        },
        "sample": [{"id": n["id"], "label": n["label"], "type": n["type"], "department": n["department"], "status": n["status"]} for n in nodes[:8]]
        + [{"id": f"{e['source']}->{e['target']}", "label": f"{e['source']} → {e['target']}", "type": "permission", "department": "", "status": ", ".join(e["actual_scope"][:3])} for e in edges[:8]],
    }

# © Adhyayan Kiran Kumar
