"""Deterministic Layer 1 detectors and the Organisation Risk Score.

Nothing in this module calls an LLM. Every finding is derived from the graph and
carries explicit evidence (node ids, edge ids and path chains).
"""
from __future__ import annotations

import networkx as nx

from .graph_engine import (
    SEVERITY_RANK,
    drifted_scopes,
    effective_view,
    is_privileged_scope,
    is_sensitive,
    label_of,
    make_chain,
    paths_between,
)
from .models import Evidence, Finding, PathChain, RecommendedAction, RiskScore

SEVERITY_WEIGHT = {"critical": 15, "high": 8, "medium": 4, "low": 1}
# Hidden (transitive, 2+ hop) reach of third-party apps / AI agents into sensitive assets.
HIDDEN_REACH_WEIGHT = {"critical": 6, "high": 3}
HIDDEN_REACH_CAP = 36
AI_PATH_CUTOFF = 4


def _sorted_findings(findings: list[Finding]) -> list[Finding]:
    return sorted(findings, key=lambda f: (SEVERITY_RANK[f.severity], f.category, f.id))


# --------------------------------------------------------------------- afterlife
def detect_permission_afterlife(G: nx.DiGraph) -> list[Finding]:
    """Inactive identities that still hold permissions, and unmanaged devices tied to them."""
    findings: list[Finding] = []
    view = effective_view(G)

    for nid, d in G.nodes(data=True):
        if d.get("status") == "inactive" and G.out_degree(nid) > 0:
            out_edges = [G[nid][v] for v in G.successors(nid)]
            edge_ids = [e["id"] for e in out_edges]
            sensitive = sorted(n for n in nx.descendants(view, nid) if is_sensitive(G, n))
            paths = [
                make_chain(G, min(paths_between(G, nid, t, cutoff=4, limit=1) or [[nid, t]], key=len))
                for t in sensitive
                if paths_between(G, nid, t, cutoff=4, limit=1)
            ]
            facts = [
                f"{d['label']} is marked inactive"
                + (f" (left {d['attributes']['left_days_ago']} days ago)" if d.get("attributes", {}).get("left_days_ago") else "")
                + f" but still holds {len(edge_ids)} live permission edge(s).",
            ]
            for e in out_edges:
                facts.append(
                    f"{e['id']}: {label_of(G, e['source'])} -> {label_of(G, e['target'])} "
                    f"[{', '.join(e['actual_scope'])}]"
                )
            if sensitive:
                facts.append(
                    "Theoretical reachability: "
                    + ", ".join(label_of(G, s) for s in sensitive)
                    + " can be reached through these permissions."
                )
            findings.append(
                Finding(
                    id=f"F-AFTERLIFE-{nid}",
                    category="permission_afterlife",
                    severity="critical",
                    observation="confirmed_observation",
                    title=f"Permission Afterlife: {d['label']} is inactive but still has access",
                    summary=(
                        f"{d['label']} no longer works here, yet {len(edge_ids)} permission edge(s) remain active, "
                        f"reaching {len(sensitive)} sensitive asset(s)."
                    ),
                    subject_node_id=nid,
                    evidence=Evidence(
                        node_ids=[nid] + sorted({e["target"] for e in out_edges} | set(sensitive)),
                        edge_ids=edge_ids,
                        paths=paths,
                        facts=facts,
                    ),
                    recommended_action=RecommendedAction(
                        action="revoke_edge", edge_ids=edge_ids, label=f"Revoke all access held by {d['label']}"
                    ),
                    score_weight=SEVERITY_WEIGHT["critical"],
                )
            )

    # Unmanaged devices tied to an inactive user that still hold live permissions.
    for nid, d in G.nodes(data=True):
        if d.get("type") != "device" or d.get("attributes", {}).get("managed", True):
            continue
        tied_users = {p for p in G.predecessors(nid) if G.nodes[p].get("status") == "inactive"}
        bound = d.get("attributes", {}).get("bound_user")
        if bound and bound in G and G.nodes[bound].get("status") == "inactive":
            tied_users.add(bound)
        if not tied_users or G.out_degree(nid) == 0:
            continue
        out_edges = [G[nid][v] for v in G.successors(nid)]
        edge_ids = [e["id"] for e in out_edges]
        sensitive = sorted(n for n in nx.descendants(view, nid) if is_sensitive(G, n))
        paths = []
        for t in sensitive:
            ps = paths_between(G, nid, t, cutoff=4, limit=1)
            if ps:
                paths.append(make_chain(G, ps[0]))
        owner_names = ", ".join(label_of(G, u) for u in sorted(tied_users))
        facts = [
            f"{d['label']} is unmanaged and non-compliant, tied to inactive user {owner_names}.",
        ]
        if d.get("attributes", {}).get("token_status"):
            facts.append(f"Token status: {d['attributes']['token_status']}"
                         + (f" ({d['attributes']['token_age_days']} days old)" if d["attributes"].get("token_age_days") else "") + ".")
        for e in out_edges:
            facts.append(f"{e['id']}: {label_of(G, e['source'])} -> {label_of(G, e['target'])} [{', '.join(e['actual_scope'])}]")
        if sensitive:
            facts.append("Theoretical reachability: " + ", ".join(label_of(G, s) for s in sensitive) + " via this device's tokens.")
        findings.append(
            Finding(
                id=f"F-AFTERLIFE-{nid}",
                category="permission_afterlife",
                severity="critical",
                observation="confirmed_observation",
                title=f"Permission Afterlife: {d['label']} is unmanaged and still holds a live token",
                summary=(
                    f"Unmanaged device {d['label']} belongs to inactive user {owner_names} and still holds "
                    f"{len(edge_ids)} synced token(s)."
                ),
                subject_node_id=nid,
                evidence=Evidence(
                    node_ids=[nid] + sorted(tied_users | {e["target"] for e in out_edges} | set(sensitive)),
                    edge_ids=edge_ids,
                    paths=paths,
                    facts=facts,
                ),
                recommended_action=RecommendedAction(
                    action="revoke_edge", edge_ids=edge_ids, label=f"Revoke tokens held by {d['label']}"
                ),
                score_weight=SEVERITY_WEIGHT["critical"],
            )
        )
    return _sorted_findings(findings)


