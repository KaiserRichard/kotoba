#!/usr/bin/env python3
"""Kotoba V2 — local study server. Run:  .venv\\Scripts\\python app\\server.py   → http://localhost:8765

Listens on 127.0.0.1 only. API keys stay on this machine (see keys.py).
"""
from __future__ import annotations

import json
import mimetypes
import os
import re
import sys
import threading
import unicodedata
import webbrowser
from datetime import date, datetime, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlparse

import db
import importer
import keys
import notes
import recall
import tts

HERE = Path(__file__).resolve().parent
WEB = HERE / "web"
HOST = "127.0.0.1"
PORT = int(os.environ.get("KOTOBA_PORT", "8765"))
UUID_RE = r"[0-9a-f-]{36}"
ITEM_RE = r"\d+\.\d+-[vg][\d-]+"


def lesson_key(les: str):
    a, b = les.split(".")
    return (int(a), int(b))


def card_light(r) -> dict:
    d = json.loads(r["derived"])
    return {"uuid": r["uuid"], "lesson": r["lesson"], "number": r["number"], "ja_raw": r["ja_raw"], "kana_raw": r["kana_raw"],
            "en_raw": r["en_raw"], "vi_raw": r["vi_raw"], "headwords": d["headwords"], "is_dialogue": d["is_dialogue"],
            "has_refresh": d["has_refresh"], "edited_at": r["edited_at"]}


def card_practice(r) -> dict:
    """Everything the copy-typing screen needs for a core card."""
    d = json.loads(r["derived"])
    return card_light(r) | {"key": f"c:{r['uuid']}", "audio": r["uuid"], "tokens": d["tokens"], "align": d["align"],
                            "plain": d["plain"], "notes_raw": json.loads(r["notes_raw"] or "[]")}


def item_practice(it: dict) -> dict:
    return {"id": it["id"], "audio": it["id"], "lesson": it["id"].split("-")[0], "ja_raw": it["ja_raw"], "kana_raw": it["kana_raw"],
            "en_raw": it["en_raw"], "vi_raw": it["vi_raw"], "notes_raw": it["notes_raw"], "tokens": it["tokens"], "align": it["align"],
            "plain": it["ja_plain"], "label": it["label"], "sub": it["sub"], "word_n": it.get("word_n"), "block": it.get("block"),
            "point": it.get("point")}


def word_key(w: dict, lesson: str) -> str:
    return f"w:{lesson}:{w['block']}:{w['n']}"


def word_practice(w: dict, lesson: str) -> dict:
    return w | {"key": word_key(w, lesson), "lesson": lesson,
                "tokens": [{"s": w["word"], "r": w["kana"], "t": "c", "k": True, "o": 0}], "align": "ok"}


def norm_word(s: str) -> str:
    """Match a vocab word to a core-card headword: NFKC, no ★/↺ marks, 〜 and ～ treated alike."""
    return unicodedata.normalize("NFKC", s).replace("〜", "~").replace("～", "~").strip("★↺ ")


def lesson_meta(les: str) -> dict | None:
    r = db.conn().execute("SELECT meta FROM lesson_meta WHERE lesson=?", (les,)).fetchone()
    return json.loads(r["meta"]) if r else None


def data_json(name: str) -> dict:
    f = HERE.parent / "data" / name
    try:
        return json.loads(f.read_text(encoding="utf-8")) if f.exists() else {}
    except (OSError, json.JSONDecodeError):
        return {}


_KANJI: dict | None = None
_LEVELS: dict | None = None
KANJI_CH = re.compile(r"[一-鿿々]")


