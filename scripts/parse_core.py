#!/usr/bin/env python3
"""Read-only parser for the owner's `Core sentences.md` files (design-phase data check).

- Opens source files read-only; never writes outside Kotoba-V2/data/.
- Stores every field VERBATIM (raw line text after the callout prefix). Derived
  fields (plain text without ** and <ruby>) are kept separately and marked `derived`.
- Reports parse problems instead of guessing.

Usage:
  python scripts/parse_core.py                 # summary + problems to stdout, writes data/sample.json
  python scripts/parse_core.py --all           # also writes data/all-cards.json
  python scripts/parse_core.py --root "../lessons/N3"
"""
from __future__ import annotations

import argparse
import hashlib
import json
import re
import sys
import unicodedata
from pathlib import Path

HERE = Path(__file__).resolve().parent
PROJECT = HERE.parent
DATA = PROJECT / "data"
DEFAULT_ROOT = PROJECT.parent / "lessons" / "N3"

TITLE_RE = re.compile(r"^> \[!tip\] ⭐ Core (\d+)\s*·\s*(.+?)\s*$")
LESSON_RE = re.compile(r"Lesson (\d+)\.(\d+)")
SECTION_RE = re.compile(r"^## (❶|❷|❸|❹|❺|❻|❼|❽|❾|❿)\s*$")
RUBY_RE = re.compile(r"<ruby>(.*?)<rt>(.*?)</rt></ruby>")
KANJI_RE = re.compile(r"[\u4e00-\u9fff\u3400-\u4dbf々〆]")
BULLET_RE = re.compile(r"^-\s*(?:\*\*)?([^:*]+?)(?:\*\*)?:\s*(.*)$")


def plain(s: str) -> str:
    """Derived display/check text: drop markdown bold and ruby annotations (keep base)."""
    s = RUBY_RE.sub(r"\1", s)
    return s.replace("**", "")


def headwords(title_rest: str) -> list[dict]:
    out = []
    for part in title_rest.split("·"):
        w = part.strip().replace("**", "")
        if not w:
            continue
        refresh = w.endswith("↺")
        out.append({"word": w.rstrip("↺").strip(), "refresh": refresh})
    return out


def parse_file(path: Path, problems: list[str]) -> list[dict]:
    m = LESSON_RE.search(str(path))
    if not m:
        problems.append(f"{path}: cannot read lesson number from path")
        return []
    chapter, sub = int(m.group(1)), int(m.group(2))
    lesson = f"{chapter}.{sub}"
    lines = path.read_text(encoding="utf-8").splitlines()

    cards: list[dict] = []
    variants: set[str] = set()
    section = None
    i = 0
    while i < len(lines):
        line = lines[i]
        sm = SECTION_RE.match(line)
        if sm:
            section = sm.group(1)
        tm = TITLE_RE.match(line)
        if not tm:
            if line.startswith("> [!tip]"):
                problems.append(f"{lesson} line {i+1}: tip callout not matching card title pattern: {line[:60]}")
            i += 1
            continue
        start = i
        block = [line]
        i += 1
        # A card runs until the next card title, a heading, or a non-quote, non-blank line.
        # Observed variants: blank lines *inside* a card (1.2, 3.1, 4.1 …) and *no* blank line
        # between two cards (3.2, 6.2). Both are reported once per file, not silently fixed.
        while i < len(lines):
            nxt = lines[i]
            if TITLE_RE.match(nxt) or nxt.startswith("#"):
                if TITLE_RE.match(nxt) and block and block[-1].startswith(">"):
                    variants.add("no blank line between cards")
                break
            if nxt.startswith(">"):
                block.append(nxt)
            elif nxt.strip() == "":
                # blank: belongs to the card only if the card continues afterwards
                j = i + 1
                while j < len(lines) and lines[j].strip() == "":
                    j += 1
                if j < len(lines) and lines[j].startswith(">") and not TITLE_RE.match(lines[j]):
                    variants.add("blank line inside card")
                else:
                    break
            else:
                break
            i += 1
        cards.append(parse_card(block, lesson, section, start + 1, int(tm.group(1)), tm.group(2), path, problems))
    for v in sorted(variants):
        problems.append(f"{lesson}: layout variant: {v} (parsed tolerantly)")
    # numbering checks
    nums = [c["number"] for c in cards]
    if sorted(nums) != list(range(1, len(nums) + 1)):
        problems.append(f"{lesson}: card numbers have gaps/duplicates: {nums}")
    elif nums != sorted(nums):
        problems.append(f"{lesson}: card numbers out of order in file: {nums}")
    return cards


