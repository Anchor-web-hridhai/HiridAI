"""Google Workspace connector: Directory users, per-user OAuth grants, mobile and ChromeOS devices.

Authentication is a service account with domain-wide delegation, impersonating a super admin
(``admin_email``). The connector signs an RS256 JWT with ``cryptography`` and exchanges it for an access
token; only read-only Admin SDK scopes are requested.

What it maps (edges point from the holder of access to what it can reach):

* Directory users      -> ``user`` nodes (2-step verification, last login, suspended, admin flags).
* OAuth tokens         -> third-party ``app`` nodes; user -> app ``delegates_to`` and app -> data family
                          ``accesses`` (Gmail, Drive, Calendar, Directory) from the scopes users granted.
* Super / delegated admins -> ``administers`` edges to the Admin console (critical) or the directory.
* Mobile + ChromeOS devices -> ``device`` nodes with posture, plus device -> user ``holds_session_of``.

Per-user token lookups are one API call per user, so they are capped (``TOKEN_LOOKUP_CAP``) with a warning.

Honest status: written against the provider's documented REST API and unit-tested with recorded-shape
fixtures via httpx.MockTransport. Not yet verified against a live tenant.
"""
from __future__ import annotations

import base64
import json
import time
from typing import Optional
from urllib.parse import quote

from cryptography.exceptions import UnsupportedAlgorithm
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import padding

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
    make_node,
    platform_of,
    slug,
)

TOKEN_URI = "https://oauth2.googleapis.com/token"
ADMIN = "https://admin.googleapis.com/admin/directory/v1"
SCOPES = [
    "https://www.googleapis.com/auth/admin.directory.user.readonly",
    "https://www.googleapis.com/auth/admin.directory.device.mobile.readonly",
    "https://www.googleapis.com/auth/admin.directory.device.chromeos.readonly",
    "https://www.googleapis.com/auth/admin.directory.user.security",
]

FAMILY_META = {
    "mail": ("Gmail", "high", "Mailboxes across the domain."),
    "drive": ("Google Drive", "high", "My Drive, shared drives, Docs, Sheets and Slides."),
    "calendar": ("Google Calendar", "low", "Meeting and availability data."),
    "directory": ("Google directory", "medium", "Users, groups, contacts and org structure."),
}

_PROFILE_SCOPES = {"openid", "email", "profile", "userinfo.email", "userinfo.profile"}


def normalize_scope(raw: str) -> tuple[list[str], Optional[str]]:
    """Google OAuth scope URL -> (``<verb>:<noun>`` strings, data family or ``None``).

    ``https://www.googleapis.com/auth/drive`` -> ``(["read:drive_all", "write:drive_all"], "drive")``.
    Unknown scopes pass through as ``scope:<name>``.
    """
    raw = (raw or "").strip()
    if not raw:
        return [], None
    low = raw.lower().rstrip("/")
    if low == "https://mail.google.com":
        return ["read:mail_all", "write:mail_all", "delete:mail_all"], "mail"
    rest = low.split("/auth/", 1)[1] if "/auth/" in low else low
    if rest in _PROFILE_SCOPES:
        return sorted(BASIC_SCOPES), None
    readonly = rest.endswith(".readonly")
    if rest.startswith("admin.directory"):
        return (["read:directory_all"] if readonly else ["read:directory_all", "write:directory_all"]), "directory"
    if rest.startswith("admin.reports"):
        return ["read:reports_all"], "directory"
    if rest == "cloud-platform":
        return ["admin:cloud_platform"], None
    head, _, tail = rest.partition(".")
    if head == "drive":
        table = {
            "": ["read:drive_all", "write:drive_all"],
            "readonly": ["read:drive_all"],
            "file": ["read:drive_file", "write:drive_file"],
            "metadata": ["read:drive_metadata"],
            "metadata.readonly": ["read:drive_metadata"],
            "appdata": ["read:drive_appdata", "write:drive_appdata"],
        }
        return table.get(tail, [f"scope:{rest}"]), "drive"
    if head == "gmail":
        table = {
            "readonly": ["read:mail_all"],
            "modify": ["read:mail_all", "write:mail_all"],
            "send": ["send:mail"],
            "compose": ["write:mail"],
            "insert": ["write:mail"],
            "metadata": ["read:mail_metadata"],
            "labels": ["write:mail_labels"],
            "settings.basic": ["write:mail_settings"],
            "settings.sharing": ["write:mail_settings"],
        }
        return table.get(tail, [f"scope:{rest}"]), "mail"
    if head == "calendar":
        read_only = tail in ("readonly", "events.readonly", "settings.readonly")
        return (["read:calendar"] if read_only else ["read:calendar", "write:calendar"]), "calendar"
    if head in ("spreadsheets", "documents", "presentations"):
        noun = {"spreadsheets": "sheets", "documents": "docs", "presentations": "slides"}[head]
        return ([f"read:{noun}"] if tail == "readonly" else [f"read:{noun}", f"write:{noun}"]), "drive"
    if head == "contacts":
        return (["read:contacts"] if tail == "readonly" else ["read:contacts", "write:contacts"]), "directory"
    return [f"scope:{rest}"], None


