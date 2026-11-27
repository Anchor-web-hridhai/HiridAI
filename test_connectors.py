"""Connector tests. No network: every provider is simulated with ``httpx.MockTransport``.

The fixtures mirror the documented response shapes of Microsoft Graph, the Google Admin SDK and the
GitHub REST API. They prove the mapping logic and error handling, not behaviour against a live tenant.
"""
from __future__ import annotations

import base64
import json
from datetime import datetime, timedelta, timezone
from urllib.parse import parse_qs

import httpx
import pytest
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import padding, rsa

from engine.connectors import (
    CONNECTORS,
    ConnectorError,
    GitHubConnector,
    GoogleWorkspaceConnector,
    HttpClient,
    HttpStatusError,
    Microsoft365Connector,
    catalog,
    days_since,
    describe_scope,
    edge_id,
    get_connector,
    slug,
)
from engine.connectors.base import GraphBuilder, make_node
from engine.connectors.microsoft365 import (
    EXCHANGE_APP_ID,
    GRAPH_APP_ID,
    MICROSOFT_TENANT_ID,
    normalize_scope as ms_scope,
)
from engine.connectors.google_workspace import normalize_scope as google_scope


# ------------------------------------------------------------------------------ helpers
def ago(days: int) -> str:
    return (datetime.now(timezone.utc) - timedelta(days=days)).strftime("%Y-%m-%dT%H:%M:%SZ")


class Recorder:
    """Wraps a router so tests can see every request that was made."""

    def __init__(self, router):
        self.router = router
        self.requests: list[httpx.Request] = []

    def __call__(self, request: httpx.Request) -> httpx.Response:
        self.requests.append(request)
        return self.router(request)

    def paths(self, contains: str = "") -> list[str]:
        return [r.url.path for r in self.requests if contains in r.url.path]


def make_http(router) -> tuple[HttpClient, Recorder]:
    rec = Recorder(router)
    return HttpClient(transport=httpx.MockTransport(rec), sleep=lambda s: None), rec


NODE_KEYS = {"id", "label", "type", "department", "status", "sensitivity", "owner", "description", "attributes"}
EDGE_KEYS = {
    "id", "source", "target", "relationship", "intended_purpose", "intended_scope", "actual_scope",
    "approved_by", "approved_date", "owner",
}
ID_PREFIX = {"user": "u_", "app": "app_", "device": "dev_", "resource": "res_", "ai_agent": "agent_"}


def check_snapshot(snap) -> dict[str, dict]:
    """Shape contract shared by every connector. Returns nodes by id."""
    nodes = {}
    for n in snap.nodes:
        assert set(n) == NODE_KEYS, n["id"]
        assert n["type"] in ("user", "app", "ai_agent", "resource", "device")
        assert n["status"] in ("active", "inactive")
        assert n["sensitivity"] in ("low", "medium", "high", "critical")
        assert n["id"].startswith(ID_PREFIX[n["type"]]), n["id"]
        assert n["id"] not in nodes, f"duplicate node {n['id']}"
        assert isinstance(n["attributes"], dict)
        nodes[n["id"]] = n
        if n["type"] == "user":
            ident = n["attributes"]["identity"]
            assert set(ident) >= {"mfa_enabled", "is_admin", "last_sign_in_days", "external", "source"}
            assert ident["mfa_enabled"] in (True, False, None)
            assert isinstance(ident["is_admin"], bool) and isinstance(ident["external"], bool)
            assert "email" in n["attributes"] and "title" in n["attributes"]
        if n["type"] == "device":
            a = n["attributes"]
            assert isinstance(a["managed"], bool)
            assert a["bound_user"] is None or a["bound_user"] in {x["id"] for x in snap.nodes}
            assert a["platform"] in ("windows", "macos", "linux", "ios", "android", "chromeos", "other")
            assert isinstance(a["posture"], dict) and a["posture"]["source"]
        if n["type"] == "app":
            assert set(n["attributes"]) >= {"publisher", "verified", "consent_type", "homepage"}
    edge_ids, pairs = set(), set()
    for e in snap.edges:
        assert set(e) == EDGE_KEYS, e["id"]
        assert e["intended_scope"] is None
        assert isinstance(e["actual_scope"], list) and e["actual_scope"]
        assert e["source"] in nodes and e["target"] in nodes, e
        assert e["source"] != e["target"]
        assert e["id"] not in edge_ids, f"duplicate edge id {e['id']}"
        assert (e["source"], e["target"]) not in pairs, "engine keeps one edge per pair"
        edge_ids.add(e["id"])
        pairs.add((e["source"], e["target"]))
    assert set(snap.stats) >= {"users", "devices", "apps", "permissions"}
    assert snap.stats["permissions"] == len(snap.edges)
    assert all(isinstance(w, str) for w in snap.warnings)
    return nodes


def run_through_engine(snap):
    """The merge step fills intended_scope with the first-seen baseline; the engine must accept the result."""
    from engine.graph_engine import build_graph, node_model, passport
    from engine.rules import run_all_detectors

    data = {"nodes": snap.nodes, "edges": [{**e, "intended_scope": list(e["actual_scope"])} for e in snap.edges]}
    G = build_graph(data)
    for n in G.nodes:
        node_model(G, n)
    for u, v in G.edges:
        passport(G, u, v)
    return G, run_all_detectors(G)


def assert_read_only(rec: Recorder, post_hosts: tuple[str, ...] = ()) -> None:
    for r in rec.requests:
        if r.method == "GET":
            continue
        assert r.method == "POST" and r.url.host in post_hosts, f"unexpected {r.method} {r.url}"


def assert_no_secrets(secrets: list[str], *texts) -> None:
    blob = "\n".join(str(t) for t in texts)
    for s in secrets:
        assert s not in blob, "a secret leaked"


def edge(snap, source: str, target: str) -> dict:
    return next(e for e in snap.edges if e["source"] == source and e["target"] == target)


def has_edge(snap, source: str, target: str) -> bool:
    return any(e["source"] == source and e["target"] == target for e in snap.edges)


# ===================================================================================== base
def test_slug_edge_id_days_since_and_describe_scope():
    assert slug("Elena@Meridian.com") == "elena_meridian_com"
    assert slug(None) == ""
    assert edge_id("a", "b", "accesses") == edge_id("a", "b", "accesses")
    assert edge_id("a", "b", "accesses") != edge_id("b", "a", "accesses")
    assert edge_id("a", "b", "x").startswith("e_") and len(edge_id("a", "b", "x")) == 10
    assert days_since(ago(10)) == 10
    assert days_since("2020-01-01") is not None and days_since("2020-01-01") > 1000
    assert days_since("not a date") is None and days_since(None) is None
    assert days_since(ago(-3)) == 0  # never negative
    assert describe_scope("read:files_all") == "Read all files"
    assert describe_scope("write:mail") == "Write mail"
    assert describe_scope("session:user_token") == "Hold a session as user token"


def test_graph_builder_merges_scopes_and_drops_dangling_edges():
    b = GraphBuilder()
    b.add_node(make_node("u_a", "A", "user"))
    b.add_node(make_node("res_x", "X", "resource", sensitivity="high"))
    assert b.add_edge("u_a", "res_x", "accesses", ["read:x"])
    assert b.add_edge("u_a", "res_x", "administers", ["admin:x"])  # same pair -> merged
    assert not b.add_edge("u_a", "res_missing", "accesses", ["read:x"])
    assert not b.add_edge("u_a", "u_a", "accesses", ["read:x"])
    assert len(b.edges) == 1 and b.edges[0]["actual_scope"] == ["admin:x", "read:x"]
    assert b.dropped_edges == 2
    snap = b.snapshot([])
    assert snap.stats == {"users": 1, "devices": 0, "apps": 0, "resources": 1, "permissions": 1}


def test_http_retries_honour_retry_after_then_succeed():
    calls = {"n": 0}

    def router(request):
        calls["n"] += 1
        if calls["n"] == 1:
            return httpx.Response(429, headers={"Retry-After": "2"})
        return httpx.Response(200, json={"ok": True})

    sleeps: list[float] = []
    http = HttpClient(transport=httpx.MockTransport(router), sleep=sleeps.append)
    assert http.get_json("https://api.test/x") == {"ok": True}
    assert sleeps == [2.0] and calls["n"] == 2


