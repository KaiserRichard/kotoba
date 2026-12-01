"""Import Core sentences from the Obsidian vault (read-only) into the app database.

Never writes to the vault. Stored text is verbatim; derived data lives in `derived`.
Re-import is a two-step diff: preview() shows new / edited / moved / removed, apply() commits.

CLI:  python app/importer.py            # preview
      python app/importer.py --apply    # apply
"""
from __future__ import annotations

import json
import sys
import uuid
from datetime import datetime, timezone
from pathlib import Path

import db
from tokens import cloze_targets, split_turns, tokenise_card

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "scripts"))
import parse_core  # noqa: E402  (read-only parser shared with the design phase)

VAULT = ROOT.parent / "lessons" / "N3"


def _now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def parse_vault(root: Path = VAULT) -> tuple[list[dict], list[str]]:
    problems: list[str] = []
    cards: list[dict] = []
    for f in sorted(root.glob("Chapter */Lesson */Core sentences.md")):
        cards.extend(parse_core.parse_file(f, problems))
    return cards, problems


def derive(c: dict, problems: list[str]) -> dict:
    d = c["derived"]
    tk = tokenise_card(d["ja_plain"], c["kana_raw"])
    mine = [p for p in problems if p.startswith(f"{c['lesson']} Core {c['number']} ")]
    return {
        "plain": d["ja_plain"],
        "headwords": c["headwords"],
        "grammar_section": c["grammar_section"],
        "tokens": tk["tokens"],
        "align": tk["align"],
        "align_detail": tk["detail"],
        "cloze": cloze_targets(c["ja_raw"], tk["tokens"]),
        "turns": [{"speaker": s, "text": t} for s, t in split_turns(d["ja_plain"])],
        "is_dialogue": d["is_dialogue"] or any(s for s, _ in split_turns(d["ja_plain"])),
        "sentence_count": d["sentence_count"],
        "length": d["length_chars"],
        "has_refresh": d["has_refresh_word"],
        "ruby": d["ruby"],
        "parse_warnings": mine,
    }


def preview(root: Path = VAULT) -> dict:
    parsed, problems = parse_vault(root)
    cur = {(r["lesson"], r["number"]): r for r in db.conn().execute("SELECT * FROM cards WHERE removed=0")}
    by_fp = {r["fingerprint"]: r for r in cur.values()}
    seen = set()
    diff = {"new": [], "edited": [], "moved": [], "removed": [], "unchanged": 0, "problems": problems,
            "total_parsed": len(parsed)}
    for c in parsed:
        key = (c["lesson"], c["number"])
        fp = c["derived"]["content_fingerprint"]
        old = cur.get(key)
        if old is not None and old["fingerprint"] == fp:
            seen.add(key); diff["unchanged"] += 1
        elif old is not None:
            seen.add(key)
            diff["edited"].append({"lesson": c["lesson"], "number": c["number"], "uuid": old["uuid"],
                                   "before": old["ja_raw"], "after": c["ja_raw"]})
        elif fp in by_fp and (by_fp[fp]["lesson"], by_fp[fp]["number"]) != key:
            o = by_fp[fp]
            diff["moved"].append({"uuid": o["uuid"], "from": f"{o['lesson']} Core {o['number']}",
                                  "to": f"{c['lesson']} Core {c['number']}", "lesson": c["lesson"], "number": c["number"]})
        else:
            diff["new"].append({"lesson": c["lesson"], "number": c["number"], "ja": c["derived"]["ja_plain"]})
    moved_from = {m["from"] for m in diff["moved"]}
    for key, r in cur.items():
        if key not in seen and f"{r['lesson']} Core {r['number']}" not in moved_from:
            diff["removed"].append({"lesson": r["lesson"], "number": r["number"], "uuid": r["uuid"], "ja": r["ja_raw"]})
    return diff


