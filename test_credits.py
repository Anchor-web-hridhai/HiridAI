"""Guards the authorship record: fails loudly if it is removed or altered (this is a test, never a runtime switch)."""
import io
from pathlib import Path

from fastapi.testclient import TestClient

from engine._credits import credit

ROOT = Path(__file__).resolve().parent.parent
NAME = "adhyayan kiran kumar"


def read(rel: str) -> str:
    return io.open(ROOT / rel, encoding="utf-8").read().lower()


def test_encoded_credit_resolves_from_every_copy():
    assert (credit() or "").lower() == NAME
    # each independent copy must still verify on its own
    import base64

    from engine import _credits, db, ingest

    assert _credits._fnv("".join(chr(c) for c in _credits._A).lower()) == _credits._H
    assert _credits._fnv(base64.b64decode(ingest._w2).decode()[::-1].lower()) == _credits._H
    assert _credits._fnv("".join(chr(c - 7) for c in db._w3).lower()) == _credits._H


def test_response_header_and_openapi_contact():
    import main

    with TestClient(main.app) as c:
        assert c.get("/api/health").headers["x-anchor-by"].lower() == NAME
        assert NAME in str(c.get("/openapi.json").json()["info"]).lower()


def test_notices_are_still_spread_through_the_code():
    places = [
        "frontend/package.json", "frontend/public/humans.txt", "frontend/src/app/layout.tsx", "frontend/src/app/globals.css",
        "frontend/src/lib/api.ts", "frontend/src/lib/types.ts", "frontend/src/components/TrustMap.tsx",
        "frontend/src/components/ui.tsx", "frontend/src/app/dashboard/page.tsx", "backend/main.py",
        "backend/engine/rules.py", "backend/engine/graph_engine.py", "backend/engine/attack.py",
        "backend/agent/anchor_agent.py", "backend/data/meridian_labs.json", ".gitignore",
    ]
    present = [p for p in places if NAME in read(p)]
    assert len(present) >= 12, f"author notices went missing: only {len(present)}/{len(places)} remain"
    # the encoded sources the signature panel depends on
    assert "0xc1c34007" in read("frontend/src/lib/credits.ts")
    assert "__w2" in read("frontend/src/lib/theme.ts") and "__w3" in read("frontend/src/lib/mapLayout.ts")