def test_http_gives_up_with_actionable_error_and_scrubs_secrets():
    http = HttpClient(transport=httpx.MockTransport(lambda r: httpx.Response(429)), sleep=lambda s: None)
    http.add_secret("hunter2hunter2")
    with pytest.raises(HttpStatusError) as exc:
        http.get_json("https://api.test/items/hunter2hunter2")
    assert exc.value.status == 429 and "rate limiting" in str(exc.value)
    assert "hunter2hunter2" not in str(exc.value)

    not_found = HttpClient(transport=httpx.MockTransport(lambda r: httpx.Response(404, json={"error": "nope"})))
    with pytest.raises(HttpStatusError) as exc2:
        not_found.get_json("https://api.test/x")
    assert exc2.value.status == 404 and exc2.value.code == "nope"


def test_http_transport_failure_is_a_connector_error():
    def boom(request):
        raise httpx.ConnectError("secret-ish detail", request=request)

    http = HttpClient(transport=httpx.MockTransport(boom), sleep=lambda s: None)
    with pytest.raises(ConnectorError) as exc:
        http.get_json("https://api.test/x")
    assert "secret-ish" not in str(exc.value) and "api.test" in str(exc.value)


def test_pagination_refuses_links_to_other_hosts():
    def router(request):
        return httpx.Response(200, json={"value": [{"id": 1}], "@odata.nextLink": "https://evil.example/steal"})

    http = HttpClient(transport=httpx.MockTransport(router))
    with pytest.raises(ConnectorError, match="unexpected host"):
        list(http.paginate_graph("https://graph.test/v1.0/users"))


def test_catalog_contract_and_registry():
    entries = catalog()
    assert {e["kind"] for e in entries} == set(CONNECTORS) == {"microsoft365", "google_workspace", "github"}
    for e in entries:
        assert set(e) == {"kind", "title", "description", "docs_url", "fields", "required_permissions", "read_only"}
        assert e["read_only"] is True and e["title"] and e["description"] and e["docs_url"].startswith("https://")
        assert e["required_permissions"]
        keys = [f["key"] for f in e["fields"]]
        assert keys and len(keys) == len(set(keys))
        for f in e["fields"]:
            assert set(f) == {"key", "label", "secret", "placeholder", "help", "required", "multiline"}
        assert any(f["secret"] for f in e["fields"]), "every connector holds at least one secret"
        json.dumps(e)  # serialisable for the API
    with pytest.raises(ConnectorError, match="Unknown connector"):
        get_connector("okta", {})
    with pytest.raises(ConnectorError, match="required"):
        get_connector("github", {"org": "acme"})


# ========================================================================== Microsoft 365
TENANT = "11111111-2222-3333-4444-555555555555"
MS_SECRET = "s3cr3t-Value~abcdef-1234"
MS_TOKEN = "ms-access-token-xyz-9876"
QN_APP = "a1a1a1a1-0000-0000-0000-000000000001"
MB_APP = "b2b2b2b2-0000-0000-0000-000000000002"
INT_APP = "c3c3c3c3-0000-0000-0000-000000000003"
OTHER_TENANT = "99999999-0000-0000-0000-000000000001"
MS_CONFIG = {"tenant_id": TENANT, "client_id": "dddddddd-0000-0000-0000-000000000004", "client_secret": MS_SECRET}

ELENA = "u_elena_contoso_com"
MARCUS = "u_marcus_contoso_com"
MAYA = "u_maya_contoso_com"
JOHN = "u_john_partner_io"