def parse_card(block, lesson, section, line_no, number, title_rest, path, problems):
    where = f"{lesson} Core {number} (line {line_no})"
    ja, en, kana, ipa, vi = [], [], [], [], []
    notes: list[str] = []
    mode = None
    for raw in block[1:]:
        if raw.startswith("> > "):
            inner = raw[4:]
        elif raw.startswith("> >"):
            inner = raw[3:].strip()
        else:
            inner = None
        if inner is not None:
            if inner.startswith("[!kana]"):
                mode = "kana"; continue
            if inner.startswith("[!ipa]"):
                mode = "ipa"; continue
            if inner.startswith("[!note]"):
                mode = "note"; continue
            if inner.startswith("[!"):
                problems.append(f"{where}: unknown nested callout {inner[:30]}")
                mode = None; continue
            if mode == "kana":
                kana.append(inner)
            elif mode == "ipa":
                ipa.append(inner)
            elif mode == "note":
                if inner.startswith("🇻🇳"):
                    vi.append(inner[len("🇻🇳"):].strip())
                elif inner:
                    notes.append(inner)
            else:
                problems.append(f"{where}: nested text outside a known callout: {inner[:40]}")
            continue
        body = raw[1:].strip()
        mode = None
        if not body:
            continue
        if body.startswith("🇯🇵"):
            ja.append(body[len("🇯🇵"):].strip())
        elif body.startswith("🇬🇧"):
            en.append(body[len("🇬🇧"):].strip())
        else:
            problems.append(f"{where}: unexpected top-level line: {body[:40]}")

    for name, val in (("ja", ja), ("kana", kana), ("en", en), ("vi", vi)):
        if len(val) != 1:
            problems.append(f"{where}: expected 1 {name} line, found {len(val)}")
    ja_s, kana_s = " ".join(ja), " ".join(kana)

    if KANJI_RE.search(kana_s):
        problems.append(f"{where}: hiragana line contains kanji: {KANJI_RE.findall(kana_s)}")
    # dialogue speaker markers must match between ja and kana
    spk_ja = re.findall(r"([A-Z])「", plain(ja_s))
    spk_kana = re.findall(r"([A-Z])「", kana_s)
    if spk_ja != spk_kana:
        problems.append(f"{where}: speaker markers differ ja={spk_ja} kana={spk_kana}")
    # ruby readings should appear in the hiragana line
    for base, rt in RUBY_RE.findall(ja_s):
        if rt not in kana_s:
            problems.append(f"{where}: ruby reading {base}={rt} not found in hiragana line")
    # sentence-final punctuation count comparison (Japanese vs hiragana)
    p_ja = len(re.findall(r"[。？！?!]", plain(ja_s)))
    p_ka = len(re.findall(r"[。？！?!]", kana_s))
    if p_ja != p_ka:
        problems.append(f"{where}: sentence-end punctuation count ja={p_ja} kana={p_ka}")
    # Unicode normalisation is reported, never applied
    if unicodedata.normalize("NFC", ja_s) != ja_s:
        problems.append(f"{where}: Japanese text is not NFC (stored as-is)")

    vi_s = " ".join(vi)
    added = "(added translation)" in vi_s
    note_fields: dict[str, list[str]] = {}
    for n in notes:
        bm = BULLET_RE.match(n)
        key = bm.group(1).strip().lower() if bm else "other"
        note_fields.setdefault(key, []).append(n)

    pj = plain(ja_s)
    sentences = [s for s in re.split(r"(?<=[。？！])", re.sub(r"[A-Z]「", "", pj)) if s.strip("」 ")]
    card_id = f"n3-{lesson}-c{number:02d}"
    fingerprint = hashlib.sha1("\x1f".join([ja_s, kana_s, " ".join(en), vi_s]).encode()).hexdigest()[:12]
    return {
        "id": card_id,
        "lesson": lesson,
        "number": number,
        "grammar_section": section,
        "source": {"file": str(path), "line": line_no},
        "title_raw": title_rest,
        "headwords": headwords(title_rest),
        "ja_raw": ja_s,
        "kana_raw": kana_s,
        "en_raw": " ".join(en),
        "ipa_raw": " ".join(ipa),
        "vi_raw": vi_s,
        "notes_raw": notes,
        "derived": {
            "ja_plain": pj,
            "bold_spans": re.findall(r"\*\*(.+?)\*\*", RUBY_RE.sub(r"\1", ja_s)),
            "ruby": [{"base": b, "reading": r} for b, r in RUBY_RE.findall(ja_s)],
            "is_dialogue": bool(spk_ja),
            "speakers": spk_ja,
            "sentence_count": len(sentences),
            "length_chars": len(pj),
            "has_refresh_word": "↺" in title_rest,
            "vi_added_translation_flag": added,
            "note_keys": sorted(note_fields),
            "content_fingerprint": fingerprint,
        },
    }


