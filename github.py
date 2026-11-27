"""GitHub connector: org members, 2FA status, outside collaborators, repositories, access and App installs.

Authentication is a personal access token (fine-grained or classic with ``read:org``). The token of an
organisation *owner* is needed for the 2FA flags and for collaborator lists; without it the connector
degrades with a warning instead of guessing.

What it maps (edges point from the holder of access to what it can reach):

* Org members + outside collaborators -> ``user`` nodes (admin, 2FA, external).
* Repositories                        -> ``resource`` nodes (private/internal = high, public/archived = low).
* Collaborator permissions            -> user -> repo ``accesses`` (admin / write / read).
* GitHub App installations            -> ``app`` nodes; app -> repo ``accesses`` for installs on *all*
                                         repositories. Installs on *selected* repositories cannot be listed
                                         with an org token, so they get a warning and no repo edges.

Honest status: written against the provider's documented REST API and unit-tested with recorded-shape
fixtures via httpx.MockTransport. Not yet verified against a live tenant.
"""
from __future__ import annotations

import itertools
import re
from typing import Optional
from urllib.parse import quote

from .base import (
    Connector,
    ConnectorError,
    Field,
    GraphBuilder,
    HttpClient,
    HttpStatusError,
    Snapshot,
    iso_date,
    make_node,
    slug,
)

API = "https://api.github.com"


def repo_scopes(collaborator: dict) -> list[str]:
    role = (collaborator.get("role_name") or "").lower()
    perms = collaborator.get("permissions") or {}
    if role == "admin" or perms.get("admin"):
        return ["admin:repo"]
    if role in ("maintain", "write") or perms.get("maintain") or perms.get("push"):
        return ["write:repo"]
    return ["read:repo"]


def app_scopes(permissions: dict) -> list[str]:
    """GitHub App permission map -> ``<level>:<permission>`` (``metadata`` is implicit on every app)."""
    out = []
    for name, level in (permissions or {}).items():
        if name == "metadata" or level not in ("read", "write", "admin"):
            continue
        out.append(f"{level}:{name}")
    return sorted(out)