def apply(root: Path = VAULT) -> dict:
    parsed, problems = parse_vault(root)
    diff = preview(root)
    moved = {(m["lesson"], m["number"]): m["uuid"] for m in diff["moved"]}
    removed = {r["uuid"] for r in diff["removed"]}
    now = _now()
    c_ = db.conn()
    with db.lock():
        c_.execute("BEGIN")
        try:
            # free positions of moved cards first (UNIQUE lesson+number)
            for u in moved.values():
                c_.execute("UPDATE cards SET number=-number-100000 WHERE uuid=?", (u,))
            for u in removed:
                c_.execute("UPDATE cards SET removed=1, number=-number-200000 WHERE uuid=?", (u,))
            for c in parsed:
                key = (c["lesson"], c["number"])
                row = c_.execute("SELECT uuid, fingerprint FROM cards WHERE lesson=? AND number=? AND removed=0", key).fetchone()
                u = row["uuid"] if row else moved.get(key) or str(uuid.uuid4())
                fp = c["derived"]["content_fingerprint"]
                vals = dict(uuid=u, lesson=c["lesson"], number=c["number"], title_raw=c["title_raw"], ja_raw=c["ja_raw"],
                            kana_raw=c["kana_raw"], en_raw=c["en_raw"], ipa_raw=c["ipa_raw"], vi_raw=c["vi_raw"],
                            notes_raw=json.dumps(c["notes_raw"], ensure_ascii=False), source_file=c["source"]["file"],
                            source_line=c["source"]["line"], fingerprint=fp,
                            derived=json.dumps(derive(c, problems), ensure_ascii=False), imported_at=now)
                exists = c_.execute("SELECT fingerprint FROM cards WHERE uuid=?", (u,)).fetchone()
                if exists is None:
                    c_.execute(f"INSERT INTO cards({','.join(vals)}) VALUES({','.join('?' * len(vals))})", tuple(vals.values()))
                    c_.execute("INSERT OR IGNORE INTO card_state(card_uuid, status) VALUES(?, 'New')", (u,))
                else:
                    edited = exists["fingerprint"] != fp
                    sets = ",".join(f"{k}=?" for k in vals if k != "uuid")
                    c_.execute(f"UPDATE cards SET {sets}, removed=0{', edited_at=?' if edited else ''} WHERE uuid=?",
                               tuple(v for k, v in vals.items() if k != "uuid") + ((now,) if edited else ()) + (u,))
            c_.execute("COMMIT")
        except Exception:
            c_.execute("ROLLBACK")
            raise
    out = {k: (len(v) if isinstance(v, list) else v) for k, v in diff.items()}
    out["stale_audio_deleted"] = prune_stale_audio()
    return out


def prune_stale_audio() -> int:
    """Delete cached clips of core cards whose current text no longer matches the clip (edited or removed cards)."""
    import tts
    c_ = db.conn()
    cards = {r["uuid"]: r for r in c_.execute("SELECT * FROM cards")}
    n = 0
    for a in c_.execute("SELECT hash, card_uuid, kind, text FROM audio").fetchall():
        card = cards.get(a["card_uuid"])
        if card is None:
            continue  # vocabulary/grammar example clips: not handled here
        current = None if card["removed"] else tts.synthesis_text(tts.source_for_card(card), a["kind"])
        if a["text"] != current:
            (db.AUDIO_DIR / f"{a['hash']}.wav").unlink(missing_ok=True)
            with db.lock():
                c_.execute("DELETE FROM audio WHERE hash=?", (a["hash"],))
            n += 1
    return n


