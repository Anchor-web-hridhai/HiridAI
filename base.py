"""Shared plumbing for the read-only cloud connectors.

A connector turns one provider's directory / OAuth / device data into a ``Snapshot``: dataset-style
node and edge dicts that the workspace merge step folds into the live graph.

Conventions (see the individual connector modules for the provider mappings):

* Edge direction means "source holds (or delegates) access to target".
* ``intended_scope`` is always ``None`` on connector edges. No provider API records what a permission
  was *meant* to cover, so the merge step records the first-seen scope as the baseline and later growth
  shows up as Purpose Drift.
* Connectors are strictly read-only: only GET requests, plus the OAuth token POST.
* Nothing here logs headers or bodies, and any secret registered with the HTTP client is scrubbed from
  every error message.
"""
from __future__ import annotations

import hashlib
import re
import time
from abc import ABC, abstractmethod
from dataclasses import asdict, dataclass, field
from datetime import datetime, timezone
from typing import Any, Callable, Iterator, Optional
from urllib.parse import urlsplit

import httpx

NODE_TYPES = ("user", "app", "ai_agent", "resource", "device")
SENSITIVITIES = ("low", "medium", "high", "critical")

# Scopes that every sign-in grants and that say nothing about data access.
BASIC_SCOPES = {"read:profile"}

_VERB_LABEL = {
    "read": "Read",
    "write": "Write",
    "send": "Send",
    "admin": "Administer",
    "delete": "Delete",
    "export": "Export",
    "session": "Hold a session as",
    "scope": "Provider scope",
}


# ------------------------------------------------------------------------ errors / types
class ConnectorError(Exception):
    """User-facing, actionable failure (bad credentials, missing API permission, rate limit).

    Messages must never contain secrets.
    """


class HttpStatusError(ConnectorError):
    """A non-2xx answer. ``status`` and ``code`` let connectors treat optional endpoints gracefully."""

    def __init__(self, message: str, status: int, code: str = "", path: str = ""):
        super().__init__(message)
        self.status = status
        self.code = code
        self.path = path


@dataclass
class Snapshot:
    nodes: list[dict]
    edges: list[dict]
    stats: dict[str, int] = field(default_factory=dict)
    warnings: list[str] = field(default_factory=list)


@dataclass
class Field:
    """One input of the connector's setup form."""

    key: str
    label: str
    secret: bool = False
    placeholder: str = ""
    help: str = ""
    required: bool = True
    multiline: bool = False

    def to_dict(self) -> dict:
        return asdict(self)


# ------------------------------------------------------------------------------- helpers
def slug(text: Any) -> str:
    """Lower-case identifier fragment: ``Elena@Meridian.com`` -> ``elena_meridian_com``."""
    return re.sub(r"[^a-z0-9]+", "_", str(text or "").lower()).strip("_")


def edge_id(source: str, target: str, relationship: str) -> str:
    digest = hashlib.sha1(f"{source}|{target}|{relationship}".encode("utf-8")).hexdigest()
    return "e_" + digest[:8]


def now_utc() -> datetime:
    return datetime.now(timezone.utc)


def parse_iso(value: Any) -> Optional[datetime]:
    if not value or not isinstance(value, str):
        return None
    text = value.strip()
    if text.endswith(("Z", "z")):
        text = text[:-1] + "+00:00"
    try:
        dt = datetime.fromisoformat(text)
    except ValueError:
        return None
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return dt


def days_since(iso: Any, now: Optional[datetime] = None) -> Optional[int]:
    """Whole days between an ISO timestamp and now (never negative); ``None`` if unparseable."""
    dt = parse_iso(iso)
    if dt is None:
        return None
    ref = now or now_utc()
    return max(0, (ref - dt).days)


def iso_date(value: Any) -> Optional[str]:
    dt = parse_iso(value)
    return dt.date().isoformat() if dt else None


def describe_scope(scope: str) -> str:
    """Plain-English reading of a normalised scope, e.g. ``read:files_all`` -> ``Read all files``."""
    verb, _, noun = scope.partition(":")
    if not noun:
        return scope
    label = _VERB_LABEL.get(verb, verb.capitalize())
    everything = noun.endswith("_all")
    noun = noun[: -len("_all")] if everything else noun
    return f"{label} {'all ' if everything else ''}{noun.replace('_', ' ')}"