# ------------------------------------------------------------------------- drift
def detect_purpose_drift(G: nx.DiGraph) -> list[Finding]:
    """Edges whose actual scope exceeds the approved (intended) scope."""
    findings: list[Finding] = []
    view = effective_view(G)
    for u, v, e in G.edges(data=True):
        extra = drifted_scopes(e)
        if not extra:
            continue
        tgt = G.nodes[v]
        severe = is_privileged_scope(extra) or tgt.get("sensitivity") in ("high", "critical")
        severity = "high" if severe else "medium"
        sensitive = sorted(n for n in nx.descendants(view, u) if is_sensitive(G, n)) if view.has_node(u) else []
        paths = []
        for t in sensitive:
            ps = paths_between(G, u, t, cutoff=4, limit=1)
            if ps:
                paths.append(make_chain(G, ps[0]))
        facts = [
            f"{e['id']}: {label_of(G, u)} -> {label_of(G, v)} was approved for [{', '.join(e['intended_scope'])}] "
            f"('{e['intended_purpose']}').",
            f"Observed scope is [{', '.join(e['actual_scope'])}]. Excess permissions: {', '.join(extra)}.",
        ]
        if sensitive:
            facts.append("Theoretical reachability: " + ", ".join(label_of(G, s) for s in sensitive) + ".")
        findings.append(
            Finding(
                id=f"F-DRIFT-{e['id']}",
                category="purpose_drift",
                severity=severity,
                observation="confirmed_observation",
                title=f"Purpose Drift: {label_of(G, u)} exceeds its approved scope on {label_of(G, v)}",
                summary=(
                    f"{label_of(G, u)} was approved for '{e['intended_purpose']}' but now holds "
                    f"{len(extra)} extra permission(s): {', '.join(extra)}."
                ),
                subject_node_id=u,
                evidence=Evidence(
                    node_ids=[u, v] + [s for s in sensitive if s not in (u, v)],
                    edge_ids=[e["id"]],
                    paths=paths,
                    facts=facts,
                ),
                recommended_action=RecommendedAction(
                    action="tighten_scope",
                    edge_ids=[e["id"]],
                    label=f"Tighten {label_of(G, u)} to its intended scope",
                ),
                score_weight=SEVERITY_WEIGHT[severity],
            )
        )
    return _sorted_findings(findings)


