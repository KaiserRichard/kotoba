"""Named API-key profiles.

Secrets: OS keychain via `keyring` (Windows Credential Manager on this PC, macOS Keychain on the Mac).
SQLite stores only id, name, provider, last 4 chars, active flag. Keys are never returned to the
browser, never logged, never exported. The GEMINI_API_KEY environment variable appears as a
read-only profile named "Environment variable".
No automatic switching: the owner picks the active profile.
"""
from __future__ import annotations

import os
import uuid
from datetime import datetime, timezone

import keyring

import db

SERVICE = "kotoba-v2"
PROVIDERS = {"gemini": "Gemini TTS"}
ENV_ID = "env"


def _env_key() -> str:
    return os.environ.get("GEMINI_API_KEY", "").strip()


def month() -> str:
    return datetime.now().strftime("%Y-%m")


def list_profiles() -> list[dict]:
    c = db.conn()
    rows = [dict(r) for r in c.execute("SELECT id, name, provider, last4, active, created FROM key_profiles ORDER BY created")]
    env = _env_key()
    if env:
        rows.insert(0, {"id": ENV_ID, "name": "Environment variable (GEMINI_API_KEY)", "provider": "gemini",
                        "last4": env[-4:], "active": 0, "created": "", "readonly": True})
    if rows and not any(r["active"] for r in rows):
        rows[0]["active"] = 1          # default: first profile (env var if set)
    for r in rows:
        u = c.execute("SELECT chars, requests FROM usage WHERE profile_id=? AND month=?", (r["id"], month())).fetchone()
        r["chars_month"] = u["chars"] if u else 0
        r["requests_month"] = u["requests"] if u else 0
        r["provider_name"] = PROVIDERS.get(r["provider"], r["provider"])
        st = STATUS.get(r["id"])
        r["last_status"] = st if st and st["date"] == datetime.now().strftime("%Y-%m-%d") else None
    return rows


def active() -> tuple[str, str] | tuple[None, None]:
    """(profile_id, key) of the active profile, or (None, None)."""
    for p in list_profiles():
        if p["active"]:
            if p["id"] == ENV_ID:
                return ENV_ID, _env_key()
            k = keyring.get_password(SERVICE, p["id"])
            return (p["id"], k) if k else (None, None)
    return None, None


def add(name: str, provider: str, key: str) -> dict:
    name, key = name.strip()[:40], key.strip()
    if provider not in PROVIDERS:
        raise ValueError("Unknown provider.")
    if not name or len(key) < 20:
        raise ValueError("Enter a name and the full key.")
    pid = uuid.uuid4().hex[:12]
    keyring.set_password(SERVICE, pid, key)
    with db.lock():
        db.conn().execute("INSERT INTO key_profiles(id, name, provider, last4, active, created) VALUES(?,?,?,?,0,?)",
                          (pid, name, provider, key[-4:], datetime.now(timezone.utc).isoformat(timespec="seconds")))
    return {"id": pid}


def set_active(pid: str) -> None:
    with db.lock():
        c = db.conn()
        c.execute("UPDATE key_profiles SET active=0")
        if pid != ENV_ID:
            if not c.execute("SELECT 1 FROM key_profiles WHERE id=?", (pid,)).fetchone():
                raise ValueError("No such profile.")
            c.execute("UPDATE key_profiles SET active=1 WHERE id=?", (pid,))


def rename(pid: str, name: str) -> None:
    if pid == ENV_ID:
        raise ValueError("The environment-variable profile cannot be renamed.")
    with db.lock():
        db.conn().execute("UPDATE key_profiles SET name=? WHERE id=?", (name.strip()[:40], pid))


def delete(pid: str) -> None:
    if pid == ENV_ID:
        raise ValueError("Remove the environment variable in Windows settings instead.")
    try:
        keyring.delete_password(SERVICE, pid)
    except keyring.errors.PasswordDeleteError:
        pass
    with db.lock():
        db.conn().execute("DELETE FROM key_profiles WHERE id=?", (pid,))


# last known status per profile, e.g. {"status": "limit-day", "at": "15:42"} — kept in memory
STATUS: dict[str, dict] = {}


def record_status(pid: str | None, status: str) -> None:
    if pid:
        STATUS[pid] = {"status": status, "at": datetime.now().strftime("%H:%M"), "date": datetime.now().strftime("%Y-%m-%d")}


def name_of(pid: str | None) -> str:
    for p in list_profiles():
        if p["id"] == pid:
            return p["name"]
    return "active key"


def key_of(pid: str) -> str | None:
    if pid == ENV_ID:
        return _env_key() or None
    return keyring.get_password(SERVICE, pid)


def record_usage(pid: str, chars: int) -> None:
    with db.lock():
        db.conn().execute("""INSERT INTO usage(profile_id, month, chars, requests) VALUES(?,?,?,1)
                             ON CONFLICT(profile_id, month) DO UPDATE SET chars=chars+excluded.chars, requests=requests+1""",
                          (pid, month(), chars))