class MicrosoftMock:
    def __init__(self, **state):
        self.state = {"token": "ok", "devices": 200, "signin": 200, "mfa": 200, "roles": 200, "grants": 200, "approles": 200}
        self.state.update(state)
        self.posts = 0

    def users_page(self, request):
        response = self._users_page(request)
        if response.status_code == 200 and "signInActivity" not in request.url.params.get("$select", "signInActivity"):
            body = response.json()  # the real API omits properties that were not selected
            for u in body.get("value", []):
                u.pop("signInActivity", None)
            return httpx.Response(200, json=body)
        return response

    def _users_page(self, request):
        q = request.url.params
        if q.get("$count"):
            return httpx.Response(200, json={"@odata.count": 4, "value": [{"id": "u-elena"}]})
        if "signInActivity" in q.get("$select", "") and self.state["signin"] != 200:
            return httpx.Response(403, json={"error": {"code": "Authentication_RequestFromNonPremiumTenantOrB2CTenant"}})
        if "$skiptoken" in q:
            return httpx.Response(200, json={"value": [
                {"id": "u-maya", "displayName": "Maya Lin", "mail": "maya@contoso.com", "userPrincipalName": "maya@contoso.com",
                 "department": "Operations", "jobTitle": "Former Contractor", "accountEnabled": False, "userType": "Member",
                 "signInActivity": {"lastSignInDateTime": ago(47)}},
                {"id": "u-john", "displayName": "John Partner", "mail": "john@partner.io",
                 "userPrincipalName": "john_partner.io#EXT#@contoso.onmicrosoft.com", "accountEnabled": True, "userType": "Guest"},
            ]})
        return httpx.Response(200, json={
            "value": [
                {"id": "u-elena", "displayName": "Elena Rostova", "mail": "Elena@contoso.com", "userPrincipalName": "elena@contoso.com",
                 "department": "Finance", "jobTitle": "Head of Finance", "accountEnabled": True, "userType": "Member",
                 "signInActivity": {"lastSignInDateTime": ago(2), "lastNonInteractiveSignInDateTime": ago(1)}},
                {"id": "u-marcus", "displayName": "Marcus Vance", "mail": "marcus@contoso.com", "userPrincipalName": "marcus@contoso.com",
                 "department": "Engineering", "jobTitle": "Lead Engineer", "accountEnabled": True, "userType": "Member",
                 "signInActivity": {"lastSignInDateTime": ago(100)}},
            ],
            "@odata.nextLink": "https://graph.microsoft.com/v1.0/users?$skiptoken=PAGE2",
        })

    def __call__(self, request: httpx.Request) -> httpx.Response:
        s, p = self.state, request.url.path
        if request.method == "POST":
            self.posts += 1
            assert request.url.host == "login.microsoftonline.com" and TENANT in p
            if s["token"] != "ok":
                return httpx.Response(401, json={"error": "invalid_client", "error_description": f"AADSTS7000215: Invalid client secret. {MS_SECRET}"})
            body = parse_qs(request.content.decode())
            assert body["grant_type"] == ["client_credentials"] and body["scope"] == ["https://graph.microsoft.com/.default"]
            return httpx.Response(200, json={"access_token": MS_TOKEN, "token_type": "Bearer", "expires_in": 3599})

        assert request.headers["Authorization"] == f"Bearer {MS_TOKEN}"
        if p == "/v1.0/organization":
            return httpx.Response(200, json={"value": [{"id": TENANT, "displayName": "Contoso Ltd"}]})
        if p == "/v1.0/users":
            return self.users_page(request)
        if p == "/v1.0/reports/authenticationMethods/userRegistrationDetails":
            if s["mfa"] != 200:
                return httpx.Response(s["mfa"], json={"error": {"code": "Forbidden"}})
            return httpx.Response(200, json={"value": [
                {"id": "u-elena", "isMfaRegistered": True, "isAdmin": True},
                {"id": "u-marcus", "isMfaRegistered": False, "isAdmin": False},
                {"id": "u-maya", "isMfaRegistered": True, "isAdmin": False},
            ]})
        if p == "/v1.0/directoryRoles":
            if s["roles"] != 200:
                return httpx.Response(s["roles"], json={"error": {"code": "Forbidden"}})
            return httpx.Response(200, json={"value": [
                {"id": "role-ga", "displayName": "Global Administrator"},
                {"id": "role-hd", "displayName": "Helpdesk Administrator"},
                {"id": "role-dr", "displayName": "Directory Readers"},
            ]})
        if p == "/v1.0/directoryRoles/role-ga/members":
            return httpx.Response(200, json={"value": [{"@odata.type": "#microsoft.graph.user", "id": "u-elena"}]})
        if p == "/v1.0/directoryRoles/role-hd/members":
            return httpx.Response(200, json={"value": [{"@odata.type": "#microsoft.graph.user", "id": "u-marcus"}]})
        if p == "/v1.0/servicePrincipals":
            return httpx.Response(200, json={"value": [
                {"id": "sp-graph", "appId": GRAPH_APP_ID, "displayName": "Microsoft Graph", "servicePrincipalType": "Application", "appOwnerOrganizationId": MICROSOFT_TENANT_ID},
                {"id": "sp-exo", "appId": EXCHANGE_APP_ID, "displayName": "Office 365 Exchange Online", "servicePrincipalType": "Application", "appOwnerOrganizationId": MICROSOFT_TENANT_ID},
                {"id": "sp-qn", "appId": QN_APP, "displayName": "QuickNotes Sync", "publisherName": "QuickNotes Inc", "servicePrincipalType": "Application", "appOwnerOrganizationId": OTHER_TENANT, "homepage": "https://quicknotes.example"},
                {"id": "sp-mb", "appId": MB_APP, "displayName": "MeetingBot AI", "servicePrincipalType": "Application", "appOwnerOrganizationId": OTHER_TENANT,
                 "verifiedPublisher": {"displayName": "MeetingBot Ltd", "verifiedPublisherId": "1234567"}},
                {"id": "sp-int", "appId": INT_APP, "displayName": "Contoso Reporting", "servicePrincipalType": "Application", "appOwnerOrganizationId": TENANT},
                {"id": "sp-unused", "appId": "e5e5e5e5-0000-0000-0000-000000000005", "displayName": "Unused Thing", "servicePrincipalType": "Application", "appOwnerOrganizationId": OTHER_TENANT},
                {"id": "sp-mi", "appId": "f6f6f6f6-0000-0000-0000-000000000006", "displayName": "Managed identity", "servicePrincipalType": "ManagedIdentity", "appOwnerOrganizationId": TENANT},
            ]})
        if p == "/v1.0/oauth2PermissionGrants":
            if s["grants"] != 200:
                return httpx.Response(s["grants"], json={"error": {"code": "Forbidden"}})
            return httpx.Response(200, json={"value": [
                {"id": "g1", "clientId": "sp-qn", "consentType": "AllPrincipals", "resourceId": "sp-graph",
                 "scope": "Files.ReadWrite.All Calendars.Read User.Read", "startTime": ago(120)},
                {"id": "g2", "clientId": "sp-qn", "consentType": "AllPrincipals", "resourceId": "sp-exo", "scope": "EWS.AccessAsUser.All"},
                {"id": "g3", "clientId": "sp-mb", "consentType": "Principal", "principalId": "u-marcus", "resourceId": "sp-graph",
                 "scope": "Calendars.Read User.Read Mail.Read", "startTime": ago(30)},
                {"id": "g4", "clientId": "sp-graph", "consentType": "AllPrincipals", "resourceId": "sp-graph", "scope": "User.Read"},
                {"id": "g5", "clientId": "sp-unused", "consentType": "Principal", "principalId": "u-elena", "resourceId": "sp-graph", "scope": ""},
            ]})
        if "servicePrincipals(appId=" in p:
            return httpx.Response(200, json={"id": "sp-graph", "appRoles": [
                {"id": "role-files-rw", "value": "Files.ReadWrite.All"},
                {"id": "role-user-read", "value": "User.Read.All"},
            ]})
        if p == "/v1.0/servicePrincipals/sp-graph/appRoleAssignedTo":
            if s["approles"] != 200:
                return httpx.Response(s["approles"], json={"error": {"code": "Forbidden"}})
            return httpx.Response(200, json={"value": [
                {"principalId": "sp-int", "appRoleId": "role-files-rw", "createdDateTime": ago(30)},
                {"principalId": "sp-int", "appRoleId": "role-user-read", "createdDateTime": ago(30)},
                {"principalId": "sp-ghost", "appRoleId": "role-files-rw"},
            ]})
        if p == "/v1.0/deviceManagement/managedDevices":
            if s["devices"] != 200:
                return httpx.Response(s["devices"], json={"error": {"code": "Forbidden"}})
            return httpx.Response(200, json={"value": [
                {"id": "d1d1d1d1-aaaa-bbbb-cccc-000000000001", "deviceName": "ELENA-LAPTOP", "operatingSystem": "Windows", "osVersion": "10.0.22631",
                 "complianceState": "compliant", "isEncrypted": True, "lastSyncDateTime": ago(1),
                 "userPrincipalName": "elena@contoso.com", "managedDeviceOwnerType": "company"},
                {"id": "e2e2e2e2-aaaa-bbbb-cccc-000000000002", "deviceName": "MARCUS-MBP", "operatingSystem": "macOS", "osVersion": "14.4",
                 "complianceState": "noncompliant", "isEncrypted": False, "lastSyncDateTime": ago(40),
                 "userPrincipalName": "marcus@contoso.com", "managedDeviceOwnerType": "personal"},
                {"id": "f3f3f3f3-aaaa-bbbb-cccc-000000000003", "deviceName": "KIOSK-01", "operatingSystem": "Windows", "osVersion": "10.0.19045",
                 "complianceState": "unknown", "lastSyncDateTime": ago(5), "userPrincipalName": "", "managedDeviceOwnerType": "company"},
            ]})
        raise AssertionError(f"unexpected request {request.method} {request.url}")


def ms_snapshot(**state):
    mock = MicrosoftMock(**state)
    http, rec = make_http(mock)
    connector = Microsoft365Connector(dict(MS_CONFIG), http)
    return connector.fetch(), rec, connector


def test_ms_snapshot_contract_and_engine_acceptance():
    snap, rec, _ = ms_snapshot()
    nodes = check_snapshot(snap)
    assert snap.stats["users"] == 4 and snap.stats["devices"] == 3 and snap.stats["apps"] == 3 and snap.stats["resources"] == 5
    assert snap.warnings == []
    G, findings = run_through_engine(snap)
    assert G.number_of_nodes() == len(nodes)
    # Maya is disabled but still holds nothing here; the engine still runs every detector on the result.
    assert isinstance(findings, list)
    assert_read_only(rec, ("login.microsoftonline.com",))
    assert len([r for r in rec.requests if r.method == "POST"]) == 1  # one token exchange, then cached


def test_ms_resources_and_user_flags():
    snap, *_ = ms_snapshot()
    nodes = check_snapshot(snap)
    sens = {rid: nodes[rid]["sensitivity"] for rid in nodes if rid.startswith("res_m365_")}
    assert sens == {"res_m365_mail": "high", "res_m365_files": "high", "res_m365_teams": "high",
                    "res_m365_calendar": "low", "res_m365_directory": "medium"}
    elena, marcus, maya, john = (nodes[i]["attributes"]["identity"] for i in (ELENA, MARCUS, MAYA, JOHN))
    assert nodes[ELENA]["attributes"]["email"] == "elena@contoso.com" and nodes[ELENA]["department"] == "Finance"
    assert elena["mfa_enabled"] is True and elena["is_admin"] is True and elena["last_sign_in_days"] == 1
    assert marcus["mfa_enabled"] is False and marcus["last_sign_in_days"] == 100
    assert nodes[MAYA]["status"] == "inactive" and maya["last_sign_in_days"] == 47  # page 2 of the user list
    assert john["external"] is True and john["mfa_enabled"] is None and nodes[JOHN]["status"] == "active"
    assert all(nodes[i]["attributes"]["identity"]["source"] == "microsoft365" for i in (ELENA, MARCUS, MAYA, JOHN))