# --------------------------------------------------------------------- AI agents
def detect_ai_agent_exposure(G: nx.DiGraph) -> list[Finding]:
    """AI agents whose multi-hop reach extends into high/critical resources."""
    findings: list[Finding] = []
    view = effective_view(G)
    for nid, d in G.nodes(data=True):
        if d.get("type") != "ai_agent":
            continue
        reachable = nx.descendants(view, nid)
        sensitive = sorted(
            (n for n in reachable if is_sensitive(G, n)),
            key=lambda n: (G.nodes[n]["sensitivity"] != "critical", n),
        )
        if not sensitive:
            continue
        paths: list[PathChain] = []
        for t in sensitive:
            for p in nx.all_simple_paths(view, nid, t, cutoff=AI_PATH_CUTOFF):
                paths.append(make_chain(G, p))
        paths.sort(key=lambda c: (c.hops, c.nodes))
        critical = [n for n in sensitive if G.nodes[n]["sensitivity"] == "critical"]
        severity = "high" if critical else "medium"
        boundary = d.get("attributes", {}).get("stated_boundary")
        direct = {v for v in G.successors(nid)}
        facts = []
        if boundary:
            facts.append(f"{d['label']} stated boundary: \"{boundary}\".")
        facts.append(
            f"Theoretical reachability: {d['label']} can reach {len(sensitive)} sensitive resource(s): "
            + ", ".join(f"{label_of(G, n)} ({G.nodes[n]['sensitivity']})" for n in sensitive) + "."
        )
        for c in paths[:6]:
            facts.append("Path: " + " -> ".join(label_of(G, n) for n in c.nodes) + f" ({c.hops} hops)")
        indirect = [n for n in sensitive if n not in direct]
        edge_ids = sorted({eid for c in paths for eid in c.edge_ids})
        # Remediation: cut the first hop(s) of the agent that carry the exposure.
        first_hop_edges = sorted({c.edge_ids[0] for c in paths})
        findings.append(
            Finding(
                id=f"F-AIGUARD-{nid}",
                category="ai_agent_exposure",
                severity=severity,
                observation="theoretical_reachability",
                title=f"AI Agent Exposure: {d['label']} can reach {len(sensitive)} sensitive resource(s)",
                summary=(
                    f"{d['label']}"
                    + (f" (boundary: \"{boundary}\")" if boundary else "")
                    + f" can reach {', '.join(label_of(G, n) for n in sensitive)}"
                    + (f", {len(indirect)} of them through multi-hop chains." if indirect else ".")
                ),
                subject_node_id=nid,
                evidence=Evidence(
                    node_ids=[nid] + sorted(set(n for c in paths for n in c.nodes) - {nid}),
                    edge_ids=edge_ids,
                    paths=paths,
                    facts=facts,
                ),
                recommended_action=RecommendedAction(
                    action="revoke_edge",
                    edge_ids=first_hop_edges,
                    label=f"Revoke {d['label']}'s access that opens the exposure chain",
                ),
                score_weight=SEVERITY_WEIGHT[severity],
            )
        )
    return _sorted_findings(findings)


# ------------------------------------------------------------------ device posture
REMOTE_SERVICE_PORTS = {23: "Telnet", 445: "SMB file sharing", 3389: "Remote Desktop (RDP)", 5900: "VNC"}
SEVERITY_ORDER = ["low", "medium", "high", "critical"]


def _days_since(iso: str | None) -> int | None:
    if not iso:
        return None
    from datetime import datetime, timezone

    try:
        dt = datetime.fromisoformat(str(iso).replace("Z", "+00:00"))
    except ValueError:
        return None
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return max(0, (datetime.now(timezone.utc) - dt).days)


def _sensitive_reach(G: nx.DiGraph, view: nx.DiGraph, nid: str) -> list[str]:
    if not view.has_node(nid):
        return []
    return sorted(
        (n for n in nx.descendants(view, nid) if is_sensitive(G, n)),
        key=lambda n: (G.nodes[n]["sensitivity"] != "critical", n),
    )


def _reach_paths(G: nx.DiGraph, nid: str, targets: list[str], limit: int = 4) -> list[PathChain]:
    paths: list[PathChain] = []
    for t in targets[:limit]:
        ps = paths_between(G, nid, t, cutoff=4, limit=1)
        if ps:
            paths.append(make_chain(G, ps[0]))
    return paths