def kanji_index() -> dict:
    """kanji → {hv, kun, on, mn, book (Kanji_N3.pdf lesson where it is a target kanji), words (book example words),
    in_words (book lessons where it only appears inside an example word)}. Hán-Việt falls back to the vocabulary files."""
    global _KANJI
    if _KANJI is not None:
        return _KANJI
    idx: dict[str, dict] = {}
    f = HERE.parent / "data" / "kanji.json"
    book = json.loads(f.read_text(encoding="utf-8"))["lessons"] if f.exists() else {}
    for les in sorted(book, key=lesson_key):
        for g in book[les]:
            for k in g["kanji"]:
                if k["k"] not in idx:
                    idx[k["k"]] = {"hv": k.get("hv", ""), "kun": k.get("kun", ""), "on": k.get("on", ""), "mn": k.get("mnemonic", ""),
                                   "book": les, "words": k.get("words", [])[:6], "in_words": []}
    for les in sorted(book, key=lesson_key):   # kanji that are not targets but appear inside a book example word
        for g in book[les]:
            for k in g["kanji"]:
                for w in k.get("words", []):
                    for ch in KANJI_CH.findall(w["w"]):
                        e = idx.setdefault(ch, {"hv": "", "kun": "", "on": "", "mn": "", "book": None, "words": [], "in_words": []})
                        if e["book"] is None and les not in e["in_words"]:
                            e["in_words"].append(les)
                        if e["book"] is None and len(e["words"]) < 6 and w not in e["words"]:
                            e["words"].append(w)
    for r in db.conn().execute("SELECT lesson, meta FROM lesson_meta"):
        for k in json.loads(r["meta"]).get("kanji", []):
            e = idx.setdefault(k["k"], {"hv": "", "kun": "", "on": "", "mn": "", "book": None, "words": [], "in_words": []})
            if not e["hv"] and k.get("hv"):
                e["hv"] = k["hv"]
    # reference data: N2 books, JLPT level (community list), components of kanji that the N3 book does not teach
    blank = lambda: {"hv": "", "kun": "", "on": "", "mn": "", "book": None, "words": [], "in_words": []}
    n2 = data_json("n2.json")
    for les, ks in n2.get("kanji", {}).items():
        for k in ks:
            e = idx.setdefault(k["k"], blank())
            e.setdefault("n2", les)
            e["hv"] = e["hv"] or k["hv"]; e["kun"] = e["kun"] or k["kun"]; e["on"] = e["on"] or k["on"]
            if not e["words"]:
                e["words"] = k["words"][:6]
    for k, v in data_json("jlpt.json").get("kanji", {}).items():
        if v:
            e = idx.setdefault(k, blank())
            e["n"], e["en"] = v["n"], ", ".join(v["en"][:3])
            e["kun"] = e["kun"] or "、".join(v["kun"]); e["on"] = e["on"] or "、".join(v["on"])
    for k, v in data_json("kanji_parts.json").items():
        e = idx.setdefault(k, blank())
        e["hv"] = e["hv"] or v["hv"]; e["en"] = v["en"]; e["parts"] = v["parts"]; e["hook"] = v["hook"]
    for w in n2.get("vocab", []):   # what this kanji grows into at N2
        for ch in set(KANJI_CH.findall(w["word"])):
            e = idx.get(ch)
            if e is not None and len(e.setdefault("n2words", [])) < 4:
                e["n2words"].append({"w": w["word"], "r": w["kana"], "vi": w["vi"], "les": w["lesson"]})
    _KANJI = idx
    return idx


def word_levels() -> dict:
    """Where a word is taught: n3 / n2 = first lesson of the owner's books that lists it, jlpt = community JLPT list."""
    global _LEVELS
    if _LEVELS is None:
        n3: dict[str, str] = {}
        for les, meta in sorted(db.conn().execute("SELECT lesson, meta FROM lesson_meta").fetchall(), key=lambda r: lesson_key(r[0])):
            for w in json.loads(meta)["vocab"]:
                n3.setdefault(norm_word(w["word"]), les)
        n2: dict[str, str] = {}
        for w in data_json("n2.json").get("vocab", []):
            n2.setdefault(norm_word(w["word"]), w["lesson"])
        jl = {norm_word(k): v["n"] for k, v in data_json("jlpt.json").get("words", {}).items() if v and v.get("n")}
        _LEVELS = {"n3": n3, "n2": n2, "jlpt": jl}
    return _LEVELS