def _b64url(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode("ascii")


def sign_jwt(claims: dict, private_key_pem: str) -> str:
    """RS256 JWT for the service-account token exchange."""
    try:
        key = serialization.load_pem_private_key(private_key_pem.encode("utf-8"), password=None)
    except (ValueError, TypeError, UnsupportedAlgorithm):
        raise ConnectorError(
            "The private_key in the service-account JSON could not be read. Paste the whole JSON key file as downloaded."
        ) from None
    signing_input = (
        _b64url(json.dumps({"alg": "RS256", "typ": "JWT"}, separators=(",", ":")).encode())
        + "."
        + _b64url(json.dumps(claims, separators=(",", ":")).encode())
    )
    try:
        signature = key.sign(signing_input.encode("ascii"), padding.PKCS1v15(), hashes.SHA256())
    except (TypeError, AttributeError):
        raise ConnectorError("The service-account key is not an RSA key.") from None
    return signing_input + "." + _b64url(signature)


class GoogleWorkspaceConnector(Connector):
    kind = "google_workspace"
    title = "Google Workspace"
    description = "Directory users, 2-step verification, third-party OAuth grants and managed devices."
    docs_url = "https://developers.google.com/workspace/guides/create-credentials#service-account"
    fields = [
        Field(
            "service_account_json", "Service account key (JSON)", secret=True, multiline=True,
            placeholder='{"type": "service_account", ...}',
            help="The JSON key file of a service account with domain-wide delegation. Stored encrypted on this machine.",
        ),
        Field("admin_email", "Admin email to impersonate", placeholder="admin@yourcompany.com", help="A super admin the service account acts as."),
        Field("domain", "Primary domain", required=False, placeholder="yourcompany.com", help="Optional. Defaults to the admin email's domain."),
    ]
    required_permissions = [
        "Domain-wide delegation of the service account for these read-only scopes:",
        *[s.replace("https://www.googleapis.com/auth/", "") for s in SCOPES],
        "Admin SDK API enabled in the Google Cloud project",
    ]
    TOKEN_LOOKUP_CAP = 200

    def __init__(self, config: dict[str, str], http: Optional[HttpClient] = None) -> None:
        super().__init__(config, http)
        try:
            key = json.loads(self.config["service_account_json"])
        except ValueError:
            raise ConnectorError("The service-account key is not valid JSON. Paste the whole key file as downloaded.") from None
        if not isinstance(key, dict) or not key.get("client_email") or not key.get("private_key"):
            raise ConnectorError("The service-account key must contain client_email and private_key.")
        self._client_email: str = str(key["client_email"])
        self._private_key: str = str(key["private_key"])
        self.http.add_secret(self._private_key)
        self.admin_email = self.config["admin_email"].lower()
        if "@" not in self.admin_email:
            raise ConnectorError("The admin email must be a full address such as admin@yourcompany.com.")
        self.domain = (self.config.get("domain") or self.admin_email.split("@", 1)[1]).lower()
        self._token: Optional[str] = None

    # ------------------------------------------------------------------ auth / transport
    def _access_token(self) -> str:
        if self._token:
            return self._token
        now = int(time.time())
        assertion = sign_jwt(
            {
                "iss": self._client_email,
                "sub": self.admin_email,
                "scope": " ".join(SCOPES),
                "aud": TOKEN_URI,
                "iat": now,
                "exp": now + 3600,
            },
            self._private_key,
        )
        self.http.add_secret(assertion)
        try:
            body = self.http.post_form(
                TOKEN_URI, {"grant_type": "urn:ietf:params:oauth:grant-type:jwt-bearer", "assertion": assertion}
            )
        except HttpStatusError as exc:
            if exc.status in (400, 401):
                code = f" ({exc.code})" if exc.code else ""
                raise ConnectorError(
                    f"Google rejected the service account{code}. In the Admin console (Security > API controls > Domain-wide "
                    "delegation) authorise the service account's client ID for the read-only Admin SDK scopes, and make sure "
                    "the admin email is a super admin."
                ) from None
            raise
        token = body.get("access_token") if isinstance(body, dict) else None
        if not token:
            raise ConnectorError("Google did not return an access token. Check the service account and delegation.")
        self.http.add_secret(token)
        self._token = token
        return token

    def _headers(self) -> dict:
        return {"Authorization": f"Bearer {self._access_token()}", "Accept": "application/json"}

    def _get(self, path: str, params: Optional[dict] = None):
        return self.http.get_json(f"{ADMIN}{path}", self._headers(), params)

    def _pages(self, path: str, items_key: str, params: Optional[dict] = None):
        return self.http.paginate_google(f"{ADMIN}{path}", items_key, self._headers(), params)

    # ------------------------------------------------------------------------------ test
    def test(self) -> str:
        try:
            self._get("/users", {"customer": "my_customer", "maxResults": 1, "fields": "users(primaryEmail),nextPageToken"})
        except HttpStatusError as exc:
            if exc.status in (401, 403):
                raise ConnectorError(
                    "The token was issued but the Admin SDK refused to list users. Check that the Admin SDK API is enabled, "
                    "the delegated scopes include admin.directory.user.readonly, and the admin email is a super admin."
                ) from None
            raise
        return f"Connected to Google Workspace ({self.domain}) as {self.admin_email}: the directory is readable"

    # ----------------------------------------------------------------------------- fetch
    def fetch(self) -> Snapshot:
        warnings: list[str] = []
        b = GraphBuilder()
        for family, (label, sensitivity, desc) in FAMILY_META.items():
            b.add_node(
                make_node(
                    f"res_google_{family}", label, "resource",
                    department="IT", sensitivity=sensitivity, owner=self.domain, description=desc,
                    attributes={"kind": "data_family", "provider": "google_workspace"},
                )
            )

        users = self._users(b)
        self._tokens(b, users, warnings)
        self._mobile_devices(b, warnings)
        self._chromeos_devices(b, warnings)
        if b.dropped_edges:
            warnings.append(f"{b.dropped_edges} permission(s) referenced entities that were not in the directory and were skipped.")
        return b.snapshot(warnings)

    # -- users
    def _users(self, b: GraphBuilder) -> list[dict]:
        rows = list(
            self._pages(
                "/users", "users",
                {"customer": "my_customer", "maxResults": 500, "projection": "full", "orderBy": "email"},
            )
        )
        found: list[dict] = []
        super_admins: list[str] = []
        for u in rows:
            email = (u.get("primaryEmail") or "").lower()
            if not email:
                continue
            node_id = f"u_{slug(email)}"
            orgs = [o for o in (u.get("organizations") or []) if isinstance(o, dict)]
            org = next((o for o in orgs if o.get("primary")), orgs[0] if orgs else {})
            ou_parts = [p for p in (u.get("orgUnitPath") or "/").split("/") if p]
            department = org.get("department") or (ou_parts[-1] if ou_parts else "Unassigned")
            name = (u.get("name") or {}).get("fullName") or email
            last_login = u.get("lastLoginTime") or ""
            never = last_login.startswith("1970")
            is_super = bool(u.get("isAdmin"))
            is_delegated = bool(u.get("isDelegatedAdmin"))
            two_sv = u.get("isEnrolledIn2Sv")
            node = make_node(
                node_id, name, "user",
                department=department, status="inactive" if u.get("suspended") else "active",
                sensitivity="low", owner=name,
                description=f"{org.get('title') or 'Member'} in Google Workspace.",
                attributes={
                    "email": email,
                    "title": org.get("title") or "",
                    "identity": {
                        "mfa_enabled": two_sv if isinstance(two_sv, bool) else None,
                        "is_admin": is_super or is_delegated,
                        "last_sign_in_days": None if never else days_since(last_login),
                        "external": False,
                        "source": self.kind,
                    },
                },
            )
            b.add_node(node)
            found.append({"node_id": node_id, "email": email, "suspended": bool(u.get("suspended")), "name": name})
            if is_super:
                super_admins.append(node_id)
            elif is_delegated:
                b.add_edge(
                    node_id, "res_google_directory", "administers", ["admin:directory"],
                    purpose="Delegated admin role in Google Workspace.", approved_by="Workspace super admin", owner=name,
                )
        if super_admins:
            b.add_node(
                make_node(
                    "res_google_admin", "Google Admin console", "resource",
                    department="IT", sensitivity="critical", owner=self.domain,
                    description="Users, security settings, devices and billing for the whole domain.",
                    attributes={"kind": "data_family", "provider": "google_workspace"},
                )
            )
            for node_id in super_admins:
                b.add_edge(
                    node_id, "res_google_admin", "administers", ["admin:console"],
                    purpose="Super admin role in Google Workspace.", approved_by="Workspace super admin",
                    owner=b.nodes[node_id]["owner"],
                )
        return found

    # -- OAuth grants (tokens)
    def _tokens(self, b: GraphBuilder, users: list[dict], warnings: list[str]) -> None:
        active = [u for u in users if not u["suspended"]]
        targets = active[: self.TOKEN_LOOKUP_CAP]
        if len(active) > len(targets):
            warnings.append(
                f"Checked third-party OAuth grants for the first {len(targets)} of {len(active)} active users (lookup is one call per user)."
            )
        apps: dict[str, dict] = {}
        failures = 0
        for u in targets:
            try:
                body = self._get(f"/users/{quote(u['email'], safe='@')}/tokens")
            except HttpStatusError as exc:
                if exc.status in (401, 403):
                    warnings.append(
                        f"OAuth grants unavailable (HTTP {exc.status}): delegate admin.directory.user.security to the service account. "
                        "Apps and their access are not shown."
                    )
                    break
                failures += 1
                continue
            for t in body.get("items", []) or []:
                client = t.get("clientId")
                if not client:
                    continue
                raw = [s for s in (t.get("scopes") or []) if s]
                app = apps.setdefault(
                    client,
                    {"name": t.get("displayText") or client, "anonymous": bool(t.get("anonymous")), "native": bool(t.get("nativeApp")),
                     "family": {}, "raw": {}, "unmapped": set(), "users": []},
                )
                everything: list[str] = []
                for scope in raw:
                    scopes, family = normalize_scope(scope)
                    everything += [s for s in scopes if s not in everything]
                    if family is None:
                        app["unmapped"].update(x for x in scopes if x not in BASIC_SCOPES)
                    else:
                        app["family"].setdefault(family, set()).update(scopes)
                        app["raw"].setdefault(family, set()).add(scope.rsplit("/", 1)[-1])
                app["users"].append((u["node_id"], everything, [s.rsplit("/", 1)[-1] for s in raw]))
        if failures:
            warnings.append(f"OAuth grants could not be read for {failures} user(s).")

        for client, app in apps.items():
            node_id = f"app_google_{slug(client)}"
            b.add_node(
                make_node(
                    node_id, app["name"], "app",
                    department="Integrations", sensitivity="medium", owner="unknown",
                    description="Third-party app that users authorised with their Google account.",
                    attributes={
                        "publisher": "",
                        "verified": False if app["anonymous"] else None,
                        "consent_type": "Principal",
                        "homepage": "",
                        "client_id": client,
                        "native_app": app["native"],
                        **({"unmapped_scopes": sorted(app["unmapped"])} if app["unmapped"] else {}),
                    },
                )
            )
            for family, scopes in app["family"].items():
                b.add_edge(
                    node_id, f"res_google_{family}", "accesses", sorted(scopes),
                    purpose="Authorised by users: " + ", ".join(sorted(app["raw"].get(family, set()))),
                    approved_by="End user consent", owner="unknown",
                )
            for user_node, scopes, raw in app["users"]:
                b.add_edge(
                    user_node, node_id, "delegates_to", scopes,
                    purpose="User authorised: " + ", ".join(sorted(raw)),
                    approved_by=b.nodes[user_node]["owner"], owner=b.nodes[user_node]["owner"],
                )

    # -- devices
    def _bind(self, b: GraphBuilder, node_id: str, email: Optional[str]) -> Optional[str]:
        if not email:
            return None
        user_id = f"u_{slug(email.lower())}"
        if not b.has_node(user_id):
            return None
        owner = b.nodes[user_id]
        b.add_edge(
            node_id, user_id, "holds_session_of", ["session:user_token"],
            purpose="Device holds the signed-in session of its user.",
            approved_by="Google endpoint management", owner=owner["owner"],
        )
        return user_id

    def _mobile_devices(self, b: GraphBuilder, warnings: list[str]) -> None:
        try:
            rows = list(self._pages("/customer/my_customer/devices/mobile", "mobiledevices", {"maxResults": 100}))
        except HttpStatusError as exc:
            if exc.status in (400, 403, 404):
                warnings.append(
                    f"Mobile devices unavailable (HTTP {exc.status}): delegate admin.directory.device.mobile.readonly and enable endpoint management."
                )
                return
            raise
        for d in rows:
            ident = d.get("resourceId") or d.get("deviceId")
            if not ident:
                continue
            emails = [e for e in (d.get("email") or []) if isinstance(e, str)]
            owner_email = emails[0].lower() if emails else None
            enc = (d.get("encryptionStatus") or "").lower()
            compromised = (d.get("deviceCompromisedStatus") or "").lower()
            posture: dict = {
                "os": d.get("os") or "",
                "os_version": d.get("os") or "",
                "last_seen": d.get("lastSync"),
                "source": self.kind,
            }
            if enc in ("encrypted", "notencrypted"):
                posture["disk_encrypted"] = enc == "encrypted"
            if "compromised" in compromised and "no compromise" not in compromised:
                posture["compliant"] = False
            owner_node = b.nodes.get(f"u_{slug(owner_email)}") if owner_email else None
            names = d.get("name") or []
            label = d.get("model") or (names[0] if names else None) or ident
            node_id = f"dev_google_{slug(ident)[:16]}"
            b.add_node(
                make_node(
                    node_id, label, "device",
                    department=(owner_node or {}).get("department", "Unassigned"),
                    status="inactive" if (d.get("status") or "").upper() == "BLOCKED" else "active",
                    sensitivity="medium", owner=(owner_node or {}).get("owner") or owner_email or "Unassigned",
                    description=f"Managed {d.get('type') or 'mobile'} device.",
                    attributes={
                        "managed": True,
                        "bound_user": f"u_{slug(owner_email)}" if owner_node else None,
                        "platform": platform_of(f"{d.get('os') or ''} {d.get('type') or ''}"),
                        "posture": posture,
                    },
                )
            )
            self._bind(b, node_id, owner_email)

    def _chromeos_devices(self, b: GraphBuilder, warnings: list[str]) -> None:
        try:
            rows = list(self._pages("/customer/my_customer/devices/chromeos", "chromeosdevices", {"maxResults": 200}))
        except HttpStatusError as exc:
            if exc.status in (400, 403, 404):
                warnings.append(
                    f"ChromeOS devices unavailable (HTTP {exc.status}): delegate admin.directory.device.chromeos.readonly."
                )
                return
            raise
        for d in rows:
            ident = d.get("deviceId")
            status = (d.get("status") or "").upper()
            if not ident or status == "DEPROVISIONED":
                continue
            recent = [r.get("email") for r in (d.get("recentUsers") or []) if isinstance(r, dict) and r.get("email")]
            owner_email = (d.get("annotatedUser") or (recent[0] if recent else "") or "").lower() or None
            owner_node = b.nodes.get(f"u_{slug(owner_email)}") if owner_email else None
            node_id = f"dev_google_{slug(ident)[:16]}"
            b.add_node(
                make_node(
                    node_id, d.get("model") or node_id, "device",
                    department=(owner_node or {}).get("department", "Unassigned"),
                    status="inactive" if status == "DISABLED" else "active",
                    sensitivity="medium", owner=(owner_node or {}).get("owner") or owner_email or "Unassigned",
                    description="Managed ChromeOS device.",
                    attributes={
                        "managed": True,
                        "bound_user": f"u_{slug(owner_email)}" if owner_node else None,
                        "platform": "chromeos",
                        "posture": {
                            "os": "ChromeOS",
                            "os_version": d.get("osVersion") or "",
                            "last_seen": d.get("lastSync"),
                            "source": self.kind,
                        },
                    },
                )
            )
            self._bind(b, node_id, owner_email)