@pytest.mark.parametrize(
    "raw, scopes, family",
    [
        ("Files.ReadWrite.All", ["read:files_all", "write:files_all"], "files"),
        ("Files.Read", ["read:files"], "files"),
        ("Mail.Read", ["read:mail"], "mail"),
        ("Mail.Send", ["send:mail"], "mail"),
        ("Calendars.Read", ["read:calendar"], "calendar"),
        ("Sites.FullControl.All", ["admin:sites_all"], "files"),
        ("Chat.Read.All", ["read:chat_all"], "teams"),
        ("Directory.ReadWrite.All", ["read:directory_all", "write:directory_all"], "directory"),
        ("User.Read", ["read:profile"], None),
        ("offline_access", ["read:profile"], None),
        ("EWS.AccessAsUser.All", ["read:mail_all", "write:mail_all"], "mail"),
        ("Totally.Unknown", ["scope:Totally.Unknown"], None),
    ],
)
def test_ms_scope_normalisation(raw, scopes, family):
    assert ms_scope(raw) == (scopes, family)


def test_ms_unknown_scope_on_exchange_resource_uses_the_resource_family():
    assert ms_scope("Exchange.Weird", EXCHANGE_APP_ID) == (["scope:Exchange.Weird"], "mail")


def test_ms_tenant_wide_consent_maps_to_app_edges_without_user_explosion():
    snap, *_ = ms_snapshot()
    nodes = check_snapshot(snap)
    qn = f"app_m365_{slug(QN_APP)}"
    assert nodes[qn]["label"] == "QuickNotes Sync" and nodes[qn]["owner"] == "QuickNotes Inc"
    assert nodes[qn]["attributes"]["consent_type"] == "AllPrincipals"
    assert nodes[qn]["attributes"]["homepage"] == "https://quicknotes.example"
    assert nodes[qn]["attributes"]["verified"] is False
    files = edge(snap, qn, "res_m365_files")
    assert files["relationship"] == "accesses" and files["actual_scope"] == ["read:files_all", "write:files_all"]
    assert "(tenant-wide consent)" in files["intended_purpose"] and files["approved_by"].startswith("Tenant admin")
    assert files["approved_date"] == ago(120)[:10]
    assert edge(snap, qn, "res_m365_calendar")["actual_scope"] == ["read:calendar"]
    assert edge(snap, qn, "res_m365_mail")["actual_scope"] == ["read:mail_all", "write:mail_all"]  # via the Exchange resource
    assert not has_edge(snap, qn, "res_m365_directory")  # User.Read is basic, never a data path
    assert not any(e["target"] == qn for e in snap.edges), "tenant-wide consent must not create one edge per user"
    assert not any(s.startswith("read:profile") for e in snap.edges if e["target"].startswith("res_") for s in e["actual_scope"])


def test_ms_per_user_consent_creates_user_to_app_edge():
    snap, *_ = ms_snapshot()
    nodes = check_snapshot(snap)
    mb = f"app_m365_{slug(MB_APP)}"
    assert nodes[mb]["attributes"]["consent_type"] == "Principal" and nodes[mb]["attributes"]["verified"] is True
    assert nodes[mb]["owner"] == "MeetingBot Ltd"
    grant = edge(snap, MARCUS, mb)
    assert grant["relationship"] == "delegates_to"
    assert grant["actual_scope"] == ["read:calendar", "read:mail", "read:profile"]
    assert edge(snap, mb, "res_m365_mail")["actual_scope"] == ["read:mail"]
    assert "Mail.Read" in grant["intended_purpose"]  # the raw provider scopes stay readable


def test_ms_application_permissions_and_filtering():
    snap, *_ = ms_snapshot()
    nodes = check_snapshot(snap)
    internal = f"app_m365_{slug(INT_APP)}"
    assert nodes[internal]["attributes"]["consent_type"] == "Application"
    assert edge(snap, internal, "res_m365_files")["actual_scope"] == ["read:files_all", "write:files_all"]
    assert edge(snap, internal, "res_m365_directory")["actual_scope"] == ["read:users_all"]
    assert "In-house" in nodes[internal]["description"]
    ids = set(nodes)
    assert f"app_m365_{slug('e5e5e5e5-0000-0000-0000-000000000005')}" not in ids  # no grants -> not retained
    assert not any("graph" in i or i.endswith(slug(GRAPH_APP_ID)) for i in ids if i.startswith("app_"))  # Microsoft first-party
    assert not any(i.startswith("app_m365_f6f6") for i in ids)  # managed identities are not third-party apps


def test_ms_admin_roles():
    snap, rec, _ = ms_snapshot()
    nodes = check_snapshot(snap)
    for family in ("mail", "files", "teams", "calendar", "directory"):
        e = edge(snap, ELENA, f"res_m365_{family}")
        assert e["relationship"] == "administers" and e["actual_scope"] == [f"admin:{family}"]
    assert edge(snap, MARCUS, "res_m365_directory")["actual_scope"] == ["admin:directory"]
    assert nodes[MARCUS]["attributes"]["identity"]["is_admin"] is True
    assert not has_edge(snap, MARCUS, "res_m365_mail")
    assert "/v1.0/directoryRoles/role-dr/members" not in rec.paths()  # Directory Readers is not an admin role


def test_ms_devices_posture_and_session_edges():
    snap, *_ = ms_snapshot()
    nodes = check_snapshot(snap)
    laptop = next(n for n in nodes.values() if n["label"] == "ELENA-LAPTOP")
    mbp = next(n for n in nodes.values() if n["label"] == "MARCUS-MBP")
    kiosk = next(n for n in nodes.values() if n["label"] == "KIOSK-01")
    assert laptop["attributes"]["platform"] == "windows" and laptop["attributes"]["managed"] is True
    assert laptop["attributes"]["bound_user"] == ELENA and laptop["owner"] == "Elena Rostova"
    assert laptop["attributes"]["posture"]["disk_encrypted"] is True and laptop["attributes"]["posture"]["compliant"] is True
    assert mbp["attributes"]["platform"] == "macos" and mbp["attributes"]["ownership"] == "personal"
    assert mbp["attributes"]["posture"]["disk_encrypted"] is False and mbp["attributes"]["posture"]["compliant"] is False
    assert mbp["attributes"]["posture"]["os_version"] == "14.4" and mbp["attributes"]["posture"]["last_seen"]
    assert kiosk["attributes"]["bound_user"] is None
    assert "compliant" not in kiosk["attributes"]["posture"] and "disk_encrypted" not in kiosk["attributes"]["posture"]  # unknown, not bad
    held = edge(snap, laptop["id"], ELENA)
    assert held["relationship"] == "holds_session_of" and held["actual_scope"] == ["session:user_token"]
    assert not any(e["source"] == kiosk["id"] for e in snap.edges)


def test_ms_stolen_laptop_reaches_what_its_user_reaches():
    snap, *_ = ms_snapshot()
    G, _ = run_through_engine(snap)
    import networkx as nx
    from engine.graph_engine import effective_view

    laptop = next(i for i, d in G.nodes(data=True) if d["label"] == "ELENA-LAPTOP")
    reach = nx.descendants(effective_view(G), laptop)
    assert ELENA in reach and "res_m365_files" in reach  # device -> user -> admin edge -> data


def test_ms_optional_endpoints_degrade_to_warnings():
    snap, rec, _ = ms_snapshot(devices=403, signin=403, mfa=403, approles=403, roles=403)
    nodes = check_snapshot(snap)
    text = "\n".join(snap.warnings)
    for fragment in ("Sign-in activity is unavailable", "MFA registration report unavailable", "Intune devices unavailable",
                     "Application permissions unavailable", "Admin roles unavailable"):
        assert fragment in text
    assert snap.stats["devices"] == 0 and snap.stats["users"] == 4
    assert nodes[ELENA]["attributes"]["identity"]["last_sign_in_days"] is None
    assert nodes[ELENA]["attributes"]["identity"]["mfa_enabled"] is None
    users_calls = [r for r in rec.requests if r.url.path == "/v1.0/users"]
    assert any("signInActivity" in r.url.params.get("$select", "") for r in users_calls)
    assert any("signInActivity" not in r.url.params.get("$select", "") for r in users_calls)  # retried without it


def test_ms_missing_consent_permission_warns_instead_of_failing():
    snap, *_ = ms_snapshot(grants=403)
    check_snapshot(snap)
    assert any("OAuth consent grants unavailable" in w for w in snap.warnings)