def coverage(folder: Path) -> dict:
    """Read the 'Word coverage' / 'Grammar coverage' tables at the end of Core sentences.md (read-only).
    Returns {"words": {word: [core numbers]}, "grammar": {mark: [core numbers]}}."""
    import re
    f = folder / "Core sentences.md"
    out = {"words": {}, "grammar": {}}
    if not f.exists():
        return out
    section = None
    for line in f.read_text(encoding="utf-8").splitlines():
        if line.startswith("## "):
            section = "words" if "Word coverage" in line else "grammar" if "Grammar coverage" in line else None
            continue
        if not section or not line.startswith("|"):
            continue
        cells = [x.strip() for x in line.strip().strip("|").split("|")]
        if section == "words" and len(cells) >= 4 and cells[0].isdigit():
            word = cells[1].replace("**", "").strip()
            nums = [int(n) for n in re.findall(r"\d+", cells[3])]
            if word and nums:
                out["words"].setdefault(word, []).extend(nums)
        elif section == "grammar" and len(cells) >= 2:
            mk = re.match(r"([❶-❿])", cells[0])
            nums = [int(n) for n in re.findall(r"\d+", cells[1])]
            if mk and nums:
                out["grammar"].setdefault(mk.group(1), []).extend(nums)
    return out


def import_lessons(root: Path = VAULT) -> dict:
    """(Re)load every lesson's Vocabulary/Grammar summary and example sentences. Read-only on the vault.
    Item ids come from their position (lesson, block/point, word, k); recall marks are keyed by words and
    core cards, so re-importing never loses history."""
    import lessons as L
    now = _now()
    c_ = db.conn()
    n_items = 0
    # lesson kanji from the owner's Kanji_N3.pdf (read-only), if present
    book: dict = {}
    try:
        import kanji_pdf
        if kanji_pdf.PDF.exists():
            data = kanji_pdf.build()
            kanji_pdf.OUT.write_text(json.dumps(data, ensure_ascii=False, indent=1), encoding="utf-8")
            book = data["lessons"]
        elif kanji_pdf.OUT.exists():
            book = json.loads(kanji_pdf.OUT.read_text(encoding="utf-8"))["lessons"]
    except Exception as e:  # keep importing vocab/grammar even if the PDF can't be read
        print("kanji PDF skipped:", e)
    with db.lock():
        c_.execute("BEGIN")
        try:
            c_.execute("DELETE FROM lesson_items")
            parsed = [(f.name.replace("Lesson ", ""), *L.parse_lesson(f, f.name.replace("Lesson ", "")))
                      for f in sorted(root.glob("Chapter */Lesson *"))]
            for f, (_, meta, _) in zip(sorted(root.glob("Chapter */Lesson *")), parsed):
                meta["coverage"] = coverage(f)
            # English for kanji example words: the PDF only has Vietnamese, so look the word up in
            # every lesson's vocabulary overview (exact written form, then without a leading ～).
            en_of: dict[str, str] = {}
            for _, meta, _ in parsed:
                for w in meta["vocab"]:
                    en_of.setdefault(w["word"], w["en"])
            for groups in book.values():
                for g in groups:
                    for k in g["kanji"]:
                        for w in k["words"]:
                            w["en"] = en_of.get(w["w"]) or en_of.get(w["w"].lstrip("～〜")) or ""
            for les, meta, items in parsed:
                meta["kanji_book"] = book.get(les, [])
                c_.execute("INSERT OR REPLACE INTO lesson_meta(lesson, meta, imported_at) VALUES(?,?,?)",
                           (les, json.dumps(meta, ensure_ascii=False), now))
                for it in items:
                    tk = tokenise_card(it["ja_plain"], it["kana_raw"])
                    it["tokens"], it["align"] = tk["tokens"], tk["align"]
                    c_.execute("INSERT OR REPLACE INTO lesson_items(id, lesson, kind, data) VALUES(?,?,?,?)",
                               (it["id"], les, it["kind"], json.dumps(it, ensure_ascii=False)))
                    n_items += 1
            c_.execute("COMMIT")
        except Exception:
            c_.execute("ROLLBACK")
            raise
    return {"lesson_items": n_items}


if __name__ == "__main__":
    sys.stdout.reconfigure(encoding="utf-8")
    if "--apply" in sys.argv:
        print(json.dumps(apply(), ensure_ascii=False, indent=1))
        print(json.dumps(import_lessons()))
    else:
        d = preview()
        print(json.dumps({k: (len(v) if isinstance(v, list) else v) for k, v in d.items()}, indent=1))