def word_level(word: str) -> dict:
    k, lv = norm_word(word), word_levels()
    return {f: lv[f][k] for f in ("n3", "n2", "jlpt") if k in lv[f]}


def enrich(les: str) -> dict:
    """Study notes per core card: data/enrich/<lesson>.json. words (compounds taken apart), focus (interesting pieces of the
    sentence), chunks, grammar, english, memory. Adds "lv" (N3 book / N2 book / JLPT list) to each word."""
    f = HERE.parent / "data" / "enrich" / f"{les}.json"
    try:
        d = json.loads(f.read_text(encoding="utf-8")) if f.exists() else {}
    except (OSError, json.JSONDecodeError):
        return {}
    d = {k: v for k, v in d.items() if isinstance(v, dict)}   # "_about" is a comment, not a card
    for card in d.values():
        for w in card.get("words", []):
            w["lv"] = word_level(w["w"])
    return d


def audio_source(aid: str) -> dict | None:
    c = db.conn()
    if re.fullmatch(UUID_RE, aid):
        r = c.execute("SELECT * FROM cards WHERE uuid=?", (aid,)).fetchone()
        return tts.source_for_card(r) if r else None
    r = c.execute("SELECT data FROM lesson_items WHERE id=?", (aid,)).fetchone()
    return tts.source_for_item(json.loads(r["data"])) if r else None