def test_ms_bad_credentials_are_actionable_and_leak_nothing():
    http, rec = make_http(MicrosoftMock(token="bad"))
    connector = Microsoft365Connector(dict(MS_CONFIG), http)
    for call in (connector.test, connector.fetch):
        with pytest.raises(ConnectorError) as exc:
            call()
        message = str(exc.value)
        assert "client secret" in message and "invalid_client" in message
        assert_no_secrets([MS_SECRET, MS_TOKEN], message)


def test_ms_test_reports_tenant_and_user_count():
    mock = MicrosoftMock()
    http, rec = make_http(mock)
    msg = Microsoft365Connector(dict(MS_CONFIG), http).test()
    assert msg == f"Connected to Contoso Ltd (tenant {TENANT}): 4 users visible"
    assert_read_only(rec, ("login.microsoftonline.com",))
    assert any(r.headers.get("ConsistencyLevel") == "eventual" for r in rec.requests)


def test_ms_no_secret_ends_up_in_the_snapshot():
    snap, *_ = ms_snapshot()
    assert_no_secrets([MS_SECRET, MS_TOKEN], json.dumps(snap.nodes), json.dumps(snap.edges), snap.warnings, snap.stats)


def test_ms_rejects_malformed_tenant_id():
    with pytest.raises(ConnectorError, match="tenant ID"):
        Microsoft365Connector({**MS_CONFIG, "tenant_id": "../evil"})


# ======================================================================== Google Workspace
G_TOKEN = "g-access-token-abc123"
G_ADMIN = "admin@acme.io"
G_EMAIL = "anchor@proj.iam.gserviceaccount.com"
ADA, BOB, CAROL, DAN = (f"u_{slug(n + '@acme.io')}" for n in ("ada", "bob", "carol", "dan"))
QN_CLIENT = "123-quicknotes.apps.googleusercontent.com"
SHADY_CLIENT = "456-shady.apps.googleusercontent.com"


@pytest.fixture(scope="module")
def service_account():
    key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    pem = key.private_bytes(
        serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8, serialization.NoEncryption()
    ).decode()
    blob = json.dumps({"type": "service_account", "client_email": G_EMAIL, "private_key": pem, "client_id": "1234567890"})
    return key, pem, blob


class GoogleMock:
    def __init__(self, key, **state):
        self.key = key
        self.state = {"token": "ok", "mobile": 200, "chromeos": 200, "tokens": 200}
        self.state.update(state)
        self.claims: dict = {}
        self.assertion = ""

    @staticmethod
    def _unb64(part: str) -> bytes:
        return base64.urlsafe_b64decode(part + "=" * (-len(part) % 4))

    def token(self, request):
        if self.state["token"] != "ok":
            return httpx.Response(400, json={"error": "invalid_grant", "error_description": "Invalid email or User ID"})
        form = parse_qs(request.content.decode())
        assert form["grant_type"] == ["urn:ietf:params:oauth:grant-type:jwt-bearer"]
        self.assertion = form["assertion"][0]
        header, claims, signature = self.assertion.split(".")
        assert json.loads(self._unb64(header)) == {"alg": "RS256", "typ": "JWT"}
        self.key.public_key().verify(self._unb64(signature), f"{header}.{claims}".encode(), padding.PKCS1v15(), hashes.SHA256())
        self.claims = json.loads(self._unb64(claims))
        return httpx.Response(200, json={"access_token": G_TOKEN, "expires_in": 3599})

    def __call__(self, request: httpx.Request) -> httpx.Response:
        if request.method == "POST":
            assert str(request.url) == "https://oauth2.googleapis.com/token"
            return self.token(request)
        assert request.headers["Authorization"] == f"Bearer {G_TOKEN}"
        p, q, s = request.url.path, request.url.params, self.state
        base = "/admin/directory/v1"
        if p == f"{base}/users":
            assert q["customer"] == "my_customer"
            if q.get("pageToken") == "p2":
                return httpx.Response(200, json={"users": [
                    {"primaryEmail": "dan@acme.io", "name": {"fullName": "Dan Ops"}, "orgUnitPath": "/Operations", "isEnrolledIn2Sv": True,
                     "lastLoginTime": ago(5)},
                ]})
            return httpx.Response(200, json={"users": [
                {"primaryEmail": "ada@acme.io", "name": {"fullName": "Ada Byron"}, "orgUnitPath": "/Engineering", "isAdmin": True,
                 "isEnrolledIn2Sv": True, "lastLoginTime": ago(1), "organizations": [{"title": "CTO", "primary": True, "department": "Engineering"}]},
                {"primaryEmail": "bob@acme.io", "name": {"fullName": "Bob Delegate"}, "orgUnitPath": "/", "isDelegatedAdmin": True,
                 "isEnrolledIn2Sv": False, "lastLoginTime": ago(120)},
                {"primaryEmail": "carol@acme.io", "name": {"fullName": "Carol Gone"}, "orgUnitPath": "/Sales/EMEA", "suspended": True,
                 "isEnrolledIn2Sv": False, "lastLoginTime": "1970-01-01T00:00:00.000Z"},
            ], "nextPageToken": "p2"})
        if p.startswith(f"{base}/users/") and p.endswith("/tokens"):
            if s["tokens"] != 200:
                return httpx.Response(s["tokens"], json={"error": {"code": s["tokens"], "status": "PERMISSION_DENIED"}})
            email = p[len(f"{base}/users/"):-len("/tokens")]
            items = {
                "ada@acme.io": [{"clientId": QN_CLIENT, "displayText": "QuickNotes", "anonymous": False, "nativeApp": False,
                                 "scopes": ["https://www.googleapis.com/auth/drive", "https://www.googleapis.com/auth/calendar.readonly", "openid"]}],
                "bob@acme.io": [
                    {"clientId": QN_CLIENT, "displayText": "QuickNotes", "scopes": ["https://www.googleapis.com/auth/calendar.readonly"]},
                    {"clientId": SHADY_CLIENT, "displayText": "Shady Mail Tool", "anonymous": True, "nativeApp": True,
                     "scopes": ["https://mail.google.com/", "https://www.googleapis.com/auth/cloud-platform"]},
                ],
            }.get(email, [])
            return httpx.Response(200, json={"items": items} if items else {"kind": "admin#directory#tokenList"})
        if p == f"{base}/customer/my_customer/devices/mobile":
            if s["mobile"] != 200:
                return httpx.Response(s["mobile"], json={"error": {"code": s["mobile"]}})
            return httpx.Response(200, json={"mobiledevices": [
                {"resourceId": "m1aaaaaaaaaaaaaa1", "model": "Pixel 8", "os": "Android 14", "type": "ANDROID", "status": "APPROVED",
                 "email": ["dan@acme.io"], "lastSync": ago(2), "encryptionStatus": "encrypted", "deviceCompromisedStatus": "No compromise detected"},
                {"resourceId": "m2bbbbbbbbbbbbbb2", "model": "iPhone 12", "os": "iOS 16", "type": "IOS_SYNC", "status": "APPROVED",
                 "email": ["bob@acme.io"], "lastSync": ago(60), "encryptionStatus": "notEncrypted", "deviceCompromisedStatus": "Compromised"},
            ]})
        if p == f"{base}/customer/my_customer/devices/chromeos":
            if s["chromeos"] != 200:
                return httpx.Response(s["chromeos"], json={"error": {"code": s["chromeos"]}})
            return httpx.Response(200, json={"chromeosdevices": [
                {"deviceId": "c1cccccccccccccc1", "status": "ACTIVE", "model": "Chromebook 14", "osVersion": "120.0.6099", "lastSync": ago(3), "annotatedUser": "ada@acme.io"},
                {"deviceId": "c2cccccccccccccc2", "status": "DEPROVISIONED", "model": "Old Chromebook"},
            ]})
        raise AssertionError(f"unexpected request {request.method} {request.url}")


