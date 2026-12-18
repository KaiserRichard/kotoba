"""SQLite storage. Everything the app knows lives in data/kotoba.db + data/audio/ (copy the folder to move)."""
from __future__ import annotations

import json
import sqlite3
import threading
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DATA = ROOT / "data"
DB_PATH = DATA / "kotoba.db"
AUDIO_DIR = DATA / "audio"

SCHEMA = """
CREATE TABLE IF NOT EXISTS cards (
  uuid TEXT PRIMARY KEY,
  lesson TEXT NOT NULL, number INTEGER NOT NULL,
  title_raw TEXT, ja_raw TEXT NOT NULL, kana_raw TEXT, en_raw TEXT, ipa_raw TEXT, vi_raw TEXT,
  notes_raw TEXT,              -- JSON list, verbatim lines
  source_file TEXT, source_line INTEGER,
  fingerprint TEXT NOT NULL,
  derived TEXT NOT NULL,       -- JSON: plain, headwords, tokens, align, cloze, dialogue …
  edited_at TEXT, removed INTEGER NOT NULL DEFAULT 0,
  imported_at TEXT NOT NULL,
  UNIQUE (lesson, number)
);
CREATE TABLE IF NOT EXISTS events (       -- append-only study log
  id TEXT PRIMARY KEY, card_uuid TEXT NOT NULL REFERENCES cards(uuid),
  at TEXT NOT NULL, mode TEXT NOT NULL, level TEXT,
  score REAL, replays INTEGER, hints INTEGER, suggested TEXT,
  rating INTEGER,                         -- 1..4 = Again/Hard/Good/Easy; NULL = practice (not scheduled)
  answer TEXT, undone INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS ev_card ON events(card_uuid, at);
CREATE TABLE IF NOT EXISTS card_state (    -- cache, rebuilt by replaying events
  card_uuid TEXT PRIMARY KEY REFERENCES cards(uuid),
  fsrs TEXT, status TEXT NOT NULL, due TEXT, first_learned TEXT, last_review TEXT,
  attempts INTEGER NOT NULL DEFAULT 0, acc_sum REAL NOT NULL DEFAULT 0, acc_n INTEGER NOT NULL DEFAULT 0,
  lapses INTEGER NOT NULL DEFAULT 0, suspended INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS settings (k TEXT PRIMARY KEY, v TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS key_profiles (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, provider TEXT NOT NULL, last4 TEXT NOT NULL,
  active INTEGER NOT NULL DEFAULT 0, created TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS usage (profile_id TEXT, month TEXT, chars INTEGER NOT NULL DEFAULT 0, requests INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (profile_id, month));
CREATE TABLE IF NOT EXISTS audio (
  hash TEXT PRIMARY KEY, card_uuid TEXT, kind TEXT, text TEXT, voice TEXT, model TEXT, created TEXT
);
CREATE TABLE IF NOT EXISTS reading_overrides (card_uuid TEXT PRIMARY KEY, tts_text TEXT NOT NULL, note TEXT, created TEXT);
CREATE TABLE IF NOT EXISTS lesson_meta (lesson TEXT PRIMARY KEY, meta TEXT NOT NULL, imported_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS lesson_items (            -- vocab / grammar example sentences (verbatim)
  id TEXT PRIMARY KEY, lesson TEXT NOT NULL, kind TEXT NOT NULL, data TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS li_lesson ON lesson_items(lesson, kind);
-- Active-recall checkpoints: step 0 = first study, then 1 / 3 / 5 / 7 days after it.
-- key = "w:<lesson>:<block>:<n>" (vocabulary word) or "c:<card uuid>" (core sentence)
CREATE TABLE IF NOT EXISTS recall (key TEXT NOT NULL, step INTEGER NOT NULL, date TEXT NOT NULL, PRIMARY KEY (key, step));
CREATE TABLE IF NOT EXISTS practiced (key TEXT PRIMARY KEY, first TEXT, last TEXT, count INTEGER NOT NULL DEFAULT 0, last_score REAL);
CREATE TABLE IF NOT EXISTS journal (
  date TEXT PRIMARY KEY, target_hours REAL, actual_hours REAL, progress TEXT, updated TEXT
);
CREATE TABLE IF NOT EXISTS known (key TEXT PRIMARY KEY, date TEXT);  -- words the owner marked as learned (struck through)
-- Flashcard self-rating of a core sentence: 'again' (needs more practice) or 'ok' (understood). key = "c:<card uuid>"
CREATE TABLE IF NOT EXISTS flash_mark (key TEXT PRIMARY KEY, state TEXT NOT NULL, date TEXT NOT NULL);
-- Favourite sentences (★). key = "c:<card uuid>"
CREATE TABLE IF NOT EXISTS star (key TEXT PRIMARY KEY, date TEXT NOT NULL);
-- Where a flashcard session stopped, to resume with "Continue". k = "<lesson>/<arg>"
CREATE TABLE IF NOT EXISTS resume (k TEXT PRIMARY KEY, lesson TEXT NOT NULL, arg TEXT NOT NULL, number INTEGER,
  pos INTEGER, total INTEGER, at TEXT NOT NULL);
"""

DEFAULT_SETTINGS = {
    "new_per_day": 5,
    "new_from_lesson": "5.1",
    "day_start_hour": 4,
    "desired_retention": 0.9,
    "tts_model": "gemini-3.8-flash-tts",
    "tts_voice_ja": "Achird",
    "tts_voice_en": "Achird",
    "show_vi": True,
    "accept_kana": True,
}

_lock = threading.RLock()
_conn: sqlite3.Connection | None = None


def conn() -> sqlite3.Connection:
    global _conn
    if _conn is None:
        DATA.mkdir(exist_ok=True)
        AUDIO_DIR.mkdir(exist_ok=True)
        _conn = sqlite3.connect(DB_PATH, check_same_thread=False, isolation_level=None)
        _conn.row_factory = sqlite3.Row
        _conn.execute("PRAGMA journal_mode=WAL")
        _conn.execute("PRAGMA foreign_keys=ON")
        _conn.executescript(SCHEMA)
    return _conn


def lock():
    return _lock


def get_settings() -> dict:
    s = dict(DEFAULT_SETTINGS)
    for r in conn().execute("SELECT k, v FROM settings"):
        s[r["k"]] = json.loads(r["v"])
    return s


def set_setting(k: str, v) -> None:
    if k not in DEFAULT_SETTINGS:
        raise KeyError(k)
    with _lock:
        conn().execute("INSERT INTO settings(k, v) VALUES(?, ?) ON CONFLICT(k) DO UPDATE SET v=excluded.v", (k, json.dumps(v)))