class Handler(BaseHTTPRequestHandler):
    server_version = "Kotoba/2"

    def log_message(self, fmt, *args):  # quiet; never logs request bodies (keys)
        pass

    def _send(self, code: int, body, ctype="application/json; charset=utf-8", extra=None):
        if isinstance(body, (dict, list)):
            body = json.dumps(body, ensure_ascii=False).encode()
        elif isinstance(body, str):
            body = body.encode()
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("X-Content-Type-Options", "nosniff")
        for k, v in (extra or {}).items():
            self.send_header(k, v)
        if ctype.startswith("application/json") and "Cache-Control" not in (extra or {}):
            self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def _file(self, f: Path, cache="no-store"):   # app files: never cached, so an update shows up after a restart
        ctype = mimetypes.guess_type(f.name)[0] or "application/octet-stream"
        if ctype.startswith("text/") or ctype == "application/javascript":
            ctype += "; charset=utf-8"
        self._send(200, f.read_bytes(), ctype, {"Cache-Control": cache})

    def _json(self) -> dict:
        n = int(self.headers.get("Content-Length") or 0)
        if n > 1_000_000:
            raise ValueError("too large")
        return json.loads(self.rfile.read(n).decode() or "{}") if n else {}

    def _same_origin(self) -> bool:
        origin = self.headers.get("Origin")
        return not origin or urlparse(origin).netloc == self.headers.get("Host", "")

    # ---------------- GET ----------------
    def do_GET(self):
        url = urlparse(self.path)
        p, q = url.path, parse_qs(url.query)
        c = db.conn()
        try:
            if p in ("/", "/index.html"):
                return self._file(WEB / "index.html")
            if p.startswith("/web/"):
                f = (WEB / p[5:]).resolve()
                return self._file(f) if WEB in f.parents and f.is_file() else self._send(404, {"error": "not found"})

            if p == "/api/lessons":
                marks = recall.marks()
                fm = {r["key"]: r["state"] for r in c.execute("SELECT key, state FROM flash_mark")}
                out = []
                for r in c.execute("SELECT lesson, meta FROM lesson_meta"):
                    m = json.loads(r["meta"]); les = r["lesson"]
                    cores = [x["uuid"] for x in c.execute("SELECT uuid FROM cards WHERE lesson=? AND removed=0", (les,))]
                    wkeys = [word_key(w, les) for w in m["vocab"]]
                    out.append({"lesson": les, "chapter": int(les.split(".")[0]), "words": len(m["vocab"]),
                                "grammar": len(m["grammar"]), "kanji": len(m["kanji"]), "core": len(cores),
                                "words_started": sum(1 for k in wkeys if k in marks),
                                "core_started": sum(1 for u in cores if f"c:{u}" in marks),
                                "core_ok": sum(1 for u in cores if fm.get(f"c:{u}") == "ok"),
                                "core_again": sum(1 for u in cores if fm.get(f"c:{u}") == "again")})
                out.sort(key=lambda x: lesson_key(x["lesson"]))
                return self._send(200, out)

            m = re.fullmatch(r"/api/lesson/(\d+\.\d+)", p)
            if m:
                les = m.group(1)
                meta = lesson_meta(les)
                if meta is None:
                    return self._send(404, {"error": "no such lesson"})
                cards = [card_practice(r) for r in c.execute("SELECT * FROM cards WHERE lesson=? AND removed=0 ORDER BY number", (les,))]
                cov = meta.get("coverage") or {"words": {}, "grammar": {}}
                by_hw: dict[str, set] = {}
                for x in cards:
                    for h in x["headwords"]:
                        by_hw.setdefault(norm_word(h["word"]), set()).add(x["number"])
                cov_w = {norm_word(k): v for k, v in cov["words"].items()}
                known = {r["key"] for r in c.execute("SELECT key FROM known WHERE key LIKE ?", (f"w:{les}:%",))}
                words = [word_practice(w, les) | {"cards": sorted(by_hw.get(norm_word(w["word"]), set()) | set(cov_w.get(norm_word(w["word"]), [])))}
                         for w in meta["vocab"]]
                for w in words:
                    w["known"] = w["key"] in known
                    w["lv"] = word_level(w["word"])
                grammar = [g | {"cards": sorted(set(cov["grammar"].get(g["mark"], [])))} for g in meta["grammar"]]
                n2g = {re.sub(r"[～~\s()（）]", "", one): g["lesson"] for g in data_json("n2.json").get("grammar", []) for one in g["pattern"].split("/")}
                for g in grammar:
                    hit = next((n2g[q_] for q_ in (re.sub(r"[～~\s()（）]", "", x) for x in re.split(r"[/／]", norm_word(g["pattern"]))) if q_ in n2g), None)
                    if hit:
                        g["n2"] = hit
                keys_ = [w["key"] for w in words] + [x["key"] for x in cards]
                mk = recall.marks(keys_)
                st = {k: recall.status(mk.get(k, {})) for k in keys_}
                kidx = kanji_index()
                chars = {ch for w in words for ch in KANJI_CH.findall(w["word"])}
                chars |= {ch for x in cards for h in x["headwords"] for ch in KANJI_CH.findall(h["word"])}
                notes_ = enrich(les)
                chars |= {ch for x in notes_.values() for w in x.get("words", []) for ch in KANJI_CH.findall(w["w"])}
                ckeys = [x["key"] for x in cards]
                flash = {r["key"]: r["state"] for r in c.execute(
                    f"SELECT key, state FROM flash_mark WHERE key IN ({','.join('?' * len(ckeys))})", ckeys)} if ckeys else {}
                return self._send(200, {"lesson": les, "kanji": meta["kanji"], "kanji_book": meta.get("kanji_book", []),
                                        "grammar": grammar, "words": words,
                                        "cards": cards, "recall": st, "steps": recall.STEPS,
                                        "kmap": {ch: kidx[ch] for ch in chars if ch in kidx}, "flash": flash, "enrich": notes_})

            if p == "/api/stars":
                return self._send(200, [r["key"] for r in c.execute("SELECT key FROM star ORDER BY date DESC, key")])
            if p == "/api/notes":
                return self._send(200, notes.branches())
            if p == "/api/notes/get":
                return self._send(200, notes.get((q.get("b") or [""])[0]))
            m = re.fullmatch(rf"/api/notes/image/({notes.IMG_RE})", p)
            if m:
                f = notes.IMAGES / m.group(1)
                return self._file(f, cache="max-age=31536000") if f.is_file() else self._send(404, {"error": "no such image"})

            if p == "/api/resume":
                rows = [dict(r) for r in c.execute("SELECT * FROM resume ORDER BY at DESC LIMIT 20")]
                return self._send(200, rows)

            m = re.fullmatch(rf"/api/card/({UUID_RE})", p)
            if m:
                r = c.execute("SELECT * FROM cards WHERE uuid=?", (m.group(1),)).fetchone()
                if r is None:
                    return self._send(404, {"error": "no such card"})
                d = json.loads(r["derived"])
                key = f"c:{r['uuid']}"
                ov = c.execute("SELECT tts_text FROM reading_overrides WHERE card_uuid=?", (r["uuid"],)).fetchone()
                pr = c.execute("SELECT * FROM practiced WHERE key=?", (key,)).fetchone()
                return self._send(200, card_practice(r) | {
                    "title_raw": r["title_raw"], "ipa_raw": r["ipa_raw"], "source_file": r["source_file"], "source_line": r["source_line"],
                    "turns": d["turns"], "recall": recall.status(recall.marks([key]).get(key, {})), "steps": recall.STEPS,
                    "practiced": dict(pr) if pr else None, "tts_override": ov["tts_text"] if ov else None})

            if p == "/api/cards":
                mk = recall.marks()
                out = []
                for r in c.execute("SELECT * FROM cards WHERE removed=0"):
                    x = card_light(r)
                    x["recall"] = recall.status(mk.get(f"c:{r['uuid']}", {}))["state"]
                    out.append(x)
                out.sort(key=lambda x: (lesson_key(x["lesson"]), x["number"]))
                return self._send(200, out)

            if p == "/api/review":
                due = recall.due_keys()
                words, cards = [], []
                metas: dict[str, dict] = {}
                for k, st in due:
                    if k.startswith("w:"):
                        _, les, blk, n = k.split(":")
                        meta = metas.setdefault(les, lesson_meta(les) or {"vocab": []})
                        w = next((w for w in meta["vocab"] if w["block"] == int(blk) and w["n"] == int(n)), None)
                        if w:
                            words.append(word_practice(w, les) | {"recall": st})
                    elif k.startswith("c:"):
                        r = c.execute("SELECT * FROM cards WHERE uuid=? AND removed=0", (k[2:],)).fetchone()
                        if r:
                            cards.append(card_practice(r) | {"recall": st})
                upcoming = []
                for k, mm in recall.marks().items():
                    s = recall.status(mm)
                    if s["state"] == "learning" and not s["is_due"]:
                        upcoming.append(s["due"])
                return self._send(200, {"today": recall.today().isoformat(), "words": words, "cards": cards,
                                        "upcoming": sorted(upcoming)[:200], "steps": recall.STEPS})

            m = re.fullmatch(rf"/api/audio/({UUID_RE}|{ITEM_RE})/(ja|en)", p)
            if m:
                src = audio_source(m.group(1))
                if src is None:
                    return self._send(404, {"error": "no such sentence"})
                # ?gen=0 (auto-play): only a clip that already exists — never spends quota
                gen = (q.get("gen") or ["1"])[0] != "0"
                try:
                    f = tts.audio_path(src, m.group(2), generate=gen)
                except tts.TTSError as e:
                    return self._send(502, {"error": str(e)})
                if f is None:
                    return self._send(404, {"error": "not generated yet"})
                # the URL is per sentence id, and a sentence's text can change on re-import → never cache long
                return self._file(f, cache="no-cache")

            if p == "/api/journal":
                month = (q.get("month") or [date.today().strftime("%Y-%m")])[0][:7]
                rows = [dict(r) for r in c.execute("SELECT * FROM journal WHERE date LIKE ? ORDER BY date", (month + "%",))]
                return self._send(200, {"month": month, "today": recall.today().isoformat(), "notes": rows})
            if p == "/api/settings":
                return self._send(200, db.get_settings())
            if p == "/api/keys":
                return self._send(200, keys.list_profiles())
            if p == "/api/import/preview":
                return self._send(200, importer.preview())
            if p == "/api/pregen":
                return self._send(200, tts.PREGEN | {"cached_clips": c.execute("SELECT COUNT(*) FROM audio").fetchone()[0]})
            if p == "/api/export":
                data = {"exported_at": datetime.now(timezone.utc).isoformat(), "schema": 2, "settings": db.get_settings(),
                        "cards": [dict(r) for r in c.execute("SELECT uuid, lesson, number, fingerprint, ja_raw FROM cards")],
                        "recall": [dict(r) for r in c.execute("SELECT * FROM recall ORDER BY key, step")],
                        "practiced": [dict(r) for r in c.execute("SELECT * FROM practiced")],
                        "journal": [dict(r) for r in c.execute("SELECT * FROM journal ORDER BY date")],
                        "known": [dict(r) for r in c.execute("SELECT * FROM known")],
                        "flash_mark": [dict(r) for r in c.execute("SELECT * FROM flash_mark")],
                        "star": [dict(r) for r in c.execute("SELECT * FROM star")],
                        "notes": [notes.get(b["name"]) for b in notes.branches()],
                        "reading_overrides": [dict(r) for r in c.execute("SELECT * FROM reading_overrides")]}
                name = f"kotoba-backup-{datetime.now():%Y%m%d-%H%M}.json"
                return self._send(200, data, extra={"Content-Disposition": f'attachment; filename="{name}"'})
            return self._send(404, {"error": "not found"})
        except ValueError as e:
            return self._send(400, {"error": str(e)})
        except Exception as e:  # pragma: no cover
            return self._send(500, {"error": f"{type(e).__name__}: {e}"})

    # ---------------- POST ----------------
    def do_POST(self):
        if not self._same_origin():
            return self._send(403, {"error": "forbidden"})
        p = urlparse(self.path).path
        if p == "/api/notes/image":   # raw image bytes, not JSON
            n = int(self.headers.get("Content-Length") or 0)
            if not str(self.headers.get("Content-Type", "")).startswith("image/") or not 0 < n <= notes.MAX_IMAGE:
                self.close_connection = True
                return self._send(400, {"error": "Images can be up to 15 MB."})
            try:
                return self._send(200, notes.add_image(self.rfile.read(n)))
            except ValueError as e:
                return self._send(400, {"error": str(e)})
        try:
            b = self._json()
        except (ValueError, json.JSONDecodeError):
            return self._send(400, {"error": "bad request"})
        c = db.conn()
        try:
            if p == "/api/recall":
                key = str(b.get("key", ""))
                if not re.fullmatch(r"(w:\d+\.\d+:\d+:\d+|c:" + UUID_RE + ")", key):
                    return self._send(400, {"error": "bad key"})
                return self._send(200, recall.set_mark(key, int(b.get("step", -1)), bool(b.get("on"))))
            if p == "/api/known":
                key = str(b.get("key", ""))
                if not re.fullmatch(r"w:\d+\.\d+:\d+:\d+", key):
                    return self._send(400, {"error": "bad key"})
                with db.lock():
                    if b.get("on"):
                        c.execute("INSERT OR REPLACE INTO known(key, date) VALUES(?,?)", (key, recall.today().isoformat()))
                    else:
                        c.execute("DELETE FROM known WHERE key=?", (key,))
                return self._send(200, {"key": key, "known": bool(b.get("on"))})
            if p == "/api/flash":
                key, state = str(b.get("key", "")), b.get("state")
                if not re.fullmatch(r"c:" + UUID_RE, key) or state not in ("again", "ok", None):
                    return self._send(400, {"error": "bad flash mark"})
                with db.lock():
                    if state:
                        c.execute("INSERT OR REPLACE INTO flash_mark(key, state, date) VALUES(?,?,?)", (key, state, recall.today().isoformat()))
                    else:
                        c.execute("DELETE FROM flash_mark WHERE key=?", (key,))
                out = {"key": key, "state": state}
                # "understood" also counts as the first study of the sentence, so its 1/3/5/7-day reviews start
                if state == "ok" and 0 not in recall.marks([key]).get(key, {}):
                    out["recall"] = recall.set_mark(key, 0, True)
                return self._send(200, out)
            if p == "/api/star":
                key = str(b.get("key", ""))
                if not re.fullmatch(r"c:" + UUID_RE, key):
                    return self._send(400, {"error": "bad key"})
                with db.lock():
                    if b.get("on"):
                        c.execute("INSERT OR IGNORE INTO star(key, date) VALUES(?,?)", (key, recall.today().isoformat()))
                    else:
                        c.execute("DELETE FROM star WHERE key=?", (key,))
                return self._send(200, {"key": key, "on": bool(b.get("on"))})
            if p == "/api/notes":
                return self._send(200, notes.save(b.get("branch"), b.get("text") or "", str(b.get("base") or "")))
            if p == "/api/notes/new":
                return self._send(200, notes.create(b.get("branch")))
            if p == "/api/notes/rename":
                return self._send(200, notes.rename(b.get("branch"), b.get("to")))
            if p == "/api/notes/delete":
                return self._send(200, notes.delete(b.get("branch")))
            if p == "/api/resume":
                les, arg = str(b.get("lesson", "")), str(b.get("arg", "all"))[:2000]
                if not re.fullmatch(r"\d+\.\d+", les):
                    return self._send(400, {"error": "bad lesson"})
                with db.lock():
                    c.execute("INSERT OR REPLACE INTO resume(k, lesson, arg, number, pos, total, at) VALUES(?,?,?,?,?,?,?)",
                              (f"{les}/{arg}", les, arg, int(b.get("number") or 0), int(b.get("pos") or 0), int(b.get("total") or 0),
                               datetime.now(timezone.utc).isoformat(timespec="seconds")))
                return self._send(200, {"ok": True})
            if p == "/api/practiced":
                key = str(b.get("key", ""))
                if not re.fullmatch(r"(w:\d+\.\d+:\d+:\d+|c:" + UUID_RE + ")", key):
                    return self._send(400, {"error": "bad key"})
                score = b.get("score")
                score = None if score is None else max(0.0, min(1.0, float(score)))
                return self._send(200, recall.practiced(key, score, bool(b.get("review"))))
            if p == "/api/journal":
                d = str(b.get("date", ""))
                date.fromisoformat(d)

                def num(v):
                    return None if v in (None, "") else max(0.0, min(24.0, float(v)))
                with db.lock():
                    c.execute("""INSERT INTO journal(date, target_hours, actual_hours, progress, updated) VALUES(?,?,?,?,?)
                                 ON CONFLICT(date) DO UPDATE SET target_hours=excluded.target_hours, actual_hours=excluded.actual_hours,
                                   progress=excluded.progress, updated=excluded.updated""",
                              (d, num(b.get("target_hours")), num(b.get("actual_hours")), str(b.get("progress") or "")[:5000],
                               datetime.now(timezone.utc).isoformat(timespec="seconds")))
                return self._send(200, {"ok": True})
            if p == "/api/settings":
                for k, v in b.items():
                    db.set_setting(k, v)
                return self._send(200, db.get_settings())
            if p == "/api/reading-override":
                u, text = b.get("card"), str(b.get("tts_text") or "").strip()
                with db.lock():
                    if text:
                        c.execute("INSERT OR REPLACE INTO reading_overrides(card_uuid, tts_text, note, created) VALUES(?,?,?,?)",
                                  (u, text[:500], "", datetime.now(timezone.utc).isoformat()))
                    else:
                        c.execute("DELETE FROM reading_overrides WHERE card_uuid=?", (u,))
                return self._send(200, {"ok": True})
            if p == "/api/keys":
                return self._send(200, keys.add(str(b.get("name", "")), str(b.get("provider", "gemini")), str(b.get("key", ""))))
            m = re.fullmatch(r"/api/keys/([\w-]+)/test", p)
            if m:
                return self._send(200, tts.test_key(m.group(1)))
            m = re.fullmatch(r"/api/keys/([\w-]+)/(activate|rename|delete)", p)
            if m:
                pid, act = m.groups()
                {"activate": lambda: keys.set_active(pid), "rename": lambda: keys.rename(pid, str(b.get("name", ""))),
                 "delete": lambda: keys.delete(pid)}[act]()
                return self._send(200, keys.list_profiles())
            if p == "/api/import/apply":
                res = importer.apply()
                res |= importer.import_lessons()
                global _KANJI, _LEVELS
                _KANJI = _LEVELS = None
                return self._send(200, res)
            if p == "/api/pregen":
                les = str(b.get("lesson") or "")
                srcs = []
                picked = [u for u in (b.get("cards") or []) if isinstance(u, str) and re.fullmatch(UUID_RE, u)][:60]
                if picked:   # chosen flashcards, in the order given (the order you will study them)
                    rows = {r["uuid"]: r for r in c.execute(f"SELECT * FROM cards WHERE uuid IN ({','.join('?' * len(picked))})", picked)}
                    srcs = [tts.source_for_card(rows[u]) for u in picked if u in rows]
                    missing = sum(1 for s in srcs for k in ("ja", "en") if tts.audio_path(s, k, generate=False) is None)
                    started = tts.pregenerate(srcs, les or "picked", by_card=True) if missing else False
                    return self._send(200, tts.PREGEN | {"started": started, "missing": missing})
                if les:   # this lesson's core sentences first, then its example sentences
                    srcs = [tts.source_for_card(r) for r in c.execute("SELECT * FROM cards WHERE lesson=? AND removed=0 ORDER BY number", (les,))]
                    if b.get("examples"):
                        srcs += [tts.source_for_item(json.loads(r["data"])) for r in c.execute("SELECT data FROM lesson_items WHERE lesson=?", (les,))]
                else:
                    srcs = [tts.source_for_card(r) for r in c.execute("SELECT * FROM cards WHERE removed=0")]
                return self._send(200, tts.PREGEN | {"started": tts.pregenerate(srcs, les or "all")})
            return self._send(404, {"error": "not found"})
        except (ValueError, KeyError) as e:
            return self._send(400, {"error": str(e)})
        except Exception as e:  # pragma: no cover
            return self._send(500, {"error": f"{type(e).__name__}: {e}"})


def main():
    db.conn()
    if db.conn().execute("SELECT COUNT(*) FROM cards").fetchone()[0] == 0:
        print("First run: importing Core sentences from the vault (read-only)…")
        importer.apply()
    if db.conn().execute("SELECT COUNT(*) FROM lesson_meta").fetchone()[0] == 0:
        print("Importing vocabulary and grammar (read-only)…")
        importer.import_lessons()
    # On Windows SO_REUSEADDR lets a second copy bind the same port silently (old code keeps answering).
    # Without it, a second start fails cleanly and just opens the browser on the running copy.
    ThreadingHTTPServer.allow_reuse_address = sys.platform != "win32"
    try:
        srv = ThreadingHTTPServer((HOST, PORT), Handler)
    except OSError:
        print(f"Kotoba seems to be running already: http://localhost:{PORT}")
        if "--no-browser" not in sys.argv:
            webbrowser.open(f"http://localhost:{PORT}")
        return
    url = f"http://localhost:{PORT}"
    print(f"Kotoba V2 is running at {url}  (Ctrl+C to stop)")
    if "--no-browser" not in sys.argv:
        threading.Timer(0.8, lambda: webbrowser.open(url)).start()
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        print("\nStopped.")


if __name__ == "__main__":
    main()
