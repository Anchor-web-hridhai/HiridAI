"""Microsoft 365 connector: Entra ID (users, apps, consent, admin roles) and Intune (devices).

Authentication is the OAuth client-credentials flow with an app registration the customer creates
(tenant ID, application ID, client secret) and grants read-only *application* permissions.

What it maps (all edges point from the holder of access to what it can reach):

* Entra users            -> ``user`` nodes (MFA registration, last sign-in, guest/external, admin role).
* Third-party apps       -> ``app`` nodes, only those holding at least one grant.
* OAuth consent          -> user -> app ``delegates_to`` (per-user consent, scopes the user consented to)
                            and app -> data family ``accesses`` (delegated + application permissions).
* Admin roles            -> user/app -> data family ``administers`` (Global Admin reaches every family).
* Intune managed devices -> ``device`` nodes with posture, plus device -> user ``holds_session_of``.
* Data families          -> five virtual resources: mail, files, teams, calendar, directory.

Application permissions are read for Microsoft Graph only (``appRoleAssignedTo``); permissions on the
Exchange Online and SharePoint APIs themselves are not enumerated.

Honest status: written against the provider's documented REST API and unit-tested with recorded-shape
fixtures via httpx.MockTransport. Not yet verified against a live tenant.
"""
from __future__ import annotations

import re
from typing import Optional

from .base import (
    BASIC_SCOPES,
    Connector,
    ConnectorError,
    Field,
    GraphBuilder,
    HttpClient,
    HttpStatusError,
    Snapshot,
    days_since,
    iso_date,
    make_node,
    platform_of,
    slug,
)

GRAPH = "https://graph.microsoft.com"
LOGIN = "https://login.microsoftonline.com"
GRAPH_APP_ID = "00000003-0000-0000-c000-000000000000"
EXCHANGE_APP_ID = "00000002-0000-0ff1-ce00-000000000000"
SHAREPOINT_APP_ID = "00000003-0000-0ff1-ce00-000000000000"
MICROSOFT_TENANT_ID = "f8cdef31-a31e-4b4a-93e4-5f571e91255a"  # owner of first-party service principals

FAMILIES = ("mail", "files", "teams", "calendar", "directory")
FAMILY_META = {
    "mail": ("Exchange Online mail", "high", "Mailboxes across the tenant."),
    "files": ("SharePoint & OneDrive files", "high", "Sites, document libraries and personal drives."),
    "teams": ("Teams chats & channels", "high", "Chat history, channel messages and files shared in Teams."),
    "calendar": ("Calendars", "low", "Meeting and availability data."),
    "directory": ("Entra directory", "medium", "Users, groups, apps and role assignments."),
}

# Graph scope prefix -> (scope noun, data family)
PREFIXES: dict[str, tuple[str, str]] = {
    "files": ("files", "files"),
    "sites": ("sites", "files"),
    "mail": ("mail", "mail"),
    "mailboxsettings": ("mailbox_settings", "mail"),
    "calendars": ("calendar", "calendar"),
    "chat": ("chat", "teams"),
    "chatmessage": ("chat", "teams"),
    "team": ("teams", "teams"),
    "teammember": ("teams", "teams"),
    "teamsettings": ("teams", "teams"),
    "channel": ("channels", "teams"),
    "channelmessage": ("channels", "teams"),
    "channelsettings": ("channels", "teams"),
    "directory": ("directory", "directory"),
    "user": ("users", "directory"),
    "group": ("groups", "directory"),
    "groupmember": ("groups", "directory"),
    "application": ("applications", "directory"),
    "rolemanagement": ("roles", "directory"),
    "policy": ("policy", "directory"),
    "auditlog": ("audit_log", "directory"),
    "reports": ("reports", "directory"),
}
# Scopes that do not follow the Prefix.Verb.Scope shape.
SPECIAL: dict[str, tuple[list[str], str]] = {
    "ews.accessasuser.all": (["read:mail_all", "write:mail_all"], "mail"),
    "full_access_as_app": (["read:mail_all", "write:mail_all"], "mail"),
    "exchange.manageasapp": (["admin:mail_all"], "mail"),
    "allsites.read": (["read:sites_all"], "files"),
    "allsites.write": (["read:sites_all", "write:sites_all"], "files"),
    "allsites.manage": (["admin:sites_all"], "files"),
    "allsites.fullcontrol": (["admin:sites_all"], "files"),
    "myfiles.read": (["read:files"], "files"),
    "myfiles.write": (["read:files", "write:files"], "files"),
}
BASIC_RAW = {"openid", "profile", "email", "offline_access", "user.read"}
VERBS: dict[str, list[str]] = {
    "read": ["read"],
    "readbasic": ["read"],
    "readwrite": ["read", "write"],
    "write": ["write"],
    "send": ["send"],
    "fullcontrol": ["admin"],
    "manage": ["admin"],
    "accessasuser": ["admin"],
}
SUFFIX = {"all": "_all", "shared": "_shared", "selected": "_selected"}
DEFAULT_FAMILY_BY_RESOURCE = {EXCHANGE_APP_ID: "mail", SHAREPOINT_APP_ID: "files"}

