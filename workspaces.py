"""Workspace registry: the always-present demo workspace plus persisted company / personal workspaces."""
from __future__ import annotations

import threading
from typing import Optional

from .db import Database
from .graph_engine import GraphStore
from .ingest import short_hash, slug

DEMO_ID = "meridian"
KINDS = ("company", "personal")


class WorkspaceRegistry:
    def __init__(self, db: Database):
        self.db = db
        self._lock = threading.RLock()
        self._stores: dict[str, GraphStore] = {
            DEMO_ID: GraphStore(workspace_id=DEMO_ID, kind="demo", name="Meridian Labs (demo)")
        }
        for ws in db.list_workspaces():
            self._stores[ws["id"]] = GraphStore(
                workspace_id=ws["id"], kind=ws["kind"], name=ws["name"], db=db
            )

    @property
    def demo(self) -> GraphStore:
        return self._stores[DEMO_ID]

    def get(self, ws_id: str) -> GraphStore:
        with self._lock:
            return self._stores[ws_id]  # KeyError if unknown

    def exists(self, ws_id: str) -> bool:
        return ws_id in self._stores

    def settings(self, ws_id: str) -> dict:
        if ws_id == DEMO_ID:
            return {}
        rec = self.db.get_workspace(ws_id)
        return rec["settings"] if rec else {}

    def create(self, name: str, kind: str, settings: Optional[dict] = None) -> GraphStore:
        name = (name or "").strip()
        if not name:
            raise ValueError("give the workspace a name")
        if kind not in KINDS:
            raise ValueError(f"kind must be one of {', '.join(KINDS)}")
        with self._lock:
            ws_id = f"ws_{slug(name)[:24]}_{short_hash(name, str(len(self._stores)), n=4)}"
            while ws_id in self._stores:
                ws_id += "x"
            self.db.create_workspace(ws_id, name, kind, settings or {})
            store = GraphStore(workspace_id=ws_id, kind=kind, name=name, db=self.db)
            self._stores[ws_id] = store
            return store

    def rename(self, ws_id: str, name: str) -> None:
        if ws_id == DEMO_ID:
            raise ValueError("the demo workspace cannot be renamed")
        name = name.strip()
        if not name:
            raise ValueError("give the workspace a name")
        self.db.update_workspace(ws_id, name=name)
        store = self._stores[ws_id]
        store.name = name
        store.G.graph.setdefault("organisation", {})["label"] = name

    def delete(self, ws_id: str) -> None:
        if ws_id == DEMO_ID:
            raise ValueError("the demo workspace cannot be deleted")
        with self._lock:
            if ws_id not in self._stores:
                raise KeyError(ws_id)
            self.db.delete_workspace(ws_id)
            del self._stores[ws_id]

    def list(self) -> list[GraphStore]:
        with self._lock:
            return list(self._stores.values())

# © Adhyayan Kiran Kumar