def pick_samples(cards: list[dict]) -> list[tuple[str, dict]]:
    """Deterministic, representative picks; never the same card twice."""
    chosen: list[tuple[str, dict]] = []
    used: set[str] = set()

    def take(reason, pool, key=None, reverse=False):
        pool = [c for c in pool if c["id"] not in used]
        if not pool:
            print(f"  ! no card for sample '{reason}'")
            return
        if key:
            pool = sorted(pool, key=key, reverse=reverse)
        c = pool[0]
        used.add(c["id"]); chosen.append((reason, c))

    single = [c for c in cards if not c["derived"]["is_dialogue"] and c["derived"]["sentence_count"] == 1]
    take("short single sentence", single, key=lambda c: c["derived"]["length_chars"])
    take("long two-sentence", [c for c in cards if c["derived"]["sentence_count"] >= 2 and not c["derived"]["is_dialogue"]],
         key=lambda c: c["derived"]["length_chars"], reverse=True)
    take("A/B dialogue", [c for c in cards if c["derived"]["is_dialogue"]], key=lambda c: c["derived"]["length_chars"])
    take("ruby annotation", [c for c in cards if c["derived"]["ruby"]], key=lambda c: (-len(c["derived"]["ruby"]), c["id"]))
    take("refresh word ↺", [c for c in cards if c["derived"]["has_refresh_word"] and c["lesson"] >= "5"],
         key=lambda c: c["id"])
    take("older format (bold headwords, Ch.1)", [c for c in cards if c["lesson"].startswith("1.") and "**" in c["title_raw"]],
         key=lambda c: c["id"])
    take("contains katakana / digits", [c for c in cards if re.search(r"[ァ-ヺー０-９0-9]", c["derived"]["ja_plain"])],
         key=lambda c: c["derived"]["length_chars"])
    take("current lesson (5.1, typical length)", [c for c in cards if c["lesson"] == "5.1"],
         key=lambda c: abs(c["derived"]["length_chars"] - 40))
    return chosen


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--root", type=Path, default=DEFAULT_ROOT)
    ap.add_argument("--all", action="store_true", help="also write data/all-cards.json")
    a = ap.parse_args()
    sys.stdout.reconfigure(encoding="utf-8")

    files = sorted(a.root.glob("Chapter */Lesson */Core sentences.md"))
    if not files:
        print(f"No Core sentences.md under {a.root}"); return 1
    problems: list[str] = []
    cards: list[dict] = []
    for f in files:
        cards.extend(parse_file(f, problems))

    ids = [c["id"] for c in cards]
    dup = {x for x in ids if ids.count(x) > 1}
    if dup:
        problems.append(f"duplicate ids: {sorted(dup)}")

    d = [c["derived"] for c in cards]
    print(f"files: {len(files)}   cards: {len(cards)}")
    print(f"dialogue: {sum(x['is_dialogue'] for x in d)}   multi-sentence (non-dialogue): "
          f"{sum(x['sentence_count']>=2 and not x['is_dialogue'] for x in d)}   ruby cards: {sum(bool(x['ruby']) for x in d)}   "
          f"↺ cards: {sum(x['has_refresh_word'] for x in d)}   '(added translation)': {sum(x['vi_added_translation_flag'] for x in d)}")
    lens = sorted(x["length_chars"] for x in d)
    print(f"ja length chars: min {lens[0]}  median {lens[len(lens)//2]}  max {lens[-1]}   total {sum(lens)}")
    print(f"\nproblems: {len(problems)}")
    for p in problems:
        print("  -", p)

    samples = pick_samples(cards)
    print("\nsamples:")
    for reason, c in samples:
        print(f"  {c['id']:<14} {reason:<38} {c['derived']['ja_plain'][:40]}")
    DATA.mkdir(exist_ok=True)
    out = [dict(c, sample_reason=r) for r, c in samples]
    (DATA / "sample.json").write_text(json.dumps(out, ensure_ascii=False, indent=2), encoding="utf-8")
    (DATA / "parse-report.txt").write_text("\n".join(problems) + "\n", encoding="utf-8")
    if a.all:
        (DATA / "all-cards.json").write_text(json.dumps(cards, ensure_ascii=False, indent=2), encoding="utf-8")
    print(f"\nwrote {DATA/'sample.json'} ({len(out)} cards)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