ADMIN_ROLE_FAMILIES: dict[str, tuple[str, ...]] = {
    "global administrator": FAMILIES,
    "exchange administrator": ("mail", "calendar"),
    "sharepoint administrator": ("files",),
    "teams administrator": ("teams",),
}


def normalize_scope(raw: str, resource_app_id: Optional[str] = None) -> tuple[list[str], Optional[str]]:
    """Graph scope name -> (``<verb>:<noun>`` strings, data family or ``None``).

    ``Files.ReadWrite.All`` -> ``(["read:files_all", "write:files_all"], "files")``.
    Unknown scopes pass through as ``scope:<raw>`` (family taken from the resource API when known).
    """
    raw = (raw or "").strip()
    low = raw.lower()
    if not raw:
        return [], None
    if low in BASIC_RAW:
        return sorted(BASIC_SCOPES), None
    if low in SPECIAL:
        scopes, family = SPECIAL[low]
        return list(scopes), family
    parts = low.split(".")
    fallback_family = DEFAULT_FAMILY_BY_RESOURCE.get(resource_app_id or "")
    if parts[0] in PREFIXES and len(parts) >= 2 and parts[1] in VERBS:
        noun, family = PREFIXES[parts[0]]
        suffix = SUFFIX.get(parts[2], "") if len(parts) > 2 else ""
        return [f"{verb}:{noun}{suffix}" for verb in VERBS[parts[1]]], family
    return [f"scope:{raw}"], fallback_family


def group_scopes(raw_scopes: list[str], resource_app_id: Optional[str] = None) -> tuple[dict[Optional[str], list[str]], list[str]]:
    """Group normalised scopes by data family. Returns (family -> scopes, all normalised scopes)."""
    by_family: dict[Optional[str], list[str]] = {}
    everything: list[str] = []
    for raw in raw_scopes:
        scopes, family = normalize_scope(raw, resource_app_id)
        by_family.setdefault(family, [])
        for s in scopes:
            if s not in by_family[family]:
                by_family[family].append(s)
            if s not in everything:
                everything.append(s)
    return by_family, everything