def platform_of(os_name: Optional[str]) -> str:
    s = (os_name or "").lower()
    if "windows" in s:
        return "windows"
    if "mac" in s:
        return "macos"
    if "ios" in s or "ipados" in s:
        return "ios"
    if "android" in s:
        return "android"
    if "linux" in s or "ubuntu" in s:
        return "linux"
    if "chrome" in s:
        return "chromeos"
    return "other"


def make_node(
    node_id: str,
    label: str,
    node_type: str,
    *,
    department: str = "Unassigned",
    status: str = "active",
    sensitivity: str = "low",
    owner: str = "",
    description: str = "",
    attributes: Optional[dict] = None,
) -> dict:
    assert node_type in NODE_TYPES, node_type
    assert sensitivity in SENSITIVITIES, sensitivity
    return {
        "id": node_id,
        "label": label or node_id,
        "type": node_type,
        "department": department or "Unassigned",
        "status": "inactive" if status == "inactive" else "active",
        "sensitivity": sensitivity,
        "owner": owner or "",
        "description": description or "",
        "attributes": dict(attributes or {}),
    }


def make_edge(
    source: str,
    target: str,
    relationship: str,
    actual_scope: list[str],
    *,
    purpose: str = "",
    approved_by: str = "",
    approved_date: Optional[str] = None,
    owner: str = "",
) -> dict:
    return {
        "id": edge_id(source, target, relationship),
        "source": source,
        "target": target,
        "relationship": relationship,
        "intended_purpose": purpose,
        "intended_scope": None,  # filled by the merge step with the first-seen baseline
        "actual_scope": sorted(set(actual_scope)),
        "approved_by": approved_by,
        "approved_date": approved_date,
        "owner": owner,
    }


class GraphBuilder:
    """Collects nodes and edges, keeping ids unique and merging scopes.

    The engine holds one edge per (source, target) pair, so edges are keyed on that pair: a second
    sighting merges its scopes into the first edge instead of creating a duplicate.
    """

    def __init__(self) -> None:
        self.nodes: dict[str, dict] = {}
        self._edges: dict[tuple[str, str], dict] = {}
        self._used_ids: set[str] = set()
        self.dropped_edges = 0

    def add_node(self, node: dict) -> dict:
        existing = self.nodes.get(node["id"])
        if existing is None:
            self.nodes[node["id"]] = node
            return node
        # Keep the first sighting; fill in anything it was missing.
        for key in ("department", "owner", "description"):
            if not existing.get(key) or existing[key] == "Unassigned":
                existing[key] = node.get(key) or existing.get(key)
        for key, value in node["attributes"].items():
            existing["attributes"].setdefault(key, value)
        return existing

    def has_node(self, node_id: str) -> bool:
        return node_id in self.nodes

    def add_edge(
        self,
        source: str,
        target: str,
        relationship: str,
        scopes: list[str],
        *,
        purpose: str = "",
        approved_by: str = "",
        approved_date: Optional[str] = None,
        owner: str = "",
    ) -> bool:
        if source not in self.nodes or target not in self.nodes or source == target:
            self.dropped_edges += 1
            return False
        key = (source, target)
        existing = self._edges.get(key)
        if existing is not None:
            existing["actual_scope"] = sorted(set(existing["actual_scope"]) | set(scopes))
            return True
        edge = make_edge(
            source, target, relationship, scopes,
            purpose=purpose, approved_by=approved_by, approved_date=approved_date, owner=owner,
        )
        eid = edge["id"]
        counter = 1
        while eid in self._used_ids:
            counter += 1
            eid = edge_id(source, target, f"{relationship}#{counter}")
        edge["id"] = eid
        self._used_ids.add(eid)
        self._edges[key] = edge
        return True

    @property
    def edges(self) -> list[dict]:
        return list(self._edges.values())

    def snapshot(self, warnings: list[str], stats: Optional[dict[str, int]] = None) -> Snapshot:
        counts: dict[str, int] = {}
        for node in self.nodes.values():
            counts[node["type"]] = counts.get(node["type"], 0) + 1
        base = {
            "users": counts.get("user", 0),
            "devices": counts.get("device", 0),
            "apps": counts.get("app", 0) + counts.get("ai_agent", 0),
            "resources": counts.get("resource", 0),
            "permissions": len(self._edges),
        }
        base.update(stats or {})
        return Snapshot(nodes=list(self.nodes.values()), edges=self.edges, stats=base, warnings=list(warnings))