def _worst(levels: list[str]) -> str:
    return max(levels, key=SEVERITY_ORDER.index)


def detect_device_posture(G: nx.DiGraph) -> list[Finding]:
    """Endpoint hygiene for devices that report posture (agent, MDM connector or import).

    Only devices that carry an ``attributes.posture`` record are assessed; unknown values (``None``) are
    treated as unknown, never as bad. Severity is raised when the device can reach sensitive data, because
    a weak endpoint is only as dangerous as what its session can touch.
    """
    findings: list[Finding] = []
    view = effective_view(G)
    for nid, d in G.nodes(data=True):
        posture = d.get("attributes", {}).get("posture")
        if d.get("type") != "device" or not isinstance(posture, dict) or not posture:
            continue
        reach = _sensitive_reach(G, view, nid)
        touches = bool(reach)
        issues: list[tuple[str, str, list[str]]] = []  # (severity, fact, guidance)
        platform = str(d["attributes"].get("platform") or posture.get("os") or "").lower()

        if posture.get("disk_encrypted") is False:
            how = (
                "Turn on BitLocker (Settings > Privacy & security > Device encryption) and escrow the recovery key."
                if "win" in platform
                else "Turn on FileVault (System Settings > Privacy & Security > FileVault)."
                if "mac" in platform
                else "Enable full-disk encryption (LUKS on Linux, or the device's built-in encryption on mobile)."
            )
            issues.append(("high" if touches else "medium", "Disk is not encrypted: a lost or stolen device exposes its data and cached tokens.", [how]))
        exposed = [REMOTE_SERVICE_PORTS[p] for p in posture.get("exposed_services", []) if p in REMOTE_SERVICE_PORTS]
        if exposed:
            issues.append((
                "high" if touches else "medium",
                f"Remote-access services are listening on the network: {', '.join(exposed)}.",
                ["Disable the service, or restrict it to a VPN / allow-listed addresses (and require NLA for RDP)."],
            ))
        if posture.get("firewall_enabled") is False:
            issues.append(("medium", "The host firewall is turned off.", ["Turn the host firewall on for all network profiles."]))
        if posture.get("antivirus_enabled") is False:
            issues.append(("medium", "No active antivirus / endpoint protection was detected.", ["Enable the built-in protection (Defender / XProtect) or deploy your EDR agent."]))
        patch_age = posture.get("os_patch_age_days")
        if isinstance(patch_age, int) and patch_age > 60:
            sev = "high" if (patch_age > 120 and touches) else "medium"
            issues.append((sev, f"The last OS update was {patch_age} days ago.", ["Install pending OS updates and restart the device."]))
        boot = posture.get("days_since_boot")
        if isinstance(boot, int) and boot > 60:
            issues.append(("low", f"The device has not restarted for {boot} days, so updates are probably pending.", ["Restart the device to finish installing updates."]))
        if posture.get("compliant") is False:
            issues.append(("medium", "Your device-management (MDM) tool marks this device non-compliant.", ["Open the MDM console and resolve the failing compliance policies."]))
        stale = _days_since(posture.get("last_seen"))
        has_out = G.out_degree(nid) > 0
        if stale is not None and stale > 30:
            issues.append((
                "high" if has_out else "medium",
                f"The device has not checked in for {stale} days" + (" yet still holds live access." if has_out else "."),
                ["Confirm the device is still in use. If it is lost, retired or unreachable, quarantine it and revoke its sessions."],
            ))
        managed = d["attributes"].get("managed")
        if managed is False and touches:
            issues.append(("high", "An unmanaged device holds a session that can reach sensitive data.", ["Enrol the device in your management tool, or block it from sensitive apps."]))
        if not issues:
            continue

        severity = _worst([i[0] for i in issues])
        highs = sum(1 for i in issues if i[0] == "high")
        if severity == "high" and highs >= 3 and any(G.nodes[r]["sensitivity"] == "critical" for r in reach):
            severity = "critical"
        user = d["attributes"].get("bound_user")
        user_part = f" (used by {label_of(G, user)})" if user and user in G else ""
        facts = [f"{d['label']}{user_part}: {text}" for _, text, _ in issues]
        paths = _reach_paths(G, nid, reach)
        if reach:
            facts.append("Theoretical reachability: " + ", ".join(label_of(G, r) for r in reach) + " via this device's session.")
        out_edges = [G[nid][v]["id"] for v in G.successors(nid)]
        guidance: list[str] = []
        for _, _, g in issues:
            for step in g:
                if step not in guidance:
                    guidance.append(step)
        findings.append(
            Finding(
                id=f"F-DEVICE-{nid}",
                category="device_posture",
                severity=severity,  # type: ignore[arg-type]
                observation="confirmed_observation",
                title=f"Device posture: {d['label']} has {len(issues)} issue{'s' if len(issues) != 1 else ''}",
                summary=f"{d['label']}{user_part}: " + " ".join(text for _, text, _ in issues[:3]),
                subject_node_id=nid,
                evidence=Evidence(
                    node_ids=[nid] + ([user] if user and user in G else []) + [r for r in reach if r != nid],
                    edge_ids=out_edges,
                    paths=paths,
                    facts=facts,
                ),
                recommended_action=(
                    RecommendedAction(action="revoke_edge", edge_ids=out_edges, label=f"Quarantine {d['label']}: cut the access it holds")
                    if out_edges and severity in ("high", "critical")
                    else None
                ),
                guidance=guidance,
                score_weight=SEVERITY_WEIGHT[severity],
            )
        )
    return _sorted_findings(findings)


