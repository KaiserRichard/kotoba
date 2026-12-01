"""Gemini TTS, generated on the server and cached on disk forever (one request per sentence).

Cache key = sha1([synthesis text, voice, model]). Slow playback is done in the browser
(playbackRate + preservesPitch), so it costs nothing.
"""
from __future__ import annotations

import base64
import hashlib
import json
import re
import struct
import threading
import time
import urllib.error
import urllib.request
from datetime import datetime, timezone

import db
import keys

API_URL = "https://generativelanguage.googleapis.com/v1beta/interactions"
RUBY = re.compile(r"<ruby>(.*?)<rt>.*?</rt></ruby>")


class TTSError(RuntimeError):
    pass


class RateLimited(TTSError):
    """Per-minute limit: waiting helps."""


class QuotaExhausted(TTSError):
    """Daily quota used up: waiting a minute does not help."""


def test_key(pid: str) -> dict:
    """One tiny request with this profile's key (used by Settings → Test). Costs 1 request."""
    key = keys.key_of(pid)
    if not key:
        return {"ok": False, "status": "missing", "message": "No key stored for this profile."}
    s = db.get_settings()
    try:
        _synth("テスト", s["tts_voice_ja"], s["tts_model"], pid=pid, key=key)
        return {"ok": True, "status": "ok", "message": "Works — quota available."}
    except QuotaExhausted as e:
        return {"ok": False, "status": "limit-day", "message": str(e)}
    except RateLimited as e:
        return {"ok": False, "status": "limit-minute", "message": str(e)}
    except TTSError as e:
        return {"ok": False, "status": "error", "message": str(e)}


def source_for_card(card) -> dict:
    """Audio source for a core card row: dialogue speaker labels dropped structurally."""
    d = json.loads(card["derived"])
    return {"uuid": card["uuid"], "ja": "".join(t["text"] for t in d["turns"]), "en": card["en_raw"]}


def source_for_item(item: dict) -> dict:
    from tokens import split_turns
    return {"uuid": item["id"], "ja": "".join(t for _, t in split_turns(item["ja_plain"])), "en": item["en_raw"]}


def synthesis_text(src: dict, kind: str) -> str:
    if kind == "en":
        return src["en"]
    ov = db.conn().execute("SELECT tts_text FROM reading_overrides WHERE card_uuid=?", (src["uuid"],)).fetchone()
    return ov["tts_text"] if ov else src["ja"]


def _pcm_to_wav(pcm: bytes, rate: int = 24000) -> bytes:
    h = b"RIFF" + struct.pack("<I", 36 + len(pcm)) + b"WAVE"
    h += b"fmt " + struct.pack("<IHHIIHH", 16, 1, 1, rate, rate * 2, 2, 16)
    return h + b"data" + struct.pack("<I", len(pcm)) + pcm


def _find_audio(obj):
    for step in obj.get("steps", []) if isinstance(obj, dict) else []:
        if step.get("type") == "model_output":
            for c in step.get("content", []) or []:
                if isinstance(c, dict) and c.get("data"):
                    return c["data"]
    stack = [obj]
    while stack:
        cur = stack.pop()
        if isinstance(cur, dict):
            if isinstance(cur.get("data"), str) and len(cur["data"]) > 200:
                return cur["data"]
            stack.extend(cur.values())
        elif isinstance(cur, list):
            stack.extend(cur)
    return None


def _limit_kind(body: str) -> str:
    """'day' or 'minute' from Google's 429 body (quotaId / message); 'unknown' if it doesn't say."""
    try:
        err = json.loads(body).get("error", {})
    except (json.JSONDecodeError, AttributeError):
        err = {}
    text = json.dumps(err).lower()
    if "perday" in text or "per day" in text or "daily" in text:
        return "day"
    if "perminute" in text or "per minute" in text:
        return "minute"
    return "unknown"