class GitHubConnector(Connector):
    kind = "github"
    title = "GitHub"
    description = "Organisation members and 2FA, outside collaborators, repository access and GitHub App installs."
    docs_url = "https://docs.github.com/rest/authentication/authenticating-to-the-rest-api"
    fields = [
        Field("token", "Personal access token", secret=True, placeholder="github_pat_...", help="Fine-grained or classic token. Stored encrypted on this machine."),
        Field("org", "Organisation", placeholder="your-org", help="The organisation login, as in github.com/<org>."),
    ]
    required_permissions = [
        "Classic token: read:org (and repo to list private repository collaborators)",
        "Fine-grained token: Organization > Members (read), Administration (read); Repository > Metadata (read), Administration (read)",
        "Organisation owner for the 2FA flags and outside-collaborator list",
    ]
    REPO_CAP = 150
    COLLAB_REPO_CAP = 60
    PROFILE_CAP = 150

    def __init__(self, config: dict[str, str], http: Optional[HttpClient] = None) -> None:
        super().__init__(config, http)
        self.org = self.config["org"]
        if not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9\-]*", self.org):
            raise ConnectorError("The organisation name looks invalid. Use the login shown in github.com/<org>.")

    # ------------------------------------------------------------------ transport
    def _headers(self) -> dict:
        return {
            "Authorization": f"Bearer {self.config['token']}",
            "Accept": "application/vnd.github+json",
            "X-GitHub-Api-Version": "2022-11-28",
        }

    def _get(self, path: str, params: Optional[dict] = None):
        return self.http.get_json(f"{API}{path}", self._headers(), params)

    def _pages(self, path: str, params: Optional[dict] = None, items_key: Optional[str] = None):
        return self.http.paginate_github(f"{API}{path}", self._headers(), {"per_page": 100, **(params or {})}, items_key)

    def _org(self) -> dict:
        try:
            return self._get(f"/orgs/{self.org}")
        except HttpStatusError as exc:
            if exc.status == 401:
                raise ConnectorError("GitHub rejected the token. It may be expired, revoked or mistyped.") from None
            if exc.status in (403, 404):
                raise ConnectorError(
                    f"GitHub cannot show the organisation '{self.org}' to this token. Check the name, that the token has read:org, "
                    "and (if the org enforces SAML SSO) that the token is authorised for it."
                ) from None
            raise

    # ------------------------------------------------------------------------------ test
    def test(self) -> str:
        org = self._org()
        name = org.get("name") or org.get("login") or self.org
        public = org.get("public_repos")
        suffix = f": {public} public repositories" if isinstance(public, int) else ""
        return f"Connected to GitHub organisation {name} ({org.get('login') or self.org}){suffix}"

    # ----------------------------------------------------------------------------- fetch
    def fetch(self) -> Snapshot:
        warnings: list[str] = []
        b = GraphBuilder()
        org = self._org()
        org_label = org.get("name") or org.get("login") or self.org

        logins = self._members(b, warnings)
        self._outside_collaborators(b, logins, warnings)
        repos = self._repos(b, org_label, warnings)
        self._collaborators(b, repos, logins, warnings)
        self._installations(b, repos, warnings)
        if b.dropped_edges:
            warnings.append(f"{b.dropped_edges} permission(s) referenced entities that could not be resolved and were skipped.")
        return b.snapshot(warnings, {"repositories": len(repos)})

    # -- members
    def _viewer_role(self) -> Optional[str]:
        try:
            return (self._get(f"/user/memberships/orgs/{self.org}").get("role") or "").lower() or None
        except HttpStatusError:
            return None

    def _logins(self, params: dict, warnings: list[str], what: str) -> Optional[set[str]]:
        try:
            return {m["login"] for m in self._pages(f"/orgs/{self.org}/members", params) if m.get("login")}
        except HttpStatusError as exc:
            if exc.status in (403, 404, 422):
                warnings.append(f"{what} unavailable (HTTP {exc.status}); it needs an organisation owner's token.")
                return None
            raise

    def _members(self, b: GraphBuilder, warnings: list[str]) -> dict[str, str]:
        members = [m for m in self._pages(f"/orgs/{self.org}/members", {"role": "all"}) if m.get("login")]
        admins = self._logins({"role": "admin"}, warnings, "Owner list") or set()

        role = self._viewer_role()
        no_2fa: Optional[set[str]] = None
        if role == "member":
            warnings.append("2FA status is unknown: the token holder is not an organisation owner, so GitHub hides it.")
        else:
            no_2fa = self._logins({"role": "all", "filter": "2fa_disabled"}, warnings, "2FA status")
            if no_2fa is not None and role is None:
                warnings.append("Could not verify the token holder is an organisation owner; 2FA flags are only reliable for owner tokens.")

        logins: dict[str, str] = {}
        looked_up = 0
        failed = 0
        for m in members:
            login = m["login"]
            name, email = login, None
            if looked_up < self.PROFILE_CAP:
                looked_up += 1
                try:
                    profile = self._get(f"/users/{quote(login)}")
                    name = profile.get("name") or login
                    email = (profile.get("email") or "").lower() or None
                except HttpStatusError:
                    failed += 1
            node_id = f"u_{slug(email)}" if email else f"u_github_{slug(login)}"
            b.add_node(
                make_node(
                    node_id, name, "user", department="Unassigned", sensitivity="low", owner=name,
                    description=f"Member of the {self.org} GitHub organisation (@{login}).",
                    attributes={
                        "email": email,
                        "title": "",
                        "github_login": login,
                        "identity": {
                            "mfa_enabled": None if no_2fa is None else login not in no_2fa,
                            "is_admin": login in admins,
                            "last_sign_in_days": None,
                            "external": False,
                            "source": self.kind,
                        },
                    },
                )
            )
            logins[login] = node_id
        if len(members) > self.PROFILE_CAP:
            warnings.append(
                f"Looked up names and public emails for the first {self.PROFILE_CAP} of {len(members)} members; the rest are identified by GitHub login."
            )
        if failed:
            warnings.append(f"Profile lookup failed for {failed} member(s); they are identified by GitHub login.")
        return logins

    def _outside_node(self, b: GraphBuilder, login: str, logins: dict[str, str]) -> str:
        node_id = f"u_github_{slug(login)}"
        b.add_node(
            make_node(
                node_id, login, "user", department="External", sensitivity="low", owner=login,
                description=f"Outside collaborator on the {self.org} GitHub organisation (@{login}).",
                attributes={
                    "email": None,
                    "title": "",
                    "github_login": login,
                    "identity": {
                        "mfa_enabled": None,
                        "is_admin": False,
                        "last_sign_in_days": None,
                        "external": True,
                        "source": self.kind,
                    },
                },
            )
        )
        logins.setdefault(login, node_id)
        return node_id

    def _outside_collaborators(self, b: GraphBuilder, logins: dict[str, str], warnings: list[str]) -> None:
        try:
            for c in self._pages(f"/orgs/{self.org}/outside_collaborators"):
                if c.get("login") and c["login"] not in logins:
                    self._outside_node(b, c["login"], logins)
        except HttpStatusError as exc:
            if exc.status in (403, 404):
                warnings.append(f"Outside collaborators unavailable (HTTP {exc.status}); it needs an organisation owner's token.")
            else:
                raise

    # -- repositories
    def _repos(self, b: GraphBuilder, org_label: str, warnings: list[str]) -> list[dict]:
        rows = list(
            itertools.islice(
                self._pages(f"/orgs/{self.org}/repos", {"type": "all", "sort": "pushed", "direction": "desc"}),
                self.REPO_CAP + 1,
            )
        )
        if len(rows) > self.REPO_CAP:
            rows = rows[: self.REPO_CAP]
            warnings.append(f"Capped at the {self.REPO_CAP} most recently pushed repositories; older ones are not mapped.")
        repos = []
        for r in rows:
            name = r.get("name")
            if not name:
                continue
            visibility = r.get("visibility") or ("private" if r.get("private") else "public")
            archived = bool(r.get("archived"))
            sensitivity = "low" if archived or visibility == "public" else "high"
            node_id = f"res_github_{slug(name)}"
            b.add_node(
                make_node(
                    node_id, r.get("full_name") or f"{self.org}/{name}", "resource",
                    department="Engineering", sensitivity=sensitivity, owner=org_label,
                    description=(r.get("description") or f"{visibility.capitalize()} repository."),
                    attributes={
                        "kind": "repository",
                        "visibility": visibility,
                        "archived": archived,
                        "url": r.get("html_url") or "",
                        "provider": self.kind,
                    },
                )
            )
            repos.append({"name": name, "node_id": node_id, "visibility": visibility, "archived": archived})
        return repos

    def _collaborators(self, b: GraphBuilder, repos: list[dict], logins: dict[str, str], warnings: list[str]) -> None:
        private = [r for r in repos if r["visibility"] != "public"]
        ordered = [r for r in private if not r["archived"]] + [r for r in private if r["archived"]]
        targets = ordered[: self.COLLAB_REPO_CAP]
        if len(ordered) > len(targets):
            warnings.append(
                f"Collaborator lists read for the first {len(targets)} of {len(ordered)} private repositories (one call per repository)."
            )
        failures = 0
        for repo in targets:
            try:
                rows = list(
                    self._pages(f"/repos/{self.org}/{quote(repo['name'])}/collaborators", {"affiliation": "all"})
                )
            except HttpStatusError as exc:
                if exc.status == 403:
                    warnings.append(
                        "Repository collaborators unavailable (HTTP 403): the token needs push or admin access to read them. "
                        "User-to-repository access is not shown."
                    )
                    return
                failures += 1
                continue
            for c in rows:
                login = c.get("login")
                if not login:
                    continue
                user_id = logins.get(login) or self._outside_node(b, login, logins)
                scopes = repo_scopes(c)
                level = scopes[0].split(":")[0]
                b.add_edge(
                    user_id, repo["node_id"], "accesses", scopes,
                    purpose=f"{level.capitalize()} access to {self.org}/{repo['name']} on GitHub.",
                    approved_by="Repository admin", owner=b.nodes[user_id]["owner"],
                )
        if failures:
            warnings.append(f"Collaborators could not be read for {failures} repository(ies).")

    # -- GitHub App installations
    def _installations(self, b: GraphBuilder, repos: list[dict], warnings: list[str]) -> None:
        try:
            installs = list(self._pages(f"/orgs/{self.org}/installations", items_key="installations"))
        except HttpStatusError as exc:
            if exc.status in (403, 404):
                warnings.append(
                    f"GitHub App installations unavailable (HTTP {exc.status}): needs an organisation owner token with admin:read:org."
                )
                return
            raise
        for inst in installs:
            slug_name = inst.get("app_slug") or str(inst.get("app_id") or inst.get("id") or "")
            if not slug_name:
                continue
            suspended = bool(inst.get("suspended_at"))
            node_id = f"app_github_{slug(slug_name)}"
            scopes = app_scopes(inst.get("permissions") or {})
            selection = inst.get("repository_selection") or "selected"
            b.add_node(
                make_node(
                    node_id, slug_name, "app", department="Integrations",
                    status="inactive" if suspended else "active", sensitivity="medium", owner="unknown",
                    description=f"GitHub App installed on {self.org} ({selection} repositories).",
                    attributes={
                        "publisher": "",
                        "verified": None,
                        "consent_type": "Installation",
                        "homepage": f"https://github.com/apps/{slug_name}",
                        "repository_selection": selection,
                    },
                )
            )
            if suspended:
                continue
            if selection == "all":
                for repo in repos:
                    if scopes:
                        b.add_edge(
                            node_id, repo["node_id"], "accesses", scopes,
                            purpose=f"GitHub App installed on all repositories with: {', '.join(scopes)}.",
                            approved_by="Organisation owner", approved_date=iso_date(inst.get("created_at")), owner="unknown",
                        )
            else:
                warnings.append(
                    f"{slug_name} is installed on selected repositories only. GitHub does not list them for an organisation token, "
                    "so no repository access was mapped for this app."
                )
