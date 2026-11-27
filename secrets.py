"""Encryption for stored credentials (connector secrets, AI API keys).

Secrets are encrypted with Fernet (AES-128-CBC + HMAC) using a key that lives *outside* the database:
``ANCHOR_SECRET_KEY`` if set, otherwise a key file created on first use (``data/.anchor.key``). Stealing the
SQLite file alone therefore does not reveal any credential. Secrets are never returned by the API, never logged,
and only decrypted in memory at the moment a connector or LLM call needs them.
"""
from __future__ import annotations

import os
from pathlib import Path

from cryptography.fernet import Fernet, InvalidToken

KEY_FILE = Path(os.environ.get("ANCHOR_KEY_FILE") or Path(__file__).resolve().parent.parent / "data" / ".anchor.key")

_fernet: Fernet | None = None


def _load_key() -> bytes:
    env = (os.environ.get("ANCHOR_SECRET_KEY") or "").strip()
    if env:
        return env.encode()
    if KEY_FILE.is_file():
        return KEY_FILE.read_bytes().strip()
    KEY_FILE.parent.mkdir(parents=True, exist_ok=True)
    key = Fernet.generate_key()
    KEY_FILE.write_bytes(key)
    try:
        os.chmod(KEY_FILE, 0o600)  # best effort (no-op semantics on Windows)
    except OSError:
        pass
    return key


def _f() -> Fernet:
    global _fernet
    if _fernet is None:
        _fernet = Fernet(_load_key())
    return _fernet


def encrypt(plain: str) -> str:
    return _f().encrypt(plain.encode("utf-8")).decode("ascii")


def decrypt(token: str) -> str:
    try:
        return _f().decrypt(token.encode("ascii")).decode("utf-8")
    except InvalidToken as exc:  # key changed or data corrupted
        raise ValueError("stored credential cannot be decrypted with the current key") from exc


def mask(secret: str) -> str:
    """Show only that a secret exists plus its last 4 characters."""
    if not secret:
        return ""
    return "••••" + secret[-4:] if len(secret) > 8 else "••••"

# adhyayan kiran kumar · anchor