def _synth(text: str, voice: str, model: str, pid: str | None = None, key: str | None = None) -> bytes:
    """Synthesise with the active profile (or an explicit one, for Settings → Test). Never switches profiles."""
    if key is None:
        pid, key = keys.active()
    if not key:
        raise TTSError("No API key. Add one in Settings → API keys (or set GEMINI_API_KEY).")
    name = keys.name_of(pid)
    body = {"model": model,
            "input": [{"type": "user_input", "content": [{"type": "text", "text": text}]}],
            "response_format": {"type": "audio"},
            "generation_config": {"speech_config": [{"voice": voice}]}}
    req = urllib.request.Request(API_URL, data=json.dumps(body).encode(), method="POST",
                                 headers={"Content-Type": "application/json", "x-goog-api-key": key})
    try:
        with urllib.request.urlopen(req, timeout=120) as r:
            data = json.loads(r.read().decode())
    except urllib.error.HTTPError as e:
        detail = e.read().decode("utf-8", "replace")
        if e.code in (401, 403):
            keys.record_status(pid, "rejected")
            raise TTSError(f"Google rejected the key “{name}”. Check it in Settings → API keys.")
        if e.code == 429:
            kind = _limit_kind(detail)
            keys.record_status(pid, f"limit-{kind}")
            if kind == "day":
                raise QuotaExhausted(f"Key “{name}” has used up today's free quota (resets at midnight US Pacific time, "
                                     f"≈ 15:00 Vietnam time). Switch key in Settings → API keys.")
            raise RateLimited(f"Key “{name}” hit the per-minute limit — wait a minute, or switch key in Settings → API keys.")
        raise TTSError(f"Gemini error {e.code}.")
    except urllib.error.URLError:
        raise TTSError("Couldn't reach Google. Check the internet connection.")
    b64 = _find_audio(data)
    if not b64:
        raise TTSError("Gemini replied without audio.")
    keys.record_status(pid, "ok")
    keys.record_usage(pid, len(text))
    audio = base64.b64decode(b64)
    return audio if audio.startswith(b"RIFF") else _pcm_to_wav(audio)


_gen_lock = threading.Lock()


def audio_path(src: dict, kind: str, generate: bool = True):
    """Return the cached file path for a source's JA/EN audio (see source_for_*), generating it if needed."""
    s = db.get_settings()
    text = synthesis_text(src, kind)
    voice = s["tts_voice_ja"] if kind == "ja" else s["tts_voice_en"]
    model = s["tts_model"]
    h = hashlib.sha1(json.dumps([text, voice, model], ensure_ascii=False).encode()).hexdigest()[:20]
    path = db.AUDIO_DIR / f"{h}.wav"
    if path.exists():
        return path
    if not generate:
        return None
    with _gen_lock:                      # one request at a time
        if not path.exists():
            data = _synth(text, voice, model)
            tmp = path.with_suffix(".tmp")
            tmp.write_bytes(data)
            tmp.replace(path)
            with db.lock():
                db.conn().execute("INSERT OR REPLACE INTO audio(hash, card_uuid, kind, text, voice, model, created) VALUES(?,?,?,?,?,?,?)",
                                  (h, src["uuid"], kind, text, voice, model, datetime.now(timezone.utc).isoformat(timespec="seconds")))
    return path


# ---------- background pre-generation (stops on the first error; never switches profiles) ----------
PREGEN = {"running": False, "done": 0, "total": 0, "error": None, "scope": None}


def pregenerate(sources: list, scope: str, gap_seconds: float = 31.0, by_card: bool = False) -> bool:
    """Generate missing clips slowly (≈2/min, leaving room for clips you play on demand). On a rate limit: wait and retry the same clip
    (up to 5 times, 70 s apart), then stop with a message. Never switches key profiles."""
    if PREGEN["running"]:
        return False
    # Only runs when the owner presses "Prepare audio"; Japanese first, then English, slowly.
    jobs = [(c, k) for k in ("ja", "en") for c in sources if audio_path(c, k, generate=False) is None]
    if by_card:   # chosen flashcards: each sentence's Japanese + English together, in study order
        jobs = [(c, k) for c in sources for k in ("ja", "en") if audio_path(c, k, generate=False) is None]
    PREGEN.update(running=True, done=0, total=len(jobs), error=None, scope=scope)

    def run():
        try:
            for c, k in jobs:
                for attempt in range(6):
                    try:
                        if audio_path(c, k, generate=False) is None:
                            audio_path(c, k)
                            time.sleep(gap_seconds)
                        break
                    except RateLimited:
                        if attempt == 5:
                            raise
                        PREGEN["error"] = "Rate limit — waiting a minute, then continuing…"
                        time.sleep(70)
                        PREGEN["error"] = None
                PREGEN["done"] += 1
        except TTSError as e:
            PREGEN["error"] = str(e)
        finally:
            PREGEN["running"] = False
    threading.Thread(target=run, daemon=True).start()
    return True