def g_connector(sa, **state):
    key, pem, blob = sa
    mock = GoogleMock(key, **state)
    http, rec = make_http(mock)
    connector = GoogleWorkspaceConnector({"service_account_json": blob, "admin_email": G_ADMIN}, http)
    return connector, mock, rec


def g_snapshot(sa, **state):
    connector, mock, rec = g_connector(sa, **state)
    return connector.fetch(), mock, rec


def test_google_snapshot_contract_and_engine_acceptance(service_account):
    snap, mock, rec = g_snapshot(service_account)
    nodes = check_snapshot(snap)
    assert snap.warnings == []
    assert snap.stats["users"] == 4 and snap.stats["devices"] == 3 and snap.stats["apps"] == 2
    run_through_engine(snap)
    assert_read_only(rec, ("oauth2.googleapis.com",))
    assert nodes["res_google_admin"]["sensitivity"] == "critical"
    assert {k: nodes[k]["sensitivity"] for k in nodes if k.startswith("res_google_") and k != "res_google_admin"} == {
        "res_google_mail": "high", "res_google_drive": "high", "res_google_calendar": "low", "res_google_directory": "medium"}


def test_google_jwt_is_a_valid_rs256_delegation_assertion(service_account):
    connector, mock, _ = g_connector(service_account)
    connector.test()  # the mock verifies the RS256 signature with the public key
    c = mock.claims
    assert c["iss"] == G_EMAIL and c["sub"] == G_ADMIN and c["aud"] == "https://oauth2.googleapis.com/token"
    assert c["exp"] - c["iat"] == 3600
    scopes = c["scope"].split()
    assert all(s.startswith("https://www.googleapis.com/auth/admin.directory.") for s in scopes)
    assert all(s.endswith(".readonly") or s.endswith(".user.security") for s in scopes), "read-only scopes only"


def test_google_users_flags_and_admins(service_account):
    snap, *_ = g_snapshot(service_account)
    nodes = check_snapshot(snap)
    ada, bob, carol, dan = (nodes[i]["attributes"]["identity"] for i in (ADA, BOB, CAROL, DAN))
    assert nodes[ADA]["department"] == "Engineering" and nodes[ADA]["attributes"]["title"] == "CTO"
    assert ada["is_admin"] and ada["mfa_enabled"] is True and ada["last_sign_in_days"] == 1
    assert bob["is_admin"] and bob["mfa_enabled"] is False and nodes[BOB]["department"] == "Unassigned"
    assert nodes[CAROL]["status"] == "inactive" and carol["last_sign_in_days"] is None  # never logged in
    assert nodes[CAROL]["department"] == "EMEA"
    assert dan["is_admin"] is False and dan["last_sign_in_days"] == 5 and nodes[DAN]["status"] == "active"  # page 2
    assert edge(snap, ADA, "res_google_admin")["actual_scope"] == ["admin:console"]
    assert edge(snap, BOB, "res_google_directory")["actual_scope"] == ["admin:directory"]
    assert not has_edge(snap, BOB, "res_google_admin")


def test_google_oauth_grants_become_apps_with_normalised_scopes(service_account):
    snap, mock, rec = g_snapshot(service_account)
    nodes = check_snapshot(snap)
    qn, shady = f"app_google_{slug(QN_CLIENT)}", f"app_google_{slug(SHADY_CLIENT)}"
    assert nodes[qn]["label"] == "QuickNotes" and nodes[qn]["attributes"]["verified"] is None
    assert nodes[shady]["attributes"]["verified"] is False and nodes[shady]["attributes"]["native_app"] is True
    grant = edge(snap, ADA, qn)
    assert grant["relationship"] == "delegates_to"
    assert grant["actual_scope"] == ["read:calendar", "read:drive_all", "read:profile", "write:drive_all"]
    assert "drive" in grant["intended_purpose"]
    assert edge(snap, qn, "res_google_drive")["actual_scope"] == ["read:drive_all", "write:drive_all"]
    assert edge(snap, qn, "res_google_calendar")["actual_scope"] == ["read:calendar"]
    assert edge(snap, shady, "res_google_mail")["actual_scope"] == ["delete:mail_all", "read:mail_all", "write:mail_all"]
    assert nodes[shady]["attributes"]["unmapped_scopes"] == ["admin:cloud_platform"]
    assert "admin:cloud_platform" in edge(snap, BOB, shady)["actual_scope"]
    assert not any(e["actual_scope"] == ["read:profile"] and e["target"].startswith("res_") for e in snap.edges)
    # suspended users are not queried; one call per active user
    queried = rec.paths("/tokens")
    assert len(queried) == 3 and not any("carol" in p for p in queried)


def test_google_devices_posture_and_session_edges(service_account):
    snap, *_ = g_snapshot(service_account)
    nodes = check_snapshot(snap)
    pixel = next(n for n in nodes.values() if n["label"] == "Pixel 8")
    iphone = next(n for n in nodes.values() if n["label"] == "iPhone 12")
    chromebook = next(n for n in nodes.values() if n["label"] == "Chromebook 14")
    assert pixel["attributes"]["platform"] == "android" and pixel["attributes"]["posture"]["disk_encrypted"] is True
    assert "compliant" not in pixel["attributes"]["posture"]
    assert iphone["attributes"]["platform"] == "ios" and iphone["attributes"]["posture"]["disk_encrypted"] is False
    assert iphone["attributes"]["posture"]["compliant"] is False  # compromised
    assert chromebook["attributes"]["platform"] == "chromeos" and chromebook["attributes"]["bound_user"] == ADA
    assert chromebook["attributes"]["posture"]["os_version"] == "120.0.6099"
    assert not any(n["label"] == "Old Chromebook" for n in nodes.values())  # deprovisioned
    assert edge(snap, iphone["id"], BOB)["relationship"] == "holds_session_of"
    assert edge(snap, pixel["id"], DAN)["actual_scope"] == ["session:user_token"]


def test_google_token_lookup_is_capped_with_a_warning(service_account, monkeypatch):
    monkeypatch.setattr(GoogleWorkspaceConnector, "TOKEN_LOOKUP_CAP", 1)
    snap, _, rec = g_snapshot(service_account)
    check_snapshot(snap)
    assert any("first 1 of 3 active users" in w for w in snap.warnings)
    assert len(rec.paths("/tokens")) == 1


def test_google_optional_endpoints_degrade_to_warnings(service_account):
    snap, _, rec = g_snapshot(service_account, mobile=403, chromeos=404, tokens=403)
    nodes = check_snapshot(snap)
    text = "\n".join(snap.warnings)
    assert "Mobile devices unavailable" in text and "ChromeOS devices unavailable" in text and "OAuth grants unavailable" in text
    assert snap.stats["devices"] == 0 and snap.stats["apps"] == 0 and snap.stats["users"] == 4
    assert len(rec.paths("/tokens")) == 1, "stop after the first 403 instead of hammering the API"
    assert ADA in nodes


def test_google_bad_delegation_is_actionable_and_leaks_nothing(service_account):
    key, pem, blob = service_account
    connector, mock, rec = g_connector(service_account, token="bad")
    for call in (connector.test, connector.fetch):
        with pytest.raises(ConnectorError) as exc:
            call()
        message = str(exc.value)
        assert "Domain-wide delegation" in message and "invalid_grant" in message
        assert_no_secrets([blob, pem, *[ln for ln in pem.splitlines() if len(ln) > 20]], message)


def test_google_secrets_never_reach_the_snapshot(service_account):
    key, pem, blob = service_account
    snap, mock, _ = g_snapshot(service_account)
    assert_no_secrets(
        [pem, blob, mock.assertion, G_TOKEN, *[ln for ln in pem.splitlines() if len(ln) > 20]],
        json.dumps(snap.nodes), json.dumps(snap.edges), snap.warnings,
    )


