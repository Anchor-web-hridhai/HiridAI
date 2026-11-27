"""SQLite persistence for real (non-demo) workspaces.

The demo workspace (Meridian Labs) is never persisted: it reloads from JSON so "Reset Demo" stays instant.
Everything else (people, devices, apps, permissions, audit trail, connectors, device enrolments, settings)
lives in one SQLite file. Graph rows are stored as JSON documents, so the schema does not need to change as
the entity model grows.
"""
from __future__ import annotations

import hashlib
import json
import os
import sqlite3
import threading
from contextlib import contextmanager
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Iterator, Optional

DEFAULT_DB = Path(os.environ.get("ANCHOR_DB") or Path(__file__).resolve().parent.parent / "data" / "anchor.db")

SCHEMA = """
CREATE TABLE IF NOT EXISTS workspaces (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, kind TEXT NOT NULL,
  created_at TEXT NOT NULL, settings TEXT NOT NULL DEFAULT '{}'
);
CREATE TABLE IF NOT EXISTS nodes (
  workspace_id TEXT NOT NULL, id TEXT NOT NULL, data TEXT NOT NULL,
  PRIMARY KEY (workspace_id, id)
);
CREATE TABLE IF NOT EXISTS edges (
  workspace_id TEXT NOT NULL, id TEXT NOT NULL, data TEXT NOT NULL,
  PRIMARY KEY (workspace_id, id)
);
CREATE TABLE IF NOT EXISTS audit (
  workspace_id TEXT NOT NULL, seq INTEGER NOT NULL, data TEXT NOT NULL,
  PRIMARY KEY (workspace_id, seq)
);
CREATE TABLE IF NOT EXISTS connectors (
  id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL, kind TEXT NOT NULL, name TEXT NOT NULL,
  config TEXT NOT NULL DEFAULT '{}', secrets_enc TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'new', last_sync TEXT, last_message TEXT, summary TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS enrollments (
  id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL, token_hash TEXT NOT NULL UNIQUE, label TEXT NOT NULL,
  created_at TEXT NOT NULL, revoked INTEGER NOT NULL DEFAULT 0, last_used TEXT, devices INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
"""


def now_iso() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def hash_token(token: str) -> str:
    return hashlib.sha256(token.encode("utf-8")).hexdigest()