class Microsoft365Connector(Connector):
    kind = "microsoft365"
    title = "Microsoft 365"
    description = "Entra ID users, admin roles and third-party app consent, plus Intune-managed devices."
    docs_url = "https://learn.microsoft.com/graph/auth-v2-service"
    fields = [
        Field("tenant_id", "Tenant ID", placeholder="00000000-0000-0000-0000-000000000000", help="Directory (tenant) ID of your Entra ID."),
        Field("client_id", "Application (client) ID", placeholder="00000000-0000-0000-0000-000000000000", help="From the app registration you created for ANCHOR."),
        Field("client_secret", "Client secret value", secret=True, help="The secret's value (not its ID). Stored encrypted on this machine."),
    ]
    required_permissions = [
        "Organization.Read.All",
        "User.Read.All",
        "Application.Read.All (apps and their application permissions)",
        "DelegatedPermissionGrant.Read.All (OAuth consent)",
        "RoleManagement.Read.Directory (admin roles)",
        "AuditLog.Read.All (sign-in activity and MFA registration; Entra ID P1)",
        "DeviceManagementManagedDevices.Read.All (Intune devices; optional)",
    ]

    def __init__(self, config: dict[str, str], http: Optional[HttpClient] = None) -> None:
        super().__init__(config, http)
        self.tenant_id = self.config["tenant_id"]
        if not re.fullmatch(r"[A-Za-z0-9.\-]+", self.tenant_id):
            raise ConnectorError("The tenant ID looks invalid. Use the directory (tenant) ID or a verified domain name.")
        self._token: Optional[str] = None

    # ------------------------------------------------------------------ auth / transport
    def _access_token(self) -> str:
        if self._token:
            return self._token
        url = f"{LOGIN}/{self.tenant_id}/oauth2/v2.0/token"
        try:
            body = self.http.post_form(
                url,
                {
                    "client_id": self.config["client_id"],
                    "client_secret": self.config["client_secret"],
                    "scope": f"{GRAPH}/.default",
                    "grant_type": "client_credentials",
                },
            )
        except HttpStatusError as exc:
            if exc.status in (400, 401):
                code = f" ({exc.code})" if exc.code else ""
                raise ConnectorError(
                    f"Microsoft rejected the credentials{code}. Check the tenant ID, the application (client) ID and the "
                    "client secret value (not the secret ID), and that the secret has not expired."
                ) from None
            raise
        token = body.get("access_token") if isinstance(body, dict) else None
        if not token:
            raise ConnectorError("Microsoft did not return an access token. Check the app registration.")
        self.http.add_secret(token)
        self._token = token
        return token

    def _headers(self, extra: Optional[dict] = None) -> dict:
        headers = {"Authorization": f"Bearer {self._access_token()}", "Accept": "application/json"}
        headers.update(extra or {})
        return headers

    def _get(self, path: str, params: Optional[dict] = None, headers: Optional[dict] = None):
        return self.http.get_json(f"{GRAPH}{path}", self._headers(headers), params)

    def _pages(self, path: str, params: Optional[dict] = None, headers: Optional[dict] = None):
        return self.http.paginate_graph(f"{GRAPH}{path}", self._headers(headers), params)

    # ------------------------------------------------------------------------------ test
    def test(self) -> str:
        try:
            org = self._get("/v1.0/organization")
            name = ((org.get("value") or [{}])[0]).get("displayName") or self.tenant_id
            users = self._get("/v1.0/users", {"$top": 1, "$count": "true"}, {"ConsistencyLevel": "eventual"})
        except HttpStatusError as exc:
            if exc.status == 403:
                raise ConnectorError(
                    "Connected, but the app registration cannot read the directory. Grant the application permissions "
                    "Organization.Read.All and User.Read.All and click 'Grant admin consent'."
                ) from None
            raise
        count = users.get("@odata.count")
        suffix = f": {count} users visible" if isinstance(count, int) else ""
        return f"Connected to {name} (tenant {self.tenant_id}){suffix}"

    # ----------------------------------------------------------------------------- fetch
    def fetch(self) -> Snapshot:
        warnings: list[str] = []
        b = GraphBuilder()

        org_name = self._org_name(warnings)
        for family in FAMILIES:
            label, sensitivity, desc = FAMILY_META[family]
            b.add_node(
                make_node(
                    f"res_m365_{family}", label, "resource",
                    department="IT", sensitivity=sensitivity, owner=org_name, description=desc,
                    attributes={"kind": "data_family", "provider": "microsoft365"},
                )
            )

        users_by_id, users_by_upn = self._users(b, warnings)
        self._devices(b, users_by_upn, warnings)
        apps = self._apps(b, users_by_id, warnings)
        self._admin_roles(b, users_by_id, apps, warnings)
        if b.dropped_edges:
            warnings.append(f"{b.dropped_edges} permission(s) referenced entities that were not in the directory and were skipped.")
        return b.snapshot(warnings)

    # -- organisation
    def _org_name(self, warnings: list[str]) -> str:
        try:
            org = self._get("/v1.0/organization")
            return ((org.get("value") or [{}])[0]).get("displayName") or self.tenant_id
        except HttpStatusError as exc:
            if exc.status == 403:
                warnings.append("Could not read the organisation name (needs Organization.Read.All).")
                return self.tenant_id
            raise

    # -- users
    def _users(self, b: GraphBuilder, warnings: list[str]) -> tuple[dict[str, str], dict[str, str]]:
        select = "id,displayName,mail,userPrincipalName,department,jobTitle,accountEnabled,userType,signInActivity,assignedLicenses,createdDateTime"
        try:
            raw_users = list(self._pages("/v1.0/users", {"$select": select, "$top": 500}))
        except HttpStatusError as exc:
            if exc.status not in (400, 403):
                raise
            warnings.append(
                "Sign-in activity is unavailable (needs AuditLog.Read.All and Entra ID P1); dormant-account checks are skipped."
            )
            select = select.replace("signInActivity,", "")
            raw_users = list(self._pages("/v1.0/users", {"$select": select, "$top": 500}))

        registration = self._mfa_registration(warnings)
        users_by_id: dict[str, str] = {}
        users_by_upn: dict[str, str] = {}
        for u in raw_users:
            upn = (u.get("userPrincipalName") or "").lower()
            email = (u.get("mail") or upn).lower()
            if not email:
                continue
            node_id = f"u_{slug(email)}"
            reg = registration.get(u.get("id", ""), {})
            activity = u.get("signInActivity") or {}
            stamps = [activity.get("lastSignInDateTime"), activity.get("lastNonInteractiveSignInDateTime")]
            days = [d for d in (days_since(s) for s in stamps) if d is not None]
            name = u.get("displayName") or email
            node = make_node(
                node_id, name, "user",
                department=u.get("department") or "Unassigned",
                status="active" if u.get("accountEnabled", True) else "inactive",
                sensitivity="low", owner=name,
                description=f"{u.get('jobTitle') or 'Member'} in Microsoft Entra ID.",
                attributes={
                    "email": email,
                    "title": u.get("jobTitle") or "",
                    "identity": {
                        "mfa_enabled": reg.get("isMfaRegistered") if isinstance(reg.get("isMfaRegistered"), bool) else None,
                        "is_admin": bool(reg.get("isAdmin", False)),
                        "last_sign_in_days": min(days) if days else None,
                        "external": (u.get("userType") or "").lower() == "guest",
                        "source": self.kind,
                    },
                },
            )
            b.add_node(node)
            if u.get("id"):
                users_by_id[u["id"]] = node_id
            if upn:
                users_by_upn[upn] = node_id
            if email:
                users_by_upn.setdefault(email, node_id)
        return users_by_id, users_by_upn

    def _mfa_registration(self, warnings: list[str]) -> dict[str, dict]:
        try:
            rows = self._pages("/v1.0/reports/authenticationMethods/userRegistrationDetails")
            return {r["id"]: r for r in rows if r.get("id")}
        except HttpStatusError as exc:
            if exc.status in (400, 403, 404):
                warnings.append(
                    f"MFA registration report unavailable (HTTP {exc.status}; needs AuditLog.Read.All and Entra ID P1); "
                    "MFA status is shown as unknown."
                )
                return {}
            raise

    # -- devices (Intune)
    def _devices(self, b: GraphBuilder, users_by_upn: dict[str, str], warnings: list[str]) -> None:
        select = "id,deviceName,operatingSystem,osVersion,complianceState,isEncrypted,lastSyncDateTime,userPrincipalName,managedDeviceOwnerType"
        try:
            rows = list(self._pages("/v1.0/deviceManagement/managedDevices", {"$select": select}))
        except HttpStatusError as exc:
            if exc.status in (400, 403, 404):
                warnings.append(
                    f"Intune devices unavailable (HTTP {exc.status}): needs DeviceManagementManagedDevices.Read.All and an Intune licence."
                )
                return
            raise
        for d in rows:
            if not d.get("id"):
                continue
            upn = (d.get("userPrincipalName") or "").lower()
            bound = users_by_upn.get(upn)
            compliance = (d.get("complianceState") or "").lower()
            posture: dict = {
                "os": d.get("operatingSystem") or "",
                "os_version": d.get("osVersion") or "",
                "last_seen": d.get("lastSyncDateTime"),
                "source": self.kind,
            }
            if isinstance(d.get("isEncrypted"), bool):
                posture["disk_encrypted"] = d["isEncrypted"]
            if compliance in ("compliant", "noncompliant"):
                posture["compliant"] = compliance == "compliant"
            owner_user = b.nodes.get(bound) if bound else None
            node_id = f"dev_m365_{slug(d['id'])[:16]}"
            b.add_node(
                make_node(
                    node_id, d.get("deviceName") or node_id, "device",
                    department=(owner_user or {}).get("department", "Unassigned"),
                    sensitivity="medium",
                    owner=(owner_user or {}).get("owner") or upn or "Unassigned",
                    description=f"Intune-managed {d.get('operatingSystem') or 'device'}.",
                    attributes={
                        "managed": True,
                        "bound_user": bound,
                        "platform": platform_of(d.get("operatingSystem")),
                        "ownership": d.get("managedDeviceOwnerType") or "unknown",
                        "posture": posture,
                    },
                )
            )
            if bound:
                b.add_edge(
                    node_id, bound, "holds_session_of", ["session:user_token"],
                    purpose="Device holds the signed-in session of its primary user.",
                    approved_by="Intune enrolment", approved_date=iso_date(d.get("lastSyncDateTime")),
                    owner=(owner_user or {}).get("owner", ""),
                )

    # -- apps, consent and application permissions
    def _apps(self, b: GraphBuilder, users_by_id: dict[str, str], warnings: list[str]) -> dict[str, str]:
        select = "id,appId,displayName,publisherName,servicePrincipalType,appOwnerOrganizationId,verifiedPublisher,homepage,accountEnabled"
        sps = list(self._pages("/v1.0/servicePrincipals", {"$select": select, "$top": 999}))
        sp_by_id = {sp["id"]: sp for sp in sps if sp.get("id")}
        candidates = {
            sp["id"]
            for sp in sps
            if sp.get("id")
            and (sp.get("servicePrincipalType") or "Application") == "Application"
            and sp.get("appOwnerOrganizationId") != MICROSOFT_TENANT_ID
        }

        uses: dict[str, dict] = {}

        def use(sp_id: str) -> dict:
            return uses.setdefault(
                sp_id,
                {"consent": set(), "family": {}, "raw": {}, "user_grants": [], "unmapped": set(), "approved": None},
            )

        # Delegated permissions (OAuth consent grants)
        try:
            for g in self._pages("/v1.0/oauth2PermissionGrants"):
                client = g.get("clientId")
                if client not in candidates:
                    continue
                resource_app = (sp_by_id.get(g.get("resourceId")) or {}).get("appId")
                raw = [s for s in (g.get("scope") or "").split() if s]
                if not raw:
                    continue
                by_family, everything = group_scopes(raw, resource_app)
                u = use(client)
                consent = g.get("consentType") or "Principal"
                u["consent"].add(consent)
                for family, scopes in by_family.items():
                    if family is None:
                        u["unmapped"].update(x for x in scopes if x not in BASIC_SCOPES)
                        continue
                    u["family"].setdefault(family, set()).update(scopes)
                    u["raw"].setdefault(family, set()).update(raw)
                u["approved"] = u["approved"] or iso_date(g.get("startTime"))
                if consent == "Principal" and users_by_id.get(g.get("principalId")):
                    u["user_grants"].append((users_by_id[g["principalId"]], everything, raw))
        except HttpStatusError as exc:
            if exc.status in (400, 403):
                warnings.append(
                    f"OAuth consent grants unavailable (HTTP {exc.status}): needs DelegatedPermissionGrant.Read.All; apps will be incomplete."
                )
            else:
                raise

        # Application permissions on Microsoft Graph (tenant-wide, no user involved)
        self._app_roles(candidates, use, warnings)

        retained: dict[str, str] = {}
        for sp_id, u in uses.items():
            sp = sp_by_id[sp_id]
            app_id = sp.get("appId") or sp_id
            node_id = f"app_m365_{slug(app_id)}"
            retained[sp_id] = node_id
            verified = sp.get("verifiedPublisher") or {}
            publisher = sp.get("publisherName") or verified.get("displayName") or ""
            name = sp.get("displayName") or app_id
            external = sp.get("appOwnerOrganizationId") not in (None, self.tenant_id)
            b.add_node(
                make_node(
                    node_id, name, "app",
                    department="Integrations", sensitivity="medium", owner=publisher or "unknown",
                    description=f"{'Third-party' if external else 'In-house'} app registered in Entra ID.",
                    attributes={
                        "publisher": publisher,
                        "verified": bool(verified.get("verifiedPublisherId")),
                        "consent_type": "+".join(sorted(u["consent"])),
                        "homepage": sp.get("homepage") or "",
                        "app_id": app_id,
                        **({"unmapped_scopes": sorted(u["unmapped"])} if u["unmapped"] else {}),
                    },
                )
            )
            admin_consent = bool(u["consent"] & {"AllPrincipals", "Application"})
            for family, scopes in u["family"].items():
                raw = sorted(u["raw"].get(family, set()))
                b.add_edge(
                    node_id, f"res_m365_{family}", "accesses", sorted(scopes),
                    purpose="Granted in Entra ID: " + ", ".join(raw) + (" (tenant-wide consent)" if admin_consent else ""),
                    approved_by="Tenant admin (admin consent)" if admin_consent else "End user consent",
                    approved_date=u["approved"], owner=publisher or "unknown",
                )
            for user_node, scopes, raw in u["user_grants"]:
                b.add_edge(
                    user_node, node_id, "delegates_to", scopes,
                    purpose="User consented to: " + ", ".join(sorted(raw)),
                    approved_by=(b.nodes.get(user_node) or {}).get("owner", "End user"),
                    approved_date=u["approved"], owner=(b.nodes.get(user_node) or {}).get("owner", ""),
                )
        return retained

    def _app_roles(self, candidates: set[str], use, warnings: list[str]) -> None:
        try:
            graph_sp = self._get(
                f"/v1.0/servicePrincipals(appId='{GRAPH_APP_ID}')", {"$select": "id,appRoles"}
            )
            role_values = {r["id"]: r.get("value") for r in graph_sp.get("appRoles", []) if r.get("id") and r.get("value")}
            graph_sp_id = graph_sp.get("id")
            if not graph_sp_id:
                return
            for a in self._pages(f"/v1.0/servicePrincipals/{graph_sp_id}/appRoleAssignedTo"):
                principal = a.get("principalId")
                value = role_values.get(a.get("appRoleId"))
                if principal not in candidates or not value:
                    continue
                by_family, _ = group_scopes([value], GRAPH_APP_ID)
                u = use(principal)
                u["consent"].add("Application")
                for family, scopes in by_family.items():
                    if family is None:
                        u["unmapped"].update(x for x in scopes if x not in BASIC_SCOPES)
                        continue
                    u["family"].setdefault(family, set()).update(scopes)
                    u["raw"].setdefault(family, set()).add(value)
                u["approved"] = u["approved"] or iso_date(a.get("createdDateTime"))
        except HttpStatusError as exc:
            if exc.status in (400, 403, 404):
                warnings.append(
                    f"Application permissions unavailable (HTTP {exc.status}): needs Application.Read.All; app-only access is not shown."
                )
            else:
                raise

    # -- admin roles
    def _admin_roles(self, b: GraphBuilder, users_by_id: dict[str, str], apps: dict[str, str], warnings: list[str]) -> None:
        try:
            roles = list(self._pages("/v1.0/directoryRoles"))
        except HttpStatusError as exc:
            if exc.status in (400, 403):
                warnings.append(f"Admin roles unavailable (HTTP {exc.status}): needs RoleManagement.Read.Directory.")
                return
            raise
        for role in roles:
            name = role.get("displayName") or ""
            low = name.lower()
            families = ADMIN_ROLE_FAMILIES.get(low)
            if families is None:
                if "administrator" not in low:
                    continue
                families = ("directory",)
            try:
                members = list(self._pages(f"/v1.0/directoryRoles/{role['id']}/members"))
            except HttpStatusError as exc:
                if exc.status in (400, 403, 404):
                    warnings.append(f"Members of the '{name}' role could not be read (HTTP {exc.status}).")
                    continue
                raise
            for m in members:
                holder = users_by_id.get(m.get("id")) or apps.get(m.get("id"))
                if not holder:
                    continue
                node = b.nodes[holder]
                if node["type"] == "user":
                    node["attributes"]["identity"]["is_admin"] = True
                for family in families:
                    b.add_edge(
                        holder, f"res_m365_{family}", "administers", [f"admin:{family}"],
                        purpose=f"Entra role: {name}", approved_by="Entra ID role assignment",
                        owner=node.get("owner", ""),
                    )
