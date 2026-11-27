"""AI provider settings: the API key a user pastes in during onboarding (or later in settings).

The key is encrypted at rest (see ``secrets.py``), never returned by the API (only a masked hint), and only
decrypted in memory when an analysis request needs it. A saved key takes priority over environment variables.
"""
from __future__ import annotations

import os
from typing import Any, Optional

from . import ai_assistant, secrets
from .db import Database

SETTING_KEY = "ai"

PROVIDER_INFO: dict[str, dict[str, str]] = {
    "gemini": {
        "title": "Google Gemini",
        "default_model": "gemini-2.0-flash",
        "env": "GEMINI_API_KEY",
        "key_url": "https://aistudio.google.com/apikey",
        "hint": "Starts with AIza…",
    },
    "anthropic": {
        "title": "Anthropic Claude",
        "default_model": "claude-haiku-5-5",
        "env": "ANTHROPIC_API_KEY",
        "key_url": "https://console.anthropic.com/settings/keys",
        "hint": "Starts with sk-ant-…",
    },
    "openai": {
        "title": "OpenAI",
        "default_model": "gpt-4o-mini",
        "env": "OPENAI_API_KEY",
        "key_url": "https://platform.openai.com/api-keys",
        "hint": "Starts with sk-…",
    },
}


def catalog() -> list[dict[str, str]]:
    return [{"id": k, **v} for k, v in PROVIDER_INFO.items()]


def _saved(db: Database) -> Optional[dict[str, Any]]:
    return db.get_setting(SETTING_KEY)


def resolve(db: Database) -> Optional[dict[str, str]]:
    """The key to use for analysis, decrypted, or None to fall back to environment / local engine."""
    saved = _saved(db)
    if not saved:
        return None
    try:
        key = secrets.decrypt(saved["key_enc"])
    except (ValueError, KeyError):
        return None
    return {"provider": saved["provider"], "key": key, "model": saved.get("model") or ""}


def public_view(db: Database) -> dict[str, Any]:
    saved = _saved(db)
    if saved:
        try:
            hint = secrets.mask(secrets.decrypt(saved["key_enc"]))
        except ValueError:
            hint = "unreadable"
        return {
            "configured": True, "source": "saved", "provider": saved["provider"],
            "provider_title": PROVIDER_INFO.get(saved["provider"], {}).get("title", saved["provider"]),
            "model": saved.get("model") or PROVIDER_INFO.get(saved["provider"], {}).get("default_model"),
            "key_hint": hint, "providers": catalog(),
        }
    for name, info in PROVIDER_INFO.items():
        if ai_assistant._key(info["env"]):  # noqa: SLF001
            return {
                "configured": True, "source": "environment", "provider": name, "provider_title": info["title"],
                "model": os.environ.get(f"{name.upper()}_MODEL") or info["default_model"], "key_hint": "from environment variable",
                "providers": catalog(),
            }
    return {"configured": False, "source": "none", "provider": None, "provider_title": None, "model": None, "key_hint": "", "providers": catalog()}


def save(db: Database, provider: str, api_key: str, model: Optional[str] = None) -> None:
    if provider not in PROVIDER_INFO:
        raise ValueError(f"provider must be one of {', '.join(PROVIDER_INFO)}")
    api_key = (api_key or "").strip()
    if len(api_key) < 12 or " " in api_key:
        raise ValueError("that does not look like an API key")
    db.set_setting(SETTING_KEY, {"provider": provider, "key_enc": secrets.encrypt(api_key), "model": (model or "").strip()})


def clear(db: Database) -> None:
    db.delete_setting(SETTING_KEY)


def test_key(provider: str, api_key: str, model: Optional[str] = None) -> tuple[bool, str]:
    """Make one tiny real request so a bad key is caught at onboarding, not at the first question."""
    fn = {"gemini": ai_assistant._call_gemini, "anthropic": ai_assistant._call_anthropic, "openai": ai_assistant._call_openai}.get(provider)  # noqa: SLF001
    if fn is None:
        return False, "unknown provider"
    try:
        kwargs: dict[str, Any] = {"system": "Reply with the single word: ok"}
        if model:
            kwargs["model"] = model
        text = fn(api_key.strip(), "ping", **kwargs)
        return (True, "The key works.") if text else (False, "The provider answered with an empty response.")
    except Exception as exc:  # noqa: BLE001 - translate to a safe, secret-free message
        code = getattr(exc, "code", None)
        if code in (400, 401, 403):
            return False, "The provider rejected this key. Check that it is correct, active and allowed to use the model."
        if code == 429:
            return False, "The key is valid but is rate-limited or out of quota right now."
        if code == 404:
            return False, "The model name was not found for this key. Leave the model blank to use the default."
        return False, "Could not reach the provider. Check your internet connection and try again."

# coded by adhyayan kiran kumar
