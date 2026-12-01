"""Read-only parser for a lesson's Vocabulary 1-3.md and Grammar.md (Obsidian vault).

Produces, per lesson:
  meta  = {vocab: [overview rows by block], grammar: [points], kanji: [derived from vocab Hán-Việt]}
  items = example sentences (vocab examples / ✨ sentences, grammar examples A/B/C), verbatim fields.
Stored text is verbatim; nothing is written to the vault.
"""
from __future__ import annotations

import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "scripts"))
import parse_core  # noqa: E402

CALLOUT_RE = re.compile(r"^> \[!(example|tip)\]\s*(.*)$")
KANJI_RE = re.compile(r"[一-鿿々]")
CIRCLED = "❶❷❸❹❺❻❼❽❾❿"


def _collect(lines: list[str], i: int) -> tuple[list[str], int]:
    """Collect one callout block starting at lines[i]; tolerate blank lines inside a block."""
    block = [lines[i]]
    i += 1
    while i < len(lines):
        nxt = lines[i]
        if CALLOUT_RE.match(nxt) or nxt.startswith("#"):
            break
        if nxt.startswith(">"):
            block.append(nxt)
        elif nxt.strip() == "":
            j = i + 1
            while j < len(lines) and lines[j].strip() == "":
                j += 1
            if not (j < len(lines) and lines[j].startswith(">") and not CALLOUT_RE.match(lines[j])):
                break
        else:
            break
        i += 1
    return block, i


def _sentence(block, lesson, path, line_no) -> dict | None:
    junk: list[str] = []
    c = parse_core.parse_card(block, lesson, None, line_no, 0, "x", path, junk)
    if not c["ja_raw"]:
        return None
    return {k: c[k] for k in ("ja_raw", "kana_raw", "en_raw", "ipa_raw", "vi_raw", "notes_raw")} | {"ja_plain": c["derived"]["ja_plain"]}


def _row(line: str) -> list[str]:
    return [x.strip() for x in line.strip().strip("|").split("|")]


def parse_vocab(path: Path, lesson: str, block_no: int) -> tuple[list[dict], list[dict]]:
    lines = path.read_text(encoding="utf-8").splitlines()
    words: list[dict] = []
    items: list[dict] = []
    in_table = False
    cur = None
    i = 0
    while i < len(lines):
        ln = lines[i]
        if ln.startswith("| #"):
            in_table = True; i += 2; continue
        if in_table:
            if not ln.startswith("|"):
                in_table = False
            else:
                r = _row(ln)
                if len(r) >= 7 and r[0].isdigit():
                    words.append({"n": int(r[0]), "word": r[1].replace("**", ""), "kana": r[2].replace("**", ""),
                                  "hv": r[3], "vi": r[4], "en": r[5], "ipa": r[6], "block": block_no})
                i += 1; continue
        m = re.match(r"^### (\d+)\.", ln)
        if m:
            cur = int(m.group(1))
        if ln.startswith("## ") and not ln.startswith("## Vocabulary"):
            cur = None
        cm = CALLOUT_RE.match(ln)
        if cm and cur is not None:
            block, j = _collect(lines, i)
            s = _sentence(block, lesson, path, i + 1)
            if s:
                kind = "advanced" if cm.group(1) == "tip" else "example"
                k = sum(1 for x in items if x["word_n"] == cur) + 1
                items.append(s | {"id": f"{lesson}-v{block_no}-{cur}-{k}", "kind": "vocab", "word_n": cur, "block": block_no,
                                  "label": cm.group(2).strip(), "sub": kind})
            i = j; continue
        i += 1
    return words, items


def parse_grammar(path: Path, lesson: str) -> tuple[list[dict], list[dict]]:
    lines = path.read_text(encoding="utf-8").splitlines()
    points: list[dict] = []
    items: list[dict] = []
    cur = None
    sub = None
    i = 0
    while i < len(lines):
        ln = lines[i]
        m = re.match(r"^## ([" + CIRCLED + r"])\s*(.*)$", ln)
        if m:
            cur = {"n": CIRCLED.index(m.group(1)) + 1, "mark": m.group(1), "pattern": m.group(2).replace("**", "").strip(),
                   "intro": [], "subs": []}
            points.append(cur); sub = None; i += 1; continue
        if ln.startswith("## "):
            cur = None
        if cur is not None and ln.startswith("### "):
            sub = ln[4:].strip(); cur["subs"].append(sub)
        elif cur is not None and sub is None and ln.strip() and not ln.startswith(">"):
            cur["intro"].append(ln.strip())
        cm = CALLOUT_RE.match(ln)
        if cm and cur is not None:
            block, j = _collect(lines, i)
            s = _sentence(block, lesson, path, i + 1)
            if s:
                k = sum(1 for x in items if x["point"] == cur["n"]) + 1
                items.append(s | {"id": f"{lesson}-g{cur['n']}-{k}", "kind": "grammar", "point": cur["n"],
                                  "label": cm.group(2).strip(), "sub": sub or ""})
            i = j; continue
        i += 1
    return points, items


def derive_kanji(words: list[dict]) -> list[dict]:
    """Kanji of the lesson with their Hán-Việt reading, taken from the vocabulary overview."""
    out: dict[str, dict] = {}
    for w in words:
        ks = KANJI_RE.findall(w["word"])
        hv = [x for x in re.split(r"[\s\-]+", w["hv"]) if x and x != "—"]
        for idx, k in enumerate(ks):
            e = out.setdefault(k, {"k": k, "hv": "", "words": []})
            if len(hv) == len(ks) and not e["hv"]:
                e["hv"] = hv[idx]
            if w["word"] not in e["words"]:
                e["words"].append(w["word"])
    return list(out.values())


def parse_lesson(folder: Path, lesson: str) -> tuple[dict, list[dict]]:
    words, items = [], []
    for b in (1, 2, 3):
        f = folder / f"Vocabulary {b}.md"
        if f.exists():
            w, it = parse_vocab(f, lesson, b)
            words += w; items += it
    points, g_items = [], []
    g = folder / "Grammar.md"
    if g.exists():
        points, g_items = parse_grammar(g, lesson)
    meta = {"lesson": lesson, "vocab": words, "grammar": points, "kanji": derive_kanji(words)}
    return meta, items + g_items


if __name__ == "__main__":
    sys.stdout.reconfigure(encoding="utf-8")
    root = ROOT.parent / "lessons" / "N3"
    tot_w = tot_i = tot_p = 0
    for f in sorted(root.glob("Chapter */Lesson *")):
        les = f.name.replace("Lesson ", "")
        meta, items = parse_lesson(f, les)
        tot_w += len(meta["vocab"]); tot_i += len(items); tot_p += len(meta["grammar"])
        no_kana = sum(1 for x in items if not x["kana_raw"])
        print(f"{les}: words {len(meta['vocab'])}, kanji {len(meta['kanji'])}, grammar {len(meta['grammar'])}, sentences {len(items)}"
              + (f", missing kana {no_kana}" if no_kana else ""))
    print("total words", tot_w, "grammar points", tot_p, "sentences", tot_i)
