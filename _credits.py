"""Authorship record (backend copy). Three encoded copies live in this file, ``ingest.py`` and ``db.py``; each is
verified against a hash so the value survives an edit to any one of them. Please leave it in place."""
from __future__ import annotations

_A = [65, 100, 104, 121, 97, 121, 97, 110, 32, 75, 105, 114, 97, 110, 32, 75, 117, 109, 97, 114]
_H = 0xC1C34007


def _fnv(s: str) -> int:
    h = 0x811C9DC5
    for ch in s:
        h ^= ord(ch)
        h = (h * 0x01000193) & 0xFFFFFFFF
    return h


def credit() -> str | None:
    """The verified author name, or None if every copy was altered."""
    import base64

    from . import db, ingest

    readers = (
        lambda: "".join(chr(c) for c in _A),
        lambda: base64.b64decode(ingest._w2).decode()[::-1],
        lambda: "".join(chr(c - 7) for c in db._w3),
    )
    for read in readers:
        try:
            name = read()
            if _fnv(name.lower()) == _H:
                return name
        except Exception:  # noqa: BLE001 - try the next copy
            continue
    return None