# ----------------------------------------------------------------- identity hygiene
DORMANT_DAYS = 90


def detect_identity_hygiene(G: nx.DiGraph) -> list[Finding]:
    """Account hygiene for identities that carry ``attributes.identity`` (connector or import data)."""
    findings: list[Finding] = []
    view = effective_view(G)
    for nid, d in G.nodes(data=True):
        attrs = d.get("attributes", {})
        ident = attrs.get("identity")
        if d.get("type") == "user" and isinstance(ident, dict) and d.get("status") == "active":
            reach = _sensitive_reach(G, view, nid)
            touches = bool(reach)
            admin = bool(ident.get("is_admin"))
            issues: list[tuple[str, str, list[str]]] = []
            if ident.get("mfa_enabled") is False:
                sev = "critical" if admin else "high" if touches else "medium"
                issues.append((
                    sev,
                    "Multi-factor authentication is not enabled" + (" on an administrator account." if admin else "."),
                    ["Require MFA for this account (Conditional Access / 2-Step Verification enforcement / org-wide 2FA)."],
                ))
            idle = ident.get("last_sign_in_days")
            if isinstance(idle, int) and idle > DORMANT_DAYS:
                issues.append((
                    "high" if touches else "medium",
                    f"The account has not signed in for {idle} days but is still active" + (" with access to sensitive data." if touches else "."),
                    ["Confirm the person is still here; suspend the account and revoke access if not."],
                ))
            if ident.get("external") and touches:
                issues.append((
                    "critical" if admin else "high",
                    "An external / guest identity can reach sensitive data.",
                    ["Review whether this external identity still needs access; time-box or remove it."],
                ))
            if not issues:
                continue
            severity = _worst([i[0] for i in issues])
            out_edges = [G[nid][v]["id"] for v in G.successors(nid)]
            revoke_worthy = any("not signed in" in t or "external" in t for _, t, _ in issues)
            guidance: list[str] = []
            for _, _, g in issues:
                for step in g:
                    if step not in guidance:
                        guidance.append(step)
            facts = [f"{d['label']}: {text}" for _, text, _ in issues]
            if reach:
                facts.append("Theoretical reachability: " + ", ".join(label_of(G, r) for r in reach) + ".")
            findings.append(
                Finding(
                    id=f"F-HYGIENE-{nid}",
                    category="identity_hygiene",
                    severity=severity,  # type: ignore[arg-type]
                    observation="confirmed_observation",
                    title=f"Identity hygiene: {d['label']} has {len(issues)} issue{'s' if len(issues) != 1 else ''}",
                    summary=f"{d['label']}: " + " ".join(text for _, text, _ in issues[:3]),
                    subject_node_id=nid,
                    evidence=Evidence(
                        node_ids=[nid] + [r for r in reach if r != nid],
                        edge_ids=out_edges,
                        paths=_reach_paths(G, nid, reach),
                        facts=facts,
                    ),
                    recommended_action=(
                        RecommendedAction(action="revoke_edge", edge_ids=out_edges, label=f"Revoke all access held by {d['label']}")
                        if revoke_worthy and out_edges
                        else None
                    ),
                    guidance=guidance,
                    score_weight=SEVERITY_WEIGHT[severity],
                )
            )
        elif d.get("type") in ("app", "ai_agent") and attrs.get("sources"):
            owner = (d.get("owner") or "").strip().lower()
            if owner not in ("", "unknown", "unassigned"):
                continue
            reach = _sensitive_reach(G, view, nid)
            if not reach:
                continue
            findings.append(
                Finding(
                    id=f"F-HYGIENE-{nid}",
                    category="identity_hygiene",
                    severity="medium",
                    observation="theoretical_reachability",
                    title=f"Identity hygiene: {d['label']} has no accountable owner",
                    summary=f"{d['label']} can reach {len(reach)} sensitive asset(s) but nobody is recorded as responsible for it.",
                    subject_node_id=nid,
                    evidence=Evidence(
                        node_ids=[nid] + reach,
                        edge_ids=[G[nid][v]["id"] for v in G.successors(nid)],
                        paths=_reach_paths(G, nid, reach),
                        facts=[f"{d['label']} has no owner recorded.", "Theoretical reachability: " + ", ".join(label_of(G, r) for r in reach) + "."],
                    ),
                    guidance=["Assign an owner who can justify (or remove) this app's access."],
                    score_weight=SEVERITY_WEIGHT["medium"],
                )
            )
    return _sorted_findings(findings)