def test_google_rejects_bad_key_material_without_echoing_it(service_account):
    http, _ = make_http(lambda r: httpx.Response(500))
    with pytest.raises(ConnectorError) as exc:
        GoogleWorkspaceConnector({"service_account_json": "{not json SECRETBITS", "admin_email": G_ADMIN}, http)
    assert "SECRETBITS" not in str(exc.value) and "valid JSON" in str(exc.value)
    with pytest.raises(ConnectorError, match="client_email and private_key"):
        GoogleWorkspaceConnector({"service_account_json": json.dumps({"client_email": "x@y"}), "admin_email": G_ADMIN}, http)
    bad = json.dumps({"client_email": G_EMAIL, "private_key": "-----BEGIN PRIVATE KEY-----\nnotakey\n-----END PRIVATE KEY-----\n"})
    connector = GoogleWorkspaceConnector({"service_account_json": bad, "admin_email": G_ADMIN}, http)
    with pytest.raises(ConnectorError, match="private_key"):
        connector.test()
    with pytest.raises(ConnectorError, match="full address"):
        GoogleWorkspaceConnector({"service_account_json": service_account[2], "admin_email": "admin"}, http)


def test_google_test_message_and_domain(service_account):
    connector, _, rec = g_connector(service_account)
    assert connector.test() == f"Connected to Google Workspace (acme.io) as {G_ADMIN}: the directory is readable"
    assert_read_only(rec, ("oauth2.googleapis.com",))


@pytest.mark.parametrize(
    "raw, scopes, family",
    [
        ("https://www.googleapis.com/auth/drive", ["read:drive_all", "write:drive_all"], "drive"),
        ("https://www.googleapis.com/auth/drive.readonly", ["read:drive_all"], "drive"),
        ("https://www.googleapis.com/auth/drive.file", ["read:drive_file", "write:drive_file"], "drive"),
        ("https://mail.google.com/", ["read:mail_all", "write:mail_all", "delete:mail_all"], "mail"),
        ("https://www.googleapis.com/auth/gmail.send", ["send:mail"], "mail"),
        ("https://www.googleapis.com/auth/gmail.modify", ["read:mail_all", "write:mail_all"], "mail"),
        ("https://www.googleapis.com/auth/calendar.events", ["read:calendar", "write:calendar"], "calendar"),
        ("https://www.googleapis.com/auth/admin.directory.user.readonly", ["read:directory_all"], "directory"),
        ("https://www.googleapis.com/auth/spreadsheets.readonly", ["read:sheets"], "drive"),
        ("openid", ["read:profile"], None),
        ("https://www.googleapis.com/auth/userinfo.email", ["read:profile"], None),
        ("https://www.googleapis.com/auth/cloud-platform", ["admin:cloud_platform"], None),
        ("https://www.googleapis.com/auth/something.new", ["scope:something.new"], None),
    ],
)
def test_google_scope_normalisation(raw, scopes, family):
    assert google_scope(raw) == (scopes, family)


# ================================================================================= GitHub
GH_TOKEN = "ghp_secretTOKEN1234567890abcd"
GH_CONFIG = {"token": GH_TOKEN, "org": "acme"}
ALICE, BOB_GH, CAROL_GH, DAVE = "u_alice_acme_io", "u_github_bob", "u_github_carol", "u_github_dave"
LINK_P2 = '<https://api.github.com/orgs/acme/members?role=all&per_page=100&page=2>; rel="next"'


class GitHubMock:
    def __init__(self, **state):
        self.state = {"role": "admin", "collab": 200, "installs": 200, "link_host": "api.github.com"}
        self.state.update(state)

    def members(self, request):
        q = request.url.params
        if q.get("filter") == "2fa_disabled":
            return httpx.Response(200, json=[{"login": "bob"}])
        if q.get("role") == "admin":
            return httpx.Response(200, json=[{"login": "alice"}])
        if q.get("page") == "2":
            return httpx.Response(200, json=[{"login": "carol"}])
        link = LINK_P2.replace("api.github.com", self.state["link_host"])
        return httpx.Response(200, json=[{"login": "alice"}, {"login": "bob"}], headers={"Link": link})

    def __call__(self, request: httpx.Request) -> httpx.Response:
        assert request.method == "GET", "GitHub connector must never write"
        assert request.headers["Authorization"] == f"Bearer {GH_TOKEN}"
        assert request.headers["Accept"] == "application/vnd.github+json"
        p, q, s = request.url.path, request.url.params, self.state
        if p == "/orgs/acme":
            return httpx.Response(200, json={"login": "acme", "name": "Acme Inc", "public_repos": 3})
        if p == "/user/memberships/orgs/acme":
            return httpx.Response(200, json={"role": s["role"], "state": "active"})
        if p == "/orgs/acme/members":
            return self.members(request)
        if p == "/users/alice":
            return httpx.Response(200, json={"login": "alice", "name": "Alice Admin", "email": "alice@acme.io"})
        if p == "/users/bob":
            return httpx.Response(200, json={"login": "bob", "name": "Bob Builder", "email": None})
        if p == "/users/carol":
            return httpx.Response(404, json={"message": "Not Found"})
        if p == "/orgs/acme/outside_collaborators":
            return httpx.Response(200, json=[{"login": "dave"}])
        if p == "/orgs/acme/repos":
            assert q["type"] == "all" and q["per_page"] == "100"
            return httpx.Response(200, json=[
                {"name": "core", "full_name": "acme/core", "private": True, "visibility": "private", "archived": False, "html_url": "https://github.com/acme/core", "description": "Core platform"},
                {"name": "website", "full_name": "acme/website", "private": False, "visibility": "public", "archived": False},
                {"name": "internal-tools", "full_name": "acme/internal-tools", "private": True, "visibility": "internal", "archived": False},
                {"name": "old-infra", "full_name": "acme/old-infra", "private": True, "visibility": "private", "archived": True},
            ])
        if p.startswith("/repos/acme/") and p.endswith("/collaborators"):
            if s["collab"] != 200:
                return httpx.Response(s["collab"], json={"message": "Must have push access to view repository collaborators."})
            assert q["affiliation"] == "all"
            return httpx.Response(200, json={
                "core": [
                    {"login": "alice", "role_name": "admin", "permissions": {"admin": True, "maintain": True, "push": True, "triage": True, "pull": True}},
                    {"login": "bob", "role_name": "write", "permissions": {"admin": False, "push": True, "pull": True}},
                    {"login": "dave", "role_name": "read", "permissions": {"pull": True}},
                ],
                "internal-tools": [{"login": "carol", "role_name": "maintain", "permissions": {"maintain": True, "push": True, "pull": True}}],
                "old-infra": [],
            }[p.split("/")[3]])
        if p == "/orgs/acme/installations":
            if s["installs"] != 200:
                return httpx.Response(s["installs"], json={"message": "Forbidden"})
            return httpx.Response(200, json={"total_count": 3, "installations": [
                {"id": 1, "app_slug": "deploy-bot", "repository_selection": "all", "created_at": "2024-03-01T10:00:00Z",
                 "permissions": {"contents": "write", "metadata": "read", "administration": "write"}},
                {"id": 2, "app_slug": "label-helper", "repository_selection": "selected", "permissions": {"issues": "write", "metadata": "read"}},
                {"id": 3, "app_slug": "retired-app", "repository_selection": "all", "suspended_at": "2024-05-01T00:00:00Z", "permissions": {"contents": "read"}},
            ]})
        raise AssertionError(f"unexpected request {request.method} {request.url}")


def gh_snapshot(config=None, **state):
    http, rec = make_http(GitHubMock(**state))
    connector = GitHubConnector(dict(config or GH_CONFIG), http)
    return connector.fetch(), rec, connector


def test_github_snapshot_contract_and_engine_acceptance():
    snap, rec, _ = gh_snapshot()
    nodes = check_snapshot(snap)
    assert snap.stats["users"] == 4 and snap.stats["resources"] == 4 and snap.stats["apps"] == 3 and snap.stats["repositories"] == 4
    assert snap.stats["devices"] == 0
    run_through_engine(snap)
    assert_read_only(rec, ())
    assert not any(r.method != "GET" for r in rec.requests)
    assert nodes["res_github_core"]["attributes"]["kind"] == "repository"