# -------------------------------------------------------------------------- HTTP client
RETRY_STATUSES = {429, 500, 502, 503, 504}


class HttpClient:
    """Small wrapper over ``httpx.Client`` with retries, pagination and secret scrubbing.

    * ``transport`` lets tests inject ``httpx.MockTransport``.
    * 429 / 5xx are retried with backoff, honouring ``Retry-After`` (total wait capped at ``max_wait``).
    * Redirects are not followed, so credentials never travel to another host.
    * Headers and bodies are never logged; secrets registered with ``add_secret`` are scrubbed from
      every error message.
    """

    def __init__(
        self,
        transport: Optional[httpx.BaseTransport] = None,
        timeout: float = 20.0,
        max_retries: int = 3,
        max_wait: float = 10.0,
        sleep: Callable[[float], None] = time.sleep,
    ) -> None:
        self._client = httpx.Client(transport=transport, timeout=timeout, follow_redirects=False)
        self.max_retries = max_retries
        self.max_wait = max_wait
        self._sleep = sleep
        self._secrets: set[str] = set()

    # -- secrets
    def add_secret(self, value: Optional[str]) -> None:
        if value and len(value) >= 4:
            self._secrets.add(value)

    def scrub(self, text: str) -> str:
        for secret in sorted(self._secrets, key=len, reverse=True):
            text = text.replace(secret, "***")
        return text

    # -- core
    def request(
        self,
        method: str,
        url: str,
        *,
        headers: Optional[dict] = None,
        params: Optional[dict] = None,
        data: Optional[dict] = None,
        json: Any = None,
    ) -> httpx.Response:
        attempt = 0
        waited = 0.0
        while True:
            try:
                resp = self._client.request(method, url, headers=headers, params=params, data=data, json=json)
            except httpx.HTTPError as exc:
                if attempt < self.max_retries and waited + self._backoff(attempt) <= self.max_wait:
                    delay = self._backoff(attempt)
                    self._sleep(delay)
                    waited += delay
                    attempt += 1
                    continue
                raise ConnectorError(
                    f"Could not reach {urlsplit(url).netloc} ({type(exc).__name__}). "
                    "Check the network connection and try again."
                ) from None
            if resp.status_code in RETRY_STATUSES and attempt < self.max_retries:
                delay = self._retry_delay(resp, attempt)
                if waited + delay <= self.max_wait:
                    self._sleep(delay)
                    waited += delay
                    attempt += 1
                    continue
            return resp

    @staticmethod
    def _backoff(attempt: int) -> float:
        return 0.5 * (2**attempt)

    def _retry_delay(self, resp: httpx.Response, attempt: int) -> float:
        header = resp.headers.get("Retry-After", "")
        if header.strip().isdigit():
            return float(header.strip())
        return self._backoff(attempt)

    def _check(self, resp: httpx.Response, url: str) -> httpx.Response:
        if resp.status_code < 400:
            return resp
        parts = urlsplit(url)
        code = ""
        try:
            body = resp.json()
            err = body.get("error") if isinstance(body, dict) else None
            if isinstance(err, dict):
                code = str(err.get("code") or err.get("status") or "")
            elif isinstance(err, str):
                code = err
            if not code and isinstance(body, dict):
                code = str(body.get("code") or "")
        except ValueError:
            pass
        code = self.scrub(code)[:80]
        hint = ""
        if resp.status_code == 401:
            hint = " The credential was rejected or has expired."
        elif resp.status_code == 403:
            hint = " The credential is valid but lacks the required read permission."
        elif resp.status_code == 429:
            hint = " The provider is rate limiting requests; wait a few minutes and sync again."
        message = f"{parts.netloc} answered HTTP {resp.status_code} for {parts.path}" + (f" ({code})" if code else "") + "." + hint
        raise HttpStatusError(self.scrub(message), resp.status_code, code, parts.path)

    # -- convenience
    def get_response(self, url: str, headers: Optional[dict] = None, params: Optional[dict] = None) -> tuple[Any, httpx.Response]:
        resp = self._check(self.request("GET", url, headers=headers, params=params), url)
        return self._json(resp, url), resp

    def get_json(self, url: str, headers: Optional[dict] = None, params: Optional[dict] = None) -> Any:
        return self.get_response(url, headers, params)[0]

    def post_form(self, url: str, data: dict, headers: Optional[dict] = None) -> Any:
        resp = self._check(self.request("POST", url, headers=headers, data=data), url)
        return self._json(resp, url)

    def post_json(self, url: str, json: Any, headers: Optional[dict] = None) -> Any:
        resp = self._check(self.request("POST", url, headers=headers, json=json), url)
        return self._json(resp, url)

    @staticmethod
    def _json(resp: httpx.Response, url: str) -> Any:
        try:
            return resp.json()
        except ValueError:
            raise ConnectorError(f"{urlsplit(url).netloc} returned a response that is not JSON.") from None

    # -- pagination (each follows only links on the original host)
    @staticmethod
    def _same_host(start: str, other: str) -> None:
        if urlsplit(start).netloc.lower() != urlsplit(other).netloc.lower():
            raise ConnectorError("Refusing to follow a pagination link to an unexpected host.")

    def paginate_graph(
        self, url: str, headers: Optional[dict] = None, params: Optional[dict] = None, max_pages: int = 200
    ) -> Iterator[dict]:
        """Microsoft Graph: items in ``value``, next page in ``@odata.nextLink``."""
        next_url: Optional[str] = url
        query = params
        for _ in range(max_pages):
            if not next_url:
                return
            body = self.get_json(next_url, headers, query)
            query = None  # the next link already carries the query string
            yield from body.get("value", []) or []
            next_url = body.get("@odata.nextLink")
            if next_url:
                self._same_host(url, next_url)

    def paginate_google(
        self,
        url: str,
        items_key: str,
        headers: Optional[dict] = None,
        params: Optional[dict] = None,
        max_pages: int = 200,
    ) -> Iterator[dict]:
        """Google APIs: items under ``items_key``, next page via ``nextPageToken``."""
        token: Optional[str] = None
        for _ in range(max_pages):
            query = dict(params or {})
            if token:
                query["pageToken"] = token
            body = self.get_json(url, headers, query)
            yield from body.get(items_key, []) or []
            token = body.get("nextPageToken")
            if not token:
                return

    def paginate_github(
        self,
        url: str,
        headers: Optional[dict] = None,
        params: Optional[dict] = None,
        items_key: Optional[str] = None,
        max_pages: int = 200,
    ) -> Iterator[dict]:
        """GitHub REST: ``Link: <...>; rel="next"``. ``items_key`` for endpoints that wrap the list."""
        next_url: Optional[str] = url
        query = params
        for _ in range(max_pages):
            if not next_url:
                return
            body, resp = self.get_response(next_url, headers, query)
            query = None
            items = body.get(items_key, []) if items_key and isinstance(body, dict) else body
            yield from items or []
            link = resp.links.get("next")
            next_url = link.get("url") if link else None
            if next_url:
                self._same_host(url, next_url)


# --------------------------------------------------------------------------- connector
class Connector(ABC):
    kind: str = ""
    title: str = ""
    description: str = ""
    docs_url: str = ""
    fields: list[Field] = []
    required_permissions: list[str] = []

    def __init__(self, config: dict[str, str], http: Optional[HttpClient] = None) -> None:
        self.config = {k: (v.strip() if isinstance(v, str) else v) for k, v in (config or {}).items()}
        for f in self.fields:
            if f.required and not self.config.get(f.key):
                raise ConnectorError(f"'{f.label}' is required.")
        self.http = http or HttpClient()
        for f in self.fields:
            if f.secret:
                self.http.add_secret(self.config.get(f.key))

    @abstractmethod
    def test(self) -> str:
        """Cheap real call. Returns a human message or raises ``ConnectorError``."""

    @abstractmethod
    def fetch(self) -> Snapshot:
        """Read everything this connector maps. Read-only."""

    @classmethod
    def describe(cls) -> dict:
        return {
            "kind": cls.kind,
            "title": cls.title,
            "description": cls.description,
            "docs_url": cls.docs_url,
            "fields": [f.to_dict() for f in cls.fields],
            "required_permissions": list(cls.required_permissions),
            "read_only": True,
        }
