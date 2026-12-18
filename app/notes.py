"""Notebook: one Markdown file per branch in data/notes/ (6.2.md, General.md …), pasted images in data/notes/images/.
The folder can be opened in Obsidian as it is. Nothing is ever destroyed: replaced or deleted text goes to data/notes/.trash/."""
from __future__ import annotations

import hashlib
import os
import re
import secrets
from datetime import datetime
from pathlib import Path

import db

ROOT = db.DATA / "notes"
IMAGES = ROOT / "images"
TRASH = ROOT / ".trash"
IMG_RE = r"[\w-]{1,80}\.(?:png|jpg|webp|gif)"
MAX_IMAGE = 15_000_000
LESSON_RE = re.compile(r"\d+\.\d+")


def _file(name: str) -> Path:
    name = str(name or "").strip()
    if (not name or len(name) > 60 or re.search(r'[\\/:*?"<>|\x00-\x1f]', name) or name[0] == "." or name[-1] == "."
            or re.fullmatch(r"(?i)(con|prn|aux|nul|com\d|lpt\d)(\..*)?", name)):
        raise ValueError("That name can't be used for a notebook branch.")
    return ROOT / f"{name}.md"


def _rev(text: str) -> str:
    return hashlib.sha1(text.encode()).hexdigest()[:16]


def _read(f: Path) -> str:
    return f.read_text(encoding="utf-8-sig") if f.exists() else ""   # universal newlines: always \n in memory


def _keep(f: Path) -> None:
    """Copy the current version to .trash before it is replaced or removed."""
    text = _read(f)
    if text.strip():
        TRASH.mkdir(parents=True, exist_ok=True)
        (TRASH / f"{f.stem} {datetime.now():%Y-%m-%d %H%M%S} {secrets.token_hex(2)}.md").write_text(text, encoding="utf-8")


def branches() -> list[dict]:
    out = [{"name": f.stem, "lesson": bool(LESSON_RE.fullmatch(f.stem)), "chars": f.stat().st_size} for f in ROOT.glob("*.md")] if ROOT.exists() else []
    return sorted(out, key=lambda b: b["name"].lower())


def get(name: str) -> dict:
    text = _read(_file(name))
    return {"name": name.strip(), "text": text, "rev": _rev(text)}


def save(name: str, text: str, base: str) -> dict:
    f, text = _file(name), str(text).replace("\r\n", "\n")
    with db.lock():
        old = _read(f)
        conflict = bool(old.strip()) and _rev(old) not in (base, _rev(text))   # edited in Obsidian or another tab meanwhile
        if conflict:
            _keep(f)
        if text != old:
            ROOT.mkdir(parents=True, exist_ok=True)
            tmp = f.with_suffix(".tmp")
            tmp.write_text(text, encoding="utf-8", newline="\n")
            os.replace(tmp, f)
    return {"rev": _rev(text), "conflict": conflict}


def create(name: str) -> dict:
    f = _file(name)
    with db.lock():
        if f.exists():
            raise ValueError("That branch already exists.")
        ROOT.mkdir(parents=True, exist_ok=True)
        f.write_text("", encoding="utf-8")
    return get(name)


def rename(old: str, new: str) -> dict:
    a, b = _file(old), _file(new)
    with db.lock():
        if b.exists() and a.name.lower() != b.name.lower():
            raise ValueError("That branch already exists.")
        if not a.exists():
            raise ValueError("No such branch.")
        a.rename(b)
    return get(new)


def delete(name: str) -> dict:
    f = _file(name)
    with db.lock():
        if f.exists():
            _keep(f)
            f.unlink()
    return {"ok": True}


def add_image(data: bytes) -> dict:
    ext = ("png" if data[:8] == b"\x89PNG\r\n\x1a\n" else "jpg" if data[:3] == b"\xff\xd8\xff" else "gif" if data[:4] == b"GIF8"
           else "webp" if data[:4] == b"RIFF" and data[8:12] == b"WEBP" else None)
    if ext is None:
        raise ValueError("Only PNG, JPG, GIF and WebP images can be pasted.")
    IMAGES.mkdir(parents=True, exist_ok=True)
    name = f"{datetime.now():%Y%m%d-%H%M%S}-{secrets.token_hex(3)}.{ext}"
    (IMAGES / name).write_bytes(data)
    return {"path": f"images/{name}"}