def test_github_members_2fa_admin_and_pagination():
    snap, rec, _ = gh_snapshot()
    nodes = check_snapshot(snap)
    ident = {i: nodes[i]["attributes"]["identity"] for i in (ALICE, BOB_GH, CAROL_GH)}
    assert ident[ALICE]["is_admin"] is True and ident[ALICE]["mfa_enabled"] is True
    assert ident[BOB_GH]["mfa_enabled"] is False and ident[BOB_GH]["is_admin"] is False
    assert CAROL_GH in nodes, "second page of members"
    assert nodes[ALICE]["attributes"]["email"] == "alice@acme.io" and nodes[ALICE]["label"] == "Alice Admin"
    assert nodes[BOB_GH]["attributes"]["email"] is None and nodes[BOB_GH]["attributes"]["github_login"] == "bob"
    assert any("Profile lookup failed for 1 member" in w for w in snap.warnings)
    assert ident[ALICE]["external"] is False
    assert not any("owner" in w and "2FA" in w for w in snap.warnings)


def test_github_outside_collaborators_are_external():
    snap, *_ = gh_snapshot()
    nodes = check_snapshot(snap)
    assert nodes[DAVE]["attributes"]["identity"]["external"] is True and nodes[DAVE]["department"] == "External"
    assert edge(snap, DAVE, "res_github_core")["actual_scope"] == ["read:repo"]


def test_github_repository_sensitivity():
    snap, *_ = gh_snapshot()
    nodes = check_snapshot(snap)
    assert nodes["res_github_core"]["sensitivity"] == "high"
    assert nodes["res_github_internal_tools"]["sensitivity"] == "high"
    assert nodes["res_github_website"]["sensitivity"] == "low"
    assert nodes["res_github_old_infra"]["sensitivity"] == "low"  # archived
    assert nodes["res_github_core"]["label"] == "acme/core" and nodes["res_github_core"]["description"] == "Core platform"


def test_github_collaborator_permissions_map_to_scopes():
    snap, rec, _ = gh_snapshot()
    check_snapshot(snap)
    assert edge(snap, ALICE, "res_github_core")["actual_scope"] == ["admin:repo"]
    assert edge(snap, BOB_GH, "res_github_core")["actual_scope"] == ["write:repo"]
    assert edge(snap, CAROL_GH, "res_github_internal_tools")["actual_scope"] == ["write:repo"]
    assert all(e["relationship"] == "accesses" for e in snap.edges if e["source"] in (ALICE, BOB_GH))
    assert "/repos/acme/website/collaborators" not in rec.paths(), "public repositories need no collaborator lookup"


def test_github_app_installations():
    snap, *_ = gh_snapshot()
    nodes = check_snapshot(snap)
    deploy = "app_github_deploy_bot"
    assert nodes[deploy]["attributes"]["consent_type"] == "Installation"
    for repo in ("core", "website", "internal_tools", "old_infra"):
        e = edge(snap, deploy, f"res_github_{repo}")
        assert e["actual_scope"] == ["write:administration", "write:contents"], "metadata is implicit, not a data scope"
        assert e["approved_date"] == "2024-03-01"
    assert not any(e["source"] == "app_github_label_helper" for e in snap.edges)
    assert any("label-helper is installed on selected repositories only" in w for w in snap.warnings)
    assert nodes["app_github_retired_app"]["status"] == "inactive"
    assert not any(e["source"] == "app_github_retired_app" for e in snap.edges)


def test_github_blast_radius_through_an_app_install():
    snap, *_ = gh_snapshot()
    G, _ = run_through_engine(snap)
    import networkx as nx
    from engine.graph_engine import effective_view

    reach = nx.descendants(effective_view(G), "app_github_deploy_bot")
    assert {"res_github_core", "res_github_internal_tools"} <= reach


def test_github_non_owner_token_reports_2fa_as_unknown():
    snap, rec, _ = gh_snapshot(role="member")
    nodes = check_snapshot(snap)
    assert all(nodes[i]["attributes"]["identity"]["mfa_enabled"] is None for i in (ALICE, BOB_GH, CAROL_GH))
    assert any("2FA status is unknown" in w for w in snap.warnings)
    assert not any(r.url.params.get("filter") for r in rec.requests)


def test_github_collaborators_forbidden_warns_once_and_stops():
    snap, rec, _ = gh_snapshot(collab=403)
    check_snapshot(snap)
    assert sum("collaborators unavailable" in w for w in snap.warnings) == 1
    assert len([p for p in rec.paths("/collaborators")]) == 1
    assert not any(e["target"] == "res_github_core" and e["source"] == ALICE for e in snap.edges)


def test_github_installations_forbidden_warns_without_failing():
    snap, *_ = gh_snapshot(installs=403)
    check_snapshot(snap)
    assert any("GitHub App installations unavailable" in w for w in snap.warnings)
    assert snap.stats["apps"] == 0


def test_github_caps_repositories_and_collaborator_lookups(monkeypatch):
    monkeypatch.setattr(GitHubConnector, "REPO_CAP", 3)
    monkeypatch.setattr(GitHubConnector, "COLLAB_REPO_CAP", 1)
    snap, rec, _ = gh_snapshot()
    nodes = check_snapshot(snap)
    assert sum(1 for n in nodes.values() if n["type"] == "resource") == 3
    assert "res_github_old_infra" not in nodes
    assert any("Capped at the 3 most recently pushed repositories" in w for w in snap.warnings)
    assert any("first 1 of 2 private repositories" in w for w in snap.warnings)
    assert len(rec.paths("/collaborators")) == 1


def test_github_bad_token_and_unknown_org_are_actionable():
    def unauthorised(request):
        return httpx.Response(401, json={"message": "Bad credentials"})

    http, _ = make_http(unauthorised)
    connector = GitHubConnector(dict(GH_CONFIG), http)
    for call in (connector.test, connector.fetch):
        with pytest.raises(ConnectorError) as exc:
            call()
        assert "rejected the token" in str(exc.value)
        assert_no_secrets([GH_TOKEN], str(exc.value))

    http404, _ = make_http(lambda r: httpx.Response(404, json={"message": "Not Found"}))
    with pytest.raises(ConnectorError, match="SAML SSO") as exc2:
        GitHubConnector(dict(GH_CONFIG), http404).test()
    assert_no_secrets([GH_TOKEN], str(exc2.value))
    with pytest.raises(ConnectorError, match="organisation name"):
        GitHubConnector({"token": GH_TOKEN, "org": "../etc"})


def test_github_pagination_never_follows_a_link_to_another_host():
    http, _ = make_http(GitHubMock(link_host="evil.example"))
    with pytest.raises(ConnectorError, match="unexpected host"):
        GitHubConnector(dict(GH_CONFIG), http).fetch()


def test_github_test_message_and_no_secrets_in_snapshot():
    http, _ = make_http(GitHubMock())
    assert GitHubConnector(dict(GH_CONFIG), http).test() == "Connected to GitHub organisation Acme Inc (acme): 3 public repositories"
    snap, *_ = gh_snapshot()
    assert_no_secrets([GH_TOKEN], json.dumps(snap.nodes), json.dumps(snap.edges), snap.warnings)


# ======================================================================= cross-connector
def test_same_person_gets_the_same_node_id_across_providers():
    """Email-based ids let the merge step fold a person seen by Microsoft and Google into one node."""
    ms, *_ = ms_snapshot()
    assert ELENA == f"u_{slug('elena@contoso.com')}" and any(n["id"] == ELENA for n in ms.nodes)
    assert ADA == "u_ada_acme_io"  # Google: same rule, so a shared email merges across providers
    gh, *_ = gh_snapshot()
    assert ALICE == "u_alice_acme_io" and any(n["id"] == ALICE for n in gh.nodes)  # GitHub, when the profile has a public email


def test_get_connector_builds_each_kind_with_the_injected_client(service_account):
    http, _ = make_http(lambda r: httpx.Response(500))
    assert isinstance(get_connector("microsoft365", dict(MS_CONFIG), http), Microsoft365Connector)
    assert isinstance(get_connector("github", dict(GH_CONFIG), http), GitHubConnector)
    assert isinstance(
        get_connector("google_workspace", {"service_account_json": service_account[2], "admin_email": G_ADMIN}, http),
        GoogleWorkspaceConnector,
    )