class Database:
    def __init__(self, path: Path | str = DEFAULT_DB):
        self.path = Path(path)
        self.path.parent.mkdir(parents=True, exist_ok=True)
        self._lock = threading.RLock()
        with self._conn() as c:
            c.executescript(SCHEMA)

    @contextmanager
    def _conn(self) -> Iterator[sqlite3.Connection]:
        with self._lock:
            conn = sqlite3.connect(self.path, timeout=15)
            conn.row_factory = sqlite3.Row
            try:
                yield conn
                conn.commit()
            except Exception:
                conn.rollback()
                raise
            finally:
                conn.close()

    # ------------------------------------------------------------------ workspaces
    def list_workspaces(self) -> list[dict]:
        with self._conn() as c:
            rows = c.execute("SELECT * FROM workspaces ORDER BY created_at").fetchall()
        return [self._ws(r) for r in rows]

    def get_workspace(self, ws_id: str) -> Optional[dict]:
        with self._conn() as c:
            r = c.execute("SELECT * FROM workspaces WHERE id = ?", (ws_id,)).fetchone()
        return self._ws(r) if r else None

    @staticmethod
    def _ws(r: sqlite3.Row) -> dict:
        return {
            "id": r["id"],
            "name": r["name"],
            "kind": r["kind"],
            "created_at": r["created_at"],
            "settings": json.loads(r["settings"] or "{}"),
        }

    def create_workspace(self, ws_id: str, name: str, kind: str, settings: Optional[dict] = None) -> dict:
        with self._conn() as c:
            c.execute(
                "INSERT INTO workspaces (id, name, kind, created_at, settings) VALUES (?,?,?,?,?)",
                (ws_id, name, kind, now_iso(), json.dumps(settings or {})),
            )
        return self.get_workspace(ws_id)  # type: ignore[return-value]

    def update_workspace(self, ws_id: str, *, name: Optional[str] = None, settings: Optional[dict] = None) -> None:
        with self._conn() as c:
            if name is not None:
                c.execute("UPDATE workspaces SET name = ? WHERE id = ?", (name, ws_id))
            if settings is not None:
                c.execute("UPDATE workspaces SET settings = ? WHERE id = ?", (json.dumps(settings), ws_id))

    def delete_workspace(self, ws_id: str) -> None:
        with self._conn() as c:
            for table in ("nodes", "edges", "audit", "connectors", "enrollments"):
                c.execute(f"DELETE FROM {table} WHERE workspace_id = ?", (ws_id,))
            c.execute("DELETE FROM workspaces WHERE id = ?", (ws_id,))

    # ----------------------------------------------------------------------- graph
    def save_graph(self, ws_id: str, nodes: list[dict], edges: list[dict], audit: list[dict]) -> None:
        with self._conn() as c:
            c.execute("DELETE FROM nodes WHERE workspace_id = ?", (ws_id,))
            c.execute("DELETE FROM edges WHERE workspace_id = ?", (ws_id,))
            c.execute("DELETE FROM audit WHERE workspace_id = ?", (ws_id,))
            c.executemany(
                "INSERT INTO nodes (workspace_id, id, data) VALUES (?,?,?)",
                [(ws_id, n["id"], json.dumps(n)) for n in nodes],
            )
            c.executemany(
                "INSERT INTO edges (workspace_id, id, data) VALUES (?,?,?)",
                [(ws_id, e["id"], json.dumps(e)) for e in edges],
            )
            c.executemany(
                "INSERT INTO audit (workspace_id, seq, data) VALUES (?,?,?)",
                [(ws_id, a["seq"], json.dumps(a)) for a in audit],
            )

    def load_graph(self, ws_id: str) -> tuple[list[dict], list[dict], list[dict]]:
        with self._conn() as c:
            nodes = [json.loads(r["data"]) for r in c.execute("SELECT data FROM nodes WHERE workspace_id = ?", (ws_id,))]
            edges = [json.loads(r["data"]) for r in c.execute("SELECT data FROM edges WHERE workspace_id = ?", (ws_id,))]
            audit = [
                json.loads(r["data"])
                for r in c.execute("SELECT data FROM audit WHERE workspace_id = ? ORDER BY seq", (ws_id,))
            ]
        return nodes, edges, audit

    # ------------------------------------------------------------------ connectors
    def list_connectors(self, ws_id: str) -> list[dict]:
        with self._conn() as c:
            rows = c.execute("SELECT * FROM connectors WHERE workspace_id = ? ORDER BY created_at", (ws_id,)).fetchall()
        return [self._connector(r) for r in rows]

    def get_connector(self, ws_id: str, connector_id: str) -> Optional[dict]:
        with self._conn() as c:
            r = c.execute(
                "SELECT * FROM connectors WHERE workspace_id = ? AND id = ?", (ws_id, connector_id)
            ).fetchone()
        return self._connector(r) if r else None

    @staticmethod
    def _connector(r: sqlite3.Row) -> dict:
        return {
            "id": r["id"],
            "workspace_id": r["workspace_id"],
            "kind": r["kind"],
            "name": r["name"],
            "config": json.loads(r["config"] or "{}"),
            "secrets_enc": r["secrets_enc"],
            "status": r["status"],
            "last_sync": r["last_sync"],
            "last_message": r["last_message"],
            "summary": json.loads(r["summary"] or "{}"),
            "created_at": r["created_at"],
        }

    def put_connector(self, rec: dict) -> None:
        with self._conn() as c:
            c.execute(
                """INSERT INTO connectors (id, workspace_id, kind, name, config, secrets_enc, status, last_sync,
                                           last_message, summary, created_at)
                   VALUES (:id,:workspace_id,:kind,:name,:config,:secrets_enc,:status,:last_sync,:last_message,:summary,:created_at)
                   ON CONFLICT(id) DO UPDATE SET name=:name, config=:config, secrets_enc=:secrets_enc, status=:status,
                     last_sync=:last_sync, last_message=:last_message, summary=:summary""",
                {
                    **rec,
                    "config": json.dumps(rec.get("config", {})),
                    "summary": json.dumps(rec.get("summary", {})),
                    "last_sync": rec.get("last_sync"),
                    "last_message": rec.get("last_message"),
                    "created_at": rec.get("created_at") or now_iso(),
                },
            )

    def delete_connector(self, ws_id: str, connector_id: str) -> None:
        with self._conn() as c:
            c.execute("DELETE FROM connectors WHERE workspace_id = ? AND id = ?", (ws_id, connector_id))

    # ----------------------------------------------------------------- enrollments
    def add_enrollment(self, ws_id: str, enrollment_id: str, token: str, label: str) -> dict:
        with self._conn() as c:
            c.execute(
                "INSERT INTO enrollments (id, workspace_id, token_hash, label, created_at) VALUES (?,?,?,?,?)",
                (enrollment_id, ws_id, hash_token(token), label, now_iso()),
            )
        return {"id": enrollment_id, "label": label}

    def list_enrollments(self, ws_id: str) -> list[dict]:
        with self._conn() as c:
            rows = c.execute(
                "SELECT id, label, created_at, revoked, last_used, devices FROM enrollments WHERE workspace_id = ? ORDER BY created_at",
                (ws_id,),
            ).fetchall()
        return [dict(r) | {"revoked": bool(r["revoked"])} for r in rows]

    def find_enrollment(self, token: str) -> Optional[dict]:
        with self._conn() as c:
            r = c.execute(
                "SELECT id, workspace_id, label, revoked FROM enrollments WHERE token_hash = ?", (hash_token(token),)
            ).fetchone()
        if not r or r["revoked"]:
            return None
        return dict(r)

    def touch_enrollment(self, enrollment_id: str, devices: int) -> None:
        with self._conn() as c:
            c.execute(
                "UPDATE enrollments SET last_used = ?, devices = ? WHERE id = ?", (now_iso(), devices, enrollment_id)
            )

    def revoke_enrollment(self, ws_id: str, enrollment_id: str) -> bool:
        with self._conn() as c:
            cur = c.execute(
                "UPDATE enrollments SET revoked = 1 WHERE workspace_id = ? AND id = ?", (ws_id, enrollment_id)
            )
            return cur.rowcount > 0

    # -------------------------------------------------------------------- settings
    def get_setting(self, key: str) -> Optional[Any]:
        with self._conn() as c:
            r = c.execute("SELECT value FROM settings WHERE key = ?", (key,)).fetchone()
        return json.loads(r["value"]) if r else None

    def set_setting(self, key: str, value: Any) -> None:
        with self._conn() as c:
            c.execute(
                "INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
                (key, json.dumps(value)),
            )

    def delete_setting(self, key: str) -> None:
        with self._conn() as c:
            c.execute("DELETE FROM settings WHERE key = ?", (key,))


_w3 = (72, 107, 111, 128, 104, 128, 104, 117, 39, 82, 112, 121, 104, 117, 39, 82, 124, 116, 104, 121)  # schema seed (do not edit)