CORE_CATEGORIES = {"permission_afterlife", "purpose_drift", "ai_agent_exposure"}
# Endpoint / identity hygiene findings can be numerous on a real estate, so they feed the score with a cap
# (the original three categories keep their exact weights).
HYGIENE_CAP = 30


def run_all_detectors(G: nx.DiGraph) -> list[Finding]:
    return _sorted_findings(
        detect_permission_afterlife(G)
        + detect_purpose_drift(G)
        + detect_ai_agent_exposure(G)
        + detect_device_posture(G)
        + detect_identity_hygiene(G)
    )


# --------------------------------------------------------------------- risk score
def hidden_reach_pairs(G: nx.DiGraph) -> list[tuple[str, str, str]]:
    """(principal, resource, sensitivity) where a third-party app/AI agent reaches a sensitive
    resource through 2+ hops (i.e. not via a single directly-approved grant)."""
    view = effective_view(G)
    out = []
    for nid, d in G.nodes(data=True):
        if d.get("type") not in ("app", "ai_agent"):
            continue
        dist = nx.single_source_shortest_path_length(view, nid)
        for t, hops in dist.items():
            if hops >= 2 and is_sensitive(G, t):
                out.append((nid, t, G.nodes[t]["sensitivity"]))
    return sorted(out)


def level_for(score: int) -> str:
    if score >= 75:
        return "critical"
    if score >= 50:
        return "high"
    if score >= 25:
        return "medium"
    return "low"


def compute_risk_score(G: nx.DiGraph, findings: list[Finding] | None = None) -> RiskScore:
    """Deterministic 0-100 score: finding severity weights + hidden transitive reach."""
    if findings is None:
        findings = run_all_detectors(G)
    breakdown = {"critical": 0, "high": 0, "medium": 0, "low": 0}
    core_points = 0
    hygiene_points = 0
    for f in findings:
        w = SEVERITY_WEIGHT[f.severity]
        breakdown[f.severity] += w
        if f.category in CORE_CATEGORIES:
            core_points += w
        else:
            hygiene_points += w
    hygiene_points = min(hygiene_points, HYGIENE_CAP)
    hidden = sum(HIDDEN_REACH_WEIGHT.get(s, 0) for _, _, s in hidden_reach_pairs(G))
    hidden = min(hidden, HIDDEN_REACH_CAP)
    total = min(100, core_points + hygiene_points + hidden)
    out = {
        "findings_critical": breakdown["critical"],
        "findings_high": breakdown["high"],
        "findings_medium": breakdown["medium"],
        "findings_low": breakdown["low"],
        "hidden_reach": hidden,
    }
    return RiskScore(score=int(total), level=level_for(int(total)), breakdown=out)  # type: ignore[arg-type]

# a.k.k. — Adhyayan Kiran Kumar
